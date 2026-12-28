// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// `graph print` for each of its four callers (docs/graph-print-plan.md, sections 1, 5 and 7):
// Pompom's own screen prints the kept map, the user's names always and private notes only when included;
// the terminal without the grant prints its own scoped graph; a granted terminal prints every note
// it may see, laid out afresh, never with the user's names or filing edges.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collect, type Route } from "../graph/print/collect.ts";
import type { PrintRequest } from "../graph/print/print-worker.ts";
import { graphView } from "../graph/print/view.ts";
import type { TopicRec } from "../graph/types.ts";
import type { MapSource } from "../graph/view.ts";
import { runForClient } from "../privacy/egress.ts";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// Something done just before a print worker of this kind starts, once: a change landing while
// the printout is made. And the main thread's map discoveries, counted.
const hooks = vi.hoisted(() => ({
  before: undefined as undefined | { kind: string; run: () => void },
  discovered: 0,
}));
vi.mock("../graph/print/thread.ts", async (orig) => {
  const real = await orig<typeof import("../graph/print/thread.ts")>();
  return {
    ...real,
    inWorker: (req: PrintRequest, signal?: AbortSignal) => {
      const h = hooks.before;
      if (h && h.kind === req.kind) {
        hooks.before = undefined;
        h.run();
      }
      return real.inWorker(req, signal);
    },
  };
});
vi.mock("../graph/compute.ts", async (orig) => {
  const real = await orig<typeof import("../graph/compute.ts")>();
  return {
    ...real,
    discover: (...a: Parameters<typeof real.discover>) => {
      hooks.discovered++;
      return real.discover(...a);
    },
  };
});

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 1, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const note = (
  id: string,
  title: string,
  o: { tags?: string[]; links?: string[]; body?: string } = {},
) =>
  `---\nid: ${id}\n${o.tags ? `tags: [${o.tags.join(", ")}]\n` : ""}---\n\n# ${title}\n\n${(o.links ?? []).map((l) => `[[${l}]]`).join(" ")}\n${o.body ?? ""}`;

const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

/** As Pompom's own screen asks. */
// These tests read the list of names and links, so they ask for it (it is off unless asked).
async function screen(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const c = command(name);
  return c.run(ctx, c.input.parse({ list: true, ...input }));
}

/** As the terminal with the Private grant runs it: the command itself, from the terminal. */
async function granted(input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const c = command("graph print");
  return c.run(ctx, c.input.parse({ list: true, ...input }));
}

/** As the terminal without the grant, or an outside client, gets it. */
async function outside(input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const c = command("graph print");
  return (await runForClient(c as never, ctx, c.input.parse({ list: true, ...input }))).output;
}

async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

