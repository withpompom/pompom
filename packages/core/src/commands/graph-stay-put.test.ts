// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The Graph's map stays put: the daily step moves only what changed, a note renamed without an id
// keeps its place, a trashed anchor leaves a name its other anchors, and the outside route is kept
// until the index or the privacy settings change.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generateMessyVault } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_TOPICS_MS, dailyTopicRun, dailyTopicRunIfDue } from "../graph/service.ts";
import { GraphStore } from "../graph/store.ts";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 1, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
// No `id:` property: a rename must keep the place by following the move, not by the id.
const plain = (title: string, links: string[] = []) =>
  `# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;

async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}

/** Every note's topic and place in the kept map. */
function places() {
  const store = new GraphStore(join(dir, "cache"));
  try {
    return store.allPlaces();
  } finally {
    store.close();
  }
}
const daily = () => dailyTopicRun((ctx as Context).index());
const keys = (m: Map<string, unknown>) => [...m.keys()].sort();

/** Notes whose topic or spot differ between two looks at the map. */
function differing(a: ReturnType<typeof places>, b: ReturnType<typeof places>) {
  const out: string[] = [];
  for (const [p, x] of a) {
    const y = b.get(p);
    if (y && (x.topic !== y.topic || x.x !== y.x || x.y !== y.y)) out.push(p);
  }
  return out.sort();
}

const group = (folder: string, prefix: string, n = 8) => {
  const names = Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);
  for (const t of names)
    put(
      `${folder}/${t}.md`,
      plain(
        t,
        names.filter((x) => x !== t),
      ),
    );
  return names;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-stay-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  group("Cameras", "Film");
  group("Coffee", "Brew");
  group("Garden", "Soil");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("the daily step keeps the map where it is", () => {
  it("adding one note moves at most that note and its neighbours", async () => {
    await run("graph map");
    expect(daily().moved).toBe(0);
    const before = places();
    put("Fresh.md", plain("Fresh", ["Film 1", "Film 2", "Film 3", "Brew 1"]));
    await run("graph map");
    const joined = places();
    const r = daily();
    const after = places();
    const allowed = new Set([
      "Fresh.md",
      "Cameras/Film 1.md",
      "Cameras/Film 2.md",
      "Cameras/Film 3.md",
      "Coffee/Brew 1.md",
    ]);
    for (const p of differing(before, after)) expect(allowed.has(p)).toBe(true);
    for (const p of differing(joined, after)) expect(allowed.has(p)).toBe(true);
    expect(after.get("Fresh.md")?.topic).toBe(before.get("Cameras/Film 1.md")?.topic);
    expect(r.created).toBe(0);
    expect(keys(after)).toEqual([...keys(before), "Fresh.md"].sort());
  });

  it("moves a note whose links went to another topic, and only that note", async () => {
    put("Drifter.md", plain("Drifter", ["Film 1"]));
    await run("graph map");
    daily();
    const start = places();
    expect(start.get("Drifter.md")?.top).toBe(start.get("Cameras/Film 1.md")?.top);
    put("Drifter.md", plain("Drifter", ["Brew 1", "Brew 2", "Brew 3"]));
    await run("graph map");
    const r = daily();
    const after = places();
    expect(r.moved).toBe(1);
    expect(after.get("Drifter.md")?.top).toBe(after.get("Coffee/Brew 1.md")?.top);
    expect(differing(start, after)).toEqual(["Drifter.md"]);
    const store = new GraphStore(join(dir, "cache"));
    const counts = store
      .allTopics()
      .filter((t) => t.parent === null)
      .reduce((n, t) => n + t.notes, 0);
    store.close();
    expect(counts).toBe(after.size);
  });

  it("makes a new topic only for a cluster of new notes with no home", async () => {
    put("Lone.md", plain("Lone"));
    await run("graph map");
    daily();
    const start = places();
    const topics = (await run("graph map")).topics.length;
    const names = Array.from({ length: 6 }, (_, i) => `Pottery ${i + 1}`);
    for (const t of names)
      put(
        `Pottery/${t}.md`,
        plain(
          t,
          names.filter((x) => x !== t),
        ),
      );
    await run("graph map");
    const r = daily();
    const after = places();
    expect(r.created).toBe(1);
    expect((await run("graph map")).topics.length).toBe(topics + 1);
    const ids = new Set(names.map((n) => after.get(`Pottery/${n}.md`)?.top));
    expect(ids.size).toBe(1);
    expect(differing(start, after)).toEqual([]);
  });

  it("runs by itself about once a day, making the map first if there is none (what the server calls)", async () => {
    const due = (at: number) => dailyTopicRunIfDue((ctx as Context).index(), at);
    await run("search", { query: "x" });
    // No map yet: made at this quiet time, so the Graph's first opening finds it ready.
    expect(due(NOW - DAILY_TOPICS_MS)).toMatchObject({ made: true });
    expect(new GraphStore(join(dir, "cache")).built()).toBe(true);
    const kept = places();
    expect(await run("graph map")).toMatchObject({ topics: expect.any(Array) });
    expect(differing(kept, places())).toEqual([]);
    const names = Array.from({ length: 6 }, (_, i) => `Pottery ${i + 1}`);
    for (const t of names)
      put(
        `Pottery/${t}.md`,
        plain(
          t,
          names.filter((x) => x !== t),
        ),
      );
    await run("index");
    expect(due(NOW)).toMatchObject({ created: 1, made: false });
    // Kept in the map's store: not again within the day, then again.
    expect(due(NOW + 60_000)).toBeNull();
    expect(due(NOW + DAILY_TOPICS_MS)).not.toBeNull();
  });

  it("gives an imported Notion page and its subpages a topic, or the topic they link into (folders as a hint)", async () => {
    await run("graph map");
    daily();
    const start = places();
    const film = start.get("Cameras/Film 1.md")?.top;
    // A page whose subpages link to it only: below LOOSE, but a folder of its own.
    put("Books/Books.md", plain("Books", ["One", "Two", "Three"]));
    for (const t of ["One", "Two", "Three"]) put(`Books/Books/${t}.md`, plain(t));
    // A page whose subpage links into the Film topic.
    put("CN/CN.md", plain("CN", ["Family"]));
    put("CN/CN/Family.md", plain("Family", ["Film 1"]));
    put("CN/CN/Birthdays.md", plain("Birthdays"));
    await run("graph map");
    const r = daily();
    const after = places();
    expect(r.created).toBe(1);
    const books = after.get("Books/Books.md")?.top;
    for (const t of ["One", "Two", "Three"])
      expect(after.get(`Books/Books/${t}.md`)?.top).toBe(books);
    for (const p of ["CN/CN.md", "CN/CN/Family.md", "CN/CN/Birthdays.md"])
      expect(after.get(p)?.top).toBe(film);
    // Nothing that was in a topic moved.
    expect(differing(start, after)).toEqual([]);
  });

  it("a full tidy still finds the topics again", async () => {
    await run("graph map");
    const r = await run("graph map", { tidy: true });
    expect(r.can_undo_tidy).toBe(true);
  });
});

describe("a note without an id keeps its place through a rename or a move", () => {
  it("note rename", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    await run("note rename", { note: "Cameras/Film 3.md", name: "Film Three" });
    await run("graph map");
    const after = places().get("Cameras/Film Three.md");
    expect(after).toMatchObject({ topic: before?.topic, x: before?.x, y: before?.y });
    expect(places().has("Cameras/Film 3.md")).toBe(false);
  });

  it("note move", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    await run("note move", { note: "Cameras/Film 3.md", folder: "Coffee" });
    await run("graph map");
    expect(places().get("Coffee/Film 3.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
      y: before?.y,
    });
  });

  it("folder rename and folder move", async () => {
    await run("graph map");
    const before = places();
    const shown = await run("folder rename", { folder: "Coffee", name: "Beans", preview: true });
    await run("folder rename", { folder: "Coffee", name: "Beans", confirm: shown.token });
    await run("graph map");
    const mid = places();
    for (const [p, at] of before)
      if (p.startsWith("Coffee/"))
        expect(mid.get(p.replace("Coffee/", "Beans/"))).toMatchObject({
          topic: at.topic,
          x: at.x,
          y: at.y,
        });
    const shown2 = await run("folder move", { folder: "Beans", to: "Garden", preview: true });
    await run("folder move", { folder: "Beans", to: "Garden", confirm: shown2.token });
    await run("graph map");
    const end = places();
    for (const [p, at] of before)
      if (p.startsWith("Coffee/"))
        expect(end.get(p.replace("Coffee/", "Garden/Beans/"))).toMatchObject({
          topic: at.topic,
          x: at.x,
          y: at.y,
        });
  });
});

describe("a trashed anchor note", () => {
  const anchored = async () => {
    const topics = await run("graph topics");
    const t = topics.topics.find((x: any) =>
      x.key_notes.some((n: any) => n.path.startsWith("Coffee/")),
    );
    await run("graph topic rename", { topic: t.id, name: "Coffee crew" });
    return t;
  };

  it("leaves the name with its other anchors", async () => {
    const t = await anchored();
    const gone = t.key_notes[0].path;
    expect(read("Private/graph.yaml")).toContain(gone);
    await run("note trash", { note: gone });
    const yaml = read("Private/graph.yaml");
    expect(yaml).toContain("Coffee crew");
    expect(yaml).not.toContain(gone);
    expect(yaml).toContain(t.key_notes[1].path);
    const named = (await run("graph topics")).topics.find((x: any) => x.name === "Coffee crew");
    expect(named?.named_by).toBe("you");
  });

  it("a folder trashed takes every anchor in it, and the name with the last", async () => {
    await anchored();
    await run("folder trash", {
      folder: "Coffee",
      confirm: (await run("folder trash", { folder: "Coffee", preview: true })).token,
    });
    expect(read("Private/graph.yaml")).not.toContain("Coffee crew");
  });
});

describe("the outside route is kept until something changes", () => {
  it("builds once for the same index and settings; a note or a settings change builds again", async () => {
    await run("graph map");
    const c = ctx as Context;
    const index = c.index();
    const graph = vi.spyOn(Scope.prototype, "graph");
    const call = () => {
      const m = COMMANDS.find((x) => x.name === "graph map") as any;
      return m.scoped({ scope: new Scope(index, c.vault()), now: NOW }, m.input.parse({}));
    };
    const first = call();
    expect(graph).toHaveBeenCalledTimes(1);
    expect(call().topics).toEqual(first.topics);
    expect(graph).toHaveBeenCalledTimes(1);
    put("Fresh.md", plain("Fresh", ["Film 1"]));
    index.sync();
    call();
    expect(graph).toHaveBeenCalledTimes(2);
    call();
    expect(graph).toHaveBeenCalledTimes(2);
    put("pompom.yaml", "version: 1\nprivate_tags: [secret, film]\n");
    index.sync();
    call();
    expect(graph).toHaveBeenCalledTimes(3);
  });
});

describe("a messy vault", () => {
  it("graph map, topics and local names run, and every note has a place", {
    timeout: 60000,
  }, async () => {
    vault = join(dir, "messy");
    generateMessyVault({ out: vault, scale: 0.1, seed: 1 });
    const map = await run("graph map");
    const topics = await run("graph topics");
    expect(map.topics.length).toBeGreaterThan(0);
    for (const t of topics.topics) expect(t.name.length).toBeGreaterThan(0);
    const c = ctx as Context;
    const notes = (c.index().db.prepare("select path from notes").all() as { path: string }[]).map(
      (r) => r.path,
    );
    const placed = places();
    expect(notes.length).toBeGreaterThan(50);
    for (const p of notes) expect(placed.has(p)).toBe(true);
    expect(map.notes).toBe(notes.length);
    expect(() => daily()).not.toThrow();
  });
});
