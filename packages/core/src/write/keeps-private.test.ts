// The net under every writer of a note (Desk, 12 December 2026; rule 8): a write Pompom makes by
// itself never makes a private note public, whatever the writer missed. The user's own typing, a
// change that asked, and a version put back pass.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "./records.ts";
import { VaultWriter } from "./writer.ts";

let dir: string;
let w: VaultWriter;
const put = (path: string, text: string) => writeFileSync(join(dir, "vault", path), text);
const read = (path: string) => readFileSync(join(dir, "vault", path), "utf8");
const saved = () => w.records.db.prepare("select count(*) n from versions").get() as { n: number };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-net-"));
  mkdirSync(join(dir, "vault"));
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  w = new VaultWriter(new Vault(join(dir, "vault")), join(dir, "cache"));
});
afterEach(() => {
  w.close();
  rmSync(dir, { recursive: true, force: true });
});

const PRIVATE = "---\ntags: [health]\n---\n\nThe clinic.\n";
const ask = (path: string, content: string) => ({
  path,
  content,
  expected: sha256(readFileSync(join(dir, "vault", path))),
  author: "pompom",
  reason: "Test",
});
const REFUSED =
  /^Nothing was changed, the note is as it was: this would have made a private note public/;

describe("a write Pompom makes by itself", () => {
  it.each([
    ["a tag in the properties turned into words", PRIVATE, `---\nid: x\n---\n\n${PRIVATE}`],
    ["a tag in the words dropped", "The clinic #health.\n", "The clinic.\n"],
    [
      "properties nothing closes pushed down",
      "---\ntags: [health]\nWords.\n",
      "---\nid: x\n---\n\n---\ntags: [health]\nWords.\n",
    ],
    [
      "a map in braces nothing closes pushed down",
      "---\n{tags: [health]}\nWords.\n",
      "---\naliases: [x]\n---\n---\n{tags: [health]}\nWords.\n",
    ],
    [
      "indented properties nothing closes pushed down",
      "---\n  tags: [health]\nWords.\n",
      "---\naliases: [x]\n---\n---\n  tags: [health]\nWords.\n",
    ],
    [
      "a screenshot's mark turned into words",
      "---\nscreenshot: true\n---\nText.\n",
      "---\nid: x\n---\n\n---\nscreenshot: true\n---\nText.\n",
    ],
  ])("is refused, and nothing changes: %s", (_, before, after) => {
    put("Clinic.md", before);
    put("Other.md", "One.\n");
    const n = saved().n;
    expect(() => w.write(ask("Clinic.md", after))).toThrow(REFUSED);
    // A change to several files: none is written, whichever comes first.
    const { path: p1, content: c1, expected: e1 } = ask("Other.md", "Two.\n");
    const { content, expected } = ask("Clinic.md", after);
    expect(() =>
      w.change({
        kind: "test",
        author: "pompom",
        reason: "Test",
        ops: [
          { op: "write", path: p1, content: c1, expected: e1 },
          { op: "write", path: "Clinic.md", content, expected },
        ],
      }),
    ).toThrow(REFUSED);
    expect(read("Clinic.md")).toBe(before);
    expect(read("Other.md")).toBe("One.\n");
    expect(saved().n).toBe(n);
    expect(w.needsYou()).toEqual([]);
  });

  it("goes through when the note stays private, was public, or only starts with a rule", () => {
    for (const [before, after] of [
      [PRIVATE, `${PRIVATE}\nMore.\n`],
      ["Words.\n", "---\nid: x\n---\n\nWords.\n"],
      ["# Title\n\n#garden\n", "# Title\n"],
      ["---\n\nUnder a rule.\n", "---\nid: x\n---\n\n---\n\nUnder a rule.\n"],
    ] as const) {
      put("N.md", before);
      w.write(ask("N.md", after));
      expect(read("N.md")).toBe(after);
    }
  });

  it("the user's own words, a change that asked and a version put back pass", () => {
    for (const mayOpen of ["typed", "asked", "put back"] as const) {
      put("Clinic.md", PRIVATE);
      w.write({ ...ask("Clinic.md", "Public now.\n"), mayOpen });
      expect(read("Clinic.md")).toBe("Public now.\n");
      put("Clinic.md", PRIVATE);
      const { content, expected } = ask("Clinic.md", "Public again.\n");
      w.change({
        kind: "test",
        author: "you",
        reason: "Test",
        mayOpen,
        ops: [{ op: "write", path: "Clinic.md", content, expected }],
      });
      expect(read("Clinic.md")).toBe("Public again.\n");
    }
  });
});

