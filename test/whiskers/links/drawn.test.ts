// Every drawn link opens the screen it should (docs/test-patterns-plan.md, item 3, first part).
// The test walks the screens, and for each link it finds there works out where the link should go
// from the Markdown it was drawn from (the wikilink's target and place, a note's own name, a daily
// note's date), never from the drawn link itself: a wrong builder's link still parses (kind H of the
// 21 November sweep: a hand-built link opened the raw daily note, titled by its file name). It clicks
// the link and checks the screen that opened by what it shows: the note's own text, and for a daily
// note its day as Today shows it, never the Note screen.
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { editorText, type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const HARBOUR = "Linkwalk/Linkwalk Harbour plan.md";
const GARDEN = "Linkwalk/Linkwalk Garden beds.md";
const DAY1 = "Daily/2026-03-04.md";
const DAY2 = "Daily/2026-03-05.md";
const TODAY_NOTE = `Daily/${TODAY}.md`;

// The notes walked: every way a link is written (a plain name, a path, a date, a heading, a block,
// an alias), from a topic note, a note in a folder, a past day and today.
const SEED: Record<string, string> = {
  [HARBOUR]: [
    "Linkwalk harbour plan, its first line.",
    "",
    "A day: [[2026-03-04|walk H1]]. A day by path: [[Daily/2026-03-05|walk H2]].",
    "",
    "A note: [[Linkwalk Garden beds|walk H3]]. Its heading: [[Linkwalk Garden beds#Beds|walk H4]].",
    "",
    "A day's heading: [[2026-03-04#Morning|walk H5]]. A day's block: [[2026-03-04#^lw-tour|walk H6]].",
    "",
    "Today: [[" + TODAY + "|walk H7]]. By its own name: [[Linkwalk Garden beds]].",
    "",
  ].join("\n"),
  [GARDEN]: [
    "Linkwalk garden beds, its first line.",
    "",
    "## Beds",
    "",
    "Back to the plan: [[Linkwalk Harbour plan|walk G1]], and a day: [[Daily/2026-03-05|walk G2]].",
    "",
  ].join("\n"),
  [DAY1]: [
    "## Morning",
    "",
    "Linkwalk booked the tour at three. ^lw-tour",
    "",
    "## Evening",
    "",
    "The plan: [[Linkwalk Harbour plan|walk D1]]; the next day: [[2026-03-05|walk D2]].",
    "",
  ].join("\n"),
  [DAY2]: [
    "Linkwalk second day: [[Linkwalk Garden beds#Beds|walk E1]], the day before: [[2026-03-04|walk E2]].",
    "",
  ].join("\n"),
  [TODAY_NOTE]: [
    "Linkwalk today: [[Linkwalk Harbour plan|walk T1]], a block in a past day: [[2026-03-04#^lw-tour|walk T2]].",
    "",
  ].join("\n"),
};

interface Target {
  file: string;
  /** The place the source names: a heading or a ^block; undefined for none. */
  at?: string;
}

/** A link's target as its Markdown names it: a date, a daily note's path, or a note's name. */
function resolve(name: string): string {
  const date = /^(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:\.md)?$/.exec(name)?.[1];
  if (date) return `Daily/${date}.md`;
  const file = Object.keys(SEED).find(
    (f) => f.slice(f.lastIndexOf("/") + 1).replace(/\.md$/, "") === name || f === `${name}.md`,
  );
  if (!file) throw new Error(`a seed link names no seed note: ${name}`);
  return file;
}

/** Every wikilink in the seed, by the words it is drawn with (its alias, or else its name). */
const BY_WORDS = new Map<string, Target>();
/** The wikilinks each walked note's own Markdown holds, by their words. */
const LINKS_IN = new Map<string, string[]>();
/** The walked notes each walked note links to, from its Markdown: what its Linked from must list. */
const LINKED_FROM = new Map<string, Set<string>>();
for (const [file, text] of Object.entries(SEED)) {
  const words: string[] = [];
  for (const m of text.matchAll(/\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g)) {
    const [, name = "", at, alias] = m;
    const target: Target = { file: resolve(name), ...(at ? { at } : {}) };
    BY_WORDS.set(alias ?? name, target);
    words.push(alias ?? name);
    if (target.file !== file) {
      const from = LINKED_FROM.get(target.file) ?? new Set<string>();
      from.add(file);
      LINKED_FROM.set(target.file, from);
    }
  }
  LINKS_IN.set(file, words);
}

// The day's words as Pompom draws them (route.ts, dayName), from a fixed table rather than the
// locale, which may say "Sept".
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A seed note's name: a note's file name, a day's date in Pompom's words, or Today's own. */
function nameMatches(file: string, title: string): boolean {
  const date = /^Daily\/(\d{4})-(\d{2})-(\d{2})\.md$/.exec(file);
  if (!date) {
    const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.md$/, "");
    // A name cut short to fit (Around this note): its start, before the ellipsis.
    const cut = /^(.{4,})…$/.exec(title)?.[1];
    return title === name || (cut !== undefined && name.startsWith(cut));
  }
  const [, , m, d] = date;
  // The file name too, so a row that names a day by it is walked, and fails below (kind B).
  if (title.includes(file.slice(6, 16))) return true;
  if (new RegExp(`(^|\\s)${Number(d)} ${MONTHS[Number(m) - 1]}\\b`).test(title)) return true;
  return file === TODAY_NOTE && /^(Today|today's note)$/.test(title);
}

/** Whether a row's words mention a walked note at all: such a row must be one the walk reads. */
const mentions = (words: string) =>
  /Linkwalk|\b[45] Mar\b|2026-03-0[45]/.test(words) || words.includes(TODAY);

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

/** The note a screen's address shows, and whether it shows it as a day. */
function shown(hash: string): { file?: string; asDay: boolean; at: string | null } {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?");
  const at = new URLSearchParams(query).get("at");
  if (path === "" || path === "/") return { file: TODAY_NOTE, asDay: true, at };
  const day = /^\/day\/(\d{4}-\d{2}-\d{2})$/.exec(path)?.[1];
  if (day) return { file: `Daily/${day}.md`, asDay: true, at };
  if (path.startsWith("/note/"))
    return {
      file: path.slice(6).split("/").map(decodeURIComponent).join("/"),
      asDay: false,
      at,
    };
  return { asDay: false, at };
}

interface Screen {
  name: string;
  hash: string;
  /** The walked note the screen shows: its body's links must all be clicked. */
  note?: string;
  /** Rows the screen must draw, from the Markdown: Linked from, a search's hits, a folder's notes. */
  rows: string[];
}

const linkedFrom = (file: string) => [...(LINKED_FROM.get(file) ?? [])];
const SCREENS: Screen[] = [
  {
    name: "the Note screen, a topic note",
    hash: hashOf(HARBOUR),
    note: HARBOUR,
    rows: linkedFrom(HARBOUR),
  },
  {
    name: "the Note screen, a note linked back",
    hash: hashOf(GARDEN),
    note: GARDEN,
    rows: linkedFrom(GARDEN),
  },
  { name: "a day's page", hash: "#/day/2026-03-04", note: DAY1, rows: linkedFrom(DAY1) },
  { name: "another day's page", hash: "#/day/2026-03-05", note: DAY2, rows: linkedFrom(DAY2) },
  { name: "Today", hash: "#/", note: TODAY_NOTE, rows: linkedFrom(TODAY_NOTE) },
  // Every walked note holds the word.
  { name: "Search", hash: "#/search?q=Linkwalk", rows: Object.keys(SEED) },
  { name: "a folder page", hash: "#/folder/Linkwalk", rows: [HARBOUR, GARDEN] },
  // The Graph's list beside the drawing: the note's linked topic notes.
  { name: "the Graph", hash: `#/graph?note=${encodeURIComponent(HARBOUR)}`, rows: [GARDEN] },
];

/** What can be clicked to follow a link: an address, or a wikilink drawn in the editor. */
const LINKS = 'a[href^="#/"], .live-editor .cm-lp-wikilink';

interface Drawn {
  index: number;
  /** All its words, and for a row its title alone (what names the note it opens). */
  words: string;
  title: string;
  inEditor: boolean;
}

async function drawnLinks(page: Page): Promise<Drawn[]> {
  const all = await page.locator(LINKS).evaluateAll((els) =>
    els.map((el, index) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const visible = r.width > 0 && r.height > 0 && style.visibility !== "hidden";
      const flat = (e: Element | null | undefined) =>
        (e?.textContent ?? "").replace(/\s+/g, " ").trim();
      // A row's title: its .backlink-title, else its first child with words (never an empty
      // icon, which would fall back to the passage and let a quoted date name the row).
      const titled =
        el.querySelector(".backlink-title") ?? [...el.children].find((c) => flat(c) !== "") ?? null;
      // Only an address that opens a note or a day, not a folder, the Graph, Search or Settings.
      const href = el.getAttribute("href");
      return {
        index,
        visible: visible && (href === null || /^#\/(note\/|day\/|\?|$)/.test(href)),
        words: flat(el),
        title: titled && flat(titled) ? flat(titled) : flat(el),
        inEditor: !!el.closest(".live-editor"),
      };
    }),
  );
  return all.filter((d) => d.visible);
}

/** The walked note a drawn link should open, from the Markdown; undefined for any other link. */
function expected(d: Drawn): { files: string[]; at?: string } {
  if (d.inEditor) {
    const t = BY_WORDS.get(d.words);
    return t ? { files: [t.file], ...(t.at ? { at: t.at } : {}) } : { files: [] };
  }
  return { files: Object.keys(SEED).filter((f) => nameMatches(f, d.title)) };
}

/** Opens a screen and waits until every row its Markdown calls for is drawn (rails fill late). */
async function goTo(page: Page, screen: Screen): Promise<Drawn[]> {
  await page.evaluate((hash) => {
    location.hash = hash;
  }, screen.hash);
  await settled(page);
  let links: Drawn[] = [];
  await expect
    .poll(
      async () => {
        links = await drawnLinks(page);
        const rows = new Set(links.filter((d) => !d.inEditor).flatMap((d) => expected(d).files));
        const body = new Set(links.filter((d) => d.inEditor).map((d) => d.words));
        return [
          ...screen.rows.filter((f) => !rows.has(f)).map((f) => `row ${f}`),
          ...(screen.note ? (LINKS_IN.get(screen.note) ?? []) : [])
            .filter((w) => !body.has(w))
            .map((w) => `body ${w}`),
        ];
      },
      { timeout: 20_000, message: `${screen.name}: links its Markdown calls for, not drawn` },
    )
    .toEqual([]);
  return links;
}

const keyOf = (d: Drawn) => `${d.inEditor ? "body" : "row"}\u0000${d.words}`;

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ notes: SEED });
  await h.server.host.syncFiles(Object.keys(SEED));
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("every drawn link opens the screen it should (test-patterns item 3)", () => {
  const clicked: string[] = [];
  afterAll(() => {
    // What was walked, for the report: a screen whose rows stop being clicked shows here first.
    console.log(`drawn links clicked (${clicked.length}):\n${clicked.join("\n")}`);
  });
  for (const screen of SCREENS)
    test(`${screen.name}: each link to a walked note opens it, as its kind of note shows`, async () => {
      const w = await watchedPage(h);
      try {
        const first = await goTo(w.page, screen);
        const here = shown(screen.hash).file;
        // Each link once, by its words and its place among links with the same words, so a rail
        // that fills late cannot make a click land on another link.
        const seenKeys = new Map<string, number>();
        const walk: { key: string; nth: number; d: Drawn; files: string[]; at?: string }[] = [];
        for (const d of first) {
          const nth = seenKeys.get(keyOf(d)) ?? 0;
          seenKeys.set(keyOf(d), nth + 1);
          const e = expected(d);
          if (e.files.length > 1)
            throw new Error(`"${d.title}" on ${screen.name} names more than one walked note`);
          if (e.files.length === 0) {
            // A row that mentions a walked note in its title but names none the walk can tell.
            if (!d.inEditor && mentions(d.title))
              throw new Error(
                `"${d.words}" on ${screen.name}: a walked note's row the walk cannot read`,
              );
            continue;
          }
          // A link to the note already shown (Today's own name on Today) has nowhere to go.
          if (e.files[0] === here && e.at === undefined) continue;
          walk.push({ key: keyOf(d), nth, d, ...e });
        }
        // Every screen walks something: a screen that draws no link to the walked notes fails.
        expect(walk.length, `links walked on ${screen.name}`).toBeGreaterThan(0);
        for (const link of walk) {
          let now = await goTo(w.page, screen);
          // Rows that are not called for by the Markdown (Around this note's drawing) may still be
          // laying out: look again for a while before calling one gone.
          await expect
            .poll(
              async () => {
                if (!now.filter((d) => keyOf(d) === link.key)[link.nth])
                  now = await drawnLinks(w.page);
                return !!now.filter((d) => keyOf(d) === link.key)[link.nth];
              },
              {
                timeout: 10_000,
                message: `"${link.d.words}" on ${screen.name} is gone on a second look`,
              },
            )
            .toBe(true);
          const el = now.filter((d) => keyOf(d) === link.key)[link.nth] as Drawn;
          const before = await w.page.evaluate(() => location.hash);
          // Marked in one step that checks its words, then clicked: the editor redraws its lines,
          // so an index read earlier can go stale (a mark on the wrong link fails here), and a
          // redraw can drop the mark before the click (then found and marked again).
          let target = el;
          for (let attempt = 1; ; attempt++) {
            const marked = await w.page.evaluate(
              ({ sel, index }) => {
                for (const e of document.querySelectorAll("[data-walk]"))
                  e.removeAttribute("data-walk");
                const e = document.querySelectorAll(sel)[index];
                e?.setAttribute("data-walk", "next");
                return (e?.textContent ?? "").replace(/\s+/g, " ").trim();
              },
              { sel: LINKS, index: target.index },
            );
            expect(marked, `the link marked on ${screen.name}`).toBe(link.d.words);
            try {
              await w.page.locator('[data-walk="next"]').click({ timeout: 3_000 });
              break;
            } catch (e) {
              if (attempt === 4) throw e;
              const again = (await drawnLinks(w.page)).filter((d) => keyOf(d) === link.key)[
                link.nth
              ];
              if (!again) throw e;
              target = again;
            }
          }
          const what = `"${link.d.words}" on ${screen.name}`;
          await expect
            .poll(() => w.page.evaluate(() => location.hash), {
              timeout: 10_000,
              message: `${what} went nowhere`,
            })
            .not.toBe(before);
          await settled(w.page);
          const hashNow = await w.page.evaluate(() => location.hash);
          const opened = shown(hashNow);
          const said = `${what} (opened ${hashNow})`;
          expect(opened.file, said).toBe(link.files[0]);
          const file = link.files[0] as string;
          // The place the Markdown names travels in the address; daily.test.ts checks it is shown.
          if (link.at !== undefined) expect(opened.at, `${said}: the place named`).toBe(link.at);
          // A daily note opens as its day, with Today's heading and day arrows; never the Note
          // screen titled by its file name.
          const daily = file.startsWith("Daily/");
          expect(opened.asDay, `${said}: a daily note opens as its day`).toBe(daily);
          // A row names a day by its day, never by its file name (kind B of the sweep: Search
          // titled a daily note "2026-03-05", in the folder "Daily").
          if (daily && !link.d.inEditor)
            expect(link.d.words, `${said}: names the day, not its file`).not.toContain(
              file.slice(6, 16),
            );
          if (daily)
            await expect
              .poll(() => w.page.locator(".day-title .note-title").count(), { timeout: 10_000 })
              .toBe(1);
          // The note's own words, so the screen shows the note the Markdown names.
          await expect
            .poll(() => editorText(w.page), { timeout: 10_000, message: said })
            .toBe(SEED[file]);
          clicked.push(
            `${screen.name}: ${link.d.inEditor ? "body" : "row"} "${link.d.title}" -> ${file}`,
          );
        }
        expect(w.problems.filter((p) => !/status of 40[49]/.test(p))).toEqual([]);
      } finally {
        await w.page.close();
      }
    }, 240_000);
});
