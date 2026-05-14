use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

// Map of session_uid -> Child. We hold the Child handle so a cancel_session
// command can call start_kill() to terminate the spawned `claude` process.
#[derive(Default)]
struct ChildRegistry(Mutex<HashMap<String, Child>>);

#[derive(Serialize, Clone)]
struct AssistantPayload {
    session_uid: String,
    text: String,
}

#[derive(Serialize, Clone)]
struct ThinkingPayload {
    session_uid: String,
    text: String,
}

#[derive(Serialize, Clone)]
struct ToolUsePayload {
    session_uid: String,
    tool_name: String,
    input: Value,
}

#[derive(Serialize, Clone)]
struct ToolResultPayload {
    session_uid: String,
    tool_use_id: String,
    success: bool,
}

#[derive(Serialize, Clone)]
struct TokensPayload {
    session_uid: String,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_creation: u64,
}

#[derive(Serialize, Clone)]
struct SystemPayload {
    session_uid: String,
    subtype: String,
    data: Value,
}

#[derive(Serialize, Clone)]
struct ResultPayload {
    session_uid: String,
    session_id: String,
    total_cost_usd: Option<f64>,
    duration_ms: Option<u64>,
    is_error: bool,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
}

#[derive(Serialize, Clone)]
struct ErrorPayload {
    session_uid: String,
    message: String,
}

