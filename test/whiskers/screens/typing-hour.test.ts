// An hour of typing in Today (docs/note-enhance-plan.md, check 1a.5; rule 15, "Writing a joy"): a
// scripted session of ordinary writing in the day's note, English, Chinese through an input method,
// and mixed, with typos taken back, new paragraphs, and saving and indexing running as they do. It
// fails on:
// - a lost word: the editor's text is not what was typed, or the file on disk is not the editor's
//   text once saving has caught up;
// - a slow key, from its event to the frame that shows it. Timed by bench/typing-probe.ts's probe in
//   the page (performance.now, a frame's callback and a task posted from it), not by the browser's own
//   trace, so it is close to the speed budget's measure but not the same. The short session, run
//   beside the editing suite on a busy machine, fails only on a gross stall: a key over 300 ms, or
//   more than 1% of keys over the budget's 100 ms ceiling; its 95th percentile is printed, not judged.
//   The hour, run alone, fails on any key over 100 ms and on the 95th percentile of the page's work
//   per key over 16.7 ms, leaving out only keys while the machine itself stalled: a heartbeat in a
//   process of its own (not this one, where the server runs, so a save or an index slowing the server
//   cannot pass for the machine) logs every moment its timers ran late, and a key whose own window,
//   from its event to its frame, holds such a moment is the machine's (a busy VM), listed and not
//   failed. If more than 1% of keys are the machine's, the run says it could not judge the ceiling
//   (TYPING-NOT-JUDGED, which reaches the nightly's summary), and does not fail on it either;
// - keys not measured: fewer than 95% of the keys typed reached the probe;
// - a jump: the paragraph being typed moves on screen while its own words are typed, or the
//   caret moves by more than a line and a half in one key (typing-jump.ts; an empty line folded
//   above the window and made up for in the same frame moves the paragraph in the note only, and
//   is printed, not failed);
// - growing memory: the page's heap, after a garbage collection, grows past its allowance;
// - something new changing on screen outside the editor while typing: every place that changes is
//   listed below with why it may (asked for, set, or needed to protect the words); a place not on
//   the list fails, so a new one is judged before it ships. The session pauses 3 s after each disk
//   check, as a writer does; past 700 ms without a key the page is at rest and not judged, except
//   the mascot: a mood other than writing within 2500 ms of a key fails, and surprised or worried
//   at any time (only this test writes), each mood printed with its time since the last key.
//   A change the page shows only after a long task is placed at the page's last tick before it,
//   the earliest it can have been made, never at the moment it was seen.
//
// What it does not judge: how a key feels (only its time), anything after typing stops (History, the
// margin at rest), other screens than Today, WebKit (the input method is Chromium's own protocol),
// and a machine too busy to judge (said, not failed). The 95th percentile on the browser's own trace
// is bench:typing's, on the reference Mac.
//
// Two lengths. By default a short session (about a minute of typing), in Whiskers' full mode and
// alone in the nightly just before the hour (typing-short), kept out of every merge's stages, where
// it would type under other files' load (package.json's test:unit excludes it). It returns to the
// merges only once the mascot's check leaves out moods inside heartbeat stalls or after a gap past
// the writing mood, and about 10 runs under load pass (Stream C's second review, 3 December 2026); with
// POMPOM_TYPING_HOUR=long a whole hour (POMPOM_TYPING_MINUTES to choose), the nightly's typing-long
// stage, like random-long. The seed is printed; POMPOM_TYPING_SEED repeats a session.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BUDGET, PROBE } from "../../../bench/typing-probe.ts";
import { chromiumOnly } from "../../engine.ts";
import { editorText, type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";
import { jumpOf, type Key, type Where } from "./typing-jump.ts";

const LONG = process.env.POMPOM_TYPING_HOUR === "long";
const MINUTES = Number(process.env.POMPOM_TYPING_MINUTES ?? (LONG ? 60 : 1));
const SEED = Number(process.env.POMPOM_TYPING_SEED ?? Date.now() % 1_000_000);
/** The typing budget's ceiling: no key slower than this from its event to its frame. */
const CEILING_MS = 100;
/** The short session's gross stall: any key slower than this fails it, however busy the machine. */
const STALL_MS = 300;
/** The share of keys over the ceiling the short session allows (a busy machine); the hour allows none of the page's own. */
const SLOW_SHARE = 0.01;
/** A heartbeat's timers late by more than this, within a key's window, mean the machine stalled. */
const MACHINE_LATE_MS = 30;
/** The mascot shows "writing" this long after each key (apps/web/src/mascot/mood.ts, TYPING_MS). */
const MASCOT_WRITING_MS = 2500;
/** Past this long without a key the page is at rest (the margin's own rest, live/margin.ts): what
 *  changes then is not judged as changing while typing, except the mascot's surprised or worried. */
const REST_MS = 700;
/** The page's own tick, to place a change seen late, after a long task, where it can have been made. */
const PAGE_TICK_MS = 10;
/** A tick later than this means the page was busy: a change it then shows is placed at the tick. */
const PAGE_BLOCKED_MS = 100;
/** The heap may grow by this much past its first measure after the warm-up (the note grows too). */
const HEAP_ALLOWANCE_MB = LONG ? 40 : 15;

/**
 * Every place outside the editor that may change while someone types, and why. The test fails on
 * any other: rule 15, only what was asked for, set, or needed to protect the words shows while
 * writing. Each entry: a CSS selector, how it may change, and the reason. "self": only its own
 * class, style, data-mood or hidden (a mood, a fade, hidden while typing), so nothing drawn inside it while typing goes unseen
 * (Stream A's review, 3 December 2026); "within": anything inside it, its words included.
 */
const MAY_CHANGE: Array<[selector: string, how: "self" | "within", why: string]> = [
  // Set: the mascot by the name switches to "writing while you type" and reads the note's mood
  // (design/README.md, the mascot).
  [".topbar .brand", "self", "set: the mascot's writing mood"],
  // Its drawing, swapped or changed: judged by mood and time since a key in the observer below.
  [".topbar .brand .mascot", "self", "set: the mascot's writing mood"],
  // Needed to protect the words: the card's corner says Editing, Saving and Saved.
  [".live-state", "within", "protects the words: Editing, Saving, Saved"],
  // Asked for: the line under the title counts words and backlinks (NotePage, the note's meta line).
  [".note-meta", "within", "asked for: the word count under the title"],
  // Set: the living margin's marks go quiet while you type (opacity 0, nothing measured or drawn),
  // and come back at rest (26 November 2026, the living margin).
  [".margin-strip", "self", "set: the margin's marks go quiet while typing"],
  [".margin-layer", "self", "set: the margin's marks go quiet while typing"],
  // Asked for: the rail's History lists each save as it is kept, in the rail beside the note, not
  // near the line. Listed until History updates at rest (A, by 11 Dec), then taken off this list.
  [".history", "within", "until History updates at rest (A, by 11 Dec)"],
  // Not on screen: the print copy is kept current for printing and drawn only in print.
  [".print-copy", "within", "not drawn on screen: the copy for printing"],
];

const pad = (n: number) => String(n).padStart(2, "0");
/** The day's note, named when the harness starts, not when this file loads: a run started just
 *  before midnight would otherwise open a day that is already over (Stream A's review). */
let TODAY = "";
let TODAY_NOTE = "";

/** A small seeded random, so a failing session can be typed again. */
function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// What is written: plain sentences, nothing the editor would turn into something else (no list
// marks, brackets or quotes that pair, no links), so what is typed is exactly what the text holds.
const ENGLISH = [
  "The gripper pads arrived this morning and they feel softer than the last ones.",
  "I should try the new controller on the long arm before lunch.",
  "Reading about world models again, the planning part still seems the hardest.",
  "Two fingers might be enough for most of the small parts on the bench.",
  "The robot dropped the cup twice, both times when the light changed.",
];
// Chinese, as an input method gives it: the pinyin typed, then the characters chosen.
const CHINESE: Array<[pinyin: string, chosen: string]> = [
  ["jintian", "今天"],
  ["shiyan", "实验"],
  ["hen", "很"],
  ["shunli", "顺利"],
  ["jiqiren", "机器人"],
  ["xuexi", "学习"],
  ["moxing", "模型"],
  ["wenti", "问题"],
];
const ZH_PUNCT = ["，", "。"];

let h: Harness;
beforeAll(async () => {
  const now = new Date();
  TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  TODAY_NOTE = `Daily/${TODAY}.md`;
  h = await startHarness({
    notes: { [TODAY_NOTE]: `# ${TODAY}\n\nA first line from the morning.\n` },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/**
 * Where things are after a key: the editor's top on the page (a shift of everything, or a scroll),
 * in the editor's own coordinates the caret and the start of its paragraph, and both on screen.
 * coordsAtPos comes first: it can run a pending measure, which can scroll, so the editor's top is
 * read after it, never before.
 */
const where = (page: Page): Promise<Where> =>
  page.evaluate(() => {
    const v = (
      document.querySelector(".live-editor") as unknown as {
        liveView: {
          state: {
            selection: { main: { head: number } };
            doc: { lineAt(p: number): { from: number; number: number } };
          };
          coordsAtPos(p: number): { top: number } | null;
          contentDOM: HTMLElement;
          defaultLineHeight: number;
        };
      }
    ).liveView;
    const head = v.state.selection.main.head;
    const line = v.state.doc.lineAt(head);
    const caretOnScreen = v.coordsAtPos(head)?.top ?? Number.NaN;
    const paraOnScreen = v.coordsAtPos(line.from)?.top ?? Number.NaN;
    const base = v.contentDOM.getBoundingClientRect().top;
    return {
      line: line.number,
      base,
      caret: caretOnScreen - base,
      para: paraOnScreen - base,
      caretOnScreen,
      paraOnScreen,
      lineHeight: v.defaultLineHeight,
    };
  });

/**
 * A heartbeat in a process of its own: a 10 ms timer, and every moment it ran late by more than a few
 * ms, as [from, to] on the clock (Date.now). Neither the page's work nor the server's (which runs in
 * this test's process) can make it late; a stalled machine does (Stream C's review, 3 December 2026).
 */
function heartbeat() {
  const stalls: Array<[from: number, to: number, late: number]> = [];
  const child = spawn(
    process.execPath,
    [
      "-e",
      "let t=Date.now();const tick=()=>{const n=Date.now();const late=n-t-10;if(late>5)process.stdout.write(n+' '+late+'\\n');t=n;setTimeout(tick,10)};setTimeout(tick,10);",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  // A heartbeat that could not start leaves every key the page's, judged strictly.
  child.on("error", () => {});
  let rest = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const [at, late] = line.split(" ").map(Number);
      if (at && late !== undefined) stalls.push([at - late - 10, at, late]);
    }
  });
  return {
    /** How late the heartbeat ran at worst within [from, to], in ms. */
    lateIn: (from: number, to: number) =>
      stalls.reduce(
        (worst, [a, b, late]) => (a <= to && b >= from ? Math.max(worst, late) : worst),
        0,
      ),
    stop: () => child.kill(),
  };
}

/** The heap after a garbage collection, in MB. */
async function heap(cdp: CDPSession): Promise<number> {
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
  return used / 1024 / 1024;
}

describe("an hour of typing in Today: no lost word, no slow key, no jump, no growing memory, nothing new changing (rule 15, check 1a.5)", () => {
  test(
    `a session of ${MINUTES} minute${MINUTES === 1 ? "" : "s"}, English, Chinese and mixed`,
    async () => {
      chromiumOnly("the input method is driven through Chromium's own protocol (CDP)");
      console.log(`typing session: ${MINUTES} min, seed ${SEED} (POMPOM_TYPING_SEED to repeat)`);
      const rnd = random(SEED);
      const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
      const w = await watchedPage(h);
      const { page } = w;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const beat = heartbeat();
      try {
        await page.evaluate((hash) => {
          location.hash = hash;
        }, "#/");
        await expect
          .poll(() => editorText(page), { timeout: 15_000 })
          .toContain("A first line from the morning.");
        await settled(page, 30_000);
        await page.evaluate(PROBE);
        // What changes outside the editor while typing, and where.
        await page.evaluate(
          ({ listed, writingMs, restMs, tickMs, blockedMs }) => {
            // When the last key came, and each mood the mascot showed with how long after it.
            let lastKey = performance.now();
            for (const type of ["keydown", "beforeinput", "compositionupdate"])
              window.addEventListener(type, () => (lastKey = performance.now()), true);
            // When the page last ran a task of its own. A change is seen only when the task that
            // made it ends, so after a long task "now" may be long after the change: the change
            // was made after this tick ran, and is placed there, the earliest it can have been
            // (Stream C's third review, 3 December 2026: a change made while typing, in a long
            // task, read as past 700 ms and was left out as rest).
            let lastTick = performance.now();
            setInterval(() => (lastTick = performance.now()), tickMs);
            const sinceKey = () => {
              const now = performance.now();
              return now - lastTick > blockedMs ? Math.max(0, lastTick - lastKey) : now - lastKey;
            };
            const moods: Array<[mood: string, sinceKey: number]> = [];
            // Each change outside the editor: under a listed place, counted by its selector; else by a
            // name made of its own and its parents' classes, for the failure to say where.
            const seen = new Map<string, number>();
            const name = (n: Node | null): string => {
              let el = n instanceof Element ? n : (n?.parentElement ?? null);
              const parts: string[] = [];
              while (el && el !== document.body && parts.length < 3) {
                const cls = [...el.classList].filter((c) => !/^cm-|^_|\d{3,}/.test(c)).slice(0, 2);
                if (cls.length || el.id) parts.unshift(el.id ? `#${el.id}` : `.${cls.join(".")}`);
                el = el.parentElement;
              }
              return parts.join(" ") || "(body)";
            };
            // Its own class, style, mood, or whether it shows at all (the margin's strip is hidden while
            // typing), never anything drawn inside it.
            const SELF = new Set(["class", "style", "data-mood", "hidden"]);
            const watch = new MutationObserver((records) => {
              for (const r of records) {
                const el = r.target instanceof Element ? r.target : r.target.parentElement;
                if (!el || el.closest(".live-editor")) continue;
                // A "self" place: only its own class, style or mood; a "within" place: anything in it.
                // Hidden only going on is quiet; coming back while typing is something shown, so
                // unlisted (Stream A's recheck, 3 December 2026).
                const at = listed.find(([sel, how]) =>
                  how === "self"
                    ? r.type === "attributes" &&
                      SELF.has(r.attributeName ?? "") &&
                      r.target instanceof Element &&
                      r.target.matches(sel) &&
                      (r.attributeName !== "hidden" || r.target.hasAttribute("hidden"))
                    : el.closest(sel),
                );
                const since = sinceKey();
                // The mascot by the name (Stream A, 3 December 2026, rule 15): each drawing put in
                // (LiveMascot remounts one span a mood), change inside it or mood set is judged by
                // the mood it shows and how long after the last key. "writing" is fine however late
                // under load; another mood within 2500 ms of a key fails (the writing mood lasts that
                // long), after a longer gap it is the mascot falling back at rest and passes;
                // "surprised" (a change from elsewhere) or "worried" (a save conflict) fails at any
                // time, as only this test writes. A drawing only taken away shows nothing new.
                const swap =
                  r.type === "childList" &&
                  r.target instanceof Element &&
                  r.target.matches(".topbar .brand") &&
                  [...r.addedNodes, ...r.removedNodes].every(
                    (n) => n instanceof Element && n.classList.contains("mascot-live"),
                  );
                const drawn = swap
                  ? (
                      [...r.addedNodes].find((n) => n instanceof Element) as Element | undefined
                    )?.querySelector(".mascot")
                  : el.closest(".topbar .brand .mascot");
                let key: string;
                if (swap && !drawn) key = "listed .topbar .brand .mascot (taken away)";
                else if (drawn) {
                  const mood = drawn.getAttribute("data-mood") ?? "none";
                  moods.push([mood, Math.round(since)]);
                  key =
                    mood === "surprised" || mood === "worried"
                      ? `.topbar .brand .mascot (mood ${mood}, only the test writes)`
                      : mood !== "writing" && since < writingMs
                        ? `.topbar .brand .mascot (mood ${mood} within ${writingMs} ms of a key)`
                        : `listed .topbar .brand .mascot (${mood === "writing" ? "writing" : "at rest"})`;
                } else if (since >= restMs) key = "at rest, not judged";
                // An unlisted change says what changed, for the failure to be judged.
                else
                  key = at
                    ? `listed ${at[0]}`
                    : `${name(r.target)} (${r.type === "attributes" ? `attribute ${r.attributeName}` : r.type})`;
                seen.set(key, (seen.get(key) ?? 0) + 1);
              }
            });
            (window as unknown as { __outside: unknown }).__outside = {
              start: () =>
                watch.observe(document.body, {
                  subtree: true,
                  childList: true,
                  characterData: true,
                  attributes: true,
                  attributeFilter: ["class", "style", "hidden", "data-mood", "aria-label", "title"],
                }),
              take: () => [...seen.entries()],
              moods: () => moods,
            };
          },
          {
            listed: MAY_CHANGE.map(([sel, how]) => [sel, how] as const),
            writingMs: MASCOT_WRITING_MS,
            restMs: REST_MS,
            tickMs: PAGE_TICK_MS,
            blockedMs: PAGE_BLOCKED_MS,
          },
        );

        // The caret at the note's end, on a new paragraph.
        await page.evaluate(() => {
          const v = (
            document.querySelector(".live-editor") as unknown as {
              liveView: {
                state: { doc: { length: number } };
                dispatch(t: unknown): void;
                focus(): void;
              };
            }
          ).liveView;
          v.focus();
          v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true });
        });
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await settled(page);
        const before = (await editorText(page)) ?? "";
        let typed = "";
        await page.evaluate("window.__typing.take()");
        await page.evaluate("window.__outside.start()");

        const shown: number[] = [];
        /** The page's work for each edit, and its window on the clock, in the same order. */
        const works: number[] = [];
        const windows: Array<[number, number]> = [];
        /** Keys over the ceiling, with the window the heartbeat is asked about afterwards. */
        const slowKeys: Array<{
          key: number;
          what: string;
          ms: number;
          window: [number, number];
          late: number;
          load: number;
        }> = [];
        const jumps: string[] = [];
        /** Folds above the window the editor made up for: printed, never failed. */
        const folds: string[] = [];
        const heaps: Array<[minute: number, mb: number]> = [];
        const losses: string[] = [];
        let keys = 0;
        const t0 = Date.now();
        const end = t0 + MINUTES * 60_000;
        let nextHeap = t0 + 20_000;
        let nextDisk = t0 + (LONG ? 5 * 60_000 : 30_000);

        /** After one key: its time to the screen, and whether the line or the caret jumped. */
        let last = await where(page);
        const afterKey = async (what: string, key: Key) => {
          keys++;
          await page.evaluate("window.__typing.idle()");
          const [work, times, when] = (await page.evaluate("window.__typing.take()")) as [
            number[],
            number[],
            Array<[number, number]>,
          ];
          shown.push(...times);
          works.push(...work);
          windows.push(...when);
          const worst = Math.max(0, ...times);
          const i = times.indexOf(worst);
          if (worst > CEILING_MS)
            slowKeys.push({
              key: keys,
              what,
              ms: worst,
              window: when[i] ?? [Date.now() - worst, Date.now()],
              late: 0,
              load: loadavg()[0] ?? 0,
            });
          const now = await where(page);
          const { jump, fold } = jumpOf(last, now, key);
          if (jump) jumps.push(`key ${keys} (${what}): ${jump}`);
          if (fold) folds.push(`key ${keys} (${what}): ${fold}`);
          last = now;
        };
        const typeChar = async (ch: string) => {
          await page.keyboard.type(ch);
          typed += ch;
          await afterKey(ch, "letter");
          await page.waitForTimeout(40 + rnd() * 120);
        };
        const compose = async (pinyin: string, chosen: string) => {
          for (let i = 1; i <= pinyin.length; i++) {
            await cdp.send("Input.imeSetComposition", {
              text: pinyin.slice(0, i),
              selectionStart: i,
              selectionEnd: i,
            });
            await afterKey(`${pinyin.slice(0, i)} (composing)`, "letter");
            await page.waitForTimeout(40 + rnd() * 100);
          }
          await cdp.send("Input.insertText", { text: chosen });
          typed += chosen;
          await afterKey(chosen, "commit");
          await page.waitForTimeout(80 + rnd() * 200);
        };
        const typo = async () => {
          await typeChar("x");
          await page.keyboard.press("Backspace");
          typed = typed.slice(0, -1);
          await afterKey("Backspace", "back");
        };
        const newParagraph = async () => {
          await page.keyboard.press("Enter");
          await afterKey("Enter", "enter");
          await page.keyboard.press("Enter");
          typed += "\n\n";
          await afterKey("Enter", "enter");
        };
        const checkText = async (when: string) => {
          const text = await editorText(page);
          if (text !== before + typed)
            losses.push(
              `${when}: the editor holds ${JSON.stringify((text ?? "").slice(before.length).slice(-80))}, typed ${JSON.stringify(typed.slice(-80))}`,
            );
        };
        const checkDisk = async (when: string) => {
          // Until a save still waiting its turn after typing is written too, not only one in flight.
          await page.evaluate(
            (ms) =>
              (
                window as unknown as {
                  pompomSettled: (ms: number, o: { saved: boolean }) => Promise<void>;
                }
              ).pompomSettled(ms, { saved: true }),
            30_000,
          );
          const text = await editorText(page);
          const disk = readFileSync(join(h.vault, TODAY_NOTE), "utf8");
          if (disk !== text)
            losses.push(
              `${when}: the file on disk ends ${JSON.stringify(disk.slice(-80))}, the editor ${JSON.stringify((text ?? "").slice(-80))}`,
            );
        };

        let sentences = 0;
        while (Date.now() < end) {
          const kind = rnd();
          if (kind < 0.4) {
            // English, with now and then a typo taken back.
            for (const ch of pick(ENGLISH)) {
              await typeChar(ch);
              if (rnd() < 0.01) await typo();
            }
            await typeChar(" ");
          } else if (kind < 0.75) {
            // Chinese through the input method.
            const n = 2 + Math.floor(rnd() * 4);
            for (let i = 0; i < n; i++) {
              const [py, zh] = pick(CHINESE);
              await compose(py, zh);
            }
            await compose("", pick(ZH_PUNCT));
          } else {
            // Mixed: English words, then Chinese.
            for (const ch of `${pick(["The", "Today", "Robot"])} `) await typeChar(ch);
            const [py, zh] = pick(CHINESE);
            await compose(py, zh);
            for (const ch of " test ") await typeChar(ch);
            await compose("", "。");
          }
          sentences++;
          if (sentences % 3 === 0) await newParagraph();
          await checkText(`after sentence ${sentences}`);
          if (Date.now() > nextHeap) {
            heaps.push([(Date.now() - t0) / 60_000, await heap(cdp)]);
            nextHeap = Date.now() + (LONG ? 60_000 : 15_000);
          }
          if (Date.now() > nextDisk) {
            await checkDisk(`at ${((Date.now() - t0) / 60_000).toFixed(1)} min`);
            nextDisk = Date.now() + (LONG ? 5 * 60_000 : 30_000);
            // A writer's pause, past the mascot's writing mood: it falls back at rest and comes
            // back to writing with the next key, both judged (Stream A, 3 December 2026).
            await page.waitForTimeout(3_000);
          }
        }
        heaps.push([(Date.now() - t0) / 60_000, await heap(cdp)]);
        await checkText("at the end");
        await checkDisk("at the end, saved");
        const [workLast, timesShown, whenLast] = (await page.evaluate(
          "window.__typing.take()",
        )) as [number[], number[], Array<[number, number]>];
        shown.push(...timesShown);
        works.push(...workLast);
        windows.push(...whenLast);
        // The heartbeat's last lines in, then each slow key judged by its own window.
        await new Promise((r) => setTimeout(r, 200));
        for (const k of slowKeys) k.late = beat.lateIn(k.window[0], k.window[1]);
        const outside = (await page.evaluate("window.__outside.take()")) as Array<[string, number]>;
        const moods = (await page.evaluate("window.__outside.moods()")) as Array<[string, number]>;

        // The session, said.
        const sorted = [...shown].sort((a, b) => a - b);
        const at = (q: number) =>
          sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
        console.log(
          `typed ${typed.length} characters in ${sentences} sentences, ${keys} keys; to the screen p50 ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, max ${(sorted.at(-1) ?? 0).toFixed(1)} ms`,
        );
        const machine = slowKeys.filter((k) => k.late > MACHINE_LATE_MS);
        const own = slowKeys.filter((k) => k.late <= MACHINE_LATE_MS);
        // The page's own work per key, keys while the machine stalled left out.
        const quiet = works
          .filter((_, i) => {
            const at = windows[i];
            return !at || beat.lateIn(at[0], at[1]) <= MACHINE_LATE_MS;
          })
          .sort((a, b) => a - b);
        const workP95 = quiet[Math.min(quiet.length - 1, Math.floor(0.95 * quiet.length))] ?? 0;
        console.log(
          `the page's work per key, p95 ${workP95.toFixed(1)} ms over ${quiet.length} of ${works.length} edits (the machine quiet)`,
        );
        console.log(
          `keys measured ${shown.length} of ${keys}; over ${CEILING_MS} ms: ${slowKeys.length} (${own.length} the page's, ${machine.length} with the machine stalled too)${slowKeys.length ? `: ${slowKeys.map((k) => `key ${k.key} ${JSON.stringify(k.what)} ${k.ms.toFixed(0)} ms, heartbeat ${k.late.toFixed(0)} ms late, load ${k.load.toFixed(1)}`).join("; ")}` : ""}`,
        );
        console.log(
          `heap after GC (min, MB): ${heaps.map(([m, mb]) => `${m.toFixed(1)}:${mb.toFixed(1)}`).join(" ")}`,
        );
        console.log(
          `the mascot's moods shown (mood @ ms since a key): ${moods.map(([m, ms]) => `${m}@${ms}`).join(" ") || "none"}`,
        );
        console.log(
          `changed outside the editor while typing: ${outside.map(([k, n]) => `${k} ×${n}`).join("; ") || "nothing"}`,
        );

        console.log(
          `folds above the window, made up for (the line still on screen; not failed): ${folds.length}${folds.length ? `\n  ${folds.join("\n  ")}` : ""}`,
        );

        expect(losses, "no lost word, in the editor or on disk").toEqual([]);
        expect(
          shown.length,
          `keys the probe measured, of ${keys} typed (an input method's event or a change can stop it measuring)`,
        ).toBeGreaterThanOrEqual(Math.floor(0.95 * keys));
        if (LONG) {
          // Run alone: the strict ceiling, for every key that was the page's own.
          expect(own, `keys over ${CEILING_MS} ms to the screen, the machine not stalled`).toEqual(
            [],
          );
          expect(
            workP95,
            `the 95th percentile of the page's work per key (budget ${BUDGET.p95} ms), the machine quiet`,
          ).toBeLessThanOrEqual(BUDGET.p95);
          // Said where the nightly's summary reads it, never only in the log.
          if (machine.length > SLOW_SHARE * keys)
            console.log(
              `TYPING-NOT-JUDGED: the machine stalled at ${machine.length} of ${keys} keys, too busy to judge the ${CEILING_MS} ms ceiling for those; run again on a quiet machine`,
            );
        } else {
          // Beside other work: only a gross stall fails.
          expect(
            shown.filter((ms) => ms > STALL_MS),
            `keys over ${STALL_MS} ms to the screen`,
          ).toEqual([]);
          expect(
            slowKeys.length,
            `keys over ${CEILING_MS} ms, at most ${SLOW_SHARE * 100}% of ${keys}`,
          ).toBeLessThanOrEqual(Math.floor(SLOW_SHARE * keys));
        }
        expect(jumps, "no jump of the line or the page").toEqual([]);
        const first = heaps[0]?.[1] ?? 0;
        const lastHeap = heaps.at(-1)?.[1] ?? 0;
        expect(
          lastHeap - first,
          `the heap's growth in MB after its first measure (${heaps.map(([, mb]) => mb.toFixed(1)).join(", ")})`,
        ).toBeLessThan(HEAP_ALLOWANCE_MB);
        const unlisted = outside
          .filter(([k]) => !k.startsWith("listed ") && k !== "at rest, not judged")
          .map(([k, n]) => `${k} ×${n}`);
        expect(
          unlisted,
          "a place changing outside the editor while typing that is not on the list (MAY_CHANGE)",
        ).toEqual([]);
        expect(w.problems).toEqual([]);
      } finally {
        beat.stop();
        await cdp.detach().catch(() => {});
        await page.close();
      }
    },
    (MINUTES + 3) * 60_000,
  );
});
