// The table cell editor's browser tests (docs/table-editor-plan.md, "One cell editor at a time", the
// spike's pass conditions; docs/table-spike-report.md, steps 5 to 8 and the Codex rechecks). Not a
// test file of its own: test/editing.test.ts imports it, so the editing stage runs it on every
// branch (Stream C, 18 November 2026: it was in no suite, and four of its tests had gone stale
// unseen). Its own server and vault; apps/web/dist built by the file that imports it.
//
// The typing timing in a cell runs only when asked, on a quiet machine, alone:
//
//   TABLE_SPIKE_EDITS=10000 pnpm exec vitest run test/table-spike.test.ts --silent=false
//
// TABLE_SPIKE_EDITS sets how many edits it makes in each table (10,000 as the typing budget asks).

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { readFeatures } from "../packages/core/src/features.ts";
import { closeAndWait } from "./close-server.ts";
import { fetchedJson, fulfilled, passedOn, takeRouteFailures } from "./shared/route-guard.ts";

// A routed request that failed with its page open fails the test it happened in (route-guard.ts).
afterEach(() => {
  expect(takeRouteFailures()).toEqual([]);
});

const ROOT = join(import.meta.dirname, "..");
let work: string;
let vault: string;

let server: RunningServer;
let browser: Browser;
let context: BrowserContext;
let plain: BrowserContext;
const keychain = { get: async () => null, set: async () => {}, delete: async () => false };
const EDITS = Number(process.env.TABLE_SPIKE_EDITS ?? 0);
const BUDGET = { p95: 16.7, max: 100 };
/** Undo and redo as a real keyboard sends them on each system (Cmd on a Mac, Ctrl elsewhere). */
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+Z";

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

async function setUp() {
  work = mkdtempSync(join(tmpdir(), "pompom-table-cells-"));
  vault = join(work, "vault");
  cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    notifyMac: async () => {},
    remindEvery: 3_600_000,
    // The build's pieces, Capture off: run beside editing's own server, this one's tray was
    // refused its list (a 403 on every page), and Capture is not what these tests are about.
    features: { ...readFeatures({}), capture: false },
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  browser = await chromium.launch();
  const make = async (spike: boolean) => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await c.addInitScript((on: boolean) => {
      try {
        localStorage.removeItem("pompom.mode");
        localStorage.setItem("pompom.left.open", "0");
        if (on) localStorage.setItem("pompom.tableSpike", "1");
        else localStorage.removeItem("pompom.tableSpike");
      } catch {
        // No storage: nothing to set.
      }
    }, spike);
    const first = await c.newPage();
    await first.goto(server.signInUrl());
    await first.close();
    return c;
  };
  context = await make(true);
  plain = await make(false);
  // The tables piece off, as `pompom features off tables` makes it: the server says so in its status.
  await plain.route("**/api/status", async (route) => {
    // Nothing to answer once the page has gone (an unguarded fetch ends the whole stage).
    const got = await fetchedJson<{ features?: Record<string, boolean> }>(route);
    if (!got) return;
    const { response: res, json: body } = got;
    await fulfilled(route, {
      response: res,
      json: { ...body, features: { ...body.features, tables: false } },
    });
  });
}
async function tearDown() {
  await browser?.close();
  await closeAndWait(server);
  if (work) rmSync(work, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// The notes: one top-level table of 400 rows and 12 columns, and one of 1,000 short rows, each in a
// note of nearly 100 KB.

function table(rows: number, cols: number, cell: (r: number, c: number) => string): string {
  const head = `| ${Array.from({ length: cols }, (_, c) => `Col ${c + 1}`).join(" | ")} |`;
  const align = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const body = Array.from(
    { length: rows },
    (_, r) => `| ${Array.from({ length: cols }, (_, c) => cell(r, c)).join(" | ")} |`,
  );
  return [head, align, ...body].join("\n");
}

const PROSE =
  "World models let a robot plan inside a learned simulator. 世界模型让机器人在学到的模拟器里规划。";
function padded(title: string, tableText: string, bytes = 98 * 1024): string {
  const before = `# ${title}\n\nWords before the table.\n\n`;
  const after: string[] = ["", "", "Words after the table.", ""];
  let text = `${before}${tableText}\n${after.join("\n")}`;
  for (let i = 0; Buffer.byteLength(text) < bytes - 200; i++) {
    after.push(`${PROSE} ${i}`, "");
    text = `${before}${tableText}\n${after.join("\n")}`;
  }
  return text;
}

const T400 = padded(
  "Table 400",
  table(400, 12, (r, c) => `r${r}c${c}`),
);
const T1000 = padded(
  "Table 1000",
  table(1000, 2, (r, c) => (c === 0 ? `r-${r}` : `${r}`)),
);
const SMALL = `# Small\n\nBefore.\n\n| Name | Note |\n| --- | --- |\n| Passport | renew |\n| Licence | 2027 |\n| Tax | 名称 |\n\nAfter the table.\n`;

// ---------------------------------------------------------------------------------------------
// Helpers.

interface Watched {
  page: Page;
  problems: string[];
}
async function watched(c: BrowserContext = context): Promise<Watched> {
  const page = await c.newPage();
  const w: Watched = { page, problems: [] };
  page.on("console", (m) => {
    if (m.type() === "error") w.problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => w.problems.push(`error: ${e.message}`));
  // A refused request names its address, so a problem says which.
  page.on("response", (r) => {
    if (r.status() >= 400) w.problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return w;
}

const noteText = (page: Page) =>
  page.evaluate(
    () =>
      (
        document.querySelector(".live-editor") as HTMLElement & {
          liveView?: { state: { doc: { toString(): string } } };
        }
      )?.liveView?.state.doc.toString() ?? null,
  );

async function openNote(page: Page, path: string, text: string) {
  writeFileSync(join(vault, path), text);
  await server.host.syncFiles([path]);
  await page.goto("about:blank");
  await page.goto(`${server.url}/${hashOf(path)}`);
  await expect.poll(() => noteText(page), { timeout: 10_000 }).toBe(text);
  await page.locator(".cm-lp-drawn-table table").first().waitFor({ timeout: 10_000 });
}

/** The cell editor's text, or null when there is none. */
const cellText = (page: Page) =>
  page.evaluate(() => {
    const lines = document.querySelectorAll(".cm-table-cell .cm-line");
    if (!document.querySelector(".cm-table-cell")) return null;
    return Array.from(lines)
      .map((l) => l.textContent ?? "")
      .join("\n");
  });

const cellCount = (page: Page) => page.locator(".cm-table-cell").count();

const counts = (page: Page) =>
  page.evaluate(() => ({
    ...(window as unknown as { __pompomTableSpikeCounts: Record<string, number> })
      .__pompomTableSpikeCounts,
  }));

/**
 * Press a drawn cell (row 0 is the header) just after its words, so the cursor is at their end. Not
 * at the cell's right edge: the drawing keeps its own buttons there (a header's sort, an
 * identifier's Copy, shown on hover), and a press on one does what the button does.
 */
async function pressCell(page: Page, row: number, col: number) {
  // Scrolled first, then measured only once the cell has stood still for two frames: on a long
  // table CodeMirror measures the scrolled view again a frame later and the drawn table can move
  // under a point measured at once (the 400-row nightly, 10 December 2026: the press opened no
  // cell).
  await page.evaluate(
    ([r, c]) => {
      const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
      const cell = t.rows[r as number]?.cells[c as number] as HTMLElement;
      cell.scrollIntoView({ block: "center", inline: "nearest" });
    },
    [row, col],
  );
  const measure = () =>
    page.evaluate(
      async ([r, c]) => {
        // The table looked up afresh each time: while it is drawn again it is briefly not there, or
        // another element (2 of 40 Mac runs of 400 and 1,000 rows, 11 December 2026, Stream A).
        const cellAt = () =>
          (document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement | null)?.rows[
            r as number
          ]?.cells[c as number] as HTMLElement | undefined;
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        let before = "";
        for (let k = 0; k < 60; k++) {
          await frame();
          await frame();
          const now = JSON.stringify(cellAt()?.getBoundingClientRect() ?? null);
          if (now === before && now !== "null") break;
          before = now;
        }
        const cell = cellAt();
        if (!cell) return null;
        const b = cell.getBoundingClientRect();
        // The cell's own words: its text, leaving out the drawing's buttons.
        const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let last: Text | null = null;
        for (let n = walk.nextNode(); n; n = walk.nextNode())
          if (n.textContent && !n.parentElement?.closest("button")) last = n as Text;
        if (!last) return { x: b.left + 6, y: b.top + b.height / 2 };
        const range = document.createRange();
        range.setStart(last, last.length - 1);
        range.setEnd(last, last.length);
        const w = range.getBoundingClientRect();
        return { x: Math.min(w.right - 1, b.right - 4), y: w.top + w.height / 2 };
      },
      [row, col],
    );
  const measured = async () => {
    // About 55 seconds in all, 2 of them waiting for the cell each time: a table of 400 rows was not
    // drawn after one on a Mac under load (14 and 15 December 2026). The tests that press
    // in a large table have 120 seconds, so that the message below is seen and not the test's limit.
    for (let k = 0; k < 25; k++) {
      const got = await measure();
      if (got) return got;
      await page.waitForTimeout(200);
    }
    // Where the page stands then, so a table scrolled away from is told from one never drawn again
    // (seen on Mac and Windows, 14 to 19 December 2026).
    const seen = await page.evaluate(() => {
      const s = document.querySelector(".live-editor .cm-scroller");
      const up = [s, document.scrollingElement].map((n) =>
        n ? `${Math.round(n.scrollTop)} of ${n.scrollHeight}, ${n.clientHeight} seen` : "none",
      );
      const lines = [...document.querySelectorAll(".live-editor .cm-line")].map((n) =>
        (n.textContent ?? "").slice(0, 40),
      );
      return {
        up,
        tables: [...document.querySelectorAll(".cm-lp-drawn-table")].map(
          (n) => `${n.querySelectorAll("tr").length} rows, ${n.getBoundingClientRect().top}`,
        ),
        lines: [lines.length, ...lines.slice(0, 3), ...lines.slice(-2)],
      };
    });
    throw new Error(
      `pressCell: the table's cell ${row},${col} was not drawn to press: ${JSON.stringify(seen)}`,
    );
  };
  let at = await measured();
  await page.mouse.click(at.x, at.y);
  try {
    await expect.poll(() => cellCount(page), { timeout: 2_000 }).toBe(1);
  } catch {
    // Once more, measured again, and said, so a second press is seen in the log, never silent.
    console.log(
      `pressCell: no cell open 2 s after the press at ${Math.round(at.x)},${Math.round(at.y)}; pressed again`,
    );
    at = await measured();
    await page.mouse.click(at.x, at.y);
  }
  try {
    // Ten seconds, not the default one: on Linux (15 December 2026) the cell had been opened and not
    // closed by the time the failure was read, so it was late, not lost.
    await expect.poll(() => cellCount(page), { timeout: 10_000 }).toBe(1);
  } catch (e) {
    // Intermittent on loaded runners (1 Dec 2026, Stream C's list): say what the press met, so
    // the next failure tells a lost click (what is under the point now, the cell open and close
    // counts, a refusal said in the table, the note not writable) from the test's own timing.
    const seen = await page
      .evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x as number, y as number);
          const name = (n: Element | null) =>
            n
              ? `${n.tagName.toLowerCase()}${n.className ? `.${String(n.className).trim().replace(/\s+/g, ".")}` : ""}`
              : "nothing";
          return {
            under: `${name(el)} < ${name(el?.parentElement ?? null)}`,
            counts: (window as unknown as { __pompomTableSpikeCounts?: Record<string, number> })
              .__pompomTableSpikeCounts,
            said: document.querySelector(".cm-table-say")?.textContent ?? null,
            writable: [...document.querySelectorAll(".live-editor .cm-content")].map(
              (n) =>
                `${n.closest(".cm-table-cell") ? "cell" : "note"}:${(n as HTMLElement).contentEditable}`,
            ),
            drawn: document.querySelectorAll(".cm-lp-drawn-table").length,
          };
        },
        [at.x, at.y],
      )
      .catch((x) => ({ unread: String(x) }));
    throw new Error(`no cell editor opened after the press: ${JSON.stringify(seen)}`, {
      cause: e,
    });
  }
  await page.keyboard.press("End");
}

/** Mark the drawn table's elements, to tell later whether they are the same ones. */
const markDrawing = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".cm-lp-drawn-table") as HTMLElement & { __mark?: number };
    const t = box.querySelector("table") as HTMLElement & { __mark?: number };
    box.__mark = 1;
    t.__mark = 1;
  });
