import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { closePatternRunner } from "../find/pattern-runner.ts";
import { guideData } from "../guide/generate.ts";
import { approveClient, requestClient, setClientPrivate } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { Scope } from "../privacy/scope.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { completionTable } from "./completion-command.ts";
import { Context } from "./context.ts";
import { guestMayRun } from "./registry.ts";

const VAULT_ID = "f1ndc0mmandsz234";
const clean: (() => void)[] = [];
afterEach(async () => {
  await closePatternRunner();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const f of clean.splice(0).reverse()) f();
});
function fixture(
  text = "cat cat\n",
  client: "cli" | "browser" | "guest" = "browser",
  withPrivate = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-find-command-"));
  clean.push(() => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  const root = join(dir, "vault");
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  const path = join(root, "Words.md");
  writeFileSync(path, text);
  writeFileSync(join(root, "Private", "Hidden.md"), text);
  writeFileSync(join(root, "Tagged.md"), `---\ntags: [secret]\n---\n${text}`);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client,
    ...(client === "guest" ? { guest: { id: guestId(withPrivate) } } : {}),
  });
  clean.push(() => ctx.close());
  const command = (name: string) => {
    const c = COMMANDS.find((c) => c.name === name);
    if (!c) throw new Error(`Missing ${name}`);
    return c;
  };
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const c = command(name);
    return (await runForClient(c, ctx, c.input.parse({ note: "Words", find: "cat", ...input })))
      .output;
  };
  return { ctx, path, text, command, run, read: () => readFileSync(path, "utf8") };
}

test("find reports the hash, numbered matches, file lines and shown words around them", async () => {
  const text =
    "---\naliases: [Other]\n---\n# Words\n\nA **cat** &amp; a cat.\n\n| Pet |\n| --- |\n| cat |\n";
  const { run } = fixture(text);
  for (const note of ["Words", "Other", "Words.md"]) {
    expect(await run("note find", { note })).toEqual({
      hash: sha256(Buffer.from(text)),
      count: 3,
      matches: [
        { n: 1, line: 6, before: "A ", words: "cat", after: " & a cat." },
        { n: 2, line: 6, before: "A cat & a ", words: "cat", after: "." },
        { n: 3, line: 10, before: "", words: "cat", after: "" },
      ],
    });
  }
});

test("find handles Chinese, mixed text and case and whole-word toggles", async () => {
  const { run } = fixture("猫 cat猫 猫咪 CAT cats\n");
  expect(await run("note find", { find: "猫", wholeWords: true })).toMatchObject({ count: 3 });
  expect(await run("note find", { wholeWords: true })).toMatchObject({ count: 2 });
  expect(await run("note find", { case: true, wholeWords: true })).toMatchObject({ count: 1 });
});

test("find leaves note names, tags and matches across formatting with plain reasons", async () => {
  const { run } = fixture("[[cat]] #cat\n\nc**at**\n");
  expect(await run("note find")).toMatchObject({
    count: 3,
    matches: [
      { n: 1, words: "cat", left: "A note's name: use Rename" },
      { n: 2, words: "cat", left: "A tag" },
      { n: 3, words: "cat", left: "Across formatting" },
    ],
  });
});

test("replace all writes once, reports what is left and the new hash, and one undo restores the bytes", async () => {
  const { ctx, run, read, text, path } = fixture("cat cat [[cat]]\n");
  const writer = ctx.writer();
  const writes = vi.spyOn(writer, "write");
  expect(await run("note replace", { with: "cats", all: true })).toEqual({
    replaced: 2,
    left: [{ n: 3, line: 1, reason: "A note's name: use Rename" }],
    hash: sha256(Buffer.from("cats cats [[cat]]\n")),
  });
  expect(read()).toBe("cats cats [[cat]]\n");
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenCalledWith({
    path: "Words.md",
    content: read(),
    expected: sha256(Buffer.from(text)),
    author: "you",
    reason: "Replaced words",
    mayOpen: "typed",
  });
  const versions = writer.records.versions("Words.md");
  expect(versions).toHaveLength(1);
  const version = versions[0];
  if (!version) throw new Error("No version recorded");
  await run("history revert", { id: version.id, base: sha256(Buffer.from(read())) });
  expect(readFileSync(path)).toEqual(Buffer.from(text));
});

test("nth with its hash replaces only the second of the original matches", async () => {
  const { run, read, text } = fixture();
  expect(
    await run("note replace", { with: "dog", nth: 2, hash: sha256(Buffer.from(text)) }),
  ).toMatchObject({ replaced: 1, left: [] });
  expect(read()).toBe("cat dog\n");
});

