// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

import { createHash } from "node:crypto";
// Defects an independent review found in the Graph core, each with the case that showed it.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hidden } from "../graph/owner.ts";
import { followMapRename } from "../graph/service.ts";
import { GraphStore } from "../graph/store.ts";
import { runForClient } from "../privacy/egress.ts";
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
const note = (id: string, title: string, o: { tags?: string[]; links?: string[] } = {}) =>
  `---\nid: ${id}\n${o.tags ? `tags: [${o.tags.join(", ")}]\n` : ""}---\n\n# ${title}\n\n${(o.links ?? []).map((l) => `[[${l}]]`).join(" ")}\n`;
const plain = (title: string, links: string[] = []) =>
  `# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;

async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}

async function outside(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await runForClient(command as never, ctx, command.input.parse(input))).output;
}

const group = (folder: string, prefix: string, n = 6, o: { tags?: string[] } = {}) => {
  const names = Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);
  for (const t of names)
    put(
      `${folder}/${t}.md`,
      o.tags
        ? note(`${prefix}-${t}`, t, {
            tags: o.tags,
            links: names.filter((x) => x !== t),
          })
        : plain(
            t,
            names.filter((x) => x !== t),
          ),
    );
  return names;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-fixes-"));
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
  rmSync(dir, { recursive: true, force: true });
});

/** Names the topic holding a folder's notes and returns it. */
async function nameTopic(folder: string, name: string) {
  const topics = await run("graph topics");
  const t = topics.topics.find((x: any) =>
    x.key_notes.some((n: any) => n.path.startsWith(`${folder}/`)),
  );
  await run("graph topic rename", { topic: t.id, name });
  return t;
}

const preview = async (name: string, input: Record<string, unknown>) =>
  run(name, { ...input, confirm: (await run(name, { ...input, preview: true })).token });
/** A note move that makes the note private: asked first, then accepted with the token it gave. */
/** A move into Private: made at once, nothing asked (23 November 2026). */
async function moveIn(note: string, folder: string) {
  return run("note move", { note, folder });
}
const inPublic = (name: string) => read("pompom.yaml").includes(name);
// Keep helpers used by later tests in this file.
void [existsSync, statSync, outside, preview];

describe("a note moved into Private: the name and its paths stay in the Private file", () => {
  it("an anchor moved into Private/ is followed there, and nothing reaches pompom.yaml", async () => {
    await run("graph map");
    await nameTopic("Cameras", "Film club");
    expect(read("Private/graph.yaml")).toContain("Film club");
    await moveIn("Cameras/Film 1.md", "Private");
    expect(inPublic("Private/")).toBe(false);
    expect(inPublic("Film club")).toBe(false);
    expect(read("Private/graph.yaml")).toContain("Film club");
    expect(read("Private/graph.yaml")).toContain("Private/Film 1.md");
  });

  it("a folder moved into Private does the same", async () => {
    await run("graph map");
    await nameTopic("Coffee", "Coffee crew");
    await preview("folder move", { folder: "Coffee", to: "Private", privacy: "accept" });
    expect(inPublic("Coffee crew")).toBe(false);
    expect(inPublic("Private/")).toBe(false);
    expect(read("Private/graph.yaml")).toContain("Coffee crew");
    expect(read("Private/graph.yaml")).toContain("Private/Coffee/");
  });
});

describe("Private/graph.yaml and a bare graph: in pompom.yaml", () => {
  it("an unreadable Private/graph.yaml is refused, not read as empty and overwritten", async () => {
    await run("graph map");
    const t = await nameTopic("Cameras", "Film club");
    expect(read("Private/graph.yaml")).toContain("Film club");
    const broken = "topics: [\n  - name: {{ nope\n";
    put("Private/graph.yaml", broken);
    await expect(run("graph topic rename", { topic: t.id, name: "Other" })).rejects.toThrow(
      /does not read/,
    );
    expect(read("Private/graph.yaml")).toBe(broken);
    // A note move is never stopped by it, and leaves it as it is.
    await run("note rename", { note: "Cameras/Film 1.md", name: "Film One" });
    expect(read("Private/graph.yaml")).toBe(broken);
  });

  it("other keys in Private/graph.yaml survive a write", async () => {
    await run("graph map");
    const t = await nameTopic("Cameras", "Film club");
    expect(read("Private/graph.yaml")).toContain("Film club");
    put("Private/graph.yaml", `${read("Private/graph.yaml")}note: keep me\n`);
    await run("graph topic rename", { topic: t.id, name: "Film society" });
    const text = read("Private/graph.yaml");
    expect(text).toContain("Film society");
    expect(text).toContain("note: keep me");
  });

  it("a bare graph: in pompom.yaml is left as it is, and the name goes to the Private file", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\ngraph:\n");
    await run("graph map");
    await nameTopic("Cameras", "Film club");
    expect(read("pompom.yaml")).toBe("version: 1\nprivate_tags: [secret]\ngraph:\n");
    expect(read("Private/graph.yaml")).toContain("Film club");
    await run("graph topic rename", {
      topic: (await run("graph topics")).topics.find((x: any) => x.name === "Film club").id,
      name: "",
    });
    expect(read("Private/graph.yaml")).not.toContain("Film club");
  });
});

function places() {
  const store = new GraphStore(join(dir, "cache"));
  try {
    return store.allPlaces();
  } finally {
    store.close();
  }
}

describe("undoing a tidy after a rename", () => {
  it("keeps the renamed note's place", async () => {
    await run("graph map");
    await run("graph map", { tidy: true });
    await run("note rename", { note: "Cameras/Film 3.md", name: "Film Three" });
    await run("graph map", { undoTidy: true });
    const at = places();
    expect(at.has("Cameras/Film Three.md")).toBe(true);
    expect(at.has("Cameras/Film 3.md")).toBe(false);
  });
});

describe("a note renamed outside Pompom keeps its place", () => {
  it("to a name of the same length", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Flim 3.md"));
    await run("graph map");
    expect(places().has("Cameras/Film 3.md")).toBe(false);
    expect(places().get("Cameras/Flim 3.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
      y: before?.y,
    });
  });

  it("without an id: property, to a name of another length", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Third film.md"));
    await run("graph map");
    expect(places().get("Cameras/Third film.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
      y: before?.y,
    });
  });

  it("and the rename command that arrives after the map caught up changes nothing", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Third film.md"));
    await run("graph map");
    const caught = places();
    followMapRename((ctx as Context).index(), {
      from: "Cameras/Film 3.md",
      to: "Cameras/Third film.md",
    });
    const after = places();
    expect(after.get("Cameras/Third film.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
    });
    expect([...after.keys()].sort()).toEqual([...caught.keys()].sort());
    const store = new GraphStore(join(dir, "cache"));
    const top = store.allTopics().filter((t) => t.parent === null);
    store.close();
    expect(top.reduce((n, t) => n + t.notes, 0)).toBe(after.size);
  });
});

describe("the topics holding private notes are not kept past a change to the map", () => {
  it("a private note re-placed in another topic is found there", async () => {
    put("Private/Hub.md", plain("Hub", ["Film 1", "Film 2", "Film 3"]));
    await run("graph map");
    const index = (ctx as Context).index();
    const store = new GraphStore(join(dir, "cache"));
    try {
      const hub = store.placeOf("Private/Hub.md");
      const cafe = store.placeOf("Coffee/Brew 1.md");
      expect(hub && cafe && hub.top !== cafe.top).toBe(true);
      const first = new Hidden(index, store).topics();
      expect(first.has((hub as any).top)).toBe(true);
      expect(first.has((cafe as any).top)).toBe(false);
      // What the map does when it finds a note again somewhere else.
      store.remove("Private/Hub.md");
      store.add("Private/Hub.md", { ...(cafe as any) }, null);
      const again = new Hidden(index, store).topics();
      expect(again.has((cafe as any).top)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("The user's name for a topic is never given to an outside route, private note or not", async () => {
    await run("graph map");
    await nameTopic("Cameras", "Film club");
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Film club");
    put("Private/Hub.md", plain("Hub", ["Film 1", "Film 2", "Film 3"]));
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Film club");
    expect(JSON.stringify(await outside("graph map"))).not.toContain("Film club");
  });
});

describe("outside routes take nothing from private notes, not even time or a write", () => {
  const cacheFiles = () =>
    ["graph.sqlite", "graph.sqlite-wal"]
      .filter((f) => existsSync(join(dir, "cache", f)))
      .map((f) => {
        const p = join(dir, "cache", f);
        return `${f}:${statSync(p).mtimeMs}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
      });

  it("a scoped call does not bring the owner map up to date or write graph.sqlite", async () => {
    await run("graph map");
    await nameTopic("Cameras", "Film club");
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Film club");
    // Notes arrive the map has not seen; an outside call must not be the one to place them.
    put("Fresh.md", plain("Fresh", ["Film 1"]));
    put("Private/Hub.md", plain("Hub", ["Film 1", "Film 2", "Film 3"]));
    const index = await (async () => {
      ctx?.close();
      ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      return ctx.index();
    })();
    index.sync();
    const before = cacheFiles();
    const command = COMMANDS.find((x) => x.name === "graph topics") as any;
    command.scoped({ scope: new Scope(index, (ctx as Context).vault()), now: NOW }, {});
    command.scoped({ scope: new Scope(index, (ctx as Context).vault()), now: NOW }, {});
    expect(cacheFiles()).toEqual(before);
    const store = new GraphStore(join(dir, "cache"));
    const placed = store.placeOf("Fresh.md");
    store.close();
    expect(placed).toBeUndefined();
  });

  it("a name touching a private note stays withheld although no owner command ran since", async () => {
    await run("graph map");
    await nameTopic("Cameras", "Film club");
    put("Private/Hub.md", plain("Hub", ["Film 1", "Film 2", "Film 3"]));
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Film club");
    await run("graph topics");
    expect(JSON.stringify(await outside("graph topics"))).not.toContain("Film club");
  });

  it("a private-only edit neither rebuilds the scoped view nor changes its key", async () => {
    put("Private/Diary.md", plain("Diary", ["Film 1"]));
    await run("graph map");
    const c = ctx as Context;
    const index = c.index();
    const graph = vi.spyOn(Scope.prototype, "graph");
    const call = () => {
      const m = COMMANDS.find((x) => x.name === "graph map") as any;
      return m.scoped({ scope: new Scope(index, c.vault()), now: NOW }, m.input.parse({}));
    };
    call();
    expect(graph).toHaveBeenCalledTimes(1);
    put("Private/Diary.md", plain("Diary", ["Film 1", "Film 2", "Brew 4"]));
    put("Private/Other.md", plain("Other"));
    index.sync();
    call();
    expect(graph).toHaveBeenCalledTimes(1);
    put("Cameras/Film 1.md", plain("Film 1", ["Brew 1"]));
    index.sync();
    call();
    expect(graph).toHaveBeenCalledTimes(2);
    graph.mockRestore();
  });
});
