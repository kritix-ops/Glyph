import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import CodeMirror from '@uiw/react-codemirror'
import { vscodeLight } from '@uiw/codemirror-theme-vscode'
import { javascript } from '@codemirror/lang-javascript'
import { json as cmJson } from '@codemirror/lang-json'
import { markdown as cmMarkdown } from '@codemirror/lang-markdown'
import { rust as cmRust } from '@codemirror/lang-rust'
import { python as cmPython } from '@codemirror/lang-python'
import { html as cmHtml } from '@codemirror/lang-html'
import { css as cmCss } from '@codemirror/lang-css'

// Map file extension → CodeMirror language extension. Returns null when we don't
// have a parser for the language; CodeMirror still renders the file, just
// without syntax highlighting.
function getLanguageExtension(filename: string) {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return javascript({ jsx: true })
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return javascript({ jsx: true, typescript: true })
    case 'json':
    case 'jsonc':
      return cmJson()
    case 'md':
    case 'mdx':
    case 'markdown':
      return cmMarkdown()
    case 'rs':
      return cmRust()
    case 'py':
    case 'pyi':
      return cmPython()
    case 'html':
    case 'htm':
    case 'xhtml':
      return cmHtml()
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return cmCss()
    default:
      return null
  }
}

type Role = 'user' | 'assistant' | 'thinking' | 'tool'
type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

interface Attachment {
  uid: string
  path: string        // absolute path on disk; what we pass to claude as @path
  name: string        // display name (filename)
  kind: 'image' | 'video' | 'file'
  previewUrl?: string // blob URL or asset:// URL for image/video thumbnails
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v|ogv)$/i
function detectFileKind(name: string): Attachment['kind'] {
  if (IMAGE_EXT_RE.test(name)) return 'image'
  if (VIDEO_EXT_RE.test(name)) return 'video'
  return 'file'
}

interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheCreation: number
}

interface ChatMessage {
  id: string
  role: Role
  text: string
  cost?: number
  tokens?: TokenUsage
  durationMs?: number
  attachments?: Attachment[]
  // True when this is a user message queued behind a still-streaming turn.
  // The bubble is rendered faded with a "ממתין בתור" indicator until the queue
  // drain effect actually fires it (at which point a fresh non-pending bubble
  // takes its place).
  pending?: boolean
  tool?: {
    name: string
    input: Record<string, unknown>
    status: 'running' | 'done' | 'error'
  }
}

interface Session {
  uid: string
  claudeSessionId: string | null
  title: string
  messages: ChatMessage[]
  totalCost: number
  totalTokens: TokenUsage
  model: string
  selectedModel: string | null
  permissionMode: PermissionMode
  effort: Effort | null
  isStreaming: boolean
  error: string | null
  // FIFO queue: messages submitted while a previous response was still streaming.
  queue: Array<{ text: string; attachments: Attachment[] }>
  slashCommands: string[]
  streamStartedAt: number | null
  // Live token counts for the current in-flight turn. Updated as assistant
  // messages arrive; cleared on result/cancel.
  liveTokens: TokenUsage | null
}

const HEBREW_RE = /[֐-׿]/
function detectDir(text: string): 'rtl' | 'ltr' {
  return HEBREW_RE.test(text) ? 'rtl' : 'ltr'
}

function extractText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (typeof node === 'object' && 'props' in node) {
    return extractText((node as { props: { children?: ReactNode } }).props.children)
  }
  return ''
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function newSession(index: number): Session {
  return {
    uid: crypto.randomUUID(),
    claudeSessionId: null,
    title: `שיחה ${index}`,
    messages: [],
    totalCost: 0,
    totalTokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    model: '—',
    selectedModel: null,
    // acceptEdits as default so tool calls (WebSearch, WebFetch, Read, Edit) run
    // without a per-call permission prompt — those prompts don't work in --print
    // mode. Users can switch to "Default" for stricter per-action confirmation.
    permissionMode: 'acceptEdits',
    effort: null,
    isStreaming: false,
    error: null,
    queue: [],
    slashCommands: [],
    streamStartedAt: null,
    liveTokens: null,
  }
}

const MODEL_CHOICES: Array<{ value: string; label: string }> = [
  { value: '', label: 'ברירת מחדל' },
  { value: 'opus', label: 'Opus (current)' },
  { value: 'claude-opus-4-7', label: 'Opus 4.7' },
  { value: 'claude-opus-4-7[1m]', label: 'Opus 4.7 · 1M context' },
  { value: 'sonnet', label: 'Sonnet (current)' },
  { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { value: 'haiku', label: 'Haiku (current)' },
  { value: 'claude-haiku-4-5', label: 'Haiku 4.5' },
]

// Matches the 5 modes in Claude Code's mode picker (the icons + friendly labels).
// We map them to the CLI's `--permission-mode` values internally.
const PERMISSION_CHOICES: Array<{
  value: PermissionMode
  icon: string
  label: string
  description: string
}> = [
  {
    value: 'default',
    icon: '✋',
    label: 'Ask before edits',
    description: 'אישור לכל פעולה (חוסם כלים ב--print)',
  },
  {
    value: 'acceptEdits',
    icon: '✏️',
    label: 'Edit automatically',
    description: 'עריכות וכלי קריאה אוטומטית',
  },
  {
    value: 'plan',
    icon: '📋',
    label: 'Plan mode',
    description: 'תכנון בלבד, ללא ביצוע',
  },
  {
    value: 'auto',
    icon: '⚡',
    label: 'Auto mode',
    description: 'Claude בוחר את ההרשאות המתאימות לכל משימה',
  },
  {
    value: 'bypassPermissions',
    icon: '🔓',
    label: 'Bypass permissions',
    description: 'ביצוע כל הפעולות ללא אישור',
  },
]

// `--effort` controls how hard Claude thinks before responding. null = default.
const EFFORT_CHOICES: Array<{ value: Effort | null; label: string }> = [
  { value: null, label: 'Default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
]

function AttachmentChip({
  attachment,
  size = 'md',
  onRemove,
}: {
  attachment: Attachment
  size?: 'sm' | 'md'
  onRemove?: () => void
}) {
  const dim = size === 'sm' ? 'w-12 h-12' : 'w-16 h-16'
  const renderPreview = () => {
    if (attachment.kind === 'image' && attachment.previewUrl) {
      return (
        <img
          src={attachment.previewUrl}
          alt=""
          className={`${dim} object-cover rounded`}
        />
      )
    }
    if (attachment.kind === 'video' && attachment.previewUrl) {
      return (
        <video
          src={attachment.previewUrl}
          preload="metadata"
          muted
          className={`${dim} object-cover rounded bg-black`}
        />
      )
    }
    const icon =
      attachment.kind === 'image' ? '🖼️' : attachment.kind === 'video' ? '🎬' : '📄'
    return (
      <div
        className={`${dim} flex items-center justify-center rounded bg-white border border-gray-200 text-2xl`}
      >
        {icon}
      </div>
    )
  }
  return (
    <div
      dir="ltr"
      className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-1.5 text-xs font-mono"
      title={attachment.path}
    >
      {renderPreview()}
      <div className="flex flex-col min-w-0 max-w-[140px]">
        <span className="truncate text-gray-900">{attachment.name}</span>
        <span className="truncate text-gray-400 text-[10px]">{attachment.kind}</span>
      </div>
      {onRemove && (
        <button
          onClick={onRemove}
          className="text-gray-400 hover:text-red-600 px-1 leading-none"
          aria-label="Remove attachment"
        >
          ×
        </button>
      )}
    </div>
  )
}

function UserBubble({ message }: { message: ChatMessage }) {
  const overallDir = detectDir(message.text)
  const lines = message.text.split('\n')
  const lineAlign: 'right' | 'left' = overallDir === 'rtl' ? 'right' : 'left'
  const pending = message.pending === true
  return (
    <div dir="rtl" className="flex justify-start">
      <div
        dir={overallDir}
        className={`max-w-2xl rounded-2xl px-4 py-3 text-[15px] leading-relaxed text-white relative ${
          pending ? 'bg-blue-400 opacity-70' : 'bg-blue-600'
        }`}
      >
        {pending && (
          <div
            dir="rtl"
            className="text-[11px] font-semibold mb-1 opacity-90 flex items-center gap-1.5"
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-white/80 animate-pulse" />
            <span>ממתין בתור</span>
          </div>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div dir="ltr" className="flex flex-wrap gap-2 mb-2">
            {message.attachments.map((a) => (
              <AttachmentChip key={a.uid} attachment={a} size="sm" />
            ))}
          </div>
        )}
        {message.text &&
          lines.map((line, i) => (
            <div
              key={i}
              dir={detectDir(line)}
              className="whitespace-pre-wrap"
              style={{ textAlign: lineAlign }}
            >
              {line || ' '}
            </div>
          ))}
      </div>
    </div>
  )
}

function AssistantBubble({ message }: { message: ChatMessage }) {
  const overallDir = detectDir(message.text)
  const textAlign: 'right' | 'left' = overallDir === 'rtl' ? 'right' : 'left'
  return (
    <div dir="rtl" className="flex justify-end">
      <div
        dir={overallDir}
        className="max-w-2xl rounded-2xl px-4 py-3 text-[15px] leading-relaxed bg-white text-gray-900 border border-gray-200 shadow-sm"
        style={{ textAlign }}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            pre: ({ children }) => (
              <pre
                dir="ltr"
                className="my-2 overflow-x-auto rounded-lg bg-gray-100 p-3 text-[13px] font-mono leading-relaxed text-gray-900"
                style={{ textAlign: 'left' }}
              >
                {children}
              </pre>
            ),
            code: ({ className, children }) => {
              const isFenced = className?.startsWith('language-') ?? false
              if (isFenced) {
                return (
                  <code className={className} dir="ltr">
                    {children}
                  </code>
                )
              }
              return (
                <code
                  dir="ltr"
                  className="rounded bg-gray-100 px-1 py-0.5 text-[13px] font-mono text-gray-900"
                >
                  {children}
                </code>
              )
            },
            p: ({ children }) => {
              const t = extractText(children)
              const pDir = detectDir(t)
              return (
                <p
                  dir={pDir}
                  className="my-2 first:mt-0 last:mb-0"
                  style={{ textAlign: pDir === 'rtl' ? 'right' : 'left' }}
                >
                  {children}
                </p>
              )
            },
            ul: ({ children }) => (
              <ul className="my-2 list-disc ms-5 space-y-1">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="my-2 list-decimal ms-5 space-y-1">{children}</ol>
            ),
            li: ({ children }) => {
              const t = extractText(children)
              const liDir = detectDir(t)
              return (
                <li
                  dir={liDir}
                  style={{ textAlign: liDir === 'rtl' ? 'right' : 'left' }}
                >
                  {children}
                </li>
              )
            },
            h1: ({ children }) => (
              <h1 className="text-xl font-semibold my-3 first:mt-0">{children}</h1>
            ),
            h2: ({ children }) => (
              <h2 className="text-lg font-semibold my-3 first:mt-0">{children}</h2>
            ),
            h3: ({ children }) => (
              <h3 className="text-base font-semibold my-2 first:mt-0">{children}</h3>
            ),
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                dir="ltr"
                className="text-blue-600 underline hover:text-blue-800"
              >
                {children}
              </a>
            ),
            strong: ({ children }) => (
              <strong className="font-semibold">{children}</strong>
            ),
            em: ({ children }) => <em className="italic">{children}</em>,
            blockquote: ({ children }) => (
              <blockquote
                className="my-2 border-s-4 border-gray-300 ps-3 text-gray-700"
                style={{ textAlign }}
              >
                {children}
              </blockquote>
            ),
            hr: () => <hr className="my-3 border-gray-200" />,
            table: ({ children }) => (
              <div className="my-2 overflow-x-auto">
                <table className="text-sm border-collapse" dir="ltr">
                  {children}
                </table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border border-gray-300 px-2 py-1 bg-gray-50 font-semibold text-left">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border border-gray-300 px-2 py-1">{children}</td>
            ),
          }}
        >
          {message.text}
        </ReactMarkdown>
        {message.cost !== undefined && (
          <div
            dir="ltr"
            className="mt-2 text-[11px] font-mono opacity-50"
            style={{ textAlign: overallDir === 'rtl' ? 'left' : 'right' }}
          >
            ${message.cost.toFixed(4)}
          </div>
        )}
      </div>
    </div>
  )
}

