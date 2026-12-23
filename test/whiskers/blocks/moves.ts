// The "nothing moves" sweep's cases and their runner (private run notes): the
// editor's actions, each on the shapes past jumps had, judged in every painted frame by
// shared/painted.ts. Kept apart from the test file so the replay on a fix's parent can run the same
// cases against an older build of the web app (NOTHING_MOVES_WEB).
import type { Page } from "playwright";
import { WEBKIT } from "../../engine.ts";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  type Watched,
} from "../shared/harness.ts";
import { type Allowed, judge, markStep, startPainted, stopPainted } from "../shared/painted.ts";

const MAC = process.platform === "darwin";
export const UNDO = "ControlOrMeta+z";
export const REDO = MAC ? "Meta+Shift+z" : "Control+Shift+z";
const PAGE_DOWN = "PageDown";

/** One step of a case: what is done, and what it may move. A step with no `allowed` is set-up. */
export interface Step {
  name: string;
  act: (page: Page) => Promise<void>;
  allowed: Allowed;
  /** A step that sets the next one up: judged too, by a looser rule (`SETUP`), its error a fault. */
  setup?: boolean;
}

export interface Case {
  name: string;
  /** The note. */
  text: string;
  /** Where the cursor starts: the end of these words (their first occurrence), or a place; null: at rest. */
  at: string | number | null;
  steps: Step[];
  /** The replay row of the replay list this case stands for. */
  row?: number;
  /** Needs Chromium (an input method through CDP). */
  chromium?: boolean;
  /**
   * Before the note opens (a slow picture, say). It may return a check, run after the opening is
   * judged, that says why the case did not try what it was for (the slow picture never fetched).
   */
  before?: (page: Page) => Promise<undefined | (() => string | null)>;
  /** Only at a wide window (it sets the window's width itself). */
  wide?: boolean;
  /**
   * Opens the note as the step itself: judged from the first frame that shows a line with these
   * words, each line then held where it first stands (painted.ts, Allowed.from).
   */
  openIsStep?: string;
}

/** Chinese as an input method writes it: the pinyin composing, then the characters chosen. */
export async function compose(page: Page, pinyin: string, chosen: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= pinyin.length; i++)
    await cdp.send("Input.imeSetComposition", {
      text: pinyin.slice(0, i),
      selectionStart: i,
      selectionEnd: i,
    });
  await cdp.send("Input.insertText", { text: chosen });
  await cdp.detach();
}

const press = (key: string) => (page: Page) => page.keyboard.press(key);
const type = (s: string) => (page: Page) => page.keyboard.type(s);
const STILL: Allowed = { caret: "still" };
const ONCE: Allowed = { caret: "once" };
/** The cursor moved by a key, no words changed: nothing else moves at all. */
const WALK: Allowed = { caret: "once", belowHeld: true };
/** A key on a short line that keeps its kind: the line and everything below it hold. */
const HELD: Allowed = { caret: "still", belowHeld: true };
const ASKED: Allowed = { caret: "any", asked: true };
/** Enter: the caret goes down once, and the words after it with it; every line above held. */
const ENTER: Allowed = { caret: "once", ownLine: true };
/** The key that changes the line's kind (the space that makes an item): its line may move once. */
const KIND: Allowed = { caret: "once", ownLine: true, kind: true };
/** Enter before a line's words: the words go down whole, so their line moves once, with the key. */
const ENTER_BEFORE: Allowed = { caret: "once", ownLine: true, kind: true };

/** A step taken with a key, its name the key. */
const key = (k: string, allowed: Allowed = STILL): Step => ({ name: k, act: press(k), allowed });
const letters = (s: string, allowed: Allowed = STILL): Step[] =>
  [...s].map((c) => ({ name: `"${c}"`, act: type(c), allowed }));
/**
 * A set-up step, judged too (the recheck's finding 8): the caret goes where the step puts it, every
 * line above holds, and a line below moves once at the key. A resize or a step that undoes a move asked
 * for passes SETUP_ASKED: everything may move once.
 */
const SETUP: Allowed = { caret: "any" };
const SETUP_ASKED: Allowed = { caret: "any", asked: true };
const setup = (name: string, act: (page: Page) => Promise<void>, allowed = SETUP): Step => ({
  name,
  act,
  allowed,
  setup: true,
});

