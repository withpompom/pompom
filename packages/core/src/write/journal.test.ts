import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectKilled } from "../../../../test/killed-child.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "./records.ts";
import { VaultWriter, WriteConflict } from "./writer.ts";

const CHILD = join(import.meta.dirname, "write-child.ts");
const home = mkdtempSync(join(tmpdir(), "pompom-home-"));
process.env.POMPOM_HOME = home;

let dir: string;
let vaultDir: string;
let cache: string;
const h = (s: string) => sha256(Buffer.from(s));
const read = (p: string) => readFileSync(join(vaultDir, p), "utf8");
const has = (p: string) => existsSync(join(vaultDir, p));

function runChild(...args: string[]) {
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--conditions=source",
      "--import",
      new URL("../../../../test/windows-child.ts", import.meta.url).href,
      CHILD,
      ...args,
    ],
    {
      env: { ...process.env, POMPOM_HOME: home },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
}

const runChange = (killAt: string, spoil?: string, how?: "throw") =>
  runChild("change", vaultDir, cache, killAt, ...(spoil ? [spoil] : []), ...(how ? [how] : []));

const OPS = [
  { op: "write" as const, path: "A.md", content: "a2", expected: h("a1") },
  { op: "create" as const, path: "B.md", content: "b" },
  { op: "move" as const, from: "C.md", to: "Sub/D.md", expected: h("c") },
  { op: "delete" as const, path: "E.md", expected: h("e") },
];

function expectFinished() {
  expect(read("A.md")).toBe("a2");
  expect(read("B.md")).toBe("b");
  expect(has("C.md")).toBe(false);
  expect(read("Sub/D.md")).toBe("c");
  expect(has("E.md")).toBe(false);
}

function expectUntouched() {
  expect(read("A.md")).toBe("a1");
  expect(has("B.md")).toBe(false);
  expect(read("C.md")).toBe("c");
  expect(has("Sub/D.md")).toBe(false);
  expect(read("E.md")).toBe("e");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-journal-"));
  vaultDir = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vaultDir);
  for (const [name, text] of [
    ["A.md", "a1"],
    ["C.md", "c"],
    ["E.md", "e"],
  ])
    writeFileSync(join(vaultDir, name), text);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("a change across several files", () => {
  it("makes every part, and keeps each file's old version", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    w.change({ kind: "test", author: "you", reason: "test", ops: OPS });
    expectFinished();
    expect(w.records.content(w.records.versions("E.md")[0]?.id as number)?.toString()).toBe("e");
    expect(w.records.content(w.records.versions("C.md")[0]?.id as number)?.toString()).toBe("c");
    expect(w.needsYou()).toEqual([]);
    w.close();
  });

  it("touches nothing when a file is not as the caller read it", () => {
    writeFileSync(join(vaultDir, "E.md"), "theirs");
    const w = new VaultWriter(new Vault(vaultDir), cache);
    expect(() => w.change({ kind: "test", author: "you", reason: "", ops: OPS })).toThrow(
      WriteConflict,
    );
    expect(read("A.md")).toBe("a1");
    expect(read("C.md")).toBe("c");
    w.close();
  });

  it("refuses a path that appears twice", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    expect(() =>
      w.change({
        kind: "test",
        author: "you",
        reason: "",
        ops: [
          { op: "move", from: "A.md", to: "Z.md", expected: h("a1") },
          { op: "write", path: "Z.md", content: "z", expected: h("a1") },
        ],
      }),
    ).toThrow(/twice/);
    w.close();
  });

  it("undoes the parts already made when a later part fails", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache, {
      at: (step) => {
        if (step === "op-2-done") writeFileSync(join(vaultDir, "E.md"), "theirs");
      },
    });
    expect(() => w.change({ kind: "test", author: "you", reason: "", ops: OPS })).toThrow(
      WriteConflict,
    );
    expect(read("A.md")).toBe("a1");
    expect(has("B.md")).toBe(false);
    expect(read("C.md")).toBe("c");
    expect(has("Sub/D.md")).toBe(false);
    expect(read("E.md")).toBe("theirs");
    expect(w.needsYou()).toEqual([]);
    w.close();
  });
});

