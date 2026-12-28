// `capture screen` and `capture key` (docs/capture-step5-plan.md, C.1 and C.2), with macOS's
// screencapture replaced by a stand-in, so no test ever puts a crosshair on the screen.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { captureSubmit } from "../../commands/capture-commands.ts";
import { Context } from "../../commands/context.ts";
import { mayAttach } from "../../commands/registry.ts";
import {
  captureKey,
  captureScreen,
  screenKey,
  screenTool,
} from "../../commands/screen-commands.ts";
import { featuresAtStart } from "../../features.ts";
import { platform } from "../../platform/platform.ts";
import { openQueue } from "../place.ts";
import { screenSettingName } from "./helper.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-screen-commands-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const onMac = platform().system === "darwin";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("a picture of the screen"),
]);

describe.skipIf(!onMac)("pompom capture screen, in the terminal's own process", () => {
  const ID = "scr33ncap7zzzzzy";
  const root = join(work, "vault");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  writeFileSync(join(work, "shot.png"), PNG);
  const tool = join(work, "screencapture");
  const real = screenTool.program;
  /** The stand-in: writes the picture to its last argument, or nothing, and ends with `exit`. */
  const standIn = (write: boolean, exit: number) => {
    writeFileSync(
      tool,
      `#!/bin/sh\necho "$@" > '${join(work, "args")}'\n${write ? `for a; do last=$a; done; cp '${join(work, "shot.png")}' "$last"\n` : ""}exit ${exit}\n`,
    );
    chmodSync(tool, 0o700);
    screenTool.program = tool;
  };
  afterEach(() => {
    screenTool.program = real;
  });
  const run = async (delay?: number) => {
    const input = await captureScreen.prepare?.(delay ? { delay } : {}, {}, work);
    const ctx = new Context({
      vault: root,
      cacheDir: join(work, "cache"),
      client: "cli",
      features: featuresAtStart(),
    });
    try {
      const parsed = captureScreen.input.parse(input);
      return await captureScreen.run(ctx, parsed);
    } finally {
      ctx.close();
    }
  };

  test("a picture taken is staged as from the screen, named for its time", async () => {
    standIn(true, 0);
    const out = await run();
    expect(out).toMatchObject({ received: true });
    expect(readFileSync(join(work, "args"), "utf8")).toMatch(/^-i \/.*screen\.png$/m);
    const { queue } = openQueue(root, ID);
    try {
      const row = queue.db
        .prepare("select route, kind, bytes from captures where id = ?")
        .get((out as { id: string }).id) as { route: string; kind: string; bytes: number };
      expect(row).toMatchObject({ route: "screen", kind: "file" });
    } finally {
      queue.close();
    }
    expect(captureScreen.format(out)).toMatch(/^Captured \(.+\)\. Open Pompom to keep it\.$/);
  });

  test("the delay is waited before the crosshair starts, which is given no -T", async () => {
    standIn(true, 0);
    rmSync(join(work, "args"), { force: true });
    const done = run(2);
    await new Promise((r) => setTimeout(r, 1500));
    // Late in the wait nothing has started, so the mouse is still the user's.
    expect(existsSync(join(work, "args"))).toBe(false);
    await done;
    expect(readFileSync(join(work, "args"), "utf8")).toMatch(/^-i \/.*screen\.png$/m);
  });

  test("Escape stages nothing and says nothing", async () => {
    standIn(false, 0);
    const out = await run();
    expect(out).toEqual({ cancelled: true });
    expect(captureScreen.format(out)).toBe("");
  });

  test("a refusal (no Screen Recording, another app on the key) says how to allow it", async () => {
    standIn(false, 1);
    await expect(run()).rejects.toThrow(`Privacy & Security, ${screenSettingName()}`);
  });

  test("is the terminal's alone: no HTTP, no MCP, no program, no Pompom page", () => {
    expect(captureScreen.clients).toEqual(["cli"]);
    expect(captureScreen.guest).toBeUndefined();
  });
});

describe("a picture Capture took, given to capture submit inside the server", () => {
  test("capture submit takes the screen's attachment", () => {
    expect(mayAttach(captureSubmit, { route: "screen" })).toBe(true);
  });
});

describe("pompom capture key, a setting of this Mac", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(work, "home-"));
    vi.stubEnv("POMPOM_HOME", home);
  });
  afterEach(() => vi.unstubAllEnvs());
  const run = (
    input: Record<string, unknown>,
    screenCapture?: Context["options"]["screenCapture"],
  ) => {
    const ctx = new Context({ client: "cli", ...(screenCapture ? { screenCapture } : {}) });
    try {
      return captureKey.run(ctx, captureKey.input.parse(input));
    } finally {
      ctx.close();
    }
  };
  const config = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

  test("shows the default, Cmd-Shift-7, with the words Settings shows", async () => {
    const out = await run({});
    expect(out).toMatchObject({ key: "Cmd-Shift-7", default: "Cmd-Shift-7" });
    expect(out.words.clash).toMatch(/Pompom cannot tell/);
    expect(out.words.switchOff).toMatch(/takes effect once it quits/);
    expect(captureKey.format(out)).toMatch(/^Capture the screen: Cmd-Shift-7\./);
  });

  test.skipIf(!onMac)("changes it, keeps it outside the vault, and tells Capture", async () => {
    const told: unknown[] = [];
    const helper = {
      setKey: async (k: unknown) => {
        told.push(k);
        return true;
      },
      status: async () => ({ version: 1, recording: false, held: true }),
    };
    const out = await run({ key: "ctrl option f19" }, helper);
    expect(out).toMatchObject({ key: "Ctrl-Option-F19", held: true, recording: false });
    expect(config().captureKey).toBe("Ctrl-Option-F19");
    expect(told).toEqual([{ name: "Ctrl-Option-F19", code: 80, mods: 6144 }]);
    expect(captureKey.format(out)).toMatch(/turn Pompom on/);
    expect((await run({ off: true }, helper)).key).toBeNull();
    expect(config().captureKey).toBe(false);
    expect(told.at(-1)).toBeNull();
    expect(captureKey.format(await run({}))).toMatch(/^No key/);
    await run({ default: true });
    expect(config()).not.toHaveProperty("captureKey");
    expect(screenKey()?.name).toBe("Cmd-Shift-7");
  });

  test("a key held from before the change is not said as holding this one", async () => {
    const status = (key: { code: number; mods: number }) => ({
      setKey: async () => true,
      status: async () => ({ version: 1, recording: true, held: true, key }),
    });
    expect((await run({}, status({ code: 26, mods: 768 }))).held).toBe(true);
    expect((await run({}, status({ code: 28, mods: 768 }))).held).toBe(false);
  });

  test.skipIf(!onMac)("refuses a key people type, and two answers at once", async () => {
    await expect(run({ key: "cmd-7" })).rejects.toThrow(/two modifiers/);
    await expect(run({ key: "cmd-shift-4" })).rejects.toThrow(/macOS's own/);
    await expect(run({ key: "cmd-shift-8", off: true })).rejects.toThrow(/not two/);
  });

  test("a key in the file Pompom no longer takes falls back to the default", () => {
    writeFileSync(join(home, "config.json"), JSON.stringify({ captureKey: "cmd-4" }));
    expect(screenKey()?.name).toBe("Cmd-Shift-7");
  });

  test.skipIf(onMac)("is a Mac's alone for now", async () => {
    await expect(run({ key: "cmd-shift-8" })).rejects.toThrow(/Mac only/);
  });
});
