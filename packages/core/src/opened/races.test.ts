// Codex's second review of Any Markdown file, part B: a folder on the way swapped for a link, and
// swapped back, in the moments between Pompom's look and its open, never leads outside; and a file
// put in place of a new file's temporary name in the moment before the link is not left at the new
// name. The moments are reached through node:fs: each hook runs inside the very call named.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const hook = vi.hoisted(() => ({
  open: undefined as ((p: unknown) => void) | undefined,
  lstat: undefined as ((p: unknown) => void) | undefined,
  link: undefined as ((from: unknown, to: unknown) => void) | undefined,
  rm: undefined as ((p: unknown) => void) | undefined,
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const openSync = ((p: Parameters<typeof fs.openSync>[0], ...rest: unknown[]) => {
    hook.open?.(p);
    return (fs.openSync as (...a: unknown[]) => number)(p, ...rest);
  }) as typeof fs.openSync;
  const lstatSync = ((p: Parameters<typeof fs.lstatSync>[0], ...rest: unknown[]) => {
    const got = (fs.lstatSync as (...a: unknown[]) => unknown)(p, ...rest);
    hook.lstat?.(p);
    return got;
  }) as typeof fs.lstatSync;
  const linkSync = ((from: string, to: string) => {
    hook.link?.(from, to);
    return fs.linkSync(from, to);
  }) as typeof fs.linkSync;
  const rmSync = ((p: Parameters<typeof fs.rmSync>[0], ...rest: unknown[]) => {
    hook.rm?.(p);
    return (fs.rmSync as (...a: unknown[]) => void)(p, ...rest);
  }) as typeof fs.rmSync;
  const over = { openSync, lstatSync, linkSync, rmSync };
  return { ...fs, ...over, default: { ...fs, ...over } };
});

const { makeGrant } = await import("./grants.ts");
const { openOpenedFile } = await import("./serve.ts");
const { EarlierSaves } = await import("./earlier.ts");
const { createOpened, readOpened, saveOpened } = await import("./writer.ts");

