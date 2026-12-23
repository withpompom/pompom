// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The Graph's map as commands: topics first, a topic's notes with places, a new note joining its
// neighbours without moving anything else, tidy and its undo, the user's names (public and private, and
// following renames), and every outside route working from its own scoped graph.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphStore } from "../graph/store.ts";
import { runForClient } from "../privacy/egress.ts";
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
const note = (id: string, title: string, o: { tags?: string[]; links?: string[] } = {}) =>
  `---\nid: ${id}\n${o.tags ? `tags: [${o.tags.join(", ")}]\n` : ""}---\n\n# ${title}\n\n${(o.links ?? []).map((l) => `[[${l}]]`).join(" ")}\n`;

async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}

/** The command as the terminal without the Private grant, or an outside client, gets it. */
async function outside(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await runForClient(command as never, ctx, command.input.parse(input))).output;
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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  // Two tight topics, each tagged, and a third with no tag whose most linked note is private.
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
  // Private notes that reach into the film topic and across to coffee.
  put(
    "Private/Divorce plan.md",
    note("divorce", "Divorce plan", { links: ["Film 1", "Film 2", "Film 3", "Brew 1"] }),
  );
  put(
    "Cameras/Money.md",
    note("money", "Money", { tags: ["secret", "film"], links: ["Film 1", "Film 2", "Brew 2"] }),
  );
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const byName = (r: any, name: string) => r.topics.find((t: any) => t.name === name);

describe("graph map", () => {
  it("gives the topics first, named from the notes, with places and sizes", async () => {
    const r = await run("graph map");
    expect(r.notes).toBe(21);
    expect(r.topics.length).toBeGreaterThanOrEqual(3);
    const film = byName(r, "film");
    expect(film.named_by).toBe("tag");
    expect(film.notes).toBeGreaterThanOrEqual(6);
    for (const t of r.topics) {
      expect(Number.isFinite(t.x) && Number.isFinite(t.y) && t.r > 0).toBe(true);
      expect(t.opens).toBe("notes");
    }
    expect(r.can_undo_tidy).toBe(false);
  });

  it("opens a topic into its notes with their places and the links among them", async () => {
    const top = await run("graph map");
    const film = byName(top, "film");
    const r = await run("graph map", { topic: film.id });
    expect(r.shown.notes).toHaveLength(film.notes);
    expect(r.shown.pages).toBe(1);
    for (const n of r.shown.notes) {
      expect(Math.hypot(n.x - film.x, n.y - film.y)).toBeLessThanOrEqual(film.r + 1e-6);
      expect(n.title).toBeTruthy();
    }
    expect(r.shown.links.length).toBeGreaterThan(10);
    await expect(run("graph map", { topic: 9999 })).rejects.toThrow(/No topic/);
  });

  it("is the same on a second run and after the cache is deleted", async () => {
    const one = await run("graph map");
    const two = await run("graph map");
    expect(two).toEqual(one);
    ctx?.close();
    rmSync(join(dir, "cache"), { recursive: true, force: true });
    const three = await run("graph map");
    expect(three).toEqual(one);
  });
});

