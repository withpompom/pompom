// biome-ignore-all lint/suspicious/noExplicitAny: registry output is read loosely, as in opened-commands.test.ts

// The user's Close all acceptance brief, 30 November 2026; independent of the feature author.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EarlierSaves } from "../opened/earlier.ts";
import { grantById, makeGrant } from "../opened/grants.ts";
import { searchFile } from "../opened/search.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// Model macOS's guarded home folders entirely under the temporary directory.
const homeOverride = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return {
    ...os,
    userInfo: () => ({ ...os.userInfo(), homedir: homeOverride.value ?? os.userInfo().homedir }),
  };
});

const VAULT_ID = "0123456789abcdef";
const OTHER_VAULT_ID = "fedcba9876543210";
const NOW = Date.UTC(2026, 10, 30);
let dir: string;
let ctx: Context | undefined;
let previousGrantsDir: string | undefined;

function command(name: string) {
  const found = COMMANDS.find((c) => c.name === name);
  if (!found) throw new Error(`No command ${name}`);
  return found;
}

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "browser",
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    now: NOW,
    client,
    cwd: dir,
  });
  const c = command(name);
  return (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
}

function format(output: Record<string, any>): string {
  const c = command("opened close");
  return c.format(c.output.parse(output));
}

function file(name: string, vaultId = VAULT_ID) {
  const path = join(dir, "outside", name);
  writeFileSync(
    path,
    `# ${name}\n\nThe amber kestrel carries seven silver ribbons across the valley.\n`,
  );
  return makeGrant(vaultId, { kind: "file", path, by: "cli" }).grant;
}