/** Words typed as set-up: a step a key, so each key's move is timed from its own key. */
const typing = (words: string): Step[] => [...words].map((ch) => setup(`"${ch}"`, type(ch)));

/** Walks the arrows down every line of the note and back up, each judged. */
const walk = (lines: number): Step[] => [
  ...Array.from({ length: lines }, () => key("ArrowDown", WALK)),
  ...Array.from({ length: lines }, () => key("ArrowUp", WALK)),
];

const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the long note.`).join(
  "\n\n",
);
const MIXED =
  "# Notes\n\nWords before the middle, a line of English.\n\n中文的一段话，写在这里。\n\n- first item\n- second item\n\nWords after, to the end.\n";

/** The editor's actions (the brief's walk). */
export const ACTIONS: Case[] = [
  // Keys.
  {
    name: "a letter at a paragraph's end",
    text: MIXED,
    at: "a line of English.",
    steps: letters(" and more"),
  },
  {
    name: "Chinese from an input method at a paragraph's end",
    text: MIXED,
    at: "写在这里。",
    chromium: true,
    steps: [{ name: "nihao → 你好", act: (p) => compose(p, "nihao", "你好"), allowed: STILL }],
  },
  {
    name: "Enter at a paragraph's end, then a letter",
    text: MIXED,
    at: "a line of English.",
    steps: [
      key("Enter", ENTER),
      ...letters("New"),
      key("Enter", ENTER),
      key("Enter", ENTER),
      ...letters("x"),
    ],
  },
  {
    name: "Enter at an item's end, then a letter and Chinese",
    text: MIXED,
    at: "first item",
    chromium: true,
    steps: [
      key("Enter", ENTER),
      ...letters("a"),
      key("Enter", ENTER),
      { name: "ni → 你", act: (p) => compose(p, "ni", "你"), allowed: STILL },
    ],
  },
  {
    name: "Backspace within a line, and at a line's start",
    text: MIXED,
    at: "Words after, to the end.",
    steps: [
      key("Backspace"),
      key("Backspace"),
      setup("Home", press("Home")),
      setup("Up", press("ArrowUp")),
      key("Backspace", ONCE),
    ],
  },
  {
    name: "Tab and Shift-Tab on an item",
    text: MIXED,
    at: "second item",
    steps: [key("Tab"), key("Shift+Tab")],
  },
  {
    name: "a dash, then a rule typed under words",
    text: "Words above.\n\n\n\nWords below.\n",
    at: "Words above.\n\n",
    steps: letters("---"),
  },
  {
    name: "undo and redo of typed words and of an Enter",
    text: MIXED,
    at: "a line of English.",
    steps: [
      ...typing(" typed on"),
      setup("pause", (p) => p.waitForTimeout(600)),
      setup("Enter", press("Enter")),
      ...typing("A new line"),
      setup("pause", (p) => p.waitForTimeout(600)),
      key(UNDO, ONCE),
      key(UNDO, ONCE),
      key(REDO, ONCE),
    ],
  },
  {
    name: "the arrows through a rule, a picture, a table and a list",
    text: "# Walk\n\nWords above.\n\n---\n\n![[Wide.png|300]]\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n- two\n\nLast words.\n",
    at: 0,
    steps: walk(10),
  },
  // Menus and bars.
  {
    name: "the / menu: opened, then Heading chosen",
    text: "Words above.\n\n\n\nWords below.\n",
    at: "Words above.\n\n",
    steps: [
      // The first mark on a blank line gives it a line's height (a blank line is drawn shorter),
      // so the words below move once, with the key, as for any first letter (row 6's "-").
      { name: "/", act: type("/"), allowed: STILL },
      setup("the menu shows", async (p) => {
        await p.locator(".cm-tooltip-autocomplete").waitFor();
        await p.waitForTimeout(150);
      }),
      // The menu narrowing as the letters come: nothing moves (the review's finding 8).
      ...letters("headin", HELD),
      {
        name: "Enter on Heading",
        act: press("Enter"),
        // The line becomes a heading, drawn with a heading's room above: its own move, once.
        allowed: { caret: "once", rewrites: ["/"] },
      },
    ],
  },
  {
    name: "the / menu: a table under a tall picture at the note's end",
    text: "Ordered the parts.\n\n![[Tall.png|300]]\n\n",
    at: "![[Tall.png|300]]\n\n",
    row: 10,
    steps: [
      setup("/", type("/")),
      setup("the menu shows", async (p) => {
        await p.locator(".cm-tooltip-autocomplete").waitFor();
        await p.waitForTimeout(150);
      }),
      ...typing("table"),
      { name: "Enter on Table", act: press("Enter"), allowed: { caret: "any" } },
    ],
  },
  {
    name: "the selection bar's Bold",
    text: MIXED,
    at: null,
    steps: [
      setup("select", async (p) => {
        const t = (await editorText(p)) ?? "";
        const from = t.indexOf("line of English");
        await p.evaluate(
          ([a, b]) => {
            const v = (
              document.querySelector(".live-editor") as unknown as {
                liveView: { focus(): void; dispatch(t: unknown): void };
              }
            ).liveView;
            v.focus();
            v.dispatch({ selection: { anchor: a, head: b }, userEvent: "select" });
          },
          [from, from + 4],
        );
        await p.locator(".sel-bar").waitFor();
      }),
      {
        name: "Bold",
        act: (p) => p.locator(".sel-bar").getByRole("button", { name: "Bold" }).click(),
        allowed: { caret: "still", belowHeld: true, rewrites: ["line of English"] },
      },
    ],
  },
  {
    name: "right-click on a link: its card",
    text: "# Links\n\nWords with a [web link](https://example.com/x) in them.\n\nWords below.\n",
    at: "Words below.",
    steps: [
      {
        name: "right-click",
        // The card must show, or the step tests nothing (Codex's review, finding 10).
        act: async (p) => {
          await p.locator(".live-editor .cm-lp-external").first().click({ button: "right" });
          await p.locator(".link-card").first().waitFor();
        },
        allowed: { caret: "any" },
      },
      {
        name: "Escape",
        act: async (p) => {
          await p.keyboard.press("Escape");
          await p.locator(".link-card").first().waitFor({ state: "detached" });
        },
        allowed: { caret: "any" },
      },
    ],
  },
  // A letter on the line straight under a table joins the table (Markdown's rule): at the key, not
  // a second later (Stream A, 7 December 2026).
  {
    name: "a letter typed on the line straight under a table",
    text: "Words above.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n",
    at: 0,
    steps: [key("ControlOrMeta+End", WALK), ...letters("x", KIND)],
  },
  // Find.
  {
    name: "Find: opened, a far match, closed",
    text: `# Find\n\n${LONG}\n\nThe zebraword at the end.\n`,
    at: "Paragraph 1 of the long note.",
    steps: [
      {
        name: "open Find",
        act: async (p) => {
          await p.keyboard.press("ControlOrMeta+f");
          await p.locator(".find-bar input").waitFor();
          // Find's own box holds the focus, so `focusOut` excuses only that, never a caret lost some
          // other way (Stream A's narrow check, 9 December 2026).
          await p.waitForFunction(
            () => document.activeElement?.matches(".find-bar input") ?? false,
          );
        },
        // Find's box takes the focus: the caret this reader sees goes with it.
        allowed: { ...HELD, focusOut: true },
      },
      {
        name: "a far match",
        act: (p) => p.locator(".find-bar input").fill("zebraword"),
        allowed: ASKED,
      },
      { name: "close Find", act: press("Escape"), allowed: { caret: "any", caretBack: true } },
    ],
  },
  // Pictures and diagrams.
  {
    name: "a note opening with a slow picture above words",
    // A picture no case before it has shown, so the page holds no copy and the slow route is taken;
    // the case says so if it never was (the review's finding 2).
    text: "# Slow\n\nSlow words above.\n\n![[Square.png|400]]\n\nWords below the slow picture.\n\nLast slow words.\n",
    at: null,
    openIsStep: "Slow words above.",
    before: async (p) => {
      let hits = 0;
      await p.route("**/Square.png*", async (r) => {
        hits++;
        await new Promise((ok) => setTimeout(ok, 600));
        await r.continue();
      });
      return () =>
        hits ? null : "the slow picture was never fetched, so its slowness was not tried";
    },
    steps: [],
  },
  {
    name: "a note opening with a diagram",
    text: "# Diagram\n\nWords above the diagram.\n\n```mermaid\ngraph TD\n  A --> B\n  B --> C\n```\n\nWords below the diagram.\n\nLast diagram words.\n",
    at: null,
    openIsStep: "Words above the diagram.",
    steps: [],
  },
  {
    name: "a picture's Show the source and Caption",
    text: "# Steady\n\nWords before.\n\n![[Wide.png|220]]\n\n- An item.\n- ![[Square.png|180]]\n\nEnd.\n",
    at: "End.",
    row: 22,
    steps: [
      {
        name: "Show the source",
        act: (p) =>
          p
            .locator(".cm-lp-picture-source")
            .first()
            .evaluate((b) => (b as HTMLElement).click()),
        // The lines above the picture hold; what moves, moves at the click.
        allowed: { ...ASKED, aboveHeld: "Words before." },
      },
      // Escape shuts the source Show the source opened: undoing a move asked for.
      setup("Escape", press("Escape"), SETUP_ASKED),
      {
        name: "Caption",
        act: (p) =>
          p
            .locator(".cm-lp-picture-caption")
            .nth(1)
            .evaluate((b) => (b as HTMLElement).click()),
        allowed: { ...ASKED, aboveHeld: "An item." },
      },
    ],
  },
  // The rail and settings.
  {
    name: "the rail folded and opened beside the note",
    wide: true,
    text: MIXED,
    at: "a line of English.",
    steps: [
      setup("narrower", (p) => p.setViewportSize({ width: 1280, height: 900 }), SETUP_ASKED),
      {
        name: "open the rail",
        act: (p) => p.locator(".rail-strip").first().click(),
        // The click is beside the note: the heading above the caret's line holds; what moves, moves at the click.
        allowed: { ...ASKED, aboveHeld: "Notes" },
      },
      setup("wider", (p) => p.setViewportSize({ width: 1440, height: 900 }), SETUP_ASKED),
    ],
  },
  {
    name: "Dim the rest turned on and off while writing",
    text: MIXED,
    at: "a line of English.",
    steps: [
      setup("menu", (p) => p.locator(".note-menu-button").click()),
      {
        name: "Dim the rest",
        act: (p) => p.locator('.note-menu-item[data-row="dim-the-rest"]').click(),
        allowed: HELD,
      },
      setup("menu", (p) => p.locator(".note-menu-button").click()),
      {
        name: "Dim the rest back",
        act: (p) => p.locator('.note-menu-item[data-row="dim-the-rest"]').click(),
        allowed: HELD,
      },
    ],
  },
  {
    name: "a save landing after typing",
    text: MIXED,
    at: "a line of English.",
    steps: [
      ...typing(" and a few more words"),
      {
        name: "the save lands",
        act: async (p) => {
          await p.waitForTimeout(2500);
        },
        allowed: HELD,
      },
    ],
  },
  // Moves asked for: one move, then still.
  {
    name: "PageDown and a click elsewhere",
    text: `# Long\n\n${LONG}\n`,
    at: "Paragraph 2 of the long note.",
    steps: [
      key(PAGE_DOWN, ASKED),
      {
        name: "a click on another line",
        act: (p) => p.locator(".cm-line", { hasText: "Paragraph 12 of" }).first().click(),
        allowed: ASKED,
      },
    ],
  },
  {
    name: "a link opened, then Back",
    // Long enough that the link is scrolled to, so Back has a place to put back.
    text: `# From\n\n${LONG.split("\n\n").slice(0, 16).join("\n\n")}\n\nWords with [[Attention]] in them.\n\nWords below.\n`,
    // The caret on the link's line, so it is in view when the link is clicked.
    at: "Words with ",
    steps: [
      {
        name: "open the link",
        act: async (p) => {
          await p
            .locator(".cm-lp-wikilink", { hasText: "Attention" })
            .first()
            .click({
              modifiers: ["ControlOrMeta"],
            });
          // The note's address is its file (#/note/Moves N.md), not its title. Attention is a
          // sample note, so the click makes nothing.
          await p.waitForFunction(() => location.hash.includes("Attention"));
        },
        allowed: ASKED,
      },
      {
        name: "Back",
        act: async (p) => {
          await p.goBack();
          await p.waitForFunction(() => location.hash.includes("Moves"));
        },
        allowed: { ...ASKED, from: "Words with" },
      },
    ],
  },
];