describe("a new note joins its neighbours", () => {
  it("takes the topic most of its neighbours are in and moves nothing else", async () => {
    const top = await run("graph map");
    const film = byName(top, "film");
    const before = (await run("graph map", { topic: film.id })).shown.notes;
    const all = new Map<string, any>();
    for (const t of top.topics)
      for (const n of (await run("graph map", { topic: t.id })).shown.notes) all.set(n.path, n);
    put("Cameras/Film 7.md", note("film6", "Film 7", { links: ["Film 1", "Film 2", "Brew 1"] }));
    const after = await run("graph map");
    expect(byName(after, "film").notes).toBe(film.notes + 1);
    const again = (await run("graph map", { topic: film.id })).shown.notes;
    const added = again.find((n: any) => n.path === "Cameras/Film 7.md");
    expect(added).toBeDefined();
    // Beside its neighbours, not at one of them.
    const f1 = before.find((n: any) => n.path === "Cameras/Film 1.md");
    expect(Math.hypot(added.x - f1.x, added.y - f1.y)).toBeLessThan(film.r);
    // Every other note is exactly where it was.
    for (const n of again) {
      if (n.path === "Cameras/Film 7.md") continue;
      expect({ x: n.x, y: n.y }, n.path).toEqual({ x: all.get(n.path).x, y: all.get(n.path).y });
    }
    for (const t of after.topics) {
      const was = top.topics.find((x: any) => x.id === t.id);
      expect({ x: t.x, y: t.y }).toEqual({ x: was.x, y: was.y });
    }
  });

  it("a note with no links joins the loose notes", async () => {
    await run("graph map");
    put("Inbox/Idea.md", note("idea", "Idea"));
    const r = await run("graph map");
    const loose = r.topics.find((t: any) => t.kind === "group");
    expect(loose).toBeDefined();
    const inside = (await run("graph map", { topic: loose.id })).shown.notes;
    expect(inside.map((n: any) => n.path)).toContain("Inbox/Idea.md");
  });

  it("a deleted note leaves a gap that stays until the map is tidied", async () => {
    const top = await run("graph map");
    const film = byName(top, "film");
    const before = (await run("graph map", { topic: film.id })).shown.notes;
    rmSync(join(vault, "Cameras/Film 6.md"));
    const after = await run("graph map");
    expect(byName(after, "film").notes).toBe(film.notes - 1);
    const rest = (await run("graph map", { topic: film.id })).shown.notes;
    for (const n of rest) {
      const was = before.find((b: any) => b.path === n.path);
      expect({ x: n.x, y: n.y }).toEqual({ x: was.x, y: was.y });
    }
  });

  it("a renamed note keeps its place", async () => {
    const top = await run("graph map");
    const film = byName(top, "film");
    const before = (await run("graph map", { topic: film.id })).shown.notes.find(
      (n: any) => n.path === "Cameras/Film 3.md",
    );
    await run("note rename", { note: "Cameras/Film 3.md", name: "Film Three" });
    const after = (await run("graph map", { topic: film.id })).shown.notes.find(
      (n: any) => n.path === "Cameras/Film Three.md",
    );
    expect({ x: after.x, y: after.y }).toEqual({ x: before.x, y: before.y });
  });
});

describe("tidy", () => {
  it("lays the map out afresh, keeps the old one, and can go back to it", async () => {
    const first = await run("graph map");
    put("Cameras/Film 7.md", note("film6", "Film 7", { links: ["Film 1", "Film 2"] }));
    put("Cameras/Film 8.md", note("film7", "Film 8", { links: ["Film 7", "Film 3"] }));
    const grown = await run("graph map");
    const t = await run("graph map", { tidy: true });
    expect(t.tidied.moved).toBe(0);
    expect(t.can_undo_tidy).toBe(true);
    for (const old of grown.topics) {
      const again = t.topics.find((x: any) => x.id === old.id);
      expect(again, old.name).toBeDefined();
      expect(again.name).toBe(old.name);
      expect(again.colour).toBe(old.colour);
      expect({ x: again.x, y: again.y }).toEqual({ x: old.x, y: old.y });
    }
    const back = await run("graph map", { undoTidy: true });
    expect(back.undone).toBe(true);
    expect(back.notes).toBe(grown.notes);
    expect(back.topics).toEqual(grown.topics);
    expect(first.notes).toBe(grown.notes - 2);
    await expect(run("graph map", { undoTidy: true })).rejects.toThrow(/no earlier graph/);
    await expect(run("graph map", { tidy: true, undoTidy: true })).rejects.toThrow(/not both/);
  });
});

