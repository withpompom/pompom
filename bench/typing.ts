// The typing budget (AGENTS.md, speed budgets): each key on screen within one 60 Hz frame (16.7 ms)
// at the 95th percentile and never over 100 ms, in a note of 100 KB of UTF-8 text, English, Chinese
// and mixed, over 10,000 ordinary edits (typing, deleting, text from an input method), with saving
// and indexing running. Measured in a real browser (Playwright's Chromium, headless) on this Mac.
//
// Usage: pnpm bench:typing [edits] [--contents] [--dense] [--filing] [--lists] [--emoji] [--links]  (10000 by default). Writes
// only to the system temp folder. With --contents the note has 300 headings, Contents is open with
// the filter on and fifty sections folded (Smart Contents, docs/smart-contents-plan.md, "How it is
// built"); with --dense the note has the same 300 headings and Contents stays closed. With --filing
// night filing is on, the vault has 30 days of daily notes for it, and "File my days" prepares its
// card over and over while the typing goes on (docs/night-filing-plan.md, the gate). With --lists
// the note is 100 KB of nested lists and the edits are made deep in them, Enter, Tab, Shift-Tab and
// Backspace at item starts among them (docs/list-writing-plan.md, section 8, the gate); only that
// round runs. With --code-guess only the round of docs/code-language-guess-plan.md (section 9) is
// run: a note with twenty unmarked code blocks, guessed in idle time after each pause while the
// keys are timed.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { readFeatures } from "../packages/core/src/features.ts";
import { parseTree } from "../packages/core/src/markdown/parse.ts";
import { getModel } from "../packages/core/src/related/model.ts";
import { startServer } from "@pompom/server";
import { makePdf, memoryKeychain } from "@pompom/testkit";
import { type CDPSession, chromium, type Page } from "playwright";
import { BUDGET, idle, longNote, PROBE, stats } from "./typing-probe.ts";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
/** --emoji-off (or BENCH_EMOJI_OFF=1): the emoji piece off, the same note and edits, to compare. */
/** --links-off: links drawn while writing off (docs/links-drawn-plan.md), the same note and edits, to compare. */
const offPieces = {
  ...(process.env.BENCH_EMOJI_OFF === "1" || process.argv.includes("--emoji-off") ? { emoji: false } : {}),
  ...(process.argv.includes("--links-off") ? { "links-drawn": false } : {}),
};
if (Object.keys(offPieces).length)
  writeFileSync(join(process.env.POMPOM_HOME, "config.json"), JSON.stringify({ features: offPieces }));

const args = process.argv.slice(2);
const CONTENTS = args.includes("--contents");
/** The note of 300 headings, with Contents closed (the note --contents types in). */
const DENSE = CONTENTS || args.includes("--dense");
/** Night filing on, preparing its card again every two seconds while the typing goes on. */
const FILING = args.includes("--filing");
/** The list-heavy note and list edits (list-writing plan, section 8): only the main round. */
const LISTS = args.includes("--lists");
/**
 * The emoji round (docs/emoji-plan.md, section 9): a note with an emoji every 40 characters or so,
 * in English, Chinese and mixed lines, and edits that open the `:` menu and close it, by Escape or
 * by taking an emoji with Enter. Only the main round.
 */
const EMOJI = args.includes("--emoji");
/**
 * --links: the links-dense round (docs/links-drawn-plan.md, section 8): a note with a link every 40
 * characters or so, of every kind, in English, Chinese and mixed lines, and edits that walk the
 * caret across links and type and delete at their edges, as links stay drawn while writing. Only
 * the main round.
 */
const LINKS = args.includes("--links");
/** --emoji-plain: the same round with letters where the colon and the name were, no menu. */
const EMOJI_PLAIN = args.includes("--emoji-plain");
/** Rounds that run only the edits in the middle; --main-only for any round. */
const ONLY_MAIN =
  LISTS ||
  EMOJI ||
  LINKS ||
  args.includes("--main-only") ||
  args.includes("--find") ||
  args.includes("--find-pattern");
/**
 * Related notes on, its reader reading a real-shaped vault (fixtures/realistic-vault, 1,374 notes)
 * with the real model while the typing goes on (docs/related-notes-plan.md, the gate). The model's
 * three files come from the folder POMPOM_MODEL_DIR names; nothing is fetched.
 */
const RELATED = args.includes("--related");
/**
 * The PDF text job reading through the typing, as when a cloud question waits on private PDFs
 * (docs/capture-step4-1b-plan.md, step 4): a 500-page PDF and a 200-page private one, and each
 * time the job is done, two more, so it reads and copies pages in all the while the keys are timed.
 */
const PDFS = args.includes("--pdfs");
/** --code-guess: only the round on a note of twenty unmarked blocks (the code language guess). */
const CODE_GUESS = args.includes("--code-guess");
/**
 * --find: the find bar open with its Replace line while the keys are timed, "robot" found about
 * twice in each section, searched again after each pause (docs/find-replace-plan.md, step 7);
 * --find-pattern: the same with Pattern on.
 */
