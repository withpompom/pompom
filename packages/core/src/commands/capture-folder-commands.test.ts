// `capture folder` (docs/drop-folder-plan.md, section 4): the owner's alone, a path only from the
// terminal, the system's picker for a folder, and the refusals said as the command's own errors.
// Every folder is a temporary one, never a real drop folder.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MARKER } from "../capture/drop-folder.ts";
import { readFeatures } from "../features.ts";
import { type Chooser, PanelLimits } from "../opened/choose.ts";
import { PageLimits } from "../opened/find.ts";
import { NoDialog } from "../platform/types.ts";
import { COMMANDS, commandsOn } from "./all.ts";
import { CAPTURE_FOLDER_COMMANDS } from "./capture-folder-commands.ts";
import { Context } from "./context.ts";
import { allows } from "./registry.ts";

// Linux's rules wherever the tests run, so no Mac's cloud folders are looked at.
vi.mock("../platform/platform.ts", async (original) => {
  const m = await original<typeof import("../platform/platform.ts")>();
  return { ...m, platform: () => m.platformFor(process.platform === "win32" ? "win32" : "linux") };
});

let dir: string;
let ctx: Context | undefined;
const asked: Parameters<Chooser>[0][] = [];
let answer: () => Promise<string | undefined> = async () => undefined;
const chooser: Chooser = async (o) => {
  asked.push(o);
  return answer();
};
const saved = { home: process.env.POMPOM_HOME, grants: process.env.POMPOM_GRANTS_DIR };

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "browser" | "cli" = "browser",
) {
  ctx?.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache"),
    client,
    cwd: dir,
    chooser,
    panelLimits: new PanelLimits(),
    pageLimits: new PageLimits(),
    features: { capture: true, "drop-folder": true } as never,
  });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-capture-folder-")));
  process.env.POMPOM_HOME = join(dir, "machine");
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  mkdirSync(join(dir, "vault"), { recursive: true });
  writeFileSync(join(dir, "vault", "pompom.yaml"), "version: 1\nid: 0123456789abcdef\n");
  asked.length = 0;
  answer = async () => undefined;
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  for (const [k, v] of [
    ["POMPOM_HOME", saved.home],
    ["POMPOM_GRANTS_DIR", saved.grants],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(dir, { recursive: true, force: true });
});

describe("who may run them (drop-folder-plan, section 4)", () => {
  it("are in no shell while the drop folder's switch is off, as it is by default (after 0.1)", () => {
    const names = (on: boolean) =>
      commandsOn({ ...readFeatures({}), "drop-folder": on })
        .map((c) => c.name)
        .filter((n) => n.startsWith("capture folder"));
    expect(readFeatures({})["drop-folder"]).toBe(false);
    expect(names(false)).toEqual([]);
    expect(names(true)).toHaveLength(CAPTURE_FOLDER_COMMANDS.length);
  });

  it("are the owner's alone: Pompom's page and the terminal, never MCP or another program", () => {
    expect(CAPTURE_FOLDER_COMMANDS.map((c) => c.name)).toEqual([
      "capture folder",
      "capture folder places",
      "capture folder use",
      "capture folder set",
      "capture folder choose",
      "capture folder off",
    ]);
    for (const c of CAPTURE_FOLDER_COMMANDS) {
      expect(c.guest).toBeUndefined();
      expect(allows(c, "mcp")).toBe(false);
      expect(allows(c, "guest")).toBe(false);
      expect(c.clients.every((x) => x === "cli" || x === "browser")).toBe(true);
    }
  });

  it("take a path only from the terminal: the page names a folder by a found place or the picker", () => {
    const set = CAPTURE_FOLDER_COMMANDS.find((c) => c.name === "capture folder set");
    expect(set?.clients).toEqual(["cli"]);
    expect(allows(set as never, "browser")).toBe(false);
    for (const c of CAPTURE_FOLDER_COMMANDS)
      if (c.name !== "capture folder set")
        expect(Object.keys((c.input as { shape: object }).shape)).not.toContain("path");
  });
});

describe("choosing (drop-folder-plan, section 1)", () => {
  it("shows the system's folder window, and chooses the empty folder picked there", async () => {
    const inbox = join(dir, "Phone");
    mkdirSync(inbox);
    answer = async () => inbox;
    const r = await run("capture folder choose", {});
    expect(asked).toEqual([
      { message: "Choose an empty folder your phone saves into", kind: "folder", ifFree: true },
    ]);
    expect(r).toMatchObject({ chosen: true, state: "ready", path: inbox });
    expect(existsSync(join(inbox, MARKER))).toBe(true);
    expect(await run("capture folder", {})).toMatchObject({ state: "ready", path: inbox });
  });

  it("where no window can be shown, points to the drop folder's own commands, never pompom open (Codex step 1, finding 10)", async () => {
    answer = async () => {
      throw new NoDialog();
    };
    const error = await run("capture folder choose", {}).catch((e: Error) => e);
    expect(String((error as Error).message)).toContain("pompom capture folder set");
    expect(String((error as Error).message)).not.toContain("pompom open");
  });

  it("chooses nothing when the window is cancelled", async () => {
    expect(await run("capture folder choose", {})).toEqual({ chosen: false, state: "off" });
  });

  it("refuses a folder that holds files, saying why, and keeps no setting", async () => {
    const photos = join(dir, "Photos");
    mkdirSync(photos);
    writeFileSync(join(photos, "IMG_0001.jpg"), "x");
    answer = async () => photos;
    await expect(run("capture folder choose", {})).rejects.toMatchObject({
      code: "refused",
      message: expect.stringMatching(/empty folder/),
    });
    expect(await run("capture folder", {})).toEqual({ state: "off" });
  });

  it("chooses a typed path from the terminal, and stops again with off", async () => {
    const inbox = join(dir, "Typed");
    mkdirSync(inbox);
    expect(await run("capture folder set", { path: inbox }, "cli")).toMatchObject({
      state: "ready",
      path: inbox,
    });
    expect(await run("capture folder off", {}, "cli")).toEqual({ stopped: true });
    expect(await run("capture folder", {}, "cli")).toEqual({ state: "off" });
    expect(existsSync(inbox)).toBe(true);
  });

  it("refuses a place that is not on this computer", async () => {
    await expect(run("capture folder use", { place: "nowhere" })).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