function ThinkingBubble({ message }: { message: ChatMessage }) {
  const isRedacted = message.text === '__REDACTED__'
  const [open, setOpen] = useState(false)
  const overallDir = detectDir(message.text)
  const preview = isRedacted
    ? '(התוכן לא חשוף ב-CLI כשמשתמשים ב--print)'
    : message.text.slice(0, 80).replace(/\s+/g, ' ').trim()

  return (
    <div dir="rtl" className="flex justify-end">
      <details
        open={open}
        onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
        className="max-w-2xl w-full rounded-2xl border border-dashed border-gray-300 bg-gray-50 text-gray-600"
      >
        <summary
          dir="rtl"
          className="cursor-pointer select-none px-4 py-2 text-xs flex items-center gap-2 hover:bg-gray-100 rounded-2xl"
        >
          <span className="text-gray-400">💭</span>
          <span className="font-semibold">{isRedacted ? 'חשיבה (מקוצרת)' : 'חשיבה'}</span>
          {!open && (
            <span
              dir={overallDir}
              className="truncate flex-1 text-gray-500"
              style={{ textAlign: overallDir === 'rtl' ? 'right' : 'left' }}
            >
              {preview}
              {!isRedacted && message.text.length > 80 ? '…' : ''}
            </span>
          )}
          <span className="text-gray-400 text-[10px]">{open ? '▼' : '◀'}</span>
        </summary>
        <div
          dir="rtl"
          className="px-4 py-3 text-[13px] leading-relaxed border-t border-dashed border-gray-300"
        >
          {isRedacted ? (
            <div className="text-gray-500 space-y-1">
              <p>
                Claude השתמש בחשיבה מורחבת לפני שענה. בגרסה זו של ה-CLI, התוכן עצמו לא
                מועבר דרך <code dir="ltr" className="font-mono">--output-format stream-json</code>{' '}
                — רק חתימה מוצפנת לאימות.
              </p>
              <p className="text-gray-400">
                כדי לראות חשיבה גלויה צריך מצב אינטראקטיבי (PTY) של Claude Code — זה
                מתוכנן בשלב 2 של Glyph.
              </p>
            </div>
          ) : (
            <div
              dir={overallDir}
              className="italic whitespace-pre-wrap"
              style={{ textAlign: overallDir === 'rtl' ? 'right' : 'left' }}
            >
              {message.text}
            </div>
          )}
        </div>
      </details>
    </div>
  )
}

// Compact inline indicator for a tool call. While running it shows a spinner;
// after the result arrives it flips to ✓ or ✗ depending on success.
function ToolBubble({ message }: { message: ChatMessage }) {
  const tool = message.tool
  if (!tool) return null
  const status = tool.status
  const icon =
    status === 'running' ? '⏳' : status === 'done' ? '✓' : '✗'
  const color =
    status === 'running'
      ? 'text-amber-700 bg-amber-50 border-amber-200'
      : status === 'done'
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : 'text-red-700 bg-red-50 border-red-200'
  const summary = (() => {
    const i = tool.input
    if (tool.name === 'WebSearch' && typeof i.query === 'string') return i.query
    if (tool.name === 'WebFetch' && typeof i.url === 'string') return i.url
    if (
      (tool.name === 'Read' || tool.name === 'Edit' || tool.name === 'Write') &&
      typeof i.file_path === 'string'
    )
      return i.file_path
    if (tool.name === 'Bash' && typeof i.command === 'string') return i.command
    if (tool.name === 'Grep' && typeof i.pattern === 'string') return i.pattern
    return ''
  })()
  return (
    <div dir="rtl" className="flex justify-end">
      <div
        dir="ltr"
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-mono max-w-2xl ${color}`}
      >
        <span className={status === 'running' ? 'animate-pulse' : ''}>{icon}</span>
        <span className="font-semibold">{tool.name}</span>
        {summary && (
          <span className="truncate text-gray-600 max-w-[400px]">{summary}</span>
        )}
      </div>
    </div>
  )
}

function ChatBubble({ message }: { message: ChatMessage }) {
  if (message.role === 'thinking') return <ThinkingBubble message={message} />
  if (message.role === 'tool') return <ToolBubble message={message} />
  return message.role === 'user' ? (
    <UserBubble message={message} />
  ) : (
    <AssistantBubble message={message} />
  )
}

interface TabStripProps {
  sessions: Session[]
  activeUid: string
  onSelect: (uid: string) => void
  onNew: () => void
  onClose: (uid: string) => void
}

function TabStrip({ sessions, activeUid, onSelect, onNew, onClose }: TabStripProps) {
  return (
    <div
      dir="rtl"
      className="flex items-stretch bg-gray-100 border-b border-gray-200 overflow-x-auto"
    >
      {sessions.map((s) => {
        const isActive = s.uid === activeUid
        const isBypass = s.permissionMode === 'bypassPermissions'
        return (
          <div
            key={s.uid}
            onClick={() => onSelect(s.uid)}
            className={`group cursor-pointer flex items-center gap-2 px-3 py-2 border-l border-gray-200 text-sm shrink-0 max-w-[200px] ${
              isActive
                ? 'bg-white text-gray-900'
                : 'text-gray-600 hover:bg-gray-50'
            } ${isBypass ? 'border-t-2 border-t-red-500' : ''}`}
          >
            {s.isStreaming && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
            )}
            {isBypass && (
              <span title="Bypass mode active" className="text-red-600 text-xs shrink-0">
                ⚠
              </span>
            )}
            <span className="truncate" dir={detectDir(s.title)}>
              {s.title}
            </span>
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation()
                onClose(s.uid)
              }}
              className="opacity-40 hover:opacity-100 hover:text-red-600 shrink-0 px-1 leading-none"
              aria-label="Close tab"
            >
              ×
            </span>
          </div>
        )
      })}
      <button
        onClick={onNew}
        className="px-3 py-2 text-gray-500 hover:text-gray-900 hover:bg-gray-50 border-l border-gray-200 text-sm"
        aria-label="New session"
      >
        + שיחה חדשה
      </button>
    </div>
  )
}

interface StatusBarProps {
  active: Session | undefined
  cwd: string | null
  onChooseWorkspace: () => void
  onWorkspaceContextMenu: (x: number, y: number) => void
  onWorkspaceDoubleClick: () => void
  renaming: boolean
  onRenameCommit: (newName: string) => void
  onRenameCancel: () => void
}

function StatusBar({
  active,
  cwd,
  onChooseWorkspace,
  onWorkspaceContextMenu,
  onWorkspaceDoubleClick,
  renaming,
  onRenameCommit,
  onRenameCancel,
}: StatusBarProps) {
  const t = active?.totalTokens
  const totalTokens = t ? t.input + t.output + t.cacheRead + t.cacheCreation : 0
  const workspaceName = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : null
  const [draft, setDraft] = useState(workspaceName ?? '')
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (renaming) {
      setDraft(workspaceName ?? '')
      // Focus + select-all after render so the user can immediately type.
      queueMicrotask(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [renaming, workspaceName])
  return (
    <header
      dir="ltr"
      className="border-b border-gray-200 bg-white px-6 py-2 flex items-center justify-between text-sm"
    >
      <div className="flex items-center gap-3">
        <span className="font-semibold text-gray-900">Glyph</span>
        <span className="text-gray-400">·</span>
        {renaming && workspaceName ? (
          <span className="flex items-center gap-1">
            <span aria-hidden className="text-gray-400">📁</span>
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const trimmed = draft.trim()
                  if (!trimmed || trimmed === workspaceName) {
                    onRenameCancel()
                  } else {
                    onRenameCommit(trimmed)
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onRenameCancel()
                }
              }}
              onBlur={() => onRenameCancel()}
              className="border border-gray-300 rounded px-1.5 py-0.5 text-sm font-mono w-48 focus:outline-none focus:border-indigo-500"
            />
          </span>
        ) : (
          <button
            type="button"
            onClick={onChooseWorkspace}
            onDoubleClick={(e) => {
              e.preventDefault()
              if (workspaceName) onWorkspaceDoubleClick()
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              onWorkspaceContextMenu(e.clientX, e.clientY)
            }}
            title={
              cwd
                ? `${cwd}\n(click to switch · double-click to rename · right-click for more)`
                : 'Choose workspace'
            }
            className="text-gray-600 hover:text-gray-900 hover:underline truncate max-w-xs flex items-center gap-1"
          >
            <span aria-hidden className="text-gray-400">📁</span>
            <span className="truncate">{workspaceName ?? 'Choose workspace…'}</span>
          </button>
        )}
      </div>
      <div className="flex items-center gap-3 text-gray-500 font-mono text-xs">
        <span>{active?.model ?? '—'}</span>
        <span>·</span>
        <span
          title={
            t
              ? `${t.output} out / ${t.input} in / ${t.cacheRead} cached / ${t.cacheCreation} cache-write`
              : '0 tokens'
          }
        >
          {formatTokens(totalTokens)} tok
        </span>
        <span>·</span>
        <span>${(active?.totalCost ?? 0).toFixed(4)}</span>
        <span>·</span>
        <span
          className={
            active?.isStreaming
              ? 'text-amber-600'
              : active?.claudeSessionId
              ? 'text-emerald-600'
              : 'text-gray-400'
          }
        >
          {active?.isStreaming
            ? 'streaming'
            : active?.claudeSessionId
            ? `session ${active.claudeSessionId.slice(0, 8)}`
            : 'idle'}
        </span>
      </div>
    </header>
  )
}

interface BypassConfirmModalProps {
  onConfirm: () => void
  onCancel: () => void
}

function BypassConfirmModal({ onConfirm, onCancel }: BypassConfirmModalProps) {
  const [text, setText] = useState('')
  const required = 'ENABLE BYPASS'
  const matches = text === required

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter' && matches) onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [matches, onCancel, onConfirm])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        dir="rtl"
        className="max-w-md w-full bg-white rounded-2xl shadow-2xl border-2 border-red-500 overflow-hidden"
      >
        <div className="bg-red-50 px-6 py-4 border-b border-red-200">
          <h2 className="text-lg font-semibold text-red-700 flex items-center gap-2">
            <span>⚠️</span>
            <span>הפעלת מצב Bypass Permissions</span>
          </h2>
        </div>
        <div className="px-6 py-4 space-y-3 text-sm text-gray-700">
          <p>
            במצב זה, ה-agent יבצע פעולות (הרצת פקודות, עריכת קבצים, מחיקה) ללא לבקש אישור.
            שגיאה אחת של ה-agent יכולה לגרום לנזק שאין ממנו דרך חזרה.
          </p>
          <p>להמשך, הקלד בדיוק את הטקסט הבא:</p>
          <div
            dir="ltr"
            className="font-mono bg-gray-900 text-gray-100 px-3 py-2 rounded text-center font-semibold tracking-wider"
          >
            {required}
          </div>
          <input
            type="text"
            dir="ltr"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border-2 border-gray-300 px-3 py-2 font-mono focus:border-red-500 focus:outline-none"
            placeholder="הקלד כאן"
            autoFocus
          />
        </div>
        <div className="bg-gray-50 px-6 py-3 flex gap-2 justify-end border-t border-gray-200">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-gray-700 hover:bg-gray-200"
          >
            ביטול
          </button>
          <button
            onClick={onConfirm}
            disabled={!matches}
            className="px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed"
          >
            הפעל למרות הסיכון
          </button>
        </div>
      </div>
    </div>
  )
}

function BypassBanner({ onRevert }: { onRevert: () => void }) {
  return (
    <div
      dir="rtl"
      className="bg-red-600 text-white px-4 py-2 text-sm font-semibold flex items-center justify-center gap-3"
    >
      <span>⚠️</span>
      <span>מצב Bypass Permissions פעיל בלשונית זו — כל פעולות ה-agent יבוצעו ללא אישור</span>
      <button
        onClick={onRevert}
        className="underline opacity-90 hover:opacity-100 px-2 py-0.5 rounded hover:bg-red-700"
      >
        חזור ל-Default
      </button>
    </div>
  )
}

interface ToolbarProps {
  session: Session
  onModelChange: (value: string | null) => void
  onPermissionChange: (value: PermissionMode) => void
  onEffortChange: (value: Effort | null) => void
}

function Toolbar({
  session,
  onModelChange,
  onPermissionChange,
  onEffortChange,
}: ToolbarProps) {
  const isBypass = session.permissionMode === 'bypassPermissions'
  return (
    <div
      dir="rtl"
      className="border-t border-gray-200 bg-gray-50 px-4 py-2 flex items-center gap-4 text-sm flex-wrap"
    >
      <label className="flex items-center gap-2 text-gray-600">
        <span className="text-xs">מודל</span>
        <select
          value={session.selectedModel ?? ''}
          onChange={(e) => onModelChange(e.target.value || null)}
          className="bg-white border border-gray-300 rounded-lg px-2 py-1 text-xs font-mono focus:border-blue-500 focus:outline-none"
        >
          {MODEL_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-gray-600">
        <span className="text-xs">מצב</span>
        <select
          value={session.permissionMode}
          onChange={(e) => onPermissionChange(e.target.value as PermissionMode)}
          className={`bg-white border rounded-lg px-2 py-1 text-xs focus:outline-none ${
            isBypass
              ? 'border-red-500 text-red-700 focus:border-red-600'
              : 'border-gray-300 focus:border-blue-500'
          }`}
          title={
            PERMISSION_CHOICES.find((c) => c.value === session.permissionMode)
              ?.description
          }
        >
          {PERMISSION_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.icon} {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-gray-600">
        <span className="text-xs">Effort</span>
        <select
          value={session.effort ?? ''}
          onChange={(e) =>
            onEffortChange((e.target.value || null) as Effort | null)
          }
          className="bg-white border border-gray-300 rounded-lg px-2 py-1 text-xs font-mono focus:border-blue-500 focus:outline-none"
          title="כמה Claude יחשוב לפני שיענה"
        >
          {EFFORT_CHOICES.map((c) => (
            <option key={c.value ?? 'default'} value={c.value ?? ''}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toString()
}

interface StreamingStatusProps {
  startedAt: number | null
  slashCommands: string[]
  liveTokens: TokenUsage | null
}

interface FsEntry {
  name: string
  path: string
  is_dir: boolean
}

// Recursive folder node. Manages its own expanded state and child loading so we
// can lazy-fetch directory contents instead of walking the whole tree up front.
interface ContextMenuItem {
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}

function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}) {
  useEffect(() => {
    const onDown = () => onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // mousedown fires before click, so this closes the menu before the click
    // target receives anything. We use capture to handle outside-clicks.
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  return (
    <div
      dir="ltr"
      onMouseDown={(e) => e.stopPropagation()}
      style={{ left: x, top: y }}
      className="fixed z-50 min-w-[160px] rounded-lg border border-gray-200 bg-white shadow-xl py-1 text-sm font-mono"
    >
      {items.map((item, i) => (
        <button
          key={i}
          onClick={() => {
            item.onClick()
            onClose()
          }}
          disabled={item.disabled}
          className={`block w-full text-left px-3 py-1.5 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed ${
            item.danger ? 'text-red-700 hover:bg-red-50' : 'text-gray-800'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

interface FsContextMenuRequest {
  x: number
  y: number
  // null when the user right-clicked on empty sidebar space (background menu
  // with "new file / new folder / paste / refresh").
  entry: FsEntry | null
}

// Each file/folder click hands the path up to the App which decides what to do
// (single click → open viewer, double-click → insert @path, right-click →
// context menu with rename/move/delete).
// Module-level "in-flight drag" state for internal sidebar drags. Tracks the
// FULL set of paths being dragged so multi-select drag works.
let internalDragSources: string[] = []

// Kept only for the text/plain fallback (dragging into a text input outside
// our handlers still gets a usable string).
const GLYPH_PATH_MIME = 'application/x-glyph-path'

interface NodeCommonProps {
  selection: Set<string>
  onSelect: (path: string, e: React.MouseEvent) => void
  renamingPath: string | null
  onRenameCommit: (entry: FsEntry, newName: string) => void
  onRenameCancel: () => void
}

function FolderNode({
  entry,
  depth,
  onFileClick,
  onContextMenu,
  onMoveInto,
  refreshNonce,
  selection,
  onSelect,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  entry: FsEntry
  depth: number
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onContextMenu: (req: FsContextMenuRequest) => void
  onMoveInto: (sourcePaths: string[], folderPath: string) => void
  refreshNonce: number
} & NodeCommonProps) {
  const [dragOver, setDragOver] = useState(false)
  const isRenaming = renamingPath === entry.path
  const isSelected = selection.has(entry.path)
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<FsEntry[] | null>(null)
  const [loading, setLoading] = useState(false)

  const loadChildren = useCallback(async () => {
    setLoading(true)
    try {
      const list = await invoke<FsEntry[]>('list_directory', { path: entry.path })
      setChildren(list)
    } catch (e) {
      console.error('list_directory failed:', e)
      setChildren([])
    } finally {
      setLoading(false)
    }
  }, [entry.path])

  const toggle = async () => {
    if (!open && children === null) {
      await loadChildren()
    }
    setOpen((o) => !o)
  }

  // When refreshNonce changes, re-fetch our children IF we're open. Closed
  // folders defer the fetch until next expand.
  useEffect(() => {
    if (open) loadChildren()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce])

  return (
    <div dir="ltr">
      <div
        draggable
        onDragStart={(e) => {
          // If this entry is part of the current selection, drag the whole
          // selection. Otherwise drag just this one (and reset selection).
          if (selection.has(entry.path) && selection.size > 1) {
            internalDragSources = Array.from(selection)
          } else {
            internalDragSources = [entry.path]
          }
          e.dataTransfer.setData('text/plain', `@${entry.path}`)
          e.dataTransfer.setData(GLYPH_PATH_MIME, entry.path)
          e.dataTransfer.effectAllowed = 'copyMove'
        }}
        onDragEnd={() => {
          internalDragSources = []
        }}
        onDragOver={(e) => {
          if (internalDragSources.length > 0 && !internalDragSources.includes(entry.path)) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setDragOver(true)
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false)
          if (internalDragSources.length > 0 && !internalDragSources.includes(entry.path)) {
            e.preventDefault()
            onMoveInto(internalDragSources, entry.path)
          }
          internalDragSources = []
        }}
        data-fs-path={entry.path}
        onClick={(e) => {
          if (e.shiftKey || e.ctrlKey || e.metaKey) {
            e.stopPropagation()
            onSelect(entry.path, e)
            return
          }
          onSelect(entry.path, e)
          toggle()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!selection.has(entry.path)) onSelect(entry.path, e)
          onContextMenu({ x: e.clientX, y: e.clientY, entry })
        }}
        className={`flex items-center gap-1 px-1 py-0.5 cursor-pointer rounded text-[13px] font-mono select-none ${
          dragOver
            ? 'bg-blue-200 ring-1 ring-blue-400'
            : isSelected
            ? 'bg-blue-100'
            : 'hover:bg-gray-200'
        }`}
        style={{ paddingInlineStart: `${depth * 12 + 4}px` }}
      >
        <span className="text-gray-400 w-3 text-center">{open ? '▾' : '▸'}</span>
        <span>📁</span>
        {isRenaming ? (
          <InlineRenameInput
            initial={entry.name}
            onCommit={(name) => onRenameCommit(entry, name)}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="truncate text-gray-800">{entry.name}</span>
        )}
      </div>
      {open && (
        <div>
          {loading && (
            <div
              className="text-[11px] text-gray-400 px-1 py-0.5"
              style={{ paddingInlineStart: `${(depth + 1) * 12 + 4}px` }}
            >
              loading...
            </div>
          )}
          {children?.map((c) =>
            c.is_dir ? (
              <FolderNode
                key={c.path}
                entry={c}
                depth={depth + 1}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                onMoveInto={onMoveInto}
                refreshNonce={refreshNonce}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            ) : (
              <FileNode
                key={c.path}
                entry={c}
                depth={depth + 1}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            )
          )}
        </div>
      )}
    </div>
  )
}

// Inline rename input shown in place of a file/folder name when the user picks
// "Rename" from the context menu. Commits on Enter or blur, cancels on Escape.
function InlineRenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    // Select the name part up to the file extension so user can quickly retype.
    const dot = initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  const commit = () => {
    const v = value.trim()
    if (!v || v === initial) onCancel()
    else onCommit(v)
  }
  return (
    <input
      ref={ref}
      dir="ltr"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
      onBlur={commit}
      className="flex-1 bg-white border border-blue-400 rounded px-1 py-0 text-[13px] font-mono outline-none"
    />
  )
}