const FIND_PATTERN = args.includes("--find-pattern");
const FIND = FIND_PATTERN || args.includes("--find");
/** Rounds of the code guess: blocks changed, a pause past 1.5 s, then keys while guesses run. */
const GUESS_ROUNDS = Number(process.env.BENCH_GUESS_ROUNDS ?? 40);
/** A CPU profile of the fence typed near the top, written to this file (TYPING_PROFILE=path). */
const PROFILE = process.env.TYPING_PROFILE;
const EDITS = Number(args.find((a) => !a.startsWith("--")) ?? 10000);
/** Rounds of write, Escape, Down at the end (the block cursor, docs/keyboard-plan.md, step 1). */
const REST_ROUNDS = 60;
/** Rounds of twenty `.` presses (the repeat, step 2 of docs/keyboard-plan.md). */
const DOT_ROUNDS = 6;
/** BENCH_REST_ONLY=1: only the rounds at rest (Escape and Down), a few minutes instead of a long run. */
const REST_ONLY = process.env.BENCH_REST_ONLY === "1";
/** BENCH_DOT_ONLY=1: only the twenty `.` presses (with TYPING_PROFILE, profiled), for working on them. */
const DOT_ONLY = process.env.BENCH_DOT_ONLY === "1";
/**
 * BENCH_ASSIST=1: fixing as you type, completing words and the next words of phrases switched on
 * too, with fourteen daily notes as the phrases' context (docs/spelling-plan.md, docs/completion-plan.md);
 * spelling marks are on in every run, as they are by default.
 */
const ASSIST = ["1", "fix", "complete"].includes(process.env.BENCH_ASSIST ?? "");
const ASSIST_ONLY = process.env.BENCH_ASSIST;
/** BENCH_SPELLING_OFF=1: spelling marks off too, to compare against what they cost. */
const SPELLING_OFF = process.env.BENCH_SPELLING_OFF === "1";
/** BENCH_DIM_ONLY=1: only the round with Dim the rest on (docs/keyboard-plan.md, step 6). */
const DIM_ONLY = process.env.BENCH_DIM_ONLY === "1";
/** Edits with Dim the rest on: the dimming and the steady line follow every key. */
const DIM_EDITS = Number(process.env.BENCH_DIM_EDITS ?? 2000);
/** BENCH_DOT_TURN=1: the `.` repeats Turn into Task (Down, `.`), not Duplicate. */
const DOT_TURN = process.env.BENCH_DOT_TURN === "1";


/** The emoji note (--emoji): 100 KB of lines in English, Chinese and both, an emoji every 40 characters or so. */
function emojiNote(bytes: number): string {
  const emoji = ["🚀", "😄", "👍🏽", "🇬🇧", "❤️", "🧪", "🍵", "👩‍🔬", "🤖", "✅"];
  const lines = [
    "World models let a robot plan inside a learned simulator, so its mistakes compound over time.",
    "世界模型让机器人在学到的模拟器里规划，所以长时间的误差会累积，除非用看到的东西去修正它。",
    "The gripper 夹爪 slipped at 3 N, so we ordered 两个 spare motors and a 新的 cable today.",
  ];
  /** An emoji after about every 40 characters (20 for Chinese, whose characters are wider). */
  const dotted = (line: string, k: number) => {
    const step = /[\u4e00-\u9fff]/.test(line) && !/[a-z]{4}/.test(line) ? 20 : 40;
    let out = "";
    for (let i = 0; i < line.length; i += step)
      out += `${line.slice(i, i + step)}${emoji[(k + i) % emoji.length]} `;
    return out.trimEnd();
  };
  const parts = ["---", "tags: [bench, emoji]", "---", "", "# A note with emoji 🚀", ""];
  for (let i = 0; Buffer.byteLength(parts.join("\n")) < bytes; i++) {
    // The headings as the long note has them: other notes link to them, for the margin.
    parts.push(`## Section ${i + 1}`, "");
    for (const [k, line] of lines.entries()) parts.push(dotted(line, i + k), "");
    parts.push(`- An item 🍵 about ${i}`, `- [ ] A task ✅ for section ${i}`, "");
  }
  return `${parts.join("\n")}\n`;
}

/** The links-dense note (--links): a link every 40 characters or so, of every kind. */
function linksNote(bytes: number): string {
  const lines = [
    "Read the [robot arm notes](https://example.com/arm) and [[Projects/Robot arm build]] before the run, then [[World models|the model]] again.",
    "茶 [[茶]] 和 [[World models|世界模型]]，再看 [夹爪](https://example.com/grip) 的说明，然后 [[2026-11-17]] 的记录。",
    "Mixed: the [[Gripper#Fingers]] section, 两个 [spare\\*motors](https://x.y) and [[Projects/Robot arm build|the build]] today.",
    "A footnote here[^1] and [[Tea]] then [[Workshop]] and [the bench](https://example.com/bench) again.",
  ];
  const parts = ["---", "tags: [bench, links]", "---", "", "# A note full of links", ""];
  for (let i = 0; Buffer.byteLength(parts.join("\n")) < bytes; i++) {
    if (i % 12 === 0) parts.push(`## Section ${i / 12 + 1}`, "");
    parts.push(`${lines[i % lines.length]} ${i}`, "");
  }
  parts.push("[^1]: The footnote.", "");
  return `${parts.join("\n")}\n`;
}

/** An edit in the links note (--links): typing, an input method, walking across links, Backspace at their edges. */
async function linksEdit(page: Page, cdp: CDPSession, i: number) {
  const r = i % 20;
  if (r < 9) {
    const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
    await page.keyboard.press(ch === " " ? "Space" : ch);
  } else if (r === 9) {
    await page.keyboard.press("Backspace");
  } else if (r < 12) {
    await cdp.send("Input.imeSetComposition", { text: "shi", selectionStart: 3, selectionEnd: 3 });
    await idle(page);
    await cdp.send("Input.insertText", { text: "世界" });
  } else if (r < 17) {
    // Walking on through the line's links, a letter or a link's edge at a time.
    await page.keyboard.press("ArrowRight");
  } else if (r === 17) {
    await page.keyboard.press("ArrowLeft");
  } else if (r === 18) {
    // Often just after a link: its last letter, or the link selected (card D).
    await page.keyboard.press("Backspace");
  } else {
    await page.keyboard.press("ArrowDown");
  }
  await idle(page);
}

