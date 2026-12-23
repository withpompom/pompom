import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CaptureHelper } from "./helper.ts";
import { parseKey } from "./key.ts";

const FILE = `${"c3".repeat(16)}.png`;

/**
 * A stand-in for Pompom Capture speaking its frames: it notes each start and each request in
 * `log`, answers as Capture does, and behaves as `mode` says ("ok", "press": tells a capture made
 * by its key once it holds one, "press-copy": the same made with Control, so copied, "changed":
 * the user copied something since, "cancel": Escape in the crosshair, "die": ends at once, "garbage": breaks the protocol).
 */
const STAND_IN = `
const fs = require("node:fs");
const [log, mode] = [process.env.LOG, process.env.MODE];
fs.appendFileSync(log, "start\\n");
if (mode === "die") process.exit(0);
let held = null, buf = Buffer.alloc(0);
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
process.stdin.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
    const r = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString());
    buf = buf.subarray(4 + buf.readUInt32BE(0));
    fs.appendFileSync(log, r.op + " " + JSON.stringify(r.fields) + "\\n");
    if (mode === "garbage") { process.stdout.write(Buffer.from([0,0,0,3,0x7b,0x7b,0x7b])); continue; }
    if (r.op === "capture-status") send({ v: 1, id: r.id, ok: true, fields: { version: 1, recording: false, key: held } });
    if (r.op === "capture-key") {
      held = r.fields.key; send({ v: 1, id: r.id, ok: true, fields: { held: held !== null } });
      if (mode === "open" && held) send({ v: 1, ev: "capture-open", fields: {} });
      if (mode === "press" && held) send({ v: 1, ev: "captured", fields: { file: "${FILE}" } });
      if (mode === "press" && held) send({ v: 1, ev: "captured", fields: { file: "../escape.png" } });
      if (mode === "press-copy" && held) send({ v: 1, ev: "captured", fields: { file: "${FILE}", copied: true } });
    }
    if (r.op === "capture-copy") {
      const known = r.fields.file === "${FILE}";
      send({ v: 1, id: r.id, ok: known && mode !== "changed", fields: !known ? { reason: "gone" } : mode === "changed" ? { reason: "changed" } : { copied: true } });
      continue;
    }
    if (r.op === "capture-screen" && mode === "late") { setTimeout(() => send({ v: 1, id: r.id, ok: true, fields: { file: "${FILE}" } }), 300); continue; }
    if (r.op === "capture-screen") send({ v: 1, id: r.id, ok: mode !== "cancel", fields: mode === "cancel" ? { reason: "cancelled" } : { file: "${FILE}" } });
  }
});
process.stdin.on("end", () => process.exit(0));
`;

