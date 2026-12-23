import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe as anyDescribe, beforeEach, expect, it, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import {
  FoundIds,
  type OnThisMac,
  PageLimits,
  type Spawn,
  SpotlightFinder,
} from "../opened/find.ts";
import type { GuardedFolders } from "../opened/guarded-find.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

/**
 * Open, the Mac's helper, is stood in for here by shell scripts, which Windows cannot run; step 4's
 * parts 2 to 4 give Linux and Windows their own (docs/markdown-reader-step4-plan.md).
 */
const describe = anyDescribe.skipIf(process.platform === "win32");

// On this Mac asks macOS's Spotlight: the command is the Mac's alone, so the tests run as a Mac's.
vi.mock("../platform/platform.ts", async (original) => {
  const m = await original<typeof import("../platform/platform.ts")>();
  return { ...m, platform: () => m.platformFor("darwin") };
});

const home = realpathSync.native(userInfo().homedir);
let dir: string;
let ctx: Context | undefined;
/** What the stand-in Spotlight prints for the next find, and every find it was asked. */
let printed = "";
const asked: string[][] = [];
const spawn: Spawn = (_program, args) => {
  asked.push(args);
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    kill: () => boolean;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.kill = () => true;
  const out = printed;
  setImmediate(() => {
    child.stdout.write(Buffer.from(out));
    setImmediate(() => {
      child.exitCode = 0;
      child.emit("close", 0);
    });
  });
  return child as unknown as ChildProcess;
};
const record = (path: string, changed = "(null)", type = "(null)") =>
  `${path}   kMDItemLastUsedDate = (null)   kMDItemContentModificationDate = ${changed}   kMDItemContentType = ${type}\0`;

function page(): { onThisMac: OnThisMac; pageLimits: PageLimits; pageSession: string } {
  return {
    onThisMac: { finder: new SpotlightFinder({ spawn }), ids: new FoundIds() },
    pageLimits: new PageLimits(),
    pageSession: "s1",
  };
}

async function find(
  words: string,
  o: { client?: "browser" | "cli"; page?: Partial<ReturnType<typeof page>>; off?: boolean } = {},
): Promise<Record<string, any>> {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client: o.client ?? "browser",
    ...(o.off ? { features: { ...featuresAtStart(), "opened-files": false } } : {}),
    ...(o.page ?? page()),
  });
  const command = COMMANDS.find((c) => c.name === "opened find");
  if (!command) throw new Error("no command");
  return (await command.run(ctx, command.input.parse({ words }))) as Record<string, any>;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-find-cmd-")));
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), "version: 1\nid: 0123456789abcdef\n");
  printed = "";
  asked.length = 0;
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("opened find: On this Mac (markdown-reader-plan, Finding and choosing files, 1)", () => {
  it("gives the page ids, names and shortened folders, never a full path, with left-out places absent", async () => {
    printed = [
      record(`${home}/project/docs/Plan.md`, "2026-11-01 10:00:00 +0000"),
      record(`${home}/project`, "2026-10-01 10:00:00 +0000"),
      record(`${home}/写作/计划 plan.md`),
      record(`${home}/.config/plan.md`),
      record(`${home}/Library/Containers/x/plan.md`),
      record(`${home}/code/node_modules/plan/README.md`),
    ].join("");
    const r = await find("plan");
    expect(r.spotlight).toBe("ok");
    expect(r.more).toBe(false);
    expect(r.rows.map((x: Record<string, unknown>) => ({ ...x, id: typeof x.id }))).toEqual([
      { id: "string", name: "Plan.md", folder: false, where: "~/project/docs" },
      { id: "string", name: "project", folder: true, where: "~" },
      { id: "string", name: "计划 plan.md", folder: false, where: "~/写作" },
    ]);
    expect(JSON.stringify(r)).not.toContain(home);
    // Spotlight was asked once, only in the home folder.
    expect(asked).toHaveLength(1);
    expect(asked[0]?.slice(0, 3)).toEqual(["-0", "-onlyin", home]);
  });

  it("binds the rows' ids to the page's session", async () => {
    printed = record(`${home}/project/a.md`);
    const p = page();
    const r = await find("a", { page: p });
    const id = r.rows[0].id as string;
    expect(p.onThisMac.ids.get("s1", id)).toEqual({ path: `${home}/project/a.md`, folder: false });
    expect(p.onThisMac.ids.get("s2", id)).toBeUndefined();
  });

  it("is the page's alone: refused for the terminal, without the server's finder, or switched off", async () => {
    const command = COMMANDS.find((c) => c.name === "opened find");
    expect(command?.clients).toEqual(["browser"]);
    expect(command?.guest).toBeUndefined();
    await expect(find("a", { client: "cli" })).rejects.toThrow(/own page/);
    await expect(find("a", { page: { pageLimits: new PageLimits() } })).rejects.toThrow(/own page/);
    await expect(find("a", { off: true })).rejects.toThrow(/switched off/);
    expect(asked).toHaveLength(0);
  });

  it("refuses an eleventh find in a second", async () => {
    const p = page();
    for (let i = 0; i < 10; i++) await find("a", { page: p });
    await expect(find("a", { page: p })).rejects.toThrow(/Too many/);
  });

  it("says when Spotlight did not answer, never as no match", async () => {
    const p = page();
    p.onThisMac.finder = new SpotlightFinder({
      spawn: () => {
        throw new Error("no mdfind");
      },
    });
    expect(await find("a", { page: p })).toEqual({ rows: [], more: false, spotlight: "off" });
  });
});