/** The replay: the "maybe" rows of the replay list, each its note and its step. */
export const REPLAY: Case[] = [
  {
    name: "row 2: a lone dash after an item",
    row: 2,
    text: "Before.\n\n- a\n\n",
    at: "- a\n\n",
    // "-" alone is not yet an item in Pompom (row 2's fix) and the line above is blank, so no
    // setext heading: it moves nothing. The space makes the item: once.
    steps: [...letters("-"), ...letters(" ", KIND), ...letters("b")],
  },
  {
    name: "row 4: Enter among a link's brackets",
    row: 4,
    text: "Fine tuning\n[[Fabric of reality]]\n\nOne theory\n",
    at: "Fine tuning\n[",
    // On main the cursor here stands beside the link, so Enter goes before it (63c595f2b).
    steps: [key("Enter", ENTER_BEFORE)],
  },
  {
    name: "row 6: --- typed between words",
    row: 6,
    text: "Words above.\n\n\n\nWords below.\n",
    at: "Words above.\n\n",
    steps: [...letters("-"), ...letters("--", HELD)],
  },
  ...(
    [
      ["straight under words", "Words above.\n\nWords below.\n", "Words above.\n"],
      ["after a blank line", "Words above.\n\n\n\nWords below.\n", "Words above.\n\n"],
      ["after an item", "- an item\n\n\nWords below.\n", "- an item\n"],
      ["after a heading", "# Heading\n\n\n\nWords below.\n", "# Heading\n\n"],
    ] as const
  ).map(
    ([where, text, at]): Case => ({
      name: `row 7: a dash, then --- ${where}`,
      row: 7,
      text,
      at,
      steps: [...letters("-"), ...letters("--", HELD)],
    }),
  ),
  {
    name: "row 8: the cursor passing through a rule already written",
    row: 8,
    text: "# Rule\n\nAbove words.\n\n---\n\nBelow words.\n\nLast.\n",
    at: "Above words.",
    steps: walk(5),
  },
  {
    name: "row 9: two Enters at a task's end",
    row: 9,
    text: "# Caret room\n\nIntro.\n\n- [ ] [[Re-entry Visa]]\n- [ ] Fable 5.2 for coding\n\nHow it has done so far.\n",
    at: "Fable 5.2 for coding",
    steps: [key("Enter", ENTER), key("Enter", { caret: "any" })],
  },
  {
    name: "row 14: the arrows reaching a picture",
    row: 14,
    text: "Words above\n\n![[Wide.png]]\n\nlast line\n",
    at: "Words above",
    steps: walk(3),
  },
  {
    name: "row 15: a rule as the note's first line, left by the cursor",
    row: 15,
    text: "---\n\n![[Wide.png]]\n\nlast line\n",
    // As its own test (editing.test.ts, "a note whose first line is a rule"): into the text at its
    // top by a click, then to the note's start, so the cursor is on the rule as a person puts it.
    at: null,
    steps: [
      setup("click the text's top", (p) =>
        p.locator(".live-editor .cm-content").click({ position: { x: 5, y: 3 } }),
      ),
      setup("the note's start", press(MAC ? "Meta+ArrowUp" : "Control+Home")),
      key("ArrowDown", WALK),
      key("ArrowUp", WALK),
      key("ArrowDown", WALK),
    ],
  },
  ...(["\n", "\n\n", "  \n\n"] as const).map(
    (gap, i): Case => ({
      name: `row 18: under a rule mid-note, blank lines (${i + 1}) then a list`,
      row: 18,
      text: `- [ ] task one\n- [ ] task two\n\n---\n${gap}- Re-entry Visa application\n\n![[Wide.png|300]]\n\nlast line\n`,
      at: 0,
      steps: walk(9),
    }),
  ),
  {
    name: "row 20: a letter after the jump past a table",
    row: 20,
    // A blank line after the table, as the replay list has it: without it the letter's line is
    // Markdown's next row of the table (that is its own case, in ACTIONS).
    text: "Words above.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n",
    at: 0,
    steps: [key("ControlOrMeta+End", WALK), ...letters("x")],
  },
  {
    name: "row 26: Enters after a heading ending the note, then a letter",
    row: 26,
    text: "# Broadband\n",
    at: "# Broadband",
    steps: [key("Enter", ENTER), key("Enter", ENTER), ...letters("a", HELD)],
  },
  {
    name: "row 26: Enter at a paragraph straight before a list, then a letter",
    row: 26,
    text: "Some words with [[Link]].\n- item one\n- item two\n",
    at: "Some words with [[Link]].",
    steps: [key("Enter", ENTER), ...letters("a", HELD)],
  },
  // Its fix's test shape with words below (enter.test.ts, "Enter twice mid-note, words below"): the
  // made line shows at Enter, so the first letter moves nothing below.
  {
    name: "row 26: Enters mid-note, words below, then a letter",
    row: 26,
    text: "Words above.\n\nWords below.\n",
    at: "Words above.",
    steps: [key("Enter", ENTER), key("Enter", ENTER), ...letters("a", HELD)],
  },
  {
    name: "row 27: a first item typed straight under a paragraph",
    row: 27,
    text: "# Heading\n\nSome words of a paragraph.\n",
    at: "Some words of a paragraph.",
    steps: [key("Enter", ENTER), ...letters("-"), ...letters(" ", KIND), ...letters("a")],
  },
  // Row 28 as its own test has it (enter.test.ts, "the first two dashes of a rule move nothing"): the
  // cursor on a blank line between a task and a rule below, or a line made there by Enter, and two
  // dashes typed. On a blank line the cursor was put on, the first dash may open the line, once.
  {
    name: "row 28: a task, blank lines, then -- above a rule",
    row: 28,
    text: "- [ ] [[Re-entry Visa]]\n\n\n\n---\n\n# Lantern\n\nWords.\n",
    at: 25,
    steps: [...letters("-", KIND), ...letters("-", HELD)],
  },
  {
    name: "row 28: a task, Enter on a blank line, then -- above a rule",
    row: 28,
    text: "- [ ] [[Re-entry Visa]]\n\n\n---\n\n# Lantern\n",
    at: 24,
    steps: [key("Enter", ENTER), ...letters("-", KIND), ...letters("-", HELD)],
  },
  {
    name: "row 28: between two loose items, --",
    row: 28,
    text: "- a\n\n\n\n- b\n",
    at: 5,
    steps: [...letters("-", KIND), ...letters("-", HELD)],
  },
  ...(
    [
      ["a bullet", "- Document\n"],
      ["a numbered item", "1. Document\n"],
      ["a task", "- [ ] Document\n"],
      ["a quote", "> Document\n"],
      ["a nested item", "1. Top\n   1. Document\n"],
      // The fix's own shape (3764c8726): a loose list, where the blank line before the empty item
      // was drawn as a whole line until a letter came.
      ["item in a loose list", "- First\n\n- Document\n"],
      ["item opened on one line, loose", "- First\n\n- - Document\n"],
    ] as const
  ).map(
    ([kind, text]): Case => ({
      name: `row 32: the first key on a new empty ${kind}`,
      row: 32,
      text,
      at: text.trimEnd(),
      steps: [key("Enter", ENTER), ...letters("a", HELD)],
    }),
  ),
];

