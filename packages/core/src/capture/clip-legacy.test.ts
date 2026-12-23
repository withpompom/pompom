// Clips staged before the queue (docs/capture-step2-plan.md part F): moved from the cache's old
// `clips.db` into the queue one at a time, never twice, and kept as before; an old Keep a stop cut
// short settled by its old `clip:` key; the old table and its folder gone once they hold no clip.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { PNG } from "pngjs";
import { afterAll, describe, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import { clipCard } from "./clip.ts";
import { MOVED_FROM, moveOldClips, oldClipKey } from "./clip-legacy.ts";
import { keepCapture } from "./keep.ts";
import { housekeep } from "./lifecycle.ts";
import { CaptureQueue, QueueMoved } from "./queue.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-clip-move-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const picture = PNG.sync.write(new PNG({ width: 8, height: 6 }));
const MARK = "pompom-picture-0123456789abcdef";

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const cache = join(dir, "cache");
  mkdirSync(cache, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, cache);
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  return { root, cache, vault, writer, q };
}

/** The old table as Clip this page left it, with one clip in it. */
function oldClip(
  cache: string,
  o: {
    id?: string;
    state?: string;
    privateDefault?: boolean;
    reasons?: string[];
    notePath?: string | null;
    attemptAt?: number | null;
    pictures?: string;
  } = {},
) {
  const id = o.id ?? "0123456789abcdef";
  const db = new Database(join(cache, "clips.db"));
  db.exec(`create table if not exists clips (id text primary key, revision integer not null,
    url text not null, final_url text not null, title text not null, markdown text not null,
    pictures text not null, private_default integer not null, reasons text not null,
    read text not null, words integer not null, created integer not null, state text not null,
    claim_pid integer, claim_until integer, claim_gen integer not null default 0, note_path text,
    attempt_at integer)`);
  const markdown = `Some words about hamsters at night.\n\n![A hamster](<${MARK}:0>)\n\n![Gone](<${MARK}:1>)\n\n- [ ] not a task\n`;
  db.prepare(
    `insert into clips (id, revision, url, final_url, title, markdown, pictures, private_default,
      reasons, read, words, created, state, note_path, attempt_at)
     values (?, 1, ?, ?, ?, ?, ?, ?, ?, 'full', 120, ?, ?, ?, ?)`,
  ).run(
    id,
    "https://site.test/article",
    "https://site.test/article",
    "Hamsters at night",
    markdown,
    o.pictures ??
      JSON.stringify({
        mark: MARK,
        list: [
          {
            alt: "A hamster",
            src: "https://site.test/pic.png",
            file: "picture-0.png",
            kind: "png",
          },
          { alt: "Gone", src: "https://site.test/missing.png" },
        ],
      }),
    o.privateDefault ? 1 : 0,
    JSON.stringify(o.reasons ?? []),
    Date.now() - 60_000,
    o.state ?? "ready",
    o.notePath ?? null,
    o.attemptAt ?? null,
  );
  db.close();
  mkdirSync(join(cache, "clips", id), { recursive: true });
  writeFileSync(join(cache, "clips", id, "picture-0.png"), picture);
  return id;
}

const clipsIn = (q: CaptureQueue) =>
  q.db.prepare("select * from captures where kind = 'clip'").all() as { id: string }[];

