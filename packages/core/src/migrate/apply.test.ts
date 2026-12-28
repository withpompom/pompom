// Moving in for real: the files as planned, the source unchanged, a note and lists of what arrived,
// once only, quiet tasks, and an undo that keeps what the user changed since.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectKilled } from "../../../../test/killed-child.ts";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import {
  migrate,
  migrateApply,
  migrateStatus,
  migrateUndo,
  planFor,
} from "../commands/migrate-commands.ts";
import { allows } from "../commands/registry.ts";
import { todayCommand } from "../commands/task-commands.ts";
import { restoreOps } from "../files/trash.ts";
import { dailyTopicRun } from "../graph/service.ts";
import { GraphStore } from "../graph/store.ts";
import { reminders, untimedOn } from "../tasks/reminders.ts";
import { readRepeat } from "../tasks/repeat.ts";
import { readSettings, setSetting } from "../vault/settings.ts";
import { Vault } from "../vault/vault.ts";
import { VaultLock } from "../write/lock.ts";
import { VaultWriter } from "../write/writer.ts";
import { applyPlan, arriving, batchFiles } from "./apply.ts";
import { issuePick } from "./pick.ts";
import { movingIn } from "./progress.ts";
import { readListed } from "./source.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/obsidian");
// `CON.md` is written here, not kept in the fixture: Windows keeps the name for itself, so a
// checkout of the repository there fails on it (GitHub's Windows runner, 21 October 2026).
const RESERVED = (vault: string) =>
  writeFileSync(join(vault, "CON.md"), "# CON\n\nA name Windows keeps for itself.\n");
let dir: string;
let src: string;
let vault: string;
const saved = { home: process.env.HOME };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-movein-"));
  src = join(dir, "Obsidian vault");
  cpSync(FIXTURE, src, { recursive: true });
  RESERVED(src);
  // A task with a day and a time, which would remind if nothing kept it quiet.
  writeFileSync(
    join(src, "Projects/Soon.md"),
    "# Soon\n\n- [ ] 09:00 Call the plumber [[2031-07-01]]\n",
  );
  process.env.HOME = dir;
  vault = join(dir, "Notes");
  const ctx = new Context({ cacheDir: join(dir, "cache") });
  await init.run(ctx, init.input.parse({ path: vault, service: false }));
  ctx.close();
});
afterEach(() => {
  process.env.HOME = saved.home;
  rmSync(dir, { recursive: true, force: true });
});

const context = () =>
  new Context({ vault, cacheDir: join(dir, "cache"), now: Date.UTC(2026, 9, 18) });

async function moveIn(o: { choices?: string } = {}) {
  const ctx = context();
  try {
    const report = await migrate.run(ctx, { path: src, from: "obsidian", ...o });
    return await migrateApply.run(ctx, { path: src, from: "obsidian", token: report.token, ...o });
  } finally {
    ctx.close();
  }
}

/** Every entry's path, size, time and bytes. */
function snapshot(root: string) {
  const out: Record<string, string> = {};
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const p = join(e.parentPath, e.name);
    const st = statSync(p);
    out[p] = e.isFile()
      ? `${st.size} ${st.mtimeMs} ${readFileSync(p, "base64")}`
      : String(st.mtimeMs);
  }
  return out;
}