test.each([{ nth: 2 }, { all: true }])("a stale hash refuses without writing: %j", async (mode) => {
  const { ctx, run, read, text } = fixture();
  const writes = vi.spyOn(ctx.writer(), "write");
  await expect(
    run("note replace", { ...mode, with: "dog", hash: "0".repeat(64) }),
  ).rejects.toMatchObject({
    code: "conflict",
    message: "The note changed since it was found. Find again.",
  });
  expect(writes).not.toHaveBeenCalled();
  expect(read()).toBe(text);
});

test("expect-count refuses with both numbers before writing", async () => {
  const { ctx, run, read, text } = fixture();
  const writes = vi.spyOn(ctx.writer(), "write");
  await expect(run("note replace", { with: "dog", all: true, expectCount: 3 })).rejects.toThrow(
    /3.*2/,
  );
  expect(writes).not.toHaveBeenCalled();
  expect(read()).toBe(text);
});

test.each([
  ["[[cat]]\n", "dog", "A note's name: use Rename"],
  ["[[cat]]\n", "dog".repeat(100), "A note's name: use Rename"],
  ["| Pet |\n| --- |\n| cat |\n", "a\nb", "Would change the note's formatting"],
])("nth left refuses with its reason: %s", async (text, replacement, reason) => {
  const { run, read } = fixture(text);
  await expect(
    run("note replace", { with: replacement, nth: 1, hash: sha256(Buffer.from(text)) }),
  ).rejects.toMatchObject({ code: "refused", message: reason });
  expect(read()).toBe(text);
});

test.each([
  {},
  { nth: 1, all: true },
  { nth: 1 },
  { nth: 3, hash: sha256(Buffer.from("cat cat\n")) },
])("invalid selection is a usage error: %j", async (mode) => {
  const { run, read, text } = fixture();
  await expect(run("note replace", { with: "dog", ...mode })).rejects.toMatchObject({
    code: "usage",
  });
  expect(read()).toBe(text);
});

test("pattern groups are awaited and replaced through the shared core", async () => {
  const { run, read } = fixture("cat dog\n");
  expect(await run("note find", { find: "(cat) (dog)", pattern: true })).toMatchObject({
    count: 1,
  });
  expect(
    await run("note replace", { find: "(cat) (dog)", pattern: true, with: "$2 $1", all: true }),
  ).toMatchObject({ replaced: 1 });
  expect(read()).toBe("dog cat\n");
});

test.each(["note find", "note replace"])(
  "%s refuses a stopped or bad pattern with nothing written",
  async (name) => {
    const { ctx, run, read, text } = fixture(`${"a".repeat(100)}b\n`);
    const writes = vi.spyOn(ctx.writer(), "write");
    await expect(
      run(name, { find: "^(a+)+$", pattern: true, with: "x", all: true }),
    ).rejects.toMatchObject({ code: "refused", message: "This pattern finds too much" });
    await expect(
      run(name, { find: "[", pattern: true, with: "x", all: true }),
    ).rejects.toMatchObject({
      code: "refused",
      message: expect.stringMatching(/Unterminated character class/),
    });
    expect(writes).not.toHaveBeenCalled();
    expect(read()).toBe(text);
  },
);

test("CRLF stays CRLF and find uses file line numbers", async () => {
  const { run, read } = fixture("# Words\r\n\r\ncat\r\ncat\r\n");
  expect(await run("note find")).toMatchObject({ matches: [{ line: 3 }, { line: 4 }] });
  await run("note replace", { with: "dog", all: true });
  expect(read()).toBe("# Words\r\n\r\ndog\r\ndog\r\n");
});

test.each(["absent", "cat"])("nothing changed makes no write: %s", async (find) => {
  const { ctx, run, text } = fixture();
  const writes = vi.spyOn(ctx.writer(), "write");
  expect(await run("note replace", { find, with: "cat", all: true })).toEqual({
    replaced: 0,
    left: [],
    hash: sha256(Buffer.from(text)),
  });
  expect(writes).not.toHaveBeenCalled();
});

test("the terminal without the Private grant finds in public notes only; a private note is no note at all, and it cannot replace", async () => {
  const { run, ctx } = fixture(undefined, "cli");
  expect(await run("note find", { note: "Words" })).toMatchObject({ count: 2 });
  const missing = await run("note find", { note: "Missing" }).catch((e: Error) => e);
  expect(missing).toMatchObject({ code: "not_found" });
  for (const note of ["Private/Hidden.md", "Private/Hidden", "Tagged"]) {
    const e = await run("note find", { note }).catch((e: Error) => e);
    // The same answer as a missing note: nothing says a note is there.
    expect(e).toMatchObject({ code: "not_found" });
    expect((e as Error).message).toBe((missing as Error).message.replace("Missing", note));
  }
  const reads = vi.spyOn(ctx.writer(), "read");
  for (const note of ["Private/Hidden.md", "Tagged", "Words", "Missing"])
    await expect(run("note replace", { note, with: "dog", all: true })).rejects.toMatchObject({
      code: "refused",
    });
  expect(reads).not.toHaveBeenCalled();
});