/**
 * Rows of the "maybe" group that run, but whose jump was not a line moving, so a check of where lines
 * stand cannot see it: out of the catch tally, each with its reason and the check on main that guards
 * that kind instead, read from its fix (Stream A, 8 December 2026).
 */
export const NOT_A_MOVE: Record<number, string> = {
  4: "Enter among a link's brackets split the link: what the text became, not where a line stood (guarded on main: editing.test.ts, \"Enter among a link's brackets, where the cursor looks beside the link, never splits it\"; fix 63c595f2b)",
  9: "the caret's shape on the blank line left by two Enters: how the cursor is drawn (guarded on main: editing.test.ts, \"after two Enters at a task's end, the cursor on the blank line left is a whole cursor centred on that line\"; fix 620fe2543)",
  10: 'a scroll bar inside a Today card after / Table under a tall picture: the card, not a line (guarded on main: editing.test.ts, "a table added with / Table under a tall picture on Today makes no scroll bar inside the card"; fix f240efcaf)',
  14: 'a picture reached by the arrows drawn as selected, with a thin line where typing goes (guarded on main: editing.test.ts, "the cursor reaching a picture by the arrows shows it selected"; fix d6cd8b49a)',
  20: "a caret put after a drawn table sat on the blank line above, so a letter went in there (guarded on main: matrix.test.ts, the table kind's cases, where the letter lands; fix a12f3ce0f)",
  22: 'a picture\'s size and place across (left, width, height) when Show the source or Caption is pressed, light and dark (guarded on main: editing.test.ts, "a centred picture keeps its place and size when Show the source or Caption is pressed"; fix cb32d3a82)',
};

