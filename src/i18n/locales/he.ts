// Hebrew translation resources.
//
// Namespaces match the plan in _plans/2026-05-17-i18n-english-rtl-preserved.md:
//   common   - buttons, generic actions, ARIA labels
//   chrome   - top bar, status line, tray, tabs, sidebars
//   settings - SettingsView (incl. the language picker itself)
//   account  - Account & Usage panel (incl. login flow + install status)
//
// Phase 1 only ships the verification slice. Phase 2 adds the rest
// (chat, palette, panels, notices, errors, bypass).
//
// Source-of-truth for the Hebrew copy is THIS file. The previous inline
// Hebrew literals in App.tsx and friends will be extracted to t('...')
// calls referencing keys defined here.

const he = {
  common: {
    close: 'סגור',
    cancel: 'ביטול',
    save: 'שמור',
    refresh: 'רענן',
    confirm: 'אישור',
    yes: 'כן',
    no: 'לא',
    ok: 'אישור',
    back: 'חזרה',
    next: 'הבא',
    previous: 'הקודם',
    open: 'פתח',
    copy: 'העתק',
    delete: 'מחק',
    loading: 'טוען…',
  },

  chrome: {
    tray: {
      show: 'הצג Glyph',
      newSession: 'שיחה חדשה',
      quit: 'יציאה',
    },
    topBar: {
      accountAndUsage: 'חשבון ושימוש',
      themeToLight: 'ערכת נושא · מעבר לבהיר (קליק ימני לאפשרויות)',
      themeToDark: 'ערכת נושא · מעבר לכהה (קליק ימני לאפשרויות)',
      themeLight: '☀ בהיר',
      themeDark: '🌙 כהה',
      themeAuto: '⚙ אוטומטי',
      themeTitle: 'ערכת נושא · /theme',
      settings: 'הגדרות',
      settingsTitle: 'הגדרות (Ctrl+,)',
      languageAuto: 'אוטומטי (לפי מערכת ההפעלה)',
      languageEnglish: 'English (אנגלית)',
      languageHebrew: 'עברית',
      languageTitle: 'שפה · {{current}} · קליק להחלפה, קליק ימני לתפריט',
      languageAriaLabel: 'שפה: {{current}}',
      // Phase 4 drift pill. Visible only when a `new` gap exists AND
      // the banner setting is on. Names the most recent gap (Outsider
      // critique in the master plan: counter is meaningless).
      driftPillLabel: '{{name}}',
      driftPillTitle: 'Claude הוסיף {{kind}}: {{name}} · לחץ כדי לראות',
      driftPillAria: 'חדש מ-Claude: {{kind}} בשם {{name}}',
    },
    tabs: {
      newTab: '+ שיחה חדשה',
      newTabAria: 'שיחה חדשה',
      closeAria: 'סגור לשונית',
      mutedAria: 'מושתק',
      newReplyTitle: 'תגובה חדשה',
      mutedTitle: 'השיחה הזו מושתקת',
      defaultTitle: 'שיחה {{n}}',
    },
    notices: {
      cantPopOutLast:
        'לא ניתן לפתוח את השיחה האחרונה בחלון חדש - היא תיוותר ריקה כאן.',
      popOutFailed: 'פתיחת חלון חדש נכשלה: {{error}}',
      agentsHomeNotFound: '/agents נכשל: לא ניתן לאתר את ~/.claude/ ({{error}})',
      cmdHomeNotFound: '/{{cmd}} נכשל: לא ניתן לאתר את ~/.claude/ ({{error}})',
      cmdStillStreaming: '/{{cmd}}: השיחה עדיין בתגובה. נסה שוב כשתסתיים.',
      cmdNoConversationYet: '/{{cmd}}: אין עדיין שיחה לעבד.',
      cmdFireSendUnavailable: '/{{cmd}} נכשל: fireSend לא זמין (דווח על באג).',
      cmdFireSendUnavailableShort: '/{{cmd}} נכשל: fireSend לא זמין.',
      cmdNeedsWorkspace: '/{{cmd}} צריך תיקיית עבודה פעילה - בחר אחת בשורת המצב.',
      cmdGitDiffEmpty: '/{{cmd}}: אין שינויים לא מקומיים לסקור (git diff ריק).',
      cmdFailed: '/{{cmd}} נכשל: {{error}}',
      cmdNotInShortcuts: '/{{cmd}}: לא מוגדר ב-EXTERNAL_SHORTCUTS - דווח על באג',
      openedInBrowser: '🔗 פתח בדפדפן: {{label}} ({{url}})',
      mcpFailed: '/mcp נכשל: {{error}}',
      branchNeedsWorkspace: '/branch צריך תיקיית עבודה פעילה - בחר אחת בשורת המצב.',
      branchCheckoutFailed: '/branch checkout נכשל: {{error}}',
      exportNothing: '/export: אין הודעות לייצא.',
      exportSaved: '✓ הייצוא נשמר ב-{{path}}',
      exportFailed: '/export נכשל: {{error}}',
      addDirFailed: '/add-dir נכשל: {{error}}',
      diffNeedsWorkspace: '/diff צריך תיקיית עבודה פעילה - בחר אחת בשורת המצב.',
      diffFailed: '/diff נכשל: {{error}}',
      shellBangNoCommand: '`!` ללא פקודה - לא הופעל דבר.',
      shellBangNeedsWorkspace: '`!` דורש תיקיית עבודה פעילה - בחר אחת בשורת המצב.',
      goalUpdated: '🎯 מטרת השיחה עודכנה: {{goal}}',
      goalCleared: '🎯 מטרת השיחה אופסה.',
    },
    statusBar: {
      title: '📊 שורת המצב · /statusline',
      closeAria: 'סגור',
      intro: 'סמן את הרכיבים שברצונך להציג בשורת המצב העליונה. השינויים חלים מיד ונשמרים אוטומטית.',
      showGitBranch: 'ענף Git',
      showContext: 'מד חלון ההקשר',
      showRateLimits: 'מגבלות שימוש (5 שעות · 7 ימים)',
      showModel: 'מודל פעיל',
      showTokens: 'מונה טוקנים',
      showCost: 'עלות מצטברת',
      showState: 'מצב הסשן',
    },
    menus: {
      pin: '📌 הצמד',
      unpin: '📌 בטל הצמדה',
      open: 'פתח',
      revealInExplorer: 'הצג בסייר הקבצים',
      copyPath: 'העתק נתיב',
      copyPaths: 'העתק {{count}} נתיבים',
      openNewWindow: 'פתח בחלון חדש',
      duplicateAsNew: 'שכפל כשיחה חדשה',
      deleteFromArchive: 'מחק מארכיון',
      rename: 'שנה שם',
      pickColor: 'בחר צבע',
      changeColor: 'שנה צבע ({{color}})',
      mute: '🔕 השתק',
      unmute: '🔔 בטל השתקה',
      duplicateSession: 'שכפל שיחה',
      // סיומת לכותרת של שיחה משוכפלת, למשל "שיחה 3 (עותק)".
      duplicateSuffix: 'עותק',
      // _plans/2026-05-25-per-tab-github-repo-pin.md. פריטי תפריט
      // לקליק ימני על טאב — הצמדה, שינוי, ביטול, פתיחה ב‑GitHub.
      pinRepo: 'הצמד מאגר GitHub…',
      changePinnedRepo: 'שנה מאגר מוצמד…',
      unpinRepo: 'בטל הצמדה',
      unpinConfirm: 'לבטל את ההצמדה של "{{repo}}" מהטאב הזה?',
      openOnGithub: 'פתח את {{repo}} ב‑GitHub',
      // טולטיפ על גוף הצ׳יפ עצמו (אינפורמטיבי, קליק עליו בוחר את הטאב).
      // נפרד מ‑openOnGithub שהוא על אייקון ה‑↗.
      pinnedRepo: 'מוצמד ל‑{{repo}}',
      setTabWorkspace: 'הגדר סביבת עבודה לטאב הזה…',
      setTabWorkspaceWithCurrent: 'סביבת עבודה: {{name}} (שינוי…)',
      closeOthers: 'סגור שיחות אחרות',
      closeRight: 'סגור שיחות מימין',
      close: 'סגור',
      copy: 'העתק',
      copyTitle: 'העתק את כל הפלט',
      newFile: 'קובץ חדש',
      newFileInFolder: 'קובץ חדש בתיקייה זו',
      newFolder: 'תיקייה חדשה',
      refresh: 'רענן',
      logoAccount: 'חשבון ושימוש',
      logoSettings: 'הגדרות',
      logoToggleTheme: 'החלף ערכת נושא',
      logoClaudeDocs: 'תיעוד Claude Code',
      logoGithub: 'Glyph ב-GitHub',
      logoAbout: 'אודות Glyph',
      logoReload: 'טען מחדש את Glyph',
      switchWorkspace: 'החלף סביבת עבודה…',
      startFromGitHub: 'התחל סשן מ-GitHub…',
      openGitHubWorkbench: 'פתח GitHub workbench',
      splitRight: 'פצל ימינה',
      splitDown: 'פצל מטה',
      splitLeft: 'פצל שמאלה',
      splitUp: 'פצל למעלה',
      closePane: 'סגור חלונית',
      closeTab: 'סגור לשונית',
      splitDepthCapHint:
        'בגרסה זו נתמך פיצול ברמה אחת בלבד — פיצול מקונן יגיע בשלב 4',
      paneCrashTitle: 'החלונית קרסה',
      paneCrashTryAgain: 'נסה שוב',
    },
    about: {
      title: 'אודות Glyph',
      tagline: 'אפליקציה שולחנית לא רשמית ל-Claude Code.',
      versionLabel: 'גרסה',
      licenseLabel: 'רישיון',
      licenseValue: 'Apache 2.0',
      copyright: '© 2026 kritix.io',
      viewOnGithub: 'צפה ב-GitHub',
      closeAria: 'סגור',
      madeBy: 'מאת kritix.io',
      madeByTitle: 'פתח את kritix.io',
    },
    // External shortcuts catalog (chrome-level since these are surfaced
    // via the slash palette / browser-open notice). Keyed by command id
    // to match EXTERNAL_SHORTCUTS in App.tsx.
    externalShortcuts: {
      upgrade: 'שדרוג Claude',
      privacySettings: 'הגדרות פרטיות של Claude',
      desktop: 'הורדת Claude למחשב',
      mobile: 'הורדת Claude לנייד',
      chrome: 'התקנת Claude ב-Chrome',
      radio: 'Claude FM (lo-fi radio)',
      stickers: 'הזמנת מדבקות Claude Code',
      passes: 'שיתוף שבוע חינם של Claude Code',
    },
    // Notices that need extra interpolation slots beyond the existing
    // chrome:notices namespace.
    notices2: {
      externalNotLinked: '/{{cmd}} ({{label}}) מזוהה אבל עדיין לא מקושר ב-Glyph.\n\nכדי להשתמש בפקודה כרגע, הרץ בטרמינל: claude /{{cmd}}\n\n(כשאמת את ה-URL הרשמי של הפקודה, הוסף אותו ל-EXTERNAL_SHORTCUTS ב-App.tsx.)',
      reviewDiffFailed: '/{{cmd}} נכשל בעת קריאת git diff (exit {{exit}}): {{stderr}}',
      addDirAdded: '📁 התיקייה נוספה להרשאות הקריאה של קלוד עבור השיחה הזו: {{path}}\n\nהיא תועבר ל-claude כ-`--add-dir` בהודעה הבאה.',
      backgroundExplainer: '🌙 Glyph כבר עובדת ברקע אוטומטית.\n\n{{statusLine}}\n\nשווה לדעת:\n  • לחיצה ימנית על טאב → "השתק" כדי לבטל את ההתראות לסשן ספציפי.\n  • נקודה כחולה על טאב מסמנת "תגובה הגיעה ולא קראת אותה עדיין".\n  • Ctrl+Tab כדי לעבור בין סשנים במהירות.',
      backgroundStatusStreaming: 'הסשן הזה כרגע בזרם תגובה - אפשר לעבור לטאב אחר, הוא ימשיך לרוץ. כשהתגובה תושלם תקבל התראה.',
      backgroundStatusIdle: 'כשתשלח הודעה ותעבור לטאב אחר, הסשן ימשיך לרוץ ברקע ותקבל התראה כשתגובה תגיע.',
      contextHeader: 'שימוש בהקשר · {{title}}',
      contextMessages: 'הודעות בשיחה:        {{count}}',
      contextTokens: 'טוקנים סה״כ:         {{tokens}} ({{tokensFull}})',
      contextInput: '  • קלט:             {{tokens}}',
      contextOutput: '  • פלט:             {{tokens}}',
      contextCacheRead: '  • קריאה ממטמון:    {{tokens}}',
      contextCacheWrite: '  • כתיבה למטמון:    {{tokens}}',
      contextCost: 'עלות מצטברת:        ${{cost}}',
      contextModel: 'מודל פעיל:           {{model}}',
      contextMode: 'מצב:                 {{value}}',
      contextModeStreaming: 'בזרימה',
      contextModeIdle: 'סרק',
      contextModeSession: 'סשן {{id}}',
      contextPerm: 'מצב הרשאות:          {{mode}}',
      contextEffort: 'מאמץ:                {{effort}}',
      contextAgent: 'סוכן פעיל:           {{name}}',
      contextAgentPinned: ' (נעוץ)',
      contextDuration: 'זמן בזרם הנוכחי:     {{label}}',
      contextDurationSeconds: '{{n}} שניות',
      contextDurationMinutes: '{{n}} דקות',
      mcpEmpty: '/mcp: אין שרתי MCP מוגדרים בשום מקור.\n\nמקורות שנבדקו:\n  • {{mcpJsonPath}}\n  • {{settingsPath}} → enabledMcpjsonServers / allowedMcpServers / pluginConfigs\n\nכדי להוסיף שרת ל-workspace, צור .mcp.json בתיקייה עם:\n{ "mcpServers": { "my-server": { "command": "...", "args": [] } } }',
      mcpEmptyNoWorkspace: '(אין workspace) /.mcp.json',
      mcpHeader: '/mcp: {{count}} שרתים בכל המקורות:',
      mcpFooter: 'הפעל /config כדי לערוך הגדרות, או ערוך .mcp.json ידנית עבור הגדרות workspace.',
      mcpSectionWorkspace: '📁 Workspace .mcp.json:',
      mcpSectionEnabled: '✓ אושרו למשתמש (enabledMcpjsonServers):',
      mcpSectionDisabled: '✗ נדחו (disabledMcpjsonServers):',
      mcpSectionEnterprise: '🏢 Enterprise (allowedMcpServers):',
      mcpSectionPlugin: '🧩 פר-פלאגין (pluginConfigs):',
      resumeEmpty: '/resume: עדיין אין שיחות סגורות בארכיון.\n\nשיחות נארכבות אוטומטית כשסוגרים טאב שיש לו היסטוריה של claude.\nסגור את הטאב הנוכחי אחרי שהשיחה התקדמה, ואז /resume יראה אותה כאן.',
      resumeReplayed: '↻ שיחה משוחזרת. ההודעה הבאה תמשיך מהנקודה הזו (--resume {{shortId}}).',
      resumeClaudeNative: '↻ ממשיכים סשן של claude ({{shortId}}).\n\nGlyph לא ראה את ההודעות הקודמות, אז הן לא יוצגו כאן.\nאבל claude זוכר את ההקשר - שלח הודעה ותראה שהיא בונה על מה שכבר נאמר.',
      forkReplayed: '✦ נפתחה שיחה חדשה מתוך {{shortId}}. הסיכום נשלח כהודעה הראשונה; שלח את ההודעה הבאה שלך כדי להמשיך בסשן הנקי.',
      branchReplayed: '↪ נוצר ענף מתוך {{shortId}}. ההודעה הבאה תייצר session ID חדש; הסשן המקורי נשאר כפי שהיה.',
      agentCreated: '✓ סוכן חדש נוצר: {{path}}\n\nclaude טוען סוכנים בתחילת השיחה. כדי שהסוכן החדש יופיע בפלטה, התחל שיחה חדשה (טאב חדש) או הרץ /clear בטאב הנוכחי.',
    },
    sidebar: {
      title: 'היסטוריה',
      closeTitle: 'סגור',
      closeAria: 'סגור היסטוריה',
      ariaLabel: 'היסטוריית שיחות',
      resizeTitle: 'גרור לשינוי רוחב, לחיצה כפולה לאיפוס',
      resizeAria: 'ידית גרירה לשינוי רוחב הסרגל',
      search: 'חיפוש שיחה…  (Ctrl+K)',
      pinned: '📌 מוצמדות',
      recentlyOpened: 'פתוחות לאחרונה',
      fromSystem: 'מהמערכת',
      fromSystemAllProjects: '(כל הפרויקטים)',
      scopeShowAll: 'הצג שיחות מכל הפרויקטים תחת ~/.claude/projects/',
      scopeShowCurrent: 'הצג רק שיחות מהפרויקט הנוכחי',
      scopeAll: 'כל הפרויקטים',
      scopeCurrent: 'רק הפרויקט הנוכחי',
      loading: 'טוען…',
      loadError: 'שגיאה בטעינת שיחות של claude:',
      emptyQuery: 'אין תוצאות עבור "{{query}}".',
      empty1: 'השיחות הסגורות שלך יופיעו כאן.',
      empty2: 'שיחות נארכבות אוטומטית כשסוגרים טאב שיש לו היסטוריה. שיחות של claude שטרם נפתחו ב‑Glyph יופיעו תחת "מהמערכת".',
      buckets: {
        today: 'היום',
        yesterday: 'אתמול',
        thisWeek: 'השבוע',
        older: 'ישן יותר',
      },
      openItemAria: 'פתח את "{{title}}"',
      unreadAria: 'לא נקראה',
    },
    // _plans/2026-05-26-todos.md PR3. סקציית משימות בסרגל הצדדי.
    // מוסתרת כשלסשן הפעיל אין משימות. סמל הסטטוס מתחלף בלחיצה
    // (pending → in_progress → completed → pending); סטטוס failed
    // מוגדר רק על-ידי המודל.
    tasks: {
      title: 'משימות',
      emptyHint:
        'אין משימות עדיין. הוסף אחת למטה, או בקש מ-Claude לתכנן משהו רב-שלבי.',
      addPlaceholder: 'הוסף משימה',
      addSave: 'הוסף',
      deleteTitle: 'מחק משימה',
      deleteAria: 'מחק משימה',
      toggleStatusTitle: 'לחץ לקידום הסטטוס',
      toggleStatusAria: 'החלף סטטוס (הסטטוס הנוכחי {{status}})',
      clearAll: 'נקה',
      clearAllTitle: 'נקה את כל המשימות',
      clearAllAria: 'נקה את כל המשימות',
    },
  },

  chat: {
    // Used by fromPersisted as a default tab title when an older session
    // file is missing the title field. New sessions get tabs.defaultTitle.
    defaultTitleFallback: 'שיחה',
    empty: {
      title: 'שלום! זוהי שיחה חדשה.',
      body: 'כתוב הודעה, הדבק תמונה, או צרף קובץ עם 📎. אפשר גם ללחוץ על קובץ בסרגל הצד כדי להוסיף אותו להודעה.',
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. מוצג בגוף המסך הריק
    // כש‑Glyph מזהה origin של GitHub בתיקיית העבודה של הטאב ועדיין אין
    // הצמדה.
    autoBindPill: {
      message:
        'התיקייה הזו היא עותק של מאגר GitHub "{{repo}}". להצמיד אותו לטאב?',
      pin: 'הצמד',
      notNow: 'לא עכשיו',
      dontAsk: 'אל תשאל יותר על התיקייה הזו',
      // הצגות נוספות לפי מצב הכפתור: בזמן validate_binding ובכישלון.
      // "נסה שוב" תופס את מקום "הצמד" אחרי שגיאה כדי שהפעולה הראשית
      // תישאר ברורה. הודעת השגיאה עצמה מגיעה מ‑Rust ומוצגת מילולית.
      pinning: 'מצמיד…',
      retry: 'נסה שוב',
      // פעולות התאוששות מוצגות רק אחרי כישלון. "החלף חשבון" פותח את
      // הבוחר הידני שמאפשר לבחור חשבון אחר; "התחבר ל‑GitHub" פותח
      // זרימת device‑code שמובילה לדפדפן עם קוד חד‑פעמי.
      switchAccount: 'החלף חשבון…',
      signIn: 'התחבר ל‑GitHub…',
    },
    workspaceBand: {
      empty: 'בחר סביבת עבודה…',
      tooltip: '{{path}}\nלחץ כדי לשנות סביבת עבודה',
      emptyTooltip: 'לחץ כדי לבחור תיקיית עבודה',
    },
    composer: {
      placeholderSubmitOnEnter:
        'כתוב הודעה, הדבק תמונה, או צרף קובץ. Enter לשליחה, Shift+Enter לשורה חדשה.',
      placeholderShiftEnterToSend:
        'כתוב הודעה, הדבק תמונה, או צרף קובץ. Shift+Enter לשליחה, Enter לשורה חדשה.',
      placeholderStreaming: 'Claude עונה. אפשר להמשיך לכתוב - ההודעות נכנסות לתור.',
      responding: 'Claude מגיב…',
      send: 'שלח',
      sendToQueue: 'שלח לתור (Enter)',
      queue: 'תור',
      stop: 'עצור את התשובה',
      stopTitle: 'עצור את התשובה הנוכחית',
      replace: 'החלף',
      replaceTitle: 'עצור את התשובה הנוכחית ושלח הודעה זו במקום (Ctrl+Enter)',
      attachFile: 'הוסף קובץ',
      voiceStop: 'עצור הקלטה',
      voiceStart: 'דבר ל-Claude ({{language}}) · קליק ימני להחלפת שפה',
      voiceLangHebrew: 'עברית',
      voiceLangEnglish: 'אנגלית',
      voiceStartAuto: 'התחל הקלטת קול (עברית + אנגלית, זיהוי אוטומטי)',
      jumpToLatest: 'קפוץ להודעה האחרונה',
      showNewMessages: '↓ הצג הודעות חדשות',
      resizeHandle: 'גרור כדי לשנות את גובה תיבת הכתיבה',
    },
    codeCopy: {
      copy: 'העתק',
      copied: 'הועתק',
      failed: 'ההעתקה נכשלה',
    },
    quote: {
      button: 'צטט',
      cardHeader: 'מגיב ל-Claude',
      dismiss: 'בטל ציטוט',
      contextMenu: 'הגב עם ציטוט',
      // מופיע על כרטיס הציטוט כשבועת המקור הוסתרה דרך
      // _plans/2026-05-24-hide-bubbles.md. הציטוט עצמו תקין (נלכד
      // ברגע הציטוט) — רק שאי-אפשר לאתר אותו בתמלול.
      sourceHidden: 'המקור הוסתר',
    },
    // הסתרת בועות (_plans/2026-05-24-hide-bubbles.md). הסתרה קוסמטית
    // בלבד — Claude עדיין רואה את ההודעה בעת --resume.
    hide: {
      hideMessage: 'הסתר הודעה',
      hideExchange: 'הסתר התכתבות',
      toastHidden: 'ההודעה הוסתרה',
      toastHiddenExchange: 'ההתכתבות הוסתרה',
      toastHiddenMany: '{{count}} פריטים הוסתרו',
      toastUndo: 'בטל',
      // Gap pill rendered in the scrollback where consecutive bubbles
      // are hidden. Click "הצג" expands the run back into visible
      // bubbles. Hebrew plural follows i18next _one/_other.
      gapPill_one: 'פריט אחד מוסתר — הצג',
      gapPill_other: '{{count}} פריטים מוסתרים — הצג',
      // Optional confirm modal (chat.hide.confirmFirst). Body is the
      // honest cosmetic-only disclosure (rule 12, rule 13).
      confirmTitle: 'להסתיר מההצגה?',
      hideFootnote:
        'מוסתר רק מהמראה שלך. Claude עדיין רואה את ההודעה בעת המשך שיחה.',
    },
    queue: {
      one: 'הודעה אחת בתור - תישלח כשהתשובה הנוכחית תסתיים',
      many: '{{count}} הודעות בתור',
      autoSend: 'שולח אוטומטית עוד רגע - דבר שוב כדי לעצור',
      autoSendCountdown: 'שולח אוטומטית בעוד {{seconds}}ש - דבר שוב כדי לעצור',
      // _plans/2026-05-27-queue-inspector.md. Aria label לכפתור הצ׳יפ
      // שפותח את הפאנל לבדיקה / עריכה / מחיקה / סידור-מחדש של הודעות בתור.
      inspectorButtonLabel: 'פתח רשימת תור הודעות',
      inspector: {
        title: 'הודעות בתור',
        empty: 'אין הודעות בתור',
        added: 'נוסף {{relative}}',
        edited: 'נערך {{relative}}',
        justNow: 'ממש עכשיו',
        lessThanMinute: 'לפני פחות מדקה',
        minuteAgo: 'לפני דקה',
        minutesAgo: 'לפני {{count}} דקות',
        hourAgo: 'לפני שעה',
        hoursAgo: 'לפני {{count}} שעות',
        attachments_one: 'קובץ אחד מצורף',
        attachments_many: '{{count}} קבצים מצורפים',
        sendNow: 'שלח עכשיו',
        remove: 'הסר מהתור',
        edit: 'ערוך הודעה זו',
        editPlaceholder: 'ערוך את ההודעה',
        save: 'שמור',
        cancel: 'בטל',
        moveUp: 'הזז למעלה (קרוב יותר לתחילת התור)',
        moveDown: 'הזז למטה (רחוק יותר מתחילת התור)',
      },
    },
    toolbar: {
      model: 'מודל (Model)',
      mode: 'מצב (Mode)',
      effort: 'מאמץ (Effort)',
      accountNone: 'ללא חשבון',
      accountTitle: 'חשבון: {{label}} — לחץ להחלפה',
      accountTitleEmpty: 'בחר חשבון לחלון זה',
      manageAccounts: 'ניהול חשבונות…',
      windowAccountLabel: 'ברירת מחדל',
      windowAccountTitle:
        'חשבון ברירת המחדל של החלון. טאבים חדשים נפתחים תחתיו; השיחה הנוכחית שומרת על שלה (ראה "השיחה הזו"). כרגע: {{label}}. לחץ להחלפה.',
      sessionAccountLabel: 'השיחה הזו',
      sessionAccountTitle:
        'החשבון שמשלם על התשובות בשיחה הזו. כרגע: {{label}}. לחץ להחלפה, לחיצה ימנית לפיצול לטאב חדש.',
      effortTitle: 'כמה Claude יחשוב לפני שיענה',
      // Choice labels include the English term in parentheses because
      // these are technical terms (Model / Effort / Permission modes)
      // that Hebrew-speaking developers usually know by their English
      // names too.
      modelDefault: 'ברירת מחדל (Default)',
      effortDefault: 'ברירת מחדל (Default)',
      effortLow: 'נמוך (Low)',
      effortMedium: 'בינוני (Medium)',
      effortHigh: 'גבוה (High)',
      effortXHigh: 'גבוה במיוחד (Extra high)',
      effortMax: 'מקסימלי (Max)',
      permAsk: 'שאל לפני עריכה (Ask before edits)',
      permAcceptEdits: 'עריכה אוטומטית (Edit automatically)',
      permPlan: 'מצב תכנון (Plan mode)',
      permAuto: 'מצב אוטומטי (Auto mode)',
      permBypass: 'עקיפת אישורים (Bypass permissions)',
      permAskDesc: 'אישור לכל פעולה (חוסם כלים ב--print)',
      permAcceptEditsDesc: 'עריכות וכלי קריאה אוטומטית',
      permPlanDesc: 'תכנון בלבד, ללא ביצוע',
      permAutoDesc: 'Claude בוחר את ההרשאות המתאימות לכל משימה',
      permBypassDesc: 'ביצוע כל הפעולות ללא אישור',
      clearAgent: 'נקה סוכן',
      usageTitle: 'שימוש בשיחה עד כה (טוקנים · עלות)',
    },
    pill: {
      account: 'חשבון',
      unknown: 'לא ידוע',
      title: 'השיחה הזו רצה תחת {{label}}. לחץ להחלפה או לחיצה ימנית כדי לפצל לטאב חדש.',
      titleNone: 'אין חשבון משויך — לחץ כדי לבחור.',
      switchHeader: 'החלף חשבון לשיחה הזו',
      newTabHeader: 'פתח טאב חדש עם חשבון…',
      switchTo: 'החלף ל-{{label}}',
      newTabWith: 'פתח טאב חדש עם {{label}}',
    },
    // UserBubble: queued-message indicator + actions.
    bubble: {
      queued: 'ממתין בתור',
      sendNow: 'שלח עכשיו',
      sendNowTitle: 'עצור את התשובה הנוכחית ושלח הודעה זו עכשיו',
      removeFromQueue: 'הסר מהתור',
      attachmentRemoveAria: 'הסר קובץ מצורף',
      attachmentOpenAria: 'פתח תצוגה מקדימה של הקובץ המצורף',
    },
    // _plans/2026-05-26-bubble-timestamps.md. תוויות מפריד יום בין
    // בועות. עיצוב השעה עצמו נשען על Intl.DateTimeFormat לפי הלוקאל
    // של הדפדפן — אין כאן מחרוזות זמן.
    timestamps: {
      today: 'היום',
      yesterday: 'אתמול',
    },
    // _plans/2026-05-26-attachment-preview.md. מודאל שנפתח בלחיצה על
    // תמונה/וידאו מצורפים. סוגי קבצים אחרים נפתחים ישירות באפליקציית
    // ברירת המחדל של מערכת ההפעלה.
    attachmentLightbox: {
      dialogLabel: 'תצוגה מקדימה של קובץ מצורף',
      closeAria: 'סגור תצוגה מקדימה',
      closeTitle: 'סגור (Esc)',
      prev: 'הקובץ הקודם (→)',
      next: 'הקובץ הבא (←)',
      openExternal: 'פתח באפליקציית ברירת המחדל',
      previewFailed: 'לא ניתן להציג תצוגה מקדימה של הקובץ הזה.',
    },
    // _plans/2026-05-27-md-reader-overlay.md. קורא קבצי Markdown / טקסט
    // בתוך האפליקציה, נפתח בלחיצה על אזכור קובץ בצ׳אט.
    mdReader: {
      dialogLabel: 'קורא קבצים',
      openExternal: 'פתח באפליקציית ברירת המחדל',
      revealInFolder: 'הצג בתיקייה',
      close: 'סגור (Esc)',
      loading: 'טוען…',
      errNotFoundTitle: 'לא ניתן לפתוח את הקובץ',
      errNotFoundBody: 'הקובץ לא נמצא בנתיב שזוהה.',
      errNotFileTitle: 'זה לא קובץ',
      errNotFileBody: 'הנתיב מצביע על תיקייה, לא על קובץ.',
      errTooLargeTitle: 'הקובץ גדול מדי לתצוגה מקדימה',
      errTooLargeBody:
        'הקובץ בגודל {{sizeMB}} מ״ב, מעל למגבלת התצוגה ({{limitMB}} מ״ב). פתח אותו באפליקציית ברירת המחדל במקום.',
      errReadTitle: 'לא ניתן להציג את הקובץ',
      errNoCwdTitle: 'אין מרחב עבודה לפענוח הנתיב',
      errNoCwdBody:
        'זהו נתיב יחסי אך אין מרחב עבודה פעיל. פתח פרויקט תחילה ונסה שוב.',
      errBadPathTitle: 'נתיב לא תקין',
    },
    // ThinkingBubble: extended-thinking summary + redacted variant.
    thinking: {
      label: 'חשיבה',
      labelRedacted: 'חשיבה (מקוצרת)',
      redactedPreview: '(תוכן החשיבה אינו חשוף במצב זה)',
      matchesTitle: '{{count}} תוצאות חיפוש בתוך החשיבה',
      redactedPlain: 'Claude ביצע חשיבה מורחבת לפני שענה על שאלה זו, אך Glyph מריץ את Claude במצב סקריפט שבו תוכן החשיבה אינו נחשף. רק חתימה מוצפנת מגיעה ל-Glyph, ולכן לא ניתן להציג כאן את החשיבה עצמה.',
      redactedWhyToggle: 'הסבר טכני',
      redactedBody1Prefix: 'ה-CLI של Claude מוחק את בלוק תוכן החשיבה בעת הרצה עם',
      redactedBody1Suffix: '. גם --include-partial-messages לא חושף את התוכן (אומת אמפירית). המחיקה נאכפת בצד ה-CLI, לא ב-Glyph.',
      redactedBody2: 'חשיבה גלויה זמינה רק במצב טרמינל אינטראקטיבי, ש-Glyph במכוון לא משתמש בו עבור צ׳אט. בקשת פיצ׳ר לחשיפת תוכן החשיבה ב-stream-json נפתחה מול Anthropic.',
    },
    // ToolBubble: hidden match indicator on tool input/output search hits.
    tool: {
      hiddenMatchesTitle: '{{count}} תוצאות חיפוש בקלט/פלט של הכלי',
    },
    // DiffBubble: header + empty + truncation states.
    diff: {
      noChanges: 'אין שינויים',
      copyAll: 'העתק',
      copyAllTitle: 'העתק את כל הפלט',
      truncatedNote: '… ({{count}} שורות נוספות חתוכות - לחץ "העתק" לפלט המלא)',
      emptyClean: 'אין שינויים לא מקומיים בעץ העבודה.',
      emptyFailed: 'הפקודה נכשלה - בדוק את שורת הסטטוס.',
    },
    // ShellBubble: `!`-prefixed shell exec output card.
    shell: {
      sentToClaude: '✓ נשלח לקלוד',
      sentToClaudeTitle: 'נשלח לקלוד בשעה {{time}}',
      sendToClaude: 'שלח לקלוד',
      copyAll: 'העתק',
      copyAllTitle: 'העתק את כל הפלט',
      truncatedNote: '… ({{count}} שורות נוספות חתוכות - לחץ "העתק" לפלט המלא)',
      backendTruncated: '⚠ הפלט המקורי קוצץ ב-backend ל-256 KiB כדי להגן על הזיכרון. הצגנו את הסוף.',
      emptyClean: 'הפקודה רצה בהצלחה ולא הדפיסה דבר.',
      emptyExit: 'הפקודה הסתיימה עם exit {{code}} ללא פלט.',
    },
    // ShellQueueChip: pending `!`-output queue that will ride along with
    // the next claude prompt.
    shellQueue: {
      hideList: 'הסתר רשימה',
      showList: 'הצג את הפלטים שיישלחו',
      countSuffix: 'פלטי shell יישלחו עם ההודעה הבאה',
      clearAll: 'ניקוי הכול',
      dropTitle: 'הסר פלט זה מההודעה הבאה',
      dropAria: 'הסר את הפלט הזה מההודעה הבאה',
    },
    // Composer: jump-to-bottom button shown over the transcript.
    transcript: {
      jumpToBottomTitle: 'קפוץ לסוף השיחה',
      jumpToBottomAria: 'קפוץ להודעה האחרונה',
      newMessagesPill: '↓ הצג הודעות חדשות',
    },
    // In-chat thinking bubble shown while Claude is generating a response
    // but hasn't emitted visible text/tool output yet (e.g. right after the
    // user sends, or right after they submit an AskUserQuestion). Separate
    // namespace from `thinking` above, which labels the redacted reasoning
    // bubble.
    thinkingStatus: {
      label: 'Claude חושב…',
      // ש׳ in Hebrew abbreviates שעות (hours), not שניות (seconds). The
      // standard abbreviation for seconds is שנ׳. The counter ticks in
      // single digits up to a few minutes, so compactness matters.
      elapsed: '{{seconds}}שנ׳',
    },
    // _plans/2026-05-28-live-activity-indicator.md. תוויות קצרות כדי
    // שהפיל יישאר בשורה אחת גם בפנלים צרים. ה־snippet שמופיע לצידן
    // נושא את התוכן עצמו.
    liveActivity: {
      kindLabel: {
        thinking: 'חושב',
        tool: 'מריץ',
        text: 'כותב',
        waiting: 'ממתין',
        processing: 'מעבד',
      },
      jumpHint: 'קפוץ לשלב הפעיל',
    },
    // _plans/2026-05-29-sticky-prompt-header.md. כותרת צמודה בראש
    // הצ׳אט שמציגה את ההודעה שעליה Claude עונה כרגע. מתחלפת כשגוללים
    // בין תורים.
    stickyPromptHeader: {
      ariaLabel: 'כעת עונה על',
      jumpHint: 'קפוץ להודעה זו',
      attachmentsMore: '+{{count}} נוספים',
    },
    // History search modal.
    historySearch: {
      header: 'חיפוש בהיסטוריה',
      hint: '↑↓ נווט · Enter בחר · Esc סגור',
      placeholder: 'הקלד טקסט לסינון…',
      emptyHistory: 'אין היסטוריה עדיין - שלח כמה הודעות וחזור.',
      emptyMatch: 'אין התאמות לחיפוש.',
    },
    // @-mention file picker hint footer.
    atPalette: {
      noWorkspace: 'אין קבצים באינדקס - בחר תיקיית עבודה כדי לאפשר חיפוש @.',
      noMatch: 'אין התאמה.',
      truncatedNote: '⚠ האינדקס קוצץ ל-{{shown}} מתוך ~{{total}} קבצים. צמצם את החיפוש לתוצאות מדויקות יותר.',
    },
    // OS file dialog titles used by the composer + add-dir flow.
    dialogs: {
      pickAttachment: 'בחר קובץ להוספה',
      pickWorkspace: 'בחר תיקיית עבודה',
      pickAddDir: 'בחר תיקייה להוסיף לקלוד',
    },
    // Confirmation prompt shown before sending a skill while a session
    // agent with restricted tools is active.
    agentSkillWarning: 'הסוכן הפעיל ({{agent}}) משתמש במודל / כלים מצומצמים. המיומנות "{{command}}" עלולה לא לעבוד כמצופה.\n\nלחץ "ביטול" כדי להוריד את הסוכן ולנסות שוב, או "אישור" כדי לשלוח בכל זאת.',
    // Used by fireSend when the user sent attachments without text.
    promptAttachmentsHeader: 'קבצים מצורפים:',
    // Notification body when streaming finishes while Glyph is unfocused.
    notifReply: 'התשובה הגיעה.',
    notifReplyWithCost: 'התשובה הגיעה. עלות מצטברת: ${{cost}}',
    // _plans/2026-05-22-claude-coverage-full-handling.md §2.1.
    // כרטיס אימות גנרי לשרתי MCP של Anthropic (Gmail, יומן, Drive).
    mcpAuthCard: {
      connecting: 'מתחבר אל {{service}}…',
      completing: 'משלים התחברות אל {{service}}…',
      connected: 'מחובר אל {{service}}',
      error: 'לא ניתן להתחבר אל {{service}}',
    },
    // _plans/2026-05-22 §2.2: רצועת צ׳יפים מעל ה-Composer עם
    // כל שרתי ה-MCP שדווחו ב-system/init.
    mcpServerChips: {
      connected: 'מחובר',
    },
    // _plans/2026-05-22 §2.3: באנר מעל ה-Composer כאשר claude
    // פולט rate_limit_event. שני חלונות + נפילה גנרית.
    rateLimitBanner: {
      window: {
        five_hour: 'חלון 5 שעות',
        seven_day: 'חלון שבועי',
        unknown: 'מגבלת שימוש',
      },
      message: '{{window}}{{usage}} — מתאפס בעוד {{countdown}}',
    },
    // _plans/2026-05-25-lint-autosetup.md: באנר מעל ה-Composer
    // כשהפרויקט הפעיל הוא פרויקט JS/TS בלי ESLint מותקן. כיבוי הביקורת
    // לאחר עריכת קוד הוא ההשפעה הישירה — בלי הבאנר היה צריך להתקין ESLint ידנית.
    lintSetupBanner: {
      title: 'ESLint לא מותקן בפרויקט הזה',
      body: 'בלי ESLint, ביקורת קוד אוטומטית בסוף עריכה נדחית בשקט. רוצה להתקין?',
      bodyWithSuggested:
        'בלי ESLint, ביקורת קוד אוטומטית בסוף עריכה נדחית בשקט. המלצה: {{preset}} עם {{manager}}.',
      setupButton: 'הגדר עכשיו',
      dismissProjectButton: 'לא בפרויקט הזה',
      dismissSessionAria: 'הסתר עד להפעלה הבאה',
      // Expand state — confirm panel.
      confirmHeading: 'מה ש-Glyph יריץ',
      presetLabel: 'תצורה',
      managerLabel: 'מנהל חבילות',
      commandLabel: 'פקודה',
      packagesLabel: 'חבילות',
      configPreviewLabel: 'תוכן eslint.config.js',
      addLintScriptLabel: 'הוסף גם "lint": "eslint ." ל-package.json',
      runButton: 'הרץ עכשיו',
      backButton: 'חזור',
      conflictWarning:
        'package.json מצמיד את מנהל החבילות ל-{{pinned}} אבל ה-lockfile מצביע על {{detected}}. בחירה שגויה תיצור lockfile שני. וודא ידנית לפני שתמשיך.',
      // Running state.
      runningLabel: 'מתקין… {{packages}}',
      // Result states.
      successTitle: 'ESLint הותקן',
      successBody: 'העריכה הבאה תיבדק. הוספנו גם npm run lint.',
      successBodyNoScript: 'העריכה הבאה תיבדק.',
      failureTitle: 'ההתקנה נכשלה',
      failureBodyNoCode: 'הקוד הקצה לא הסתיים תקין.',
      failureShowOutput: 'הצג פלט מלא',
      failureHideOutput: 'הסתר פלט',
      retryButton: 'נסה שוב',
      // Generic.
      dismissAria: 'סגור',
    },
  },

  settings: {
    title: 'הגדרות',
    closeAria: 'סגור הגדרות',
    closeTitle: 'סגירה (Esc)',
    categoriesAria: 'קטגוריות הגדרות',
    searchPlaceholder: 'חיפוש בהגדרות...',
    searchAria: 'חיפוש בהגדרות',
    categories: {
      appearance: { label: 'מראה', hint: 'צבעי דגש, ערכת נושא, ניגודיות' },
      typography: { label: 'טיפוגרפיה', hint: 'פונטים, גודל טקסט, ריווח שורה' },
      layout: { label: 'פריסה וצפיפות', hint: 'מרווחים בין הודעות, גובה תיבת הכתיבה' },
      composer: { label: 'תיבת כתיבה', hint: 'Enter לשליחה או לשורה חדשה' },
      // _plans/2026-05-24-hide-bubbles.md Phase 7: קטגוריה חדשה לתנהגות תמלול ההודעות.
      chat: { label: 'תמלול הצ׳אט', hint: 'הסתרת הודעות, ביטול, גימוד מסך' },
      defaults: { label: 'ברירות מחדל לסשנים חדשים', hint: 'מודל, מצב הרשאות, רמת חשיבה' },
      codeViewer: { label: 'צפייה בקוד', hint: 'ערכת נושא, מספרי שורות, ריווח טאב' },
      window: { label: 'חלון', hint: 'תמיד מעל, התנהגות בעת הפעלה' },
      keybindings: { label: 'מקשי קיצור', hint: 'תצוגה בלבד של קיצורי המקשים' },
      diagnostics: { label: 'אבחון', hint: 'מיקום הקובץ, איפוס, גרסת סכמה' },
      privacy: { label: 'פרטיות ועדכונים', hint: 'עדכונים אוטומטיים, דיווחי קריסה, שימוש אנונימי' },
      // _plans/2026-05-25-claude-code-config-ui.md — קטגוריה חדשה
      // לעריכת הקובץ settings.json שכל סשן ב-Glyph באמת קורא.
      claudeConfig: { label: 'תצורת Claude Code', hint: 'הרשאות, apiKeyHelper, Hooks לפי חשבון' },
      claudeCoverage: { label: 'כיסוי Claude', hint: 'תכונות ניסיוניות של פענוח אירועי stream-json' },
      // _plans/2026-05-25-lint-autosetup.md — קטגוריה חדשה לכלי ביקורת קוד.
      codeReview: { label: 'כלי ביקורת קוד', hint: 'זיהוי אוטומטי של ESLint חסר והצעת התקנה' },
      accounts: { label: 'חשבונות', hint: 'ניהול כמה חשבונות Claude בו-זמנית' },
      github: { label: 'GitHub', hint: 'התחברות, היקפי הרשאות, ושיוך חשבון לסשנים' },
      developer: { label: 'כלי מפתח', hint: 'ממשקי אבחון. כבויים כברירת מחדל.' },
    },
    language: {
      title: 'שפה',
      hint: 'שפת ממשק Glyph. תוכן השיחה ממשיך להתאים לכיוון הכתיבה של המשתמש.',
      system: 'אוטומטי (לפי מערכת ההפעלה)',
      systemHint: 'נבחר אוטומטית מתוך הגדרות מערכת ההפעלה.',
      he: 'עברית',
      en: 'English (אנגלית)',
    },
    appearance: {
      title: 'מראה',
      subtitle: 'התאמת הצבעים, ערכת הנושא והניגודיות של Glyph.',
      accentColor: 'צבע דגש',
      accentColorHint: 'צבע ההדגשה של הטאב הפעיל ושל פעולות מרכזיות. השינוי נשמר אוטומטית.',
      resetToDefault: 'החזר לברירת המחדל',
      reset: 'איפוס',
      accentSwatchAria: 'צבע דגש {{color}}',
      colorPickerAria: 'בחירת צבע דגש',
      livePreviewTitle: 'התצוגה החיה של --glyph-accent',
      soon: 'בקרוב: ערכת נושא, פונטים ומידות, מצבי ניגודיות, ערכות מוכנות (כולל מצב קריאת עברית).',
    },
    diagnostics: {
      title: 'אבחון',
      subtitle: 'מידע על קובץ ההגדרות, גרסת הסכמה ופעולות שחזור.',
      schemaVersion: 'גרסת סכמה',
      settingsFile: 'קובץ הגדרות',
      resetAll: 'איפוס כל ההגדרות',
      resetAllBody:
        'הקובץ הנוכחי יישמר כגיבוי מתוארך (glyph-settings.reset-backup-…json) ו-Glyph יחזור לברירות המחדל לאחר הפעלה מחדש. השיחות והסשנים שלך אינם מושפעים.',
      resetConfirm: 'לחץ שוב לאישור',
      resetAction: 'אפס את כל ההגדרות',
      cancel: 'ביטול',
      rescueTitle: 'נעלת את עצמך?',
      rescueBody:
        'אם בחרת ערך לא קריא (למשל ניגודיות נמוכה מדי) שהופך את Glyph לבלתי שמיש, אפשר להפעיל את Glyph מטרמינל עם דגל ההצלה. הקובץ הנוכחי יישמר כגיבוי מתוארך ו-Glyph ייטען עם ברירות המחדל.',
      bugBundle: {
        title: 'חבילת דיווח באג',
        body: 'סיכום עמוד אחד של גרסת Glyph, מערכת ההפעלה וה-Claude CLI שלך — עם נתיבים מוחלטים, מפתחות API וטוקני Bearer מצונזרים. צור, סקור, ואז העתק או פתח GitHub issue ממולא מראש. שום דבר לא יוצא מהמחשב שלך עד שתלחץ על Submit ב-GitHub.',
        generate: 'צור חבילה',
        regenerate: 'צור מחדש',
        generating: 'יוצר…',
        copy: 'העתק ללוח',
        copied: '✓ הועתק',
        openIssueDraft: 'פתח issue draft ב-GitHub',
      },
    },
    privacySection: {
      title: 'פרטיות ועדכונים',
      subtitle:
        'Glyph שומר הכל מקומית כברירת מחדל. שום דבר מהפרומפטים, השיחות או הקבצים שלך לא יוצא מהמחשב הזה אלא אם תפעיל אפשרות כאן.',
      controlsHeading: 'בקרות',
      checkNow: {
        idle: 'בדוק עכשיו',
        busy: 'בודק…',
        error: 'לא ניתן לבדוק עדכונים: {{error}}',
      },
      updateBanner: {
        title: 'עדכון זמין · v{{version}}',
        current: 'כרגע מותקנת v{{current}}.',
        installNow: 'התקן עכשיו',
        installing: 'מתקין… Glyph יופעל מחדש.',
        disabledByPolicy:
          'התקנה אוטומטית מושבתת בהגדרות שלך — שנה את "כשעדכון זמין" בהמשך כדי להתקין.',
        applyError: 'לא ניתן להתקין את העדכון: {{error}}',
      },
      autoUpdateCheck: 'בדיקת עדכונים',
      autoUpdateCheckHint:
        'כאשר מופעל: Glyph שואל מניפסט פומבי האם יש בילד חתום חדש יותר. הבדיקה אנונימית — שום דבר על המחשב, החשבון או השימוש שלך לא נשלח. כבה כדי להישאר שקט לחלוטין.',
      autoUpdateApply: 'כשעדכון זמין',
      autoUpdateApplyHint:
        'איך Glyph מתנהג ברגע שעדכון נמצא. "שאל" היא ברירת המחדל הבטוחה ולא מתקין שום דבר בלי לחיצה שלך.',
      autoUpdateApplyOptions: {
        never: { label: 'אל תתקין לעולם', hint: 'עדכונים שנמצאו מוצגים באבחון אך לא מותקנים. בחר במצב זה במחשבים מנותקים.' },
        ask: { label: 'שאל קודם', hint: 'Glyph מציג הודעה קטנה עם הערות הגרסה; ההתקנה מתבצעת רק אחרי לחיצה על התקן.' },
        auto: { label: 'התקן ברקע', hint: 'Glyph מוריד ומחיל את העדכון החתום ברגע הסרק הבא. בחר במצב זה רק אם אתה סומך על הערוץ.' },
      },
      sendCrashReports: 'שלח דיווחי קריסה',
      sendCrashReportsHint:
        'אם Glyph קורס, שלח יומן קריסה מצונזר למפעיל (הודעת ה-panic, ה-backtrace, גרסת האפליקציה וה-CLI, מחרוזת מערכת ההפעלה). לעולם לא נשלחים פרומפטים, תמלילים, תוכן קבצים או מפתחות API. כבוי כברירת מחדל — השליטה אצלך.',
      sendAnonymousUsage: 'שלח שימוש אנונימי',
      sendAnonymousUsageHint:
        'שמור לאירועי שימוש אנונימיים בהסכמה שיגיעו בעתיד. כרגע אין טלמטריה — הפעלת המתג לא משפיעה על שום דבר נצפה היום. כשטלמטריית שימוש תושק, מתג זה ישלוט בה (נפרד מדיווחי הקריסה כדי שאפשר לבחור אחד מהם בלי השני). כבוי כברירת מחדל; שום דבר לא יוצא מהמחשב שלך בשני המצבים.',
      lastCrash: {
        title: 'קריסה אחרונה',
        loading: 'מחפש יומן קריסות…',
        loadError: 'לא ניתן לקרוא את תיקיית הקריסות: {{error}}',
        empty: 'לא נרשמו קריסות ✓',
        show: 'הצג פרטים',
        hide: 'הסתר פרטים',
        readError: 'לא ניתן לקרוא את קובץ הקריסה: {{error}}',
        olderCount: '+ {{count}} יומני קריסה ישנים על הדיסק',
        report: 'דווח על הקריסה',
        reporting: 'פותח…',
      },
      legacyGlobalHeading: 'שיחות טרמינל ישנות',
      legacyGlobalToggle: 'הצג שיחות שלפני Glyph בסרגל הצד',
      legacyGlobalToggleHint:
        'כבוי כברירת מחדל. כשמופעל, שיחות מהתיקייה ~/.claude/projects/ (אלו שפתחת בטרמינל לפני שעברת ל-Glyph) יופיעו בסרגל הימני וניתן יהיה להמשיך אותן בתוך האפליקציה. המשך של שיחה כזו מריץ את claude בלי לקבע את החשבון שבחרת — הוא קורא ישירות מ-~/.claude/.credentials.json, בדיוק כמו ה-claude שבטרמינל. זו ויתור מודע על בידוד החשבון; הפעל רק אם באמת חשובה לך גישה מתוך Glyph לשיחות הישנות.',
      legacyGlobalConsent: {
        title: 'להציג שיחות טרמינל שלפני Glyph?',
        body1:
          'Glyph מצא שיחות ב-~/.claude/projects/ שקודמות לבידוד החשבונות שלו. כדי להמשיך אותן בתוך האפליקציה, Glyph מריץ את claude בלי לקבע את החשבון שבחרת — תוך שימוש ב-~/.claude/.credentials.json, אותו אישור הזדהות שה-claude שבטרמינל משתמש בו.',
        body2:
          'יכול להיות שהאישור הזה לא מתאים לחשבון שבחרת בלשונית. השיחה תעבוד, אבל היא עוקפת את בידוד החשבון שמגן על כל שאר ההרצות של Glyph.',
        body3:
          'מומלץ רק אם באמת חשובה לך גישה מתוך Glyph להיסטוריה שלפני Glyph. תמיד אפשר לכבות שוב מאותו מקום.',
        cancel: 'ביטול',
        confirm: 'הצג שיחות ישנות',
      },
    },
    // _plans/2026-05-25-claude-code-config-ui.md — עריכת קובץ
    // settings.json הספציפי לחשבון. הקובץ הזה (accounts/<uuid>/settings.json)
    // הוא הקובץ ש-Glyph באמת מעביר ל-claude עם --settings בכל הפעלה
    // (lib.rs:5007); הגרסה הגלובלית ~/.claude/settings.json לא נקראת
    // כלל בתוך Glyph בגלל בידוד Phase 0.6.
    claudeConfigSection: {
      title: 'תצורת Claude Code',
      subtitle:
        'עריכת קובץ ההגדרות שגרסת ה-claude של Glyph באמת קוראת לחשבון הפעיל. שינויים כאן משפיעים על הסשנים של Glyph באותו חשבון בלבד; חשבונות אחרים לא מושפעים. תכונות גלובליות (Skills, Agents) יגיעו ב-PR נפרד.',
      tabsAria: 'תתי-קטגוריות של תצורת Claude Code',
      tabs: {
        permissions: 'הרשאות',
        apiKeyHelper: 'מפתח API',
      },
      accountsError: 'טעינת רשימת החשבונות נכשלה',
      noAccountsTitle: 'אין עדיין חשבון Claude מוגדר',
      noAccountsBody:
        'עבור לקטגוריית "חשבונות" כדי להוסיף חשבון Claude. הרשאות ו-apiKeyHelper נשמרים לקובץ settings.json הפרטי של כל חשבון, כך שצריך לפחות חשבון אחד.',
      accountLabel: 'חשבון:',
      accountScopeHint: 'שינויים כאן חלים רק על החשבון הזה.',
      revert: 'בטל שינויים',
      permissions: {
        errorTitle: 'טעינה או שמירה של ההרשאות נכשלה',
        fileWillBeCreated:
          'לא קיים עדיין קובץ settings.json לחשבון הזה. שמירה ראשונה תיצור אותו.',
        list: {
          allow: {
            label: 'מותר תמיד',
            hint: 'כללים שמאשרים את הכלי אוטומטית. לדוגמה: Bash(npm run lint), WebFetch, Read(~/.zshrc).',
          },
          deny: {
            label: 'אסור תמיד',
            hint: 'כללים שחוסמים את הכלי בלי לשאול. לדוגמה: Read(./.env), Bash(curl *).',
          },
          ask: {
            label: 'שאל לפני',
            hint: 'מאלץ אישור גם אם הכלי בדרך כלל מאושר.',
          },
        },
        emptyList: 'אין כללים. לחץ "+ הוסף כלל" כדי להתחיל.',
        rulePlaceholder: 'Bash(...), Read(...), WebFetch, mcp__server__tool',
        removeRuleAria: 'הסר כלל',
        addRule: '+ הוסף כלל',
        advancedTitle: 'מתקדם',
        defaultMode: 'מצב הרשאות ברירת מחדל:',
        defaultModeUnset: 'ללא (השתמש בברירת המחדל של claude)',
        disableBypass: 'נטרל את מצב "עקוף הרשאות"',
        disableBypassHint:
          'כש-מסומן, claude לא יקבל את הפלאג bypassPermissions גם אם הוא יבקש אותו. שכבת הגנה נוספת לסשנים שבהם אתה לא רוצה לאפשר עקיפה אוטומטית.',
        disableAuto: 'נטרל את מצב Auto',
        disableAutoHint:
          'כש-מסומן, claude לא ירוץ במצב auto לסשנים של החשבון הזה. שמור את ההחלטה במצב default/plan/acceptEdits.',
        additionalDirsTitle: 'תיקיות עבודה נוספות',
        additionalDirsHint:
          'תיקיות שיוחשבו כחלק ממרחב העבודה של claude בנוסף לתיקייה הפעילה. נתיבים מוחלטים בלבד.',
        dirPlaceholder: '/absolute/path/to/dir',
        addDir: '+ הוסף תיקייה',
      },
      apiKeyHelper: {
        title: 'apiKeyHelper',
        hint: 'נתיב לסקריפט שמדפיס מפתח API של Anthropic ל-stdout. claude מריץ אותו בכל פעם שצריך מפתח. אם לא מוגדר, claude נופל ל-ANTHROPIC_API_KEY של הסביבה.',
        placeholder: 'C:\\Users\\you\\.claude\\bin\\get-api-key.cmd',
        browse: 'בחר…',
        browseTitle: 'בחר סקריפט apiKeyHelper',
        emptyMeans: 'שדה ריק = השדה יוסר מ-settings.json וגרסת ה-claude שלך תחזור לברירת המחדל (משתנה הסביבה).',
        errorTitle: 'הפעולה נכשלה',
        runTitle: 'הרץ עכשיו (אבחון)',
        runHint:
          'מריץ את הסקריפט פעם אחת ומציג את הפלט. עוזר לוודא שהסקריפט עובד לפני שהסשן הבא יתחיל. הפלט מוסתר כברירת מחדל; לחץ והחזק כדי לחשוף.',
        runNow: 'הרץ עכשיו',
        running: 'רץ…',
        saveFirst: 'שמור את הנתיב לפני שמריצים.',
        exitCode: 'קוד יציאה',
        took: 'זמן',
        timedOut: '⚠ פג זמן',
        stdout: 'stdout',
        stdoutEmpty: '(ריק)',
        stderr: 'stderr',
        holdToReveal: 'לחץ והחזק כדי לחשוף',
        revealing: 'מוצג',
      },
    },
    // Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md —
    // experimental opt-in to the new stream-json dispatcher in
    // src-tauri/src/dispatch.rs. Phase 4 added drift detector keys + the
    // "מה חדש ב-Claude" subsection.
    claudeCoverageSection: {
      title: 'כיסוי Claude',
      subtitle:
        'Glyph מפענח את הפלט של claude --print stream-json אירוע-אירוע. הצינור הניסיוני החדש מטפל גם באירועים ש-Glyph לא הכיר עד עתה (rate_limit_event, פיצ׳רים חדשים של Claude) במקום לזרוק אותם בשקט. נדרשת הפעלה מחדש של Glyph כדי להחיל את השינוי.',
      controlsHeading: 'בקרות',
      useNewPipeline: 'הצינור החדש (ניסיוני)',
      useNewPipelineHint:
        'מפעיל את ה-L1 dispatcher: מסלל אירועי stream-json לפי מפתח מנורמל, פולט sdk:rate_limit_event ו-sdk:unknown_event לאירועים שהצינור הישן הפיל בשקט. כבוי כברירת מחדל. הפעל רק אם אתה מוכן לדווח על בעיות.',
      restartNote: 'נדרש להפעיל את Glyph מחדש כדי שהשינוי ייכנס לתוקף.',
      driftEnabled: 'זיהוי פיצ׳רים חדשים של Claude',
      driftEnabledHint:
        'בודק על כל הפעלה אם Claude הוסיף כלים, פקודות, סקילים, פלאגינים, שרתי MCP, סוכנים או אירועי stream-json חדשים. דורש שהצינור הניסיוני יהיה פעיל.',
      driftBanner: 'הצג פס עליון על פיצ׳רים חדשים',
      driftBannerHint:
        'מציג גלולה צבעונית בראש המסך עם שם הפיצ׳ר החדש האחרון. כיבוי משאיר את הרשימה למטה פעילה אבל מסתיר את הגלולה.',
      // _plans/2026-05-22-claude-coverage-full-handling.md §2.3.
      rateLimitBanner: 'הצג באנר על מגבלת שימוש',
      rateLimitBannerHint:
        'כש-claude מדווח על מגבלת שימוש, מציג באנר קבוע מעל ה-Composer עם הזמן שנותר עד שהחלון מתאפס. כיבוי מסתיר את הבאנר אבל האירוע עדיין נכתב ל-console.',
      whatsNewHeading: 'מה חדש ב-Claude',
      whatsNewEmpty:
        'אין פיצ׳רים חדשים שלא ראית. Glyph יציג כאן כל כלי, פקודה, סקיל, פלאגין, שרת MCP, סוכן או אירוע stream-json חדש בפעם הראשונה שנתקלים בו.',
      whatsNewDismissAll: 'סמן את כל החדשים כ"ראיתי"',
      whatsNewDismissed: 'סומן כראוי ({{count}})',
      gapStatusNew: 'חדש',
      gapStatusAcknowledged: 'ראיתי',
      gapStatusWontDo: 'לא רלוונטי',
      gapKindTool: 'כלי',
      gapKindSlashCommand: 'פקודה',
      gapKindSkill: 'סקיל',
      gapKindPlugin: 'פלאגין',
      gapKindMcpServer: 'שרת MCP',
      gapKindAgent: 'סוכן',
      gapKindCliVersion: 'גרסת CLI',
      gapKindStreamEventKey: 'אירוע stream-json',
      // Phase 5 + Phase 2 of _plans/2026-05-29-cli-version-handling.md:
      // floor + runtime probe replaces the old Match/Newer/Older trichotomy.
      versionHeading: 'גרסת Claude CLI',
      versionInstalled: 'מותקן',
      versionFloor: 'מינימום נתמך',
      versionTestedAgainst: 'Glyph אומת מול',
      versionStatusVerified: 'מאומת',
      versionStatusHealthy: 'תואם',
      versionStatusProbeFailed: 'זוהתה בעיית תאימות',
      versionStatusTooOld: 'מתחת לגרסה המינימלית הנתמכת',
      versionStatusUnknown: 'לא ניתן לזהות',
      versionUnknown: '(לא ידוע)',
      probeFailedDetail: 'פרטים',
      manualUpdateHint:
        'Claude CLI מעדכן את עצמו אוטומטית. כדי לכפות עדכון עכשיו, הפעל את הפקודה הבאה בטרמינל:',
      manualUpdateCopy: 'העתק',
      manualUpdateCopied: 'הועתק',
      runProbe: 'הפעל בדיקת תאימות',
      runProbeRunning: 'בודק…',
      reportProbeFailure: 'דווח',
      dismissProbeFailure: 'המשך בכל זאת',
      probeDismissedHint: 'נדחה עבור גרסה זו',
      versionMismatchWarn: 'אזהרה על בעיות תאימות של ה-CLI',
      versionMismatchWarnHint:
        'מציג הודעה בשיחה הראשונה אחרי הפעלה כש-Claude CLI מתחת לגרסה המינימלית הנתמכת, כשבדיקת התאימות זיהתה שינוי בחוזה האירועים, או כשלא ניתן לזהות את הגרסה. ההודעה מופיעה פעם אחת בלבד עד ההפעלה הבאה.',
      probeCompatEnabled: 'הפעל בדיקת תאימות בכל גרסת CLI חדשה',
      probeCompatEnabledHint:
        'מפעיל הפעלת `claude --print` קצרה בעת ההפעלה כאשר גרסת ה-CLI המותקנת שונה מהאחרונה שאומתה, ובודק שאירוע system/init עדיין נושא כל שדה ש-Glyph מסתמך עליו. עולה קריאת API קצרצרה אחת לכל שינוי גרסה (פחות מסנט). כיבוי מדלג על תת-התהליך אך בדיקת המינימום עדיין רצה.',
      // 2026-05-24: load global CLAUDE.md (~/.claude/CLAUDE.md + rules/*.md).
      loadUserMemory: 'טען CLAUDE.md גלובלי',
      loadUserMemoryHint:
        'קורא את ~/.claude/CLAUDE.md (וגם ייבוא @ וגם קבצי *.md בתוך ~/.claude/rules/) ומוסיף את הטקסט המאוחד לפרומפט המערכת של כל הפעלה של Claude. דלוק כברירת מחדל — תואם להתנהגות של ה-CLI בטרמינל. כבה אם תרצה ש-Glyph יתעלם מהכללים האישיים הגלובליים שלך. נדרשת הפעלה מחדש של Glyph.',
      // v0.2 #3: hook events toggle.
      includeHookEvents: 'הצג אירועי hooks של Claude',
      includeHookEventsHint:
        'מעביר את הדגל --include-hook-events ל-Claude כדי לפלוט אירועי hook (PostToolUse, PreCommit וכו׳) כשורות notice בשיחה. כבוי כברירת מחדל. נדרשת הפעלה מחדש של Glyph.',
      includePartialMessages: 'אירועי הודעות חלקיות (ניסיוני)',
      includePartialMessagesHint:
        'מעביר את הדגל --include-partial-messages ל-Claude כדי לפלוט עדכוני הודעות בזמן אמת. כרגע אירועי החלקים נופלים למסלול האירועים הלא-מזוהים. נוסיף תצוגה ייעודית ב-Phase 6a אחרי שנראה את המבנה האמיתי. נדרשת הפעלה מחדש של Glyph.',
      // Phase 6b: image vision input toggle.
      imageVisionEnabled: 'שלח תמונות כקלט ויזואלי (Claude 3+)',
      imageVisionEnabledHint:
        'מצורפי תמונות נשלחים ל-Claude כבלוקי תמונה מקודדים ב-base64, נותן למודל גישה ישירה לפיקסלים. כבוי = שיטה ישנה של @<path> ו-Read. כל תמונה עולה טוקנים. כבה אם עלות מטרידה אותך. דרישות: png/jpg/gif/webp, מקסימום 5MB וגם 8 תמונות לכל הודעה.',
      // Phase 6c: fixture capture toggle.
      fixtureCaptureEnabled: 'שמור פלט מלא של שיחות לדיסק (דיבאג)',
      fixtureCaptureEnabledHint:
        'כותב כל שורת stream-json של Claude לקובץ .jsonl תחת app-local-data/glyph/fixtures/. שימושי לאיסוף fixtures לבדיקות. הקבצים גדלים מהר (~1MB לדקה) ומכילים את כל מה ש-Claude רואה ופולט. כבוי כברירת מחדל. נקה את התיקייה תקופתית.',
      forkHeading: 'Fork: פתיחת שיחה חדשה עם סיכום',
      forkSubtitle:
        'שולט בכפתור Fork בחלון /resume. Fork מבקש מClaude לסכם שיחה קודמת, ואז פותח טאב חדש עם הסיכום כהודעה הראשונה. משתמש באותו מנוי Claude Code שהשיחות הרגילות שלך משתמשות בו. אין עלות צד-שלישי נוספת, אבל כל fork צורך טוקנים לסיכום מחשבון המקור.',
      forkSummaryModel: 'מודל לסיכום',
      forkSummaryModelHint:
        'המודל שמייצר את סיכום ההעברה. השאר ריק כדי להשתמש בברירת המחדל של חשבון המקור. בחר מודל מהיר (למשל claude-haiku) ל-fork מהיר יותר במחיר של איכות סיכום.',
      forkTimeoutSeconds: 'Timeout לסיכום (שניות)',
      forkTimeoutSecondsHint:
        'כמה זמן לחכות לסיכום לפני שמוותרים. ברירת מחדל 60. ה-backend מצמצם לטווח [5, 600]. הגדל לשיחות ארוכות במיוחד; הקטן כדי לזהות תקיעות מהר יותר.',
      forkPromptTemplateSummary: 'מתקדם: התאמה אישית של פרומפט הסיכום',
      forkPromptTemplateHint:
        'הפרומפט המדויק שנשלח ל-Claude של שיחת המקור בעת יצירת הסיכום. השאר ריק כדי להשתמש בברירת המחדל המובנית (מבנה 5 חלקים, עד 400 מילים, תזכורת לא לחשוף סודות). פרומפט גרוע מייצר סיכום גרוע — שנה בזהירות.',
      forkPromptTemplatePlaceholder:
        '(ריק = השתמש בפרומפט ברירת המחדל המובנה)',
      forkPromptTemplateReset: 'אפס לפרומפט ברירת המחדל',
      // v0.2 #4: manual changelog probe.
      changelogHeading: 'מה חדש ב-Claude (בדיקה ידנית)',
      changelogIntro:
        'בודק את code.claude.com/changelog ידנית. עשוי להישבר אם המבנה של הדף משתנה. זו בדיקה מאמץ-מיטבי, לא מקור אמת.',
      changelogCheck: 'בדוק עכשיו',
      changelogFetching: 'בודק…',
      changelogError: 'הבדיקה נכשלה: {{error}}',
      changelogEmpty: 'לא נמצאו כותרות. המבנה של הדף אולי השתנה.',
      changelogResultsHeading: 'כותרות שנמצאו ({{count}})',
    },
    // _plans/2026-05-25-lint-autosetup.md: בקרות לפיצ׳ר ה-auto-setup
    // של ESLint. ברירת מחדל: דלוק. רשימת פרויקטים מודחקים נטענת לפי
    // דרישה ומציגה את הפרויקטים שהמשתמש בחר לא להופיע בהם.
    codeReviewSection: {
      title: 'כלי ביקורת קוד',
      subtitle:
        'בלי ESLint, ביקורות קוד אוטומטיות לאחר עריכה נדחות בשקט. Glyph יכול לזהות פרויקט בלי ESLint ולהציע התקנה. ההתקנה רצה בפרויקט שלך עם מנהל החבילות שלך — Glyph לא מצרף ESLint משלו.',
      autoSetupEnabled: 'זהה ESLint חסר והצע התקנה',
      autoSetupEnabledHint:
        'כשנפתחת שיחה בפרויקט שאין בו eslint.config.* או .eslintrc*, וגם אין eslint ב-package.json — Glyph יציג באנר קטן עם כפתור הגדרה. ההתקנה היא פר-פרויקט; Glyph לא נוגע בקבצי המערכת.',
      previewConfig: 'הצג פקודה וקובץ הגדרות לפני התקנה',
      previewConfigHint:
        'מציג את הפקודה המדויקת ואת תוכן eslint.config.js בפאנל אישור לפני שמשהו רץ. כיבוי = זרימה שקטה יותר (רק הפקודה מוצגת, בלי תצוגה מקדימה של הקובץ).',
      suppressedHeading: 'פרויקטים שדחית',
      suppressedEmpty: 'עוד לא דחית הצעה לאף פרויקט.',
      suppressedRemoveButton: 'הצג שוב',
      suppressedRemoveTitle: 'הסר את הפרויקט מרשימת ההדחקה — הבאנר יחזור בשיחה הבאה כאן',
      diagnosticsHeading: 'אבחון',
      diagnosticsLastDetect: 'זיהוי אחרון',
      diagnosticsNever: 'לא היה עדיין',
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. שלושה מתגים
    // לבקרת חוויית ההצמדה של כל טאב למאגר GitHub. מוצג בראש קטגוריית
    // GitHub, מעל ניהול החשבונות.
    githubBehaviorSection: {
      title: 'שיוך טאב למאגר GitHub',
      subtitle:
        'Glyph זוכר לאיזה מאגר GitHub כל טאב מוצמד. Claude רואה את המאגר המוצמד בהוראת המערכת, כך שהמודל מפסיק לשאול באמצע השיחה; ה‑workbench מצמצם את התחום אליו; ושבב קטן בטאב מציג אותו. אפשר לבטל בנפרד את הזיהוי האוטומטי, את ההוראה למודל ואת השבב.',
      autoBindFromCwd: 'הצע מאגר כשהטאב פותח תיקיית עבודה של מאגר GitHub',
      autoBindFromCwdHint:
        'כשתיקיית העבודה של הטאב היא עותק של מאגר GitHub, Glyph מציע פסיק להצמדה בלחיצה אחת. בכל מקרה אפשר תמיד להצמיד ידנית מתפריט הקליק הימני. כבוי = ללא הצעות אוטומטיות; הצמדה ידנית בלבד.',
      injectRepoInSystemPrompt: 'הוסף ל‑Claude את שם המאגר המוצמד',
      injectRepoInSystemPromptHint:
        'מוסיף שורה אחת להוראת המערכת ובה שם המאגר המוצמד, כדי שהמודל ישתמש בו בלי לשאול. כבוי = המודל יצטרך לשאול, כמו לפני שתכונת ההצמדה הוצגה.',
      showPinnedChipInTab: 'הצג שבב מאגר בטאבים מוצמדים',
      showPinnedChipInTabHint:
        'מציג שבב קטן עם owner/repo אחרי כותרת הטאב כשמוגדרת הצמדה. לחיצה על השבב פותחת את המאגר ב‑github.com. כבוי מסתיר את השבב; ההצמדה ממשיכה לעבוד מתחת לפני השטח.',
    },
    developerSection: {
      title: 'כלי מפתח',
      subtitle:
        'כלים פנימיים לאיתור באגים ב-Glyph עצמו. כבויים כברירת מחדל; הפעל מתג כדי לחשוף את ממשק האבחון המתאים.',
      showStartupTimeline: {
        label: 'הצג ציר זמן של ההפעלה',
        hint:
          'מוסיף כפתור "הצג ציר זמן" שפותח חלון עם נקודות המדידה של ההפעלה הקרה (תחילת תהליך, ציור ראשון, ערכת נושא הוחלה, מוכן לאינטראקציה). הנקודות נמדדות בכל הפעלה; המתג שולט רק על נגישות החלון.',
        action: 'הצג ציר זמן',
      },
    },
    accounts: {
      title: 'חשבונות Claude',
      subtitle:
        'כל חשבון רץ מבודד — אישורים, סשנים, היסטוריה והגדרות (כולל hooks ו-MCP). כל חשבון משתמש בקובץ settings.json משלו תחת accounts/<id>/. ~/.claude/settings.json של המערכת לא נקרא יותר על ידי Glyph.',
      editSettings: 'ערוך settings.json',
      editSettingsTitle: 'פותח את קובץ ההגדרות של חשבון זה בעורך ברירת המחדל שלך',
      empty: 'עדיין לא הוספת חשבון. לחץ על "הוסף חשבון" כדי להתחיל.',
      addButton: 'הוסף חשבון',
      addTitle: 'הוסף חשבון Claude חדש',
      labelField: 'שם תצוגה',
      labelPlaceholder: 'למשל: אישי, עבודה, לקוח X',
      modeClaudeai: 'Claude Pro/Max',
      modeClaudeaiHint: 'מנוי רגיל של Claude (Pro או Max).',
      modeConsole: 'Anthropic Console (API)',
      modeConsoleHint: 'למפתחים — חיוב לפי שימוש דרך console.anthropic.com.',
      addContinue: 'התחבר',
      cancel: 'ביטול',
      loginOpening: 'פותח חלון התחברות בדפדפן…',
      loginUrlPrompt: 'אם הדפדפן לא נפתח, פתחו את הקישור:',
      copyUrl: 'העתק קישור',
      cancelLogin: 'בטל התחברות',
      loginOk: 'התחברת בהצלחה ל-',
      loginFail: 'ההתחברות נכשלה: ',
      defaultBadge: 'ברירת מחדל',
      setDefault: 'הפוך לברירת מחדל',
      reLogin: 'התחבר מחדש',
      reLoginTitle: 'התחבר מחדש לחשבון הזה (כשהאישורים פגו או קיבלת שגיאת 401)',
      reLoginModalTitle: 'התחבר מחדש לחשבון',
      reLoginModalBody:
        'נחליף את האישורים של החשבון הזה ב-Glyph. הסשנים וההגדרות הפרטיות של החשבון יישארו כמו שהם.',
      refresh: 'רענן סטטוס',
      remove: 'הסר חשבון',
      removeConfirmTitle: 'להסיר את ',
      removeConfirmBodyEmpty:
        'תתנתק מהחשבון הזה ב-Glyph ותימחק התיקייה המקומית שלו. החשבון עצמו אצל Anthropic לא יושפע, ותוכל להתחבר אליו שוב בהמשך.',
      removeConfirmBodyInUse:
        'החשבון הזה בשימוש על ידי השיחות הפתוחות הבאות. סגור אותן קודם ואז נסה שוב:',
      removeConfirmAction: 'הסר',
      windowMain: 'חלון ראשי',
      windowPopout: 'חלון נפרד',
      moreSessions: 'שיחות נוספות…',
      closeOne: 'סגור שיחה זו',
      closeAll: 'סגור את כולן',
      renameTitle: 'לחץ לשינוי השם',
      colorTitle: 'בחר צבע לחשבון',
      colorPickerHint: 'בחר צבע לזיהוי החשבון בטאבים ובסרגלים',
      archivedNote_one: 'שיחה ארכיונית אחת של החשבון תהפוך לקריאה בלבד (ההיסטוריה נשמרת, אך לא תוכל להמשיך אותה).',
      archivedNote_other: '{{count}} שיחות ארכיוניות של החשבון יהפכו לקריאה בלבד (ההיסטוריה נשמרת, אך לא תוכל להמשיך אותן).',
      statusLoggedIn: 'מחובר',
      statusLoggedOut: 'לא מחובר',
      statusUnknown: 'סטטוס לא ידוע',
      tosTitle: 'שימוש בכמה חשבונות',
      tosBody1: 'אתה מוסיף חשבון Claude שני ל-Glyph. לפני שתמשיך, אשר:',
      tosCheckHuman: 'אני המשתמש האנושי הלגיטימי של כל חשבון שאני מחבר ל-Glyph.',
      tosCheckAuthorized: 'יש לי הרשאה להשתמש במנוי של כל חשבון (אישי, של מקום העבודה, או אחר).',
      tosFoot:
        'Glyph מריץ כל שיחה דרך כלי שורת-הפקודה claude שמותקן אצלך. האישור הזה נדרש מאחר שתנאי השימוש של Anthropic מגבילים גישה אוטומטית או לא-אנושית.',
      tosCancel: 'ביטול',
      tosConfirm: 'אשר והמשך',
    },
    common: {
      noResults: 'לא נמצאו תוצאות.',
      decrease: 'הקטן',
      increase: 'הגדל',
      enabled: 'מופעל',
      disabled: 'מבוטל',
      loading: 'טוען…',
      resetToDefault: 'החזר לברירת המחדל',
      reset: 'איפוס',
      save: 'שמור',
    },
    fonts: {
      heebo: 'Heebo · עברית',
      system: 'מערכת ההפעלה (System)',
      jetbrainsMono: 'JetBrains Mono',
      consolasSystem: 'Consolas / מערכת (System)',
    },
    density: {
      compact: { label: 'דחוס (Compact)', hint: 'מרווח קטן, מציג יותר הודעות במסך' },
      cozy: { label: 'נעים (Cozy)', hint: 'איזון - ברירת המחדל' },
      comfortable: { label: 'מרווח (Comfortable)', hint: 'הרבה אוויר, נוח לקריאה ארוכה' },
    },
    appearanceSection: {
      title: 'מראה',
      subtitle: 'ערכות מוכנות, צבע דגש, ערכת נושא וניגודיות של Glyph.',
      presetsTitle: 'ערכות מוכנות',
      presetsHint: 'לחיצה על ערכה מחילה אותה - לאחר מכן אפשר לכוונן כל פרט בנפרד.',
      presetCatalog: {
        'glyph-light': {
          label: 'Glyph בהיר',
          description: 'ברירת המחדל הקלאסית במצב יום.',
        },
        'glyph-dark': {
          label: 'Glyph כהה',
          description: 'ברירת המחדל הקלאסית במצב לילה.',
        },
        'high-contrast': {
          label: 'ניגודיות גבוהה',
          description: 'שחור על לבן, פונט גדול וריווח נדיב לנגישות.',
        },
        'catppuccin-mocha': {
          label: 'Catppuccin Mocha',
          description: 'ערכה כהה פסטל פופולרית מקהילת המפתחים.',
        },
        'hebrew-reading': {
          label: 'מצב קריאת עברית',
          description: 'Heebo מוגדל, ריווח שורה נדיב ושוליים נוחים לקריאה ארוכה בעברית.',
        },
      },
      accentColor: 'צבע דגש',
      accentColorHint:
        'צבע ההדגשה של הטאב הפעיל ושל פעולות עיקריות. השינוי נשמר אוטומטית.',
      accentSwatchAria: 'צבע דגש {{color}}',
      colorPickerAria: 'בחירת צבע דגש',
      livePreviewTitle: 'תצוגה חיה של --glyph-accent',
      // Phase 3 startup-perf splash toggle.
      showSplashOnLaunch: {
        label: 'הצג חלון פתיחה',
        hint:
          'מציג את הסמל של Glyph על כרטיס קטן צף בזמן שהחלון הראשי נטען. כיבוי יציג ישירות את החלון, אבל ייתכן שתראה רגע ריק קצר בהפעלה ראשונית איטית. השינוי ייכנס לתוקף בהפעלה הבאה.',
      },
      soon: 'בקרוב: ערכת נושא בהיר/כהה/אוטומטי כתבחירה ישירה, מצבי ניגודיות מורחבים.',
      // PR1a/PR1a.1/PR2/PR3 theme system (_plans/2026-05-19-custom-themes.md).
      themeTitle: 'ערכת נושא',
      themeHint:
        'צובעת מחדש את כל החלון. בחירת ערכה מנטרלת את אפשרות "עקוב אחרי המערכת".',
      followSystem: 'עקוב אחרי ערכת הצבעים של המערכת',
      followSystemHint:
        'כשמופעל, הערכה הפעילה עוקבת אחרי ההעדפה של מערכת ההפעלה בין Glyph בהיר ל-Glyph כהה.',
      on: 'דולק',
      off: 'כבוי',
      lightnessOffset: 'היסט בהירות',
      lightnessOffsetHint:
        'מבהיר את המשטחים ומכהה את הטקסט באותה מידה, באחוזים. כיוון עדין שמרגיש רך יותר או חד יותר בלי להחליף ערכה.',
      reset: 'אפס',
      aaBadge: 'עומדת בניגודיות WCAG AA בין הטקסט הראשי לרקע',
      userThemes: 'הערכות שלך',
      customize: 'התאמה...',
      customizeHint:
        'מתחיל מערכת הנושא הפעילה כבסיס. השינויים נשמרים כערכה חדשה — הערכות המובנות נשארות בלתי-נגועות. ייבא קובץ כדי לטעון ערכה ששותפה איתך.',
      import: 'ייבוא...',
      importHint: 'טעינת קובץ JSON של ערכת נושא ששותפה איתך',
      importFromUrl: 'ייבוא מ-URL...',
      importFromUrlHint:
        'הורדה והתקנה של ערכת נושא מכתובת https:// (למשל קישור raw מ-GitHub)',
      editTheme: 'עריכת ערכה זו',
      deleteTheme: 'מחיקת ערכה זו',
      deleteThemeConfirm: 'למחוק את הערכה "{{label}}"? לא ניתן לבטל פעולה זו.',
    },
    // PR1a-3: תוויות הקטלוג של הערכות המובנות. המפתחות תואמים ל-id-ים
    // ב-BUNDLED_THEMES בקובץ src/themes/registry.ts. resolveThemeLabel
    // קורא מכאן בזמן הרינדור. ערכות מותאמות-משתמש נשמרות עם תוויות
    // מילוליות ב-ThemeMeta.labelKey ולא נטענות מכאן.
    themeCatalog: {
      'glyph-light': { label: 'Glyph בהיר' },
      'glyph-dark': { label: 'Glyph כהה' },
      'catppuccin-latte': { label: 'Catppuccin Latte' },
      'catppuccin-mocha': { label: 'Catppuccin Mocha' },
      nord: { label: 'Nord' },
      'tokyo-night-day': { label: 'Tokyo Night יום' },
      'tokyo-night': { label: 'Tokyo Night' },
      dracula: { label: 'Dracula' },
      'solarized-light': { label: 'Solarized בהיר' },
      'solarized-dark': { label: 'Solarized כהה' },
      'gruvbox-light': { label: 'Gruvbox בהיר' },
      'gruvbox-dark': { label: 'Gruvbox כהה' },
      'rose-pine-dawn': { label: 'Rosé Pine Dawn' },
      'rose-pine': { label: 'Rosé Pine' },
      'high-contrast': { label: 'ניגודיות גבוהה (AAA)' },
    },
    themeFamily: {
      glyph: 'Glyph',
      accessibility: 'נגישות',
      catppuccin: 'Catppuccin',
      nord: 'Nord',
      dracula: 'Dracula',
      solarized: 'Solarized',
      'tokyo-night': 'Tokyo Night',
      gruvbox: 'Gruvbox',
      'rose-pine': 'Rosé Pine',
      user: 'שלך',
    },
    typographySection: {
      title: 'טיפוגרפיה',
      subtitle: 'פונט הצ\'אט וקטעי הקוד, גודל הטקסט וריווח השורה.',
      chatFont: 'פונט הצ\'אט',
      chatFontHint: 'הפונט שבו מוצגות הודעות הצ\'אט ושדה הכתיבה. Heebo תוכנן במיוחד לעברית.',
      monoFont: 'פונט קטעי קוד',
      monoFontHint: 'הפונט שבו מוצגים בלוקי קוד והטקסט הסינכרוני (statusline, סלאש-פקודות).',
      chatSize: 'גודל טקסט בצ\'אט',
      chatSizeHint: 'גודל ההודעות בבועות הצ\'אט (פיקסלים). טווח: 11-22.',
      codeSize: 'גודל טקסט בקוד',
      codeSizeHint: 'גודל הטקסט בבלוקי קוד (פיקסלים). טווח: 9-20.',
      lineHeight: 'ריווח שורה',
      lineHeightHint: 'גובה השורה ביחס לגודל הטקסט. מעל 1.7 מומלץ לקריאה ארוכה בעברית.',
      footer: 'השינויים נכנסים לתוקף מיד בבועות הצ\'אט הקיימות ובתיבת הכתיבה.',
    },
    layoutSection: {
      title: 'פריסה וצפיפות',
      subtitle: 'המרווח בין הודעות בצ\'אט וגובה תיבת הכתיבה ברירת המחדל.',
      density: 'צפיפות הצ\'אט',
      densityHint: 'כמה אוויר משאירים בין הודעות. דחוס לסקירת הקשר מהירה, מרווח לקריאה ארוכה.',
      composerHeight: 'גובה תיבת כתיבה',
      composerHeightHint: 'הגובה הבסיסי של שדה הכתיבה (פיקסלים). אפשר גם לגרור את הידית מעל תיבת הכתיבה כדי לשנות את הגובה ישירות. טווח: 36-600.',
      soon: 'בקרוב: רוחב סרגלי הצד, מצב פתוח/סגור בעת הפעלה.',
    },
    composerSection: {
      title: 'תיבת כתיבה',
      subtitle: 'התנהגות מקלדת ושליחת הודעות בתיבת הכתיבה.',
      submitOnEnter: 'Enter שולח הודעה',
      submitOnEnterHint:
        'כאשר מופעל: Enter שולח, Shift+Enter שורה חדשה (כמו ב-Slack ו-Claude.ai). כאשר מבוטל: Shift+Enter שולח, Enter שורה חדשה.',
      includeInstalledSkills: 'הצג skills מותקנים בלוח הפקודות',
      includeInstalledSkillsHint:
        'סורק את ~/.claude/skills/ ואת התוספים המותקנים כך ש-skills שהמשתמש התקין ו-skills שמקורם בתוספים יופיעו בלוח הפקודות עם תיאור. כבה לקבלת לוח קצר יותר — skills מובנים תמיד נשארים.',
      soon: 'בקרוב: זיהוי כיוון אוטומטי (RTL), הדבקת תמונה כקובץ, גרירת קבצים.',
    },
    // _plans/2026-05-24-hide-bubbles.md Phase 7. הגדרות התנהגות
    // התמלול: הסתרת בועות, חלון ביטול, גימוד מסך.
    chatSection: {
      title: 'תמלול הצ׳אט',
      subtitle:
        'התנהגות הצגת ההודעות: הסתרת בועות, חלון ביטול, גימוד מסך. הסתרה היא קוסמטית בלבד — Claude עדיין רואה את ההודעות בעת המשך שיחה.',
      hideGroupTitle: 'הודעות מוסתרות',
      confirmFirst: 'בקש אישור לפני הסתרה',
      confirmFirstHint:
        'מציג חלון אישור קטן לפני כל הסתרה. כבוי כברירת מחדל — להסתרה יש ביטול אוטומטי של 5 שניות, ואישור נוסף הוא חיכוך מיותר ברוב המקרים.',
      undoSeconds: 'משך חלון ביטול (שניות)',
      undoSecondsHint:
        'כמה זמן נותר להחזיר הסתרה דרך טוסט "בטל". 0 = ללא טוסט; הסתרה מיידית, ההחזרה היחידה היא לחיצה על "הצג" בפס הפער.',
      showHiddenCount: 'הצג סימון "מוסתרים" בפער',
      showHiddenCountHint:
        'מציג בפס דק בפער "N מוסתרים — הצג" במקום שהיו בועות. כבוי = הסתרות נעלמות לחלוטין; שחזור רק דרך הטוסט.',
      includeToolCards: 'הסתר גם כרטיסי כלים מתחת להודעת Claude',
      includeToolCardsHint:
        'כאשר מסתירים הודעת Claude, גם כרטיסי הכלים שלה (Read, Edit, Bash...) שמתחתיה נסתרים. כבוי = רק בועת הטקסט נסתרת; כרטיסי הכלים נשארים גלויים (נראים מנותקים, במכוון).',
      // _plans/2026-05-26-bubble-timestamps.md. חותמת HH:MM זעירה
      // בפינת כל בועה, ופתקי תאריך צפים בין ימים.
      timestampsGroupTitle: 'חותמות זמן',
      tsEnabled: 'הצג שעה על כל בועה',
      tsEnabledHint:
        'חותמת HH:MM זעירה בפינה התחתונה של כל בועה. ריחוף על הבועה יראה את התאריך והשעה המלאים.',
      tsDayDividers: 'מפרידי יום בין בועות',
      tsDayDividersHint:
        'פתקים צפים "היום", "אתמול" או תאריך מלא, המוצגים בין בועות כשהיום בלוח השנה משתנה.',
      tsFormat: 'תבנית שעה',
      tsFormatHint:
        '"אוטומטי" לפי הלוקאל של המערכת (24 שעות ב‑he-IL, 12 שעות ב‑en-US וכו׳). בחירה ב‑12h או 24h תאלץ פורמט.',
      tsFormatAuto: 'אוטומטי (לפי לוקאל)',
      tsFormat12h: '12 שעות (3:42 PM)',
      tsFormat24h: '24 שעות (15:42)',
      // _plans/2026-05-26-todos.md PR5 + _plans/2026-05-27-todos-mcp-only.md.
      // קבוצת רשימת המשימות לכל שיחה.
      todosGroupTitle: 'רשימת משימות',
      todosEnabled: 'הצג רשימת משימות לכל שיחה',
      todosEnabledHint:
        'כאשר מופעל, הסרגל הצדדי הימני מציג סקציית משימות לשיחה הפעילה בכל פעם שClaude או את/ה מוסיפים פריט. כיבוי האופציה מסתיר את הסקציה מבלי לאבד את הנתונים.',
      todosAutoOpen: 'פתח את הסרגל הצדדי במשימה הראשונה',
      todosAutoOpenHint:
        'בפעם הראשונה שלשיחה מתווספת משימה, החלק החוצה את הסרגל הצדדי כך שהתוכנית תהיה גלויה. פעם אחת לכל שיחה - כיבוי האופציה לא יסגור סרגל שכבר פתוח.',
      todosReinforcementGroupTitle: 'לשמור על Claude עם הכלי',
      todosReinforcementGroupHint:
        'שלוש שכבות תזכורות שגורמות לClaude לתעד תוכניות באמצעות כלי המשימות של Glyph באופן עקבי. ברירות המחדל מכוונות כך שהפאנל יישאר שימושי בלי שתצטרך/י להזכיר לClaude.',
      todosSystemPromptNudge: 'הוראה ב-system prompt',
      todosSystemPromptNudgeHint:
        'מנחה את Claude ב-system prompt של כל שיחה לתעד תוכניות רב-שלביות באמצעות כלי המשימות של Glyph, עם דוגמאות וטריגרים מפורשים. כבה רק אם את/ה רוצה שClaude יתעלם לחלוטין מהכלי.',
      todosInjectCurrentList: 'הזרק את הרשימה החיה בכל תור',
      todosInjectCurrentListHint:
        'לפני שכל הודעה מגיעה ל-Claude, Glyph מוסיף בראשה את רשימת המשימות הנוכחית כך שClaude יוכל לעדכן פריטים שלא הוא יצר ויישאר מודע לכלי לאורך שיחות ארוכות. עלות טוקנים זניחה; רווח גדול באמינות.',
      todosMissedUsageReminder: 'תזכורת השלמה אחרי תור שדילג על הכלי',
      todosMissedUsageReminderHint:
        'אם Claude ביצע שלושה כלים או יותר בלי לתעד תוכנית, התור הבא יקבל תזכורת נוספת להשתמש בכלי. שקט מצידך - התזכורת נוחתת ב-prompt, לא בצ׳אט.',
      // _plans/2026-05-27-queue-inspector.md. תור הודעות בזמן
      // ש-Claude עונה — תיוג זמן שמספר לClaude מתי באמת נכתבה ההודעה.
      queueGroupTitle: 'תור הודעות',
      queueTellClaudeWhenQueued: 'ספר ל-Claude מתי הודעות נכנסו לתור',
      queueTellClaudeWhenQueuedHint:
        'כשממשיכים לכתוב בזמן ש-Claude עונה, ההודעות נכנסות לתור ונשלחות אחרי שהתשובה הנוכחית מסתיימת. כשהאופציה דלוקה (ברירת מחדל), כל הודעה כזו מגיעה ל-Claude עם תיוג זמן זעיר שמספר לו מתי באמת נכתבה — כך הוא מבין שמדובר בהמשכים, לא בבקשות חדשות. כיבוי משאיר את ההודעות זהות להודעות מיידיות.',
      // _plans/2026-05-27-md-reader-overlay.md. קורא קבצי Markdown /
      // טקסט בתוך האפליקציה, נפתח בלחיצה על אזכור קובץ בצ׳אט.
      mdReaderGroupTitle: 'קורא Markdown',
      mdReaderEnabled: 'הפוך אזכורי קבצים בצ׳אט ללינקים',
      mdReaderEnabledHint:
        'כאשר Claude מזכיר קובץ .md / .txt / .log, הפוך אותו ללחיץ. לחיצה פותחת קורא בתוך האפליקציה עם תמיכה נכונה ב-RTL לכל שורה בנפרד. כבוי = האזכורים נשארים טקסט רגיל.',
      mdReaderPlainText: 'הפוך ללינק גם אזכורים מחוץ ל-backticks',
      mdReaderPlainTextHint:
        'מופעל (מומלץ) תופס נתיבים שנכתבו כטקסט רגיל (למשל "ראה _plans/foo.md"). כיבוי מגביל את הזיהוי ל-backticks בלבד — בטוח יותר אם את/ה מעדיף/ה לא לקבל זיהויים שגויים.',
      mdReaderExtensions: 'סיומות לזיהוי',
      mdReaderExtensionsHint:
        'רשימת סיומות מופרדות בפסיקים שיהפכו ללחיצות. ברירת המחדל היא md, txt, log. אפשר להוסיף או להסיר חופשי — הנקודה אופציונלית.',
      mdReaderFontSize: 'גודל פונט בקורא',
      mdReaderFontSizeHint:
        'כמה גדול הטקסט המוצג בתוך המודאל. בלתי תלוי בגודל הפונט של הצ׳אט עצמו.',
      mdReaderFontSmall: 'קטן',
      mdReaderFontMedium: 'בינוני',
      mdReaderFontLarge: 'גדול',
      mdReaderColumnWidth: 'רוחב עמודת קריאה',
      mdReaderColumnWidthHint:
        'כמה רחבה עמודת הקריאה בתוך המודאל. צר שומר על שורות קצרות לפרוזה; רחב טוב יותר לטבלאות וקוד.',
      mdReaderWidthNarrow: 'צר',
      mdReaderWidthMedium: 'בינוני',
      mdReaderWidthWide: 'רחב',
      mdReaderMaxFileSizeMB: 'גודל קובץ מקסימלי לתצוגה מקדימה (מ״ב)',
      mdReaderMaxFileSizeMBHint:
        'קבצים גדולים מהמגבלה הזו ידלגו על התצוגה המקדימה במודאל ויציגו במקום זאת כפתור "פתח באפליקציית ברירת המחדל", כדי לשמור על תגובתיות הקורא.',
      // _plans/2026-05-28-live-activity-indicator.md.
      liveActivityGroupTitle: 'מחוון פעילות חי',
      liveActivityEnabled: 'הצג מה Claude עושה כעת מעל תיבת הקלט',
      liveActivityEnabledHint:
        'פיל קומפקטי מעל תיבת הקלט מציג את הפעולה האחרונה של Claude בזמן ריצת תור - שורת חשיבה, הכלי שמתבצע, או השורה הנכתבת. לחיצה קופצת לכרטיס החי בצ׳אט. כבוי = ללא פיל; שאר הצ׳אט ללא שינוי.',
      // _plans/2026-05-29-sticky-prompt-header.md.
      stickyPromptHeaderGroupTitle: 'כותרת הודעה צמודה',
      stickyPromptHeaderEnabled: 'הצמד את ההודעה הפעילה בראש הצ׳אט',
      stickyPromptHeaderEnabledHint:
        'כאשר גוללים בתוך תגובה ארוכה של Claude, שורה צמודה בראש הצ׳אט מציגה את ההודעה שעליה התגובה עונה. הכותרת מתחלפת בעת מעבר בין תורים ונעלמת כשההודעה עצמה חוזרת לתצוגה. לחיצה קופצת חזרה להודעה.',
    },
    defaultsSection: {
      title: 'ברירות מחדל לסשנים חדשים',
      subtitle: 'הערכים שתופיע איתם כל שיחה חדשה. אפשר תמיד לשנות בתוך הסשן עצמו.',
      model: 'מודל',
      modelHint: 'המודל שהסשן החדש יפתח איתו. \'ירושה\' מעתיק מהטאב הפעיל אם יש כזה.',
      permissionMode: 'מצב הרשאות',
      permissionModeHint:
        'איך הסשן מתמודד עם פעולות שדורשות אישור. \'עקיפת הרשאות\' מריץ הכל ללא אישור - מסוכן.',
      effort: 'רמת חשיבה (effort)',
      effortHint:
        'כמה זמן Claude משקיע בחשיבה לפני התשובה. גבוה יותר = איכותי יותר ויקר יותר.',
    },
    sessionModels: {
      // Meta options - localized. Brand model names (Opus, Sonnet,
      // Haiku, pinned ids) stay literal in App.tsx's MODEL_CHOICES.
      inherit: 'ירושה מהטאב הפעיל (Inherit)',
      systemDefault: 'ברירת מחדל',
    },
    sessionPermissions: {
      default: 'ברירת מחדל (Default)',
      acceptEdits: 'אישור עריכות אוטומטי (Auto-accept edits)',
      plan: 'מצב תכנון (Plan mode)',
      auto: 'אוטומטי (Auto)',
      bypassPermissions: 'עקיפת הרשאות - זהירות (Bypass permissions)',
    },
    sessionEfforts: {
      inherit: 'ירושה מהטאב הפעיל (Inherit)',
      none: 'ללא (None)',
      low: 'נמוך (Low)',
      medium: 'בינוני (Medium)',
      high: 'גבוה (High)',
      xhigh: 'גבוה במיוחד (Extra high)',
      max: 'מקסימלי (Max)',
    },
    codeViewerSection: {
      title: 'צפייה בקוד',
      subtitle: 'התנהגות החלון של עורך הקבצים (לחיצה על קובץ בסרגל הצד).',
      theme: 'ערכת נושא',
      themeHint: 'ערכת הצבעים של חלון הקוד. \'אוטומטי\' עוקב אחרי ערכת הנושא של Glyph.',
      lineNumbers: 'מספרי שורות',
      lineNumbersHint: 'הצגת עמודת המספור לצד הקוד.',
      softWrap: 'גלישת שורה',
      softWrapHint: 'עטיפת שורות ארוכות במקום גלילה אופקית.',
      tabSize: 'רוחב טאב',
      tabSizeHint: 'כמה רווחים מציג טאב בודד בקוד. ערכים נפוצים: 2, 4, 8.',
      fontSize: 'גודל טקסט',
      fontSizeHint: 'גודל הטקסט בחלון הקוד (פיקסלים).',
    },
    codeViewerThemes: {
      'vscode-light': 'VS Code בהיר (Light)',
      'vscode-dark': 'VS Code כהה (Dark)',
      auto: 'אוטומטי - לפי ערכת הנושא (Auto)',
    },
    windowSection: {
      title: 'חלון',
      subtitle: 'התנהגות חלון Glyph. גודל ומיקום נשמרים אוטומטית.',
      alwaysOnTop: 'תמיד מעל חלונות אחרים',
      alwaysOnTopHint:
        'Glyph יישאר מעל שאר החלונות גם כשמעבירים מיקוד. שימושי לעבודה לצד עורך אחר.',
      rememberState: 'זכירת גודל ומיקום החלון',
      rememberStateHint:
        'כאשר מופעל: Glyph שומר את גודל ומיקום החלון אוטומטית ומשחזר אותם בהפעלה הבאה. שינוי המתג נכנס לתוקף בהפעלה הבאה.',
      restoreSessions: 'שחזור סשנים פתוחים בהפעלה',
      restoreSessionsHint:
        'כאשר מופעל: Glyph פותח מחדש את כל הסשנים שהיו פתוחים בסגירה האחרונה. כיבוי = פתיחה נקייה בכל הפעלה (השיחות נשמרות בכל מקרה - אפשר לפתוח אותן מסרגל הסשנים).',
      soon: 'בקרוב: שחזור גודל ומיקום חלון בעת הפעלה, פתיחה אוטומטית של הסשנים הפתוחים.',
    },
    keybindingsSection: {
      title: 'מקשי קיצור',
      subtitle:
        'לחיצה על שורה ואז הקשה על שילוב חדש = שמירה אוטומטית. Esc מבטל את השינוי. שילוב כפול מסמן באזהרה - השמירה עדיין אפשרית ו-Glyph יבטל את השיוך הקודם אוטומטית.',
      resetAll: 'איפוס הכל',
      resetAllTitle: 'החזר את כל מקשי הקיצור לברירת המחדל',
      capturePrompt: 'הקש שילוב מקשים חדש (Esc לביטול)',
      captureClickHint: 'לחץ ואז הקש שילוב חדש',
      capturePlaceholder: 'הקש שילוב…',
      conflictWarn:
        '⚠ אזהרה: השילוב הזה משויך גם ל-{{action}}. רק אחד יפעל - שנה את אחד מהם.',
      defaultTitle: 'ברירת המחדל',
      fixedTitle: 'קיצורים קבועים',
      fixedIntro: 'הקיצורים האלה לא ניתנים לשינוי בגרסה זו, אך הם פעילים ב-Glyph.',
      navGroup: 'ניווט בין סשנים',
      navNewSession: 'סשן חדש',
      navCloseSession: 'סגירת הסשן הפעיל',
      navNext: 'מעבר לסשן הבא',
      navPrevious: 'מעבר לסשן הקודם',
      navByNumber: 'מעבר לסשן 1-9',
      navByNumberKey: 'Ctrl+1 … Ctrl+9',
      navQuickSwitch: 'מתג מהיר בין סשנים',
      navReopenFromArchive: 'פתיחה מחדש מהארכיון',
      globalGroup: 'פעולות גלובליות',
      globalSettings: 'הגדרות',
      globalPalette: 'פלטת פקודות',
      globalFind: 'חיפוש בסשן',
      globalClear: 'ניקוי שיחה',
      globalToggleVoice: 'הפעלה/כיבוי הקלטת קול',
      globalFindNext: 'תוצאה הבאה בחיפוש',
      globalFindPrev: 'תוצאה קודמת בחיפוש',
      paneGroup: 'חלוניות',
      paneToggleZoom: 'הגדל/הקטן חלונית',
      paneClose: 'סגור את החלונית הפעילה',
      paneFocusLeft: 'מקד חלונית משמאל',
      paneFocusRight: 'מקד חלונית מימין',
      paneFocusUp: 'מקד חלונית למעלה',
      paneFocusDown: 'מקד חלונית למטה',
      paneSplitRight: 'פצל חלונית ימינה',
      paneSplitDown: 'פצל חלונית מטה',
      paneSplitLeft: 'פצל חלונית שמאלה',
      paneSplitUp: 'פצל חלונית למעלה',
      fileTreeNewFile: 'קובץ חדש בסביבת העבודה',
      composerGroup: 'תיבת כתיבה',
      composerSend: 'שליחה (ברירת מחדל)',
      composerNewline: 'שורה חדשה',
      composerInterrupt: 'עצירת תשובה ושליחת הודעה חדשה',
      composerHistoryBack: 'היסטוריה אחורה',
      composerHistoryForward: 'היסטוריה קדימה',
      composerHistorySearch: 'חיפוש בהיסטוריה',
      composerKeyOnEmpty: '↑ בשורה ריקה',
      composerKeyAfterNav: '↓ אחרי ניווט',
    },
  },

  account: {
    title: 'חשבון ושימוש',
    refresh: 'רענן',
    closeAria: 'סגור',
    currentSession: 'השיחה הנוכחית',
    noAccountBound: 'לשיחה הזו עדיין לא משויך חשבון. שלח הודעה כדי להתחיל.',
    noAccountsEmpty: 'אין חשבונות מוגדרים. פתח את ההגדרות כדי להוסיף חשבון Claude.',
    manageAllAccounts: 'ניהול כל החשבונות',
    usageSectionScoped: 'שימוש עבור {{label}}',
    resumePrompt: {
      title: 'השיחה הזו שייכת ל-{{label}}',
      body: 'השיחה המארכבת נוצרה תחת {{archived}}, אבל החלון הזה כרגע על {{current}}. ל-claude --resume אפשר רק עם החשבון שיצר את השיחה. בחר כיצד להמשיך:',
      noAccount: 'ללא חשבון',
      switchAndResume: 'עבור ל-{{label}} והמשך את השיחה',
      switchAndResumeHint:
        'מחבר את החלון לחשבון המקורי וטוען את כל הרצף של השיחה ב-claude.',
      startFresh: 'התחל שיחה חדשה תחת {{label}}',
      startFreshHint:
        'פותח את ההיסטוריה כתצוגה בלבד; השיחה הבאה עם claude מתחילה מאפס תחת החשבון הנוכחי.',
      cancel: 'ביטול',
    },
    accountSection: 'חשבון',
    checking: 'בודק התקנת Claude Code…',
    connectingPro: 'מתחבר עם Claude Pro/Max…',
    connectingApi: 'מתחבר עם API key…',
    browserDidNotOpen: 'אם הדפדפן לא נפתח אוטומטית, פתח את הקישור הבא:',
    copy: 'העתק',
    loginFailed: 'הכניסה נכשלה:',
    cancel: 'ביטול',
    authMethod: 'שיטת אימות',
    email: 'אימייל',
    organization: 'ארגון',
    subscription: 'מנוי',
    logoutBody:
      'יציאה מ-Glyph. החשבון שלך אצל Anthropic לא יושפע, ותוכל להתחבר מחדש בכל רגע. להמשיך?',
    logoutCancel: 'ביטול',
    logoutAction: 'התנתק',
    logoutPending: 'מתנתק…',
    logoutGlyph: 'התנתק מ-Glyph',
    switchAccount: 'החלף חשבון',
    isolatedHint:
      'כניסה זו פנימית ל-Glyph. ה-claude בטרמינל, VS Code, ו-Cursor ממשיכים לעבוד עם החשבון שלהם בנפרד.',
    loginCta: 'כדי להתחיל לדבר עם Claude מתוך Glyph, התחבר לחשבון שלך:',
    loginProTitle: 'התחבר עם Claude Pro/Max',
    loginProBody: 'המנוי הרגיל של Claude (Pro או Max).',
    loginApiTitle: 'התחבר עם API key',
    loginApiBody: 'למפתחים - חיוב לפי שימוש דרך {{url}}.',
    loginBrowserOpens: 'הדפדפן ייפתח אוטומטית. אחרי שתשלים את ההתחברות בדפדפן, Glyph יזהה זאת מיד.',
    usageSection: 'שימוש ב-Glyph (מצטבר)',
    sessionsCount: 'מספר סשנים',
    totalCost: 'עלות מצטברת',
    totalTokens: 'טוקנים סה״כ',
    manageUsage: 'ניהול שימוש ב-claude.ai →',
    authMethods: {
      firstParty: 'Anthropic ישיר',
    },
    install: {
      ok: { title: 'הכל תקין', body: '' },
      missing: {
        title: 'Claude Code לא מותקן',
        body: 'Glyph עובד מעל ה-CLI הרשמי של Anthropic. כדי להמשיך, צריך להתקין אותו פעם אחת ולחזור לכאן.',
        cta: 'להוראות התקנה',
      },
      outdated: {
        title: 'גרסת Claude Code ישנה מדי',
        body: 'התקנת {{found}}. Glyph דורש לפחות {{min}}. עדכן עם npm i -g @anthropic-ai/claude-code ולחץ ↻.',
        cta: 'עדכון Claude Code',
      },
      unparseable: {
        title: 'לא הצלחתי לקרוא את גרסת Claude Code',
        body: 'הפלט של claude --version לא תאם לתבנית מוכרת: {{raw}}. ייתכן שיש לעדכן את Glyph.',
      },
      mismatch: {
        title: 'התקנת Claude לא תואמת',
      },
      unsupportedOs: {
        title: 'נתמך כרגע ב-Windows בלבד',
        body: 'ניהול חשבון פנימי ב-Glyph עדיין לא נתמך על {{os}}. תמיכה מלאה ב-macOS ו-Linux מגיעה בגרסה 0.4.',
      },
    },
  },

  // _plans/2026-05-23-github-management.md Phase C. ה-namespace הזה מכסה
  // את חלון ההתחברות (signIn) ואת הפאנל ב-Settings (section). Glyph
  // נשען על gh CLI לכל מה שקשור ל-OAuth/keychain/multi-account; מה
  // שמוצג כאן הוא רק עטיפת UI סביב הפקודות.
  github: {
    section: {
      title: 'חשבונות GitHub',
      subtitle: 'הוספה, יציאה ורענון הרשאות לחשבונות שמשמשים סשנים שמשויכים לריפו GitHub. הטוקנים נשמרים על ידי gh ב-Windows Credential Manager - Glyph אף פעם לא שומר אותם.',
      signInButton: 'התחברות עם GitHub',
      empty: 'אין חשבונות מחוברים. לחץ על "התחברות עם GitHub" כדי להוסיף אחד.',
      activeBadge: 'פעיל',
      signOut: 'התנתק',
      scopesLabel: 'הרשאות:',
      tokenInsecureWarning: 'gh אחסן את הטוקן של החשבון הזה בטקסט גלוי במקום ב-Windows Credential Manager ({{tokenSource}}). תקן את ה-credential store ובצע התחברות מחדש לפני שימוש בחשבון לסשן.',
      scopesMissingWarning: 'חסרות הרשאות לתפעול מלא של ה-workbench: {{missing}}. לחץ על "רענן הרשאות" כדי להוסיף אותן.',
      refreshScopes: 'רענן הרשאות',
      refreshing: 'ממתין לדפדפן…',
    },
    fgpat: {
      title: 'טוקנים פר-ריפו (fine-grained)',
      subtitle: 'הוסף PAT מסוג fine-grained מ-GitHub שמוגבל לריפו אחד. כאשר סשן משויך לזוג (חשבון, ריפו) הזה, Glyph יזריק את ה-PAT השמור במקום את הטוקן הרחב של ה-OAuth. זה מצמצם את היכולת לנצל את הטוקן אם משהו ב-README מנסה לקרוא אותו.',
      hostLabel: 'שרת',
      accountLabel: 'חשבון',
      repoLabel: 'כתובת ריפו או owner/repo',
      repoPlaceholder: 'owner/repo · או כתובת URL מלאה',
      patLabel: 'PAT fine-grained',
      patPlaceholder: 'github_pat_…',
      patNote: 'צור ב-github.com ← Settings ← Developer settings ← Personal access tokens ← Fine-grained tokens. הגבל לריפו אחד עם רק ההרשאות שאתה צריך.',
      alreadyStored: 'כבר קיים PAT שמור לחשבון + ריפו האלה. הכנס ערך חדש כדי להחליף, או לחץ הסר.',
      save: 'שמור PAT',
      replace: 'החלף',
      remove: 'הסר',
      savedFeedback: 'נשמר. סשנים על החשבון והריפו האלה ישתמשו ב-PAT הזה בפעם הבאה.',
      deletedFeedback: 'הוסר. סשנים יחזרו להשתמש בטוקן ה-OAuth הרחב של החשבון.',
    },
    newSession: {
      title: 'התחל סשן מ-GitHub',
      closeAria: 'סגור',
      accountLabel: 'חשבון',
      noAccounts: 'אין חשבונות מחוברים. עבור ל-Settings > GitHub כדי להוסיף אחד.',
      searchLabel: 'חיפוש ריפו',
      searchPlaceholder: 'הקלד כדי לסנן...',
      reposLoading: 'טוען רשימת ריפו…',
      reposEmpty: 'לא נמצאו ריפו. ודא שיש לחשבון גישה לפחות לריפו אחד.',
      privateBadge: 'פרטי',
      destLabel: 'תיקיית יעד',
      browse: 'בחר…',
      destOwnershipNote: 'התיקייה שלך - מחיקה של Glyph לא תמחק אותה.',
      destDialogTitle: 'בחר תיקייה לשמירת הריפו',
      cloning: 'משכפל את {{repo}}…',
      failedHeader: 'השכפול נכשל',
      tryAgain: 'נסה שוב',
      startButton: 'התחל סשן',
    },
    workbench: {
      title: 'GitHub workbench',
      closeAria: 'סגור את ה-workbench',
      back: 'חזרה',
      viewOnGithub: 'הצג ב-GitHub',
      searchPlaceholder: 'חיפוש…',
      commentsHeader: 'תגובות ({{count}})',
      commentPlaceholder: 'הוסף תגובה…',
      comment: 'שלח תגובה',
      approve: 'אישור',
      requestChanges: 'בקש שינויים',
      mergeMethodLabel: 'שיטה:',
      merge: 'מזג',
      closePr: 'סגור PR',
      reopenPr: 'פתח מחדש',
      closeIssue: 'סגור issue',
      reopenIssue: 'פתח מחדש',
      tabs: {
        pulls: 'PRs',
        issues: 'Issues',
        checks: 'Checks',
        notifications: 'התראות',
      },
      stateFilter: {
        open: 'פתוחים',
        closed: 'סגורים',
        all: 'הכל',
      },
      pulls: {
        empty: 'אין PRs בסטטוס הזה.',
        draftBadge: 'טיוטה',
      },
      issues: {
        empty: 'אין issues בסטטוס הזה.',
        newIssue: '＋ צור issue חדש',
        newIssueTitle: 'צור issue חדש',
        titlePlaceholder: 'כותרת',
        bodyPlaceholder: 'תיאור (תומך ב-Markdown)…',
        createButton: 'צור',
      },
      checks: {
        filterBranch: 'רק ב-{{branch}}',
        empty: 'אין הרצות workflow שמקיימות את הסינון.',
        rerunAll: 'הרץ הכל מחדש',
        rerunFailed: 'הרץ נכשלים בלבד',
      },
      notifications: {
        empty: 'אין התראות.',
        includeRead: 'כלול שנקראו',
        markRead: 'סמן כנקרא',
        reasons: {
          all: 'הכל',
          mention: 'אזכורים',
          review_requested: 'בקשות סקירה',
          comment: 'תגובות',
          assign: 'שיוכים',
          subscribed: 'מנויים',
        },
      },
    },
    // _plans/2026-05-25-per-tab-github-repo-pin.md. בורר ההצמדה
    // לאחר יצירה — לטאבים שלא נוצרו דרך השכפול הראשוני, או לשינוי
    // הצמדה קיימת.
    pinRepo: {
      titleNew: 'הצמד מאגר GitHub ל‑"{{tab}}"',
      titleChange: 'שנה את המאגר המוצמד של "{{tab}}"',
      closeAria: 'סגור את בורר ההצמדה',
      accountLabel: 'חשבון',
      noAccounts: 'אין חשבונות מחוברים. פתח את הגדרות → GitHub כדי להוסיף.',
      searchLabel: 'מצא מאגר',
      searchPlaceholder: 'הקלד לסינון…',
      reposLoading: 'טוען מאגרים…',
      reposEmpty: 'לא נמצאו מאגרים לחשבון הזה.',
      reposEmptyFiltered: 'אין מאגרים שמתאימים לסינון.',
      privateBadge: 'פרטי',
      pasteOwnerRepoLabel: 'או הדבק owner/repo',
      pasteHint:
        'הקלד שם שלא מופיע למעלה (פורקים, מאגרים פנימיים וכו׳). השם נבדק מול GitHub לפני ההצמדה.',
      cancel: 'ביטול',
      pin: 'הצמד לטאב',
      validating: 'בודק…',
      errorAccountsLoad: 'לא הצלחנו לטעון את חשבונות ה‑GitHub.',
    },
    signIn: {
      title: 'התחברות ל-GitHub',
      refreshTitle: 'רענון הרשאות עבור {{login}}',
      refreshCompleted: 'ההרשאות עודכנו עבור {{login}} ✓',
      refreshFailedHeader: 'רענון ההרשאות נכשל',
      closeAria: 'סגור חלון התחברות',
      intro: 'Glyph משתמש ב-gh CLI הרשמי כדי להתחבר. הדפדפן ייפתח על דף ההסכמה של GitHub, ואחרי שתאשר - Glyph יזהה את החיבור אוטומטית.',
      tokenLocationNote: 'הטוקן נשמר על ידי gh ב-Windows Credential Manager. Glyph לא מחזיק עותק. כשתפתח סשן שקשור לחשבון הזה, הטוקן יוזרק לתהליך claude כדי ש-git push ו-gh pr create יעבדו.',
      startButton: 'התחבר עם GitHub',
      showAdvanced: 'מתקדם',
      hideAdvanced: 'הסתר מתקדם',
      hostnameLabel: 'שרת (להתחברות ל-GitHub Enterprise)',
      hostnameHint: 'השאר github.com לחשבון רגיל. עבור GHES, הכנס את שם השרת של הארגון (למשל github.example.com).',
      starting: 'מתחיל התחברות…',
      cancel: 'ביטול',
      codeInstruction: 'העתק את הקוד למטה ופתח את GitHub בדפדפן. הזן את הקוד כדי לאשר את ההתחברות.',
      copyCode: 'העתק',
      copied: 'הועתק ✓',
      openBrowser: 'פתח GitHub בדפדפן',
      waitingForBrowser: 'ממתין שתאשר בדפדפן…',
      completedAs: 'מחובר כ-{{login}} ✓',
      failedHeader: 'ההתחברות נכשלה',
      retry: 'נסה שוב',
    },
  },
}

// Glyph's modals: the chat surface's pop-up flows. Kept under their own
// namespace so the chat-bubble strings (chat:*) and the modals proper
// stay separate even though both live inside the same chat shell.
const modals = {
  // AskUserQuestion tool card. Embedded inside the chat transcript when
  // claude asks the user via the AskUserQuestion harness tool.
  askUser: {
    headerSent: 'AskUserQuestion · נשלח',
    headerAsking: 'AskUserQuestion · Claude שואל אותך',
    // _plans/2026-06-22-stale-permission-requests.md. Header + status
    // for a card whose underlying MCP request_id is gone (typically
    // after an app restart). The wording is matter-of-fact and tells
    // the user what to do next — kick off a fresh turn — instead of
    // surfacing the raw "no pending request <uuid>" backend error.
    headerStale: 'AskUserQuestion · השאלה הזו כבר לא פעילה',
    statusStale:
      'השאלה הזו נשמרה משיחה קודמת. Claude כבר לא ממתין לתשובה — שלח הודעה חדשה כדי להמשיך, ו-Claude יוכל לשאול אותך שוב במידת הצורך.',
    otherOption: 'אחר / Other…',
    otherPlaceholder: 'הקלד את התשובה החופשית שלך…',
    statusSent: 'התשובות שלך נשלחו ל-Claude.',
    statusPrompt: 'בחר תשובה לכל שאלה, ואז שלח.',
    submitting: 'שולח…',
    submitted: 'נשלח',
    submit: 'שלח תשובה ל-Claude',
    submitError: 'שגיאה בשליחה:',
    recommendedBadge: '★ מומלץ',
  },
  // ExitPlanMode card. Inline modal that surfaces when claude requests
  // approval to exit plan mode. Six choice rows + a free-text "Other"
  // path. Mirrors the AskUserQuestion two-phase pick-then-send pattern.
  exitPlanMode: {
    headerAsking: 'ExitPlanMode · Claude מבקש את אישורך לתוכנית',
    headerSent: 'ExitPlanMode · נבחר: {{choice}}',
    // _plans/2026-06-22-stale-permission-requests.md. Same stale-card
    // contract as askUser.headerStale / askUser.statusStale.
    headerStale: 'ExitPlanMode · הבקשה הזו כבר לא פעילה',
    statusStale:
      'התוכנית הזו נשמרה משיחה קודמת. Claude כבר לא ממתין לאישור — שלח הודעה חדשה כדי להמשיך, ו-Claude יציע תוכנית מעודכנת.',
    noPlan: '(אין תוכן לתוכנית)',
    customPlaceholder:
      'הקלד הוראה מותאמת אישית ל-Claude… (לדוגמה: "אשר אבל דלג על שלב 3", "שנה את הגישה ל-X")',
    statusSent: 'הבחירה שלך נשלחה ל-Claude.',
    statusTypeFirst: 'הקלד את ההוראה שלך, ואז שלח.',
    statusReadyToSend: 'בחירתך מסומנת — לחץ "שלח" לאישור.',
    statusPickFirst: 'בחר אפשרות, ואז שלח.',
    submit: 'שלח',
    submitting: 'שולח…',
    submitted: 'נשלח',
    submitError: 'שגיאה בשליחה:',
    choiceAcceptEditsLabel: 'אישור + auto-edit',
    choiceAcceptEditsSub: 'אישור התוכנית, אישור אוטומטי של עריכות קבצים',
    choiceDefaultLabel: 'אישור (default)',
    choiceDefaultSub: 'אישור התוכנית, שאלה לפני פעולות הרסניות',
    choiceAutoLabel: 'אישור + auto',
    choiceAutoSub: 'אישור התוכנית, הרצה אוטונומית',
    choiceKeepPlanningLabel: 'המשך תכנון',
    choiceKeepPlanningSub: 'הישאר במצב תכנון, חידוד נוסף',
    choiceUltraplanLabel: 'Ultraplan',
    choiceUltraplanSub: 'העמקת התוכנית לפני ביצוע',
    choiceOtherLabel: 'אחר / Other…',
    choiceOtherSub: 'כתוב הוראה מותאמת אישית — אישור חלקי, בקשת תיקון, שינוי כיוון',
  },
  // Inline modals from App.tsx. Grouped by the modal's component name so
  // future audits can map a key back to its origin instantly.
  init: {
    title: '⚙ אתחל פרויקט · /init',
    closeAria: 'סגור',
    intro1: 'Glyph ישלח את הפרטים האלה ל-Claude וייצור',
    intro2: 'בתיקיית סביבת העבודה. אפשר להשאיר שדות ריקים - Claude ימלא TODO לפי הצורך.',
    projectName: 'שם הפרויקט',
    primaryLanguage: 'שפה ראשית',
    framework: 'פריימוורק / סטאק',
    description: 'תיאור קצר (לא חובה)',
    conventions: 'קונבנציות שתרצה שיאכפו (לא חובה)',
    conventionsPlaceholder: 'לדוגמה: tabs, lowercase identifiers, no semicolons...',
    cancel: 'ביטול',
    submitIdle: 'יצירת CLAUDE.md',
    submitBusy: 'מייצר...',
  },
  commandPalette: {
    placeholder: 'חפש פקודה…',
    noResults: 'לא נמצאו פקודות.',
  },
  sessionSwitcher: {
    placeholder: 'חפש שיחה (פתוחה או בארכיון)…',
    noResults: 'לא נמצאו שיחות.',
    badgeOpen: 'פעיל',
    badgeArchived: 'ארכיון',
  },
  keybindings: {
    title: '⌨ קיצורי מקלדת · /keybindings',
    closeAria: 'סגור',
    footer: 'התאמה אישית של קיצורי מקלדת תגיע בגרסה עתידית. בינתיים - ההגדרות לעיל קבועות.',
    sessions: {
      title: 'ניווט בין שיחות',
      newSession: 'שיחה חדשה',
      reopenLast: 'פתח מחדש את השיחה האחרונה שנסגרה',
      closeActive: 'סגירת השיחה הפעילה',
      nextSession: 'מעבר לשיחה הבאה',
      previousSession: 'מעבר לשיחה הקודמת',
      byNumber: 'מעבר לשיחה לפי מספר',
      lastSession: 'מעבר לשיחה האחרונה',
      paletteGlobal: 'פלטת פקודות גלובלית',
      sessionSearch: 'חיפוש שיחה (פתוחות + ארכיון)',
    },
    composer: {
      title: 'תיבת ההודעה',
      enter: 'שליחת ההודעה (כאשר הפלטה סגורה)',
      shiftEnter: 'שורה חדשה בלי לשלוח',
      ctrlEnter: 'הפסקת השליחה הנוכחית ושליחת חדשה',
      slash: 'פתיחת פלטת פקודות',
      atSign: 'התחלת איזכור קובץ מתוך החיפוש',
    },
    palette: {
      title: 'פלטת הפקודות',
      navigate: 'מעבר בין הפקודות',
      activate: 'הפעלת הפקודה המסומנת',
      closeKeep: 'סגירת הפלטה (הטקסט נשמר)',
    },
    pickers: {
      title: 'חלוניות בחירה (מודל / מצב / מאמץ / ערכת נושא)',
      navigate: 'מעבר בין האפשרויות',
      select: 'בחירה',
      escClose: 'סגירה בלי לשנות',
      backdropLabel: 'לחיצה על הרקע',
      backdropClose: 'סגירה בלי לשנות',
    },
    voice: {
      title: 'הקלטה קולית',
      micClickLabel: 'לחיצה על 🎤',
      micClickAction: 'התחלת / הפסקת הקלטה',
      micRightClickLabel: 'לחיצה ימנית על 🎤',
      micRightClickAction: 'החלפת שפה (עברית ↔ אנגלית)',
      silenceLabel: '~2 שניות שקט',
      silenceAction: 'שליחה אוטומטית',
    },
    files: {
      title: 'עץ הקבצים',
      ctrlClickLabel: 'Ctrl + לחיצה',
      ctrlClickAction: 'בחירה מרובה',
      shiftClickLabel: 'Shift + לחיצה',
      shiftClickAction: 'בחירת טווח',
      dragLabel: 'גרירה',
      dragAction: 'העברת קבצים',
      rightClickLabel: 'לחיצה ימנית',
      rightClickAction: 'תפריט הקשר (העתקה / מחיקה / שינוי שם)',
    },
    general: {
      title: 'כללי',
      devtools: 'פתיחת כלי הפיתוח (DevTools)',
      reload: 'רענון החלון',
      fullscreen: 'מסך מלא',
    },
  },
  rename: {
    title: '✏ שינוי שם שיחה · /rename',
    placeholder: 'שם השיחה',
    cancel: 'ביטול',
    save: 'שמור',
  },
  goal: {
    title: '🎯 מטרת שיחה · /goal',
    body: 'הטקסט הזה יישלח בראש כל פנייה כדי שהמודל יזכור את המטרה הכוללת. השאר ריק כדי לאפס.',
    placeholder: 'לדוגמה: לבנות צ׳אטבוט תמיכה לעברית עם RTL מלא ופונקציית הקלטה קולית',
    hint: 'Ctrl/Cmd + Enter לשמירה · Esc לסגירה',
    cancel: 'ביטול',
    save: 'שמור',
    clear: 'אפס מטרה',
  },
  branch: {
    title: '🌿 ענפי Git · /branch',
    closeAria: 'סגור',
    loading: 'טוען ענפים…',
    empty: 'לא נמצאו ענפים - האם זה repo Git תקין?',
    local: 'מקומי',
    upstreamTitle: 'מסנכרן עם {{upstream}}',
    upstreamNone: 'אין upstream',
    currentLine: 'כרגע ב-',
  },
  skills: {
    title: '🧠 Skills · /skills',
    closeAria: 'סגור',
    loading: 'טוען רשימת כישורים…',
    emptyPrefix: 'אין כישורים מותקנים. הוסף אחד ב-',
    emptySuffix: '.',
    footer: 'לחיצה תכניס /<שם> לתיבת הכתיבה. כפתור העריכה פותח את ה-SKILL.md.',
    runAria: 'הפעל /{{name}}',
    editMd: 'ערוך md',
    editMdTitle: 'פתח את SKILL.md לעריכה',
    editMdAria: 'ערוך SKILL.md של /{{name}}',
  },
  hooks: {
    title: '🪝 Hooks · /hooks',
    closeAria: 'סגור',
    loading: 'טוען הגדרות…',
    emptyHeader: 'אין hooks מוגדרים ב-',
    emptyBody: 'Hooks הם פקודות שמופעלות אוטומטית סביב פעולות claude - לפני/אחרי שימוש בכלי, התחלת סשן, סיום סשן וכו׳. הוסף שדה',
    emptyBodyAfter: 'ל-settings.json עם מבנה כמו:',
    editJson: 'ערוך JSON',
  },
  agentChoices: {
    modelInherit: 'ירושה (כמו השיחה הראשית)',
    modelSonnet: 'Sonnet (איזון מהירות/יכולת)',
    modelOpus: 'Opus (יכולת מרבית)',
    modelHaiku: 'Haiku (מהיר וזול)',
    colorNone: '-',
    colorRed: 'אדום (Red)',
    colorBlue: 'כחול (Blue)',
    colorGreen: 'ירוק (Green)',
    colorYellow: 'צהוב (Yellow)',
    colorPurple: 'סגול (Purple)',
    colorOrange: 'כתום (Orange)',
    colorPink: 'ורוד (Pink)',
    colorCyan: 'טורקיז (Cyan)',
  },
  createAgent: {
    title: '✨ סוכן חדש',
    closeAria: 'סגור',
    nameLabel: 'שם (אותיות קטנות ומקפים בלבד)',
    nameInvalid: 'שם לא תקין - אותיות קטנות, ספרות, ומקפים בלבד; חייב להתחיל באות/ספרה.',
    descriptionLabel: 'תיאור',
    descriptionHint: '- מתי claude צריך להאציל את העבודה לסוכן הזה',
    descriptionPlaceholder: 'בודק קוד מבחינת איכות, אבטחה, ומיטב הפרקטיקות',
    modelLabel: 'מודל',
    colorLabel: 'צבע (לא חובה)',
    toolsLabel: 'כלים (לא חובה - ריק = יורש את כל הכלים)',
    toolsExamples: 'דוגמאות שכיחות: Read, Write, Edit, Glob, Grep, Bash, WebFetch, WebSearch, Skill, Agent',
    systemLabel: 'הנחיות מערכת',
    systemHint: '- הנחיות הסוכן (גוף הקובץ)',
    systemPlaceholder: 'אתה סוקר קוד. כאשר אתה מופעל, נתח את הקוד וספק משוב ספציפי וניתן ליישום בנושאי איכות, אבטחה, ומיטב הפרקטיקות...',
    cancel: 'ביטול',
    save: 'צור סוכן',
    saving: 'שומר…',
  },
  agentsEditor: {
    title: '🤖 סוכנים מותאמים · /agents-editor',
    closeAria: 'סגור',
    createNew: 'צור סוכן חדש',
    yoursHeader: 'שלך (~/.claude/agents/)',
    emptyPrefix: 'אין עדיין סוכנים מותאמים שלך. השתמש בכפתור "צור סוכן חדש" למעלה, או הוסף קובץ ידני ב-',
    emptySuffix: '.',
    loading: 'טוען רשימת סוכנים…',
    liveHeader: 'פעילים בשיחה (פלאגינים / מובנים)',
    liveHint: 'סוכנים שמופיעים בהודעת ה-init של claude. שמורים לקריאה בלבד מהמודל הזה - לעריכה, השתמש בפלאגין/הסקריפט שמספק אותם.',
    footer: 'לחיצה על סוכן שלך תפתח אותו לעריכה. claude יזהה סוכנים חדשים בשיחה הבאה.',
    folderEmpty: 'התיקייה {{name}} ריקה.',
    folderReadFail: 'לא ניתן לקרוא את {{path}}: {{error}}',
  },
  plugins: {
    title: '🧩 פלאגינים מותקנים · /plugin',
    closeAria: 'סגור',
    loading: 'טוען…',
    empty: 'אין פלאגינים מותקנים.',
    openFolder: 'פתח תיקייה',
    editJson: 'ערוך JSON',
  },
  resume: {
    title: '↻ שיחות סגורות · /resume',
    closeAria: 'סגור',
    emptyTitle: 'אין עדיין שיחות בארכיון.',
    emptyHint: 'שיחות נארכבות אוטומטית כשסוגרים טאב שיש לו היסטוריה של claude.',
    loadClaudeError: 'שגיאה בטעינת סשנים מ-claude:',
    glyphArchiveHeader: 'ארכיון Glyph (היסטוריה מלאה)',
    forget: 'שכח',
    claudeNativeHeader: 'סשנים של claude (ללא היסטוריה ב-Glyph)',
    claudeNativeHint: 'סשנים שהתחלת מחוץ ל-Glyph. לחיצה תפתח טאב חדש שמשתמש ב--resume - claude יודע את ההקשר בצד שלו, אבל ההודעות הקודמות לא יוצגו ב-Glyph כי לא ראינו אותן.',
    claudeNativeLoading: 'טוען גם סשנים של claude…',
    footer: 'Resume ממשיך את אותו הסשן. Fork פותח סשן נקי עם סיכום שClaude כותב. Branch שומר את כל ההקשר אבל יוצר session ID חדש.',
    previewEmpty: '(אין הודעות משתמש)',
    forkButton: 'פתח עם סיכום',
    forkButtonTitle: 'בקש מClaude לכתוב תקציר של הסשן הזה ופתח סשן חדש לגמרי בלי ההקשר הישן.',
    forkBusy: 'מכין סיכום…',
    forkError: 'יצירת הסיכום נכשלה: {{error}}',
    forkRetry: 'נסה שוב',
    branchButton: 'ענף חדש',
    branchButtonTitle: 'פתח session ID חדש שיורש את כל ההקשר של הסשן הזה. הסשן המקורי נשאר שלם.',
    branchDisabledTitle: 'אין session ID של claude לרשומה הזו, אז אי אפשר ליצור ענף.',
  },
  fork: {
    title: '✦ סקור את סיכום ההעברה',
    intro: 'Claude כתב את הסיכום הזה של הסשן המקורי. ערוך מה שתרצה, ואז שלח כהודעה הראשונה בסשן חדש.',
    briefingLabel: 'סיכום העברה',
    sendButton: 'שלח לסשן חדש',
    sendHint: 'Ctrl+Enter',
    copyButton: 'העתק ובטל',
    regenerateButton: 'הפק מחדש',
    regenerating: 'מפיק מחדש…',
    cancelButton: 'ביטול',
    closeAria: 'סגור',
    copied: 'הועתק ללוח.',
    durationFooter: 'הסיכום הופק תוך {{seconds}} שניות עם {{model}}.',
    durationFooterDefaultModel: 'הסיכום הופק תוך {{seconds}} שניות.',
  },
  statusline: {
    closeText: 'סגור',
  },
  quickPicker: {
    closeAria: 'סגור',
    currentBadge: '✓ נוכחי',
    modelTitle: 'מודל',
    effortTitle: 'מאמץ',
    permissionsTitle: 'מצב הרשאות',
    themeTitle: 'ערכת נושא · /theme',
    themeAutoLabel: '⚙ אוטומטי',
    themeAutoDescription: 'Follows your system preference. Switches live when the OS theme changes.',
  },
  colorPicker: {
    closeAria: 'סגור',
    rgbAria: 'בורר צבע RGB',
    previewTitle: 'תצוגה מקדימה',
    quickColors: 'צבעים מהירים',
    clear: 'הסר צבע',
    cancel: 'ביטול',
    save: 'שמור',
    tabColorTitle: 'צבע השיחה - {{title}}',
  },
  fileViewer: {
    closeAria: 'סגור',
    binaryWarning: 'לא ניתן להציג את הקובץ הזה ב-Glyph - הוא ככל הנראה קובץ בינארי (לא טקסט).',
    openExternal: 'פתח באפליקציה חיצונית',
  },
  bypass: {
    title: 'הפעלת מצב Bypass Permissions',
    body1: 'במצב זה, ה-agent יבצע פעולות (הרצת פקודות, עריכת קבצים, מחיקה) ללא לבקש אישור. שגיאה אחת של ה-agent יכולה לגרום לנזק שאין ממנו דרך חזרה.',
    body2: 'להמשך, הקלד בדיוק את הטקסט הבא:',
    placeholder: 'הקלד כאן',
    cancel: 'ביטול',
    confirm: 'הפעל למרות הסיכון',
    pillLabel: 'Bypass',
    pillRevert: 'חזור',
    pillTitle: 'מצב Bypass פעיל בלשונית זו — לחץ לחזרה ל-Default',
  },
  pty: {
    closeAria: 'סגור',
    loginTitle: '🔑 התחברות לקלוד · /login',
    rewindTitle: '⏪ חזרה לנקודת ביקורת · /rewind',
    remoteTitle: '🛰️ שלט מרחוק · /remote-control',
    loginSuccess: '✓ ההתחברות הושלמה. נסה את /usage לראות את הסטטוס המעודכן.',
    rewindSuccess: '✓ /rewind הושלם. שיחות פתוחות עשויות להזדקק ל-/clear כדי להתאים את עצמן.',
    remoteSuccess: '✓ /remote-control נסגר. הסשן ממשיך לרוץ כרגיל כאן ב-Glyph.',
  },
  sidebarTree: {
    undoTitle: 'בטל (Ctrl+Z)',
    redoTitle: 'בצע שוב (Ctrl+Shift+Z / Ctrl+Y)',
    newFileTitle: 'קובץ חדש (Ctrl+Alt+N)',
    newFileShort: 'חדש',
    refreshTitle: 'רענן',
    rootLabel: 'קבצים',
    loading: 'טוען…',
    empty: '(ריק)',
  },
  // Trash confirm prompts (window.confirm in App.tsx).
  trash: {
    confirmMany: 'להעביר {{count}} פריטים לפח? אפשר לבטל עם Ctrl+Z.',
    confirmFolder: 'להעביר את התיקייה "{{name}}" לפח? אפשר לבטל עם Ctrl+Z.',
    confirmOne: 'להעביר את "{{name}}" לפח? אפשר לבטל עם Ctrl+Z.',
    confirmManyShort: 'להעביר {{count}} פריטים לפח?',
    confirmOneShort: 'להעביר את "{{name}}" לפח?',
  },
  // Tab tooltips that don't already live in chrome:tabs.*.
  tabTooltips: {
    newReply: 'תגובה חדשה',
    muted: 'השיחה הזו מושתקת',
    mutedAria: 'מושתק',
    bypass: 'מצב Bypass פעיל',
    streaming: 'Claude מגיב…',
    streamingAria: 'Claude מגיב',
  },
  // Slash-prompts that App sends as user prompts on /recap, /insights,
  // /compact, /review, /security-review. Localized so claude responds in
  // the right language.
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
}

// In-session find bar (Ctrl+F). Used by src/FindBar.tsx. Stand-alone
// namespace because the bar lives on top of the chat surface but isn't
// part of the chat bubble chrome itself.
const find = {
  // Counter strings shown next to the search input.
  counter: {
    invalid: 'ביטוי לא תקין',
    tooSlow: 'החיפוש איטי מדי - נסה ביטוי אחר',
    tooMany: 'יותר מ‑{{count}} תוצאות - צמצם את החיפוש',
    empty: 'אין תוצאות',
  },
  // ARIA + tooltips for the bar's chrome.
  ariaBar: 'חיפוש בשיחה',
  placeholder: 'חיפוש בשיחה…  (Ctrl+F)',
  peekHide: 'הסתר את רשימת התוצאות',
  peekShow: 'הצג את כל התוצאות',
  peekAria: 'הצג את כל התוצאות',
  scannedIn: 'נסרק תוך {{ms}} ms',
  prevTitle: 'תוצאה קודמת (Shift+Enter)',
  prevAria: 'תוצאה קודמת',
  nextTitle: 'תוצאה הבאה (Enter)',
  nextAria: 'תוצאה הבאה',
  caseSensitive: 'התאם רישיות (Alt+C)',
  wholeWord: 'התאם מילה שלמה (Alt+W)',
  regex: 'ביטוי רגולרי (Alt+R)',
  nikud: 'התעלם מניקוד (Alt+N)',
  closeTitle: 'סגור (Esc)',
  closeAria: 'סגור חיפוש',
  peekListAria: 'כל התוצאות',
  // Result-row badges identifying each match's source field. Kept short
  // so the snippet line still has room.
  badges: {
    user: 'אתה',
    thinking: 'חשיבה',
    notice: 'הודעה',
    tool: 'כלי',
    toolInput: 'כלי·קלט',
    toolOutput: 'כלי·פלט',
    diffCommand: 'diff·פקודה',
    shellCommand: 'shell·פקודה',
    attachmentName: 'קובץ',
  },
}

const heFull = {
  ...he,
  modals,
  find,
}

export default heFull
export type HeResources = typeof heFull
