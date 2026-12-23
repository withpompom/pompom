import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Privacy } from "../privacy/classify.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { SESSION_IDLE_MS, VaultHistory } from "./history.ts";
import {
  mergePrivacyRecords,
  type NowLookup,
  PRIVACY_REF,
  RecordsUnsettled,
} from "./privacy-records.ts";

let dir: string;
let root: string;
let cache: string;
let writer: VaultWriter;
let history: VaultHistory;
let clock: number;
/** How often history said it gave commits their records late. */
let recordedLate: number;

function plain(args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: root,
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

function put(path: string, text: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

async function save(path: string, text: string) {
  const at = join(root, path);
  const expected = existsSync(at) ? sha256(readFileSync(at)) : null;
  // As the user's own typing is saved, which may take a private tag away (VaultWriter.write).
  writer.write({
    path,
    content: text,
    author: "you",
    expected,
    reason: "Edited",
    mayOpen: "typed",
  });
  clock += SESSION_IDLE_MS + 1000;
  await history.flushDue();
}

/** A lock left on the records ref, as a crash can leave one: writing a record fails until it goes. */
const recordsLock = () => join(root, ".git", "refs", "notes", "pompom-private.lock");
const breakRecords = () => writeFileSync(recordsLock(), "");
const mendRecords = () => rmSync(recordsLock(), { force: true });
const hashOf = (path: string) => sha256(readFileSync(join(root, path)));
const tip = () => plain(["rev-parse", "main"]);

/** What notes are now, for a lookup: privacy by path, and paths by id. */
const now = (privacy: Record<string, Privacy>, ids: Record<string, string> = {}): NowLookup => ({
  privacyAt: (p) => privacy[p],
  pathOfId: (id) => ids[id],
});

beforeEach(async () => {
  clock = Date.UTC(2026, 9, 8, 9);
  dir = mkdtempSync(join(tmpdir(), "pompom-privacy-records-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(root);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("World models.md", "---\nid: aaaaaaaaaa\n---\n# World models\n\nA learned simulator.\n");
  put("Private/Diary.md", "Dear diary.\n");
  put("Sleep.md", "Slept badly. #health\n");
  writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  history = new VaultHistory(root, cache, writer.records, {
    now: () => clock,
    onRecorded: () => {
      recordedLate++;
    },
  });
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
  recordedLate = 0;
});

afterEach(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("privacy records beside history", () => {
  it("every commit Pompom makes records which of its files were private, with note ids, and no text", async () => {
    const first = await history.privacy.read(tip());
    expect(first?.files["Private/Diary.md"]?.p).toBe("private");
    expect(first?.files["Sleep.md"]?.p).toBe("private");
    expect(first?.files["World models.md"]).toEqual({ p: "public", id: "aaaaaaaaaa" });
    await save("Plan.md", "Ship the gripper. #work\n");
    const next = await history.privacy.read(tip());
    expect(Object.keys(next?.files ?? {})).toEqual(["Plan.md"]);
    expect(next?.late).toBeUndefined();
    // Paths, privacy and ids only: no word of any note is in the records.
    const raw = plain(["log", "-p", PRIVACY_REF]);
    for (const word of ["Dear diary", "Slept badly", "learned simulator", "Ship the gripper"])
      expect(raw).not.toContain(word);
  });

  it("a past version stays private after its tag is removed, or the setting no longer marks it", async () => {
    const was = tip();
    await save("Sleep.md", "Slept well now.\n");
    expect(await history.versionPrivacy("Sleep.md", was, now({ "Sleep.md": "public" }))).toBe(
      "private",
    );
    expect(await history.versionPrivacy("Sleep.md", tip(), now({ "Sleep.md": "public" }))).toBe(
      "public",
    );
    // The setting changes; the old version still counts as it was saved.
    await save("pompom.yaml", "version: 1\nprivate_tags: []\n");
    expect(await history.versionPrivacy("Sleep.md", was, now({ "Sleep.md": "public" }))).toBe(
      "private",
    );
  });

  it("is the stricter of then and now: a version saved public is private if the note is now", async () => {
    const was = tip();
    expect(
      await history.versionPrivacy(
        "World models.md",
        was,
        now({ "World models.md": "private" }, { aaaaaaaaaa: "World models.md" }),
      ),
    ).toBe("private");
    expect(
      await history.versionPrivacy(
        "World models.md",
        was,
        now({ "World models.md": "unknown" }, { aaaaaaaaaa: "World models.md" }),
      ),
    ).toBe("unknown");
  });

  it("commits made outside Pompom, and older history, are recorded late from the commit itself", async () => {
    put("Outside.md", "Written by another tool. #health\n");
    plain(["add", "Outside.md"]);
    plain(["commit", "-q", "-m", "outside"]);
    const outside = tip();
    expect(await history.privacy.read(outside)).toBeNull();
    // With no record, a version is unknown, never public.
    expect(
      await history.versionPrivacy("Outside.md", outside, now({ "Outside.md": "public" })),
    ).toBe("unknown");
    await history.recordPrivacy();
    const record = await history.privacy.read(outside);
    expect(record?.late).toBe(true);
    expect(record?.files["Outside.md"]?.p).toBe("private");
    expect(
      await history.versionPrivacy("Outside.md", outside, now({ "Outside.md": "public" })),
    ).toBe("private");
  });

  it("uses the settings the commit itself had, and unknown when they were broken", async () => {
    put("pompom.yaml", "version: [1\n");
    put("Tagged.md", "A note. #work\n");
    plain(["add", "pompom.yaml", "Tagged.md"]);
    plain(["commit", "-q", "-m", "broken settings"]);
    await history.recordPrivacy();
    const record = await history.privacy.read(tip());
    expect(record?.files["Tagged.md"]?.p).toBe("unknown");
  });

  it("follows a note moved by Pompom: moved into Private, its old versions are private", async () => {
    await save("Ideas.md", "Some ideas.\n");
    const was = tip();
    writer.change({
      kind: "move",
      author: "you",
      reason: "Moved Ideas to Private",
      ops: [{ op: "move", from: "Ideas.md", to: "Private/Ideas.md", expected: hashOf("Ideas.md") }],
    });
    await history.flushChanges();
    expect((await history.privacy.read(tip()))?.moves).toEqual([["Ideas.md", "Private/Ideas.md"]]);
    expect(
      await history.versionPrivacy("Ideas.md", was, now({ "Private/Ideas.md": "private" })),
    ).toBe("private");
  });

  it("follows a note with an id by its id, wherever it went, even moved outside Pompom", async () => {
    const was = tip();
    plain(["mv", "World models.md", "Moved.md"]);
    plain(["commit", "-q", "-m", "moved outside"]);
    expect(
      await history.versionPrivacy(
        "World models.md",
        was,
        now({ "Moved.md": "private" }, { aaaaaaaaaa: "Moved.md" }),
      ),
    ).toBe("private");
  });

  it("a note gone with nothing to follow is unknown, never public", async () => {
    await save("Gone.md", "Soon gone.\n");
    const was = tip();
    plain(["rm", "-q", "Gone.md"]);
    plain(["commit", "-q", "-m", "removed outside"]);
    expect(await history.versionPrivacy("Gone.md", was, now({}))).toBe("unknown");
  });

  it("pompom forget carries the records onto the rewritten commits, without what is forgotten", async () => {
    await save("Private/Secret plan.md", "The secret plan.\n");
    writer.remove({
      path: "Private/Secret plan.md",
      expected: hashOf("Private/Secret plan.md"),
      author: "you",
      reason: "Removed",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    const prepared = await history.prepareForget({ path: "Private/Secret plan.md" });
    await history.forget(prepared);
    // No record anywhere names the forgotten note.
    expect(plain(["log", "-p", PRIVACY_REF])).not.toContain("Secret plan");
    // Every commit on the rewritten branch still has its record, and still says what it said.
    const commits = plain(["rev-list", "main"]).split("\n");
    for (const c of commits) expect(await history.privacy.read(c)).not.toBeNull();
    const first = commits.at(-1) as string;
    expect((await history.privacy.read(first))?.files["Sleep.md"]?.p).toBe("private");
  });

  it("records gone two ways, as a restore can find them, are joined at the stricter mark", async () => {
    const c = tip();
    const base = plain(["rev-parse", PRIVACY_REF]);
    await history.privacy.write([[c, { v: 1, policy: "x", files: { "A.md": { p: "private" } } }]]);
    const ours = plain(["rev-parse", PRIVACY_REF]);
    plain(["update-ref", PRIVACY_REF, base]);
    await history.privacy.write([
      [c, { v: 1, policy: "x", files: { "A.md": { p: "public" }, "B.md": { p: "unknown" } } }],
    ]);
    const theirs = plain(["rev-parse", PRIVACY_REF]);
    const joined = await mergePrivacyRecords(history.git, ours, theirs);
    plain(["update-ref", PRIVACY_REF, joined]);
    const record = await history.privacy.read(c);
    expect(record?.files["A.md"]?.p).toBe("private");
    expect(record?.files["B.md"]?.p).toBe("unknown");
  });

  it("recent saves record their privacy when saved, so a later setting cannot reopen them", async () => {
    await save("Sleep.md", "Slept well. #health\n");
    await save("Sleep.md", "Slept better.\n");
    // Each row keeps the text before a save: this one keeps "Slept better.", which has no tag.
    await save("Sleep.md", "Slept best.\n");
    await save("pompom.yaml", "version: 1\nprivate_tags: []\n");
    const rows = writer.records.db
      .prepare("select id, hash from versions where path = 'Sleep.md' order by id")
      .all() as { id: number; hash: string | null }[];
    // The version saved while #health was private stays private; untagged text is public.
    const privacies = rows.map((r) => writer.records.versionPrivacy(r.id));
    expect(privacies).toContain("private");
    expect(privacies).toContain("public");
    expect(privacies).not.toContain("unknown");
  });

  it("review: broken properties make a note unknown, never public, in the record", async () => {
    await save("Broken.md", "---\ntags: [health\n---\nSlept badly. #health\n");
    expect((await history.privacy.read(tip()))?.files["Broken.md"]?.p).toBe("unknown");
  });

  it("review: a save's privacy when made stands, though the settings change before its commit", async () => {
    writer.write({
      path: "Night.md",
      content: "Woke at three. #health\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    // The private tag is dropped before the checkpoint that holds the save.
    writer.write({
      path: "pompom.yaml",
      content: "version: 1\nprivate_tags: []\n",
      expected: hashOf("pompom.yaml"),
      author: "you",
      reason: "Settings",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    const records = await Promise.all(
      plain(["rev-list", "main"])
        .split("\n")
        .map((c) => history.privacy.read(c)),
    );
    const night = records.find((r) => r?.files["Night.md"])?.files["Night.md"];
    expect(night?.p).toBe("private");
  });

  it("review: a path deleted and used again by another note is not that note", async () => {
    await save("Reused.md", "First note. #health\n");
    const was = tip();
    plain(["rm", "-q", "Reused.md"]);
    plain(["commit", "-q", "-m", "removed"]);
    put("Reused.md", "Another note entirely.\n");
    plain(["add", "Reused.md"]);
    plain(["commit", "-q", "-m", "a new note, same name"]);
    expect(await history.versionPrivacy("Reused.md", was, now({ "Reused.md": "public" }))).toBe(
      "private",
    );
    // Saved public and later reused: still unknown, not judged by the newcomer.
    await save("Plain.md", "Plain.\n");
    const plainWas = tip();
    plain(["rm", "-q", "Plain.md"]);
    plain(["commit", "-q", "-m", "removed"]);
    put("Plain.md", "Someone else.\n");
    plain(["add", "Plain.md"]);
    plain(["commit", "-q", "-m", "same name again"]);
    expect(await history.versionPrivacy("Plain.md", plainWas, now({ "Plain.md": "public" }))).toBe(
      "unknown",
    );
  });

  it("review: a note whose id is found nowhere now is unknown, not judged by its old path", async () => {
    const was = tip();
    expect(
      await history.versionPrivacy("World models.md", was, now({ "World models.md": "public" })),
    ).toBe("unknown");
  });

  it("review: an id that is not a plain id is never kept in a record", async () => {
    await save("Odd.md", '---\nid: "a secret phrase, not an id"\n---\nText.\n');
    expect((await history.privacy.read(tip()))?.files["Odd.md"]).toEqual({ p: "public" });
  });

  it("review: an attachment recorded late is unknown; records a fanned-out tree reads whole", async () => {
    put("Attachments/scan.png", "PNG");
    plain(["add", "Attachments/scan.png"]);
    plain(["commit", "-q", "-m", "a picture"]);
    await history.recordPrivacy();
    expect((await history.privacy.read(tip()))?.files["Attachments/scan.png"]?.p).toBe("unknown");
    // Git's own tools may fan the records out into folders: they are still read, and written flat.
    const flat = plain(["ls-tree", PRIVACY_REF]).split("\n");
    const groups = new Map<string, string[]>();
    for (const line of flat) {
      const [meta, name] = line.split("\t") as [string, string];
      const blob = meta.split(" ")[2] as string;
      const list = groups.get(name.slice(0, 2)) ?? [];
      list.push(`100644 blob ${blob}\t${name.slice(2)}`);
      groups.set(name.slice(0, 2), list);
    }
    const top = [...groups].map(([dir, entries]) => {
      const sub = spawnSync("git", ["mktree"], {
        cwd: root,
        input: `${entries.join("\n")}\n`,
        encoding: "utf8",
      }).stdout.trim();
      return `040000 tree ${sub}\t${dir}`;
    });
    const tree = spawnSync("git", ["mktree"], {
      cwd: root,
      input: `${top.join("\n")}\n`,
      encoding: "utf8",
    }).stdout.trim();
    const fanned = plain(["commit-tree", tree, "-m", "fanned"]);
    plain(["update-ref", PRIVACY_REF, fanned]);
    expect((await history.privacy.read(tip()))?.files["Attachments/scan.png"]?.p).toBe("unknown");
    await save("After.md", "After.\n");
    expect(
      plain(["ls-tree", PRIVACY_REF])
        .split("\n")
        .every((l) => l.includes(" blob ")),
    ).toBe(true);
    expect(await history.privacy.read(plain(["rev-parse", "main~1"]))).not.toBeNull();
  });

  it("review: a stale lock left by a crash does not block the next record", async () => {
    writeFileSync(join(cache, "git", "privacy-index.lock"), "");
    await save("Locked.md", "Text.\n");
    expect((await history.privacy.read(tip()))?.files["Locked.md"]?.p).toBe("public");
  });

  it("review 2: a move outside Pompom with a new file in the old place is not the same note", async () => {
    await save("Swap.md", "The first note.\n");
    const was = tip();
    plain(["mv", "Swap.md", "Private/Swap.md"]);
    put("Swap.md", "A different note, same name.\n");
    plain(["add", "Swap.md"]);
    plain(["commit", "-q", "-m", "moved, and a new one where it was"]);
    expect(await history.versionPrivacy("Swap.md", was, now({ "Swap.md": "public" }))).toBe(
      "unknown",
    );
  });

  it("review 2: two records for one commit are joined at the stricter mark", async () => {
    const c = tip();
    const head = plain(["rev-parse", PRIVACY_REF]);
    const blobOf = (text: string) =>
      spawnSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: root,
        input: text,
        encoding: "utf8",
      }).stdout.trim();
    const pub = blobOf(JSON.stringify({ v: 1, policy: "x", files: { "X.md": { p: "public" } } }));
    const priv = blobOf(JSON.stringify({ v: 1, policy: "x", files: { "X.md": { p: "private" } } }));
    const sub = spawnSync("git", ["mktree"], {
      cwd: root,
      input: `100644 blob ${priv}\t${c.slice(2)}\n`,
      encoding: "utf8",
    }).stdout.trim();
    const tree = spawnSync("git", ["mktree"], {
      cwd: root,
      input: `100644 blob ${pub}\t${c}\n040000 tree ${sub}\t${c.slice(0, 2)}\n`,
      encoding: "utf8",
    }).stdout.trim();
    plain(["update-ref", PRIVACY_REF, plain(["commit-tree", tree, "-p", head, "-m", "both"])]);
    expect((await history.privacy.read(c))?.files["X.md"]?.p).toBe("private");
  });

  it("review 2: a record that failed to write is made later from the marks kept, not lost", async () => {
    // Break the records ref so writing fails, then save a note while its tag is private and drop
    // the tag before the commit.
    breakRecords();
    writer.write({
      path: "Kept.md",
      content: "Note. #health\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    writer.write({
      path: "pompom.yaml",
      content: "version: 1\nprivate_tags: []\n",
      expected: hashOf("pompom.yaml"),
      author: "you",
      reason: "Settings",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    const made = tip();
    expect(await history.privacy.read(made)).toBeNull();
    mendRecords();
    await history.recordPrivacy();
    expect((await history.privacy.read(made))?.files["Kept.md"]?.p).toBe("private");
  });

  it("a record made late is told, so the check that waits for it reads the commit at once", async () => {
    // The check for private passages holds a commit Pompom made until its record reads; with
    // nobody told, it would stay unavailable until the next change in the vault.
    breakRecords();
    await save("Held.md", "A note. #health\n");
    const made = tip();
    expect(await history.privacy.read(made)).toBeNull();
    expect(writer.records.privacyPending(made)).toBeTruthy();
    // Nothing to give a record to yet: nobody is told.
    await history.recordPrivacy().catch(() => {});
    expect(recordedLate).toBe(0);
    mendRecords();
    await history.recordPrivacy();
    expect(await history.privacy.read(made)).not.toBeNull();
    expect(recordedLate).toBe(1);
    // Nothing new since: not told again.
    await history.recordPrivacy();
    expect(recordedLate).toBe(1);
  });

  it("review 2: a version kept after the settings changed keeps how private it was when saved", async () => {
    writer.write({
      path: "Later.md",
      content: "First. #health\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    writer.write({
      path: "pompom.yaml",
      content: "version: 1\nprivate_tags: []\n",
      expected: hashOf("pompom.yaml"),
      author: "you",
      reason: "Settings",
    });
    // Overwritten in the same session: the version kept of "First." was saved while private.
    writer.write({
      path: "Later.md",
      content: "Second.\n",
      expected: hashOf("Later.md"),
      author: "you",
      reason: "Edit",
    });
    const row = writer.records.db
      .prepare(
        "select id from versions where path = 'Later.md' and hash is not null order by id desc limit 1",
      )
      .get() as { id: number };
    expect(writer.records.versionPrivacy(row.id)).toBe("private");
  });

  it("review 3: a record lost with the cache, after records began, is unknown, not rebuilt weaker", async () => {
    breakRecords();
    writer.write({
      path: "Lost.md",
      content: "Note. #health\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    writer.write({
      path: "pompom.yaml",
      content: "version: 1\nprivate_tags: []\n",
      expected: hashOf("pompom.yaml"),
      author: "you",
      reason: "Settings",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    const made = tip();
    mendRecords();
    // The cache goes, with the marks it kept.
    writer.close();
    rmSync(cache, { recursive: true, force: true });
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    await history.catchUp();
    expect((await history.privacy.read(made))?.files["Lost.md"]?.p).toBe("unknown");
  });

  it("review 3: a move over an existing file, with a new file in the old place, breaks lineage", async () => {
    await save("Over.md", "Moving soon.\n");
    const was = tip();
    put("Private/Existing.md", "Already here.\n");
    plain(["add", "Private/Existing.md"]);
    plain(["commit", "-q", "-m", "existing"]);
    plain(["mv", "-f", "Over.md", "Private/Existing.md"]);
    put("Over.md", "Someone new.\n");
    plain(["add", "Over.md"]);
    plain(["commit", "-q", "-m", "moved over, and replaced"]);
    expect(await history.versionPrivacy("Over.md", was, now({ "Over.md": "public" }))).toBe(
      "unknown",
    );
  });

  it("review 3: two records giving one file two ids make it unknown, in either order", async () => {
    const c = tip();
    const blobOf = (text: string) =>
      spawnSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: root,
        input: text,
        encoding: "utf8",
      }).stdout.trim();
    const a1 = blobOf(
      JSON.stringify({ v: 1, policy: "x", files: { "X.md": { p: "public", id: "aaa" } } }),
    );
    const b1 = blobOf(
      JSON.stringify({ v: 1, policy: "x", files: { "X.md": { p: "public", id: "bbb" } } }),
    );
    for (const [flat, fanned] of [
      [a1, b1],
      [b1, a1],
    ]) {
      const sub = spawnSync("git", ["mktree"], {
        cwd: root,
        input: `100644 blob ${fanned}\t${c.slice(2)}\n`,
        encoding: "utf8",
      }).stdout.trim();
      const tree = spawnSync("git", ["mktree"], {
        cwd: root,
        input: `100644 blob ${flat}\t${c}\n040000 tree ${sub}\t${c.slice(0, 2)}\n`,
        encoding: "utf8",
      }).stdout.trim();
      plain(["update-ref", PRIVACY_REF, plain(["commit-tree", tree, "-m", "two ids"])]);
      expect((await history.privacy.read(c))?.files["X.md"]?.p).toBe("unknown");
    }
  });

  it("review 4: a lost record stays unknown after forget rewrites its commit", async () => {
    breakRecords();
    writer.write({
      path: "Gone.md",
      content: "Note. #health\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    // The tag stops being private before the commit: only the lost-marks rule keeps it unknown.
    writer.write({
      path: "pompom.yaml",
      content: "version: 1\nprivate_tags: []\n",
      expected: hashOf("pompom.yaml"),
      author: "you",
      reason: "Settings",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    mendRecords();
    // Something unrelated is forgotten, which rewrites every commit after it.
    await save("Private/Old.md", "Old.\n");
    writer.remove({
      path: "Private/Old.md",
      expected: hashOf("Private/Old.md"),
      author: "you",
      reason: "Removed",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    writer.close();
    rmSync(cache, { recursive: true, force: true });
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    await history.catchUp();
    await history.forget(await history.prepareForget({ path: "Private/Old.md" }));
    await history.recordPrivacy();
    const made = plain(["log", "-1", "--format=%H", "--", "Gone.md"]);
    expect((await history.privacy.read(made))?.files["Gone.md"]?.p).toBe("unknown");
  });

  it("review 4: a commit from an older Pompom, without records, is read from the commit itself", async () => {
    put("Older.md", "From before records. #work\n");
    plain(["add", "Older.md"]);
    const r = spawnSync("git", ["commit", "-q", "-m", "older pompom"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "You",
        GIT_AUTHOR_EMAIL: "you@pompom.invalid",
        GIT_COMMITTER_NAME: "Pompom",
        GIT_COMMITTER_EMAIL: "pompom@pompom.invalid",
      },
    });
    expect(r.status).toBe(0);
    await history.recordPrivacy();
    expect((await history.privacy.read(tip()))?.files["Older.md"]?.p).toBe("public");
  });

  it("review 5: the very first record failing, then the cache lost, leaves it unknown", async () => {
    const fresh = join(dir, "fresh");
    mkdirSync(fresh);
    writeFileSync(join(fresh, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
    writeFileSync(join(fresh, "First.md"), "The first note.\n");
    const freshCache = join(dir, "fresh-cache");
    let w = new VaultWriter(new Vault(fresh), freshCache, { now: () => clock });
    let h = new VaultHistory(fresh, freshCache, w.records, { now: () => clock });
    await h.open();
    // Records cannot be written: a lock is left on the ref, as a crash can leave one.
    const run = (args: string[]) =>
      spawnSync("git", args, { cwd: fresh, encoding: "utf8" }).stdout.trim();
    const lock = join(fresh, ".git", "refs", "notes", "pompom-private.lock");
    mkdirSync(join(fresh, ".git", "refs", "notes"), { recursive: true });
    writeFileSync(lock, "");
    await h.catchUp();
    const first = run(["rev-parse", "main"]);
    // The first record really did fail.
    expect(await h.privacy.read(first)).toBeNull();
    rmSync(lock);
    w.close();
    rmSync(freshCache, { recursive: true, force: true });
    w = new VaultWriter(new Vault(fresh), freshCache, { now: () => clock });
    h = new VaultHistory(fresh, freshCache, w.records, { now: () => clock });
    await h.open();
    await h.catchUp();
    expect((await h.privacy.read(first))?.files["First.md"]?.p).toBe("unknown");
    w.close();
  });

  it("review 5: forgetting text the stamp happens to hold does not unmark a commit", async () => {
    breakRecords();
    writer.write({
      path: "Note.md",
      content: "It was recorded.\n",
      expected: null,
      author: "you",
      reason: "New",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    writer.write({
      path: "Note.md",
      content: "Nothing here.\n",
      expected: hashOf("Note.md"),
      author: "you",
      reason: "Edit",
    });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    mendRecords();
    writer.close();
    rmSync(cache, { recursive: true, force: true });
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    await history.catchUp();
    await history.forget(await history.prepareForget({ text: "recorded" }));
    // Every commit Pompom made still carries the stamp, whole.
    for (const c of plain(["rev-list", "main"]).split("\n"))
      expect(plain(["log", "-1", "--format=%ce", c])).toBe("recorded@pompom.invalid");
    await history.recordPrivacy();
    const made = plain(["log", "--format=%H", "--", "Note.md"]).split("\n").at(-1) as string;
    expect((await history.privacy.read(made))?.files["Note.md"]?.p).toBe("unknown");
  });

  it("a records ref that is not a commit is set aside, kept, and records start again", async () => {
    const tree = plain(["rev-parse", `${PRIVACY_REF}^{tree}`]);
    plain(["update-ref", PRIVACY_REF, tree]);
    await save("Fresh.md", "Fresh.\n");
    expect((await history.privacy.read(tip()))?.files["Fresh.md"]?.p).toBe("public");
    expect(
      plain(["for-each-ref", "--format=%(objectname)", "refs/pompom/privacy-set-aside/"]),
    ).toBe(tree);
    // What the set-aside tree held carries on: the first commit's record is still there.
    const first = plain(["rev-list", "--max-parents=0", "main"]);
    expect((await history.privacy.read(first))?.files["Sleep.md"]?.p).toBe("private");
  });

  it("records that cannot be saved at all leave every commit without one unknown, whoever made it", async () => {
    put("Outside.md", "Written by another tool.\n");
    plain(["add", "Outside.md"]);
    plain(["commit", "-q", "-m", "outside"]);
    await history.recordPrivacy();
    const outside = tip();
    expect((await history.privacy.read(outside))?.files["Outside.md"]?.p).toBe("public");
    // The ref ends up naming a blob: nothing can be saved from it.
    const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "junk",
      encoding: "utf8",
    }).stdout.trim();
    plain(["update-ref", PRIVACY_REF, blob]);
    await save("New.md", "New.\n");
    // Rebuilt after the loss: the outside commit is now unknown, not public again.
    writer.close();
    rmSync(cache, { recursive: true, force: true });
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    await history.catchUp();
    expect((await history.privacy.read(outside))?.files["Outside.md"]?.p).toBe("unknown");
    expect(plain(["rev-parse", "refs/pompom/privacy-lost"])).toBe(
      "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    );
  });

  it("survives a deleted cache: the records live in the repository", async () => {
    const was = tip();
    await save("Sleep.md", "Slept well now.\n");
    writer.close();
    rmSync(cache, { recursive: true, force: true });
    writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
    history = new VaultHistory(root, cache, writer.records, { now: () => clock });
    await history.open();
    await history.catchUp();
    expect(await history.versionPrivacy("Sleep.md", was, now({ "Sleep.md": "public" }))).toBe(
      "private",
    );
  });

  it("a new tip reads only the records it has not read, and still follows a new move", async () => {
    for (let i = 0; i < 5; i++) {
      await save("Sleep.md", `Slept ${i}. #health\n`);
      await history.flushChanges();
    }
    const first = tip();
    const reads: string[] = [];
    const run = history.git.run.bind(history.git);
    vi.spyOn(history.git, "run").mockImplementation((args, o) => {
      if (args[0] === "cat-file") reads.push(args.join(" "));
      return run(args, o);
    });
    expect((await history.privacy.versionFacts("Sleep.md", first, first)).current).toBe("Sleep.md");
    expect(reads.length).toBeGreaterThan(0);

    reads.length = 0;
    writer.change({
      kind: "move",
      author: "you",
      reason: "Moved",
      ops: [{ op: "move", from: "Sleep.md", to: "Rest.md", expected: hashOf("Sleep.md") }],
    });
    await history.flushChanges();
    expect((await history.privacy.versionFacts("Sleep.md", first, tip())).current).toBe("Rest.md");
    // A few for the new commit and the saved version: not one for each of the commits before.
    expect(reads.length).toBeLessThanOrEqual(3);
  });

  describe("records corrected while a tip stands", () => {
    /** Old.md, then moved to Public.md by Pompom; `first` is the version before the move. */
    async function moved() {
      await save("Old.md", "Some words.\n");
      await history.flushChanges();
      const first = tip();
      writer.change({
        kind: "move",
        author: "you",
        reason: "Moved",
        ops: [{ op: "move", from: "Old.md", to: "Public.md", expected: hashOf("Old.md") }],
      });
      await history.flushChanges();
      return { first, moved: tip() };
    }

    /** The record of `commit`, its move sent somewhere that is not at the tip. */
    function correct(commit: string) {
      const record = JSON.parse(plain(["notes", `--ref=${PRIVACY_REF}`, "show", commit]));
      record.moves = [["Old.md", "Gone.md"]];
      const file = join(dir, "record.json");
      writeFileSync(file, JSON.stringify(record));
      plain(["notes", `--ref=${PRIVACY_REF}`, "add", "-f", "-F", file, commit]);
    }

    it("a pass reads them again", async () => {
      const { first, moved: at } = await moved();
      expect((await history.privacy.versionFacts("Old.md", first, at)).current).toBe("Public.md");
      correct(at);
      await history.privacy.recheckRecords();
      expect((await history.privacy.versionFacts("Old.md", first, at)).current).toBeNull();
    });

    it("a correction made while history is being read is not missed", async () => {
      const { first, moved: at } = await moved();
      const run = history.git.run.bind(history.git);
      let once = true;
      vi.spyOn(history.git, "run").mockImplementation((args, o) => {
        if (once && args[0] === "log" && args.includes("--name-status")) {
          once = false;
          correct(at);
        }
        return run(args, o);
      });
      expect((await history.privacy.versionFacts("Old.md", first, at)).current).toBeNull();
    });

    it("records that will not hold still give no answer, and none is kept", async () => {
      const { first, moved: at } = await moved();
      const run = history.git.run.bind(history.git);
      const spy = vi.spyOn(history.git, "run").mockImplementation((args, o) => {
        if (args[0] === "log" && args.includes("--name-status")) correct(at);
        return run(args, o);
      });
      await expect(history.privacy.versionFacts("Old.md", first, at)).rejects.toBeInstanceOf(
        RecordsUnsettled,
      );
      spy.mockRestore();
      expect((await history.privacy.versionFacts("Old.md", first, at)).current).toBeNull();
    });
  });
});
