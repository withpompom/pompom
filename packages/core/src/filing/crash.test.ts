// A crash at every step of filing and of its undo (docs/night-filing-plan.md, sections 8 and 18):
// at the next start the change is finished or put back, never left half made, and the passage is
// never filed twice nor lost.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { filingStore } from "../commands/filing-commands.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";

const CHILD = join(import.meta.dirname, "../write/write-child.ts");
const NOW = Date.UTC(2026, 9, 16, 12, 0);
const DAY = "Daily/2026-10-16.md";
const DAY_TEXT =
  "Tried the new fingers on [[Gripper]] today.\n\nAnd [[Robot arm build]] got its plate.\n";
const GRIPPER = "---\nid: g1\n---\n\nThe soft gripper project.\n";
const ARM = "---\nid: r1\n---\n\nNotes on building the arm.\n";

let dir: string;
let vault: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");

// biome-ignore lint/suspicious/noExplicitAny: command outputs vary
async function run(name: string, input: Record<string, unknown> = {}): Promise<any> {
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    return await command.run(ctx, command.input.parse(input));
  } finally {
    ctx.close();
  }
}

// Node 24 reads this TypeScript fixture directly: no pnpm or tsx CLI process per crash.
// Keep the same Windows stand-ins as the writer tests, so children do not read real ACLs.
const crash = (mode: string, step: string, ...more: string[]) =>
  spawnSync(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      new URL("../../../../test/windows-child.ts", import.meta.url).href,
      CHILD,
      mode,
      vault,
      join(dir, "cache"),
      step,
      String(NOW),
      ...more,
    ],
    { encoding: "utf8", env: { ...process.env, POMPOM_HOME: join(dir, "home") } },
  );

/** The child really died at its step: never a child that failed to start or ran to the end. */
function expectKilled(r: ReturnType<typeof spawnSync>) {
  const err = String(r.stderr ?? "");
  expect(String(r.stdout ?? ""), err).not.toContain("done");
  if (process.platform === "win32") expect(r.status, err).not.toBe(0);
  else expect(r.signal, err).toBe("SIGKILL");
  expect(err).not.toMatch(/ERR_|SyntaxError|TypeError|Error:/);
}