// Capture is a Mac app (the server starts it on a Mac alone, apps/cli/src/shell.ts); the stand-in
// starts through a /bin/sh script, so this runs on Mac and Linux (d-capture-native 9d79f7ddb).
describe.skipIf(process.platform === "win32")(
  "Pompom Capture from Node (capture-step5-plan, C.2)",
  () => {
    let dir: string;
    let program: string;
    let log: string;
    const helpers: CaptureHelper[] = [];
    const make = (
      mode: string,
      o: Partial<ConstructorParameters<typeof CaptureHelper>[0]> = {},
    ) => {
      writeFileSync(
        program,
        `#!/bin/sh\nLOG='${log}' MODE='${mode}' exec '${process.execPath}' '${join(dir, "stand-in.cjs")}'\n`,
      );
      chmodSync(program, 0o700);
      const h = new CaptureHelper({
        program,
        key: () => parseKey("Cmd-Shift-7") as never,
        captured: () => {},
        log: (l) => {
          try {
            appendFileSync(join(dir, "server.log"), `${l}\n`);
          } catch {
            // The test's folder already gone.
          }
        },
        limits: { pauseMs: 20, mostPauseMs: 40, quickMs: 5_000 },
        ...o,
      });
      helpers.push(h);
      return h;
    };
    const serverLog = () =>
      existsSync(join(dir, "server.log")) ? readFileSync(join(dir, "server.log"), "utf8") : "";
    const lines = () => readFileSync(log, "utf8").trim().split("\n");
    const until = async (check: () => boolean, what: string) => {
      const end = Date.now() + 5_000;
      while (!check()) {
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    it("a wait is over before Capture is asked, and closing ends it with no crosshair", async () => {
      const h = make("ok");
      await until(() => lines().some((l) => l.startsWith("capture-key")), "the key");
      const crosshairs = () => lines().filter((l) => l.startsWith("capture-screen"));
      const got = h.screen(2);
      // Past one second, so a fixed short wait would show.
      await new Promise((r) => setTimeout(r, 1500));
      expect(crosshairs()).toEqual([]);
      expect(await got).toEqual({ file: FILE, copied: false });
      expect(crosshairs()).toEqual(["capture-screen {}"]);
      // Pompom stopping during the wait: answered at once, and no crosshair opens.
      const stopped = h.screen(10);
      h.close();
      expect(await stopped).toEqual({ refused: "gone" });
      // Asked after the end: the same, with no wait.
      const asked = Date.now();
      expect(await h.screen(10)).toEqual({ refused: "gone" });
      expect(Date.now() - asked).toBeLessThan(1_000);
      expect(crosshairs()).toHaveLength(1);
    });

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "pompom-capture-helper-"));
      program = join(dir, "pompom-disclaim");
      log = join(dir, "requests.log");
      writeFileSync(log, "");
      writeFileSync(join(dir, "stand-in.cjs"), STAND_IN);
    });
    afterEach(() => {
      for (const h of helpers.splice(0)) h.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it("holds the key at start, and says what Capture says of itself", async () => {
      const h = make("ok");
      // The key Capture holds, as it says, so the page can compare it with the one set.
      expect(await h.status()).toEqual({
        version: 1,
        recording: false,
        held: true,
        key: { code: 26, mods: 768 },
      });
      expect(lines()).toContain('capture-key {"key":{"code":26,"mods":768}}');
      expect(await h.setKey(null)).toBe(true);
      expect(await h.status()).toMatchObject({ held: false });
      expect((await h.status())?.key).toBeUndefined();
    });

    it("takes a capture the key made, and only a name Capture makes", async () => {
      const got: string[] = [];
      const h = make("press", { captured: (f) => got.push(f) });
      await until(() => got.length > 0 || !h.running, "the key's capture");
      // The second event named a path: out of protocol, so that Capture is ended (and started again).
      expect(got).toEqual([FILE]);
      await until(() => lines().filter((l) => l === "start").length >= 2, "a second start");
    });

    it("passes on a capture the key with Control made as copied (plan item 17)", async () => {
      const got: [string, boolean][] = [];
      make("press-copy", { captured: (f, copied) => got.push([f, copied]) });
      await until(() => got.length > 0, "the key's capture");
      expect(got).toEqual([[FILE, true]]);
    });

    it("asks Capture to copy a capture with its id, and passes on why not (plan item 17)", async () => {
      const h = make("ok");
      expect(await h.copy(FILE, "abc123_-")).toEqual({ copied: true });
      expect(lines()).toContain(`capture-copy {"file":"${FILE}","id":"abc123_-"}`);
      expect(await h.copy(FILE)).toEqual({ copied: true });
      expect(lines()).toContain(`capture-copy {"file":"${FILE}"}`);
      expect(await h.copy(`${"d4".repeat(16)}.png`, "x")).toEqual({ refused: "gone" });
      // Neither a path nor an id that is not plain letters and digits ever reaches Capture.
      const before = lines().length;
      expect(await h.copy("../escape.png", "x")).toEqual({ refused: "failed" });
      expect(await h.copy(FILE, "a b")).toEqual({ refused: "failed" });
      expect(await h.copy(FILE, "x".repeat(129))).toEqual({ refused: "failed" });
      expect(lines()).toHaveLength(before);
      const c = make("changed");
      expect(await c.copy(FILE, "x")).toEqual({ refused: "changed" });
    });

    it("asks for the crosshair, and passes on a refusal", async () => {
      const h = make("ok");
      expect(await h.screen()).toEqual({ file: FILE, copied: false });
      expect(await make("cancel").screen()).toEqual({ refused: "cancelled" });
    });

    it("knows while a crosshair the key opened is waiting, so a restart waits for it", async () => {
      const h = make("open");
      await until(() => h.crosshairOpen, "the key's crosshair");
      h.close();
      expect(h.crosshairOpen).toBe(false);
    });

    it("a capture answered after its wait was given up is still taken, never left behind", async () => {
      const got: string[] = [];
      const h = make("late", {
        captured: (f) => got.push(f),
        limits: { pauseMs: 20, mostPauseMs: 40, quickMs: 5_000, screenMs: 50 },
      });
      expect(await h.screen()).toEqual({ refused: "gone" });
      await until(() => got.length > 0, "the late capture");
      expect(got).toEqual([FILE]);
    });

    it("is started again after it ends, and given up after six quick ends in a row", async () => {
      make("die");
      await until(() => lines().filter((l) => l === "start").length >= 6, "six starts");
      await new Promise((r) => setTimeout(r, 300));
      expect(lines().filter((l) => l === "start")).toHaveLength(6);
      expect(serverLog()).toMatch(/not started again until asked/);
    });

    it("asked for the crosshair after it was given up, starts it again at once", async () => {
      const h = make("die");
      await until(() => serverLog().includes("until asked"), "give up");
      expect(await h.screen()).toEqual({ refused: "gone" });
      expect(lines().filter((l) => l === "start")).toHaveLength(7);
    });

    it("ends a Capture that breaks the protocol", async () => {
      const h = make("garbage");
      expect(await h.status()).toBeUndefined();
      await until(() => serverLog().includes("out of protocol"), "the protocol's end");
    });

    it("closed, starts nothing again", async () => {
      const h = make("ok");
      await h.status();
      h.close();
      await new Promise((r) => setTimeout(r, 200));
      expect(lines().filter((l) => l === "start")).toHaveLength(1);
      expect(await h.status()).toBeUndefined();
    });
  },
);