#[tauri::command]
async fn start_session(
    app: AppHandle,
    session_uid: String,
    prompt: String,
    resume_id: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    effort: Option<String>,
    cwd: Option<String>,
) -> Result<(), String> {
    tokio::spawn(async move {
        let mut cmd = Command::new("claude");
        cmd.arg("--print")
            .arg("--output-format")
            .arg("stream-json")
            .arg("--verbose");

        // Run claude with the user-chosen workspace as its working directory so
        // that relative paths and the implicit pwd match what the user sees in
        // the file tree. We do NOT mutate the Tauri process's own cwd.
        if let Some(w) = cwd.as_deref() {
            if !w.is_empty() {
                cmd.current_dir(w);
            }
        }

        // Grant claude read access to our app-local attachments dir so paste/upload
        // works without prompting the user to approve permissions per file.
        if let Ok(adir) = attachments_dir(&app) {
            cmd.arg("--add-dir").arg(&adir);
        }

        if let Some(m) = model.as_deref() {
            if !m.is_empty() {
                cmd.arg("--model").arg(m);
            }
        }
        if let Some(pm) = permission_mode.as_deref() {
            if !pm.is_empty() && pm != "default" {
                cmd.arg("--permission-mode").arg(pm);
            }
        }
        if let Some(eff) = effort.as_deref() {
            if !eff.is_empty() {
                cmd.arg("--effort").arg(eff);
            }
        }
        if let Some(sid) = resume_id.as_deref() {
            cmd.arg("--resume").arg(sid);
        }

        // Pass the prompt via stdin instead of a positional arg. This avoids the
        // "Input must be provided" error when the prompt is only `@<path>` (which
        // claude expands and leaves no text), and side-steps any concerns about
        // Windows backslashes inside argv.
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: format!(
                            "Failed to spawn `claude`: {} (is the CLI on PATH?)",
                            e
                        ),
                    },
                );
                return;
            }
        };

        // Write the prompt to claude's stdin and close it so claude knows the
        // input is complete. Without closing stdin claude hangs waiting for more.
        if let Some(mut stdin) = child.stdin.take() {
            let prompt_clone = prompt.clone();
            tokio::spawn(async move {
                let _ = stdin.write_all(prompt_clone.as_bytes()).await;
                let _ = stdin.shutdown().await;
            });
        }

        let stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = app.emit(
                    "sdk:error",
                    ErrorPayload {
                        session_uid: session_uid.clone(),
                        message: "Failed to capture claude stdout".to_string(),
                    },
                );
                return;
            }
        };
        let stderr = child.stderr.take();

        // Move the Child into the registry so cancel_session can kill it.
        {
            let registry: tauri::State<ChildRegistry> = app.state();
            let mut map = registry.0.lock().unwrap();
            map.insert(session_uid.clone(), child);
        }

        let stderr_app = app.clone();
        let stderr_uid = session_uid.clone();
        if let Some(stderr) = stderr {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                let mut buf = String::new();
                while let Ok(Some(line)) = lines.next_line().await {
                    buf.push_str(&line);
                    buf.push('\n');
                }
                if !buf.trim().is_empty() {
                    let _ = stderr_app.emit(
                        "sdk:error",
                        ErrorPayload {
                            session_uid: stderr_uid,
                            message: buf,
                        },
                    );
                }
            });
        }

        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let json: Value = match serde_json::from_str(trimmed) {
                Ok(j) => j,
                Err(_) => continue,
            };

            let msg_type = json.get("type").and_then(|v| v.as_str()).unwrap_or("");

            match msg_type {
                "system" => {
                    let subtype = json
                        .get("subtype")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let _ = app.emit(
                        "sdk:system",
                        SystemPayload {
                            session_uid: session_uid.clone(),
                            subtype,
                            data: json,
                        },
                    );
                }
                "assistant" => {
                    let mut text = String::new();
                    let mut thinking = String::new();
                    let mut redacted_thinking = false;
                    if let Some(content) =
                        json.pointer("/message/content").and_then(|v| v.as_array())
                    {
                        for block in content {
                            match block.get("type").and_then(|v| v.as_str()) {
                                Some("tool_use") => {
                                    let tool_name = block
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let input = block
                                        .get("input")
                                        .cloned()
                                        .unwrap_or(Value::Null);
                                    let _ = app.emit(
                                        "sdk:tool_use",
                                        ToolUsePayload {
                                            session_uid: session_uid.clone(),
                                            tool_name,
                                            input,
                                        },
                                    );
                                }
                                Some("text") => {
                                    if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                                        text.push_str(t);
                                    }
                                }
                                Some("thinking") => {
                                    // In `--print` mode, the `thinking` text is usually
                                    // redacted (empty string) and only a signature is
                                    // present. We expose the body if it ever has text,
                                    // and otherwise just flag "Claude reasoned" so the UI
                                    // can show an indicator on the assistant bubble.
                                    let t = block
                                        .get("thinking")
                                        .and_then(|v| v.as_str())
                                        .or_else(|| block.get("text").and_then(|v| v.as_str()));
                                    if let Some(t) = t {
                                        if !t.is_empty() {
                                            thinking.push_str(t);
                                        } else if block.get("signature").is_some() {
                                            redacted_thinking = true;
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    if !thinking.is_empty() {
                        let _ = app.emit(
                            "sdk:thinking",
                            ThinkingPayload {
                                session_uid: session_uid.clone(),
                                text: thinking,
                            },
                        );
                    } else if redacted_thinking {
                        // Tell the frontend that thinking happened but the content is
                        // not exposed by the CLI. The UI will show a small indicator.
                        let _ = app.emit(
                            "sdk:thinking",
                            ThinkingPayload {
                                session_uid: session_uid.clone(),
                                text: "__REDACTED__".to_string(),
                            },
                        );
                    }
                    if !text.is_empty() {
                        let _ = app.emit(
                            "sdk:assistant",
                            AssistantPayload {
                                session_uid: session_uid.clone(),
                                text,
                            },
                        );
                    }

                    // Live token counts: every assistant message includes a usage
                    // snapshot of the current turn. Emit it so the streaming status
                    // bar can update like the CLI's terminal mode does.
                    if let Some(usage) = json.pointer("/message/usage") {
                        let _ = app.emit(
                            "sdk:tokens",
                            TokensPayload {
                                session_uid: session_uid.clone(),
                                input: usage
                                    .get("input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                output: usage
                                    .get("output_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                cache_read: usage
                                    .get("cache_read_input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                                cache_creation: usage
                                    .get("cache_creation_input_tokens")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0),
                            },
                        );
                    }
                }
                "user" => {
                    // Tool result echo: claude --print emits a `user` message whose
                    // content is the result of a previous tool_use. Surface this as
                    // a "tool finished" event so the UI can mark the in-flight tool
                    // call as completed.
                    if let Some(content) =
                        json.pointer("/message/content").and_then(|v| v.as_array())
                    {
                        for block in content {
                            if block.get("type").and_then(|v| v.as_str()) == Some("tool_result")
                            {
                                let tool_use_id = block
                                    .get("tool_use_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let success = !block
                                    .get("is_error")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let _ = app.emit(
                                    "sdk:tool_result",
                                    ToolResultPayload {
                                        session_uid: session_uid.clone(),
                                        tool_use_id,
                                        success,
                                    },
                                );
                            }
                        }
                    }
                }
                "result" => {
                    let session_id = json
                        .get("session_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let total_cost_usd = json.get("total_cost_usd").and_then(|v| v.as_f64());
                    let duration_ms = json.get("duration_ms").and_then(|v| v.as_u64());
                    let is_error = json
                        .get("is_error")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let usage = json.pointer("/usage");
                    let input_tokens =
                        usage.and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64());
                    let output_tokens = usage
                        .and_then(|u| u.get("output_tokens"))
                        .and_then(|v| v.as_u64());
                    let cache_read_input_tokens = usage
                        .and_then(|u| u.get("cache_read_input_tokens"))
                        .and_then(|v| v.as_u64());
                    let cache_creation_input_tokens = usage
                        .and_then(|u| u.get("cache_creation_input_tokens"))
                        .and_then(|v| v.as_u64());
                    let _ = app.emit(
                        "sdk:result",
                        ResultPayload {
                            session_uid: session_uid.clone(),
                            session_id,
                            total_cost_usd,
                            duration_ms,
                            is_error,
                            input_tokens,
                            output_tokens,
                            cache_read_input_tokens,
                            cache_creation_input_tokens,
                        },
                    );
                }
                _ => {}
            }
        }

        // Remove the child from the registry when stdout closes (normal exit OR
        // cancel_session removed and killed it already).
        {
            let registry: tauri::State<ChildRegistry> = app.state();
            let mut map = registry.0.lock().unwrap();
            if let Some(mut child) = map.remove(&session_uid) {
                let _ = child.start_kill();
            }
        }
    });

    Ok(())
}

// Attachments live in Tauri's per-user app-local-data directory
// (`%LOCALAPPDATA%\Glyph\attachments\` on Windows). We grant claude read access via
// `--add-dir` on every invocation, so the user's workspace stays clean and we still
// avoid claude's permission-prompt dance in --print mode.
fn attachments_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    dir.push("attachments");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    Ok(dir)
}

fn timestamp_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[tauri::command]
async fn save_pasted_image(
    app: tauri::AppHandle,
    data: Vec<u8>,
    extension: String,
) -> Result<String, String> {
    let mut dir = attachments_dir(&app)?;
    let ext = if extension.is_empty() {
        "png".to_string()
    } else {
        extension
    };
    dir.push(format!("paste-{}.{}", timestamp_ms(), ext));
    std::fs::write(&dir, &data).map_err(|e| format!("write failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

// Persist the React `sessions` array as JSON in app-local-data so tabs and
// message history survive an app restart. Atomic write via temp + rename so a
// crash during write doesn't leave a corrupt file.
fn state_file_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    dir.push("state.json");
    Ok(dir)
}

#[tauri::command]
async fn load_sessions(app: tauri::AppHandle) -> Result<Value, String> {
    let path = state_file_path(&app)?;
    if !path.exists() {
        return Ok(Value::Array(vec![]));
    }
    let s = std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))?;
    serde_json::from_str::<Value>(&s).map_err(|e| format!("parse failed: {}", e))
}

#[tauri::command]
async fn save_sessions(app: tauri::AppHandle, sessions: Value) -> Result<(), String> {
    let path = state_file_path(&app)?;
    let serialized =
        serde_json::to_string(&sessions).map_err(|e| format!("serialize failed: {}", e))?;
    let mut tmp = path.clone();
    tmp.set_extension("json.tmp");
    std::fs::write(&tmp, serialized).map_err(|e| format!("write failed: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

// Workspace persistence. Stored as a plain UTF-8 file so it is independent of
// the sessions blob and survives schema changes there.
fn workspace_file_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    dir.push("workspace.txt");
    Ok(dir)
}

#[tauri::command]
async fn load_workspace(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = workspace_file_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let s = std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))?;
    let trimmed = s.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    // Don't return a stale path that no longer exists on disk.
    if !std::path::Path::new(&trimmed).is_dir() {
        return Ok(None);
    }
    Ok(Some(trimmed))
}

#[tauri::command]
async fn save_workspace(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let file = workspace_file_path(&app)?;
    let mut tmp = file.clone();
    tmp.set_extension("txt.tmp");
    std::fs::write(&tmp, path).map_err(|e| format!("write failed: {}", e))?;
    std::fs::rename(&tmp, &file).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

// Open the OS file manager. If `select` is true and the path is a file, the
// file is highlighted inside its parent folder (Windows: `explorer /select,`,
// macOS: `open -R`). Otherwise the directory itself is opened.
#[tauri::command]
async fn reveal_in_file_manager(path: String, select: bool) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer.exe");
        if select && p.is_file() {
            // `explorer.exe /select,<path>` highlights a file inside its
            // parent. Rust's standard `arg()` would wrap the whole token in
            // quotes (`"/select,C:\foo"`) which explorer mis-parses and
            // silently opens Documents instead. Use `raw_arg` and quote ONLY
            // the path so it becomes `/select,"C:\foo"`.
            cmd.raw_arg(format!("/select,\"{}\"", path));
        } else {
            cmd.raw_arg(format!("\"{}\"", path));
        }
        // explorer.exe returns a non-zero exit code even on success; ignore it.
        let _ = cmd.spawn().map_err(|e| format!("explorer failed: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if select && p.is_file() {
            cmd.arg("-R").arg(&path);
        } else {
            cmd.arg(&path);
        }
        cmd.spawn().map_err(|e| format!("open failed: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // xdg-open doesn't have a select-and-highlight equivalent; fall back to
        // opening the parent directory.
        let target = if select && p.is_file() {
            p.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| p.to_path_buf())
        } else {
            p.to_path_buf()
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
        Ok(())
    }
}

// Open a path with the OS's default application — equivalent to double-clicking
// it in the native file manager. Text files open in the default editor, images
// in the image viewer, etc.
#[tauri::command]
async fn open_with_default_app(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("path does not exist: {}", path));
    }

    #[cfg(target_os = "windows")]
    {
        // `cmd /c start "" "<path>"` — the empty quoted string is the title
        // argument that `start` requires, otherwise the path is mis-parsed as
        // the title. Detached so the spawned app doesn't tie its lifetime to
        // Glyph.
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &path])
            .spawn()
            .map_err(|e| format!("start failed: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("open failed: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("xdg-open failed: {}", e))?;
        Ok(())
    }
}

#[derive(Serialize, Clone)]
struct FsEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[tauri::command]
async fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("read failed: {}", e))
}