describe("graph around", () => {
  it("lists a note's neighbours with the places they have on the map", async () => {
    await run("graph map");
    const r = await run("graph around", { note: "Film 1" });
    expect(r.note.topic).not.toBeNull();
    expect(r.notes.length).toBeGreaterThanOrEqual(5);
    for (const n of r.notes) expect([n.depth, typeof n.x]).toEqual([1, "number"]);
    expect(r.notes.find((n: any) => n.title === "Divorce plan")?.private).toBe(true);
    expect(r.more).toBe(0);
  });

  it("never makes the map itself: before the Graph's first opening, neighbours by links alone", async () => {
    const r = await run("graph around", { note: "Film 1" });
    expect(r.notes.length).toBeGreaterThanOrEqual(5);
    for (const n of r.notes) expect([n.depth, n.x, n.topic]).toEqual([1, null, null]);
    const store = new GraphStore(join(dir, "cache"));
    expect(store.built()).toBe(false);
    store.close();
  });

  it("holds at most 60 notes and says how many more", async () => {
    put("Hub.md", note("hub", "Hub", { links: [] }));
    for (let i = 0; i < 75; i++)
      put(`Spokes/S${i}.md`, note(`s${i}`, `Spoke ${i}`, { links: ["Hub"] }));
    const r = await run("graph around", { note: "Hub" });
    expect(r.notes).toHaveLength(60);
    expect(r.more).toBe(15);
    const two = await run("graph around", { note: "Spokes/S3.md", depth: 2 });
    expect(two.notes.length).toBeLessThanOrEqual(60);
    expect(two.notes.some((n: any) => n.depth === 2)).toBe(true);
  });
});

describe("The user's names for topics", () => {
  const clean = async () => byName(await run("graph map"), "coffee");

  it("are kept in Private/graph.yaml only, anchored to up to five notes, and win over the local name", async () => {
    const t = await clean();
    const r = await run("graph topic rename", { topic: t.id, name: "Coffee crew" });
    expect(r.file).toBe("Private/graph.yaml");
    expect(r.anchors).toHaveLength(5);
    expect(read("Private/graph.yaml")).toMatch(/^topics:\n {2}- name: Coffee crew/);
    expect(read("pompom.yaml")).not.toContain("Coffee crew");
    expect(read("pompom.yaml")).not.toContain("graph:");
    const topics = await run("graph topics");
    const named = topics.topics.find((x: any) => x.id === t.id);
    expect([named.name, named.named_by]).toEqual(["Coffee crew", "you"]);
    // Outside routes name topics from public notes only, never with the user's names.
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Coffee crew");
    expect(JSON.stringify(await outside("graph map"))).not.toContain("Coffee crew");
  });

  it("follow their notes through a rename, and a tidy keeps them", async () => {
    const t = await clean();
    await run("graph topic rename", { topic: t.id, name: "Coffee crew" });
    const anchors = (await run("graph topics")).topics.find((x: any) => x.id === t.id).key_notes;
    const first = anchors[0].path;
    await run("note rename", { note: first, name: "Renamed brew" });
    expect(read("Private/graph.yaml")).toContain("Renamed brew.md");
    expect(read("Private/graph.yaml")).not.toContain(first);
    const after = await run("graph map", { tidy: true });
    expect(after.topics.find((x: any) => x.id === t.id).name).toBe("Coffee crew");
    // A folder renamed carries them too.
    const shown = await run("folder rename", { folder: "Coffee", name: "Beans", preview: true });
    await run("folder rename", { folder: "Coffee", name: "Beans", confirm: shown.token });
    expect(read("Private/graph.yaml")).toContain("Beans/");
    expect(read("pompom.yaml")).not.toContain("Beans/");
  });

  it("find their topic again by overlap when the anchor notes change", async () => {
    const t = await clean();
    await run("graph topic rename", { topic: t.id, name: "Coffee crew" });
    // Two anchors are deleted; three remain in the topic.
    const topics = await run("graph topics");
    const keys = topics.topics.find((x: any) => x.id === t.id).key_notes.slice(0, 2);
    for (const k of keys) rmSync(join(vault, k.path));
    const again = await run("graph topics");
    expect(again.topics.find((x: any) => x.id === t.id).name).toBe("Coffee crew");
  });

  it("of a topic holding a private note never reach an outside route", async () => {
    const top = await run("graph map");
    const holding = top.topics.find(
      (t: any) => t.has_private && t.kind === "topic" && t.name !== "coffee",
    );
    expect(holding).toBeDefined();
    const r = await run("graph topic rename", { topic: holding.id, name: "Divorce" });
    expect(r.file).toBe("Private/graph.yaml");
    expect(read("Private/graph.yaml")).toContain("Divorce");
    expect(read("pompom.yaml")).not.toContain("Divorce");
    const shown = (await run("graph topics")).topics.find((t: any) => t.id === holding.id);
    expect(shown.name).toBe("Divorce");
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Divorce");
    expect(JSON.stringify(await outside("graph map"))).not.toContain("Divorce");
  });

  it("an empty name takes the name back, and loose notes and parts of a topic cannot be named", async () => {
    const t = await clean();
    await run("graph topic rename", { topic: t.id, name: "Coffee crew" });
    const r = await run("graph topic rename", { topic: t.id, name: "" });
    expect(r.named_by).not.toBe("you");
    expect(read("Private/graph.yaml")).not.toContain("Coffee crew");
    expect(read("pompom.yaml")).not.toContain("graph:");
    await expect(run("graph topic rename", { topic: 9999, name: "x" })).rejects.toThrow(/No topic/);
    put("Inbox/Idea.md", note("idea", "Idea"));
    const loose = (await run("graph map")).topics.find((x: any) => x.kind === "group");
    await expect(run("graph topic rename", { topic: loose.id, name: "x" })).rejects.toThrow(
      /Loose notes/,
    );
  });

  it("kept in pompom.yaml by an earlier version move to Private/graph.yaml on the next look", async () => {
    const t = await clean();
    const anchors = (await run("graph topics")).topics
      .find((x: any) => x.id === t.id)
      .key_notes.map((n: any) => n.path);
    put(
      "pompom.yaml",
      `version: 1\nprivate_tags: [secret]\ngraph:\n  topics:\n    - name: Coffee crew\n      notes: [${anchors.map((a: string) => JSON.stringify(a)).join(", ")}]\n`,
    );
    // Never to an outside route, even before it moves.
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Coffee crew");
    expect(read("pompom.yaml")).toContain("Coffee crew");
    const topics = await run("graph topics");
    expect(topics.notice).toMatch(/Private\/graph.yaml/);
    expect(topics.notice).toMatch(/forget/);
    expect(read("pompom.yaml")).not.toContain("Coffee crew");
    expect(read("pompom.yaml")).not.toContain("graph:");
    expect(read("pompom.yaml")).toMatch(/private_tags: \[ ?secret ?\]/);
    expect(existsSync(join(vault, "Private/graph.yaml"))).toBe(true);
    expect(read("Private/graph.yaml")).toContain("Coffee crew");
    expect(topics.topics.find((x: any) => x.id === t.id).name).toBe("Coffee crew");
    // Once moved, a second look changes nothing.
    expect((await run("graph topics")).notice).toBeUndefined();
  });
});