/**
 * The list-heavy note (list-writing plan, section 8): about 2,000 items over five levels, numbered,
 * bulleted and tasks, in English, Chinese and mixed, under the same "## Section" headings the margin's
 * links point at.
 */
function listNote(bytes: number): string {
  const words = [
    "Check the gripper's fingers before the next run",
    "检查夹爪的手指，再开始下一轮",
    "Order 两个 spare motors and the 新的 cable",
    "Write up what the model got wrong",
    "把今天的结果写进笔记",
  ];
  const parts = ["---", "tags: [bench, lists]", "---", "", "# A list-heavy note", ""];
  for (let i = 0; Buffer.byteLength(parts.join("\n")) < bytes; i++) {
    parts.push(`## Section ${i + 1}`, "");
    // Each level's run: its kind and its count. A list that starts under an item's words starts
    // at 1, as Markdown asks, and one kind follows on at a level until the level is left.
    const runs: { kind: number; n: number }[] = [];
    for (let j = 0; j < 12; j++) {
      const depth = [0, 1, 2, 3, 4, 3, 2, 1, 2, 1, 0, 1][j] as number;
      runs.length = depth + 1;
      const run = (runs[depth] ??= { kind: (i + depth) % 3, n: 0 });
      run.n++;
      const marker = run.kind === 0 ? "-" : run.kind === 1 ? `${run.n}.` : "- [ ]";
      parts.push(`${"\t".repeat(depth)}${marker} ${words[(i + j) % words.length]} ${i}.${j}`);
    }
    parts.push("");
  }
  return `${parts.join("\n")}\n`;
}

/** The list items Markdown reads in a text: how many, how deep the deepest, and each one's line and depth. */
function listItems(text: string): { count: number; deepest: number; items: { line: number; depth: number }[] } {
  const items: { line: number; depth: number }[] = [];
  const walk = (node: { type: string; children?: unknown[]; position?: { start: { line: number } } }, depth: number) => {
    const d = node.type === "listItem" ? depth + 1 : depth;
    if (node.type === "listItem" && node.position) items.push({ line: node.position.start.line, depth: d });
    for (const c of node.children ?? []) walk(c as typeof node, d);
  };
  walk(parseTree(text) as unknown as Parameters<typeof walk>[0], 0);
  return { count: items.length, deepest: Math.max(0, ...items.map((x) => x.depth)), items };
}



/**
 * An edit deep in a list (--lists): typing most of the time, an input method, and the list keys:
 * Enter for a new item, Tab and Shift-Tab, Home then Backspace at the item's start.
 */
async function listEdit(page: Page, cdp: CDPSession, i: number) {
  const r = i % 20;
  if (r < 11) {
    const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
    await page.keyboard.press(ch === " " ? "Space" : ch);
  } else if (r === 11) {
    await page.keyboard.press("Backspace");
  } else if (r < 14) {
    await cdp.send("Input.imeSetComposition", { text: "shi", selectionStart: 3, selectionEnd: 3 });
    await idle(page);
    await cdp.send("Input.insertText", { text: "世界" });
  } else if (r === 14) {
    await page.keyboard.press("Enter");
  } else if (r === 15) {
    await page.keyboard.press("Tab");
  } else if (r === 16) {
    await page.keyboard.press("Shift+Tab");
  } else if (r === 17) {
    await page.keyboard.press("Home");
  } else if (r === 18) {
    await page.keyboard.press("Backspace");
  } else {
    await page.keyboard.press("End");
  }
  await idle(page);
}

/**
 * An edit in the emoji note (--emoji): typing, an input method, and every twenty keys a colon and
 * a name, the `:` menu opening as it is typed, then closed by Escape or an emoji taken by Enter.
 */
async function emojiEdit(page: Page, cdp: CDPSession, i: number) {
  const r = i % 20;
  if (r < 10) {
    const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
    await page.keyboard.press(ch === " " ? "Space" : ch);
  } else if (r === 10) {
    await page.keyboard.press("Backspace");
  } else if (r < 13) {
    await cdp.send("Input.imeSetComposition", { text: "shi", selectionStart: 3, selectionEnd: 3 });
    await idle(page);
    await cdp.send("Input.insertText", { text: "世界" });
  } else if (r === 13) {
    await page.keyboard.press("Space");
  } else if (r < 18) {
    await page.keyboard.press((EMOJI_PLAIN ? "rock" : ":roc")[r - 14] as string);
  } else if (r === 18 && EMOJI_PLAIN) {
    await page.keyboard.press("Space");
  } else if (r === 18) {
    // The menu is open on ":roc": half the time Escape, half the time Enter takes its first row.
    await page.keyboard.press(Math.floor(i / 20) % 2 ? "Enter" : "Escape");
    await idle(page);
    await page.keyboard.press("Space");
  } else {
    // A new paragraph, as the ordinary edits make one every twenty keys.
    await page.keyboard.press("Enter");
  }
  await idle(page);
}

async function edit(page: Page, cdp: CDPSession, i: number) {
  if (LISTS) return listEdit(page, cdp, i);
  if (EMOJI) return emojiEdit(page, cdp, i);
  if (LINKS) return linksEdit(page, cdp, i);
  const r = i % 20;
  if (r < 15) {
    // Typing: letters and spaces.
    const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
    await page.keyboard.press(ch === " " ? "Space" : ch);
  } else if (r < 17) {
    await page.keyboard.press("Backspace");
  } else if (r < 19) {
    // An input method: a composition, then its text committed.
    await cdp.send("Input.imeSetComposition", { text: "shi", selectionStart: 3, selectionEnd: 3 });
    await idle(page);
    await cdp.send("Input.insertText", { text: "世界" });
  } else {
    await page.keyboard.press("Enter");
  }
  await idle(page);
}

