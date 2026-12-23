// Moving to a new version: noticed through the stable path, done only when nothing is running,
// nothing was written lately and no tab holds unsaved words, after a checked copy of the records.

import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";
import { watchForUpdate } from "./update.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const started: Parameters<typeof closeAndWait>[0][] = [];
const work = mkdtempSync(join(tmpdir(), "pompom-update-"));
afterAll(async () => {
  for (const server of started) await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** A stable link to one version's program, as Homebrew's bin link is. */
function install(name: string) {
  const versions = join(work, name);
  for (const v of ["1", "2"]) {
    mkdirSync(join(versions, v, "bin"), { recursive: true });
    // A real file: Ubuntu's /bin/sh is a link to dash, which cpSync copies as a link.
    copyFileSync("/bin/sh", join(versions, v, "bin", "pompom"));
  }
  const link = join(versions, "pompom");
  symlinkSync(join(versions, "1", "bin", "pompom"), link);
  const upgrade = () => {
    rmSync(link);
    symlinkSync(join(versions, "2", "bin", "pompom"), link);
  };
  return { link, upgrade };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("watching the stable path on Windows, where `current.txt` names the version", () => {
  it("sees the move when the pointer changes, though the path through `current` never exists", async () => {
    const root = join(work, "win-pointer");
    for (const v of ["1", "2"])
      mkdirSync(join(root, "versions", v, "libexec"), { recursive: true });
    for (const v of ["1", "2"]) writeFileSync(join(root, "versions", v, "libexec", "node.exe"), "");
    writeFileSync(join(root, "current.txt"), "1\r\n");
    const realPlatform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const steps: string[] = [];
      const stop = watchForUpdate(
        { program: join(root, "current", "libexec", "node.exe"), restart: true, everyMs: 20 },
        {
          busy: () => null,
          hold: () => {},
          prepare: async () => {},
          move: (reason) => steps.push(reason),
          log: () => {},
        },
      );
      await tick(100);
      expect(steps).toEqual([]);
      writeFileSync(join(root, "current.txt"), "2\r\n");
      await tick(250);
      stop();
      expect(steps).toEqual(["A new version of Pompom is installed. Restarting into it."]);
    } finally {
      Object.defineProperty(process, "platform", realPlatform);
    }
  });
});

// Unix fixtures (a copy of /bin/sh behind a symlink), as below; never run on Windows (Codex).
describe.skipIf(process.platform === "win32")(
  "the program changed while the records are copied (outside review, 7 December 2026)",
  () => {
    it("an update put back during the copy is not restarted into, and a later one that holds is", async () => {
      const { link, upgrade } = install("changed-put-back");
      const versions = join(link, "..");
      const holds: boolean[] = [];
      const moves: string[] = [];
      let copies = 0;
      const stop = watchForUpdate(
        { program: link, restart: true, everyMs: 20 },
        {
          busy: () => null,
          hold: (on) => holds.push(on),
          prepare: async () => {
            copies++;
            if (copies === 1) {
              rmSync(link);
              symlinkSync(join(versions, "1", "bin", "pompom"), link);
            }
          },
          move: (reason) => {
            moves.push(reason);
          },
          log: () => {},
        },
      );
      upgrade();
      await tick(300);
      expect(moves).toEqual([]);
      // New work was held for the copy and let go again.
      expect(holds).toEqual([true, false]);
      upgrade();
      await tick(300);
      expect(moves).toEqual(["A new version of Pompom is installed. Restarting into it."]);
      stop();
    });

    it("the program taken away during the copy stops as for a removal, never as an update", async () => {
      // A program gone for good is a removal: the server stops so its launcher removes the login
      // service (service/launcher.ts). It is said as that, and only once the absence has held.
      const { link, upgrade } = install("changed-taken-away");
      const holds: boolean[] = [];
      const moves: string[] = [];
      let copies = 0;
      const stop = watchForUpdate(
        { program: link, restart: true, everyMs: 20 },
        {
          busy: () => null,
          hold: (on) => holds.push(on),
          prepare: async () => {
            copies++;
            if (copies === 1) rmSync(link);
          },
          move: (reason) => {
            moves.push(reason);
          },
          log: () => {},
        },
      );
      upgrade();
      await tick(400);
      expect(moves).toEqual([`Pompom is no longer at ${link}. Restarting into it.`]);
      expect(holds.slice(0, 2)).toEqual([true, false]);
      stop();
    });
  },
);

// These Mac or Linux updater fixtures execute Unix shell programs, never run on Windows.
describe.skipIf(process.platform === "win32")("watching the stable path", () => {
  it("moves once the change has held and nothing is busy, after the copy", async () => {
    const { link, upgrade } = install("watch");
    const said: string[] = [];
    const steps: string[] = [];
    let busy: string | null = "the command running now has finished";
    const stop = watchForUpdate(
      { program: link, restart: true, everyMs: 20 },
      {
        busy: () => busy,
        hold: (on) => steps.push(on ? "hold" : "let go"),
        prepare: async () => {
          steps.push("copy");
        },
        move: (reason) => steps.push(reason),
        log: (m) => said.push(m),
      },
    );
    await tick(100);
    expect(steps).toEqual([]);
    upgrade();
    await tick(150);
    // Waiting, and said once.
    expect(steps).toEqual([]);
    expect(said).toEqual([
      "A new version of Pompom is installed. Pompom moves to it once the command running now has finished.",
    ]);
    busy = null;
    await tick(150);
    expect(steps).toEqual([
      "hold",
      "copy",
      "A new version of Pompom is installed. Restarting into it.",
    ]);
    stop();
  });

  it("started by hand, only says so", async () => {
    const { link, upgrade } = install("by-hand");
    const said: string[] = [];
    let moved = false;
    const stop = watchForUpdate(
      { program: link, restart: false, everyMs: 20 },
      {
        busy: () => null,
        hold: () => {},
        prepare: async () => {},
        move: () => {
          moved = true;
        },
        log: (m) => said.push(m),
      },
    );
    upgrade();
    await tick(200);
    expect(moved).toBe(false);
    expect(said).toEqual(["A new version of Pompom is installed. Restart pompom serve to use it."]);
    stop();
  });

  it("stays, and tries again, when the copy of the records fails", async () => {
    const { link, upgrade } = install("copy-fails");
    const said: string[] = [];
    let tries = 0;
    let moved = false;
    const holds: boolean[] = [];
    const stop = watchForUpdate(
      { program: link, restart: true, everyMs: 20, retryMs: 60 },
      {
        busy: () => null,
        hold: (on) => holds.push(on),
        prepare: async () => {
          tries++;
          if (tries < 3) throw new Error("disk full");
        },
        move: () => {
          moved = true;
        },
        log: (m) => said.push(m),
      },
    );
    upgrade();
    await tick(600);
    expect(tries).toBe(3);
    expect(moved).toBe(true);
    // New work held for each try, and let go again after a failed one.
    expect(holds).toEqual([true, false, true, false, true]);
    expect(said[0]).toMatch(/failed \(Error\); staying on this version for now/);
    stop();
  });
});

// These Mac or Linux updater fixtures execute Unix shell programs, never run on Windows.
describe.skipIf(process.platform === "win32")("the server moving to a new version", () => {
  let server: RunningServer;

  it("waits for a tab's unsaved words and a quiet spell, then holds new work, copies the records and stops", async () => {
    const { link, upgrade } = install("server");
    const vault = join(work, "vault");
    cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
    const cache = join(work, "cache");
    server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: cache,
      port: 0,
      update: { program: link, restart: true, everyMs: 30 },
      updateQuietMs: 1500,
    });
    // A signed-in tab on the feed, which says it holds unsaved words.
    const url = new URL(server.signInUrl());
    const page = await new Promise<{ cookie: string; header: string }>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: url.pathname + url.search,
          headers: { host: `127.0.0.1:${server.port}` },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () =>
            resolve({
              cookie: String(res.headers["set-cookie"]).split(";")[0] as string,
              header: /<meta name="pompom-header" content="([^"]+)">/.exec(body)?.[1] ?? "",
            }),
          );
        },
      )
        .on("error", reject)
        .end();
    });
    const connect = () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", page.header], {
          headers: { origin: `http://127.0.0.1:${server.port}`, cookie: page.cookie },
        });
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      });
    const first = await connect();
    first.send(JSON.stringify({ unsaved: true, tab: "t1" }));
    const call = (command: string, input: unknown) =>
      new Promise<number>((resolve, reject) => {
        const body = JSON.stringify(input);
        request(
          {
            host: "127.0.0.1",
            port: server.port,
            path: `/api/${command.split(" ").join("/")}`,
            method: "POST",
            headers: {
              host: `127.0.0.1:${server.port}`,
              cookie: page.cookie,
              "x-pompom-session": page.header,
              "content-type": "application/json",
            },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        )
          .on("error", reject)
          .end(body);
      });
    // Something written: the move waits for a quiet spell after it.
    // Timed from before the call: the server counts the quiet spell from its own write, which can
    // be a few milliseconds before the reply reaches the test.
    const wrote = Date.now();
    expect(await call("note new", { name: "Written just now" })).toBe(200);
    let lost: string | undefined;
    void server.lost.then((r) => {
      lost = r;
    });
    await tick(100);
    upgrade();
    await tick(200);
    // The tab's connection drops while its words are unsaved: still held (Codex).
    first.close();
    await tick(400);
    expect(lost).toBeUndefined();
    // It comes back and says they are saved.
    const tab = await connect();
    tab.send(JSON.stringify({ unsaved: false, tab: "t1" }));
    const end = Date.now() + 10_000;
    while (!lost && Date.now() < end) await tick(50);
    expect(lost).toBe("A new version of Pompom is installed. Restarting into it.");
    expect(Date.now() - wrote).toBeGreaterThanOrEqual(1500);
    // Held from the copy on: nothing new starts.
    expect(await call("note new", { name: "Too late" })).toBe(503);
    // The copy is there, owner-only, and opens whole.
    const copies = readdirSync(join(cache, "updates"));
    expect(copies).toHaveLength(1);
    const copy = new Database(join(cache, "updates", copies[0] as string), { readonly: true });
    expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    copy.close();
    tab.close();
    started.push(server);
    await closeAndWait(server);
  }, 60_000);
});
