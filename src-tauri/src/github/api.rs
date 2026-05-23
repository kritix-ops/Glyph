// GitHub REST API client.
//
// All api.github.com (and GHES) traffic goes through this module.
// Glyph's CSP deliberately omits `api.github.com` from `connect-src`
// so the renderer cannot hit the API directly - tokens never cross
// the IPC boundary into JavaScript, and we keep a single audit
// surface for redacting tokens out of error messages and logs.
//
// Client lifecycle: one `reqwest::Client` per call. Building a fresh
// client on each request is ~microseconds and keeps the "which token
// am I using" model explicit. The alternative (caching a client per
// account) saves nothing measurable and creates a stale-token risk
// when the user does `gh auth refresh`.
//
// Error shape: ApiError carries (status, short_tag, user_message).
// `short_tag` is for log analytics ("rate-limit", "not-found", etc.);
// `user_message` is the string the frontend renders to the user. No
// token ever appears in either.
//
// _plans/2026-05-23-github-management.md Phase E.

use std::time::Duration;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::AppHandle;

use super::gh_cli;

/// Total request timeout. GitHub's own gateway times out around 10s
/// for most read endpoints; 15s gives us slack for the slow ones
/// without inviting hangs that block the UI.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// User-Agent header. Required by api.github.com; absence (or default
/// reqwest UA) is rejected with 403. Versioned so upstream telemetry
/// can tie traffic back to a Glyph release.
const USER_AGENT: &str = concat!("Glyph/", env!("CARGO_PKG_VERSION"));

/// Cap on response body size. GitHub responses for the endpoints we
/// hit are well under this; the cap exists so a buggy / pathological
/// response cannot exhaust the host's memory.
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;

/// Wire-shape returned by every endpoint that errors. The fields
/// align with what the frontend renders; `tag` powers analytics
/// without leaking the verbose message.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiError {
    pub status: u16,
    pub tag: String,
    pub message: String,
}

impl ApiError {
    fn new(status: u16, tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            tag: tag.into(),
            message: message.into(),
        }
    }

    pub fn into_string(self) -> String {
        // Tauri command results are stringified - we keep the user
        // message in front because the frontend tries to display it
        // verbatim; the status code suffix gives debuggability.
        format!("{} ({})", self.message, self.status)
    }
}

fn map_reqwest_err(e: reqwest::Error) -> ApiError {
    let kind = if e.is_timeout() {
        "timeout"
    } else if e.is_connect() {
        "network"
    } else if e.is_redirect() {
        "redirect-blocked"
    } else if e.is_decode() {
        "decode"
    } else {
        "fetch"
    };
    // Never include the URL in the user-facing message; some
    // endpoints carry tokens or secrets in path params.
    ApiError::new(0, kind, format!("network: {}", kind))
}

/// Per-call client builder. We do NOT follow redirects (the GitHub
/// API never legitimately redirects authenticated requests; a
/// redirect would only happen if traffic was tampered with).
fn build_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .https_only(true)
        .build()
        .map_err(map_reqwest_err)
}

/// Build the base URL for the API given the bound host. For
/// github.com, this is `https://api.github.com`. For GHES, GitHub
/// puts the API at `https://<host>/api/v3` - we follow that
/// convention so GHES users get correct behaviour out of the box.
fn api_base(host: &str) -> String {
    if host == "github.com" {
        "https://api.github.com".to_string()
    } else {
        format!("https://{}/api/v3", host)
    }
}

