// Pompom's own page and the key that captures the screen: the page is told the key, whether Capture
// holds it, and nothing more. No request of any kind starts a capture (19 December 2026: the tray's
// button and the bar's command are gone); a picture comes from the key, and is staged and copied as
// the vault says. A stand-in plays Capture, writing a PNG where Capture would.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COMMANDS,
  machineDir,
  readMachineConfig,
  screenSettingName,
  writeMachineConfig,
} from "@pompom/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { approveClient, requestClient } from "../../core/src/privacy/clients.ts";
import { grantsFile } from "../../core/src/privacy/grants.ts";
import { type RunningServer, SCREEN_CAPTURE_PATH, startServer } from "./server.ts";

const FILE = `${"d4".repeat(16)}.png`;
/** A one-pixel PNG. */
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/**
 * Capture's frames, played by Node. The file "<mode>.press" is the key pressed and a picture taken:
 * written into the captures folder and told to the server ("copied" in the mode file: with Control).
 * Each crosshair the server asks for is noted in LOG, each `capture-copy` in COPIES.
 */
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const [dir, modeFile, log, copies] = [process.env.DIR, process.env.MODE_FILE, process.env.LOG, process.env.COPIES];
let buf = Buffer.alloc(0);
let heldKey = null;
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
process.stdin.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
    const r = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString());
    buf = buf.subarray(4 + buf.readUInt32BE(0));
    if (r.op === "capture-status") {
      // "<mode>.mute": Capture says nothing; "<mode>.other": it holds another key than the one set.
      if (fs.existsSync(modeFile + ".mute")) continue;
      const key = heldKey && fs.existsSync(modeFile + ".other") ? { code: 1, mods: 0 } : heldKey;
      send({ v: 1, id: r.id, ok: true, fields: { version: 1, recording: fs.existsSync(modeFile + ".allowed"), key } });
    }
    if (r.op === "capture-key") {
      // A key another app has: the file "<mode>.taken" makes Capture fail to take any key.
      heldKey = fs.existsSync(modeFile + ".taken") ? null : r.fields.key;
      fs.appendFileSync(modeFile + ".keys", JSON.stringify(r.fields.key && r.fields.key.code) + "\\n");
      send({ v: 1, id: r.id, ok: true, fields: { held: heldKey !== null } });
    }
    if (r.op === "capture-copy") {
      fs.appendFileSync(copies, JSON.stringify(r.fields) + "\\n");
      send({ v: 1, id: r.id, ok: true, fields: { copied: true } });
      continue;
    }
    if (r.op === "capture-screen") {
      fs.appendFileSync(log, "screen\\n");
      send({ v: 1, id: r.id, ok: false, fields: { reason: "cancelled" } });
    }
  }
});
setInterval(() => {
  // "<mode>.refused": the key pressed, and macOS did not let Pompom record the screen.
  try { fs.rmSync(modeFile + ".refused"); send({ v: 1, ev: "capture-failed", fields: { reason: "no-permission" } }); } catch {}
  try { fs.rmSync(modeFile + ".press"); } catch { return; }
  fs.writeFileSync(path.join(dir, "${FILE}"), Buffer.from("${PNG_B64}", "base64"));
  send({ v: 1, ev: "captured", fields: { file: "${FILE}", copied: fs.readFileSync(modeFile, "utf8").trim() === "copied" } });
}, 20);
process.stdin.on("end", () => process.exit(0));
`;

/** Pompom's notifier: what Notification Centre shows, by key, and how often it was told what to keep. */
const NOTIFIER_STAND_IN = `
const fs = require("node:fs");
let shown = [];
let keeps = 0;
const save = () => { fs.writeFileSync(process.env.CENTRE + ".new", JSON.stringify({ shown, keeps })); fs.renameSync(process.env.CENTRE + ".new", process.env.CENTRE); };
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
save();
say({ ev: "ready", auth: "allowed" });
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.op === "show") { shown = [...shown.filter((k) => k !== m.key), m.key]; save(); say({ ev: "shown", req: m.req }); }
  if (m.op === "retract") { shown = shown.filter((k) => !m.keys.includes(k)); save(); }
  if (m.op === "keep") { shown = shown.filter((k) => m.keys.includes(k)); keeps++; save(); }
  if (m.op === "status") say({ ev: "ready", auth: "allowed" });
}).on("close", () => process.exit(0));
`;

const ID = "5c7ee9a0f00d1234";
const work = mkdtempSync(join(tmpdir(), "pompom-screen-route-"));
const vault = join(work, "vault");
const shots = join(work, "screen-captures");
const modeFile = join(work, "mode");
const log = join(work, "log");
const copiesLog = join(work, "copies");
const copies = () =>
  readFileSync(copiesLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { file: string; id?: string });
/** What the Mac was asked to show, and how far the server's clock is put on. */
const macSaw: string[] = [];
let later = 0;
let server: RunningServer;
let cookie = "";
let header = "";

function raw(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    as?: "page" | "cookie-only" | "none";
    /** Another server than the suite's, and its page. */
    at?: RunningServer;
    page?: { cookie: string; header: string };
  } = {},
) {
  const as = init.as ?? "page";
  const at = init.at ?? server;
  const page = init.page ?? { cookie, header };
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: at.port,
        path,
        method: init.method ?? "GET",
        headers: {
          host: `127.0.0.1:${at.port}`,
          ...(as === "none" ? {} : { cookie: page.cookie }),
          ...(as === "page" ? { "x-pompom-session": page.header } : {}),
          ...init.headers,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
/** Signs in as a browser does: the session's cookie and the page's own part. */
async function signIn(at: RunningServer) {
  const link = new URL(at.signInUrl());
  const r = await new Promise<{ setCookie: string; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: at.port,
        path: link.pathname + link.search,
        headers: { host: `127.0.0.1:${at.port}` },
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ setCookie: String(res.headers["set-cookie"] ?? ""), body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
  const page = {
    cookie: r.setCookie.split(";")[0] as string,
    header: /<meta name="pompom-header" content="([^"]+)">/.exec(r.body)?.[1] ?? "",
  };
  expect(page.cookie).not.toBe("");
  expect(page.header).not.toBe("");
  return page;
}
const listed = async () => {
  const r = await raw("/api/capture/list", {
    method: "POST",
    body: "{}",
    headers: { "content-type": "application/json" },
  });
  return (JSON.parse(r.body) as { captures: { id: string; route?: string }[] }).captures;
};
/** The key pressed and a picture taken: the capture staged for it. */
async function press() {
  const before = new Set((await listed()).map((c) => c.id));
  writeFileSync(`${modeFile}.press`, "");
  const fresh = async () => (await listed()).find((c) => !before.has(c.id));
  await expect.poll(fresh, { timeout: 10_000 }).toBeDefined();
  return (await fresh()) as { id: string; route?: string };
}
const screens = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;

describe.skipIf(process.platform === "win32")(
  "the key that captures the screen, and Pompom's own page",
  () => {
    beforeAll(async () => {
      mkdirSync(vault);
      mkdirSync(shots, { mode: 0o700 });
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
      writeFileSync(modeFile, "ok");
      writeFileSync(log, "");
      writeFileSync(copiesLog, "");
      writeFileSync(join(work, "stand-in.cjs"), STAND_IN);
      const program = join(work, "capture");
      writeFileSync(
        program,
        `#!/bin/sh\nDIR='${shots}' MODE_FILE='${modeFile}' LOG='${log}' COPIES='${copiesLog}' exec '${process.execPath}' '${join(work, "stand-in.cjs")}'\n`,
      );
      chmodSync(program, 0o700);
      server = await startServer({
        keychain: memoryKeychain(),
        vault,
        cacheDir: join(work, "cache"),
        port: 0,
        screenCapture: { program, dir: shots, defaultVault: true },
        notifyMac: async (title, body) => void macSaw.push(`${title}. ${body}`),
        now: () => Date.now() + later,
      });
      ({ cookie, header } = await signIn(server));
      // Capture starts a moment after the server.
      const end = Date.now() + 10_000;
      while (Date.now() < end) {
        if (JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body).available === true) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    }, 60_000);
    afterAll(async () => {
      await closeAndWait(server);
      rmSync(grantsFile(ID, "clients"), { force: true });
      rmSync(work, { recursive: true, force: true });
    });

    it("says it is there to the signed-in page only", async () => {
      // Pompom's own key too, which the tray leads with ("a", 2 December 2026).
      expect(JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body)).toEqual({
        available: true,
        key: "Cmd-Shift-7",
        held: true,
      });
      expect((await raw(SCREEN_CAPTURE_PATH, { as: "none" })).status).toBe(401);
      expect((await raw(SCREEN_CAPTURE_PATH, { as: "cookie-only" })).status).toBe(401);
    });

    it("a key changed where this server is not asked (another notebook's Settings, the terminal) is held here too", async () => {
      const asked = async () => JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body);
      // Each key Capture was really told, by its code (8 is 28, 7 is 26, none is null).
      const told = () => readFileSync(`${modeFile}.keys`, "utf8").trim().split("\n");
      const config = join(machineDir(), "config.json");
      const before = readMachineConfig();
      try {
        writeMachineConfig({ ...before, captureKey: "Cmd-Shift-8" });
        await expect
          .poll(asked, { timeout: 10_000 })
          .toMatchObject({ key: "Cmd-Shift-8", held: true });
        writeMachineConfig({ ...before, captureKey: false });
        await expect.poll(() => told().at(-1), { timeout: 10_000 }).toBe("null");
        expect(await asked()).toEqual({ available: true, key: null });
        // A file that cannot be read never brings the default key back.
        const times = told().length;
        writeFileSync(config, "{");
        await new Promise((r) => setTimeout(r, 4_500));
        expect(told().length).toBe(times);
        // The same key chosen again elsewhere, after Capture could not take it, is tried again.
        writeFileSync(`${modeFile}.taken`, "");
        writeMachineConfig({ ...before, captureKey: "Cmd-Shift-8" });
        await expect.poll(() => told().at(-1), { timeout: 10_000 }).toBe("28");
        await expect.poll(asked).toMatchObject({ key: "Cmd-Shift-8", held: false });
        rmSync(`${modeFile}.taken`);
        writeMachineConfig({ ...before, captureKey: "Cmd-Shift-8" });
        await expect.poll(asked, { timeout: 10_000 }).toMatchObject({ held: true });
      } finally {
        rmSync(`${modeFile}.taken`, { force: true });
        writeMachineConfig(before);
      }
      await expect
        .poll(asked, { timeout: 10_000 })
        .toMatchObject({ key: "Cmd-Shift-7", held: true });
    }, 60_000);

    it("a capture tried without macOS's permission is said, with the setting's name; never before the first try, nor once allowed", async () => {
      const asked = async () => JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body);
      expect(await asked()).not.toHaveProperty("allowIn");
      writeFileSync(`${modeFile}.refused`, "");
      await expect.poll(async () => (await asked()).allowIn).toBe(screenSettingName());
      // Said with the key off too.
      const before = readMachineConfig();
      writeMachineConfig({ ...before, captureKey: false });
      expect(await asked()).toEqual({ available: true, key: null, allowIn: screenSettingName() });
      writeMachineConfig(before);
      writeFileSync(`${modeFile}.allowed`, "");
      expect(await asked()).not.toHaveProperty("allowIn");
    });

    it("the key refused by macOS is said in a notification, at most once a day, and no tab shows it as a reminder (fails without: with the tray closed nothing said why no picture came)", async () => {
      const day = 24 * 60 * 60 * 1000;
      const said =
        "Pompom needs Screen Recording. Turn it on in System Settings, then capture again.";
      const origin = `http://127.0.0.1:${server.port}`;
      const tab = new WebSocket(`${origin.replace("http", "ws")}/ws`, ["pompom", header], {
        headers: { cookie, origin },
      });
      const heard: string[] = [];
      tab.on("message", (bytes) => heard.push(JSON.parse(String(bytes)).type));
      await new Promise((resolve, reject) => {
        tab.once("open", resolve);
        tab.once("error", reject);
      });
      /** The key pressed and refused, once the server has told the open tab of it. */
      const refuse = async () => {
        const before = heard.filter((type) => type === "captures").length;
        writeFileSync(`${modeFile}.refused`, "");
        await expect
          .poll(() => heard.filter((type) => type === "captures").length, { timeout: 10_000 })
          .toBeGreaterThan(before);
        // Then time for the notification, sent right after.
        await new Promise((r) => setTimeout(r, 200));
      };
      const notifications = (to: "on" | "off") =>
        writeFileSync(
          join(vault, "pompom.yaml"),
          `version: 1\nid: ${ID}\n${to === "off" ? "notifications: off\n" : ""}`,
        );
      // Past what an earlier test's refusal said.
      later = 2 * day;
      macSaw.length = 0;
      try {
        // Notifications off: nothing shown, and it does not count as said.
        notifications("off");
        await refuse();
        expect(macSaw).toEqual([]);
        notifications("on");
        await refuse();
        await expect.poll(() => macSaw).toEqual([said]);
        await refuse();
        later = 3 * day - 60_000;
        await refuse();
        expect(macSaw).toEqual([said]);
        later = 3 * day + 60_000;
        await refuse();
        await expect.poll(() => macSaw).toEqual([said, said]);
        // The time is written to the cache, for the next server to read (its reading is not tested).
        expect(
          Number(readFileSync(join(work, "cache", "capture-refusal-told"), "utf8")),
        ).toBeGreaterThan(Date.now() + 3 * day);
        expect(heard).not.toContain("reminder");
      } finally {
        later = 0;
        notifications("on");
        tab.close();
      }
    }, 30_000);

    it("that notification stays when Settings is opened (fails without: Settings asks the notifier how it stands, and Pompom then cleared it, with nothing more said for a day)", async () => {
      const dir = join(work, "kept");
      const own = join(dir, "vault");
      mkdirSync(own, { recursive: true });
      writeFileSync(join(own, "pompom.yaml"), "version: 1\nid: 7c7ee9a0f00d1234\n");
      const mode = join(dir, "mode");
      writeFileSync(mode, "ok");
      const standIn = (name: string, env: string, file: string) => {
        const at = join(dir, name);
        writeFileSync(at, `#!/bin/sh\n${env} exec '${process.execPath}' '${file}'\n`);
        chmodSync(at, 0o700);
        return at;
      };
      // The notifier, as far as Notification Centre goes: what is shown, and what is kept of it.
      const centre = join(dir, "centre");
      writeFileSync(join(dir, "notifier.cjs"), NOTIFIER_STAND_IN);
      const now = () =>
        JSON.parse(readFileSync(centre, "utf8")) as { shown: string[]; keeps: number };
      const said: string[] = [];
      const other = await startServer({
        keychain: memoryKeychain(),
        vault: own,
        cacheDir: join(dir, "cache"),
        port: 0,
        log: (line: string) => void said.push(line),
        notifierProgram: standIn("notifier", `CENTRE='${centre}'`, join(dir, "notifier.cjs")),
        screenCapture: {
          program: standIn(
            "capture",
            `DIR='${shots}' MODE_FILE='${mode}' LOG='${log}' COPIES='${copiesLog}'`,
            join(work, "stand-in.cjs"),
          ),
          dir: shots,
          defaultVault: true,
        },
      });
      try {
        const page = await signIn(other);
        await expect
          .poll(() => said.includes("Pompom's notifier: allowed."), { timeout: 10_000 })
          .toBe(true);
        await expect
          .poll(
            async () =>
              JSON.parse((await raw(SCREEN_CAPTURE_PATH, { at: other, page })).body).available,
            { timeout: 10_000 },
          )
          .toBe(true);
        writeFileSync(`${mode}.refused`, "");
        await expect
          .poll(() => now().shown, { timeout: 10_000 })
          .toEqual(["pompom-capture-permission"]);
        const before = now().keeps;
        // What Settings asks as it opens.
        const route = await raw("/api/notifications/route", {
          at: other,
          page,
          method: "POST",
          body: "{}",
          headers: { "content-type": "application/json" },
        });
        expect(route.status, route.body).toBe(200);
        await expect.poll(() => now().keeps, { timeout: 10_000 }).toBeGreaterThan(before);
        expect(now().shown).toEqual(["pompom-capture-permission"]);
      } finally {
        await closeAndWait(other);
      }
    }, 40_000);

    // capture key changes the key on a Mac only.
    it.skipIf(process.platform !== "darwin")(
      "a key Capture could not take is said as not held, never as working (Codex review)",
      async () => {
        const turnOn = () =>
          raw("/api/capture/key", {
            method: "POST",
            body: JSON.stringify({ default: true }),
            headers: { "content-type": "application/json" },
          });
        writeFileSync(`${modeFile}.taken`, "");
        try {
          expect(JSON.parse((await turnOn()).body).held).toBe(false);
          expect(JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body)).toEqual({
            available: true,
            key: "Cmd-Shift-7",
            held: false,
          });
        } finally {
          rmSync(`${modeFile}.taken`, { force: true });
        }
        expect(JSON.parse((await turnOn()).body).held).toBe(true);
        expect(JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body).held).toBe(true);
        // Capture holds a key, but not the one set: not held (Codex recheck).
        writeFileSync(`${modeFile}.other`, "");
        try {
          expect(JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body).held).toBe(false);
        } finally {
          rmSync(`${modeFile}.other`, { force: true });
        }
        // Capture says nothing: the route answers within about a second, held left out.
        writeFileSync(`${modeFile}.mute`, "");
        try {
          const t0 = Date.now();
          expect(JSON.parse((await raw(SCREEN_CAPTURE_PATH)).body)).toEqual({
            available: true,
            key: "Cmd-Shift-7",
          });
          expect(Date.now() - t0).toBeLessThan(3_000);
        } finally {
          rmSync(`${modeFile}.mute`, { force: true });
        }
      },
    );

    it("takes the picture the user chose, staged as a capture from the screen", async () => {
      writeFileSync(modeFile, "ok");
      writeFileSync(copiesLog, "");
      const { id, route } = await press();
      expect(id).toMatch(/^[0-9a-z]{16}$/);
      expect(route).toBe("screen");
      // Read once and removed from Capture's folder.
      expect(() => readFileSync(join(shots, FILE))).toThrow();
      // Never set in the vault: copied (on by default, 6 December 2026). Waited for here, so
      // the copy cannot land in the next test's log.
      await expect.poll(() => copies().map((c) => c.id)).toEqual([id]);
    });

    it("copies a capture, with its id, only when asked: Control, or Always copy captures, on unless set off (plan item 17)", async () => {
      writeFileSync(copiesLog, "");
      // Set off in the vault: only Control copies.
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\ncaptures_copy: off\n`);
      writeFileSync(modeFile, "ok");
      await press();
      // Neither asked: nothing is copied.
      await new Promise((r) => setTimeout(r, 200));
      expect(copies()).toEqual([]);
      // Control held: copied by Capture already, written again with the staged capture's id.
      writeFileSync(modeFile, "copied");
      const one = await press();
      // Asked for after the answer, never waited for by it.
      await expect.poll(copies).toEqual([{ file: FILE, id: one.id }]);
      // The vault's setting copies every capture.
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\ncaptures_copy: on\n`);
      writeFileSync(modeFile, "ok");
      const two = await press();
      await expect.poll(copies).toEqual([
        { file: FILE, id: one.id },
        { file: FILE, id: two.id },
      ]);
      // Never set: on by default (6 December 2026, "yes, make it on by default").
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
      const three = await press();
      await expect.poll(copies).toEqual([
        { file: FILE, id: one.id },
        { file: FILE, id: two.id },
        { file: FILE, id: three.id },
      ]);
    });

    it("no request starts a capture: not the page's own, a program's or a guest's", async () => {
      for (const c of COMMANDS.filter((x) => x.name === "capture screen"))
        expect(c.clients).toEqual(["cli"]);
      const program = requestClient(ID, { name: "A program", scope: "append" });
      approveClient(ID, program.client.id);
      const bearer = { authorization: `Bearer ${program.token}` };
      const json = { "content-type": "application/json" };
      const before = (await listed()).length;
      const post = (path: string, as: "page" | "none", headers = {}) =>
        raw(path, {
          method: "POST",
          as,
          body: '{"focused":true}',
          headers: { ...json, ...headers },
        });
      for (const path of [
        SCREEN_CAPTURE_PATH,
        "/api/capture/screen",
        "/api/page/capture-screen",
        "/guest/page/capture-screen",
        "/guest/capture/screen",
      ]) {
        expect((await post(path, "page")).status, path).toBeGreaterThanOrEqual(400);
        expect((await post(path, "none", bearer)).status, path).toBeGreaterThanOrEqual(400);
      }
      expect((await post(SCREEN_CAPTURE_PATH, "page")).status).toBe(404);
      // That token is a working one: a command open to it answers.
      const found = await raw("/guest/guide", {
        method: "POST",
        as: "none",
        body: "{}",
        headers: { ...json, ...bearer },
      });
      expect(found.status, found.body).toBe(200);
      expect(screens()).toBe(0);
      expect((await listed()).length).toBe(before);
    });
  },
);
