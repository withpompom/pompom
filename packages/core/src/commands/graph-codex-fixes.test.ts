// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// Defects Codex found in the Graph core, each with the case that showed it.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphStore } from "../graph/store.ts";
import { approveClient, requestClient, setClientPrivate } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

const VAULT_ID = "g7ph0c0dexf5zzzz";
let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 1, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const plain = (title: string, links: string[] = []) =>
  `# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;
const group = (folder: string, prefix: string, n = 6) => {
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
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const c = command(name);
  return c.run(ctx, c.input.parse(input));
}

async function asGuest(
  id: string,
  name: string,
  input: Record<string, unknown> = {},
): Promise<any> {
  ctx?.close();
  ctx = new Context({
    vault,
    cacheDir: join(dir, "cache"),
    now: NOW,
    client: "guest",
    guest: { id },
  });
  const c = command(name);
  return (await runForClient(c as never, ctx, c.input.parse(input))).output;
}

function guest(o: { private?: boolean } = {}): string {
  const { client } = requestClient(VAULT_ID, { name: `Reader ${Math.random()}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (o.private) setClientPrivate(VAULT_ID, client.id, true);
  return client.id;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-codex-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  group("Cameras", "Film");
  group("Coffee", "Brew");
  group("Garden", "Soil");
  put("Private/Divorce plan.md", plain("Divorce plan", ["Film 1", "Brew 1", "Soil 1"]));
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("an outside client without Private access", () => {
  it("is given the scoped map by every graph command, never the owner's", async () => {
    await run("graph map");
    const id = guest();
    for (const name of ["graph map", "graph topics"]) {
      const out = JSON.stringify(await asGuest(id, name));
      expect(out).not.toContain("Divorce");
      expect(out).not.toContain("Private/");
    }
    const map = await asGuest(id, "graph map");
    expect(map.notes).toBe(18);
    const around = await asGuest(id, "graph around", { note: "Film 1" });
    expect(JSON.stringify(around)).not.toContain("Divorce");
    await expect(asGuest(id, "graph around", { note: "Divorce plan" })).rejects.toThrow(
      /No note called/,
    );
  });

  it("can never tidy the map, undo a tidy or name a topic", async () => {
    await run("graph map");
    await run("graph map", { tidy: true });
    const topic = (await run("graph topics")).topics[0].id;
    for (const id of [guest(), guest({ private: true })]) {
      await expect(asGuest(id, "graph map", { tidy: true })).rejects.toThrow();
      await expect(asGuest(id, "graph map", { undoTidy: true })).rejects.toThrow();
      await expect(
        asGuest(id, "graph topic rename", { topic, name: "Film club" }),
      ).rejects.toThrow();
    }
    expect((await run("graph map")).can_undo_tidy).toBe(true);
    expect(read("pompom.yaml")).not.toContain("Film club");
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

describe("a path that survives while another note moves onto it", () => {
  it("keeps the ids of the note now there, so a later rename keeps its place", async () => {
    // Notes that carry an id: property.
    for (let i = 1; i <= 6; i++) {
      put(
        `Cameras/Film ${i}.md`,
        `---\nid: film-${i}\n---\n\n${plain(`Film ${i}`, ["Film 1", "Film 4", "Film 5"])}`,
      );
      // Equal-sized notes need distinct times even on a filesystem with a coarse clock.
      const time = new Date(NOW + i * 1000);
      utimesSync(join(vault, `Cameras/Film ${i}.md`), time, time);
    }
    await run("graph map");
    await run("graph map", { tidy: true });
    // Outside Pompom: Film 2 moves away, and Film 3 takes its path.
    renameSync(join(vault, "Cameras/Film 2.md"), join(vault, "Cameras/Second film.md"));
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Film 2.md"));
    await run("graph map");
    const at = places().get("Cameras/Film 2.md");
    const index = (ctx as Context).index();
    const rid = (
      index.db.prepare("select id from notes where path = ?").get("Cameras/Film 2.md") as {
        id: number;
      }
    ).id;
    const store = new GraphStore(join(dir, "cache"));
    expect(store.ridOf("Cameras/Film 2.md")).toBe(rid);
    expect(store.paths().get("Cameras/Film 2.md")?.nid).toBe("film-3");
    // The map before the last tidy follows too.
    expect(
      store.db.prepare("select nid, rid from prev_place where path = ?").get("Cameras/Film 2.md"),
    ).toEqual({ nid: "film-3", rid });
    store.close();
    // Then it is renamed again, to a name of another length: found by its row, it keeps its place.
    renameSync(join(vault, "Cameras/Film 2.md"), join(vault, "Cameras/The third film.md"));
    await run("graph map");
    expect(places().get("Cameras/The third film.md")).toMatchObject({
      topic: at?.topic,
      x: at?.x,
      y: at?.y,
    });
  });
});

describe("undoing a tidy", () => {
  it("still works when a note is renamed outside Pompom onto the path of one deleted since the tidy (Codex recheck)", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    await run("graph map", { tidy: true });
    rmSync(join(vault, "Cameras/Film 2.md"));
    await run("graph map");
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Film 2.md"));
    await run("graph map");
    const out = await run("graph map", { undoTidy: true });
    expect(out.undone).toBe(true);
    expect(places().get("Cameras/Film 2.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
      y: before?.y,
    });
  });

  it("serves the earlier map brought up to date with notes renamed, added and removed since", async () => {
    await run("graph map");
    const before = places().get("Cameras/Film 3.md");
    await run("graph map", { tidy: true });
    // Outside Pompom, after the tidy: a rename the map finds by itself, two new notes, one gone.
    renameSync(join(vault, "Cameras/Film 3.md"), join(vault, "Cameras/Flim 3.md"));
    put("Cameras/Film 7.md", plain("Film 7", ["Film 1", "Film 2"]));
    put("Coffee/Brew 7.md", plain("Brew 7", ["Brew 1"]));
    rmSync(join(vault, "Garden/Soil 6.md"));
    await run("graph map");
    const out = await run("graph map", { undoTidy: true });
    expect(out.undone).toBe(true);
    expect(out.notes).toBe(20);
    const at = places();
    expect(at.size).toBe(20);
    expect(at.has("Cameras/Film 3.md")).toBe(false);
    expect(at.has("Garden/Soil 6.md")).toBe(false);
    expect(at.has("Cameras/Film 7.md")).toBe(true);
    expect(at.has("Coffee/Brew 7.md")).toBe(true);
    expect(at.get("Cameras/Flim 3.md")).toMatchObject({
      topic: before?.topic,
      x: before?.x,
      y: before?.y,
    });
  });
});

describe("a topics value Pompom cannot write back as it is", () => {
  const topicOf = async (folder: string) =>
    (await run("graph topics")).topics.find((x: any) =>
      x.key_notes.some((n: any) => n.path.startsWith(`${folder}/`)),
    );

  it("is refused with a plain message and never written over", async () => {
    await run("graph map");
    const t = await topicOf("Cameras");
    for (const [i, text] of [
      "topics: { unfinished: keep this draft }\n",
      "topics:\n  - name: Film club\n    notes: { first: Cameras/Film 1.md }\n",
      "topics:\n  - just a line\n",
    ].entries()) {
      put("Private/graph.yaml", text);
      await expect(run("graph topic rename", { topic: t.id, name: "Other" })).rejects.toThrow(
        /cannot be changed without losing something.*Fix it by hand/,
      );
      // A note move is never stopped by it, and leaves it as it is.
      await run("note rename", { note: `Garden/Soil ${i + 2}.md`, name: `Soil ${i + 2}b` });
      expect(read("Private/graph.yaml")).toBe(text);
    }
  });

  it("in pompom.yaml, from an earlier version, is left there, not moved or taken out", async () => {
    const text = `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\ngraph:\n  topics: { unfinished: keep this draft }\n`;
    put("pompom.yaml", text);
    await run("graph map");
    await run("graph topics");
    expect(read("pompom.yaml")).toBe(text);
    const t = await topicOf("Cameras");
    await expect(run("graph topic rename", { topic: t.id, name: "Other" })).rejects.toThrow(
      /pompom.yaml cannot be moved as they are/,
    );
    expect(read("pompom.yaml")).toBe(text);
  });

  it("keeps the fields of an entry it does not use", async () => {
    await run("graph map");
    const cameras = await topicOf("Cameras");
    await run("graph topic rename", { topic: cameras.id, name: "Film club" });
    put(
      "Private/graph.yaml",
      read("Private/graph.yaml").replace(
        "- name: Film club\n",
        "- name: Film club\n    colour: blue\n",
      ),
    );
    const coffee = await topicOf("Coffee");
    await run("graph topic rename", { topic: coffee.id, name: "Coffee crew" });
    const after = read("Private/graph.yaml");
    expect(after).toContain("Coffee crew");
    expect(after).toMatch(/- name: Film club\n {4}notes:[\s\S]*colour: blue/);
    await run("note rename", { note: "Cameras/Film 1.md", name: "Film One" });
    expect(read("Private/graph.yaml")).toContain("colour: blue");
    expect(read("Private/graph.yaml")).toContain("Cameras/Film One.md");
  });
});
