// Reminders through the server (step 19): checked on their minute, shown on the Mac by the fixed
// script with the text as data, sent to the browser's feed with the approved text only, and a
// test notification from the settings command.

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keychain } from "@pompom/core";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { osascriptArgs } from "./notify.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-remind-server-"));
const vault = join(work, "vault");
let server: RunningServer;
const shown: { title: string; body: string }[] = [];
const helpers = new Map<RunningServer, string>();
afterEach(async () => {
  for (const [helper, dir] of helpers) {
    await closeAndWait(helper);
    rmSync(dir, { recursive: true, force: true });
    helpers.delete(helper);
  }
});
let clock = Date.UTC(2031, 5, 3, 8, 0);
// A keychain of the test's own, never the user's: theirs may be locked (overnight, say), when the
// check for private passages cannot start and every reminder shows only the fixed words.
const mac = process.platform === "darwin";
const kfile = join(work, "test.keychain-db");
const keychain = mac
  ? new Keychain({ keychain: kfile, service: "PompomRemindTest" })
  : memoryKeychain();

beforeAll(async () => {
  process.env.TZ = "Europe/Dublin";
  if (mac) {
    spawnSync("/usr/bin/security", ["create-keychain", "-p", "test", kfile]);
    spawnSync("/usr/bin/security", ["unlock-keychain", "-p", "test", kfile]);
    // No lock after five idle minutes or on sleep: a locked test keychain asks for its password in a dialog.
    spawnSync("/usr/bin/security", ["set-keychain-settings", kfile]);
  }
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  writeFileSync(
    join(vault, "Daily", "2031-06-03.md"),
    '- [ ] 09:30 Call the supplier "now"; do shell script "say hi"\n- [ ] 09:30 Blood pressure check [[Private/Health]]\n',
  );
  writeFileSync(
    join(vault, "Private", "Later.md"),
    "- [ ] 09:30 PRIVATE-WORDS here [[Daily/2031-06-03]]\n",
  );
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    keychain,
    now: () => clock,
    remindEvery: 200,
    notifyMac: async (title, body) => {
      shown.push({ title, body });
    },
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
}, 30000);
afterAll(async () => {
  await closeAndWait(server);
  if (mac) spawnSync("/usr/bin/security", ["delete-keychain", kfile]);
  rmSync(work, { recursive: true, force: true });
});

test("the fixed script takes the text only as arguments", () => {
  const [program, args] = osascriptArgs("Pompom", 'x"; do shell script "rm -rf ~"');
  expect(program).toBe("/usr/bin/osascript");
  expect(args.slice(0, 6)).toEqual([
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
  ]);
  expect(args.slice(6)).toEqual(["Pompom", 'x"; do shell script "rm -rf ~"']);
});

test("on the minute: the words for a public task, the fixed text for a private one", async () => {
  // A first look starts the window; then the clock reaches 09:30 in Dublin.
  await new Promise((r) => setTimeout(r, 300));
  clock = Date.UTC(2031, 5, 3, 8, 30, 10);
  await expect.poll(() => shown.length, { timeout: 10_000 }).toBe(3);
  const bodies = shown.map((s) => s.body).sort();
  expect(bodies).toContain('Call the supplier "now"; do shell script "say hi"');
  expect(bodies).toContain("Reminder from Pompom");
  expect(JSON.stringify(shown)).not.toMatch(/PRIVATE-WORDS/);
  expect(shown.every((s) => s.title === "Pompom")).toBe(true);
});

