import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { platform } from "../platform/platform.ts";
import { windowsCommandLine } from "../platform/windows-programs.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { Git, systemGit } from "./git.ts";
import { byLength, COMMAND_LINE_ROOM, SESSION_IDLE_MS, VaultHistory } from "./history.ts";

let dir: string;
let root: string;
let cache: string;
let writer: VaultWriter;
let history: VaultHistory;
let clock: number;
const hash = (s: string) => sha256(Buffer.from(s));

/** Plain git, as a person would run it: for looking, and for planting trouble. */
function plain(args: string[], o: { input?: string } = {}): string {
  const r = spawnSync("git", args, {
    cwd: root,
    input: o.input,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Me",
      GIT_AUTHOR_EMAIL: "me@example.invalid",
      GIT_COMMITTER_NAME: "Me",
      GIT_COMMITTER_EMAIL: "me@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Files in a commit, by path. */
const files = (rev = "main") =>
  plain(["ls-tree", "-r", "--name-only", "-z", rev]).split("\0").filter(Boolean);
const subjects = () => plain(["log", "--format=%an|%s", "main"]).split("\n");

function put(path: string, text: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function open(o: { isPrivate?: (p: string) => boolean } = {}) {
  history = new VaultHistory(root, cache, writer.records, { now: () => clock, ...o });
  return history.open();
}

beforeEach(async () => {
  clock = Date.UTC(2026, 9, 6, 9);
  dir = mkdtempSync(join(tmpdir(), "pompom-history-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(root);
  put("pompom.yaml", "pompom: 1\n");
  put("World models.md", "# World models\n\nA learned simulator.\n");
  put("Projects/Gripper.md", "# Gripper\n\nPrice to find.\n");
  writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  expect((await open()).state).toBe("ready");
  await history.catchUp();
});

afterEach(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the first checkpoint", () => {
  it("holds the whole vault, made by Pompom, and leaves hidden files out", async () => {
    expect(subjects()).toEqual(["Pompom|Started history"]);
    expect(files().sort()).toEqual(["Projects/Gripper.md", "World models.md", "pompom.yaml"]);
    // Pompom stages in an index of its own in the cache; the user's index starts at the same
    // place, so their `git status` is clean.
    expect(existsSync(join(cache, "git", "index"))).toBe(true);
    expect(plain(["status", "--porcelain"])).toBe("");
  });

  // It lists every path in the vault, private notes' names included (security review, area 5).
  it.skipIf(process.platform === "win32")(
    "keeps that index owner-only, whatever the umask git runs under",
    async () => {
      const index = join(cache, "git", "index");
      chmodSync(index, 0o644);
      const old = process.umask(0o022);
      try {
        put("World models.md", "# World models\n\nA learned simulator, again.\n");
        clock += SESSION_IDLE_MS * 2;
        await history.catchUp();
      } finally {
        process.umask(old);
      }
      expect(subjects().length).toBeGreaterThan(1);
      expect(statSync(index).mode & 0o777).toBe(0o600);
    },
  );
});

describe("editing sessions", () => {
  it("commits a session once it has been idle five minutes, named for who made it", async () => {
    writer.write({
      path: "World models.md",
      content: "# World models\n\nA learned simulator of the world.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    await history.flushDue({ idleMs: SESSION_IDLE_MS });
    expect(subjects()).toHaveLength(1); // not idle yet
    clock += SESSION_IDLE_MS;
    await history.flushDue({ idleMs: SESSION_IDLE_MS });
    expect(subjects()[0]).toBe("You|Edited World models");
    expect(plain(["status", "--porcelain"])).toBe(""); // the user's view follows
    expect(writer.records.due()).toEqual([]);
    expect(writer.records.versions("World models.md").every((v) => v.checkpointed)).toBe(true);
  });

  it("keeps a crash's due checkpoint and makes it at the next start, under its author", async () => {
    writer.write({
      path: "Projects/Gripper.md",
      content: "# Gripper\n\nAbout 40 pounds.\n",
      expected: hash("# Gripper\n\nPrice to find.\n"),
      author: "you",
      reason: "Edited",
    });
    // A new process: the history object is gone, the records are not.
    await open();
    await history.catchUp();
    expect(subjects()[0]).toBe("You|Edited Gripper");
    expect(subjects()).toHaveLength(2);
  });

  it("describes several files plainly", async () => {
    for (const [path, text] of [
      ["A.md", "a"],
      ["B.md", "b"],
      ["C.md", "c"],
      ["D.md", "d"],
    ] as const)
      writer.write({ path, content: text, expected: null, author: "you", reason: "New" });
    writer.remove({
      path: "World models.md",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Gone",
    });
    await history.flushDue();
    expect(subjects()[0]).toBe("You|Added A, B and 2 more; deleted World models");
  });
});

describe("changes across several files", () => {
  it("are one checkpoint each, described by the change", async () => {
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed Gripper to Hand",
      ops: [
        {
          op: "move",
          from: "Projects/Gripper.md",
          to: "Projects/Hand.md",
          expected: hash("# Gripper\n\nPrice to find.\n"),
        },
      ],
    });
    await history.flushChanges();
    expect(subjects()[0]).toBe("You|Renamed Gripper to Hand");
    expect(files()).toContain("Projects/Hand.md");
    expect(files()).not.toContain("Projects/Gripper.md");
    await history.flushDue();
    expect(subjects()).toHaveLength(2); // nothing left due
  });
});

describe("other apps", () => {
  it("commits another app's edit, and leaves Pompom's own writes to their session", async () => {
    writer.write({
      path: "World models.md",
      content: "Mine.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    await history.outside(["World models.md"]);
    expect(subjects()).toHaveLength(1);
    put("Projects/Gripper.md", "Changed in another editor.\n");
    await history.outside(["Projects/Gripper.md"]);
    expect(subjects()[0]).toBe("Another app|Edited Gripper");
  });

  it("finds new, changed and removed files at start, and nothing hidden", async () => {
    put("Inbox/Clip.md", "clipped\n");
    put("World models.md", "rewritten elsewhere\n");
    rmSync(join(root, "Projects/Gripper.md"));
    put(".obsidian/app.json", "{}");
    put(".trash/x/files/Old.md", "old");
    await open();
    await history.catchUp();
    expect(subjects()[0]).toBe("Another app|Edited World models; added Clip; deleted Gripper");
    expect(files().sort()).toEqual(["Inbox/Clip.md", "World models.md", "pompom.yaml"]);
  });

  it("keeps Pompom's own save, then another app's edit made on top of it before its session ended", async () => {
    writer.write({
      path: "World models.md",
      content: "Mine.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "Theirs.\n");
    await history.outside(["World models.md"]);
    expect(subjects().slice(0, 2)).toEqual([
      "Another app|Edited World models",
      "You|Edited World models",
    ]);
    expect(plain(["show", "main~1:World models.md"])).toBe("Mine.");
    expect(plain(["show", "main:World models.md"])).toBe("Theirs.");
  });

  it("keeps Pompom's own save when the session ends after another app overwrote it", async () => {
    writer.write({
      path: "World models.md",
      content: "Mine, unsaved to history.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "Overwritten.\n");
    await history.flushDue();
    expect(subjects().slice(0, 2)).toEqual([
      "Another app|Edited World models",
      "You|Edited World models",
    ]);
    expect(plain(["show", "main~1:World models.md"])).toBe("Mine, unsaved to history.");
    // The kept copy is let go once history holds it.
    expect(writer.records.due()).toEqual([]);
  });
});

describe("private notes", () => {
  it("are never named in a description", async () => {
    put("Private/Diary.md", "dear diary\n");
    put("Open.md", "open\n");
    await history.outside(["Private/Diary.md"]);
    expect(subjects()[0]).toBe("Another app|A private note changed");
    put("Private/Diary.md", "more\n");
    await history.outside(["Private/Diary.md", "Open.md"]);
    expect(subjects()[0]).toBe("Another app|Private notes changed");
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed Diary to Journal",
      ops: [
        {
          op: "move",
          from: "Private/Diary.md",
          to: "Private/Journal.md",
          expected: hash("more\n"),
        },
      ],
    });
    await history.flushChanges();
    expect(subjects()[0]).toBe("You|Private notes changed");
  });
});

describe("the branch", () => {
  it("builds on commits a person adds, and keeps their staging apart", async () => {
    put("Mine.md", "made by hand\n");
    plain(["add", "Mine.md"]);
    plain(["commit", "-q", "-m", "My own commit"]);
    put("Staged.md", "staged, not committed\n");
    plain(["add", "Staged.md"]);
    writer.write({
      path: "Projects/Gripper.md",
      content: "x\n",
      expected: hash("# Gripper\n\nPrice to find.\n"),
      author: "you",
      reason: "Edited",
    });
    await history.flushDue();
    expect(subjects().slice(0, 2)).toEqual(["You|Edited Gripper", "Me|My own commit"]);
    expect(files()).toContain("Mine.md");
    expect(files()).not.toContain("Staged.md");
    // The user's own staging is untouched.
    expect(plain(["diff", "--cached", "--name-only"])).toBe("Staged.md");
  });

  it("stops while another branch is checked out, and carries on once main is back", async () => {
    plain(["switch", "-q", "-c", "elsewhere"]);
    writer.write({
      path: "World models.md",
      content: "y\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    await history.flushDue();
    expect(history.state.state).toBe("stopped");
    expect(writer.records.due()).toHaveLength(1); // kept, not lost
    plain(["switch", "-q", "main"]);
    await history.flushDue();
    expect(history.state.state).toBe("ready");
    expect(subjects()[0]).toBe("You|Edited World models");
  });

  it("stops when history was rewritten outside Pompom", async () => {
    put("A.md", "a\n");
    await history.outside(["A.md"]);
    plain(["update-ref", "refs/heads/main", "main~1"]);
    plain(["commit-tree", "-m", "rewritten", "main^{tree}"]);
    const other = plain(["commit-tree", "-m", "rewritten", "main^{tree}"]);
    plain(["update-ref", "refs/heads/main", other]);
    put("B.md", "b\n");
    await history.outside(["B.md"]);
    expect(history.state.state).toBe("stopped");
    expect(subjects()).toEqual(["Me|rewritten"]);
  });
});

describe("safety", () => {
  it("runs nothing a repository plants: hooks, filters, monitors, outside diffs", async () => {
    const marker = join(dir, "ran");
    const script = (name: string) => {
      const p = join(dir, `${name}.sh`);
      writeFileSync(p, `#!/bin/sh\necho ${name} >> "${marker}"\ncat\n`, { mode: 0o755 });
      return p;
    };
    const hooks = join(root, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const h of ["pre-commit", "post-commit", "post-index-change", "reference-transaction"])
      writeFileSync(join(hooks, h), `#!/bin/sh\necho ${h} >> "${marker}"\n`, { mode: 0o755 });
    plain(["config", "core.fsmonitor", script("fsmonitor")]);
    plain(["config", "filter.evil.clean", script("clean")]);
    plain(["config", "filter.evil.smudge", script("smudge")]);
    plain(["config", "filter.evil.required", "true"]);
    plain(["config", "diff.external", script("external")]);
    put(".gitattributes", "* filter=evil diff=evil\n");
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(join(root, ".git", "info", "attributes"), "* filter=evil\n");
    put("Planted.md", "content\n");
    put("World models.md", "edited\n");
    await open();
    await history.catchUp();
    expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
    // The file is stored byte for byte, not through the filter.
    expect(plain(["cat-file", "blob", "main:Planted.md"])).toBe("content");
    expect([...history.notices].join(" ")).toContain("filter.evil");
  });

  it("runs no program a repository names as a remote, for an object it lacks (18 December 2026)", async () => {
    const marker = join(dir, "ran-remote").replaceAll("\\", "/");
    const script = join(dir, "remote.sh").replaceAll("\\", "/");
    writeFileSync(script, `#!/bin/sh\necho remote >> "${marker}"\n`, { mode: 0o755 });
    plain(["config", "core.repositoryformatversion", "1"]);
    plain(["config", "extensions.partialClone", "origin"]);
    plain(["config", "remote.origin.promisor", "true"]);
    // ext:: ends a word at a space, unless it is marked.
    const word = script.replaceAll("%", "%%").replaceAll(" ", "% ");
    plain(["config", "remote.origin.url", `ext::sh ${word}`]);
    plain(["config", "protocol.ext.allow", "always"]);
    // The branch names a commit that is not there, as in a folder someone prepared.
    writeFileSync(join(root, ".git", "refs", "heads", "main"), `${"1".repeat(40)}\n`);
    // The trap works: git run plainly falls into it.
    expect(() => plain(["log", "-1", "main"])).toThrow();
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    // With Pompom's own git too, run plainly, and then as Pompom runs it, for the same object.
    const missing = ["cat-file", "-p", "1".repeat(40)];
    spawnSync(systemGit(), missing, { cwd: root });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    const git = new Git(root, join(dir, "guarded"));
    // Git itself ran, and answered that the object is not there; and so does the batch reader.
    await expect(git.text(missing)).rejects.toMatchObject({
      code: 128,
      message: expect.stringContaining("1".repeat(40)),
    });
    const reader = await git.objectReader();
    await expect(reader.get("1".repeat(40))).resolves.toBeNull();
    await reader.close();
    await git.close();
    expect(existsSync(marker)).toBe(false);
    await open().catch(() => undefined);
    await history.catchUp().catch(() => undefined);
    expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
  });

  it("gives git both guards against a remote, since an older git knows only the first", async () => {
    const git = new Git(root, join(dir, "guards"));
    const env = await git.text(["-c", "alias.guards=!env", "guards"]);
    // What a repository sets, as Pompom's git reads it: the last value of each wins.
    // Many harmless hooks, and a name that truly holds U+FFFD, stop nothing.
    const names = ["evil", "a=b", "", "x.y", "odd\uFFFD"];
    for (const name of names) plain(["config", `hook.${name}.command`, "true"]);
    const config = join(root, ".git", "config");
    const many = Array.from({ length: 300 }, (_, i) => `[hook "off-${i}"]\n\tenabled = false\n`);
    writeFileSync(config, `${readFileSync(config, "utf8")}${many.join("")}`);
    plain(["config", "fetch.bundleURI", "https://example.invalid/bundle"]);
    plain(["config", "core.unsetEnvVars", "GIT_ALLOW_PROTOCOL,GIT_NO_LAZY_FETCH,GIT_CONFIG_COUNT"]);
    const again = new Git(root, join(dir, "guards"));
    const last = new Map(
      (await again.text(["config", "--list", "-z"])).split("\0").map((row) => {
        const cut = row.indexOf("\n");
        return [row.slice(0, cut), row.slice(cut + 1)] as const;
      }),
    );
    await again.close();
    for (const name of names) expect(last.get(`hook.${name}.enabled`), name).toBe("false");
    expect(last.get("fetch.bundleuri")).toBe("");
    expect(last.get("core.unsetenvvars")).toBe("");
    await git.close();
    expect(env).toMatch(/^GIT_ALLOW_PROTOCOL=none-[0-9a-f-]{36}$/m);
    expect(env).toMatch(/^GIT_NO_LAZY_FETCH=1$/m);
  });

  // Git from about 2.54 runs these; an older one (Apple's) passes without the fix. So the git first
  // on the PATH is tried too, which on a computer with a newer one shows it.
  it.each(["its own git", "the git on the PATH"])(
    "runs no hook a repository's config defines, whatever its name: %s (18 December 2026)",
    async (which) => {
      const marker = join(dir, "ran-hook").replaceAll("\\", "/");
      const names = ["evil", "a=b", "", "x.y"];
      for (const [i, name] of names.entries()) {
        plain(["config", `hook.${name}.command`, `echo ${i} >> '${marker}'`]);
        for (const event of ["reference-transaction", "post-index-change"])
          plain(["config", "--add", `hook.${name}.event`, event]);
      }
      rmSync(marker, { force: true });
      const found = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim();
      const program = join(found, process.platform === "win32" ? "git.exe" : "git");
      history = new VaultHistory(root, cache, writer.records, {
        now: () => clock,
        ...(which === "its own git" ? {} : { program }),
      });
      await history.open();
      put("Planted.md", "content\n");
      await history.catchUp();
      expect(files()).toContain("Planted.md");
      expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
      expect([...history.notices].join(" ")).toContain("hook.evil");
    },
  );

  it.each([
    ["a name that is not UTF-8", Buffer.from([0xff])],
    ["more names than fit", null],
  ])("stops, saying why, at hooks or filters it cannot switch off: %s", async (_, name) => {
    const marker = join(dir, "ran-unsafe").replaceAll("\\", "/");
    const config = join(root, ".git", "config");
    const planted = (n: Buffer | string) =>
      Buffer.concat([
        Buffer.from('[hook "'),
        Buffer.from(n),
        Buffer.from(
          `"]\n\tcommand = echo ran >> '${marker}'\n\tevent = post-index-change\n\tevent = reference-transaction\n`,
        ),
      ]);
    writeFileSync(
      config,
      Buffer.concat([
        readFileSync(config),
        ...(name ? [planted(name)] : Array.from({ length: 5000 }, (_, i) => planted(`many-${i}`))),
      ]),
    );
    await open();
    put("Planted.md", "content\n");
    await history.catchUp();
    expect(existsSync(marker)).toBe(false);
    expect(history.state).toMatchObject({
      state: "stopped",
      reason: expect.stringContaining("cannot switch off"),
    });
  });

  it("follows no link, keeps no other repository, and leaves very large files to recent undo", async () => {
    mkdirSync(join(dir, "outside"));
    writeFileSync(join(dir, "outside", "Secret.md"), "secret\n");
    symlinkSync(join(dir, "outside"), join(root, "Linked"));
    symlinkSync(join(dir, "outside", "Secret.md"), join(root, "Link.md"));
    mkdirSync(join(root, "Code", ".git"), { recursive: true });
    put("Code/main.md", "x\n");
    put("Big.mov", "");
    truncateSync(join(root, "Big.mov"), 21 * 1024 * 1024);
    await history.outside("all");
    await history.outside(["Linked/Secret.md", "Link.md", "Code/main.md", "Big.mov"]);
    expect(files().sort()).toEqual(["Projects/Gripper.md", "World models.md", "pompom.yaml"]);
    const notices = [...history.notices].join(" ");
    expect(notices).toContain("Big.mov is larger than 20 MB");
    expect(notices).toContain("Code is a git repository of its own");
  });

  it("keeps Chinese, odd and differently cased names exactly", async () => {
    put("笔记/世界模型.md", "中文\n");
    // Windows refuses a quote or a tab in a name: there, the oddest a name may be.
    const odd = process.platform === "win32" ? "Odd ' # % & name.md" : 'Quote " and tab\t.md';
    put(odd, "odd\n");
    await history.outside("all");
    expect(files()).toEqual(expect.arrayContaining(["笔记/世界模型.md", odd]));
    // A change of case alone: the old spelling goes, the new one comes in, on any disk.
    renameSync(join(root, "World models.md"), join(root, "world models.md"));
    await history.outside(["World models.md", "world models.md"]);
    expect(files()).toContain("world models.md");
    expect(files()).not.toContain("World models.md");
    expect(readdirSync(root)).toContain("world models.md");
  });
});

describe("reading history", () => {
  it("lists a note's checkpoints and reads a file as it was", async () => {
    put("World models.md", "second\n");
    await history.outside(["World models.md"]);
    const log = await history.log("World models.md");
    expect(log.map((c) => c.message)).toEqual(["Edited World models", "Started history"]);
    expect(log[0]?.author).toBe("Another app");
    const first = log[1]?.commit as string;
    expect((await history.show(first, "World models.md"))?.toString()).toBe(
      "# World models\n\nA learned simulator.\n",
    );
    expect(await history.show(first, "Nothing.md")).toBeNull();
  });
});

describe("without git", () => {
  it("turns history off and says why, while writing carries on", async () => {
    history = new VaultHistory(root, cache, writer.records, { program: join(dir, "no-git") });
    const state = await history.open();
    expect(state.state).toBe("off");
    await history.flushDue(); // does nothing, throws nothing
  });
});

describe("findings from review", () => {
  it("stores bytes exactly, whatever the repository's attributes ask for", async () => {
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(
      join(root, ".git", "info", "attributes"),
      "* text eol=lf ident working-tree-encoding=UTF-16\n",
    );
    put("Windows.md", "line one\r\n$Id: kept as written $\r\n");
    await history.outside(["Windows.md"]);
    const stored = spawnSync("git", ["cat-file", "blob", "main:Windows.md"], { cwd: root });
    expect(stored.stdout.toString()).toBe("line one\r\n$Id: kept as written $\r\n");
  });

  it("never names a note with a private tag, before or after the tag", async () => {
    history = new VaultHistory(root, cache, writer.records, {
      now: () => clock,
      privateTags: () => ["health"],
    });
    await history.open();
    put("Diagnosis.md", "---\ntags: [health]\n---\nresults\n");
    await history.outside(["Diagnosis.md"]);
    expect(subjects()[0]).toBe("Another app|A private note changed");
    put("Diagnosis.md", "no longer tagged\n");
    await history.outside(["Diagnosis.md"]);
    expect(subjects()[0]).toBe("Another app|A private note changed");
    rmSync(join(root, "Diagnosis.md"));
    await history.outside(["Diagnosis.md"]);
    expect(subjects()[0]).toBe("Another app|Deleted Diagnosis"); // its last text named no tag
  });

  it("leaves a busy person's index alone, and catches it up at the next checkpoint", async () => {
    writeFileSync(join(root, ".git", "index.lock"), "");
    put("A.md", "a\n");
    await history.outside(["A.md"]);
    expect(plain(["ls-files"]).split("\n")).not.toContain("A.md");
    rmSync(join(root, ".git", "index.lock"));
    clock += 61_000; // the user's index follows at most once a minute
    put("B.md", "b\n");
    await history.outside(["B.md"]);
    expect(plain(["ls-files"]).split("\n")).toEqual(expect.arrayContaining(["A.md", "B.md"]));
    expect(plain(["status", "--porcelain"])).toBe("");
  });

  it("drops the old spelling when only the new one is reported", async () => {
    renameSync(join(root, "World models.md"), join(root, "world models.md"));
    await history.outside(["world models.md"]);
    expect(files()).toContain("world models.md");
    expect(files()).not.toContain("World models.md");
  });

  it("names another app when it changed a note while Pompom was stopped", async () => {
    writer.write({
      path: "World models.md",
      content: "Mine.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "Changed while Pompom was not running.\n");
    await open();
    await history.catchUp();
    expect(subjects()[0]).toBe("Another app|Edited World models");
  });

  it("stores many files at once as one checked pack, and the repository stays sound", async () => {
    for (let i = 0; i < 80; i++) put(`Bulk/Note ${i}.md`, `note ${i}\n`);
    await history.outside("all");
    expect(files().filter((f) => f.startsWith("Bulk/"))).toHaveLength(80);
    expect(
      readdirSync(join(root, ".git", "objects", "pack")).some((f) => f.endsWith(".pack")),
    ).toBe(true);
    expect(spawnSync("git", ["fsck", "--strict"], { cwd: root }).status).toBe(0);
  });
});

describe("findings from the second review", () => {
  it("never takes an unreadable folder for a deleted one", async () => {
    chmodSync(join(root, "Projects"), 0o000);
    try {
      await history.outside(["Projects/Gripper.md"]);
      await history.outside("all");
    } finally {
      chmodSync(join(root, "Projects"), 0o755);
    }
    expect(files()).toContain("Projects/Gripper.md");
  });

  // chmod cannot set an executable bit on Windows; the second test plays Windows itself.
  it.skipIf(process.platform === "win32")(
    "notices a file made executable, even after a restart",
    async () => {
      chmodSync(join(root, "World models.md"), 0o755);
      await open();
      await history.catchUp();
      expect(plain(["ls-tree", "main", "World models.md"])).toMatch(/^100755 /);
    },
  );

  // chmod cannot set an executable bit on Windows; the second test plays Windows itself.
  it.skipIf(process.platform === "win32")(
    "keeps a file's executable mode where the system has no such bit (Windows)",
    async () => {
      chmodSync(join(root, "World models.md"), 0o755);
      await open();
      await history.catchUp();
      const p = platform() as { executableBits: boolean };
      p.executableBits = false;
      try {
        // As on Windows: the bit is not there to read, and the file is edited.
        chmodSync(join(root, "World models.md"), 0o644);
        put("World models.md", "edited on Windows\n");
        put("New.md", "new\n");
        await history.outside("all");
        expect(plain(["ls-tree", "main", "World models.md"])).toMatch(/^100755 /);
        expect(plain(["ls-tree", "main", "New.md"])).toMatch(/^100644 /);
        expect(plain(["cat-file", "blob", "main:World models.md"])).toBe("edited on Windows");
      } finally {
        p.executableBits = true;
      }
    },
  );

  it("asks for the modes in groups whose command line fits Windows' limit, however long the paths", () => {
    // Notion's names: a 32-hex id at every level, about 180 characters each.
    const level = (i: number) => `Page ${i} ${"0123456789abcdef".repeat(2)}`;
    const paths = Array.from({ length: 200 }, (_, i) =>
      [level(i), level(i + 1), level(i + 2), level(i + 3), `Note ${i}.md`].join("/"),
    );
    expect(paths[0]?.length).toBeGreaterThan(160);
    const groups = byLength(paths, COMMAND_LINE_ROOM);
    expect(groups.flat()).toEqual(paths);
    const fixed = ["C:\\Program Files\\Git\\cmd\\git.exe", "-c", "core.longpaths=true"];
    for (const g of groups)
      expect(
        windowsCommandLine([...fixed, "ls-tree", "-z", "0".repeat(40), "--", ...g]).length,
      ).toBeLessThan(32_767 - 4_000);
    // All at once, as before, would not have fitted.
    expect(windowsCommandLine(paths).length).toBeGreaterThan(32_767);
    expect(byLength(["x".repeat(30_000), "y"], COMMAND_LINE_ROOM)).toEqual([
      ["x".repeat(30_000)],
      ["y"],
    ]);
  });

  it("does not take the user's own commit for their staging", async () => {
    put("World models.md", "the person's version\n");
    plain(["commit", "-q", "-am", "Hand edit"]);
    writer.write({
      path: "World models.md",
      content: "Pompom's later edit\n",
      expected: hash("the person's version\n"),
      author: "you",
      reason: "Edited",
    });
    await history.flushDue();
    expect(subjects()[0]).toBe("You|Edited World models");
    expect(plain(["status", "--porcelain"])).toBe("");
  });

  it("clears a lock on the user's index that Pompom itself left in a crash", async () => {
    const lock = join(root, ".git", "index.lock");
    writeFileSync(lock, "");
    writer.records.setMeta("person-lock", String(statSync(lock).ino));
    await open();
    expect(existsSync(lock)).toBe(false);
    // One it did not make is never touched.
    writeFileSync(lock, "");
    await open();
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
  });

  it("says less when the private tags cannot be read", async () => {
    put("pompom.yaml", "private_tags: [unclosed\n");
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    put("Plain.md", "nothing private\n");
    await history.outside(["Plain.md"]);
    expect(subjects()[0]).toBe("Another app|A private note changed");
  });

  it("names another app for a file it changed after a rename finished", async () => {
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed Gripper to Hand",
      ops: [
        {
          op: "move",
          from: "Projects/Gripper.md",
          to: "Projects/Hand.md",
          expected: hash("# Gripper\n\nPrice to find.\n"),
        },
      ],
    });
    put("Projects/Hand.md", "rewritten by another app\n");
    await history.flushDue();
    // The rename goes in whole, Hand with Gripper's text; the other app's edit follows it.
    expect(subjects().slice(0, 2)).toEqual([
      "Another app|Edited Hand",
      "You|Renamed Gripper to Hand",
    ]);
    expect(plain(["show", "main~1:Projects/Hand.md"])).toBe("# Gripper\n\nPrice to find.");
  });

  it("leaves a save made while another app's change is being committed to its own session", async () => {
    writer.write({
      path: "World models.md",
      content: "A.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "Theirs.\n");
    // Pompom saves B in the middle: just as its own save A has been committed.
    let once = false;
    history = new VaultHistory(root, cache, writer.records, {
      now: () => clock,
      onCheckpoint: () => {
        if (once) return;
        once = true;
        writer.write({
          path: "World models.md",
          content: "B.\n",
          expected: hash("Theirs.\n"),
          author: "you",
          reason: "Edited",
        });
      },
    });
    await history.open();
    await history.outside(["World models.md"]);
    // B is not taken for the other app's, and stays due for its own session.
    expect(subjects()[0]).toBe("You|Edited World models");
    expect(writer.records.due().map((d) => d.path)).toEqual(["World models.md"]);
    await history.flushDue();
    expect(subjects()[0]).toBe("You|Edited World models");
    expect(plain(["show", "main:World models.md"])).toBe("B.");
  });

  it("keeps a save Pompom kept but that never landed out of history", async () => {
    // As after a crash between keeping the bytes and replacing the file: the file is unchanged.
    const before = "# World models\n\nA learned simulator.\n";
    writer.records.saveVersion("World models.md", Buffer.from(before), {
      author: "you",
      reason: "Edited",
      at: clock,
    });
    writer.records.setDuePending("World models.md", Buffer.from("Never landed.\n"), {
      author: "you",
      reason: "Edited",
    });
    await history.flushDue();
    expect(plain(["log", "-p", "main"])).not.toContain("Never landed.");
  });

  it("keeps a save that landed, though another app then put the file back as it was", async () => {
    writer.write({
      path: "World models.md",
      content: "B, saved.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "# World models\n\nA learned simulator.\n");
    await history.flushDue();
    expect(plain(["log", "-p", "main"])).toContain("B, saved.");
  });

  it("keeps a save a crash left pending, and another app then changed, in recent saves, not history", async () => {
    const before = "# World models\n\nA learned simulator.\n";
    writer.records.saveVersion("World models.md", Buffer.from(before), {
      author: "you",
      reason: "Edited",
      at: clock,
    });
    writer.records.setDuePending(
      "World models.md",
      Buffer.from("Landed, or not, then the crash.\n"),
      { author: "you", reason: "Edited" },
    );
    put("World models.md", "Another app's, after the restart.\n");
    // The restart, holding the vault as the server does, which settles what a crash left.
    writer.close();
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock, hold: true });
    await open();
    await history.flushDue();
    expect(plain(["log", "-p", "main"])).not.toContain("Landed, or not");
    expect(subjects()[0]).toBe("Another app|Edited World models");
    const kept = writer.records.versions("World models.md")[0];
    expect(kept?.reason).toMatch(/Interrupted by a crash/);
    expect(writer.records.blob(kept?.hash as string).toString()).toBe(
      "Landed, or not, then the crash.\n",
    );
  });

  it("keeps a save made before history began, though another app overwrote it before the first checkpoint", async () => {
    const root2 = join(dir, "fresh");
    mkdirSync(root2);
    writeFileSync(join(root2, "Note.md"), "A.\n");
    const w2 = new VaultWriter(new Vault(root2), join(dir, "cache2"), { now: () => clock });
    try {
      w2.write({
        path: "Note.md",
        content: "B, saved.\n",
        expected: hash("A.\n"),
        author: "you",
        reason: "Edited",
      });
      writeFileSync(join(root2, "Note.md"), "C, another app's.\n");
      const h2 = new VaultHistory(root2, join(dir, "cache2"), w2.records, { now: () => clock });
      await h2.open();
      await h2.catchUp();
      const log = spawnSync("git", ["log", "-p", "--format=%an|%s", "main"], {
        cwd: root2,
        encoding: "utf8",
      }).stdout;
      expect(log).toContain("B, saved.");
      expect(log.split("\n").filter((l) => l.includes("|"))[0]).toMatch(/^Another app\|/);
    } finally {
      w2.close();
    }
  });

  it("credits a save that landed just before a crash to whoever made it", async () => {
    // You saved earlier; then an agent's save lands and a crash comes before it is recorded.
    writer.write({
      path: "World models.md",
      content: "Yours.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    writer.records.saveVersion("World models.md", Buffer.from("Yours.\n"), {
      author: "librarian",
      reason: "Added a summary",
      at: clock,
    });
    writer.records.setDuePending("World models.md", Buffer.from("The librarian's.\n"), {
      author: "librarian",
      reason: "Added a summary",
    });
    put("World models.md", "The librarian's.\n");
    writer.close();
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock, hold: true });
    await open();
    await history.flushDue();
    expect(subjects()[0]).toBe("librarian|Edited World models");
  });

  it("never lets a later save that failed take away an earlier one that landed", async () => {
    writer.write({
      path: "World models.md",
      content: "B, landed.\n",
      expected: hash("# World models\n\nA learned simulator.\n"),
      author: "you",
      reason: "Edited",
    });
    put("World models.md", "C, another app's.\n");
    // Pompom tries again from what it last read, B, and is refused: the file changed.
    expect(() =>
      writer.write({
        path: "World models.md",
        content: "D, never written.\n",
        expected: hash("B, landed.\n"),
        author: "you",
        reason: "Edited",
      }),
    ).toThrow();
    await history.flushDue();
    expect(subjects().slice(0, 2)).toEqual([
      "Another app|Edited World models",
      "You|Edited World models",
    ]);
    expect(plain(["show", "main~1:World models.md"])).toBe("B, landed.");
    expect(plain(["log", "-p", "main"])).not.toContain("D, never written.");
  });
});

describe("forget, interrupted", () => {
  it("finishes clearing old states at the next start", async () => {
    const id = spawnSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "left behind by an interrupted forget\n",
      encoding: "utf8",
    }).stdout.trim();
    const tip = plain(["rev-parse", "main"]);
    writer.records.setMeta(
      "forget-pending",
      JSON.stringify({ refs: [], tip, person: {}, old: [] }),
    );
    await open();
    expect(spawnSync("git", ["cat-file", "-e", id], { cwd: root }).status).not.toBe(0);
    expect(writer.records.meta("forget-pending")).toBeUndefined();
  });
});

describe("forget, resumed at start", () => {
  it("finishes a forget whose branches moved, and lets go of one whose did not", async () => {
    const tip = plain(["rev-parse", "main"]);
    // As if the branches had moved to their new values just before a crash.
    writer.records.setMeta(
      "forget-pending",
      JSON.stringify({
        refs: [{ ref: "refs/heads/main", old: "0".repeat(40), new: tip }],
        tip,
        person: {},
        old: [],
      }),
    );
    writer.records.setMeta("git-head", "f".repeat(40)); // left behind by the crash
    expect((await open()).state).toBe("ready");
    expect(writer.records.meta("forget-pending")).toBeUndefined();
    expect(writer.records.meta("git-head")).toBe(tip);
    // One interrupted before the branches moved: nothing to finish, and the user is told.
    writer.records.setMeta(
      "forget-pending",
      JSON.stringify({
        refs: [{ ref: "refs/heads/main", old: tip, new: "e".repeat(40) }],
        tip: "e".repeat(40),
        person: {},
        old: [],
      }),
    );
    expect((await open()).state).toBe("ready");
    expect(writer.records.meta("forget-pending")).toBeUndefined();
    expect([...history.notices].join(" ")).toContain("interrupted before it changed history");
  });
});

describe("forget, resumed after more commits", () => {
  it("finishes a forget when commits were added on top of the rewritten branch", async () => {
    const rewritten = plain(["rev-parse", "main"]);
    put("Later.md", "made after the crash\n");
    plain(["add", "Later.md"]);
    plain(["commit", "-q", "-m", "after the crash"]);
    writer.records.setMeta(
      "forget-pending",
      JSON.stringify({
        refs: [{ ref: "refs/heads/main", old: "0".repeat(40), new: rewritten }],
        tip: rewritten,
        person: {},
        old: [],
      }),
    );
    expect((await open()).state).toBe("ready");
    expect(writer.records.meta("forget-pending")).toBeUndefined();
    expect(writer.records.meta("git-head")).toBe(plain(["rev-parse", "main"]));
  });
});
