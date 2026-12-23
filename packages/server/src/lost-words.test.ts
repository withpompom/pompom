// Hunt W, lost words (docs/hunts-plan.md), at the server: one note saved from two places at once
// (the screen and the terminal, two tabs), conflict copies of the kind a sync tool makes beside a
// note being edited, and another app replacing the file between saves. Each attack ends with the
// same question, asked of the file, the recent saves and history together: is every save Pompom
// said it made, and every version it wrote over, still there to be had back?

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer } from "@pompom/core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { Records, sha256 } from "../../core/src/write/records.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-lost-words-"));
const vault = join(work, "vault");
const cache = join(work, "cache");
const aside = join(work, "aside");
let server: RunningServer;

interface Tab {
  cookie: string;
  header: string;
}
type Answer = { status: number; json: Record<string, unknown> };

function raw(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path,
          method: init.method ?? "GET",
          headers: { host: `127.0.0.1:${server.port}`, ...init.headers },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      req.on("error", reject);
      if (init.body) req.write(init.body);
      req.end();
    },
  );
}

/** A browser tab of its own, signed in as `pompom serve` signs one in. */
async function tab(): Promise<Tab> {
  const link = new URL(server.signInUrl());
  const r = await raw(link.pathname + link.search, {});
  const header = /<meta name="pompom-header" content="([^"]+)">/.exec(r.body)?.[1] ?? "";
  return { cookie: String(r.headers["set-cookie"] ?? "").split(";")[0] as string, header };
}

