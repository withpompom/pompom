// The Graph's printout without a browser (docs/graph-print-plan.md, section 7): names measured and
// wrapped, every name placed with none on another, numbers for names with no room, the sheet
// limits, the list with its directed links, and the page inert whatever the titles say.
import { describe, expect, it } from "vitest";
import type { PModel, PNote } from "./collect.ts";
import { advance, lineMm, NAME_PT, widthMm, wrapName } from "./measure.ts";
import {
  HEAD_H,
  type Item,
  MAX_SHEETS,
  neighbours,
  place,
  SHEET_H,
  SHEET_W,
  sheetOrigin,
} from "./place.ts";
import {
  byName,
  esc,
  listSheetsFor,
  printPage,
  WEBKIT_PRINT,
  WEBKIT_PRINT_CLASS,
  wrappedLines,
} from "./render.ts";

const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function item(key: number, x: number, y: number, title = `Note ${key}`): Item {
  const lines = wrapName(title);
  return {
    key,
    x,
    y,
    dot: 0.9,
    w: Math.max(...lines.map((l) => widthMm(l, NAME_PT))),
    h: lines.length * lineMm(NAME_PT),
    numW: widthMm(String(key + 1), 6),
    numH: lineMm(6),
  };
}

const overlap = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function checkPlacing(items: Item[]) {
  const r = place(items);
  if (!r.ok) throw new Error(`refused: ${r.sheets} sheets`);
  const { layout } = r;
  const boxes = layout.placed.flatMap((p) => (p.box ? [p.box] : []));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++)
      expect(overlap(boxes[i] as never, boxes[j] as never), `boxes ${i} and ${j} overlap`).toBe(
        false,
      );
  for (const p of layout.placed) {
    if (!p.box) continue;
    // Wholly inside its own sheet's drawing area.
    const o = sheetOrigin(p.sheet, layout.cols);
    expect(p.box.x).toBeGreaterThanOrEqual(o.x - 1e-9);
    expect(p.box.y).toBeGreaterThanOrEqual(o.y - 1e-9);
    expect(p.box.x + p.box.w).toBeLessThanOrEqual(o.x + SHEET_W + 1e-9);
    expect(p.box.y + p.box.h).toBeLessThanOrEqual(o.y + SHEET_H - HEAD_H + 1e-9);
    // Covers no dot.
    for (const [k, q] of layout.placed.entries()) {
      const r2 = (items[k] as Item).dot;
      const nx = Math.max(p.box.x, Math.min(q.px, p.box.x + p.box.w));
      const ny = Math.max(p.box.y, Math.min(q.py, p.box.y + p.box.h));
      if (q === p && !p.leader) continue;
      expect((nx - q.px) ** 2 + (ny - q.py) ** 2 >= r2 * r2 - 1e-9).toBe(true);
    }
  }
  expect(layout.homeless).toBe(0);
  return layout;
}

describe("names measured without a browser", () => {
  it("measures Plex's letters from its own widths, and anything it lacks as one em", () => {
    expect(advance("i".codePointAt(0) as number, "regular")).toBeLessThan(
      advance("W".codePointAt(0) as number, "regular"),
    );
    expect(advance("中".codePointAt(0) as number, "regular")).toBe(1000);
    expect(advance("😀".codePointAt(0) as number, "regular")).toBe(1000);
    expect(advance("б".codePointAt(0) as number, "regular")).toBe(1000);
    expect(widthMm("Robot arm", 7, "semibold")).toBeGreaterThan(widthMm("Robot arm", 7));
  });

  it("wraps long names to two lines of 28 characters, 14 Chinese, then ends in …", () => {
    expect(wrapName("Short")).toEqual(["Short"]);
    const long = wrapName(
      "The quick brown fox jumps over the lazy dog and keeps on running far away",
    );
    expect(long).toHaveLength(2);
    for (const l of long) expect([...l].length).toBeLessThanOrEqual(28);
    expect(long[1]?.endsWith("…")).toBe(true);
    const zh = wrapName("世界模型与机器人学习的综述以及它们在真实世界中的应用和局限性分析");
    expect(zh).toHaveLength(2);
    for (const l of zh) expect([...l].length).toBeLessThanOrEqual(14);
    expect(wrapName("   ")).toEqual(["Untitled"]);
  });
});