describe("outside routes work from their own scoped graph", () => {
  it("counts, names and topics leave out every private note", async () => {
    const owner = await run("graph map");
    const out = await outside("graph map");
    expect(owner.notes).toBe(21);
    expect(out.notes).toBe(18);
    const text = JSON.stringify(out);
    for (const word of ["Divorce", "Hub secret", "Money", "secret"])
      expect(text).not.toContain(word);
    expect(out.topics.reduce((s: number, t: any) => s + t.notes, 0)).toBe(18);
    expect(out.topics.every((t: any) => t.has_private === false)).toBe(true);
  });

  it("two topics joined only through a private note show as two with no line between them", async () => {
    const ownerLinks = (await run("graph map")).links;
    expect(ownerLinks.length).toBeGreaterThan(0);
    const out = await outside("graph map");
    const film = byName(out, "film");
    const coffee = byName(out, "coffee");
    expect(film.notes).toBe(6);
    expect(coffee.notes).toBe(6);
    expect(
      out.links.filter((l: any) => [l.a, l.b].includes(film.id) && [l.a, l.b].includes(coffee.id)),
    ).toEqual([]);
    const topics = await outside("graph topics");
    expect(JSON.stringify(topics.topics.map((t: any) => t.key_notes))).not.toMatch(
      /Divorce|Money|Hub/,
    );
  });

  it("a topic is never named from a private note's words", async () => {
    const owner = await run("graph topics");
    expect(owner.topics.some((t: any) => t.name === "Hub secret")).toBe(true);
    const out = await outside("graph topics");
    expect(out.topics.some((t: any) => t.name === "Hub secret")).toBe(false);
    expect(JSON.stringify(out)).not.toContain("Hub secret");
  });

  it("a private note is as missing as one that does not exist; neighbours leave it out", async () => {
    const hidden = await refusal(outside("graph around", { note: "Divorce plan" }));
    const missing = await refusal(outside("graph around", { note: "Nothing at all" }));
    expect(hidden.code).toBe("not_found");
    expect(hidden.message.replace("Divorce plan", "X")).toBe(
      missing.message.replace("Nothing at all", "X"),
    );
    const around = await outside("graph around", { note: "Film 1" });
    expect(JSON.stringify(around)).not.toMatch(/Divorce|Money/);
    expect(around.notes.every((n: any) => n.private === false && n.x === null)).toBe(true);
  });

  it("cannot tidy or rename", async () => {
    await expect(outside("graph map", { tidy: true })).rejects.toThrow();
    await expect(outside("graph topic rename", { topic: 1, name: "x" })).rejects.toThrow(
      /Private notes/,
    );
  });

  it("a guest client may read the map but never write names", () => {
    expect(COMMANDS.find((c) => c.name === "graph map")?.guest).toBe("read");
    expect(COMMANDS.find((c) => c.name === "graph topics")?.guest).toBe("read");
    expect(COMMANDS.find((c) => c.name === "graph around")?.guest).toBe("read");
    expect(COMMANDS.find((c) => c.name === "graph topic rename")?.guest).toBeUndefined();
  });
});

