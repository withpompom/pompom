// K1: discover count places from the screens, never a list of selectors in this check.
// A real --json answer is the oracle. Boundary answers are copies of that answer, routed only
// to the browser: they exercise 0, 9 and 10 without manufacturing real reminders or deletions.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Page, Request } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runCli } from "../../../apps/cli/src/cli.ts";
import { COMMANDS, Context, commandPath } from "../../../packages/core/src/index.ts";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { CATALOGUE } from "../../../packages/core/src/settings/catalogue.ts";
import { searchSettings } from "../../../packages/core/src/settings/match.ts";
import { reminders } from "../../../packages/core/src/tasks/reminders.ts";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const ROOT = join(import.meta.dirname, "../../..");
const WEB = join(ROOT, "apps/web/src");
// Command outputs have different shapes. They are validated by the registry before use below.
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry JSON, checked at its boundary
type Data = Record<string, any>;
interface Source {
  id: string;
  command: string;
  input: Data;
  field: string;
  zero: "hidden" | "shown";
  steady: "box" | "line";
}
interface Place {
  source: Source;
  key: string;
  id: string;
  index: number;
  scene: Scene;
  text: string;
}
interface Scene {
  hash: string;
  tab?: string;
  panel?: "captures" | "reminders" | "trash" | "move";
  later?: boolean;
  query?: string;
  end?: boolean;
}

function sourcePlaces(dir = WEB): { id: string; at: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
    const path = join(dir, f.name);
    if (f.isDirectory()) return sourcePlaces(path);
    if (!f.name.endsWith(".tsx")) return [];
    const text = readFileSync(path, "utf8");
    return [...text.matchAll(/countMark\(\s*["']([^"']+)["']/g)].map((m) => ({
      id: m[1] as string,
      at: `${relative(ROOT, path)}:${text.slice(0, m.index).split("\n").length}`,
    }));
  });
}
const inventory = sourcePlaces();
const day = new Intl.DateTimeFormat("en-CA").format(new Date());
// Two calendar days on, moved with setDate: 48 hours is the wrong day for an hour near a clock change.
const laterDay = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 2);
  return new Intl.DateTimeFormat("en-CA").format(d);
})();
const words = ["Count the small things", "数一数小事", "Count 小事 together"];
let h: Harness;
const places: Place[] = [];
const answers = new Map<string, Data>();
const settingsQueries = new Map<number, string>();
const reads = new WeakMap<Page, Set<Request>>();

/** Find boundary queries in the product's catalogue, not a maintained list of query strings. */
async function settingQuery(n: number): Promise<string> {
  const kept = settingsQueries.get(n);
  if (kept !== undefined) return kept;
  const terms = CATALOGUE.flatMap((e) => [
    e.title,
    e.description,
    e.zh,
    ...e.words,
    ...(e.buttons ?? []),
  ]).flatMap((s) => s.split(/[^\p{L}\p{N}]+/u));
  const candidates =
    n === 0
      ? ["k1-nothing-matches-此处无匹配"]
      : [
          ...new Set(
            terms.flatMap((s) => Array.from({ length: s.length }, (_, i) => s.slice(0, i + 1))),
          ),
        ].filter((q) => {
          const count = searchSettings(q).rows.length;
          return count >= n && count <= n + 4;
        });
  for (const q of candidates) {
    if ((await json("settings show", { words: q })).matches?.length !== n) continue;
    settingsQueries.set(n, q);
    return q;
  }
  throw new Error(
    `Settings catalogue has no query returning ${n} rows; the boundary needs a fixture`,
  );
}

async function json(command: string, input: Data): Promise<Data> {
  const key = JSON.stringify([command, input]);
  const kept = answers.get(key);
  if (kept) return structuredClone(kept);
  const c = COMMANDS.find((c) => c.name === command);
  if (!c) throw new Error(`Count names an unregistered command: ${command}`);
  expect(c.clients).toContain("cli");
  expect(c.effects.vault, `count must only read: ${command}`).not.toBe("write");
  const argv = command.split(" ");
  // Positional fields go first, in the registry's order, as the CLI reads them.
  const positional: string[] = (c as { positional?: string[] }).positional ?? [];
  for (const k of positional) if (input[k] !== undefined) argv.push(String(input[k]));
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || positional.includes(k)) continue;
    argv.push(`--${k.replace(/[A-Z]/g, (s) => `-${s.toLowerCase()}`)}`);
    if (v !== true) argv.push(typeof v === "string" ? v : JSON.stringify(v));
  }
  argv.push("--json", "--vault", h.vault, "--cache-dir", join(dirname(h.vault), "cache"));
  const out: string[] = [],
    err: string[] = [];
  const code = await runCli(argv, { out: (s) => out.push(s), err: (s) => err.push(s) });
  expect(code, `${command} --json: ${err.join("\n")}`).toBe(0);
  const result = c.output.parse(JSON.parse(out.join("\n"))) as Data;
  answers.set(key, result);
  return structuredClone(result);
}

