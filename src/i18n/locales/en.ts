// English translation resources.
//
// Mirrors the Hebrew namespace tree in he.ts. Every key in he.ts MUST
// exist in en.ts (and vice versa) — type-checked via i18next.d.ts.

import type { HeResources } from './he'

const en: HeResources = {
  common: {
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    refresh: 'Refresh',
    confirm: 'Confirm',
    yes: 'Yes',
    no: 'No',
    ok: 'OK',
    back: 'Back',
    next: 'Next',
    previous: 'Previous',
    open: 'Open',
    copy: 'Copy',
    delete: 'Delete',
    loading: 'Loading…',
  },

  chrome: {
    tray: {
      show: 'Show Glyph',
      newSession: 'New session',
      quit: 'Quit',
    },
    topBar: {
      accountAndUsage: 'Account & usage',
      themeToLight: 'Theme · switch to light (right-click for options)',
      themeToDark: 'Theme · switch to dark (right-click for options)',
      themeLight: '☀ Light',
      themeDark: '🌙 Dark',
      themeAuto: '⚙ Auto',
      themeTitle: 'Theme · /theme',
      settings: 'Settings',
      settingsTitle: 'Settings (Ctrl+,)',
      languageAuto: 'Auto (follow OS)',
      languageEnglish: 'English',
      languageHebrew: 'עברית (Hebrew)',
      languageTitle: 'Language · {{current}} · click to switch, right-click for menu',
      languageAriaLabel: 'Language: {{current}}',
      driftPillLabel: '{{name}}',
      driftPillTitle: 'Claude added {{kind}}: {{name}} · click to view',
      driftPillAria: 'New from Claude: {{kind}} named {{name}}',
    },
    tabs: {
      newTab: '+ New session',
      newTabAria: 'New session',
      closeAria: 'Close tab',
      mutedAria: 'Muted',
      newReplyTitle: 'New reply',
      mutedTitle: 'This session is muted',
      defaultTitle: 'Session {{n}}',
    },
    notices: {
      cantPopOutLast:
        "Can't open the last session in a new window - it would be left empty here.",
      popOutFailed: 'Opening a new window failed: {{error}}',
      agentsHomeNotFound: "/agents failed: couldn't locate ~/.claude/ ({{error}})",
      cmdHomeNotFound: "/{{cmd}} failed: couldn't locate ~/.claude/ ({{error}})",
      cmdStillStreaming: "/{{cmd}}: the conversation is still responding. Try again when it finishes.",
      cmdNoConversationYet: '/{{cmd}}: no conversation to process yet.',
      cmdFireSendUnavailable: '/{{cmd}} failed: fireSend unavailable (please report a bug).',
      cmdFireSendUnavailableShort: '/{{cmd}} failed: fireSend unavailable.',
      cmdNeedsWorkspace: '/{{cmd}} needs an active workspace - pick one in the status bar.',
      cmdGitDiffEmpty: '/{{cmd}}: no local changes to review (git diff is empty).',
      cmdFailed: '/{{cmd}} failed: {{error}}',
      cmdNotInShortcuts: '/{{cmd}}: not configured in EXTERNAL_SHORTCUTS - please report a bug',
      openedInBrowser: '🔗 Opened in browser: {{label}} ({{url}})',
      mcpFailed: '/mcp failed: {{error}}',
      branchNeedsWorkspace: '/branch needs an active workspace - pick one in the status bar.',
      branchCheckoutFailed: '/branch checkout failed: {{error}}',
      exportNothing: '/export: nothing to export.',
      exportSaved: '✓ Export saved to {{path}}',
      exportFailed: '/export failed: {{error}}',
      addDirFailed: '/add-dir failed: {{error}}',
      diffNeedsWorkspace: '/diff needs an active workspace - pick one in the status bar.',
      diffFailed: '/diff failed: {{error}}',
      shellBangNoCommand: '`!` with no command - nothing ran.',
      shellBangNeedsWorkspace: '`!` needs an active workspace - pick one in the status bar.',
      goalUpdated: '🎯 Session goal updated: {{goal}}',
      goalCleared: '🎯 Session goal cleared.',
    },
    statusBar: {
      title: '📊 Status bar · /statusline',
      closeAria: 'Close',
      intro: 'Check the components you want shown in the top status bar. Changes take effect immediately and save automatically.',
      showGitBranch: 'Git branch',
      showContext: 'Context window meter',
      showRateLimits: 'Rate limits (5h · 7d)',
      showModel: 'Active model',
      showTokens: 'Token counter',
      showCost: 'Total cost',
      showState: 'Session state',
    },
    menus: {
      pin: '📌 Pin',
      unpin: '📌 Unpin',
      open: 'Open',
      revealInExplorer: 'Show in file manager',
      copyPath: 'Copy path',
      copyPaths: 'Copy {{count}} paths',
      openNewWindow: 'Open in new window',
      duplicateAsNew: 'Duplicate as new session',
      deleteFromArchive: 'Delete from archive',
      rename: 'Rename',
      pickColor: 'Pick color',
      changeColor: 'Change color ({{color}})',
      mute: '🔕 Mute',
      unmute: '🔔 Unmute',
      duplicateSession: 'Duplicate session',
      // Title suffix appended to a duplicated session, e.g. "Session 3 (copy)".
      duplicateSuffix: 'copy',
      // _plans/2026-05-25-per-tab-github-repo-pin.md. Tab right-click
      // menu items for the pin/change/unpin lifecycle.
      pinRepo: 'Pin GitHub repo…',
      changePinnedRepo: 'Change pinned repo…',
      unpinRepo: 'Unpin repo',
      // Confirm shown before clearing a tab's binding — the user
      // loses workbench scope and the system-prompt hint on the
      // next spawn, so we double-check.
      unpinConfirm: 'Unpin "{{repo}}" from this tab?',
      // Opens the repo on github.com in the system browser. The
      // {{repo}} placeholder is the canonical owner/repo.
      openOnGithub: 'Open {{repo}} on GitHub',
      // Tooltip on the chip body itself (informational, click selects
      // the tab). Distinct from openOnGithub, which is on the ↗ icon.
      pinnedRepo: 'Pinned to {{repo}}',
      setTabWorkspace: 'Set workspace for this tab…',
      setTabWorkspaceWithCurrent: 'Workspace: {{name}} (change…)',
      closeOthers: 'Close other sessions',
      closeRight: 'Close sessions to the right',
      close: 'Close',
      copy: 'Copy',
      copyTitle: 'Copy all output',
      newFile: 'New file',
      newFileInFolder: 'New file in this folder',
      newFolder: 'New folder',
      refresh: 'Refresh',
      logoAccount: 'Account & usage',
      logoSettings: 'Settings',
      logoToggleTheme: 'Toggle theme',
      logoClaudeDocs: 'Claude Code docs',
      logoGithub: 'Glyph on GitHub',
      logoAbout: 'About Glyph',
      logoReload: 'Reload Glyph',
      switchWorkspace: 'Switch workspace…',
      startFromGitHub: 'Start session from GitHub repo…',
      openGitHubWorkbench: 'Open GitHub workbench',
      splitRight: 'Split right',
      splitDown: 'Split down',
      splitLeft: 'Split left',
      splitUp: 'Split up',
      closePane: 'Close pane',
      closeTab: 'Close tab',
      splitDepthCapHint:
        'Single split depth in v1 — step 4 will allow nested splits',
      paneCrashTitle: 'Pane crashed',
      paneCrashTryAgain: 'Try again',
    },
    about: {
      title: 'About Glyph',
      tagline: 'Unofficial desktop app for Claude Code.',
      versionLabel: 'Version',
      licenseLabel: 'License',
      licenseValue: 'Apache 2.0',
      copyright: '© 2026 kritix.io',
      viewOnGithub: 'View on GitHub',
      closeAria: 'Close',
      madeBy: 'by kritix.io',
      madeByTitle: 'Open kritix.io',
    },
    externalShortcuts: {
      upgrade: 'Upgrade Claude',
      privacySettings: 'Claude privacy settings',
      desktop: 'Claude for Desktop',
      mobile: 'Claude for mobile',
      chrome: 'Install Claude in Chrome',
      radio: 'Claude FM (lo-fi radio)',
      stickers: 'Claude Code stickers',
      passes: 'Claude Code week-free pass',
    },
    notices2: {
      externalNotLinked: '/{{cmd}} ({{label}}) is recognized but not linked inside Glyph yet.\n\nTo use the command right now, run in a terminal: claude /{{cmd}}\n\n(Once the official URL is verified, add it to EXTERNAL_SHORTCUTS in App.tsx.)',
      reviewDiffFailed: '/{{cmd}} failed while reading git diff (exit {{exit}}): {{stderr}}',
      addDirAdded: '📁 Folder added to Claude\'s read scope for this session: {{path}}\n\nIt will be passed to claude as `--add-dir` on the next message.',
      backgroundExplainer: '🌙 Glyph already runs in the background automatically.\n\n{{statusLine}}\n\nGood to know:\n  • Right-click a tab → "Mute" to silence notifications for a specific session.\n  • A blue dot on a tab means "a reply arrived and you haven\'t read it yet."\n  • Ctrl+Tab to switch between sessions quickly.',
      backgroundStatusStreaming: 'This session is currently streaming a response - you can switch tabs and it will keep running. You\'ll get a notification when the response finishes.',
      backgroundStatusIdle: 'When you send a message and switch tabs, the session keeps running in the background and you get a notification when a response arrives.',
      contextHeader: 'Context usage · {{title}}',
      contextMessages: 'Messages in session:  {{count}}',
      contextTokens: 'Tokens total:         {{tokens}} ({{tokensFull}})',
      contextInput: '  • Input:            {{tokens}}',
      contextOutput: '  • Output:           {{tokens}}',
      contextCacheRead: '  • Cache read:       {{tokens}}',
      contextCacheWrite: '  • Cache write:      {{tokens}}',
      contextCost: 'Cumulative cost:      ${{cost}}',
      contextModel: 'Active model:         {{model}}',
      contextMode: 'State:                {{value}}',
      contextModeStreaming: 'streaming',
      contextModeIdle: 'idle',
      contextModeSession: 'session {{id}}',
      contextPerm: 'Permission mode:      {{mode}}',
      contextEffort: 'Effort:               {{effort}}',
      contextAgent: 'Active agent:         {{name}}',
      contextAgentPinned: ' (pinned)',
      contextDuration: 'Time in current run:  {{label}}',
      contextDurationSeconds: '{{n}} s',
      contextDurationMinutes: '{{n}} min',
      mcpEmpty: '/mcp: no MCP servers configured in any source.\n\nSources checked:\n  • {{mcpJsonPath}}\n  • {{settingsPath}} → enabledMcpjsonServers / allowedMcpServers / pluginConfigs\n\nTo add a server to the workspace, create .mcp.json in the folder with:\n{ "mcpServers": { "my-server": { "command": "...", "args": [] } } }',
      mcpEmptyNoWorkspace: '(no workspace) /.mcp.json',
      mcpHeader: '/mcp: {{count}} servers across all sources:',
      mcpFooter: 'Run /config to edit settings, or edit .mcp.json directly for workspace config.',
      mcpSectionWorkspace: '📁 Workspace .mcp.json:',
      mcpSectionEnabled: '✓ Enabled by user (enabledMcpjsonServers):',
      mcpSectionDisabled: '✗ Rejected (disabledMcpjsonServers):',
      mcpSectionEnterprise: '🏢 Enterprise (allowedMcpServers):',
      mcpSectionPlugin: '🧩 Per-plugin (pluginConfigs):',
      resumeEmpty: '/resume: no archived sessions yet.\n\nSessions are archived automatically when you close a tab that had claude history.\nClose the current tab after the conversation makes progress, then /resume will show it here.',
      resumeReplayed: '↻ Session restored. The next message continues from this point (--resume {{shortId}}).',
      resumeClaudeNative: '↻ Resuming claude session ({{shortId}}).\n\nGlyph did not see the previous messages, so they won\'t be shown here.\nBut claude remembers the context - send a message and you\'ll see it builds on what was already said.',
      forkReplayed: '✦ Forked from {{shortId}}. The briefing was sent as the first message; send your next message to continue under a fresh session.',
      branchReplayed: '↪ Branched from {{shortId}}. The next message creates a new session ID; the source stays intact.',
      agentCreated: '✓ New agent created: {{path}}\n\nclaude loads agents at session start. For the new agent to appear in the palette, start a fresh session (new tab) or run /clear in the current tab.',
    },
    sidebar: {
      title: 'History',
      closeTitle: 'Close',
      closeAria: 'Close history',
      ariaLabel: 'Conversation history',
      resizeTitle: 'Drag to resize, double-click to reset',
      resizeAria: 'Sidebar resize handle',
      search: 'Search conversations…  (Ctrl+K)',
      pinned: '📌 Pinned',
      recentlyOpened: 'Recently opened',
      fromSystem: 'From the system',
      fromSystemAllProjects: '(all projects)',
      scopeShowAll: 'Show conversations from all projects under ~/.claude/projects/',
      scopeShowCurrent: 'Show only the current project',
      scopeAll: 'All projects',
      scopeCurrent: 'Current project only',
      loading: 'Loading…',
      loadError: 'Failed to load Claude sessions:',
      emptyQuery: 'No results for "{{query}}".',
      empty1: 'Your closed conversations will appear here.',
      empty2: "Conversations are archived automatically when you close a tab that had history. Claude sessions you haven't opened in Glyph yet appear under \"From the system\".",
      buckets: {
        today: 'Today',
        yesterday: 'Yesterday',
        thisWeek: 'This week',
        older: 'Older',
      },
      openItemAria: 'Open "{{title}}"',
      unreadAria: 'Unread',
    },
    // _plans/2026-05-26-todos.md PR3. Tasks section in the right
    // sidebar. Hidden when the active session has no todos. Status
    // icons cycle on click (pending → in_progress → completed →
    // pending); failed is only set by the model.
    tasks: {
      title: 'Tasks',
      emptyHint:
        "No tasks yet. Type one below, or ask Claude to plan something multi-step.",
      addPlaceholder: 'Add task',
      addSave: 'Add',
      deleteTitle: 'Delete task',
      deleteAria: 'Delete task',
      toggleStatusTitle: 'Click to advance status',
      toggleStatusAria: 'Toggle status (currently {{status}})',
      clearAll: 'Clear',
      clearAllTitle: 'Clear all tasks',
      clearAllAria: 'Clear all tasks',
    },
  },

  chat: {
    defaultTitleFallback: 'Session',
    empty: {
      title: 'Hello! This is a new session.',
      body: "Type a message, paste an image, or attach a file with 📎. You can also click a file in the sidebar to add it to your message.",
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. Shown inline in the
    // empty-state body when Glyph detects a GitHub-backed `origin` in
    // the tab's cwd and no binding is set yet.
    autoBindPill: {
      message:
        'This folder is a checkout of GitHub repo "{{repo}}". Pin it to this tab?',
      pin: 'Pin it',
      notNow: 'Not now',
      dontAsk: "Don't ask for this folder",
      // Pending + error labels for the primary button. "Try again"
      // replaces "Pin it" after a failure so the primary action stays
      // unambiguous. The error string itself comes from Rust and is
      // rendered verbatim.
      pinning: 'Pinning…',
      retry: 'Try again',
      // Recovery actions surfaced only after a failed apply. "Switch
      // account" opens the manual picker so the user can pick a
      // different signed-in account; "Sign in to GitHub" launches the
      // device-code flow (browser + one-time code).
      switchAccount: 'Switch account…',
      signIn: 'Sign in to GitHub…',
    },
    workspaceBand: {
      empty: 'Choose workspace…',
      tooltip: '{{path}}\nClick to change workspace',
      emptyTooltip: 'Click to choose a workspace folder',
    },
    composer: {
      placeholderSubmitOnEnter:
        'Type a message, paste an image, or attach a file. Enter to send, Shift+Enter for a new line.',
      placeholderShiftEnterToSend:
        'Type a message, paste an image, or attach a file. Shift+Enter to send, Enter for a new line.',
      placeholderStreaming:
        "Claude is responding. You can keep typing - messages join the queue.",
      responding: 'Claude is responding…',
      send: 'Send',
      sendToQueue: 'Send to queue (Enter)',
      queue: 'Queue',
      stop: 'Stop response',
      stopTitle: 'Stop the current response',
      replace: 'Replace',
      replaceTitle: 'Stop the current response and send this message instead (Ctrl+Enter)',
      attachFile: 'Attach file',
      voiceStop: 'Stop recording',
      voiceStart: 'Talk to Claude ({{language}}) · right-click to switch language',
      voiceLangHebrew: 'Hebrew',
      voiceLangEnglish: 'English',
      voiceStartAuto: 'Start voice dictation (Hebrew + English, auto-detect)',
      jumpToLatest: 'Jump to latest message',
      showNewMessages: '↓ Show new messages',
      resizeHandle: 'Drag to resize the composer',
    },
    codeCopy: {
      copy: 'Copy',
      copied: 'Copied',
      failed: 'Copy failed',
    },
    quote: {
      button: 'Quote',
      cardHeader: 'Replying to Claude',
      dismiss: 'Dismiss quote',
      contextMenu: 'Reply with quote',
      // Shown on the quote card when its source bubble has been
      // hidden via _plans/2026-05-24-hide-bubbles.md. The quote text
      // is still valid (captured at quote time); only the source
      // bubble in the transcript is unlocatable.
      sourceHidden: 'source hidden',
    },
    // Hide bubbles (_plans/2026-05-24-hide-bubbles.md). Cosmetic only —
    // Claude still sees the message on --resume.
    hide: {
      hideMessage: 'Hide message',
      hideExchange: 'Hide exchange',
      toastHidden: 'Hidden message',
      toastHiddenExchange: 'Hidden exchange',
      toastHiddenMany: 'Hidden {{count}} items',
      toastUndo: 'Undo',
      gapPill_one: '1 hidden — Show',
      gapPill_other: '{{count}} hidden — Show',
      confirmTitle: 'Hide from your view?',
      hideFootnote:
        'Hidden only from your view. Claude still sees the message on resume.',
    },
    queue: {
      one: 'One message in queue - will be sent when the current response finishes',
      many: '{{count}} messages in queue',
      autoSend: 'Auto-sending in a moment - speak again to cancel',
      autoSendCountdown: 'Auto-sending in {{seconds}}s - speak again to cancel',
      // _plans/2026-05-27-queue-inspector.md. Aria label for the chip
      // button that opens the inspector panel.
      inspectorButtonLabel: 'Open queue inspector',
      inspector: {
        title: 'Queued messages',
        empty: 'No messages in queue',
        added: 'added {{relative}}',
        edited: 'edited {{relative}}',
        justNow: 'just now',
        lessThanMinute: 'less than a minute ago',
        minuteAgo: '1 minute ago',
        minutesAgo: '{{count}} minutes ago',
        hourAgo: '1 hour ago',
        hoursAgo: '{{count}} hours ago',
        attachments_one: '1 attachment',
        attachments_many: '{{count}} attachments',
        sendNow: 'Send now',
        remove: 'Remove from queue',
        edit: 'Edit this message',
        editPlaceholder: 'Edit message',
        save: 'Save',
        cancel: 'Cancel',
        moveUp: 'Move up (closer to the front of the queue)',
        moveDown: 'Move down (further from the front of the queue)',
      },
    },
    toolbar: {
      model: 'Model',
      mode: 'Mode',
      effort: 'Effort',
      effortTitle: 'How hard Claude thinks before responding',
      modelDefault: 'Default',
      effortDefault: 'Default',
      effortLow: 'Low',
      effortMedium: 'Medium',
      effortHigh: 'High',
      effortXHigh: 'Extra high',
      effortMax: 'Max',
      accountNone: 'No account',
      accountTitle: 'Account: {{label}} — click to switch',
      accountTitleEmpty: 'Pick an account for this window',
      manageAccounts: 'Manage accounts…',
      windowAccountLabel: 'Default',
      windowAccountTitle:
        'Default account for this window. New tabs open under it; this chat keeps its own (see "This chat"). Currently: {{label}}. Click to change.',
      sessionAccountLabel: 'This session',
      sessionAccountTitle:
        'The account paying for this session. Currently: {{label}}. Click to switch, right-click to branch into a new tab.',
      permAsk: 'Ask before edits',
      permAcceptEdits: 'Edit automatically',
      permPlan: 'Plan mode',
      permAuto: 'Auto mode',
      permBypass: 'Bypass permissions',
      permAskDesc: 'Approve every action (blocks tools in --print)',
      permAcceptEditsDesc: 'Edits and read tools run automatically',
      permPlanDesc: 'Planning only, no execution',
      permAutoDesc: 'Claude picks the matching permissions for each task',
      permBypassDesc: 'Run everything without approval',
      clearAgent: 'Clear agent',
      usageTitle: 'Session usage so far (tokens · cost)',
    },
    pill: {
      account: 'Account',
      unknown: 'Unknown',
      title: 'This conversation runs under {{label}}. Click to switch, right-click to branch into a new tab.',
      titleNone: 'No account bound — click to pick one.',
      switchHeader: 'Switch account for this conversation',
      newTabHeader: 'Open new tab with account…',
      switchTo: 'Switch to {{label}}',
      newTabWith: 'Open new tab with {{label}}',
    },
    bubble: {
      queued: 'Queued',
      sendNow: 'Send now',
      sendNowTitle: 'Stop the current response and send this message now',
      removeFromQueue: 'Remove from queue',
      attachmentRemoveAria: 'Remove attachment',
      attachmentOpenAria: 'Open attachment preview',
    },
    // _plans/2026-05-26-bubble-timestamps.md. Day-divider labels and
    // the chip body's hover tooltip. Time formatting itself is purely
    // locale-driven via Intl.DateTimeFormat — no strings live here.
    timestamps: {
      today: 'Today',
      yesterday: 'Yesterday',
    },
    // _plans/2026-05-26-attachment-preview.md. Modal that pops when a
    // user clicks an image/video attachment chip. Non-media kinds skip
    // the modal and go straight to the OS default app.
    attachmentLightbox: {
      dialogLabel: 'Attachment preview',
      closeAria: 'Close preview',
      closeTitle: 'Close (Esc)',
      prev: 'Previous attachment (←)',
      next: 'Next attachment (→)',
      openExternal: 'Open in default app',
      previewFailed: "Couldn't preview this attachment.",
    },
    // _plans/2026-05-27-md-reader-overlay.md. In-app markdown / text
    // reader modal opened by clicking a file mention in chat.
    mdReader: {
      dialogLabel: 'File reader',
      openExternal: 'Open with default app',
      revealInFolder: 'Reveal in folder',
      close: 'Close (Esc)',
      loading: 'Loading…',
      errNotFoundTitle: "Can't open this file",
      errNotFoundBody: "The file doesn't exist at the resolved path.",
      errNotFileTitle: 'Not a file',
      errNotFileBody: 'The resolved path points to a folder, not a file.',
      errTooLargeTitle: 'File too large to preview here',
      errTooLargeBody:
        'This file is {{sizeMB}} MB, above the {{limitMB}} MB preview limit. Open it with your default app instead.',
      errReadTitle: "Can't preview this file",
      errNoCwdTitle: 'No workspace to resolve against',
      errNoCwdBody:
        'This is a relative path but no workspace is active. Open a project first, then try again.',
      errBadPathTitle: 'Invalid path',
    },
    thinking: {
      label: 'Thinking',
      labelRedacted: 'Thinking (redacted)',
      redactedPreview: '(reasoning is private in this mode)',
      matchesTitle: '{{count}} search matches inside thinking',
      redactedPlain: "Claude reasoned about this question before answering, but Glyph runs Claude in scripted mode where the reasoning is not exposed. Only an encrypted signature reached Glyph, so the actual thinking cannot be shown here.",
      redactedWhyToggle: 'Why technically?',
      redactedBody1Prefix: 'The Claude CLI redacts the thinking content block when running with',
      redactedBody1Suffix: ". Even --include-partial-messages does not expose the body (verified empirically). The redaction is enforced on the CLI side, not in Glyph.",
      redactedBody2: 'Plaintext thinking is only available in interactive terminal mode, which Glyph deliberately does not use for chat. A feature request to expose plaintext thinking in stream-json is open upstream with Anthropic.',
    },
    tool: {
      hiddenMatchesTitle: '{{count}} search matches inside tool input/output',
    },
    diff: {
      noChanges: 'No changes',
      copyAll: 'Copy',
      copyAllTitle: 'Copy all output',
      truncatedNote: '… ({{count}} more lines cut, click "Copy" for the full output)',
      emptyClean: 'No uncommitted changes in the working tree.',
      emptyFailed: 'Command failed - check the status bar.',
    },
    shell: {
      sentToClaude: '✓ Sent to Claude',
      sentToClaudeTitle: 'Sent to Claude at {{time}}',
      sendToClaude: 'Send to Claude',
      copyAll: 'Copy',
      copyAllTitle: 'Copy all output',
      truncatedNote: '… ({{count}} more lines cut, click "Copy" for the full output)',
      backendTruncated: '⚠ The original output was truncated by the backend to 256 KiB to protect memory. The tail is shown.',
      emptyClean: 'Command ran successfully and printed nothing.',
      emptyExit: 'Command finished with exit {{code}} and no output.',
    },
    shellQueue: {
      hideList: 'Hide list',
      showList: 'Show the outputs that will be sent',
      countSuffix: 'shell outputs will be sent with the next message',
      clearAll: 'Clear all',
      dropTitle: 'Remove this output from the next message',
      dropAria: 'Remove this output from the next message',
    },
    transcript: {
      jumpToBottomTitle: 'Jump to the end of the conversation',
      jumpToBottomAria: 'Jump to latest message',
      newMessagesPill: '↓ Show new messages',
    },
    thinkingStatus: {
      label: 'Claude is thinking…',
      elapsed: '{{seconds}}s',
    },
    // _plans/2026-05-28-live-activity-indicator.md. Anchored pill that
    // surfaces the latest in-flight activity above the composer. Kind
    // labels stay short so the pill fits a single line at narrow
    // widths; the snippet beside the label carries the real content.
    liveActivity: {
      kindLabel: {
        thinking: 'Thinking',
        tool: 'Running',
        text: 'Writing',
        waiting: 'Waiting',
        processing: 'Processing',
      },
      jumpHint: 'Jump to live block',
    },
    // _plans/2026-05-29-sticky-prompt-header.md. Pinned header at
    // the top of the chat scroll showing the user prompt that the
    // response currently in view is answering.
    stickyPromptHeader: {
      ariaLabel: 'Currently replying to',
      jumpHint: 'Jump to this prompt',
      attachmentsMore: '+{{count}} more',
    },
    historySearch: {
      header: 'Search history',
      hint: '↑↓ navigate · Enter to pick · Esc to close',
      placeholder: 'Type to filter…',
      emptyHistory: 'No history yet - send a few messages and come back.',
      emptyMatch: 'No matches.',
    },
    atPalette: {
      noWorkspace: 'No files indexed yet - pick a workspace folder to enable @ search.',
      noMatch: 'No match.',
      truncatedNote: '⚠ Index trimmed to {{shown}} of ~{{total}} files. Narrow the query for more exact results.',
    },
    dialogs: {
      pickAttachment: 'Pick a file to attach',
      pickWorkspace: 'Pick a workspace folder',
      pickAddDir: 'Pick a folder to add to Claude',
    },
    agentSkillWarning: 'The active agent ({{agent}}) uses a restricted model / toolset. The skill "{{command}}" may not work as expected.\n\nClick "Cancel" to drop the agent and try again, or "OK" to send anyway.',
    promptAttachmentsHeader: 'Attached files:',
    notifReply: 'Response is in.',
    notifReplyWithCost: 'Response is in. Total cost so far: ${{cost}}',
    // _plans/2026-05-22-claude-coverage-full-handling.md §2.1.
    // First-party MCP servers (Gmail, Calendar, Drive) authenticate
    // via tool calls claude routes through the permission bridge.
    // Generic pattern card; service name is interpolated.
    mcpAuthCard: {
      connecting: 'Connecting to {{service}}…',
      completing: 'Completing {{service}} sign-in…',
      connected: 'Connected to {{service}}',
      error: "Couldn't connect to {{service}}",
    },
    // _plans/2026-05-22 §2.2: chip row above the composer listing
    // every MCP server reported in system/init.
    mcpServerChips: {
      connected: 'Connected',
    },
    // _plans/2026-05-22 §2.3: banner above the composer when claude
    // emits rate_limit_event. Two windows + a generic fallback.
    rateLimitBanner: {
      window: {
        five_hour: '5-hour window',
        seven_day: 'Weekly window',
        unknown: 'Rate limit',
      },
      message: '{{window}}{{usage}} — resets in {{countdown}}',
    },
    // _plans/2026-05-25-lint-autosetup.md: banner above the composer
    // when the active project is a JS/TS project with no ESLint
    // installed. Silently-skipped post-edit code review is the direct
    // pain — without the banner the user has to install ESLint by hand.
    lintSetupBanner: {
      title: "ESLint isn't set up in this project",
      body: "Without ESLint, automatic post-edit code review gets skipped silently. Add it?",
      bodyWithSuggested:
        'Without ESLint, automatic post-edit code review gets skipped silently. Suggested: {{preset}} via {{manager}}.',
      setupButton: 'Set up',
      dismissProjectButton: 'Not for this project',
      dismissSessionAria: 'Dismiss for this session',
      // Expand state — confirm panel.
      confirmHeading: 'What Glyph will run',
      presetLabel: 'Preset',
      managerLabel: 'Package manager',
      commandLabel: 'Command',
      packagesLabel: 'Packages',
      configPreviewLabel: 'eslint.config.js contents',
      addLintScriptLabel: 'Also add a "lint": "eslint ." script to package.json',
      runButton: 'Run now',
      backButton: 'Back',
      conflictWarning:
        'package.json pins the package manager to {{pinned}} but the lockfile says {{detected}}. Picking the wrong one will create a second lockfile. Confirm manually before continuing.',
      // Running state.
      runningLabel: 'Installing… {{packages}}',
      // Result states.
      successTitle: 'ESLint is set up',
      successBody: 'The next edit will be reviewed. Added an npm run lint script too.',
      successBodyNoScript: 'The next edit will be reviewed.',
      failureTitle: 'Install failed',
      failureBodyNoCode: "The child process didn't exit cleanly.",
      failureShowOutput: 'Show full output',
      failureHideOutput: 'Hide output',
      retryButton: 'Try again',
      // Generic.
      dismissAria: 'Dismiss',
    },
  },

  settings: {
    title: 'Settings',
    closeAria: 'Close settings',
    closeTitle: 'Close (Esc)',
    categoriesAria: 'Settings categories',
    searchPlaceholder: 'Search settings...',
    searchAria: 'Search settings',
    categories: {
      appearance: { label: 'Appearance', hint: 'Accent colors, theme, contrast' },
      typography: { label: 'Typography', hint: 'Fonts, text size, line spacing' },
      layout: { label: 'Layout & density', hint: 'Message gaps, composer height' },
      composer: { label: 'Composer', hint: 'Enter to send or for a new line' },
      // _plans/2026-05-24-hide-bubbles.md Phase 7: transcript-behavior category.
      chat: { label: 'Chat transcript', hint: 'Hide messages, undo, scrollback trace' },
      defaults: { label: 'Defaults for new sessions', hint: 'Model, permission mode, effort' },
      codeViewer: { label: 'Code viewer', hint: 'Theme, line numbers, tab spacing' },
      window: { label: 'Window', hint: 'Always on top, startup behavior' },
      keybindings: { label: 'Keyboard shortcuts', hint: 'Read-only view of shortcuts' },
      diagnostics: { label: 'Diagnostics', hint: 'File location, reset, schema version' },
      privacy: { label: 'Privacy & updates', hint: 'Auto-update, crash reports, anonymous usage' },
      // _plans/2026-05-25-claude-code-config-ui.md — new category that
      // edits the per-account settings.json Glyph actually loads.
      claudeConfig: { label: 'Claude Code config', hint: 'Per-account permissions, apiKeyHelper, hooks' },
      claudeCoverage: { label: 'Claude Coverage', hint: 'Experimental stream-json event handling' },
      // _plans/2026-05-25-lint-autosetup.md — new code-review-tooling category.
      codeReview: { label: 'Code review tooling', hint: 'Auto-detect missing ESLint and offer install' },
      accounts: { label: 'Accounts', hint: 'Manage multiple Claude accounts side-by-side' },
      github: { label: 'GitHub', hint: 'Sign in, scopes, and per-session account binding' },
      developer: { label: 'Developer', hint: 'Debug surfaces. Off by default.' },
    },
    language: {
      title: 'Language',
      hint: "Glyph's UI language. Conversation content keeps matching the user's writing direction.",
      system: 'Automatic (follow OS)',
      systemHint: 'Picked automatically from your OS preferences.',
      he: 'עברית (Hebrew)',
      en: 'English',
    },
    appearance: {
      title: 'Appearance',
      subtitle: "Tune Glyph's colors, theme, and contrast.",
      accentColor: 'Accent color',
      accentColorHint:
        'The highlight color for the active tab and primary actions. Saved automatically.',
      resetToDefault: 'Reset to default',
      reset: 'Reset',
      accentSwatchAria: 'Accent color {{color}}',
      colorPickerAria: 'Pick accent color',
      livePreviewTitle: 'Live preview of --glyph-accent',
      soon: 'Coming soon: theme, fonts and sizes, contrast modes, presets (incl. Hebrew reading mode).',
    },
    diagnostics: {
      title: 'Diagnostics',
      subtitle: 'Information about the settings file, schema version, and recovery actions.',
      schemaVersion: 'Schema version',
      settingsFile: 'Settings file',
      resetAll: 'Reset all settings',
      resetAllBody:
        'The current file will be saved as a dated backup (glyph-settings.reset-backup-…json) and Glyph will revert to defaults after a restart. Your conversations and sessions are unaffected.',
      resetConfirm: 'Click again to confirm',
      resetAction: 'Reset all settings',
      cancel: 'Cancel',
      rescueTitle: 'Locked yourself out?',
      rescueBody:
        "If you picked an unreadable value (e.g. too-low contrast) that makes Glyph unusable, you can launch Glyph from a terminal with the rescue flag. The current file will be saved as a dated backup and Glyph will load with defaults.",
      bugBundle: {
        title: 'Bug report bundle',
        body: "A one-page summary of your Glyph version, OS, and Claude CLI — with absolute paths, API keys, and bearer tokens redacted. Generate, review, then copy or open a pre-filled GitHub issue. Nothing leaves your machine until you click submit on GitHub.",
        generate: 'Generate bundle',
        regenerate: 'Regenerate',
        generating: 'Generating…',
        copy: 'Copy to clipboard',
        copied: '✓ Copied',
        openIssueDraft: 'Open issue draft on GitHub',
      },
    },
    privacySection: {
      title: 'Privacy & updates',
      subtitle:
        'Glyph keeps everything local by default. Nothing about your prompts, conversations, or files ever leaves this machine unless you turn an option on below.',
      controlsHeading: 'Controls',
      checkNow: {
        idle: 'Check now',
        busy: 'Checking…',
        error: "Couldn't check for updates: {{error}}",
      },
      updateBanner: {
        title: 'Update available · v{{version}}',
        current: 'You have v{{current}}.',
        installNow: 'Install now',
        installing: 'Installing… Glyph will restart.',
        disabledByPolicy:
          'Auto-install is disabled in your settings — change "When an update is available" below to install.',
        applyError: "Couldn't install the update: {{error}}",
      },
      autoUpdateCheck: 'Check for updates',
      autoUpdateCheckHint:
        'When enabled: Glyph asks a public manifest whether a newer signed build is available. The check is anonymous — nothing about your machine, account, or usage is transmitted. Turn off to stay completely silent.',
      autoUpdateApply: 'When an update is available',
      autoUpdateApplyHint:
        "How Glyph behaves once an update has been found. 'Ask' is the safe default and never installs anything without your click.",
      autoUpdateApplyOptions: {
        never: { label: 'Never install', hint: 'Found updates are listed in Diagnostics, but never installed. Pick this on air-gapped machines.' },
        ask: { label: 'Ask first', hint: 'Glyph shows a small notice with release notes; install only after you click Install.' },
        auto: { label: 'Install in background', hint: 'Glyph downloads and applies the signed update on the next idle moment. Opt in only if you trust the channel.' },
      },
      sendCrashReports: 'Send crash reports',
      sendCrashReportsHint:
        'If Glyph crashes, send a redacted crash log to the maintainer (panic message, backtrace, app and CLI versions, OS string). Never sends prompts, transcripts, file contents, or API keys. Off by default — you stay in full control.',
      sendAnonymousUsage: 'Send anonymous usage',
      sendAnonymousUsageHint:
        'Reserved for future opt-in anonymous usage events. Currently no telemetry is implemented — flipping this on does nothing observable today. When usage telemetry ships, this toggle will gate it (separate from crash reports so you can opt into one without the other). Off by default; nothing leaves your machine in either state.',
      lastCrash: {
        title: 'Last crash',
        loading: 'Looking for a crash log…',
        loadError: "Couldn't read the crashes folder: {{error}}",
        empty: 'No crashes captured ✓',
        show: 'Show details',
        hide: 'Hide details',
        readError: "Couldn't read the crash file: {{error}}",
        olderCount: '+ {{count}} older crash log(s) on disk',
        report: 'Report this crash',
        reporting: 'Opening…',
      },
      legacyGlobalHeading: 'Legacy terminal sessions',
      legacyGlobalToggle: 'Show pre-Glyph sessions in the sidebar',
      legacyGlobalToggleHint:
        "Off by default. When on, sessions from your ~/.claude/projects/ folder (those you started in the terminal before adopting Glyph) appear in the right sidebar and can be resumed in-app. Resuming one runs claude without pinning your selected account — it reads ~/.claude/.credentials.json directly, the same as a terminal spawn. That's a deliberate isolation tradeoff; only enable if you actually want in-app access to those older sessions.",
      legacyGlobalConsent: {
        title: 'Show pre-Glyph terminal sessions?',
        body1:
          'Glyph found sessions in ~/.claude/projects/ that pre-date its per-account isolation. To resume them in-app, Glyph spawns claude without pinning your selected account — using ~/.claude/.credentials.json, the same credential the terminal claude binary uses.',
        body2:
          'That credential may not match the account you have selected on the tab. The session will work, but it bypasses the per-account isolation that protects every other Glyph spawn.',
        body3:
          "Recommended only if you specifically want in-app access to your pre-Glyph history. You can turn this off again any time from this same screen.",
        cancel: 'Cancel',
        confirm: 'Show legacy sessions',
      },
    },
    // _plans/2026-05-25-claude-code-config-ui.md — per-account
    // settings.json editor. The file Glyph passes to `claude --settings`
    // (lib.rs:5007). The user-level ~/.claude/settings.json is NOT read
    // inside Glyph because of Phase 0.6 isolation.
    claudeConfigSection: {
      title: 'Claude Code config',
      subtitle:
        "Edit the settings.json that Glyph's claude actually reads for the active account. Changes apply to this account's Glyph sessions only; other accounts stay untouched. User-level features (Skills, Agents) ship in a follow-up PR.",
      tabsAria: 'Claude Code config sub-tabs',
      tabs: {
        permissions: 'Permissions',
        apiKeyHelper: 'API key helper',
      },
      accountsError: "Couldn't load the accounts list",
      noAccountsTitle: 'No Claude account set up yet',
      noAccountsBody:
        'Open the "Accounts" category to add a Claude account. Permissions and apiKeyHelper are saved per account, so you need at least one before this section can do anything.',
      accountLabel: 'Account:',
      accountScopeHint: 'Changes here affect this account only.',
      revert: 'Revert',
      permissions: {
        errorTitle: "Couldn't load or save permissions",
        fileWillBeCreated:
          'No settings.json exists for this account yet. Your first save will create it.',
        list: {
          allow: {
            label: 'Always allow',
            hint: 'Rules that auto-approve a tool. Examples: Bash(npm run lint), WebFetch, Read(~/.zshrc).',
          },
          deny: {
            label: 'Always deny',
            hint: 'Rules that block a tool without prompting. Examples: Read(./.env), Bash(curl *).',
          },
          ask: {
            label: 'Ask first',
            hint: 'Forces a confirmation even if the tool would otherwise be allowed.',
          },
        },
        emptyList: 'No rules yet. Click "+ Add rule" to start.',
        rulePlaceholder: 'Bash(...), Read(...), WebFetch, mcp__server__tool',
        removeRuleAria: 'Remove rule',
        addRule: '+ Add rule',
        advancedTitle: 'Advanced',
        defaultMode: 'Default permission mode:',
        defaultModeUnset: "None (use claude's built-in default)",
        disableBypass: 'Disable "bypass permissions" mode',
        disableBypassHint:
          'When checked, claude refuses to honor bypassPermissions even if a flag asks for it. Extra guardrail for sessions where you do not want auto-bypass.',
        disableAuto: 'Disable "auto" mode',
        disableAutoHint:
          'When checked, claude will not run in auto mode for this account. Keeps decisions in default / plan / acceptEdits.',
        additionalDirsTitle: 'Additional working directories',
        additionalDirsHint:
          "Folders treated as part of claude's working set in addition to the active workspace. Absolute paths only.",
        dirPlaceholder: '/absolute/path/to/dir',
        addDir: '+ Add directory',
      },
      apiKeyHelper: {
        title: 'apiKeyHelper',
        hint: 'Path to a script that prints an Anthropic API key on stdout. claude runs it whenever it needs a key. If unset, claude falls back to the ANTHROPIC_API_KEY environment variable.',
        placeholder: 'C:\\Users\\you\\.claude\\bin\\get-api-key.cmd',
        browse: 'Browse…',
        browseTitle: 'Choose an apiKeyHelper script',
        emptyMeans: 'Empty = the field is removed from settings.json and your claude falls back to the env var.',
        errorTitle: "That didn't work",
        runTitle: 'Run it now (diagnostic)',
        runHint:
          'Runs the script once and shows the output. Helpful to confirm the script works before your next session uses it. Output is masked by default; press and hold the button to reveal.',
        runNow: 'Run it now',
        running: 'Running…',
        saveFirst: 'Save the path before running.',
        exitCode: 'Exit code',
        took: 'Took',
        timedOut: '⚠ Timed out',
        stdout: 'stdout',
        stdoutEmpty: '(empty)',
        stderr: 'stderr',
        holdToReveal: 'Hold to reveal',
        revealing: 'Revealing',
      },
    },
    claudeCoverageSection: {
      title: 'Claude Coverage',
      subtitle:
        "Glyph parses claude --print stream-json one event at a time. The experimental new pipeline also handles events Glyph didn't recognize before (rate_limit_event, new Claude features) instead of silently dropping them. Restart Glyph for the change to take effect.",
      controlsHeading: 'Controls',
      useNewPipeline: 'New pipeline (experimental)',
      useNewPipelineHint:
        'Enables the L1 dispatcher: routes stream-json events by normalized key, fires sdk:rate_limit_event and sdk:unknown_event for events the legacy pipeline silently dropped. Off by default. Enable only if you can report issues.',
      restartNote: 'Restart Glyph for the change to take effect.',
      driftEnabled: 'Detect new Claude features',
      driftEnabledHint:
        "On every launch, checks whether Claude added tools, slash commands, skills, plugins, MCP servers, agents, or stream-json event types you haven't seen before. Requires the experimental new pipeline to be enabled.",
      driftBanner: 'Show top-bar pill for new features',
      driftBannerHint:
        "Displays a colored chip at the top of the screen naming the most recent new feature. Turning it off leaves the list below populating but hides the chip.",
      // _plans/2026-05-22-claude-coverage-full-handling.md §2.3.
      // Persistent amber band above the composer when claude emits
      // rate_limit_event. Default ON.
      rateLimitBanner: 'Show rate-limit banner',
      rateLimitBannerHint:
        "When claude reports a rate limit, shows a persistent banner above the composer with the time remaining until the window resets. Off hides the banner but still logs the event to the console.",
      whatsNewHeading: "What's new in Claude",
      whatsNewEmpty:
        "Nothing new to surface. Glyph will show every tool, slash command, skill, plugin, MCP server, agent, or stream-json event here the first time it sees one.",
      whatsNewDismissAll: 'Mark all new as seen',
      whatsNewDismissed: 'Marked seen ({{count}})',
      gapStatusNew: 'New',
      gapStatusAcknowledged: 'Seen',
      gapStatusWontDo: "Won't act on",
      gapKindTool: 'Tool',
      gapKindSlashCommand: 'Slash command',
      gapKindSkill: 'Skill',
      gapKindPlugin: 'Plugin',
      gapKindMcpServer: 'MCP server',
      gapKindAgent: 'Agent',
      gapKindCliVersion: 'CLI version',
      gapKindStreamEventKey: 'stream-json event',
      versionHeading: 'Claude CLI version',
      versionInstalled: 'Installed',
      versionFloor: 'Minimum',
      versionTestedAgainst: 'Glyph verified against',
      versionStatusVerified: 'Verified',
      versionStatusHealthy: 'Compatible',
      versionStatusProbeFailed: 'Compatibility issue detected',
      versionStatusTooOld: 'Below minimum supported version',
      versionStatusUnknown: 'Could not detect',
      versionUnknown: '(unknown)',
      probeFailedDetail: 'Detail',
      manualUpdateHint:
        'The Claude CLI updates itself automatically. To force an update right now, run this command in a terminal:',
      manualUpdateCopy: 'Copy',
      manualUpdateCopied: 'Copied',
      runProbe: 'Run compatibility check',
      runProbeRunning: 'Checking…',
      reportProbeFailure: 'Report',
      dismissProbeFailure: 'Continue anyway',
      probeDismissedHint: 'dismissed for this CLI version',
      versionMismatchWarn: 'Warn on CLI compatibility issues',
      versionMismatchWarnHint:
        'Shows a notice in the first session after launch when the installed Claude CLI is below the minimum supported version, the runtime probe detected a contract break, or the version could not be determined. Fires at most once per Glyph launch.',
      probeCompatEnabled: 'Run compatibility check on each new CLI version',
      probeCompatEnabledHint:
        'Spawns a short `claude --print` session at startup whenever the installed CLI version differs from the last verified one, then validates that the system/init event still carries every field Glyph relies on. Costs one tiny Claude API turn per CLI version change (sub-cent). Off skips the subprocess but the floor check still runs.',
      loadUserMemory: 'Load global CLAUDE.md',
      loadUserMemoryHint:
        "Reads ~/.claude/CLAUDE.md (plus @-imports and any *.md files inside ~/.claude/rules/) and prepends the merged text to every Claude spawn's system prompt. On by default — matches the behavior of the terminal CLI. Turn off if you want Glyph sessions to ignore your personal global rules. Restart Glyph for the change to take effect.",
      includeHookEvents: 'Show Claude hook events',
      includeHookEventsHint:
        "Passes --include-hook-events to Claude so user-configured hooks (PostToolUse, PreCommit, etc.) surface as notice lines in chat. Off by default. Restart Glyph for the change to take effect.",
      includePartialMessages: 'Partial message events (experimental)',
      includePartialMessagesHint:
        "Passes --include-partial-messages to Claude so it emits live message deltas. Partial events currently fall through the unknown-event path. Dedicated rendering arrives in Phase 6a once we capture the real wire shape. Restart Glyph for the change to take effect.",
      imageVisionEnabled: 'Send images as vision input (Claude 3+)',
      imageVisionEnabledHint:
        "Image attachments are sent to Claude as base64-encoded image blocks, giving the model direct pixel access. Off = legacy @<path> + Read fallback. Each image costs tokens — disable if cost matters. Supported: png/jpg/gif/webp, max 5MB per image and 8 images per message.",
      fixtureCaptureEnabled: 'Capture session output to disk (debug)',
      fixtureCaptureEnabledHint:
        "Writes every Claude stream-json line to a .jsonl file under app-local-data/glyph/fixtures/. Useful for building regression-test fixtures. Files grow fast (~1 MB / minute) and contain everything Claude sees + emits. Off by default. Sweep the folder periodically.",
      forkHeading: 'Fork (handoff to a new session)',
      forkSubtitle:
        "Controls the /resume picker's Fork button. Fork asks Claude to summarise a previous session, then opens a fresh tab with the briefing as the first message. Uses the same Claude Code subscription as your other sessions. No extra third-party cost, but each fork consumes summary tokens against the source account.",
      forkSummaryModel: 'Summary model',
      forkSummaryModelHint:
        'Model used to produce the handoff briefing. Leave blank to use the source account\'s default. Pick a fast model (e.g. claude-haiku) for snappier forks at the cost of summary quality.',
      forkTimeoutSeconds: 'Summary timeout (seconds)',
      forkTimeoutSecondsHint:
        'How long to wait for the briefing before giving up. Default 60. The backend clamps to [5, 600]. Bump for very long sessions; shrink to detect hangs faster.',
      forkPromptTemplateSummary: 'Advanced: customise the briefing prompt',
      forkPromptTemplateHint:
        'The exact prompt sent to the source session\'s Claude when generating the briefing. Leave blank to use the built-in default (5-section structure, 400-word cap, secrets-redaction reminder). Bad prompts produce bad briefings — change with care.',
      forkPromptTemplatePlaceholder:
        '(blank = use the built-in default prompt)',
      forkPromptTemplateReset: 'Reset to default prompt',
      changelogHeading: "What's new in Claude (manual check)",
      changelogIntro:
        "Probes code.claude.com/changelog on demand. May break when the page structure changes. Best-effort, not authoritative.",
      changelogCheck: 'Check now',
      changelogFetching: 'Checking…',
      changelogError: 'Check failed: {{error}}',
      changelogEmpty: 'No headlines found. Page shape may have changed.',
      changelogResultsHeading: 'Headlines found ({{count}})',
    },
    // _plans/2026-05-25-lint-autosetup.md: controls for the ESLint
    // auto-setup feature. Default ON. The suppressed-projects list
    // loads on demand and shows projects the user opted out of.
    codeReviewSection: {
      title: 'Code review tooling',
      subtitle:
        "Without ESLint, automatic post-edit code reviews get skipped silently. Glyph can detect a project with no ESLint and offer a one-click install. The install runs in your project with your package manager — Glyph does not ship its own ESLint.",
      autoSetupEnabled: 'Detect missing ESLint and offer setup',
      autoSetupEnabledHint:
        'When you open a session in a project with no eslint.config.* or .eslintrc*, and no eslint in package.json, Glyph shows a small banner with a setup button. The install is project-local — Glyph never touches system files.',
      previewConfig: 'Show command and config preview before installing',
      previewConfigHint:
        'Surfaces the exact command and the eslint.config.js contents in a confirm panel before anything runs. Off = quieter flow (command only, no config preview).',
      suppressedHeading: 'Projects you dismissed',
      suppressedEmpty: "You haven't dismissed the prompt for any project yet.",
      suppressedRemoveButton: 'Show again',
      suppressedRemoveTitle: 'Remove from the suppression list — banner returns on the next session here',
      diagnosticsHeading: 'Diagnostics',
      diagnosticsLastDetect: 'Last detection',
      diagnosticsNever: 'never',
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. Three toggles
    // gating the per-tab pinning UX. Rendered at the top of the
    // GitHub category, above the account-management list.
    githubBehaviorSection: {
      title: 'GitHub repo binding',
      subtitle:
        "Glyph remembers which GitHub repo each tab is pinned to. Claude sees the pinned repo in its system prompt so the model stops asking mid-conversation; the workbench scopes to it; the tab chip shows it. Toggle the auto-detect, the model hint, or the chip independently.",
      autoBindFromCwd: 'Suggest a repo when a tab opens a GitHub-backed folder',
      autoBindFromCwdHint:
        "When a tab's working folder is a checkout of a GitHub repo, Glyph offers a one-click pill to pin it. You can still pin manually from the tab right-click menu either way. Off = no auto-suggestion; manual pinning only.",
      injectRepoInSystemPrompt: 'Tell Claude which repo this tab is bound to',
      injectRepoInSystemPromptHint:
        "Prepends one line to the system prompt naming the pinned repo so the model uses it without asking. Off = the model has to ask, just like before pinning shipped.",
      showPinnedChipInTab: 'Show a repo chip on pinned tabs',
      showPinnedChipInTabHint:
        "Renders a small `owner/repo` chip after the tab title when a binding is set. Click the chip to open the repo on github.com. Off hides the chip; the binding still works invisibly.",
    },
    developerSection: {
      title: 'Developer',
      subtitle:
        'Internal tools for debugging Glyph itself. Off by default; flip a toggle to surface the matching debug UI.',
      showStartupTimeline: {
        label: 'Show startup timeline',
        hint:
          'Adds a "Show timeline" button that opens a modal listing the cold-launch perf marks (process start, first paint, theme applied, interactive). Marks are captured every launch; this toggle only controls whether the modal is reachable.',
        action: 'Show timeline',
      },
    },
    accounts: {
      title: 'Claude accounts',
      subtitle:
        'Each account runs fully isolated — credentials, sessions, history, and settings (including hooks and MCP). Each account uses its own settings.json under accounts/<id>/. The system’s ~/.claude/settings.json is no longer read by Glyph.',
      editSettings: 'Edit settings.json',
      editSettingsTitle: 'Open this account’s settings file in your default editor',
      empty: 'No accounts yet. Click "Add account" to start.',
      addButton: 'Add account',
      addTitle: 'Add a new Claude account',
      labelField: 'Display name',
      labelPlaceholder: 'e.g. Personal, Work, Client X',
      modeClaudeai: 'Claude Pro/Max',
      modeClaudeaiHint: 'Regular Claude subscription (Pro or Max).',
      modeConsole: 'Anthropic Console (API)',
      modeConsoleHint: 'For developers — usage-based billing via console.anthropic.com.',
      addContinue: 'Sign in',
      cancel: 'Cancel',
      loginOpening: 'Opening sign-in window in your browser…',
      loginUrlPrompt: "If the browser didn't open, paste this URL:",
      copyUrl: 'Copy URL',
      cancelLogin: 'Cancel sign-in',
      loginOk: 'Signed in successfully to ',
      loginFail: 'Sign-in failed: ',
      defaultBadge: 'Default',
      setDefault: 'Set as default',
      reLogin: 'Re-login',
      reLoginTitle: 'Re-authenticate this account (use when credentials expire or you hit a 401)',
      reLoginModalTitle: 'Re-authenticate',
      reLoginModalBody:
        "We'll rotate this account's credentials inside Glyph. Your sessions and per-account settings stay intact.",
      refresh: 'Refresh status',
      remove: 'Remove account',
      removeConfirmTitle: 'Remove ',
      removeConfirmBodyEmpty:
        "You'll be signed out of this account inside Glyph and its local directory will be deleted. The account itself at Anthropic is unaffected, and you can sign in again later.",
      removeConfirmBodyInUse:
        'This account is in use by the following OPEN conversations. Close them first, then try again:',
      removeConfirmAction: 'Remove',
      windowMain: 'Main window',
      windowPopout: 'Popout window',
      moreSessions: 'more conversations…',
      closeOne: 'Close this conversation',
      closeAll: 'Close all',
      renameTitle: 'Click to rename',
      colorTitle: 'Choose account color',
      colorPickerHint: 'Pick a color used to identify this account on tabs and chips',
      archivedNote_one:
        '1 archived conversation on this account will become read-only (history is preserved, but you cannot resume it).',
      archivedNote_other:
        '{{count}} archived conversations on this account will become read-only (history is preserved, but you cannot resume them).',
      statusLoggedIn: 'Signed in',
      statusLoggedOut: 'Not signed in',
      statusUnknown: 'Status unknown',
      tosTitle: 'Using multiple accounts',
      tosBody1: "You're about to add a second Claude account to Glyph. Before continuing, confirm:",
      tosCheckHuman: 'I am the legitimate human user of each account I sign into Glyph.',
      tosCheckAuthorized: "I have authorization to use each account's subscription (personal, employer-provided, or otherwise).",
      tosFoot:
        "Glyph runs every conversation through the claude CLI tool you have installed. This confirmation is required because Anthropic's Terms of Service restrict automated or non-human access.",
      tosCancel: 'Cancel',
      tosConfirm: 'Confirm and continue',
    },
    common: {
      noResults: 'No results found.',
      decrease: 'Decrease',
      increase: 'Increase',
      enabled: 'Enabled',
      disabled: 'Disabled',
      loading: 'Loading…',
      resetToDefault: 'Reset to default',
      reset: 'Reset',
      save: 'Save',
    },
    fonts: {
      heebo: 'Heebo · Hebrew',
      system: 'OS default',
      jetbrainsMono: 'JetBrains Mono',
      consolasSystem: 'Consolas / system',
    },
    density: {
      compact: { label: 'Compact', hint: 'Tight spacing, more messages on screen' },
      cozy: { label: 'Cozy', hint: 'Balanced - the default' },
      comfortable: { label: 'Comfortable', hint: 'Lots of air, easy on long reads' },
    },
    appearanceSection: {
      title: 'Appearance',
      subtitle: "Tune Glyph's presets, accent color, theme, and contrast.",
      presetsTitle: 'Presets',
      presetsHint:
        'Clicking a preset applies it - you can fine-tune every detail afterward.',
      presetCatalog: {
        'glyph-light': {
          label: 'Glyph light',
          description: 'The classic default in day mode.',
        },
        'glyph-dark': {
          label: 'Glyph dark',
          description: 'The classic default in night mode.',
        },
        'high-contrast': {
          label: 'High contrast',
          description:
            'Black on white, larger font and generous spacing for accessibility.',
        },
        'catppuccin-mocha': {
          label: 'Catppuccin Mocha',
          description: 'A popular pastel dark theme from the developer community.',
        },
        'hebrew-reading': {
          label: 'Hebrew reading mode',
          description:
            'Larger Heebo, generous line spacing and comfortable margins for long Hebrew reads.',
        },
      },
      accentColor: 'Accent color',
      accentColorHint:
        'The highlight color for the active tab and primary actions. Saved automatically.',
      accentSwatchAria: 'Accent color {{color}}',
      colorPickerAria: 'Pick accent color',
      livePreviewTitle: 'Live preview of --glyph-accent',
      // Phase 3 startup-perf splash toggle.
      showSplashOnLaunch: {
        label: 'Show splash on launch',
        hint:
          'Displays the Glyph logo on a small floating card while the main window is loading. Off shows the window directly, but you may see a brief blank frame on a slow cold start. Takes effect on the next launch.',
      },
      soon: 'Coming soon: light/dark/auto theme as a direct choice, expanded contrast modes.',
      // PR1a/PR1a.1/PR2/PR3 theme system (see _plans/2026-05-19-custom-themes.md).
      themeTitle: 'Theme',
      themeHint:
        'Re-colors the entire window. Picking a theme clears the "follow system" toggle.',
      followSystem: 'Follow system color scheme',
      followSystemHint:
        'When on, the active theme follows your OS color-scheme between Glyph Light and Glyph Dark.',
      on: 'On',
      off: 'Off',
      lightnessOffset: 'Lightness offset',
      lightnessOffsetHint:
        'Brightens surfaces and darkens text by the same amount, in percentage points. Useful tweak when you want a softer or sharper feel without picking a new theme.',
      reset: 'Reset',
      aaBadge: 'Passes WCAG AA contrast on primary text/bg pair',
      userThemes: 'Your themes',
      customize: 'Customize…',
      customizeHint:
        'Forks the active theme as a starting point. Your changes save to a new theme — bundled themes stay untouched. Import to load a theme JSON shared by someone else.',
      import: 'Import…',
      importHint: 'Load a theme JSON file shared by someone else',
      importFromUrl: 'Import from URL…',
      importFromUrlHint:
        'Fetch and install a theme from an https:// URL (e.g. a raw GitHub link)',
      editTheme: 'Edit this theme',
      deleteTheme: 'Delete this theme',
      deleteThemeConfirm: 'Delete theme "{{label}}"? This cannot be undone.',
    },
    // PR1a-3: bundled theme catalog labels. Keys match the theme ids in
    // src/themes/registry.ts BUNDLED_THEMES. resolveThemeLabel(theme, t)
    // in registry.ts reads from here at render time. User-created themes
    // are NOT looked up here - their labels are stored verbatim in the
    // ThemeMeta.labelKey field.
    themeCatalog: {
      'glyph-light': { label: 'Glyph Light' },
      'glyph-dark': { label: 'Glyph Dark' },
      'catppuccin-latte': { label: 'Catppuccin Latte' },
      'catppuccin-mocha': { label: 'Catppuccin Mocha' },
      nord: { label: 'Nord' },
      'tokyo-night-day': { label: 'Tokyo Night Day' },
      'tokyo-night': { label: 'Tokyo Night' },
      dracula: { label: 'Dracula' },
      'solarized-light': { label: 'Solarized Light' },
      'solarized-dark': { label: 'Solarized Dark' },
      'gruvbox-light': { label: 'Gruvbox Light' },
      'gruvbox-dark': { label: 'Gruvbox Dark' },
      'rose-pine-dawn': { label: 'Rosé Pine Dawn' },
      'rose-pine': { label: 'Rosé Pine' },
      'high-contrast': { label: 'High Contrast (AAA)' },
    },
    // PR1a: theme family chip labels shown under each card. Falls
    // through to the raw family id if missing - useful for future
    // families we haven't translated yet.
    themeFamily: {
      glyph: 'Glyph',
      accessibility: 'Accessibility',
      catppuccin: 'Catppuccin',
      nord: 'Nord',
      dracula: 'Dracula',
      solarized: 'Solarized',
      'tokyo-night': 'Tokyo Night',
      gruvbox: 'Gruvbox',
      'rose-pine': 'Rosé Pine',
      user: 'Yours',
    },
    typographySection: {
      title: 'Typography',
      subtitle: 'Chat and code fonts, text size, and line spacing.',
      chatFont: 'Chat font',
      chatFontHint:
        'The font used for chat bubbles and the composer. Heebo is designed for Hebrew.',
      monoFont: 'Code font',
      monoFontHint:
        'The font used for code blocks and synchronous text (statusline, slash commands).',
      chatSize: 'Chat text size',
      chatSizeHint: 'Message size in chat bubbles (pixels). Range: 11-22.',
      codeSize: 'Code text size',
      codeSizeHint: 'Text size in code blocks (pixels). Range: 9-20.',
      lineHeight: 'Line spacing',
      lineHeightHint:
        'Line height relative to text size. Above 1.7 is recommended for long Hebrew reads.',
      footer:
        'Changes take effect immediately in existing chat bubbles and the composer.',
    },
    layoutSection: {
      title: 'Layout & density',
      subtitle: 'Spacing between messages and the default composer height.',
      density: 'Chat density',
      densityHint:
        'How much air to leave between messages. Compact for quick scanning, comfortable for long reads.',
      composerHeight: 'Composer height',
      composerHeightHint:
        'Idle height of the composer (pixels). You can also drag the grip on top of the composer to resize it directly. Range: 36-600.',
      soon: 'Coming soon: sidebar widths, open/closed state at startup.',
    },
    composerSection: {
      title: 'Composer',
      subtitle: 'Keyboard behavior and message-sending in the composer.',
      submitOnEnter: 'Enter sends the message',
      submitOnEnterHint:
        'When enabled: Enter sends, Shift+Enter newline (like Slack and Claude.ai). When disabled: Shift+Enter sends, Enter newline.',
      includeInstalledSkills: 'Include installed skills in the slash palette',
      includeInstalledSkillsHint:
        'Scans ~/.claude/skills/ and installed plugins so user-installed and plugin skills appear in the slash palette with descriptions. Turn off for a smaller palette — bundled skills always remain.',
      soon: 'Coming soon: auto-direction detection (RTL), paste image as file, file drag-and-drop.',
    },
    // _plans/2026-05-24-hide-bubbles.md Phase 7. Transcript-display
    // tunables: hide bubbles, undo window, gap trace.
    chatSection: {
      title: 'Chat transcript',
      subtitle:
        'How messages render in the chat: hide bubbles, undo, gap trace. Hide is cosmetic only — Claude still sees the messages on resume.',
      hideGroupTitle: 'Hidden messages',
      confirmFirst: 'Confirm before hiding',
      confirmFirstHint:
        'Show a small confirm dialog before each hide. Off by default — hide is reversible via the 5s undo toast, so an extra confirm is friction for the common case.',
      undoSeconds: 'Undo window (seconds)',
      undoSecondsHint:
        'How long the "Undo" toast stays visible after a hide. 0 = no toast at all; hides are instant and the only restore path is the "Show" pill in the gap.',
      showHiddenCount: 'Show "N hidden" pill in gaps',
      showHiddenCountHint:
        'A small "N hidden — Show" chip in the scrollback where bubbles were hidden. Off = hides leave no visible trace; only restore path is the undo toast.',
      includeToolCards: 'Also hide tool cards under the assistant message',
      includeToolCardsHint:
        'When hiding an assistant message, also hide the tool cards (Read, Edit, Bash...) bound to it. Off = only the text bubble hides; tool cards stay visible (likely visually orphaned, by design).',
      // _plans/2026-05-26-bubble-timestamps.md. Telegram-style HH:MM
      // stamp on every bubble + floating day pills between days.
      timestampsGroupTitle: 'Timestamps',
      tsEnabled: 'Show time on every bubble',
      tsEnabledHint:
        'A tiny HH:MM stamp in the bottom corner of each bubble. Hover the bubble for the full date and time.',
      tsDayDividers: 'Day dividers between bubbles',
      tsDayDividersHint:
        'Floating "Today", "Yesterday" or full date pills shown between bubbles whenever the calendar day changes.',
      tsFormat: 'Time format',
      tsFormatHint:
        'Auto follows your system locale (12h in en-US, 24h in he-IL, etc.). Pick 12h or 24h to override.',
      tsFormatAuto: 'Auto (locale)',
      tsFormat12h: '12-hour (3:42 PM)',
      tsFormat24h: '24-hour (15:42)',
      // _plans/2026-05-26-todos.md PR5 + _plans/2026-05-27-todos-mcp-only.md.
      // Per-session todo list group.
      todosGroupTitle: 'Todo list',
      todosEnabled: 'Show the per-session todo list',
      todosEnabledHint:
        'When on, the right sidebar shows a Tasks section for the active session whenever Claude or you adds an item. Turning this off hides the section without losing the data.',
      todosAutoOpen: 'Open the sidebar on the first todo',
      todosAutoOpenHint:
        "The first time a session gets a todo, slide the right sidebar open so the plan is visible. Once per session - flipping this off won't close an already-open sidebar.",
      todosReinforcementGroupTitle: 'Keeping Claude on the tool',
      todosReinforcementGroupHint:
        'Three layered nudges that make Claude reliably record plans via the Glyph todo tool. Defaults are tuned so the panel stays useful without you having to remind Claude.',
      todosSystemPromptNudge: 'System-prompt instruction',
      todosSystemPromptNudgeHint:
        "Tells Claude in every session's system prompt to record multi-step plans via the Glyph todo tool, with examples and explicit triggers. Turn off only if you want Claude to ignore the tool entirely.",
      todosInjectCurrentList: 'Inject the live list every turn',
      todosInjectCurrentListHint:
        'Before each message reaches Claude, Glyph prepends the current todo list so Claude can update items it did not author and stays aware of the tool across long conversations. Tiny token cost; large reliability win.',
      todosMissedUsageReminder: 'Catch-up reminder on missed turns',
      todosMissedUsageReminderHint:
        'If Claude executes three or more tool calls without recording a plan, the next turn gets an extra reminder to use the tool. Silent for you - the reminder lands in the prompt, not the chat.',
      // _plans/2026-05-27-queue-inspector.md. Tell Claude when each
      // queued message was actually typed via a <glyph:queued/> tag
      // prepended on drain.
      queueGroupTitle: 'Message queue',
      queueTellClaudeWhenQueued: 'Tell Claude when messages were queued',
      queueTellClaudeWhenQueuedHint:
        "When you keep typing while Claude is still responding, those messages queue up and send after the current turn finishes. With this on (default), each queued message reaches Claude with a tiny timing tag that tells it when you actually wrote it - so it understands these are follow-ups, not fresh interrupts. Off makes queued messages indistinguishable from immediate ones.",
      // _plans/2026-05-27-md-reader-overlay.md. In-app reader for .md /
      // .txt / .log mentions in chat. Master toggle + autolink behavior
      // + reader display tunables.
      mdReaderGroupTitle: 'Markdown reader',
      mdReaderEnabled: 'Linkify file mentions in chat',
      mdReaderEnabledHint:
        'When Claude mentions a .md / .txt / .log file, make it clickable. Click opens an in-app reader with proper Hebrew RTL per line. Off = mentions stay as plain text.',
      mdReaderPlainText: 'Also linkify mentions outside backticks',
      mdReaderPlainTextHint:
        "On (recommended) catches paths written as ordinary prose (`see _plans/foo.md`). Off restricts linkification to backticked code spans only — safer if you'd rather avoid any false positives.",
      mdReaderExtensions: 'Linkified extensions',
      mdReaderExtensionsHint:
        'Comma-separated list of file extensions that become clickable. Defaults to md, txt, log. Add or remove freely — dots are optional.',
      mdReaderFontSize: 'Reader font size',
      mdReaderFontSizeHint:
        'How large the rendered content reads inside the modal. Independent of the chat font size.',
      mdReaderFontSmall: 'Small',
      mdReaderFontMedium: 'Medium',
      mdReaderFontLarge: 'Large',
      mdReaderColumnWidth: 'Reading column width',
      mdReaderColumnWidthHint:
        'How wide the reading column is inside the modal. Narrow keeps lines short for prose; wide is better for tables and code.',
      mdReaderWidthNarrow: 'Narrow',
      mdReaderWidthMedium: 'Medium',
      mdReaderWidthWide: 'Wide',
      mdReaderMaxFileSizeMB: 'Max file size to preview (MB)',
      mdReaderMaxFileSizeMBHint:
        'Files larger than this skip the in-modal preview and show an "Open with default app" fallback instead, to keep the renderer responsive.',
      // _plans/2026-05-28-live-activity-indicator.md. Anchored pill
      // above the composer that surfaces what Claude is doing right
      // now (thinking / running a tool / writing / processing).
      liveActivityGroupTitle: 'Live activity indicator',
      liveActivityEnabled: 'Show what Claude is doing above the composer',
      liveActivityEnabledHint:
        'A compact pill anchored above the input shows the latest activity from Claude while a turn is in flight - thinking text, the tool being run, or the line being written. Click it to jump to the live card in the chat. Off = no pill, chat is unchanged otherwise.',
      // _plans/2026-05-29-sticky-prompt-header.md. Pinned header at
      // the top of the chat scroll showing the user prompt for the
      // response currently in view.
      stickyPromptHeaderGroupTitle: 'Sticky prompt header',
      stickyPromptHeaderEnabled: 'Pin the active prompt at the top of the chat',
      stickyPromptHeaderEnabledHint:
        "As you scroll through Claude's long response, a pinned row at the top of the chat shows the prompt that response is answering. The header swaps as you scroll between turns and disappears once the prompt itself is back on screen. Click it to jump back to the prompt.",
    },
    defaultsSection: {
      title: 'Defaults for new sessions',
      subtitle:
        'The values every new session opens with. You can always change them inside the session itself.',
      model: 'Model',
      modelHint:
        "The model the new session opens with. 'Inherit' copies from the active tab when there is one.",
      permissionMode: 'Permission mode',
      permissionModeHint:
        "How the session handles actions that need approval. 'Bypass permissions' runs everything without approval - dangerous.",
      effort: 'Effort',
      effortHint:
        'How long Claude thinks before responding. Higher = better quality and more expensive.',
    },
    sessionModels: {
      // Meta options - localized. Brand model names (Opus, Sonnet,
      // Haiku, pinned ids) stay literal in App.tsx's MODEL_CHOICES.
      inherit: 'Inherit from active tab',
      systemDefault: 'Default',
    },
    sessionPermissions: {
      default: 'Default',
      acceptEdits: 'Auto-accept edits',
      plan: 'Plan mode',
      auto: 'Auto',
      bypassPermissions: 'Bypass permissions (caution)',
    },
    sessionEfforts: {
      inherit: 'Inherit from active tab',
      none: 'None',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'Extra high',
      max: 'Max',
    },
    codeViewerSection: {
      title: 'Code viewer',
      subtitle: 'How the file viewer behaves (clicking a file in the sidebar).',
      theme: 'Theme',
      themeHint: "The code viewer's color theme. 'Auto' follows the Glyph theme.",
      lineNumbers: 'Line numbers',
      lineNumbersHint: 'Show the line-number column next to the code.',
      softWrap: 'Soft wrap',
      softWrapHint: 'Wrap long lines instead of scrolling horizontally.',
      tabSize: 'Tab width',
      tabSizeHint: 'How many spaces a single tab renders as. Common values: 2, 4, 8.',
      fontSize: 'Text size',
      fontSizeHint: 'Text size in the code viewer (pixels).',
    },
    codeViewerThemes: {
      'vscode-light': 'VS Code Light',
      'vscode-dark': 'VS Code Dark',
      auto: 'Auto (follow theme)',
    },
    windowSection: {
      title: 'Window',
      subtitle: "Glyph window behavior. Size and position are saved automatically.",
      alwaysOnTop: 'Always on top of other windows',
      alwaysOnTopHint:
        'Glyph stays above other windows even when you move focus elsewhere. Useful when working alongside another editor.',
      rememberState: 'Remember window size and position',
      rememberStateHint:
        'When enabled: Glyph saves the window size and position automatically and restores them on the next launch. Toggling this takes effect on the next launch.',
      restoreSessions: 'Restore open sessions at startup',
      restoreSessionsHint:
        'When enabled: Glyph reopens every session that was open at the last shutdown. When disabled: clean start every launch (your conversations are saved either way - reopen them from the sessions sidebar).',
      soon:
        'Coming soon: restore size and position at startup, auto-open the previously open sessions.',
    },
    keybindingsSection: {
      title: 'Keyboard shortcuts',
      subtitle:
        "Click a row, then press a new combo = auto-save. Esc cancels the change. Duplicate combos show a warning - save still happens and Glyph clears the previous binding automatically.",
      resetAll: 'Reset all',
      resetAllTitle: 'Reset all keyboard shortcuts to defaults',
      capturePrompt: 'Press a new key combo (Esc to cancel)',
      captureClickHint: 'Click, then press a new combo',
      capturePlaceholder: 'Press combo…',
      conflictWarn:
        '⚠ Warning: this combo is also bound to {{action}}. Only one will fire - change one of them.',
      defaultTitle: 'Reset to default',
      fixedTitle: 'Fixed shortcuts',
      fixedIntro: "These shortcuts can't be rebound in this version, but they're live in Glyph.",
      navGroup: 'Session navigation',
      navNewSession: 'New session',
      navCloseSession: 'Close active session',
      navNext: 'Next session',
      navPrevious: 'Previous session',
      navByNumber: 'Jump to session 1-9',
      navByNumberKey: 'Ctrl+1 … Ctrl+9',
      navQuickSwitch: 'Quick switcher',
      navReopenFromArchive: 'Reopen from archive',
      globalGroup: 'Global actions',
      globalSettings: 'Settings',
      globalPalette: 'Command palette',
      globalFind: 'Find in session',
      globalClear: 'Clear conversation',
      globalToggleVoice: 'Toggle voice dictation',
      globalFindNext: 'Next find result',
      globalFindPrev: 'Previous find result',
      paneGroup: 'Panes',
      paneToggleZoom: 'Toggle pane zoom',
      paneClose: 'Close focused pane',
      paneFocusLeft: 'Focus pane to the left',
      paneFocusRight: 'Focus pane to the right',
      paneFocusUp: 'Focus pane above',
      paneFocusDown: 'Focus pane below',
      paneSplitRight: 'Split pane right',
      paneSplitDown: 'Split pane down',
      paneSplitLeft: 'Split pane left',
      paneSplitUp: 'Split pane up',
      fileTreeNewFile: 'New file in workspace',
      composerGroup: 'Composer',
      composerSend: 'Send (default)',
      composerNewline: 'New line',
      composerInterrupt: 'Stop response and send new message',
      composerHistoryBack: 'History back',
      composerHistoryForward: 'History forward',
      composerHistorySearch: 'Search history',
      composerKeyOnEmpty: '↑ on empty line',
      composerKeyAfterNav: '↓ after nav',
    },
  },

  account: {
    currentSession: 'Current session',
    noAccountBound: 'No account bound to this session yet. Send a message to get started.',
    noAccountsEmpty: 'No accounts configured. Open Settings to add a Claude account.',
    manageAllAccounts: 'Manage all accounts',
    usageSectionScoped: 'Usage for {{label}}',
    resumePrompt: {
      title: 'This conversation belongs to {{label}}',
      body: 'The archived conversation was created under {{archived}}, but this window is currently on {{current}}. `claude --resume` only works under the account that created the session. How do you want to continue?',
      noAccount: 'no account',
      switchAndResume: 'Switch to {{label}} and resume',
      switchAndResumeHint:
        'Binds this window to the original account and loads the full claude-side history for resume.',
      startFresh: 'Start fresh under {{label}}',
      startFreshHint:
        'Opens the history as a read-only view; the next message starts a brand-new claude session under the current account.',
      cancel: 'Cancel',
    },
    title: 'Account & usage',
    refresh: 'Refresh',
    closeAria: 'Close',
    accountSection: 'Account',
    checking: 'Checking Claude Code installation…',
    connectingPro: 'Connecting with Claude Pro/Max…',
    connectingApi: 'Connecting with API key…',
    browserDidNotOpen: "If the browser didn't open automatically, open this link:",
    copy: 'Copy',
    loginFailed: 'Login failed:',
    cancel: 'Cancel',
    authMethod: 'Auth method',
    email: 'Email',
    organization: 'Organization',
    subscription: 'Subscription',
    logoutBody:
      "Sign out of Glyph. Your Anthropic account is unaffected and you can sign in again anytime. Continue?",
    logoutCancel: 'Cancel',
    logoutAction: 'Sign out',
    logoutPending: 'Signing out…',
    logoutGlyph: 'Sign out of Glyph',
    switchAccount: 'Switch account',
    isolatedHint:
      'This login is internal to Glyph. The claude CLI in your terminal, VS Code, and Cursor keep working with their own account separately.',
    loginCta: 'To start talking to Claude inside Glyph, sign in to your account:',
    loginProTitle: 'Sign in with Claude Pro/Max',
    loginProBody: "Your regular Claude subscription (Pro or Max).",
    loginApiTitle: 'Sign in with an API key',
    loginApiBody: 'For developers — pay-per-use through {{url}}.',
    loginBrowserOpens:
      "Your browser will open automatically. Once you complete the sign-in there, Glyph will detect it immediately.",
    usageSection: 'Glyph usage (cumulative)',
    sessionsCount: 'Sessions',
    totalCost: 'Total cost',
    totalTokens: 'Total tokens',
    manageUsage: 'Manage usage on claude.ai →',
    authMethods: {
      firstParty: 'Anthropic direct',
    },
    install: {
      ok: { title: 'All good', body: '' },
      missing: {
        title: 'Claude Code is not installed',
        body: "Glyph runs on top of Anthropic's official CLI. To continue, install it once and come back here.",
        cta: 'Installation instructions',
      },
      outdated: {
        title: 'Claude Code version is too old',
        body: 'Installed {{found}}. Glyph requires at least {{min}}. Update with npm i -g @anthropic-ai/claude-code and click ↻.',
        cta: 'Update Claude Code',
      },
      unparseable: {
        title: "Couldn't read the Claude Code version",
        body: "The output of claude --version didn't match a recognized format: {{raw}}. Glyph may need updating.",
      },
      mismatch: {
        title: 'Mismatched Claude installation',
      },
      unsupportedOs: {
        title: 'Currently Windows-only',
        body: 'Internal account management in Glyph is not yet supported on {{os}}. Full macOS and Linux support arrives in version 0.4.',
      },
    },
  },

  // _plans/2026-05-23-github-management.md Phase C. Covers the sign-in
  // modal (signIn) and the Settings panel (section). Glyph leans on
  // gh CLI for OAuth, keychain, and multi-account; what is shown here
  // is just the UI wrapper.
  github: {
    section: {
      title: 'GitHub accounts',
      subtitle: 'Add, sign out of, and refresh scopes for the accounts you bind to sessions. Tokens are stored by gh in Windows Credential Manager - Glyph never holds a copy.',
      signInButton: 'Sign in with GitHub',
      empty: 'No accounts signed in. Click "Sign in with GitHub" to add one.',
      activeBadge: 'Active',
      signOut: 'Sign out',
      scopesLabel: 'Scopes:',
      tokenInsecureWarning: 'gh stored this account\'s token in plain text instead of Windows Credential Manager ({{tokenSource}}). Fix the credential store and sign in again before binding it to a session.',
      scopesMissingWarning: 'Missing scopes the workbench needs: {{missing}}. Click "Refresh scopes" to add them.',
      refreshScopes: 'Refresh scopes',
      refreshing: 'Waiting for browser…',
    },
    fgpat: {
      title: 'Per-repo fine-grained tokens',
      subtitle: 'Add a GitHub fine-grained PAT scoped to one repo. When a session is bound to this (account, repo) pair, Glyph injects the stored PAT into the claude shell instead of the account-wide OAuth token. Narrows the blast radius if anything in the cloned repo tries to abuse the token.',
      hostLabel: 'Host',
      accountLabel: 'Account',
      repoLabel: 'Repo URL or owner/repo',
      repoPlaceholder: 'owner/repo · or full https URL',
      patLabel: 'Fine-grained PAT',
      patPlaceholder: 'github_pat_…',
      patNote: 'Generate on github.com → Settings → Developer settings → Personal access tokens → Fine-grained tokens. Scope it to a single repo with only the permissions you need.',
      alreadyStored: 'A PAT is already stored for this account + repo. Enter a new value to replace it, or click Remove.',
      save: 'Save PAT',
      replace: 'Replace',
      remove: 'Remove',
      savedFeedback: 'Saved. Sessions on this account + repo will use the fine-grained PAT next time they spawn.',
      deletedFeedback: 'Removed. Sessions on this account + repo will fall back to the account-wide OAuth token.',
    },
    newSession: {
      title: 'Start session from GitHub',
      closeAria: 'Close',
      accountLabel: 'Account',
      noAccounts: 'No accounts signed in. Open Settings > GitHub to add one.',
      searchLabel: 'Find a repo',
      searchPlaceholder: 'Type to filter...',
      reposLoading: 'Loading repos…',
      reposEmpty: 'No repos found. Make sure the account has access to at least one repo.',
      privateBadge: 'Private',
      destLabel: 'Destination folder',
      browse: 'Browse…',
      destOwnershipNote: 'This folder is yours - deleting Glyph will not remove it.',
      destDialogTitle: 'Pick a folder to clone the repo into',
      cloning: 'Cloning {{repo}}…',
      failedHeader: 'Clone failed',
      tryAgain: 'Try again',
      startButton: 'Start session',
    },
    workbench: {
      title: 'GitHub workbench',
      closeAria: 'Close workbench',
      back: 'Back',
      viewOnGithub: 'View on GitHub',
      searchPlaceholder: 'Search…',
      commentsHeader: 'Comments ({{count}})',
      commentPlaceholder: 'Leave a comment…',
      comment: 'Comment',
      approve: 'Approve',
      requestChanges: 'Request changes',
      mergeMethodLabel: 'Method:',
      merge: 'Merge',
      closePr: 'Close PR',
      reopenPr: 'Reopen',
      closeIssue: 'Close issue',
      reopenIssue: 'Reopen',
      tabs: {
        pulls: 'PRs',
        issues: 'Issues',
        checks: 'Checks',
        notifications: 'Inbox',
      },
      stateFilter: {
        open: 'Open',
        closed: 'Closed',
        all: 'All',
      },
      pulls: {
        empty: 'No PRs match this filter.',
        draftBadge: 'Draft',
      },
      issues: {
        empty: 'No issues match this filter.',
        newIssue: '＋ New issue',
        newIssueTitle: 'Create a new issue',
        titlePlaceholder: 'Title',
        bodyPlaceholder: 'Description (Markdown supported)…',
        createButton: 'Create',
      },
      checks: {
        filterBranch: 'Only on {{branch}}',
        empty: 'No workflow runs match the filter.',
        rerunAll: 'Rerun all',
        rerunFailed: 'Rerun failed only',
      },
      notifications: {
        empty: 'Inbox empty.',
        includeRead: 'Include read',
        markRead: 'Mark read',
        reasons: {
          all: 'All',
          mention: 'Mentions',
          review_requested: 'Reviews',
          comment: 'Comments',
          assign: 'Assigned',
          subscribed: 'Subscribed',
        },
      },
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. After-the-fact
    // pin picker for tabs that already exist (local-folder, /resume,
    // split-pane children). Distinct from `newSession` which clones
    // a fresh repo into a fresh session.
    pinRepo: {
      titleNew: 'Pin GitHub repo to "{{tab}}"',
      titleChange: 'Change pinned repo for "{{tab}}"',
      closeAria: 'Close pin picker',
      accountLabel: 'Account',
      noAccounts: 'No accounts signed in. Open Settings → GitHub to add one.',
      searchLabel: 'Find a repo',
      searchPlaceholder: 'Type to filter…',
      reposLoading: 'Loading repos…',
      reposEmpty: 'No repos found for this account.',
      reposEmptyFiltered: 'No repos match this filter.',
      privateBadge: 'Private',
      pasteOwnerRepoLabel: 'Or paste owner/repo',
      pasteHint:
        'Type a name not in the list above (forks, internal repos, etc.). It is validated against the GitHub API before pinning.',
      cancel: 'Cancel',
      pin: 'Pin to tab',
      validating: 'Checking…',
      errorAccountsLoad: 'Could not load GitHub accounts.',
    },
    signIn: {
      title: 'Sign in to GitHub',
      refreshTitle: 'Refresh scopes for {{login}}',
      refreshCompleted: 'Scopes updated for {{login}} ✓',
      refreshFailedHeader: 'Scope refresh failed',
      closeAria: 'Close sign-in window',
      intro: 'Glyph uses the official gh CLI to sign in. Your browser will open to the GitHub consent page; once you approve, Glyph picks up the new account automatically.',
      tokenLocationNote: 'Your token is stored by gh in Windows Credential Manager. Glyph keeps no copy. When you start a session bound to this account, the token is injected into the claude child process so git push and gh pr create work as you.',
      startButton: 'Sign in with GitHub',
      showAdvanced: 'Advanced',
      hideAdvanced: 'Hide advanced',
      hostnameLabel: 'Host (for GitHub Enterprise Server)',
      hostnameHint: 'Leave as github.com for a normal account. For GHES, enter your organization\'s host (e.g. github.example.com).',
      starting: 'Starting sign-in…',
      cancel: 'Cancel',
      codeInstruction: 'Copy the code below and open GitHub in your browser. Enter the code there to approve the sign-in.',
      copyCode: 'Copy',
      copied: 'Copied ✓',
      openBrowser: 'Open GitHub in browser',
      waitingForBrowser: 'Waiting for you to approve in the browser…',
      completedAs: 'Signed in as {{login}} ✓',
      failedHeader: 'Sign-in failed',
      retry: 'Try again',
    },
  },

  // Mirrors he.ts: see heFull below the base he object — the same merge
  // pattern keeps the type derivable from a single source of truth.
  modals: {
    askUser: {
      headerSent: 'AskUserQuestion · sent',
      headerAsking: 'AskUserQuestion · Claude is asking',
      // _plans/2026-06-22-stale-permission-requests.md. Stale-card
      // wording shown when the underlying MCP request_id is gone
      // (typically after an app restart). Matter-of-fact tone so the
      // user knows what to do next instead of seeing the raw
      // "no pending request <uuid>" backend error.
      headerStale: 'AskUserQuestion · this question is no longer active',
      statusStale:
        "This question was saved from an earlier session. Claude isn't waiting for an answer anymore — send a new message to continue, and Claude can ask again if it still needs to.",
      otherOption: 'Other…',
      otherPlaceholder: 'Type your free-text answer…',
      statusSent: 'Your answers were sent to Claude.',
      statusPrompt: 'Pick an answer to each question, then submit.',
      submitting: 'Sending…',
      submitted: 'Sent',
      submit: 'Send answer to Claude',
      submitError: 'Send failed:',
      recommendedBadge: '★ Recommended',
    },
    exitPlanMode: {
      headerAsking: 'ExitPlanMode · Claude is asking for your approval',
      headerSent: 'ExitPlanMode · selected: {{choice}}',
      // _plans/2026-06-22-stale-permission-requests.md. Same stale-card
      // contract as askUser.headerStale / askUser.statusStale.
      headerStale: 'ExitPlanMode · this request is no longer active',
      statusStale:
        "This plan was saved from an earlier session. Claude isn't waiting for your approval anymore — send a new message to continue and Claude will propose an updated plan.",
      noPlan: '(no plan content)',
      customPlaceholder:
        'Type a custom instruction for Claude… (e.g.: "Approve but skip step 3", "Change approach to X")',
      statusSent: 'Your choice was sent to Claude.',
      statusTypeFirst: 'Type your instruction, then send.',
      statusReadyToSend: 'Your choice is marked — click "Send" to confirm.',
      statusPickFirst: 'Choose an option, then send.',
      submit: 'Send',
      submitting: 'Sending…',
      submitted: 'Sent',
      submitError: 'Send failed:',
      choiceAcceptEditsLabel: 'Approve + auto-edit',
      choiceAcceptEditsSub: 'Accept the plan, auto-accept file edits',
      choiceDefaultLabel: 'Approve (default)',
      choiceDefaultSub: 'Accept the plan, ask before destructive ops',
      choiceAutoLabel: 'Approve + auto',
      choiceAutoSub: 'Accept the plan, run autonomously',
      choiceKeepPlanningLabel: 'Keep planning',
      choiceKeepPlanningSub: 'Stay in plan mode, refine further',
      choiceUltraplanLabel: 'Ultraplan',
      choiceUltraplanSub: 'Deepen the plan before executing',
      choiceOtherLabel: 'Other…',
      choiceOtherSub:
        'Write a custom instruction — partial approval, revision request, change of direction',
    },
    init: {
      title: '⚙ Initialize project · /init',
      closeAria: 'Close',
      intro1: 'Glyph will send these details to Claude and generate',
      intro2: 'in the workspace folder. You can leave fields empty - Claude will fill in TODO markers as needed.',
      projectName: 'Project name',
      primaryLanguage: 'Primary language',
      framework: 'Framework / stack',
      description: 'Short description (optional)',
      conventions: 'Conventions to enforce (optional)',
      conventionsPlaceholder: 'For example: tabs, lowercase identifiers, no semicolons...',
      cancel: 'Cancel',
      submitIdle: 'Generate CLAUDE.md',
      submitBusy: 'Generating...',
    },
    commandPalette: {
      placeholder: 'Search commands…',
      noResults: 'No commands found.',
    },
    sessionSwitcher: {
      placeholder: 'Search session (open or archived)…',
      noResults: 'No sessions found.',
      badgeOpen: 'open',
      badgeArchived: 'archived',
    },
    keybindings: {
      title: '⌨ Keyboard shortcuts · /keybindings',
      closeAria: 'Close',
      footer: 'Custom keybindings will arrive in a future release. For now, the bindings above are fixed.',
      sessions: {
        title: 'Session navigation',
        newSession: 'New session',
        reopenLast: 'Reopen the last closed session',
        closeActive: 'Close the active session',
        nextSession: 'Next session',
        previousSession: 'Previous session',
        byNumber: 'Jump to session 1-8',
        lastSession: 'Jump to last session',
        paletteGlobal: 'Global command palette',
        sessionSearch: 'Search sessions (open + archived)',
      },
      composer: {
        title: 'Composer',
        enter: 'Send the message (when the palette is closed)',
        shiftEnter: 'New line without sending',
        ctrlEnter: 'Stop the current response and send a new one',
        slash: 'Open the command palette',
        atSign: 'Start a file mention from the search',
      },
      palette: {
        title: 'Command palette',
        navigate: 'Move between commands',
        activate: 'Run the highlighted command',
        closeKeep: 'Close the palette (text is preserved)',
      },
      pickers: {
        title: 'Picker dialogs (model / mode / effort / theme)',
        navigate: 'Move between options',
        select: 'Select',
        escClose: 'Close without changing',
        backdropLabel: 'Click on backdrop',
        backdropClose: 'Close without changing',
      },
      voice: {
        title: 'Voice dictation',
        micClickLabel: 'Click 🎤',
        micClickAction: 'Start / stop recording',
        micRightClickLabel: 'Right-click 🎤',
        micRightClickAction: 'Switch language (Hebrew ↔ English)',
        silenceLabel: '~2 seconds of silence',
        silenceAction: 'Auto-send',
      },
      files: {
        title: 'File tree',
        ctrlClickLabel: 'Ctrl + click',
        ctrlClickAction: 'Multi-select',
        shiftClickLabel: 'Shift + click',
        shiftClickAction: 'Range select',
        dragLabel: 'Drag',
        dragAction: 'Move files',
        rightClickLabel: 'Right-click',
        rightClickAction: 'Context menu (copy / delete / rename)',
      },
      general: {
        title: 'General',
        devtools: 'Open developer tools (DevTools)',
        reload: 'Reload window',
        fullscreen: 'Full screen',
      },
    },
    rename: {
      title: '✏ Rename session · /rename',
      placeholder: 'Session name',
      cancel: 'Cancel',
      save: 'Save',
    },
    goal: {
      title: '🎯 Session goal · /goal',
      body: 'This text gets prepended to every prompt so the model keeps the overall goal in mind. Leave empty to clear.',
      placeholder: 'For example: build a Hebrew customer-support chatbot with full RTL and voice dictation',
      hint: 'Ctrl/Cmd + Enter to save · Esc to close',
      cancel: 'Cancel',
      save: 'Save',
      clear: 'Clear goal',
    },
    branch: {
      title: '🌿 Git branches · /branch',
      closeAria: 'Close',
      loading: 'Loading branches…',
      empty: 'No branches found - is this a valid git repo?',
      local: 'Local',
      upstreamTitle: 'Tracking {{upstream}}',
      upstreamNone: 'No upstream',
      currentLine: 'Currently on ',
    },
    skills: {
      title: '🧠 Skills · /skills',
      closeAria: 'Close',
      loading: 'Loading skills list…',
      emptyPrefix: 'No skills installed. Add one in ',
      emptySuffix: '.',
      footer: 'Click a skill to insert /name into the composer. Use the edit button to open SKILL.md.',
      runAria: 'Run /{{name}}',
      editMd: 'Edit md',
      editMdTitle: 'Open SKILL.md for editing',
      editMdAria: 'Edit SKILL.md for /{{name}}',
    },
    hooks: {
      title: '🪝 Hooks · /hooks',
      closeAria: 'Close',
      loading: 'Loading settings…',
      emptyHeader: 'No hooks configured in ',
      emptyBody: 'Hooks are commands triggered automatically around claude actions - before/after tool use, session start, session end, etc. Add a',
      emptyBodyAfter: 'field to settings.json with a shape like:',
      editJson: 'Edit JSON',
    },
    agentChoices: {
      modelInherit: 'inherit (same as the main session)',
      modelSonnet: 'Sonnet (balance speed/capability)',
      modelOpus: 'Opus (max capability)',
      modelHaiku: 'Haiku (fast and cheap)',
      colorNone: '-',
      colorRed: 'Red',
      colorBlue: 'Blue',
      colorGreen: 'Green',
      colorYellow: 'Yellow',
      colorPurple: 'Purple',
      colorOrange: 'Orange',
      colorPink: 'Pink',
      colorCyan: 'Cyan',
    },
    createAgent: {
      title: '✨ New agent',
      closeAria: 'Close',
      nameLabel: 'Name (lowercase letters and hyphens only)',
      nameInvalid: 'Invalid name - lowercase letters, digits, and hyphens only; must start with a letter/digit.',
      descriptionLabel: 'Description',
      descriptionHint: '- when claude should delegate work to this agent',
      descriptionPlaceholder: 'Reviews code for quality, security, and best practices',
      modelLabel: 'Model',
      colorLabel: 'Color (optional)',
      toolsLabel: 'Tools (optional - empty = inherit all tools)',
      toolsExamples: 'Common examples: Read, Write, Edit, Glob, Grep, Bash, WebFetch, WebSearch, Skill, Agent',
      systemLabel: 'System prompt',
      systemHint: '- the agent\'s instructions (file body)',
      systemPlaceholder: 'You review code. When activated, analyze the code and provide specific, actionable feedback on quality, security, and best practices...',
      cancel: 'Cancel',
      save: 'Create agent',
      saving: 'Saving…',
    },
    agentsEditor: {
      title: '🤖 Custom agents · /agents-editor',
      closeAria: 'Close',
      createNew: 'Create new agent',
      yoursHeader: 'Yours (~/.claude/agents/)',
      emptyPrefix: 'No custom agents of your own yet. Use the "Create new agent" button above, or add a file manually in ',
      emptySuffix: '.',
      loading: 'Loading agents list…',
      liveHeader: 'Active in session (plugins / built-in)',
      liveHint: 'Agents that show up in claude\'s init message. Read-only from this model - to edit, use the plugin/script that provides them.',
      footer: 'Click one of your agents to edit it. claude will pick up new agents on the next session.',
      folderEmpty: 'Folder {{name}} is empty.',
      folderReadFail: 'Could not read {{path}}: {{error}}',
    },
    plugins: {
      title: '🧩 Installed plugins · /plugin',
      closeAria: 'Close',
      loading: 'Loading…',
      empty: 'No plugins installed.',
      openFolder: 'Open folder',
      editJson: 'Edit JSON',
    },
    resume: {
      title: '↻ Closed sessions · /resume',
      closeAria: 'Close',
      emptyTitle: 'No archived sessions yet.',
      emptyHint: 'Sessions are archived automatically when you close a tab with claude history.',
      loadClaudeError: 'Failed to load sessions from claude:',
      glyphArchiveHeader: 'Glyph archive (full history)',
      forget: 'Forget',
      claudeNativeHeader: 'claude sessions (no history in Glyph)',
      claudeNativeHint: 'Sessions you started outside Glyph. Clicking opens a new tab using --resume - claude knows the context on its side, but the previous messages are not shown in Glyph because we never saw them.',
      claudeNativeLoading: 'Also loading claude sessions…',
      footer: 'Resume continues the same session. Fork starts a fresh session with an AI briefing. Branch keeps the full context but writes a new session ID.',
      previewEmpty: '(no user messages)',
      forkButton: 'Fork',
      forkButtonTitle: 'Generate an AI briefing of this session and start a fresh one with no prior context.',
      forkBusy: 'Generating briefing…',
      forkError: 'Couldn\'t generate briefing: {{error}}',
      forkRetry: 'Retry',
      branchButton: 'Branch',
      branchButtonTitle: 'Start a new session ID that inherits the full context of this one. The source stays intact.',
      branchDisabledTitle: "No claude session ID on this entry, so it can't be branched.",
    },
    fork: {
      title: '✦ Review the handoff briefing',
      intro: 'Claude wrote this briefing of the source session. Edit it however you like, then send it as the first message of a fresh session.',
      briefingLabel: 'Handoff briefing',
      sendButton: 'Send to new session',
      sendHint: 'Ctrl+Enter',
      copyButton: 'Copy & cancel',
      regenerateButton: 'Regenerate',
      regenerating: 'Regenerating…',
      cancelButton: 'Cancel',
      closeAria: 'Close',
      copied: 'Copied to clipboard.',
      durationFooter: 'Briefing generated in {{seconds}}s with {{model}}.',
      durationFooterDefaultModel: 'Briefing generated in {{seconds}}s.',
    },
    statusline: {
      closeText: 'Close',
    },
    quickPicker: {
      closeAria: 'Close',
      currentBadge: '✓ current',
      modelTitle: 'Model',
      effortTitle: 'Effort',
      permissionsTitle: 'Permission mode',
      themeTitle: 'Theme · /theme',
      themeAutoLabel: '⚙ Auto',
      themeAutoDescription: 'Follows your system preference. Switches live when the OS theme changes.',
    },
    colorPicker: {
      closeAria: 'Close',
      rgbAria: 'RGB color picker',
      previewTitle: 'Preview',
      quickColors: 'Quick colors',
      clear: 'Clear color',
      cancel: 'Cancel',
      save: 'Save',
      tabColorTitle: 'Session color - {{title}}',
    },
    fileViewer: {
      closeAria: 'Close',
      binaryWarning: 'Glyph can\'t display this file - it looks like a binary (non-text) file.',
      openExternal: 'Open in external app',
    },
    bypass: {
      title: 'Enable Bypass Permissions mode',
      body1: 'In this mode, the agent runs actions (commands, file edits, deletions) without asking for approval. One agent mistake can cause damage that can\'t be undone.',
      body2: 'To proceed, type the following exactly:',
      placeholder: 'Type here',
      cancel: 'Cancel',
      confirm: 'Enable despite the risk',
      pillLabel: 'Bypass',
      pillRevert: 'revert',
      pillTitle: 'Bypass mode is active in this tab — click to switch back to Default',
    },
    pty: {
      closeAria: 'Close',
      loginTitle: '🔑 Sign in to Claude · /login',
      rewindTitle: '⏪ Rewind to checkpoint · /rewind',
      remoteTitle: '🛰️ Remote control · /remote-control',
      loginSuccess: '✓ Sign-in complete. Try /usage to see the updated status.',
      rewindSuccess: '✓ /rewind complete. Open sessions may need /clear to align themselves.',
      remoteSuccess: '✓ /remote-control closed. The session keeps running as usual here in Glyph.',
    },
    sidebarTree: {
      undoTitle: 'Undo (Ctrl+Z)',
      redoTitle: 'Redo (Ctrl+Shift+Z / Ctrl+Y)',
      newFileTitle: 'New file (Ctrl+Alt+N)',
      newFileShort: 'New',
      refreshTitle: 'Refresh',
      rootLabel: 'Files',
      loading: 'Loading…',
      empty: '(empty)',
    },
    trash: {
      confirmMany: 'Move {{count}} items to the trash? You can undo with Ctrl+Z.',
      confirmFolder: 'Move the folder "{{name}}" to the trash? You can undo with Ctrl+Z.',
      confirmOne: 'Move "{{name}}" to the trash? You can undo with Ctrl+Z.',
      confirmManyShort: 'Move {{count}} items to the trash?',
      confirmOneShort: 'Move "{{name}}" to the trash?',
    },
    tabTooltips: {
      newReply: 'New reply',
      muted: 'This session is muted',
      mutedAria: 'Muted',
      bypass: 'Bypass mode active',
      streaming: 'Claude is responding…',
      streamingAria: 'Claude is responding',
    },
    prompts: {
      recap: 'Please give me a concise recap of this conversation so far in 5–10 bullet points, ordered by importance, in tight prose.',
      insights: 'What insights, patterns, or important decisions have you identified in this conversation so far? Focus on things worth remembering for the future or that could lead to improvement.',
      compact: 'Summarize the conversation so far into a self-contained recap document that includes the context, decisions made, and current state. The goal: I can open a fresh conversation and paste this summary to continue from the same point without losing context.',
      reviewCode: 'Review the following working-tree diff. Call out: potential bugs, unhandled edge cases, style or consistency issues, and improvements worth making. Reply in English.',
      reviewSecurity: 'Review the following working-tree diff from a security perspective. Look for: unvalidated input, injection risks (SQL/XSS/command/path), secret exposure, misuse of cryptography, AuthN/AuthZ issues, IDOR, deserialization, race conditions, and any relevant OWASP weaknesses. Reply in English.',
      recapHe: 'אנא ספק תקציר תמציתי של השיחה עד כה ב-5–10 נקודות. סדר את הנקודות לפי חשיבות, ושמור על שפה תמציתית בעברית.',
      insightsHe: 'אילו תובנות, דפוסים, או החלטות בעלות חשיבות זיהית בשיחה הזו עד עכשיו? התמקד בדברים שכדאי לזכור לעתיד או שיכולים להוביל לשיפור.',
      compactHe: 'סכם את השיחה עד כה למסמך תקציר עצמאי, שכולל את ההקשר, ההחלטות שהתקבלו, והמצב הנוכחי. המטרה היא שאוכל לפתוח שיחה חדשה ולהדביק את הסיכום כדי להמשיך מאותה נקודה בלי לאבד את ההקשר.',
      reviewCodeHe: 'סקור את ה-diff הבא של עץ העבודה. ציין: באגים פוטנציאליים, מקרי קצה לא מטופלים, בעיות סגנון או חוסר אחידות, ושיפורים שכדאי לבצע. השב בעברית.',
      reviewSecurityHe: 'סקור את ה-diff הבא של עץ העבודה מנקודת מבט אבטחה. חפש: קלט לא מאומת, סיכוני injection (SQL/XSS/command/path), חשיפת סודות, שימוש לא נכון בהצפנה, בעיות AuthN/AuthZ, IDOR, deserialization, race conditions, וכל פגיעות OWASP רלוונטית. השב בעברית.',
    },
  },

  find: {
    counter: {
      invalid: 'Invalid pattern',
      tooSlow: 'Search too slow - try a different pattern',
      tooMany: 'More than {{count}} matches - narrow your search',
      empty: 'No matches',
    },
    ariaBar: 'Search in conversation',
    placeholder: 'Search in conversation…  (Ctrl+F)',
    peekHide: 'Hide results list',
    peekShow: 'Show all results',
    peekAria: 'Show all results',
    scannedIn: 'Scanned in {{ms}} ms',
    prevTitle: 'Previous match (Shift+Enter)',
    prevAria: 'Previous match',
    nextTitle: 'Next match (Enter)',
    nextAria: 'Next match',
    caseSensitive: 'Match case (Alt+C)',
    wholeWord: 'Match whole word (Alt+W)',
    regex: 'Regular expression (Alt+R)',
    nikud: 'Ignore Hebrew nikud (Alt+N)',
    closeTitle: 'Close (Esc)',
    closeAria: 'Close find',
    peekListAria: 'All matches',
    badges: {
      user: 'You',
      thinking: 'Thinking',
      notice: 'Notice',
      tool: 'Tool',
      toolInput: 'Tool·input',
      toolOutput: 'Tool·output',
      diffCommand: 'diff·cmd',
      shellCommand: 'shell·cmd',
      attachmentName: 'File',
    },
  },
}

export default en
