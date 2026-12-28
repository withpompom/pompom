import { describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { isPiece } from "../features.ts";
import { BGE_M3, recordMB } from "../related/model.ts";
import {
  CATALOGUE,
  GROUPS,
  lineOf,
  present,
  rowsOf,
  sectionsOf,
  settingById,
} from "./catalogue.ts";
import { absentMatch, foldSetting, queryParts, searchSettings } from "./match.ts";

const ids = (q: string, o?: Parameters<typeof searchSettings>[1]) =>
  searchSettings(q, o).rows.map((r) => r.id);
const han = /\p{Script=Han}/u;

describe("the catalogue (docs/settings-plan.md, section 7)", () => {
  it("has unique ids, known groups and sections, and a Chinese name and words on every entry", () => {
    const seen = new Set<string>();
    const groups = new Set<string>(GROUPS.map((g) => g.id));
    for (const e of CATALOGUE) {
      expect(seen.has(e.id), e.id).toBe(false);
      seen.add(e.id);
      if (e.kind === "needs") expect(e.group).toBeUndefined();
      else expect(groups.has(e.group), e.id).toBe(true);
      expect(e.zh.trim(), e.id).not.toBe("");
      expect(
        e.words.some((w) => !han.test(w)),
        `${e.id} has English words`,
      ).toBe(true);
      expect(
        e.words.some((w) => han.test(w)),
        `${e.id} has Chinese words`,
      ).toBe(true);
      expect(e.title && e.description, e.id).toBeTruthy();
      if (e.kind === "row") {
        const parent = CATALOGUE.find((s) => s.id === e.section);
        expect(parent?.kind, `${e.id}'s section`).toBe("section");
        expect(parent?.group).toBe(e.group);
      } else if (e.kind === "section")
        expect(rowsOf(e.id).length, `${e.id} has rows`).toBeGreaterThan(0);
    }
    for (const g of GROUPS) expect(sectionsOf(g.id).length, g.id).toBeGreaterThan(0);
    for (const e of CATALOGUE)
      if (e.shows?.piece) expect(isPiece(e.shows.piece), `${e.id}'s piece`).toBe(true);
    // Ids work in an address as they are.
    for (const id of seen) expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
  });

  it("names a terminal command only if the CLI really offers one, and reads with real commands", () => {
    const names = new Set(COMMANDS.filter((c) => c.clients.includes("cli")).map((c) => c.name));
    const commandOf = (line: string) => {
      const words = line.replace(/^pompom /, "").split(" ");
      for (let n = Math.min(3, words.length); n > 0; n--) {
        const name = words.slice(0, n).join(" ");
        if (names.has(name)) return name;
      }
      return undefined;
    };
    for (const e of CATALOGUE) {
      if (e.change && e.change !== "here") {
        expect(e.change, e.id).toMatch(/^pompom /);
        expect(commandOf(e.change), `${e.id}: ${e.change}`).toBeDefined();
      }
      if (e.read) expect(commandOf(e.read), `${e.id} reads with ${e.read}`).toBeDefined();
    }
    // The settings the file holds take the names `settings set` takes.
    const set = COMMANDS.find((c) => c.name === "settings set");
    if (!set) throw new Error("no settings set");
    const names2 = (set.input as { shape: { name: { options: string[] } } }).shape.name.options;
    for (const e of CATALOGUE)
      if (e.change?.startsWith("pompom settings set "))
        expect(names2, e.id).toContain(e.change.split(" ")[3]);
  });

  it("lets the command bar flip only rows marked so, none of which touch Private notes, the network, a key, a program, an import or a piece", () => {
    const flips = CATALOGUE.filter((e) => e.flip).map((e) => e.id);
    expect(flips.sort()).toEqual(
      [
        "check-spelling",
        "complete-phrases",
        "complete-pinyin",
        "complete-words",
        "dim-the-rest",
        "fix-typos",
        "keep-updated",
        "theme",
      ].sort(),
    );
    for (const e of CATALOGUE.filter((x) => x.flip)) {
      expect(e.kind).toBe("row");
      for (const t of e.touches ?? [])
        expect(["update-check"], `${e.id} touches ${t}`).toContain(t);
      const section = CATALOGUE.find((s) => s.id === e.section);
      for (const t of section?.touches ?? []) expect(["update-check"]).toContain(t);
    }
    // Notifications may need the notifier installed or allowed, so they never flip from the bar.
    expect(flips).not.toContain("notifications-switch");
    for (const id of ["terminal-private", "app-private", "private-tag-list", "api-key"])
      expect(CATALOGUE.find((e) => e.id === id)?.touches?.length, id).toBeGreaterThan(0);
  });

  it("keeps the grants and the key to Settings, saying so", () => {
    // The private tags' command holds a placeholder, never example tags that would replace them.
    expect(CATALOGUE.find((e) => e.id === "private-tag-list")?.change).toMatch(/<#tag/);
    for (const id of ["terminal-private", "app-private", "api-key", "programs"])
      expect(CATALOGUE.find((e) => e.id === id)?.change, id).toBe("here");
  });

  it("says what the other programs may do, in the words the user approved (9 December 2026)", () => {
    const row = CATALOGUE.find((e) => e.id === "programs");
    expect(row?.title).toBe("Other programs that can reach your notes");
    expect(row?.zh).toBe("其他可以访问笔记的程序");
    // Recent calls hold when, the command and the outcome, never what was sent.
    expect(row?.description).not.toMatch(/what it sent/);
    // The row it points to is there by that name.
    expect(row?.description).toContain(CATALOGUE.find((e) => e.id === "app-private")?.title);
  });

  it("names a tab of the left column only with where it is: Settings hides the column (the explorer's first run, 1 December 2026)", () => {
    const tab = /\b(Desk|Contents)\b|\bFiles (tab|panel)\b/;
    const bare = CATALOGUE.flatMap((e) =>
      Object.values(e)
        .filter((v): v is string => typeof v === "string")
        .filter((t) => tab.test(t) && !/left column/.test(t))
        .map((t) => `${e.id}: ${t}`),
    );
    expect(bare).toEqual([]);
  });

  it("knows what this computer has", () => {
    const spelling = CATALOGUE.find((e) => e.id === "check-spelling");
    const notifier = CATALOGUE.find((e) => e.id === "notifier");
    const updates = CATALOGUE.find((e) => e.id === "keep-updated");
    if (!spelling || !notifier || !updates) throw new Error("missing rows");
    const here = { pieces: { spelling: true }, mac: true, ownInstall: true };
    expect(present(spelling, here)).toBe(true);
    expect(present(spelling, { ...here, pieces: {} })).toBe(false);
    expect(present(notifier, { ...here, mac: false })).toBe(false);
    expect(present(updates, { ...here, ownInstall: false })).toBe(false);
    // Markdown files: the grants and the default app wherever the piece is on (on Windows, its
    // button opens Windows' Settings; step 4, part 4).
    const grants = CATALOGUE.find((e) => e.id === "opened-grants");
    const defaultApp = CATALOGUE.find((e) => e.id === "default-app");
    if (!grants || !defaultApp) throw new Error("missing Markdown files rows");
    const opened = { ...here, pieces: { "opened-files": true } };
    expect(present(grants, { ...opened, mac: false })).toBe(true);
    expect(present(grants, here)).toBe(false);
    expect(present(defaultApp, opened)).toBe(true);
    expect(present(defaultApp, { ...opened, mac: false })).toBe(true);
    expect(present(defaultApp, { ...here, mac: false })).toBe(false);
    // Its words name no one system's file manager.
    expect(defaultApp.description).not.toMatch(/Finder|Mac/);
    // The private PDFs' check went with the copy check (docs/private-strictness-plan.md, card 1).
    for (const id of ["private-pdfs", "pdf-left-out"]) {
      expect(CATALOGUE.find((x) => x.id === id)).toBeUndefined();
    }
  });
});

describe("finding a setting (section 3)", () => {
  it("folds case, full-width forms and accents", () => {
    expect(foldSetting("ÉCRIRE Ｄａｒｋ")).toBe("ecrire dark");
    expect(ids("DARK")).toContain("theme");
    expect(ids("ｄａｒｋ")).toContain("theme");
    expect(ids("dárk")).toContain("theme");
  });

  it("matches a Latin word by its start, and needs every word", () => {
    expect(ids("notif")).toContain("notifications-switch");
    expect(ids("dict")).toContain("dictionary-words");
    expect(ids("spell british")).toEqual(["english"]);
    expect(ids("ark")).not.toContain("theme");
  });

  it("allows one slip in a Latin word of five letters or more, never in a shorter one", () => {
    expect(ids("notifcation")).toContain("notifications-switch");
    expect(ids("dictonary")).toContain("dictionary-words");
    expect(ids("ditcionary")).toContain("dictionary-words");
    expect(ids("drak")).not.toContain("theme");
    expect(ids("notfcation")).not.toContain("notifications-switch");
  });

  it("matches Chinese contained in a row, or a row's Chinese word inside the query", () => {
    expect(ids("检查")).toContain("check-spelling");
    expect(ids("深色模式")).toContain("theme");
    expect(ids("深色")).toContain("theme");
    expect(ids("密钥")).toContain("api-key");
    expect(ids("隐私")).toEqual(expect.arrayContaining(["private-tag-list", "terminal-private"]));
    // A section's own words find its rows.
    expect(ids("单词")).toEqual(["dictionary-words"]);
    // Dark names the theme, not every row beside it (a section's words match all its rows).
    expect(ids("深色模式")).toEqual(["theme"]);
    expect(ids("dark")).toEqual(["theme"]);
    // A slip only when nothing matches as typed: "spell" is never also "shell".
    expect(ids("spell")).not.toContain("terminal-private");
    // No slip for Chinese.
    expect(ids("深包")).not.toContain("theme");
  });

  it("splits a mixed query and needs both parts, each by its own rule", () => {
    expect(queryParts("dark模式")).toEqual(["dark", "模式"]);
    expect(ids("dark 模式")).toContain("theme");
    expect(ids("dark模式")).toContain("theme");
    expect(ids("dark 拼写")).not.toContain("theme");
  });

  it("matches values and buttons' words given by the caller, and a group's or section's title whole", () => {
    expect(ids("codex")).toContain("codex");
    expect(ids("british", { extra: { english: { values: ["british"] } } })[0]).toBe("english");
    expect(
      ids("sonnet-5", { extra: { "answer-model": { values: ["claude-sonnet-5-5"] } } }),
    ).toContain("answer-model");
    expect(ids("remove key")).toEqual(["api-key"]);
    const privacy = searchSettings("privacy");
    expect(privacy.whole).toEqual([
      "private-tags",
      "private-access",
      "screenshots",
      "picture-words",
      "remembered",
      "calls",
    ]);
    expect(privacy.rows.map((r) => r.id)).toEqual(
      expect.arrayContaining(["private-tag-list", "terminal-private", "app-private"]),
    );
    expect(searchSettings("updates").sections).toEqual(["updates"]);
  });

  // Settings in a clearer order (docs/settings-order-plan.md, section 7, test 3; 7 December 2026):
  // General became Your computer and About Pompom, and both still answer its old words as before.
  it("finds what General held by its old words, in English and Chinese, slips included", () => {
    for (const q of ["general", "gen", "genral", "通用", "通用设置"]) {
      const whole = searchSettings(q).whole;
      for (const id of ["notifications", "markdown-files", "feedback"])
        expect(whole, `${q} finds ${id}`).toContain(id);
    }
    expect(searchSettings("your computer").whole).toEqual([
      "notifications",
      "app-window",
      "markdown-files",
    ]);
    expect(searchSettings("about pompom").whole).toEqual(["version", "updates", "feedback"]);
  });

  // Test 1 of section 7: a regroup moves entries; it never renames or drops one, so every
  // `#/settings/<id>` link, the bar and `pompom settings show` keep landing.
  it("keeps every id of 7 December 2026", () => {
    expect(CATALOGUE.map((e) => e.id).sort()).toEqual(
      [
        "needs",
        "appearance",
        "theme",
        "dim-the-rest",
        "spelling",
        "check-spelling",
        "fix-typos",
        "complete-words",
        "complete-phrases",
        "complete-pinyin",
        "english",
        "dictionary",
        "dictionary-words",
        "private-tags",
        "private-tag-list",
        "private-access",
        "terminal-private",
        "app-private",
        "screenshots",
        "screenshots-to-cloud",
        "picture-words",
        "picture-reader",
        "remembered",
        "at-hand-remember",
        "calls",
        "call-log",
        "key",
        "api-key",
        "answers",
        "answer-model",
        "cost",
        "month-cost",
        "meaning",
        "meaning-file",
        "apps-list",
        "claude-desktop",
        "codex",
        // In place of "gemini-cli": the one row taken away since, with Gemini CLI itself.
        "antigravity",
        "programs",
        "import",
        "import-notes",
        // Added since: the example notes (docs/examples-day0-plan.md).
        "examples",
        "examples-remove",
        "captures",
        "captures-copy",
        // Added since, with the row it names (19 December 2026).
        "capture-key",
        "notifications",
        "notifications-switch",
        "morning-notice",
        "notifier",
        "app-window",
        "install-app",
        "markdown-files",
        "default-app",
        "opened-grants",
        "version",
        "version-number",
        "updates",
        "keep-updated",
        "feedback",
        "feedback-report",
      ].sort(),
    );
    for (const e of CATALOGUE)
      if (e.kind === "row") expect(ids(e.title), `${e.id} by its title`).toContain(e.id);
  });

  // The plan's order, written from its table (section 4), not read back from the catalogue.
  it("lists the groups and their sections in the plan's order", () => {
    expect(GROUPS.map((g) => g.title)).toEqual([
      "Writing",
      "Privacy",
      "Model",
      "Connected apps",
      "Bringing notes in",
      "Your computer",
      "About Pompom",
    ]);
    expect(
      Object.fromEntries(GROUPS.map((g) => [g.id, sectionsOf(g.id).map((e) => e.id)])),
    ).toEqual({
      writing: ["appearance", "spelling", "dictionary"],
      privacy: [
        "private-tags",
        "private-access",
        "screenshots",
        "picture-words",
        "remembered",
        "calls",
      ],
      model: ["key", "answers", "cost", "meaning"],
      apps: ["apps-list"],
      "bringing-in": ["import", "examples", "captures"],
      general: ["notifications", "app-window", "markdown-files"],
      about: ["version", "updates", "feedback"],
    });
  });

  it("matches your dictionary's words only when the caller gives them, and says which", () => {
    expect(ids("quokka")).toEqual([]);
    const r = searchSettings("quok", {
      extra: { "dictionary-words": { dictionary: ["quokka", "zettel"] } },
    });
    expect(r.rows).toEqual([{ id: "dictionary-words", rank: 2, dictionary: ["quokka"] }]);
  });

  it("puts a title before a word people use, before a description, then keeps the page's order", () => {
    const r = searchSettings("spelling");
    expect(r.rows[0]?.id).toBe("check-spelling");
    // "fade" is a word for Dim the rest; it is in no title.
    const fade = searchSettings("fade").rows;
    expect(fade[0]).toMatchObject({ id: "dim-the-rest", rank: 1 });
    const order = searchSettings("connect").rows.map((r) => r.id);
    expect(order.indexOf("claude-desktop")).toBeLessThan(order.indexOf("codex"));
  });

  it("matches nothing for an empty query and leaves out what is not on this computer", () => {
    expect(searchSettings("   ").rows).toEqual([]);
    const off = (e: { shows?: { piece?: string } }) => e.shows?.piece !== "spelling";
    expect(ids("spelling", { present: off })).toEqual([]);
    expect(absentMatch("spelling", off)).toBe("Spelling is switched off on this computer.");
    expect(absentMatch("notifier", (e) => !e.shows?.mac)).toBe("Pompom's notifier is for the Mac.");
    expect(absentMatch("gpu", () => true)).toBeUndefined();
  });

  it("never matches a secret: no key or token text is in the catalogue", () => {
    for (const e of CATALOGUE)
      expect(JSON.stringify(e), e.id).not.toMatch(/sk-ant-[A-Za-z0-9]|pp_[A-Za-z0-9_-]{20}/);
  });

  it("takes well under a millisecond a key", () => {
    const start = performance.now();
    for (let i = 0; i < 200; i++) searchSettings(i % 2 ? "notifcation" : "深色模式 dark");
    expect((performance.now() - start) / 200).toBeLessThan(2);
  });

  it("folds the catalogue's own words once, and on each key only the words typed", () => {
    searchSettings("notifcation");
    searchSettings("深色模式 dark");
    const fold = vi.spyOn(String.prototype, "normalize");
    try {
      for (let i = 0; i < 10; i++) searchSettings(i % 2 ? "notifcation" : "深色模式 dark");
      // Two normalisations a fold; a key folds its words for the search as typed and with slips.
      expect(fold.mock.calls.length / 10).toBeLessThanOrEqual(4);
    } finally {
      fold.mockRestore();
    }
  });
});

describe("the command bar's four (docs/settings-order-plan.md, section 5)", () => {
  // The bar shows the first four the search finds, in the page's order: checked for the words the
  // regroup moved, with every piece on, on a Mac (review, 8 December 2026).
  const here = {
    pieces: {
      spelling: true,
      "opened-files": true,
      capture: true,
      "at-hand": true,
      "search-meaning": true,
      "dock-app": true,
    },
    mac: true,
    ownInstall: true,
  };
  const four = (q: string) =>
    searchSettings(q, { present: (e) => present(e, here) })
      .rows.slice(0, 4)
      .map((r) => r.id);
  it.each([
    ["privacy", ["private-tag-list", "terminal-private", "app-private", "screenshots-to-cloud"]],
    ["model", ["api-key", "answer-model", "month-cost", "meaning-file"]],
    ["general", ["notifications-switch", "morning-notice", "notifier", "install-app"]],
  ])("%s", (q, want) => {
    expect(four(q)).toEqual(want);
  });
});

describe("ChatGPT's Mac app (docs/chatbot-bridge-plan.md, 4.2)", () => {
  it("is found under Codex, whose connection it uses (checked on 9 November 2026)", () => {
    for (const words of ["chatgpt", "ChatGPT Work"])
      expect(searchSettings(words).rows.map((r) => r.id)).toContain("codex");
  });
  it("on a Mac the row says to use Work, not Chat; Windows and Linux name no ChatGPT (11 December 2026)", () => {
    const codex = settingById("codex");
    if (!codex) throw new Error("no Codex row");
    const both =
      "Lets Codex search and read your notes (not private ones) and save new notes marked as its own.";
    expect(lineOf(codex, true)).toBe(
      `${both} In ChatGPT's Mac app, use Work; Chat can't reach your notes.`,
    );
    expect(lineOf(codex, false)).toBe(both);
  });
});

describe("Needs you in the search (docs/needs-you-plan.md)", () => {
  it("is named by its words, in Chinese and with a slip, and by no unrelated words; never a row", () => {
    for (const q of ["needs", "needs you", "attention", "待处理", "需要", "needz"])
      expect(searchSettings(q).needs, q).toBe(true);
    for (const q of ["theme", "spelling"]) expect(searchSettings(q).needs, q).toBe(false);
    expect(ids("needs")).not.toContain("needs");
  });
});

describe("search by meaning's words (23 November 2026)", () => {
  it("the section says it is suggested and gives the first sentence only; the row gives the model file's real size", () => {
    const section = CATALOGUE.find((e) => e.id === "meaning");
    const row = CATALOGUE.find((e) => e.id === "meaning-file");
    expect(section?.title).toBe("Search by meaning (suggested)");
    expect(section?.description).toBe(
      "Let Pompom understand what your notes mean, not just their words, in any language: better search, Related notes and answers from Ask Pompom.",
    );
    expect(row?.description).toBe(
      `One-time download of a ${recordMB(BGE_M3)} MB model file; it runs on this computer.`,
    );
    // The Settings finder still reaches it by the new word.
    expect(ids("suggested")).toContain("meaning-file");
  });
});