/** Counts derived from lists are reduced here, independently of the web component. */
function value(s: Source, out: Data): number {
  const [kind, key] = [
    s.field.slice(0, s.field.indexOf(":")),
    s.field.slice(s.field.indexOf(":") + 1),
  ];
  if (s.command === "capture list")
    return out.captures.filter((c: Data) =>
      s.field === "discarded"
        ? c.state === "let-go"
        : ["ready", "checking", "partly-kept"].includes(c.state),
    ).length;
  if (s.command === "reminder open")
    return out.reminders.filter((r: Data) => ["open", "missed"].includes(r.state)).length;
  if (s.command === "today" && kind === "overdue")
    return out.overdue.filter((t: Data) => t.path !== key).length;
  if (s.command === "today" && kind === "laterOn")
    return out.later.filter((t: Data) => t.on === key).length;
  if (s.command === "today" && kind === "tasks")
    return ["missed", "today", "overdue", "timed", "ahead"].reduce(
      (n, k) =>
        n +
        (out[k] ?? []).filter((t: Data) => k === "timed" || k === "ahead" || t.path !== key).length,
      0,
    );
  if (s.command === "files list" && s.field.includes(":")) {
    if (key.startsWith("v:Daily/"))
      return out.rows
        .filter(
          (r: Data) =>
            r.kind === "note" && r.path.startsWith(key.slice(2)) && r.path !== `Daily/${day}.md`,
        )
        .reduce((n: number, r: Data) => n + r.openTasks, 0);
    const row = out.rows.find((r: Data) => r.path === key);
    expect(row, `${s.id}: ${key} is in ${s.command} --json`).toBeDefined();
    return row[kind === "tasks" ? "openTasks" : kind] ?? 0;
  }
  if (s.command === "graph map")
    return out.topics.find((t: Data) => String(t.id) === key)?.notes ?? 0;
  if (s.command === "folders") return out.folders.find((f: Data) => f.path === key)?.notes ?? 0;
  if (s.command === "trash list") {
    const d = out.deletions.find((d: Data) => d.id === key);
    return d?.folder ? d.notes : (d?.files ?? 0);
  }
  return s.field.split(".").reduce((v, k) => v?.[k], out) as number;
}

