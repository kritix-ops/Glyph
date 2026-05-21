// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Read-only keybindings reference (Pattern A modal). Glyph-native
// equivalent of the CLI's /keybindings — but where the CLI
// configures terminal-side key handling, this just enumerates the
// chords Glyph itself listens for. Static content; the actual
// rebinding UI lives in the Glyph Settings > Shortcuts pane.
//
// Pure component move: no state shared with App, no shared types,
// no helpers — just useTranslation + the close prop.

import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

interface KeybindingsModalProps {
  onClose: () => void
}

export function KeybindingsModal({ onClose }: KeybindingsModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph keybindings] KeybindingsModal rendered')
  useEffect(() => {

    console.info('[glyph keybindings] modal mounted - Esc to close')
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)

      console.info('[glyph keybindings] modal unmounted')
    }
  }, [onClose])

  // Grouped reference. Description column gets the active UI language;
  // keys are Latin so they read LTR inside an RTL row - dir="ltr" on the
  // kbd cell keeps the visual order natural.
  const groups: Array<{ title: string; rows: Array<{ keys: string; desc: string }> }> = [
    {
      title: tr('keybindings.sessions.title'),
      rows: [
        { keys: 'Ctrl/Cmd + T', desc: tr('keybindings.sessions.newSession') },
        { keys: 'Ctrl/Cmd + Shift + T', desc: tr('keybindings.sessions.reopenLast') },
        { keys: 'Ctrl/Cmd + W', desc: tr('keybindings.sessions.closeActive') },
        { keys: 'Ctrl/Cmd + Tab', desc: tr('keybindings.sessions.nextSession') },
        { keys: 'Ctrl/Cmd + Shift + Tab', desc: tr('keybindings.sessions.previousSession') },
        { keys: 'Ctrl/Cmd + 1..8', desc: tr('keybindings.sessions.byNumber') },
        { keys: 'Ctrl/Cmd + 9', desc: tr('keybindings.sessions.lastSession') },
        { keys: 'Ctrl/Cmd + K', desc: tr('keybindings.sessions.paletteGlobal') },
        { keys: 'Ctrl/Cmd + P', desc: tr('keybindings.sessions.sessionSearch') },
      ],
    },
    {
      title: tr('keybindings.composer.title'),
      rows: [
        { keys: 'Enter', desc: tr('keybindings.composer.enter') },
        { keys: 'Shift + Enter', desc: tr('keybindings.composer.shiftEnter') },
        { keys: 'Ctrl/Cmd + Enter', desc: tr('keybindings.composer.ctrlEnter') },
        { keys: '/', desc: tr('keybindings.composer.slash') },
        { keys: '@', desc: tr('keybindings.composer.atSign') },
      ],
    },
    {
      title: tr('keybindings.palette.title'),
      rows: [
        { keys: '↑ / ↓', desc: tr('keybindings.palette.navigate') },
        { keys: 'Enter / Tab', desc: tr('keybindings.palette.activate') },
        { keys: 'Esc', desc: tr('keybindings.palette.closeKeep') },
      ],
    },
    {
      title: tr('keybindings.pickers.title'),
      rows: [
        { keys: '↑ / ↓', desc: tr('keybindings.pickers.navigate') },
        { keys: 'Enter', desc: tr('keybindings.pickers.select') },
        { keys: 'Esc', desc: tr('keybindings.pickers.escClose') },
        { keys: tr('keybindings.pickers.backdropLabel'), desc: tr('keybindings.pickers.backdropClose') },
      ],
    },
    {
      title: tr('keybindings.voice.title'),
      rows: [
        { keys: tr('keybindings.voice.micClickLabel'), desc: tr('keybindings.voice.micClickAction') },
        { keys: tr('keybindings.voice.micRightClickLabel'), desc: tr('keybindings.voice.micRightClickAction') },
        { keys: tr('keybindings.voice.silenceLabel'), desc: tr('keybindings.voice.silenceAction') },
      ],
    },
    {
      title: tr('keybindings.files.title'),
      rows: [
        { keys: tr('keybindings.files.ctrlClickLabel'), desc: tr('keybindings.files.ctrlClickAction') },
        { keys: tr('keybindings.files.shiftClickLabel'), desc: tr('keybindings.files.shiftClickAction') },
        { keys: tr('keybindings.files.dragLabel'), desc: tr('keybindings.files.dragAction') },
        { keys: tr('keybindings.files.rightClickLabel'), desc: tr('keybindings.files.rightClickAction') },
      ],
    },
    {
      title: tr('keybindings.general.title'),
      rows: [
        { keys: 'F12', desc: tr('keybindings.general.devtools') },
        { keys: 'Ctrl + R', desc: tr('keybindings.general.reload') },
        { keys: 'F11', desc: tr('keybindings.general.fullscreen') },
      ],
    },
  ]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('keybindings.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('keybindings.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {groups.map((group) => (
            <section key={group.title} className="mb-5 last:mb-1">
              <h3 className="text-sm font-semibold text-fg-1 mb-2">
                {group.title}
              </h3>
              <div className="text-sm">
                {group.rows.map((row) => (
                  <div
                    key={row.keys}
                    className="flex items-center justify-between gap-4 py-1.5 border-b border-default last:border-b-0"
                  >
                    <span className="text-fg-1 flex-1">{row.desc}</span>
                    <span
                      dir="ltr"
                      className="font-mono text-xs px-2 py-0.5 rounded bg-surface-2 border border-default text-fg-1 shrink-0"
                    >
                      {row.keys}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 text-xs text-fg-2">
          {tr('keybindings.footer')}
        </div>
      </div>
    </div>
  )
}
