import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import { guideData } from "../guide/generate.ts";
import { reverse } from "../history/reverse.ts";
import { runForClient } from "../privacy/egress.ts";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import { COMMANDS, onlyOn } from "./all.ts";
import { completionTable } from "./completion-command.ts";
import { Context } from "./context.ts";
import { allows, type Command, guestMayRun } from "./registry.ts";
import { lineStart, TABLE_COMMANDS } from "./table-commands.ts";

const clean: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of clean.splice(0).reverse()) f();
});
const TABLE =
  "# Runs\n\nWords.\n\n| Run | Score |\n| --- | ---: |\n| b | 2 |\n| a | 10 |\n\nAfter.\n";

function fixture(
  o: { tables?: boolean; client?: "cli" | "browser"; text?: string; now?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-table-command-"));
  clean.push(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "vault");
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
  const text = o.text ?? TABLE;
  const path = join(root, "Runs.md");
  writeFileSync(path, text);
  writeFileSync(join(root, "Private", "Secret.md"), TABLE);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: o.client ?? "browser",
    ...(o.now === undefined ? {} : { now: o.now }),
    features: { ...featuresAtStart(), tables: o.tables ?? true },
  });
  clean.push(() => ctx.close());
  const command = (name: string) => {
    const c = TABLE_COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`Missing ${name}`);
    return c;
  };
  const run = (name: string, input: Record<string, unknown>) => {
    const c = command(name);
    return c.run(ctx, c.input.parse(input));
  };
  return { ctx, root, path, text, run, command };
}
const applied = (text: string, changes: { from: number; to: number; insert: string }[]) =>
  [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);

test("lineStart counts lines from 1, in LF and CRLF notes", () => {
  expect(lineStart("a\nb\nc", 1)).toBe(0);
  expect(lineStart("a\nb\nc", 3)).toBe(4);
  expect(lineStart("a\r\nb", 2)).toBe(3);
  expect(lineStart("a", 3)).toBeUndefined();
});