describe("a change killed at every step", () => {
  const points = [
    "journal-recorded",
    "op-0-done",
    "version-saved:B.md",
    "temp-written:B.md",
    "op-1-done",
    "linked:C.md",
    "op-2-done",
    "version-saved:E.md",
    "renamed:E.md",
    "op-3-done",
    "journal-done",
  ];
  for (const point of points) {
    it(`is finished at the next start after a kill at ${point}`, () => {
      const r = runChange(point);
      expectKilled(r);
      const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
      expectFinished();
      expect(w.needsYou()).toEqual([]);
      expect(readdirSync(vaultDir).filter((n) => n.endsWith(".pompom-tmp"))).toEqual([]);
      w.close();
    }, 20_000);
  }

  it("is set aside, untouched, when a file changed between the kill and the restart", () => {
    const r = runChange("op-1-done");
    expectKilled(r);
    writeFileSync(join(vaultDir, "C.md"), "theirs");
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(read("A.md")).toBe("a2");
    expect(read("B.md")).toBe("b");
    expect(read("C.md")).toBe("theirs");
    expect(has("Sub/D.md")).toBe(false);
    expect(read("E.md")).toBe("e");
    const [pending] = w.needsYou();
    expect(pending?.changed).toEqual(["C.md", "Sub/D.md"]);
    expect(pending?.paths).toEqual(["A.md", "B.md", "C.md", "Sub/D.md", "E.md"]);
    w.close();
  }, 20_000);

  it("is finished after a kill inside the first file's own write", () => {
    const r = runChange("checked:A.md");
    expectKilled(r);
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expectFinished();
    w.close();
  }, 20_000);
});

it("never lets an untouched vault be changed by recovery", () => {
  const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
  w.close();
  expectUntouched();
});