const six = (prefix: string) => Array.from({ length: 6 }, (_, i) => `${prefix} ${i + 1}`);
const PRIVATE_TITLES = [
  "Hub secret",
  "Divorce plan",
  "Money",
  "Vault one",
  "Vault two",
  "Vault three",
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-print-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  const film = six("Film");
  for (const [i, t] of film.entries())
    put(
      `Cameras/${t}.md`,
      note(`film${i}`, t, { tags: ["film"], links: film.filter((x) => x !== t) }),
    );
  const brew = six("Brew");
  for (const [i, t] of brew.entries())
    put(
      `Coffee/${t}.md`,
      note(`brew${i}`, t, { tags: ["coffee"], links: brew.filter((x) => x !== t) }),
    );
  const misc = six("Misc");
  for (const [i, t] of misc.entries())
    put(`Misc/${t}.md`, note(`misc${i}`, t, { links: ["Hub secret"] }));
  put("Private/Hub secret.md", note("hubsecret", "Hub secret", { links: misc }));
  put(
    "Private/Divorce plan.md",
    note("divorce", "Divorce plan", { links: ["Film 1", "Film 2", "Film 3", "Brew 1"] }),
  );
  put(
    "Cameras/Money.md",
    note("money", "Money", { tags: ["secret", "film"], links: ["Film 1", "Film 2", "Brew 2"] }),
  );
  // A topic of private notes only.
  const vaultish = ["Vault one", "Vault two", "Vault three"];
  for (const [i, t] of vaultish.entries())
    put(
      `Private/${t}.md`,
      note(`v${i}`, t, { tags: ["vaulted"], links: vaultish.filter((x) => x !== t) }),
    );
  // A passage filed from a daily note: a filing edge, drawn on Pompom's own screen only.
  put("Daily/2026-10-10.md", "# 2026-10-10\n\nA thought about lenses. ^lens1\n");
  put(
    "Cameras/Film 6.md",
    note("film5", "Film 6", {
      tags: ["film"],
      links: film.slice(0, 5),
      body: "\n![[Daily/2026-10-10#^lens1]]\n",
    }),
  );
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const titles = (r: any) => r.html as string;

describe("graph print on Pompom's own screen", () => {
  it("leaves the list of names and links off unless asked (12 November 2026)", async () => {
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    const c = command("graph print");
    const r = (await c.run(ctx, c.input.parse({}))) as any;
    expect(r.list_sheets).toBe(0);
    expect(r.html).not.toContain("Names and links ·");
    const asked = (await c.run(ctx, c.input.parse({ list: true }))) as any;
    expect(asked.list_sheets).toBeGreaterThan(0);
    expect(asked.html).toContain("Names and links ·");
  });
  it("leaves private notes off unless included, and says how many the view holds", async () => {
    const r = await screen("graph print");
    expect(r.refused).toBeUndefined();
    expect(r.sheets).toBe(1);
    expect(r.private_notes).toBe(PRIVATE_TITLES.length);
    for (const t of PRIVATE_TITLES) expect(titles(r)).not.toContain(t);
    expect(
      r.rows.some((x: any) => x.path.startsWith("Private/") || x.path === "Cameras/Money.md"),
    ).toBe(false);
    expect(r.notes).toBe(r.rows.length);
    // A topic of private notes only is gone, name and all.
    expect(titles(r).toUpperCase()).not.toContain("VAULTED");
    // The heading counts only what prints.
    expect(titles(r)).toContain(`The whole graph: ${r.notes} notes`);
  });

  it("prints private notes with their ring when included", async () => {
    const r = await screen("graph print", { includePrivate: true });
    for (const t of PRIVATE_TITLES) expect(titles(r)).toContain(t);
    expect(titles(r)).toContain('class="private"');
    expect(titles(r)).toMatch(/stroke="#16181d" stroke-width="0.3"/);
  });

  it("prints the user's names for topics whatever the private-notes switch (22 November 2026)", async () => {
    const map = await screen("graph map");
    const coffee = map.topics.find((t: any) => t.name === "coffee");
    // A topic holding a private note: its given name prints too, the note itself does not.
    const holding = map.topics.find(
      (t: any) => t.has_private && t.kind === "topic" && t.id !== coffee.id,
    );
    expect(holding).toBeDefined();
    await screen("graph topic rename", { topic: coffee.id, name: "Coffee crew" });
    await screen("graph topic rename", { topic: holding.id, name: "Paper trail" });
    const off = await screen("graph print");
    expect(titles(off)).toContain("COFFEE CREW");
    expect(titles(off)).toContain("PAPER TRAIL");
    for (const t of PRIVATE_TITLES) expect(titles(off)).not.toContain(t);
    const on = await screen("graph print", { includePrivate: true });
    expect(titles(on)).toContain("COFFEE CREW");
    expect(titles(on)).toContain("PAPER TRAIL");
    // Found by its given name too, and headed with it.
    const one = await screen("graph print", { topicName: "Coffee crew" });
    expect(titles(one)).toContain("Topic: Coffee crew");
  });

  it("keeps the font's licence in the file but off the paper (a friend, 22 November 2026)", async () => {
    const r = await screen("graph print");
    expect(r.html).toContain('<details class="licence"><summary>Typeface</summary>');
    expect(r.html).toContain("@media print{.licence{display:none}}");
  });

  it("lists filing edges apart, and lights only what the filter lights", async () => {
    const r = await screen("graph print");
    expect(titles(r)).toContain("filed from 2026-10-10");
    const lit = await screen("graph print", { filter: "#coffee" });
    expect(lit.rows.map((x: any) => x.path).sort()).toEqual(
      six("Brew")
        .map((t) => `Coffee/${t}.md`)
        .sort(),
    );
    expect(titles(lit)).toContain("lit by: #coffee");
  });

  it("prints one topic by its number, by its name, or from --view", async () => {
    const map = await screen("graph map");
    const film = map.topics.find((t: any) => t.name === "film");
    const byId = await screen("graph print", { topic: film.id });
    const byName = await screen("graph print", { topicName: "Film" });
    const byView = await screen("graph print", { view: JSON.stringify({ topic: film.id }) });
    expect(byName.rows).toEqual(byId.rows);
    expect(byView.rows).toEqual(byId.rows);
    expect(titles(byId)).toContain("Topic: film");
    expect(byId.rows.every((x: any) => x.path.startsWith("Cameras/"))).toBe(true);
  });

  it("refuses a past day and Around this note with the button's words", async () => {
    const e = await refusal(screen("graph print", { past: "2026-10-01" }));
    expect(e.message).toBe("Back to today's graph to print it.");
    const a = await refusal(screen("graph print", { around: "Cameras/Film 1.md" }));
    expect(a.message).toBe("Back to today's graph to print it.");
  });

  it("prints the same view byte for byte the same", async () => {
    const one = await screen("graph print");
    const two = await screen("graph print");
    expect(two.html).toBe(one.html);
  });
});

describe("graph print from any other route", () => {
  it("the terminal without the grant prints its own scoped graph: no private note, filing edge or the user name", async () => {
    const map = await screen("graph map");
    const coffee = map.topics.find((t: any) => t.name === "coffee");
    await screen("graph topic rename", { topic: coffee.id, name: "Coffee crew" });
    const r = await outside();
    for (const t of PRIVATE_TITLES) expect(titles(r)).not.toContain(t);
    expect(titles(r)).not.toContain("COFFEE CREW");
    expect(titles(r)).not.toContain("filed from");
    expect(r.private_notes).toBe(0);
    // Refused, in the fixed words the terminal without the grant is told.
    const e = await refusal(outside({ includePrivate: true }));
    expect(e.code ?? e.kind).toBe("refused");
  });

  it("a scoped printout is the same with and without a private note in the vault", async () => {
    const before = await outside();
    put(
      "Private/Another secret.md",
      note("another", "Another secret", { links: ["Film 1", "Brew 1"] }),
    );
    const after = await outside();
    expect(after.html).toBe(before.html);
  });

  it("a granted terminal prints every note it may see, laid out afresh, never the user's names or filing", async () => {
    const map = await screen("graph map");
    const coffee = map.topics.find((t: any) => t.name === "coffee");
    await screen("graph topic rename", { topic: coffee.id, name: "Coffee crew" });
    const off = await granted();
    for (const t of PRIVATE_TITLES) expect(titles(off)).not.toContain(t);
    const on = await granted({ includePrivate: true });
    for (const t of PRIVATE_TITLES) expect(titles(on)).toContain(t);
    for (const r of [off, on]) {
      expect(titles(r)).not.toContain("COFFEE CREW");
      expect(titles(r)).not.toContain("filed from");
    }
  });

  it("the terminal writes the page to a new file with --out, and never over one", async () => {
    const c = command("graph print");
    const deliver = c.deliver as NonNullable<typeof c.deliver>;
    const r = await screen("graph print");
    const file = join(dir, "graph.html");
    const out = deliver({ out: file }, r, dir) as any;
    expect(out.out).toBe(file);
    expect(out.html).toBeUndefined();
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(r.html);
    expect(() => deliver({ out: file }, r, dir)).toThrow(/already/);
    // Without --out, the drawing stays out of what the terminal shows.
    expect((deliver({}, r, dir) as any).html).toBeUndefined();
  });
});

describe("after Codex's review of step 2 (11 November 2026)", () => {
  afterEach(() => {
    hooks.before = undefined;
  });

  /** Brew 1 made private by its tag while the printout is being made. */
  const madePrivateMeanwhile = (kind: string) => {
    hooks.before = {
      kind,
      run: () => {
        put(
          "Coffee/Brew 1.md",
          note("brew0", "Brew 1", { tags: ["coffee", "secret"], links: six("Brew").slice(1) }),
        );
        ctx?.index().syncFile("Coffee/Brew 1.md");
      },
    };
  };

  it("a note made private while the terminal's printout is made never prints", async () => {
    expect(titles(await outside())).toContain("Brew 1");
    madePrivateMeanwhile("page");
    const r = await outside();
    expect(hooks.before).toBeUndefined();
    expect(titles(r)).not.toContain("Brew 1");
    expect(r.rows.some((x: any) => x.path === "Coffee/Brew 1.md")).toBe(false);
  });

  it("a note made private while the screen's printout is made never prints without Private", async () => {
    expect(titles(await screen("graph print"))).toContain("Brew 1");
    madePrivateMeanwhile("page");
    const r = await screen("graph print");
    expect(hooks.before).toBeUndefined();
    expect(titles(r)).not.toContain("Brew 1");
  });

  it("names topics again from public notes even once the last private note is gone", async () => {
    // The kept map names the loose notes' topic after its private hub while there is one.
    await screen("graph map");
    for (const t of PRIVATE_TITLES.filter((x) => x !== "Money"))
      rmSync(join(vault, `Private/${t}.md`));
    rmSync(join(vault, "Cameras/Money.md"));
    await screen("graph map");
    const r = await screen("graph print");
    expect(r.private_notes).toBe(0);
    for (const t of PRIVATE_TITLES) expect(titles(r).toUpperCase()).not.toContain(t.toUpperCase());
  });

  it("a route without the grant draws and lists no filing edge as a link", async () => {
    const r = await outside();
    const film6 = titles(r).match(
      /<li(?:\s[^>]*)?>(?:(?!<\/li>).)*<b>Film 6<\/b>(?:(?!<\/li>).)*<\/li>/s,
    )?.[0];
    expect(film6).toBeDefined();
    expect(film6).not.toContain("2026-10-10");
    const day = titles(r).match(
      /<li(?:\s[^>]*)?>(?:(?!<\/li>).)*<b>2026-10-10<\/b>(?:(?!<\/li>).)*<\/li>/s,
    )?.[0];
    if (day) expect(day).not.toContain("Film 6");
  });

  it("works the scoped map out in the worker alone, never again on the main thread", async () => {
    hooks.discovered = 0;
    await outside();
    expect(hooks.discovered).toBe(0);
    // Not even when a note changes while the worker lays the map out: it is made again.
    hooks.before = {
      kind: "layout",
      run: () => {
        put("Coffee/Brew 2.md", note("brew1", "Brew 2", { tags: ["coffee"], body: "Changed." }));
        ctx?.index().syncFile("Coffee/Brew 2.md");
      },
    };
    const r = await outside();
    expect(hooks.before).toBeUndefined();
    expect(hooks.discovered).toBe(0);
    expect(titles(r)).toContain("Brew 2");
  });

  it("hands nothing over while the index has not caught up with a change to the private tags", async () => {
    await outside();
    hooks.before = {
      kind: "page",
      run: () => put("pompom.yaml", "version: 1\nprivate_tags: [secret, coffee]\n"),
    };
    // As an outside client without the grant reaches it: the command's scoped form, whose own
    // check is all there is between it and the client.
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    const c = command("graph print");
    const scoped = c.scoped as NonNullable<typeof c.scoped>;
    const e = await refusal(
      scoped.call(c, { scope: new Scope(ctx.index(), ctx.vault()), now: NOW }, c.input.parse({})),
    );
    expect(String(e.message)).toMatch(/catching up with a change to the private tags/);
  });

  it("counts a topic's page among the notes that may print, never those left off", () => {
    const N = 3010;
    const paths = Array.from({ length: N }, (_, i) => `n${String(i).padStart(4, "0")}.md`);
    const hidden = new Set(paths.filter((_, i) => i % 602 === 0));
    const t: TopicRec = {
      id: 1,
      parent: null,
      kind: "topic",
      name: "Big",
      nameSource: "words" as TopicRec["nameSource"],
      colour: 0,
      x: 0,
      y: 0,
      r: 10,
      notes: N,
      leaf: true,
      paged: true,
    };
    const src = {
      total: N,
      topics: (parent: number | null) => (parent === null ? [t] : []),
      topic: (id: number) => (id === 1 ? t : undefined),
      notesOf: (_: number, offset: number, limit: number) =>
        paths
          .slice(offset, offset + limit)
          .map((p, i) => ({ path: p, x: i % 60, y: i / 60, bl: 0 })),
      info: (ps: string[]) =>
        new Map(ps.map((p) => [p, { path: p, title: p, folder: "", backlinks: 0 }])),
    } as unknown as MapSource;
    const route: Route = {
      src,
      facts: { notes: new Map() } as unknown as Route["facts"],
      kept: false,
      includePrivate: false,
      isPrivate: (p) => hidden.has(p),
      edges: [],
    };
    const allLeftOff = collect(
      { ...route, isPrivate: (p) => hidden.has(p) || paths.indexOf(p) >= 3000 },
      graphView.parse({ topic: 1, page: 1 }),
    );
    expect(allLeftOff.notes).toEqual([]);
    expect(allLeftOff.pageOf).toBeUndefined();
    const m = collect(route, graphView.parse({ topic: 1 }));
    const firstPageHidden = paths.slice(0, 3000).filter((p) => hidden.has(p)).length;
    expect(m.notes.length).toBe(3000 - firstPageHidden);
    expect(m.pageOf).toEqual({ from: 1, to: 3000 - firstPageHidden, of: N - hidden.size });
  });
});

describe("topics printed as circles, private notes left off (Codex, 22 November 2026)", () => {
  // Two top-level topics on a map too big for every name: "Big" holds 100 public and 900 private
  // notes, "Small" 100 public. Left off, both print as 100 notes, so both circles are one size.
  const topic = (id: number, name: string, notes: number): TopicRec => ({
    id,
    parent: null,
    kind: "topic",
    name,
    nameSource: "words" as TopicRec["nameSource"],
    colour: id,
    x: id * 100,
    y: 0,
    r: 1.2 * Math.sqrt(notes) + 3,
    notes,
    leaf: true,
    paged: false,
  });
  const big = topic(1, "Big", 1000);
  const small = topic(2, "Small", 100);
  const members = (t: TopicRec) =>
    Array.from({ length: t.notes }, (_, i) => `${t.name}/${String(i).padStart(4, "0")}.md`);
  const hidden = new Set(members(big).slice(100));
  const src = {
    total: 3100,
    topics: (parent: number | null) => (parent === null ? [big, small] : []),
    topic: (id: number) => (id === 1 ? big : id === 2 ? small : undefined),
    notesOf: (id: number, offset: number, limit: number) =>
      members(id === 1 ? big : small)
        .slice(offset, offset + limit)
        .map((p, i) => ({ path: p, x: i, y: 0, bl: 0 })),
    info: (ps: string[]) =>
      new Map(ps.map((p) => [p, { path: p, title: p, folder: "", backlinks: 0 }])),
    own: () => undefined,
    hasPrivate: (id: number) => id === 1,
  } as unknown as MapSource;
  const route = (includePrivate: boolean): Route => ({
    src,
    facts: { notes: new Map() } as unknown as Route["facts"],
    kept: false,
    includePrivate,
    isPrivate: (p) => hidden.has(p),
    edges: [],
  });

  it("keeps a topic's scale inside its parent: smaller, never larger, than on screen", () => {
    // Sub-topics fitted inside an opened parent at half scale, as compute's fitInside draws them.
    const parent: TopicRec = { ...topic(9, "Parent", 1100), leaf: false };
    const scaled = (t: TopicRec): TopicRec => ({ ...t, parent: 9, r: t.r / 2 });
    const kids = [scaled(big), scaled(small)];
    const nested = {
      ...src,
      topics: (p: number | null) => (p === null ? [parent] : p === 9 ? kids : []),
      topic: (id: number) => (id === 9 ? parent : kids.find((k) => k.id === id)),
    } as unknown as MapSource;
    const off = collect({ ...route(false), src: nested }, graphView.parse({ topic: 9 }));
    const r = (id: number) => off.topics.find((t) => t.id === id)?.r as number;
    expect(r(1)).toBeCloseTo(r(2), 9);
    expect(r(1)).toBeLessThan(kids[0].r);
    expect(r(2)).toBe(kids[1].r);
  });

  it("sizes each circle by the notes that may print, never by those left off", () => {
    const off = collect(route(false), graphView.parse({}));
    const r = (m: typeof off, id: number) => m.topics.find((t) => t.id === id)?.r;
    expect(off.topics.map((t) => t.notes)).toEqual([100, 100]);
    expect(r(off, 1)).toBe(r(off, 2));
    const on = collect(route(true), graphView.parse({}));
    expect(r(on, 1)).toBe(big.r);
    expect(r(on, 1)).toBeGreaterThan(r(on, 2) as number);
  });
});

describe("graph print says where the names printed as numbers are listed (wording, 13 November 2026)", () => {
  const cmd = COMMANDS.find((c) => c.name === "graph print") as any;
  const base = {
    notes: 683,
    sheets: 12,
    overview: true,
    list_sheets: 0,
    key_sheets: 0,
    private_notes: 0,
    out: "x.html",
  };
  it("several, one, and each place the key can be", () => {
    expect(cmd.format({ ...base, numbers: 8 })).toContain(
      "8 names have no room beside their dots, so they print as numbers; the first sheet lists which is which.",
    );
    expect(cmd.format({ ...base, numbers: 1 })).toContain(
      "1 name has no room beside its dot, so it prints as a number; the first sheet lists it.",
    );
    expect(
      cmd.format({ ...base, sheets: 1, overview: false, key_sheets: 1, numbers: 3 }),
    ).toContain("; the last sheet lists which is which.");
    expect(
      cmd.format({ ...base, sheets: 1, overview: false, list_sheets: 2, numbers: 3 }),
    ).toContain("; the list of names gives which is which.");
  });
});
