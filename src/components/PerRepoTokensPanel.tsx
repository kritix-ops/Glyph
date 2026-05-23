// Per-repo fine-grained PAT panel inside Settings -> GitHub.
//
// Stores a user-generated, per-repo fine-grained PAT in the OS
// keyring under (host, account, remote_url). Sessions bound to that
// (account, repo) pair pick the stored PAT up automatically; the
// alternative is the account-wide gh OAuth token, which has a much
// larger blast radius.
//
// We deliberately do NOT enumerate stored entries (the keyring crate
// does not expose a portable list-all on all platforms, and an index
// stored in settings.json would drift from the keyring whenever the
// user touches it via OS tooling). Instead this panel is an add /
// replace / remove form, with a "is stored?" check the user can run
// any time by typing in the account + repo URL.
//
// Security shape: the PAT input is a password field; we never log
// the PAT value (only its length on save). Reads happen exclusively
// on the spawn path - this UI cannot retrieve a stored PAT.
//
// _plans/2026-05-23-github-management.md Phase F.

import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'

interface GhAccountRow {
  host: string
  login: string
  active: boolean
  tokenSource: string
  scopes: string
  gitProtocol: string
  state: string
}

interface Props {
  accounts: GhAccountRow[]
}

// Probe for a stored fgpat. Returns null if either field is empty
// (the user has not yet typed enough to check).
async function probeStored(
  host: string,
  accountLogin: string,
  remoteUrl: string
): Promise<boolean | null> {
  if (!host || !accountLogin || !remoteUrl) return null
  try {
    return await invoke<boolean>('glyph_github_has_fgpat', {
      host,
      accountLogin,
      remoteUrl,
    })
  } catch (e) {
    console.warn('[glyph github fgpat] probe error', String(e))
    return null
  }
}

// Normalize a user-pasted repo URL to the canonical
// `https://<host>/<owner>/<repo>` form. We strip a trailing slash,
// strip `.git`, and pick the scheme up from the host (always https).
function canonicalRemoteUrl(input: string, host: string): string {
  const trimmed = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
  if (!trimmed) return ''
  // owner/repo shorthand: prefix with the host.
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(trimmed)) {
    return `https://${host}/${trimmed}`
  }
  // Already a URL? Force https and the host the user picked.
  try {
    const url = new URL(trimmed)
    return `https://${url.hostname}${url.pathname}`
  } catch {
    return trimmed
  }
}