/** The screen's way in: the page's own request, as the editor saves. */
async function screen(t: Tab, command: string, input: unknown): Promise<Answer> {
  const r = await raw(`/api/${command}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: t.cookie,
      "x-pompom-session": t.header,
    },
    body: JSON.stringify(input),
  });
  return { status: r.status, json: JSON.parse(r.body) };
}

/** The terminal's way in: `pompom` routed through the running server (rule 4). */
async function terminal(command: string, input: unknown): Promise<Answer> {
  const r = await askServer(server.socket, "POST", `/api/${command}`, input, 20_000);
  return { status: r.status, json: r.json as Record<string, unknown> };
}

const hash = (text: string) => sha256(Buffer.from(text, "utf8"));
const disk = (path: string) => readFileSync(join(vault, path), "utf8");
let n = 0;
/**
 * Another app's save, as a sync tool makes it: a whole new file renamed over the old one. On Windows
 * a file being read (by Pompom, git or the virus checker) refuses a rename over it for a moment, and
 * a sync tool tries again, as Pompom's own writer does (platform heldCodes): so does this one, for up
 * to 2 seconds (refused on 16-26 Windows runs, seeds 23 and 24).
 */
async function anotherApp(path: string, text: string) {
  const tmp = join(aside, `sync-${n++}`);
  writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try {
      renameSync(tmp, join(vault, path));
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(code) || i >= 40)
        throw error;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/**
 * Every version of anything that can be had back once the server has stopped, by hash: the files
 * as they are, the recent saves and the saves waiting for a checkpoint (Pompom's records), and
 * every file of every checkpoint (git).
 */
function recoverable(paths: string[]): Set<string> {
  const have = new Set<string>();
  for (const p of paths) {
    try {
      have.add(sha256(readFileSync(join(vault, p))));
    } catch {
      // Not there now.
    }
  }
  const records = new Records(cache);
  try {
    for (const p of paths) for (const v of records.versions(p)) if (v.hash) have.add(v.hash);
    for (const d of records.due()) {
      if (d.hash) have.add(d.hash);
      if (d.pending) have.add(d.pending);
    }
  } finally {
    records.close();
  }
  const git = (args: string[]) =>
    spawnSync("git", ["--git-dir", join(vault, ".git"), ...args], {
      encoding: "buffer",
      maxBuffer: 256 * 1024 * 1024,
    });
  const objects = git(["rev-list", "--all", "--objects"]).stdout.toString("utf8");
  const ids = objects
    .split("\n")
    .filter((l) => l.includes(" ") && l.endsWith(".md"))
    .map((l) => l.slice(0, l.indexOf(" ")));
  for (const id of new Set(ids)) {
    const blob = git(["cat-file", "blob", id]);
    if (blob.status === 0) have.add(sha256(blob.stdout));
  }
  return have;
}

async function start() {
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: cache,
    port: 0,
    spawnBrowser: () => {},
    log: () => {},
  });
  await server.historyReady;
}

/** Stop the server once history holds what is due, as leaving a note and stopping Pompom do. */
async function stop() {
  await server.history.flushDue();
  await closeAndWait(server);
}

beforeAll(async () => {
  mkdirSync(vault, { recursive: true });
  mkdirSync(aside, { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: w0rd5hntw2k2zzzz\nprivate_tags: []\n");
  // The terminal may see Private notes here, as the user would allow in Settings.
  setGrant("w0rd5hntw2k2zzzz", "cli", true);
  await start();
}, 60_000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** A tiny generator with a seed, so a failing order of events can be run again. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("one note saved from two places at once", () => {
  test("two tabs and the terminal saving together: one whole version wins each time, and every save said to be made can be had back", async () => {
    const path = "Both.md";
    writeFileSync(join(vault, path), "# Both\n\nStart.\n");
    const a = await tab();
    const b = await tab();
    /** Every save Pompom answered as made, and the version each said it replaced. */
    const made: { who: string; hash: string }[] = [];
    let bothWon = 0;
    let conflicts = 0;
    for (let i = 0; i < 40; i++) {
      // Both tabs read the same version, each types its own words, and the terminal adds a
      // paragraph: all three are sent before any is answered.
      const read = disk(path);
      const expected = hash(read);
      const mine = (who: string) => `${read}\n${who} wrote line ${i} here.\n`;
      const [ra, rb, rt] = await Promise.all([
        screen(a, "note/write", { note: path, text: mine("Tab A"), expected }),
        screen(b, "note/write", { note: path, text: mine("Tab B"), expected }),
        terminal("note/append", { note: path, text: `The terminal added paragraph ${i}.` }),
      ]);
      const tabs = [ra, rb];
      for (const [who, r] of [
        ["Tab A", ra],
        ["Tab B", rb],
        ["terminal", rt],
      ] as const) {
        if (r.status === 200) made.push({ who, hash: r.json.hash as string });
        else {
          // Refused whole: a conflict, said as one, never a half-made save.
          expect(r.status, JSON.stringify(r.json)).toBe(409);
          conflicts++;
        }
      }
      // Both tabs read one version: at most one of them may write over it.
      if (tabs.every((r) => r.status === 200)) bothWon++;
      // A tab's save answered as made holds that tab's words whole (its hash is its text's).
      if (ra.status === 200) expect(ra.json.hash).toBe(hash(mine("Tab A")));
      if (rb.status === 200) expect(rb.json.hash).toBe(hash(mine("Tab B")));
      // The file is one of the three whole results, never a mixture.
      expect(made.map((m) => m.hash)).toContain(hash(disk(path)));
    }
    expect(bothWon).toBe(0);
    expect(conflicts).toBeGreaterThan(0);
    await stop();
    const have = recoverable([path]);
    const lost = made.filter((m) => !have.has(m.hash));
    await start();
    expect(lost).toEqual([]);
    expect(made.length).toBeGreaterThanOrEqual(40);
  }, 120_000);

  test.each([11, 23, 47])(
    "saves from the screen, the terminal and another app in a random order (seed %i): nothing Pompom saved or wrote over is lost",
    async (seed) => {
      const rand = seeded(seed);
      const path = `Mixed ${seed}.md`;
      writeFileSync(join(vault, path), `# Mixed ${seed}\n\nStart.\n`);
      const a = await tab();
      /** What the screen last read, as an editor holds it between saves. */
      let held = disk(path);
      const made: { step: number; who: string; hash: string }[] = [];
      /** Versions Pompom wrote over: each was on disk at the moment a save of Pompom's replaced it. */
      const replaced: { step: number; hash: string }[] = [];
      const pending: Promise<void>[] = [];
      for (let step = 0; step < 120; step++) {
        const roll = rand();
        if (roll < 0.4) {
          // The screen saves over the version it holds, without waiting for the answer.
          const text = `${held}\nScreen, step ${step}.\n`;
          const expected = hash(held);
          pending.push(
            screen(a, "note/write", { note: path, text, expected }).then((r) => {
              if (r.status === 200) {
                made.push({ step, who: "screen", hash: r.json.hash as string });
                replaced.push({ step, hash: expected });
              } else expect(r.status, JSON.stringify(r.json)).toBe(409);
            }),
          );
          // An editor takes its own save as its next base only once answered; a second save sent
          // meanwhile names the old version and is refused. Half the time it reads again first.
          if (rand() < 0.5) {
            await Promise.all(pending.splice(0));
            held = disk(path);
          }
        } else if (roll < 0.7) {
          pending.push(
            terminal("note/append", { note: path, text: `Terminal, step ${step}.` }).then((r) => {
              // Refused only as a conflict (another app's save landed between its read and write).
              if (r.status === 200)
                made.push({ step, who: "terminal", hash: r.json.hash as string });
              else expect(r.status, JSON.stringify(r.json)).toBe(409);
            }),
          );
        } else if (roll < 0.85) {
          // Another app saves its own version over whatever is there, as a sync does.
          await anotherApp(path, `# Mixed ${seed}\n\nAnother app, step ${step}.\n`);
        } else {
          await Promise.all(pending.splice(0));
          held = disk(path);
        }
      }
      await Promise.all(pending);
      expect(made.length).toBeGreaterThan(10);
      await stop();
      const have = recoverable([path]);
      const lostSaves = made.filter((m) => !have.has(m.hash));
      const lostReplaced = replaced.filter((m) => !have.has(m.hash));
      await start();
      expect({ lostSaves, lostReplaced }).toEqual({ lostSaves: [], lostReplaced: [] });
    },
    120_000,
  );
});