function FileNode({
  entry,
  depth,
  onFileClick,
  onContextMenu,
  selection,
  onSelect,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  entry: FsEntry
  depth: number
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onContextMenu: (req: FsContextMenuRequest) => void
} & NodeCommonProps) {
  const isRenaming = renamingPath === entry.path
  const isSelected = selection.has(entry.path)
  return (
    <div
      dir="ltr"
      draggable={!isRenaming}
      onDragStart={(e) => {
        if (selection.has(entry.path) && selection.size > 1) {
          internalDragSources = Array.from(selection)
        } else {
          internalDragSources = [entry.path]
        }
        e.dataTransfer.setData('text/plain', `@${entry.path}`)
        e.dataTransfer.setData(GLYPH_PATH_MIME, entry.path)
        e.dataTransfer.effectAllowed = 'copyMove'
      }}
      onDragEnd={() => {
        internalDragSources = []
      }}
      data-fs-path={entry.path}
      onClick={(e) => {
        if (isRenaming) return
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          e.stopPropagation()
          onSelect(entry.path, e)
          return
        }
        onSelect(entry.path, e)
        onFileClick(entry.path, 'open')
      }}
      onDoubleClick={() => !isRenaming && onFileClick(entry.path, 'insert')}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!selection.has(entry.path)) onSelect(entry.path, e)
        onContextMenu({ x: e.clientX, y: e.clientY, entry })
      }}
      className={`flex items-center gap-1 px-1 py-0.5 cursor-pointer rounded text-[13px] font-mono select-none ${
        isSelected ? 'bg-blue-100' : 'hover:bg-blue-100'
      }`}
      style={{ paddingInlineStart: `${depth * 12 + 16}px` }}
      title={`Click: open viewer  •  Double-click: insert @${entry.path}  •  Ctrl/Shift+Click: multi-select  •  Right-click: more  •  Drag to folder or composer`}
    >
      <span>📄</span>
      {isRenaming ? (
        <InlineRenameInput
          initial={entry.name}
          onCommit={(name) => onRenameCommit(entry, name)}
          onCancel={onRenameCancel}
        />
      ) : (
        <span className="truncate text-gray-700">{entry.name}</span>
      )}
    </div>
  )
}

// File viewer / editor modal. Opens read-only by default with a path header and
// an "Edit" button to switch to an editable textarea. Save writes via the Rust
// write_file command, Cancel discards local edits.
function FileViewerModal({
  path,
  initialEdit,
  onClose,
}: {
  path: string
  initialEdit?: boolean
  onClose: () => void
}) {
  const [content, setContent] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [editMode, setEditMode] = useState(initialEdit ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    invoke<string>('read_file', { path })
      .then((c) => {
        if (cancelled) return
        setContent(c)
        setDraft(c)
      })
      .catch((e) => {
        if (cancelled) return
        setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [path])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editMode) onClose()
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && editMode) {
        e.preventDefault()
        save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode, draft])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await invoke('write_file', { path, content: draft })
      setContent(draft)
      setEditMode(false)
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }

  const cancelEdit = () => {
    setDraft(content ?? '')
    setEditMode(false)
  }

  const isDirty = editMode && draft !== (content ?? '')
  const fileName = path.split(/[\\/]/).pop() ?? path

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        dir="ltr"
        className="w-full max-w-4xl h-[80vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="border-b border-gray-200 px-4 py-2.5 flex items-center justify-between bg-gray-50">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-mono font-semibold text-gray-900 truncate">
              {fileName}
            </div>
            <div className="text-[11px] font-mono text-gray-500 truncate" title={path}>
              {path}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {error && (
              <span className="text-xs text-red-600 font-mono max-w-[200px] truncate" title={error}>
                {error}
              </span>
            )}
            {!editMode ? (
              <button
                onClick={() => setEditMode(true)}
                disabled={content == null}
                className="rounded-lg border border-gray-300 px-3 py-1 text-sm hover:bg-gray-100 disabled:opacity-40"
              >
                Edit
              </button>
            ) : (
              <>
                <button
                  onClick={cancelEdit}
                  disabled={saving}
                  className="rounded-lg border border-gray-300 px-3 py-1 text-sm hover:bg-gray-100"
                >
                  Cancel
                </button>
                <button
                  onClick={save}
                  disabled={saving || !isDirty}
                  className="rounded-lg bg-blue-600 px-3 py-1 text-sm text-white hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                  title="Ctrl+S"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </>
            )}
            <button
              onClick={onClose}
              className="rounded-lg text-gray-400 hover:text-gray-700 px-2 text-lg leading-none"
              aria-label="Close"
              title="Esc"
            >
              ×
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-hidden bg-white">
          {content == null && !error ? (
            <div className="h-full flex items-center justify-center text-gray-400 text-sm">
              loading...
            </div>
          ) : error && content == null ? (
            <div className="h-full flex items-center justify-center text-red-600 text-sm font-mono p-4">
              {error}
            </div>
          ) : (
            (() => {
              const lang = getLanguageExtension(fileName)
              const exts = lang ? [lang] : []
              return (
                <div dir="ltr" className="h-full overflow-auto">
                  <CodeMirror
                    value={editMode ? draft : content ?? ''}
                    onChange={(value) => editMode && setDraft(value)}
                    extensions={exts}
                    theme={vscodeLight}
                    editable={editMode}
                    readOnly={!editMode}
                    basicSetup={{
                      lineNumbers: true,
                      highlightActiveLine: editMode,
                      highlightActiveLineGutter: editMode,
                      foldGutter: true,
                    }}
                    style={{ fontSize: '13px', height: '100%' }}
                  />
                </div>
              )
            })()
          )}
        </div>
      </div>
    </div>
  )
}