/** A browser-only boundary fixture, starting with the real command's JSON. */
function boundary(s: Source, original: Data, n: number): Data {
  const out = structuredClone(original);
  const repeat = (rows: Data[], count: number) => {
    expect(rows.length, `${s.id}: a non-empty fixture is needed for the boundary`).toBeGreaterThan(
      0,
    );
    return Array.from({ length: count }, (_, i) => ({
      ...rows[i % rows.length],
      ...(rows[0]?.id !== undefined ? { id: `${rows[0].id}-k1-${i}` } : {}),
      ...(rows[0]?.line !== undefined ? { line: i + 1 } : {}),
    }));
  };
  if (s.command === "capture list") {
    const selected = (c: Data) =>
      s.field === "discarded"
        ? c.state === "let-go"
        : ["ready", "checking", "partly-kept"].includes(c.state);
    out.captures = [
      ...out.captures.filter((c: Data) => !selected(c)),
      ...repeat(out.captures.filter(selected), n),
    ];
  } else if (s.command === "reminder open") out.reminders = repeat(out.reminders, n);
  else if (s.command === "today" && s.field.startsWith("overdue:")) {
    out.overdue = repeat(
      out.overdue.filter((t: Data) => t.path !== s.field.slice(8)),
      n,
    );
  } else if (s.command === "today" && s.field.startsWith("laterOn:")) {
    const on = s.field.slice(8);
    out.later = [
      ...out.later.filter((t: Data) => t.on !== on),
      ...repeat(
        out.later.filter((t: Data) => t.on === on),
        n,
      ),
    ];
  } else if (s.command === "today" && s.field.startsWith("tasks:")) {
    const rows = [...out.today, ...out.overdue, ...out.timed, ...out.missed, ...out.ahead];
    for (const k of ["missed", "today", "overdue", "timed", "ahead"]) out[k] = [];
    out.today = repeat(
      rows.filter((t: Data) => t.path !== s.field.slice(6)),
      n,
    );
  } else if (s.command === "files list" && s.field === "otherFiles.count") {
    out.otherFiles.count = n;
    out.otherFiles.groups = n ? [{ ...out.otherFiles.groups[0], count: n }] : [];
    out.otherFiles.free = Math.min(out.otherFiles.free ?? 0, n);
  } else if (s.command === "files list" && s.field === "otherFiles.free") {
    out.otherFiles.free = n;
    out.otherFiles.count = Math.max(out.otherFiles.count, 10);
    out.otherFiles.groups = [{ ...out.otherFiles.groups[0], count: out.otherFiles.count }];
  } else if (s.command === "files list" && s.field.includes(":")) {
    const at = s.field.indexOf(":"),
      kind = s.field.slice(0, at),
      key = s.field.slice(at + 1);
    if (key.startsWith("v:Daily/")) {
      let first = true;
      for (const r of out.rows)
        if (r.path.startsWith(key.slice(2)) && r.path !== `Daily/${day}.md`) {
          r.openTasks = first ? n : 0;
          first = false;
        }
    } else out.rows.find((r: Data) => r.path === key)[kind === "tasks" ? "openTasks" : kind] = n;
  } else if (s.command === "graph map")
    out.topics.find((t: Data) => String(t.id) === s.field.slice(6)).notes = n;
  else if (s.command === "folders")
    out.folders.find((f: Data) => f.path === s.field.slice(7)).notes = n;
  else if (s.command === "trash list") {
    const d = out.deletions.find((d: Data) => d.id === s.field.slice(9));
    if (d.folder || d.notes === d.files) d.notes = n;
    d.files = n;
  } else {
    const path = s.field.split("."),
      last = path.pop() as string;
    const parent = path.reduce((v, k) => v[k], out);
    if (last === "length" && Array.isArray(parent)) {
      const key = path.pop() as string;
      path.reduce((v, k) => v[k], out)[key] = repeat(parent, n);
    } else parent[last] = n;
  }
  expect(value(s, out), `${s.id}: boundary fixture really has ${n}`).toBe(n);
  const command = COMMANDS.find((c) => c.name === s.command);
  if (!command) throw new Error(`Unknown count command: ${s.command}`);
  command.output.parse(out);
  return out;
}

