// `open --today` and `open --new` (docs/dock-steps4-6-plan.md, 5.3; card 9): taken from any caller
// of the control socket, as the Dock menu with no channel and Linux's desktop actions ask; a file
// opened before, by its grant's id, only from Pompom's own Dock menu (in-process, with the copy's
// mark), never from anything on a socket.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { featuresAtStart } from "../features.ts";
import { makeGrant } from "../opened/grants.ts";
import type { Place } from "../opened/show.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT_ID = "0123456789abcdef";
let dir: string;
let ctx: Context | undefined;
/** What the server was asked to show. */
const shows: { place: Place | undefined; o: Record<string, unknown> }[] = [];

async function run(
  name: string,
  input: Record<string, unknown>,
  o: { client?: "cli" | "control"; fromOpen?: boolean; off?: boolean } = {},
): Promise<Record<string, unknown>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client: o.client ?? "control",
    cwd: dir,
    show: async (place, opts = {}) => {
      shows.push({ place, o: opts });
      return { shown: "tab" };
    },
    ...(o.fromOpen ? { fromOpen: true } : {}),
    ...(o.off ? { features: { ...featuresAtStart(), "opened-files": false } } : {}),
  });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-open-landing-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\n`);
  mkdirSync(join(dir, "project"), { recursive: true });
  writeFileSync(join(dir, "project", "README.md"), "# Project\n");
  shows.length = 0;
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("open --today and --new", () => {
  it("are taken from any caller of the control socket and land on Today or a new note", async () => {
    expect(await run("open", { today: true })).toMatchObject({ shown: "tab" });
    expect(await run("open", { new: true })).toMatchObject({ shown: "tab" });
    expect(shows).toEqual([
      { place: undefined, o: { land: "today" } },
      { place: undefined, o: { land: "new" } },
    ]);
  });

  it("are one at a time: never both, never beside files or a grant", async () => {
    const paths = [join(dir, "project", "README.md")];
    await expect(run("open", { today: true, new: true })).rejects.toThrow(/not both/);
    await expect(run("open", { today: true, paths })).rejects.toThrow(/one at a time/);
    await expect(run("open", { new: true, grant: "abcdefghjkmn" })).rejects.toThrow(
      /one at a time/,
    );
    await expect(run("open", { today: true, path: paths[0] }, { client: "cli" })).rejects.toThrow(
      /one at a time/,
    );
    expect(shows).toEqual([]);
  });

  it("show takes them too, but never beside a place", async () => {
    expect(await run("show", { today: true })).toMatchObject({ shown: "tab" });
    expect(shows).toEqual([{ place: undefined, o: { land: "today" } }]);
    await expect(run("show", { new: true, note: "A.md" })).rejects.toThrow(/Name a place/);
  });
});

describe("open by a grant's id (the Dock menu's outside files)", () => {
  it("is refused without the copy's mark, from the socket and the terminal alike", async () => {
    const { grant } = makeGrant(VAULT_ID, {
      kind: "file",
      path: join(dir, "project", "README.md"),
      by: "cli",
    });
    await expect(run("open", { grant: grant.id, from: "finder" })).rejects.toThrow(
      /Dock menu only/,
    );
    await expect(run("open", { grant: grant.id }, { client: "cli" })).rejects.toThrow(
      /for Pompom's Open app only/,
    );
    expect(shows).toEqual([]);
  });

  it("with the mark, shows the grant by its id and its file's name, never its path", async () => {
    const { grant } = makeGrant(VAULT_ID, {
      kind: "file",
      path: join(dir, "project", "README.md"),
      by: "cli",
    });
    const r = await run("open", { grant: grant.id, from: "finder" }, { fromOpen: true });
    expect(r).toMatchObject({ shown: "tab" });
    expect(shows).toEqual([{ place: { grant: grant.id }, o: { name: "README.md" } }]);
    // Gone, or with Any Markdown file switched off: not shown.
    await expect(
      run("open", { grant: "zzzzzzzzzzzz", from: "finder" }, { fromOpen: true }),
    ).rejects.toThrow(/not opened in Pompom any more/);
    await expect(
      run("open", { grant: grant.id, from: "finder" }, { fromOpen: true, off: true }),
    ).rejects.toThrow(/switched off/);
    expect(shows).toHaveLength(1);
  });
});