const work = mkdtempSync(join(tmpdir(), "pompom-typing-"));
const vault = join(work, "vault");
const text = LISTS
  ? listNote(100 * 1024)
  : EMOJI
    ? emojiNote(100 * 1024)
    : LINKS
      ? linksNote(100 * 1024)
      : longNote(100 * 1024, DENSE);
if (LISTS) {
  // The note must be the lists it says it is: about 2,000 items, five levels (Codex review).
  const read = listItems(text);
  console.log(`List-heavy note: ${read.count} items, ${read.deepest} levels deep`);
  if (read.count < 1800 || read.deepest < 5) throw new Error("the list-heavy note does not read as nested lists");
}
mkdirSync(vault, { recursive: true });
writeFileSync(join(vault, "Long note.md"), text);
if (ASSIST)
  writeFileSync(
    join(vault, "pompom.yaml"),
    `version: 1\nfix_typos: ${ASSIST_ONLY === "complete" ? "off" : "on"}\ncomplete_words: ${ASSIST_ONLY === "fix" ? "off" : "on"}\ncomplete_phrases: ${ASSIST_ONLY === "fix" ? "off" : "on"}\n`,
  );
if (ASSIST && !FILING) {
  // Fourteen days of daily notes, the phrases' context beside the long note's links
  // (docs/completion-plan.md, section 3), so completion asks for the next words as it would.
  mkdirSync(join(vault, "Daily"), { recursive: true });
  const now = new Date();
  for (let i = 1; i <= 14; i++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    writeFileSync(join(vault, "Daily", `${day}.md`), longNote(8 * 1024));
  }
}
else if (SPELLING_OFF) writeFileSync(join(vault, "pompom.yaml"), "version: 1\nspelling: off\n");
writeFileSync(join(vault, "World models.md"), "# World models\n\nA note to link to.\n");
/** Twenty unmarked blocks, one of each language the guess knows, with a line of prose between. */
const GUESS_LANGS = readdirSync(join(import.meta.dirname, "../fixtures/code-guess/guess")).sort();
const codeNote = () => {
  const parts = ["# Code blocks", ""];
  for (const [i, lang] of GUESS_LANGS.slice(0, 20).entries()) {
    const code = readFileSync(
      join(import.meta.dirname, "../fixtures/code-guess/guess", lang, "01.txt"),
      "utf8",
    ).trimEnd();
    parts.push(`Block ${i + 1}, from the notes on the workshop's tools. 第${i + 1}段代码。`, "");
    parts.push("```", code, "```", "");
  }
  // The twentieth: a diagram, which the guess offers as Diagram.
  parts.push("Block 20, the workshop's flow. 第20段代码。", "");
  parts.push("```", "flowchart LR", "  saw --> sand", "  sand --> oil", "```", "");
  parts.push("The end of the blocks.", "");
  return parts.join("\n");
};
if (CODE_GUESS) writeFileSync(join(vault, "Code blocks.md"), codeNote());
// The living margin on: other notes link to thirty of the long note's sections, each a mark in the
// margin, and what is typed here becomes changed blocks, each a bar, as the note saves.
writeFileSync(
  join(vault, "Linker.md"),
  `# Linker\n\n${Array.from({ length: 30 }, (_, i) => `See [[Long note#Section ${i * 3 + 1}]].`).join("\n\n")}\n`,
);
if (FILING) {
  // Thirty days of daily notes, each with passages that link to topic notes, as filing finds them.
  mkdirSync(join(vault, "Daily"), { recursive: true });
  for (const topic of ["Gripper", "Robot arm build", "Workshop"])
    writeFileSync(join(vault, `${topic}.md`), `# ${topic}\n\nThe ${topic.toLowerCase()} notes.\n`);
  const now = new Date();
  for (let i = 1; i <= 30; i++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    writeFileSync(
      join(vault, "Daily", `${day}.md`),
      `Fitted the new fingers on the [[Gripper]] today, day ${i}, and they held the cup.\n\n` +
        `- The [[Robot arm build]] got its base plate drilled, part ${i}\n` +
        `- Tidied the [[Workshop]] bench and put the tools back, round ${i}\n\n` +
        "Lunch with friends, and a walk afterwards.\n",
    );
  }
}
if (RELATED) {
  const from = process.env.POMPOM_MODEL_DIR;
  if (!from) throw new Error("--related needs POMPOM_MODEL_DIR: a folder with the model's three files.");
  cpSync(join(import.meta.dirname, "../fixtures/realistic-vault"), join(vault, "Realistic"), {
    recursive: true,
  });
  process.env.POMPOM_HOME = join(work, "home");
  await getModel({ from });
}
const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
  ...(FILING || RELATED
    ? {
        features: {
          ...readFeatures({}),
          "night-filing": FILING,
          "related-notes": RELATED,
        },
      }
    : {}),
});
while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
/** BENCH_REQUESTS=1: count the page's calls to Pompom by command, printed at the end. */
const requests = new Map<string, number>();
if (process.env.BENCH_REQUESTS === "1")
  page.on("request", (r) => {
    const m = /\/api\/(.+)$/.exec(new URL(r.url()).pathname);
    if (m?.[1]) requests.set(m[1], (requests.get(m[1]) ?? 0) + 1);
  });
process.on("exit", () => {
  if (requests.size) console.log("Calls:", JSON.stringify(Object.fromEntries([...requests].sort((x, y) => y[1] - x[1]))));
});
const cdp = await page.context().newCDPSession(page);
// An error on the page ends the measure with it, not a missing editor later.
page.on("pageerror", (e) => console.error(`page error: ${e.message}\n${e.stack ?? ""}`));
page.on("framenavigated", (f) => {
  if (f === page.mainFrame()) console.error(`page went to ${f.url()}`);
});
let marksShown = 0;
const results: Record<string, { counted: ReturnType<typeof stats>; raw: ReturnType<typeof stats> }> =
  {};