/// Read the response body (capped) and map non-2xx into ApiError.
async fn read_response<T: DeserializeOwned>(resp: reqwest::Response) -> Result<T, ApiError> {
    let status = resp.status().as_u16();
    let bytes = resp.bytes().await.map_err(map_reqwest_err)?;
    if bytes.len() > MAX_BODY_BYTES {
        return Err(ApiError::new(
            status,
            "too-large",
            format!("response too large ({} bytes)", bytes.len()),
        ));
    }
    if status == 304 {
        // The serde shape we ask for can include a "not modified"
        // sentinel via Option; callers that care set up the
        // If-None-Match handling themselves. Otherwise this is an
        // error.
        return Err(ApiError::new(304, "not-modified", "not modified"));
    }
    if !(200..300).contains(&status) {
        // Try to parse GitHub's standard error JSON; fall back to the
        // raw body. The "message" field on GitHub errors is
        // human-readable already.
        #[derive(Deserialize)]
        struct GhErr {
            message: Option<String>,
        }
        let parsed: Option<GhErr> = serde_json::from_slice(&bytes).ok();
        let message = parsed
            .and_then(|g| g.message)
            .unwrap_or_else(|| "request failed".to_string());
        let tag = match status {
            401 => "unauthorized",
            403 => "forbidden",
            404 => "not-found",
            422 => "validation",
            429 => "rate-limit",
            s if (500..600).contains(&s) => "server-error",
            _ => "http",
        };
        return Err(ApiError::new(status, tag, message));
    }
    if bytes.is_empty() {
        // Some endpoints return 204 No Content; ask serde to
        // deserialize an empty array / object would fail. Caller
        // should use api_void for those.
        return Err(ApiError::new(
            status,
            "empty-body",
            "empty response body".to_string(),
        ));
    }
    serde_json::from_slice::<T>(&bytes).map_err(|e| {
        log::warn!("[github api] decode err status={} err={}", status, e);
        ApiError::new(status, "decode", format!("decode: {}", e))
    })
}

/// Token resolver for a bound account. Wraps `gh_cli::auth_token` so
/// the API surface only takes (app, host, login) tuples and never
/// raw tokens, keeping the token-redaction story uniform.
async fn token_for(app: &AppHandle, login: &str) -> Result<String, ApiError> {
    gh_cli::auth_token(app, login)
        .await
        .map_err(|e| ApiError::new(0, "auth-token", e))
}

/// GET <base>/<path>. `path` must start with a leading slash.
pub async fn api_get<T: DeserializeOwned>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
) -> Result<T, ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!("[github api] GET path={} host={} login={}", path, host, login);
    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    let result = read_response::<T>(resp).await;
    match &result {
        Ok(_) => log::info!("[github api] GET ok path={} status={}", path, status),
        Err(e) => log::warn!(
            "[github api] GET fail path={} status={} tag={}",
            path,
            e.status,
            e.tag
        ),
    }
    result
}

/// POST with a JSON body. Returns the parsed response.
pub async fn api_post<B: Serialize, T: DeserializeOwned>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
    body: &B,
) -> Result<T, ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!("[github api] POST path={} host={} login={}", path, host, login);
    let resp = client
        .post(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(body)
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    let result = read_response::<T>(resp).await;
    match &result {
        Ok(_) => log::info!("[github api] POST ok path={} status={}", path, status),
        Err(e) => log::warn!(
            "[github api] POST fail path={} status={} tag={}",
            path,
            e.status,
            e.tag
        ),
    }
    result
}

/// POST that ignores the response body (some endpoints return 204).
pub async fn api_post_void<B: Serialize>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
    body: &B,
) -> Result<(), ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!(
        "[github api] POST_void path={} host={} login={}",
        path,
        host,
        login
    );
    let resp = client
        .post(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(body)
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let bytes = resp.bytes().await.map_err(map_reqwest_err)?;
        #[derive(Deserialize)]
        struct GhErr {
            message: Option<String>,
        }
        let message = serde_json::from_slice::<GhErr>(&bytes)
            .ok()
            .and_then(|g| g.message)
            .unwrap_or_else(|| "request failed".to_string());
        log::warn!("[github api] POST_void fail path={} status={}", path, status);
        return Err(ApiError::new(status, "http", message));
    }
    log::info!("[github api] POST_void ok path={} status={}", path, status);
    Ok(())
}

/// PATCH with a JSON body.
pub async fn api_patch<B: Serialize, T: DeserializeOwned>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
    body: &B,
) -> Result<T, ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!(
        "[github api] PATCH path={} host={} login={}",
        path,
        host,
        login
    );
    let resp = client
        .patch(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(body)
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    let result = read_response::<T>(resp).await;
    match &result {
        Ok(_) => log::info!("[github api] PATCH ok path={} status={}", path, status),
        Err(e) => log::warn!(
            "[github api] PATCH fail path={} status={} tag={}",
            path,
            e.status,
            e.tag
        ),
    }
    result
}