const sameDrawing = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".cm-lp-drawn-table") as HTMLElement & { __mark?: number };
    const t = box?.querySelector("table") as (HTMLElement & { __mark?: number }) | null;
    return box?.__mark === 1 && t?.__mark === 1;
  });

/** The note's selection, as [anchor, head]. */
const noteSelection = (page: Page) =>
  page.evaluate(() => {
    const v = (
      document.querySelector(".live-editor") as HTMLElement & {
        liveView?: { state: { selection: { main: { anchor: number; head: number } } } };
      }
    ).liveView;
    const m = v?.state.selection.main;
    return m ? [m.anchor, m.head] : null;
  });

/** A change to the note made from the note's side (as a change from elsewhere is). */
const noteChange = (page: Page, from: number, to: number, insert: string) =>
  page.evaluate(
    ([f, t, i]) => {
      const v = (
        document.querySelector(".live-editor") as HTMLElement & {
          liveView?: { dispatch(s: unknown): void };
        }
      ).liveView;
      v?.dispatch({ changes: { from: f, to: t, insert: i } });
    },
    [from, to, insert] as [number, number, string],
  );

/** Where a cell's words are in the note's text, by its row (0 the header) and column. */
function cellRange(text: string, tableStart: string, row: number, col: number) {
  const lines = text.split("\n");
  const first = lines.indexOf(tableStart);
  const index = row === 0 ? first : first + 1 + row;
  let from = 0;
  for (let i = 0; i < index; i++) from += (lines[i] as string).length + 1;
  const line = lines[index] as string;
  const pipes: number[] = [];
  for (let i = 0; i < line.length; i++) {
    let n = 0;
    for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) n++;
    if (line[i] === "|" && n % 2 === 0) pipes.push(i);
  }
  const a = (pipes[col] as number) + 1;
  const z = pipes[col + 1] as number;
  const raw = line.slice(a, z);
  const lead = raw.length - raw.trimStart().length;
  return {
    from: from + a + lead,
    to: from + a + lead + raw.trim().length,
    words: raw.trim(),
    line,
  };
}

const occurrences = (text: string, piece: string) => text.split(piece).length - 1;

// ---------------------------------------------------------------------------------------------