describe("conflict copies beside a note being edited", () => {
  test("a copy appearing beside the note (Note 2.md, Note (conflicted copy).md) changes nothing of the note or its save", async () => {
    const path = "Plan.md";
    writeFileSync(join(vault, path), "# Plan\n\nThe plan so far.\n");
    const a = await tab();
    const read = disk(path);
    // While the screen holds unsaved words, a sync leaves the other computer's version beside it.
    writeFileSync(join(vault, "Plan 2.md"), "# Plan\n\nThe plan from the other computer.\n");
    writeFileSync(
      join(vault, "Plan (conflicted copy 2026-11-14).md"),
      "# Plan\n\nThe plan from a third computer.\n",
    );
    const mine = `${read}\nWords typed here meanwhile.\n`;
    const r = await screen(a, "note/write", { note: path, text: mine, expected: hash(read) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(disk(path)).toBe(mine);
    expect(disk("Plan 2.md")).toBe("# Plan\n\nThe plan from the other computer.\n");
    expect(disk("Plan (conflicted copy 2026-11-14).md")).toBe(
      "# Plan\n\nThe plan from a third computer.\n",
    );
    // The terminal, naming the note by its title, still reaches the note and neither copy.
    const t = await terminal("note/append", { note: "Plan.md", text: "From the terminal." });
    expect(t.status, JSON.stringify(t.json)).toBe(200);
    expect(disk(path)).toContain("Words typed here meanwhile.");
    expect(disk(path)).toContain("From the terminal.");
    expect(disk("Plan 2.md")).not.toContain("From the terminal.");
  }, 60_000);

  test("a sync that moves the note aside as a conflicted copy and puts another version in its place: the screen's save is refused, and all three versions can be had", async () => {
    const path = "Trip.md";
    writeFileSync(join(vault, path), "# Trip\n\nBook the train.\n");
    const a = await tab();
    // Saved once from the screen, so the version the sync moves aside is a save of Pompom's.
    const first = "# Trip\n\nBook the train. And the hotel.\n";
    const saved = await screen(a, "note/write", {
      note: path,
      text: first,
      expected: hash(disk(path)),
    });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    // The sync: this computer's file becomes the conflicted copy, the other computer's takes its name.
    const copy = "Trip (conflicted copy).md";
    renameSync(join(vault, path), join(vault, copy));
    const theirs = "# Trip\n\nBook the ferry instead.\n";
    await anotherApp(path, theirs);
    // The screen, still holding its own save with more words typed, saves again.
    const mine = "# Trip\n\nBook the train. And the hotel. And a taxi.\n";
    const r = await screen(a, "note/write", { note: path, text: mine, expected: hash(first) });
    expect(r.status, JSON.stringify(r.json)).toBe(409);
    expect(disk(path)).toBe(theirs);
    expect(disk(copy)).toBe(first);
    // The screen's unsaved words can be set aside in recent saves, as leaving the note does.
    const kept = await screen(a, "note/keep", { note: path, text: mine, why: "unsaved" });
    expect(kept.status, JSON.stringify(kept.json)).toBe(200);
    // Keep my version: saved over theirs once read, and theirs is kept.
    const again = await screen(a, "note/write", { note: path, text: mine, expected: hash(theirs) });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    await stop();
    const have = recoverable([path, copy]);
    await start();
    expect([first, theirs, mine].filter((t) => !have.has(hash(t)))).toEqual([]);
  }, 60_000);

  test("the note taken away by a sync while the screen holds unsaved words: the save is refused and the words can still be set aside", async () => {
    const path = "Gone.md";
    writeFileSync(join(vault, path), "# Gone\n\nHere a moment ago.\n");
    const a = await tab();
    const read = disk(path);
    // Known to Pompom first, as a note open on the screen is.
    await expect
      .poll(async () => (await screen(a, "render", { note: path, target: "app" })).status, {
        timeout: 20_000,
      })
      .toBe(200);
    renameSync(join(vault, path), join(vault, "Gone (conflicted copy).md"));
    const mine = `${read}\nWords typed just before it went.\n`;
    const r = await screen(a, "note/write", { note: path, text: mine, expected: hash(read) });
    // Refused, as gone or as changed: never made anew at the old name without being asked.
    expect([404, 409], JSON.stringify(r.json)).toContain(r.status);
    expect(() => disk(path)).toThrow();
    // Leaving the note sets its unsaved words aside in recent saves on the Mac (LiveEditor's
    // close): the words must be somewhere other than this browser's own storage.
    const kept = await screen(a, "note/keep", { note: path, text: mine, why: "unsaved" });
    await stop();
    const have = recoverable([path, "Gone (conflicted copy).md"]);
    await start();
    expect({ status: kept.status, kept: have.has(hash(mine)) }).toEqual({
      status: 200,
      kept: true,
    });
  }, 60_000);

  /** Whether Pompom's index still lists a note at this path (the look every command by name takes). */
  const listed = async (t: Tab, path: string) =>
    (await screen(t, "links", { note: path, mentions: false })).status === 200;
  /** A path's recent saves, as `history list` gives them for a note that is there or gone. */
  const recentSaves = async (path: string) => {
    const list = await terminal("history/list", { note: path });
    const rows = ((list.json.versions as { id: number; reason: string }[] | undefined) ?? []).map(
      async (v) => ({
        reason: v.reason,
        text: ((await terminal("history/show", { id: v.id })).json.text as string | null) ?? "",
      }),
    );
    return Promise.all(rows);
  };

  test("the note deleted by another app, and Pompom has noticed: the words typed can still be set aside, and found under its name", async () => {
    const path = "Noticed.md";
    writeFileSync(join(vault, path), "# Noticed\n\nHere a moment ago.\n");
    const a = await tab();
    const read = disk(path);
    await expect.poll(() => listed(a, path), { timeout: 20_000 }).toBe(true);
    rmSync(join(vault, path));
    await expect.poll(() => listed(a, path), { timeout: 20_000 }).toBe(false);
    const mine = `${read}\nWords typed just before it went.\n`;
    const r = await screen(a, "note/write", { note: path, text: mine, expected: hash(read) });
    expect([404, 409], JSON.stringify(r.json)).toContain(r.status);
    expect(() => disk(path)).toThrow();
    // The editor's last resort as the note closes (LiveEditor: `note keep`, why unsaved).
    const kept = await screen(a, "note/keep", { note: path, text: mine, why: "unsaved" });
    expect(kept.status, JSON.stringify(kept.json)).toBe(200);
    expect(await recentSaves(path)).toContainEqual({ reason: "Typed but not saved", text: mine });
  }, 90_000);

  test("the note renamed from the terminal while the screen holds unsaved words: they can still be set aside, and found under its old name", async () => {
    const path = "Draft plan.md";
    writeFileSync(join(vault, path), "# Draft plan\n\nBefore.\n");
    const a = await tab();
    const read = disk(path);
    await expect.poll(() => listed(a, path), { timeout: 20_000 }).toBe(true);
    const renamed = await terminal("note/rename", { note: path, name: "Final plan" });
    expect(renamed.status, JSON.stringify(renamed.json)).toBe(200);
    await expect.poll(() => listed(a, path), { timeout: 20_000 }).toBe(false);
    const mine = `${read}\nWords typed before the rename.\n`;
    const r = await screen(a, "note/write", { note: path, text: mine, expected: hash(read) });
    expect([404, 409], JSON.stringify(r.json)).toContain(r.status);
    // Nothing made anew at the old name, and the renamed note is as the rename left it.
    expect(() => disk(path)).toThrow();
    expect(disk("Final plan.md")).toBe(read);
    const kept = await screen(a, "note/keep", { note: path, text: mine, why: "unsaved" });
    expect(kept.status, JSON.stringify(kept.json)).toBe(200);
    expect(await recentSaves(path)).toContainEqual({ reason: "Typed but not saved", text: mine });
  }, 90_000);

  test("the note gone while a note of the same name lives in a folder: its words are kept under its own path, never the other note's", async () => {
    mkdirSync(join(vault, "Projects"), { recursive: true });
    writeFileSync(join(vault, "Projects", "Ideas.md"), "# Ideas\n\nThe project's ideas.\n");
    const path = "Ideas.md";
    writeFileSync(join(vault, path), "# Ideas\n\nMine.\n");
    const a = await tab();
    const read = disk(path);
    await expect.poll(() => listed(a, path), { timeout: 20_000 }).toBe(true);
    rmSync(join(vault, path));
    // Gone from the vault's index, the note in Projects still in it: typed in the terminal, the name
    // now finds that one (Codex: a look that answers 404 whatever the index holds proves nothing).
    await expect
      .poll(async () => (await terminal("links", { note: path, mentions: false })).json.note, {
        timeout: 20_000,
      })
      .toBe("Projects/Ideas.md");
    // The page names the note it has open by its path: gone is gone, never the other note.
    expect((await screen(a, "links", { note: path, mentions: false })).status).toBe(404);
    const mine = `${read}\nWords typed before it went.\n`;
    const kept = await screen(a, "note/keep", { note: path, text: mine, why: "unsaved" });
    expect(kept.status, JSON.stringify(kept.json)).toBe(200);
    expect(await recentSaves(path)).toContainEqual({ reason: "Typed but not saved", text: mine });
    expect(await recentSaves("Projects/Ideas.md")).not.toContainEqual(
      expect.objectContaining({ text: mine }),
    );
  }, 90_000);

  test("the note taken away while another note of the same name lives in a folder: the screen's save and its look at the note never reach the other note", async () => {
    mkdirSync(join(vault, "Archive"), { recursive: true });
    const other = "# Budget of last year\n\nAn older budget, kept in the archive.\n";
    writeFileSync(join(vault, "Archive", "Budget.md"), other);
    writeFileSync(join(vault, "Budget.md"), "# Budget\n\nThis year's budget.\n");
    const a = await tab();
    const read = disk("Budget.md");
    const look = () => screen(a, "render", { note: "Budget.md", target: "app" });
    const seen = async () => ((await look()).json.source as { hash?: string } | undefined)?.hash;
    await expect.poll(seen, { timeout: 20_000 }).toBe(hash(read));
    rmSync(join(vault, "Budget.md"));
    // Once Pompom has noticed: the page's look at "Budget.md" is not answered with the archive's.
    await expect.poll(async () => (await look()).status, { timeout: 20_000 }).toBe(404);
    const mine = `${read}\nWords typed just before it went.\n`;
    for (const expected of [hash(read), hash(other)]) {
      // Named by its path, with the hash it read and then, as Keep my version would, with the
      // other note's: neither save may land in the note that only shares its name.
      const r = await screen(a, "note/write", { note: "Budget.md", text: mine, expected });
      expect([404, 409], JSON.stringify(r.json)).toContain(r.status);
      expect(disk("Archive/Budget.md")).toBe(other);
    }
    expect(() => disk("Budget.md")).toThrow();
  }, 90_000);
});