/// PUT with a JSON body. Used for merging PRs.
pub async fn api_put<B: Serialize, T: DeserializeOwned>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
    body: &B,
) -> Result<T, ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!("[github api] PUT path={} host={} login={}", path, host, login);
    let resp = client
        .put(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(body)
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    let result = read_response::<T>(resp).await;
    match &result {
        Ok(_) => log::info!("[github api] PUT ok path={} status={}", path, status),
        Err(e) => log::warn!(
            "[github api] PUT fail path={} status={} tag={}",
            path,
            e.status,
            e.tag
        ),
    }
    result
}

/// PATCH that ignores the response body.
pub async fn api_patch_void<B: Serialize>(
    app: &AppHandle,
    host: &str,
    login: &str,
    path: &str,
    body: &B,
) -> Result<(), ApiError> {
    let token = token_for(app, login).await?;
    let client = build_client()?;
    let url = format!("{}{}", api_base(host), path);
    log::info!(
        "[github api] PATCH_void path={} host={} login={}",
        path,
        host,
        login
    );
    let resp = client
        .patch(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(body)
        .send()
        .await
        .map_err(map_reqwest_err)?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let bytes = resp.bytes().await.map_err(map_reqwest_err)?;
        #[derive(Deserialize)]
        struct GhErr {
            message: Option<String>,
        }
        let message = serde_json::from_slice::<GhErr>(&bytes)
            .ok()
            .and_then(|g| g.message)
            .unwrap_or_else(|| "request failed".to_string());
        log::warn!(
            "[github api] PATCH_void fail path={} status={}",
            path,
            status
        );
        return Err(ApiError::new(status, "http", message));
    }
    log::info!("[github api] PATCH_void ok path={} status={}", path, status);
    Ok(())
}

// ---------------------------------------------------------------
// Domain types - shared shapes across PRs / issues / checks / notifs.
// ---------------------------------------------------------------

/// Trimmed GitHub user. The full `User` object has 30+ fields; we
/// take only what the workbench panels actually render.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhUser {
    pub login: String,
    #[serde(default)]
    pub avatar_url: String,
    #[serde(default)]
    pub html_url: String,
}

