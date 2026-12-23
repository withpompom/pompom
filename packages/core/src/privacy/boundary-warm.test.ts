// Ask's searches warmed in a worker thread (docs/ask-followups-plan.md, section 6): at 100,000
// notes each took 100 to 250 ms on the main thread and held typing in the command bar. Warming
// makes no search on the main thread, the build then takes what was warmed, and what it chooses is
// what an unwarmed build chooses. Searches warmed before the index changed are not taken.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { searchOffThread } from "../search/search-thread.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { type AskPassage, constant, send, type WarmSearches, warmAskSearches } from "./boundary.ts";

// Every search the main thread makes, counted; the worker loads its own copy, not this one.
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../search/search.ts", async (original) => {
  const real = await original<typeof import("../search/search.ts")>();
  return {
    ...real,
    search: (...a: Parameters<typeof real.search>) => {
      calls.n++;
      return real.search(...a);
    },
  };
});

const cloud = { kind: "cloud-model" } as const;
const QUERIES = ["gripper friction", "gripper"];
const PICK = { max: 12, perNote: 3, maxChars: 40_000 };
let dir: string;
let root: string;
let vault: Vault;
const put = (p: string, body: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-warm-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("Arm.md", "# Arm\n\nThe gripper friction was halved in simulation.\n");
  put("Hand.md", "# Hand\n\nA softer gripper pad.\n\n## Friction\n\nGripper friction again.\n");
  put("Private/Diary.md", "# Diary\n\nMy gripper friction worries.\n");
  vault = new Vault(root);
  calls.n = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function indexOf() {
  const index = new SearchIndex(vault, join(dir, "cache"));
  index.sync();
  return index;
}

/** The passages a cloud request's build chooses, and how many main-thread searches it made. */
async function picked(index: SearchIndex, warm?: WarmSearches) {
  let out: AskPassage[] = [];
  const before = calls.n;
  await send({
    audience: cloud,
    vault,
    index,
    request: "check",
    ...(warm ? { warm } : {}),
    build: (reads) => {
      out = reads.askPassages(QUERIES, PICK);
      return { prompt: constant("check.prompt") };
    },
    sink: () => {},
  });
  return { paths: out.map((p) => `${p.path}#${p.pos}`), searches: calls.n - before };
}

describe("Ask's searches warmed off the main thread", () => {
  test("warming searches nothing on the main thread, and the build takes what it warmed", async () => {
    const index = indexOf();
    const plain = await picked(index);
    expect(plain.searches).toBeGreaterThan(0);
    expect(plain.paths.length).toBeGreaterThan(1);
    expect(plain.paths.some((p) => p.startsWith("Private/"))).toBe(false);
    calls.n = 0;
    const warm = await warmAskSearches(index, QUERIES, cloud);
    expect(calls.n).toBe(0);
    const warmed = await picked(index, warm);
    expect(warmed.searches).toBe(0);
    expect(warmed.paths).toEqual(plain.paths);
    index.close();
  });

  test("searches warmed before the index changed are not taken", async () => {
    const index = indexOf();
    const warm = await warmAskSearches(index, QUERIES, cloud);
    put("Later.md", "# Later\n\nGripper friction, written after the warming.\n");
    index.sync();
    const after = await picked(index, warm);
    expect(after.searches).toBeGreaterThan(0);
    expect(after.paths.some((p) => p.startsWith("Later.md"))).toBe(true);
    index.close();
  });

  test("searches the index changed under while they ran are not taken", async () => {
    const index = indexOf();
    const warming = warmAskSearches(index, QUERIES, cloud);
    put("Later.md", "# Later\n\nGripper friction, written while warming.\n");
    index.sync();
    const after = await picked(index, await warming);
    expect(after.searches).toBeGreaterThan(0);
    expect(after.paths.some((p) => p.startsWith("Later.md"))).toBe(true);
    index.close();
  });

  test("the worker's searches match the main thread's, at the index's own change counter", async () => {
    const index = indexOf();
    const options = { limit: 8, publicOnly: true, now: Date.now() };
    const off = await searchOffThread(index, QUERIES, options);
    const { search } =
      await vi.importActual<typeof import("../search/search.ts")>("../search/search.ts");
    expect(off?.revision).toBe(index.changeCounter());
    for (const q of QUERIES) expect(off?.lists.get(q)).toEqual(search(index, q, options));
    index.close();
  });

  test("after a change, the worker reads links by the names as they are now (Codex)", async () => {
    // Links to a private note are counted, for a public reader, where they would reach among
    // public notes: here a public note that takes the private note's name as an alias.
    put("Private/Target.md", "# Target\n\nZebra crossings, private.\n");
    put("Alpha.md", "# Alpha\n\nZebra zebra crossings.\n");
    put("Beta.md", "# Beta\n\nZebra crossings.\n");
    for (const n of ["One", "Two", "Three"]) put(`${n}.md`, `# ${n}\n\nSee [[Target]].\n`);
    const index = indexOf();
    const { search } =
      await vi.importActual<typeof import("../search/search.ts")>("../search/search.ts");
    const options = { limit: 8, publicOnly: true, now: Date.now() };
    const order = (rs: { path: string }[] | undefined) => (rs ?? []).map((r) => r.path);
    // The worker builds its names once.
    expect(order((await searchOffThread(index, ["zebra"], options))?.lists.get("zebra"))).toEqual(
      order(search(index, "zebra", options)),
    );
    put("Beta.md", "---\naliases: [Target]\n---\n# Beta\n\nZebra crossings.\n");
    index.sync();
    const here = order(search(index, "zebra", options));
    expect(here[0]).toBe("Beta.md");
    const off = await searchOffThread(index, ["zebra"], options);
    expect(off?.revision).toBe(index.changeCounter());
    expect(order(off?.lists.get("zebra"))).toEqual(here);
    index.close();
  });

  test("a closed index's worker gives no answer", async () => {
    const index = indexOf();
    const asked = searchOffThread(index, QUERIES, { limit: 8 });
    index.close();
    expect(await asked).toBeUndefined();
  });
});