const take = async (name: string) => {
  const [counted, raw] = (await page.evaluate("window.__typing.take()")) as [number[], number[]];
  results[name] = { counted: stats(counted), raw: stats(raw) };
};
try {
  await page.goto(server.signInUrl());
  if (CONTENTS) {
    // Contents open, and fifty sections folded as the last visit left them.
    const lines = text.split("\n");
    const heads = lines.flatMap((t, i) => (t.startsWith("## ") ? [{ line: i + 1, text: t }] : []));
    const folds = heads.filter((_, i) => i % 6 === 2).slice(0, 50);
    await page.evaluate(
      ([f]) => {
        localStorage.setItem("pompom.left.tab", "contents");
        localStorage.setItem("pompom.left.open", "1");
        localStorage.setItem("pompom.folds:Long note.md", f as string);
      },
      [JSON.stringify(folds)],
    );
    // The column reads its choices when the page loads.
    await page.reload();
  }
  await page.goto(`${server.url}/#/note/${encodeURIComponent("Long note.md")}`);
  await page.locator(".live-editor .cm-content").waitFor();
  if (CONTENTS) {
    await page.locator(".contents-magnifier").click();
    await page.locator(".contents-field input").fill("robots");
    await page.waitForFunction('document.querySelectorAll(".contents-hit").length > 100', null, {
      timeout: 20_000,
    });
    console.log(
      `Contents: ${await page.evaluate('document.querySelectorAll(".contents a").length')} rows, ${await page.evaluate('document.querySelectorAll(".contents-hit").length')} matches shown, ${await page.evaluate('document.querySelectorAll(".cm-lp-folded").length')} folds`,
    );
  }
  await page.waitForFunction('document.querySelectorAll(".margin-mark").length >= 20', null, {
    timeout: 20_000,
  });
  await page.waitForTimeout(500);
  marksShown = (await page.evaluate('document.querySelectorAll(".margin-mark").length')) as number;
  await page.evaluate(PROBE);
  // At the end of a paragraph, as when writing on: in the middle of the note, or near its top.
  const at = async (where: "middle" | "top", centre = false) =>
    page.evaluate(`(() => {
      const v = document.querySelector(".live-editor").liveView;
      const doc = v.state.doc;
      const n = ${where === "middle" ? "Math.floor(doc.lines / 2)" : "8"};
      let line = doc.line(n);
      while (!line.text.trim() && line.number < doc.lines) line = doc.line(line.number + 1);
      v.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      v.focus();
    })()`);
  if (FIND) {
    await page.keyboard.press("ControlOrMeta+Alt+f");
    await page.locator(".find-bar .find-with").waitFor();
    if (FIND_PATTERN) await page.locator('.find-bar [role="switch"][aria-label="Pattern"]').click();
    await page.locator(".find-bar .find-query").fill(FIND_PATTERN ? "rob(o)ts?" : "robot");
    await page.locator(".find-bar .find-with").fill("android");
    await page.waitForFunction(
      () => / of \d{3,}/.test(document.querySelector(".find-bar .find-count")?.textContent ?? ""),
      null,
      { timeout: 20_000 },
    );
    console.log(`Find bar: ${await page.locator(".find-bar .find-count").innerText()}`);
  }
  await at("middle");
  await page.waitForTimeout(300);
  // Filing prepares its card on the server again and again while the keys are timed.
  if (FILING)
    await page.evaluate(`(() => {
      const ask = () => fetch("/api/file/run", { method: "POST", headers: { "content-type": "application/json", "x-pompom-session": localStorage.getItem("pompom.header") ?? "" }, body: "{}" }).then((r) => { window.__filingRuns = (window.__filingRuns ?? 0) + (r.ok ? 1 : 0); });
      window.__filing = setInterval(ask, 2000);
      ask();
    })()`);
  /**
   * --lists: the caret at the end of a level-3-or-deeper item's words nearest the note's middle, as
   * Markdown reads the note now (the edits change it), not timed.
   */
  const deep = async () => {
    const now = (await page.evaluate(
      'document.querySelector(".live-editor").liveView.state.doc.toString()',
    )) as string;
    const { items } = listItems(now);
    const lines = now.split("\n").length;
    const deepOnes = items.filter((x) => x.depth >= 3);
    if (!deepOnes.length) throw new Error("no deep item left to type in");
    const best = deepOnes.reduce((a, b) =>
      Math.abs(b.line - lines / 2) < Math.abs(a.line - lines / 2) ? b : a,
    );
    await page.evaluate(`(() => {
      const v = document.querySelector(".live-editor").liveView;
      const line = v.state.doc.line(${best.line});
      v.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
      v.focus();
    })()`);
    deepCount++;
  };
  let deepCount = 0;
  if (LISTS) await deep();
  // The PDF job hurried through the typing, given two more PDFs each time it has none left.
  let pdfRounds = 0;
  let pdfTimer: ReturnType<typeof setInterval> | undefined;
  let releasePdfs: (() => void) | undefined;
  if (PDFS) {
    const job = server.pdfJob;
    if (!job) throw new Error("--pdfs needs Captures on: the server has no PDF job.");
    releasePdfs = job.hurry();
    const more = () => {
      const r = pdfRounds++;
      const pages = (n: number, tag: string) =>
        makePdf({
          pages: Array.from({ length: n }, (_, k) => ({
            lines: Array.from(
              { length: 40 },
              (_, l) => `${tag} round ${r} page ${k + 1} line ${l + 1}: the grip held under load, then slipped.`,
            ),
          })),
        });
      writeFileSync(join(vault, "PDFs", `long-${r}.pdf`), pages(500, "long"));
      writeFileSync(join(vault, "Private", `scan-${r}.pdf`), pages(200, "scan"));
    };
    mkdirSync(join(vault, "PDFs"), { recursive: true });
    mkdirSync(join(vault, "Private"), { recursive: true });
    more();
    let quiet = 0;
    pdfTimer = setInterval(() => {
      quiet = job.progress ? 0 : quiet + 1;
      if (quiet === 3) more();
    }, 1000);
  }
  // With --emoji the profile (TYPING_PROFILE) is of the edits in the middle, the only round.
  if (PROFILE && EMOJI) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
  }
  for (let i = 0; i < (REST_ONLY || DIM_ONLY || CODE_GUESS ? 0 : EDITS); i++) {
    // Deep in a list again now and then: the keys above wander out of it.
    if (LISTS && i % 400 === 0 && i > 0) {
      await deep();
      await page.waitForTimeout(100);
    }
    await edit(page, cdp, i);
    // A pause now and then, so the note saves and the index takes it in while typing goes on.
    if (i % 400 === 399) await page.waitForTimeout(1300);
    if (i % 1000 === 999) process.stdout.write(`  ${i + 1} edits\n`);
  }
  if (!REST_ONLY && !DIM_ONLY && !CODE_GUESS)
    await take(
      `${EDITS} edits in the middle${LISTS ? ", deep in nested lists" : ""}${EMOJI ? ", emoji and the : menu" : ""}${LINKS ? ", walking and typing across links" : ""}${FIND ? `, the find bar open${FIND_PATTERN ? " with a pattern" : ""}` : ""}${FILING ? ", filing preparing its card" : ""}${RELATED ? ", related notes reading the vault" : ""}${PDFS ? ", the PDF job reading and copying pages" : ""}`,
    );
  if (RELATED) {
    const st = await page.evaluate(
      `fetch("/api/related/status", { method: "POST", headers: { "content-type": "application/json", "x-pompom-session": localStorage.getItem("pompom.header") ?? "" }, body: "{}" }).then((r) => r.json())`,
    );
    console.log(`Related notes meanwhile: ${JSON.stringify(st)}`);
  }
  if (PDFS) {
    clearInterval(pdfTimer);
    releasePdfs?.();
    console.log(`The PDF job was given ${pdfRounds * 2} PDFs (${pdfRounds * 700} pages) while the keys were timed.`);
  }
  if (FILING) {
    console.log(`Filing prepared its card ${await page.evaluate("window.__filingRuns")} times.`);
    await page.evaluate("clearInterval(window.__filing)");
  }
  // Typing with Dim the rest on (step 6): the setting is chosen in the note's menu, as a person does,
  // then the same edits are made in the middle of the note. Each key may move the caret's block or
  // line, so the dimming and the steady line are in the timed path. Turned off again after.
  if (!REST_ONLY && !ONLY_MAIN && !CODE_GUESS) {
    const dim = async () => {
      await page.locator(".note-menu-button").click();
      await page.locator('.note-menu-item[data-row="dim-the-rest"]').click();
      await page.waitForTimeout(500);
    };
    await dim();
    await at("middle");
    await page.waitForTimeout(300);
    await page.evaluate("window.__typing.take()");
    for (let i = 0; i < DIM_EDITS; i++) {
      await edit(page, cdp, i);
      if (i % 400 === 399) await page.waitForTimeout(1300);
      if (i % 1000 === 999) process.stdout.write(`  ${i + 1} edits with Dim the rest on\n`);
    }
    await take("typing with Dim the rest on");
    await dim();
  }
  // The worst case for anything drawn from the whole note: a fence typed near the top, which
  // turns everything after it into code, then removed.
  await at("top");
  await page.evaluate("window.__typing.take()");
  if (PROFILE && !DOT_ONLY && !EMOJI) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
  }
  for (let round = 0; round < (REST_ONLY || DIM_ONLY || ONLY_MAIN || CODE_GUESS ? 0 : 20); round++) {
    for (const k of ["Enter", "`", "`", "`", "Backspace", "Backspace", "Backspace", "Backspace"]) {
      await page.keyboard.press(k);
      await idle(page);
    }
  }
  if (!REST_ONLY && !DIM_ONLY && !ONLY_MAIN && !CODE_GUESS) await take("a fence typed near the top");
  // The code language guess (docs/code-language-guess-plan.md, section 9): a note of twenty unmarked
  // blocks. Each round puts the caret in the prose, changes every block in or near the window, so
  // their guesses are made again from cold; pauses past the 1.5 s the guess waits for, with a different lag each round
  // so keys land as the guesses run; then types and composes. Each guess is counted with the time it
  // was made, so the round can say that guesses ran while the keys were timed.
  if (CODE_GUESS) {
    await page.goto(`${server.url}/#/note/${encodeURIComponent("Code blocks.md")}`);
    await page.waitForFunction(
      'document.querySelector(".live-editor")?.liveView?.state.doc.toString().includes("The end of the blocks")',
    );
    await page.evaluate(`(() => {
      const v = document.querySelector(".live-editor").liveView;
      const own = v.dispatch.bind(v);
      window.__guesses = [];
      v.dispatch = (...specs) => {
        for (const s of specs) {
          const effects = s && !Array.isArray(s) && "effects" in s ? [s.effects].flat() : [];
          if (effects.some((e) => e?.value && "guess" in e.value)) window.__guesses.push(performance.now());
        }
        return own(...specs);
      };
    })()`);
    // The first guesses, at rest, before anything is timed.
    await page.locator(".live-editor .cm-content").click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(4000);
    const first = (await page.evaluate("window.__guesses.length")) as number;
    const during: number[] = [];
    let made = 0;
    const guessing = { work: [] as number[], shown: [] as number[] };
    const grab = async () => {
      const [w, sh] = (await page.evaluate("window.__typing.take()")) as [number[], number[]];
      guessing.work.push(...w);
      guessing.shown.push(...sh);
    };
    await page.evaluate("window.__typing.take()");
    for (let r = 0; r < GUESS_ROUNDS; r++) {
      // Every block in or near the window changed (a comment line added inside each), untimed, so
      // each is guessed again from cold; then the caret in the prose between them.
      await page.evaluate(`(() => {
        const v = document.querySelector(".live-editor").liveView;
        const prose = v.state.doc.toString().indexOf("Block ${(r % 16) + 3},");
        v.dispatch({ selection: { anchor: prose + 5 }, scrollIntoView: true });
        v.focus();
      })()`);
      await page.waitForTimeout(100);
      await page.evaluate(`(() => {
        const v = document.querySelector(".live-editor").liveView;
        const doc = v.state.doc.toString();
        // A space at the end of each block's last line: its shape and its first line, which the
        // guess reads most, stay as they were, so each is guessed again as it was the first time.
        const fences = [...doc.matchAll(/^\\x60\\x60\\x60$/gm)].map((m) => m.index);
        const changes = fences
          .filter((at, i) => i % 2 === 1 && at >= v.viewport.from && at <= v.viewport.to)
          .map((at) => ({ from: at - 1, insert: " " }));
        v.dispatch({ changes });
        window.__changedAt = performance.now();
      })()`);
      await page.evaluate("window.__typing.take()");
      const before = (await page.evaluate("window.__guesses.length")) as number;
      // Around the end of the pause, 1490 to 1530 ms: the first keys come as the guesses start (a key
      // before the pause ends only starts it again, which the round counts as no guess).
      // Timed from the change itself, in the page, since the pause starts there.
      const t0 = (await page.evaluate(
        `new Promise((r) => setTimeout(() => r(performance.now()), Math.max(0, window.__changedAt + ${1480 + (r % 8) * 8} - performance.now())))`,
      )) as number;
      for (let i = 0; i < 40; i++) await edit(page, cdp, r * 40 + i);
      const t1 = (await page.evaluate("performance.now()")) as number;
      await grab();
      const times = ((await page.evaluate("window.__guesses")) as number[]).slice(before);
      made += times.length;
      during.push(times.filter((t) => t >= t0 && t <= t1).length);
      // Enough quiet after the keys for every block to be guessed before the next round.
      await page.waitForTimeout(2500);
    }
    const after = (await page.evaluate("window.__guesses.length")) as number;
    console.log(
      `  Code guess: ${first} guesses at rest before timing, ${after - first} in the ${GUESS_ROUNDS} rounds (${made} by the end of each round's keys), ${during.reduce((a, b) => a + b, 0)} made while keys were timed, in ${during.filter((n) => n > 0).length} of ${GUESS_ROUNDS} rounds`,
    );
    if (after - first === 0) throw new Error("No guess was made in the timed rounds: the round measured nothing.");
    if (!during.some((n) => n > 0))
      throw new Error("No guess was on its way as the keys came: the round measured plain typing.");
    results["typing while twenty unmarked blocks are guessed"] = {
      counted: stats(guessing.work),
      raw: stats(guessing.shown),
    };
  }
  // The block cursor at rest (docs/keyboard-plan.md, step 1): a letter written, Escape, and the first
  // Down after it. The edit makes the note's blocks be read again; Escape lands the cursor on the
  // block just written in, and the Down after it moves over the blocks. Both are keys the writer
  // presses, so both are held to the typing budget. The pauses let the note be saved and drawn
  // afresh (Escape asks for that at once), which is not what is timed.
  const stepOut = { work: [] as number[], shown: [] as number[] };
  const firstDown = { work: [] as number[], shown: [] as number[] };
  /** The caret's line in the middle of the window, so the Down after Escape need not scroll. */
  const centre = () =>
    page.evaluate(`(() => {
      const v = document.querySelector(".live-editor").liveView;
      const c = v.coordsAtPos(v.state.selection.main.head);
      if (c) window.scrollBy(0, (c.top + c.bottom) / 2 - window.innerHeight / 2);
    })()`);
  const grab = async (into: typeof stepOut) => {
    const [w, s] = (await page.evaluate("window.__typing.take()")) as [number[], number[]];
    into.work.push(...w);
    into.shown.push(...s);
  };
  const scrolling = { work: [] as number[], shown: [] as number[] };
  const labelled = { work: [] as number[], shown: [] as number[] };
  const unlabelled = { work: [] as number[], shown: [] as number[] };
  for (let i = 0; i < (DOT_ONLY || DIM_ONLY || ONLY_MAIN || CODE_GUESS ? 0 : REST_ROUNDS); i++) {
    await at(i % 2 ? "middle" : "top");
    await page.waitForTimeout(100);
    await centre();
    await page.waitForTimeout(300);
    await page.keyboard.press("x");
    await idle(page);
    // Long enough for the note to be saved and its fresh drawing to arrive, so Escape alone is timed.
    await page.waitForTimeout(3500);
    await page.evaluate("window.__typing.take()");
    await page.keyboard.press("Escape");
    await idle(page);
    await grab(stepOut);
    await page.waitForTimeout(3500);
    await page.keyboard.press("ArrowDown");
    await idle(page);
    await grab(firstDown);
    // Then Downs that carry the cursor out of the window: the page scrolls by the smallest amount.
    await page.evaluate("window.__typing.take()");
    for (let k = 0; k < 14; k++) {
      await page.keyboard.press("ArrowDown");
      await idle(page);
    }
    await grab(scrolling);
    // G (docs/keyboard-plan.md, step 5): labels on every block and link in the window, then Escape
    // takes them away. Drawn for the window only, so the cost is what is on screen.
    await page.evaluate("window.__typing.take()");
    await page.keyboard.press("g");
    await idle(page);
    await grab(labelled);
    await page.evaluate("window.__typing.take()");
    await page.keyboard.press("Escape");
    await idle(page);
    await grab(unlabelled);
    if (i % 10 === 9) process.stdout.write(`  ${i + 1} rounds at rest\n`);
  }
  // `.` at rest (docs/keyboard-plan.md, step 2): the last menu action again, twenty times in a row.
  // Duplicate is chosen from the menu once (Space, D); each `.` then duplicates the block again,
  // which reads the note's blocks anew and parses it, so the 100 KB note is the worst case.
  const dots = { work: [] as number[], shown: [] as number[] };
  for (let i = 0; i < (DIM_ONLY || ONLY_MAIN || CODE_GUESS ? 0 : DOT_ROUNDS); i++) {
    await at(i % 2 ? "middle" : "top");
    await page.waitForTimeout(100);
    await centre();
    await page.waitForTimeout(300);
    await page.keyboard.press("x");
    await idle(page);
    await page.waitForTimeout(3500);
    await page.keyboard.press("Escape");
    await idle(page);
    await page.waitForTimeout(3500);
    await page.keyboard.press("ArrowDown");
    await idle(page);
    await page.keyboard.press("Space");
    await page.waitForSelector(".block-menu");
    await page.keyboard.press("d");
    await page.waitForTimeout(3500);
    if (DOT_ONLY && PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.start");
    }
    for (let k = 0; k < 20; k++) {
      await page.evaluate("window.__typing.take()");
      await page.keyboard.press(".");
      await idle(page);
      await grab(dots);
      await page.waitForTimeout(120);
    }
    if (DOT_ONLY && PROFILE) {
      const { profile } = await cdp.send("Profiler.stop");
      writeFileSync(PROFILE, JSON.stringify(profile));
    }
    if (i % 2 === 1) process.stdout.write(`  ${i + 1} rounds of twenty . presses\n`);
  }
  // The same, with Escape 50 to 100 ms after the last letter, before anything has read the note's
  // blocks in idle time: the cursor must land from the text, and there must still be a block cursor after the Down
  // (never the page scrolling in its place).
  const quickOut = { work: [] as number[], shown: [] as number[] };
  const quickDown = { work: [] as number[], shown: [] as number[] };
  let missing = 0;
  for (let i = 0; i < (DOT_ONLY || DIM_ONLY || ONLY_MAIN || CODE_GUESS ? 0 : REST_ROUNDS); i++) {
    await at(i % 2 ? "middle" : "top");
    await page.waitForTimeout(100);
    await page.keyboard.press("x");
    await idle(page);
    await page.waitForTimeout(50 + (i % 6) * 10);
    await page.evaluate("window.__typing.take()");
    await page.keyboard.press("Escape");
    await idle(page);
    await grab(quickOut);
    await page.keyboard.press("ArrowDown");
    await idle(page);
    await grab(quickDown);
    await page.waitForTimeout(300);
    const on = await page.evaluate(
      'document.querySelector(".cm-line.cm-kb-cursor") !== null || document.querySelector(".kb-tint.is-on") !== null',
    );
    if (!on) missing++;
  }
  if (!CODE_GUESS)
    console.log(`  Down right after a quick Escape: no block cursor after the Down in ${missing} of ${REST_ROUNDS}`);
  results["Escape 50 to 100 ms after typing"] = {
    counted: stats(quickOut.work),
    raw: stats(quickOut.shown),
  };
  results["the first Down after that Escape"] = {
    counted: stats(quickDown.work),
    raw: stats(quickDown.shown),
  };
  results["twenty . presses (repeat the last menu action)"] = {
    counted: stats(dots.work),
    raw: stats(dots.shown),
  };
  results["Downs that scroll the page"] = {
    counted: stats(scrolling.work),
    raw: stats(scrolling.shown),
  };
  results["G (jump labels on the window)"] = {
    counted: stats(labelled.work),
    raw: stats(labelled.shown),
  };
  results["Escape after G (labels away)"] = {
    counted: stats(unlabelled.work),
    raw: stats(unlabelled.shown),
  };
  results["Escape after an edit"] = { counted: stats(stepOut.work), raw: stats(stepOut.shown) };
  results["the first Down after Escape"] = {
    counted: stats(firstDown.work),
    raw: stats(firstDown.shown),
  };
  if (PROFILE && !DOT_ONLY) {
    const { profile } = await cdp.send("Profiler.stop");
    writeFileSync(PROFILE, JSON.stringify(profile));
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
const fmt = (x: number) => x.toFixed(1);
const line = (s: ReturnType<typeof stats>, judged: boolean) =>
  `p50 ${fmt(s.p50)} ms, p95 ${fmt(s.p95)} ms${judged ? (s.p95 <= BUDGET.p95 ? " ok" : " OVER") : ""}, max ${fmt(s.max)} ms${judged ? (s.max <= BUDGET.max ? " ok" : " OVER") : ""}, over a frame ${s.over} of ${s.n}`;
console.log(`Load average at the end: ${loadavg().map((x) => x.toFixed(1)).join(" ")}`);
console.log(
  `Typing in a ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB note, with ${marksShown} marks in the margin at the start`,
);
for (const [name, r] of Object.entries(results)) {
  if (r.counted.n === 0) continue;
  console.log(`${name}, work: ${line(r.counted, true)}`);
  console.log(`${" ".repeat(name.length)}  to the screen: ${line(r.raw, false)}`);
}
