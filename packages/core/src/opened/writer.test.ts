import { execFileSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EarlierSaves, KEEP_MS } from "./earlier.ts";
import { ReachMoved, readReached } from "./reach.ts";
import {
  bytesFor,
  cannotWrite,
  copyAttributes,
  createOpened,
  extraAttributes,
  hashOf,
  MAX_BYTES,
  OpenedConflict,
  OpenedExists,
  parseGetfattr,
  parseGetfattrDump,
  readOpened,
  saveOpened,
  sweepOrphans,
  type WriteFacts,
} from "./writer.ts";

let dir: string;
let earlier: EarlierSaves;
let clock: number;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-writer-")));
  mkdirSync(join(dir, "files"));
  clock = Date.UTC(2026, 10, 1);
  earlier = new EarlierSaves(join(dir, "cache"), () => clock);
});
afterEach(() => {
  try {
    chmodSync(join(dir, "files"), 0o755);
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

const file = (name: string, bytes: Buffer | string) => {
  const p = join(dir, "files", name);
  writeFileSync(p, bytes);
  return p;
};
const opts = () => ({ earlier });

/** Read, change the text as the editor would, save: the bytes Pompom wrote. */
function edit(p: string, change: (t: string) => string): Buffer {
  const o = readOpened(p);
  expect(o.readOnly).toBeUndefined();
  saveOpened(p, bytesFor(change(o.text), o), o.hash, opts());
  return readFileSync(p);
}

/**
 * What a folder swapped for a link mid-save throws: ReachMoved, found by the save's check; on
 * Windows the swap itself fails, as a folder the process is in cannot be renamed, and the save stops.
 */
const SWAP_REFUSED = process.platform === "win32" ? Error : ReachMoved;
/** The swap: the folder moved aside and a link put in its place. On Windows, what the move threw. */
let swapFailed: string | undefined;
function swap(dir: string): void {
  try {
    renameSync(join(dir, "files", "sub"), join(dir, "files", "sub-moved"));
  } catch (e) {
    swapFailed = (e as NodeJS.ErrnoException).code;
    throw e;
  }
  symlinkSync(join(dir, "elsewhere"), join(dir, "files", "sub"));
}
/** On Windows, the save stopped because the folder could not be moved, not for another reason. */
const swapRefusedForTheRightReason = () => {
  if (process.platform === "win32") expect(["EPERM", "EBUSY", "EACCES"]).toContain(swapFailed);
  swapFailed = undefined;
};
/** Where the swapped folder's own files are after the swap: left in place where it failed. */
const MOVED = process.platform === "win32" ? "sub" : "sub-moved";

describe("an opened file's own writer (markdown-reader-plan, Editing)", () => {
  it("round-trips every shape byte for byte, changing only what was typed", () => {
    const shapes: [string, string][] = [
      ["lf", "# Title\n\nText\n"],
      ["crlf", "# Title\r\n\r\nText\r\n"],
      ["bom", "﻿# Title\nText\n"],
      ["bom-crlf", "﻿# Title\r\nText\r\n"],
      ["no final newline", "# Title\nText"],
      ["tabs and trailing spaces", "-\titem  \n\t- nested\t \n"],
      ["front matter", "---\ntitle:   Odd  spacing\ntags: [a,b]\n---\n# Body\n"],
      ["html", '<div align="center">\n  <img src="x.png">\n</div>\n'],
    ];
    for (const [name, text] of shapes) {
      const p = file(`${name}.md`, Buffer.from(text, "utf8"));
      const o = readOpened(p);
      expect(o.text.includes("\r"), name).toBe(false);
      expect(o.text.startsWith("﻿"), name).toBe(false);
      // Untouched, the bytes are the same.
      expect(bytesFor(o.text, o).equals(readFileSync(p)), name).toBe(true);
      // One word added at the end of the first line changes only that.
      const after = edit(p, (t) => t.replace(/^([^\n]*)/, "$1 more"));
      const expected = Buffer.from(text.replace(/^(﻿?[^\r\n]*)/, "$1 more"), "utf8");
      expect(after.equals(expected), name).toBe(true);
    }
  });

  it("opens read only, saying why: not UTF-8, mixed endings, over 2 MB, other hard links, read only, a folder it cannot write in, another app's vault", () => {
    const why = (p: string, other?: string) => readOpened(p, other).readOnly ?? "";
    expect(why(file("latin1.md", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])))).toMatch(
      /not UTF-8/,
    );
    expect(why(file("wide.md", Buffer.from("AB\n", "utf16le")))).toMatch(/not saved as UTF-8/);
    expect(why(file("mixed.md", "a\r\nb\nc\r\n"))).toMatch(/mixes line endings/);
    expect(why(file("cr.md", "a\rb\r"))).toMatch(/mixes line endings/);
    expect(why(file("big.md", Buffer.alloc(MAX_BYTES + 1, 0x61)))).toMatch(/Over 2 MB/);
    const linked = file("linked.md", "x\n");
    linkSync(linked, join(dir, "files", "other-name.md"));
    expect(why(linked)).toMatch(/hard links/);
    const ro = file("ro.md", "x\n");
    chmodSync(ro, 0o444);
    expect(why(ro)).toMatch(/read only/);
    expect(why(file("vault.md", "x\n"), "/Users/person/Obsidian")).toMatch(/Obsidian vault/);
    // A folder's permission bits mean nothing on Windows (its access lists are platform/windows.ts's).
    if (process.platform === "win32") return;
    const inFolder = file("in-folder.md", "x\n");
    chmodSync(join(dir, "files"), 0o555);
    expect(why(inFolder)).toMatch(/cannot save beside/);
    expect(() =>
      saveOpened(inFolder, Buffer.from("y\n"), hashOf(Buffer.from("x\n")), opts()),
    ).toThrow(/cannot save beside/);
  });

  it("saves a file made long ago, whose copy carries the original's birth time", () => {
    const p = file("old.md", "made long ago\n");
    // A modification time before the birth time moves the birth time back too (APFS).
    const then = new Date(Date.UTC(2020, 0, 1));
    utimesSync(p, then, then);
    const o = readOpened(p);
    saveOpened(p, Buffer.from("saved today\n"), o.hash, opts());
    expect(readFileSync(p, "utf8")).toBe("saved today\n");
  });

  it("refuses to save over a file that changed since it was read, even at the last moment", () => {
    const p = file("a.md", "one\n");
    const o = readOpened(p);
    writeFileSync(p, "changed elsewhere\n");
    expect(() => saveOpened(p, Buffer.from("two\n"), o.hash, opts())).toThrow(OpenedConflict);
    expect(readFileSync(p, "utf8")).toBe("changed elsewhere\n");

    const q = readOpened(p);
    expect(() =>
      saveOpened(p, Buffer.from("mine\n"), q.hash, {
        ...opts(),
        beforeRename: () => writeFileSync(p, "an IDE saved now\n"),
      }),
    ).toThrow(OpenedConflict);
    expect(readFileSync(p, "utf8")).toBe("an IDE saved now\n");
    // No temporary file is left behind.
    expect(readdirSync(join(dir, "files")).filter((n) => n.includes("pompom-"))).toEqual([]);
  });

  it("keeps every version a save replaces, first, and stops if it cannot", () => {
    const p = file("a.md", "v1\n");
    let o = readOpened(p);
    saveOpened(p, Buffer.from("v2\n"), o.hash, opts());
    clock += 1000;
    o = readOpened(p);
    saveOpened(p, Buffer.from("v3\n"), o.hash, opts());
    const saves = earlier.list(p);
    expect(saves.map((s) => earlier.bytes(p, s.id)?.toString())).toEqual(["v2\n", "v1\n"]);

    // A store that cannot be written stops the save.
    const broken = new EarlierSaves(join(dir, "files", "a.md"));
    o = readOpened(p);
    expect(() =>
      saveOpened(p, Buffer.from("v4\n"), o.hash, { ...opts(), earlier: broken }),
    ).toThrow(/could not keep the version/);
    expect(readFileSync(p, "utf8")).toBe("v3\n");
  });

  it("drops versions over seven days old, and forgets a file's or a folder's", () => {
    const a = join(dir, "files", "a.md");
    const b = join(dir, "files", "sub", "b.md");
    earlier.keep(a, Buffer.from("old\n"));
    clock += KEEP_MS + 1;
    earlier.keep(a, Buffer.from("new\n"));
    earlier.keep(b, Buffer.from("b\n"));
    expect(earlier.list(a).map((s) => earlier.bytes(a, s.id)?.toString())).toEqual(["new\n"]);
    expect(earlier.forget(a, "file")).toBe(1);
    expect(earlier.list(b)).toHaveLength(1);
    expect(earlier.forget(join(dir, "files"), "folder")).toBe(1);
    expect(earlier.list(b)).toEqual([]);
  });

  it("keeps two versions saved in the same millisecond with the same bytes apart", () => {
    const a = join(dir, "files", "a.md");
    earlier.keep(a, Buffer.from("same\n"));
    earlier.keep(a, Buffer.from("same\n"));
    expect(earlier.list(a)).toHaveLength(2);
  });

  it("refuses text carrying a carriage return or a byte-order mark, leaving the file as it was", () => {
    const p = file("crlf.md", "a\r\nb\r\n");
    const o = readOpened(p);
    expect(() => bytesFor("a\r\nb\n", o)).toThrow(/separated by/);
    expect(() => bytesFor("\ufeffa\n", o)).toThrow(/byte-order mark/);
    expect(readFileSync(p, "utf8")).toBe("a\r\nb\r\n");
  });

  it("does not save when the folder is swapped for a link elsewhere before the rename", () => {
    mkdirSync(join(dir, "elsewhere"));
    mkdirSync(join(dir, "files", "sub"));
    const p = file("sub/a.md", "mine\n");
    writeFileSync(join(dir, "elsewhere", "a.md"), "mine\n");
    const o = readOpened(p);
    expect(() =>
      saveOpened(p, Buffer.from("changed\n"), o.hash, {
        earlier,
        beforeRename: () => {
          swap(dir);
        },
      }),
    ).toThrow(SWAP_REFUSED);
    swapRefusedForTheRightReason();
    expect(readFileSync(join(dir, "elsewhere", "a.md"), "utf8")).toBe("mine\n");
  });

  it("does not read a file swapped for a link between the check and the read", () => {
    const p = file("a.md", "mine\n");
    writeFileSync(join(dir, "secret.md"), "secret\n");
    rmSync(p);
    symlinkSync(join(dir, "secret.md"), p);
    expect(() => readReached(p)).toThrow();
  });

  // Finder tags and ACLs are macOS's own (xattr, chmod +a).
  it.skipIf(process.platform !== "darwin")(
    "keeps the file's Finder tags, ACL and permissions, at a new inode",
    () => {
      const p = file("tagged.md", "x\n");
      execFileSync("/usr/bin/xattr", ["-w", "com.apple.metadata:_kMDItemUserTags", "Blue", p]);
      execFileSync("/bin/chmod", ["+a", "staff allow readattr", p]);
      chmodSync(p, 0o640);
      const before = execFileSync("/bin/ls", ["-le", p], { encoding: "utf8" }).split("\n")[1];
      edit(p, (t) => `${t}more\n`);
      expect(execFileSync("/usr/bin/xattr", [p], { encoding: "utf8" })).toMatch(/_kMDItemUserTags/);
      expect(execFileSync("/bin/ls", ["-le", p], { encoding: "utf8" }).split("\n")[1]).toBe(before);
      expect(readFileSync(p, "utf8")).toBe("x\nmore\n");
    },
  );

  it("sweeps temporary files a crash left, only its own and only old ones", () => {
    const folder = join(dir, "files");
    const orphan = file(".a.md.pompom-0123abcd.tmp", "half");
    const fresh = file(".b.md.pompom-89abcdef.tmp", "writing now");
    const other = file(".a.md.swp", "an editor's");
    const old = (Date.now() - 3600_000) / 1000;
    utimesSync(orphan, old, old);
    utimesSync(other, old, old);
    expect(sweepOrphans(folder)).toBe(1);
    expect(readdirSync(folder).sort()).toEqual([".a.md.swp", ".b.md.pompom-89abcdef.tmp"].sort());
    expect(fresh).toBeTruthy();
  });
});

describe("after Codex's review of step 1", () => {
  const temps = (folder: string) => readdirSync(folder).filter((n) => n.includes(".pompom-"));

  it("a folder swapped for a link just before the copy writes nothing outside (finding 1)", () => {
    mkdirSync(join(dir, "elsewhere"));
    mkdirSync(join(dir, "files", "sub"));
    const p = file("sub/a.md", "mine\n");
    writeFileSync(join(dir, "elsewhere", "a.md"), "theirs\n");
    const o = readOpened(p);
    expect(() =>
      saveOpened(p, Buffer.from("changed\n"), o.hash, {
        earlier,
        beforeCopy: () => {
          swap(dir);
        },
      }),
    ).toThrow(SWAP_REFUSED);
    swapRefusedForTheRightReason();
    expect(readdirSync(join(dir, "elsewhere"))).toEqual(["a.md"]);
    expect(readFileSync(join(dir, "elsewhere", "a.md"), "utf8")).toBe("theirs\n");
    expect(readFileSync(join(dir, "files", MOVED, "a.md"), "utf8")).toBe("mine\n");
    expect(temps(join(dir, "files", MOVED))).toEqual([]);
  });

  it("a new file's folder swapped for a link writes nothing outside (finding 1)", () => {
    mkdirSync(join(dir, "elsewhere"));
    mkdirSync(join(dir, "files", "sub"));
    const p = join(dir, "files", "sub", "New.md");
    expect(() =>
      createOpened(p, Buffer.from("new\n"), {
        beforeLink: () => {
          swap(dir);
        },
      }),
    ).toThrow(SWAP_REFUSED);
    swapRefusedForTheRightReason();
    expect(readdirSync(join(dir, "elsewhere"))).toEqual([]);
    expect(readdirSync(join(dir, "files", MOVED))).toEqual([]);
  });

  it("a hard link put in place of the copy is never written through (finding 2)", () => {
    const p = file("a.md", "mine\n");
    const other = file("other.md", "another file\n");
    const o = readOpened(p);
    expect(() =>
      saveOpened(p, Buffer.from("changed\n"), o.hash, {
        earlier,
        afterCopy: () => {
          const [tmp] = temps(join(dir, "files"));
          if (!tmp) throw new Error("no copy");
          rmSync(join(dir, "files", tmp));
          linkSync(other, join(dir, "files", tmp));
        },
      }),
    ).toThrow(ReachMoved);
    expect(readFileSync(other, "utf8")).toBe("another file\n");
    expect(readFileSync(p, "utf8")).toBe("mine\n");
  });

  it("a new file never replaces one that appeared, and never shows half-written (finding 6)", () => {
    const p = join(dir, "files", "New.md");
    expect(() =>
      createOpened(p, Buffer.from("mine\n"), { beforeLink: () => writeFileSync(p, "theirs\n") }),
    ).toThrow(OpenedExists);
    expect(readFileSync(p, "utf8")).toBe("theirs\n");
    expect(temps(join(dir, "files"))).toEqual([]);
    const q = join(dir, "files", "Other.md");
    expect(createOpened(q, Buffer.from("text\n"))).toBe(hashOf(Buffer.from("text\n")));
    expect(readFileSync(q, "utf8")).toBe("text\n");
    expect(temps(join(dir, "files"))).toEqual([]);
  });

  it("an earlier save altered or swapped for a link is not put back (finding 9)", () => {
    const p = file("a.md", "first\n");
    edit(p, () => "second\n");
    const [v] = earlier.list(p);
    if (!v) throw new Error("no version");
    expect(earlier.bytes(p, v.id)?.toString()).toBe("first\n");
    const stored = join(
      earlier.root,
      readdirSync(earlier.root).find((k) => k !== "lock") ?? "",
      v.id,
    );
    writeFileSync(stored, "fiRst\n");
    expect(earlier.bytes(p, v.id)).toBeUndefined();
    writeFileSync(join(dir, "secret.md"), "first\n");
    rmSync(stored);
    symlinkSync(join(dir, "secret.md"), stored);
    expect(earlier.bytes(p, v.id)).toBeUndefined();
  });

  it("versions over seven days old are gone with no save after them (finding 10)", () => {
    const p = file("a.md", "first\n");
    edit(p, () => "second\n");
    const [v] = earlier.list(p);
    if (!v) throw new Error("no version");
    clock += KEEP_MS + 1;
    expect(earlier.list(p)).toEqual([]);
    expect(earlier.bytes(p, v.id)).toBeUndefined();
    earlier.prune();
    expect(readdirSync(earlier.root).filter((k) => k !== "lock")).toEqual([]);
  });

  it("versions of one millisecond list newest first (finding 12)", () => {
    const p = file("a.md", "one\n");
    edit(p, () => "two\n");
    edit(p, () => "three\n");
    const list = earlier.list(p);
    expect(list.map((v) => earlier.bytes(p, v.id)?.toString())).toEqual(["two\n", "one\n"]);
  });

  it("another file moved onto the copy's name is never written, nor removed (recheck 2)", () => {
    const p = file("a.md", "mine\n");
    const other = file("other.md", "another file\n");
    const o = readOpened(p);
    let moved = "";
    expect(() =>
      saveOpened(p, Buffer.from("changed\n"), o.hash, {
        earlier,
        afterCopy: () => {
          const [tmp] = temps(join(dir, "files"));
          if (!tmp) throw new Error("no copy");
          moved = join(dir, "files", tmp);
          renameSync(other, moved);
        },
      }),
    ).toThrow(ReachMoved);
    expect(readFileSync(moved, "utf8")).toBe("another file\n");
    expect(readFileSync(p, "utf8")).toBe("mine\n");
  });

  it("a file put in place of a new file's temporary name is not published (recheck)", () => {
    const p = join(dir, "files", "New.md");
    expect(() =>
      createOpened(p, Buffer.from("mine\n"), {
        beforeLink: () => {
          const [tmp] = temps(join(dir, "files"));
          if (!tmp) throw new Error("no temporary file");
          rmSync(join(dir, "files", tmp));
          writeFileSync(join(dir, "files", tmp), "theirs\n");
        },
      }),
    ).toThrow(ReachMoved);
    expect(readdirSync(join(dir, "files")).includes("New.md")).toBe(false);
  });

  it("saves a file whose name starts with a hyphen (recheck)", () => {
    const p = file("-draft.md", "one\n");
    expect(edit(p, () => "two\n").toString()).toBe("two\n");
  });

  it("a file's folder in the store swapped for a link is not read (recheck 9)", () => {
    const p = file("a.md", "first\n");
    edit(p, () => "second\n");
    const [v] = earlier.list(p);
    if (!v) throw new Error("no version");
    const key = readdirSync(earlier.root).find((k) => /^[0-9a-f]{24}$/.test(k)) ?? "";
    renameSync(join(earlier.root, key), join(dir, "moved-out"));
    symlinkSync(join(dir, "moved-out"), join(earlier.root, key));
    expect(earlier.list(p)).toEqual([]);
    expect(earlier.bytes(p, v.id)).toBeUndefined();
  });
});

describe("after Codex's review of step 4, part 1", () => {
  const tempOf = () =>
    readdirSync(join(dir, "files")).find((n) => /\.pompom-[0-9a-f]+\.tmp$/.test(n)) ?? "";

  it("checks the copy is still Pompom's own before every try while the file is held (finding 1)", () => {
    const p = file("a.md", "one\n");
    const o = readOpened(p);
    const held = Object.assign(new Error("held"), { code: "EBUSY" });
    expect(() =>
      saveOpened(p, Buffer.from("two\n"), o.hash, {
        earlier,
        heldCodes: ["EBUSY"],
        beforeTry: (i) => {
          if (i > 0) return;
          // While Pompom waits, another program puts a file of its own at the copy's name.
          const tmp = join(dir, "files", tempOf());
          renameSync(tmp, join(dir, "moved-copy"));
          writeFileSync(tmp, "planted\n");
          throw held;
        },
      }),
    ).toThrow(ReachMoved);
    expect(readFileSync(p, "utf8")).toBe("one\n");
  });

  // Permission bits: chmod changes nothing Windows keeps in a file's status but read only.
  it.skipIf(process.platform === "win32")(
    "does not put back a file's permissions changed during the save, but starts again (finding 2)",
    () => {
      const p = file("a.md", "one\n");
      chmodSync(p, 0o644);
      const o = readOpened(p);
      let tries = 0;
      saveOpened(p, Buffer.from("two\n"), o.hash, {
        earlier,
        // Once, as a sync client marks a file it has just sent: the save starts again with it.
        beforeRename: () => {
          if (tries++ === 0) chmodSync(p, 0o600);
        },
      });
      expect(tries).toBe(2);
      expect(statSync(p).mode & 0o777).toBe(0o600);
      expect(readFileSync(p, "utf8")).toBe("two\n");
      // The version replaced is kept once.
      expect(earlier.list(p)).toHaveLength(1);
      expect(tempOf()).toBe("");
    },
  );

  // Permission bits: chmod changes nothing Windows keeps in a file's status but read only.
  it.skipIf(process.platform === "win32")(
    "stops, to read again, when the file's status moves at every try (finding 2)",
    () => {
      const p = file("a.md", "one\n");
      const o = readOpened(p);
      let mode = 0o644;
      expect(() =>
        saveOpened(p, Buffer.from("two\n"), o.hash, {
          earlier,
          beforeRename: () => {
            mode = mode === 0o644 ? 0o600 : 0o644;
            chmodSync(p, mode);
          },
        }),
      ).toThrow(OpenedConflict);
      expect(readFileSync(p, "utf8")).toBe("one\n");
      expect(tempOf()).toBe("");
    },
  );

  it("reads getfattr's dump with values", () => {
    const got = parseGetfattrDump(
      "# file: ./a.md\nsecurity.selinux=0x756e636f6e66696e656400\nuser.empty\n\n",
    );
    expect([...got]).toEqual([
      ["security.selinux", "0x756e636f6e66696e656400"],
      ["user.empty", ""],
    ]);
  });

  it("refuses a copy given an access list, or a different SELinux label (findings 4, 5)", () => {
    const label = (v: string) => new Map([["security.selinux", v]]);
    const dump = (o: Map<string, string> | null | undefined, c: typeof o) => (p: string) =>
      p === "orig" ? o : c;
    // A folder's default access list gave the copy one: saving would change who may read it.
    const acl = new Map([...label("0x01"), ["system.posix_acl_access", "0x02"]]);
    expect(copyAttributes("orig", "copy", dump(label("0x01"), acl))).toEqual({
      refuse: "Saving here would change who may read this file, so Pompom did not save.",
    });
    expect(copyAttributes("orig", "copy", dump(label("0x01"), label("0x01")))).toEqual({
      names: [],
    });
    expect(copyAttributes("orig", "copy", dump(label("0x01"), label("0x03")))).toEqual({
      refuse: "Saving here would change this file's SELinux label, so Pompom did not save.",
    });
    // No label on the original (not an SELinux system): nothing to keep.
    expect(copyAttributes("orig", "copy", dump(new Map(), label("0x03")))).toEqual({ names: [] });
    expect(copyAttributes("orig", "copy", dump(label("0x01"), null))).toMatchObject({
      refuse: expect.stringMatching(/could not read/),
    });
    expect(copyAttributes("orig", "copy", dump(undefined, undefined))).toEqual({
      names: undefined,
    });
  });
});

describe("what a save by rename would lose, on Linux (markdown-reader-step4-plan, part 1)", () => {
  it("counts every attribute but the SELinux label, and asks again only when the file changed", () => {
    let asked = 0;
    const read = (names: string[]) => () => {
      asked++;
      return names;
    };
    expect(extraAttributes("/x/a.md", 1, read(["security.selinux"]))).toEqual([]);
    expect(extraAttributes("/x/b.md", 1, read(["system.posix_acl_access", "user.tag"]))).toEqual([
      "system.posix_acl_access",
      "user.tag",
    ]);
    expect(asked).toBe(2);
    expect(extraAttributes("/x/b.md", 1, read([]))).toHaveLength(2);
    expect(asked).toBe(2);
    expect(extraAttributes("/x/b.md", 2, read([]))).toEqual([]);
    expect(asked).toBe(3);
    // Neither getfattr nor Python: not known, so the file saves as before.
    expect(extraAttributes("/x/c.md", 1, () => undefined)).toBeUndefined();
  });
});

describe("when an opened file is read only on Linux (markdown-reader-step4-plan, part 1)", () => {
  let d: string;
  let file: string;
  beforeEach(() => {
    d = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-attrs-")));
    file = join(d, "a.md");
    writeFileSync(file, "# A\n");
  });
  afterEach(() => rmSync(d, { recursive: true, force: true }));
  const gid = () => statSync(file).gid;
  const facts = (o: Partial<WriteFacts> = {}): WriteFacts => ({
    system: "linux",
    attributes: () => [],
    groups: () => [gid()],
    ...o,
  });

  it("saves a file with nothing to lose, in a group of the user's", () => {
    expect(cannotWrite(file, facts())).toBeUndefined();
  });

  it("is read only with an access list or other attributes", () => {
    expect(cannotWrite(file, facts({ attributes: () => ["system.posix_acl_access"] }))).toMatch(
      /access list or attributes/,
    );
  });

  it("is read only, and asks again, when the attributes could not be read", () => {
    let asked = 0;
    const attributes = () => {
      asked++;
      return null;
    };
    expect(cannotWrite(file, facts({ attributes }))).toMatch(/could not read/);
    expect(cannotWrite(file, facts({ attributes }))).toMatch(/could not read/);
    expect(asked).toBe(2);
  });

  it("is read only in a group the user is not in", () => {
    expect(cannotWrite(file, facts({ groups: () => [gid() + 1] }))).toMatch(/group is one you/);
  });

  it("asks nothing of the kind on a Mac", () => {
    expect(
      cannotWrite(file, facts({ system: "darwin", attributes: () => null, groups: () => [] })),
    ).toBeUndefined();
  });

  it("reads getfattr's names", () => {
    expect(parseGetfattr("# file: /x/a.md\nsecurity.selinux\nuser.tag\n\n")).toEqual([
      "security.selinux",
      "user.tag",
    ]);
    expect(parseGetfattr("")).toEqual([]);
  });

  it.runIf(process.platform === "linux")(
    "a save in a folder with a default access list is refused, the file left as it was (Codex 4)",
    () => {
      try {
        // A named entry, so the list is more than the permission bits and is kept as an attribute.
        const entry = `u:${process.getuid?.()}:rw-`;
        execFileSync("setfacl", ["-d", "-m", entry, d], { stdio: "ignore" });
      } catch {
        return; // No setfacl, or a file system without access lists.
      }
      const earlier = new EarlierSaves(join(d, "earlier"));
      const r = readOpened(file);
      expect(r.readOnly).toBeUndefined();
      // The copy inherited the folder's list, which the file has not: saving would change it.
      expect(() => saveOpened(file, Buffer.from("# B\n"), r.hash, { earlier })).toThrow(
        /change who may read this file/,
      );
      expect(readFileSync(file, "utf8")).toBe("# A\n");
    },
  );

  it.runIf(process.platform === "linux")(
    "gives the saved file its group back, one of the user's own",
    () => {
      const other = (process.getgroups?.() ?? []).find((g) => g !== process.getgid?.());
      if (other === undefined) return;
      chownSync(file, -1, other);
      const earlier = new EarlierSaves(join(d, "earlier"));
      const r = readOpened(file);
      saveOpened(file, Buffer.from("# B\n"), r.hash, { earlier });
      expect(statSync(file).gid).toBe(other);
    },
  );
});
