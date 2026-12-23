// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The time slider as commands: the notes and links on a past day and what changed since, for
// Pompom's own screens (every note, deleted and private ones marked) and for every other route
// (only versions public when saved, of notes shown now, and never reading history itself), with
// the approximate past before history began.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runForClient } from "../privacy/egress.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1, 12);
const at = (day: number) => T0 + day * DAY;
const NOW = at(300);

const git = (args: string[], when = T0) => {
  const date = `@${Math.floor(when / 1000)} +0000`;
  const r = spawnSync("git", args, {
    cwd: vault,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_AUTHOR_NAME: "You",
      GIT_AUTHOR_EMAIL: "a@pompom.invalid",
      GIT_COMMITTER_NAME: "Pompom",
      GIT_COMMITTER_EMAIL: "c@pompom.invalid",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const commit = async (day: number) => {
  git(["add", "-A"], at(day));
  git(["commit", "-q", "-m", `day ${day}`], at(day));
  const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  await c.history().privacy.recordNow(git(["rev-parse", "HEAD"]));
  c.close();
};

async function run(name: string, input: Record<string, unknown>): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}

async function outside(name: string, input: Record<string, unknown>): Promise<any> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await runForClient(command as never, ctx, command.input.parse(input))).output;
}

const paths = (r: { notes: { path: string }[] }) => r.notes.map((n) => n.path);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-graph-past-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  git(["init", "-q", "-b", "main"]);
  put("Old.md", "---\ncreated: 2025-06-01\n---\n# Old\n\n[[A]]\n");
  put("A.md", "# A\n\n[[B]] [[S]]\n");
  put("B.md", "# B\n");
  put("S.md", "---\ntags: [secret]\n---\n# S\n");
  await commit(0);
  put("C.md", "# C\n\n[[A]]\n");
  git(["rm", "-q", "B.md"]);
  await commit(10);
  git(["mv", "C.md", "Sea.md"]);
  await commit(20);
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("graph history", () => {
  it("says when history began without working out a day, and never waits for it to be read", async () => {
    // Not read yet: what is known so far, and that it is being read.
    const first = await run("graph history", {});
    expect(first.reading).toBe(true);
    await run("graph at", { date: "now" });
    const r = await run("graph history", {});
    expect(r).toEqual({ began: at(0), reading: false, through: expect.any(Number) });
  });
});

describe("graph history in the server, a vault saved again and again", () => {
  it("is read, not said to be still reading, when asked just after a save", async () => {
    const own = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    const history = own.history();
    const command = COMMANDS.find((c) => c.name === "graph history");
    if (!command) throw new Error("no graph history");
    const ask = async () => {
      const c = new Context({
        vault,
        cacheDir: join(dir, "cache"),
        now: NOW,
        client: "browser",
        history,
      });
      try {
        return (await command.run(c, command.input.parse({}))) as any;
      } finally {
        c.close();
      }
    };
    await run("graph at", { date: "now" });
    expect((await ask()).reading).toBe(false);
    for (const day of [30, 31, 32]) {
      put(`Saved ${day}.md`, `# Saved ${day}\n`);
      await commit(day);
      // The command gives a refresh only 250 ms before returning reading:true. Wait for that
      // refresh under load, without starting a different command to do its work for it.
      await expect
        .poll(async () => (await ask()).reading, {
          timeout: 10_000,
          message: `after the save of day ${day}`,
        })
        .toBe(false);
      expect((await ask()).through).toBe(at(day));
    }
    own.close();
  });
});

