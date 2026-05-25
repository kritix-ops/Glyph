// Tasks section for the right sidebar.
//
// _plans/2026-05-26-todos.md — PR3 (UI).
//
// Renders the active session's GlyphTodoList: status icon + content
// per row, click status to advance, hover-revealed × to delete, an
// inline "+ Add task" composer, and a small "Clear all" button in
// the section header. Hidden entirely when the list is empty.
//
// Wired into RightSidebar.tsx at the top of the scrollable area so
// the user's plan stays visible above the session archive lists.
// All mutations go through a single `onAction` dispatch prop that
// App.tsx implements via the pure helpers in todoStore.ts — this
// component is intentionally stateless about persistence.
//
// Selection-preservation note (rule 16 + the 2026-05-26 perma-fix):
// the rows render plain text via {content}/{activeForm}, no
// ReactMarkdown, so the AssistantMarkdownBody contract doesn't
// apply here. Re-rendering the section on every parent render is
// fine.
//
// Observability — every meaningful event logs `[glyph todo ui …]`
// per rule #14.

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GlyphTodo, GlyphTodoList, GlyphTodoStatus } from '../todoStore'

// ───────────────────────── action contract ─────────────────────────

// Discriminated union the section dispatches. App.tsx maps each to
// the matching pure helper in todoStore and runs the result through
// setSessions. Keeping the contract narrow (kind + payload) means
// adding a new operation later is one branch instead of one prop.
export type TodoAction =
  | { kind: 'add'; content: string; activeForm?: string }
  | { kind: 'edit'; id: string; content?: string; activeForm?: string }
  | { kind: 'delete'; id: string }
  | { kind: 'setStatus'; id: string; status: GlyphTodoStatus }
  | { kind: 'clearAll' }

export interface TasksSectionProps {
  // The active session's todo list. Null/undefined when the session
  // has never had any todos — section auto-hides in that case.
  list: GlyphTodoList | null | undefined
  // Stable session uid for logging (not required for dispatch — that
  // happens via onAction, which closes over the session in App.tsx).
  sessionUid: string
  // Single dispatcher for every mutation. App.tsx wires it to
  // setSessions + the todoStore helpers.
  onAction: (action: TodoAction) => void
}

// ───────────────────────── status icon ─────────────────────────

// Tiny SVG icons matching the existing Glyph stroke style (1.5
// stroke-width, rounded caps). Sized 14px to align with the text
// metrics in this section.
function StatusIcon({ status }: { status: GlyphTodoStatus }) {
  const base = 'shrink-0 transition-colors'
  switch (status) {
    case 'pending':
      return (
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className={`${base} text-fg-2`}
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5" />
        </svg>
      )
    case 'in_progress':
      return (
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className={`${base} text-amber-500 animate-pulse`}
          aria-hidden="true"
        >
          {/* Half-filled disc evocative of a progress dial. */}
          <circle cx="8" cy="8" r="5" />
          <path d="M 8 3 A 5 5 0 0 1 8 13 Z" fill="currentColor" />
        </svg>
      )
    case 'completed':
      return (
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`${base} text-emerald-600`}
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5" />
          <path d="M 5.5 8 L 7.5 10 L 11 6" />
        </svg>
      )
    case 'failed':
      return (
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          className={`${base} text-red-600`}
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5" />
          <path d="M 5.5 5.5 L 10.5 10.5 M 10.5 5.5 L 5.5 10.5" />
        </svg>
      )
  }
}

// Cycle pending → in_progress → completed → pending. `failed` is
// only set by the model via glyph_todo_update_status; the manual
// toggle skips over it to avoid accidental "failed" tagging.
function nextStatus(status: GlyphTodoStatus): GlyphTodoStatus {
  if (status === 'pending') return 'in_progress'
  if (status === 'in_progress') return 'completed'
  if (status === 'completed') return 'pending'
  // failed → pending (re-arm the row)
  return 'pending'
}

// ───────────────────────── row ─────────────────────────

function TodoRow({
  todo,
  onAction,
}: {
  todo: GlyphTodo
  onAction: (action: TodoAction) => void
}) {
  const { t } = useTranslation('chrome')
  const isCompleted = todo.status === 'completed'
  // Use activeForm while in_progress (matches the contract the
  // Anthropic TodoWrite tool established); fall back to content
  // otherwise.
  const displayText =
    todo.status === 'in_progress' && todo.activeForm
      ? todo.activeForm
      : todo.content
  return (
    <li
      className="group flex items-start gap-2 px-3 py-1.5 hover:bg-surface-3 transition-colors"
      data-todo-id={todo.id}
      data-todo-source={todo.source}
      data-todo-status={todo.status}
    >
      {/* Status button — click to advance. The button is the
          status icon; the affordance is "this is interactive" via
          cursor + focus ring. */}
      <button
        type="button"
        onClick={() => {
          const next = nextStatus(todo.status)
          console.info('[glyph todo ui] status click', {
            id: todo.id,
            from: todo.status,
            to: next,
            source: todo.source,
          })
          onAction({ kind: 'setStatus', id: todo.id, status: next })
        }}
        className="mt-0.5 rounded p-0.5 hover:bg-surface-2 focus:outline-none focus:ring-2 focus:ring-amber-300"
        title={t('tasks.toggleStatusTitle')}
        aria-label={t('tasks.toggleStatusAria', { status: todo.status })}
      >
        <StatusIcon status={todo.status} />
      </button>
      {/* Row text — wraps. dir="auto" so Hebrew rows align RTL and
          English rows align LTR per-row (memory:
          feedback_rtl_per_line). */}
      <span
        dir="auto"
        className={`flex-1 min-w-0 text-xs leading-snug break-words ${
          isCompleted ? 'text-fg-3 line-through' : 'text-fg-1'
        }`}
      >
        {displayText}
      </span>
      {/* Hover-revealed delete. Stops propagation so the click
          doesn't bubble to the status button (they're not siblings
          in the DOM but defensive). */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          console.info('[glyph todo ui] delete', {
            id: todo.id,
            source: todo.source,
          })
          onAction({ kind: 'delete', id: todo.id })
        }}
        className="shrink-0 mt-0.5 text-fg-3 hover:text-red-600 opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-amber-300 rounded leading-none px-1"
        title={t('tasks.deleteTitle')}
        aria-label={t('tasks.deleteAria')}
      >
        ×
      </button>
    </li>
  )
}

