import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { featuresAtStart } from "../features.ts";
import { guideData } from "../guide/generate.ts";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import { COMMANDS, onlyOn } from "./all.ts";
import { Context } from "./context.ts";
import { noteIcon } from "./icon-commands.ts";
import { allows, guestMayRun } from "./registry.ts";

const clean: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of clean.splice(0).reverse()) f();
});
function fixture(emoji = true) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-icon-command-"));
  clean.push(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "vault");
  mkdirSync(root);
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
  const text = "---\naliases: [Lift off]\nother:   'unchanged'\n---\nWords.\n";
  const path = join(root, "Launch.md");
  writeFileSync(path, text);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "browser",
    features: { ...featuresAtStart(), emoji },
  });
  clean.push(() => ctx.close());
  const run = (input: Record<string, unknown>) => noteIcon.run(ctx, noteIcon.input.parse(input));
  return { ctx, path, text, run };
}

test("reads, sets and clears by alias, using JSON-shaped output and keeping history", async () => {
  const { ctx, path, text, run } = fixture();
  expect(await run({ note: "Lift off" })).toEqual({ path: "Launch.md", icon: null });
  const writer = ctx.writer();
  const writes = vi.spyOn(writer, "write");
  const set = await run({ note: "Lift off", set: " ❤ " });
  expect(noteIcon.output.parse(JSON.parse(JSON.stringify(set)))).toEqual({
    path: "Launch.md",
    icon: "❤",
  });
  expect(writes).toHaveBeenCalledWith(
    expect.objectContaining({
      path: "Launch.md",
      expected: sha256(Buffer.from(text)),
      author: "you",
    }),
  );
  const versions = writer.records.versions("Launch.md");
  expect(versions.some((v) => writer.records.content(v.id)?.toString("utf8") === text)).toBe(true);
  expect(await run({ note: "Launch" })).toEqual({ path: "Launch.md", icon: "❤" });
  const saved = readFileSync(path, "utf8");
  await run({ note: "Launch", set: "❤" });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(readFileSync(path, "utf8")).toBe(saved);
  expect(await run({ note: "Launch", clear: true })).toEqual({ path: "Launch.md", icon: null });
  expect(readFileSync(path, "utf8")).toBe(text);
  await run({ note: "Launch", clear: true });
  expect(writes).toHaveBeenCalledTimes(2);
});

test("refuses two emoji and conflicting flags without a write", () => {
  const { path, text, run } = fixture();
  expect(() => run({ note: "Launch", set: "🚀🚀" })).toThrow("An icon is one emoji");
  expect(() => run({ note: "Launch", set: "🚀", clear: true })).toThrow(/set.*clear/i);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("the piece off refuses reads and writes before opening the vault", () => {
  const { ctx, run } = fixture(false);
  const vault = vi.spyOn(ctx, "vault");
  for (const change of [{}, { set: "🚀" }, { clear: true }])
    expect(() => run({ note: "Launch", ...change })).toThrow(/emoji piece is off/i);
  expect(vault).not.toHaveBeenCalled();
  expect(onlyOn(COMMANDS, { ...featuresAtStart(), emoji: false })).not.toContain(noteIcon);
});

test("is offered only to the terminal and browser, never MCP guests", () => {
  expect(COMMANDS).toContain(noteIcon);
  expect(guideData([noteIcon], { rights: { scope: "append", private: true } }).tools).toEqual([]);
  expect(noteIcon.clients).toEqual(["cli", "browser"]);
  expect(noteIcon.effects.vault).toBe("write");
  expect(allows(noteIcon, "guest")).toBe(false);
  expect(guestMayRun(noteIcon, { scope: "append", private: true })).toBe(false);
});

test("a change after the read is refused by the existing safe writer", () => {
  const { ctx, path, run } = fixture();
  const writer = ctx.writer();
  const read = writer.read.bind(writer);
  vi.spyOn(writer, "read").mockImplementation((p) => {
    const bytes = read(p);
    writeFileSync(path, "New words from another writer.\n");
    return bytes;
  });
  expect(() => run({ note: "Launch", set: "🚀" })).toThrow(WriteConflict);
  expect(readFileSync(path, "utf8")).toBe("New words from another writer.\n");
});

test("a note not saved as UTF-8 keeps its bytes when an icon is set (18 December 2026)", async () => {
  const { path, run } = fixture();
  const latin1 = Buffer.from("Un caf\u00e9\n", "latin1");
  writeFileSync(path, latin1);
  expect(() => run({ note: "Launch", set: "🚀" })).toThrow(/not saved as UTF-8/);
  expect(readFileSync(path).equals(latin1)).toBe(true);
});

test("existing title-carrying commands return the stored icon", async () => {
  const { ctx, run } = fixture();
  await run({ note: "Launch", set: "🚀" });
  const command = async (name: string, input: Record<string, unknown> = {}) => {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`Missing ${name}`);
    return c.run(ctx, c.input.parse(input));
  };
  expect(await command("notes")).toMatchObject({ notes: [{ title: "Launch", icon: "🚀" }] });
  expect(await command("graph")).toMatchObject({ nodes: [{ title: "Launch", icon: "🚀" }] });
  expect(await command("recent")).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({ title: "Launch", icon: "🚀" })]),
  });
  expect(await command("at-hand")).toMatchObject({
    recent: expect.arrayContaining([expect.objectContaining({ title: "Launch", icon: "🚀" })]),
  });
  await command("pin add", { path: "Launch.md" });
  expect(await command("at-hand")).toMatchObject({
    pinned: [expect.objectContaining({ title: "Launch", icon: "🚀" })],
  });
});