describe("graph at", () => {
  it("shows Pompom's own screens every note of the day, deleted and private ones marked", async () => {
    const r = await run("graph at", { date: "5 January 2026" });
    expect(r.approximate).toBe(false);
    expect(r.began).toBe(at(0));
    expect(paths(r)).toEqual(["A.md", "B.md", "Old.md", "S.md"]);
    expect(r.notes.find((n: any) => n.path === "B.md").now).toBeNull();
    expect(r.notes.find((n: any) => n.path === "S.md").private).toBe(true);
    expect(r.links).toEqual(
      expect.arrayContaining([
        ["A.md", "B.md"],
        ["A.md", "S.md"],
        ["Old.md", "A.md"],
      ]),
    );
    expect(r.sentence).toBe("5 January 2026: 4 notes, 3 links. 1 note has come since.");
  });

  it("shows an outside route only what was public then and is shown now", async () => {
    // Read once by Pompom's own screens first: outside routes never read history themselves.
    await run("graph at", { date: "now" });
    const r = await outside("graph at", { date: "5 January 2026" });
    expect(paths(r)).toEqual(["A.md", "Old.md"]);
    expect(r.links).toEqual([["Old.md", "A.md"]]);
    expect(r.notes.every((n: any) => n.private === false)).toBe(true);
    expect(r.sentence).toBe("5 January 2026: 2 notes, 1 link. 1 note has come since.");
  });

  it("withholds a note's past from an outside route once the note has changed, until history is read again", async () => {
    await run("graph at", { date: "now" });
    // Another note now at A's path, or A changed: either way not the note history was read at.
    put("A.md", "# A\n\nChanged since history was read.\n");
    const r = await outside("graph at", { date: "5 January 2026" });
    expect(paths(r)).toEqual(["Old.md"]);
    expect(r.links).toEqual([]);
    await commit(25);
    await run("graph at", { date: "now" });
    expect(paths(await outside("graph at", { date: "5 January 2026" }))).toEqual([
      "A.md",
      "Old.md",
    ]);
  });

  it("answers an outside route only from history read up to the branch as it is", async () => {
    await run("graph at", { date: "now" });
    // A moved into the Private folder and an identical copy put at its path, committed, not read.
    mkdirSync(join(vault, "Private"), { recursive: true });
    renameSync(join(vault, "A.md"), join(vault, "Private/A.md"));
    put("A.md", "# A\n\n[[B]] [[S]]\n");
    await commit(30);
    const r = await outside("graph at", { date: "5 January 2026" });
    expect(r.approximate).toBe(true);
    expect(paths(r)).not.toContain("A.md");
  });

  it("answers an outside route from the notes' own dates until history has been read", async () => {
    const r = await outside("graph at", { date: "5 January 2026" });
    expect(r.approximate).toBe(true);
    expect(r.began).toBeNull();
  });

  it("is approximate before history began: notes on their own dates, with today's links", async () => {
    const r = await run("graph at", { date: "July 2025" });
    expect(r.approximate).toBe(true);
    expect(paths(r)).toEqual(["Old.md"]);
    expect(r.sentence).toContain("Before 1 January 2026 this is approximate");
  });

  it("lists only the notes asked about, and those deleted since", async () => {
    const r = await run("graph at", { date: "5 January 2026", among: ["A.md"] });
    expect(paths(r)).toEqual(["A.md", "B.md"]);
    expect(r.total).toBe(4);
  });

  it("refuses words that are not a date", async () => {
    await expect(run("graph at", { date: "bananas" })).rejects.toThrow(/not a date/);
  });
});

describe("graph changes", () => {
  it("lists notes and links added, removed and renamed since a day", async () => {
    const r = await run("graph changes", { since: "5 January 2026" });
    expect(r.added.map((n: any) => n.path)).toEqual(["Sea.md"]);
    expect(r.removed.map((n: any) => n.path)).toEqual(["B.md"]);
    expect(r.linksAdded).toEqual([["Sea.md", "A.md"]]);
    expect(r.linksRemoved).toEqual([["A.md", "B.md"]]);
    expect(r.sentence).toBe(
      "Since 5 January 2026: 1 note added, 1 note removed, 1 link added and 1 link removed.",
    );
    const later = await run("graph changes", { since: "15 January 2026" });
    expect(later.renamed).toEqual([{ from: "C.md", to: "Sea.md", title: "Sea" }]);
  });

  it("reads since today as from the start of the day", async () => {
    ctx?.close();
    put("Late.md", "# Late\n");
    git(["add", "-A"], NOW - 3_600_000);
    git(["commit", "-q", "-m", "late"], NOW - 3_600_000);
    const r = await run("graph changes", { since: "today" });
    expect(r.added.map((n: any) => n.path)).toEqual(["Late.md"]);
  });

  it("tells an outside route nothing of private or deleted notes", async () => {
    await run("graph at", { date: "now" });
    const r = await outside("graph changes", { since: "5 January 2026" });
    expect(r.removed).toEqual([]);
    expect(r.linksRemoved).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/S\.md|B\.md/);
  });
});
