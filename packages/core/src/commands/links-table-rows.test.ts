// Smart tables step 8 (docs/smart-table-plan.md, section 5): a backlink written in a table's row
// is that row, as label and value pairs, for the screens, the terminal and agents alike, under the
// Private rule.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { backlinkRow, backlinkRows } from "../tables/backlink-row.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import type { Command } from "./registry.ts";

// Invented values of the renewal list's shape.
const RENEWALS = [
  "# Home",
  "",
  "Sam sorts the [[Sam|papers]] out.",
  "",
  "## Renewals",
  "",
  "| Item | Who | Renewal date | Type |",
  "| --- | --- | --- | --- |",
  "| Passport | [[Sam]] | 2027.04.28 | ID |",
  "| Pet insurance | [[Jo]] | 2026.12.01 | Insurance |",
  "| Bike lock | [[Sam]] and [[Jo]] |  | Other |",
  "",
].join("\n");
const VAULT_ID = "b4c11e4b0005a001";

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const links = COMMANDS.find((c) => c.name === "links") as Command;
const run = async (client: "cli" | "browser", note: string) => {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client });
  opened.push(ctx);
  ctx.index().sync();
  return (await runForClient(links, ctx, links.input.parse({ note }))).output as {
    backlinks: { from: string; line: number; text: string; row?: unknown }[];
  };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-links-rows-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put("Sam.md", "# Sam\n");
  put("Jo.md", "# Jo\n");
  put("Home.md", RENEWALS);
});
afterEach(() => {
  for (const c of opened.splice(0)) c.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a backlink in a table's row is the row: where it is and its other cells by column, not the table's pipes", async () => {
  const out = await run("browser", "Sam");
  const rows = out.backlinks.filter((b) => b.row);
  expect(rows.map((b) => [b.line, b.row, b.text])).toEqual([
    [
      9,
      {
        in: "Renewals",
        cells: [
          { header: "Item", value: "Passport" },
          { header: "Renewal date", value: "2027.04.28" },
          { header: "Type", value: "ID" },
        ],
      },
      "Item Passport · Renewal date 2027.04.28 · Type ID",
    ],
    [
      11,
      {
        in: "Renewals",
        cells: [
          { header: "Item", value: "Bike lock" },
          { header: "Who", value: "Sam and Jo" },
          { header: "Type", value: "Other" },
        ],
      },
      "Item Bike lock · Who Sam and Jo · Type Other",
    ],
  ]);
  // A link in a paragraph is its paragraph, as before.
  const para = out.backlinks.find((b) => b.line === 3);
  expect(para?.row).toBeUndefined();
  expect(para?.text).toContain("sorts the");
});

test("the terminal gets the same row, and a table with no heading is named by its note", async () => {
  put("Jobs.md", "# Jobs\n\n| Task | Who |\n| --- | --- |\n| Hedge | [[Jo]] |\n");
  const out = await run("cli", "Jo");
  const jobs = out.backlinks.find((b) => b.from === "Jobs.md");
  expect(jobs?.row).toEqual({ in: "Jobs", cells: [{ header: "Task", value: "Hedge" }] });
  const formatted = links.format?.(out as never) ?? "";
  expect(formatted).toContain("Jobs.md: a row in Jobs: Task Hedge");
});

test("without the Private grant a private note's row is never read: its backlink is not there at all", async () => {
  put("Private/Secret.md", "# Secret\n\n| Code | Who |\n| --- | --- |\n| Orion | [[Sam]] |\n");
  setGrant(VAULT_ID, "cli", false);
  const out = await run("cli", "Sam");
  expect(JSON.stringify(out)).not.toContain("Orion");
  expect(out.backlinks.some((b) => b.from.startsWith("Private/"))).toBe(false);
});

test("a note gone private since the index read it: its row is not read, the passage left as the index holds nothing more", async () => {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
  opened.push(ctx);
  ctx.index().sync();
  put("Home.md", `---\ntags: [secret]\n---\n${RENEWALS}`);
  setGrant(VAULT_ID, "cli", false);
  const out = (await runForClient(links, ctx, links.input.parse({ note: "Sam" }))).output as {
    backlinks: { row?: unknown }[];
  };
  expect(out.backlinks.every((b) => b.row === undefined)).toBe(true);
});

test("backlinkRow: CRLF, a row with the link alone, and a line that is not a row", () => {
  const text =
    "| A | B |\r\n| - | - |\r\n| x | [[Sam]] |\r\n|  | [[Sam]] |\r\n\r\nWords [[Sam]].\r\n";
  expect(backlinkRow(text, 3, "Sam")).toEqual({
    heading: null,
    cells: [{ header: "A", value: "x" }],
  });
  // Nothing but the link: no row, the paragraph says it.
  expect(backlinkRow(text, 4, "Sam")).toBeUndefined();
  expect(backlinkRow(text, 6, "Sam")).toBeUndefined();
  expect(backlinkRow(text, 1, "Sam")).toBeUndefined();
});

test("backlinkRow: only the cell holding the link alone goes; the same words in another cell stay (Codex review)", () => {
  const text = "| Owner | Entered by |\n| --- | --- |\n| [[Sam]] | Sam |\n";
  expect(backlinkRow(text, 3, "Sam")).toEqual({
    heading: null,
    cells: [{ header: "Entered by", value: "Sam" }],
  });
});

test("backlinkRow: front matter, and a table in a quote, keep the file's own line numbers", () => {
  const text =
    "---\ntags: [a]\n---\n# T\n\n> | Item | Who |\n> | --- | --- |\n> | Pen | [[Sam]] |\n";
  expect(backlinkRow(text, 8, "Sam")).toEqual({
    heading: "T",
    cells: [{ header: "Item", value: "Pen" }],
  });
});

test("a row added above since the index read the note never puts its words under this link (Codex and Claude review)", async () => {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  opened.push(ctx);
  ctx.index().sync();
  put(
    "Home.md",
    RENEWALS.replace("| Passport |", "| Boat | [[Jo]] | 2027.01.01 | Other |\n| Passport |"),
  );
  const out = (await runForClient(links, ctx, links.input.parse({ note: "Sam" }))).output as {
    backlinks: { text: string; row?: unknown }[];
  };
  expect(JSON.stringify(out)).not.toContain("Boat");
  expect(out.backlinks.every((b) => b.row === undefined)).toBe(true);
});

test("a note with many linking rows is read once for one answer", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => `| Item ${i} | [[Sam]] |`).join("\n");
  put("Many.md", `# Many\n\n| Item | Who |\n| --- | --- |\n${rows}\n`);
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  opened.push(ctx);
  const idx = ctx.index();
  idx.sync();
  const id = (idx.db.prepare("select id from notes where path = 'Many.md'").get() as { id: number })
    .id;
  let reads = 0;
  const rowOf = backlinkRows(idx, (p) => {
    reads++;
    return readFileSync(join(root, p), "utf8");
  });
  const got = Array.from({ length: 60 }, (_, i) =>
    rowOf({ id, path: "Many.md", raw: "Sam", line: 5 + i, source: "body", embed: 0 }),
  );
  expect(got.every((r) => r?.row.in === "Many")).toBe(true);
  expect(got[59]?.text).toBe("Item Item 59");
  expect(reads).toBe(1);
});