describe("placing names", () => {
  it("places the same view the same way every time", () => {
    const rnd = seeded(3);
    const items = Array.from({ length: 200 }, (_, k) => item(k, rnd() * 60, rnd() * 40));
    expect(JSON.stringify(place(items))).toBe(JSON.stringify(place(items.map((i) => ({ ...i })))));
  });

  it("never puts a name on another or on a dot, keeps each on its own sheet, and moves no dot", () => {
    const rnd = seeded(9);
    const items = Array.from({ length: 400 }, (_, k) =>
      item(k, rnd() * 80, rnd() * 60, k % 7 === 0 ? `机器人学习笔记 ${k}` : `Note number ${k}`),
    );
    const layout = checkPlacing(items);
    // Dots keep the map's shape: the same scale both ways, from one corner.
    const a = layout.placed[0] as { px: number; py: number };
    const b = layout.placed[1] as { px: number; py: number };
    const i0 = items[0] as Item;
    const i1 = items[1] as Item;
    expect(b.px - a.px).toBeCloseTo((i1.x - i0.x) * layout.scale, 6);
    expect(b.py - a.py).toBeCloseTo((i1.y - i0.y) * layout.scale, 6);
  });

  it("a dense hub of 300 notes leaves no more than one name in twenty as a number, or reaches the limit", () => {
    const rnd = seeded(5);
    const items = [item(0, 0, 0, "Hub")];
    for (let k = 1; k <= 300; k++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * 6;
      items.push(item(k, Math.cos(a) * d, Math.sin(a) * d));
    }
    const layout = checkPlacing(items);
    expect(layout.numbers <= items.length / 20 || layout.cols * layout.rows >= MAX_SHEETS - 4).toBe(
      true,
    );
  });

  it("refuses a view that would need more than 24 sheets, with how many", () => {
    const rnd = seeded(11);
    // Tight topics far apart, as a large map's are: the scale their names need spreads the map wide.
    const items = Array.from({ length: 2900 }, (_, k) => {
      const c = k % 30;
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * 8;
      return item(k, (c % 6) * 60 + Math.cos(a) * d, Math.floor(c / 6) * 60 + Math.sin(a) * d);
    });
    const r = place(items);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.sheets).toBeGreaterThan(MAX_SHEETS);
  });

  it("leaves off a topic's name with no room rather than refuse the view", () => {
    const items = [item(0, 0, 0), item(1, 3, 2)];
    for (let k = 0; k < 40; k++)
      items.push({
        ...item(k, 1, 1, `A topic with a long name number ${k}`),
        dot: 0,
        centre: "only",
      });
    const r = place(items);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.layout.homeless).toBe(0);
      expect(r.layout.topicsLeftOff).toBeGreaterThan(0);
    }
  });

  it("fills one sheet for a small view, in the middle of it", () => {
    const layout = checkPlacing([item(0, 0, 0), item(1, 10, 5), item(2, 4, 9)]);
    expect(layout.cols * layout.rows).toBe(1);
    const xs = layout.placed.map((p) => p.px);
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    expect(Math.abs(mid - SHEET_W / 2)).toBeLessThan(1);
  });
});

const markSize = () => ({ w: widthMm("continues on B12 →", 6), h: lineMm(6) });

/** A map wide enough for several numbered sheets. */
function wide(n: number, seed = 21): Item[] {
  const rnd = seeded(seed);
  return Array.from({ length: n }, (_, k) => item(k, rnd() * 160, rnd() * 50));
}

