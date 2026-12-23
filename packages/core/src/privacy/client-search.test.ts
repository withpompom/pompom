// Search for outside clients (26 October 2026): only notes the client may receive are found or
// ranked, each paragraph read again from its file, and a note made private before hand-over is
// withheld.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { approveClient, requestClient, setClientPrivate } from "./clients.ts";
import { runForClient } from "./egress.ts";

const VAULT_ID = "s7kv4c1t0k2zzzzz";
let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-client-search-"));
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Workshop.md", "# Workshop\n\nThe gripper friction was halved.\n");
  // Private by folder and by tag, each matching more strongly than the public note.
  put(
    "Private/Gripper friction.md",
    "# Gripper friction\n\nGripper gripper gripper friction, the doctor said.\n",
  );
  put(
    "Gripper friction pain.md",
    "# Gripper friction pain\n\nGripper friction gripper pain. #health\n",
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let made = 0;
function client(privateToo = false) {
  made += 1;
  const { client } = requestClient(VAULT_ID, { name: `Finder ${made}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (privateToo) setClientPrivate(VAULT_ID, client.id, true);
  return new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
}

type Found = { results: { note: string; title: string; from: string; text: string }[] };
const find = async (ctx: Context, query: string, limit = 10) =>
  (await runForClient(noteSearch, ctx, noteSearch.input.parse({ query, limit }))).output as Found;

test("finds public notes only, labelled, and a private note never takes a place", async () => {
  const ctx = client();
  try {
    const all = await find(ctx, "gripper friction");
    expect(all.results.map((r) => r.note)).toEqual(["Workshop.md"]);
    expect(all.results[0]).toMatchObject({
      title: "Workshop",
      from: "yours",
      text: "The gripper friction was halved.",
    });
    // One place, and the private notes that rank higher do not take it.
    ctx.beforeWrite.length = 0;
    expect((await find(ctx, "gripper friction", 1)).results.map((r) => r.note)).toEqual([
      "Workshop.md",
    ]);
    // Words only a private note holds find nothing.
    ctx.beforeWrite.length = 0;
    expect((await find(ctx, "doctor")).results).toEqual([]);
    ctx.beforeWrite.length = 0;
    expect((await find(ctx, "pain")).results).toEqual([]);
  } finally {
    ctx.close();
  }
});

test("a note made private since the index saw it holds the search rather than shape it", async () => {
  put("Strong gripper.md", "# Strong gripper\n\nGripper friction, gripper friction, gripper.\n");
  const ctx = client();
  try {
    expect((await find(ctx, "gripper friction", 1)).results.map((r) => r.note)).toEqual([
      "Strong gripper.md",
    ]);
    // Private on disk, still public in the index until it catches up: nothing is sent until it
    // has, rather than a list the private note shaped.
    put(
      "Strong gripper.md",
      "# Strong gripper\n\nGripper friction, gripper friction, gripper. #health\n",
    );
    ctx.beforeWrite.length = 0;
    const stale = await find(ctx, "gripper friction", 1).catch((e) => e);
    expect(stale).toMatchObject({
      code: "conflict",
      message: "Pompom is still taking in a change. Try again in a moment.",
    });
  } finally {
    ctx.close();
  }
});

test("a client granted Private sees private notes too", async () => {
  const ctx = client(true);
  try {
    const notes = (await find(ctx, "doctor")).results.map((r) => r.note);
    expect(notes).toEqual(["Private/Gripper friction.md"]);
  } finally {
    ctx.close();
  }
});

test("a note made private between reading and hand-over is withheld", async () => {
  const ctx = client();
  const run = noteSearch.run.bind(noteSearch);
  let written: unknown;
  const err = await runForClient(
    {
      ...noteSearch,
      run: async (c, i) => {
        const out = await run(c, i);
        put("Workshop.md", "# Workshop\n\nThe gripper friction was halved. #health\n");
        return out;
      },
    },
    ctx,
    noteSearch.input.parse({ query: "gripper friction" }),
    (out) => {
      written = out;
    },
  ).catch((e) => e);
  ctx.close();
  expect(err.message).toMatch(/changed while this ran/);
  expect(written).toBeUndefined();
});

test("a private note's icon reaches a client only as its title does: never without the grant (emoji-plan section 6)", async () => {
  put("Private/Tooth.md", "---\nicon: 🦷\n---\n# Tooth\n\nThe dentist on Friday.\n");
  put("Dentist list.md", "# Dentist list\n\nThe dentist near the station.\n");
  const ctx = client();
  try {
    for (const query of ["dentist", "tooth", "🦷"]) {
      const found = await find(ctx, query);
      expect(found.results.map((r) => r.note)).not.toContain("Private/Tooth.md");
      expect(JSON.stringify(found)).not.toContain("🦷");
    }
  } finally {
    ctx.close();
  }
});