function Sidebar({
  cwd,
  entries,
  onFileClick,
  onNewFile,
  onRefresh,
  onContextMenu,
  onMoveInto,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  refreshNonce,
  selection,
  onSelect,
  onClearSelection,
  onSetSelection,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  cwd: string | null
  entries: FsEntry[] | null
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onNewFile: () => void
  onRefresh: () => void
  onContextMenu: (req: FsContextMenuRequest) => void
  onMoveInto: (sourcePaths: string[], folderPath: string) => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  refreshNonce: number
  onClearSelection: () => void
  // Replace the entire selection with this set (used by rubber-band).
  onSetSelection: (paths: Set<string>) => void
} & NodeCommonProps) {
  const [rootDragOver, setRootDragOver] = useState(false)
  // Rubber-band rectangle while the user click-drags on the empty list area.
  const [rubber, setRubber] = useState<
    { startX: number; startY: number; currX: number; currY: number; additive: boolean } | null
  >(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // Snapshot of the selection at rubber-band start. Used as the "base" when
  // additive (Shift/Ctrl) so we don't keep accumulating during a single drag.
  const rubberBaseRef = useRef<Set<string>>(new Set())
  // Set true at end of a rubber-band drag so the synthesized click event that
  // follows mouseup doesn't wipe the selection we just made.
  const justRubberbandedRef = useRef(false)

  // Compute which entries intersect the rubber rectangle and apply the
  // selection live. Called on every mousemove during a rubber-band drag.
  const applyRubberSelection = useCallback(
    (
      r: { startX: number; startY: number; currX: number; currY: number; additive: boolean }
    ) => {
      if (!listRef.current) return
      const rect = {
        left: Math.min(r.startX, r.currX),
        right: Math.max(r.startX, r.currX),
        top: Math.min(r.startY, r.currY),
        bottom: Math.max(r.startY, r.currY),
      }
      const next = new Set<string>(r.additive ? Array.from(rubberBaseRef.current) : [])
      const nodes = listRef.current.querySelectorAll('[data-fs-path]')
      nodes.forEach((n) => {
        const b = (n as HTMLElement).getBoundingClientRect()
        if (
          b.right >= rect.left &&
          b.left <= rect.right &&
          b.bottom >= rect.top &&
          b.top <= rect.bottom
        ) {
          const p = n.getAttribute('data-fs-path')
          if (p) next.add(p)
        }
      })
      onSetSelection(next)
    },
    [onSetSelection]
  )

  // Window-level mouse listeners while a rubber-band is active. On every move,
  // update the rectangle AND recompute the selection live so the user sees
  // files highlight as the rectangle sweeps over them.
  useEffect(() => {
    if (!rubber) return
    const onMove = (e: MouseEvent) => {
      setRubber((r) => {
        if (!r) return null
        const next = { ...r, currX: e.clientX, currY: e.clientY }
        // Apply the live selection from the freshly-updated rectangle. We do
        // this in a microtask so we don't trigger setState during setState.
        queueMicrotask(() => applyRubberSelection(next))
        return next
      })
    }
    const onUp = () => {
      justRubberbandedRef.current = true
      setRubber(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [rubber, applyRubberSelection])
  return (
    <aside
      dir="ltr"
      className="w-64 shrink-0 border-e border-gray-200 bg-gray-100 flex flex-col text-sm overflow-hidden"
    >
      <div className="border-b border-gray-200 bg-white px-3 py-2 flex items-center justify-between text-xs">
        <div className="font-semibold text-gray-700 truncate" title={cwd ?? ''}>
          {cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : 'Files'}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onUndo}
            disabled={!canUndo}
            className="text-gray-400 hover:text-gray-700 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
            title="Undo (Ctrl+Z)"
          >
            ↶
          </button>
          <button
            onClick={onRedo}
            disabled={!canRedo}
            className="text-gray-400 hover:text-gray-700 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
            title="Redo (Ctrl+Shift+Z / Ctrl+Y)"
          >
            ↷
          </button>
          <span className="text-gray-200">|</span>
          <button
            onClick={onNewFile}
            className="text-gray-400 hover:text-gray-700 px-1 text-sm leading-none"
            title="New file"
          >
            +
          </button>
          <button
            onClick={onRefresh}
            className="text-gray-400 hover:text-gray-700 px-1"
            title="Refresh"
          >
            ↻
          </button>
        </div>
      </div>
      <div
        ref={listRef}
        className={`flex-1 overflow-y-auto py-1 relative ${
          rootDragOver ? 'ring-2 ring-blue-300 ring-inset' : ''
        }`}
        onMouseDown={(e) => {
          // Start rubber-band ONLY when clicking on the empty list background
          // with the LEFT button. Right-click on empty space opens the bg menu.
          if (e.target === e.currentTarget && e.button === 0) {
            rubberBaseRef.current = new Set(selection)
            setRubber({
              startX: e.clientX,
              startY: e.clientY,
              currX: e.clientX,
              currY: e.clientY,
              additive: e.ctrlKey || e.metaKey || e.shiftKey,
            })
          }
        }}
        onContextMenu={(e) => {
          // Right-click on empty list background → open the "no entry"
          // background context menu (new file / new folder / paste / refresh).
          if (e.target === e.currentTarget) {
            e.preventDefault()
            onContextMenu({ x: e.clientX, y: e.clientY, entry: null })
          }
        }}
        onClick={(e) => {
          // A click that synthesizes from the end of a rubber-band drag must
          // NOT clear the selection we just built.
          if (justRubberbandedRef.current) {
            justRubberbandedRef.current = false
            return
          }
          if (e.target === e.currentTarget && !rubber) onClearSelection()
        }}
        onDragOver={(e) => {
          if (internalDragSources.length > 0 && cwd) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setRootDragOver(true)
          }
        }}
        onDragLeave={() => setRootDragOver(false)}
        onDrop={(e) => {
          setRootDragOver(false)
          if (internalDragSources.length > 0 && cwd) {
            e.preventDefault()
            onMoveInto(internalDragSources, cwd)
          }
          internalDragSources = []
        }}
      >
        {entries === null ? (
          <div className="text-xs text-gray-400 px-3 py-2">loading...</div>
        ) : entries.length === 0 ? (
          <div className="text-xs text-gray-400 px-3 py-2">(empty)</div>
        ) : (
          entries.map((e) =>
            e.is_dir ? (
              <FolderNode
                key={e.path}
                entry={e}
                depth={0}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                onMoveInto={onMoveInto}
                refreshNonce={refreshNonce}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            ) : (
              <FileNode
                key={e.path}
                entry={e}
                depth={0}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            )
          )
        )}
        {rubber && (
          <div
            className="fixed pointer-events-none bg-blue-200/30 border border-blue-400"
            style={{
              left: Math.min(rubber.startX, rubber.currX),
              top: Math.min(rubber.startY, rubber.currY),
              width: Math.abs(rubber.currX - rubber.startX),
              height: Math.abs(rubber.currY - rubber.startY),
            }}
          />
        )}
      </div>
    </aside>
  )
}

function StreamingStatus({
  startedAt,
  slashCommands,
  liveTokens,
}: StreamingStatusProps) {
  if (startedAt == null) return null
  const elapsed = Math.max(0, (Date.now() - startedAt) / 1000)
  const elapsedDisplay = elapsed < 10 ? elapsed.toFixed(1) : Math.floor(elapsed).toString()
  // Authoritative output count when we have it; else estimate from elapsed time
  // (claude --print only emits usage twice per turn so the real counter jumps in
  // big steps — this estimator fills the gap so the user sees a ticking number).
  const TOKENS_PER_SECOND = 30
  const authoritativeOutput = liveTokens?.output ?? 0
  const estOutput = Math.floor(elapsed * TOKENS_PER_SECOND)
  const outputDisplay = authoritativeOutput > 0 ? authoritativeOutput : estOutput
  const isEstimated = authoritativeOutput === 0
  const tip =
    slashCommands.length > 0
      ? slashCommands[Math.floor(elapsed / 6) % slashCommands.length]
      : null
  return (
    <div
      dir="rtl"
      className="mx-auto max-w-3xl px-3 py-1.5 flex items-center gap-3 text-xs text-gray-500 font-mono"
    >
      <span className="text-amber-500 animate-pulse text-sm">✻</span>
      <span dir="ltr">Churned for {elapsedDisplay}s</span>
      <span dir="ltr" className="text-gray-600" title={isEstimated ? 'estimated' : 'exact'}>
        · {isEstimated ? '~' : ''}{formatTokens(outputDisplay)} out
        {liveTokens && liveTokens.input > 0 && (
          <> · {formatTokens(liveTokens.input)} in</>
        )}
        {liveTokens && liveTokens.cacheRead > 0 && (
          <> · {formatTokens(liveTokens.cacheRead)} cached</>
        )}
      </span>
      {tip && (
        <span className="flex items-center gap-1 text-gray-400 truncate min-w-0">
          <span>·</span>
          <span dir="ltr" className="truncate">
            Tip: try <code className="text-gray-700">/{tip}</code>
          </span>
        </span>
      )}
    </div>
  )
}

interface ComposerProps {
  onSend: (text: string, attachments: Attachment[]) => void
  onInterruptSend: (text: string, attachments: Attachment[]) => void
  onCancel: () => void
  streaming: boolean
  queuedCount: number
  pendingInsert: string | null
  onInsertHandled: () => void
  // Attachments produced by the App (e.g. from OS-level drag-drop) that the
  // Composer should add to its current attachment chip list.
  pendingAttachments: Attachment[] | null
  onAttachmentsHandled: () => void
}

function Composer({
  onSend,
  onInterruptSend,
  onCancel,
  streaming,
  queuedCount,
  pendingInsert,
  onInsertHandled,
  pendingAttachments,
  onAttachmentsHandled,
}: ComposerProps) {
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const taRef = useRef<HTMLTextAreaElement | null>(null)

  // Revoke blob URLs when attachments are removed/cleared so we don't leak memory.
  useEffect(() => {
    return () => {
      attachments.forEach((a) => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
      })
    }
    // We rely on the cleanup running on unmount; per-attachment cleanup on remove
    // is handled inside removeAttachment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = () => {
    const v = draft.trim()
    if (!v && attachments.length === 0) return
    onSend(v, attachments)
    setDraft('')
    setAttachments([])
  }

  const submitInterrupt = () => {
    const v = draft.trim()
    if (!v && attachments.length === 0) return
    onInterruptSend(v, attachments)
    setDraft('')
    setAttachments([])
  }

  const addAttachment = (a: Attachment) => {
    setAttachments((prev) => [...prev, a])
    setTimeout(() => taRef.current?.focus(), 0)
  }

  const removeAttachment = (uid: string) => {
    setAttachments((prev) => {
      const removed = prev.find((a) => a.uid === uid)
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
      return prev.filter((a) => a.uid !== uid)
    })
  }

  // Insert text at the textarea's cursor position. Pads with spaces if
  // adjacent to non-whitespace so `@path` tokens land as their own word.
  const insertAtCursor = (text: string) => {
    const ta = taRef.current
    if (!ta) {
      setDraft((d) => (d ? `${d} ${text}` : text))
      return
    }
    const start = ta.selectionStart
    const end = ta.selectionEnd
    setDraft((prev) => {
      const before = prev.substring(0, start)
      const after = prev.substring(end)
      const sep1 = before && !/\s$/.test(before) ? ' ' : ''
      const sep2 = after && !/^\s/.test(after) ? ' ' : ''
      return before + sep1 + text + sep2 + after
    })
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const newPos = start + text.length + 2
      t.setSelectionRange(newPos, newPos)
    }, 0)
  }

  // Apply any pending insertion from the sidebar (`@<path>` tokens).
  useEffect(() => {
    if (pendingInsert == null) return
    insertAtCursor(pendingInsert)
    onInsertHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingInsert])

  // Apply any pending attachments produced by the App (OS drag-drop).
  useEffect(() => {
    if (pendingAttachments == null || pendingAttachments.length === 0) return
    setAttachments((prev) => [...prev, ...pendingAttachments])
    setTimeout(() => taRef.current?.focus(), 0)
    onAttachmentsHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAttachments])

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const blob = item.getAsFile()
        if (!blob) return
        const ext = blob.type.split('/')[1] || 'png'
        try {
          const buf = await blob.arrayBuffer()
          const data = Array.from(new Uint8Array(buf))
          const path = await invoke<string>('save_pasted_image', {
            data,
            extension: ext,
          })
          const previewUrl = URL.createObjectURL(blob)
          addAttachment({
            uid: crypto.randomUUID(),
            path,
            name: basename(path),
            kind: 'image',
            previewUrl,
          })
        } catch (err) {
          console.error('save_pasted_image failed:', err)
        }
        return
      }
    }
  }

  const handleAttach = async () => {
    try {
      const result = await openFileDialog({
        multiple: false,
        directory: false,
        title: 'בחר קובץ להוספה',
      })
      if (typeof result === 'string' && result) {
        const originalName = basename(result)
        const isImage = /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(originalName)
        const copiedPath = await invoke<string>('copy_attachment', {
          source: result,
        })
        addAttachment({
          uid: crypto.randomUUID(),
          path: copiedPath,
          name: originalName,
          kind: isImage ? 'image' : 'file',
        })
      }
    } catch (err) {
      console.error('open dialog failed:', err)
    }
  }

  return (
    <div className="border-t border-gray-200 bg-white p-3">
      <div className="mx-auto max-w-3xl">
        {attachments.length > 0 && (
          <div dir="ltr" className="flex flex-wrap gap-2 mb-2">
            {attachments.map((a) => (
              <AttachmentChip
                key={a.uid}
                attachment={a}
                onRemove={() => removeAttachment(a.uid)}
              />
            ))}
          </div>
        )}
        {queuedCount > 0 && (
          <div
            dir="rtl"
            className="mb-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 inline-flex items-center gap-2"
          >
            <span>⏳</span>
            <span>
              {queuedCount === 1
                ? 'הודעה אחת בתור — תישלח כשהתשובה הנוכחית תסתיים'
                : `${queuedCount} הודעות בתור`}
            </span>
          </div>
        )}
        {/* dir="rtl" on the action row puts the send button on the visual left
            and the attach button on the visual right, matching the RTL chat
            convention (action toward the "forward" reading direction). */}
        <div dir="rtl" className="flex items-end gap-2">
          <textarea
            ref={taRef}
            // When empty, force RTL so the Hebrew placeholder renders as an RTL
            // paragraph (period at the visual end, mixed English embedded
            // correctly). Once the user types, switch to auto so LTR content
            // like English code aligns naturally to the left.
            dir={draft ? 'auto' : 'rtl'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if ((e.ctrlKey || e.metaKey) && streaming) {
                  submitInterrupt()
                } else {
                  submit()
                }
              }
            }}
            onPaste={handlePaste}
            onDragOver={(e) => {
              if (internalDragSources.length > 0) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
              }
            }}
            onDrop={(e) => {
              if (internalDragSources.length > 0) {
                e.preventDefault()
                // Insert all dragged paths as separate @path tokens. Multi-
                // select drag → multiple references inserted with newlines.
                const combined = internalDragSources
                  .map((p) => `@${p}`)
                  .join(internalDragSources.length > 1 ? '\n' : '')
                insertAtCursor(combined)
                internalDragSources = []
              }
            }}
            placeholder={
              streaming
                ? 'Claude עונה. אפשר להמשיך לכתוב — ההודעות נכנסות לתור.'
                : 'כתוב הודעה, הדבק תמונה, או צרף קובץ. Enter לשליחה, Shift+Enter לשורה חדשה.'
            }
            className="flex-1 resize-none rounded-xl border border-gray-300 px-3 py-2 text-[15px] leading-relaxed focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 max-h-40"
            rows={2}
          />
          <button
            onClick={submit}
            disabled={!draft.trim() && attachments.length === 0}
            className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
            title={streaming ? 'שלח לתור (Enter)' : 'שלח'}
          >
            {streaming ? 'תור' : 'שלח'}
          </button>
          {streaming && (
            <>
              <button
                onClick={submitInterrupt}
                disabled={!draft.trim() && attachments.length === 0}
                className="rounded-xl bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                title="עצור את התשובה הנוכחית ושלח הודעה זו במקום (Ctrl+Enter)"
              >
                החלף
              </button>
              <button
                onClick={onCancel}
                className="rounded-xl bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 flex items-center gap-1.5"
                aria-label="Stop generation"
                title="עצור את התשובה הנוכחית"
              >
                <span
                  className="inline-block w-2.5 h-2.5 bg-white rounded-sm"
                  aria-hidden="true"
                />
              </button>
            </>
          )}
          <button
            onClick={handleAttach}
            title="הוסף קובץ"
            aria-label="Attach file"
            className="rounded-xl border border-gray-300 px-3 py-2 text-gray-600 hover:bg-gray-50 hover:text-gray-900"
          >
            📎
          </button>
        </div>
      </div>
    </div>
  )
}