export function PerRepoTokensPanel({ accounts }: Props) {
  const { t: tr } = useTranslation(['github', 'common'])
  const [host, setHost] = useState(accounts[0]?.host ?? 'github.com')
  const [accountLogin, setAccountLogin] = useState(accounts[0]?.login ?? '')
  const [repoInput, setRepoInput] = useState('')
  const [pat, setPat] = useState('')
  const [stored, setStored] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const remoteUrl = canonicalRemoteUrl(repoInput, host)

  // Re-probe whenever any of the keys change.
  useEffect(() => {
    setFeedback(null)
    setError(null)
    let cancelled = false
    void (async () => {
      const result = await probeStored(host, accountLogin, remoteUrl)
      if (!cancelled) setStored(result)
    })()
    return () => {
      cancelled = true
    }
  }, [host, accountLogin, remoteUrl])

  // Keep the account selector aligned with the picked host.
  useEffect(() => {
    const onSameHost = accounts.filter((a) => a.host === host)
    if (!onSameHost.some((a) => a.login === accountLogin)) {
      setAccountLogin(onSameHost[0]?.login ?? '')
    }
  }, [host, accounts, accountLogin])

  const handleSave = useCallback(async () => {
    if (!host || !accountLogin || !remoteUrl || !pat.trim()) return
    console.info('[glyph github fgpat] save', {
      host,
      accountLogin,
      remoteUrl,
      pat_len: pat.length,
    })
    setBusy('save')
    setError(null)
    setFeedback(null)
    try {
      await invoke('glyph_github_set_fgpat', {
        host,
        accountLogin,
        remoteUrl,
        pat,
      })
      setStored(true)
      setPat('')
      setFeedback(tr('fgpat.savedFeedback'))
    } catch (e) {
      console.warn('[glyph github fgpat] save error', String(e))
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [host, accountLogin, remoteUrl, pat, tr])

  const handleDelete = useCallback(async () => {
    if (!host || !accountLogin || !remoteUrl) return
    console.info('[glyph github fgpat] delete', { host, accountLogin, remoteUrl })
    setBusy('delete')
    setError(null)
    setFeedback(null)
    try {
      await invoke('glyph_github_delete_fgpat', {
        host,
        accountLogin,
        remoteUrl,
      })
      setStored(false)
      setFeedback(tr('fgpat.deletedFeedback'))
    } catch (e) {
      console.warn('[glyph github fgpat] delete error', String(e))
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [host, accountLogin, remoteUrl, tr])

  const hosts = Array.from(new Set(accounts.map((a) => a.host)))
  const accountsOnHost = accounts.filter((a) => a.host === host)

  return (
    <section className="flex flex-col gap-3 pt-4 mt-2 border-t border-default">
      <header>
        <h3 className="text-sm font-semibold text-fg-1 mb-1">
          {tr('fgpat.title')}
        </h3>
        <p className="text-xs text-fg-2 leading-relaxed">
          {tr('fgpat.subtitle')}
        </p>
      </header>

      <div className="flex flex-col gap-2 px-4 py-3 rounded-lg border border-default bg-surface-1">
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-fg-3">{tr('fgpat.hostLabel')}</label>
            <select
              value={host}
              onChange={(e) => setHost(e.target.value)}
              dir="ltr"
              className="px-2 py-1 rounded border border-default bg-surface-0 text-fg-1 text-xs font-mono"
            >
              {hosts.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-fg-3">
              {tr('fgpat.accountLabel')}
            </label>
            <select
              value={accountLogin}
              onChange={(e) => setAccountLogin(e.target.value)}
              dir="ltr"
              className="px-2 py-1 rounded border border-default bg-surface-0 text-fg-1 text-xs font-mono"
            >
              {accountsOnHost.map((a) => (
                <option key={a.login} value={a.login}>
                  {a.login}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] text-fg-3">{tr('fgpat.repoLabel')}</label>
          <input
            type="text"
            value={repoInput}
            onChange={(e) => setRepoInput(e.target.value)}
            placeholder={tr('fgpat.repoPlaceholder')}
            dir="ltr"
            className="px-2 py-1 rounded border border-default bg-surface-0 text-fg-1 text-xs font-mono"
          />
          {remoteUrl && (
            <p className="text-[10px] text-fg-3" dir="ltr">
              ג†’ {remoteUrl}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] text-fg-3">{tr('fgpat.patLabel')}</label>
          <input
            type="password"
            value={pat}
            onChange={(e) => setPat(e.target.value)}
            placeholder={tr('fgpat.patPlaceholder')}
            dir="ltr"
            autoComplete="off"
            className="px-2 py-1 rounded border border-default bg-surface-0 text-fg-1 text-xs font-mono"
          />
          <p className="text-[10px] text-fg-3 leading-relaxed">
            {tr('fgpat.patNote')}
          </p>
        </div>

        {stored === true && pat.length === 0 && (
          <div className="px-2 py-1.5 rounded bg-surface-2 border border-default text-[11px] text-fg-1">
            {tr('fgpat.alreadyStored')}
          </div>
        )}

        {feedback && (
          <div className="px-2 py-1.5 rounded bg-accent/10 border border-accent/40 text-[11px] text-fg-1">
            {feedback}
          </div>
        )}
        {error && (
          <div className="px-2 py-1.5 rounded border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          {stored === true && (
            <button
              onClick={handleDelete}
              disabled={busy !== null}
              className="px-3 py-1 text-xs rounded border border-default bg-surface-0 hover:bg-surface-2 text-fg-1 disabled:opacity-40"
            >
              {busy === 'delete' ? 'ג€¦' : tr('fgpat.remove')}
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={
              busy !== null ||
              !host ||
              !accountLogin ||
              !remoteUrl ||
              !pat.trim()
            }
            className="px-3 py-1 text-xs rounded bg-accent text-accent-fg hover:opacity-90 disabled:opacity-40"
          >
            {busy === 'save'
              ? 'ג€¦'
              : stored
              ? tr('fgpat.replace')
              : tr('fgpat.save')}
          </button>
        </div>
      </div>
    </section>
  )
}