/// PR list row. `gh api /repos/{owner}/{repo}/pulls` returns these.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhPullRequest {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    pub state: String,                  // "open" | "closed"
    pub draft: bool,
    pub user: GhUser,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub merged_at: Option<String>,
    #[serde(default)]
    pub closed_at: Option<String>,
    pub html_url: String,
    pub head: GhPrRef,
    pub base: GhPrRef,
    #[serde(default)]
    pub comments: u64,
    #[serde(default)]
    pub review_comments: u64,
    #[serde(default)]
    pub additions: u64,
    #[serde(default)]
    pub deletions: u64,
    #[serde(default)]
    pub changed_files: u64,
    #[serde(default)]
    pub mergeable: Option<bool>,
    #[serde(default)]
    pub mergeable_state: Option<String>,
    #[serde(default)]
    pub merged: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhPrRef {
    #[serde(rename = "ref")]
    pub ref_name: String,
    pub sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhIssue {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    pub state: String,
    pub user: GhUser,
    pub created_at: String,
    pub updated_at: String,
    pub html_url: String,
    #[serde(default)]
    pub comments: u64,
    #[serde(default)]
    pub labels: Vec<GhLabel>,
    #[serde(default)]
    pub assignees: Vec<GhUser>,
    // GitHub uses `pull_request` field to disambiguate issues vs PRs
    // in the same /issues endpoint. Present iff this is a PR.
    #[serde(default)]
    pub pull_request: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhLabel {
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhComment {
    pub id: u64,
    pub user: GhUser,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCheckRun {
    pub id: u64,
    pub name: String,
    pub status: String,                       // "queued" | "in_progress" | "completed"
    #[serde(default)]
    pub conclusion: Option<String>,           // "success" | "failure" | ...
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub html_url: String,
    #[serde(default)]
    pub head_sha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCheckRunsList {
    pub total_count: u64,
    pub check_runs: Vec<GhCheckRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhWorkflowRun {
    pub id: u64,
    pub name: Option<String>,
    pub head_branch: Option<String>,
    pub head_sha: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub run_number: u64,
    pub event: String,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhWorkflowRunsList {
    pub total_count: u64,
    pub workflow_runs: Vec<GhWorkflowRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhNotification {
    pub id: String,
    pub unread: bool,
    pub reason: String,           // "mention" | "review_requested" | "comment" | ...
    pub updated_at: String,
    pub subject: GhNotificationSubject,
    pub repository: GhNotificationRepo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhNotificationSubject {
    pub title: String,
    #[serde(rename = "type")]
    pub kind: String,             // "PullRequest" | "Issue" | "Release" | "Discussion"
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhNotificationRepo {
    pub full_name: String,
}

// ---------------------------------------------------------------
// Pull request operations.
// ---------------------------------------------------------------

/// List PRs. `state` is "open" | "closed" | "all"; sort is "created"
/// | "updated" | "popularity" | "long-running" (GitHub default is
/// "created"). Page size capped at 50 to keep payloads bounded.
pub async fn list_pulls(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    state: &str,
) -> Result<Vec<GhPullRequest>, ApiError> {
    let path = format!(
        "/repos/{}/{}/pulls?state={}&sort=updated&direction=desc&per_page=50",
        owner, repo, state
    );
    api_get(app, host, login, &path).await
}

pub async fn get_pull(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
) -> Result<GhPullRequest, ApiError> {
    let path = format!("/repos/{}/{}/pulls/{}", owner, repo, number);
    api_get(app, host, login, &path).await
}

/// Both PR-level comments and issue comments use this endpoint (the
/// `/issues/<n>/comments` URL handles both because every PR is an
/// issue under the hood). Review comments (inline-on-diff) are a
/// separate endpoint we do not surface in v1.
pub async fn list_issue_comments(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
) -> Result<Vec<GhComment>, ApiError> {
    let path = format!(
        "/repos/{}/{}/issues/{}/comments?per_page=100",
        owner, repo, number
    );
    api_get(app, host, login, &path).await
}

#[derive(Serialize)]
struct CommentBody<'a> {
    body: &'a str,
}

pub async fn create_issue_comment(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
    body: &str,
) -> Result<GhComment, ApiError> {
    let path = format!("/repos/{}/{}/issues/{}/comments", owner, repo, number);
    api_post(app, host, login, &path, &CommentBody { body }).await
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
struct MergeBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    commit_title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    commit_message: Option<&'a str>,
    merge_method: &'a str, // "merge" | "squash" | "rebase"
}

#[derive(Deserialize)]
#[allow(dead_code)] // shape returned by GitHub; we just need the API call to succeed
pub struct MergeResult {
    pub sha: String,
    pub merged: bool,
    pub message: String,
}

pub async fn merge_pull(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
    method: &str,
) -> Result<(), ApiError> {
    let path = format!("/repos/{}/{}/pulls/{}/merge", owner, repo, number);
    let body = MergeBody {
        commit_title: None,
        commit_message: None,
        merge_method: method,
    };
    // PUT-with-body and we want to confirm the response. Discard the
    // body; just confirm 200/204.
    let _: MergeResult = api_put(app, host, login, &path, &body).await?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
struct UpdatePrBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<&'a str>, // "open" | "closed"
}

pub async fn update_pull(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
    title: Option<&str>,
    body: Option<&str>,
    state: Option<&str>,
) -> Result<GhPullRequest, ApiError> {
    let path = format!("/repos/{}/{}/pulls/{}", owner, repo, number);
    api_patch(app, host, login, &path, &UpdatePrBody { title, body, state }).await
}

#[derive(Serialize)]
struct ReviewBody<'a> {
    body: &'a str,
    event: &'a str, // "APPROVE" | "REQUEST_CHANGES" | "COMMENT"
}

pub async fn submit_pr_review(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
    event: &str,
    body: &str,
) -> Result<(), ApiError> {
    let path = format!("/repos/{}/{}/pulls/{}/reviews", owner, repo, number);
    api_post_void(app, host, login, &path, &ReviewBody { body, event }).await
}

// ---------------------------------------------------------------
// Issue operations. Many endpoints overlap with PR endpoints because
// PRs are issues under the hood; the comments endpoints above are
// shared. Below are the issue-specific surfaces.
// ---------------------------------------------------------------

pub async fn list_issues(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    state: &str,
) -> Result<Vec<GhIssue>, ApiError> {
    // The /issues endpoint includes PRs by default; we filter on the
    // client side via the `pull_request` field on each row.
    let path = format!(
        "/repos/{}/{}/issues?state={}&sort=updated&direction=desc&per_page=50",
        owner, repo, state
    );
    api_get(app, host, login, &path).await
}

pub async fn get_issue(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
) -> Result<GhIssue, ApiError> {
    let path = format!("/repos/{}/{}/issues/{}", owner, repo, number);
    api_get(app, host, login, &path).await
}

#[derive(Serialize)]
struct CreateIssueBody<'a> {
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<&'a str>,
}

pub async fn create_issue(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    title: &str,
    body: Option<&str>,
) -> Result<GhIssue, ApiError> {
    let path = format!("/repos/{}/{}/issues", owner, repo);
    api_post(app, host, login, &path, &CreateIssueBody { title, body }).await
}

#[derive(Serialize)]
struct UpdateIssueBody<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<&'a str>,
}

pub async fn update_issue(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    number: u64,
    title: Option<&str>,
    body: Option<&str>,
    state: Option<&str>,
) -> Result<GhIssue, ApiError> {
    let path = format!("/repos/{}/{}/issues/{}", owner, repo, number);
    api_patch(
        app,
        host,
        login,
        &path,
        &UpdateIssueBody { title, body, state },
    )
    .await
}

// ---------------------------------------------------------------
// Checks operations.
//
// GitHub has two related APIs: Workflow Runs (the actions UI we see
// on github.com) and Check Runs (the legacy lower-level API). For
// v1 we use Workflow Runs as the primary listing (matches what users
// expect to see) and the Check Runs endpoint for fine-grained
// per-commit status when looking at a PR's head sha.
// ---------------------------------------------------------------

pub async fn list_workflow_runs(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    branch: Option<&str>,
) -> Result<GhWorkflowRunsList, ApiError> {
    let path = if let Some(b) = branch {
        format!(
            "/repos/{}/{}/actions/runs?branch={}&per_page=30",
            owner, repo, b
        )
    } else {
        format!("/repos/{}/{}/actions/runs?per_page=30", owner, repo)
    };
    api_get(app, host, login, &path).await
}

pub async fn list_check_runs_for_ref(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    git_ref: &str,
) -> Result<GhCheckRunsList, ApiError> {
    let path = format!("/repos/{}/{}/commits/{}/check-runs", owner, repo, git_ref);
    api_get(app, host, login, &path).await
}

#[derive(Serialize)]
struct EmptyBody {}

pub async fn rerun_workflow_run(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    run_id: u64,
) -> Result<(), ApiError> {
    let path = format!("/repos/{}/{}/actions/runs/{}/rerun", owner, repo, run_id);
    api_post_void(app, host, login, &path, &EmptyBody {}).await
}

pub async fn rerun_failed_jobs(
    app: &AppHandle,
    host: &str,
    login: &str,
    owner: &str,
    repo: &str,
    run_id: u64,
) -> Result<(), ApiError> {
    let path = format!(
        "/repos/{}/{}/actions/runs/{}/rerun-failed-jobs",
        owner, repo, run_id
    );
    api_post_void(app, host, login, &path, &EmptyBody {}).await
}

// ---------------------------------------------------------------
// Notifications.
// ---------------------------------------------------------------

pub async fn list_notifications(
    app: &AppHandle,
    host: &str,
    login: &str,
    all: bool,
) -> Result<Vec<GhNotification>, ApiError> {
    let path = format!("/notifications?all={}&per_page=50", all);
    api_get(app, host, login, &path).await
}

pub async fn mark_notification_thread_read(
    app: &AppHandle,
    host: &str,
    login: &str,
    thread_id: &str,
) -> Result<(), ApiError> {
    let path = format!("/notifications/threads/{}", thread_id);
    // PATCH with no body. The reqwest builder needs a body type; we
    // use an empty struct to satisfy the generic.
    api_patch_void(app, host, login, &path, &EmptyBody {}).await
}

