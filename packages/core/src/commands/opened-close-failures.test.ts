// biome-ignore-all lint/suspicious/noExplicitAny: registry output is read loosely, as in opened-commands.test.ts

// Close all when a close or a forget fails partway (Claude's review r2 of d-close-all): each grant is
// closed on its own, so one that throws leaves the others closed and named; one closed meanwhile by
// another request is not counted as failed; a forget asked for and not done is said.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EarlierSaves } from "../opened/earlier.ts";
import * as grantsModule from "../opened/grants.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

const breaks = vi.hoisted(() => ({
  throwFor: new Set<string>(),
  goneFor: new Set<string>(),
  unreadFor: new Set<string>(),
}));
vi.mock("../opened/grants.ts", async (original) => {
  const real = await original<typeof import("../opened/grants.ts")>();
  return {
    ...real,
    closeGrant: (vaultId: string, id: string) => {
      if (breaks.throwFor.has(id)) throw new Error("The disk said no.");
      // The store read as empty for a moment: nothing found to close, though the grant stays.
      if (breaks.unreadFor.has(id)) return false;
      // Closed by another request just before this one reached it.
      if (breaks.goneFor.has(id)) {
        real.closeGrant(vaultId, id);
        return false;
      }
      return real.closeGrant(vaultId, id);
    },
  };
});

const VAULT_ID = "0123456789abcdef";
let dir: string;
let ctx: Context | undefined;

async function run(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client: "browser",
    cwd: dir,
  });
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`No command ${name}`);
  return (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
}
const format = (o: Record<string, any>) => {
  const c = COMMANDS.find((x) => x.name === "opened close")!;
  return c.format(c.output.parse(o));
};

function file(name: string) {
  const path = join(dir, "outside", name);
  writeFileSync(path, `# ${name}\n`);
  return grantsModule.makeGrant(VAULT_ID, { kind: "file", path, by: "cli" }).grant;
}
const listed = () =>
  grantsModule
    .listGrants(VAULT_ID)
    .map((g) => g.id)
    .sort();

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-close-failures-")));
  vi.stubEnv("POMPOM_GRANTS_DIR", join(dir, "grants"));
  mkdirSync(join(dir, "vault"));
  mkdirSync(join(dir, "outside"));
  writeFileSync(join(dir, "vault", "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  breaks.throwFor.clear();
  breaks.goneFor.clear();
  breaks.unreadFor.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("one close that throws leaves the others closed, and names only it as failed", async () => {
  const [a, b, c] = [file("Alpha.md"), file("Beta.md"), file("Gamma.md")];
  breaks.throwFor.add(b.id);
  const r = await run("opened close", { all: true });
  expect(r.ids.toSorted()).toEqual([a.id, c.id].sort());
  expect(r.count).toBe(2);
  expect(r.failed).toEqual([b.id]);
  expect(listed()).toEqual([b.id]);
  expect(format(r)).toBe("Closed 2. One could not be closed.");
});

test("every close throwing says none could be closed", async () => {
  const [a, b] = [file("Alpha.md"), file("Beta.md")];
  breaks.throwFor.add(a.id).add(b.id);
  const r = await run("opened close", { all: true });
  expect(r).toMatchObject({ closed: false, count: 0, ids: [] });
  expect(r.failed.toSorted()).toEqual([a.id, b.id].sort());
  expect(format(r)).toBe("None could be closed.");
});

test("one closed meanwhile by another request is not counted as failed", async () => {
  const [a, b] = [file("Alpha.md"), file("Beta.md")];
  breaks.goneFor.add(a.id);
  const r = await run("opened close", { all: true });
  expect(r.ids).toEqual([b.id]);
  expect(r.failed).toBeUndefined();
  expect(listed()).toEqual([]);
  expect(format(r)).toBe("Closed.");
});

test("a forget asked for and not done is said, for one and for all; the close stands", async () => {
  const [a, b, c] = [file("Alpha.md"), file("Beta.md"), file("Gamma.md")];
  vi.spyOn(EarlierSaves.prototype, "forget").mockImplementation(() => {
    throw new Error("The cache said no.");
  });
  const one = await run("opened close", { id: a.id, earlier: "forget" });
  expect(one).toMatchObject({ closed: true, ids: [a.id], forgotten: 0, forgetFailed: true });
  expect(format(one)).toBe("Closed. Earlier saves could not all be forgotten.");
  const all = await run("opened close", { all: true, earlier: "forget" });
  expect(all.ids.toSorted()).toEqual([b.id, c.id].sort());
  expect(all.forgetFailed).toBe(true);
  expect(listed()).toEqual([]);
  // Kept, nothing is asked of the store, so nothing fails.
  const d = file("Delta.md");
  expect((await run("opened close", { id: d.id })).forgetFailed).toBeUndefined();
});

test("--only with no id still open closes nothing and says so", async () => {
  file("Alpha.md");
  file("Beta.md");
  const r = await run("opened close", { all: true, only: ["typo"] });
  expect(r).toEqual({ closed: false, count: 0, ids: [], forgotten: 0 });
  expect(format(r)).toBe("Nothing to close.");
  expect(listed()).toHaveLength(2);
});

test("a grant the store could not be read for, still there after, is a failure, not passed over (Codex review)", async () => {
  const [a, b] = [file("Alpha.md"), file("Beta.md")];
  breaks.unreadFor.add(a.id);
  const r = await run("opened close", { all: true });
  expect(r.ids).toEqual([b.id]);
  expect(r.failed).toEqual([a.id]);
  expect(listed()).toEqual([a.id]);
});