/** Names the step a visit is stuck on, long before the test's own time runs out. */
async function step<T>(label: string, work: Promise<T>, ms = 20_000): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error(`K1 visit stuck ${ms} ms at: ${label}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (process.env.K1_DIAG) console.info(`K1 step ${label}: ${Date.now() - started} ms`);
  }
}

async function visit(page: Page, scene: Scene) {
  if (!reads.has(page)) {
    const pending = new Set<Request>();
    reads.set(page, pending);
    page.on("request", (r) => {
      // Commands only (POST): a streamed GET, such as the change feed, never finishes.
      if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/")) pending.add(r);
    });
    page.on("requestfinished", (r) => pending.delete(r));
    page.on("requestfailed", (r) => pending.delete(r));
  }
  // A hash-only change is not a reload: leave first, so every visit reads the server (and its routes) anew.
  await step("leave", page.goto("about:blank"));
  // A read cut off by leaving may never report finished or failed: it belongs to the old page.
  reads.get(page)?.clear();
  await step("open", page.goto(`${h.server.url}/${scene.hash}`));
  await step(
    "ready",
    page.waitForFunction(() => "pompomSettled" in window),
  );
  await step("settled after open", settled(page));
  // The rail folds at the harness's width; open it, so the counts drawn in it can be read.
  const strip = page.locator('.rail-strip[aria-expanded="false"]');
  if (await strip.count()) {
    await step("open the rail", strip.first().click());
    await step("settled after rail", settled(page));
  }
  if (scene.tab) {
    if (!(await page.locator(".left-tabs").isVisible())) await page.locator(".left-toggle").click();
    await step(`tab ${scene.tab}`, page.getByRole("tab", { name: scene.tab, exact: true }).click());
    await step("settled after tab", settled(page));
  }
  if (scene.end) {
    // The Files list draws only the rows in view; the Trash row is its last.
    await page
      .locator(".files-row")
      .first()
      .evaluate((row) => {
        let e: HTMLElement | null = row.parentElement;
        while (e && e.scrollHeight <= e.clientHeight) e = e.parentElement;
        if (e) e.scrollTop = e.scrollHeight;
      });
    await step("settled after scroll", settled(page));
  }
  if (scene.panel === "move")
    await page.getByRole("button", { name: "Move", exact: true }).first().click();
  else if (scene.panel)
    await page
      .locator(
        scene.panel === "captures"
          ? ".cap-button"
          : scene.panel === "trash"
            ? ".trash-button"
            : ".bell-button",
      )
      .click();
  if (scene.query !== undefined)
    await page.getByRole("searchbox", { name: "Find a setting" }).fill(scene.query);
  // Follow the page's actual reads, including ones started by an earlier read's result.
  // Each read is awaited once and then let go, whether or not the browser reports it finished.
  const pending = reads.get(page) ?? new Set<Request>();
  for (let round = 0; pending.size; round++) {
    const now = [...pending];
    const names = now.map((r) => `${new URL(r.url()).pathname} ${r.postData() ?? ""}`).join(", ");
    await step(
      `reads round ${round}: ${names}`,
      Promise.all(
        now.map(async (r) => {
          await (await r.response())?.finished();
          pending.delete(r);
        }),
      ),
    );
    await step("settled after reads", settled(page));
  }
  if (scene.later) {
    const fold = page.locator(".do-later-fold");
    if ((await fold.count()) && (await fold.getAttribute("aria-expanded")) === "false")
      await fold.evaluate((e) => (e as HTMLElement).click());
    await step("settled after fold", settled(page));
  }
  await step(
    "fonts and animations",
    page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    }),
  );
}

/** Row identity comes from existing links, attributes and words, never the marker. */
async function drawn(page: Page) {
  return page.locator('[data-kind="count"]').evaluateAll((els) => {
    const seen: Record<string, number> = {};
    return els.flatMap((e) => {
      const id = e.getAttribute("data-count-id") ?? "";
      const index = seen[id] ?? 0;
      seen[id] = index + 1;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(e).visibility === "hidden") return [];
      const row = e.closest(".files-row");
      // A deletion's row says its place in trash list's answer (the sheet's day headings sit
      // between rows, so the place among its siblings is not it).
      const rowIndex = e.closest(".trash-row[data-index]");
      const item = {
        deletionIndex: rowIndex ? Number(rowIndex.getAttribute("data-index")) : -1,
        id,
        index,
        text: e.textContent ?? "",
        path: row?.getAttribute("data-path") ?? row?.getAttribute("data-id") ?? "",
        href: e.closest("a")?.getAttribute("href") ?? "",
        folder:
          e
            .closest(".folder-row")
            ?.querySelector(".folder-row-name")
            ?.textContent?.replace(/ · here$/, "")
            ?.trim() ?? "",
        topic: e.closest(".graph-check")?.querySelector(".graph-topic-name")?.textContent ?? "",
        laterNote:
          e.closest(".do-later-day")?.querySelector('a[href*="/note/"]')?.getAttribute("href") ??
          "",
        date: e.closest("[data-date]")?.getAttribute("data-date") ?? "",
      };
      return [
        {
          ...item,
          key: JSON.stringify([
            id,
            item.path,
            item.href,
            item.folder,
            item.topic,
            item.laterNote,
            item.deletionIndex,
          ]),
        },
      ];
    });
  });
}
type Drawn = Awaited<ReturnType<typeof drawn>>[number];
const routePath = (href: string, kind: string) =>
  decodeURIComponent(href.split(`#/${kind}/`)[1]?.split("#")[0] ?? "");
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
type Site = Pick<Source, "command" | "zero" | "steady"> & {
  input: (p: Drawn, scene: Scene) => Data;
  field: (p: Drawn, out: Data, scene: Scene) => string;
};
const fixed = (
  command: string,
  field: string,
  zero: Source["zero"],
  steady: Source["steady"],
  input: Site["input"] = () => ({}),
): Site => ({ command, zero, steady, input, field: () => field });
// Today and a day's page have the To do card, so their Backlinks leave out the tasks it lists.
const noteInput: Site["input"] = (_, scene) => {
  const note = routePath(scene.hash, "note");
  return note ? { note } : { note: `Daily/${day}.md`, withoutTodo: true };
};
const folderInput: Site["input"] = (_, scene) => ({ folder: routePath(scene.hash, "folder") });
const todayInput: Site["input"] = (p) => ({ date: p.date, ahead: 14 });
const todaySite = (kind: string, zero: Source["zero"] = "hidden"): Site => ({
  ...fixed("today", "", zero, "line", todayInput),
  field: () => `${kind}:Daily/${day}.md`,
});
// The contract lives only in the check. Unknown product ids fail by name during discovery.
const sites: Record<string, Site> = {
  captures: fixed("capture list", "waiting", "hidden", "box"),
  "discarded-captures": fixed("capture list", "discarded", "hidden", "line"),
  reminders: fixed("reminder open", "open", "hidden", "box"),
  "reminder-heading": fixed("reminder open", "open", "hidden", "line"),
  backlinks: fixed("links", "backlinkCount", "shown", "line", noteInput),
  "rail-backlinks": fixed("links", "backlinkCount", "hidden", "box", noteInput),
  "note-files": fixed("note files", "files.length", "hidden", "line", (_, scene) => ({
    path: routePath(scene.hash, "note"),
  })),
  "folder-files": fixed("files list", "otherFiles.count", "hidden", "line", folderInput),
  "unused-files": fixed("files list", "otherFiles.free", "hidden", "line", folderInput),
  "folder-notes": {
    ...fixed("files list", "", "shown", "line", folderInput),
    field: (p) => `notes:${routePath(p.href, "folder")}`,
  },
  "move-folder-notes": {
    ...fixed("folders", "", "shown", "line"),
    field: (p) => `folder:${p.folder}`,
  },
  inbox: {
    ...fixed("files list", "", "hidden", "line", (p) => ({ folder: folderOf(p.path) })),
    field: (p) => `inbox:${p.path}`,
  },
  trash: fixed("files list", "trash.count", "hidden", "box"),
  "trashed-group": {
    ...fixed("trash list", "", "shown", "line"),
    field: (p, out) => `deletion:${out.deletions[p.deletionIndex].id}`,
  },
  "trashed-folder": {
    ...fixed("trash list", "", "shown", "line"),
    field: (p, out) => `deletion:${out.deletions[p.deletionIndex].id}`,
  },
  "topic-notes": {
    ...fixed("graph map", "", "shown", "line", () => ({ all: true })),
    field: (p, out) => {
      const rows = out.topics.filter((t: Data) => t.name === p.topic);
      expect(rows.length, `topic row is unambiguous: ${p.topic}`).toBe(1);
      return `topic:${rows[0].id}`;
    },
  },
  "settings-found": fixed("settings show", "matches.length", "shown", "line", (_, scene) => ({
    words: scene.query,
  })),
  tasks: todaySite("tasks"),
  "overdue-tasks": todaySite("overdue"),
  "overdue-dates": fixed("today", "overdueDates.length", "hidden", "line", todayInput),
  "later-tasks": fixed("today", "later.length", "hidden", "line", todayInput),
  "later-day-tasks": {
    ...fixed("today", "", "hidden", "line", todayInput),
    field: (p, out) => {
      const dates = [
        ...new Set(
          out.later
            .filter((t: Data) => t.path === routePath(p.laterNote, "note"))
            .map((t: Data) => t.on),
        ),
      ];
      expect(dates.length, `later day identified by its task link: ${p.laterNote}`).toBe(1);
      return `laterOn:${dates[0]}`;
    },
  },
  // Not dated's fold: every open task with no day in ordinary notes, counted though only the first
  // are sent (bug hunt r8, 4 December 2026; Files' task counts went with it).
  "undated-tasks": fixed("today", "undatedTotal", "hidden", "line", todayInput),
};
async function source(p: Drawn, scene: Scene): Promise<Source> {
  const site = sites[p.id];
  expect(site, `Unknown count id: ${p.id}`).toBeDefined();
  const input = site.input(p, scene);
  return {
    id: p.id,
    command: site.command,
    input,
    field: site.field(p, await json(site.command, input), scene),
    zero: site.zero,
    steady: site.steady,
  };
}

/** A new count class cannot silently escape the command oracle by omitting its marker. */
async function unmarked(page: Page): Promise<string[]> {
  return page.locator("[class]").evaluateAll((els) =>
    els.flatMap((e) => {
      if (![...e.classList].some((c) => /(^|-)count($|-)/.test(c))) return [];
      if (e.closest('[data-kind="count"]') || !/\d/.test(e.textContent ?? "")) return [];
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(e).visibility === "hidden") return [];
      return [`${e.className}: ${e.textContent?.trim()}`];
    }),
  );
}
const numberIn = (text: string) => {
  const match = text.match(/\d[\d,]*/);
  return match ? Number(match[0].replaceAll(",", "")) : undefined;
};

