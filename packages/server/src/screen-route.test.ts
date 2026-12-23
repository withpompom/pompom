// Capture the screen from Pompom's own page (24 November 2026, "b"; CLAUDE.md rule 3's
// exception, widened): the Captures tray's button and the bar's command reach Pompom Capture over
// one route that only a signed-in browser session may use, while its page is in front, one at a
// time. Nothing else reaches it: no token, no guest, no `/api/` command, no cookie alone, no page
// of another site. A stand-in plays Capture, writing a PNG where Capture would.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS } from "@pompom/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
 * Capture's frames, played by Node: `capture-screen` answers as the file `mode` says ("ok": a
 * picture written into the captures folder; "copied": the same, copied as it was taken (Control);
 * "cancel": Escape; "slow": a picture after 400 ms). Each `capture-copy` is noted in COPIES.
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
      send({ v: 1, id: r.id, ok: true, fields: { version: 1, recording: false, key } });
    }
    if (r.op === "capture-key") {
      // A key another app has: the file "<mode>.taken" makes Capture fail to take any key.
      heldKey = fs.existsSync(modeFile + ".taken") ? null : r.fields.key;
      send({ v: 1, id: r.id, ok: true, fields: { held: heldKey !== null } });
    }
    if (r.op === "capture-copy") {
      fs.appendFileSync(copies, JSON.stringify(r.fields) + "\\n");
      send({ v: 1, id: r.id, ok: true, fields: { copied: true } });
      continue;
    }
    if (r.op === "capture-screen") {
      fs.appendFileSync(log, "screen " + ((r.fields && r.fields.delay) || 0) + "\\n");
      const mode = fs.readFileSync(modeFile, "utf8").trim();
      if (mode === "cancel") { send({ v: 1, id: r.id, ok: false, fields: { reason: "cancelled" } }); continue; }
      const answer = () => {
        fs.writeFileSync(path.join(dir, "${FILE}"), Buffer.from("${PNG_B64}", "base64"));
        send({ v: 1, id: r.id, ok: true, fields: { file: "${FILE}", copied: mode === "copied" } });
      };
      if (mode === "slow") setTimeout(answer, 400); else answer();
    }
  }
});
process.stdin.on("end", () => process.exit(0));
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
  } = {},
) {
  const as = init.as ?? "page";
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: {
          host: `127.0.0.1:${server.port}`,
          ...(as === "none" ? {} : { cookie }),
          ...(as === "page" ? { "x-pompom-session": header } : {}),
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
const capture = (body: unknown = { focused: true }, init: Parameters<typeof raw>[1] = {}) =>
  raw(SCREEN_CAPTURE_PATH, {
    method: "POST",
    body: JSON.stringify(body),
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
const screens = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;

describe.skipIf(process.platform === "win32")(
  "Capture the screen from Pompom's own page (24 November 2026)",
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
      });
      const link = new URL(server.signInUrl());
      const r = await new Promise<{ setCookie: string; body: string }>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: server.port,
            path: link.pathname + link.search,
            headers: { host: `127.0.0.1:${server.port}` },
          },
          (res) => {
            let body = "";
            res.on("data", (d) => (body += d));
            res.on("end", () =>
              resolve({ setCookie: String(res.headers["set-cookie"] ?? ""), body }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });
      cookie = r.setCookie.split(";")[0] as string;
      header = /<meta name="pompom-header" content="([^"]+)">/.exec(r.body)?.[1] ?? "";
      expect(cookie).not.toBe("");
      expect(header).not.toBe("");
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
      const r = await capture();
      expect(r.status).toBe(200);
      const { id } = JSON.parse(r.body) as { id: string };
      expect(id).toMatch(/^[0-9a-z]{16}$/);
      const listed = await raw("/api/capture/list", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json" },
      });
      const found = (
        JSON.parse(listed.body) as { captures: { id: string; route?: string }[] }
      ).captures.find((c) => c.id === id);
      expect(found?.route).toBe("screen");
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
      expect((await capture()).status).toBe(200);
      // Neither asked: nothing is copied.
      await new Promise((r) => setTimeout(r, 200));
      expect(copies()).toEqual([]);
      // Control held: copied by Capture already, written again with the staged capture's id.
      writeFileSync(modeFile, "copied");
      const one = JSON.parse((await capture()).body) as { id: string };
      // Asked for after the answer, never waited for by it.
      await expect.poll(copies).toEqual([{ file: FILE, id: one.id }]);
      // The vault's setting copies every capture.
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\ncaptures_copy: on\n`);
      writeFileSync(modeFile, "ok");
      const two = JSON.parse((await capture()).body) as { id: string };
      await expect.poll(copies).toEqual([
        { file: FILE, id: one.id },
        { file: FILE, id: two.id },
      ]);
      // Never set: on by default (6 December 2026, "yes, make it on by default").
      writeFileSync(join(vault, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
      const three = JSON.parse((await capture()).body) as { id: string };
      await expect.poll(copies).toEqual([
        { file: FILE, id: one.id },
        { file: FILE, id: two.id },
        { file: FILE, id: three.id },
      ]);
    });

    it('Capture in 5 seconds: the seconds asked are waited before Capture is asked for the crosshair, the page in front checked at the click (the user\'s "a", 2 December 2026)', async () => {
      writeFileSync(modeFile, "ok");
      const last = () => readFileSync(log, "utf8").split("\n").filter(Boolean).pop();
      const asked = screens();
      const waiting = capture({ focused: true, delay: 2 });
      await new Promise((r) => setTimeout(r, 1500));
      // Late in the wait nothing is asked of Capture, so the mouse is the user's.
      expect(screens()).toBe(asked);
      expect((await waiting).status).toBe(200);
      expect(screens()).toBe(asked + 1);
      // Never given the delay: screencapture's own -T takes the mouse at once.
      expect(last()).toBe("screen 0");
      expect((await capture({ focused: true })).status).toBe(200);
      expect(last()).toBe("screen 0");
      const before = screens();
      // Not in front as the user clicked: refused before any wait.
      expect((await capture({ focused: false, delay: 5 })).status).toBe(400);
      for (const delay of [11, -1, 2.5, "5", null])
        expect((await capture({ focused: true, delay })).status).toBe(400);
      expect(screens()).toBe(before);
    });

    it("Escape in the crosshair: nothing taken, nothing said", async () => {
      writeFileSync(modeFile, "cancel");
      const r = await capture();
      expect(JSON.parse(r.body)).toEqual({ cancelled: true });
    });

    it("one at a time: a second while the crosshair is open is refused", async () => {
      writeFileSync(modeFile, "slow");
      const first = capture();
      await new Promise((r) => setTimeout(r, 100));
      const second = await capture();
      expect(second.status).toBe(409);
      expect(JSON.parse(second.body).error.code).toBe("busy");
      expect((await first).status).toBe(200);
    });

    it("refused without the page: no session, the cookie alone, another site, not in front, not JSON", async () => {
      writeFileSync(modeFile, "ok");
      const before = screens();
      expect((await capture({ focused: true }, { as: "none" })).status).toBe(401);
      expect((await capture({ focused: true }, { as: "cookie-only" })).status).toBe(401);
      // An approved program's token is not a browser session, alone or beside the cookie.
      const program = requestClient(ID, { name: "A program", scope: "append" });
      approveClient(ID, program.client.id);
      const bearer = { authorization: `Bearer ${program.token}` };
      expect((await capture({ focused: true }, { as: "none", headers: bearer })).status).toBe(401);
      expect(
        (await capture({ focused: true }, { as: "cookie-only", headers: bearer })).status,
      ).toBe(401);
      // That token does reach the guest routes, so it is a working one.
      const ok = await raw("/guest/capture/list", {
        method: "POST",
        as: "none",
        body: "{}",
        headers: { "content-type": "application/json", ...bearer },
      });
      expect(ok.status).not.toBe(401);
      expect(
        (await capture({ focused: true }, { headers: { "sec-fetch-site": "cross-site" } })).status,
      ).toBe(403);
      expect((await capture({ focused: false })).status).toBe(400);
      expect((await capture({})).status).toBe(400);
      expect(
        (
          await raw(SCREEN_CAPTURE_PATH, {
            method: "POST",
            body: "focused=true",
            headers: { "content-type": "application/x-www-form-urlencoded" },
          })
        ).status,
      ).toBe(415);
      // No crosshair was opened for any of them.
      expect(screens()).toBe(before);
    });

    it("has no twin: no registry command, no /api/ or guest route opens the crosshair", async () => {
      // `capture screen` is the terminal's own (rule 3); the page's route is outside the registry,
      // so no HTTP API command, MCP tool or guest route is generated for it.
      const screenCommands = COMMANDS.filter((c) => /screen/.test(c.name)).map((c) => ({
        name: c.name,
        clients: c.clients,
      }));
      for (const c of screenCommands)
        if (c.name === "capture screen") expect(c.clients).toEqual(["cli"]);
      expect(COMMANDS.some((c) => c.name.startsWith("page"))).toBe(false);
      const before = screens();
      for (const path of ["/api/capture/screen", "/api/page/capture-screen"]) {
        const r = await raw(path, {
          method: "POST",
          body: "{}",
          headers: { "content-type": "application/json" },
        });
        expect(r.status).toBe(404);
      }
      const program = requestClient(ID, { name: "Another program", scope: "append" });
      approveClient(ID, program.client.id);
      const guest = await raw("/guest/page/capture-screen", {
        method: "POST",
        as: "none",
        body: "{}",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${program.token}`,
        },
      });
      expect(guest.status).toBe(404);
      expect(screens()).toBe(before);
    });
  },
);
