# Bubble timestamps + date dividers (Option 1, Telegram-style)

Status: approved 2026-05-26 (Yoav, after picking Option 1 from a 3-option
proposal in chat).

## Goal

Every message bubble in the chat shows when it was sent, in a way that
a lazy user understands instantly without hover or interaction. Long
sessions stay scannable across days.

## Approach (Option 1)

- Tiny `HH:MM` stamp tucked into the bottom inline-end corner of every
  bubble. Quiet color, tabular-numeric mono font. Always-on, no hover
  reveal required.
- Floating date pill (`Today` / `Yesterday` / `Tuesday, May 26` /
  `May 12, 2025`) injected between two consecutive visible bubbles
  whenever the calendar day changes (local timezone).
- Hover any bubble: full datetime tooltip
  (e.g. `Tuesday, May 26, 2026 at 15:42:08`). Same value the screen
  reader sees via `aria-label` / `title`.
- Time format auto-localized via `Intl.DateTimeFormat(navigator.language)`
  with `hour: 'numeric', minute: '2-digit'`. Hebrew + IL locales get
  24h naturally; en-US defaults to 12h. User can override (see Settings).
- The stamp text is always Latin digits (`dir="ltr"` on the stamp span)
  so `14:32` does not flip in RTL chats.

Rejected for now (Option 2's first-of-burst grouping, Option 3's hover-
only). Notes captured here so a future reader knows why: lazy-user rule
beats minimalism for this product, and per-bubble stamps double as a
visual heartbeat for streamed turns.

## Data model

`ChatMessage` gains:

```ts
// Epoch ms when this message was created on the client. Optional for
// backwards compatibility with sessions persisted before 2026-05-26;
// old messages without a ts render the bubble with no stamp and no
// tooltip (silent fallback, no fake values).
ts?: number
```

All client-side creation sites stamp `ts: Date.now()`. There are 18+
sites; the full list lives in src/App.tsx and is grepped via
`id: crypto.randomUUID(),` followed by a `role:`. Each one gets a
`ts: Date.now(),` line added next to the role.

No backend migration. Persisted JSON loaded from disk will silently
have `ts === undefined` for legacy messages; the renderer falls back
to "no stamp" rather than inventing a time.

## UI components

1. `BubbleTimestamp` — pure presentational. Takes `{ ts: number,
   tone?: 'dark' | 'light' }`. Renders the corner stamp. `tone='light'`
   for the blue user bubble (white text), default for everything else.
   Uses `text-[10px] font-mono tabular-nums opacity-50 select-none`.
   `dir="ltr"`. `title` = full localized datetime. Returns `null` when
   `ts` is undefined.

2. `DayDivider` — pure presentational. Takes `{ ts: number }`. Renders
   a small centered pill with the localized day label. Uses
   `text-[11px] text-fg-3 bg-surface-1 border border-default rounded-full
   px-3 py-0.5`. Wrapped in `flex justify-center my-3` so it spans the
   gap between two bubbles.

3. Day label helper (`formatDayDivider(ts)`):
   - Today  → `Today` / `היום`
   - Yesterday → `Yesterday` / `אתמול`
   - Within last 6 days → weekday + short month + day (locale)
   - This year → weekday + short month + day
   - Older → full date with year
   Uses `Intl.DateTimeFormat` with the user's locale.

4. Time helper (`formatBubbleTime(ts)`, `formatBubbleTooltip(ts)`):
   - Time: locale default (12h en-US, 24h he-IL, etc.). Overridable via
     settings (`auto` | `12h` | `24h`).
   - Tooltip: full weekday + date + 24h/12h time with seconds.

## Render integration

- ChatBubble (src/App.tsx ~8888) stays a dispatcher — no wrapping. Each
  bubble component slots `BubbleTimestamp` into its own existing layout:
  - UserBubble: inside the blue bubble's content, as a final
    `<BubbleTimestamp tone="light">` line below the text/attachments.
  - AssistantBubble: appended to the existing cost meta line (cost on
    the start side, time on the end side) when cost is present;
    otherwise rendered alone in the same row.
  - ToolBubble (default pill), DiffBubble, ShellBubble, NoticeBubble,
    ThinkingBubble: stamps inline in each card's existing header /
    footer row.
  - Interactive harness cards (TodoWriteCard, TasksPanelCard,
    AskUserQuestionCard, ExitPlanModeCard, StuckSessionCard) all use
    the shared `<BubbleTimestampFooter ts timestamps />` helper for a
    consistent bottom-edge stamp. The handler-registry signature
    `render(message, sessionUid, timestamps)` threads the resolved
    settings to each card.
  - McpAuthCard (separate module, inline-flex pill) takes pre-formatted
    `timeLabel` + `timeTooltip` strings to avoid a reverse import.
    Pill stays single-row; stamp sits after the status text as a
    trailing `· HH:MM` element.

- Day dividers live in the messages-loop at src/App.tsx ~14867. The
  loop already walks `pane.messages` and emits ChatBubble nodes; we
  track the previous *visible* bubble's `ts` and emit a `<DayDivider>`
  before the next bubble when the local calendar day differs. Hidden
  bubbles do not count as "visible" for divider purposes.

## Settings (rule 15)

New group under Settings → Chat → "Timestamps":

```
ChatTimestampSettings {
  enabled?: boolean         // default true. master on/off for bubble stamps
  dayDividers?: boolean     // default true
  format?: 'auto' | '12h' | '24h'  // default 'auto'
}
```

Three rows in the Chat section (en + he strings). Defaults live in
`DEFAULT_CHAT_TIMESTAMPS`, merged into `DEFAULT_CHAT`. SettingsView
adds rows mirroring the existing hide-group pattern (ToggleSwitch +
SegmentedControl for the format).

## Observability (rule 14)

- `[bubble ts] stamp` once per session render (debug-tier, gated by
  dev-mode console group) — not on every bubble; that would spam logs.
- `[bubble ts] day-divider emitted` when a divider is injected, with
  `{ prevTs, currTs, label }`.
- `[glyph settings] chat.timestamps changed` on each settings patch.

## Edge cases checked

- Legacy messages without `ts`: stamp omitted, no tooltip, no crash.
  Verified by rendering an old session JSON.
- Two bubbles created in the same second: same stamp `HH:MM`; OK.
- Messages crossing midnight: divider for the new day is rendered
  between them.
- RTL session with English content: stamp stays Latin (LTR), divider
  text follows locale.
- Streaming assistant message updates ts? No — `ts` is stamped once at
  creation. Streaming updates `text` only.
- Quote / Hide buttons in the assistant bubble: live in top-end corner,
  no conflict with bottom-end stamp.
- AskUserQuestion tool cards: render inside ToolBubble; stamp lives on
  the card footer.

## Files touched

- src/App.tsx — interface change, helpers, BubbleTimestamp + DayDivider,
  loop integration, all creation sites stamped with `ts: Date.now()`,
  DEFAULT_CHAT extension.
- src/SettingsView.tsx — ChatTimestampSettingsShape, new rows in
  ChatSection.
- src/i18n/locales/en.ts + src/i18n/locales/he.ts — labels for the new
  settings rows, day-divider labels (`today`, `yesterday`), tooltip
  format strings.

## Out of scope

- Backfilling `ts` for messages persisted before this change.
- Server/transcript-side timestamp (claude's JSONL has its own; we are
  not reading it back).
- "Time gap" pills between two bubbles in the same day with a big gap.
  Easy to add later if it turns out to be missed.
- Editing timestamps. Bubbles aren't editable, neither are their
  stamps.
