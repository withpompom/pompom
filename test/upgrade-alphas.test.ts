// Card L (docs/test-patterns-plan.md section 8): a vault, its cache and Pompom's home as each old
// alpha left them (fixtures/upgrade, made once by scripts/upgrade-fixtures/make-fixture.sh) are
// opened by the build under test. Nothing the user wrote changes, no commit is rewritten, and
// captures, recent saves, changes, the trash, pins, settings and reminders all still read back.
// Shapes of the answers have moved since the alphas, so fields are compared, never whole answers.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runCli } from "../apps/cli/src/cli.ts";
import Database from "../packages/core/node_modules/better-sqlite3";
import { readFeatures } from "../packages/core/src/features.ts";
import { closeAndWait } from "./close-server.ts";

const FIXTURES = join(import.meta.dirname, "../fixtures/upgrade");
const ALPHAS = readdirSync(FIXTURES)
  .map((f) => /^alpha\.(\d+)\.tgz$/.exec(f)?.[1])
  .filter((n): n is string => n !== undefined)
  .sort((a, b) => Number(a) - Number(b));

const keychain = { get: async () => null, set: async () => {}, delete: async () => false };
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/** Every file under a folder, as paths relative to it with forward slashes. */
function filesUnder(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(dir, r) : [r];
  });
}

test("there are fixtures from the alphas friends have", () => {
  expect(ALPHAS).toEqual(expect.arrayContaining(["25", "29"]));
});