describe("the cases Codex asked for", () => {
  it("refuses a move when an editor replaced the file just after it was linked", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache, {
      at: (step, path) => {
        if (step === "linked" && path === "C.md") {
          writeFileSync(join(vaultDir, "C.tmp"), "c-new");
          renameSync(join(vaultDir, "C.tmp"), join(vaultDir, "C.md"));
        }
      },
    });
    expect(() => w.change({ kind: "test", author: "you", reason: "", ops: OPS })).toThrow(
      WriteConflict,
    );
    expect(read("C.md")).toBe("c-new");
    expect(has("Sub/D.md")).toBe(false);
    expect(read("A.md")).toBe("a1");
    expect(has("B.md")).toBe(false);
    w.close();
  });

  it("sets a half-done move aside when its new name vanishes while finishing", () => {
    expectKilled(runChange("linked:C.md"));
    const w = new VaultWriter(new Vault(vaultDir), cache, {
      hold: true,
      at: (step, path) => {
        if (step === "before-rename" && path === "C.md") rmSync(join(vaultDir, "Sub/D.md"));
      },
    });
    expect(read("C.md")).toBe("c");
    expect(w.needsYou()).toHaveLength(1);
    w.close();
  }, 20_000);

  it("does not take a separate file with the same content for its own half-done move", () => {
    expectKilled(runChange("op-1-done"));
    mkdirSync(join(vaultDir, "Sub"));
    writeFileSync(join(vaultDir, "Sub/D.md"), "c");
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(read("C.md")).toBe("c");
    expect(read("Sub/D.md")).toBe("c");
    expect(read("E.md")).toBe("e");
    expect(w.needsYou()[0]?.changed).toEqual(["C.md", "Sub/D.md"]);
    w.close();
  }, 20_000);

  it("finishes a guarded change after a crash only while its guard holds", () => {
    writeFileSync(join(vaultDir, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
    writeFileSync(join(vaultDir, "B.md"), "b1");
    const crash = () => runChild("guarded", vaultDir, cache, "op-0-done");
    // The same settings: finished at the next start.
    expectKilled(crash());
    let w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(read("A.md")).toBe("a2");
    expect(read("B.md")).toBe("b2");
    w.close();
    // The settings changed meanwhile: set aside for you, untouched.
    writeFileSync(join(vaultDir, "A.md"), "a1");
    writeFileSync(join(vaultDir, "B.md"), "b1");
    expectKilled(crash());
    writeFileSync(join(vaultDir, "pompom.yaml"), "version: 1\n");
    w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(read("A.md")).toBe("a2");
    expect(read("B.md")).toBe("b1");
    expect(w.needsYou().map((c) => c.kind)).toEqual(["block move"]);
    w.close();
  }, 30_000);

  it("finishes after recovery itself is killed part-way", () => {
    expectKilled(runChange("op-0-done"));
    expectKilled(runChild("recover", vaultDir, cache, "temp-written:B.md"));
    expectKilled(runChild("recover", vaultDir, cache, "linked:C.md"));
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expectFinished();
    expect(w.needsYou()).toEqual([]);
    w.close();
  }, 30_000);

  it("finishes the undo, and leaves another app's change alone, after a kill mid-undo", () => {
    const r = runChange("reversing:B.md", "op-2-done");
    expectKilled(r);
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(read("A.md")).toBe("a1");
    expect(has("B.md")).toBe(false);
    expect(read("C.md")).toBe("c");
    expect(has("Sub/D.md")).toBe(false);
    expect(read("E.md")).toBe("theirs");
    expect(w.needsYou()).toEqual([]);
    w.close();
  }, 20_000);

  it("keeps a finished change's stored content until a checkpoint holds it", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: OPS });
    w.records.prune(Number.MAX_SAFE_INTEGER);
    const kept = w.records.db
      .prepare("select count(*) as n from change_ops where change_id = ?")
      .get(id) as { n: number };
    expect(kept.n).toBe(4);
    expect(w.records.blob(h("a2")).toString()).toBe("a2");
    w.records.db.prepare("update changes set checkpointed = 1").run();
    w.records.prune(Number.MAX_SAFE_INTEGER);
    const after = w.records.db.prepare("select count(*) as n from change_ops").get() as {
      n: number;
    };
    expect(after.n).toBe(0);
    w.close();
  });

  it("carries on undoing, never forward, after a kill part-way through an undo", () => {
    const r = runChange("reversing:B.md", "op-2-done", "throw");
    expectKilled(r);
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expectUntouched();
    expect(w.needsYou()).toEqual([]);
    w.close();
  }, 20_000);

  it("keeps both names when an editor changes a file mid-move and removes the old name", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache, {
      at: (step, path) => {
        if (step === "linked" && path === "C.md") {
          writeFileSync(join(vaultDir, "Sub/D.md"), "edited in place");
          rmSync(join(vaultDir, "C.md"));
        }
      },
    });
    expect(() => w.change({ kind: "test", author: "you", reason: "", ops: OPS })).toThrow(
      /both names were kept/,
    );
    expect(read("Sub/D.md")).toBe("edited in place");
    expect(w.needsYou()[0]?.changed).toEqual(["C.md", "Sub/D.md"]);
    w.close();
  });
});