it("a private tag in the words under a rule is kept (Codex, 12 December 2026)", () => {
  put("Visit.md", "---\n\nVisit #health.\n");
  expect(() => w.write(ask("Visit.md", "Visit.\n"))).toThrow(REFUSED);
  expect(read("Visit.md")).toBe("---\n\nVisit #health.\n");
});

it("a mark is kept in the Private folder too, and a tag written as an entity is seen", () => {
  mkdirSync(join(dir, "vault", "Private"), { recursive: true });
  put("Private/Shot.md", "---\nscreenshot: true\n---\nText.\n");
  expect(() => w.write(ask("Private/Shot.md", "Text.\n"))).toThrow(REFUSED);
  put("Clinic.md", "The clinic &num;health here.\n");
  expect(() => w.write(ask("Clinic.md", "The clinic.\n"))).toThrow(REFUSED);
});

it("a note moved with its words rewritten is under it too; and a question covers only its own notes", () => {
  put("A.md", PRIVATE);
  const { expected } = ask("A.md", "");
  const moved = (content: string, more = {}) =>
    w.change({
      kind: "move",
      author: "you",
      reason: "Test",
      ops: [
        { op: "create", path: "Sub/A.md", content },
        { op: "delete", path: "A.md", expected },
      ],
      ...more,
    });
  expect(() => moved("The clinic.\n")).toThrow(REFUSED);
  expect(read("A.md")).toBe(PRIVATE);
  expect(() => moved("The clinic.\n", { mayOpen: "asked", mayOpenPaths: ["B.md"] })).toThrow(
    REFUSED,
  );
  mkdirSync(join(dir, "vault", "Sub"), { recursive: true });
  moved(`${PRIVATE}More.\n`);
  expect(read("Sub/A.md")).toBe(`${PRIVATE}More.\n`);
});

it("an undo that keeps words written since is refused when it would leave them public", () => {
  const day = "Captured words.\n";
  put("Day.md", day);
  const captured = `${day}\nFrom the page #health\n`;
  const { content, expected } = ask("Day.md", captured);
  const { id } = w.change({
    kind: "capture",
    author: "you",
    reason: "Test",
    ops: [{ op: "write", path: "Day.md", content, expected }],
  });
  const since = `${captured}\nWhat the doctor said.\n`;
  put("Day.md", since);
  const takeOut = (part: { now: Buffer }) =>
    Buffer.from(part.now.toString("utf8").replace("\nFrom the page #health\n", ""));
  expect(() => w.undoChange(id, "you", undefined, [], takeOut)).toThrow();
  expect(read("Day.md")).toBe(since);
  // While the words written since keep the note private themselves, the same undo keeps what was written since.
  put("Day.md", since.replace("What the doctor said.", "Said at home #health."));
  w.undoChange(id, "you", undefined, [], takeOut);
  expect(read("Day.md")).toBe(`${day}\nSaid at home #health.\n`);
});

it("only these writes may make a note public, each for its reason", () => {
  const src = join(import.meta.dirname, "..");
  const count = (file: string) =>
    [...readFileSync(join(src, file), "utf8").matchAll(/mayOpen: "([a-z ]+)"/g)].map((m) => m[1]);
  expect(count("commands/file-commands.ts")).toEqual(["typed", "typed", "asked"]);
  expect(count("commands/find-commands.ts")).toEqual(["typed"]);
  expect(count("tasks/task-writes.ts")).toEqual(["asked"]);
  expect(count("commands/history-commands.ts")).toEqual(Array(4).fill("put back"));
  expect(count("commands/margin-command.ts")).toEqual(Array(2).fill("put back"));
  const others = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) =>
      /(?<!\.test)\.ts$/.test(f) &&
      !/(?:file|find|history)-commands\.ts$|task-writes\.ts$|margin-command\.ts$/.test(f) &&
      /mayOpen: "/.test(readFileSync(join(src, f), "utf8")),
  );
  expect(others).toEqual([]);
});