async function neighbours(
  page: Page,
  place: Pick<Place, "id" | "index">,
  steady: Source["steady"],
) {
  return page
    .locator(`[data-count-id="${place.id}"]`)
    .nth(place.index)
    .evaluate((host, steady) => {
      const count = host.querySelector(".count-pill") ?? host;
      const countBox = count.getBoundingClientRect();
      // Where each thing sits: its left edge, top and height. A width may change (a name that
      // fills the rest of a row gives up a figure's room to a right-aligned count; decided
      // 30 November 2026), but nothing may move or grow taller.
      const rect = (r: DOMRect) => [r.x, r.y, r.height].map((x) => Math.round(x * 2) / 2);
      const result: { label: string; box: number[] }[] = [];
      // Inline words may widen, but must keep their line height.
      result.push({
        label: "count",
        box: [countBox.y, countBox.height],
      });
      let child: Node = host;
      for (
        let level = 0;
        child.parentElement && child.parentElement !== document.documentElement;
        level++
      ) {
        for (const [index, other] of [...child.parentElement.childNodes].entries()) {
          if (
            other === child ||
            (!other.textContent?.trim() && other.nodeType !== Node.ELEMENT_NODE)
          )
            continue;
          const range = document.createRange();
          range.selectNode(other);
          const box = range.getBoundingClientRect();
          if (!box.width || !box.height) continue;
          const afterOnLine =
            box.top < countBox.bottom && box.bottom > countBox.top && box.left >= countBox.right;
          if (steady === "line" && afterOnLine) continue;
          result.push({ label: `${level}:${index}:${other.nodeName}`, box: rect(box) });
        }
        child = child.parentElement;
      }
      return result;
    }, steady);
}