describe("numbered sheets", () => {
  it("lines from several dots to one far note, leaving close together, share one reference", () => {
    const items = wide(900, 21);
    const r0 = place(items);
    if (!r0.ok) throw new Error("refused");
    // The note furthest right, and the twelve furthest left: every line crosses A1's right edge.
    const byX = [...r0.layout.placed.keys()].sort(
      (p, q) => (r0.layout.placed[p]?.px ?? 0) - (r0.layout.placed[q]?.px ?? 0),
    );
    const far = byX[byX.length - 1] as number;
    const lefts = byX.slice(0, 12);
    const edges = {
      markSize,
      lines: lefts.map((i) => [i, far] as [number, number]),
      refSize: () => ({ w: widthMm("→ 900, B12", 6), h: lineMm(6) }),
    };
    const r = place(items, edges);
    if (!r.ok) throw new Error("refused");
    const toFar = r.layout.refs.filter((x) => x.to === far && x.sheet === 0);
    expect(toFar.length).toBeGreaterThan(0);
    // Twelve lines, one edge each to cross: fewer references than lines, none left off.
    expect(r.layout.refsLeftOff).toBe(0);
    expect(r.layout.refs.filter((x) => x.to === far).length).toBeLessThan(lefts.length);
  });

  it("names every neighbour at the edge it lies on, covering no dot and no name", () => {
    const items = wide(900);
    const r = place(items, { markSize, lines: [], refSize: markSize });
    if (!r.ok) throw new Error("refused");
    const { layout } = r;
    expect(layout.cols * layout.rows).toBeGreaterThan(1);
    for (let s = 0; s < layout.cols * layout.rows; s++) {
      const want = neighbours(s, layout.cols, layout.rows).map(([side, to]) => `${side}:${to}`);
      const have = layout.marks.filter((m) => m.sheet === s).map((m) => `${m.side}:${m.to}`);
      expect(have.sort()).toEqual(want.sort());
    }
    for (const m of layout.marks) {
      const o = sheetOrigin(m.sheet, layout.cols);
      const area = { x: o.x, y: o.y, w: SHEET_W, h: SHEET_H - HEAD_H };
      expect(m.box.x >= area.x && m.box.x + m.box.w <= area.x + area.w).toBe(true);
      expect(m.box.y >= area.y && m.box.y + m.box.h <= area.y + area.h).toBe(true);
      // Against its own edge.
      const gap =
        m.side === "left"
          ? m.box.x - area.x
          : m.side === "right"
            ? area.x + area.w - m.box.x - m.box.w
            : m.side === "top"
              ? m.box.y - area.y
              : area.y + area.h - m.box.y - m.box.h;
      expect(gap).toBeLessThan(6);
      for (const p of layout.placed) {
        if (p.box) expect(overlap(m.box, p.box)).toBe(false);
        const nx = Math.max(m.box.x, Math.min(p.px, m.box.x + m.box.w));
        const ny = Math.max(m.box.y, Math.min(p.py, m.box.y + m.box.h));
        expect((nx - p.px) ** 2 + (ny - p.py) ** 2 >= 0.9 ** 2 - 1e-9).toBe(true);
      }
    }
  });

  it("a hub's references never drive the sheets far past what its names need", () => {
    const items = wide(900, 21);
    const plain = place(items);
    if (!plain.ok) throw new Error("refused");
    const rnd = seeded(6);
    const lines: [number, number][] = Array.from({ length: 500 }, () => [
      0,
      1 + Math.floor(rnd() * 899),
    ]);
    const r = place(items, {
      markSize,
      lines,
      refSize: () => ({ w: widthMm("→ 900, B12", 6), h: lineMm(6) }),
    });
    if (!r.ok) throw new Error("refused");
    const sheets = (l: { cols: number; rows: number }) => l.cols * l.rows;
    expect(sheets(r.layout)).toBeLessThan(MAX_SHEETS);
    expect(sheets(r.layout)).toBeLessThanOrEqual(sheets(plain.layout) + 4);
  });

  it("places each line's reference on its own sheet against its edge, on no dot or writing", () => {
    const items = wide(900, 4);
    const rnd = seeded(2);
    // Lines from a crowded strip across the left sheets' right edge, and some long ones.
    const lines: [number, number][] = Array.from({ length: 200 }, () => [
      Math.floor(rnd() * 900),
      Math.floor(rnd() * 900),
    ]);
    const edges = {
      markSize,
      lines,
      refSize: (to: number) => ({ w: widthMm(`→ ${to + 1}, B12`, 6), h: lineMm(6) }),
    };
    const r = place(items, edges);
    if (!r.ok) throw new Error("refused");
    const { layout } = r;
    expect(layout.cols * layout.rows).toBeGreaterThan(1);
    expect(layout.refs.length).toBeGreaterThan(100);
    // Counted, never silently lost.
    expect(layout.refsLeftOff).toBeGreaterThanOrEqual(0);
    expect(layout.marksLeftOff).toBe(0);
    const writing = [
      ...layout.placed.flatMap((p) => (p.box ? [p.box] : [])),
      ...layout.marks.map((m) => m.box),
    ];
    for (const [i, ref] of layout.refs.entries()) {
      const o = sheetOrigin(ref.sheet, layout.cols);
      const area = { x: o.x, y: o.y, w: SHEET_W, h: SHEET_H - HEAD_H };
      const b = ref.box;
      expect(b.x >= area.x - 1e-9 && b.x + b.w <= area.x + area.w + 1e-9).toBe(true);
      expect(b.y >= area.y - 1e-9 && b.y + b.h <= area.y + area.h + 1e-9).toBe(true);
      // Where the line meets its sheet's edge.
      const onEdge =
        ref.side === "left"
          ? ref.x - area.x
          : ref.side === "right"
            ? area.x + area.w - ref.x
            : ref.side === "top"
              ? ref.y - area.y
              : area.y + area.h - ref.y;
      expect(Math.abs(onEdge)).toBeLessThan(1e-6);
      // The far end really is off this sheet, and its sheet is the one named.
      const far = layout.placed[ref.to] as { px: number; py: number; sheet: number };
      const off =
        far.px < area.x || far.px > area.x + area.w || far.py < area.y || far.py > area.y + area.h;
      expect(off).toBe(true);
      expect(ref.toSheet).toBe(far.sheet);
      for (const w of writing) expect(overlap(b, w)).toBe(false);
      for (const q of layout.refs.slice(i + 1)) {
        expect(overlap(b, q.box)).toBe(false);
        // A later line to the same far note leaving by the same edge within 15 mm of this
        // reference shares it instead of having its own.
        if (q.sheet === ref.sheet && q.side === ref.side && q.to === ref.to) {
          const v = ref.side === "left" || ref.side === "right";
          const mid = v ? b.y + b.h / 2 : b.x + b.w / 2;
          expect(Math.abs((v ? q.y : q.x) - mid)).toBeGreaterThanOrEqual(15);
        }
      }
      for (const p of layout.placed) {
        const nx = Math.max(b.x, Math.min(p.px, b.x + b.w));
        const ny = Math.max(b.y, Math.min(p.py, b.y + b.h));
        expect((nx - p.px) ** 2 + (ny - p.py) ** 2 >= 0.9 ** 2 - 1e-9).toBe(true);
      }
    }
    expect(JSON.stringify(place(items, edges))).toBe(JSON.stringify(r));
  });
});

