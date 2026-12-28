// The list of every section and row on the settings page (docs/settings-plan.md, section 7): what
// Contents, search on the page, the command bar and `pompom settings show <words>` all read. Data
// only, importing nothing, so the web app reads the same file. The page draws each row's title and
// description from here by id; its controls stay the page's own code.

/**
 * The seven groups, from the most often and most personal to the rarest (docs/settings-order-plan.md,
 * section 4): Writing (how notes look, help while typing); Privacy (which notes are private, who may
 * read them, what has left this computer); Model (the key, the model, its cost, search by meaning);
 * Connected apps; Bringing notes in; Your computer (its window, Markdown files, reminders); About
 * Pompom (the version, updates, a report). `words` are matched like the title, never shown: both
 * groups that came from General (until 7 December 2026) still answer its old name.
 */
export const GROUPS = [
  { id: "writing", title: "Writing", zh: "写作", words: [] },
  { id: "privacy", title: "Privacy", zh: "隐私", words: [] },
  { id: "model", title: "Model", zh: "模型", words: [] },
  { id: "apps", title: "Connected apps", zh: "已连接的应用", words: [] },
  { id: "bringing-in", title: "Bringing notes in", zh: "导入笔记", words: [] },
  { id: "general", title: "Your computer", zh: "你的电脑", words: ["General", "通用设置"] },
  { id: "about", title: "About Pompom", zh: "关于 Pompom", words: ["General", "通用设置"] },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

/**
 * What a row touches, for the command bar's allow-list (section 4): a row with any of these never
 * flips from the bar. "update-check" is the one network use the bar may switch.
 */
export type Touches =
  | "private"
  | "network"
  | "update-check"
  | "key"
  | "program"
  | "import"
  | "piece";

/** When a section or row is there at all; absent ones are named when a search finds only them. */
export interface Shows {
  /** The preview piece it belongs to, by its name in features.ts (a unit test checks the name). */
  piece?: string;
  /** Only on a Mac. */
  mac?: true;
  /** Only on Linux and Windows. */
  notMac?: true;
  /** Only in an install that updates itself, not a development copy. */
  ownInstall?: true;
}

interface EntryWords {
  /** Unique across the page; `#/settings/<id>` lands on it. */
  id: string;
  /** A row's section; absent on a section. */
  section?: string;
  title: string;
  /** One line saying what it does. */
  description: string;
  /** A sentence more in that line on a Mac, for what is true there alone (or checked there alone). */
  onMac?: string;
  /** Its Chinese name. */
  zh: string;
  /** The words people use for it, English and Chinese (matched, never shown). */
  words: string[];
  /** Its buttons' words, matched by search. */
  buttons?: string[];
  /** Where its value is kept: a noun phrase, or `pompom.yaml · key`; the row says it as a sentence. */
  keptIn?: string;
  /**
   * The terminal's command to change it, exactly as the CLI takes it; "here" when it is deliberately
   * changed only in Settings (grants, a program's Private access, the key).
   */
  change?: string | "here";
  /** The command that reads its value. */
  read?: string;
  shows?: Shows;
  /** What a search says when the words name only this, and it is not on this computer. */
  absent?: string;
  /** The command bar may flip it (section 4). Off unless set. */
  flip?: true;
  touches?: Touches[];
}

export type SettingEntry = EntryWords &
  ({ kind: "section" | "row"; group: GroupId } | { kind: "needs"; group?: never });

const SPELLING_ABSENT = "Spelling is switched off on this computer.";
const AT_HAND_ABSENT = "At hand is switched off on this computer.";

/** Every section and its rows, in the page's order. */
export const CATALOGUE: readonly SettingEntry[] = [
  {
    id: "needs",
    kind: "needs",
    title: "Needs you",
    description: "What needs your answer, and anything worth knowing.",
    zh: "需要你处理",
    words: ["needs you", "waiting", "attention", "fix", "需要", "待处理"],
    read: "settings needs",
  },
  // Writing
  {
    id: "appearance",
    kind: "section",
    group: "writing",
    title: "Appearance",
    description: "How Pompom looks.",
    zh: "外观",
    // A section's words match every row in it: only words for the whole section. Dark and light
    // name the theme alone, so they are the theme's (深色模式 never offers Dim the rest).
    words: ["look", "looks", "display", "样子", "显示"],
  },
  {
    id: "theme",
    kind: "row",
    group: "writing",
    section: "appearance",
    title: "Theme",
    description: "Light, dark, or the same as your computer.",
    zh: "主题",
    words: [
      "dark",
      "light",
      "dark mode",
      "light mode",
      "night",
      "colour scheme",
      "color scheme",
      "深色",
      "浅色",
      "夜间",
      "深色模式",
      "浅色模式",
      "夜间模式",
    ],
    buttons: ["Follow the computer", "Light", "Dark"],
    keptIn: "pompom.yaml · theme",
    change: "pompom settings set theme system|light|dark",
    read: "settings show",
    flip: true,
  },
  {
    id: "dim-the-rest",
    kind: "row",
    group: "writing",
    section: "appearance",
    title: "Dim the rest",
    description:
      "While you type, everything but the paragraph you are in fades, and your line stays at the same place on screen.",
    zh: "淡化其余",
    words: ["focus", "typewriter", "fade", "专注", "打字机"],
    keptIn: "pompom.yaml · dim_the_rest",
    change: "pompom settings set dim_the_rest on|off",
    read: "settings show",
    flip: true,
  },
  {
    id: "spelling",
    kind: "section",
    group: "writing",
    title: "Spelling",
    description: "Spell check, typo fixes and word suggestions as you type.",
    zh: "拼写",
    words: ["typos", "spellcheck", "拼写检查", "错别字"],
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
  },
  {
    id: "check-spelling",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "Check spelling",
    description:
      "Words that may be misspelt get a faint dotted underline. Right-click one (or press Cmd-;) for suggestions. Words already in your notes are never underlined.",
    zh: "拼写检查",
    words: ["typos", "spellcheck", "misspelt", "misspelled", "错别字"],
    keptIn: "pompom.yaml · spelling",
    change: "pompom settings set spelling on|off",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    flip: true,
  },
  {
    id: "fix-typos",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "Fix clear typos as I type",
    description:
      "Fixes common slips like “teh” when you finish the word. Press Backspace or Cmd-Z to undo the fix.",
    zh: "自动纠错",
    words: ["autocorrect", "typos", "slips", "纠错", "错别字"],
    keptIn: "pompom.yaml · fix_typos",
    change: "pompom settings set fix_typos on|off",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    flip: true,
  },
  {
    id: "complete-words",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "Complete words",
    description:
      "When you pause in a long word, the rest of it is suggested in blue, from your own words first. Press Tab to accept.",
    zh: "自动补全",
    words: ["autocomplete", "completion", "suggestions", "补全"],
    keptIn: "pompom.yaml · complete_words",
    change: "pompom settings set complete_words on|off",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    flip: true,
  },
  {
    id: "complete-phrases",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "Suggest next words",
    description:
      "Suggests the next word in blue when your notes often go on that way, like “policy” after “climate change”. Press Tab to accept.",
    zh: "短语补全",
    words: ["next word", "phrases", "predict", "短语", "下一个词"],
    keptIn: "pompom.yaml · complete_phrases",
    change: "pompom settings set complete_phrases on|off",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    flip: true,
  },
  {
    id: "complete-pinyin",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "Chinese names from Pinyin",
    description:
      "Type a name from your notes in Pinyin, like “ywj” or “yewenjie”, without a Chinese input method, and 叶文洁 is suggested in blue. Press Tab to accept.",
    zh: "拼音补全",
    words: ["pinyin", "chinese names", "initials", "拼音", "人名"],
    keptIn: "pompom.yaml · complete_pinyin",
    change: "pompom settings set complete_pinyin on|off",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    flip: true,
  },
  {
    id: "english",
    kind: "row",
    group: "writing",
    section: "spelling",
    title: "English spelling",
    description:
      "Which spelling suggestions use. Both British and American spellings are always accepted.",
    zh: "英式或美式拼写",
    words: ["british", "american", "colour", "color", "英式", "美式"],
    buttons: ["British (colour)", "American (color)"],
    keptIn: "pompom.yaml · english",
    change: "pompom settings set english british|american",
    read: "settings show",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
  },
  {
    id: "dictionary",
    kind: "section",
    group: "writing",
    title: "Your dictionary",
    description: "Words you told Pompom are spelt correctly.",
    zh: "词典",
    words: ["dictionary", "words", "add to dictionary", "词库", "单词"],
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
  },
  {
    id: "dictionary-words",
    kind: "row",
    group: "writing",
    section: "dictionary",
    title: "Words you added",
    description:
      "To add a word, right-click it where it is underlined and choose Add to dictionary.",
    zh: "我的词典",
    words: ["dictionary", "add to dictionary", "词典", "词库"],
    buttons: ["Remove"],
    keptIn: "Private/dictionary.txt",
    change: "pompom spell remove <word>",
    read: "spell dictionary",
    shows: { piece: "spelling" },
    absent: SPELLING_ABSENT,
    touches: ["private"],
  },

  // Privacy
  {
    id: "private-tags",
    kind: "section",
    group: "privacy",
    title: "Private tags",
    description: "Make a note private with a tag, wherever it is.",
    zh: "私密标签",
    words: ["private", "privacy", "secret", "hide", "私密", "隐私", "隐藏"],
    touches: ["private"],
  },
  {
    id: "private-tag-list",
    kind: "row",
    group: "privacy",
    section: "private-tags",
    title: "Tags that make a note private",
    description:
      "A note with any of these tags is private, just like a note in the Private folder.",
    zh: "私密标签",
    words: ["private", "privacy", "secret", "hide", "私密", "隐私", "隐藏"],
    buttons: ["Save"],
    keptIn: "pompom.yaml · private_tags",
    // A placeholder, never an example: run as copied, examples would replace the tags in force.
    change: 'pompom settings set private_tags "<#tag, #tag>"',
    read: "settings show",
    touches: ["private"],
  },
  {
    id: "private-access",
    kind: "section",
    group: "privacy",
    title: "Who sees Private notes",
    description: "Choose what, besides Pompom, may read your Private notes.",
    zh: "谁能看到私密笔记",
    words: ["private", "privacy", "secret", "access", "grant", "私密", "隐私", "权限"],
    touches: ["private"],
  },
  {
    id: "terminal-private",
    kind: "row",
    group: "privacy",
    section: "private-access",
    title: "Let the terminal see Private notes",
    description:
      "This includes scripts and AI agents you run in a terminal. Anything they read may be sent to their AI provider.",
    zh: "终端查看私密笔记",
    words: ["terminal", "command line", "cli", "shell", "private", "终端", "命令行", "私密"],
    keptIn: "this computer's own settings, outside the vault",
    change: "here",
    read: "grant status",
    touches: ["private"],
  },
  {
    id: "app-private",
    kind: "row",
    group: "privacy",
    section: "private-access",
    title: "Apps that see Private notes",
    description: "Allow Private notes for each connected app separately.",
    zh: "应用查看私密笔记",
    words: ["private", "app", "program", "client", "私密", "应用"],
    keptIn: "this computer's own settings, outside the vault",
    change: "here",
    read: "client list",
    touches: ["private", "program"],
  },

  {
    id: "screenshots",
    kind: "section",
    group: "privacy",
    title: "Screenshots",
    description:
      "Pompom reads the text in your screenshots, on this computer, so search can find it. Nothing is sent anywhere unless you ask.",
    zh: "截图",
    words: ["screenshot", "picture", "cloud", "claude", "ask", "截图", "图片", "云"],
    shows: { piece: "capture" },
    absent: "Captures are switched off on this computer.",
    touches: ["private", "network"],
  },
  {
    id: "screenshots-to-cloud",
    kind: "row",
    group: "privacy",
    section: "screenshots",
    title: "Let Ask Pompom use text from screenshots",
    description:
      "When it helps answer a question, Claude may see text from your screenshots and scanned pages. Text from private ones is never sent.",
    zh: "问答可用截图文字",
    words: [
      "screenshot",
      "screenshots",
      "picture",
      "scanned",
      "cloud",
      "claude",
      "ask",
      "截图",
      "扫描",
      "云",
    ],
    keptIn: "pompom.yaml · screenshots_to_cloud",
    change: "pompom settings set screenshots_to_cloud on|off",
    read: "settings show",
    shows: { piece: "capture" },
    absent: "Captures are switched off on this computer.",
    touches: ["private", "network"],
  },

  {
    id: "picture-words",
    kind: "section",
    group: "privacy",
    title: "Words in pictures",
    description:
      "Pompom reads the text in your pictures, on this computer, so search finds it and private text stays private.",
    zh: "图片中的文字",
    words: [
      "picture",
      "pictures",
      "screenshot",
      "read",
      "reader",
      "scanned",
      "图片",
      "文字",
      "读取",
    ],
    touches: ["private"],
  },
  {
    id: "picture-reader",
    kind: "row",
    group: "privacy",
    section: "picture-words",
    title: "Picture reader",
    description: "Whether this computer can read text in pictures, and if not, why.",
    zh: "图片读取器",
    words: ["reader", "picture", "read", "wall", "model", "读取器", "图片", "模型"],
    buttons: ["Try again"],
    read: "picture reader",
    change: "pompom picture reader-again",
    touches: ["private"],
  },
  {
    id: "remembered",
    kind: "section",
    group: "privacy",
    title: "Remembered on this computer",
    description: "Kept only on this computer, to suggest what you may want next.",
    zh: "在这台电脑上记住的内容",
    words: ["remember", "history", "recent", "opened", "记住", "历史", "最近"],
    shows: { piece: "at-hand" },
    absent: AT_HAND_ABSENT,
  },
  {
    id: "at-hand-remember",
    kind: "row",
    group: "privacy",
    section: "remembered",
    title: "Remember what you open",
    description:
      "Pompom remembers the notes you open for 30 days, on this computer only, to suggest notes on Desk, the first tab of the left column. Off: Desk's Recent lists your latest edits.",
    zh: "记住打开过的内容",
    words: [
      "at hand",
      "recent",
      "history",
      "opened",
      "often next",
      "forget",
      "最近",
      "历史",
      "常用",
    ],
    buttons: ["Clear"],
    keptIn: "pompom.yaml · at_hand_remember",
    change: "pompom settings set at_hand_remember on|off",
    read: "settings show",
    shows: { piece: "at-hand" },
    absent: AT_HAND_ABSENT,
  },
  {
    id: "calls",
    kind: "section",
    group: "privacy",
    title: "Recent calls",
    description:
      "Everything Pompom sent over the internet, or tried to: questions to Claude, web pages it fetched, update checks and downloads.",
    zh: "最近的调用",
    words: ["log", "history", "calls", "调用", "记录"],
  },
  {
    id: "call-log",
    kind: "row",
    group: "privacy",
    section: "calls",
    title: "What Pompom sent",
    description:
      "Each question lists the notes it used, never their text. Web pages and Pompom's sites show only the site. Not listed: what connected apps send on, or your computer's own syncing.",
    zh: "调用记录",
    words: ["log", "history", "记录", "outbound", "sent", "network", "web", "网络"],
    buttons: ["Show all", "Clear"],
    keptIn: "Pompom's cache, outside the vault",
    read: "calls list",
  },

  // Model
  {
    id: "key",
    kind: "section",
    group: "model",
    title: "API key",
    description: "Ask Pompom needs your own Anthropic API key to reach Claude.",
    zh: "密钥",
    words: ["api", "anthropic", "api key", "claude", "密钥", "钥匙"],
    touches: ["key", "network"],
  },
  {
    id: "api-key",
    kind: "row",
    group: "model",
    section: "key",
    title: "Anthropic API key",
    description:
      "Saved in your computer's secure password store and never shown again. Private notes are never sent to Claude.",
    zh: "API 密钥",
    words: ["api", "anthropic", "claude", "key", "密钥"],
    buttons: ["Save key", "Check key", "Remove key"],
    keptIn: "the system's secret store",
    change: "here",
    read: "provider status",
    touches: ["key", "network"],
  },
  {
    id: "answers",
    kind: "section",
    group: "model",
    title: "Answer model",
    description: "Which Claude model answers your questions.",
    zh: "回答的模型",
    words: ["ask", "answer", "sonnet", "opus", "haiku", "claude", "问答"],
  },
  {
    id: "answer-model",
    kind: "row",
    group: "model",
    section: "answers",
    title: "Model for Ask Pompom",
    description: "Sonnet is the default. Opus costs about twice as much, and Haiku the least.",
    zh: "回答模型",
    words: ["ask", "sonnet", "opus", "haiku", "claude", "模型"],
    keptIn: "pompom.yaml · ask_model",
    change: "pompom settings set ask_model <model>",
    read: "settings show",
  },
  {
    id: "cost",
    kind: "section",
    group: "model",
    title: "This month's cost",
    description: "Roughly what Ask Pompom has cost this month.",
    zh: "本月费用",
    words: ["cost", "spend", "price", "bill", "usage", "费用", "花费", "价格"],
  },
  {
    id: "month-cost",
    kind: "row",
    group: "model",
    section: "cost",
    title: "This month",
    description: "Added up from each answer. Calls whose cost is not known are counted separately.",
    zh: "本月",
    words: ["cost", "spend", "dollars", "usage", "费用", "花费"],
    keptIn: "Pompom's cache, outside the vault",
    read: "provider status",
  },
  {
    id: "meaning",
    kind: "section",
    group: "model",
    title: "Search by meaning (suggested)",
    description:
      "Let Pompom understand what your notes mean, not just their words, in any language: better search, Related notes and answers from Ask Pompom.",
    zh: "按意思搜索（建议）",
    words: [
      "meaning",
      "suggested",
      "建议",
      "semantic",
      "languages",
      "chinese",
      "bge",
      "embedding",
      "意思",
      "语义",
      "语言",
    ],
    shows: { piece: "search-meaning" },
    absent: "Search by meaning is switched off on this computer.",
  },
  {
    id: "meaning-file",
    kind: "row",
    group: "model",
    section: "meaning",
    title: "Meaning model",
    // The size as `recordMB(BGE_M3)` gives it (checked by a test).
    description: "One-time download of a 585 MB model file; it runs on this computer.",
    zh: "按意思搜索的模型文件",
    words: ["file", "model", "download", "get", "remove", "文件", "模型", "下载"],
    buttons: ["Download", "Stop", "Remove"],
    keptIn: "This computer's Pompom folder, models",
    change: "pompom meaning get",
    read: "meaning status",
    shows: { piece: "search-meaning" },
    absent: "Search by meaning is switched off on this computer.",
    touches: ["network"],
  },

  // Connected apps
  {
    id: "apps-list",
    kind: "section",
    group: "apps",
    title: "Apps and programs",
    description: "Apps that can use your notes, and what each may do.",
    zh: "应用和程序",
    words: ["connect", "mcp", "client", "token", "agent", "连接", "客户端", "代理"],
    touches: ["program"],
  },
  {
    id: "claude-desktop",
    kind: "row",
    group: "apps",
    section: "apps-list",
    title: "Claude Desktop",
    description:
      "Lets Claude Desktop search and read your notes (not private ones) and save new notes marked as its own.",
    zh: "Claude 桌面版",
    words: ["claude", "anthropic", "desktop", "mcp", "连接"],
    buttons: ["Connect Claude Desktop", "Disconnect Claude Desktop"],
    keptIn: "Claude Desktop's own settings",
    change: "pompom claude-desktop connect",
    read: "claude-desktop status",
    touches: ["program"],
  },
  {
    id: "codex",
    kind: "row",
    group: "apps",
    section: "apps-list",
    title: "Codex",
    // ChatGPT's Mac app reads Codex's own settings (checked by hand on 9 November 2026): its
    // Work reaches Pompom and its Chat does not (11 December 2026; docs/chatbot-bridge-plan.md, 4.2).
    // Windows and Linux say nothing of ChatGPT until it is checked there.
    description:
      "Lets Codex search and read your notes (not private ones) and save new notes marked as its own.",
    onMac: "In ChatGPT's Mac app, use Work; Chat can't reach your notes.",
    zh: "Codex",
    words: ["codex", "openai", "mcp", "chatgpt", "work", "连接"],
    buttons: ["Connect Codex", "Disconnect Codex"],
    keptIn: "Codex's own settings",
    change: "pompom codex connect",
    read: "codex status",
    touches: ["program"],
  },
  {
    id: "antigravity",
    kind: "row",
    group: "apps",
    section: "apps-list",
    title: "Antigravity",
    // Google's desktop app and its terminal program, agy, share one connection (24 November
    // 2026: in place of Gemini CLI).
    description:
      "Lets Antigravity search and read your notes (not private ones) and save new notes marked as its own. The desktop app and agy, its command line: one connection for both.",
    zh: "Antigravity",
    words: ["antigravity", "agy", "gemini", "google", "mcp", "连接"],
    buttons: ["Connect Antigravity", "Disconnect Antigravity"],
    keptIn: "Antigravity's own settings",
    change: "pompom antigravity connect",
    read: "antigravity status",
    touches: ["program"],
  },
  {
    id: "programs",
    kind: "row",
    group: "apps",
    section: "apps-list",
    title: "Other programs that can reach your notes",
    description:
      "Programs you connected from the terminal, and any that asked by themselves. One that asks can do nothing until you approve it. For each you see what it may do, when it was last used, and its recent calls: when, which command, and how it ended. Private notes stay hidden unless you allow them under Apps that see Private notes. Remove access stops it at once.",
    zh: "其他可以访问笔记的程序",
    words: ["client", "claude code", "token", "approve", "revoke", "客户端", "批准", "撤销"],
    buttons: ["Approve", "Deny", "Remove access", "Recent calls"],
    keptIn: "this computer's own settings, outside the vault",
    change: "here",
    read: "client list",
    touches: ["program"],
  },

  // Bringing notes in
  {
    id: "import",
    kind: "section",
    group: "bringing-in",
    title: "Import your notes",
    description:
      "Bring in notes from another app. Pompom works from a copy and leaves the originals as they are.",
    zh: "导入笔记",
    words: ["import", "obsidian", "notion", "move in", "copy", "导入", "迁移"],
    touches: ["import"],
  },
  {
    id: "import-notes",
    kind: "row",
    group: "bringing-in",
    section: "import",
    title: "Import from another notebook",
    description: "You see what will come in before anything is copied.",
    zh: "从其他笔记本导入",
    words: ["obsidian", "notion", "markdown", "export", "导入", "迁移"],
    buttons: ["Past imports"],
    change: "pompom import <folder>",
    read: "import status",
    touches: ["import"],
  },
  // The example notes a new vault starts with (docs/examples-day0-plan.md, step 4).
  {
    id: "examples",
    kind: "section",
    group: "bringing-in",
    title: "Example notes",
    description: "A new vault starts with notes in Examples that show what Pompom can do.",
    zh: "示例笔记",
    words: ["examples", "example notes", "sample notes", "示例", "样例"],
    shows: { piece: "examples-remove" },
    absent: "If this vault has example notes, delete the Examples folder in Files to remove them.",
  },
  {
    id: "examples-remove",
    kind: "row",
    group: "bringing-in",
    section: "examples",
    title: "Remove the examples",
    description:
      "Moves the examples you have not changed or linked to the trash, in one step you can undo.",
    zh: "移除示例",
    words: ["remove", "delete", "clear", "删除", "移除"],
    buttons: ["Remove the examples", "Undo"],
    change: "pompom examples remove",
    read: "examples remove --preview",
    shows: { piece: "examples-remove" },
    absent: "If this vault has example notes, delete the Examples folder in Files to remove them.",
  },
  {
    id: "captures",
    kind: "section",
    group: "bringing-in",
    title: "Captures",
    description: "What you capture from the screen lands in Captures, ready to save or discard.",
    zh: "捕获",
    words: ["capture", "captures", "screen capture", "捕获", "截屏"],
    shows: { piece: "capture", mac: true },
    absent: "Capturing the screen is not on this computer.",
  },
  {
    id: "capture-key",
    kind: "row",
    group: "bringing-in",
    section: "captures",
    title: "Key for capturing the screen",
    description:
      "Press it in any app to capture what is in front. If another app uses the same key, both answer it: choose another here.",
    zh: "捕获屏幕的快捷键",
    words: ["key", "shortcut", "hotkey", "screenshot", "快捷键", "截图"],
    buttons: ["Change", "Turn off", "Turn on"],
    keptIn: "Pompom's settings for this computer",
    change: "pompom capture key <key>",
    read: "capture key",
    shows: { piece: "capture", mac: true },
    absent: "Capturing the screen is not on this computer.",
  },
  {
    id: "captures-copy",
    kind: "row",
    group: "bringing-in",
    section: "captures",
    title: "Always copy captures",
    description:
      "Each screen capture is copied too, ready to paste. When this is off, hold Control with the key to copy just one.",
    zh: "总是复制捕获的图片",
    words: ["copy", "clipboard", "paste", "screenshot", "复制", "剪贴板", "粘贴", "截图"],
    keptIn: "pompom.yaml · captures_copy",
    change: "pompom settings set captures_copy on|off",
    read: "settings show",
    shows: { piece: "capture", mac: true },
    absent: "Capturing the screen is not on this computer.",
  },

  // Your computer (the group id stays "general": anchors and links keep working)
  {
    id: "notifications",
    kind: "section",
    group: "general",
    title: "Notifications",
    description:
      "A task with a time reminds you at that time, and stays in the bell until you deal with it.",
    zh: "通知",
    words: ["reminders", "alerts", "bell", "提醒", "通知"],
  },
  {
    id: "notifications-switch",
    kind: "row",
    group: "general",
    section: "notifications",
    title: "Remind me with notifications",
    description: "Show reminders as notifications. Off: they still appear in Today and the bell.",
    zh: "用通知提醒我",
    words: ["reminders", "alerts", "提醒"],
    keptIn: "pompom.yaml · notifications",
    change: "pompom settings set notifications on|off",
    read: "reminders",
  },
  {
    id: "morning-notice",
    kind: "row",
    group: "general",
    section: "notifications",
    title: "Morning notice",
    description: "Each morning, one notification listing today's tasks that have no time.",
    zh: "早晨提醒",
    words: ["morning", "all-day", "untimed", "daily summary", "早上", "全天", "今天的任务"],
    keptIn: "pompom.yaml · morning_notice",
    change: "pompom settings set morning_notice 09:00|off",
    read: "settings show",
  },
  {
    id: "notifier",
    kind: "row",
    group: "general",
    section: "notifications",
    title: "Pompom's notifier",
    description:
      "A small helper that shows reminders under Pompom's name, with Done, Snooze and Tomorrow buttons.",
    zh: "Pompom 通知程序",
    words: ["notifier", "mac", "notification centre", "notification center", "通知中心"],
    buttons: [
      "Install Pompom's notifier",
      "Send a test notification",
      "Open notification settings",
    ],
    change: "pompom notifier install",
    read: "notifier status",
    shows: { mac: true },
    absent: "Pompom's notifier is for the Mac.",
  },
  {
    id: "app-window",
    kind: "section",
    group: "general",
    title: "Pompom as an app",
    description: "Use Pompom in its own window, like your other apps.",
    zh: "作为应用",
    words: ["app", "window", "install", "应用", "窗口"],
    shows: { piece: "dock-app" },
    absent: "Installing Pompom as an app is switched off on this computer.",
  },
  {
    id: "install-app",
    kind: "row",
    group: "general",
    section: "app-window",
    title: "Install Pompom as an app",
    description:
      "Adds Pompom to your apps, in its own window. Markdown files you open with Pompom open there too.",
    zh: "将 Pompom 安装为应用",
    words: [
      "install",
      "app",
      "window",
      "start menu",
      "taskbar",
      "applications",
      "dock",
      "chrome",
      "edge",
      "pwa",
      "安装",
      "应用",
      "窗口",
      "开始菜单",
      "任务栏",
    ],
    buttons: ["Install Pompom as an app"],
    keptIn: "your browser, which installs it and can remove it",
    change: "here",
    shows: { piece: "dock-app" },
    absent: "Installing Pompom as an app is switched off on this computer.",
  },
  {
    id: "markdown-files",
    kind: "section",
    group: "general",
    title: "Markdown files",
    description:
      "Open Markdown files from anywhere on your computer; changes are saved to the same file.",
    zh: "Markdown 文件",
    words: ["markdown", "md", "outside", "opened", "外部", "打开"],
    shows: { piece: "opened-files" },
    absent: "Opening Markdown files from outside the vault is switched off on this computer.",
  },
  {
    id: "default-app",
    kind: "row",
    group: "general",
    section: "markdown-files",
    title: "Open Markdown files with Pompom",
    description: "Make Pompom the app that opens Markdown files when you double-click them.",
    zh: "用 Pompom 打开 Markdown 文件",
    words: [
      "default app",
      "double-click",
      "double click",
      "finder",
      "file manager",
      "open with",
      "默认应用",
      "双击",
    ],
    buttons: ["Use Pompom", "Use the earlier app again", "Open Settings"],
    keptIn: "this computer's records, outside the vault",
    change: "pompom default-app set",
    read: "default-app status",
    // On Windows the button opens Windows' own Settings, the only place a default is chosen there.
    shows: { piece: "opened-files" },
    absent: "Opening Markdown files from outside the vault is switched off on this computer.",
    touches: ["program"],
  },
  {
    id: "opened-grants",
    kind: "row",
    group: "general",
    section: "markdown-files",
    title: "Files and folders outside the vault",
    description:
      "Outside the vault, Pompom can open only these. Close one, or all, to take their access away.",
    zh: "已打开的文件和文件夹",
    words: [
      "grant",
      "access",
      "close",
      "close all",
      "folder",
      "file",
      "授权",
      "访问",
      "关闭",
      "全部关闭",
      "文件夹",
    ],
    buttons: ["Close", "Close all"],
    keptIn: "this computer's own settings, outside the vault",
    change: "pompom opened close <id>, or --all",
    read: "opened list",
    shows: { piece: "opened-files" },
    absent: "Opening Markdown files from outside the vault is switched off on this computer.",
  },
  // About Pompom
  {
    id: "version",
    kind: "section",
    group: "about",
    title: "Version",
    description: "Which version of Pompom you have.",
    zh: "版本",
    words: ["version", "about", "release", "版本", "关于"],
  },
  {
    id: "version-number",
    kind: "row",
    group: "about",
    section: "version",
    title: "Pompom's version",
    description: "The version running on this computer.",
    zh: "版本号",
    words: ["version", "about", "release", "版本"],
    read: "update status",
  },
  {
    id: "updates",
    kind: "section",
    group: "about",
    title: "Updates",
    description: "Pompom updates itself when your notes are saved and you are not typing.",
    zh: "更新",
    words: ["update", "upgrade", "new version", "升级", "新版本"],
    shows: { ownInstall: true },
    absent: "Updates are for an installed Pompom; this copy is for development.",
    touches: ["update-check"],
  },
  {
    id: "keep-updated",
    kind: "row",
    group: "about",
    section: "updates",
    title: "Keep Pompom up to date",
    description: "Checks once a day for a new version. Nothing else is sent.",
    zh: "自动更新",
    words: ["update", "upgrade", "auto update", "升级", "更新"],
    keptIn: "this computer's install, outside the vault",
    change: "pompom update set --on",
    read: "update status",
    shows: { ownInstall: true },
    absent: "Updates are for an installed Pompom; this copy is for development.",
    flip: true,
    touches: ["update-check"],
  },
  {
    id: "feedback",
    kind: "section",
    group: "about",
    title: "Feedback",
    description: "Pompom never sends reports by itself. Copy one and send it yourself.",
    zh: "反馈",
    words: ["bug", "report", "problem", "help", "反馈", "问题", "报告"],
  },
  {
    id: "feedback-report",
    kind: "row",
    group: "about",
    section: "feedback",
    title: "A report about this setup",
    description: "Only versions, counts and settings: no note text, note names or file paths.",
    zh: "设置报告",
    words: ["bug", "report", "doctor", "反馈", "报告"],
    buttons: ["Copy report", "Open the feedback form"],
    read: "doctor --public",
  },
];

/** An entry by id. */
export const settingById = (id: string): SettingEntry | undefined =>
  CATALOGUE.find((e) => e.id === id);

/** A group's sections, in the page's order. */
export const sectionsOf = (group: GroupId): SettingEntry[] =>
  CATALOGUE.filter((e) => e.kind === "section" && e.group === group);

/** A section's rows, in the page's order. */
export const rowsOf = (section: string): SettingEntry[] =>
  CATALOGUE.filter((e) => e.kind === "row" && e.section === section);

/** The line a row shows on this computer. */
export const lineOf = (e: SettingEntry, mac: boolean): string =>
  mac && e.onMac ? `${e.description} ${e.onMac}` : e.description;

/** Whether an entry is there, given what this computer has. */
export function present(
  entry: SettingEntry,
  here: {
    pieces: Partial<Record<string, boolean>>;
    mac: boolean;
    ownInstall: boolean;
  },
): boolean {
  const s = entry.shows;
  if (!s) return true;
  if (s.piece && here.pieces[s.piece] !== true) return false;
  if (s.mac && !here.mac) return false;
  if (s.notMac && here.mac) return false;
  if (s.ownInstall && !here.ownInstall) return false;
  return true;
}