describe("limits at every level", () => {
  it("a great hub with thousands of spokes opens a page at a time, most linked first, and lone notes gather in one group", async () => {
    const spokes = 3100;
    put("Hub.md", note("hub", "Hub", { links: [] }));
    for (let i = 0; i < spokes; i++)
      put(
        `Spokes/S${String(i).padStart(4, "0")}.md`,
        note(`sp${i}`, `Spoke ${i}`, { links: ["Hub"] }),
      );
    // At the top level: in a folder of their own they would make a topic (folders.ts).
    for (let i = 0; i < 40; i++) put(`Lone L${i}.md`, note(`lone${i}`, `Lone ${i}`));
    const top = await run("graph map");
    const big = [...top.topics].sort((a: any, b: any) => b.notes - a.notes)[0];
    expect(big.notes).toBe(spokes + 1);
    expect(big.opens).toBe("pages");
    const one = await run("graph map", { topic: big.id });
    expect(one.shown.notes).toHaveLength(3000);
    expect(one.shown.pages).toBe(2);
    expect(one.shown.notes[0].path).toBe("Hub.md");
    expect(one.shown.links.length).toBeLessThanOrEqual(3000);
    const two = await run("graph map", { topic: big.id, page: 1 });
    expect(two.shown.notes).toHaveLength(101);
    const loose = top.topics.filter((t: any) => t.kind === "group");
    expect(loose).toHaveLength(1);
    expect(loose[0].notes).toBeGreaterThanOrEqual(40);
  }, 180_000);
});