describe("a folder renamed by case alone", () => {
  const CASE_OPS = [
    { op: "move" as const, from: "Projects/a.md", to: "projects/a.md", expected: h("a") },
    { op: "move" as const, from: "Projects/b.md", to: "projects/b.md", expected: h("b") },
  ];
  const spelt = () => readdirSync(vaultDir).filter((n) => n.toLowerCase() === "projects");

  beforeEach(() => {
    mkdirSync(join(vaultDir, "Projects"));
    writeFileSync(join(vaultDir, "Projects", "a.md"), "a");
    writeFileSync(join(vaultDir, "Projects", "b.md"), "b");
    // Macs leave these in any folder Finder has opened.
    writeFileSync(join(vaultDir, "Projects", ".DS_Store"), "x");
    // An empty subfolder (git keeps none) must not keep the old capitals alive.
    mkdirSync(join(vaultDir, "Projects", "Empty", "Deeper"), { recursive: true });
  });

  it("goes through a temporary name inside one change, and the folder takes the new spelling", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "folder rename", author: "you", reason: "", ops: CASE_OPS });
    expect(spelt()).toEqual(["projects"]);
    expect(read("projects/a.md")).toBe("a");
    expect(read("projects/b.md")).toBe("b");
    expect(readdirSync(vaultDir).filter((n) => n.includes("pompom-case"))).toEqual([]);
    expect(w.recentChanges(1)[0]?.state).toBe("done");
    // One undo puts the old spelling back.
    w.undoChange(id, "you");
    expect(spelt()).toEqual(["Projects"]);
    expect(read("Projects/a.md")).toBe("a");
    expect(readdirSync(vaultDir).filter((n) => n.includes("pompom-case"))).toEqual([]);
    w.close();
  });

  const stops = [
    "journal-recorded",
    "linked:Projects/a.md",
    "renamed:Projects/a.md",
    "linked:Projects/b.md",
    "renamed:Projects/b.md",
    "linked:Projects.pompom-case-1/a.md",
    "renamed:Projects.pompom-case-1/a.md",
    "linked:Projects.pompom-case-1/b.md",
    "renamed:Projects.pompom-case-1/b.md",
  ];
  // Windows children were still reading real ACLs, and nine process starts shared one deadline.
  // Keep the original aggregate deadline on Unix; on Windows each crash has its own fixture.
  const cases =
    process.platform === "win32"
      ? stops.map((stop) => ({ label: stop, stops: [stop] }))
      : [{ label: "every boundary", stops }];
  it.each(cases)(
    "is finished at the next start after a crash at $label",
    { timeout: 60000 },
    ({ stops }) => {
      for (const stop of stops) {
        rmSync(join(vaultDir, "Projects"), { recursive: true, force: true });
        rmSync(join(vaultDir, "projects"), { recursive: true, force: true });
        rmSync(cache, { recursive: true, force: true });
        mkdirSync(join(vaultDir, "Projects"));
        writeFileSync(join(vaultDir, "Projects", "a.md"), "a");
        writeFileSync(join(vaultDir, "Projects", "b.md"), "b");
        mkdirSync(join(vaultDir, "Projects", "Empty"));
        const r = runChild("foldercase", vaultDir, cache, stop);
        expectKilled(r);
        const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
        expect(w.needsYou(), stop).toEqual([]);
        expect(spelt(), stop).toEqual(["projects"]);
        expect(read("projects/a.md"), stop).toBe("a");
        expect(read("projects/b.md"), stop).toBe("b");
        expect(
          readdirSync(vaultDir).filter((n) => n.includes("pompom-case")),
          stop,
        ).toEqual([]);
        w.close();
      }
    },
  );

  it("is set aside, with nothing lost, when a file changed meanwhile", () => {
    runChild("foldercase", vaultDir, cache, "renamed:Projects/a.md");
    // a.md is now at the temporary name; someone else edits b.md before the next start.
    writeFileSync(join(vaultDir, "Projects", "b.md"), "theirs");
    const w = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
    expect(w.needsYou()).toHaveLength(1);
    expect(read("Projects/b.md")).toBe("theirs");
    expect(read("Projects.pompom-case-1/a.md")).toBe("a");
    w.close();
  });
});