describe("moving in from Obsidian", { timeout: 30_000 }, () => {
  it("writes each file where the plan put it, and leaves the source as it was", async () => {
    const before = snapshot(src);
    const done = await moveIn();
    expect(done.files).toBe(11);
    expect(readFileSync(join(vault, "attachments (Obsidian)/diagram.png"))).toEqual(
      readFileSync(join(src, "attachments/diagram.png")),
    );
    expect(readFileSync(join(vault, "Daily/2026-10-02.md"), "utf8")).toContain("[[_CON|CON]]");
    expect(readFileSync(join(vault, "Ideas.md"), "utf8")).toBe(
      readFileSync(join(src, "Ideas.md"), "utf8"),
    );
    expect(existsSync(join(vault, "AGENTS (from Obsidian).md"))).toBe(true);
    // Pompom's own AGENTS.md is untouched.
    expect(readFileSync(join(vault, "AGENTS.md"), "utf8")).not.toContain("Do whatever");
    expect(snapshot(src)).toEqual(before);
  });

  it("says what arrived, with where from, the private half in Private", async () => {
    writeFileSync(join(dir, "choices.json"), JSON.stringify({ privateFolders: ["Diary"] }));
    const done = await moveIn({ choices: join(dir, "choices.json") });
    const note = readFileSync(join(vault, "Imported from Obsidian.md"), "utf8");
    expect(note).toContain(`\`${done.id}\``);
    expect(note).toMatch(/Undo beside it in Settings, Import/);
    // The public note counts only what is outside Private (Codex), and says where the rest is.
    expect(note).toContain("What went into Private is listed in Private only.");
    expect(note).toMatch(/notes and \d+ other files? outside Private/);
    expect(note).not.toMatch(/\d+ went into Private/);
    const pub = readFileSync(join(vault, "Imported from Obsidian.csv"), "utf8");
    const priv = readFileSync(join(vault, "Private/Imported from Obsidian (private).csv"), "utf8");
    expect(pub).toMatch(
      /^from,to,sha256,n\nAGENTS\.md,AGENTS \(from Obsidian\)\.md,[0-9a-f]{64},0\n/,
    );
    // The public list's places run without gaps, so they never show where private files fell
    // (Codex's audit, 16.6).
    const places = pub
      .trim()
      .split("\n")
      .slice(1)
      .map((l) => Number(l.split(",").at(-1)));
    expect(places).toEqual(places.map((_, i) => i));
    expect(priv).toMatch(new RegExp(`,${places.length}\n`));
    // No private name, and not the notebook's folder, in anything public.
    expect(pub + note).not.toMatch(/secret|Diary|Obsidian vault"|dir/);
    expect(priv).toContain("Diary/secret.md,Private/Diary/secret.md");
    expect(priv).toContain(src);
    const record = readSettings({ readBytes: (p: string) => readFileSync(join(vault, p)) } as never)
      .settings.migrations[0];
    expect(record).toMatchObject({ id: done.id, files: 11 });
    expect(JSON.stringify(record)).not.toMatch(/Obsidian vault"|Diary|secret|Soon/);
  });

  it("keeps the arriving notes' tasks quiet", async () => {
    await moveIn();
    const ctx = context();
    try {
      expect(reminders(ctx.vault(), ctx.index()).map((r) => r.task.path)).not.toContain(
        "Projects/Soon.md",
      );
    } finally {
      ctx.close();
    }
  });

  it("keeps only the arriving tasks quiet in a day's note still written in, also once undone", async () => {
    // Today's, not here yet; and an earlier day's, opened here and left blank.
    for (const day of ["2026-10-18", "2026-10-03"])
      writeFileSync(
        join(src, `Journal/Daily/${day}.md`),
        "- [ ] 09:00 Arrived\n- [ ] 10:00 Arrived too\n",
      );
    writeFileSync(join(vault, "Daily/2026-10-03.md"), "---\nid: abcdefghjk\n---\n\n");
    const done = await moveIn();
    const said = async () => {
      const ctx = context();
      try {
        await ctx.options.settle?.();
        const later = (await todayCommand.run(ctx, { ahead: 14 })).later ?? [];
        return {
          reminds: reminders(ctx.vault(), ctx.index()).map((r) => `${r.at.day} ${r.task.text}`),
          later: later.map((t) => t.text),
          untimed: untimedOn(ctx.vault(), ctx.index(), "2026-10-18").tasks.map((t) => t.line),
        };
      } finally {
        ctx.close();
      }
    };
    expect(await said()).toEqual({ reminds: [], later: [], untimed: [] });
    for (const day of ["2026-10-18", "2026-10-03"]) {
      const path = join(vault, `Daily/${day}.md`);
      writeFileSync(
        path,
        `${readFileSync(path, "utf8").replace("10:00 Arrived too", "11:00 Arrived too")}- [ ] 12:00 Mine\n- [ ] Mine, no time\n`,
      );
    }
    // The user's own, and the one given another time; never the one left as it came.
    const reminds = [
      "2026-10-03 11:00 Arrived too",
      "2026-10-03 12:00 Mine",
      "2026-10-18 11:00 Arrived too",
      "2026-10-18 12:00 Mine",
    ];
    expect(await said()).toEqual({ reminds, later: [], untimed: [4] });
    const ctx = context();
    try {
      const undone = await migrateUndo.run(ctx, { id: done.id });
      expect(undone.kept.sort()).toEqual(["Daily/2026-10-03.md", "Daily/2026-10-18.md"]);
    } finally {
      ctx.close();
    }
    expect((await said()).reminds).toEqual(reminds);
  });

  it("moves in only what the report showed, and once", async () => {
    const ctx = context();
    try {
      await expect(
        migrateApply.run(ctx, { path: src, from: "obsidian", token: "0".repeat(32) }),
      ).rejects.toThrow(/changed since that report/);
    } finally {
      ctx.close();
    }
    const done = await moveIn();
    await expect(moveIn()).rejects.toThrow(/imported already.*import undo/);
    const c2 = context();
    await migrateUndo.run(c2, { id: done.id });
    c2.close();
    expect((await moveIn()).files).toBe(11);
  });

  it("stops, keeping nothing, when a file's bytes change after the report, even keeping its size and time", async () => {
    const ctx = context();
    try {
      const report = await migrate.run(ctx, { path: src, from: "obsidian" });
      const ideas = join(src, "Ideas.md");
      const st = statSync(ideas);
      const text = readFileSync(ideas, "utf8");
      writeFileSync(ideas, text.replace("later", "LATER"));
      utimesSync(ideas, st.atime, st.mtime);
      await expect(
        migrateApply.run(ctx, { path: src, from: "obsidian", token: report.token }),
      ).rejects.toThrow(/changed since that report/);
    } finally {
      ctx.close();
    }
    expect(existsSync(join(vault, "Projects"))).toBe(false);
    expect(
      readSettings({ readBytes: (p: string) => readFileSync(join(vault, p)) } as never).settings
        .migrations,
    ).toEqual([]);
  });

  it("records the run and its lists before any file, and undoes all of it when a file changes mid-run", async () => {
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      // Changed after the plan was made, as if while the earlier batches were being written.
      writeFileSync(join(src, "Projects/Plan.md"), "# Plan\n\nRewritten meanwhile.\n");
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          read: (f) => readListed(got.listing, f),
        }),
      ).rejects.toThrow(/Plan\.md changed since the report.*Nothing was kept/);
      expect(existsSync(join(vault, "Projects"))).toBe(false);
      expect(existsSync(join(vault, "Imported from Obsidian.md"))).toBe(false);
      const runs = readSettings(ctx.vault()).settings.migrations;
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ undone: true, partial: true });
    } finally {
      ctx.close();
    }
    // Undone, so it may be moved in again.
    expect((await moveIn()).files).toBe(11);
  });

  it("undoes a note whose repeat marker became plain words, when nobody changed it since", async () => {
    const marked = "- [ ] Bins [[2026-11-02]] 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-02\n";
    writeFileSync(join(src, "Bins.md"), `# Bins\n\n${marked}`);
    writeFileSync(join(src, "Bins kept.md"), `# Bins kept\n\n${marked}`);
    const done = await moveIn();
    expect(readFileSync(join(vault, "Bins.md"), "utf8")).not.toContain("p8w4tc");
    writeFileSync(join(vault, "Bins kept.md"), "# Bins kept\n\nMine now.\n");
    const ctx = context();
    try {
      expect((await migrateUndo.run(ctx, { id: done.id })).kept).toEqual(["Bins kept.md"]);
      expect(existsSync(join(vault, "Bins.md"))).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it("undoes it file by file, keeping what was changed since, and the undo can be put back", async () => {
    const done = await moveIn();
    writeFileSync(join(vault, "Ideas.md"), "# Ideas\n\nMine now.\n");
    const ctx = context();
    try {
      const undone = await migrateUndo.run(ctx, { id: done.id });
      expect(undone.kept).toEqual(["Ideas.md"]);
      expect(existsSync(join(vault, "Projects"))).toBe(false);
      expect(existsSync(join(vault, "Imported from Obsidian.md"))).toBe(false);
      expect(readFileSync(join(vault, "Ideas.md"), "utf8")).toContain("Mine now.");
      // The vault's own folders stay, even emptied.
      for (const f of ["Daily", "Inbox", "Attachments", "Private"])
        expect(existsSync(join(vault, f)), f).toBe(true);
      expect(() => migrateUndo.run(ctx, { id: done.id })).toThrow(/undone already/);
      // One deletion in the trash: put back whole.
      const trash = readdirSync(join(vault, ".trash"));
      expect(trash).toHaveLength(1);
      const { ops } = restoreOps(ctx.writer(), trash[0] as string);
      ctx.writer().change({ kind: "test", author: "you", reason: "put back", ops });
      expect(existsSync(join(vault, "Projects/Plan.md"))).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it("puts a day's arriving note in the place of one opened here and left blank, and undoes it", async () => {
    const day = join(vault, "Daily/2026-10-01.md");
    writeFileSync(day, "---\nid: abcdefghjk\n---\n\n");
    const done = await moveIn();
    expect(readFileSync(day, "utf8")).toBe(
      readFileSync(join(src, "Journal/Daily/2026-10-01.md"), "utf8"),
    );
    expect(existsSync(join(vault, "Daily/2026-10-01 2.md"))).toBe(false);
    const ctx = context();
    try {
      expect((await migrateUndo.run(ctx, { id: done.id })).kept).toEqual([]);
      expect(existsSync(day)).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it("puts a day's note that ends with a rule under words in the blank day's place", async () => {
    // Its last letter is the blank note's id's last: once taken for words joined to the properties.
    writeFileSync(join(vault, "Daily/2026-10-01.md"), "---\nid: abcdefghjk\n---\n");
    const words = "---\nmood: calm\n---\nMorning work\n---\n";
    writeFileSync(join(src, "Journal/Daily/2026-10-01.md"), words);
    await moveIn();
    expect(readFileSync(join(vault, "Daily/2026-10-01.md"), "utf8")).toBe(words);
  });

  it("puts the arriving note in the trash when a later batch fails, the blank day's included", async () => {
    mkdirSync(join(src, "Many"));
    for (let i = 0; i < 120; i++) writeFileSync(join(src, `Many/Note ${i}.md`), `# Note ${i}\n`);
    const day = join(vault, "Daily/2026-10-01.md");
    writeFileSync(day, "---\nid: abcdefghjk\n---\n\n");
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          read: (f) => readListed(got.listing, f),
          progress: (done) => {
            if (done !== 50) return;
            expect(readFileSync(day, "utf8")).toContain("# 1 October");
            writeFileSync(join(src, "Many/Note 99.md"), "# Changed\n");
          },
        }),
      ).rejects.toThrow(/Nothing was kept/);
      expect(existsSync(day)).toBe(false);
      const trashed = readdirSync(join(vault, ".trash"), { recursive: true }).map(String);
      expect(trashed.some((p) => p.endsWith("2026-10-01.md"))).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it("stops, making nothing at the day's place, when a blank day is taken away after the report", async () => {
    const day = join(vault, "Daily/2026-10-01.md");
    writeFileSync(day, "---\nid: abcdefghjk\n---\n\n");
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      rmSync(day);
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          read: (f) => readListed(got.listing, f),
        }),
      ).rejects.toThrow(/2026-10-01\.md was taken away while importing.*Nothing was kept/);
      expect(existsSync(day)).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it("stops, keeping the words, when a blank day is written in after the report", async () => {
    const day = join(vault, "Daily/2026-10-01.md");
    writeFileSync(day, "---\nid: abcdefghjk\n---\n\n");
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      writeFileSync(day, "---\nid: abcdefghjk\n---\n\nWritten meanwhile.\n");
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          read: (f) => readListed(got.listing, f),
        }),
      ).rejects.toThrow(/2026-10-01\.md was taken in your vault while importing/);
      expect(readFileSync(day, "utf8")).toContain("Written meanwhile.");
      expect(existsSync(join(vault, "Projects"))).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it("stops, keeping the id, when a blank day is given another after the report", async () => {
    const day = join(vault, "Daily/2026-10-01.md");
    writeFileSync(day, "---\nid: abcdefghjk\n---\n\n");
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      writeFileSync(day, "---\nid: december19\n---\n\n");
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          read: (f) => readListed(got.listing, f),
        }),
      ).rejects.toThrow(/2026-10-01\.md was taken in your vault while importing/);
      expect(readFileSync(day, "utf8")).toContain("december19");
    } finally {
      ctx.close();
    }
  });

  it.each([
    ["one that had surely landed", 1000, ["Daily/2026-10-01.md"]],
    ["the one being written, which may not have", 0, []],
  ])(
    "undoing a run cut short, a day now blank is named if its batch was %s",
    async (_, landed, kept) => {
      const day = join(vault, "Daily/2026-10-01.md");
      const done = await moveIn();
      writeFileSync(day, "");
      const ctx = context();
      try {
        const runs = readSettings(ctx.vault()).settings.migrations;
        setSetting(
          ctx.writer(),
          "migrations",
          runs.map((m) => ({ ...m, partial: true, done: m.files, landed })),
          { author: "you" },
        );
        expect((await migrateUndo.run(ctx, { id: done.id })).kept).toEqual(kept);
        expect(readFileSync(day, "utf8")).toBe("");
      } finally {
        ctx.close();
      }
    },
  );

  it("undoes a run whose day has since grown past what can be read as text", async () => {
    const day = join(vault, "Daily/2026-10-01.md");
    const done = await moveIn();
    truncateSync(day, 540_000_000);
    const ctx = context();
    try {
      expect((await migrateUndo.run(ctx, { id: done.id })).kept).toEqual(["Daily/2026-10-01.md"]);
      const run = readSettings(ctx.vault()).settings.migrations.find((m) => m.id === done.id);
      expect(run?.undone).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it("from the screen, reads only a notebook chosen in Pompom's own dialog", async () => {
    const screen = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
    try {
      await expect(migrate.run(screen, { path: src, from: "obsidian" })).rejects.toThrow(
        /dialog Pompom opens/,
      );
      const pick = issuePick({ path: src, from: "obsidian", vault: screen.vault().root });
      const report = await migrate.run(screen, { pick, from: "obsidian" });
      expect(report.counts.notes).toBe(10);
      // Bound to its kind of source, its vault and its ten minutes.
      await expect(migrate.run(screen, { pick, from: "notion" })).rejects.toThrow(/expired/);
      const other = issuePick({ path: src, from: "obsidian", vault: "/elsewhere" });
      await expect(migrate.run(screen, { pick: other, from: "obsidian" })).rejects.toThrow(
        /expired/,
      );
      const old = issuePick(
        { path: src, from: "obsidian", vault: screen.vault().root },
        Date.now() - 11 * 60_000,
      );
      await expect(migrate.run(screen, { pick: old, from: "obsidian" })).rejects.toThrow(/expired/);
      // Used up by moving in.
      await migrateApply.run(screen, { pick, from: "obsidian", token: report.token });
      await expect(migrate.run(screen, { pick, from: "obsidian" })).rejects.toThrow(/expired/);
    } finally {
      screen.close();
    }
  });

  it("undoes a later run after an earlier one was undone", async () => {
    const first = await moveIn();
    const c = context();
    try {
      await migrateUndo.run(c, { id: first.id });
    } finally {
      c.close();
    }
    const second = await moveIn();
    // Another notebook, so a third run is allowed beside the second.
    const other = join(dir, "Other vault");
    cpSync(FIXTURE, other, { recursive: true });
    RESERVED(other);
    const c2 = context();
    try {
      const report = await migrate.run(c2, { path: other, from: "obsidian" });
      const third = await migrateApply.run(c2, {
        path: other,
        from: "obsidian",
        token: report.token,
      });
      expect(third.summary).toBe("Imported from Obsidian 2.md");
      await migrateUndo.run(c2, { id: second.id });
      // The note numbered 1 is gone now; the third, numbered 2, is still found.
      expect((await migrateUndo.run(c2, { id: third.id })).trashed).toBeGreaterThan(0);
    } finally {
      c2.close();
    }
  });

  it("moves in links that would reach something else only once the user says they have read them", async () => {
    writeFileSync(join(src, "Tax notes.md"), "---\naliases: [Taxes]\n---\n# Tax\n");
    writeFileSync(join(vault, "Inbox/Mine.md"), "Look up [[Taxes]] one day.\n");
    const ctx = context();
    try {
      const report = await migrate.run(ctx, { path: src, from: "obsidian" });
      expect(report.needs.existingLinks).toHaveLength(1);
      await expect(
        migrateApply.run(ctx, { path: src, from: "obsidian", token: report.token }),
      ).rejects.toThrow(/1 link would reach something else.*--accept-links/);
      const done = await migrateApply.run(ctx, {
        path: src,
        from: "obsidian",
        token: report.token,
        acceptLinks: true,
      });
      expect(done.files).toBe(12);
    } finally {
      ctx.close();
    }
  });

  it("undoes only the files that arrived, and keeps its note if the user changed it", async () => {
    const done = await moveIn();
    const ctx = context();
    try {
      // As if cut short after the first file in the lists' order arrived.
      const runs = readSettings(ctx.vault()).settings.migrations;
      setSetting(
        ctx.writer(),
        "migrations",
        runs.map((m) => ({ ...m, done: 1, partial: true })),
        {
          author: "you",
        },
      );
      writeFileSync(join(vault, "Imported from Obsidian.md"), "# Mine now\n");
      const undone = await migrateUndo.run(ctx, { id: done.id });
      // The first file only (AGENTS (from Obsidian).md), and the two lists; the edited note kept.
      expect(existsSync(join(vault, "AGENTS (from Obsidian).md"))).toBe(false);
      expect(existsSync(join(vault, "Ideas.md"))).toBe(true);
      expect(readFileSync(join(vault, "Imported from Obsidian.md"), "utf8")).toBe("# Mine now\n");
      expect(undone.trashed).toBe(3);
    } finally {
      ctx.close();
    }
  });

  it("keeps a choices file's private folders when another choice is given inline (Codex)", async () => {
    // Projects is never suggested private, so only the file makes it so.
    writeFileSync(
      join(dir, "choices.json"),
      JSON.stringify({ privateFolders: ["Projects"], privateTags: [] }),
    );
    const ctx = context();
    try {
      const fileOnly = await migrate.run(ctx, {
        path: src,
        from: "obsidian",
        choices: join(dir, "choices.json"),
      });
      const both = await migrate.run(ctx, {
        path: src,
        from: "obsidian",
        choices: join(dir, "choices.json"),
        otherDays: true,
      });
      expect(fileOnly.counts.private).toBeGreaterThan(0);
      expect(both.counts.private).toBe(fileOnly.counts.private);
    } finally {
      ctx.close();
    }
  });

  it("undoes an import made before it was called one, from its old note", async () => {
    const done = await moveIn();
    // As 21 October's runs left it: the note and lists named "Moved in from", the old undo line.
    const old = (p: string) => p.replace("Imported from", "Moved in from");
    for (const p of [
      "Imported from Obsidian.md",
      "Imported from Obsidian.csv",
      "Private/Imported from Obsidian (private).csv",
    ])
      renameSync(join(vault, p), join(vault, old(p)));
    const note = join(vault, "Moved in from Obsidian.md");
    writeFileSync(
      note,
      readFileSync(note, "utf8").replace(
        /To undo this import.*\n/,
        `To undo moving in, run \`pompom migrate undo ${done.id}\`. Notes you have changed since stay as they are.\n`,
      ),
    );
    const ctx = context();
    try {
      // Its record names the old note, as 21 October's run recorded it.
      const runs = readSettings(ctx.vault()).settings.migrations;
      setSetting(
        ctx.writer(),
        "migrations",
        runs.map((m) => (m.id === done.id ? { ...m, note: "Moved in from Obsidian.md" } : m)),
        { author: "you" },
      );
      const undone = await migrateUndo.run(ctx, { id: done.id });
      expect(undone.trashed).toBeGreaterThan(10);
      expect(existsSync(join(vault, "Ideas.md"))).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it("gives what arrived its own topic on the Graph at once, moving nothing else", async () => {
    // A cluster of linked notes, as an imported project is: before, it waited as loose notes.
    for (let i = 1; i <= 7; i++)
      writeFileSync(
        join(src, `Garden ${i}.md`),
        `# Garden ${i}\n\n${[1, 2, 3, 4, 5, 6, 7]
          .filter((j) => j !== i)
          .map((j) => `[[Garden ${j}]]`)
          .join(" ")}\n`,
      );
    const ctx = context();
    try {
      // The map as it was before the import, already built.
      dailyTopicRun(ctx.index());
    } finally {
      ctx.close();
    }
    const done = await moveIn();
    expect(done.topics).toBeGreaterThanOrEqual(1);
    const after = context();
    try {
      const store = new GraphStore(after.index().cacheDir);
      try {
        const loose = store.allTopics().find((t) => t.name === "Loose notes");
        const garden = [...store.allPlaces()].filter(([p]) => p.startsWith("Garden "));
        expect(garden).toHaveLength(7);
        expect(new Set(garden.map(([, at]) => at.top)).size).toBe(1);
        expect(garden[0]?.[1].top).not.toBe(loose?.id);
      } finally {
        store.close();
      }
    } finally {
      after.close();
    }
  });

  it("refuses to undo from lists changed since the run wrote them (Codex)", async () => {
    const done = await moveIn();
    const list = join(vault, "Imported from Obsidian.csv");
    // A row pointed at one of the user's own notes: never followed.
    writeFileSync(list, readFileSync(list, "utf8").replace("Ideas.md", "Ideas.md "));
    const ctx = context();
    try {
      expect(() => migrateUndo.run(ctx, { id: done.id })).toThrow(/changed since it wrote them/);
      expect(existsSync(join(vault, "Ideas.md"))).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it("refuses to undo while an import is under way (Codex)", async () => {
    const done = await moveIn();
    const ctx = context();
    const other = VaultLock.tryAcquire(realpathSync(vault), "another terminal", "migrate");
    try {
      expect(() => migrateUndo.run(ctx, { id: done.id })).toThrow(/import is under way/);
    } finally {
      (other as VaultLock).release();
      ctx.close();
    }
  });

  it("refuses to undo half when a list is gone", async () => {
    const done = await moveIn();
    rmSync(join(vault, "Private/Imported from Obsidian (private).csv"));
    const ctx = context();
    try {
      expect(() => migrateUndo.run(ctx, { id: done.id })).toThrow(/not all there/);
      expect(existsSync(join(vault, "Ideas.md"))).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it("is reachable from the screen with a token and choices, never a path or a file", async () => {
    expect(allows(migrate, "browser") && allows(migrateApply, "browser")).toBe(true);
    expect(
      migrate.input.safeParse({ pick: "x", from: "obsidian", privateFolders: ["Diary"] }).success,
    ).toBe(true);
    const screen = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
    try {
      const pick = issuePick({ path: src, from: "obsidian", vault: screen.vault().root });
      await expect(
        migrate.run(screen, { pick, from: "obsidian", choices: "/etc/passwd" }),
      ).rejects.toThrow(/choices are given as they are/);
    } finally {
      screen.close();
    }
  });

  it("says how far it has got as it goes, then nothing once done", async () => {
    mkdirSync(join(src, "Many"));
    for (let i = 0; i < 120; i++)
      writeFileSync(join(src, `Many/Note ${i}.md`), `# Note ${i}\n`, { flag: "w" });
    const ctx = context();
    const seen: string[] = [];
    const statuses: number[] = [];
    let second: Promise<unknown> | undefined;
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      await applyPlan(ctx, got.plan, {
        ...got,
        from: "obsidian",
        progress: (done, total) => {
          const m = movingIn(ctx.vault().root);
          seen.push(`${done}/${total} ${m?.done}`);
          // Asked while it runs, status says the same, and a second run is refused meanwhile.
          if (done === 50) {
            void Promise.resolve(migrateStatus.run(ctx, {})).then((st) =>
              statuses.push(st.moving?.done ?? -1),
            );
            second = applyPlan(ctx, got.plan, { ...got, from: "obsidian" }).catch((e) => e);
          }
        },
      });
      // About a twentieth of the run each time, at least 50 files.
      expect(seen).toEqual(["0/131 0", "50/131 50", "100/131 100", "131/131 131"]);
      expect(movingIn(ctx.vault().root)).toBeUndefined();
      const status = await migrateStatus.run(ctx, {});
      expect(status.moving).toBeUndefined();
      expect(statuses).toEqual([50]);
      expect(String(await second)).toMatch(/Another import is under way/);
    } finally {
      ctx.close();
    }
  });

  it("clears its progress when it stops part way", async () => {
    mkdirSync(join(src, "Many"));
    for (let i = 0; i < 120; i++) writeFileSync(join(src, `Many/Note ${i}.md`), `# Note ${i}\n`);
    const ctx = context();
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      await expect(
        applyPlan(ctx, got.plan, {
          ...got,
          from: "obsidian",
          progress: (done) => {
            // After the first batch, a later file changes: the run stops and undoes itself.
            if (done === 50) writeFileSync(join(src, "Many/Note 99.md"), "# Changed\n");
          },
        }),
      ).rejects.toThrow(/changed since the report/);
      expect(movingIn(ctx.vault().root)).toBeUndefined();
      expect((await migrateStatus.run(ctx, {})).moving).toBeUndefined();
      expect(existsSync(join(vault, "Many"))).toBe(false);
    } finally {
      ctx.close();
    }
  });

  it.each([
    "before batch record",
    "after batch record",
    "during batch",
    "after first batch",
    "after second batch",
    "before summary",
    "after summary",
  ])(
    "can reopen and undo every imported byte after SIGKILL %s",
    (boundary) => {
      mkdirSync(join(src, "Many"));
      for (let i = 0; i < 120; i++)
        writeFileSync(join(src, `Many/Note ${i}.md`), `# Note ${i}\r\n\r\n中文 and English.\r\n`);
      const sourceBefore = snapshot(src);
      const bytes = (root: string) =>
        Object.fromEntries(
          readdirSync(root, { recursive: true, withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => [join(e.parentPath, e.name).slice(root.length + 1), e] as const)
            .filter(([p]) => !p.startsWith(".") && p !== "pompom.yaml")
            .map(([p]) => [p, readFileSync(join(root, p), "base64")]),
        );
      // A day opened here and left blank, which the first batch gives to the arriving note.
      writeFileSync(join(vault, "Daily/2026-10-01.md"), "---\nid: abcdefghjk\n---\n\n");
      const before = bytes(vault);
      // Its batch landed, or is finished as the vault opens again: undone, the arriving note is in
      // the trash and no blank one is made.
      if (!["before batch record", "after batch record"].includes(boundary))
        delete before[join("Daily", "2026-10-01.md")];
      // A separate process is necessary: throwing would run the import's compensating undo.
      const killed = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--conditions=source",
          "--input-type=module",
          "-e",
          `
        import { writeSync } from "node:fs";
        import { Context } from ${JSON.stringify(new URL("../commands/context.ts", import.meta.url).href)};
        import { VaultHistory } from ${JSON.stringify(new URL("../history/history.ts", import.meta.url).href)};
        import { planFor } from ${JSON.stringify(new URL("../commands/migrate-commands.ts", import.meta.url).href)};
        import { Vault } from ${JSON.stringify(new URL("../vault/vault.ts", import.meta.url).href)};
        import { VaultWriter } from ${JSON.stringify(new URL("../write/writer.ts", import.meta.url).href)};
        import { applyPlan } from ${JSON.stringify(new URL("./apply.ts", import.meta.url).href)};
        await import(${JSON.stringify(new URL("../../../../test/windows-child.ts", import.meta.url).href)});
        const [root, cache, source, boundary] = process.argv.slice(1);
        const kill = () => {
          writeSync(1, boundary);
          process.kill(process.pid, "SIGKILL");
        };
        const vault = new Vault(root);
        const writer = new VaultWriter(vault, cache, {
          at: (step, path) => {
            if (boundary === "during batch" && step === "renamed" && path === "Many/Note 0.md") kill();
          },
        });
        const write = writer.write.bind(writer);
        writer.write = (req) => {
          const batchRecord = req.path === "pompom.yaml" && String(req.content).includes("done: 50");
          const summary = req.reason === "Imported from Obsidian: done";
          if (boundary === "before batch record" && batchRecord) kill();
          if (boundary === "before summary" && summary) kill();
          const result = write(req);
          if (boundary === "after batch record" && batchRecord) kill();
          if (boundary === "after summary" && summary) kill();
          return result;
        };
        const history = new VaultHistory(root, cache, writer.records);
        await history.open();
        const ctx = new Context({ vault: root, cacheDir: cache, writer, history });
        const got = planFor(ctx, { path: source, from: "obsidian" });
        await applyPlan(ctx, got.plan, {
          ...got, from: "obsidian", progress: (done) => {
            if (boundary === "after first batch" && done === 50) kill();
            if (boundary === "after second batch" && done === 100) kill();
          },
        });
        throw new Error("the requested boundary was not reached");
      `,
          vault,
          join(dir, "cache"),
          src,
          boundary,
        ],
        // A child process importing 120 notes: about 10 s alone, three times that while the full
        // suite loads the Mac (seen twice, 33 s against the 30 s default, 3 November 2026).
        { encoding: "utf8", timeout: 60_000 },
      );
      expectKilled(killed);
      expect(killed.stdout).toBe(boundary);
      const reopened = new VaultWriter(new Vault(vault), join(dir, "cache"), { hold: true });
      try {
        expect(reopened.needsYou()).toEqual([]);
      } finally {
        reopened.close();
      }
      const ctx = context();
      try {
        const run = readSettings(ctx.vault()).settings.migrations[0];
        expect(run).toBeDefined();
        if (!run) throw new Error("no import record after recovery");
        const undone = migrateUndo.run(ctx, { id: run.id });
        expect(snapshot(src)).toEqual(sourceBefore);
        expect(readSettings(ctx.vault()).settings.migrations[0]?.undone).toBe(true);
        expect(undone.kept).toEqual([]);
        expect(bytes(vault)).toEqual(before);
      } finally {
        ctx.close();
      }
    },
    90_000,
  );

  it("makes batches of about a twentieth of the run, between 50 and 500 files", () => {
    expect([10, 131, 2000, 4598, 20_000].map(batchFiles)).toEqual([50, 50, 100, 230, 500]);
  });

  it("refuses while another process moves in this vault, whatever cache it uses", async () => {
    const ctx = context();
    const other = VaultLock.tryAcquire(realpathSync(vault), "another terminal", "migrate");
    try {
      const got = planFor(ctx, { path: src, from: "obsidian" });
      await expect(applyPlan(ctx, got.plan, { ...got, from: "obsidian" })).rejects.toThrow(
        /Another import is under way/,
      );
      (other as VaultLock).release();
      // Let go when its holder ends: the next run goes ahead.
      expect((await applyPlan(ctx, got.plan, { ...got, from: "obsidian" })).files).toBe(11);
      // Status says how far a run has got, so only a terminal that may see private files asks it.
      expect(migrateStatus.noNoteData).toBeUndefined();
    } finally {
      ctx.close();
    }
  });
});

describe("an imported note's repeat markers", () => {
  it("arrive as plain words, so no outside series id is live (rule 9)", () => {
    const line = "- [ ] Bins [[2026-11-02]] 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-02 ^b\n";
    expect(arriving("Bins.md", undefined, Buffer.from(line)).toString()).toBe(
      "- [ ] Bins [[2026-11-02]] 🔁 every 2 weeks on Monday ^b\n",
    );
    expect(arriving("Bins.md", line, Buffer.from("")).toString()).not.toContain("p8w4tc");
    // Obsidian Tasks' own form has no identity and stays exactly as written; other files untouched.
    const tasks = Buffer.from("- [ ] Water 🔁 every week 📅 2026-11-02\n");
    expect(arriving("Water.md", undefined, tasks)).toBe(tasks);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    expect(arriving("a.png", undefined, png)).toBe(png);
    expect(
      readRepeat(
        arriving("Bins.md", undefined, Buffer.from(line.replace(" ^b", "")))
          .toString()
          .trimEnd(),
      ),
    ).toBeNull();
  });
});