/** An approved outside client, reading only, with or without Private access. */
function guestId(withPrivate = false): string {
  const { client } = requestClient(VAULT_ID, { name: `Reader ${Math.random()}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (withPrivate) setClientPrivate(VAULT_ID, client.id, true);
  return client.id;
}

test("a connected agent finds only in notes it may see, and can never replace", async () => {
  const { run } = fixture(undefined, "guest");
  expect(await run("note find", { note: "Words" })).toMatchObject({ count: 2 });
  const missing = await run("note find", { note: "Missing" }).catch((e: Error) => e);
  for (const note of ["Private/Hidden.md", "Tagged"]) {
    const e = await run("note find", { note }).catch((e: Error) => e);
    expect(e).toMatchObject({ code: "not_found" });
    expect((e as Error).message).toBe((missing as Error).message.replace("Missing", note));
  }
  await expect(run("note replace", { with: "dog", all: true })).rejects.toMatchObject({
    code: "refused",
  });
});

test("an agent given Private access finds in a private note too, and still cannot replace", async () => {
  const { run, read } = fixture(undefined, "guest", true);
  expect(await run("note find", { note: "Tagged" })).toMatchObject({ count: 2 });
  await expect(run("note replace", { with: "dog", all: true })).rejects.toMatchObject({
    code: "refused",
  });
  expect(read()).toBe("cat cat\n");
});

test("both commands are registered and completed; only find is for agents, read only", () => {
  const { command } = fixture();
  for (const name of ["note find", "note replace"]) {
    const c = command(name);
    expect(c.clients).toEqual(["cli", "browser"]);
    expect(completionTable(COMMANDS).find((r) => r.name === name)?.flags).toEqual(
      expect.arrayContaining(["--find", "--case", "--whole-words", "--pattern", "--json"]),
    );
  }
  expect(guestMayRun(command("note find"), { scope: "read", private: false })).toBe(true);
  for (const rights of [
    { scope: "read", private: false },
    { scope: "append", private: true },
  ] as const)
    expect(guestMayRun(command("note replace"), rights)).toBe(false);
  expect(command("note find").effects).toEqual({ vault: "read", cache: "read" });
  expect(command("note replace").forAgents).toBe("ask");
  // The find-replace piece: off, replacing is in no shell; finding stays.
  expect(command("note replace").feature).toBe("find-replace");
  expect(command("note find").feature).toBeUndefined();
  expect(
    guideData([command("note find"), command("note replace")], {
      rights: { scope: "append", private: true },
    }).tools.map((t: { name: string }) => t.name),
  ).toEqual(["note_find"]);
});

test("shown context is bounded to 40 characters and keeps entities and emoji whole", async () => {
  const { run } = fixture(`${"🐱".repeat(45)}&amp;${"猫".repeat(45)}\n`);
  expect(await run("note find", { find: "&" })).toMatchObject({
    matches: [{ before: "🐱".repeat(40), words: "&", after: "猫".repeat(40) }],
  });
});

test("replacement uses the read hash even if another editor writes before the safe write", async () => {
  const { run, ctx, path, read } = fixture();
  const writer = ctx.writer();
  const write = writer.write.bind(writer);
  vi.spyOn(writer, "write").mockImplementationOnce((input) => {
    writeFileSync(path, "Someone else's words\n");
    return write(input);
  });
  await expect(run("note replace", { with: "dog", all: true })).rejects.toThrow();
  expect(read()).toBe("Someone else's words\n");
});

test("too many matches and excessive growth refuse the whole replacement", async () => {
  const { run, read, path } = fixture(`${"cat ".repeat(10001)}\n`);
  await expect(run("note find")).rejects.toThrow("This pattern finds too much");
  await expect(run("note replace", { with: "dog", all: true })).rejects.toThrow(
    "This pattern finds too much",
  );
  expect(read()).toBe(`${"cat ".repeat(10001)}\n`);
  writeFileSync(path, "cat\n");
  await expect(run("note replace", { with: "a".repeat(20), all: true })).rejects.toThrow(
    "This pattern finds too much",
  );
  expect(read()).toBe("cat\n");
});

test("an empty replacement deletes and dollar groups are literal without Pattern", async () => {
  const { run, read } = fixture("Keep cat and cat here.\n");
  await run("note replace", { with: "$1", all: true, expectCount: 2 });
  expect(read()).toBe("Keep $1 and $1 here.\n");
  await run("note replace", { find: "$1", with: "", all: true, expectCount: 2 });
  expect(read()).toBe("Keep  and  here.\n");
});

// Codex review, 17 November 2026: each fails without its fix.
test("a scoped find whose note turns private while the pattern runs sends nothing", async () => {
  const { run, path } = fixture(undefined, "cli");
  const noteText = Scope.prototype.noteText;
  let calls = 0;
  vi.spyOn(Scope.prototype, "noteText").mockImplementation(function (this: Scope, p: string) {
    // The second read is the one after the search: the note has been tagged private meanwhile.
    if (++calls === 2) writeFileSync(path, "---\ntags: [secret]\n---\ncat cat\n");
    return noteText.call(this, p);
  });
  const e = await run("note find", { pattern: true }).catch((e: Error) => e);
  expect(e).toBeInstanceOf(Error);
  expect((e as Error).message).toBe("The note changed while this ran. Try again.");
});

test("settings and other files are not notes: neither found in nor replaced in", async () => {
  const { run, path } = fixture();
  const root = dirname(path);
  writeFileSync(join(root, "list.txt"), "cat\n");
  for (const note of ["pompom.yaml", "list.txt"]) {
    await expect(run("note find", { note, find: "secret" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      run("note replace", { note, find: "secret", with: "public", all: true }),
    ).rejects.toMatchObject({ code: "not_found" });
  }
  expect(readFileSync(join(root, "pompom.yaml"), "utf8")).toContain("[secret]");
});

test("a note with bytes that are not UTF-8 is found in but never replaced in", async () => {
  const { run, path } = fixture();
  const bytes = Buffer.from([0x63, 0x61, 0x74, 0x20, 0xff, 0x0a]);
  writeFileSync(path, bytes);
  expect(await run("note find")).toMatchObject({ count: 1 });
  await expect(run("note replace", { with: "dog", all: true })).rejects.toMatchObject({
    code: "refused",
  });
  expect(readFileSync(path).equals(bytes)).toBe(true);
});

test("exactly 10,000 pattern matches are allowed, as without Pattern", async () => {
  const { run } = fixture(`${"cat ".repeat(10000)}\n`);
  expect(await run("note find", { pattern: true })).toMatchObject({ count: 10000 });
});

test("growth counts only the matches replaced", async () => {
  const { run, read, path } = fixture("cat cat cat\n");
  const { hash } = (await run("note find")) as { hash: string };
  expect(await run("note replace", { with: "hippopotamus", nth: 1, hash })).toMatchObject({
    replaced: 1,
  });
  expect(read()).toBe("hippopotamus cat cat\n");
  const name = `a a [[${"a".repeat(1000)}]]\n`;
  writeFileSync(path, name);
  await expect(
    run("note replace", { find: "a+", pattern: true, with: "b".repeat(600), all: true }),
  ).rejects.toThrow("This pattern finds too much");
  expect(read()).toBe(name);
});

// Codex recheck, 17 November 2026: each fails without its fix.
test("a scoped find is checked again at the hand-over: a note made private just before it is not sent", async () => {
  const { path, ctx, command } = fixture(undefined, "cli");
  // A last check runs in the same step as the hand-over; the note is tagged private just before it.
  const scoped = command("note find");
  const checks: (() => void)[] = [];
  const out = await scoped.scoped?.(
    { scope: new Scope(ctx.index(), ctx.vault()), beforeWrite: (c) => checks.push(c) },
    scoped.input.parse({ note: "Words", find: "cat" }),
  );
  expect(out).toMatchObject({ count: 2 });
  writeFileSync(path, "---\ntags: [secret]\n---\ncat cat\n");
  expect(checks).toHaveLength(1);
  expect(() => {
    for (const c of checks) c();
  }).toThrow("The note changed while this ran. Try again.");
});

test("a note with bytes that are not UTF-8 is refused for what it is, even with a scoped find's hash", async () => {
  const { run, path } = fixture();
  writeFileSync(path, Buffer.from([0x63, 0x61, 0x74, 0x20, 0xff, 0x0a]));
  await expect(run("note replace", { with: "dog", nth: 1, hash: "0".repeat(64) })).rejects.toThrow(
    "cannot read as text",
  );
});

test("the size limit holds for what is written, escapes included", async () => {
  const { run, read } = fixture("cat\n");
  await expect(run("note replace", { with: "*******", all: true })).rejects.toThrow(
    "This pattern finds too much",
  );
  expect(read()).toBe("cat\n");
});