// Strip fields that shouldn't survive an app restart: streaming/queue state,
// transient errors, attachment blob URLs (window-local).
function toPersistable(s: Session) {
  return {
    uid: s.uid,
    claudeSessionId: s.claudeSessionId,
    title: s.title,
    totalCost: s.totalCost,
    totalTokens: s.totalTokens,
    model: s.model,
    selectedModel: s.selectedModel,
    permissionMode: s.permissionMode,
    effort: s.effort,
    messages: s.messages.map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({
        uid: a.uid,
        path: a.path,
        name: a.name,
        kind: a.kind,
      })),
    })),
  }
}

function fromPersisted(raw: unknown): Session {
  const s = raw as Partial<Session>
  return {
    uid: s.uid ?? crypto.randomUUID(),
    claudeSessionId: s.claudeSessionId ?? null,
    title: s.title ?? 'שיחה',
    messages: (s.messages ?? []).map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({ ...a, previewUrl: undefined })),
    })),
    totalCost: s.totalCost ?? 0,
    totalTokens: s.totalTokens ?? { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    model: s.model ?? '—',
    selectedModel: s.selectedModel ?? null,
    permissionMode: s.permissionMode ?? 'acceptEdits',
    effort: s.effort ?? null,
    isStreaming: false,
    error: null,
    queue: [],
    slashCommands: [],
    streamStartedAt: null,
    liveTokens: null,
  }
}

