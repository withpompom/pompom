// biome-ignore-all lint/suspicious/noExplicitAny: command results vary by command
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseDocument } from "yaml";
import { forgetIfPrivate } from "../files/not-private.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { CATALOGUE } from "../settings/catalogue.ts";
import { readSettings } from "../vault/settings.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { PlainError } from "./registry.ts";

const TABLE =
  "| Name | Nr. |\n| --- | --- |\n| Passport | EX1234 |\n| Visa | AB2345 |\n| Licence | CD3456 |\n";
const ID = "t4b13r34dc0mmd51";
let dir: string;
let root: string;
let ctx: Context;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = () => readFileSync(join(root, "pompom.yaml"), "utf8");
const run = async (name: string, input: Record<string, unknown>, c = ctx): Promise<any> => {
  const cmd = COMMANDS.find((x) => x.name === name);
  if (!cmd) throw new Error(`Missing ${name}`);
  c.index().sync();
  return (await runForClient(cmd, c, cmd.input.parse(input))).output;
};
const changes = () =>
  ctx.writer().records.db.prepare("select count(*) as n from changes").get() as { n: number };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-table-private-"));
  root = join(dir, "vault");
  vi.stubEnv("POMPOM_GRANTS_DIR", join(dir, "grants"));
  put(
    "pompom.yaml",
    `# My settings\nversion: 1\nid: ${ID}\nprivate_tags: [secret]\ntheme:   'dark' # Keep this spacing\ncustom: {one: 1, two: 2}\n`,
  );
  put("Renewals.md", TABLE);
  put("Private/Hidden.md", TABLE);
  put("Tagged.md", `---\ntags: [secret]\n---\n${TABLE}`);
  put("image.png", "not a note");
  ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
});
afterEach(() => {
  ctx.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("keeps other settings bytes, writes one undoable change, repeats unchanged and removes with --undo", async () => {
  const before = read();
  expect(await run("table not-private", { note: "Renewals" })).toEqual({
    path: "Renewals.md",
    added: true,
  });
  expect(read()).toContain(before);
  expect(readSettings(ctx.vault()).settings.not_private).toEqual(["Renewals.md"]);
  const saved = read();
  const n = changes().n;
  expect(await run("table not-private", { note: "Renewals" })).toEqual({
    path: "Renewals.md",
    unchanged: true,
  });
  expect(read()).toBe(saved);
  expect(changes().n).toBe(n);
  expect(await run("table not-private", { note: "Renewals", undo: true })).toEqual({
    path: "Renewals.md",
    removed: true,
  });
  expect(readSettings(ctx.vault()).settings.not_private).toEqual([]);
  const last = ctx.writer().records.db.prepare("select max(id) as id from changes").get() as {
    id: number;
  };
  await run("change undo", { id: last.id });
  expect(read()).toBe(saved);
  expect(CATALOGUE.some((e) => e.id === "not_private" || e.id === "not-private")).toBe(false);
});
test("retries a changed settings file and keeps the intervening edit", async () => {
  const w = ctx.writer();
  const change = w.change.bind(w);
  let attempts = 0;
  vi.spyOn(w, "change").mockImplementation((req) => {
    if (attempts++ === 0) put("pompom.yaml", `${read()}# Added elsewhere\n`);
    return change(req);
  });
  expect(await run("table not-private", { note: "Renewals" })).toMatchObject({ added: true });
  expect(attempts).toBe(2);
  expect(read()).toContain("# Added elsewhere\n");
  expect(changes().n).toBe(1);
});
test.each(["Private/Hidden.md", "Tagged.md"])(
  "refuses private note %s without storing its path",
  async (note) => {
    const before = read();
    await expect(run("table not-private", { note })).rejects.toThrow(
      "This note is already private",
    );
    expect(read()).toBe(before);
  },
);
test("refuses a non-note", async () => {
  const before = read();
  await expect(run("table not-private", { note: "image.png" })).rejects.toMatchObject({
    code: "refused",
  });
  expect(read()).toBe(before);
});
test("reports each top-level table, asked and private", async () => {
  put(
    "Renewals.md",
    `# Renewals\n\n${TABLE}\n> ${TABLE.replaceAll("\n", "\n> ")}\n\n${TABLE.replaceAll("EX1234", "10").replaceAll("AB2345", "20").replaceAll("CD3456", "30").replace("Nr.", "Cost")}`,
  );
  const result = await run("table private-hint", { note: "Renewals" });
  expect(result).toMatchObject({ path: "Renewals.md", asked: false, private: false });
  expect(result.tables).toEqual([
    { line: 3, holdsDocumentNumbers: true },
    { line: 16, holdsDocumentNumbers: false },
  ]);
  await run("table not-private", { note: "Renewals" });
  expect(await run("table private-hint", { note: "Renewals" })).toMatchObject({ asked: true });
  for (const note of ["Private/Hidden.md", "Tagged.md"]) {
    const o = await run("table private-hint", { note });
    expect(o.private).toBe(true);
    expect(o.tables.every((t: any) => !t.holdsDocumentNumbers)).toBe(true);
  }
});
test("an ungranted client gets the missing answer for private notes, including newly tagged notes", async () => {
  const cli = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
  try {
    for (const note of ["Private/Hidden.md", "Tagged.md", "Gone.md"]) {
      await expect(run("table private-hint", { note }, cli)).rejects.toMatchObject({
        code: "not_found",
        message: `No note called "${note}".`,
      });
    }
    expect(await run("table private-hint", { note: "Renewals" }, cli)).toMatchObject({
      asked: false,
    });
    await run("table not-private", { note: "Renewals" });
    expect(await run("table private-hint", { note: "Renewals" }, cli)).toMatchObject({
      asked: true,
    });
    cli.index().sync();
    put("Renewals.md", `---\ntags: [secret]\n---\n${TABLE}`);
    const cmd = COMMANDS.find((c) => c.name === "table private-hint");
    if (!cmd) throw new Error("Missing table private-hint");
    await expect(
      runForClient(cmd, cli, cmd.input.parse({ note: "Renewals" })),
    ).rejects.toMatchObject({ code: "not_found" });
    setGrant(ID, "cli", true);
    expect(await run("table private-hint", { note: "Tagged" }, cli)).toMatchObject({
      private: true,
    });
  } finally {
    cli.close();
  }
});

test.each([
  'not_private: ["Other.md"] # Keep my comment\n',
  "not_private:\n  - Other.md\n",
  // At the margin, as written by hand or by another tool: good YAML too.
  "not_private:\n- Other.md\n",
])("changes an existing dismissal list without touching surrounding settings: %s", async (list) => {
  put("Other.md", "# Other\n");
  const prefix = read();
  const suffix = "# After the list\nmore:   'unaltered'\n";
  put("pompom.yaml", `${prefix}${list}${suffix}`);
  await run("table not-private", { note: "Renewals" });
  expect(read().startsWith(prefix)).toBe(true);
  expect(read().endsWith(suffix)).toBe(true);
  if (list.includes("# Keep")) expect(read()).toContain("# Keep my comment\n");
  expect(readSettings(ctx.vault()).settings.not_private).toEqual(["Other.md", "Renewals.md"]);
});

test("a list at the margin shortened by a trash leaves settings that still read", async () => {
  put("Other.md", "# Other\n");
  const rest = "more: 'unaltered'\n";
  put("pompom.yaml", `${read()}not_private:\n- Other.md\n- Renewals.md\n${rest}`);
  const { problems } = readSettings(ctx.vault());
  await run("note trash", { note: "Other" });
  const r = readSettings(ctx.vault());
  expect(r.problems).toEqual(problems);
  expect(r.settings.not_private).toEqual(["Renewals.md"]);
  expect(read().endsWith(rest)).toBe(true);
});

test.each([
  ["every setting indented", "  version: 1\n  not_private:\n  - Other.md\n"],
  ["an indented file with no list yet", "  version: 1\n"],
  ["an empty value with a comment", "version: 1\nnot_private: # why\ntheme: dark\n"],
  ["Windows line ends", "version: 1\r\nnot_private:\r\n- Other.md\r\ntheme: dark\r\n"],
  ["a mark at the start of the file", "\uFEFFversion: 1\r\n"],
  ["no line end at the end", "version: 1\nnot_private:\n- Other.md"],
])("settings still read after an answer is added: %s", async (_name, settings) => {
  put("Other.md", "# Other\n");
  put("pompom.yaml", settings);
  await run("table not-private", { note: "Renewals" });
  const r = readSettings(ctx.vault());
  expect(r.problems).toEqual([]);
  expect(r.settings.not_private).toEqual([
    ...(settings.includes("Other.md") ? ["Other.md"] : []),
    "Renewals.md",
  ]);
  if (settings.includes("# why")) expect(read()).toContain("# why\n");
});

test("a name the list gives and another setting uses is written out, and neither setting is lost", async () => {
  for (const settings of [
    "version: 1\nnot_private:\n- &a Renewals.md # mine\npins: [*a]\ntheme: dark # at night\n",
    "version: 1\nnot_private: &all [Renewals.md]\npins: *all\ntheme: dark # at night\n",
  ]) {
    put("pompom.yaml", settings);
    put("Another.md", TABLE);
    await run("table not-private", { note: "Another" });
    const r = readSettings(ctx.vault());
    expect(r.problems).toEqual([]);
    expect(r.settings.not_private).toEqual(["Renewals.md", "Another.md"]);
    expect(r.settings.pins).toEqual(["Renewals.md"]);
    expect(read()).toContain("# at night");
    // A note made private leaves the list as easily: its path never stays in a public file.
    put("pompom.yaml", settings);
    put("Renewals.md", `---\ntags: [secret]\n---\n${TABLE}`);
    put("pompom.yaml", `${settings}private_tags: [secret]\n`);
    const view = { index: ctx.index(), vault: ctx.vault() };
    forgetIfPrivate(ctx.writer(), view, "Renewals.md", "Me");
    expect(readSettings(ctx.vault()).settings.not_private).toEqual([]);
    expect(readSettings(ctx.vault()).settings.pins).toEqual(["Renewals.md"]);
    put("Renewals.md", TABLE);
  }
});

test("an odd setting elsewhere, one holding itself or a set, stops no change to the list and is not changed by it", async () => {
  const itself = "version: 1\ngraph: { saved: &x [*x] }\n";
  put("pompom.yaml", itself);
  await run("table not-private", { note: "Renewals" });
  expect(read()).toBe(`${itself}not_private: ["Renewals.md"]\n`);
  const set =
    "version: 1\nnot_private: &ns [Renewals.md]\ngraph:\n  saved: !!set { ? *ns : null }\n";
  put("pompom.yaml", set);
  put("Another.md", TABLE);
  await run("table not-private", { note: "Another" });
  const saved = parseDocument(read()).toJS().graph.saved as Set<string[]>;
  expect([...saved]).toEqual([["Renewals.md"]]);
});

test("settings that do not read are left as they are, in words the user sees", async () => {
  const settings = "version: 1\npins: [\n";
  put("pompom.yaml", settings);
  const asked = run("table not-private", { note: "Renewals" });
  await expect(asked).rejects.toBeInstanceOf(PlainError);
  expect(read()).toBe(settings);
});

test("rechecks privacy on retry and leaves no dismissal for a newly private note", async () => {
  const w = ctx.writer();
  const change = w.change.bind(w);
  vi.spyOn(w, "change").mockImplementationOnce((req) => {
    put("pompom.yaml", `${read()}# Changed elsewhere\n`);
    put("Renewals.md", `---\ntags: [secret]\n---\n${TABLE}`);
    return change(req);
  });
  await expect(run("table not-private", { note: "Renewals" })).rejects.toThrow(
    "This note is already private",
  );
  expect(read()).not.toContain("Renewals.md");
});

test("drops the answer in the same change when saved words or settings make the note private", async () => {
  await run("table not-private", { note: "Renewals" });
  const { hash } = await run("note headings", { note: "Renewals" });
  await run("note write", {
    note: "Renewals",
    text: `---\ntags: [secret]\n---\n${TABLE}`,
    expected: hash,
  });
  expect(readSettings(ctx.vault()).settings.not_private).toEqual([]);
});

test("drops the answer when the private tags setting makes the note private", async () => {
  put("Another.md", `---\ntags: [personal]\n---\n${TABLE}`);
  await run("table not-private", { note: "Another" });
  await run("settings set", { name: "private_tags", value: "secret, personal" });
  expect(readSettings(ctx.vault()).settings.not_private).toEqual([]);
});

test.each([
  "version: 1\nprivate_tags: []\nnot_private:\n# Keep\ntheme: dark\n",
  "{version: 1, private_tags: [], theme: dark,}\n",
  "---\nversion: 1\nprivate_tags: []\n...\n",
])("keeps valid YAML with an empty value, a flow map or a document end: %s", async (settings) => {
  put("pompom.yaml", settings);
  await run("table not-private", { note: "Renewals" });
  const r = readSettings(ctx.vault());
  expect(r.problems).toEqual([]);
  expect(r.settings.not_private).toEqual(["Renewals.md"]);
  expect(r.settings.private_tags).toEqual([]);
});

test("does not carry a stale private path into a new settings write", async () => {
  await run("table not-private", { note: "Renewals" });
  put("Renewals.md", `---\ntags: [secret]\n---\n${TABLE}`);
  put("Another.md", TABLE);
  await run("table not-private", { note: "Another" });
  expect(readSettings(ctx.vault()).settings.not_private).toEqual(["Another.md"]);
});

test("a note made private after its answer was written (history put back, another editor) has its answer taken out at once", async () => {
  await run("table not-private", { note: "Renewals" });
  expect(readSettings(ctx.vault()).settings.not_private).toEqual(["Renewals.md"]);
  // Its words now carry a private tag, written outside this command.
  put("Renewals.md", `---\ntags: [secret]\n---\n${TABLE}`);
  forgetIfPrivate(ctx.writer(), { index: ctx.index(), vault: ctx.vault() }, "Renewals.md", "test");
  expect(readSettings(ctx.vault()).settings.not_private).toEqual([]);
  expect(read()).not.toContain("Renewals.md");
  // A public note's answer is left as it is.
  put("Other.md", TABLE);
  await run("table not-private", { note: "Other" });
  forgetIfPrivate(ctx.writer(), { index: ctx.index(), vault: ctx.vault() }, "Other.md", "test");
  expect(readSettings(ctx.vault()).settings.not_private).toEqual(["Other.md"]);
});

test("a table far too wide for its cells is refused by its commands, and the hint leaves it out", async () => {
  const wide = `${"|a".repeat(2_000)}|\n${"|-".repeat(2_000)}|\n${"|x|y|\n".repeat(150)}`;
  put("Wide.md", `${TABLE}\nwords\n\n${wide}`);
  expect((await run("table private-hint", { note: "Wide" })).tables).toEqual([
    { line: 1, holdsDocumentNumbers: true },
  ]);
  await expect(run("table kinds", { note: "Wide", table: 2 })).rejects.toThrow("too wide");
  expect((await run("table kinds", { note: "Wide", table: 1 })).columns).toHaveLength(2);
});