const VAULT = "0123456789abcdef";
let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-races-")));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
});
afterEach(() => {
  hook.open = hook.lstat = hook.link = hook.rm = undefined;
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

describe("swapped and swapped back (Codex review 2, part B)", () => {
  it("a picture's folder swapped for a link and back around the open serves nothing outside (6)", () => {
    const docs = join(dir, "project", "docs");
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, "shot.png"), "png bytes");
    mkdirSync(join(dir, "outside"));
    writeFileSync(join(dir, "outside", "shot.png"), "outside bytes");
    const own = {
      home: realpathSync.native(userInfo().homedir),
      vault: join(dir, "vault"),
      cache: join(dir, "cache"),
      machine: join(dir, "machine"),
      backups: join(dir, "Pompom Backups"),
      drop: join(dir, "drop"),
    };
    const g = makeGrant(VAULT, { kind: "folder", path: join(dir, "project"), by: "cli" }).grant;
    const target = join(docs, "shot.png");
    let swapped = false;
    let back = false;
    // Swapped as the file is opened by its full path; back once that path has been looked at.
    hook.open = (p) => {
      if (p !== target || swapped) return;
      swapped = true;
      renameSync(docs, `${docs}-real`);
      symlinkSync(join(dir, "outside"), docs);
    };
    hook.lstat = (p) => {
      if (p !== target || !swapped || back) return;
      back = true;
      unlinkSync(docs);
      renameSync(`${docs}-real`, docs);
    };
    const got = openOpenedFile(VAULT, own, g.id, "docs/shot.png");
    if (got.ok) expect(readFileSync(got.fd, "utf8")).toBe("png bytes");
  });

  it("an Earlier saves folder swapped for a link at the open is not read (7)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "a.md");
    writeFileSync(p, "first\n");
    const earlier = new EarlierSaves(join(dir, "cache"));
    saveOpened(p, Buffer.from("second\n"), readOpened(p).hash, { earlier });
    const [kept] = earlier.list(p);
    if (!kept) throw new Error("no version kept");
    const key = readdirSync(earlier.root).find((k) => /^[0-9a-f]{24}$/.test(k)) ?? "";
    const keyDir = join(earlier.root, key);
    mkdirSync(join(dir, "outside"));
    const planted = "0000000000001-deadbeef";
    writeFileSync(
      join(dir, "outside", "index.json"),
      JSON.stringify({
        v: 1,
        path: p,
        saves: [{ at: Date.now(), hash: "x", size: 1, id: planted }],
      }),
    );
    let swapped = false;
    hook.open = (q) => {
      if (q !== join(keyDir, "index.json") || swapped) return;
      swapped = true;
      renameSync(keyDir, join(dir, "moved"));
      symlinkSync(join(dir, "outside"), keyDir);
    };
    expect(earlier.list(p).map((s) => s.id)).not.toContain(planted);
  });

  it("a file put at a new file's temporary name just before the link is not left at the name (8)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "New.md");
    hook.link = (from) => {
      hook.link = undefined;
      rmSync(String(from));
      writeFileSync(String(from), "theirs\n");
    };
    expect(() => createOpened(p, Buffer.from("mine\n"))).toThrow();
    const names = readdirSync(join(dir, "files"));
    expect(names.includes("New.md")).toBe(false);
    // Another program's file is left where it put it.
    const left = names.find((n) => n.endsWith(".tmp"));
    expect(left && readFileSync(join(dir, "files", left), "utf8")).toBe("theirs\n");
  });

  it("an Earlier saves folder swapped for a link as a version is written writes nothing outside (review 3)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "a.md");
    writeFileSync(p, "first\n");
    const earlier = new EarlierSaves(join(dir, "cache"));
    saveOpened(p, Buffer.from("second\n"), readOpened(p).hash, { earlier });
    const key = readdirSync(earlier.root).find((k) => /^[0-9a-f]{24}$/.test(k)) ?? "";
    const keyDir = join(earlier.root, key);
    mkdirSync(join(dir, "outside"));
    let swapped = false;
    hook.open = (q) => {
      if (typeof q !== "string" || !q.startsWith(`${keyDir}/`) || !q.endsWith(".tmp") || swapped)
        return;
      swapped = true;
      renameSync(keyDir, join(dir, "moved"));
      symlinkSync(join(dir, "outside"), keyDir);
    };
    try {
      saveOpened(p, Buffer.from("third\n"), readOpened(p).hash, { earlier });
    } catch {
      // Refused is as good: what matters is that nothing went outside.
    }
    expect(readdirSync(join(dir, "outside"))).toEqual([]);
  });

  it("a file put at a new file's name after Pompom looked is never removed in taking the name back (review 3)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "New.md");
    let tmp = "";
    hook.link = (from) => {
      hook.link = undefined;
      tmp = String(from);
      rmSync(tmp);
      writeFileSync(tmp, "theirs\n");
    };
    // Taking the name back looks at the temporary name: a third program writes the name then.
    hook.lstat = (q) => {
      if (tmp === "" || q !== tmp) return;
      hook.lstat = undefined;
      writeFileSync(p, "third\n");
    };
    expect(() => createOpened(p, Buffer.from("mine\n"))).toThrow();
    expect(readFileSync(p, "utf8")).toBe("third\n");
  });

  it("when the temporary name is gone too, the name is given back, nothing removed (review 3)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "New.md");
    let tmp = "";
    hook.link = (from) => {
      hook.link = undefined;
      tmp = String(from);
      rmSync(tmp);
      writeFileSync(tmp, "theirs\n");
    };
    hook.lstat = (q) => {
      if (q !== "New.md") return;
      hook.lstat = undefined;
      rmSync(tmp);
    };
    expect(() => createOpened(p, Buffer.from("mine\n"))).toThrow();
    // Not shown to be the file the link gave the name, so not Pompom's to remove.
    expect(readFileSync(p, "utf8")).toBe("theirs\n");
    expect(readdirSync(join(dir, "files")).filter((n) => n.includes("pompom-held"))).toEqual([]);
  });

  it("the store swapped for a link as an emptied folder is removed removes nothing outside (review 4)", () => {
    mkdirSync(join(dir, "files"));
    const p = join(dir, "files", "a.md");
    writeFileSync(p, "first\n");
    const start = Date.now();
    const cache = join(dir, "cache");
    const earlier = new EarlierSaves(cache, () => start);
    saveOpened(p, Buffer.from("second\n"), readOpened(p).hash, { earlier });
    const key = readdirSync(earlier.root).find((k) => /^[0-9a-f]{24}$/.test(k)) ?? "";
    mkdirSync(join(dir, "outside", key), { recursive: true });
    writeFileSync(join(dir, "outside", key, "keep.txt"), "not Pompom's\n");
    let swapped = false;
    hook.rm = (q) => {
      if (q !== join(earlier.root, key) || swapped) return;
      swapped = true;
      renameSync(earlier.root, join(dir, "store-moved"));
      symlinkSync(join(dir, "outside"), earlier.root);
    };
    // Eight days on, every version is past keeping and the file's folder is emptied.
    new EarlierSaves(cache, () => start + 8 * 24 * 3600 * 1000).prune();
    expect(readFileSync(join(dir, "outside", key, "keep.txt"), "utf8")).toBe("not Pompom's\n");
  });
});