describe("Clips staged before the queue", () => {
  test("a staged clip comes into the queue, is checked there, and keeps as before", async () => {
    const { root, cache, vault, writer, q } = setup();
    oldClip(cache);
    const moved = moveOldClips(cache, q, writer);
    expect(moved.length).toBe(1);
    const id = moved[0] as string;
    // The old table and its folder are gone, holding no clip.
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
    expect(existsSync(join(cache, "clips"))).toBe(false);
    await checkCapture(q, id);
    const row = q.get(id);
    expect(row?.state).toBe("ready");
    expect(row?.privacy).toBe("clear");
    const card = clipCard(q, row as NonNullable<typeof row>);
    expect(card.title).toBe("Hamsters at night");
    expect(card.pictures).toBe(1);
    expect(card.picturesNotFetched).toBe(1);
    const kept = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "you" });
    expect(kept.path).toBe("Inbox/Hamsters at night.md");
    const text = readFileSync(join(root, kept.path), "utf8");
    expect(text).toMatch(
      /^---\ntitle: "Hamsters at night"\nsource: "web"\nurl: "https:\/\/site\.test\/article"\nclipped: "\d{4}-\d{2}-\d{2}"\n---\n/,
    );
    expect(text).toContain("![[Attachments/Hamsters at night 1.png|A hamster]]");
    expect(text).toContain("[Gone](<https://site.test/missing.png>)");
    expect(readFileSync(join(root, "Attachments/Hamsters at night 1.png"))).toEqual(picture);
  });

  test("a clip private when it was clipped stays private, with its old reasons", async () => {
    const { cache, writer, q } = setup();
    oldClip(cache, {
      privateDefault: true,
      reasons: ["It looks like it has a sign-in or verification code"],
    });
    const [id] = moveOldClips(cache, q, writer);
    await checkCapture(q, id as string);
    const row = q.get(id as string);
    expect(row?.privacy).toBe("private");
    const card = clipCard(q, row as NonNullable<typeof row>);
    expect(card.privateDefault).toBe(true);
    expect(card.reasons).toEqual(["It looks like it has a sign-in or verification code"]);
  });

  test("a move cut short after staging never stages the clip twice", () => {
    const { cache, writer, q } = setup();
    const old = oldClip(cache);
    expect(moveOldClips(cache, q, writer).length).toBe(1);
    // As if the stop came after the queue took it and before the old row went.
    oldClip(cache, { id: old });
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(clipsIn(q).length).toBe(1);
    expect(q.receipt(MOVED_FROM, old)?.state).toBe("published");
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
  });

  test("a clip held by a live process is left for the next pass", () => {
    const { cache, writer, q } = setup();
    const id = oldClip(cache);
    const db = new Database(join(cache, "clips.db"));
    db.prepare("update clips set claim_pid = ?, claim_until = ? where id = ?").run(
      process.pid,
      Date.now() + 60_000,
      id,
    );
    db.close();
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips.db"))).toBe(true);
    expect(clipsIn(q).length).toBe(0);
  });

  test("an old Keep cut short is settled by its old key: done goes, none comes in, History waits", async () => {
    const { cache, vault, writer, q } = setup();
    // A Keep the journal finished: the clip is a note already, and nothing comes into the queue.
    const done = writer.change({
      kind: "clip",
      key: oldClipKey({ id: "aaaaaaaaaaaaaaaa", revision: 1 }, 5),
      author: "you",
      reason: "Clipped Hamsters at night",
      ops: [{ op: "create", path: "Inbox/Hamsters at night.md", content: "kept\n" }],
    });
    oldClip(cache, {
      id: "aaaaaaaaaaaaaaaa",
      state: "keeping",
      notePath: "Inbox/Hamsters at night.md",
      attemptAt: 5,
    });
    // A Keep that never reached the journal: ready again, so it moves.
    oldClip(cache, {
      id: "bbbbbbbbbbbbbbbb",
      state: "keeping",
      notePath: "Inbox/Other.md",
      attemptAt: 6,
    });
    // A Keep set aside for you in History: it waits in the old table until you settle it there.
    const held = writer.change({
      kind: "clip",
      key: oldClipKey({ id: "cccccccccccccccc", revision: 1 }, 7),
      author: "you",
      reason: "Clipped Hamsters at night",
      ops: [{ op: "create", path: "Inbox/Held.md", content: "held\n" }],
    });
    writer.records.db.prepare("update changes set state = 'needs-you' where id = ?").run(held.id);
    oldClip(cache, {
      id: "cccccccccccccccc",
      state: "keeping",
      notePath: "Inbox/Held.md",
      attemptAt: 7,
    });
    const moved = moveOldClips(cache, q, writer);
    expect(moved.length).toBe(1);
    expect(q.receipt(MOVED_FROM, "bbbbbbbbbbbbbbbb")?.capture).toBe(moved[0]);
    expect(q.receipt(MOVED_FROM, "aaaaaaaaaaaaaaaa")).toBeUndefined();
    const db = new Database(join(cache, "clips.db"));
    expect(db.prepare("select id, state from clips").all()).toEqual([
      { id: "cccccccccccccccc", state: "waiting" },
    ]);
    db.close();
    expect(done.id).toBeGreaterThan(0);
    expect(vault.files().map((f) => f.path)).toContain("Inbox/Hamsters at night.md");
    // Put back in History: ready again, and it moves on the next pass; the old table goes.
    writer.records.db.prepare("update changes set state = 'reversed' where id = ?").run(held.id);
    expect(moveOldClips(cache, q, writer).length).toBe(1);
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
  });

  test("a move another pass is making is left alone; one cut short is staged again, never lost", () => {
    const { cache, writer, q } = setup();
    const old = oldClip(cache);
    // Another pass holds its receipt, pending: the old clip stays where it is.
    q.db
      .prepare(
        "insert into receipts (submitter, submit_id, hash, capture, state, at) values (?, ?, '', 'zzzzzzzzzzzzzzzz', 'pending', ?)",
      )
      .run(MOVED_FROM, old, Date.now());
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips", old, "picture-0.png"))).toBe(true);
    q.db.prepare("delete from receipts").run();
    // A pass stopped after staging, before publishing: its row staged, its receipt pending.
    const db = new Database(join(cache, "clips.db"));
    const row = db.prepare("select * from clips").get() as Record<string, unknown>;
    db.close();
    expect(() =>
      q.stage(
        {
          kind: "clip",
          route: "clip",
          files: new Map([["words.txt", Buffer.from("x")]]),
          submitter: MOVED_FROM,
          submitId: old,
        },
        () => {
          throw new QueueMoved();
        },
      ),
    ).toThrow(QueueMoved);
    expect(row.id).toBe(old);
    // Its claim lapsed, recovery purges it with its receipt, as Pompom's own is no program's.
    const later = CaptureQueue.open({
      root: q.root,
      vaultId: "vaultid0000000000",
      vaultPath: "/nowhere",
      vaultIdAt: () => undefined,
      now: () => Date.now() + 120_000,
    });
    later.recover({ guarded: () => false });
    expect(later.receipt(MOVED_FROM, old)).toBeUndefined();
    later.close();
    // The next pass stages it again, whole.
    expect(moveOldClips(cache, q, writer).length).toBe(1);
    expect(q.receipt(MOVED_FROM, old)?.state).toBe("published");
  });

  test("a moved clip's seven days run from when it was clipped", () => {
    const { cache, writer, q } = setup();
    oldClip(cache);
    const [id] = moveOldClips(cache, q, writer);
    const row = q.get(id as string);
    expect(row?.first_seen).toBe(row?.received);
    q.db.prepare("update captures set state = 'ready', privacy = 'clear' where id = ?").run(id);
    housekeep(q, (row?.received ?? 0) + 8 * 24 * 60 * 60_000);
    expect(q.get(id as string)).toBeUndefined();
  });

  test("an old clip the queue cannot take stays whole in the old table, and the rest still move", () => {
    const { cache, writer, q } = setup();
    oldClip(cache, { id: "1111111111111111" });
    const db = new Database(join(cache, "clips.db"));
    db.prepare("update clips set markdown = ? where id = ?").run(
      "a".repeat(13 * 1024 * 1024),
      "1111111111111111",
    );
    db.close();
    oldClip(cache, { id: "2222222222222222" });
    const moved = moveOldClips(cache, q, writer);
    expect(moved.length).toBe(1);
    expect(q.receipt(MOVED_FROM, "2222222222222222")?.capture).toBe(moved[0]);
    // Never lost: it waits in the old table, its picture with it, until its seven days end.
    const left = new Database(join(cache, "clips.db"));
    expect(left.prepare("select id from clips").all()).toEqual([{ id: "1111111111111111" }]);
    left.close();
    expect(existsSync(join(cache, "clips", "1111111111111111", "picture-0.png"))).toBe(true);
    moveOldClips(cache, q, writer, Date.now() + 8 * 24 * 60 * 60_000);
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
  });

  test("a clip whose picture cannot be read now stays whole; a mover that lost its claim stages nothing", () => {
    const { cache, writer, q } = setup();
    const id = oldClip(cache);
    rmSync(join(cache, "clips", id, "picture-0.png"));
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(existsSync(join(cache, "clips.db"))).toBe(true);
    expect(clipsIn(q).length).toBe(0);
    // Its picture back; this time another holder takes the claim while the mover stages it.
    writeFileSync(join(cache, "clips", id, "picture-0.png"), picture);
    const stage = q.stage.bind(q);
    q.stage = (s, g) => {
      const db = new Database(join(cache, "clips.db"));
      db.prepare("update clips set claim_gen = claim_gen + 1 where id = ?").run(id);
      db.close();
      return stage(s, g);
    };
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(clipsIn(q).length).toBe(0);
    q.stage = stage;
    // Its claim, taken over by the other holder, lapses; then it moves.
    expect(moveOldClips(cache, q, writer, Date.now() + 61_000).length).toBe(1);
  });

  test("a clip staged before the pictures carried a mark goes, as it could not be kept before", () => {
    const { cache, writer, q } = setup();
    oldClip(cache, { pictures: "[]" });
    expect(moveOldClips(cache, q, writer)).toEqual([]);
    expect(clipsIn(q).length).toBe(0);
    expect(existsSync(join(cache, "clips.db"))).toBe(false);
  });
});
