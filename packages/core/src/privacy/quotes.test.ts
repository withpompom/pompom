// Step 13C: a question that copies a private passage is refused for a cloud model.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { trashOps, trashPickedOps } from "../files/trash.ts";
import { SESSION_IDLE_MS, VaultHistory } from "../history/history.ts";
import { RecordsUnsettled } from "../history/privacy-records.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  checkQuote,
  type KeyStore,
  QuoteFingerprints,
  quotePace,
  SEND_ANYWAY_MS,
  sendAnywayToken,
  sendAnywayValid,
  tokens,
  UpdateStopped,
  WINDOW,
  windows,
} from "./quotes.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT_ID = "qu0tesv4c1t0k2zz";
let dir: string;
let root: string;
let cache: string;
let clock: number;
let writer: VaultWriter;
let history: VaultHistory;
let index: SearchIndex;
let fp: QuoteFingerprints | undefined;

/** A Keychain stand-in: tests never touch the real one. */
function keys(): KeyStore & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get: async (a: string) => store.get(a) ?? null,
    set: async (a: string, s: string | Uint8Array) => {
      store.set(a, typeof s === "string" ? s : Buffer.from(s).toString());
    },
  };
}

const put = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};

async function save(path: string, text: string) {
  const at = join(root, path);
  const expected = existsSync(at) ? sha256(readFileSync(at)) : null;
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

const PRIVATE = "We should not ship the gripper before Friday, said the plan.";
const CHINESE = "我们周五之前不要发布这个机械臂的新版本";

async function makeVault() {
  clock = Date.UTC(2026, 9, 8, 9);
  dir = mkdtempSync(join(tmpdir(), "pompom-quotes-"));
  root = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Private/Plan.md", `# Plan\n\n${PRIVATE}\n\n${CHINESE}\n`);
  put("Sleep.md", "Slept badly after the long flight to Shanghai last week. #health\n");
  put("Public.md", "# Public\n\nThe gripper friction was halved in simulation last spring.\n");
  writer = new VaultWriter(new Vault(root), cache, { now: () => clock });
  history = new VaultHistory(root, cache, writer.records, { now: () => clock });
  expect((await history.open()).state).toBe("ready");
  await history.catchUp();
  index = new SearchIndex(new Vault(root), cache);
  index.sync();
}

function closeFingerprints() {
  fp?.close();
  fp = undefined;
}

async function removeDir(path: string) {
  try {
    // Keep setup.ts's Windows handle cleanup, but do not block callbacks with its sync retries.
    rmSync(path, { recursive: true, force: true, maxRetries: 0 });
  } catch (error) {
    if (
      !["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
    // Yield between bounded retries. The final error still names the locked child path.
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function closeVault() {
  closeFingerprints();
  index.close();
  writer.close();
  await removeDir(dir);
}

/** Tests that change notes, the index or history keep their own vault. */
function freshVault() {
  beforeEach(makeVault);
  afterEach(closeVault);
}

/**
 * These tests only read the prepared notes, index, history, trash and recent undo. Their writes
 * go in a fresh folder per test: fingerprints, opened files and grants are never shared.
 */
function readOnlyVault(prepare?: () => Promise<void>) {
  let sources: string;
  beforeAll(async () => {
    await makeVault();
    sources = dir;
    await prepare?.();
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-quotes-case-"));
    cache = join(dir, "cache");
  });
  afterEach(async () => {
    closeFingerprints();
    await removeDir(dir);
  });
  afterAll(async () => {
    dir = sources;
    await closeVault();
  });
}

/** Bring the fingerprints up to date with everything: notes, trash, recent undo, history. */
const refresh = (f: QuoteFingerprints) =>
  f.update({ vault: new Vault(root), index, records: writer.records, history });

const git = (args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

async function fingerprints(k = keys()) {
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: cache,
    keychain: k,
  });
  await fp.update({ vault: new Vault(root), index, records: writer.records, history });
  return fp;
}

describe("tokens, as the plan defines them", () => {
  it("a Latin word, a run of digits and each CJK character are one token; punctuation goes", () => {
    expect(tokens("We should not ship the gripper before Friday")).toHaveLength(8);
    expect(tokens("用 MPC 控制 robot arm")).toEqual(["用", "mpc", "控", "制", "robot", "arm"]);
    expect(tokens("Ｆｕｌｌ-width ２０２６!")).toEqual(["full", "width", "2026"]);
    expect(windows("one two three four five six seven")).toEqual([]);
    expect(windows("one two three four five six seven eight")).toHaveLength(1);
    expect(WINDOW).toBe(8);
  });
});

describe("the check", () => {
  freshVault();
  it("a text too short to match is fine however the check stands; eight words or characters ask it", () => {
    const at = new Vault(root).root;
    expect(checkQuote(at, "who is jack's mom")).toBe("ok");
    expect(checkQuote(at, "one two three four five six seven")).toBe("ok");
    expect(checkQuote(at, "去年复活节")).toBe("ok");
    expect(checkQuote(at, "一二三四五六七")).toBe("ok");
    expect(checkQuote(at, "")).toBe("ok");
    expect(checkQuote(at, "one two three four five six seven eight")).toBe("unavailable");
    expect(checkQuote(at, "一二三四五六七八")).toBe("unavailable");
  });

  it("is unavailable until the fingerprints cover everything", async () => {
    expect(checkQuote(new Vault(root).root, "one two three four five six seven eight")).toBe(
      "unavailable",
    );
    const f = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    fp = f;
    expect(f.check("anything")).toBe("unavailable");
    await f.update({ vault: new Vault(root), index, records: writer.records, history });
    expect(f.ready).toBe(true);
  });

  it("refuses eight copied tokens from a private note, in English, Chinese and mixed text", async () => {
    const f = await fingerprints();
    expect(f.check("Tell me: we should NOT ship the gripper before Friday?")).toBe("quotes");
    expect(f.check(`关于${CHINESE.slice(2, 10)}的问题`)).toBe("quotes");
    // Tagged private, outside the Private folder.
    expect(f.check("why slept badly after the long flight to Shanghai")).toBe("quotes");
    expect(checkQuote(new Vault(root).root, "We should not ship the gripper before Friday")).toBe(
      "quotes",
    );
  });

  it("lets through a short quotation, a paraphrase and public text: the written-down limit", async () => {
    const f = await fingerprints();
    expect(f.check("should not ship the gripper before Friday")).toBe("ok"); // seven tokens
    expect(f.check("Is shipping the gripper this week a bad idea?")).toBe("ok");
    expect(f.check("The gripper friction was halved in simulation last spring")).toBe("ok");
    expect(f.check(CHINESE.slice(0, 7))).toBe("ok");
  });

  it("holds no text: the table cannot be read for words", async () => {
    await fingerprints();
    const raw = readFileSync(join(cache, "quotes.db"));
    for (const word of ["gripper", "Friday", "Shanghai", "机械臂"])
      expect(raw.includes(Buffer.from(word))).toBe(false);
  });

  it("follows the notes: a note made public is let through, one made private is caught", async () => {
    const k = keys();
    await fingerprints(k);
    await save("Sleep.md", "Slept badly after the long flight to Shanghai last week.\n");
    await save(
      "Public.md",
      "# Public\n\nThe gripper friction was halved in simulation last spring. #health\n",
    );
    index.sync();
    // The old private version of Sleep.md is still in history, so it is still caught.
    await fp?.update({ vault: new Vault(root), index, records: writer.records, history });
    expect(fp?.check("why slept badly after the long flight to Shanghai")).toBe("quotes");
    // Public.md is private now, and so are its past versions.
    expect(fp?.check("The gripper friction was halved in simulation last spring")).toBe("quotes");
  });

  it("covers private notes in the trash", async () => {
    await fingerprints();
    const { ops } = trashOps(writer, "Private/Plan.md", {
      now: clock,
      author: "you",
      private: true,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    expect(existsSync(join(root, "Private/Plan.md"))).toBe(false);
    index.sync();
    const f2 = fp as QuoteFingerprints;
    await f2.update({
      vault: new Vault(root),
      index,
      records: writer.records,
      history: undefined,
    });
    expect(f2.check("We should not ship the gripper before Friday")).toBe("quotes");
  });

  it("a trashed note in the Private folder is covered though its manifest says public", async () => {
    await fingerprints();
    // A manifest that calls a Private folder file public, as one written by an older folder test
    // could: the folder decides.
    const { ops } = trashOps(writer, "Private/Plan.md", {
      now: clock,
      author: "you",
      private: false,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    index.sync();
    const f2 = fp as QuoteFingerprints;
    await f2.update({ vault: new Vault(root), index, records: writer.records, history: undefined });
    expect(f2.check("We should not ship the gripper before Friday")).toBe("quotes");
  });

  it("a new key means fingerprints made again; another key cannot read the old ones", async () => {
    await fingerprints();
    fp?.close();
    const other = keys();
    const f = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: other,
    });
    fp = f;
    expect(f.check("We should not ship the gripper before Friday")).toBe("unavailable");
    await f.update({ vault: new Vault(root), index, records: writer.records, history });
    expect(f.check("We should not ship the gripper before Friday")).toBe("quotes");
    expect([...other.store.keys()]).toEqual([`quote-key.${VAULT_ID}`]);
  });
});

describe("after Codex's review of 13C", () => {
  freshVault();
  it("a change seen holds the check until an update covers it (findings 1, 2)", async () => {
    const f = await fingerprints();
    expect(f.check("hello there")).toBe("ok");
    f.invalidate();
    expect(f.check("hello there")).toBe("unavailable");
    // A change during an update: that update does not make it ready.
    const running = refresh(f);
    f.invalidate();
    await running;
    expect(f.ready).toBe(false);
    await refresh(f);
    expect(f.ready).toBe(true);
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "a private note that cannot be read holds the check (finding 3)",
    async () => {
      put("Private/Locked.md", "Locked away from every reader on this machine for now.\n");
      index.sync();
      chmodSync(join(root, "Private/Locked.md"), 0o000);
      try {
        const f = await fingerprints();
        // Its text could not be covered: held, not let through.
        expect(f.ready).toBe(false);
        expect(f.check("hello")).toBe("unavailable");
        // Waiting would not change it: Ask says so at once (ask-check part 3, Codex review).
        expect(f.notReadyBecause).toContain("a file could not be read");
        expect(f.lastingHold).toBe(true);
      } finally {
        chmodSync(join(root, "Private/Locked.md"), 0o644);
      }
    },
  );

  it("a deleted note's old versions are judged again, and unknown is caught (finding 4)", async () => {
    const f = await fingerprints();
    await save(
      "Public.md",
      "# Public\n\nThe gripper friction was halved in simulation last spring.\n",
    );
    const text = "The gripper friction was halved in simulation last spring";
    index.sync();
    await refresh(f);
    expect(f.check(text)).toBe("ok");
    rmSync(join(root, "Public.md"));
    clock += SESSION_IDLE_MS + 1000;
    await history.outside(["Public.md"]);
    index.sync();
    await refresh(f);
    // Its note is gone: history cannot say where it lives now, so its versions are unknown.
    expect(f.check(text)).toBe("quotes");
  });

  it("text recent undo keeps but history never saw is caught (finding 5)", async () => {
    const f = await fingerprints();
    const at = join(root, "Private/Plan.md");
    // Two saves in one session: the first is in recent undo only.
    writer.write({
      path: "Private/Plan.md",
      content:
        "# Plan\n\nThe first draft said we would sell the old lathe to Margaret next spring.\n",
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    writer.write({
      path: "Private/Plan.md",
      content: "# Plan\n\nNothing here now.\n",
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    index.sync();
    await refresh(f);
    expect(f.check("we would sell the old lathe to Margaret next spring")).toBe("quotes");
  });

  it("a change to a public note, public then and now, is not covered; one private then is", async () => {
    put(
      "Links.md",
      "# Links\n\nThe robot hand learned to grasp the glass jar after many tries, see [[Public]].\n",
    );
    index.sync();
    const f = await fingerprints();
    const words = "the robot hand learned to grasp the glass jar after many tries";
    expect(f.check(words)).toBe("ok");
    // Rewritten by one change (as a rename rewrites the notes that link to it): both sides are
    // recent undo's, both public then and now.
    const at = join(root, "Links.md");
    const before = readFileSync(at, "utf8");
    writer.change({
      kind: "rename",
      author: "you",
      reason: "Renamed",
      ops: [
        {
          op: "write",
          path: "Links.md",
          content: before.replace("[[Public]]", "[[Public note]]"),
          expected: sha256(readFileSync(at)),
        },
      ],
    } as never);
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("ok");
    // A change that tagged it private: the side after is private then, and caught.
    const tagged = readFileSync(at, "utf8").replace("tries,", "tries #health,");
    writer.change({
      kind: "edit",
      author: "you",
      reason: "Tagged",
      ops: [{ op: "write", path: "Links.md", content: tagged, expected: sha256(readFileSync(at)) }],
    } as never);
    // Untagged again since: public now, but private then.
    writer.write({
      path: "Links.md",
      content: before,
      author: "you",
      mayOpen: "typed",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    // Only recent undo's sides may catch it: the saved versions (which keep the tagged text as
    // private too) are dropped, so a side after wrongly judged public would show here.
    writer.records.db.exec("delete from versions");
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("quotes");
  });

  /** Public A.md's words saved, then replaced by a change; the note moved into Private/. */
  const reuse = async () => {
    put("A.md", "# A\n\nThe robot hand learned to grasp the glass jar after many tries.\n");
    index.sync();
    const f = await fingerprints();
    const at = join(root, "A.md");
    writer.write({
      path: "A.md",
      content: `${readFileSync(at, "utf8")}\nMore.\n`,
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    writer.change({
      kind: "edit",
      author: "you",
      reason: "Rewritten",
      ops: [
        {
          op: "write",
          path: "A.md",
          content: "# A\n\nNothing now.\n",
          expected: sha256(readFileSync(at)),
        },
      ],
    } as never);
    writer.change({
      kind: "move",
      author: "you",
      reason: "Moved",
      ops: [{ op: "move", from: "A.md", to: "Private/A.md", expected: sha256(readFileSync(at)) }],
    } as never);
    return f;
  };
  const words = "the robot hand learned to grasp the glass jar after many tries";
  const made = () =>
    writer.write({
      path: "A.md",
      content: "# A\n\nA new note.\n",
      author: "you",
      expected: null,
      reason: "Made",
    });

  it("a public-then side at a path another note has come to since is not judged public (Codex)", async () => {
    // Each source alone: saved versions, then the change's sides.
    for (const only of ["versions", "change_ops"]) {
      const f = await reuse();
      made();
      writer.records.db.exec(`delete from ${only === "versions" ? "change_ops" : "versions"}`);
      index.sync();
      await refresh(f);
      expect(f.check(words), only).toBe("quotes");
      rmSync(join(root, "Private/A.md"));
      rmSync(join(root, "A.md"));
      writer.records.db.exec("delete from versions; delete from change_ops");
      f.close();
    }
  });

  it("the mark outlasts the records that showed the path was taken again (Codex recheck)", async () => {
    const f = await reuse();
    made();
    // Recent undo lets the move and the arrival go first: the earlier sides still count.
    writer.records.db.exec(
      "delete from change_ops where op = 'move'; delete from versions where hash is null",
    );
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("quotes");
  });

  it("a note moved, or renamed in case alone, to a path taken before marks what was kept there (Claude review)", async () => {
    // Moved there: another public note takes A.md's old path.
    let f = await reuse();
    put("Other.md", "# Other\n\nSomething else.\n");
    writer.change({
      kind: "move",
      author: "you",
      reason: "Moved",
      ops: [
        {
          op: "move",
          from: "Other.md",
          to: "A.md",
          expected: sha256(readFileSync(join(root, "Other.md"))),
        },
      ],
    } as never);
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("quotes");
    rmSync(join(root, "Private/A.md"));
    rmSync(join(root, "A.md"));
    writer.records.db.exec("delete from versions; delete from change_ops");
    f.close();
    // Renamed in case alone: a.md's words kept at a.md, then a new note renamed from B.md's
    // other spelling to a.md (a case rename is a path of its own in the records).
    put("a.md", "# a\n\nThe robot hand learned to grasp the glass jar after many tries.\n");
    index.sync();
    f = await fingerprints();
    const at = join(root, "a.md");
    writer.write({
      path: "a.md",
      content: "# a\n\nNothing now.\n",
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    writer.change({
      kind: "move",
      author: "you",
      reason: "Moved",
      ops: [{ op: "move", from: "a.md", to: "Private/a.md", expected: sha256(readFileSync(at)) }],
    } as never);
    put("A.md", "# A\n\nA new note.\n");
    writer.records.db.exec("delete from versions where hash is null");
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed",
      ops: [
        {
          op: "move",
          from: "A.md",
          to: "a.md",
          expected: sha256(readFileSync(join(root, "A.md"))),
        },
      ],
    } as never);
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("quotes");
  });

  it("the latest save waiting for its checkpoint keeps how private it was as saved (Codex, pre-existing)", async () => {
    put("H.md", "# H\n\nSomething. #health\n");
    index.sync();
    const f = await fingerprints();
    const at = join(root, "H.md");
    // A new passage saved while #health is private; no checkpoint yet.
    writer.write({
      path: "H.md",
      content: "# H\n\nThe robot hand learned to grasp the glass jar after many tries. #health\n",
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    // The tag is no longer private: the note is public now, and its versions hold only the
    // earlier bytes.
    put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: []\n`);
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("quotes");
  });

  it("a change that makes a public note keeps its own side public (Codex recheck)", async () => {
    const f = await fingerprints();
    writer.change({
      kind: "keep",
      author: "you",
      reason: "Kept",
      ops: [
        {
          op: "create",
          path: "Kept.md",
          content: "# Kept\n\nThe robot hand learned to grasp the glass jar after many tries.\n",
        },
      ],
    } as never);
    index.sync();
    await refresh(f);
    expect(f.check(words)).toBe("ok");
  });

  it("a change that removed a private tag with the words has a private side before", async () => {
    put("B.md", "# B\n\nThe robot hand learned to grasp the glass jar after many tries #health.\n");
    index.sync();
    const f = await fingerprints();
    const at = join(root, "B.md");
    writer.change({
      kind: "edit",
      author: "you",
      reason: "Untagged",
      mayOpen: "typed",
      ops: [
        {
          op: "write",
          path: "B.md",
          content: "# B\n\nNothing now.\n",
          expected: sha256(readFileSync(at)),
        },
      ],
    } as never);
    // Only recent undo's change sides may catch it.
    writer.records.db.exec("delete from versions");
    index.sync();
    await refresh(f);
    expect(f.check("the robot hand learned to grasp the glass jar after many tries")).toBe(
      "quotes",
    );
  });

  it("a change recorded before its sides' privacy was kept counts as unknown", async () => {
    put("Links.md", "# Links\n\nThe robot hand learned to grasp the glass jar after many tries.\n");
    index.sync();
    const f = await fingerprints();
    const at = join(root, "Links.md");
    writer.change({
      kind: "rename",
      author: "you",
      reason: "Renamed",
      ops: [
        {
          op: "write",
          path: "Links.md",
          content: "# Links\n\nNothing now.\n",
          expected: sha256(readFileSync(at)),
        },
      ],
    } as never);
    writer.records.db.exec("update change_ops set before_privacy = null, after_privacy = null");
    index.sync();
    await refresh(f);
    expect(f.check("the robot hand learned to grasp the glass jar after many tries")).toBe(
      "quotes",
    );
  });

  it("a picture's earlier version in recent undo makes no fingerprints, as in the trash and history", async () => {
    // A moved-in Obsidian vault's pictures, read as text, made 11 million fingerprints and kept
    // the user's server from answering (21 October 2026). Bytes that are not text are not passages.
    const f = await fingerprints();
    const picture = (words: string) =>
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from(words),
      ]);
    writer.write({
      path: "Private/scan.png",
      content: picture("the second quarter numbers will be restated before the audit"),
      author: "you",
      expected: null,
      reason: "Added",
    });
    writer.write({
      path: "Private/scan.png",
      content: picture("nothing"),
      author: "you",
      expected: sha256(readFileSync(join(root, "Private/scan.png"))),
      reason: "Edited",
    });
    index.sync();
    await refresh(f);
    expect(f.check("the second quarter numbers will be restated before the audit")).toBe("ok");
    expect(f.check(PRIVATE)).toBe("quotes");
  });

  it("text as Pompom shows it, through links and properties, is caught (finding 6)", async () => {
    put(
      "Private/Shown.md",
      '---\nsummary: "the quiet harbour \\u0063losed early on stormy winter nights"\n---\n[one](https://example.com/x) two three four five six seven eight\n',
    );
    index.sync();
    const f = await fingerprints();
    expect(f.check("one two three four five six seven eight")).toBe("quotes");
    expect(f.check("the quiet harbour closed early on stormy winter nights")).toBe("quotes");
  });

  it("words copied from a private note's HTML, as shown, are caught (audit, 22 October 2026)", async () => {
    put(
      "Private/Shown.md",
      "<div>alpha <b>bravo</b> charlie <i>delta</i> echo <b>foxtrot</b> golf <i>hotel</i> &amp; india</div>\n",
    );
    index.sync();
    const f = await fingerprints();
    expect(f.check("alpha bravo charlie delta echo foxtrot golf hotel")).toBe("quotes");
    // A word split by a tag, and a named entity, read as shown.
    put(
      "Private/Split.md",
      "<p>the caf&eacute; on the corner sells al<b>pha</b> coffee every morning</p>\n",
    );
    index.sync();
    const g = await fingerprints();
    expect(g.check("the café on the corner sells alpha coffee every morning")).toBe("quotes");
  });

  it("a private text attachment is caught (finding 7)", async () => {
    put("Private/brief.txt", "The board will approve the merger with Northwind on Tuesday.\n");
    index.sync();
    const f = await fingerprints();
    expect(f.check("the board will approve the merger with Northwind on Tuesday")).toBe("quotes");
  });

  it("a damaged trash record holds the check, and its file counts as private (finding 8)", async () => {
    const f = await fingerprints();
    mkdirSync(join(root, ".trash", "20261008-090000-abcd", "files"), { recursive: true });
    writeFileSync(join(root, ".trash", "20261008-090000-abcd", "manifest.yaml"), "path: [broken");
    writeFileSync(
      join(root, ".trash", "20261008-090000-abcd", "files", "Lost.md"),
      "Meet the accountant at the bridge before the market opens tomorrow.\n",
    );
    await refresh(f);
    expect(f.ready).toBe(false);
    f.invalidate();
    // Still counted, and still held while its record is damaged.
    expect(f.check("meet the accountant at the bridge before the market opens")).toBe(
      "unavailable",
    );
  });

  it("text first written while resolving a merge is caught (finding 9)", async () => {
    const id = {
      GIT_AUTHOR_NAME: "x",
      GIT_AUTHOR_EMAIL: "x@x.invalid",
      GIT_COMMITTER_NAME: "x",
      GIT_COMMITTER_EMAIL: "x@x.invalid",
    };
    const main = git(["rev-parse", "main"]);
    const secret = spawnSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "The merge alone says the vault code is four four one nine.\n",
      encoding: "utf8",
    }).stdout.trim();
    const tmpIndex = join(dir, "merge-index");
    git(["read-tree", main], { GIT_INDEX_FILE: tmpIndex });
    git(["update-index", "--add", "--cacheinfo", `100644,${secret},Private/Merged.md`], {
      GIT_INDEX_FILE: tmpIndex,
    });
    const tree = git(["write-tree"], { GIT_INDEX_FILE: tmpIndex });
    const side = git(["commit-tree", `${main}^{tree}`, "-p", main, "-m", "side"], id);
    const merge = git(["commit-tree", tree, "-p", main, "-p", side, "-m", "merge"], id);
    // The text exists in neither parent; then it is replaced, so only history has it.
    const after = git(["commit-tree", `${main}^{tree}`, "-p", merge, "-m", "gone"], id);
    git(["update-ref", "refs/heads/main", after]);
    const f = await fingerprints();
    expect(f.check("the merge alone says the vault code is four four one nine")).toBe("quotes");
  });

  it("folds case fully: Straße matches STRASSE (finding 10)", async () => {
    put("Private/German.md", "Straße eins zwei drei vier fünf sechs sieben\n");
    index.sync();
    const f = await fingerprints();
    expect(f.check("STRASSE EINS ZWEI DREI VIER FÜNF SECHS SIEBEN")).toBe("quotes");
  });

  it("a check under an old key answers unavailable once the table is made again (finding 11)", async () => {
    const first = await fingerprints();
    const second = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    await refresh(second);
    expect(first.check("We should not ship the gripper before Friday")).toBe("unavailable");
    expect(second.check("We should not ship the gripper before Friday")).toBe("quotes");
    second.close();
  });
});

describe("after Codex's second look at 13C", () => {
  freshVault();
  it("covers headings as shown and attachment names (findings 6, 7)", async () => {
    put("Private/Heading.md", "# [one](https://example.com) two three four five six seven eight\n");
    put("Private/nine ten eleven twelve thirteen fourteen fifteen sixteen.txt", "short\n");
    index.sync();
    const f = await fingerprints();
    expect(f.check("one two three four five six seven eight")).toBe("quotes");
    expect(f.check("nine ten eleven twelve thirteen fourteen fifteen sixteen")).toBe("quotes");
  });

  it("folds ẞ and ß alike, and keeps dotless ı apart from i (finding 10)", async () => {
    put(
      "Private/Fold.md",
      "ẞ one two three four five six seven\n\nıstanbul one two three four five six seven\n",
    );
    index.sync();
    const f = await fingerprints();
    expect(f.check("ß one two three four five six seven")).toBe("quotes");
    expect(f.check("SS ONE TWO THREE FOUR FIVE SIX SEVEN")).toBe("quotes");
    expect(f.check("istanbul one two three four five six seven")).toBe("ok");
  });

  it("the same stored text under two names keeps both titles (finding 5)", async () => {
    const f = await fingerprints();
    for (const name of [
      "alpha beta gamma delta epsilon zeta eta theta",
      "iota kappa lambda mu nu xi omicron pi",
    ]) {
      writer.write({
        path: `Private/${name}.md`,
        content: "same\n",
        author: "you",
        expected: null,
        reason: "New",
      });
      writer.write({
        path: `Private/${name}.md`,
        content: "changed\n",
        author: "you",
        expected: sha256(readFileSync(join(root, `Private/${name}.md`))),
        reason: "Edited",
      });
    }
    index.sync();
    await refresh(f);
    expect(f.check("alpha beta gamma delta epsilon zeta eta theta")).toBe("quotes");
    expect(f.check("iota kappa lambda mu nu xi omicron pi")).toBe("quotes");
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "a private note whose folder cannot be entered holds the check (finding 3)",
    async () => {
      const f = await fingerprints();
      chmodSync(join(root, "Private"), 0o000);
      try {
        await refresh(f);
        expect(f.ready).toBe(false);
        expect(f.lastingHold).toBe(true);
      } finally {
        chmodSync(join(root, "Private"), 0o755);
      }
    },
  );

  it("something other than a folder where the trash should be holds the check (finding 8)", async () => {
    writeFileSync(join(root, ".trash"), "not a folder");
    const f = await fingerprints();
    expect(f.ready).toBe(false);
  });
});

// Mutation testing (recorded in a private test report) found these rules unguarded.
describe("what mutation testing found unguarded", () => {
  freshVault();
  const vaultNow = () => new Vault(root);
  /** An update with only the notes: no trash records, no recent undo, no history. */
  const notesOnly = (f: QuoteFingerprints, vault: Vault = vaultNow()) => f.update({ vault, index });
  const open = (k: KeyStore = keys()) =>
    QuoteFingerprints.open({ vault: vaultNow(), vaultId: VAULT_ID, cacheDir: cache, keychain: k });
  const EIGHT = "one two three four five six seven eight";

  it("tokens: final sigma folds to sigma, nothing is no tokens, a window joins with a mark", () => {
    expect(tokens("λόγος")).toEqual(["λόγοσ"]);
    expect(tokens("!! …")).toEqual([]);
    expect(windows(EIGHT)).toEqual([EIGHT.split(" ").join("\u0001")]);
  });

  it("the key is made once, kept, and refused when the Keychain will not keep it", async () => {
    const k = keys();
    (await open(k)).close();
    const first = k.store.get(`quote-key.${VAULT_ID}`);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    (await open(k)).close();
    expect(k.store.get(`quote-key.${VAULT_ID}`)).toBe(first);
    // Something that is not a key is replaced.
    k.store.set(`quote-key.${VAULT_ID}`, "not a key");
    (await open(k)).close();
    expect(k.store.get(`quote-key.${VAULT_ID}`)).toMatch(/^[0-9a-f]{64}$/);
    // A Keychain that gives back something else than what it was given.
    for (const kept of [
      () => null,
      (s: string) => `x${s}`,
      (s: string) => `${s}x`,
      (s: string) => s.slice(0, 1),
      () => "g".repeat(64),
    ]) {
      const store = new Map<string, string>();
      const odd: KeyStore = {
        get: async (a) => store.get(a) ?? null,
        set: async (a, s) => {
          const v = kept(String(s));
          if (v !== null) store.set(a, v);
        },
      };
      await expect(open(odd)).rejects.toThrow("The quotation key could not be kept.");
    }
  });

  it("says why it is not ready, in fixed words, and nothing once it is", async () => {
    const f = await open();
    fp = f;
    expect(f.notReadyBecause).toEqual(["not updated yet"]);
    await refresh(f);
    expect(f.notReadyBecause).toEqual([]);
    index.db.prepare("update meta set v = '0' where k = 'complete'").run();
    await refresh(f);
    expect(f.ready).toBe(false);
    expect(f.notReadyBecause).toEqual(["index not complete"]);
    index.db.prepare("update meta set v = '1' where k = 'complete'").run();
    await f.update({ vault: vaultNow(), index, records: writer.records, history: "unavailable" });
    expect(f.notReadyBecause).toEqual(["history is unavailable"]);
  });

  it("is not ready while an update runs, and an update overtaken by a change is not ready", async () => {
    const f = await fingerprints();
    expect(f.ready).toBe(true);
    const a = refresh(f);
    expect(f.ready).toBe(false);
    f.invalidate();
    const b = refresh(f);
    await a;
    expect(f.ready).toBe(false);
    await b;
  });

  it("closed, it no longer answers for the vault, unless another set has opened since", async () => {
    const f = await fingerprints();
    f.close();
    fp = undefined;
    expect(checkQuote(new Vault(root).root, PRIVATE)).toBe("unavailable");
    expect(() => f.check(PRIVATE)).toThrow();
    const k = keys();
    const older = await open(k);
    const newer = await open(k);
    fp = newer;
    await refresh(newer);
    older.close();
    expect(checkQuote(new Vault(root).root, PRIVATE)).toBe("quotes");
  });

  it("a table whose key record is gone answers unavailable", async () => {
    const f = await fingerprints();
    const Db = (await import("better-sqlite3")).default;
    const db = new Db(join(cache, "quotes.db"));
    db.prepare("delete from meta where k = 'key'").run();
    db.close();
    expect(f.check(PRIVATE)).toBe("unavailable");
  });

  it("fingerprints made under another tokeniser are made again", async () => {
    const k = keys();
    const f = await fingerprints(k);
    f.close();
    fp = undefined;
    const Db = (await import("better-sqlite3")).default;
    const db = new Db(join(cache, "quotes.db"));
    db.prepare("update meta set v = 'older' where k = 'normalisation'").run();
    db.prepare("delete from prints").run();
    db.close();
    const again = await fingerprints(k);
    expect(again.check(PRIVATE)).toBe("quotes");
  });

  it("an update without recent undo or history covers the notes alone", async () => {
    const f = await open();
    fp = f;
    await notesOnly(f);
    expect(f.ready).toBe(true);
    expect(f.check(PRIVATE)).toBe("quotes");
  });

  it("text that is no longer private, or no longer there, is let through", async () => {
    const f = await open();
    fp = f;
    await notesOnly(f);
    const slept = "why slept badly after the long flight to Shanghai";
    expect(f.check(slept)).toBe("quotes");
    put("Sleep.md", "Slept badly after the long flight to Shanghai last week.\n");
    put("Private/Plan.md", "# Plan\n\nNothing secret is left in this plan now, said nobody.\n");
    index.sync();
    await notesOnly(f);
    expect(f.check(slept)).toBe("ok");
    expect(f.check(PRIVATE)).toBe("ok");
    expect(f.check("Nothing secret is left in this plan now, said nobody")).toBe("quotes");
  });

  it("a note the index holds back is covered, a public text attachment is not, one used only by private notes is", async () => {
    put("Broken.md", "The failed note holds a sentence of eight plain words.\n");
    put("Notes.txt", "A public text file holds a sentence of eight words.\n");
    put("Attachments/secret.txt", "A text file only a private note uses holds these words.\n");
    put("Private/Uses.md", "![[secret.txt]]\n");
    index.sync();
    // Held back by the index: not yet read again, so not known to be public.
    index.db.prepare("insert into held values ('Broken.md')").run();
    const f = await open();
    fp = f;
    await notesOnly(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check("The failed note holds a sentence of eight plain words")).toBe("quotes");
    expect(f.check("A public text file holds a sentence of eight words")).toBe("ok");
    expect(f.check("A text file only a private note uses holds these words")).toBe("quotes");
  });

  it("a text file is read as stored and by its name without its ending; a note also as shown", async () => {
    put("Private/ant bee cat dog eel fox gnu.hen.txt", "x\n");
    put("Private/Links.txt", "alpha bravo charlie delta [echo](http://u) foxtrot golf hotel\n");
    put("Private/Page.html", "<p>al<b>pha</b> one two three four five six seven</p>\n");
    put(
      "Private/Url.md",
      "[here](https://nine.ten/eleven/twelve/thirteen/fourteen/fifteen/sixteen)\n",
    );
    put(
      "Private/Shown.md",
      "# kilo lima mike [november](http://x)\n\n## oscar [papa](http://y) quebec romeo\n\nsierra tango uniform [victor](http://z)\n\nwhiskey [xray](http://w) yankee zulu\n",
    );
    put("Private/Name one two three.md", "---\naliases: [four five six seven eight]\n---\nx\n");
    put("Scan.md.png", "india juliet kilo lima mike november oscar papa\n");
    index.sync();
    const f = await open();
    fp = f;
    await notesOnly(f);
    expect(f.check("ant bee cat dog eel fox gnu hen")).toBe("quotes");
    expect(f.check("bee cat dog eel fox gnu hen txt")).toBe("ok");
    // A text file is not read as Markdown: the link's address stays between its words.
    expect(f.check("alpha bravo charlie delta echo foxtrot golf hotel")).toBe("ok");
    expect(f.check("alpha one two three four five six seven")).toBe("quotes");
    // A note's words as stored count, though they show only as a link.
    expect(f.check("https nine ten eleven twelve thirteen fourteen fifteen")).toBe("quotes");
    // Headings, paragraphs, and the title with its aliases, each as shown, one per line.
    expect(f.check("kilo lima mike november oscar papa quebec romeo")).toBe("quotes");
    expect(f.check("sierra tango uniform victor whiskey xray yankee zulu")).toBe("quotes");
    expect(f.check("name one two three four five six seven")).toBe("quotes");
    // A picture, whatever its name says, has no text yet.
    expect(f.check("india juliet kilo lima mike november oscar papa")).toBe("ok");
  });

  it("a file read or looked at by an update that fails holds the check; one gone meanwhile does not", async () => {
    const f = await open();
    fp = f;
    const failing = (code: string, what: "readBytes" | "resolve") => {
      const v = vaultNow();
      const real = v[what].bind(v);
      v[what] = ((path: string) => {
        if (path === "Private/Plan.md")
          throw Object.assign(new Error(code), { code }) as NodeJS.ErrnoException;
        return real(path);
      }) as never;
      return v;
    };
    await notesOnly(f, failing("EACCES", "readBytes"));
    expect(f.notReadyBecause).toEqual(["a file could not be read"]);
    await notesOnly(f, failing("ENOENT", "readBytes"));
    expect(f.ready).toBe(true);
    await notesOnly(f, failing("EACCES", "resolve"));
    expect(f.notReadyBecause).toEqual(["a file could not be looked at"]);
    await notesOnly(f, failing("ENOENT", "resolve"));
    expect(f.ready).toBe(true);
  });

  it("an index behind the disk holds the check, by size or by time, and what is on disk is covered", async () => {
    const { utimesSync, statSync } = await import("node:fs");
    const f = await open();
    fp = f;
    await notesOnly(f);
    const at = join(root, "Private/Plan.md");
    const was = statSync(at);
    // Another size, the same time.
    put("Private/Plan.md", "# Plan\n\nThe new plan is to wait for the second batch of motors.\n");
    utimesSync(at, was.atime, was.mtime);
    await notesOnly(f);
    expect(f.notReadyBecause).toEqual(["the index is behind the disk"]);
    index.sync();
    await notesOnly(f);
    expect(f.ready).toBe(true);
    // Covered as it is now, though its old text had been covered already.
    expect(f.check("The new plan is to wait for the second batch of motors")).toBe("quotes");
    // The same size, another time.
    put("Private/Plan.md", "# Plan\n\nThe old plan is to wait for the second batch of motors.\n");
    utimesSync(at, was.atime, new Date(was.mtimeMs + 5000));
    await notesOnly(f);
    expect(f.notReadyBecause).toEqual(["the index is behind the disk"]);
  });

  it("a saved version that cannot be read holds the check", async () => {
    const f = await open();
    fp = f;
    const records = {
      storedTexts: () => [
        { kind: "version" as const, path: "Private/Gone.md", hash: "0".repeat(64) },
      ],
      blob: () => {
        throw new Error("gone");
      },
    } as unknown as NonNullable<Parameters<QuoteFingerprints["update"]>[0]["records"]>;
    await f.update({ vault: vaultNow(), index, records });
    expect(f.notReadyBecause).toEqual(["a recent save could not be read"]);
  });

  it("records that will not hold still hold the check, and the next update reads them", async () => {
    const f = await fingerprints();
    await save("Private/Moving.md", "words that arrive while the records move\n");
    await history.flushChanges();
    const facts = vi.spyOn(history.privacy, "versionFacts");
    facts.mockRejectedValueOnce(new RecordsUnsettled());
    await f.update({ vault: vaultNow(), index, history });
    expect(f.notReadyBecause).toEqual(["history could not be read to its tip"]);
    await f.update({ vault: vaultNow(), index, history });
    expect(f.ready).toBe(true);
    expect(facts.mock.calls.length).toBeGreaterThan(1);
  });

  it("history that cannot be read to its tip, or a past version that cannot be read, holds the check", async () => {
    const f = await fingerprints();
    const lying = {
      git: history.git,
      privacy: history.privacy,
      tip: async () => "0".repeat(40),
    } as unknown as VaultHistory;
    await f.update({ vault: vaultNow(), index, history: lying });
    expect(f.notReadyBecause).toEqual(["history could not be read to its tip"]);
    const tip = (await history.tip()) as string;
    const failingDiff = {
      git: {
        run: async (args: string[]) =>
          args[0] === "rev-list"
            ? { code: 0, out: Buffer.from(`${"1".repeat(40)}\n`) }
            : { code: 128, out: Buffer.alloc(0) },
      },
      privacy: history.privacy,
      tip: async () => tip,
    } as unknown as VaultHistory;
    await f.update({ vault: vaultNow(), index, history: failingDiff });
    expect(f.notReadyBecause).toContain("history could not be read to its tip");
    const empty = { git: history.git, privacy: history.privacy, tip: async () => undefined };
    await f.update({ vault: vaultNow(), index, history: empty as unknown as VaultHistory });
    expect(f.ready).toBe(true);
    // A past version listed, whose text git no longer has.
    const Db = (await import("better-sqlite3")).default;
    const db = new Db(join(cache, "quotes.db"));
    db.prepare(
      "insert into versions values (?, 'Private/Lost.md', 'private', null, null, 'private')",
    ).run("2".repeat(40));
    db.close();
    await refresh(f);
    expect(f.notReadyBecause).toEqual(["a past version could not be read"]);
  });

  it("a commit whose privacy record is still being written is not judged until it is", async () => {
    const NEW = "Nothing of the earlier sentence about friction is left in this one.";
    await save("Public.md", `# Public\n\n${NEW}\n`);
    index.sync();
    const tip = (await history.tip()) as string;
    // The moments after the branch has moved and before the commit's record is written (a minute
    // or more when the commit saved 100,000 notes): Pompom's marks for it are kept, and no record
    // reads yet.
    writer.records.setPrivacyPending(tip, new Map([["", "public"]]));
    const real = history.privacy;
    const privacy = new Proxy(real, {
      get(target, key) {
        if (key === "read") return async (c: string) => (c === tip ? null : real.read(c));
        if (key === "has") return async (c: string) => (c === tip ? false : real.has(c));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const writing = { git: history.git, privacy, tip: () => history.tip() };
    const f = await open();
    fp = f;
    await f.update({
      vault: vaultNow(),
      index,
      records: writer.records,
      history: writing as unknown as VaultHistory,
    });
    // Held, and nothing of the commit kept: judged then, its versions would count as unknown for
    // good, and the public note's own words would be refused from then on.
    expect(f.notReadyBecause).toEqual(["history could not be read to its tip"]);
    // The record written (the marks may outlive it, as after a record filled in late): judged as
    // recorded, public then and now.
    await refresh(f);
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(NEW)).toBe("ok");
    expect(f.check(PRIVATE)).toBe("quotes");
  });

  it("a commit with marks kept and a record that cannot be read is judged, not held for good (Codex review)", async () => {
    const NEW = "Nothing of the earlier sentence about friction is left in this one.";
    await save("Public.md", `# Public\n\n${NEW}\n`);
    index.sync();
    const tip = (await history.tip()) as string;
    // Marks left behind, and a record there that does not read (malformed): it will never read,
    // so waiting for it would hold the check for good.
    writer.records.setPrivacyPending(tip, new Map([["", "public"]]));
    const real = history.privacy;
    const privacy = new Proxy(real, {
      get(target, key) {
        if (key === "read") return async (c: string) => (c === tip ? null : real.read(c));
        if (key === "has") return async (c: string) => (c === tip ? true : real.has(c));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const broken = { git: history.git, privacy, tip: () => history.tip() };
    const f = await open();
    fp = f;
    await f.update({
      vault: vaultNow(),
      index,
      records: writer.records,
      history: broken as unknown as VaultHistory,
    });
    // Judged as unknown, as a commit with no record is: ready, and the private note still refused.
    expect(f.notReadyBecause).toEqual([]);
    expect(f.check(PRIVATE)).toBe("quotes");
    expect(f.check("one two three four five six seven eight nine")).toBe("ok");
  });

  it("the key changed while an update ran: not ready", async () => {
    const f = await open();
    fp = f;
    const running = refresh(f);
    const other = await open(keys());
    await running;
    expect(f.notReadyBecause).toContain("the key changed");
    other.close();
  });

  it("a key changed after a finished update: a lasting hold at the next check (Codex review)", async () => {
    const f = await open();
    fp = f;
    await refresh(f);
    const other = await open(keys());
    expect(f.check("one two three four five six seven eight")).toBe("unavailable");
    expect(f.lastingHold).toBe(true);
    other.close();
  });

  it("made again under another key: a lasting hold, so Ask says so at once (ask-check part 3)", async () => {
    const f = await open();
    fp = f;
    const other = await open(keys());
    await refresh(f);
    expect(f.notReadyBecause).toEqual(["the key changed"]);
    expect(f.lastingHold).toBe(true);
    other.close();
  });

  it("an old version of a note that is public now, moved since, is not covered", async () => {
    const f = await fingerprints();
    await save("Public.md", "# Public\n\nNothing about friction now.\n");
    writer.change({
      kind: "move",
      author: "you",
      reason: "Renamed",
      ops: [
        {
          op: "move",
          from: "Public.md",
          to: "Moved.md",
          expected: sha256(readFileSync(join(root, "Public.md"))),
        },
      ],
    } as never);
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    index.sync();
    // History alone: recent undo still holds the old text under a path no longer in the index.
    await f.update({ vault: vaultNow(), index, history });
    expect(f.ready).toBe(true);
    expect(f.check("The gripper friction was halved in simulation last spring")).toBe("ok");
  });
});

describe("what mutation testing found unguarded, in the trash and through note ids", () => {
  freshVault();
  const vaultNow = () => new Vault(root);

  it("a public note in the trash is let through, a private text file in it is caught", async () => {
    put("Private/Notes.txt", "The private text file says the lathe goes to Margaret in May.\n");
    index.sync();
    const f = await fingerprints();
    for (const [path, isPrivate] of [
      ["Public.md", false],
      ["Private/Notes.txt", true],
    ] as const) {
      const { ops } = trashOps(writer, path, { now: clock, author: "you", private: isPrivate });
      writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    }
    index.sync();
    await f.update({ vault: vaultNow(), index });
    expect(f.ready).toBe(true);
    expect(f.check("The gripper friction was halved in simulation last spring")).toBe("ok");
    expect(f.check("The private text file says the lathe goes to Margaret in May")).toBe("quotes");
  });

  it("a trash record whose files cannot be listed holds the check", async () => {
    const f = await fingerprints();
    const record = join(root, ".trash", "broken-record");
    mkdirSync(record, { recursive: true });
    writeFileSync(join(record, "manifest.yaml"), "path: Gone.md\nprivate: true\n");
    writeFileSync(join(record, "files"), "not a folder");
    await f.update({ vault: vaultNow(), index });
    expect(f.notReadyBecause).toEqual(["the trash could not be read"]);
  });

  it("an old version of a public note followed by its id after a move outside Pompom is not covered", async () => {
    await save(
      "Ided.md",
      "---\nid: n1\n---\n# Ided\n\nThe crane arm was painted a dull green in the yard.\n",
    );
    index.sync();
    const f = await fingerprints();
    await save("Ided.md", "---\nid: n1\n---\n# Ided\n\nRepainted.\n");
    const { renameSync } = await import("node:fs");
    renameSync(join(root, "Ided.md"), join(root, "Elsewhere.md"));
    clock += SESSION_IDLE_MS + 1000;
    await history.outside(["Ided.md", "Elsewhere.md"]);
    index.sync();
    await f.update({ vault: vaultNow(), index, history });
    expect(f.ready).toBe(true);
    expect(f.check("The crane arm was painted a dull green in the yard")).toBe("ok");
    // Two notes with one id: where it lives now cannot be told, so its old versions are unknown.
    put("Twin.md", "---\nid: n1\n---\nTwin.\n");
    index.sync();
    await f.update({ vault: vaultNow(), index, history });
    expect(f.check("The crane arm was painted a dull green in the yard")).toBe("quotes");
  });
});

describe("the first update over a large history", () => {
  freshVault();
  it("reads each commit's privacy record once, not once for every file it saved", async () => {
    // Many notes saved in one commit, as the first commit of an imported vault is: the record of
    // that commit was read again for each file (two git processes each), so 10,000 notes took
    // minutes before Ask could answer (the Ask bench, 31 October 2026).
    for (let i = 0; i < 60; i++)
      writer.write({
        path: `Many/Note ${i}.md`,
        content: `# Note ${i}\n\nThe grey heron stood by the lake for note ${i} every quiet morning. #health\n`,
        author: "you",
        expected: null,
        reason: "Edited",
      });
    clock += SESSION_IDLE_MS + 1000;
    await history.flushDue();
    index.sync();
    const run = vi.spyOn(history.git, "run");
    const f = await fingerprints();
    const reads = run.mock.calls.filter(
      ([args]) => args[0] === "cat-file" || args[0] === "rev-parse",
    );
    run.mockRestore();
    expect(f.ready).toBe(true);
    // A few per commit, whatever the number of files in it.
    expect(reads.length).toBeLessThan(30);
    // And what it found is unchanged: a private note's past words are still caught.
    expect(f.check("The grey heron stood by the lake for note 7 every quiet morning")).toBe(
      "quotes",
    );
  });
});

describe("reading past versions in one batch", () => {
  freshVault();
  it("reads a path with spaces, says a missing one is missing, and stays in step after it", async () => {
    await save("Two words/A note 中文.md", "Kept as it was.\n");
    const tip = git(["rev-parse", "HEAD"]);
    const reader = await history.git.objectReader();
    try {
      expect((await reader.getAt(tip, "Two words/No such note.md"))?.bytes).toBeUndefined();
      expect((await reader.getAt(tip, "Two words/A note 中文.md"))?.bytes.toString()).toBe(
        "Kept as it was.\n",
      );
      await expect(reader.getAt(tip, "Line\nbreak.md")).rejects.toThrow();
      expect((await reader.getAt(tip, "Public.md"))?.type).toBe("blob");
    } finally {
      await reader.close();
    }
  });
});

describe("files opened from outside the vault (Any Markdown file, decision 6)", () => {
  readOnlyVault();
  /** Grants are kept by a vault id of the grants' own form. */
  const GRANTS_VAULT = "0123456789abcdef";
  const OPENED = "The launch checklist says to rotate every deploy key before the demo.";
  let outside: string;
  let grants: typeof import("../opened/grants.ts");
  let cover: typeof import("../opened/quote-sources.ts");
  let own: import("../opened/places.ts").OwnPlaces;
  let look: Parameters<typeof import("../opened/quote-sources.ts").openedCover>[2];

  beforeEach(async () => {
    look = undefined;
    grants = await import("../opened/grants.ts");
    cover = await import("../opened/quote-sources.ts");
    process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
    const { realpathSync } = await import("node:fs");
    const { userInfo } = await import("node:os");
    outside = join(realpathSync(dir), "project");
    mkdirSync(join(outside, "docs"), { recursive: true });
    writeFileSync(join(outside, "README.md"), `# Project\n\n${OPENED}\n`);
    writeFileSync(
      join(outside, "docs", "Guide.md"),
      "# Guide\n\nNothing secret in this guide at all, really.\n",
    );
    const real = realpathSync(dir);
    own = {
      home: realpathSync(userInfo().homedir),
      vault: realpathSync(root),
      cache: join(real, "cache"),
      machine: join(real, "machine"),
      backups: join(real, "Pompom Backups"),
      drop: join(real, "drop"),
    };
  });
  afterEach(() => {
    process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
  });

  const grant = (path: string, kind: "file" | "folder" = "folder") =>
    grants.makeGrant(GRANTS_VAULT, { kind, path, by: "cli" }).grant;
  const opened = () => ({
    revision: () => grants.readRevision(GRANTS_VAULT),
    cover: () => cover.openedCover(GRANTS_VAULT, own, look),
  });
  const refreshAll = (f: QuoteFingerprints) =>
    f.update({ vault: new Vault(root), index, records: writer.records, history, opened: opened() });
  async function withOpened() {
    fp = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    await refreshAll(fp);
    return fp;
  }
  const COPIED = "Remember: rotate every deploy key before the demo, the launch checklist says";
  it("finds eight tokens of an opened file as opened, and other words as ok", async () => {
    grant(outside);
    const f = await withOpened();
    expect(f.ready).toBe(true);
    expect(f.check("the launch checklist says to rotate every deploy key")).toBe("opened");
    expect(f.check("What does the checklist say about keys?")).toBe("ok");
    // A file grant alone counts as much as a folder.
    expect(f.check(COPIED)).toBe("ok");
  });

  it("covers a file grant, and a file the folder's .gitignore leaves out of the panel", async () => {
    writeFileSync(join(outside, ".gitignore"), "drafts/\n");
    mkdirSync(join(outside, "drafts"));
    writeFileSync(
      join(outside, "drafts", "Draft.md"),
      "one two three four five six seven eight nine\n",
    );
    grant(join(outside, "docs", "Guide.md"), "file");
    grant(outside);
    const f = await withOpened();
    expect(f.check("nothing secret in this guide at all really")).toBe("opened");
    expect(f.check("one two three four five six seven eight")).toBe("opened");
  });

  it("a passage both private and in an opened file is refused as private", async () => {
    writeFileSync(join(outside, "Copy.md"), `${PRIVATE}\n`);
    grant(outside);
    const f = await withOpened();
    expect(f.check(PRIVATE)).toBe("quotes");
    // Order does not matter: the private window comes after an opened-only one.
    expect(f.check(`${OPENED} ${PRIVATE}`)).toBe("quotes");
  });

  it("allowed again once the grant is closed: its windows go at once, and the check holds until updated", async () => {
    const g = grant(outside);
    const f = await withOpened();
    expect(f.check(OPENED)).toBe("opened");
    let asked = 0;
    f.onStale = () => asked++;
    grants.closeGrant(GRANTS_VAULT, g.id);
    QuoteFingerprints.forgetOpened(cache, g.id);
    // Never the opened words for a file no longer reached: held, and an update asked for.
    expect(f.check(OPENED)).toBe("unavailable");
    expect(asked).toBe(1);
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(join(cache, "quotes.db"), { readonly: true });
    const left = db
      .prepare("select count(*) as n from print_sources where src like ?")
      .get(`opened:${g.id}:%`) as { n: number };
    db.close();
    expect(left.n).toBe(0);
    await refreshAll(f);
    expect(f.ready).toBe(true);
    expect(f.check(OPENED)).toBe("ok");
  });

  it("a grant made after the update holds the check until an update covers it", async () => {
    const f = await withOpened();
    expect(f.check(OPENED)).toBe("ok");
    grant(outside);
    expect(f.check(OPENED)).toBe("unavailable");
    await refreshAll(f);
    expect(f.check(OPENED)).toBe("opened");
  });

  it("an old listing of opened files holds the check and asks for an update, so another app's change is taken in", async () => {
    grant(outside);
    const f = await withOpened();
    let asked = 0;
    f.onStale = () => asked++;
    expect(f.check("hello")).toBe("ok");
    expect(asked).toBe(0);
    writeFileSync(
      join(outside, "README.md"),
      "# Project\n\nAnother app wrote this sentence about seven green herons today.\n",
    );
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    try {
      // Never answered from the old listing (Codex review 2): held until the update.
      expect(f.check("hello")).toBe("unavailable");
      expect(asked).toBe(1);
      await refreshAll(f);
      expect(f.check("another app wrote this sentence about seven green herons")).toBe("opened");
    } finally {
      later.mockRestore();
    }
  });

  it("an opened file changed holds the check, and an update overtaken by a change is not ready", async () => {
    grant(outside);
    const f = await withOpened();
    writeFileSync(
      join(outside, "README.md"),
      "# Project\n\nA brand new sentence about the purple kites over the bay.\n",
    );
    f.invalidateOpened();
    expect(f.check("hello")).toBe("unavailable");
    const running = refreshAll(f);
    f.invalidateOpened();
    await running;
    expect(f.ready).toBe(false);
    await refreshAll(f);
    expect(f.ready).toBe(true);
    expect(f.check("a brand new sentence about the purple kites over")).toBe("opened");
    expect(f.check(OPENED)).toBe("ok");
  });

  it("never reads a file the grant does not reach: a link leading out", async () => {
    const secret = join(dir, "elsewhere");
    mkdirSync(secret);
    writeFileSync(
      join(secret, "Out.md"),
      "alpha bravo charlie delta echo foxtrot golf hotel india\n",
    );
    const { symlinkSync } = await import("node:fs");
    symlinkSync(join(secret, "Out.md"), join(outside, "Out.md"));
    symlinkSync(secret, join(outside, "linked"));
    grant(outside);
    const f = await withOpened();
    expect(f.ready).toBe(true);
    expect(f.check("alpha bravo charlie delta echo foxtrot golf hotel")).toBe("ok");
    // And through the source list itself: no source names them.
    expect(
      cover
        .openedCover(GRANTS_VAULT, own)
        .sources.map((s) => s.name)
        .sort(),
    ).toEqual(["README.md", "docs/Guide.md"]);
  });

  it("an opened file ending .markdown counts as shown too, its links read as words (Codex review 2)", async () => {
    writeFileSync(
      join(outside, "Notes.markdown"),
      "# Notes\n\nalpha [bravo](https://example.com/zz) charlie delta echo foxtrot golf hotel\n",
    );
    grant(outside);
    const f = await withOpened();
    expect(f.ready).toBe(true);
    // Only the page's words hold this run: the link's address breaks it in the text as stored.
    expect(f.check("alpha bravo charlie delta echo foxtrot golf hotel")).toBe("opened");
  });

  it("a .markdown file fingerprinted before every Markdown ending was read as shown is read again (Codex review 3)", async () => {
    writeFileSync(
      join(outside, "Notes.markdown"),
      "# Notes\n\nalpha [bravo](https://example.com/zz) charlie delta echo foxtrot golf hotel\n",
    );
    grant(outside);
    // One Keychain throughout: another key would make the table again anyway.
    const kc = keys();
    const openFp = async () => {
      fp = await QuoteFingerprints.open({
        vault: new Vault(root),
        vaultId: VAULT_ID,
        cacheDir: cache,
        keychain: kc,
      });
      await refreshAll(fp);
      return fp;
    };
    (await openFp()).close();
    // The table as the version before left it: no windows for the page's words, the file's size
    // and time kept, so an update alone would not read it again.
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(join(cache, "quotes.db"));
    db.prepare("delete from prints where s in (select id from print_sources where src like ?)").run(
      "opened:%:Notes.markdown",
    );
    db.prepare("update meta set v = '7' where k = 'normalisation'").run();
    db.close();
    const f = await openFp();
    expect(f.check("alpha bravo charlie delta echo foxtrot golf hotel")).toBe("opened");
  });

  // A cloud file with a size and no blocks: on a Mac only (macOS's flags decide).
  describe.runIf(process.platform === "darwin")("a cloud file with no blocks on disk", () => {
    const SF_DATALESS = 0x40000000;
    let inDrive: string;
    let file: string;
    const noBlocks = async (flagsOfMany: (reals: string[]) => Map<string, number>) => {
      const { lstatSync } = await import("node:fs");
      look = {
        flagsOfMany,
        lstat: (path) => Object.assign(lstatSync(path), { blocks: path === file ? 0 : 8 }),
      };
    };
    // macOS guards iCloud Drive: a grant there comes from Finder, never the command line.
    const fromFinder = () =>
      grants.makeGrant(GRANTS_VAULT, { kind: "folder", path: inDrive, by: "finder" });
    beforeEach(() => {
      own = { ...own, home: join(own.backups, "..") };
      inDrive = join(own.home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Project");
      mkdirSync(inDrive, { recursive: true });
      file = join(inDrive, "Compressed.md");
      writeFileSync(file, `# Compressed\n\n${OPENED}\n`);
    });

    it("is covered when macOS has it here, compressed", async () => {
      await noBlocks((reals) => new Map(reals.map((r) => [r, 0x20])));
      fromFinder();
      const f = await withOpened();
      expect(f.ready).toBe(true);
      expect(f.check(OPENED)).toBe("opened");
    });

    it("is not read when its contents are still in the cloud", async () => {
      await noBlocks((reals) => new Map(reals.map((r) => [r, SF_DATALESS])));
      fromFinder();
      const f = await withOpened();
      expect(f.ready).toBe(true);
      expect(f.check(OPENED)).toBe("ok");
    });

    it("holds the check when macOS cannot say which it is", async () => {
      await noBlocks(() => new Map());
      fromFinder();
      const f = await withOpened();
      expect(f.ready).toBe(false);
      expect(f.check(OPENED)).toBe("unavailable");
    });

    it("does not hold for a file gone since the folder was listed", async () => {
      const { lstatSync, rmSync } = await import("node:fs");
      look = {
        flagsOfMany: () => new Map(),
        lstat: (path) => {
          const st = Object.assign(lstatSync(path), { blocks: path === file ? 0 : 8 });
          if (path === file) rmSync(file);
          return st;
        },
      };
      fromFinder();
      const f = await withOpened();
      expect(f.ready).toBe(true);
    });
  });

  // This fixture needs POSIX permission bits; Windows uses access lists.
  it.skipIf(process.platform === "win32")(
    "an opened folder that cannot be read whole holds the check (Codex review 2)",
    async () => {
      mkdirSync(join(outside, "hidden-names"));
      writeFileSync(join(outside, "hidden-names", "Inner.md"), "# Inner\n");
      const { chmodSync } = await import("node:fs");
      chmodSync(join(outside, "hidden-names"), 0o300);
      try {
        grant(outside);
        const f = await withOpened();
        expect(f.ready).toBe(false);
        expect(f.notReadyBecause).toContain("an opened folder could not be read whole");
        expect(f.check("hello")).toBe("unavailable");
      } finally {
        chmodSync(join(outside, "hidden-names"), 0o700);
      }
    },
  );

  it("a grant closed while an update runs does not get its passages back (Codex review 2)", async () => {
    const g = grant(outside);
    const f = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    fp = f;
    await f.update({
      vault: new Vault(root),
      index,
      records: writer.records,
      history,
      opened: {
        revision: () => grants.readRevision(GRANTS_VAULT),
        // Listed, then closed before any of its files is read and kept.
        cover: () => {
          const listed = cover.openedCover(GRANTS_VAULT, own);
          grants.closeGrant(GRANTS_VAULT, g.id);
          QuoteFingerprints.forgetOpened(cache, g.id);
          return listed;
        },
      },
    });
    expect(f.ready).toBe(false);
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(join(cache, "quotes.db"), { readonly: true });
    const left = db
      .prepare(
        "select count(*) as n from prints where s in (select id from print_sources where src like ?)",
      )
      .get(`opened:${g.id}:%`) as { n: number };
    db.close();
    expect(left.n).toBe(0);
  });

  it("above the cap the check is not ready, never a partial cover", async () => {
    grant(outside);
    const f = await QuoteFingerprints.open({
      vault: new Vault(root),
      vaultId: VAULT_ID,
      cacheDir: cache,
      keychain: keys(),
    });
    fp = f;
    await f.update({
      vault: new Vault(root),
      index,
      records: writer.records,
      history,
      opened: {
        revision: () => grants.readRevision(GRANTS_VAULT),
        cover: () => ({
          ...cover.openedCover(GRANTS_VAULT, own),
          why: ["too many opened files to cover"],
        }),
      },
    });
    expect(f.ready).toBe(false);
    expect(f.notReadyBecause).toContain("too many opened files to cover");
  });
});

describe("notes removed together (trash plan, version 3)", () => {
  freshVault();
  const entryOf = (path: string, isPrivate: boolean) => ({
    path,
    hash: sha256(readFileSync(join(root, path))),
    private: isPrivate,
  });

  it("a public group at the top of the vault holds nothing; its private note is caught", async () => {
    put("Other.md", "The second public note says the bench is painted blue every spring.\n");
    index.sync();
    const f = await fingerprints();
    const { ops } = trashPickedOps(
      [entryOf("Public.md", false), entryOf("Other.md", false), entryOf("Sleep.md", true)],
      { now: clock, author: "you" },
    );
    writer.change({ kind: "trash", author: "you", reason: "Moved 3 notes to the trash", ops });
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(true);
    expect(f.check("The gripper friction was halved in simulation last spring")).toBe("ok");
    expect(f.check("the bench is painted blue every spring, so the second public note says")).toBe(
      "ok",
    );
    expect(f.check("why slept badly after the long flight to Shanghai")).toBe("quotes");
  });

  it("a group whose list of entries does not read holds the check", async () => {
    const f = await fingerprints();
    const at = join(root, ".trash", "20261008-090000-wxyz");
    mkdirSync(join(at, "files"), { recursive: true });
    writeFileSync(join(at, "files", "Lost.md"), "lost\n");
    writeFileSync(
      join(at, "manifest.yaml"),
      `version: 3\npicked: true\npath: ""\ndeletedAt: ${clock}\nprivate: false\nauthor: you\nentries:\n  - hash: abc\n`,
    );
    await f.update({ vault: new Vault(root), index });
    expect(f.notReadyBecause).toEqual(["the trash could not be read"]);
  });
});

describe("the trash judged under today's private tags", () => {
  freshVault();
  it("a note public when trashed, alone or with others, is caught once its tag is made private", async () => {
    put("Later.md", "#later The kiln is booked for the third week of the coming month.\n");
    put("Soon.md", "#later The ferry timetable changes after the spring equinox this year.\n");
    put("Other.md", "Another note, public all along, about the harbour wall repairs.\n");
    index.sync();
    const f = await fingerprints();
    const { ops: one } = trashOps(writer, "Later.md", {
      now: clock,
      author: "you",
      private: false,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops: one });
    const entry = (path: string) => ({
      path,
      hash: sha256(readFileSync(join(root, path))),
      private: false,
    });
    const { ops: two } = trashPickedOps([entry("Soon.md"), entry("Other.md")], {
      now: clock,
      author: "you",
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved 2 notes to the trash", ops: two });
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.check("The kiln is booked for the third week of the coming month")).toBe("ok");
    expect(f.check("The ferry timetable changes after the spring equinox this year")).toBe("ok");
    put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, later]\n`);
    index.sync();
    await f.update({ vault: new Vault(root), index });
    expect(f.check("The kiln is booked for the third week of the coming month")).toBe("quotes");
    expect(f.check("The ferry timetable changes after the spring equinox this year")).toBe(
      "quotes",
    );
    expect(f.check("Another note, public all along, about the harbour wall repairs")).toBe("ok");
  });
});

describe("a grouped record read as the trash reads it", () => {
  freshVault();
  it("one naming a note twice, once private and once public, holds the check", async () => {
    const f = await fingerprints();
    const at = join(root, ".trash", "20261008-090000-dupe");
    const text = "The diary says the second appointment moved to the Thursday after next.\n";
    mkdirSync(join(at, "files"), { recursive: true });
    writeFileSync(join(at, "files", "Diary.md"), text);
    const hash = sha256(Buffer.from(text));
    writeFileSync(
      join(at, "manifest.yaml"),
      `version: 3\npicked: true\npath: ""\ndeletedAt: ${clock}\nprivate: true\nauthor: you\nentries:\n  - path: Diary.md\n    hash: ${hash}\n    private: true\n  - path: Diary.md\n    hash: ${hash}\n    private: false\npins: []\n`,
    );
    await f.update({ vault: new Vault(root), index });
    expect(f.ready).toBe(false);
    expect(f.notReadyBecause).toEqual(["the trash could not be read"]);
  });
});

describe("an update gives way to the server's other work (2 November 2026)", () => {
  freshVault();
  // At 100,000 notes an update held the server 1 to 2 seconds: every version judged again, and the
  // first commit's versions put, in one piece each. Now it pauses between items: with no time
  // allowed between pauses, no stretch between two turns of the event loop judges more than one.
  afterEach(() => {
    quotePace.sliceMs = 8;
  });

  it("judges versions, files and saves with pauses between, and still ends ready", async () => {
    for (let i = 0; i < 600; i++) put(`Many/Note ${i}.md`, `# Note ${i}\n\nWords of note ${i}.\n`);
    clock += SESSION_IDLE_MS + 1000;
    await history.catchUp();
    index.sync();
    const f = await fingerprints();
    expect(f.ready).toBe(true);

    quotePace.sliceMs = 0;
    let lookups = 0;
    let most = 0;
    const privacyOf = index.privacyOf.bind(index);
    vi.spyOn(index, "privacyOf").mockImplementation((path: string) => {
      lookups++;
      return privacyOf(path);
    });
    let on = true;
    const turn = () => {
      most = Math.max(most, lookups);
      lookups = 0;
      if (on) setImmediate(turn);
    };
    turn();
    // A new commit, so the update reads one again (600 paths: two slices) and judges every version.
    put("Many/Note 1.md", "# Note 1\n\nChanged words.\n");
    clock += SESSION_IDLE_MS + 1000;
    await history.catchUp();
    index.sync();
    f.invalidate();
    await refresh(f);
    on = false;
    turn();
    expect(f.ready).toBe(true);
    expect(f.check(PRIVATE)).toBe("quotes");
    // Without the pauses, judging the versions again looked up 600 or more in one stretch.
    expect(most).toBeLessThanOrEqual(4);
  });

  it("a commit of many notes is written in slices, and one cut short is read again whole", async () => {
    const f = await fingerprints();
    quotePace.sliceMs = 0;
    let lookups = 0;
    let most = 0;
    let failAt = 0;
    let total = 0;
    const privacyOf = index.privacyOf.bind(index);
    const spy = vi.spyOn(index, "privacyOf").mockImplementation((path: string) => {
      lookups++;
      total++;
      if (failAt && total >= failAt) throw new Error("cut short");
      return privacyOf(path);
    });
    let on = true;
    const turn = () => {
      most = Math.max(most, lookups);
      lookups = 0;
      if (on) setImmediate(turn);
    };
    turn();
    // One commit saving 1,200 notes with no id: each version's verdict looks up where it is now.
    for (let i = 0; i < 1200; i++) put(`Bulk/Note ${i}.md`, `# Bulk ${i}\n\nWords of bulk ${i}.\n`);
    clock += SESSION_IDLE_MS + 1000;
    await history.catchUp();
    index.sync();
    const Database = (await import("better-sqlite3")).default;
    const count = (sql: string) => {
      const db = new Database(join(cache, "quotes.db"), { readonly: true });
      const n = (db.prepare(sql).get() as { n: number }).n;
      db.close();
      return n;
    };
    const commitsBefore = count("select count(*) as n from commits");
    // Cut short in the second slice: the commit is not marked done, though its first slice is in.
    total = 0;
    failAt = 700;
    f.invalidate();
    await expect(refresh(f)).rejects.toThrow("cut short");
    expect(f.ready).toBe(false);
    expect(count("select count(*) as n from commits")).toBe(commitsBefore);
    expect(count("select count(*) as n from versions where path like 'Bulk/%'")).toBe(500);
    // Read again whole, in slices: no stretch looks up more than one slice's versions.
    failAt = 0;
    most = 0;
    lookups = 0;
    f.invalidate();
    await refresh(f);
    on = false;
    turn();
    spy.mockRestore();
    expect(f.ready).toBe(true);
    expect(count("select count(*) as n from commits")).toBe(commitsBefore + 1);
    expect(count("select count(*) as n from versions where path like 'Bulk/%'")).toBe(1200);
    // Without the slices, the commit's 1,200 verdicts were judged in one stretch.
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(500);
  });

  it("two updates asked for at once take turns, and both end ready", async () => {
    const f = await fingerprints();
    await save(
      "Private/Plan.md",
      `# Plan\n\n${PRIVATE}\n\nAnd a second private line here, written now for the test.\n`,
    );
    index.sync();
    f.invalidate();
    quotePace.sliceMs = 0;
    await Promise.all([refresh(f), refresh(f)]);
    expect(f.ready).toBe(true);
    expect(f.check("And a second private line here, written now for the test")).toBe("quotes");
  });
});

describe("the Send anyway token (docs/ask-check-plan.md, part 4)", () => {
  const words = "one two three four five six seven eight";
  it("holds for these words and this kind of match, for ten minutes", () => {
    const now = 1_800_000_000_000;
    const token = sendAnywayToken(words, "quotes", now);
    expect(token).not.toContain("one");
    expect(sendAnywayValid(token, words, "quotes", now + 1000)).toBe(true);
    expect(sendAnywayValid(token, `${words} nine`, "quotes", now)).toBe(false);
    expect(sendAnywayValid(token, words, "opened", now)).toBe(false);
    expect(sendAnywayValid(token, words, "quotes", now + SEND_ANYWAY_MS)).toBe(false);
    // An expiry moved later is refused: it is part of what the hash binds.
    const [, mac] = token.split(".");
    expect(sendAnywayValid(`${now + SEND_ANYWAY_MS + 5}.${mac}`, words, "quotes", now + 10)).toBe(
      false,
    );
    expect(sendAnywayValid(undefined, words, "quotes", now)).toBe(false);
  });
});

describe("a private table's rows as records (docs/ask-tables-plan.md, Private)", () => {
  freshVault();
  const table = (name: string) =>
    `# Renewals\n\n| Name | Renewal date | Type |\n| --- | --- | --- |\n| ${name} | 2026.09.14 | Insurance |\n| Phone plan | 2026.12.01 | Contract |\n`;
  const record = (name: string) => `so Name: ${name}; Renewal date: 2026.09.14, right?`;

  it("a question copying a row in the record form is refused; the pipes' form still is", async () => {
    put("Private/Renewals.md", table("Pet insurance with Aviva"));
    index.sync();
    const f = await fingerprints();
    expect(f.check(record("Pet insurance with Aviva"))).toBe("quotes");
    expect(f.check("pet insurance with aviva | 2026.09.14 | insurance")).toBe("quotes");
    // A public table's record is no one's secret.
    put("Public.md", table("Bike cover from Halfords shop"));
    put("Private/Renewals.md", "# Renewals\n\nNothing now.\n");
    index.sync();
    await refresh(f);
    expect(f.check(record("Bike cover from Halfords shop"))).toBe("ok");
  });

  it("the row as Backlinks shows it, the cell holding only the link left out, is refused (Claude review)", async () => {
    put(
      "Private/Renewals.md",
      "# Renewals\n\n| Name | Provider | Renewal date | Type |\n| --- | --- | --- | --- |\n| Pet insurance with Aviva | [[Provider X]] | 2026.09.14 | Insurance |\n",
    );
    index.sync();
    const f = await fingerprints();
    // Backlinks of Provider X: "Name Pet insurance with Aviva · Renewal date 2026.09.14 · Type Insurance".
    expect(
      f.check("Name Pet insurance with Aviva · Renewal date 2026.09.14 · Type Insurance"),
    ).toBe("quotes");
  });

  it("a row naming the same note in two cells, as Backlinks shows it without both, is refused (Codex review)", async () => {
    put(
      "Private/Renewals.md",
      "# Renewals\n\n| Name | Provider | Cost | Broker | Notes |\n| --- | --- | --- | --- | --- |\n| Car | [[Provider X]] | 412 | [[Provider X]] | annual cover renewal |\n",
    );
    index.sync();
    const f = await fingerprints();
    expect(f.check("Name Car · Cost 412 · Notes annual cover renewal")).toBe("quotes");
  });

  it("fingerprints kept at the version before are made again, history's and recent undo's tables too", async () => {
    // A private table in history (saved, then changed), and another only in recent undo.
    await save("Private/Renewals.md", table("Pet insurance with Aviva"));
    await save("Private/Renewals.md", "# Renewals\n\nMoved elsewhere.\n");
    const at = join(root, "Private/Undo.md");
    writer.write({
      path: "Private/Undo.md",
      content: table("Home cover from Direct Line"),
      author: "you",
      expected: null,
      reason: "Edited",
    });
    writer.write({
      path: "Private/Undo.md",
      content: "# Undo\n\nGone.\n",
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    index.sync();
    const k = keys();
    (await fingerprints(k)).close();
    fp = undefined;
    // As the version before left it: no windows of the record form.
    const Db = (await import("better-sqlite3")).default;
    const db = new Db(join(cache, "quotes.db"));
    db.prepare("update meta set v = '9' where k = 'normalisation'").run();
    db.prepare("delete from prints").run();
    db.close();
    const again = await fingerprints(k);
    expect(again.check(record("Pet insurance with Aviva"))).toBe("quotes");
    expect(again.check(record("Home cover from Direct Line"))).toBe("quotes");
  });
});

describe("a server stopping ends the update under way (18 November 2026)", () => {
  // The server's stop waited for a whole update: after a burst of thousands of changed notes, over
  // two minutes on the Linux runner. stop() ends it at its next pause, which is a point the update
  // already survives a crash at, and leaves it not ready; a fresh update then covers everything.
  afterEach(() => {
    quotePace.sliceMs = 8;
    quotePace.bulkFrom = 32;
    quotePace.batchRows = 400_000;
  });

  const ONLY_HISTORY = "The old draft promised the orchard cottage to my cousin Bartholomew.";
  const ONLY_TRASH = "The deleted letter said the boathouse keys are under the third stone.";
  const ONLY_UNDO = "A first try said the violin goes to the neighbour across the lane.";

  /**
   * Private text that lives only in a past version, only in recent undo, and in the trash (whose
   * change recent undo also keeps, so that one is caught two ways).
   */
  async function elsewhere() {
    // Written outside Pompom and taken in by history alone, so recent undo never holds it.
    put("Private/Hist.md", `# Hist\n\n${ONLY_HISTORY}\n`);
    clock += SESSION_IDLE_MS + 1000;
    await history.catchUp();
    put("Private/Hist.md", "# Hist\n\nRewritten since, nothing of the old draft left.\n");
    clock += SESSION_IDLE_MS + 1000;
    await history.catchUp();
    put("Private/Gone.md", `# Gone\n\n${ONLY_TRASH}\n`);
    index.sync();
    const { ops } = trashOps(writer, "Private/Gone.md", {
      now: clock,
      author: "you",
      private: true,
    });
    writer.change({ kind: "trash", author: "you", reason: "Moved to the trash", ops });
    const at = join(root, "Private/Plan.md");
    // Two saves in one session: the first is in recent undo only.
    const plan = readFileSync(at, "utf8");
    writer.write({
      path: "Private/Plan.md",
      content: `${plan}\n${ONLY_UNDO}\n`,
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    writer.write({
      path: "Private/Plan.md",
      content: plan,
      author: "you",
      expected: sha256(readFileSync(at)),
      reason: "Edited",
    });
    index.sync();
  }

  /** Forty words of its own for each note, so a batch holds a few thousand rows. */
  const filler = (i: number) =>
    `${Array.from({ length: 40 }, (_, j) => `w${i}x${j}`).join(" ")} end of note ${i}.`;
  const many = (n: number) => {
    for (let i = 0; i < n; i++)
      put(
        `Private/Many ${i}.md`,
        `# Many ${i}\n\nThe secret plan number ${i} is to ship nothing. ${filler(i)}\n`,
      );
    for (let i = 0; i < n; i++) put(`Open/Note ${i}.md`, `# Note ${i}\n\nWords of note ${i}.\n`);
  };

  describe("while updating", () => {
    readOnlyVault(async () => {
      many(80);
      clock += SESSION_IDLE_MS + 1000;
      await history.catchUp();
      index.sync();
      await elsewhere();
    });

    for (const bulk of [true, false])
      for (const turns of [1, 10, 100, 1000, 3000, 5000, 8000, 20_000]) {
        it(`stopped after ${turns} turns of the event loop (${bulk ? "in bulk" : "a source at a time"}): not ready, and a fresh update covers every private note`, async () => {
          quotePace.sliceMs = 0;
          quotePace.bulkFrom = bulk ? 32 : 1_000_000;
          // Batches of over 1,000 rows, written in slices of 1,000 with pauses between: a stop can land
          // with a batch's rows half in, and between batches.
          quotePace.batchRows = bulk ? 2_500 : 400_000;
          const k = keys();
          const f = await QuoteFingerprints.open({
            vault: new Vault(root),
            vaultId: VAULT_ID,
            cacheDir: cache,
            keychain: k,
          });
          fp = f;
          const running = refresh(f);
          let n = 0;
          await new Promise<void>((done) => {
            const turn = () => {
              if (++n >= turns) {
                f.stop();
                done();
              } else setImmediate(turn);
            };
            setImmediate(turn);
          });
          const ended = await running.then(
            () => "finished",
            (e) => (e instanceof UpdateStopped ? "stopped" : `threw ${e}`),
          );
          // A full update here takes about 8,600 turns in bulk and 5,600 a source at a time (on the
          // Mac): stops early on must end it; one late may find it finished; it never throws else.
          if (turns <= 1000) expect(ended).toBe("stopped");
          else expect(["stopped", "finished"]).toContain(ended);
          if (ended === "stopped") expect(f.ready).toBe(false);
          // None begins after a stop.
          await expect(refresh(f)).rejects.toBeInstanceOf(UpdateStopped);
          expect(f.ready).toBe(false);
          f.close();
          fp = undefined;

          quotePace.sliceMs = 8;
          const again = await fingerprints(k);
          expect(again.ready).toBe(true);
          expect(again.check(PRIVATE)).toBe("quotes");
          expect(again.check(ONLY_HISTORY)).toBe("quotes");
          expect(again.check(ONLY_TRASH)).toBe("quotes");
          expect(again.check(ONLY_UNDO)).toBe("quotes");
          for (let i = 0; i < 80; i++) {
            // Its start and its end, eight words each that no other note shares.
            expect(again.check(`The secret plan number ${i} is to ship nothing.`)).toBe("quotes");
            const words = filler(i).split(" ");
            expect(again.check(words.slice(-10).join(" "))).toBe("quotes");
          }
          expect(again.check("Words of note 7. And then some words of my own here.")).toBe("ok");
        });
      }
  });

  describe("while idle", () => {
    freshVault();
    it("a stop asked while no update runs ends nothing and holds the check", async () => {
      const f = await fingerprints();
      expect(f.ready).toBe(true);
      f.stop();
      expect(f.ready).toBe(false);
      await expect(refresh(f)).rejects.toBeInstanceOf(UpdateStopped);
    });
  });
});