// ───────────────────────── add composer ─────────────────────────

function AddTaskComposer({
  onAction,
}: {
  onAction: (action: TodoAction) => void
}) {
  const { t } = useTranslation('chrome')
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Focus the input when it appears so the user can start typing
  // immediately. Mirrors how the search input behaves elsewhere in
  // this sidebar.
  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])
  const commit = () => {
    const content = draft.trim()
    if (!content) {
      setOpen(false)
      setDraft('')
      return
    }
    console.info('[glyph todo ui] add', { content })
    onAction({ kind: 'add', content })
    setDraft('')
    // Stay open so the user can add another in succession (matches
    // the WhatsApp / Notion "+ add" patterns). Esc closes.
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          console.info('[glyph todo ui] add open composer')
          setOpen(true)
        }}
        className="w-full text-start px-3 py-1.5 text-xs text-fg-2 hover:text-fg-1 hover:bg-surface-3 transition-colors"
      >
        + {t('tasks.addPlaceholder')}
      </button>
    )
  }
  return (
    <div className="px-3 py-1.5 flex items-center gap-2">
      <input
        ref={inputRef}
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            console.info('[glyph todo ui] add cancel')
            setDraft('')
            setOpen(false)
          }
        }}
        placeholder={t('tasks.addPlaceholder')}
        dir="auto"
        className="flex-1 min-w-0 px-2 py-1 text-xs bg-surface-0 border border-default rounded focus:outline-none focus:ring-2 focus:ring-sky-200 focus:border-sky-400 placeholder:text-fg-3"
      />
      <button
        type="button"
        onClick={commit}
        className="shrink-0 text-xs px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-amber-300"
      >
        {t('tasks.addSave')}
      </button>
    </div>
  )
}

// ───────────────────────── section ─────────────────────────

export function TasksSection({ list, sessionUid, onAction }: TasksSectionProps) {
  const { t } = useTranslation('chrome')
  // Always render the section so the user can bootstrap a manual
  // list even on a fresh session — without this, the +Add affordance
  // would be inaccessible until Claude wrote the first list (rule 10:
  // a lazy user wants to type a task and have it appear, not "send
  // a message and hope the model uses the right tool"). The cost is
  // a small "Tasks 0/0" header in the sidebar when empty; the master
  // `chat.todos.enabled` setting (PR5) and the sidebar being closed
  // by default both blunt that cost.
  //
  // The Clear-all button hides on empty since it has nothing to act
  // on; everything else stays.
  const items = list?.items ?? []
  const total = items.length
  const completed = items.filter((i) => i.status === 'completed').length
  return (
    <section
      aria-label={t('tasks.title')}
      data-session-uid={sessionUid}
    >
      <header className="px-3 py-2 bg-surface-3 flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wider text-fg-1 select-none">
          {t('tasks.title')}
          <span className="ms-2 font-normal text-fg-2 normal-case tracking-normal">
            {completed} / {total}
          </span>
        </h3>
        {total > 0 && (
          <button
            type="button"
            onClick={() => {
              // No confirm — Undo would be the right affordance long
              // term, but for v1 the user can re-add or wait for the
              // model to re-fire glyph_todo_set. Log loudly so the
              // action is recoverable from console scrub.
              console.info('[glyph todo ui] clear all', {
                sessionUid,
                count: total,
              })
              onAction({ kind: 'clearAll' })
            }}
            className="text-[10px] text-fg-3 hover:text-red-600 px-1 py-0.5 rounded hover:bg-surface-2 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-300"
            title={t('tasks.clearAllTitle')}
            aria-label={t('tasks.clearAllAria')}
          >
            {t('tasks.clearAll')}
          </button>
        )}
      </header>
      {items.length > 0 ? (
        <ul>
          {items.map((todo) => (
            <TodoRow key={todo.id} todo={todo} onAction={onAction} />
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2 text-[11px] text-fg-3 select-none">
          {t('tasks.emptyHint')}
        </p>
      )}
      <AddTaskComposer onAction={onAction} />
    </section>
  )
}
