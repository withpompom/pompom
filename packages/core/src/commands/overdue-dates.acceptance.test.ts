// Registry acceptance tests, before implementation. Every file belongs to a temporary vault.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import { runForClient } from "../privacy/egress.ts";
import type { TableDate } from "../tables/coming.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

const TODAY = "2026-11-23";
const NOW = Date.parse(`${TODAY}T12:00:00Z`);
const day = (offset: number) => {
  const d = new Date(NOW);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
type DateItem = TableDate & { path: string; title: string; row?: string; column?: number };
type TodayOutput = { dates?: DateItem[]; overdueDates?: DateItem[] };

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const note = (title: string, offsets: number[], header = "Renewal date") =>
  [
    `# ${title}`,
    "",
    `| Name | ${header} |`,
    "| --- | --- |",
    ...offsets.map((offset, i) => `| ${title} item ${i + 1} | ${day(offset)} |`),
    "",
  ].join("\n");
const context = (client: "browser" | "cli" = "browser", tables = true, now = NOW) => {
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client,
    now,
    features: { ...featuresAtStart(), tables },
  });
  opened.push(ctx);
  return ctx;
};
const command = () => {
  const found = COMMANDS.find((c) => c.name === "today");
  if (!found) throw new Error("today is missing from the command registry");
  return found;
};
const today = async (ctx: Context, input: Record<string, unknown> = { ahead: 14 }) => {
  const c = command();
  const result = await runForClient(c, ctx, c.input.parse(input));
  return c.output.parse(result.output) as TodayOutput;
};

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Dublin");
  dir = mkdtempSync(join(tmpdir(), "pompom-overdue-dates-"));
  root = join(dir, "vault");
  vi.stubEnv("POMPOM_GRANTS_DIR", join(dir, "grants"));
  put("pompom.yaml", "version: 1\nid: 0v3rdv3d4t35zzzz\nprivate_tags: [health]\n");
});
afterEach(() => {
  for (const ctx of opened.splice(0)) ctx.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("overdueDates sorts across notes and preserves the full table-date item shape", async () => {
  put("A.md", note("A", [-2, -8, 5]));
  put("Z.md", note("Z", [-40, -1, 10]));
  const result = await today(context());
  const item = (title: string, row: number, offset: number): DateItem => ({
    path: `${title}.md`,
    title,
    line: 4 + row,
    tableLine: 3,
    heading: title,
    words: `${title} item ${row}`,
    header: "Renewal date",
    written: day(offset),
    day: day(offset),
  });
  // Overdue's carry the row as written and the column too (review r1), to open the cell to edit.
  const late = (title: string, row: number, offset: number): DateItem => ({
    ...item(title, row, offset),
    row: `| ${title} item ${row} | ${day(offset)} |`,
    column: 1,
  });
  expect(result.overdueDates).toEqual([
    late("Z", 1, -40),
    late("A", 2, -8),
    late("A", 1, -2),
    late("Z", 2, -1),
  ]);
  expect(result.dates).toEqual([item("A", 3, 5), item("Z", 3, 10)]);
});

test.each([{}, { date: day(-1), ahead: 14 }, { date: day(1), ahead: 14 }])(
  "table date fields are absent when dates would be absent: %j",
  async (input) => {
    put("Renewals.md", note("Renewals", [-10, -2, 5]));
    const result = await today(context(), input);
    expect(result).not.toHaveProperty("dates");
    expect(result).not.toHaveProperty("overdueDates");
  },
);

test("the tables feature switched off omits both date fields", async () => {
  put("Renewals.md", note("Renewals", [-10, -2, 5]));
  const result = await today(context("browser", false));
  expect(result).not.toHaveProperty("dates");
  expect(result).not.toHaveProperty("overdueDates");
});

test("today with tables on returns empty arrays when there are no table dates", async () => {
  const result = await today(context(), { date: TODAY, ahead: 14 });
  expect(result.dates).toEqual([]);
  expect(result.overdueDates).toEqual([]);
});

test("the owner sees private dates but the scoped client receives public dates only", async () => {
  put("Public.md", note("Public", [-3, 2, 3]));
  put("Private/Secret papers.md", note("SECRET-FOLDER", [-10, 2, 3]));
  put("Health.md", `---\ntags: [health]\n---\n${note("SECRET-TAG", [-5, 2, 3])}`);
  const owner = await today(context());
  expect(owner.overdueDates?.map((d) => d.path)).toEqual([
    "Private/Secret papers.md",
    "Health.md",
    "Public.md",
  ]);
  const restricted = await today(context("cli"));
  expect(restricted.overdueDates?.map((d) => d.path)).toEqual(["Public.md"]);
  expect(restricted.dates?.map((d) => d.path)).toEqual(["Public.md", "Public.md"]);
  expect(JSON.stringify(restricted)).not.toMatch(/SECRET|Secret papers|Health\.md/);
  expect(command().format(restricted)).not.toMatch(/SECRET|Secret papers|Health/);
});

test("the scoped handler rechecks a note made private since the index read it", async () => {
  const text = note("Newly secret", [-3, 2, 3]);
  put("Changed.md", text);
  put("Public.md", note("Public", [-2, 2, 3]));
  const ctx = context("cli");
  expect((await today(ctx)).overdueDates?.map((d) => d.path)).toContain("Changed.md");
  // Deliberately do not sync: bytes now, not the old index's privacy, decide for this caller.
  put("Changed.md", `---\ntags: [health]\n---\n${text}`);
  const result = await today(ctx);
  expect(result.overdueDates?.map((d) => d.path)).toEqual(["Public.md"]);
  expect(JSON.stringify(result)).not.toMatch(/Newly secret|Changed\.md/);
});

test("editing the date to the future removes it from overdueDates and puts it in dates", async () => {
  const text = note("Renewals", [-3, 10, 20]);
  put("Renewals.md", text);
  const ctx = context();
  const before = await today(ctx);
  expect(before.overdueDates?.map((d) => d.words)).toEqual(["Renewals item 1"]);
  // Simulate another editor changing only the date in this temporary vault, then indexing it.
  put("Renewals.md", text.replace(day(-3), day(5)));
  ctx.index().sync();
  const after = await today(ctx);
  expect(after.overdueDates).toEqual([]);
  expect(after.dates?.map((d) => [d.words, d.day])).toEqual([
    ["Renewals item 1", day(5)],
    ["Renewals item 2", day(10)],
    ["Renewals item 3", day(20)],
  ]);
});

test("an unchanged overdue date stays listed on a later day", async () => {
  put("Renewals.md", note("Renewals", [-40, -3, -1]));
  const first = await today(context());
  expect(first.overdueDates).toHaveLength(3);
  const later = await today(context("browser", true, NOW + 60 * 86_400_000));
  expect(later.overdueDates).toEqual(first.overdueDates);
});

test("overdue command output excludes logs and dates with reminders", async () => {
  put("Read.md", note("Read", [-20, -10, 5], "Finished"));
  put(
    "Renewals.md",
    `${note("Renewals", [-20, -5, 5])}\n- [ ] Renew Renewals item 1 (${day(-20)}) [[Daily/${day(-30)}]]\n`,
  );
  expect((await today(context())).overdueDates?.map((d) => d.words)).toEqual(["Renewals item 2"]);
});

test("text format lists overdue table dates in their own block, oldest first", async () => {
  put("Renewals.md", note("Renewals", [-2, -10, 5]));
  const output = await today(context());
  const formatted = command().format(output);
  expect(formatted).toContain(
    [
      "Overdue in tables:",
      `  Renewals item 2, Renewal date ${day(-10)}  (Renewals)`,
      `  Renewals item 1, Renewal date ${day(-2)}  (Renewals)`,
    ].join("\n"),
  );
  expect(formatted).toContain(
    `Coming up in tables:\n  Renewals item 3, Renewal date ${day(5)}  (Renewals)`,
  );
});