for (const alpha of ALPHAS) {
  describe(`a vault left by 0.1.0-alpha.${alpha}`, () => {
    let root: string;
    let vault: string;
    let cache: string;
    let pompomHome: string;
    let keptHash: string;
    let grantsCopied: string[] = [];
    const before = process.env.POMPOM_HOME;

    /** The VM's folder, /home/cardl/w-<N>, put at this test's own, as the same install would find it. */
    const OLD = `/home/cardl/w-${alpha}`;
    const moved = (s: string) =>
      s.split(`${OLD}/vault`).join(vault).split(`${OLD}/cache`).join(cache).split(OLD).join(root);
    const movedJson = (v: unknown): unknown =>
      typeof v === "string"
        ? moved(v)
        : Array.isArray(v)
          ? v.map(movedJson)
          : v && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, movedJson(x)]))
            : v;

    /** A column's text: JSON moved inside its strings (a Windows path's backslashes escaped), else as it is. */
    const movedText = (v: string) => {
      try {
        const parsed: unknown = JSON.parse(v);
        if (parsed !== null && typeof parsed === "object") return JSON.stringify(movedJson(parsed));
      } catch {
        // Not JSON: plain text.
      }
      return moved(v);
    };

    function moveFolders() {
      const config = join(pompomHome, "config.json");
      writeFileSync(config, `${JSON.stringify(movedJson(json(config)), null, 2)}\n`);
      const captures = join(pompomHome, "captures");
      for (const id of readdirSync(captures)) {
        const box = join(captures, id);
        writeFileSync(
          join(box, "vault-path"),
          moved(readFileSync(join(box, "vault-path"), "utf8")),
        );
        for (const c of readdirSync(box, { withFileTypes: true })) {
          const file = join(box, c.name, "capture.json");
          if (c.isDirectory() && statSync(file, { throwIfNoEntry: false }))
            writeFileSync(file, JSON.stringify(movedJson(json(file))));
        }
        const db = new Database(join(box, "queue.db"));
        try {
          const tables = db
            .prepare("select name from sqlite_master where type = 'table'")
            .all() as { name: string }[];
          for (const { name } of tables) {
            const cols = db.prepare(`pragma table_info("${name}")`).all() as {
              name: string;
              type: string;
            }[];
            for (const col of cols.filter((c) => /text/i.test(c.type))) {
              const rows = db
                .prepare(
                  `select rowid, "${col.name}" as v from "${name}" where "${col.name}" like ?`,
                )
                .all(`%${OLD}%`) as { rowid: number; v: string }[];
              for (const r of rows)
                db.prepare(`update "${name}" set "${col.name}" = ? where rowid = ?`).run(
                  movedText(r.v),
                  r.rowid,
                );
            }
          }
        } finally {
          db.close();
        }
      }
    }

    /**
     * The alpha ran an hour ago. Recent undo keeps 7 days (history.ts, `#prune`), and these archives
     * were made on 27 and 29 November 2026, so without this their changes were tidied away on the
     * first open from 4 December on and the changes list came back empty (Q head, 9 December 2026).
     * Changes and versions move by the same amount, so their order and gaps stay as the alpha left them.
     */
    function madeRecent() {
      const db = new Database(join(cache, "records.db"));
      try {
        const { m } = db
          .prepare(
            "select max(at) as m from (select at from changes union all select at from versions)",
          )
          .get() as { m: number | null };
        const by = m === null ? 0 : Date.now() - 3_600_000 - m;
        if (by > 0) {
          db.prepare("update changes set at = at + ?").run(by);
          db.prepare("update versions set at = at + ?").run(by);
        }
      } finally {
        db.close();
      }
    }

    async function cli(...args: string[]) {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(
        [...args, "--vault", vault, "--cache-dir", cache, "--json"],
        { out: (t) => out.push(t), err: (t) => err.push(t) },
        { cwd: root },
      );
      expect(code, `${args.join(" ")}: ${err.join("\n")}`).toBe(0);
      return JSON.parse(out.join("\n"));
    }

    const expected = (name: string) => json(join(root, `expect-${name}.json`));

    beforeAll(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), `pompom-upgrade-${alpha}-`)));
      // The archive by a relative name: GNU tar (Git Bash on Windows) reads `C:` in one as a host.
      execFileSync("tar", ["-xzf", `alpha.${alpha}.tgz`, "-C", root], { cwd: FIXTURES });
      vault = join(root, "vault");
      cache = join(root, "cache");
      pompomHome = join(root, "home", ".pompom");
      moveFolders();
      madeRecent();
      keptHash = sha256(join(pompomHome, `kept-0.1.0-alpha.${alpha}`, "vault-like", "Inside.md"));
      process.env.POMPOM_HOME = pompomHome;
      // Grants follow the account: this test runner's grants folder (test/setup.ts) takes them.
      const grants = join(root, "grants", "grants");
      const to = process.env.POMPOM_GRANTS_DIR as string;
      mkdirSync(to, { recursive: true, mode: 0o700 });
      grantsCopied = readdirSync(grants).map((f) => {
        copyFileSync(join(grants, f), join(to, f));
        return join(to, f);
      });
    });

    afterAll(() => {
      if (before === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = before;
      for (const f of grantsCopied) rmSync(f, { force: true });
      rmSync(root, { recursive: true, force: true });
    });

    test("it says which alpha made it", () => {
      expect(readFileSync(join(root, "VERSION"), "utf8").trim()).toBe(`0.1.0-alpha.${alpha}`);
    });

    // The new build may read the alpha's index or rebuild it (a cache schema moved since): either
    // way every note must be found, so this test does not say which.
    test("the index is read or rebuilt and every note is found again", async () => {
      await cli("index");
      const notes = await cli("notes");
      const list: { path: string }[] = Array.isArray(notes) ? notes : notes.notes;
      const paths = list.map((n) => n.path);
      for (const p of ["Plain English.md", "New name.md", "中文笔记.md", "Mixed 中英.md"])
        expect(paths).toContain(p);
      expect(paths).not.toContain("Old name.md");
      expect(paths).not.toContain("To trash.md");
      expect(paths.some((p) => p.includes("Inside"))).toBe(false);
    });

    test("captures waiting in the queue are still there", async () => {
      const got = await cli("capture", "list");
      const want = expected("captures");
      const pick = (c: {
        id: string;
        kind: string;
        title: string;
        state: string;
        privacy: string;
      }) => ({ id: c.id, kind: c.kind, title: c.title, state: c.state, privacy: c.privacy });
      expect(want.captures).toHaveLength(2);
      expect(
        got.captures
          .map(pick)
          .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)),
      ).toEqual(
        want.captures
          .map(pick)
          .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)),
      );
    });

    test("settings read back as they were set", async () => {
      const got = (await cli("settings", "show")).settings;
      const want = expected("settings").settings;
      expect(want.private_tags).toEqual(["secret"]);
      for (const k of ["id", "private_tags", "theme", "english"])
        expect(got[k], k).toEqual(want[k]);
    });

    test("recent saves keep the one named Added stakes", async () => {
      const got = await cli("history", "list", "Plain English");
      const want = expected("history");
      const stakes = want.versions.find((v: { reason: string }) => v.reason === "Added stakes");
      expect(stakes).toBeTruthy();
      expect(got.versions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ reason: "Added stakes", hash: stakes.hash }),
        ]),
      );
      for (const c of want.checkpoints)
        expect(got.checkpoints.map((x: { commit: string }) => x.commit)).toContain(c.commit);
    });

    test("the changes list keeps the rename, the trash and the pins", async () => {
      const got = await cli("change", "list");
      const reasons = got.changes.map((c: { reason: string }) => c.reason);
      for (const c of expected("changes").changes) expect(reasons).toContain(c.reason);
      expect(reasons).toContain("Renamed Old name to New name");
    });

    test("the trash still holds To trash", async () => {
      const got = await cli("trash", "list");
      const want = expected("trash").deletions;
      expect(want.map((d: { title: string }) => d.title)).toContain("To trash");
      for (const d of want)
        expect(got.deletions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: d.id, path: d.path, title: d.title }),
          ]),
        );
    });

    test("pins are kept, in their order", async () => {
      const pick = (p: { path: string; gone: boolean }) => [p.path, p.gone];
      const want = expected("pins").pins.map(pick);
      expect(want).toHaveLength(2);
      expect((await cli("pins")).pins.map(pick)).toEqual(want);
    });

    test("the task's reminder is still set for its day", async () => {
      expect((await cli("reminders")).notifications).toBe(expected("reminders").notifications);
      const got = await cli("reminders", "--date", "2026-12-01");
      expect(got.reminders).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: "Daily/2026-12-01.md",
            time: "09:00",
            text: expect.stringContaining("call the plumber"),
          }),
        ]),
      );
    });

    test("the saved Graph view is still there", async () => {
      const got = await cli("graph", "views");
      expect(got.views).toEqual([expect.objectContaining({ name: "Garden", text: "#garden" })]);
    });

    test("the server starts on it and catches up", async () => {
      // An hour after the alpha's own deletion, whatever today is: a start empties the trash of what
      // is 30 days old, and from 27 December 2026 on that was the note these archives trashed.
      const deleted = expected("trash").deletions.map((d: { deletedAt: number }) => d.deletedAt);
      const now = Math.max(...deleted) + 3_600_000;
      expect(now).toBeGreaterThan(3_600_000);
      const server = await startServer({
        vault,
        cacheDir: cache,
        port: 0,
        now: () => now,
        // The fixture's home sits deep in the temporary folder: a Unix socket's path there would
        // pass the 104 bytes macOS allows, so the CLI's door is the loopback one, as on Windows.
        cliOverLoopback: true,
        keychain: keychain as unknown as Keychain,
        notifyMac: async () => {},
        remindEvery: 3_600_000,
        features: readFeatures({}),
      });
      try {
        const until = Date.now() + 30_000;
        while (!server.host.status.lastSync && Date.now() < until)
          await new Promise((r) => setTimeout(r, 50));
        expect(server.host.status.lastSync).toBeTruthy();
        await server.historyReady;
      } finally {
        await closeAndWait(server);
      }
    }, 60_000);

    test("every file the user kept is byte for byte as the alpha left it", () => {
      const lines = readFileSync(join(root, "expect-files.txt"), "utf8").trim().split("\n");
      expect(lines.length).toBeGreaterThan(10);
      for (const line of lines) {
        const [hash, rel] = [line.slice(0, 64), line.slice(66).replace(/^\.\//, "")];
        // pompom.yaml is Pompom's own settings file: its values are checked through settings show.
        if (rel === "pompom.yaml") continue;
        expect(sha256(join(vault, rel)), rel).toBe(hash);
      }
      expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).toMatch(/theme: *"?dark/);
    });

    test("no commit is rewritten: the alpha's history is the start of today's", () => {
      const want = readFileSync(join(root, "expect-git.txt"), "utf8").trim().split("\n");
      const got = execFileSync("git", ["-C", vault, "log", "--format=%H %s"], { encoding: "utf8" })
        .trim()
        .split("\n");
      expect(got.length).toBeGreaterThanOrEqual(want.length);
      expect(got.slice(got.length - want.length)).toEqual(want);
    });

    test("the folder an old install kept is left alone", () => {
      const kept = join(pompomHome, `kept-0.1.0-alpha.${alpha}`);
      expect(filesUnder(kept)).toEqual(["vault-like/Inside.md"]);
      expect(sha256(join(kept, "vault-like", "Inside.md"))).toBe(keptHash);
    });
  });
}