describe("graph map --all, for the screen", () => {
  it("draws a filing edge (a note holding a daily note's passage) apart, and leaves it out of topics", async () => {
    put(
      "Daily/2026-10-10.md",
      "# 10 October\n\nLens cleaning tips for the Leica. ^lens\n\nCalled the bank.\n",
    );
    put(
      "Cameras/Lenses.md",
      note("lenses", "Lenses", { links: ["Film 1"] }).replace(
        "\n\n[[",
        "\n\n![[Daily/2026-10-10#^lens]]\n\n[[",
      ),
    );
    // A note that also links the day plainly keeps an ordinary link to it.
    put("Journal.md", "# Journal\n\n![[Daily/2026-10-10#^lens]] and [[Daily/2026-10-10]]\n");
    const r = await run("graph map", { all: true });
    expect(r.everything.filing).toEqual([["Cameras/Lenses.md", "Daily/2026-10-10.md"]]);
    expect(r.everything.links).not.toContainEqual(["Cameras/Lenses.md", "Daily/2026-10-10.md"]);
    expect(r.everything.links).toContainEqual(["Journal.md", "Daily/2026-10-10.md"]);
    // Topics come from ordinary links only.
    const idx = (ctx as Context).index();
    const { ownerInput } = await import("../graph/source.ts");
    const { input } = ownerInput(idx);
    expect(input.edges).not.toContainEqual(["Cameras/Lenses.md", "Daily/2026-10-10.md"]);
    expect(input.edges).toContainEqual(["Journal.md", "Daily/2026-10-10.md"]);
  });

  it("gives every note with its place, topics, dates and the private ring, and the links", async () => {
    const r = await run("graph map", { all: true });
    expect(r.everything.notes).toHaveLength(21);
    const money = r.everything.notes.find((n: any) => n.path === "Cameras/Money.md");
    expect(money.private).toBe(true);
    expect(money.tags).toEqual(expect.arrayContaining(["secret", "film"]));
    const film1 = r.everything.notes.find((n: any) => n.path === "Cameras/Film 1.md");
    expect(film1.private).toBe(false);
    expect(film1.made).toBeGreaterThan(0);
    expect(r.topics.map((t: any) => t.id)).toContain(film1.top);
    expect(r.everything.links).toContainEqual(["Cameras/Film 1.md", "Cameras/Film 2.md"]);
  });

  it("gives a topic's notes the same facts, for a vault drawn topics first", async () => {
    const top = await run("graph map");
    const film = top.topics.find((t: any) => t.name === "film");
    const r = await run("graph map", { topic: film.id });
    const money = r.shown.notes.find((n: any) => n.path === "Cameras/Money.md");
    expect(money).toMatchObject({ top: film.id, private: true });
    expect(r.shown.notes.every((n: any) => n.top === film.id && n.made > 0)).toBe(true);
  });

  it("gives an outside route only what it may see", async () => {
    const r = await outside("graph map", { all: true });
    const paths = r.everything.notes.map((n: any) => n.path);
    expect(paths).not.toContain("Cameras/Money.md");
    expect(paths.some((p: string) => p.startsWith("Private/"))).toBe(false);
    expect(r.everything.notes.every((n: any) => n.private === false)).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/Divorce|Hub secret|Money/);
  });
});

describe("saved views", () => {
  it("are kept in Private/graph.yaml beside the topic names, and listed, replaced and deleted", async () => {
    await run("graph topic rename", { topic: (await run("graph map")).topics[0].id, name: "Mine" });
    await run("graph view save", {
      name: "Divorce papers",
      text: "#secret since March",
      colour: "age",
    });
    await run("graph view save", { name: "Alone", text: "", way: "alone" });
    let r = await run("graph views");
    expect(r.views).toEqual([
      { name: "Divorce papers", text: "#secret since March", colour: "age" },
      { name: "Alone", text: "", colour: "topic", way: "alone" },
    ]);
    expect(read("Private/graph.yaml")).toMatch(/topics:[\s\S]*Mine[\s\S]*views:/);
    expect(read("pompom.yaml")).not.toMatch(/Divorce|views/);
    await run("graph view save", { name: "Alone", text: "not private", way: "alone" });
    r = await run("graph view delete", { name: "Divorce papers" });
    expect(r.views).toEqual([
      { name: "Alone", text: "not private", colour: "topic", way: "alone" },
    ]);
    // The topic name is still there.
    expect(read("Private/graph.yaml")).toMatch(/Mine/);
    await expect(run("graph view delete", { name: "Nope" })).rejects.toThrow(/No saved view/);
  });

  it("keep entries written by hand as they were, and refuse to change a list they cannot keep", async () => {
    put(
      "Private/graph.yaml",
      "views:\n  - name: Mine\n    text: tea\n    colour: tag\n    note: kept by hand\n",
    );
    await run("graph view save", { name: "Other", text: "coffee" });
    expect(read("Private/graph.yaml")).toContain("note: kept by hand");
    put("Private/graph.yaml", `views:\n  - name: Long\n    text: ${"x".repeat(600)}\n`);
    expect((await refusal(run("graph view save", { name: "New" }))).message).toMatch(
      /Fix it by hand/,
    );
    expect(read("Private/graph.yaml")).toContain("x".repeat(600));
  });

  it("are never shown to an outside route", async () => {
    await run("graph view save", { name: "Divorce papers", text: "#secret" });
    expect((await refusal(outside("graph views"))).code).toBeDefined();
  });
});
