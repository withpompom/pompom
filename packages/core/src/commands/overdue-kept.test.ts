// Overdue's table dates kept until the row's date changes (review r1, Opus 1 and Codex 3): the dates
// listed are kept in the vault's cache, so one stays listed once its column stops looking ahead.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import { runForClient } from "../privacy/egress.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-30T12:00:00Z");

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const context = (now: number, cache = "cache") => {
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, cache),
    client: "browser",
    now,
    features: { ...featuresAtStart(), tables: true },
  });
  opened.push(ctx);
  return ctx;
};
const today = async (ctx: Context) => {
  const c = COMMANDS.find((x) => x.name === "today");
  if (!c) throw new Error("no today command");
  const result = await runForClient(c, ctx, c.input.parse({ ahead: 14 }));
  return c.output.parse(result.output) as { overdueDates?: { words: string; column?: number }[] };
};
const plan = (draft: string) =>
  `# Launch\n\n| Step | When |\n| --- | --- |\n| Draft the letter | ${draft} |\n| Print | 2026-12-05 |\n| Post | 2026-12-06 |\n`;

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Dublin");
  dir = mkdtempSync(join(tmpdir(), "pompom-overdue-kept-"));
  root = join(dir, "vault");
  vi.stubEnv("POMPOM_GRANTS_DIR", join(dir, "grants"));
  put("pompom.yaml", "version: 1\nid: 0v3rdu3k3ptzzzzz\n");
});
afterEach(() => {
  for (const ctx of opened.splice(0)) ctx.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("listed on 30 Nov, still listed on 11 Dec once the column's last date has passed; its date edited, gone", async () => {
  put("Launch.md", plan("2026-11-20"));
  expect((await today(context(NOW))).overdueDates?.map((d) => d.words)).toEqual([
    "Draft the letter",
  ]);
  // 11 December: Print and Post (5, 6 Dec) have passed too, so the column no longer looks ahead; Draft stays,
  // and they, never listed, are not.
  const later = context(NOW + 11 * DAY);
  expect((await today(later)).overdueDates?.map((d) => d.words)).toEqual(["Draft the letter"]);
  // The kept file holds hashes only, never a note's words.
  const file = readFileSync(join(dir, "cache", "overdue-kept.json"), "utf8");
  expect(file).not.toMatch(/Draft|letter|When|2026-11-20/);
  // The row's date edited to another past day: not the date listed, so gone.
  put("Launch.md", plan("2026-11-21"));
  later.index().sync();
  expect((await today(later)).overdueDates).toEqual([]);
});

test("a note gone from the vault is let go from the kept file", async () => {
  put("Launch.md", plan("2026-11-20"));
  const ctx = context(NOW);
  await today(ctx);
  expect(readFileSync(join(dir, "cache", "overdue-kept.json"), "utf8")).toContain("Launch.md");
  rmSync(join(root, "Launch.md"));
  ctx.index().sync();
  expect((await today(ctx)).overdueDates).toEqual([]);
  expect(readFileSync(join(dir, "cache", "overdue-kept.json"), "utf8")).not.toContain("Launch.md");
});

test("a kept file past 4 MiB, as a large vault writes, is read back (Codex recheck)", async () => {
  put("Launch.md", plan("2026-11-20"));
  await today(context(NOW));
  const data = JSON.parse(readFileSync(join(dir, "cache", "overdue-kept.json"), "utf8")) as Record<
    string,
    string[]
  >;
  // About 50,000 other notes' kept dates, as a 100,000-note vault might hold.
  const hash = "0".repeat(32);
  for (let i = 0; i < 50_000; i++)
    data[`Projects/Area ${i}/A long note title ${i}.md`] = [hash, hash];
  const text = JSON.stringify(data);
  expect(Buffer.byteLength(text)).toBeGreaterThan(4 * 1024 * 1024);
  // A fresh cache folder, so this process reads the file rather than its memory of it.
  mkdirSync(join(dir, "big"), { recursive: true });
  writeFileSync(join(dir, "big", "overdue-kept.json"), text);
  expect((await today(context(NOW + 11 * DAY, "big"))).overdueDates?.map((d) => d.words)).toEqual([
    "Draft the letter",
  ]);
});

test.skipIf(process.platform === "win32")(
  "a pipe in the kept file's place never holds Today up (Codex recheck)",
  async () => {
    put("Launch.md", plan("2026-11-20"));
    mkdirSync(join(dir, "pipe"), { recursive: true });
    execFileSync("mkfifo", [join(dir, "pipe", "overdue-kept.json")]);
    // Without O_NONBLOCK the open waits for a writer that never comes, and this never returns.
    expect((await today(context(NOW, "pipe"))).overdueDates?.map((d) => d.words)).toEqual([
      "Draft the letter",
    ]);
  },
);
