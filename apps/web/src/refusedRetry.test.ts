// A save Pompom refused as sent, while an update reload waits: tried again at a slowing pace, never
// dropped (a-request-loop 3, 4 December 2026: the whole note was resent every 5 seconds for as long
// as the page stayed open), and the answers that hold a reload until something changes. The rules
// are refusedSave.ts, which LiveEditor calls; the last tests read LiveEditor's source to check that
// it does, so a fixed 5 seconds put back there fails here.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { drafts, draftsKept, typingCopy } from "./live/drafts.ts";
import { type ReloadFacts, refusedSaves, reloadHold } from "./live/refusedSave.ts";
import { REFUSED_MOST, refusedRetryMs } from "./versionCheck.ts";

const PATH = "Daily/2026-12-04.md";
const WORDS = "今天写的字 and words typed while Pompom was updated under the page.";

let store: Map<string, string>;
let full = false;
beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
  full = false;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("QuotaExceededError");
      store.set(k, v);
    },
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Saving refused every time, as the editor drives it: each answer of `refused` followed. */
function refusedSaving(owner: string) {
  const copy = typingCopy(owner);
  copy.keep(PATH, WORDS);
  const r = refusedSaves();
  const state = { tries: 0, kept: false, gaps: [] as number[], last: Date.now() };
  const flush = () => {
    r.trying();
    state.tries++;
    state.gaps.push(Date.now() - state.last);
    state.last = Date.now();
    const next = r.refused(WORDS, (t) => copy.holds(PATH, t));
    if (next === "keep") state.kept = true;
    else setTimeout(flush, next);
  };
  flush();
  return state;
}

describe("a refused save's retry is capped (a-request-loop, 3)", () => {
  test("5 seconds, then twice as late each time, up to 5 minutes", () => {
    const pace = [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000];
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(refusedRetryMs)).toEqual(pace);
    const r = refusedSaves();
    expect(pace.map(() => r.refused("a", () => false))).toEqual(pace);
    // Other words count from the start; a save clears the count.
    expect(r.refused("ab", () => false)).toBe(5000);
    r.saved();
    expect(r.refused("ab", () => false)).toBe(5000);
  });

  test("words this browser cannot keep (storage full) are tried a score of times in an hour, not 720, and never dropped", async () => {
    full = true;
    const s = refusedSaving("editor-a");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(s.kept).toBe(false);
    expect(s.tries).toBeLessThanOrEqual(20);
    // Still tried at the slow pace at the end of the hour: the words are not given up.
    expect(s.gaps.at(-1)).toBe(REFUSED_MOST);
    // The page knows they are not kept, so the line that says so stays (draftsKept).
    expect(draftsKept()).toBe(false);
  });

  test("words kept in this browser stop the retries after three refusals, and come back after a reload", async () => {
    const s = refusedSaving("editor-a");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(s.kept).toBe(true);
    expect(s.tries).toBe(3);
    // The reload: a new page's editor of the note finds the words in the unsaved store.
    const found = drafts.typedIn(PATH, "editor-b");
    expect(found.map((d) => d.text)).toEqual([WORDS]);
  });

  test("while a try waits, the reload's line said again sends nothing; focus wakes it once in each wait", () => {
    const r = refusedSaves();
    expect(r.mayRetryOnReload()).toBe(true);
    r.refused("a", () => false);
    expect(r.mayRetryOnReload()).toBe(false);
    expect(r.wake()).toBe(true);
    expect(r.wake()).toBe(false);
    // The woken try is sent: nothing waits; refused again, the next wait can be woken once more.
    r.trying();
    expect(r.mayRetryOnReload()).toBe(true);
    expect(r.wake()).toBe(false);
    r.refused("a", () => false);
    expect(r.wake()).toBe(true);
    r.saved();
    expect(r.wake()).toBe(false);
  });
});

describe("an editor holds a reload until something changes, or waits for a moment (a-request-loop, 2)", () => {
  const facts = (f: Partial<ReloadFacts>): ReloadFacts => ({
    move: false,
    opened: false,
    current: true,
    conflict: false,
    heldBack: false,
    readOnly: false,
    privacyChanged: false,
    busy: false,
    ...f,
  });
  test("held: an opened file (not on a move), a clash, a note held back, read-only, privacy changed", () => {
    expect(reloadHold(facts({ opened: true }))).toBe("held");
    expect(reloadHold(facts({ conflict: true }))).toBe("held");
    expect(reloadHold(facts({ heldBack: true }))).toBe("held");
    expect(reloadHold(facts({ readOnly: true }))).toBe("held");
    expect(reloadHold(facts({ privacyChanged: true }))).toBe("held");
    // Held wins over busy: a clash with a save on its way still stops the looks.
    expect(reloadHold(facts({ conflict: true, busy: true }))).toBe("held");
  });
  test("wait: busy, or another view; ready otherwise; an opened file on a move is asked as any", () => {
    expect(reloadHold(facts({ busy: true }))).toBe("wait");
    expect(reloadHold(facts({ current: false, conflict: true }))).toBe("wait");
    expect(reloadHold(facts({}))).toBeUndefined();
    expect(reloadHold(facts({ opened: true, move: true }))).toBeUndefined();
  });
});

describe("LiveEditor uses these rules (read from its source)", () => {
  const src = readFileSync(new URL("./live/LiveEditor.tsx", import.meta.url), "utf8");
  test("the refused retry's time comes from refusedSaves, never a fixed delay", () => {
    expect(src).toMatch(/const refused = refusedSaves\(\)/);
    expect(src).toMatch(/const next = refused\.refused\(/);
    // Every later try goes through tryAgain, given that time, and none once the editor has closed.
    expect(src).toMatch(/else tryAgain\(next\);/);
    expect(src).toMatch(/if \(!closed\) retry = setTimeout\(saveByItself, ms\);/);
    expect(src).not.toMatch(/setTimeout\((\(\) => void flush\(\)|saveByItself), \d[\d_]*\)/);
    // The reload's line wakes a refused save only when no try waits; focus and asked again once.
    expect(src).toMatch(/refused\.mayRetryOnReload\(\)/);
    expect(src).toMatch(/refused\.wake\(\)/);
    expect(src).toMatch(/addEventListener\(RELOAD_ASK_EVENT, wakeWaiting\)/);
    expect(src).toMatch(/refused\.trying\(\)/);
  });
  test("the reload's question is answered by reloadHold", () => {
    expect(src).toMatch(/const hold = reloadHold\(\{/);
    expect(src).toMatch(/if \(hold\) return hold;/);
  });
});