#[tauri::command]
async fn write_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("write failed: {}", e))
}

#[tauri::command]
async fn delete_path(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("Path doesn't exist: {}", path));
    }
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| format!("delete dir failed: {}", e))?;
    } else {
        std::fs::remove_file(p).map_err(|e| format!("delete failed: {}", e))?;
    }
    Ok(())
}

// Move a file/folder into our app-local trash dir. Used by the "Delete" context
// menu so the user can Undo. Returns the absolute path of the trashed copy.
#[tauri::command]
async fn move_to_trash(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("Path doesn't exist: {}", path));
    }
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app data dir: {}", e))?;
    dir.push("trash");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir trash failed: {}", e))?;
    let name = p
        .file_name()
        .ok_or_else(|| "Invalid path".to_string())?
        .to_string_lossy()
        .to_string();
    dir.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::rename(&p, &dir).map_err(|e| format!("trash move failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

// Given a desired destination path, return a path that doesn't already exist.
// If the original is free, returns it unchanged. Otherwise appends " (1)",
// " (2)", etc. to the file stem to find a free slot. Used by the paste / move
// flows to avoid overwriting existing files.
#[tauri::command]
async fn unique_destination(path: String) -> Result<String, String> {
    let target = std::path::PathBuf::from(&path);
    if !target.exists() {
        return Ok(path);
    }
    let parent = target.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for i in 1..10_000 {
        let candidate = parent.join(format!("{} ({}){}", stem, i, ext));
        if !candidate.exists() {
            return Ok(candidate.to_string_lossy().to_string());
        }
    }
    Err("Could not find a unique destination after 10000 attempts".to_string())
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("mkdir failed: {}", e))?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            std::fs::copy(&src_path, &dst_path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn copy_path(source: String, destination: String) -> Result<(), String> {
    let src = std::path::PathBuf::from(&source);
    let dst = std::path::PathBuf::from(&destination);
    if !src.exists() {
        return Err(format!("Source doesn't exist: {}", source));
    }
    if dst.exists() {
        return Err(format!("Destination already exists: {}", destination));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    if src.is_dir() {
        copy_dir_recursive(&src, &dst)?;
    } else {
        std::fs::copy(&src, &dst).map_err(|e| format!("copy failed: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn rename_path(old_path: String, new_path: String) -> Result<(), String> {
    if std::path::Path::new(&new_path).exists() {
        return Err(format!("Destination already exists: {}", new_path));
    }
    if let Some(parent) = std::path::Path::new(&new_path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    std::fs::rename(&old_path, &new_path).map_err(|e| format!("rename failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn create_folder(path: String) -> Result<(), String> {
    if std::path::Path::new(&path).exists() {
        return Err(format!("Folder already exists: {}", path));
    }
    std::fs::create_dir_all(&path).map_err(|e| format!("create folder failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn create_file(path: String) -> Result<(), String> {
    // Refuse to overwrite an existing file — caller should call write_file
    // explicitly if that's the intent.
    if std::path::Path::new(&path).exists() {
        return Err(format!("File already exists: {}", path));
    }
    // Ensure parent dir exists.
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {}", e))?;
    }
    std::fs::write(&path, "").map_err(|e| format!("create failed: {}", e))?;
    Ok(())
}

#[tauri::command]
async fn get_cwd() -> Result<String, String> {
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_directory(path: String) -> Result<Vec<FsEntry>, String> {
    let p = std::path::PathBuf::from(&path);
    let read = std::fs::read_dir(&p).map_err(|e| format!("read_dir failed: {}", e))?;
    let mut entries: Vec<FsEntry> = Vec::new();
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // Skip dot-files and heavy build/dep dirs by default. We can add a
        // user-toggleable "show hidden" later.
        if name.starts_with('.') {
            continue;
        }
        if matches!(
            name.as_str(),
            "node_modules" | "target" | "dist" | "build" | ".next" | ".turbo"
        ) {
            continue;
        }
        let is_dir = entry
            .file_type()
            .map(|t| t.is_dir())
            .unwrap_or(false);
        entries.push(FsEntry {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
        });
    }
    // Folders first, then files; both alphabetical (case-insensitive).
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

// Save a file dropped via HTML5 drag-drop (we receive bytes + original name)
// into the attachments dir. Used because, with `dragDropEnabled: false`, we lose
// absolute paths for OS drops — we save the bytes and reference our copy.
#[tauri::command]
async fn save_dropped_file(
    app: tauri::AppHandle,
    name: String,
    data: Vec<u8>,
) -> Result<String, String> {
    let mut dir = attachments_dir(&app)?;
    dir.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::write(&dir, &data).map_err(|e| format!("write failed: {}", e))?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
async fn copy_attachment(app: tauri::AppHandle, source: String) -> Result<String, String> {
    let src = std::path::PathBuf::from(&source);
    let name = src
        .file_name()
        .ok_or_else(|| "Invalid file name".to_string())?
        .to_string_lossy()
        .to_string();
    let mut dst = attachments_dir(&app)?;
    dst.push(format!("{}-{}", timestamp_ms(), name));
    std::fs::copy(&src, &dst).map_err(|e| format!("copy failed: {}", e))?;
    Ok(dst.to_string_lossy().to_string())
}

#[tauri::command]
async fn cancel_session(app: AppHandle, session_uid: String) -> Result<(), String> {
    let child_opt = {
        let registry: tauri::State<ChildRegistry> = app.state();
        let mut map = registry.0.lock().unwrap();
        map.remove(&session_uid)
    };
    if let Some(mut child) = child_opt {
        let _ = child.start_kill();
        // Tell the frontend explicitly so it can flip isStreaming even if no result
        // message arrives (kill terminates the CLI before it emits a result).
        let _ = app.emit(
            "sdk:cancelled",
            ErrorPayload {
                session_uid,
                message: "Cancelled by user".to_string(),
            },
        );
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(ChildRegistry::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_session,
            cancel_session,
            save_pasted_image,
            save_dropped_file,
            copy_attachment,
            load_sessions,
            save_sessions,
            load_workspace,
            save_workspace,
            reveal_in_file_manager,
            open_with_default_app,
            get_cwd,
            list_directory,
            read_file,
            write_file,
            create_file,
            create_folder,
            delete_path,
            rename_path,
            copy_path,
            move_to_trash,
            unique_destination
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