describe("opened find and opened allow-folders: the guarded folders Spotlight leaves out", () => {
  /** A stand-in for the server's guarded folders. */
  function guarded(leftOut: string[], asked = false) {
    const calls = { allow: 0 };
    const g = {
      leftOut: async () => ({ leftOut, asked }),
      allow: async () => {
        calls.allow++;
        return { asked: leftOut, settings: false, leftOut: [] };
      },
    } as unknown as GuardedFolders;
    return { g, calls };
  }

  async function allow(
    o: { client?: "browser" | "cli"; page?: Partial<ReturnType<typeof page>> } = {},
  ): Promise<Record<string, any>> {
    ctx?.close();
    ctx = new Context({
      vault: join(dir, "vault"),
      cacheDir: join(dir, "cache"),
      client: o.client ?? "browser",
      ...(o.page ?? page()),
    });
    const command = COMMANDS.find((c) => c.name === "opened allow-folders");
    if (!command) throw new Error("no command");
    return (await command.run(ctx, command.input.parse({}))) as Record<string, any>;
  }

  it("tells the page which are left out, by name, and whether macOS was asked", async () => {
    printed = record(`${home}/project/a.md`);
    const p = page();
    p.onThisMac.guarded = guarded(["Desktop", "Downloads"], true).g;
    const r = await find("a", { page: p });
    expect(r.leftOut).toEqual(["Desktop", "Downloads"]);
    expect(r.asked).toBe(true);
    expect(r.rows).toHaveLength(1);
    // Nothing left out: nothing said.
    p.onThisMac.guarded = guarded([]).g;
    const none = await find("a", { page: p });
    expect(none).not.toHaveProperty("leftOut");
    expect(none).not.toHaveProperty("asked");
  });

  it("a find still answers when the guarded folders' check fails", async () => {
    printed = record(`${home}/project/a.md`);
    const p = page();
    p.onThisMac.guarded = {
      leftOut: async () => {
        throw new Error("broken");
      },
    } as unknown as GuardedFolders;
    const r = await find("a", { page: p });
    expect(r.rows).toHaveLength(1);
    expect(r).not.toHaveProperty("leftOut");
  });

  it("rows never wait on a slow guarded check: it is said with a later answer", async () => {
    printed = record(`${home}/project/a.md`);
    const p = page();
    p.onThisMac.guarded = {
      leftOut: () => new Promise(() => {}),
    } as unknown as GuardedFolders;
    const started = Date.now();
    const r = await find("a", { page: p });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(r.rows).toHaveLength(1);
    expect(r).not.toHaveProperty("leftOut");
  });

  it("the button is the page's alone, and counts as a window against the page's limits", async () => {
    const command = COMMANDS.find((c) => c.name === "opened allow-folders");
    expect(command?.clients).toEqual(["browser"]);
    expect(command?.guest).toBeUndefined();
    const p = page();
    const { g, calls } = guarded(["Documents"]);
    p.onThisMac.guarded = g;
    await expect(allow({ client: "cli", page: p })).rejects.toThrow(/own page/);
    await expect(allow({ page: page() })).rejects.toThrow(/own page/);
    expect(calls.allow).toBe(0);
    expect(await allow({ page: p })).toEqual({
      asked: ["Documents"],
      settings: false,
      leftOut: [],
    });
    // Six windows a minute for the page, as for its panels.
    for (let i = 0; i < 5; i++) await allow({ page: p });
    await expect(allow({ page: p })).rejects.toThrow(/Too many/);
    expect(calls.allow).toBe(6);
  });

  it("holds the page's windows while macOS's question is still open past the press", async () => {
    const p = page();
    let answer: () => void = () => {};
    const waiting = new Promise<void>((r) => (answer = r));
    p.onThisMac.guarded = {
      allow: async () => ({ asked: ["Documents"], settings: false, leftOut: ["Documents"] }),
      waiting,
    } as unknown as GuardedFolders;
    await allow({ page: p });
    // Another window (a panel) is refused while macOS still asks.
    expect(p.pageLimits.takePanel()).toBe(false);
    answer();
    await waiting;
    await new Promise((r) => setTimeout(r, 0));
    expect(p.pageLimits.takePanel()).toBe(true);
  });
});
