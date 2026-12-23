// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The order of pins (docs/at-hand-tab-plan.md, section 2 and section 8, step 1): `pin move` and
// `pin add --below` by identity, the retry in core, a new pin first in its run, each file's order
// kept, a path in both files listed once; and the same commands for a terminal without access to
// Private, which sees and changes the public run alone and learns nothing of private pins.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { featuresAtStart } from "../features.ts";
import { runForClient } from "../privacy/egress.ts";
import { Scope } from "../privacy/scope.ts";
import { Vault } from "../vault/vault.ts";
import { readPins } from "./pins.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

let dir: string;
let vault: string;
let ctx: Context | undefined;
const NOW = Date.UTC(2026, 10, 7, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
const pinsNow = () => readPins(new Vault(vault));

function fresh(o: { atHandOff?: boolean } = {}): Context {
  ctx?.close();
  ctx = new Context({
    vault,
    cacheDir: join(dir, "cache"),
    now: NOW,
    client: "cli",
    ...(o.atHandOff ? { features: { ...featuresAtStart(), "at-hand": false } } : {}),
  });
  return ctx;
}

/** A command as Pompom's own screens and a terminal with access to Private run it. */
async function run(name: string, input: Record<string, unknown>, c = fresh()) {
  const command = COMMANDS.find((x) => x.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(c, command.input.parse(input))) as Record<string, any>;
}

/** The same command for the terminal without access to Private: its scoped reading. */
async function outside(name: string, input: Record<string, unknown>, c = fresh()) {
  const command = COMMANDS.find((x) => x.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await runForClient(command as never, c, command.input.parse(input))).output as Record<
    string,
    any
  >;
}

/** What a promise was refused with. */
async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

/**
 * Make the writer's next `times` changes find the files changed underneath them: `meanwhile` runs
 * just before each, as another tab or a hand edit would.
 */
function interfere(c: Context, meanwhile: (n: number) => void, times = 1) {
  const w = c.writer();
  const change = w.change.bind(w);
  let n = 0;
  w.change = ((req: any) => {
    if (n < times) meanwhile(n++);
    return change(req);
  }) as typeof w.change;
}

/** Each change's files, newest first. */
function changedFiles(): string[][] {
  ctx?.close();
  ctx = undefined;
  const db = new Database(join(dir, "cache", "records.db"), { readonly: true });
  try {
    const ids = db.prepare("select id from changes order by id desc").all() as { id: number }[];
    return ids.map(({ id }) =>
      (
        db.prepare("select path from change_ops where change_id = ? order by seq").all(id) as {
          path: string;
        }[]
      ).map((r) => r.path),
    );
  } finally {
    db.close();
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-pin-order-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  for (const n of ["Alpha", "Beta", "Gamma", "Delta"]) put(`${n}.md`, `# ${n}\n\nWords.\n`);
  put("Private/Health.md", "# Health\n\nPills.\n");
  put("Private/Diary.md", "# Diary\n\nDays.\n");
  put("Hush.md", "---\ntags: [secret]\n---\n\n# Hush\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** Public run Alpha, Beta, Gamma (in that order); private run Health, Diary. */
async function pinned() {
  for (const n of ["Gamma", "Beta", "Alpha"]) await run("pin add", { path: n });
  for (const n of ["Diary", "Health"]) await run("pin add", { path: n });
  expect(pinsNow()).toEqual({
    public: ["Alpha.md", "Beta.md", "Gamma.md"],
    private: ["Private/Health.md", "Private/Diary.md"],
  });
}

describe("a new pin", () => {
  it("goes first in its run, with the At hand piece on or off", async () => {
    await run("pin add", { path: "Alpha" });
    await run("pin add", { path: "Beta" });
    expect(pinsNow().public).toEqual(["Beta.md", "Alpha.md"]);
    await run("pin add", { path: "Gamma" }, fresh({ atHandOff: true }));
    expect(pinsNow().public).toEqual(["Gamma.md", "Beta.md", "Alpha.md"]);
    await run("pin add", { path: "Health" });
    await run("pin add", { path: "Diary" }, fresh({ atHandOff: true }));
    expect(pinsNow().private).toEqual(["Private/Diary.md", "Private/Health.md"]);
    // pins lists the public run, then the private run, each in its file's order.
    expect((await run("pins", {})).pins.map((p: any) => p.path)).toEqual([
      "Gamma.md",
      "Beta.md",
      "Alpha.md",
      "Private/Diary.md",
      "Private/Health.md",
    ]);
  });

  it("goes below a named pin of its run, in one change", async () => {
    await pinned();
    await run("pin add", { path: "Delta", below: "Alpha" });
    expect(pinsNow().public).toEqual(["Alpha.md", "Delta.md", "Beta.md", "Gamma.md"]);
  });

  it("is not added at all when the pin it goes below is missing, of the other run, or gone meanwhile", async () => {
    await pinned();
    const before = read("pompom.yaml");
    const missing = await refusal(run("pin add", { path: "Delta", below: "Nowhere" }));
    expect(missing.message).toMatch(/Nowhere is not pinned/);
    const other = await refusal(run("pin add", { path: "Delta", below: "Health" }));
    expect(other.message).toBe(
      "Delta is public, so it goes among the public pins, not below Health.",
    );
    // Only this refusal says so: a screen's drop puts the pin first in its own run on it alone.
    expect(other.data).toEqual({ reason: "other-run" });
    expect(missing.data?.reason).toBeUndefined();
    // The anchor unpinned by another tab between the reading and the write.
    const c = fresh();
    interfere(c, () =>
      put("pompom.yaml", "version: 1\nprivate_tags: [secret]\npins:\n  - Beta.md\n  - Gamma.md\n"),
    );
    const gone = await refusal(run("pin add", { path: "Delta", below: "Alpha" }, c));
    expect(gone.message).toBe("Alpha is no longer pinned.");
    expect(pinsNow().public).toEqual(["Beta.md", "Gamma.md"]);
    put("pompom.yaml", before);
    // A write that fails leaves nothing half placed either.
    const c2 = fresh();
    interfere(c2, () => put("pompom.yaml", `${read("pompom.yaml")}# touched\n`), 9);
    const busy = await refusal(run("pin add", { path: "Delta", below: "Alpha" }, c2));
    expect(busy.message).toBe("The pins kept changing; try again.");
    expect(pinsNow().public).not.toContain("Delta.md");
  });
});

describe("pin move", () => {
  it("among public pins writes pompom.yaml only, among private ones Private/pins.yaml only", async () => {
    await pinned();
    const settingsBefore = read("pompom.yaml");
    await run("pin move", { path: "Gamma", top: true });
    expect(pinsNow().public).toEqual(["Gamma.md", "Alpha.md", "Beta.md"]);
    await run("pin move", { path: "Alpha", below: "Beta" });
    expect(pinsNow().public).toEqual(["Gamma.md", "Beta.md", "Alpha.md"]);
    expect(read("pompom.yaml")).toMatch(/private_tags: \[ ?secret ?\]/);
    expect(read("pompom.yaml")).not.toBe(settingsBefore);
    const [last, previous] = changedFiles();
    expect(last).toEqual(["pompom.yaml"]);
    expect(previous).toEqual(["pompom.yaml"]);
    const settings = read("pompom.yaml");
    await run("pin move", { path: "Diary", top: true });
    expect(pinsNow().private).toEqual(["Private/Diary.md", "Private/Health.md"]);
    expect(changedFiles()[0]).toEqual(["Private/pins.yaml"]);
    expect(read("pompom.yaml")).toBe(settings);
  });

  it("refuses a move across runs, below itself, or without a place, and leaves a move to where it is unwritten", async () => {
    await pinned();
    const across = await refusal(run("pin move", { path: "Health", below: "Alpha" }));
    expect(across.message).toBe(
      "Health is private, so it goes among the private pins, not below Alpha.",
    );
    expect((await refusal(run("pin move", { path: "Alpha", below: "Alpha" }))).message).toMatch(
      /below itself/,
    );
    expect(await refusal(run("pin move", { path: "Alpha" }))).toBeTruthy();
    expect(
      await refusal(run("pin move", { path: "Alpha", top: true, below: "Beta" })),
    ).toBeTruthy();
    const count = changedFiles().length;
    const r = await run("pin move", { path: "Alpha", top: true });
    expect(r.changed).toBe(false);
    expect(changedFiles().length).toBe(count);
  });

  it("reads a changed file again and applies the same move, keeping another setting saved meanwhile", async () => {
    await pinned();
    const c = fresh();
    interfere(c, () =>
      put(
        "pompom.yaml",
        read("pompom.yaml").replace("version: 1", "version: 1\nat_hand_remember: false"),
      ),
    );
    const r = await run("pin move", { path: "Gamma", top: true }, c);
    expect(r.changed).toBe(true);
    expect(pinsNow().public).toEqual(["Gamma.md", "Alpha.md", "Beta.md"]);
    expect(read("pompom.yaml")).toContain("at_hand_remember: false");
  });

  it("refuses when a pin is unpinned meanwhile, or made private meanwhile, with its words", async () => {
    await pinned();
    const c = fresh();
    interfere(c, () => put("pompom.yaml", read("pompom.yaml").replace("  - Beta.md\n", "")));
    expect((await refusal(run("pin move", { path: "Alpha", below: "Beta" }, c))).message).toBe(
      "Beta is no longer pinned.",
    );
    expect((await refusal(run("pin move", { path: "Nowhere.md", top: true }))).message).toBe(
      "Nowhere is not pinned.",
    );
    // Gamma made private, and its pin moved to the private file, between the reading and the write.
    await run("pin add", { path: "Beta", below: "Alpha" });
    const c2 = fresh();
    interfere(c2, () => {
      put("Gamma.md", "---\ntags: [secret]\n---\n\n# Gamma\n");
      c2.index().sync();
      put("pompom.yaml", read("pompom.yaml").replace("  - Gamma.md\n", ""));
      put("Private/pins.yaml", `${read("Private/pins.yaml")}  - "Gamma.md"\n`);
    });
    expect((await refusal(run("pin move", { path: "Gamma", top: true }, c2))).message).toBe(
      "Gamma is now private, so it moved to the private pins.",
    );
  });

  it("gives up with words when the file keeps changing", async () => {
    await pinned();
    const c = fresh();
    interfere(c, (n) => put("pompom.yaml", `${read("pompom.yaml")}# ${n}\n`), 9);
    expect((await refusal(run("pin move", { path: "Gamma", top: true }, c))).message).toBe(
      "The pins kept changing; try again.",
    );
    expect(pinsNow().public).toEqual(["Alpha.md", "Beta.md", "Gamma.md"]);
  });

  it("moves a pin to something gone, which is still pinned", async () => {
    await pinned();
    rmSync(join(vault, "Beta.md"));
    await run("pin move", { path: "Beta.md", top: true });
    expect(pinsNow().public).toEqual(["Beta.md", "Alpha.md", "Gamma.md"]);
    expect((await run("pins", {})).pins[0]).toMatchObject({ path: "Beta.md", gone: true });
  });
});

describe("the order through renames and changes of privacy", () => {
  it("keeps a renamed pin's place", async () => {
    await pinned();
    await run("note rename", { note: "Beta.md", name: "Bravo" });
    expect(pinsNow().public).toEqual(["Alpha.md", "Bravo.md", "Gamma.md"]);
  });

  it("puts a note made private at the end of the private run", async () => {
    await pinned();
    const hash = (await run("note headings", { note: "Alpha" })).hash;
    await run("note write", {
      note: "Alpha",
      text: "---\ntags: [secret]\n---\n\n# Alpha\n",
      expected: hash,
    });
    expect(pinsNow()).toEqual({
      public: ["Beta.md", "Gamma.md"],
      private: ["Private/Health.md", "Private/Diary.md", "Alpha.md"],
    });
  });

  it("puts three pins of a folder made private at the end of the private run, in their order", async () => {
    for (const n of ["One", "Two", "Three"]) put(`Work/${n}.md`, `# ${n}\n`);
    for (const n of ["Three", "Two", "One"]) await run("pin add", { path: `Work/${n}` });
    await run("pin add", { path: "Alpha", below: "Work/Three.md" });
    await run("pin add", { path: "Health" });
    expect(pinsNow().public).toEqual(["Work/One.md", "Work/Two.md", "Work/Three.md", "Alpha.md"]);
    await run("folder move", { folder: "Work", to: "Private", privacy: "accept" });
    expect(pinsNow()).toEqual({
      public: ["Alpha.md"],
      private: [
        "Private/Health.md",
        "Private/Work/One.md",
        "Private/Work/Two.md",
        "Private/Work/Three.md",
      ],
    });
  });
});

describe("a path in both files", () => {
  async function doubled() {
    await pinned();
    // A hand edit or a sync left Beta (public) and Hush (private) in both files.
    put(
      "pompom.yaml",
      `${read("pompom.yaml").replace("  - Gamma.md\n", "  - Gamma.md\n  - Hush.md\n")}`,
    );
    put("Private/pins.yaml", `${read("Private/pins.yaml")}  - "Beta.md"\n  - "Hush.md"\n`);
  }

  it("is listed once, on the side its privacy gives, and tidied by the next full write", async () => {
    await doubled();
    const listed = (await run("pins", {})).pins.map((p: any) => [p.path, p.private]);
    expect(listed).toEqual([
      ["Alpha.md", false],
      ["Beta.md", false],
      ["Gamma.md", false],
      ["Private/Health.md", true],
      ["Private/Diary.md", true],
      ["Hush.md", true],
    ]);
    await run("pin move", { path: "Gamma", top: true });
    expect(pinsNow()).toEqual({
      public: ["Gamma.md", "Alpha.md", "Beta.md"],
      private: ["Private/Health.md", "Private/Diary.md", "Hush.md"],
    });
  });

  it("is never tidied by the terminal without access to Private, whose reorder never copies a private path into pompom.yaml", async () => {
    await doubled();
    const privateBefore = read("Private/pins.yaml");
    await outside("pin move", { path: "Gamma", top: true });
    expect(read("Private/pins.yaml")).toBe(privateBefore);
    expect(pinsNow().public).toEqual(["Gamma.md", "Alpha.md", "Beta.md", "Hush.md"]);
    expect(read("pompom.yaml")).not.toContain("Health");
    expect(read("pompom.yaml")).not.toContain("Diary");
  });
});

describe("the terminal without access to Private", () => {
  it("sees and moves the public run alone, and learns nothing of private pins", async () => {
    // The same answers whether private pins exist or not.
    for (const n of ["Gamma", "Beta", "Alpha"]) await run("pin add", { path: n });
    const without = (await outside("pins", {})).pins;
    const movedWithout = await outside("pin move", { path: "Gamma", top: true });
    await run("pin move", { path: "Gamma", below: "Beta" });
    await run("pin add", { path: "Health" });
    await run("pin add", { path: "Hush" });
    const privateBefore = read("Private/pins.yaml");
    expect((await outside("pins", {})).pins).toEqual(without);
    expect(await outside("pin move", { path: "Gamma", top: true })).toEqual(movedWithout);
    expect(pinsNow().public).toEqual(["Gamma.md", "Alpha.md", "Beta.md"]);
    expect(read("Private/pins.yaml")).toBe(privateBefore);
    const added = await outside("pin add", { path: "Delta", below: "Gamma" });
    expect(added).toMatchObject({ pinned: "Delta.md", private: false });
    expect(pinsNow().public).toEqual(["Gamma.md", "Delta.md", "Alpha.md", "Beta.md"]);
    await outside("pin remove", { path: "Delta" });
    expect(pinsNow().public).toEqual(["Gamma.md", "Alpha.md", "Beta.md"]);
    expect(read("Private/pins.yaml")).toBe(privateBefore);
  });

  it("answers a hidden path exactly as a missing one", async () => {
    await pinned();
    const same = async (
      hidden: Record<string, unknown>,
      gone: Record<string, unknown>,
      cmd: string,
    ) => {
      const a = await refusal(outside(cmd, hidden));
      const b = await refusal(outside(cmd, gone));
      expect([a.code, a.message.replace(/Health|Hush/, "X")]).toEqual([
        b.code,
        b.message.replace(/Nowhere/, "X"),
      ]);
    };
    await same({ path: "Health" }, { path: "Nowhere" }, "pin add");
    await same({ path: "Hush" }, { path: "Nowhere" }, "pin add");
    await same({ path: "Health" }, { path: "Nowhere" }, "pin remove");
    await same({ path: "Health", top: true }, { path: "Nowhere", top: true }, "pin move");
    await same({ path: "Alpha", below: "Health" }, { path: "Alpha", below: "Nowhere" }, "pin move");
    await same({ path: "Delta", below: "Health" }, { path: "Delta", below: "Nowhere" }, "pin add");
    expect(pinsNow().public).toEqual(["Alpha.md", "Beta.md", "Gamma.md"]);
  });

  it("is answered the same whatever the private pin file is: absent, a list, a folder or a link", async () => {
    const answers: unknown[] = [];
    for (const state of ["absent", "list", "folder", "link"] as const) {
      rmSync(join(vault, "Private/pins.yaml"), { recursive: true, force: true });
      put("pompom.yaml", "version: 1\nprivate_tags: [secret]\npins:\n  - Beta.md\n");
      if (state === "list") put("Private/pins.yaml", 'pins:\n  - "Private/Health.md"\n');
      if (state === "folder") mkdirSync(join(vault, "Private/pins.yaml"), { recursive: true });
      if (state === "link") symlinkSync(join(vault, "Alpha.md"), join(vault, "Private/pins.yaml"));
      const added = await outside("pin add", { path: "Alpha" });
      const moved = await outside("pin move", { path: "Beta", top: true });
      const removed = await outside("pin remove", { path: "Alpha" });
      const listed = (await outside("pins", {})).pins;
      answers.push({ added, moved, removed, listed, settings: read("pompom.yaml") });
    }
    for (const a of answers.slice(1)) expect(a).toEqual(answers[0]);
  });

  it("answers a public note pinned only in the private file as not pinned, and pins it publicly", async () => {
    put("Private/pins.yaml", 'pins:\n  - "Alpha.md"\n');
    expect((await refusal(outside("pin move", { path: "Alpha", top: true }))).message).toBe(
      "Alpha is not pinned.",
    );
    expect((await refusal(outside("pin remove", { path: "Alpha" }))).message).toBe(
      "Alpha is not pinned.",
    );
    expect(read("Private/pins.yaml")).toBe('pins:\n  - "Alpha.md"\n');
    await outside("pin add", { path: "Alpha" });
    expect(pinsNow().public).toEqual(["Alpha.md"]);
    // Listed once, on its public side.
    expect((await run("pins", {})).pins.map((p: any) => [p.path, p.private])).toEqual([
      ["Alpha.md", false],
    ]);
  });

  it("is answered as before while a change to Private/pins.yaml alone is set aside", async () => {
    await pinned();
    const before = (await outside("pins", {})).pins;
    const errBefore = await refusal(outside("pin move", { path: "Nowhere", top: true }));
    ctx?.close();
    ctx = undefined;
    const db = new Database(join(dir, "cache", "records.db"));
    db.prepare(
      "insert into changes(id, kind, author, reason, state, at) values (900, 'pin', 'you', 'Pinned', 'needs-you', 1)",
    ).run();
    db.prepare(
      "insert into change_ops(change_id, seq, op, path) values (900, 0, 'write', 'Private/pins.yaml')",
    ).run();
    db.close();
    expect((await outside("pins", {})).pins).toEqual(before);
    const errAfter = await refusal(outside("pin move", { path: "Nowhere", top: true }));
    expect([errAfter.code, errAfter.message]).toEqual([errBefore.code, errBefore.message]);
    expect((await outside("files list", {})).rows.filter((r: any) => r.pinned).length).toBe(
      before.length,
    );
  });
});

describe("after Codex's review", () => {
  it("never reads the private pin file for the terminal without access to Private, so no warning carries its words", async () => {
    put("Private/pins.yaml", "pins: !local [Private/Secret-project.md]\n");
    const said: string[] = [];
    const spies = [
      vi
        .spyOn(process.stderr, "write")
        .mockImplementation((x: any) => (said.push(String(x)), true)),
      vi.spyOn(console, "warn").mockImplementation((...x: any[]) => void said.push(x.join(" "))),
      vi.spyOn(console, "error").mockImplementation((...x: any[]) => void said.push(x.join(" "))),
      vi
        .spyOn(process, "emitWarning")
        .mockImplementation((...x: any[]) => void said.push(String(x[0]))),
    ];
    try {
      await outside("pin add", { path: "Alpha" });
      await outside("pins", {});
      await outside("files list", {});
      await run("pins", {});
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(said.join("\n")).not.toContain("Secret");
  });

  it("pins a folder or file for that terminal only on a note read fresh, never on an index behind a note turned private", async () => {
    put("Work/Only.md", "# Only\n\n![[scan.pdf]]\n");
    put("Work/scan.pdf", "%PDF-1.4\n");
    const c = fresh();
    c.index().sync();
    // Turned private on disk; the index has not caught up.
    put("Work/Only.md", "---\ntags: [secret]\n---\n\n# Only\n\n![[scan.pdf]]\n");
    const before = read("pompom.yaml");
    for (const path of ["Work", "Work/scan.pdf"]) {
      const scope = new Scope(c.index(), c.vault());
      expect(() => scope.pinTarget(path)).toThrow(/No note called/);
    }
    expect(read("pompom.yaml")).toBe(before);
  });

  it("never lets a hidden folder shadow a public note of the same name", async () => {
    put("Work.md", "# Work\n");
    put("Work/Secret.md", "---\ntags: [secret]\n---\n\n# Secret\n");
    const r = await outside("pin add", { path: "Work" });
    expect(r.pinned).toBe("Work.md");
  });

  it("refuses a move when the pin was made private meanwhile, judged by its words, not by which file holds it", async () => {
    await pinned();
    const c = fresh();
    interfere(c, () => {
      put("Beta.md", "---\ntags: [secret]\n---\n\n# Beta\n");
      put(
        "pompom.yaml",
        read("pompom.yaml").replace("version: 1", "version: 1\nat_hand_remember: false"),
      );
    });
    expect((await refusal(run("pin move", { path: "Beta", top: true }, c))).message).toBe(
      "Beta is now private, so it moved to the private pins.",
    );
  });

  it("tidies a path in both files on an unpin too", async () => {
    await pinned();
    put("Private/pins.yaml", `${read("Private/pins.yaml")}  - "Beta.md"\n`);
    await run("pin remove", { path: "Alpha" });
    expect(pinsNow()).toEqual({
      public: ["Beta.md", "Gamma.md"],
      private: ["Private/Health.md", "Private/Diary.md"],
    });
  });

  it("judges a folder again on a retry: its only note turned private meanwhile, it is not pinned publicly", async () => {
    put("Work/Only.md", "# Only\n");
    const c = fresh();
    c.index().sync();
    interfere(c, () => {
      put("Work/Only.md", "---\ntags: [secret]\n---\n\n# Only\n");
      put(
        "pompom.yaml",
        read("pompom.yaml").replace("version: 1", "version: 1\nat_hand_remember: false"),
      );
    });
    await run("pin add", { path: "Work" }, c);
    expect(pinsNow().public).not.toContain("Work");
    expect(pinsNow().private).toContain("Work");
  });

  it("lets that terminal pin a file no note refers to once the whole vault is read", async () => {
    put("Loose/scan.pdf", "%PDF-1.4\n");
    const r = await outside("pin add", { path: "Loose/scan.pdf" });
    expect(r).toMatchObject({ pinned: "Loose/scan.pdf", private: false });
  });

  it("moves a path in both files as one pin when it changes side", async () => {
    put("Alpha.md", "---\ntags: [team]\n---\n\n# Alpha\n");
    put("Beta.md", "---\ntags: [team]\n---\n\n# Beta\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\npins:\n  - Alpha.md\n  - Beta.md\n");
    put("Private/pins.yaml", 'pins:\n  - "Beta.md"\n  - "Private/Health.md"\n');
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, client: "browser" });
    await run("settings set", { name: "private_tags", value: "secret, team" }, ctx);
    expect(pinsNow()).toEqual({
      public: [],
      private: ["Private/Health.md", "Alpha.md", "Beta.md"],
    });
  });
});

describe("the table's Not this note answer follows the note", () => {
  const ask = (paths: string[]) =>
    put("pompom.yaml", `${read("pompom.yaml")}not_private: ${JSON.stringify(paths)}\n`);
  const asked = () => JSON.parse(JSON.stringify(parse(read("pompom.yaml")))).not_private ?? [];

  it("follows a rename and a move with the pins, and undoes as one change", async () => {
    ask(["Alpha.md"]);
    await run("pin add", { path: "Alpha" });
    const renamed = await run("note rename", { note: "Alpha", name: "Bravo" });
    expect(asked()).toEqual(["Bravo.md"]);
    expect(pinsNow().public).toEqual(["Bravo.md"]);
    await run("change undo", { id: renamed.change });
    expect(asked()).toEqual(["Alpha.md"]);
    put("Work/Other.md", "# Other\n");
    await run("note move", { note: "Alpha", folder: "Work" });
    expect(asked()).toEqual(["Work/Alpha.md"]);
  });
  it("drops an entry on a move into Private", async () => {
    ask(["Alpha.md", "Beta.md"]);
    await run("note move", { note: "Alpha", folder: "Private", privacy: "accept" });
    expect(asked()).toEqual(["Beta.md"]);
    expect(read("pompom.yaml")).not.toContain("Private/Alpha");
  });
  it("drops an entry made private by tag before a move", async () => {
    ask(["Alpha.md"]);
    put("Alpha.md", "---\ntags: [secret]\n---\n# Alpha\n");
    await run("note rename", { note: "Alpha", name: "Bravo" });
    expect(asked()).toEqual([]);
  });
  it("remaps every entry under a folder and drops them when it moves into Private", async () => {
    put("Work/One.md", "# One\n");
    put("Work/Nested/Two.md", "# Two\n");
    put("Other/Keep.md", "# Keep\n");
    ask(["Work/One.md", "Work/Nested/Two.md", "Alpha.md"]);
    await run("folder move", { folder: "Work", to: "Other" });
    expect(asked()).toEqual(["Other/Work/One.md", "Other/Work/Nested/Two.md", "Alpha.md"]);
    await run("folder move", { folder: "Other/Work", to: "Private", privacy: "accept" });
    expect(asked()).toEqual(["Alpha.md"]);
  });
  it("drops trashed notes and folders", async () => {
    put("Work/One.md", "# One\n");
    ask(["Work/One.md", "Alpha.md", "Beta.md"]);
    await run("note trash", { note: "Alpha", also: ["Beta"] });
    expect(asked()).toEqual(["Work/One.md"]);
    await run("folder trash", { folder: "Work" });
    expect(asked()).toEqual([]);
  });
});