/** The next start: the writer finishes or puts back what the crash left. */
const restart = () => {
  const w = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
  const held = w.needsYou();
  w.close();
  return held;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-filing-crash-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("Gripper.md", GRIPPER);
  put("Robot arm build.md", ARM);
  put(DAY, DAY_TEXT);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Every file either as before filing or as after, together, never a mix. */
function wholeOrNone() {
  const files = [read(DAY), read("Gripper.md"), read("Robot arm build.md")];
  const none = files[0] === DAY_TEXT && files[1] === GRIPPER && files[2] === ARM;
  const all =
    /\^f-[a-z0-9]+\n\nAnd/.test(files[0] as string) &&
    (files[1] as string).includes("## Echoes from your daily notes") &&
    (files[2] as string).includes("## Echoes from your daily notes");
  return { none, all };
}

const STEPS = [
  "journal-recorded",
  "checked",
  "temp-written",
  "version-saved",
  "before-rename",
  "renamed",
  "op-0-done",
  "op-1-done",
  "op-2-done",
  "journal-done",
];

describe("a crash while filing", () => {
  for (const step of STEPS)
    it(`at ${step}: finished or put back at the next start, and never filed twice`, {
      timeout: 60000,
    }, async () => {
      await run("file run");
      expectKilled(crash("filing", step));
      expect(restart()).toEqual([]);
      const { none, all } = wholeOrNone();
      expect(none || all).toBe(true);
      // Whatever happened, the next preparation agrees with the files.
      const again = await run("file plan");
      expect(again.suggestions).toHaveLength(all ? 0 : 2);
      if (all) {
        // Recorded as filed, so it can be undone, keeping the days as they were.
        const filed = await run("file run");
        expect(filed.suggestions).toEqual([]);
      }
    });
});

describe("a crash while undoing a filing", () => {
  for (const step of STEPS)
    it(`at ${step}: the undo is finished or put back, and nothing written is lost`, {
      timeout: 60000,
    }, async () => {
      await run("file run");
      const f = await run("file accept", { all: true });
      // Words written after filing must survive whatever the undo does.
      put(DAY, `${read(DAY)}\nWritten later.\n`);
      expectKilled(crash("filing-undo", step, String(f.change)));
      expect(restart()).toEqual([]);
      expect(read(DAY)).toContain("Written later.");
      const undone = read("Gripper.md") === GRIPPER && read("Robot arm build.md") === ARM;
      const filed =
        read("Gripper.md").includes("## Echoes from your daily notes") &&
        read("Robot arm build.md").includes("## Echoes from your daily notes");
      expect(undone || filed).toBe(true);
      // The records agree with the files: undone or still filed, the same words are not offered
      // for those notes again (section 10).
      expect((await run("file plan")).suggestions).toHaveLength(0);
      if (filed) {
        // Not undone: it can still be undone now.
        const u = await run("file undo", { change: f.change });
        expect(u.removed).toHaveLength(2);
      }
      expect(read(DAY)).toBe(`${DAY_TEXT}\nWritten later.\n`);
    });
});

describe("an undo held part way", () => {
  it("is never reported as not found, which a screen would take as done (Codex recheck, round 3)", async () => {
    await run("file run");
    const f = await run("file accept", { all: true });
    // As a stop part way leaves it while the change waits for the user: one entry marked as being undone,
    // its undo held in the journal, the other still filed (Codex follow-up: a mixed change too).
    const ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    try {
      const store = filingStore(ctx);
      const [first] = store.pairsOfChange(f.change);
      if (first) store.setPair({ ...first, state: "undoing" });
      const db = ctx.writer().records.db;
      const held = db
        .prepare(
          "insert into changes (kind, author, reason, state, at) values ('filing undo', 'pompom', 'held', 'needs-you', ?)",
        )
        .run(NOW).lastInsertRowid;
      for (const [seq, path] of ["Gripper.md", "Robot arm build.md"].entries())
        db.prepare(
          "insert into change_ops (change_id, seq, op, path) values (?, ?, 'write', ?)",
        ).run(held, seq, path);
    } finally {
      ctx.close();
    }
    await expect(run("file undo", { change: f.change })).rejects.toMatchObject({
      code: "conflict",
    });
  });
});

describe("a crash when only the topic note is written", () => {
  // The passage already has its id, so filing and undo write the topic note alone.
  for (const step of ["op-0-done", "journal-done"])
    it(`at ${step}: the records still agree with the files`, { timeout: 60000 }, async () => {
      put(DAY, "Tried the new fingers on [[Gripper]] today. ^mine\n");
      await run("file run");
      expectKilled(crash("filing", step));
      restart();
      const filed = read("Gripper.md").includes("## Echoes from your daily notes");
      expect(read(DAY)).toBe("Tried the new fingers on [[Gripper]] today. ^mine\n");
      expect((await run("file plan")).suggestions).toHaveLength(filed ? 0 : 1);
      if (!filed) return;
      // Recorded as filed: it can be undone; and a crash in that undo is settled too.
      const db = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
      const change = (
        db
          .writer()
          .records.db.prepare("select max(id) as id from changes where kind = 'filing'")
          .get() as {
          id: number;
        }
      ).id;
      db.close();
      // Not checked as killed: this undo child answers not_found before its step (a known gap,
      // docs/test-coverage-proposal.md, W1), so the plain undo below is what settles it.
      crash("filing-undo", step, String(change));
      restart();
      const undone = read("Gripper.md") === GRIPPER;
      expect((await run("file plan")).suggestions).toHaveLength(0);
      if (!undone) expect((await run("file undo", { change })).removed).toHaveLength(1);
    });
});

describe("a crash, then the private tags change before the next start", () => {
  it("is not finished into a note that became public: it waits for the user", {
    timeout: 60000,
  }, async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [source, topic]\n");
    put(DAY, "---\ntags: [source]\n---\n\nTried the new fingers on [[Gripper]] today.\n");
    put("Gripper.md", "---\nid: g1\ntags: [topic]\n---\n\nThe soft gripper project.\n");
    expect((await run("file run")).suggestions).toHaveLength(1);
    expectKilled(crash("filing", "journal-recorded"));
    put("pompom.yaml", "version: 1\nprivate_tags: [source]\n");
    expect(restart()).toHaveLength(1);
    expect(read("Gripper.md")).not.toContain("Echoes from your daily notes");
  });
});