function three() {
  const a = file("Alpha.md");
  const b = file("Beta.md");
  const path = join(dir, "outside", "Guides");
  mkdirSync(path);
  writeFileSync(
    join(path, "Guide.md"),
    "# Guide\n\nThe violet otter follows nine quiet streams.\n",
  );
  const c = makeGrant(VAULT_ID, { kind: "folder", path, by: "panel" }).grant;
  return [
    { grant: a, file: "", path: a.path },
    { grant: b, file: "", path: b.path },
    { grant: c, file: "Guide.md", path: join(path, "Guide.md") },
  ];
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-close-all-acceptance-")));
  previousGrantsDir = process.env.POMPOM_GRANTS_DIR;
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault"));
  mkdirSync(join(dir, "outside"));
  writeFileSync(join(dir, "vault", "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
});

afterEach(() => {
  ctx?.close();
  ctx = undefined;
  homeOverride.value = undefined;
  if (previousGrantsDir === undefined) delete process.env.POMPOM_GRANTS_DIR;
  else process.env.POMPOM_GRANTS_DIR = previousGrantsDir;
  rmSync(dir, { recursive: true, force: true });
});

describe("Close all: registry acceptance", () => {
  it("closes all three listed grants and refuses to read or render each afterwards", async () => {
    const opened = three();
    const ids = opened.map(({ grant }) => grant.id).sort();
    expect((await run("opened list", {})).grants.map((g: { id: string }) => g.id).sort()).toEqual(
      ids,
    );
    for (const { grant, file } of opened) {
      expect((await run("opened read", { id: grant.id, file })).text).toContain("# ");
    }
    const result = await run("opened close", { all: true });
    expect({ ...result, ids: result.ids.toSorted() }).toEqual({
      closed: true,
      count: 3,
      ids,
      forgotten: 0,
    });
    expect(format(result)).toBe("Closed 3.");
    expect((await run("opened list", {})).grants).toEqual([]);
    for (const { grant, file, path } of opened) {
      for (const name of ["opened read", "opened render"]) {
        await expect(run(name, { id: grant.id, file })).rejects.toMatchObject({
          code: "not_found",
        });
      }
      expect(readFileSync(path, "utf8")).toContain("# ");
    }
  });

  it.each(["cli", "browser"] as const)(
    "%s leaves another vault's unlisted grant open",
    async (client) => {
      const visible = file("Visible.md");
      const hidden = file("Other.md", OTHER_VAULT_ID);
      const before = grantById(OTHER_VAULT_ID, hidden.id);
      expect(
        (await run("opened list", {}, client)).grants.map((g: { id: string }) => g.id),
      ).toEqual([visible.id]);
      expect(await run("opened close", { all: true }, client)).toEqual({
        closed: true,
        count: 1,
        ids: [visible.id],
        forgotten: 0,
      });
      expect(grantById(OTHER_VAULT_ID, hidden.id)).toEqual(before);
      expect(readFileSync(hidden.path, "utf8")).toContain("# Other.md");
    },
  );

  it.runIf(process.platform === "darwin")(
    "the CLI leaves a guarded grant hidden from its list open for the browser",
    async () => {
      homeOverride.value = join(dir, "home");
      mkdirSync(join(homeOverride.value, "Documents"), { recursive: true });
      const path = join(homeOverride.value, "Documents", "Hidden.md");
      writeFileSync(path, "# Only opened through Finder\n");
      const hidden = makeGrant(VAULT_ID, { kind: "file", path, by: "finder" }).grant;
      const visible = file("Visible.md");
      expect((await run("opened list", {}, "cli")).grants.map((g: { id: string }) => g.id)).toEqual(
        [visible.id],
      );
      expect(await run("opened close", { all: true }, "cli")).toEqual({
        closed: true,
        count: 1,
        ids: [visible.id],
        forgotten: 0,
      });
      expect(grantById(VAULT_ID, hidden.id)).toEqual(hidden);
      expect(
        (await run("opened list", {}, "browser")).grants.map((g: { id: string }) => g.id),
      ).toEqual([hidden.id]);
      expect((await run("opened read", { id: hidden.id }, "browser")).text).toBe(
        "# Only opened through Finder\n",
      );
      // None visible to this asker is a no-op, even though the browser still has one open.
      expect(await run("opened close", { all: true }, "cli")).toEqual({
        closed: false,
        count: 0,
        ids: [],
        forgotten: 0,
      });
      expect(grantById(VAULT_ID, hidden.id)).toEqual(hidden);
    },
  );

  it.each([{ id: "0123456789ab", all: true }, {}, { all: false }, { earlier: "forget" }])(
    "refuses an ambiguous or missing target at parse time: %j",
    (input) => {
      expect(command("opened close").input.safeParse(input).success).toBe(false);
    },
  );

  it("with only, closes just the ids given that the asker is shown (review r1)", async () => {
    const opened = three();
    const other = file("Other.md", OTHER_VAULT_ID);
    const keep = opened[2]!.grant.id;
    const result = await run("opened close", {
      all: true,
      only: [opened[0]!.grant.id, opened[1]!.grant.id, other.id, "nosuchgrant1"],
    });
    expect(result.ids.toSorted()).toEqual([opened[0]!.grant.id, opened[1]!.grant.id].sort());
    expect((await run("opened list", {})).grants.map((g: { id: string }) => g.id)).toEqual([keep]);
    expect(grantById(OTHER_VAULT_ID, other.id)).toEqual(other);
    expect(command("opened close").input.safeParse({ id: keep, only: [keep] }).success).toBe(false);
  });

  it("a single id the asker is not shown is refused like one that does not exist (review r1)", async () => {
    const other = file("Other.md", OTHER_VAULT_ID);
    await expect(run("opened close", { id: other.id })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(grantById(OTHER_VAULT_ID, other.id)).toEqual(other);
  });

  it("still refuses a single id that does not exist", async () => {
    await expect(run("opened close", { id: "0123456789ab" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("answers Nothing to close when all has no grants", async () => {
    const result = await run("opened close", { all: true });
    expect(result).toEqual({ closed: false, count: 0, ids: [], forgotten: 0 });
    expect(format(result)).toBe("Nothing to close.");
  });

  it.each([{ all: true }, { all: false }])(
    "formats a single close as Closed: %j",
    async ({ all }) => {
      const g = file("Only.md");
      const result = await run("opened close", all ? { all } : { id: g.id, all });
      // Closed by its id, its name for the words kept of it comes too.
      const top = all ? {} : { top: expect.stringMatching(/^[0-9a-f]{32}$/) };
      expect(result).toEqual({ closed: true, count: 1, ids: [g.id], forgotten: 0, ...top });
      expect(format(result)).toBe("Closed.");
    },
  );

  it.each([undefined, "keep"])("keeps every earlier save with earlier=%s", async (earlier) => {
    const opened = three();
    const store = new EarlierSaves(join(dir, "cache"), () => NOW);
    const saved = opened.map(({ path }) => store.keep(path, Buffer.from("Earlier words\n")));
    const result = await run("opened close", { all: true, ...(earlier ? { earlier } : {}) });
    expect(result.forgotten).toBe(0);
    for (const [i, { path }] of opened.entries()) {
      expect(store.list(path)).toEqual([saved[i]]);
      expect(store.bytes(path, saved[i]!.id)?.toString()).toBe("Earlier words\n");
    }
  });

  it("sums forgotten saves across files and folders and leaves unrelated saves", async () => {
    const opened = three();
    const store = new EarlierSaves(join(dir, "cache"), () => NOW);
    for (const [i, { path }] of opened.entries()) {
      for (let n = 0; n <= i; n++) store.keep(path, Buffer.from(`Earlier ${n}\n`));
      expect(store.list(path)).toHaveLength(i + 1);
    }
    const other = file("Unlisted.md", OTHER_VAULT_ID);
    const retained = store.keep(other.path, Buffer.from("Keep this\n"));
    const result = await run("opened close", { all: true, earlier: "forget" });
    expect(result.forgotten).toBe(6);
    expect(result.count).toBe(3);
    expect(format(result)).toBe("Closed 3. 6 earlier saves forgotten.");
    for (const { path } of opened) expect(store.list(path)).toEqual([]);
    expect(store.list(other.path)).toEqual([retained]);
    expect(grantById(OTHER_VAULT_ID, other.id)).toEqual(other);
  });

  it("uses the singular wording for one forgotten save", async () => {
    const g = file("Only.md");
    new EarlierSaves(join(dir, "cache"), () => NOW).keep(g.path, Buffer.from("Earlier\n"));
    expect(format(await run("opened close", { all: true, earlier: "forget" }))).toBe(
      "Closed. 1 earlier save forgotten.",
    );
  });

  it("removes a populated grant search index and its SQLite side files", async () => {
    const opened = three();
    const folder = opened[2]!.grant;
    expect((await run("opened search", { id: folder.id, query: "otter" })).hits).toHaveLength(1);
    const index = searchFile(join(dir, "cache"), folder.id);
    expect(existsSync(index)).toBe(true);
    await run("opened close", { all: true });
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      expect(existsSync(index + suffix), index + suffix).toBe(false);
    }
    await expect(run("opened search", { id: folder.id, query: "otter" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(existsSync(index)).toBe(false);
  });
});