const pnote = (path: string, o: Partial<PNote> = {}): PNote => ({
  path,
  title: path.replace(/\.md$/, ""),
  folder: "",
  tags: [],
  made: 0,
  x: 0,
  y: 0,
  top: 1,
  topic: 1,
  private: false,
  slot: 0,
  backlinks: 0,
  ...o,
});

function model(notes: PNote[], o: Partial<PModel> = {}): PModel {
  return {
    mode: "notes",
    what: `The whole graph: ${notes.length} notes`,
    notes,
    topics: [],
    links: [],
    topicLinks: [],
    filing: [],
    list: notes.map((n) => ({
      path: n.path,
      title: n.title,
      private: n.private,
      out: [],
      in: [],
      filedFrom: [],
    })),
    outside: new Map(),
    privateInView: 0,
    colourBy: "topic",
    lines: true,
    ...o,
  };
}

describe("the page", () => {
  it("numbers every note alphabetically, Chinese by pinyin, and lists it with its sheet", () => {
    const names = ["Zebra", "茶", "Apple", "机器人", "Banana"];
    const notes = names.map((t, i) => pnote(`${t}.md`, { title: t, x: i * 3, y: i }));
    const p = printPage(model(notes), { list: true, date: "1 November 2026" });
    expect(p.rows.map((r) => notes.find((n) => n.path === r.path)?.title)).toEqual([
      "Apple",
      "Banana",
      "茶",
      "机器人",
      "Zebra",
    ]);
    expect(p.rows.map((r) => r.number)).toEqual([1, 2, 3, 4, 5]);
    expect(p.sheets).toBe(1);
    for (const n of names) expect(p.html).toContain(esc(n));
    expect([...names].sort((a, b) => byName({ title: a, path: a }, { title: b, path: b }))).toEqual(
      ["Apple", "Banana", "茶", "机器人", "Zebra"],
    );
  });

  it("draws the sheets at 0.9375 when the Dock app's window marks the page, so they print whole at their size", () => {
    const p = printPage(model([pnote("A.md")]), { list: true, date: "today" });
    const style = /<style>([\s\S]*?)<\/style>/.exec(p.html)?.[1] ?? "";
    expect(style).toContain(WEBKIT_PRINT);
    expect(WEBKIT_PRINT).toBe(
      "@media print{html.pompom-webkit-print .sheet,html.pompom-webkit-print .list{zoom:0.9375}}",
    );
    // Nothing on the page sets the class itself: only the window does.
    expect(p.html.replace(style, "")).not.toContain(WEBKIT_PRINT_CLASS);
  });

  it("lists links with their direction, and a link out of the view as not in it", () => {
    const notes = [pnote("A.md", { x: 0 }), pnote("B.md", { x: 5 })];
    const m = model(notes, {
      links: [["A.md", "B.md"]],
      outside: new Map([["Far.md", "Far away"]]),
    });
    m.list = [
      { path: "A.md", title: "A", private: false, out: ["B.md", "Far.md"], in: [], filedFrom: [] },
      { path: "B.md", title: "B", private: false, out: [], in: ["A.md"], filedFrom: [] },
    ];
    const p = printPage(m, { list: true, date: "today" });
    expect(p.html).toContain("links to B (2); Far away (not in this view)");
    expect(p.html).toContain("linked from A (1)");
  });

  it("prints a short key to the names printed as numbers on the overview, list or not, on no sheet of its own", () => {
    // A dense hub over several sheets: some names have no room and print as numbers.
    const rnd = seeded(5);
    const notes = [pnote("Hub.md", { title: "Hub", backlinks: 30 })];
    for (let k = 1; k <= 300; k++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * (k < 100 ? 4 : 20);
      notes.push(
        pnote(`n${k}.md`, {
          title: `Note number ${k}`,
          x: Math.cos(a) * d,
          y: Math.sin(a) * d * 0.4,
        }),
      );
    }
    for (const list of [false, true]) {
      const p = printPage(model(notes), { list, date: "today" });
      expect(p.overview).toBe(true);
      expect(p.numbers).toBeGreaterThan(0);
      expect(p.keySheets).toBe(0);
      const overview = p.html.slice(
        p.html.indexOf('<section class="sheet overview">'),
        p.html.indexOf("Sheet A1"),
      );
      const key = overview.match(/<p class="key">(.*?)<\/p>/s)?.[1] ?? "";
      // Every number on the map, with its whole name, in the overview's key; nothing else.
      const entries = [...key.matchAll(/<span><b>(\d+)<\/b> ([^<]*)<\/span>/g)];
      expect(entries.length).toBe(p.numbers);
      for (const [, n, title] of entries) {
        const row = p.rows.find((r) => r.number === Number(n));
        expect(title).toBe(esc(notes.find((x) => x.path === row?.path)?.title ?? ""));
      }
      // Each entry is kept whole on its line.
      expect(p.html).toContain(".key span{margin-right:3mm;white-space:nowrap}");
      // A few lines, never a whole sheet: the overview's drawing gives way to it.
      const svgH = Number(overview.match(/<svg class="map"[^>]*height="([\d.]+)mm"/)?.[1]);
      expect(svgH).toBeLessThan(SHEET_H - HEAD_H);
      expect(svgH).toBeGreaterThanOrEqual(((SHEET_H - HEAD_H) * 2) / 3);
      if (!list) expect(p.html).not.toContain("Names and links ·");
    }
  });

  it("keeps the key a few lines when names are long: each shortened to fit a line, never past a third of the overview", () => {
    const rnd = seeded(5);
    const long = "Note number";
    const notes = [pnote("Hub.md", { title: "Hub", backlinks: 30 })];
    for (let k = 1; k <= 300; k++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * (k < 100 ? 4 : 20);
      notes.push(
        pnote(`n${k}.md`, {
          title: `${long} ${k}`,
          x: Math.cos(a) * d,
          y: Math.sin(a) * d * 0.4,
        }),
      );
    }
    // The key's names are the list's titles, here longer than the key holds.
    const m = model(notes);
    m.list = m.list.map((r) => ({
      ...r,
      title: `${r.title}, a very long title about soft grippers, world models and robots`,
    }));
    const p = printPage(m, { list: false, date: "today" });
    expect(p.numbers).toBeGreaterThan(0);
    const overview = p.html.slice(
      p.html.indexOf('<section class="sheet overview">'),
      p.html.indexOf("Sheet A1"),
    );
    const entries = [...overview.matchAll(/<span><b>\d+<\/b> ([^<]*)<\/span>/g)].map(
      (m) => m[1] ?? "",
    );
    expect(entries.length).toBe(p.numbers);
    for (const e of entries) {
      expect([...e].length).toBeLessThanOrEqual(48);
      expect(e.endsWith("…")).toBe(true);
    }
    const svgH = Number(overview.match(/<svg class="map"[^>]*height="([\d.]+)mm"/)?.[1]);
    expect(svgH).toBeGreaterThanOrEqual(((SHEET_H - HEAD_H) * 2) / 3);
  });

  it("with the list left off, a one-sheet map with numbers has its key after it, and one without has none", () => {
    const plain = printPage(model([pnote("A.md"), pnote("B.md", { x: 4 })]), {
      list: false,
      date: "today",
    });
    expect(plain.numbers).toBe(0);
    expect(plain.keySheets).toBe(0);
    expect(plain.html).not.toContain('<p class="key">');
    // A small dense cluster: one sheet, a few names as numbers.
    const rnd = seeded(5);
    const items: PNote[] = [pnote("Hub.md", { title: "Hub", backlinks: 30 })];
    for (let k = 1; k <= 60; k++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * (k < 20 ? 0.5 : 5);
      items.push(
        pnote(`n${k}.md`, {
          title: `Note number ${k}`,
          x: Math.cos(a) * d,
          y: Math.sin(a) * d * 0.4,
        }),
      );
    }
    const p = printPage(model(items), { list: false, date: "today" });
    expect(p.sheets).toBe(1);
    expect(p.numbers).toBeGreaterThan(0);
    expect(p.keySheets).toBe(1);
    expect(p.html).toContain("Key to names printed as numbers ·");
    expect([...p.html.matchAll(/<span><b>\d+<\/b> /g)].length).toBe(p.numbers);
    // With the list, the list gives the numbers: no key sheet.
    const listed = printPage(model(items), { list: true, date: "today" });
    expect(listed.keySheets).toBe(0);
    expect(listed.html).not.toContain("Key to names printed as numbers");
  });

  it("refuses a view over 3,000 notes from its count, offering the list alone", () => {
    const notes = Array.from({ length: 3001 }, (_, i) =>
      pnote(`n${i}.md`, { x: i % 60, y: i / 60 }),
    );
    const t = performance.now();
    const p = printPage(model(notes), { list: false, date: "today" });
    expect(p.refused).toMatch(/3,001 notes/);
    expect(p.sheets).toBe(0);
    expect(p.listSheets).toBeGreaterThan(0);
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it("prints an overview first, and a line leaving a sheet gives its note's number and sheet", () => {
    const rnd = seeded(8);
    const notes = Array.from({ length: 900 }, (_, i) =>
      pnote(`n${String(i).padStart(3, "0")}.md`, { x: rnd() * 160, y: rnd() * 50 }),
    );
    // One long link from the far left to the far right.
    const left = notes.reduce((a, b) => (b.x < a.x ? b : a));
    const right = notes.reduce((a, b) => (b.x > a.x ? b : a));
    const m = model(notes, { links: [[left.path, right.path]] });
    const p = printPage(m, { list: false, date: "today" });
    expect(p.sheets).toBeGreaterThan(1);
    expect(p.overview).toBe(true);
    const first = p.html.indexOf('<section class="sheet');
    expect(p.html.slice(first, first + 400)).toContain(`Overview of ${p.sheets} sheets`);
    expect(p.html).toContain("Sheet A1");
    expect(p.html).toContain("continues on A2 →");
    const rightRow = p.rows.find((r) => r.path === right.path);
    const leftRow = p.rows.find((r) => r.path === left.path);
    expect(p.html).toContain(esc(`→ ${rightRow?.number}, ${rightRow?.sheet}`));
    expect(p.html).toContain(esc(`→ ${leftRow?.number}, ${leftRow?.sheet}`));
    expect(p.edgeRefs).toBeGreaterThanOrEqual(2);
    expect(p.edgeRefsLeftOff).toBe(0);
    expect(printPage(m, { list: false, date: "today" }).html).toBe(p.html);
  });

  it("names a topic at the far end of a line between topics, escaped", () => {
    const rnd = seeded(13);
    const topics = Array.from({ length: 300 }, (_, i) => ({
      id: i + 1,
      parent: null,
      kind: "topic" as const,
      colour: 0,
      name: i === 0 ? "A<b>&Topic with a long name indeed" : `Topic ${i}`,
      x: rnd() * 400,
      y: rnd() * 120,
      r: 1,
      notes: 3,
      slot: i % 8,
    }));
    const far = topics.reduce((a, b) => (b.x > a.x ? b : a));
    topics[0] = { ...(topics[0] as (typeof topics)[0]), x: 0, y: 60 };
    const m = model([], {
      mode: "topics",
      topics,
      list: [],
      topicLinks: [{ a: 1, b: far.id, weight: 1 }],
    });
    const p = printPage(m, { list: false, date: "today" });
    expect(p.sheets).toBeGreaterThan(1);
    const name = "A<b>&Topic with a long name indeed";
    expect(p.html).toContain(esc(`→ ${[...name].slice(0, 19).join("")}…`));
    expect(p.html).not.toContain("A<b>&");
  });

  it("one sheet has no overview and names no neighbours", () => {
    const p = printPage(model([pnote("A.md"), pnote("B.md", { x: 4 })]), {
      list: true,
      date: "today",
    });
    expect(p.overview).toBe(false);
    expect(p.html).not.toContain("continues on");
    expect(p.html).not.toContain("Overview");
  });

  it("keeps a Chinese name wrapped without a space whole, and says an empty view has nothing", () => {
    const zh = "世界模型与机器人学习的综述笔记";
    const p = printPage(model([pnote("Z.md", { title: zh }), pnote("B.md", { x: 4 })]), {
      list: false,
      date: "today",
    });
    expect(p.shortened).toBe(0);
    expect(printPage(model([]), { list: true, date: "today" }).refused).toBe(
      "Nothing to print in this view.",
    );
  });

  it("stays inert whatever the titles say", () => {
    const hostile = [
      "</svg><script>alert(1)</script>",
      '<a href="javascript:alert(1)">x</a>',
      '<img src="https://example.com/x.png">',
      "]]><svg onload=alert(1)>",
      "&lt;already escaped&gt;",
    ];
    const notes = hostile.map((t, i) => pnote(`h${i}.md`, { title: t, x: i * 4 }));
    const p = printPage(model(notes, { what: "<b>Topic</b>" }), { list: true, date: "<i>now</i>" });
    const body = p.html;
    expect(body).not.toMatch(/<script/i);
    expect(body).not.toMatch(/<a\s/i);
    expect(body).not.toMatch(/<img/i);
    expect(body).not.toMatch(/<[^>]*\sonload\s*=/i);
    // Nothing loads from outside: no source or address but the typeface inside the page.
    expect(body).not.toMatch(/<[^>]*\s(?:src|href)\s*=/i);
    expect(body).not.toMatch(/url\((?!data:font\/woff2;base64,)/i);
    expect(body).toContain("Content-Security-Policy");
    expect(body).toContain("default-src 'none'");
    expect(body).toContain("&lt;/svg&gt;&lt;script&gt;");
    expect(body).toContain("&amp;lt;already escaped&amp;gt;");
  });
});

describe("after Codex's review of step 2 (11 November 2026)", () => {
  const topic = (id: number, o: Partial<PModel["topics"][number]> = {}) => ({
    id,
    parent: null,
    kind: "topic" as const,
    colour: 0,
    name: `Topic ${id}`,
    x: id * 40,
    y: 10,
    r: 5,
    notes: 4,
    slot: 0,
    ...o,
  });

  it("counts the list's sheets from measured rows: 100 short rows take two columns' height", () => {
    const notes = Array.from({ length: 100 }, (_, i) =>
      pnote(`n${String(i).padStart(3, "0")}.md`, { x: (i % 10) * 6, y: Math.floor(i / 10) * 3 }),
    );
    const p = printPage(model(notes), { list: true, date: "today" });
    // A row is one line and its gap (about 4.6 mm): 100 of them overfill two columns of 175 mm.
    expect(p.listSheets).toBe(2);
    // Chinese measured at one em a character: 60 of them wrap in a column, where 62 characters
    // a line said they would not.
    expect(wrappedLines([["中".repeat(60), "regular"]], 123)).toBe(2);
    expect(wrappedLines([["short words wrap at their spaces", "regular"]], 20)).toBeGreaterThan(1);
    // A row is kept whole in its column; one taller than a column runs on.
    expect(listSheetsFor([170, 170, 170])).toBe(2);
    expect(listSheetsFor([500])).toBe(2);
  });

  it("prints a one-note view, and a single topic, on one sheet", () => {
    const one = printPage(model([pnote("Alone.md", { x: 37, y: -12 })]), {
      list: true,
      date: "today",
    });
    expect(one.refused).toBeUndefined();
    expect(one.sheets).toBe(1);
    const single = printPage(model([], { mode: "topics", topics: [topic(1)], list: [] }), {
      list: false,
      date: "today",
    });
    expect(single.refused).toBeUndefined();
    expect(single.sheets).toBe(1);
  });

  it("draws no line between topics with Lines off, and counts a topics printout's notes", () => {
    const topics = [topic(1), topic(2, { notes: 7 })];
    const links = [{ a: 1, b: 2, weight: 3 }];
    const on = printPage(model([], { mode: "topics", topics, list: [], topicLinks: links }), {
      list: true,
      date: "today",
    });
    const off = printPage(
      model([], { mode: "topics", topics, list: [], topicLinks: links, lines: false }),
      { list: true, date: "today" },
    );
    expect(on.html).toContain('stroke-opacity="0.35"');
    expect(off.html).not.toContain('stroke-opacity="0.35"');
    expect(off.html).not.toContain('stroke-opacity="0.3"');
    // The list still says which topics link.
    expect(off.html).toContain("links to Topic 2");
    expect(off.notes).toBe(11);
  });
});