test("from the browser, the editor's own text comes back changed and nothing is written", async () => {
  const { ctx, path, text, run } = fixture();
  const writes = vi.spyOn(ctx.writer(), "write");
  // Unsaved words in the editor: the command works on them, not on the file.
  const unsaved = text.replace("Words.", "Words not saved yet.");
  const sorted = (await run("table sort", { note: "Runs", line: 5, column: 2, text: unsaved })) as {
    changes: { from: number; to: number; insert: string }[];
    hash?: string;
  };
  expect(sorted.hash).toBeUndefined();
  const after = applied(unsaved, sorted.changes);
  expect(after).toContain("Words not saved yet.");
  // By number: 2 before 10.
  expect(after.indexOf("| b ")).toBeLessThan(after.indexOf("| a "));
  expect(after.endsWith("\n\nAfter.\n")).toBe(true);
  expect(writes).not.toHaveBeenCalled();
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("from the terminal, the note is written through the safe writer with history, its new hash said", async () => {
  const { ctx, path, text, run } = fixture({ client: "cli" });
  const writer = ctx.writer();
  const writes = vi.spyOn(writer, "write");
  const r = (await run("table row insert", {
    note: "Runs",
    line: 5,
    row: 1,
    where: "above",
    expected: sha256(Buffer.from(text)),
  })) as { hash?: string; changedAfter?: boolean; durable?: boolean };
  expect(r.changedAfter).toBe(false);
  const now = readFileSync(path, "utf8");
  expect(r.hash).toBe(sha256(Buffer.from(now)));
  expect(writes).toHaveBeenCalledWith(
    expect.objectContaining({
      path: "Runs.md",
      expected: sha256(Buffer.from(text)),
      author: "you",
      reason: "Added a row to a table",
    }),
  );
  expect(now.split("\n").filter((l) => l.startsWith("|"))).toHaveLength(5);
  const versions = writer.records.versions("Runs.md");
  expect(versions.some((v) => writer.records.content(v.id)?.toString("utf8") === text)).toBe(true);
});

test("each command reaches its transform, columns counted from 1", async () => {
  const { text, run } = fixture();
  const out = async (name: string, input: Record<string, unknown>) =>
    applied(
      text,
      (
        (await run(name, { note: "Runs", line: 5, text, ...input })) as {
          changes: { from: number; to: number; insert: string }[];
        }
      ).changes,
    );
  expect(await out("table column align", { column: 1, align: "centre" })).toMatch(/\| :-+: \|/);
  expect(await out("table column insert", { column: 2, where: "right" })).toMatch(
    /\| Run +\| Score +\| +\|/,
  );
  expect(await out("table column delete", { column: 1 })).not.toContain("| Run");
  const swapped = await out("table column move", { column: 1, where: "right" });
  expect(swapped.indexOf("| Score")).toBeLessThan(swapped.indexOf("Run |"));
  expect(await out("table row delete", { row: 1 })).not.toContain("| b ");
  expect((await out("table row duplicate", { row: 2 })).split("| a ").length).toBe(3);
  const moved = await out("table row move", { row: 2, where: "top" });
  expect(moved.indexOf("| a ")).toBeLessThan(moved.indexOf("| b "));
  // Lines of cells (a paste on an empty line): the fixture's table is rows 5 to 9, so lines 1-2.
  const lines = await run("table convert", {
    note: "Runs",
    line: 1,
    lines: 1,
    text: "a\tb\n\nRest.\n",
  });
  expect((lines as { changes: { insert: string }[] }).changes[0]?.insert).toMatch(
    /^\| a +\| b +\|\n/,
  );
  // A drag's drop: --to a row's or column's place, never with --where as well.
  const dropped = await out("table row move", { row: 2, to: 1 });
  expect(dropped.indexOf("| a ")).toBeLessThan(dropped.indexOf("| b "));
  const across = await out("table column move", { column: 1, to: 2 });
  expect(across.indexOf("| Score")).toBeLessThan(across.indexOf("Run |"));
  await expect(
    Promise.resolve().then(() =>
      run("table row move", { note: "Runs", line: 5, text, row: 2, to: 1, where: "up" }),
    ),
  ).rejects.toThrow(/Say where the row goes/);
  await expect(
    Promise.resolve().then(() =>
      run("table column move", { note: "Runs", line: 5, text, column: 1 }),
    ),
  ).rejects.toThrow(/Say where the column goes/);
  expect(await out("table tidy", {})).toContain("| Run | Score |");
  const made = (await run("table make", { note: "Runs", line: 2, text })) as {
    changes: { from: number; to: number; insert: string }[];
    cursor?: number;
  };
  expect(applied(text, made.changes)).toMatch(/\n\| +\| +\| +\|\n\| -+ \| -+ \| -+ \|/);
  expect(made.cursor).toBeTypeOf("number");
});

test("refusals are fixed words, never the note's, and write nothing", () => {
  const { path, text, run } = fixture({ client: "cli" });
  const expected = sha256(Buffer.from(text));
  expect(() => run("table row delete", { note: "Runs", line: 5, row: 0, expected })).toThrow(
    "The header row cannot be deleted",
  );
  expect(() =>
    run("table row move", { note: "Runs", line: 5, row: 1, where: "up", expected }),
  ).toThrow("Already the first row");
  expect(() => run("table tidy", { note: "Runs", line: 99, expected })).toThrow(
    "There is no table on that line.",
  );
  expect(() => run("table tidy", { note: "Runs", line: 3, expected })).toThrow(/nothing was done/);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("a change after the read is refused by the safe writer", () => {
  const { ctx, path, text, run } = fixture({ client: "cli" });
  const writer = ctx.writer();
  const read = writer.read.bind(writer);
  vi.spyOn(writer, "read").mockImplementation((p) => {
    const bytes = read(p);
    writeFileSync(path, "New words from another writer.\n");
    return bytes;
  });
  expect(() =>
    run("table tidy", { note: "Runs", line: 5, expected: sha256(Buffer.from(text)) }),
  ).toThrow(WriteConflict);
  expect(readFileSync(path, "utf8")).toBe("New words from another writer.\n");
});

test("from the terminal a row is changed only on the version the caller read (Codex, 13 November 2026)", () => {
  const before = "| Name |\n| --- |\n| Keep |\n| Delete |\n";
  const { path, run } = fixture({ client: "cli", text: before });
  const seen = sha256(Buffer.from(before));
  // Another writer puts a row above Keep: row 2 is now Keep, not Delete.
  const now = "| Name |\n| --- |\n| Inserted |\n| Keep |\n| Delete |\n";
  writeFileSync(path, now);
  expect(() => run("table row delete", { note: "Runs", line: 1, row: 2, expected: seen })).toThrow(
    "The note changed since you read it, so nothing was done.",
  );
  expect(readFileSync(path, "utf8")).toBe(now);
  // Without the hash it is not guessed at.
  expect(() => run("table row delete", { note: "Runs", line: 1, row: 2 })).toThrow(
    /hash of the version you read/,
  );
  expect(readFileSync(path, "utf8")).toBe(now);
  run("table row delete", { note: "Runs", line: 1, row: 2, expected: sha256(Buffer.from(now)) });
  expect(readFileSync(path, "utf8")).toBe(
    "| Name     |\n| -------- |\n| Inserted |\n| Delete   |\n",
  );
});

test("the writer's warnings reach the caller: changed just after, and a save the disk did not confirm", () => {
  const { ctx, text, run, command } = fixture({ client: "cli" });
  const writer = ctx.writer();
  const write = writer.write.bind(writer);
  vi.spyOn(writer, "write").mockImplementation((w) => ({
    ...write(w),
    changedAfter: true,
    durable: false,
  }));
  const r = run("table tidy", { note: "Runs", line: 5, expected: sha256(Buffer.from(text)) }) as {
    changedAfter?: boolean;
    durable?: boolean;
  };
  expect(r).toMatchObject({ changedAfter: true, durable: false });
  const said = command("table tidy").format?.(r as never) ?? "";
  expect(said).toContain("read it again before going on");
  expect(said).toContain("may not survive a power cut");
});

test("the piece off refuses every table command before opening the vault, and takes them out of every shell", () => {
  const { ctx, text, run } = fixture({ tables: false });
  const vault = vi.spyOn(ctx, "vault");
  const where: Record<string, string> = {
    "table row insert": "above",
    "table row move": "down",
    "table column insert": "left",
    "table column move": "right",
  };
  for (const c of TABLE_COMMANDS)
    expect(() =>
      run(c.name, {
        note: "Runs",
        line: 5,
        text,
        ...(c.name.startsWith("table row ") ? { row: 1 } : {}),
        ...(c.name.startsWith("table column ") ||
        c.name === "table sort" ||
        c.name === "table remind"
          ? { column: 1 }
          : {}),
        ...(where[c.name] ? { where: where[c.name] } : {}),
        ...(c.name === "table column align" ? { align: "left" } : {}),
        ...(c.name === "table row add" ? { cells: ["1=new"] } : {}),
      }),
    ).toThrow(/table editing piece is off/i);
  expect(vault).not.toHaveBeenCalled();
  const off = onlyOn(COMMANDS, { ...featuresAtStart(), tables: false });
  for (const c of TABLE_COMMANDS) expect(off).not.toContain(c);
});

test("row add writes once with the expected hash, keeps history, and reverses in one step", () => {
  const { ctx, path, text, run, command } = fixture({ client: "cli" });
  const writer = ctx.writer();
  const writes = vi.spyOn(writer, "write");
  const result = run("table row add", {
    note: "Runs",
    line: 5,
    cells: ["Run=c", "Score=4"],
    expected: sha256(Buffer.from(text)),
  });
  const now = readFileSync(path, "utf8");
  expect(result).toMatchObject({ row: 3, placed: "at the foot", hash: sha256(Buffer.from(now)) });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenCalledWith(
    expect.objectContaining({
      expected: sha256(Buffer.from(text)),
      author: "you",
      reason: "Added a row to a table",
    }),
  );
  expect(
    writer.records
      .versions("Runs.md")
      .filter((v) => writer.records.content(v.id)?.toString("utf8") === text),
  ).toHaveLength(1);
  expect(reverse([{ before: text, after: now }], now, { parts: "all" }).result).toBe(text);
  expect(command("table row add").format?.(result)).toBe("Added at the foot of the table");
  expect(command("table row add").output.parse(result)).toMatchObject({
    row: 3,
    placed: "at the foot",
  });
});

test("row add uses unsaved text, returns placement and changes, and writes nothing", () => {
  const { ctx, path, text, run, command } = fixture();
  const unsaved =
    "| Name | Renewal date |\n| --- | --- |\n| c | 2026-01-01 |\n| a | 2026-03-01 |\n| b | 2026-05-01 |\n";
  const writes = vi.spyOn(ctx.writer(), "write");
  const result = run("table row add", {
    note: "Runs",
    line: 1,
    text: unsaved,
    cells: ["Name=new", "2=2026-04-01"],
  }) as { changes: { from: number; to: number; insert: string }[] };
  expect(result).toMatchObject({
    row: 3,
    placed: "in order",
    by: "Renewal date",
    direction: "asc",
  });
  expect(result).not.toHaveProperty("hash");
  expect(applied(unsaved, result.changes)).toContain("2026-04-01");
  expect(writes).not.toHaveBeenCalled();
  expect(readFileSync(path, "utf8")).toBe(text);
  // A dry run from --text never reads as a write (Opus review).
  expect(command("table row add").format?.(result)).toBe(
    "Ready to add in Renewal date order; not written.",
  );
  expect(command("table row add").output.parse(result)).toMatchObject({
    row: 3,
    by: "Renewal date",
  });
});

test("row add refuses a stale or missing hash and a write race", () => {
  const { ctx, path, text, run } = fixture({ client: "cli" });
  const input = { note: "Runs", line: 5, cells: ["1=new"] };
  expect(() => run("table row add", input)).toThrow(/hash of the version you read/);
  expect(() => run("table row add", { ...input, expected: "0".repeat(64) })).toThrow(
    /note changed since you read it/,
  );
  expect(readFileSync(path, "utf8")).toBe(text);
  const writer = ctx.writer();
  const read = writer.read.bind(writer);
  vi.spyOn(writer, "read").mockImplementation((p) => {
    const bytes = read(p);
    writeFileSync(path, "Another writer.\n");
    return bytes;
  });
  expect(() => run("table row add", { ...input, expected: sha256(Buffer.from(text)) })).toThrow(
    WriteConflict,
  );
  expect(readFileSync(path, "utf8")).toBe("Another writer.\n");
});

test("row add refuses the terminal without its Private grant", async () => {
  const { ctx, path, text, command } = fixture({ client: "cli" });
  const c = command("table row add");
  for (const note of ["Runs", "Private/Secret.md"])
    await expect(
      runForClient(
        c,
        ctx,
        c.input.parse({ note, line: 5, cells: ["1=new"], expected: sha256(Buffer.from(text)) }),
      ),
    ).rejects.toThrow(/let the terminal see Private notes/);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("only your terminal and your screens run them: never MCP or guests", () => {
  for (const c of TABLE_COMMANDS) {
    expect(COMMANDS).toContain(c);
    expect(c.clients).toEqual(["cli", "browser"]);
    expect(c.effects.vault).toBe("write");
    expect(allows(c, "guest")).toBe(false);
    expect(guestMayRun(c, { scope: "append", private: true })).toBe(false);
    expect(c.scoped).toBeUndefined();
  }
  expect(guideData(TABLE_COMMANDS, { rights: { scope: "append", private: true } }).tools).toEqual(
    [],
  );
});

test("the terminal without the Private grant is refused, for a public note and a private one alike", async () => {
  const { ctx, root, path, text, command } = fixture({ client: "cli" });
  const tidy = command("table tidy") as Command;
  for (const note of ["Runs", "Private/Secret.md"])
    await expect(
      runForClient(
        tidy,
        ctx,
        tidy.input.parse({ note, line: 5, expected: sha256(Buffer.from(TABLE)) }),
      ),
    ).rejects.toThrow(/let the terminal see Private notes/);
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(readFileSync(join(root, "Private", "Secret.md"), "utf8")).toBe(TABLE);
});

const RENEWALS = "| Name | Renewal date |\n| --- | --- |\n| A | 2027.04.28 |\n| B | 2027-05-01 |\n";
const REMIND_NOW = new Date("2026-11-15T12:00:00Z").getTime();

test("table remind writes once, keeps one history entry, undoes once, and a repeat writes nothing", () => {
  const { ctx, path, text, run, command } = fixture({
    client: "cli",
    text: RENEWALS,
    now: REMIND_NOW,
  });
  const writer = ctx.writer();
  const writes = vi.spyOn(writer, "write");
  const input = {
    note: "Runs",
    line: 1,
    column: "Renewal date",
    expected: sha256(Buffer.from(text)),
  };
  const result = run("table remind", input);
  const after = readFileSync(path, "utf8");
  expect(result).toMatchObject({
    added: [
      { row: 1, line: 6, day: "2027-03-28" },
      { row: 2, line: 7, day: "2027-04-01" },
    ],
    skipped: [],
    hash: sha256(Buffer.from(after)),
  });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(
    writer.records
      .versions("Runs.md")
      .filter((v) => writer.records.content(v.id)?.toString("utf8") === text),
  ).toHaveLength(1);
  expect(reverse([{ before: text, after }], after, { parts: "all" }).result).toBe(text);
  expect(command("table remind").format?.(result)).toBe(
    "Added 2 reminders, one month before each date",
  );
  const repeated = run("table remind", { ...input, expected: sha256(Buffer.from(after)) });
  expect(repeated).toMatchObject({
    added: [],
    skipped: [
      { row: 1, line: 6 },
      { row: 2, line: 7 },
    ],
    changes: [],
  });
  expect(command("table remind").format?.(repeated)).toBe(
    "Every coming date already has a reminder",
  );
  expect(writes).toHaveBeenCalledTimes(1);
});

test("table remind uses unsaved text and the fixed command clock, returning changes without a write", () => {
  const { ctx, path, text, run, command } = fixture({ now: REMIND_NOW });
  const writes = vi.spyOn(ctx.writer(), "write");
  const unsaved = RENEWALS.replace("2027.04.28", "2026.11.16");
  const result = run("table remind", {
    note: "Runs",
    line: 1,
    text: unsaved,
    column: 2,
    row: 1,
    before: "2w",
  }) as { changes: { from: number; to: number; insert: string }[] };
  expect(result).toMatchObject({ added: [{ row: 1, line: 6, day: "2026-11-15" }], skipped: [] });
  expect(applied(unsaved, result.changes)).toContain("[[Daily/2026-11-15]]");
  expect(command("table remind").output.parse(result)).toMatchObject({
    added: [{ row: 1, line: 6, day: "2026-11-15" }],
  });
  expect(command("table remind").format?.(result)).toContain("not written");
  expect(writes).not.toHaveBeenCalled();
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("table remind refuses a stale hash and a write race", () => {
  const { ctx, path, text, run } = fixture({ client: "cli", text: RENEWALS, now: REMIND_NOW });
  const input = { note: "Runs", line: 1, column: 2 };
  expect(() => run("table remind", { ...input, expected: "0".repeat(64) })).toThrow(
    /note changed since you read it/,
  );
  expect(readFileSync(path, "utf8")).toBe(text);
  const writer = ctx.writer();
  const read = writer.read.bind(writer);
  vi.spyOn(writer, "read").mockImplementation((p) => {
    const bytes = read(p);
    writeFileSync(path, "Other words.\n");
    return bytes;
  });
  expect(() => run("table remind", { ...input, expected: sha256(Buffer.from(text)) })).toThrow(
    WriteConflict,
  );
  expect(readFileSync(path, "utf8")).toBe("Other words.\n");
});

test("table remind refuses the terminal without its Private grant, including unknown notes", async () => {
  const { ctx, path, text, command } = fixture({ client: "cli", text: RENEWALS, now: REMIND_NOW });
  const c = command("table remind");
  for (const note of ["Runs", "Private/Secret.md", "Unknown"])
    await expect(
      runForClient(
        c,
        ctx,
        c.input.parse({ note, line: 1, column: 2, expected: sha256(Buffer.from(text)) }),
      ),
    ).rejects.toThrow(/let the terminal see Private notes/);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("table remind takes its own day from the note path and offers the existing task", () => {
  const { root, run, command } = fixture({ now: REMIND_NOW });
  mkdirSync(join(root, "Daily"));
  writeFileSync(join(root, "Daily", "2027-04-01.md"), RENEWALS);
  const input = { note: "Daily/2027-04-01.md", line: 1, column: 2, row: 1 };
  const result = run("table remind", { ...input, text: RENEWALS }) as {
    changes: { from: number; to: number; insert: string }[];
  };
  const text = applied(RENEWALS, result.changes);
  expect(text).toContain("- [ ] Renew A (2027.04.28)\n");
  const again = run("table remind", { ...input, text });
  expect(again).toMatchObject({ added: [], existing: 6 });
  expect(command("table remind").format?.(again)).toBe("This date already has a reminder");
});

test("table remind is in generated shell completion with all its options", () => {
  expect(completionTable(TABLE_COMMANDS).find((c) => c.name === "table remind")?.flags).toEqual(
    expect.arrayContaining([
      "--line",
      "--text",
      "--expected",
      "--column",
      "--row",
      "--before",
      "--json",
    ]),
  );
});