describe("a rebased undo (Day-first D)", () => {
  const ADD = [
    { op: "write" as const, path: "A.md", content: "a1ADDED\n", expected: h("a1") },
    { op: "create" as const, path: "B.md", content: "b" },
  ];
  /** What a capture's Undo asks: the added words out of the file as it is now, or refused. */
  const takeOut = ({ now }: { now: Buffer }) => {
    const t = now.toString("utf8");
    return t.includes("ADDED\n") ? Buffer.from(t.replace("ADDED\n", "")) : null;
  };

  it("takes out only what the change added, keeping what was written since above and below", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: ADD });
    writeFileSync(join(vaultDir, "A.md"), "top\na1ADDED\nbottom\n");
    w.undoChange(id, "you", undefined, [], takeOut);
    expect(read("A.md")).toBe("top\na1bottom\n");
    expect(has("B.md")).toBe(false);
    expect(w.recentChanges(1)[0]?.state).toBe("reversed");
    w.close();
  });

  it("an Undo that was asked for is never told in History as a change that could not finish", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: ADD });
    w.undoChange(id, "you");
    expect(read("A.md")).toBe("a1");
    const said = w.records.versions("A.md").map((v) => v.reason);
    expect(said).toContain("Undid the change");
    expect(said.join("\n")).not.toContain("could not finish");
    w.close();
  });

  it("without a rebase, or when it refuses, nothing is touched and the change stays done", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: ADD });
    writeFileSync(join(vaultDir, "A.md"), "top\na1ADDEDit\n");
    expect(() => w.undoChange(id, "you")).toThrow(/A\.md changed since/);
    expect(() => w.undoChange(id, "you", undefined, [], takeOut)).toThrow(/A\.md changed since/);
    // A rebase that changes nothing is refused too: it would leave the change's words in place.
    expect(() => w.undoChange(id, "you", undefined, [], ({ now }) => now)).toThrow(/changed since/);
    expect(read("A.md")).toBe("top\na1ADDEDit\n");
    expect(read("B.md")).toBe("b");
    expect(w.recentChanges(1)[0]?.state).toBe("done");
    w.close();
  });

  it("is never asked for a move or a deletion, nor for a file still as the change left it", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache);
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: OPS });
    writeFileSync(join(vaultDir, "Sub", "D.md"), "theirs");
    const asked: string[] = [];
    expect(() =>
      w.undoChange(id, "you", undefined, [], ({ path }) => {
        asked.push(path);
        return Buffer.from("x");
      }),
    ).toThrow(/Sub\/D\.md changed since/);
    expect(asked).toEqual([]);
    w.close();
  });

  it("a file changed again while the undo runs stops it, and the change waits for you", () => {
    const w = new VaultWriter(new Vault(vaultDir), cache, {
      at: (step, p) => {
        if (step === "reversing" && p === "A.md")
          writeFileSync(join(vaultDir, "A.md"), "top\na1ADDED\nbottom\nmore\n");
      },
    });
    const { id } = w.change({ kind: "test", author: "you", reason: "", ops: ADD });
    writeFileSync(join(vaultDir, "A.md"), "top\na1ADDED\nbottom\n");
    expect(() => w.undoChange(id, "you", undefined, [], takeOut)).toThrow(/waiting for you/);
    expect(read("A.md")).toBe("top\na1ADDED\nbottom\nmore\n");
    expect(w.needsYou()[0]?.changed).toEqual(["A.md"]);
    w.close();
  });

  it.each(["undo-recorded", "reversing:B.md", "reversing:A.md"])(
    "is finished at the next start after a crash at %s",
    { timeout: 60000 },
    (stop) => {
      const w = new VaultWriter(new Vault(vaultDir), cache);
      w.change({ kind: "test", author: "you", reason: "", ops: ADD });
      w.close();
      writeFileSync(join(vaultDir, "A.md"), "top\na1ADDED\nbottom\n");
      expectKilled(runChild("rebased-undo", vaultDir, cache, stop));
      const again = new VaultWriter(new Vault(vaultDir), cache, { hold: true });
      expect(again.needsYou(), stop).toEqual([]);
      expect(read("A.md"), stop).toBe("top\na1bottom\n");
      expect(has("B.md"), stop).toBe(false);
      expect(again.recentChanges(1)[0]?.state, stop).toBe("reversed");
      again.close();
    },
  );
});