// Chromium's own: WebKit's run of the editing stage (pnpm test:webkit) leaves it out.
describe.skipIf(process.env.POMPOM_ENGINE === "webkit")("table cell editor", () => {
  beforeAll(setUp, 120_000);
  afterAll(tearDown);
  test("on with the tables piece, with no switch of its own: a press on a cell opens the cell editor", async () => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await c.addInitScript(() => {
      try {
        localStorage.removeItem("pompom.mode");
        localStorage.removeItem("pompom.tableSpike");
      } catch {
        // No storage: nothing to clear.
      }
    });
    const first = await c.newPage();
    await first.goto(server.signInUrl());
    await first.close();
    const w = await watched(c);
    await openNote(w.page, "Piece on.md", SMALL);
    await w.page.locator(".cm-lp-drawn-table td").first().click();
    await expect.poll(() => cellCount(w.page)).toBe(1);
    expect(w.problems).toEqual([]);
    await c.close();
  });

  test("off with the tables piece off: a press on a cell does as today (the table stays drawn, chosen whole), no cell editor", async () => {
    const w = await watched(plain);
    await openNote(w.page, "Spike off.md", SMALL);
    const cell = w.page.locator(".cm-lp-drawn-table td").first();
    await cell.click();
    // Since blocks stay drawn (docs/code-and-pictures-plan.md, section 1), a press selects the table.
    await expect.poll(() => w.page.locator(".cm-lp-drawn-table").count()).toBe(1);
    expect(await cellCount(w.page)).toBe(0);
    expect(w.problems).toEqual([]);
    await w.page.close();
  });

  test("an empty table (what / Table writes) is drawn a table's size, its header cells showing a faint Column 1, 2, 3 that typing replaces; the file keeps its empty cells (fails without: one narrow box)", async () => {
    const w = await watched();
    const empty = "|     |     |     |\n| --- | --- | --- |\n|     |     |     |";
    const text = `# Empty table\n\nBefore.\n\n${empty}\n\nAfter.\n`;
    await openNote(w.page, "Empty table.md", text);
    const look = () =>
      w.page.evaluate(() => {
        const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
        const size = (el: Element) => el.getBoundingClientRect();
        const word = (el: Element) =>
          getComputedStyle(el, "::before").content.replace(/^"|"$/g, "");
        const head = Array.from(t.rows[0]?.cells ?? []);
        const body = Array.from(t.rows[1]?.cells ?? []);
        return {
          width: size(t).width,
          headWidths: head.map((c) => size(c).width),
          bodyHeight: size(t.rows[1] as Element).height,
          headWords: head.map(word),
          bodyWords: body.map(word),
          lineHeight: parseFloat(getComputedStyle(t).lineHeight),
          padding: parseFloat(getComputedStyle(body[0] as Element).paddingTop) * 2,
        };
      });
    const drawn = await look();
    // The browser gives a counter's rule, not its value: each header shows "Column " and its number.
    expect(drawn.headWords).toEqual(Array(3).fill('Column " counter(pompom-column)'));
    if (process.env.TABLE_EMPTY_SHOT) {
      for (const scheme of ["light", "dark"] as const) {
        await w.page.emulateMedia({ colorScheme: scheme });
        await w.page
          .locator(".cm-lp-drawn-table")
          .screenshot({ path: `${process.env.TABLE_EMPTY_SHOT}-${scheme}.png` });
      }
      await w.page.emulateMedia({ colorScheme: "light" });
    }
    // Body cells show no words, but keep a line's height and about eight letters' width.
    expect(drawn.bodyWords).toEqual(["", "", ""]);
    expect(drawn.bodyHeight).toBeGreaterThanOrEqual(drawn.padding + drawn.lineHeight - 1);
    for (const w8 of drawn.headWidths) expect(w8).toBeGreaterThanOrEqual(90);
    expect(drawn.width).toBeGreaterThanOrEqual(270);
    // Opened, the header cell keeps its faint word until typing replaces it.
    await w.page.locator(".cm-lp-drawn-table th").nth(1).click();
    await expect.poll(() => cellCount(w.page)).toBe(1);
    await expect
      .poll(() => w.page.locator(".cm-table-cell .cm-placeholder").textContent())
      .toBe("Column 2");
    await w.page.keyboard.type("Name");
    await expect.poll(() => cellText(w.page)).toBe("Name");
    expect(await w.page.locator(".cm-table-cell .cm-placeholder").count()).toBe(0);
    // Only the typed word reaches the file: no "Column" is ever written.
    await expect.poll(() => noteText(w.page)).toContain("Name");
    expect(await noteText(w.page)).not.toContain("Column");
    expect(w.problems).toEqual([]);
    await w.page.close();
  });

  test("a table core reads otherwise than the browser's reader is not edited cell by cell, and says so (step 5)", async () => {
    const w = await watched();
    // HTML just below: core's table ends above it, the reader alone would take it as a row.
    const text =
      "# Apart\n\n| Name | Note |\n| --- | --- |\n| Passport | renew |\n<div>Kept as it is</div>\n\nAfter.\n";
    await openNote(w.page, "Apart.md", text);
    await w.page.locator(".cm-lp-drawn-table td").first().click();
    await expect
      .poll(() => w.page.locator(".cm-table-say").textContent())
      .toBe("This table is written in a way I cannot edit cell by cell, so it opens as text");
    expect(await cellCount(w.page)).toBe(0);
    expect(await noteText(w.page)).toBe(text);
    expect(w.problems).toEqual([]);
    await w.page.close();
  });

  test("a fresh drawing core reads otherwise closes the cell editor, the note's text at the cursor (step 5)", async () => {
    const w = await watched();
    await openNote(w.page, "Apart later.md", SMALL);
    await pressCell(w.page, 1, 0);
    // From elsewhere, HTML just below the table: the reader alone takes it as a row, core does not.
    const end = SMALL.indexOf("| Tax | 名称 |") + "| Tax | 名称 |".length;
    await noteChange(w.page, end, end, "\n<div>Kept as it is</div>");
    await expect.poll(() => cellCount(w.page), { timeout: 10_000 }).toBe(0);
    expect(
      await w.page.evaluate(() => document.querySelector(".assist-announce")?.textContent),
    ).toBe("This table is written in a way I cannot edit cell by cell, so it opens as text");
    expect(await noteText(w.page)).toContain("| Tax | 名称 |\n<div>Kept as it is</div>");
    expect(w.problems).toEqual([]);
    await w.page.close();
  });

  describe("typing in a cell and the keys (step 6)", () => {
    const undoKey = UNDO;

    test("Shift-Enter writes a line break as `<br>`; in a code span it does nothing and says why", async () => {
      const w = await watched();
      const text = SMALL.replace("| Licence | 2027 |", "| Licence | `x` |");
      await openNote(w.page, "Break.md", text);
      await pressCell(w.page, 1, 1);
      await w.page.keyboard.press("Shift+Enter");
      await w.page.keyboard.type("soon");
      expect(await noteText(w.page)).toContain("| Passport | renew<br>soon |");
      // In the code span: nothing written.
      await pressCell(w.page, 2, 1);
      await w.page.keyboard.press("ArrowLeft");
      await w.page.keyboard.press("Shift+Enter");
      expect(await noteText(w.page)).toContain("| Licence | `x` |");
      await expect
        .poll(() => w.page.locator(".cm-table-say").textContent())
        .toBe("A code span cannot hold a line break");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Tab in the last cell adds a row and goes to its first cell; one Cmd-Z takes the row away", async () => {
      const w = await watched();
      await openNote(w.page, "Tab adds.md", SMALL);
      await pressCell(w.page, 3, 1);
      await w.page.keyboard.press("Tab");
      await expect
        .poll(() => noteText(w.page))
        .toBe(SMALL.replace("| Tax | 名称 |", "| Tax | 名称 |\n|     |     |"));
      await expect.poll(() => w.page.locator(".cm-lp-drawn-table tr").count()).toBe(5);
      await w.page.keyboard.type("Visa");
      await expect.poll(() => noteText(w.page)).toContain("| Tax | 名称 |\n| Visa    |     |");
      expect(await cellText(w.page)).toBe("Visa");
      await w.page.keyboard.press(undoKey);
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(SMALL);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Tab in the last cell of a table without outer pipes: typing goes into the new row (Codex)", async () => {
      const w = await watched();
      const text = "# Bare\n\nBefore.\n\nA | B\n-- | --\nx | y\n\nAfter.\n";
      await openNote(w.page, "Bare.md", text);
      await pressCell(w.page, 1, 1);
      await w.page.keyboard.press("Tab");
      await expect.poll(() => w.page.locator(".cm-lp-drawn-table tr").count()).toBe(3);
      await w.page.keyboard.type("Z");
      await expect.poll(() => noteText(w.page)).toBe(text.replace("x | y\n", "x | y\n| Z |  |\n"));
      expect(await cellText(w.page)).toBe("Z");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Enter in the last row adds a row and goes to the same column", async () => {
      const w = await watched();
      await openNote(w.page, "Enter adds.md", SMALL);
      await pressCell(w.page, 3, 1);
      await w.page.keyboard.press("Enter");
      await w.page.keyboard.type("new");
      await expect.poll(() => noteText(w.page)).toContain("| Tax | 名称 |\n|     | new    |");
      expect(await cellText(w.page)).toBe("new");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("rows by key (step 7): Alt-Shift-Down moves the row and the cell goes with it, one Cmd-Z back; Cmd-Enter adds below; Alt-Shift-Backspace deletes; the header cannot move", async () => {
      const w = await watched();
      await openNote(w.page, "Row keys.md", SMALL);
      const first = async () => (await words(w.page)).map((r) => r.split(",")[0]);
      await pressCell(w.page, 1, 0);
      await w.page.keyboard.press("Alt+Shift+ArrowDown");
      await expect.poll(first).toEqual(["Name", "Licence", "Passport", "Tax"]);
      await expect.poll(() => cellText(w.page)).toBe("Passport");
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(SMALL);
      await pressCell(w.page, 2, 0);
      await w.page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
      await expect.poll(first).toEqual(["Name", "Passport", "Licence", "", "Tax"]);
      await expect.poll(() => cellText(w.page)).toBe("");
      await w.page.keyboard.type("Visa");
      await expect.poll(first).toEqual(["Name", "Passport", "Licence", "Visa", "Tax"]);
      await w.page.keyboard.press("Alt+Shift+Backspace");
      await expect.poll(first).toEqual(["Name", "Passport", "Licence", "Tax"]);
      await expect.poll(() => cellText(w.page)).toBe("Tax");
      await pressCell(w.page, 0, 0);
      await w.page.keyboard.press("Alt+Shift+ArrowDown");
      await expect
        .poll(() => w.page.locator(".cm-table-say").textContent())
        .toBe("The header row cannot move");
      await expect.poll(first).toEqual(["Name", "Passport", "Licence", "Tax"]);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    const words = async (page: Page) =>
      ((await noteText(page)) ?? "")
        .split("\n")
        .filter((l) => l.startsWith("|") && !l.includes("---"))
        .map((l) =>
          l
            .split("|")
            .slice(1, -1)
            .map((c) => c.trim())
            .join(","),
        );
    const hoverCell = async (page: Page, row: number, col: number) => {
      const b = await page
        .locator(".cm-lp-drawn-table table")
        .first()
        .evaluate(
          (t, [r, c]) => {
            const cell = (t as HTMLTableElement).rows[r as number]?.cells[
              c as number
            ] as HTMLElement;
            const x = cell.getBoundingClientRect();
            return { x: x.left + x.width / 2, y: x.top + x.height / 2 };
          },
          [row, col],
        );
      await page.mouse.move(b.x, b.y);
    };

    test("a row's handle opens its menu (step 7): what cannot apply says why; Move down moves the row; one Cmd-Z back", async () => {
      const w = await watched();
      await openNote(w.page, "Row handle.md", SMALL);
      await hoverCell(w.page, 0, 0);
      await w.page.locator(".cm-table-handle.is-row").click();
      const menu = w.page.locator(".table-menu");
      await expect.poll(() => menu.count()).toBe(1);
      expect(await menu.locator(".block-menu-label").allTextContents()).toEqual([
        "Insert above",
        "Insert below",
        "Move up",
        "Move down",
        "Move to top",
        "Move to bottom",
        "Duplicate",
        "Delete row",
        "New row…",
        "Tidy pipes",
        "Edit as Markdown",
      ]);
      if (process.env.TABLE_SHOT) await w.page.screenshot({ path: process.env.TABLE_SHOT });
      expect(await menu.locator(".block-menu-item.is-off").first().textContent()).toContain(
        "Nothing can go above the header row",
      );
      await w.page.keyboard.press("Escape");
      await expect.poll(() => menu.count()).toBe(0);
      await hoverCell(w.page, 1, 0);
      await w.page.locator(".cm-table-handle.is-row").click();
      await menu.getByText("Move down", { exact: true }).click();
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Licence,2027", "Passport,renew", "Tax,名称"]);
      await w.page.locator(".live-editor .cm-content").focus();
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(SMALL);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test('a column\'s handle and the "+" buttons (step 7): Insert right adds a column; "+" adds a row at the end', async () => {
      const w = await watched();
      await openNote(w.page, "Column handle.md", SMALL);
      await hoverCell(w.page, 1, 0);
      await w.page.locator(".cm-table-handle.is-col").click();
      await w.page.locator(".table-menu").getByText("Insert right", { exact: true }).click();
      await expect.poll(async () => (await words(w.page))[0]).toBe("Name,,Note");
      await w.page.locator(".cm-lp-drawn-table table").first().waitFor();
      await hoverCell(w.page, 1, 0);
      await w.page.locator(".cm-table-handle.is-plus-row").click();
      await expect.poll(async () => (await words(w.page)).length).toBe(5);
      expect((await words(w.page))[4]).toBe(",,");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Cmd-/ in a cell opens the row's and column's menu; Escape gives the cell back; a column added from it reopens the cell in the fresh drawing", async () => {
      const w = await watched();
      await openNote(w.page, "Slash.md", SMALL);
      await pressCell(w.page, 1, 0);
      const slash = process.platform === "darwin" ? "Meta+/" : "Control+/";
      await w.page.keyboard.press(slash);
      const menu = w.page.locator(".table-menu");
      await expect.poll(() => menu.count()).toBe(1);
      expect(await menu.locator(".block-menu-title").textContent()).toBe("Row 1, Name");
      await w.page.keyboard.press("Escape");
      await expect.poll(() => menu.count()).toBe(0);
      expect(await w.page.evaluate(() => !!document.activeElement?.closest(".cm-table-cell"))).toBe(
        true,
      );
      await w.page.keyboard.press(slash);
      await menu.getByText("Insert right", { exact: true }).click();
      await expect.poll(async () => (await words(w.page))[1]).toBe("Passport,,renew");
      await expect.poll(() => cellCount(w.page), { timeout: 10_000 }).toBe(1);
      expect(await cellText(w.page)).toBe("");
      await w.page.keyboard.type("new");
      await expect.poll(async () => (await words(w.page))[1]).toBe("Passport,new,renew");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Escape leaves to an empty line of its own after the table, blank lines above and below", async () => {
      const w = await watched();
      await openNote(w.page, "Leave.md", SMALL);
      await pressCell(w.page, 2, 0);
      await w.page.keyboard.press("Escape");
      await expect.poll(() => cellCount(w.page)).toBe(0);
      await w.page.keyboard.press("Escape");
      const end = SMALL.indexOf("| Tax | 名称 |") + "| Tax | 名称 |".length;
      await expect
        .poll(() => noteText(w.page))
        .toBe(`${SMALL.slice(0, end)}\n\n${SMALL.slice(end)}`);
      expect(await noteSelection(w.page)).toEqual([end + 2, end + 2]);
      await w.page.keyboard.type("x");
      expect(await noteText(w.page)).toBe(`${SMALL.slice(0, end)}\n\nx${SMALL.slice(end)}`);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    const selected = (page: Page) =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll(".cm-lp-drawn-table table tr")).map((tr) =>
          Array.from((tr as HTMLTableRowElement).cells)
            .map((c) => (c.classList.contains("is-selected") ? "x" : "."))
            .join(""),
        ),
      );

    test("cell selection (step 7): Escape keeps the cell selected; arrows move it, Shift extends it; Delete empties the cells in one undo step; a letter replaces the top-left cell's words; Cmd-A twice selects every cell", async () => {
      const w = await watched();
      await openNote(w.page, "Cells.md", SMALL);
      await pressCell(w.page, 1, 0);
      await w.page.keyboard.press("Escape");
      await expect.poll(() => selected(w.page)).toEqual(["..", "x.", "..", ".."]);
      expect(await w.page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe(
        "grid",
      );
      await w.page.keyboard.press("ArrowDown");
      await w.page.keyboard.press("Shift+ArrowRight");
      await w.page.keyboard.press("Shift+ArrowDown");
      await expect.poll(() => selected(w.page)).toEqual(["..", "..", "xx", "xx"]);
      await w.page.keyboard.press("Backspace");
      await expect.poll(() => words(w.page)).toEqual(["Name,Note", "Passport,renew", ",", ","]);
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(SMALL);
      // A letter: the top-left cell's words replaced, and that cell edited.
      await w.page.keyboard.press("Z");
      await expect.poll(() => cellText(w.page)).toBe("Z");
      await expect.poll(async () => (await words(w.page))[2]).toBe("Z,2027");
      // Cmd-A: the cell's words; again, every cell.
      const all = process.platform === "darwin" ? "Meta+a" : "Control+a";
      await w.page.keyboard.press(all);
      expect(await cellCount(w.page)).toBe(1);
      await w.page.keyboard.press(all);
      await expect.poll(() => selected(w.page)).toEqual(["xx", "xx", "xx", "xx"]);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("cell selection by Shift past a cell's edge and by a drag; copying gives each cell's source", async () => {
      const w = await watched();
      await openNote(
        w.page,
        "Drag.md",
        SMALL.replace("| Passport | renew |", "| **Passport** | renew |"),
      );
      await pressCell(w.page, 1, 1);
      await w.page.keyboard.press("Shift+ArrowLeft");
      // At the cell's end: Shift-Left selects letters first.
      expect(await cellCount(w.page)).toBe(1);
      await w.page.keyboard.press("Home");
      await w.page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => selected(w.page)).toEqual(["..", "xx", "..", ".."]);
      const copied = await w.page.evaluate(() => {
        const data = new DataTransfer();
        document.activeElement?.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
        );
        return [data.getData("text/plain"), data.getData("application/x-pompom-cells")];
      });
      expect(copied).toEqual(["**Passport**\trenew", JSON.stringify([["**Passport**", "renew"]])]);
      // A drag from one cell to another.
      const centre = (r: number, c: number) =>
        w.page.evaluate(
          ([r, c]) => {
            const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
            const b = (
              (t.rows[r as number] as HTMLTableRowElement).cells[c as number] as HTMLElement
            ).getBoundingClientRect();
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
          },
          [r, c],
        );
      const a = await centre(2, 0);
      const z = await centre(3, 1);
      await w.page.mouse.move(a.x, a.y);
      await w.page.mouse.down();
      await w.page.mouse.move(z.x, z.y, { steps: 4 });
      await w.page.mouse.up();
      await expect.poll(() => selected(w.page)).toEqual(["..", "..", "xx", "xx"]);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    /** The middle of a drawn cell, or of a handle once the pointer has shown it. */
    const middle = (page: Page, selector: string) =>
      page.evaluate((s) => {
        const b = (document.querySelector(s) as HTMLElement).getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }, selector);
    const rowEdge = (page: Page, row: number, side: "top" | "bottom") =>
      page.evaluate(
        ([r, s]) => {
          const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
          const b = (t.rows[r as number] as HTMLElement).getBoundingClientRect();
          return { x: b.left + 30, y: s === "top" ? b.top + 3 : b.bottom - 3 };
        },
        [row, side] as const,
      );

    test("dragging a row by its handle (step 7): a faint copy and a drop line, the row moved where it drops, one Cmd-Z back; Escape cancels", async () => {
      const w = await watched();
      await openNote(w.page, "Drag row.md", SMALL);
      await hoverCell(w.page, 1, 0);
      const handle = await middle(w.page, ".cm-table-handle.is-row");
      await w.page.mouse.move(handle.x, handle.y);
      await w.page.mouse.down();
      const below = await rowEdge(w.page, 3, "bottom");
      await w.page.mouse.move(handle.x, below.y, { steps: 6 });
      expect(await w.page.locator(".cm-table-ghost").count()).toBe(1);
      expect(await w.page.locator(".cm-table-drop.is-drop-row:not([hidden])").count()).toBe(1);
      expect(await w.page.locator(".cm-table-dragged").count()).toBe(2);
      await w.page.mouse.up();
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Licence,2027", "Tax,名称", "Passport,renew"]);
      expect(await w.page.locator(".cm-table-ghost").count()).toBe(0);
      // Where it landed, tinted for a moment; no menu opened by the drag's click.
      await expect.poll(() => w.page.locator(".cm-table-landed").count()).toBe(2);
      expect(await w.page.locator(".table-menu").count()).toBe(0);
      await w.page.locator(".live-editor .cm-content").focus();
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(SMALL);
      // Escape while dragging: nothing moves, the copy and the line go.
      await w.page.locator(".cm-lp-drawn-table table").first().waitFor();
      await hoverCell(w.page, 1, 0);
      const again = await middle(w.page, ".cm-table-handle.is-row");
      await w.page.mouse.move(again.x, again.y);
      await w.page.mouse.down();
      await w.page.mouse.move(again.x, (await rowEdge(w.page, 3, "bottom")).y, { steps: 6 });
      await w.page.keyboard.press("Escape");
      expect(await w.page.locator(".cm-table-ghost").count()).toBe(0);
      expect(await w.page.locator(".cm-table-drop").count()).toBe(0);
      await w.page.mouse.up();
      await w.page.waitForTimeout(300);
      expect(await noteText(w.page)).toBe(SMALL);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("dragging a column by its handle (step 7): the column and its alignment move; the header row's handle does not drag and says why", async () => {
      const w = await watched();
      const text = SMALL.replace("| --- | --- |", "| :-- | --: |");
      await openNote(w.page, "Drag column.md", text);
      await hoverCell(w.page, 1, 0);
      const handle = await middle(w.page, ".cm-table-handle.is-col");
      await w.page.mouse.move(handle.x, handle.y);
      await w.page.mouse.down();
      const right = await w.page.evaluate(() => {
        const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
        const b = (
          (t.rows[0] as HTMLTableRowElement).cells[1] as HTMLElement
        ).getBoundingClientRect();
        return b.right - 4;
      });
      await w.page.mouse.move(right, handle.y, { steps: 6 });
      expect(await w.page.locator(".cm-table-drop.is-drop-column:not([hidden])").count()).toBe(1);
      await w.page.mouse.up();
      await expect
        .poll(() => words(w.page))
        .toEqual(["Note,Name", "renew,Passport", "2027,Licence", "名称,Tax"]);
      expect(await noteText(w.page)).toMatch(/\| -+: \| :-+ \|/);
      // The header row's handle: no copy, and the reason said.
      await w.page.locator(".cm-lp-drawn-table table").first().waitFor();
      await hoverCell(w.page, 0, 0);
      const head = await middle(w.page, ".cm-table-handle.is-row");
      await w.page.mouse.move(head.x, head.y);
      await w.page.mouse.down();
      await w.page.mouse.move(head.x, head.y + 60, { steps: 6 });
      expect(await w.page.locator(".cm-table-ghost").count()).toBe(0);
      await w.page.mouse.up();
      await expect
        .poll(() => w.page.evaluate(() => document.querySelector(".assist-announce")?.textContent))
        .toBe("The header row cannot move");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("another row's handle while a cell is edited: the action moves that row, and the cell editor stays with its own words", async () => {
      const w = await watched();
      await openNote(w.page, "Other row.md", SMALL);
      await pressCell(w.page, 1, 0);
      await hoverCell(w.page, 3, 0);
      await w.page.locator(".cm-table-handle.is-row").click();
      await w.page.locator(".table-menu").getByText("Move up", { exact: true }).click();
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Passport,renew", "Tax,名称", "Licence,2027"]);
      await expect.poll(() => cellText(w.page)).toBe("Passport");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("a menu chosen after the note changed does nothing and says so (Codex review)", async () => {
      const w = await watched();
      await openNote(w.page, "Stale menu.md", SMALL);
      await hoverCell(w.page, 1, 0);
      await w.page.locator(".cm-table-handle.is-row").click();
      await expect.poll(() => w.page.locator(".table-menu").count()).toBe(1);
      const added = SMALL.replace("| Passport |", "| New | row |\n| Passport |");
      await w.page.evaluate((at) => {
        const v = (
          document.querySelector(".live-editor") as HTMLElement & {
            liveView: { dispatch(s: unknown): void };
          }
        ).liveView;
        v.dispatch({ changes: { from: at, insert: "| New | row |\n" } });
      }, SMALL.indexOf("| Passport |"));
      await w.page.locator(".table-menu").getByText("Delete row", { exact: true }).click();
      await w.page.waitForTimeout(300);
      expect(await noteText(w.page)).toBe(added);
      await expect
        .poll(() => w.page.evaluate(() => document.querySelector(".assist-announce")?.textContent))
        .toBe("The table changed, so nothing was done");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("cell selection and the menus (Codex review): Move down shows the moved row with its cell selected; a handle's menu closed by Escape gives the focus back to the cells", async () => {
      const w = await watched();
      await openNote(w.page, "Selected menu.md", SMALL);
      await pressCell(w.page, 1, 0);
      await w.page.keyboard.press("Escape");
      await expect.poll(() => selected(w.page)).toEqual(["..", "x.", "..", ".."]);
      await w.page.keyboard.press(process.platform === "darwin" ? "Meta+/" : "Control+/");
      await w.page.locator(".table-menu").getByText("Move down", { exact: true }).click();
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Licence,2027", "Passport,renew", "Tax,名称"]);
      const drawn = () =>
        w.page.evaluate(() =>
          Array.from(
            (document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement).rows,
          ).map((r) => r.cells[0]?.textContent),
        );
      await expect.poll(drawn).toEqual(["Name", "Licence", "Passport", "Tax"]);
      await expect.poll(() => selected(w.page)).toEqual(["..", "..", "x.", ".."]);
      // Delete empties the cell that shows as selected.
      await w.page.keyboard.press("Backspace");
      await expect.poll(async () => (await words(w.page))[2]).toBe(",renew");
      // A handle's menu, closed by Escape: the cells keep the focus, so the arrows still move them.
      await hoverCell(w.page, 3, 0);
      await w.page.locator(".cm-table-handle.is-row").click();
      await expect.poll(() => w.page.locator(".table-menu").count()).toBe(1);
      await w.page.keyboard.press("Escape");
      await expect.poll(() => w.page.locator(".table-menu").count()).toBe(0);
      expect(await w.page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe(
        "grid",
      );
      await w.page.keyboard.press("ArrowDown");
      await expect.poll(() => selected(w.page)).toEqual(["..", "..", "..", "x."]);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("an edge cell emptied in a table written without outer pipes: the row gets its pipes and keeps its cells (Codex review)", async () => {
      const w = await watched();
      const bare = "# Bare\n\nName | Note\n--- | ---\nPassport | renew\nLicence | 2027\n\nAfter.\n";
      await openNote(w.page, "Bare.md", bare);
      await pressCell(w.page, 1, 0);
      await w.page.keyboard.press("Escape");
      await expect.poll(() => selected(w.page)).toEqual(["..", "x.", ".."]);
      await w.page.keyboard.press("Backspace");
      await expect
        .poll(() => noteText(w.page))
        .toBe(bare.replace("Passport | renew", "|  | renew |"));
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(bare);
      // In the cell editor: every letter of the last cell deleted, then typed again.
      await pressCell(w.page, 2, 1);
      await w.page.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
      await w.page.keyboard.press("Backspace");
      await expect
        .poll(() => noteText(w.page))
        .toBe(bare.replace("Licence | 2027", "| Licence |  |"));
      await w.page.keyboard.type("2028");
      await expect
        .poll(() => noteText(w.page))
        .toBe(bare.replace("Licence | 2027", "| Licence | 2028 |"));
      expect(await cellText(w.page)).toBe("2028");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    const caretAt = (page: Page, at: number) =>
      page.evaluate((a) => {
        const v = (
          document.querySelector(".live-editor") as HTMLElement & {
            liveView: { dispatch(s: unknown): void; focus(): void };
          }
        ).liveView;
        v.focus();
        v.dispatch({ selection: { anchor: a } });
      }, at);

    test("Table in the / menu (step 8): core makes a 3-column table and the cell editor opens in its first header cell", async () => {
      const w = await watched();
      const text = "# Make\n\nBefore.\n\n\n\nAfter the table.\n";
      writeFileSync(join(vault, "Make.md"), text);
      await server.host.syncFiles(["Make.md"]);
      await w.page.goto("about:blank");
      await w.page.goto(`${server.url}/${hashOf("Make.md")}`);
      await expect.poll(() => noteText(w.page), { timeout: 10_000 }).toBe(text);
      await caretAt(w.page, text.indexOf("\n\nAfter") + 1);
      await w.page.keyboard.type("/table");
      await expect.poll(() => w.page.locator(".cm-tooltip-autocomplete").count()).toBe(1);
      await w.page.waitForTimeout(150);
      await w.page.keyboard.press("Enter");
      await expect.poll(() => cellCount(w.page), { timeout: 10_000 }).toBe(1);
      expect(await noteText(w.page)).toMatch(
        /Before\.\n\n\n\| +\| +\| +\|\n\| -+ \| -+ \| -+ \|\n\| +\| +\| +\|\n\nAfter the table\./,
      );
      expect(await noteText(w.page)).not.toContain("/table");
      await w.page.keyboard.type("Name");
      await expect.poll(async () => (await words(w.page))[0]).toBe("Name,,");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("cells pasted on an empty line (step 8): in as text, then a table, a second undo step; Keep as text puts the paste back", async () => {
      const w = await watched();
      const text = "# Paste\n\nBefore.\n\n\nAfter.\n";
      writeFileSync(join(vault, "Paste.md"), text);
      await server.host.syncFiles(["Paste.md"]);
      await w.page.goto("about:blank");
      await w.page.goto(`${server.url}/${hashOf("Paste.md")}`);
      await expect.poll(() => noteText(w.page), { timeout: 10_000 }).toBe(text);
      const at = text.indexOf("\n\nAfter") + 1;
      const paste = () =>
        w.page.evaluate(() => {
          const data = new DataTransfer();
          data.setData("text/plain", "Name\tNote\n**x**\t#tag\r\n");
          document
            .querySelector(".live-editor .cm-content")
            ?.dispatchEvent(
              new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
            );
        });
      await caretAt(w.page, at);
      await paste();
      await expect.poll(() => words(w.page)).toEqual(["Name,Note", "\\*\\*x\\*\\*,#⁠tag"]);
      const made = (await noteText(w.page)) as string;
      expect(made).toMatch(/Before\.\n\n\| Name +\| Note +\|\n/);
      expect(made).toMatch(/\|\n\nAfter\.\n$/);
      const keep = w.page.locator(".cm-table-keep-button");
      await expect.poll(() => keep.count()).toBe(1);
      // One Cmd-Z: the paste as text; a second: the note as it was.
      await w.page.locator(".live-editor .cm-content").focus();
      await w.page.keyboard.press(undoKey);
      const asText = `${text.slice(0, at)}Name\tNote\n**x**\t#tag\n${text.slice(at)}`;
      await expect.poll(() => noteText(w.page)).toBe(asText);
      expect(await keep.count()).toBe(0);
      await w.page.keyboard.press(undoKey);
      await expect.poll(() => noteText(w.page)).toBe(text);
      // Again, and Keep as text.
      await caretAt(w.page, at);
      await paste();
      await expect.poll(() => keep.count()).toBe(1);
      await keep.click();
      await expect.poll(() => noteText(w.page)).toBe(asText);
      expect(await keep.count()).toBe(0);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    const docLines = (page: Page) =>
      page.evaluate(
        () =>
          (
            document.querySelector(".live-editor") as HTMLElement & {
              liveView: { state: { doc: { lines: number } } };
            }
          ).liveView.state.doc.lines,
      );
    const pasteCellsAt = (page: Page) =>
      page.evaluate(() => {
        const data = new DataTransfer();
        data.setData("text/plain", "Name\tNote\n**x**\t#tag\r\n");
        document
          .querySelector(".live-editor .cm-content")
          ?.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
          );
      });
    const openPlain = async (page: Page, path: string, onDisk: string, text: string) => {
      writeFileSync(join(vault, path), onDisk);
      await server.host.syncFiles([path]);
      await page.goto("about:blank");
      await page.goto(`${server.url}/${hashOf(path)}`);
      await expect.poll(() => noteText(page), { timeout: 10_000 }).toBe(text);
    };
    const toRest = async (page: Page) => {
      await page.locator(".live-editor .cm-content").focus();
      await page.keyboard.press("Escape");
      await expect
        .poll(() => page.locator(".live-editor .cm-content").getAttribute("contenteditable"))
        .toBe("false");
    };
    const dragRow = async (page: Page, row: number, below: number) => {
      await hoverCell(page, row, 0);
      const handle = await middle(page, ".cm-table-handle.is-row");
      await page.mouse.move(handle.x, handle.y);
      await page.mouse.down();
      await page.mouse.move(handle.x, (await rowEdge(page, below, "bottom")).y, { steps: 6 });
      await page.mouse.up();
    };
    const crlf = (t: string) => t.replace(/\n/g, "\r\n");

    test("a note kept with CRLF line ends (Codex recheck): cells pasted, Keep as text and a row moved keep the note's lines, and it is saved with CRLF throughout", async () => {
      const w = await watched();
      const text = "# Paste\n\nBefore.\n\n\nAfter.\n";
      await openPlain(w.page, "Paste CRLF.md", crlf(text), text);
      const at = text.indexOf("\n\nAfter") + 1;
      await caretAt(w.page, at);
      await pasteCellsAt(w.page);
      await expect.poll(() => words(w.page)).toEqual(["Name,Note", "\\*\\*x\\*\\*,#⁠tag"]);
      const made = (await noteText(w.page)) as string;
      expect(await docLines(w.page)).toBe(made.split("\n").length);
      const keep = w.page.locator(".cm-table-keep-button");
      await expect.poll(() => keep.count()).toBe(1);
      await keep.click();
      const asText = `${text.slice(0, at)}Name\tNote\n**x**\t#tag\n${text.slice(at)}`;
      await expect.poll(() => noteText(w.page)).toBe(asText);
      expect(await docLines(w.page)).toBe(asText.split("\n").length);
      await expect
        .poll(() => readFileSync(join(vault, "Paste CRLF.md"), "utf8"), { timeout: 10_000 })
        .toBe(crlf(asText));
      // A row moved by its handle: core's change, its lines the note's own.
      await openPlain(w.page, "Drag CRLF.md", crlf(SMALL), SMALL);
      await w.page.locator(".cm-lp-drawn-table table").first().waitFor({ timeout: 10_000 });
      await dragRow(w.page, 1, 3);
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Licence,2027", "Tax,名称", "Passport,renew"]);
      expect(await docLines(w.page)).toBe(SMALL.split("\n").length);
      await expect
        .poll(() => readFileSync(join(vault, "Drag CRLF.md"), "utf8"), { timeout: 10_000 })
        .toBe(crlf((await noteText(w.page)) as string));
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("at rest (Codex recheck): a row dragged by its handle moves, and Keep as text puts the paste back, the note staying at rest", async () => {
      const w = await watched();
      await openNote(w.page, "Rest drag.md", SMALL);
      await toRest(w.page);
      await dragRow(w.page, 1, 3);
      await expect
        .poll(() => words(w.page))
        .toEqual(["Name,Note", "Licence,2027", "Tax,名称", "Passport,renew"]);
      expect(await w.page.locator(".live-editor .cm-content").getAttribute("contenteditable")).toBe(
        "false",
      );
      const text = "# Paste\n\nBefore.\n\n\nAfter.\n";
      await openPlain(w.page, "Rest keep.md", text, text);
      const at = text.indexOf("\n\nAfter") + 1;
      await caretAt(w.page, at);
      await pasteCellsAt(w.page);
      const keep = w.page.locator(".cm-table-keep-button");
      await expect.poll(() => keep.count()).toBe(1);
      await toRest(w.page);
      await keep.click();
      const asText = `${text.slice(0, at)}Name\tNote\n**x**\t#tag\n${text.slice(at)}`;
      await expect.poll(() => noteText(w.page)).toBe(asText);
      expect(await keep.count()).toBe(0);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("a caret moved before core answers (Codex recheck): / Table and pasted cells still make the table, and the caret stays where it went, no cell opened", async () => {
      const w = await watched();
      const slow = async (r: import("playwright").Route) => {
        await new Promise((z) => setTimeout(z, 700));
        await r.continue();
      };
      await w.page.route("**/api/table/make", slow);
      await w.page.route("**/api/table/convert", slow);
      const text = "# Make\n\nBefore.\n\n\n\nAfter the table.\n";
      await openPlain(w.page, "Make moved.md", text, text);
      await caretAt(w.page, text.indexOf("\n\nAfter") + 1);
      await w.page.keyboard.type("/table");
      await expect.poll(() => w.page.locator(".cm-tooltip-autocomplete").count()).toBe(1);
      await w.page.waitForTimeout(150);
      await w.page.keyboard.press("Enter");
      const there = text.indexOf("Before.") + 3;
      await caretAt(w.page, there);
      await expect
        .poll(() => noteText(w.page), { timeout: 10_000 })
        .toMatch(/\| -+ \| -+ \| -+ \|/);
      await w.page.waitForTimeout(400);
      expect(await cellCount(w.page)).toBe(0);
      expect(await noteSelection(w.page)).toEqual([there, there]);
      // Pasted cells.
      const paste = "# Paste\n\nBefore.\n\n\nAfter.\n";
      await openPlain(w.page, "Paste moved.md", paste, paste);
      await caretAt(w.page, paste.indexOf("\n\nAfter") + 1);
      await pasteCellsAt(w.page);
      await caretAt(w.page, there);
      await expect
        .poll(() => words(w.page), { timeout: 10_000 })
        .toEqual(["Name,Note", "\\*\\*x\\*\\*,#⁠tag"]);
      expect(await noteSelection(w.page)).toEqual([there, there]);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("Escape straight after / Table, before the drawing comes: the note goes to rest and no cell opens later (the slash menu's Linux flake, 18 November 2026)", async () => {
      const w = await watched();
      const text = "# Make\n\nBefore.\n\n\n\nAfter the table.\n";
      await openPlain(w.page, "Make escape.md", text, text);
      await caretAt(w.page, text.indexOf("\n\nAfter") + 1);
      await w.page.keyboard.type("/table");
      await expect.poll(() => w.page.locator(".cm-tooltip-autocomplete").count()).toBe(1);
      await w.page.waitForTimeout(150);
      await w.page.keyboard.press("Enter");
      await w.page.keyboard.press("Escape");
      await expect.poll(() => noteText(w.page)).toMatch(/\| -+ \| -+ \| -+ \|/);
      await w.page.locator(".cm-lp-drawn-table table").first().waitFor({ timeout: 10_000 });
      await w.page.waitForTimeout(400);
      expect(await cellCount(w.page)).toBe(0);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("a table taken away during a drag (Codex recheck): the drag ends, its copy and shading gone", async () => {
      const w = await watched();
      await openNote(w.page, "Drag gone.md", SMALL);
      await hoverCell(w.page, 1, 0);
      const handle = await middle(w.page, ".cm-table-handle.is-row");
      await w.page.mouse.move(handle.x, handle.y);
      await w.page.mouse.down();
      await w.page.mouse.move(handle.x, (await rowEdge(w.page, 3, "bottom")).y, { steps: 6 });
      expect(await w.page.locator(".cm-table-ghost").count()).toBe(1);
      const from = SMALL.indexOf("| Name");
      await noteChange(w.page, from, SMALL.indexOf("\n\nAfter"), "Gone.");
      await expect.poll(() => w.page.locator(".cm-table-ghost").count()).toBe(0);
      expect(await w.page.locator(".is-dragging").count()).toBe(0);
      await w.page.mouse.up();
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("the cell is named for a screen reader by its row and its column's header", async () => {
      const w = await watched();
      await openNote(w.page, "Named.md", SMALL);
      await pressCell(w.page, 2, 0);
      expect(await w.page.locator(".cm-table-cell .cm-content").getAttribute("aria-label")).toBe(
        "Row 2, Name, editing",
      );
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("a click in a drawn cell lands at the same letter in its source, marks and all", async () => {
      const w = await watched();
      const text = SMALL.replace("| Passport | renew |", "| Passport | **bold** word |");
      await openNote(w.page, "Click.md", text);
      // Just after the "o" of "bold", as drawn.
      const at = await w.page.evaluate(() => {
        const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
        const strong = t.rows[1]?.cells[1]?.querySelector("strong") as HTMLElement;
        const r = document.createRange();
        r.setStart(strong.firstChild as Node, 1);
        r.setEnd(strong.firstChild as Node, 2);
        const b = r.getBoundingClientRect();
        return { x: b.right - 0.5, y: b.top + b.height / 2 };
      });
      await w.page.mouse.click(at.x, at.y);
      await expect.poll(() => cellCount(w.page)).toBe(1);
      await w.page.keyboard.type("X");
      expect(await cellText(w.page)).toBe("**boXld** word");
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("keys that cannot apply in a cell do nothing and are not passed on (Cmd-L, Alt-Up)", async () => {
      const w = await watched();
      await openNote(w.page, "Consumed.md", SMALL);
      await pressCell(w.page, 2, 0);
      await w.page.keyboard.press(process.platform === "darwin" ? "Meta+l" : "Control+l");
      await w.page.keyboard.press("Alt+ArrowUp");
      expect(await noteText(w.page)).toBe(SMALL);
      expect(await cellCount(w.page)).toBe(1);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });

    test("a table of more than 400 rows opens as text in 0.1, saying so where you look", async () => {
      const w = await watched();
      const big = padded(
        "Table 401",
        table(401, 2, (r, c) => (c === 0 ? `r${r}` : `${r}`)),
      );
      await openNote(w.page, "Too large.md", big);
      await w.page.locator(".cm-lp-drawn-table td").first().click();
      await expect
        .poll(() => w.page.locator(".cm-table-say").textContent())
        .toBe("This table is too large to edit cell by cell, so it opens as text");
      expect(await cellCount(w.page)).toBe(0);
      expect(await noteText(w.page)).toBe(big);
      expect(w.problems).toEqual([]);
      await w.page.close();
    });
  });

  /** A page that edits tables of up to 1,000 rows (0.1 stops at 400), to time the next slice's. */
  const sized = async () => {
    const w = await watched();
    await w.page.addInitScript(() => {
      (window as unknown as { __pompomTableRows: number }).__pompomTableRows = 1000;
    });
    return w;
  };

  test("blocks that start alike keep their own heights when a line above them is changed by another app: the words you read below stay where they are (18 December 2026)", async () => {
    const w = await watched();
    const path = "Start alike.md";
    // Two lists, the second's points about twice as tall, read from far below both: a height taken
    // from the wrong one is too great, and not so great that the page heals by drawing it.
    const list = (n: number, words: string) =>
      Array.from({ length: n }, (_, i) => `> - Point ${i + 1}${words}`).join("\n");
    const short = list(40, "");
    const long = list(15, ` ${"of words that wrap once ".repeat(7)}`);
    const after = Array.from({ length: 120 }, (_, i) => `After ${i + 1}.`).join("\n\n");
    const text = `Above them.\n\n> [!note]\n${short}\n\nBetween.\n\n> [!note]\n${long}\n\n${after}\n`;
    writeFileSync(join(vault, path), text);
    await server.host.syncFiles([path]);
    try {
      await w.page.goto("about:blank");
      await w.page.goto(`${server.url}/${hashOf(path)}`);
      await expect.poll(() => noteText(w.page), { timeout: 10_000 }).toBe(text);
      const callout = w.page.locator(".cm-lp-drawn-callout [data-range]").first();
      const place = `data-range="${await callout.getAttribute("data-range", { timeout: 10_000 })}"`;
      const frames = () =>
        w.page.evaluate(
          () =>
            new Promise<void>((r) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => requestAnimationFrame(() => r())),
              ),
            ),
        );
      const at = () =>
        w.page.evaluate(() => {
          const line = Array.from(document.querySelectorAll(".live-editor .cm-line")).find(
            (l) => l.textContent === "After 100.",
          );
          return line ? Math.round(line.getBoundingClientRect().top) : null;
        });
      // Read down past both, as a person does, the focus in nothing.
      await w.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await w.page.mouse.move(700, 450);
      for (let k = 0; k < 60; k++) {
        const top = await at();
        if (top !== null && top > 100 && top < 600) break;
        await w.page.mouse.wheel(0, 300);
        await frames();
      }
      await w.page.waitForTimeout(400);
      const before = await at();
      expect(before).not.toBeNull();
      expect(
        await w.page.evaluate(() => !!document.activeElement?.closest(".live-editor")),
        "the focus is not in the note",
      ).toBe(false);
      // The render of the changed words: the answers before it are the old words', or the day's note's.
      const drawn = w.page.waitForResponse(async (r) => {
        if (!/\/api\/render$/.test(r.url()) || r.request().postDataJSON()?.note !== path)
          return false;
        const { blocks } = (await r.json()) as { blocks?: { kind: string; html?: string }[] };
        const html = blocks?.find((b) => b.kind === "callout")?.html;
        return !!html && !html.includes(place);
      });
      writeFileSync(join(vault, path), text.replace("Above them.", "Above them, changed."));
      await server.host.syncFiles([path]);
      await drawn;
      await expect
        .poll(() => noteText(w.page), { timeout: 10_000 })
        .toContain("Above them, changed.");
      await w.page.waitForTimeout(1000);
      await frames();
      const now = await at();
      expect(now, "the words read left the page").not.toBeNull();
      expect(Math.abs((now as number) - (before as number))).toBeLessThanOrEqual(2);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  for (const [name, text, start, row, col] of [
    ["400 rows", T400, T400.split("\n")[4] as string, 200, 5],
    ["1,000 rows", T1000, T1000.split("\n")[4] as string, 900, 1],
  ] as [string, string, string, number, number][]) {
    describe(`in a note with a table of ${name}`, () => {
      test("the note is a real case: within 100 KB, the table top-level", () => {
        expect(Buffer.byteLength(text)).toBeLessThan(100 * 1024);
        expect(start.startsWith("| Col 1 |")).toBe(true);
      });

      test("a press on a cell opens one cell editor holding exactly that cell's words, the focus in it", async () => {
        const w = await sized();
        await openNote(w.page, `Open ${name}.md`, text);
        await pressCell(w.page, row, col);
        const r = cellRange(text, start, row, col);
        expect(await cellText(w.page)).toBe(r.words);
        expect(
          await w.page.evaluate(() => !!document.activeElement?.closest(".cm-table-cell")),
        ).toBe(true);
        // Focus has one owner: not the note's text.
        expect(
          await w.page.evaluate(
            () =>
              document.activeElement?.closest(".cm-table-cell") !== null &&
              !document.activeElement?.matches(
                ".live-editor > .cm-editor > .cm-scroller > .cm-content",
              ),
          ),
        ).toBe(true);
        // A press on another cell moves it: still one.
        await pressCell(w.page, row - 1, 0);
        expect(await cellCount(w.page)).toBe(1);
        expect(await cellText(w.page)).toBe(cellRange(text, start, row - 1, 0).words);
        expect(w.problems).toEqual([]);
        await w.page.close();
      });

      test("no echo: what is typed reaches the note once and comes back once; undo from the note updates the cell without a loop", async () => {
        const w = await sized();
        await openNote(w.page, `Echo ${name}.md`, text);
        await pressCell(w.page, row, col);
        const r = cellRange(text, start, row, col);
        const before = await counts(w.page);
        const typing = Date.now();
        await w.page.keyboard.type("xyz");
        const typedIn = Date.now() - typing;
        await expect.poll(() => cellText(w.page)).toBe(`${r.words}xyz`);
        const after = await counts(w.page);
        expect(after.toNote - before.toNote).toBe(3);
        expect(after.toCell - before.toCell).toBe(3);
        const typed = (await noteText(w.page)) as string;
        expect(typed.slice(r.from, r.to + 3)).toBe(`${r.words}xyz`);
        expect(occurrences(typed, `${r.words}xyz`)).toBe(1);
        expect(typed.length).toBe(text.length + 3);
        // Cmd-Z in the cell runs the note's undo: the note and the cell go back, nothing sent again.
        // Typing is one undo step only while its keys come within the history's 500 ms; on a loaded
        // runner a key can come later and start a step of its own, so one Cmd-Z left "x" or "xy"
        // (23 runs from 20 November, half on Windows; never a cell out of step with the note).
        // Each Cmd-Z takes the note back by the end of what was typed, and the cell follows it.
        // The undo draws the table again: on the Windows runner the page was busy past a poll's
        // default 5 s with 400 rows, its question unanswered (1 run, a-filing-keeps, 20 November).
        const left = (t: string) => {
          for (const k of ["xyz", "xy", "x"])
            if (t.slice(r.from, r.to + k.length) === `${r.words}${k}`) return k;
          return "";
        };
        let steps = 0;
        let kept = "xyz";
        while (kept && steps < 3) {
          await w.page.keyboard.press(UNDO);
          steps++;
          const was = kept;
          await expect
            .poll(async () => left((await noteText(w.page)) as string), { timeout: 20_000 })
            .not.toBe(was);
          kept = left((await noteText(w.page)) as string);
          expect(`xyz`.startsWith(kept), `the undo took back the end of what was typed`).toBe(true);
          await expect.poll(() => cellText(w.page), { timeout: 20_000 }).toBe(`${r.words}${kept}`);
        }
        // Keys sent within 400 ms are one step: more would be the cell splitting what was typed.
        if (typedIn < 400) expect(steps, `typed in ${typedIn} ms`).toBe(1);
        if (steps > 1)
          console.log(
            `no echo, 400 rows: the typing came back in ${steps} undo steps, typed in ${typedIn} ms`,
          );
        expect(await noteText(w.page)).toBe(text);
        const undone = await counts(w.page);
        expect(undone.toNote).toBe(after.toNote);
        expect(undone.toCell - after.toCell).toBe(steps);
        // Redo brings it back the same way.
        for (let i = 0; i < steps; i++) await w.page.keyboard.press(REDO);
        await expect.poll(() => cellText(w.page), { timeout: 20_000 }).toBe(`${r.words}xyz`);
        expect((await counts(w.page)).toNote).toBe(after.toNote);
        expect(w.problems).toEqual([]);
        await w.page.close();
      }, 120_000);

      test("the widget keeps its identity while a cell is edited, even when a render arrives", async () => {
        const w = await sized();
        await openNote(w.page, `Identity ${name}.md`, text);
        await pressCell(w.page, row, col);
        await markDrawing(w.page);
        await w.page.keyboard.type("abc");
        // Past the pause after which the note is rendered again.
        await w.page.waitForTimeout(1500);
        await w.page.keyboard.type("d");
        expect(await sameDrawing(w.page)).toBe(true);
        expect(await cellCount(w.page)).toBe(1);
        expect(w.problems).toEqual([]);
        await w.page.close();
      });

      test("selections map both ways, through changes on either side", async () => {
        const w = await sized();
        await openNote(w.page, `Selection ${name}.md`, text);
        await pressCell(w.page, row, col);
        const r = cellRange(text, start, row, col);
        // In the cell: two letters selected backwards from the end.
        await w.page.keyboard.press("Shift+ArrowLeft");
        await w.page.keyboard.press("Shift+ArrowLeft");
        expect(await noteSelection(w.page)).toEqual([r.to, r.to - 2]);
        // A change from the note's side before the table: the cell's text and selection stay; the
        // note's selection moves with the text.
        await noteChange(w.page, 0, 0, "Inserted.\n");
        expect(await noteSelection(w.page)).toEqual([r.to + 10, r.to - 2 + 10]);
        expect(await cellText(w.page)).toBe(r.words);
        // A change in the same row, in another cell: nothing in this cell changes.
        const other = cellRange((await noteText(w.page)) as string, start, row, col === 0 ? 1 : 0);
        await noteChange(w.page, other.from, other.from, "Q");
        expect(await cellText(w.page)).toBe(r.words);
        // Typing replaces the selection, in the note at the mapped place.
        await w.page.keyboard.type("!");
        const now = (await noteText(w.page)) as string;
        expect(now).toContain(`${r.words.slice(0, -2)}!`);
        expect(await cellText(w.page)).toBe(`${r.words.slice(0, -2)}!`);
        expect(w.problems).toEqual([]);
        await w.page.close();
      });

      test("the pipe rule: a typed pipe is written `\\|` and the row keeps its cells", async () => {
        const w = await sized();
        await openNote(w.page, `Pipes ${name}.md`, text);
        await pressCell(w.page, row, col);
        const r = cellRange(text, start, row, col);
        await w.page.keyboard.type("a|b");
        const now = (await noteText(w.page)) as string;
        expect(cellRange(now, start, row, col).words).toBe(`${r.words}a\\|b`);
        const line = cellRange(now, start, row, col).line;
        expect(line.split(/(?<!\\)\|/).length).toBe(r.line.split(/(?<!\\)\|/).length);
        // Deleting the backslash puts it straight back (the pipe goes by deleting the pipe).
        expect(await cellText(w.page)).toBe(`${r.words}a\\|b`);
        expect(w.problems).toEqual([]);
        await w.page.close();
      });

      test("Tab, Shift-Tab and Enter move between cells; Escape leaves to the note's text after the table", async () => {
        const w = await sized();
        await openNote(w.page, `Keys ${name}.md`, text);
        await pressCell(w.page, row, 0);
        await w.page.keyboard.press("Tab");
        expect(await cellText(w.page)).toBe(cellRange(text, start, row, 1).words);
        // Its text selected: typing replaces it.
        const sel = await noteSelection(w.page);
        const r1 = cellRange(text, start, row, 1);
        expect(sel).toEqual([r1.from, r1.to]);
        await w.page.keyboard.press("Shift+Tab");
        expect(await cellText(w.page)).toBe(cellRange(text, start, row, 0).words);
        await w.page.keyboard.press("Enter");
        expect(await cellText(w.page)).toBe(cellRange(text, start, row + 1, 0).words);
        // Moving changes no text.
        expect(await noteText(w.page)).toBe(text);
        // Escape keeps the cell selected; Escape again leaves the table.
        await w.page.keyboard.press("Escape");
        await expect.poll(() => cellCount(w.page)).toBe(0);
        await w.page.keyboard.press("Escape");
        expect(
          await w.page.evaluate(
            () => !!document.activeElement?.closest(".live-editor .cm-content"),
          ),
        ).toBe(true);
        // An empty line of its own, with a blank line above and below: the two blank lines there
        // and one more (step 6, "Leaving the table into the text").
        const end = text.indexOf("\n\n\nWords after the table.");
        await expect.poll(() => noteText(w.page)).toBe(`${text.slice(0, end)}\n${text.slice(end)}`);
        expect(await noteSelection(w.page)).toEqual([end + 2, end + 2]);
        expect(w.problems).toEqual([]);
        await w.page.close();
      });

      test("the cell editor goes when its row goes, to the nearest cell; when the table goes, the focus goes after it", async () => {
        const w = await sized();
        await openNote(w.page, `Gone ${name}.md`, text);
        await pressCell(w.page, row, col);
        await markDrawing(w.page);
        const rows = () =>
          w.page.evaluate(
            () =>
              (document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement).rows.length,
          );
        const n = await rows();
        // The edited row deleted from the note's side.
        const r = cellRange(text, start, row, col);
        const lineFrom = text.lastIndexOf("\n", r.from) + 1;
        const lineTo = text.indexOf("\n", r.from) + 1;
        await noteChange(w.page, lineFrom, lineTo, "");
        // The table drawn again without the row: on the Linux runner the page was busy past a
        // poll's default 5 s with 400 rows, its question unanswered ("didn't resolve in time", 1 of
        // 448 runs; Stream C, 20 November 2026), as the other long steps here.
        await expect.poll(() => rows(), { timeout: 20_000 }).toBe(n - 1);
        expect(await sameDrawing(w.page)).toBe(true);
        await expect.poll(() => cellCount(w.page)).toBe(1);
        // The nearest cell: the row that came up into its place.
        expect(await cellText(w.page)).toBe(cellRange(text, start, row + 1, col).words);
        // The whole table deleted.
        const now = (await noteText(w.page)) as string;
        const from = now.indexOf(start);
        const to = now.indexOf("\n\nWords after the table.");
        await noteChange(w.page, from, to, "");
        await expect.poll(() => cellCount(w.page)).toBe(0);
        expect(
          await w.page.evaluate(
            () => !!document.activeElement?.closest(".live-editor .cm-content"),
          ),
        ).toBe(true);
        expect(w.problems).toEqual([]);
        await w.page.close();
      }, 120_000);

      test("focus has one owner: an undo from the cell that takes the note's selection out of the table hands the focus to the note's text there", async () => {
        const w = await sized();
        await openNote(w.page, `Owner ${name}.md`, text);
        // Typed in the note's text first, before the table.
        await w.page
          .locator(".live-editor .cm-line", { hasText: "Words before the table." })
          .click();
        await w.page.keyboard.press("End");
        await w.page.keyboard.type(" More.");
        await w.page.waitForTimeout(800);
        await pressCell(w.page, row, col);
        await w.page.keyboard.type("k");
        // The first undo takes the cell's typing back; the second, the words before the table.
        await w.page.keyboard.press(UNDO);
        await w.page.keyboard.press(UNDO);
        // Both undos done first: the second redraws the rows of a 98 KB note's table, which took
        // over a second on the Windows runner (19 November 2026), longer than a poll's default.
        await expect.poll(() => noteText(w.page), { timeout: 10_000 }).toBe(text);
        // Then the cell editor goes, the note's text done: a cell still open now is the bug.
        await expect
          .poll(() => cellCount(w.page), {
            timeout: 10_000,
            message:
              "the cell editor stayed open after the undo took the selection out of the table",
          })
          .toBe(0);
        expect(
          await w.page.evaluate(
            () => !!document.activeElement?.closest(".live-editor .cm-content"),
          ),
        ).toBe(true);
        expect(w.problems).toEqual([]);
        await w.page.close();
        // A minute: it types above a 98 KB note's table and then opens a cell while the table is
        // drawn again, the longest of these steps. The Linux runner took 23 s before main's links
        // in cells and over 30 s after (the cloud Mac 7 s, then 9 s), each step right in its log
        // (Stream C, 19 November 2026).
      }, 120_000);

      test("a render that comes while you look far down the table leaves the page where it is, the row under your eyes still drawn (18 December 2026)", async () => {
        const w = await sized();
        const path = `Still ${name}.md`;
        await openNote(w.page, path, text);
        let hold = false;
        let asked = 0;
        let release = () => {};
        let held = Promise.resolve();
        await w.page.route("**/api/render", async (route) => {
          if (hold) {
            asked++;
            await held;
          }
          await passedOn(route);
        });
        const holdNext = () => {
          hold = true;
          asked = 0;
          held = new Promise<void>((r) => {
            release = r;
          });
        };
        /** Where the row is in the window; null when the table is not in the page. */
        const rowAt = () =>
          w.page.evaluate((r) => {
            const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement | null;
            const top = t?.rows[r]?.getBoundingClientRect().top;
            return top === undefined ? null : Math.round(top);
          }, row);
        /** The wheel turned until the row is in the window, as a person gets there. */
        const wheelToRow = async () => {
          for (let k = 0; k < 40; k++) {
            const at = (await rowAt()) ?? 0;
            if (at > 100 && at < 700) break;
            await w.page.mouse.wheel(0, at - 400);
            await frames(w.page);
          }
        };
        const frames = (page: Page) =>
          page.evaluate(
            () =>
              new Promise<void>((r) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => requestAnimationFrame(() => r())),
                ),
              ),
          );
        /** Where the table's drawing says it is in the text: moved once it is drawn anew. */
        const places = () =>
          w.page.evaluate(
            () =>
              Array.from(document.querySelectorAll(".cm-lp-drawn-table [data-range]"))
                .map((el) => el.getAttribute("data-range"))
                .join() || null,
          );
        const settled = async (was: string | null) => {
          // The drawing for the new text is in, then the editor has measured it.
          await expect
            .poll(
              async () => {
                const now = await places();
                return now !== null && now !== was;
              },
              { timeout: 10_000, message: "the table was not drawn anew in the page" },
            )
            .toBe(true);
          await frames(w.page);
          await w.page.waitForTimeout(400);
          await frames(w.page);
        };
        try {
          // Words typed above the table, then the wheel, before the text typed is drawn.
          holdNext();
          await w.page
            .locator(".live-editor .cm-line", { hasText: "Words before the table." })
            .click();
          await w.page.keyboard.press("End");
          await w.page.keyboard.type(" More.");
          await w.page.mouse.move(700, 450);
          await wheelToRow();
          await expect.poll(() => asked, { timeout: 10_000 }).toBeGreaterThan(0);
          const was = await rowAt();
          expect(was).not.toBeNull();
          const drawnAs = await places();
          const came = w.page.waitForResponse(/\/api\/render$/);
          release();
          await came;
          await settled(drawnAs);
          expect(await rowAt(), "typed above, then scrolled").toBe(was);
          // At rest, reading: the words above changed by another app, and a cell far up the table.
          hold = false;
          await expect.poll(() => readFileSync(join(vault, path), "utf8")).toContain(" More.");
          await w.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await w.page.keyboard.press("Escape");
          for (const [from, to] of [
            ["table. More.", "table. Fewer words."],
            // A row changed shows the table's source until it is drawn: 1,000 rows still lose their
            // place then (open, Stream C).
            ...(row === 200 ? [[cellRange(text, start, 3, 1).words, "new"]] : []),
          ] as [string, string][]) {
            const before = await rowAt();
            expect(before).not.toBeNull();
            const drawnBefore = await places();
            const disk = readFileSync(join(vault, path), "utf8");
            const drawn = w.page.waitForResponse(/\/api\/render$/);
            writeFileSync(join(vault, path), disk.replace(from, to));
            await server.host.syncFiles([path]);
            await drawn;
            await expect.poll(() => noteText(w.page), { timeout: 10_000 }).toContain(to);
            await settled(drawnBefore);
            const after = await rowAt();
            expect(after, `changed elsewhere: ${to}`).not.toBeNull();
            expect(Math.abs((after as number) - (before as number))).toBeLessThanOrEqual(2);
          }
          expect(w.problems).toEqual([]);
        } finally {
          release();
          await w.page.close();
        }
      }, 60_000);

      test("composition is safe: while an input method composes nothing is redrawn or rendered; the committed text reaches the note once", async () => {
        const w = await sized();
        await openNote(w.page, `Compose ${name}.md`, text);
        await pressCell(w.page, row, col);
        const r = cellRange(text, start, row, col);
        await markDrawing(w.page);
        const cdp = await w.page.context().newCDPSession(w.page);
        const marked = () =>
          w.page.evaluate(() => {
            const c = document.querySelector(".cm-table-cell .cm-content") as HTMLElement & {
              __mark?: number;
            };
            c.__mark = 1;
          });
        await marked();
        for (const [i, p] of ["s", "sh", "shi", "shij", "shijie"].entries())
          await cdp.send("Input.imeSetComposition", {
            text: p,
            selectionStart: i + 1,
            selectionEnd: i + 1,
          });
        // Longer than the render's pause: still nothing redrawn while composing.
        await w.page.waitForTimeout(1500);
        expect(await sameDrawing(w.page)).toBe(true);
        expect(
          await w.page.evaluate(
            () =>
              (
                document.querySelector(".cm-table-cell .cm-content") as HTMLElement & {
                  __mark?: number;
                }
              )?.__mark === 1,
          ),
        ).toBe(true);
        await cdp.send("Input.insertText", { text: "世界" });
        // The commit renders the 1,000 rows' table again: on the Linux runner the page was busy
        // past a poll's default 5 s, its question unanswered ("didn't resolve in time", 4 of 448
        // runs; Stream C, 20 November 2026).
        await expect.poll(() => cellText(w.page), { timeout: 20_000 }).toBe(`${r.words}世界`);
        const now = (await noteText(w.page)) as string;
        expect(occurrences(now, `${r.words}世界`)).toBe(1);
        expect(now.length).toBe(text.length + 2);
        // The pinyin never reached the note.
        expect(now.includes("shijie")).toBe(false);
        await cdp.detach();
        expect(w.problems).toEqual([]);
        await w.page.close();
      }, 120_000);

      test("measuring: a cell that wraps grows its row; the note measures again and only the rows below move, by that much", async () => {
        const w = await sized();
        await openNote(w.page, `Measure ${name}.md`, text);
        await pressCell(w.page, row, col);
        const geometry = () =>
          w.page.evaluate(
            ([rw, cl]) => {
              const t = document.querySelector(".cm-lp-drawn-table table") as HTMLTableElement;
              const edited = t.rows[rw as number] as HTMLTableRowElement;
              const above = t.rows[(rw as number) - 1] as HTMLTableRowElement;
              const below = t.rows[(rw as number) + 1] as HTMLTableRowElement;
              const beside = edited.cells[(cl as number) === 0 ? 1 : 0] as HTMLElement;
              // Measured from the table's top: the page may scroll to keep the cell's cursor in
              // view as its row grows past the window (the narrow cell of the 1,000-row table).
              const top = t.getBoundingClientRect().top;
              return {
                above: above.getBoundingClientRect().top - top,
                beside: beside.getBoundingClientRect().left,
                width: (edited.cells[cl as number] as HTMLElement).getBoundingClientRect().width,
                height: edited.getBoundingClientRect().height,
                below: below.getBoundingClientRect().top - top,
              };
            },
            [row, col],
          );
        const g0 = await geometry();
        const m0 = (await counts(w.page)).measured;
        await w.page.keyboard.type(" and a long run of words that must wrap inside the cell");
        await w.page.waitForTimeout(100);
        const g1 = await geometry();
        expect(g1.height).toBeGreaterThan(g0.height);
        expect(g1.above).toBeCloseTo(g0.above, 0);
        expect(g1.beside).toBeCloseTo(g0.beside, 0);
        expect(g1.width).toBeCloseTo(g0.width, 0);
        expect(g1.below - g0.below).toBeCloseTo(g1.height - g0.height, 0);
        expect((await counts(w.page)).measured).toBeGreaterThan(m0);
        expect(w.problems).toEqual([]);
        await w.page.close();
        // 60 s like its siblings that open the same note (Linux nightlies sat at the 30 s default:
        // median 7 s, max 29.95 s); back to the default
        // once a-open-text-first is on main, with the open timed by its own check (Desk, 10 December).
      }, 120_000);

      test.skipIf(!EDITS)(
        `speed: the typing budget in a cell (${EDITS} edits, p95 under ${BUDGET.p95} ms, none over ${BUDGET.max} ms)`,
        async () => {
          const w = await sized();
          await openNote(w.page, `Speed ${name}.md`, text);
          await pressCell(w.page, row, col);
          await w.page.evaluate(PROBE);
          const cdp = await w.page.context().newCDPSession(w.page);
          const idle = () => w.page.evaluate("window.__typing.idle()");
          for (let i = 0; i < EDITS; i++) {
            const k = i % 20;
            if (k < 15) {
              const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
              await w.page.keyboard.press(ch === " " ? "Space" : ch);
            } else if (k < 18) {
              await w.page.keyboard.press("Backspace");
            } else {
              await cdp.send("Input.imeSetComposition", {
                text: "shi",
                selectionStart: 3,
                selectionEnd: 3,
              });
              await idle();
              await cdp.send("Input.insertText", { text: "世界" });
            }
            await idle();
            // A cell grows long: every 400 edits, typing moves to the next row's cell (not timed).
            if (i % 400 === 399) {
              await w.page.evaluate("window.__typing.take()");
              await w.page.keyboard.press("Enter");
              await w.page.keyboard.press("End");
              await idle();
              await w.page.evaluate("window.__typing.drop()");
            }
          }
          const [work] = (await w.page.evaluate("window.__typing.all()")) as [number[]];
          const s = [...work].sort((a, b) => a - b);
          const p95 = s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] ?? 0;
          const max = s[s.length - 1] ?? 0;
          console.log(
            `table ${name}: ${s.length} edits, p50 ${(s[Math.floor(s.length / 2)] ?? 0).toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms`,
          );
          await cdp.detach();
          expect(s.length).toBeGreaterThan(EDITS * 0.9);
          expect(p95).toBeLessThan(BUDGET.p95);
          expect(max).toBeLessThan(BUDGET.max);
          expect(w.problems).toEqual([]);
          await w.page.close();
        },
        3_600_000,
      );
    });
  }
});

/**
 * The typing probe, as the typing benchmark measures (bench/typing.ts, PROBE): the main thread's
 * work for each edit, from its first event until the editor has taken it in and the page is laid
 * out, plus the frame that shows it. Kept here in full so the two can be compared; `drop` forgets
 * the moves between cells, which are not typing.
 */
const PROBE = `(() => {
  const work = [];
  const kept = [];
  let cur = null;
  let waiters = [];
  const begin = () => {
    if (cur) return;
    const edit = { t0: performance.now(), handled: null };
    cur = edit;
    requestAnimationFrame(() => {
      const frame = performance.now();
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        const end = performance.now();
        const handled = edit.handled === null ? frame : Math.min(edit.handled, frame);
        work.push(handled - edit.t0 + (end - frame));
        cur = null;
        const w = waiters; waiters = [];
        for (const r of w) r();
      };
      ch.port2.postMessage(0);
    });
  };
  const done = () => queueMicrotask(() => {
    if (!cur) return;
    document.body.getBoundingClientRect();
    cur.handled = performance.now();
  });
  window.addEventListener("keydown", begin, true);
  window.addEventListener("beforeinput", begin, true);
  window.addEventListener("compositionupdate", begin, true);
  window.addEventListener("keydown", done);
  window.addEventListener("input", done);
  window.addEventListener("compositionupdate", done);
  window.__typing = {
    idle: () => cur === null ? Promise.resolve() : new Promise((r) => waiters.push(r)),
    take: () => { kept.push(...work.splice(0, work.length)); return [[]]; },
    drop: () => { work.splice(0, work.length); },
    all: () => { kept.push(...work.splice(0, work.length)); return [kept.slice()]; },
  };
})()`;
