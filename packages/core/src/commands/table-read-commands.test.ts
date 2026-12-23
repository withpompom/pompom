import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { featuresAtStart } from "../features.ts";
import { guideData } from "../guide/generate.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS, onlyOn } from "./all.ts";
import { Context } from "./context.ts";
import { allows, type Command, guestMayRun } from "./registry.ts";
import { TABLE_READ_COMMANDS } from "./table-read-commands.ts";

// Invented values of the renewal list's shape: never a real document's numbers.
const RENEWALS = [
  "# Renewals",
  "",
  "## Papers",
  "",
  "| Name | Renewal date | Type | Nr. | Cost |",
  "| --- | --- | --- | --- | --- |",
  "| Passport | 2027.03.02 | ID | XQ1234567 | €95.00 |",
  "| Pet insurance | 2026.09.14 | Insurance | 4471A220 | €420.50 |",
  "| Driving licence | 2028.01.20 | ID | DL0099812 | €43.00 |",
  "| Road tax | 2026.12.01 | Tax |  | €190.00 |",
  "| Home insurance | 2027.05.30 | Insurance | 88120K | €310.25 |",
  "",
  "After.",
  "",
].join("\n");
const VAULT_ID = "t4b13r34dc0mmd51";

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const ctxFor = (client: "cli" | "browser" | "guest", tables = true) => {
  const c = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client,
    features: { ...featuresAtStart(), tables },
  });
  opened.push(c);
  return c;
};
const command = (name: string) => {
  const c = TABLE_READ_COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`Missing ${name}`);
  return c as Command;
};
const run = async (name: string, client: "cli" | "browser", input: Record<string, unknown>) => {
  const c = command(name);
  const ctx = ctxFor(client);
  ctx.index().sync();
  return (await runForClient(c, ctx, c.input.parse(input))).output as Record<string, unknown>;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-table-read-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: []\n`);
  put("Renewals.md", RENEWALS);
  put("Private/Secret renewals.md", RENEWALS);
});
afterEach(() => {
  for (const c of opened.splice(0)) c.close();
  rmSync(dir, { recursive: true, force: true });
});

test("table kinds names each column's kind and why", async () => {
  const o = await run("table kinds", "browser", { note: "Renewals" });
  expect(o).toMatchObject({ path: "Renewals.md", table: 1, line: 5 });
  const kinds = (o.columns as { header: string; kind: string; why: string }[]).map((c) => [
    c.header,
    c.kind,
  ]);
  expect(kinds).toEqual([
    ["Name", "text"],
    ["Renewal date", "date"],
    ["Type", "choice"],
    ["Nr.", "identifier"],
    ["Cost", "money"],
  ]);
  for (const c of o.columns as { why: string }[]) expect(c.why).not.toBe("");
});

test("table show sorts, shows only and finds, for now, writing nothing", async () => {
  const sorted = await run("table show", "browser", { note: "Renewals", sort: "Renewal date" });
  expect((sorted.rows as { cells: string[] }[]).map((r) => r.cells[0])).toEqual([
    "Pet insurance",
    "Road tax",
    "Passport",
    "Home insurance",
    "Driving licence",
  ]);
  expect(sorted.said).toBe("Sorted by Renewal date");
  const falling = await run("table show", "browser", { note: "Renewals", sort: "B:desc" });
  expect((falling.rows as { row: number }[]).map((r) => r.row)).toEqual([3, 5, 1, 4, 2]);
  const only = await run("table show", "browser", { note: "Renewals", only: "Type=insurance" });
  expect((only.rows as { cells: string[] }[]).map((r) => r.cells[0])).toEqual([
    "Pet insurance",
    "Home insurance",
  ]);
  expect(only.said).toBe("Showing 2 of 5");
  // Find marks rows; none is hidden, so the table never jumps.
  const found = await run("table show", "browser", { note: "Renewals", find: "licence" });
  expect((found.rows as { match: boolean }[]).map((r) => r.match)).toEqual([
    false,
    false,
    true,
    false,
    false,
  ]);
  await expect(run("table show", "browser", { note: "Renewals", sort: "Colour" })).rejects.toThrow(
    /no column "Colour"/,
  );
});

test("table sum adds money exactly and says what it left out", async () => {
  const o = await run("table sum", "browser", { note: "Renewals", table: 1, cells: "E" });
  expect(o).toMatchObject({ count: 5, excluded: 0, sum: "1058.75", mixedCurrencies: false });
  const ids = await run("table sum", "browser", { note: "Renewals", table: 1, cells: "D1:D5" });
  // Identifiers are never summed.
  expect(ids.sum).toBeUndefined();
  await expect(
    run("table sum", "browser", { note: "Renewals", table: 1, cells: "1 to 3" }),
  ).rejects.toThrow(/a range/);
  // Rows far past the table's end are left out at once (Codex review: 2^53 never ended).
  await expect(
    run("table sum", "browser", { note: "Renewals", table: 1, cells: "A9007199254740992" }),
  ).rejects.toThrow(/not in the table/);
  const tail = await run("table sum", "browser", {
    note: "Renewals",
    table: 1,
    cells: "E4:E1000000000",
  });
  expect(tail).toMatchObject({ count: 2, sum: "500.25" });
});

test("table values gives a column's values most used first, found as typed, by Pinyin too", async () => {
  const o = await run("table values", "browser", { note: "Renewals", column: "Type" });
  expect(o).toMatchObject({ column: 3, header: "Type", kind: "choice" });
  expect(o.values).toEqual([
    { value: "ID", count: 2, pinyin: [] },
    { value: "Insurance", count: 2, pinyin: [] },
    { value: "Tax", count: 1, pinyin: [] },
  ]);
  const typed = await run("table values", "browser", {
    note: "Renewals",
    column: "C",
    typed: "in",
  });
  expect((typed.values as { value: string }[]).map((v) => v.value)).toEqual(["Insurance"]);
  const zh = [
    "| 名字 | 状态 |",
    "| --- | --- |",
    "| a | 进行中 |",
    "| b | 已完成 |",
    "| c | 进行中 |",
    "| d | 未开始 |",
    "",
  ].join("\n");
  put("Zh.md", zh);
  const all = await run("table values", "browser", { note: "Zh", column: "状态" });
  const first = (all.values as { value: string; pinyin: string[] }[])[0];
  expect(first?.value).toBe("进行中");
  expect(first?.pinyin).toEqual(expect.arrayContaining(["jinxingzhong", "jxz"]));
  for (const [typed, want] of [
    ["jx", ["进行中"]],
    ["yiwan", ["已完成"]],
    ["wks", ["未开始"]],
    ["进", ["进行中"]],
  ] as const) {
    const r = await run("table values", "browser", { note: "Zh", column: "2", typed });
    expect((r.values as { value: string }[]).map((v) => v.value)).toEqual(want);
  }
});

test("table rows gives each row as a record, bound to the note's hash", async () => {
  const o = await run("table rows", "browser", { note: "Renewals" });
  expect(o.hash).toBe(sha256(Buffer.from(RENEWALS)));
  const t = (
    o.tables as { heading: string; line: number; rows: { line: number; words: string }[] }[]
  )[0];
  expect(t).toMatchObject({ table: 1, line: 5, heading: "Papers" });
  expect(t?.rows[1]).toMatchObject({
    line: 8,
    words:
      "Name: Pet insurance; Renewal date: 2026.09.14; Type: Insurance; Nr.: 4471A220; Cost: €420.50",
  });
});

test("from the browser, the editor's unsaved words are read, and no hash is given", async () => {
  const text = RENEWALS.replace("Road tax", "Road tax, paid");
  const o = await run("table rows", "browser", { note: "Renewals", text });
  expect(o.hash).toBeUndefined();
  expect(JSON.stringify(o)).toContain("Road tax, paid");
});

test("a note with no table, or the wrong one, gets fixed words", async () => {
  put("Plain.md", "# Plain\n\nNo table here.\n");
  await expect(run("table kinds", "browser", { note: "Plain" })).rejects.toThrow(
    /no table in that note/,
  );
  await expect(run("table kinds", "browser", { note: "Renewals", table: 2 })).rejects.toThrow(
    /has 1 table/,
  );
  await expect(run("table kinds", "browser", { note: "Renewals", line: 6 })).rejects.toThrow(
    /no table on that line/,
  );
});

test("the Private grant matrix: screens and the granted terminal read a private note; the terminal without it finds no such note", async () => {
  // Pompom's own screens.
  const screens = await run("table rows", "browser", { note: "Private/Secret renewals.md" });
  expect(JSON.stringify(screens)).toContain("Pet insurance");
  for (const name of ["table kinds", "table show", "table sum", "table values", "table rows"]) {
    const input: Record<string, unknown> = { note: "Private/Secret renewals.md" };
    if (name === "table sum") input.cells = "E";
    if (name === "table values") input.column = "Name";
    // The terminal without the grant: as a note that does not exist, naming nothing of it.
    setGrant(VAULT_ID, "cli", false);
    const e = await run(name, "cli", input).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(JSON.stringify({ m: (e as Error).message, e })).not.toContain("Pet insurance");
    // A public note it reads as it is.
    const pub = await run(name, "cli", { ...input, note: "Renewals" });
    expect(pub.path).toBe("Renewals.md");
    // With the grant, the private note too.
    setGrant(VAULT_ID, "cli", true);
    const granted = await run(name, "cli", input);
    expect(granted.path).toBe("Private/Secret renewals.md");
  }
  // The terminal has no editor: its "unsaved words" are refused without the grant.
  setGrant(VAULT_ID, "cli", false);
  await expect(
    run("table rows", "cli", { note: "Renewals", text: "| a | b |\n| - | - |\n| 1 | 2 |\n" }),
  ).rejects.toThrow();
});

test("a note gone private since the index read it is still left out without the grant", async () => {
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  const ctx = ctxFor("cli");
  ctx.index().sync();
  // Made private by a private tag in its words, after the index last looked.
  put("Renewals.md", `---\ntags: [secret]\n---\n${RENEWALS}`);
  setGrant(VAULT_ID, "cli", false);
  const c = command("table rows");
  const e = await runForClient(c, ctx, c.input.parse({ note: "Renewals" })).catch((x) => x);
  expect(e).toBeInstanceOf(Error);
  expect(JSON.stringify(e)).not.toContain("Pet insurance");
});

test("your terminal and your screens only, never MCP or guests yet; off with the tables piece", () => {
  for (const c of TABLE_READ_COMMANDS) {
    expect(COMMANDS).toContain(c);
    expect(c.clients).toEqual(["cli", "browser"]);
    expect(c.effects.vault).toBe("read");
    expect(allows(c, "guest")).toBe(false);
    expect(guestMayRun(c, { scope: "read", private: true })).toBe(false);
    expect(c.scoped).toBeTypeOf("function");
  }
  expect(
    guideData(TABLE_READ_COMMANDS, { rights: { scope: "read", private: true } }).tools,
  ).toEqual([]);
  const off = onlyOn(COMMANDS, { ...featuresAtStart(), tables: false });
  for (const c of TABLE_READ_COMMANDS) expect(off).not.toContain(c);
});

test("tables list names each table by note and heading, with its columns, found by its words", async () => {
  put(
    "Books.md",
    "# Books\n\n## Reading list\n\n| Title | Done |\n| - | - |\n| Middlemarch | no |\n",
  );
  put("读书.md", "## 书单\n\n| 书名 | 作者 |\n| - | - |\n| 红楼梦 | 曹雪芹 |\n");
  const all = (await run("tables list", "browser", {})).tables as Record<string, unknown>[];
  expect(all.map((t) => t.path).sort()).toEqual(
    ["Books.md", "Private/Secret renewals.md", "Renewals.md", "读书.md"].sort(),
  );
  const found = (await run("tables list", "browser", { find: "reading LIST" })).tables;
  expect(found).toEqual([
    {
      path: "Books.md",
      title: "Books",
      table: 1,
      line: 5,
      heading: "Reading list",
      columns: ["Title", "Done"],
      rows: 1,
    },
  ]);
  // Chinese inside a heading, as written.
  const zh = (await run("tables list", "browser", { find: "书" })).tables as { path: string }[];
  expect(zh.map((t) => t.path)).toEqual(["读书.md"]);
  // The note's title by its first words comes before a heading that only holds them.
  const renewals = (await run("tables list", "browser", { find: "renewals" })).tables as {
    path: string;
  }[];
  expect(renewals[0]?.path).toBe("Renewals.md");
});

test("tables list without the grant leaves private notes out, says so, and names nothing of them", async () => {
  setGrant(VAULT_ID, "cli", false);
  const c = command("tables list");
  const ctx = ctxFor("cli");
  ctx.index().sync();
  const ran = await runForClient(c, ctx, c.input.parse({ find: "renewals" }));
  const out = ran.output as { tables: { path: string }[] };
  expect(out.tables.map((t) => t.path)).toEqual(["Renewals.md"]);
  expect(ran.leftOut).toBe(true);
  expect(JSON.stringify(out)).not.toContain("Secret");
  setGrant(VAULT_ID, "cli", true);
  const granted = (await runForClient(c, ctx, c.input.parse({ find: "renewals" }))).output as {
    tables: { path: string }[];
  };
  expect(granted.tables.map((t) => t.path).sort()).toEqual(
    ["Private/Secret renewals.md", "Renewals.md"].sort(),
  );
});

test("tables list without the grant says it left something out whatever the words, so a private note's words cannot be found by asking (Codex review)", async () => {
  setGrant(VAULT_ID, "cli", false);
  const c = command("tables list");
  const ctx = ctxFor("cli");
  ctx.index().sync();
  const only = await runForClient(c, ctx, c.input.parse({ find: "secret" }));
  const none = await runForClient(c, ctx, c.input.parse({ find: "nothing like this" }));
  expect(only.output).toEqual({ tables: [] });
  expect(none.output).toEqual({ tables: [] });
  expect(only.leftOut).toBe(none.leftOut);
});

test("tables list without the grant never shows an older file's heading or columns at the same path (Codex review)", async () => {
  const ctx = ctxFor("cli");
  put("Plans.md", "## Orion\n\n| Codename | Budget |\n| --- | --- |\n| a | 1 |\n");
  ctx.index().sync();
  // Another file at the same path, public too, not yet read by the index.
  put("Plans.md", "## Garden\n\n| Plant | Water |\n| --- | --- |\n| fern | weekly |\n");
  setGrant(VAULT_ID, "cli", false);
  const c = command("tables list");
  const ran = await runForClient(c, ctx, c.input.parse({}));
  expect(JSON.stringify(ran.output)).not.toContain("Orion");
  expect(JSON.stringify(ran.output)).not.toContain("Codename");
});

test("tables list leaves out a note gone private since the index read it", async () => {
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  const ctx = ctxFor("cli");
  ctx.index().sync();
  put("Renewals.md", `---\ntags: [secret]\n---\n${RENEWALS}`);
  setGrant(VAULT_ID, "cli", false);
  const c = command("tables list");
  const ran = await runForClient(c, ctx, c.input.parse({}));
  expect(JSON.stringify(ran.output)).not.toContain("Renewal date");
  expect(ran.leftOut).toBe(true);
});