function App() {
  const [sessions, setSessions] = useState<Session[]>(() => [newSession(1)])
  const [activeUid, setActiveUid] = useState<string>(() => sessions[0].uid)
  const [bypassConfirmFor, setBypassConfirmFor] = useState<string | null>(null)
  const [hasLoaded, setHasLoaded] = useState(false)
  // Sidebar state. Default closed — the user reveals it via the edge toggle.
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [cwd, setCwd] = useState<string | null>(null)
  const [sidebarEntries, setSidebarEntries] = useState<FsEntry[] | null>(null)
  // Workspace picker (status bar) context menu + inline-rename state.
  const [workspaceCtx, setWorkspaceCtx] = useState<{ x: number; y: number } | null>(null)
  const [workspaceRenaming, setWorkspaceRenaming] = useState(false)
  // Pending text the sidebar wants to insert into the composer's textarea.
  const [pendingInsert, setPendingInsert] = useState<string | null>(null)
  // Attachments produced by OS-level drag-drop, queued for the Composer to pick
  // up. Each entry already has the path copied into our attachments dir and a
  // preview URL (for images/videos).
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[] | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sessionCounter = useRef(1)

  // Bumped on every fs op so expanded FolderNodes re-fetch their children.
  const [refreshNonce, setRefreshNonce] = useState(0)

  // Refresh the sidebar for the currently-selected workspace. Pure list-refresh
  // — never overwrites `cwd`, so picking a workspace can't be clobbered by a
  // later refresh. Bumps the nonce so expanded subtrees refetch.
  const refreshSidebar = useCallback(async () => {
    if (!cwd) return
    try {
      const list = await invoke<FsEntry[]>('list_directory', { path: cwd })
      setSidebarEntries(list)
      setRefreshNonce((n) => n + 1)
    } catch (e) {
      console.error('sidebar refresh failed:', e)
      setSidebarEntries([])
    }
  }, [cwd])

  // One-shot workspace resolution: persisted choice first, fall back to the
  // process cwd. Runs once on mount.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const saved = await invoke<string | null>('load_workspace')
        if (cancelled) return
        if (saved) {
          setCwd(saved)
          return
        }
      } catch (e) {
        console.error('load_workspace failed:', e)
      }
      try {
        const c = await invoke<string>('get_cwd')
        if (!cancelled) setCwd(c)
      } catch (e) {
        console.error('get_cwd failed:', e)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Refresh sidebar whenever the active workspace changes.
  useEffect(() => {
    refreshSidebar()
  }, [refreshSidebar])

  const handleChooseWorkspace = useCallback(async () => {
    try {
      const result = await openFileDialog({
        multiple: false,
        directory: true,
        title: 'בחר תיקיית עבודה',
      })
      if (typeof result === 'string' && result) {
        setCwd(result)
        try {
          await invoke('save_workspace', { path: result })
        } catch (e) {
          console.error('save_workspace failed:', e)
        }
      }
    } catch (e) {
      console.error('workspace picker failed:', e)
    }
  }, [])

  const handleRevealWorkspace = useCallback(() => {
    if (!cwd) return
    invoke('reveal_in_file_manager', { path: cwd, select: false }).catch((e) =>
      window.alert(`Open in File Explorer failed: ${e}`)
    )
  }, [cwd])

  const handleWorkspaceRenameCommit = useCallback(
    async (newName: string) => {
      if (!cwd) {
        setWorkspaceRenaming(false)
        return
      }
      const sep = cwd.includes('\\') ? '\\' : '/'
      const idx = cwd.lastIndexOf(sep)
      const parent = idx >= 0 ? cwd.slice(0, idx) : ''
      const newPath = parent ? `${parent}${sep}${newName}` : newName
      if (newPath === cwd) {
        setWorkspaceRenaming(false)
        return
      }
      try {
        await invoke('rename_path', { oldPath: cwd, newPath })
        setCwd(newPath)
        try {
          await invoke('save_workspace', { path: newPath })
        } catch (e) {
          console.error('save_workspace after rename failed:', e)
        }
      } catch (e) {
        window.alert(`Rename failed: ${e}`)
      } finally {
        setWorkspaceRenaming(false)
      }
    },
    [cwd]
  )

  const workspaceCtxItems: ContextMenuItem[] = useMemo(() => {
    if (!cwd) return []
    return [
      {
        label: 'Open in File Explorer',
        onClick: handleRevealWorkspace,
      },
      {
        label: 'Rename workspace folder…',
        onClick: () => setWorkspaceRenaming(true),
      },
      {
        label: 'Switch workspace…',
        onClick: handleChooseWorkspace,
      },
    ]
  }, [cwd, handleRevealWorkspace, handleChooseWorkspace])

  // OS-level drag-drop via HTML5 (we disabled Tauri's window-level interception
  // so that internal sidebar drags work). For OS file drops we get File
  // objects via dataTransfer.files; we read bytes and save them into the
  // attachments dir, then build Attachment chips with thumbnails for media.
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      // Block default navigation behaviour when dragging files over the window.
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
      }
    }
    const onDrop = async (e: DragEvent) => {
      // Only intercept drops that include OS files. Internal HTML5 drags from
      // the sidebar don't include Files in dataTransfer, so they pass through.
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) {
        return
      }
      e.preventDefault()
      const files = Array.from(e.dataTransfer.files ?? [])
      if (files.length === 0) return
      const built: Attachment[] = []
      for (const file of files) {
        try {
          const buf = await file.arrayBuffer()
          const data = Array.from(new Uint8Array(buf))
          const savedPath = await invoke<string>('save_dropped_file', {
            name: file.name,
            data,
          })
          const kind = detectFileKind(file.name)
          const previewUrl =
            kind === 'file' ? undefined : convertFileSrc(savedPath)
          built.push({
            uid: crypto.randomUUID(),
            path: savedPath,
            name: file.name,
            kind,
            previewUrl,
          })
        } catch (err) {
          console.error('save_dropped_file failed for', file.name, err)
        }
      }
      if (built.length > 0) setPendingAttachments(built)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Single-click opens the viewer; double-click inserts @path into the prompt.
  // The viewer can be opened in initial edit mode (Edit context menu action).
  const [viewerState, setViewerState] = useState<{ path: string; edit?: boolean } | null>(null)
  const handleSidebarFileClick = useCallback(
    (path: string, action: 'insert' | 'open') => {
      if (action === 'insert') setPendingInsert(`@${path}`)
      else setViewerState({ path })
    },
    []
  )

  // Right-click context menu state. Declared early so the undo/redo callbacks
  // below can reference it (they don't need it directly, but ctxItems does).
  const [ctxMenu, setCtxMenu] = useState<FsContextMenuRequest | null>(null)
  // Path of the entry currently being renamed inline. null = no rename in flight.
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  // Internal "clipboard" for copy/paste. Holds multiple paths so the user can
  // copy/cut a multi-selection.
  const [fsClipboard, setFsClipboard] = useState<{
    paths: string[]
    mode: 'copy' | 'cut'
  } | null>(null)
  // Multi-select state. Tracks the set of currently-selected paths plus the
  // anchor for Shift+Click range selection. Flat order list for the visible
  // tree is derived in handleSelect from sidebarEntries (top level only for
  // v0.1 — Shift+Click within deep folders may not range-select cleanly).
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const lastSelectedRef = useRef<string | null>(null)

  // Undo/redo stacks for filesystem ops. Each FsAction has enough info to
  // perform itself (redo) and to invert itself (undo). Declared BEFORE any
  // file-op callback so they can reference pushAction in their deps array.
  type FsAction =
    | { kind: 'rename'; from: string; to: string }
    | { kind: 'create'; path: string }
    | { kind: 'delete'; originalPath: string; trashPath: string }
  const [undoStack, setUndoStack] = useState<FsAction[]>([])
  const [redoStack, setRedoStack] = useState<FsAction[]>([])

  const pushAction = useCallback((action: FsAction) => {
    setUndoStack((prev) => [...prev, action])
    setRedoStack([])
  }, [])

  // Apply an FsAction forward (used by redo).
  const applyAction = useCallback(async (action: FsAction): Promise<boolean> => {
    try {
      if (action.kind === 'rename') {
        await invoke('rename_path', { oldPath: action.from, newPath: action.to })
      } else if (action.kind === 'create') {
        await invoke('create_file', { path: action.path })
      } else if (action.kind === 'delete') {
        await invoke('rename_path', {
          oldPath: action.originalPath,
          newPath: action.trashPath,
        })
      }
      return true
    } catch (e) {
      window.alert(`Action failed: ${e}`)
      return false
    }
  }, [])

  // Invert an FsAction (used by undo).
  const invertAction = useCallback(async (action: FsAction): Promise<boolean> => {
    try {
      if (action.kind === 'rename') {
        await invoke('rename_path', { oldPath: action.to, newPath: action.from })
      } else if (action.kind === 'create') {
        await invoke('delete_path', { path: action.path })
      } else if (action.kind === 'delete') {
        await invoke('rename_path', {
          oldPath: action.trashPath,
          newPath: action.originalPath,
        })
      }
      return true
    } catch (e) {
      window.alert(`Undo failed: ${e}`)
      return false
    }
  }, [])

  const handleUndo = useCallback(async () => {
    if (undoStack.length === 0) return
    const last = undoStack[undoStack.length - 1]
    const ok = await invertAction(last)
    if (!ok) return
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [...prev, last])
    await refreshSidebar()
  }, [undoStack, invertAction, refreshSidebar])

  const handleRedo = useCallback(async () => {
    if (redoStack.length === 0) return
    const last = redoStack[redoStack.length - 1]
    const ok = await applyAction(last)
    if (!ok) return
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [...prev, last])
    await refreshSidebar()
  }, [redoStack, applyAction, refreshSidebar])

  // True when the event's target is an editing surface — the composer textarea,
  // the inline rename input, the file viewer's CodeMirror (contenteditable), or
  // any other text input. We must NOT hijack Ctrl+Z/Y in these contexts: the
  // editor's own native undo handles them.
  const isEditingSurface = (e: KeyboardEvent): boolean => {
    const t = e.target as HTMLElement | null
    if (!t) return false
    if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return true
    if (t.isContentEditable) return true
    // CodeMirror v6 renders into a div.cm-editor with focusable cm-content.
    if (t.closest('.cm-editor, .cm-content, [contenteditable="true"]')) return true
    return false
  }

  // Global keyboard shortcuts for file-explorer undo/redo. Skipped entirely
  // when the user is typing in the composer or a file editor — those have
  // their own native undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditingSurface(e)) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        handleUndo()
      } else if (
        (e.ctrlKey || e.metaKey) &&
        ((e.shiftKey && e.key.toLowerCase() === 'z') || e.key.toLowerCase() === 'y')
      ) {
        e.preventDefault()
        handleRedo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleUndo, handleRedo])

  // Move a set of source paths into a destination folder, one by one. Used by
  // drag-and-drop. Auto-renames on collision so the move never fails when a
  // file with the same name already exists in the target.
  const moveIntoFolder = useCallback(
    async (sourcePaths: string[], folderPath: string) => {
      for (const sourcePath of sourcePaths) {
        if (
          folderPath === sourcePath ||
          folderPath.startsWith(sourcePath + '\\') ||
          folderPath.startsWith(sourcePath + '/')
        ) {
          continue
        }
        const srcSep = sourcePath.includes('\\') ? '\\' : '/'
        const fileName = sourcePath.slice(sourcePath.lastIndexOf(srcSep) + 1)
        const dstSep = folderPath.includes('\\') ? '\\' : '/'
        const desired = `${folderPath}${dstSep}${fileName}`
        if (desired === sourcePath) continue
        try {
          const newPath = await invoke<string>('unique_destination', { path: desired })
          await invoke('rename_path', { oldPath: sourcePath, newPath })
          pushAction({ kind: 'rename', from: sourcePath, to: newPath })
        } catch (e) {
          window.alert(`Move "${fileName}" failed: ${e}`)
        }
      }
      await refreshSidebar()
    },
    [refreshSidebar, pushAction]
  )

  // Inline-friendly: create a placeholder file with an auto-unique name, then
  // immediately drop into inline rename so the user types the real name. No
  // native prompt dialog.
  const handleNewFile = useCallback(async () => {
    if (!cwd) return
    const sep = cwd.includes('\\') ? '\\' : '/'
    const desired = `${cwd}${sep}new file.txt`
    try {
      const finalPath = await invoke<string>('unique_destination', {
        path: desired,
      })
      await invoke('create_file', { path: finalPath })
      pushAction({ kind: 'create', path: finalPath })
      await refreshSidebar()
      setRenamingPath(finalPath)
    } catch (e) {
      window.alert(`Failed to create file: ${e}`)
    }
  }, [cwd, refreshSidebar, pushAction])

  const handleNewFolder = useCallback(async () => {
    if (!cwd) return
    const sep = cwd.includes('\\') ? '\\' : '/'
    const desired = `${cwd}${sep}new folder`
    try {
      const finalPath = await invoke<string>('unique_destination', {
        path: desired,
      })
      await invoke('create_folder', { path: finalPath })
      pushAction({ kind: 'create', path: finalPath })
      await refreshSidebar()
      setRenamingPath(finalPath)
    } catch (e) {
      window.alert(`Failed to create folder: ${e}`)
    }
  }, [cwd, refreshSidebar, pushAction])

  const ctxItems: ContextMenuItem[] = useMemo(() => {
    if (!ctxMenu) return []
    const { entry } = ctxMenu
    const items: ContextMenuItem[] = []

    // Background menu — right-click on empty sidebar space. No entry, no
    // targets. Offers create + paste + refresh against the cwd.
    if (!entry) {
      if (!cwd) return items
      items.push({
        label: 'New file',
        onClick: handleNewFile,
      })
      items.push({
        label: 'New folder',
        onClick: handleNewFolder,
      })
      items.push({
        label: 'Open in File Explorer',
        onClick: () => {
          invoke('reveal_in_file_manager', { path: cwd, select: false }).catch((e) =>
            window.alert(`Open in File Explorer failed: ${e}`)
          )
        },
      })
      if (fsClipboard && fsClipboard.paths.length > 0) {
        items.push({
          label: `Paste ${
            fsClipboard.paths.length > 1 ? `${fsClipboard.paths.length} items ` : ''
          }here`,
          onClick: async () => {
            for (const src of fsClipboard.paths) {
              const srcSep = src.includes('\\') ? '\\' : '/'
              const fileName = src.slice(src.lastIndexOf(srcSep) + 1)
              const dstSep = cwd.includes('\\') ? '\\' : '/'
              const desired = `${cwd}${dstSep}${fileName}`
              try {
                const newPath = await invoke<string>('unique_destination', {
                  path: desired,
                })
                if (fsClipboard.mode === 'copy') {
                  await invoke('copy_path', { source: src, destination: newPath })
                } else {
                  await invoke('rename_path', { oldPath: src, newPath })
                  pushAction({ kind: 'rename', from: src, to: newPath })
                }
              } catch (e) {
                window.alert(`Paste "${fileName}" failed: ${e}`)
              }
            }
            if (fsClipboard.mode === 'cut') setFsClipboard(null)
            await refreshSidebar()
          },
        })
      }
      items.push({
        label: 'Refresh',
        onClick: () => {
          refreshSidebar()
        },
      })
      return items
    }

    // Determine the set this menu acts on. If the right-clicked entry is part
    // of the selection (size > 1), operate on the whole selection. Otherwise
    // act on just this one entry. Declared early so menu predicates can use it.
    const targets =
      selection.has(entry.path) && selection.size > 1
        ? Array.from(selection)
        : [entry.path]
    const multiSuffix = targets.length > 1 ? ` (${targets.length})` : ''
    // Single-entry-only actions (only useful for one file at a time).
    if (!entry.is_dir && targets.length === 1) {
      items.push({
        label: 'Open with default app',
        onClick: () => {
          invoke('open_with_default_app', { path: entry.path }).catch((e) =>
            window.alert(`Open failed: ${e}`)
          )
        },
      })
      items.push({
        label: 'Open viewer',
        onClick: () => setViewerState({ path: entry.path }),
      })
      items.push({
        label: 'Edit',
        onClick: () => setViewerState({ path: entry.path, edit: true }),
      })
    }
    // Always show "Open/Show in File Explorer" for the right-clicked entry,
    // regardless of multi-select status — it acts on the focused entry only.
    items.push({
      label: entry.is_dir ? 'Open in File Explorer' : 'Show in File Explorer',
      onClick: () => {
        invoke('reveal_in_file_manager', {
          path: entry.path,
          select: !entry.is_dir,
        }).catch((e) => window.alert(`Open in File Explorer failed: ${e}`))
      },
    })
    // Insert @path(s) — works for any number of selected files (not folders).
    // We don't know is_dir for everything in selection without re-querying, so
    // we treat all targets as candidates; users mostly multi-select files.
    const fileTargets = targets
    if (fileTargets.length > 0) {
      items.push({
        label:
          fileTargets.length > 1
            ? `Insert ${fileTargets.length} @paths`
            : 'Insert @path',
        onClick: () => {
          const combined = fileTargets.map((p) => `@${p}`).join('\n')
          setPendingInsert(combined)
        },
      })
    }
    // Rename: only meaningful for a single entry.
    if (targets.length === 1) {
      items.push({
        label: 'Rename',
        onClick: () => setRenamingPath(entry.path),
      })
    }
    items.push({
      label: targets.length > 1 ? `Duplicate ${targets.length}` : 'Duplicate',
      onClick: async () => {
        let lastNewPath: string | null = null
        for (const src of targets) {
          try {
            // Same directory, auto-rename on collision via " (1)" suffix.
            const newPath = await invoke<string>('unique_destination', {
              path: src,
            })
            await invoke('copy_path', { source: src, destination: newPath })
            lastNewPath = newPath
          } catch (e) {
            window.alert(`Duplicate failed: ${e}`)
          }
        }
        await refreshSidebar()
        // Single-item duplicate: drop into inline rename on the new copy so the
        // user can either type a new name (Enter) or Escape to keep the auto.
        if (targets.length === 1 && lastNewPath) {
          setRenamingPath(lastNewPath)
        }
      },
    })
    items.push({
      label: `Copy${multiSuffix}`,
      onClick: () => setFsClipboard({ paths: targets, mode: 'copy' }),
    })
    items.push({
      label: `Cut${multiSuffix}`,
      onClick: () => setFsClipboard({ paths: targets, mode: 'cut' }),
    })
    if (entry.is_dir && fsClipboard && fsClipboard.paths.length > 0) {
      items.push({
        label: `Paste ${fsClipboard.paths.length > 1 ? `${fsClipboard.paths.length} items ` : ''}into "${entry.name}"`,
        onClick: async () => {
          for (const src of fsClipboard.paths) {
            const srcSep = src.includes('\\') ? '\\' : '/'
            const fileName = src.slice(src.lastIndexOf(srcSep) + 1)
            const dstSep = entry.path.includes('\\') ? '\\' : '/'
            const desired = `${entry.path}${dstSep}${fileName}`
            try {
              // Auto-rename on collision: append " (1)", " (2)", ... so paste
              // never fails with "destination already exists".
              const newPath = await invoke<string>('unique_destination', {
                path: desired,
              })
              if (fsClipboard.mode === 'copy') {
                await invoke('copy_path', { source: src, destination: newPath })
              } else {
                await invoke('rename_path', { oldPath: src, newPath })
                pushAction({ kind: 'rename', from: src, to: newPath })
              }
            } catch (e) {
              window.alert(`Paste "${fileName}" failed: ${e}`)
            }
          }
          if (fsClipboard.mode === 'cut') setFsClipboard(null)
          await refreshSidebar()
        },
      })
    }
    items.push({
      label:
        targets.length > 1
          ? `Delete ${targets.length} items (to trash)`
          : entry.is_dir
          ? 'Delete folder (to trash)'
          : 'Delete (to trash)',
      danger: true,
      onClick: async () => {
        const confirmed = window.confirm(
          targets.length > 1
            ? `להעביר ${targets.length} פריטים לפח? אפשר לבטל עם Ctrl+Z.`
            : entry.is_dir
            ? `להעביר את התיקייה "${entry.name}" לפח? אפשר לבטל עם Ctrl+Z.`
            : `להעביר את "${entry.name}" לפח? אפשר לבטל עם Ctrl+Z.`
        )
        if (!confirmed) return
        for (const path of targets) {
          try {
            const trashPath = await invoke<string>('move_to_trash', { path })
            pushAction({
              kind: 'delete',
              originalPath: path,
              trashPath,
            })
          } catch (e) {
            window.alert(`Delete failed for ${path}: ${e}`)
          }
        }
        setSelection(new Set())
        await refreshSidebar()
      },
    })
    return items
  }, [
    ctxMenu,
    refreshSidebar,
    pushAction,
    fsClipboard,
    selection,
    cwd,
    handleNewFile,
    handleNewFolder,
  ])

  // Commit an inline rename. Builds the new path from the entry's directory
  // and the new name, calls the Rust command, and pushes the action onto
  // the undo stack.
  const handleRenameCommit = useCallback(
    async (entry: FsEntry, newName: string) => {
      setRenamingPath(null)
      const sep = entry.path.includes('\\') ? '\\' : '/'
      const idx = entry.path.lastIndexOf(sep)
      const parent = entry.path.slice(0, idx)
      const newPath = `${parent}${sep}${newName}`
      if (newPath === entry.path) return
      try {
        await invoke('rename_path', { oldPath: entry.path, newPath })
        pushAction({ kind: 'rename', from: entry.path, to: newPath })
        await refreshSidebar()
      } catch (e) {
        window.alert(`Rename failed: ${e}`)
      }
    },
    [refreshSidebar, pushAction]
  )

  const handleRenameCancel = useCallback(() => {
    setRenamingPath(null)
  }, [])

  // Selection logic. Plain click selects just one. Ctrl/Cmd+Click toggles a
  // path in/out of the selection. Shift+Click selects a range from the last
  // anchor to the current path within the top-level visible entries.
  const handleSelect = useCallback(
    (path: string, e: React.MouseEvent) => {
      if (e.ctrlKey || e.metaKey) {
        setSelection((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
        lastSelectedRef.current = path
        return
      }
      if (e.shiftKey && lastSelectedRef.current && sidebarEntries) {
        const flat = sidebarEntries.map((entry) => entry.path)
        const a = flat.indexOf(lastSelectedRef.current)
        const b = flat.indexOf(path)
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a]
          setSelection(new Set(flat.slice(lo, hi + 1)))
          return
        }
      }
      setSelection(new Set([path]))
      lastSelectedRef.current = path
    },
    [sidebarEntries]
  )

  const handleClearSelection = useCallback(() => {
    setSelection(new Set())
    lastSelectedRef.current = null
  }, [])

  const handleSetSelection = useCallback((next: Set<string>) => {
    setSelection(next)
    // Anchor on the last-added entry so subsequent shift-clicks make sense.
    const arr = Array.from(next)
    lastSelectedRef.current = arr[arr.length - 1] ?? null
  }, [])

  // Sidebar keyboard nav: arrow keys move focus through visible nodes (using
  // DOM order via [data-fs-path]), Shift+arrows extend selection, Ctrl+A
  // select all, Enter triggers the default action (open viewer / toggle
  // folder), F2 starts rename, Delete moves to trash. Skipped when the
  // user is typing in an input/textarea.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Skip all sidebar keyboard nav when the user is editing text anywhere
      // (composer, inline rename, CodeMirror in the file viewer, etc.).
      if (isEditingSurface(e)) return
      if (!sidebarOpen) return

      const nodes = Array.from(document.querySelectorAll('[data-fs-path]'))
      const paths = nodes
        .map((n) => n.getAttribute('data-fs-path'))
        .filter((p): p is string => !!p)
      if (paths.length === 0) return

      const current = lastSelectedRef.current
      const currIdx = current ? paths.indexOf(current) : -1

      const moveTo = (idx: number, extend: boolean) => {
        const clamped = Math.max(0, Math.min(paths.length - 1, idx))
        const newPath = paths[clamped]
        if (extend) {
          setSelection((prev) => new Set([...prev, newPath]))
        } else {
          setSelection(new Set([newPath]))
        }
        lastSelectedRef.current = newPath
        ;(nodes[clamped] as HTMLElement).scrollIntoView({ block: 'nearest' })
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveTo((currIdx < 0 ? 0 : currIdx + 1), e.shiftKey)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveTo((currIdx < 0 ? 0 : currIdx - 1), e.shiftKey)
      } else if (e.key === 'Home') {
        e.preventDefault()
        moveTo(0, e.shiftKey)
      } else if (e.key === 'End') {
        e.preventDefault()
        moveTo(paths.length - 1, e.shiftKey)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelection(new Set(paths))
      } else if (e.key === 'Enter' && currIdx >= 0) {
        e.preventDefault()
        ;(nodes[currIdx] as HTMLElement).click()
      } else if (e.key === 'F2' && current) {
        e.preventDefault()
        setRenamingPath(current)
      } else if (e.key === 'Delete' && selection.size > 0) {
        e.preventDefault()
        ;(async () => {
          const targets = Array.from(selection)
          const confirmed = window.confirm(
            targets.length > 1
              ? `להעביר ${targets.length} פריטים לפח?`
              : `להעביר את "${targets[0].split(/[\\/]/).pop()}" לפח?`
          )
          if (!confirmed) return
          for (const path of targets) {
            try {
              const trashPath = await invoke<string>('move_to_trash', { path })
              pushAction({ kind: 'delete', originalPath: path, trashPath })
            } catch (err) {
              window.alert(`Delete failed for ${path}: ${err}`)
            }
          }
          setSelection(new Set())
          await refreshSidebar()
        })()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen, selection, refreshSidebar, pushAction])

  // Load persisted sessions on mount. The state.json can be either a legacy
  // sessions array (old format) or a wrapper object { sessions, undoStack,
  // redoStack } (new). Restore both shapes gracefully.
  useEffect(() => {
    invoke<unknown>('load_sessions')
      .then((data) => {
        let sessionsArr: unknown[] = []
        if (Array.isArray(data)) {
          sessionsArr = data
        } else if (data && typeof data === 'object') {
          const obj = data as {
            sessions?: unknown[]
            undoStack?: unknown[]
            redoStack?: unknown[]
          }
          sessionsArr = obj.sessions ?? []
          if (Array.isArray(obj.undoStack))
            setUndoStack(obj.undoStack as FsAction[])
          if (Array.isArray(obj.redoStack))
            setRedoStack(obj.redoStack as FsAction[])
        }
        if (sessionsArr.length > 0) {
          const loaded = sessionsArr.map(fromPersisted)
          setSessions(loaded)
          setActiveUid(loaded[loaded.length - 1].uid)
          const max = loaded.reduce((acc, s) => {
            const m = /שיחה (\d+)/.exec(s.title)
            return m ? Math.max(acc, parseInt(m[1], 10)) : acc
          }, 1)
          sessionCounter.current = max
        }
      })
      .catch((e) => console.error('load_sessions failed:', e))
      .finally(() => setHasLoaded(true))
  }, [])

  // Save sessions on a debounce. Sessions are saved with 200ms debounce
  // (chatty but harmless coalescing of message updates).
  useEffect(() => {
    if (!hasLoaded) return
    const timer = setTimeout(() => {
      const payload = {
        sessions: sessions.map(toPersistable),
        undoStack,
        redoStack,
      }
      invoke('save_sessions', { sessions: payload }).catch((e) =>
        console.error('save_sessions failed:', e)
      )
    }, 200)
    return () => clearTimeout(timer)
  }, [sessions, hasLoaded])

  // Save undo/redo immediately (no debounce) when they change. The action that
  // just happened may trigger a Tauri dev rebuild (file watcher), which kills
  // the app — we need to flush before that happens so undo survives the restart.
  useEffect(() => {
    if (!hasLoaded) return
    const payload = {
      sessions: sessions.map(toPersistable),
      undoStack,
      redoStack,
    }
    invoke('save_sessions', { sessions: payload }).catch((e) =>
      console.error('save_sessions failed:', e)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undoStack, redoStack, hasLoaded])

  const active = useMemo(
    () => sessions.find((s) => s.uid === activeUid),
    [sessions, activeUid]
  )

  useEffect(() => {
    let cancelled = false
    const unlistenFns: UnlistenFn[] = []

    const register = async <T,>(
      name: string,
      handler: (payload: T) => void
    ): Promise<void> => {
      const fn = await listen<T>(name, (event) => handler(event.payload))
      if (cancelled) fn()
      else unlistenFns.push(fn)
    }

    register<{
      session_uid: string
      subtype: string
      data: {
        session_id?: string
        model?: string
        slash_commands?: string[]
      }
    }>('sdk:system', (payload) => {
      if (payload.subtype !== 'init') return
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            claudeSessionId: payload.data?.session_id ?? s.claudeSessionId,
            model: payload.data?.model ?? s.model,
            slashCommands:
              payload.data?.slash_commands && payload.data.slash_commands.length > 0
                ? payload.data.slash_commands
                : s.slashCommands,
          }
        })
      )
    })

    register<{ session_uid: string; tool_name: string; input: Record<string, unknown> }>(
      'sdk:tool_use',
      (payload) => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== payload.session_uid) return s
            return {
              ...s,
              messages: [
                ...s.messages,
                {
                  id: crypto.randomUUID(),
                  role: 'tool',
                  text: '',
                  tool: {
                    name: payload.tool_name,
                    input: payload.input,
                    status: 'running',
                  },
                },
              ],
            }
          })
        )
      }
    )

    register<{
      session_uid: string
      input: number
      output: number
      cache_read: number
      cache_creation: number
    }>('sdk:tokens', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            liveTokens: {
              input: payload.input,
              output: payload.output,
              cacheRead: payload.cache_read,
              cacheCreation: payload.cache_creation,
            },
          }
        })
      )
    })

    register<{ session_uid: string; tool_use_id: string; success: boolean }>(
      'sdk:tool_result',
      (payload) => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== payload.session_uid) return s
            // Mark the most recent still-running tool bubble as done.
            const msgs = [...s.messages]
            for (let i = msgs.length - 1; i >= 0; i--) {
              const m = msgs[i]
              if (m.role === 'tool' && m.tool && m.tool.status === 'running') {
                msgs[i] = {
                  ...m,
                  tool: {
                    ...m.tool,
                    status: payload.success ? 'done' : 'error',
                  },
                }
                break
              }
            }
            return { ...s, messages: msgs }
          })
        )
      }
    )

    register<{ session_uid: string; text: string }>('sdk:thinking', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            messages: [
              ...s.messages,
              { id: crypto.randomUUID(), role: 'thinking', text: payload.text },
            ],
          }
        })
      )
    })

    register<{ session_uid: string; text: string }>('sdk:assistant', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            messages: [
              ...s.messages,
              { id: crypto.randomUUID(), role: 'assistant', text: payload.text },
            ],
          }
        })
      )
    })

    register<{
      session_uid: string
      session_id: string
      total_cost_usd: number | null
      duration_ms: number | null
      is_error: boolean
      input_tokens: number | null
      output_tokens: number | null
      cache_read_input_tokens: number | null
      cache_creation_input_tokens: number | null
    }>('sdk:result', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          const cost = payload.total_cost_usd
          const tokens: TokenUsage = {
            input: payload.input_tokens ?? 0,
            output: payload.output_tokens ?? 0,
            cacheRead: payload.cache_read_input_tokens ?? 0,
            cacheCreation: payload.cache_creation_input_tokens ?? 0,
          }
          // Attach cost + tokens + duration to the most recent assistant bubble.
          let messages = s.messages
          messages = [...s.messages]
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === 'assistant' && messages[i].cost === undefined) {
              messages[i] = {
                ...messages[i],
                cost: cost ?? undefined,
                tokens,
                durationMs: payload.duration_ms ?? undefined,
              }
              break
            }
          }
          return {
            ...s,
            claudeSessionId: payload.session_id || s.claudeSessionId,
            totalCost: cost != null ? s.totalCost + cost : s.totalCost,
            totalTokens: {
              input: s.totalTokens.input + tokens.input,
              output: s.totalTokens.output + tokens.output,
              cacheRead: s.totalTokens.cacheRead + tokens.cacheRead,
              cacheCreation: s.totalTokens.cacheCreation + tokens.cacheCreation,
            },
            messages,
            isStreaming: false,
            streamStartedAt: null,
            liveTokens: null,
          }
        })
      )
    })

    register<{ session_uid: string; message: string }>('sdk:error', (payload) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid === payload.session_uid
            ? {
                ...s,
                error: payload.message,
                isStreaming: false,
                streamStartedAt: null,
                liveTokens: null,
              }
            : s
        )
      )
    })

    register<{ session_uid: string; message: string }>('sdk:cancelled', (payload) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid === payload.session_uid
            ? { ...s, isStreaming: false, streamStartedAt: null, liveTokens: null }
            : s
        )
      )
    })

    return () => {
      cancelled = true
      unlistenFns.forEach((fn) => fn())
    }
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    })
  }, [active?.messages.length])

  const handleNewSession = useCallback(() => {
    sessionCounter.current += 1
    const s = newSession(sessionCounter.current)
    setSessions((prev) => [...prev, s])
    setActiveUid(s.uid)
  }, [])

  const handleCloseSession = useCallback(
    (uid: string) => {
      setSessions((prev) => {
        const next = prev.filter((s) => s.uid !== uid)
        if (next.length === 0) {
          // No tabs left — reset the counter so the auto-created replacement is
          // "שיחה 1" again instead of inheriting whatever number we were on.
          sessionCounter.current = 1
          const fresh = newSession(1)
          setActiveUid(fresh.uid)
          return [fresh]
        }
        if (uid === activeUid) {
          setActiveUid(next[next.length - 1].uid)
        }
        return next
      })
    },
    [activeUid]
  )

  const handleModelChange = useCallback(
    (value: string | null) => {
      if (!active) return
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, selectedModel: value } : s))
      )
    },
    [active]
  )

  const handlePermissionChange = useCallback(
    (value: PermissionMode) => {
      if (!active) return
      if (value === 'bypassPermissions' && active.permissionMode !== 'bypassPermissions') {
        setBypassConfirmFor(active.uid)
        return
      }
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, permissionMode: value } : s))
      )
    },
    [active]
  )

  const handleEffortChange = useCallback(
    (value: Effort | null) => {
      if (!active) return
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, effort: value } : s))
      )
    },
    [active]
  )

  const handleConfirmBypass = useCallback(() => {
    if (!bypassConfirmFor) return
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === bypassConfirmFor ? { ...s, permissionMode: 'bypassPermissions' } : s
      )
    )
    setBypassConfirmFor(null)
  }, [bypassConfirmFor])

  const handleCancelBypass = useCallback(() => {
    setBypassConfirmFor(null)
  }, [])

  const handleCancel = useCallback(async () => {
    if (!active) return
    try {
      await invoke('cancel_session', { sessionUid: active.uid })
    } catch (e) {
      console.error('cancel_session failed:', e)
    }
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === active.uid ? { ...s, isStreaming: false } : s
      )
    )
  }, [active])

  // Live elapsed-time tick. While any session is streaming, force a re-render
  // every 250ms so the "Churned for Xs" indicator updates smoothly.
  const [, setTick] = useState(0)
  useEffect(() => {
    const anyStreaming = sessions.some((s) => s.isStreaming)
    if (!anyStreaming) return
    const t = setInterval(() => setTick((n) => n + 1), 250)
    return () => clearInterval(t)
  }, [sessions])

  // Actually fires the prompt to claude. handleSend below routes through here
  // either directly (idle) or after a queued message's turn finishes.
  const fireSend = useCallback(
    async (
      target: Session,
      text: string,
      attachments: Attachment[]
    ): Promise<void> => {
      const trimmedText = text.trim()
      const promptParts: string[] = []
      if (trimmedText) {
        promptParts.push(trimmedText)
      } else if (attachments.length > 0) {
        promptParts.push('קבצים מצורפים:')
      }
      for (const a of attachments) {
        promptParts.push(`@${a.path}`)
      }
      const fullPrompt = promptParts.join('\n')

      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== target.uid) return s
          const isFirstMessage = s.messages.length === 0
          return {
            ...s,
            error: null,
            isStreaming: true,
            streamStartedAt: Date.now(),
            messages: [
              ...s.messages,
              {
                id: crypto.randomUUID(),
                role: 'user',
                text,
                attachments: attachments.length > 0 ? attachments : undefined,
              },
            ],
            title: isFirstMessage
              ? text.slice(0, 30).trim() || attachments[0]?.name || s.title
              : s.title,
          }
        })
      )
      try {
        await invoke('start_session', {
          sessionUid: target.uid,
          prompt: fullPrompt,
          resumeId: target.claudeSessionId,
          model: target.selectedModel,
          permissionMode: target.permissionMode,
          effort: target.effort,
          cwd,
        })
      } catch (e) {
        const msg = String(e)
        setSessions((prev) =>
          prev.map((s) =>
            s.uid === target.uid
              ? { ...s, error: msg, isStreaming: false, streamStartedAt: null }
              : s
          )
        )
      }
    },
    []
  )

  const handleSend = useCallback(
    (text: string, attachments: Attachment[]) => {
      const target = active
      if (!target) return
      // If the active session is currently streaming, queue the message; it'll
      // auto-fire when the current turn completes (see the queue-drain effect).
      if (target.isStreaming) {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== target.uid) return s
            return {
              ...s,
              queue: [...s.queue, { text, attachments }],
              messages: [
                ...s.messages,
                {
                  id: crypto.randomUUID(),
                  role: 'user',
                  text,
                  attachments: attachments.length > 0 ? attachments : undefined,
                  pending: true,
                },
              ],
            }
          })
        )
        return
      }
      fireSend(target, text, attachments)
    },
    [active, fireSend]
  )

  // Cancel the current turn AND send a new message immediately. Used by the
  // "החלף" (replace) button + Ctrl+Enter shortcut while streaming.
  const handleInterruptSend = useCallback(
    async (text: string, attachments: Attachment[]) => {
      if (!active) return
      try {
        await invoke('cancel_session', { sessionUid: active.uid })
      } catch (e) {
        console.error('cancel_session failed:', e)
      }
      setTimeout(() => {
        setSessions((prev) =>
          prev.map((s) =>
            s.uid === active.uid
              ? { ...s, isStreaming: false, streamStartedAt: null, liveTokens: null }
              : s
          )
        )
        fireSend({ ...active, isStreaming: false }, text, attachments)
      }, 50)
    },
    [active, fireSend]
  )

  // Whenever a session goes from streaming -> idle and has queued prompts,
  // shift the next one and fire it. Use a ref so we don't fire twice for the
  // same queue entry across re-renders.
  const queueDrainGuard = useRef<Set<string>>(new Set())
  useEffect(() => {
    sessions.forEach((s) => {
      if (s.isStreaming) {
        queueDrainGuard.current.delete(s.uid)
        return
      }
      if (s.queue.length === 0) return
      // Guard against firing twice for the same turn.
      const guardKey = `${s.uid}:${s.messages.length}`
      if (queueDrainGuard.current.has(guardKey)) return
      queueDrainGuard.current.add(guardKey)
      const next = s.queue[0]
      // Remove the pre-appended user bubble we added when queueing (fireSend
      // will append its own). Also shift the queue.
      setSessions((prev) =>
        prev.map((p) => {
          if (p.uid !== s.uid) return p
          // Find and remove the most recent user message that matches the
          // queued text (added when we queued it). We re-append it inside
          // fireSend, so removing avoids a duplicate bubble.
          const msgs = [...p.messages]
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (
              msgs[i].role === 'user' &&
              msgs[i].text === next.text &&
              (msgs[i].attachments?.length ?? 0) ===
                (next.attachments.length ?? 0)
            ) {
              msgs.splice(i, 1)
              break
            }
          }
          return { ...p, queue: p.queue.slice(1), messages: msgs }
        })
      )
      fireSend(s, next.text, next.attachments)
    })
  }, [sessions, fireSend])

  return (
    <div className="h-full bg-gray-50 text-gray-900 flex flex-col">
      <StatusBar
        active={active}
        cwd={cwd}
        onChooseWorkspace={handleChooseWorkspace}
        onWorkspaceContextMenu={(x, y) => setWorkspaceCtx({ x, y })}
        onWorkspaceDoubleClick={() => setWorkspaceRenaming(true)}
        renaming={workspaceRenaming}
        onRenameCommit={handleWorkspaceRenameCommit}
        onRenameCancel={() => setWorkspaceRenaming(false)}
      />
      <TabStrip
        sessions={sessions}
        activeUid={activeUid}
        onSelect={setActiveUid}
        onNew={handleNewSession}
        onClose={handleCloseSession}
      />
      {active?.permissionMode === 'bypassPermissions' && (
        <BypassBanner onRevert={() => handlePermissionChange('default')} />
      )}
      <div className="flex-1 flex overflow-hidden">
        {sidebarOpen && (
          <Sidebar
            cwd={cwd}
            entries={sidebarEntries}
            onFileClick={handleSidebarFileClick}
            onNewFile={handleNewFile}
            onRefresh={refreshSidebar}
            onContextMenu={setCtxMenu}
            onMoveInto={moveIntoFolder}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            refreshNonce={refreshNonce}
            selection={selection}
            onSelect={handleSelect}
            onClearSelection={handleClearSelection}
            onSetSelection={handleSetSelection}
            renamingPath={renamingPath}
            onRenameCommit={handleRenameCommit}
            onRenameCancel={handleRenameCancel}
          />
        )}
        {/* Unified edge toggle. Sits between the sidebar (or its absence) and
            the main content. Distinct background so the boundary is visible
            against both the gray-100 sidebar and the gray-50 chat area. */}
        <button
          onClick={() => setSidebarOpen((o) => !o)}
          className="group w-4 shrink-0 border-x border-gray-200 bg-gray-200 hover:bg-gray-300 active:bg-gray-400 flex items-center justify-center transition-colors"
          title={sidebarOpen ? 'Hide file tree' : 'Show file tree'}
          aria-label={sidebarOpen ? 'Hide file tree' : 'Show file tree'}
        >
          <span className="text-base font-extrabold leading-none text-gray-700 group-hover:text-gray-900 select-none transition-colors">
            {sidebarOpen ? '‹' : '›'}
          </span>
        </button>
        <div className="flex-1 flex flex-col overflow-hidden">
          <main ref={scrollRef} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl px-6 py-6 space-y-4">
              {active && active.messages.length === 0 && (
                <div dir="rtl" className="text-center text-gray-500 py-16">
                  <p className="text-lg">שלום! זוהי שיחה חדשה.</p>
                  <p className="text-sm mt-2">
                    כתוב הודעה, הדבק תמונה, או צרף קובץ עם 📎. אפשר גם ללחוץ על קובץ בסרגל
                    הצד כדי להוסיף אותו להודעה.
                  </p>
                </div>
              )}
              {active?.messages.map((m) => (
                <ChatBubble key={m.id} message={m} />
              ))}
              {active?.error && (
                <div
                  dir="ltr"
                  className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 font-mono"
                >
                  <div className="font-semibold mb-1">SDK error</div>
                  <div className="whitespace-pre-wrap">{active.error}</div>
                </div>
              )}
            </div>
          </main>
          {active && (
            <Toolbar
              session={active}
              onModelChange={handleModelChange}
              onPermissionChange={handlePermissionChange}
              onEffortChange={handleEffortChange}
            />
          )}
          <StreamingStatus
            startedAt={active?.streamStartedAt ?? null}
            slashCommands={active?.slashCommands ?? []}
            liveTokens={active?.liveTokens ?? null}
          />
          <Composer
            onSend={handleSend}
            onInterruptSend={handleInterruptSend}
            onCancel={handleCancel}
            streaming={active?.isStreaming ?? false}
            queuedCount={active?.queue.length ?? 0}
            pendingInsert={pendingInsert}
            onInsertHandled={() => setPendingInsert(null)}
            pendingAttachments={pendingAttachments}
            onAttachmentsHandled={() => setPendingAttachments(null)}
          />
        </div>
      </div>
      {bypassConfirmFor && (
        <BypassConfirmModal
          onConfirm={handleConfirmBypass}
          onCancel={handleCancelBypass}
        />
      )}
      {viewerState && (
        <FileViewerModal
          path={viewerState.path}
          initialEdit={viewerState.edit}
          onClose={() => setViewerState(null)}
        />
      )}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxItems}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {workspaceCtx && (
        <ContextMenu
          x={workspaceCtx.x}
          y={workspaceCtx.y}
          items={workspaceCtxItems}
          onClose={() => setWorkspaceCtx(null)}
        />
      )}
    </div>
  )
}

export default App