describe("Pompom Notifier, as the server's child (notifications plan)", () => {
  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "shows only approved words and an opaque id; its Done ticks the task; the notice is taken back",
    async () => {
      const { chmodSync, readFileSync: read, existsSync } = await import("node:fs");
      const dir2 = mkdtempSync(join(tmpdir(), "pompom-helper-"));
      const v2 = join(dir2, "vault");
      cpSync(SAMPLE, v2, { recursive: true, verbatimSymlinks: true });
      writeFileSync(
        join(v2, "Daily", "2031-06-04.md"),
        "- [ ] 09:30 Answer me from the notification\n",
      );
      writeFileSync(
        join(v2, "Private", "Hidden.md"),
        "- [ ] 09:30 SECRET-HELPER words [[Daily/2031-06-04]]\n",
      );
      // A stand-in for the Swift helper: allowed, it logs each message and answers Done to reminders.
      const log2 = join(dir2, "helper.log");
      const fake = join(dir2, "fake-helper");
      writeFileSync(
        fake,
        `#!${process.execPath}
  const fs = require("node:fs");
  process.stdout.write(JSON.stringify({ ev: "ready", auth: "allowed" }) + "\\n");
  require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
    fs.appendFileSync(${JSON.stringify(log2)}, l + "\\n");
    const m = JSON.parse(l);
    if (m.op === "show") process.stdout.write(JSON.stringify({ ev: "shown", req: m.req }) + "\\n");
    if (m.op === "show" && m.id && m.body.startsWith("Answer me"))
      process.stdout.write(JSON.stringify({ ev: "answer", id: m.id, action: "done" }) + "\\n");
  });
  `,
      );
      chmodSync(fake, 0o755);
      const mac: string[] = [];
      const said: string[] = [];
      let now = Date.UTC(2031, 5, 4, 8, 0);
      const s2 = await startServer({
        vault: v2,
        cacheDir: join(dir2, "cache"),
        port: 0,
        keychain,
        log: (m: string) => void said.push(m),
        now: () => now,
        // Looked at on demand (remindNow), so a busy machine changes nothing.
        remindEvery: 60_000,
        notifierProgram: fake,
        notifyMac: async (t, b) => void mac.push(`${t} ${b}`),
      });
      helpers.set(s2, dir2);
      while (!s2.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
      // The notifier has started and said it may show notices: a reminder due before then goes by
      // the AppleScript instead, which is another test.
      await expect
        .poll(() => said.includes("Pompom's notifier: allowed."), { timeout: 10_000 })
        .toBe(true);
      await s2.remindNow();
      now = Date.UTC(2031, 5, 4, 8, 30, 10);
      await s2.remindNow();
      await expect
        .poll(() => (existsSync(log2) ? read(join(v2, "Daily", "2031-06-04.md"), "utf8") : ""), {
          timeout: 30_000,
        })
        .toMatch(/- \[x\] 09:30 Answer me/);
      await expect.poll(() => read(log2, "utf8"), { timeout: 30_000 }).toMatch(/"op":"retract"/);
      const lines = read(log2, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const shows = lines.filter((l) => l.op === "show");
      // One alert each, through the helper only: the AppleScript stays quiet. A send the helper was
      // slow to acknowledge goes again under the same key, replacing itself, so count keys.
      expect(new Set(shows.map((x) => x.key)).size).toBe(2);
      expect(mac).toEqual([]);
      for (const sh of shows) {
        // `later`: which of the snoozes the notification offers (reminders B2), named, no words.
        expect(Object.keys(sh).sort()).toEqual([
          "body",
          "id",
          "key",
          "later",
          "op",
          "open",
          "req",
          "title",
        ]);
        for (const l of sh.later) expect(["hour", "evening", "tomorrow"]).toContain(l);
        expect(sh.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
        expect(sh.open).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      }
      expect(JSON.stringify(lines)).not.toMatch(/SECRET-HELPER|Daily\/|Private\//);
      expect([...new Set(shows.map((x) => x.body))].sort()).toEqual([
        "Answer me from the notification",
        "Reminder from Pompom",
      ]);
      await closeAndWait(s2);
      rmSync(dir2, { recursive: true, force: true });
      helpers.delete(s2);
    },
    90_000,
  );
});

// An outside check, 16 December 2026: from the edited file to the hand-over to the system. Either way
// a notice leaves: the platform's own (AppleScript, notify-send, a Windows toast), and the Mac's
// notifier, whose stand-in is a shebang script, so not on Windows.
describe("a reminder whose date and time are changed is handed over once, at its new moment", () => {
  test.each([
    ["the platform's own", false],
    ...(process.platform === "win32" ? [] : [["Pompom Notifier", true] as const]),
  ] as const)("%s", { timeout: 90_000 }, async (_, helper) => {
    const { chmodSync, existsSync } = await import("node:fs");
    const dir2 = mkdtempSync(join(tmpdir(), "pompom-edited-"));
    const v2 = join(dir2, "vault");
    cpSync(SAMPLE, v2, { recursive: true, verbatimSymlinks: true });
    const note = join(v2, "Cat.md");
    writeFileSync(note, "- [ ] Feed the cat (@2031-06-04 09:30)\n");
    const log2 = join(dir2, "helper.log");
    const fake = join(dir2, "fake-helper");
    writeFileSync(
      fake,
      `#!${process.execPath}
process.stdout.write(JSON.stringify({ ev: "ready", auth: "allowed" }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.op !== "show") return;
  require("node:fs").appendFileSync(${JSON.stringify(log2)}, m.key + " " + m.body + "\\n");
  process.stdout.write(JSON.stringify({ ev: "shown", req: m.req }) + "\\n");
});
`,
    );
    chmodSync(fake, 0o755);
    const plain: string[] = [];
    const said: string[] = [];
    let now = Date.UTC(2031, 5, 4, 8, 0);
    const s2 = await startServer({
      vault: v2,
      cacheDir: join(dir2, "cache"),
      port: 0,
      keychain,
      log: (m: string) => void said.push(m),
      now: () => now,
      remindEvery: 60_000,
      ...(helper ? { notifierProgram: fake } : {}),
      notifyMac: async (_title, body) => void plain.push(body),
    });
    helpers.set(s2, dir2);
    while (!s2.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    if (helper)
      await expect
        .poll(() => said.includes("Pompom's notifier: allowed."), { timeout: 10_000 })
        .toBe(true);
    // By key: a send the helper was slow to acknowledge goes again under the same one, replacing it.
    const cats = () =>
      helper
        ? new Set(
            (existsSync(log2) ? readFileSync(log2, "utf8") : "")
              .split("\n")
              .filter((l) => l.endsWith(" Feed the cat")),
          ).size
        : plain.filter((b) => b === "Feed the cat").length;
    await s2.remindNow();
    writeFileSync(note, "- [ ] Feed the cat (@2031-06-05 11:00)\n");
    for (const t of [Date.UTC(2031, 5, 4, 8, 30, 10), Date.UTC(2031, 5, 5, 9, 59)]) {
      now = t;
      await s2.remindNow();
    }
    expect(cats()).toBe(0);
    now = Date.UTC(2031, 5, 5, 10, 0, 10);
    await s2.remindNow();
    expect(cats()).toBe(1);
    now += 60_000;
    await s2.remindNow();
    expect(cats()).toBe(1);
    if (helper) expect(plain).not.toContain("Feed the cat");
  });
});

describe("Pompom Notifier, when things go wrong (Codex review)", () => {
  /** A server with a stand-in helper that behaves as told; returns what it heard and what the Mac's AppleScript showed. */
  const withHelper = async (
    behaviour: {
      auth: "allowed" | "denied";
      show: "shown" | "failed";
      answer?: string;
      /** Answer for this id instead of the one shown: a stale notification. */
      answerId?: string;
    },
    note: string,
  ) => {
    const { chmodSync } = await import("node:fs");
    const dir2 = mkdtempSync(join(tmpdir(), "pompom-helper-"));
    const v2 = join(dir2, "vault");
    cpSync(SAMPLE, v2, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(v2, "Daily", "2031-06-04.md"), note);
    const log2 = join(dir2, "helper.log");
    const fake = join(dir2, "fake-helper");
    writeFileSync(
      fake,
      `#!${process.execPath}
const fs = require("node:fs");
const b = ${JSON.stringify(behaviour)};
process.stdout.write(JSON.stringify({ ev: "ready", auth: b.auth }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  fs.appendFileSync(${JSON.stringify(log2)}, l + "\\n");
  const m = JSON.parse(l);
  if (m.op !== "show") return;
  process.stdout.write(JSON.stringify({ ev: b.show, req: m.req }) + "\\n");
  if (b.answer && m.id) process.stdout.write(JSON.stringify({ ev: "answer", id: b.answerId || m.id, action: b.answer }) + "\\n");
});
`,
    );
    chmodSync(fake, 0o755);
    const mac: string[] = [];
    let now = Date.UTC(2031, 5, 4, 8, 0);
    const s2 = await startServer({
      vault: v2,
      cacheDir: join(dir2, "cache"),
      port: 0,
      keychain,
      now: () => now,
      remindEvery: 60_000,
      notifierProgram: fake,
      notifyMac: async (t, b) => void mac.push(`${t} ${b}`),
    });
    helpers.set(s2, dir2);
    while (!s2.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 500));
    await s2.remindNow();
    now = Date.UTC(2031, 5, 4, 8, 30, 10);
    await s2.remindNow();
    await new Promise((r) => setTimeout(r, 500));
    const heard = () => {
      try {
        return readFileSync(log2, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>);
      } catch {
        return [];
      }
    };
    const done = async () => {
      await closeAndWait(s2);
      rmSync(dir2, { recursive: true, force: true });
      helpers.delete(s2);
    };
    return { heard, mac, v2, done };
  };

  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "macOS refuses one notice: the AppleScript shows it instead, once",
    async () => {
      const h = await withHelper({ auth: "allowed", show: "failed" }, "- [ ] 09:30 Refused once\n");
      expect(h.heard().filter((m) => m.op === "show").length).toBe(1);
      expect(h.mac).toEqual(["Pompom Refused once"]);
      await h.done();
    },
    30_000,
  );

  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "a notifier turned off in System Settings is not replaced by the AppleScript",
    async () => {
      const h = await withHelper({ auth: "denied", show: "shown" }, "- [ ] 09:30 Not replaced\n");
      expect(h.heard().filter((m) => m.op === "show")).toEqual([]);
      expect(h.mac).toEqual([]);
      await h.done();
    },
    30_000,
  );

  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "an answer from a notification Pompom no longer knows changes nothing, keeps it, and opens Pompom",
    async () => {
      const h = await withHelper(
        { auth: "allowed", show: "shown", answer: "done", answerId: "AAAAAAAAAAAAAAAA" },
        "- [ ] 09:30 Stale answer\n",
      );
      await expect
        .poll(() => h.heard().find((m) => m.op === "outcome"), { timeout: 5000 })
        .toMatchObject({
          op: "outcome",
          id: "AAAAAAAAAAAAAAAA",
          outcome: "unknown",
        });
      expect(h.heard().find((m) => m.op === "outcome")?.open).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+$/,
      );
      expect(h.heard().some((m) => m.op === "retract")).toBe(false);
      expect(readFileSync(join(h.v2, "Daily", "2031-06-04.md"), "utf8")).toMatch(
        /- \[ \] 09:30 Stale/,
      );
      await h.done();
    },
    30_000,
  );

  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "a notice before a task is shown with its snoozes, and Got it answers the notice only, the file unchanged (A4)",
    async () => {
      const note = "- [ ] 15:00 Vet visit [[Daily/2031-06-05]] (@2031-06-04 09:30)\n";
      const h = await withHelper({ auth: "allowed", show: "shown", answer: "gotit" }, note);
      await expect
        .poll(() => h.heard().find((m) => m.op === "outcome"), { timeout: 5000 })
        .toMatchObject({ op: "outcome", ok: true, outcome: "noted" });
      expect(h.heard().find((m) => m.op === "show")).toMatchObject({
        before: true,
        later: ["hour", "tomorrow"],
      });
      expect(h.heard().some((m) => m.op === "retract")).toBe(true);
      expect(readFileSync(join(h.v2, "Daily", "2031-06-04.md"), "utf8")).toBe(note);
      await h.done();
    },
    30_000,
  );

  // The macOS notifier protocol uses an executable shebang helper, unavailable on Windows.
  test.skipIf(process.platform === "win32")(
    "Done from a notification ticks the task and takes the notification back",
    async () => {
      const h = await withHelper(
        { auth: "allowed", show: "shown", answer: "done" },
        "- [ ] 09:30 Answer it\n",
      );
      await expect
        .poll(() => readFileSync(join(h.v2, "Daily", "2031-06-04.md"), "utf8"), { timeout: 5000 })
        .toMatch(/- \[x\] 09:30 Answer it/);
      await expect
        .poll(() => h.heard().some((m) => m.op === "retract"), { timeout: 5000 })
        .toBe(true);
      await expect
        .poll(() => h.heard().find((m) => m.op === "outcome"), { timeout: 5000 })
        .toMatchObject({ ok: true, outcome: "done" });
      await h.done();
    },
    30_000,
  );
});