/** Rows of the list's "maybe" group that cannot run, and why. */
export const NOT_REPLAYED: Record<number, string> = {
  11: "a stale page after an update took the diagram's drawer away: not a move, and no build shows it",
  12: "five link icons drawn for one link: a duplicate, not a move",
  24: "the agents' properties line's Undo redrawn wrong after a save with Windows line ends: what is drawn, not where",
};

let notes = 0;

/**
 * Runs one case on a fresh note; its faults in words, each named by the step. `judged` gets the name
 * of every step whose frames were judged ("step N (name)", "opening"), so a replay can tell a step
 * that passed from one that never ran (the recheck's finding 6).
 */
export async function runCase(
  h: Harness,
  w: Watched,
  c: Case,
  judged: string[] = [],
): Promise<string[]> {
  if (c.chromium && WEBKIT) return [];
  const page = w.page;
  const faults: string[] = [];
  const path = `Moves ${++notes}.md`;
  // The focus taken out of the editor comes back by a later step, judged on its caret (Stream A's
  // narrow check, finding 4).
  const out = c.steps.findLastIndex((s) => s.allowed.focusOut);
  if (out >= 0 && !c.steps.slice(out + 1).some((s) => s.allowed.caretBack))
    return [
      `step ${out + 1} (${c.steps[out]?.name}): takes the focus out, and no later step brings the caret back`,
    ];
  const tried = await c.before?.(page);
  if (c.openIsStep) {
    await startPainted(page);
    const at = await markStep(page);
    await openNote(h, page, path, c.text);
    await settled(page);
    // A second past settled: a diagram or a picture drawn late is still in the opening's frames.
    await page.waitForTimeout(1000);
    const { frames } = await stopPainted(page);
    for (const f of judge(frames, at, { ...ASKED, from: c.openIsStep }))
      faults.push(`opening: ${f}`);
    judged.push("opening");
    const why = tried?.();
    if (why) faults.push(`opening: ${why}`);
  } else await openNote(h, page, path, c.text);
  if (c.at !== null) {
    const pos = typeof c.at === "number" ? c.at : c.text.indexOf(c.at) + c.at.length;
    if (typeof c.at === "string" && c.text.indexOf(c.at) < 0) return [`no "${c.at}" in the note`];
    await placeCursor(page, pos);
  }
  // One reader over the whole case, so no frame goes unread: every step, set-ups included, is judged
  // and owns its frames up to the next step's start, so the gap between two steps and a save landing
  // after the last are in some step's frames (the review's finding 8 and the recheck's).
  await startPainted(page);
  const marks: { n: number; at: number; allowed: Allowed; name: string }[] = [];
  let n = 0;
  let broke = false;
  for (const s of c.steps) {
    n++;
    const at = await markStep(page);
    marks.push({ n, at, allowed: s.allowed, name: s.name });
    try {
      await s.act(page);
      await settled(page);
    } catch (e) {
      // A set-up that fails fails the case too: the steps after it would test something else.
      faults.push(
        `step ${n} (${s.name}): ${s.setup ? "the set-up failed: " : ""}${(e as Error).message.split("\n")[0]}`,
      );
      broke = true;
      break;
    }
    // A few frames past settled, so a move painted just after it is seen too (a set-up's fewer: its
    // frames need only be enough to judge).
    await page.waitForTimeout(s.setup ? 100 : 250);
  }
  // The last step's frames run on until its save has landed (a save waits about a second for its
  // turn, past settled without `saved`).
  if (!broke) {
    await page
      .evaluate(() =>
        (
          window as unknown as { pompomSettled: (ms: number, o: unknown) => Promise<void> }
        ).pompomSettled(10_000, { saved: true }),
      )
      // A save that never lands is the last step's fault (Codex's review, finding 3).
      .catch((e: Error) => {
        // A case with no steps but its opening: the opening's (the narrow check's nit).
        const m = marks[marks.length - 1];
        faults.push(
          `${m ? `step ${m.n} (${m.name})` : "opening"}: the save did not land: ${e.message.split("\n")[0]}`,
        );
      });
    await page.waitForTimeout(250);
  }
  const { frames } = await stopPainted(page);
  marks.forEach((m, i) => {
    if (broke && i === marks.length - 1) return;
    const end = marks[i + 1]?.at ?? frames.length;
    for (const f of judge(frames.slice(0, end), m.at, m.allowed))
      faults.push(`step ${m.n} (${m.name}): ${f}`);
    judged.push(`step ${m.n} (${m.name})`);
  });
  await page.unrouteAll().catch(() => {});
  faults.push(...w.problems.splice(0));
  return faults;
}