beforeAll(async () => {
  for (const { id, at } of inventory)
    expect(sites[id], `Unknown count id: ${id} (${at})`).toBeDefined();
  h = await startHarness({
    notes: {
      "K1.md": "# K1\n\nCount 小事 together.\n\n![[Attachments/diagram.png]]\n",
      // A task linked to today from another note, and a reminder already due in today's note.
      "Counts/Tasks.md": `# Tasks 任务\n\n- [ ] ${words[0]} [[${day}]]\n`,
      [`Daily/${day}.md`]: `# Today\n\n- [ ] 00:01 ${words[1]}\n`,
      "Counts/Sub/Note.md": "# Sub note\n",
      // An open task with no day: To do's Not dated counts it.
      "Counts/Undated.md": `# Undated\n\n- [ ] ${words[2]}\n`,
      // A day link counts only when the day's note exists.
      "Daily/2020-01-01.md": "# 2020-01-01\n",
      [`Daily/${laterDay}.md`]: `# ${laterDay}\n`,
      "Counts/Links.md": `# Links\n\n${words[1]} [[K1]]\n`,
      "Inbox/K1.md": `# ${words[2]}\n`,
      "K1 trash.md": "# Temporary deletion\n",
      "K1 other trash.md": "# Another temporary deletion\n",
      "Discarded/Words.md": "# Discarded words\n",
      // Two on one day: a Later day with one task shows its date alone, so its count needs two.
      "Counts/Later.md": `# Later\n\n- [ ] ${words[2]} [[${laterDay}]]\n- [ ] ${words[0]} [[${laterDay}]]\n`,
      // An overdue table date beside the overdue task: the fold names both, each its own count. A
      // column is read as dates from three filled cells on, so two far ones stand with it.
      "Counts/Dates.md":
        "# Dates\n\n| Name | Renewal date |\n| --- | --- |\n| Cover | 2020-01-02 |\n| Lease | 2099-01-02 |\n| Permit | 2099-02-03 |\n",
      "Counts/Overdue.md": `# Overdue\n\n- [ ] ${words[1]} [[2020-01-01]]\n`,
    },
    prepare(vault) {
      mkdirSync(join(vault, "Counts/Empty"), { recursive: true });
      writeFileSync(join(vault, "Counts/Spare.txt"), words.join("\n"));
    },
  });
  setGrant("s4mp1e5a7rt2z0k2", "cli", true);
  const ctx = new Context({ vault: h.vault, cacheDir: join(dirname(h.vault), "cache") });
  try {
    for (const r of reminders(ctx.vault(), h.server.host.reader).filter(
      (r) => r.task.path === `Daily/${day}.md`,
    )) {
      ctx.writer().records.claimReminder({
        key: r.key,
        state: "open",
        at: Date.now(),
        path: r.task.path,
        day: r.at.day,
        time: r.at.time,
        line: r.task.line,
        actionId: "k1-reminder",
      });
    }
  } finally {
    ctx.close();
  }
  const { page } = await watchedPage(h);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const call = (name: string, input: Data) =>
    page.evaluate(
      async ({ name, input }) => {
        const response = await fetch(`/api/${name.replaceAll(" ", "/")}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
          },
          body: JSON.stringify(input),
        });
        const out = await response.json();
        if (!response.ok) throw new Error(JSON.stringify(out));
        return out;
      },
      { name, input },
    );
  await call("note trash", { note: "K1 trash.md", also: ["K1 other trash.md"] });
  const preview = await call("folder trash", { folder: "Discarded", preview: true });
  await call("folder trash", { folder: "Discarded", confirm: preview.token });
  for (const text of words) await call("capture submit", { kind: "text", text });
  const captures = await call("capture list", {});
  await call("capture let-go", { id: captures.captures[0].id });
  const scenes: Scene[] = [
    { hash: "#/", later: true },
    { hash: "#/note/K1.md" },
    { hash: "#/folder/Counts" },
    { hash: "#/", panel: "captures" },
    { hash: "#/", panel: "reminders" },
    { hash: "#/", panel: "trash" },
    { hash: "#/note/K1.md", panel: "move" },
    { hash: "#/graph" },
    { hash: "#/settings", query: "spelling" },
  ];
  for (const scene of [...scenes]) {
    await visit(page, scene);
    if ((await page.locator(".left-toggle").getAttribute("aria-pressed")) === "false") {
      await page.locator(".left-toggle").click();
      await page.locator(".left-tabs").waitFor();
      await settled(page);
    }
    const tabs = await page.getByRole("tab").allTextContents();
    for (const tab of tabs) {
      scenes.push({ ...scene, tab: tab.trim() });
      if (tab.trim() === "Files") scenes.push({ ...scene, tab: "Files", end: true });
    }
  }
  const seen = new Set<string>();
  const diag: unknown[] = [];
  for (const scene of scenes) {
    await visit(page, scene);
    if (process.env.K1_DIAG)
      diag.push({
        scene,
        all: await page.locator("[data-count-id]").evaluateAll((els) =>
          els.map((e) => {
            const r = e.getBoundingClientRect();
            return {
              id: e.getAttribute("data-count-id"),
              text: e.textContent,
              w: r.width,
              h: r.height,
              vis: getComputedStyle(e).visibility,
              html: e.parentElement?.outerHTML.slice(0, 400),
            };
          }),
        ),
      });
    expect(
      await unmarked(page),
      `${scene.hash} ${scene.tab ?? ""}: counts without a source marker`,
    ).toEqual([]);
    for (const p of await drawn(page)) {
      const resolved = await source(p, scene);
      // Repeated rows remain distinct; shared command/field pairs need one boundary check.
      const key = JSON.stringify([p.id, resolved.command, resolved.input, resolved.field]);
      if (seen.has(key)) continue;
      seen.add(key);
      places.push({ ...p, source: resolved, scene });
    }
  }
  if (process.env.K1_DIAG) writeFileSync(process.env.K1_DIAG, JSON.stringify(diag, null, 1));
  console.info(
    `K1 discovered ${places.length} places: ${places.map((p) => `${p.source.id} (${p.source.field})`).join(", ")}`,
  );
  await page.close();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("K1: every discovered count", () => {
  test("every marked source place is reached", () => {
    expect(inventory.length).toBeGreaterThan(0);
    expect(new Set(inventory.map((s) => s.id)).size, "each source place has its own identity").toBe(
      inventory.length,
    );
    expect(
      inventory.filter((s) => !places.some((p) => p.source.id === s.id)),
      "counts the walk did not reach",
    ).toEqual([]);
  });
  // Every place the walk found shows the number its command gives with --json: read from the
  // walk itself, so no page is opened again for it.
  test("every discovered count shows its command's --json number", async () => {
    expect(places.length).toBeGreaterThan(0);
    for (const place of places) {
      const s = place.source;
      expect
        .soft(numberIn(place.text) ?? 0, `${s.id} ${s.field}: ${s.command} --json`)
        .toBe(value(s, await json(s.command, s.input)));
    }
  });
  // 0, 9 and 10 for pills and badges only (decided 30 November
  // 2026): a count inside running words ("4 notes") may move the words after it, and its number
  // is checked against --json above. One place per kind is enough: the rows share their markup.
  for (const declared of inventory.filter((d) => sites[d.id]?.steady === "box"))
    for (const theme of ["light", "dark"] as const) {
      test(`${declared.id}: hidden at zero, 9 and 10 right, 9 to 10 moves nothing (${theme}; ${declared.at})`, async () => {
        const found = places.filter((p) => p.source.id === declared.id).slice(0, 1);
        expect(found.length, `unreached count: ${declared.at}`).toBeGreaterThan(0);
        const { page, problems } = await watchedPage(h);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        try {
          for (const place of found) {
            const { source: s, key, scene } = place;
            const original = await json(s.command, s.input);
            let nineHTML: string | undefined;
            for (const n of [9, 10, 0]) {
              if (s.command === "settings show") {
                // This search is local. Use real queries whose --json answers have 0, 9, 10 rows.
                const query = await settingQuery(n);
                await visit(page, { ...scene, query });
              } else {
                await page.route(`**${commandPath(s.command)}`, (route) => {
                  const asked = route.request().postDataJSON() as Data;
                  const keys = new Set([
                    ...Object.keys(s.input),
                    ...(s.command === "files list" ? ["folder", "files"] : []),
                  ]);
                  if (
                    [...keys].some(
                      (k) =>
                        (asked[k] ?? (k === "folder" ? "" : k === "files" ? false : undefined)) !==
                        (s.input[k] ?? (k === "folder" ? "" : k === "files" ? false : undefined)),
                    )
                  ) {
                    if (process.env.K1_DIAG)
                      console.info(`K1 route ${s.id} ${n}: continued`, asked);
                    return route.continue();
                  }
                  if (process.env.K1_DIAG) console.info(`K1 route ${s.id} ${n}: fulfilled`);
                  return route.fulfill({ json: boundary(s, original, n) });
                });
                await visit(page, scene);
              }
              const current = (await drawn(page)).find((p) => p.key === key);
              if (process.env.K1_DIAG)
                console.info(
                  `K1 drawn ${s.id} ${n}:`,
                  JSON.stringify(
                    (await drawn(page)).filter((p) => p.id === s.id).map((p) => [p.key, p.text]),
                  ),
                  "want key",
                  key,
                );
              if (n === 0) {
                expect
                  .soft(numberIn(current?.text ?? ""), `${s.id} ${s.field}: zero ${s.zero}`)
                  .toBe(s.zero === "shown" ? 0 : undefined);
              } else {
                expect(current, `${s.id} ${s.field}: element exists at ${n}`).toBeDefined();
                expect
                  .soft(numberIn(current?.text ?? ""), `${s.id} ${s.field}: shows ${n}`)
                  .toBe(n);
                if (current) {
                  const target = page.locator(`[data-count-id="${s.id}"]`).nth(current.index);
                  if (process.env.K1_SHOTS) {
                    // For a person's eyes on the review: the count and what sits around it.
                    const box = await target.boundingBox();
                    if (box)
                      await page.screenshot({
                        path: join(process.env.K1_SHOTS, `${s.id}-${theme}-${n}.png`),
                        clip: {
                          x: Math.max(0, box.x - 160),
                          y: Math.max(0, box.y - 60),
                          width: box.width + 320,
                          height: box.height + 120,
                        },
                      });
                  }
                  if (n === 9) nineHTML = await target.evaluate((e) => e.outerHTML);
                  else {
                    const tenHTML = await target.evaluate((e) => e.outerHTML);
                    // The command may add a list row as well as changing its count. Hold those
                    // rows fixed; swap only the actual rendered count markup from each answer.
                    // This measures reflow caused by the count, including everything below it.
                    expect(
                      nineHTML,
                      `${s.id}: nine was rendered before measuring ten`,
                    ).toBeDefined();
                    await target.evaluate((e, html) => {
                      e.outerHTML = html;
                    }, nineHTML as string);
                    const nine = await neighbours(page, current, s.steady);
                    await target.evaluate((e, html) => {
                      e.outerHTML = html;
                    }, tenHTML);
                    const ten = await neighbours(page, current, s.steady);
                    expect(nine.length, `${s.id}: measurable neighbours`).toBeGreaterThan(1);
                    expect
                      .soft(ten, `${s.id} ${s.field}: neighbours moved from 9 to 10`)
                      .toEqual(nine);
                  }
                }
              }
              await page.unroute(`**${commandPath(s.command)}`);
            }
          }
          expect(problems).toEqual([]);
        } finally {
          await page.close();
        }
      }, 90_000);
    }
});
