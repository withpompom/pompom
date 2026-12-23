// Let go, Put back, seen, expiry, housekeeping and the list (docs/capture-step2-plan.md part E):
// a capture let go waits a day and can be put back, then goes; one seen and left undecided goes
// after seven days and one never seen never goes; a kept one goes with its kept/ folder after the
// day Undo has; the list and show write nothing and, for the terminal without the Private grant,
// show only captures checked and found clear.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { captureList, captureShow } from "../commands/capture-commands.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import { read as readParts } from "./check-worker.ts";
import { keepCapture, keepWhenChecked, PENDING_MS, WAITS_IN_HISTORY } from "./keep.ts";
import {
  DAMAGED_MS,
  emptyLetGo,
  housekeep,
  LET_GO_MS,
  letGo,
  listCaptures,
  markSeen,
  putBack,
  recheckCapture,
  SEEN_MS,
  showCapture,
  waitingCount,
} from "./lifecycle.ts";
import { CaptureQueue, KEPT_MS } from "./queue.ts";
import { type SubmitInput, submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-lifecycle-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const CARD = "4111 1111 1111 1111";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const DAY = 24 * 60 * 60_000;

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  const staged = (input: SubmitInput) => submitCapture(q, input, { route: "terminal" }).id;
  const captured = async (input: SubmitInput) => {
    const id = staged(input);
    await checkCapture(q, id);
    return id;
  };
  const done = () => {
    q.close();
    writer.close();
  };
  return { root, vault, writer, q, staged, captured, done };
}

test("an old publisher cannot sweep the result or pages of a completed recheck", () => {
  const { q, staged, done } = setup();
  const id = staged({ kind: "text", text: "Read me again" });
  const held = q.claim(id, ["checking"]);
  if (!held) throw new Error("Missing claim");
  const made = q.scratch(id, held.revision, held.claim_gen);
  mkdirSync(made);
  writeFileSync(join(made, "text.txt"), "Old unread result");
  const fence = q.fenced.bind(q);
  let latest = "";
  // Pause just before the old publisher's cleanup takes its lock. Another process can
  // finish a recheck here after the old claim expires, at the same revision.
  const paused = vi.spyOn(q, "fenced").mockImplementationOnce((fn) => {
    q.db.prepare("update captures set claim_until = 0 where id = ?").run(id);
    recheckCapture(q, id);
    const next = q.claim(id, ["checking"]);
    if (!next) throw new Error("Missing recheck claim");
    const fresh = q.scratch(id, next.revision, next.claim_gen);
    mkdirSync(fresh);
    writeFileSync(join(fresh, "text.txt"), "New readable result");
    q.publishResult(id, next.claim_gen, next.revision, fresh, { privacy: "clear", reasons: [] });
    latest = q.get(id)?.result_dir ?? "";
    mkdirSync(join(q.root, id, `pages-${next.revision}`));
    q.release(id, next.claim_gen);
    return fence(fn);
  });
  try {
    q.publishResult(id, held.claim_gen, held.revision, made, {
      privacy: "unread",
      reasons: ["unread"],
    });
    expect(q.get(id)?.result_dir).toBe(latest);
    expect(existsSync(join(q.root, id, latest, "text.txt"))).toBe(true);
    expect(existsSync(join(q.root, id, `pages-${held.revision}`))).toBe(true);
  } finally {
    paused.mockRestore();
    done();
  }
});

test("list and show preserve the recorded name and full address in a destination question", async () => {
  const { q, staged, done } = setup();
  try {
    const id = staged({ kind: "link", url: "https://example.com/?token=secret#place" });
    keepWhenChecked(q, id, {
      to: { to: "inbox", folder: "Projects", name: "Chosen name" },
      fullAddress: true,
      asking: true,
    });
    // Not read (the checker stopped), so private: the question stands. A check that finds it
    // clear would withdraw it and the first answer would stand (decision 36).
    await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(q.get(id)?.privacy).toBe("unread");
    const asking = {
      name: "Chosen name",
      fullAddress: true,
      requested: "Projects",
      destination: "Private's Inbox",
    };
    expect(listCaptures(q).captures[0]?.asking).toEqual(asking);
    expect(showCapture(q, id).asking).toEqual(asking);
    expect(captureList.output.parse(listCaptures(q)).captures[0]?.asking).toEqual(asking);
    expect(captureShow.output.parse(showCapture(q, id)).asking).toEqual(asking);
  } finally {
    done();
  }
});

describe("let go and put back", () => {
  test("let go is listed under Recently let go, put back within the day, gone after it", async () => {
    const { q, captured, done } = setup();
    const id = await captured({ kind: "text", text: "a thought" });
    const now = Date.now();
    expect(letGo(q, id, now)).toEqual({ id, state: "let-go" });
    expect(q.get(id)?.decided).toBe(now);
    expect(listCaptures(q, { now }).captures.map((c) => [c.id, c.state])).toEqual([[id, "let-go"]]);
    expect(waitingCount(q, now)).toBe(0);
    // Let go again: nothing changes.
    expect(letGo(q, id, now + 5).state).toBe("let-go");
    expect(q.get(id)?.decided).toBe(now);
    expect(putBack(q, id, now + 1000)).toEqual({ id, state: "ready" });
    expect(waitingCount(q, now)).toBe(1);

    letGo(q, id, now + 2000);
    const later = now + 2000 + LET_GO_MS + 1;
    // Past its day: left out of the list though still in the table, and not put back.
    expect(listCaptures(q, { now: later }).captures).toEqual([]);
    expect(q.get(id)).toBeDefined();
    expect(() => putBack(q, id, later)).toThrow(/over a day ago/);
    expect(housekeep(q, later).letGo).toBe(1);
    expect(q.get(id)).toBeUndefined();
    expect(existsSync(join(q.root, id))).toBe(false);
    done();
  });

  test("let go is refused for a kept, a partly kept and a keeping capture", async () => {
    const { q, vault, writer, captured, done } = setup();
    const id = await captured({ kind: "text", text: "keep me" });
    keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
    expect(() => letGo(q, id)).toThrow(/Undo the save first/);
    const other = await captured({ kind: "text", text: "other" });
    q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(other);
    expect(() => letGo(q, other)).toThrow(WAITS_IN_HISTORY);
    q.db.prepare("update captures set state = 'keeping' where id = ?").run(other);
    expect(() => letGo(q, other)).toThrow(/being saved/);
    expect(() => letGo(q, "zzzzzzzzzzzzzzzz")).toThrow(/No such capture/);
    done();
  });

  test("a waiting capture a live keeper holds is not let go; a lapsed holder is fenced off", async () => {
    const { q, captured, done } = setup();
    const id = await captured({ kind: "text", text: "held" });
    const held = q.claim(id, ["ready"]);
    expect(held).not.toBeNull();
    expect(() => letGo(q, id)).toThrow(/being saved or discarded/);
    q.db.prepare("update captures set claim_until = 1 where id = ?").run(id);
    letGo(q, id);
    // The lapsed holder's generation no longer holds: it cannot act on it.
    expect(q.holding(id, held?.claim_gen ?? 0, 1, () => true)).toBe(false);
    done();
  });

  test("let go while checking: the check lands with it let go; put back finds it read", async () => {
    const { q, staged, done } = setup();
    const id = staged({ kind: "text", text: `card ${CARD}` });
    keepWhenChecked(q, id, { to: { to: "inbox" } });
    const out = await checkCapture(q, id, {
      read: async (request) => {
        letGo(q, id);
        return readParts(request);
      },
    });
    expect(out).toEqual({ checked: true, pending: false });
    const row = q.get(id);
    expect(row?.state).toBe("let-go");
    expect(row?.privacy).toBe("private");
    // The Keep given while checking went with the let-go.
    expect(row?.pending_answer).toBeNull();
    expect(putBack(q, id).state).toBe("ready");
    done();
  });

  test("let go before its check began: put back checks it again", async () => {
    const { q, staged, done } = setup();
    const id = staged({ kind: "text", text: "unchecked" });
    letGo(q, id);
    expect((await checkCapture(q, id)).checked).toBe(false);
    expect(putBack(q, id).state).toBe("checking");
    expect((await checkCapture(q, id)).checked).toBe(true);
    expect(q.get(id)?.state).toBe("ready");
    done();
  });

  test("Empty Recently let go purges every capture let go, and only those", async () => {
    const { q, captured, done } = setup();
    const a = await captured({ kind: "text", text: "a" });
    const b = await captured({ kind: "text", text: "b" });
    const c = await captured({ kind: "text", text: "c" });
    letGo(q, a);
    letGo(q, b);
    expect(emptyLetGo(q)).toBe(2);
    expect(q.get(a)).toBeUndefined();
    expect(q.get(b)).toBeUndefined();
    expect(q.get(c)?.state).toBe("ready");
    expect(existsSync(join(q.root, a))).toBe(false);
    done();
  });
});

describe("let go and put back by the scoped terminal (Hunt P, 12 November 2026)", () => {
  test("a capture it may not see is no capture: not let go, not put back, not emptied", async () => {
    const { q, captured, staged, done } = setup();
    const clear = await captured({ kind: "text", text: "plain words" });
    const priv = await captured({ kind: "text", text: `card ${CARD}` });
    const checking = staged({ kind: "text", text: "not yet" });
    const now = Date.now();
    for (const id of [priv, checking])
      expect(() => letGo(q, id, now, { scoped: true })).toThrow(/No such capture/);
    expect(q.get(priv)?.state).toBe("ready");
    expect(q.get(checking)?.state).toBe("checking");
    expect(letGo(q, clear, now, { scoped: true })).toEqual({ id: clear, state: "let-go" });
    // Let go from Pompom's own screen, the private one is still not the scoped terminal's.
    letGo(q, priv, now);
    expect(() => putBack(q, priv, now + 1, { scoped: true })).toThrow(/No such capture/);
    expect(q.get(priv)?.state).toBe("let-go");
    expect(emptyLetGo(q, now + 2, { scoped: true })).toBe(1);
    expect(q.get(clear)).toBeUndefined();
    expect(q.get(priv)?.state).toBe("let-go");
    expect(putBack(q, priv, now + 3)).toEqual({ id: priv, state: "ready" });
    done();
  });
});

describe("who may act, judged with the change itself (Codex, 12 November 2026)", () => {
  test("Discard and Keep refuse when the row as changed is not the asker's, and leave it waiting", async () => {
    const { q, vault, writer, captured, done } = setup();
    const id = await captured({ kind: "text", text: "plain words" });
    const no = { ok: () => false, refusal: "That clip is not waiting." };
    expect(() => letGo(q, id, Date.now(), { allows: no })).toThrow(/not waiting/);
    expect(q.get(id)?.state).toBe("ready");
    expect(() =>
      keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "you", allows: no }),
    ).toThrow(/not waiting/);
    // The claim is let go with the refusal: the capture can be kept at once.
    expect(q.get(id)?.state).toBe("ready");
    const kept = keepCapture(q, vault, writer, id, {
      to: { to: "inbox" },
      author: "you",
      allows: { ok: () => true, refusal: "" },
    });
    expect(kept.path).toMatch(/^Inbox\//);
    done();
  });
});

describe("seen and expiry", () => {
  test("seen once; gone 7 days after; never seen never goes; the go-tomorrow count", async () => {
    const { q, captured, done } = setup();
    const seen = await captured({ kind: "text", text: "seen" });
    const never = await captured({ kind: "text", text: "never seen" });
    const now = Date.now();
    expect(markSeen(q, [seen, seen], now)).toBe(1);
    // Seen again later: the first time stands.
    expect(markSeen(q, [seen], now + 1000)).toBe(0);
    expect(q.get(seen)?.first_seen).toBe(now);
    expect(listCaptures(q, { now }).goTomorrow).toBe(0);
    expect(listCaptures(q, { now: now + SEEN_MS - DAY + 1 }).goTomorrow).toBe(1);
    // Not yet: housekeeping leaves it.
    expect(housekeep(q, now + SEEN_MS - 1).expired).toBe(0);
    const after = now + SEEN_MS + 1;
    expect(listCaptures(q, { now: after }).captures.map((c) => c.id)).toEqual([never]);
    expect(housekeep(q, after).expired).toBe(1);
    expect(q.get(seen)).toBeUndefined();
    // A year on, the one never seen still waits.
    housekeep(q, now + 365 * DAY);
    expect(q.get(never)?.state).toBe("ready");
    done();
  });

  test("seen is recorded only for captures waiting for an answer", async () => {
    const { q, vault, writer, captured, done } = setup();
    const kept = await captured({ kind: "text", text: "kept" });
    keepCapture(q, vault, writer, kept, { to: { to: "inbox" }, author: "Me" });
    const gone = await captured({ kind: "text", text: "let go" });
    letGo(q, gone);
    expect(markSeen(q, [kept, gone, "zzzzzzzzzzzzzzzz"])).toBe(0);
    done();
  });

  test("housekeeping leaves a capture a live holder has, for the next round", async () => {
    const { q, captured, done } = setup();
    const id = await captured({ kind: "text", text: "held" });
    const now = Date.now();
    markSeen(q, [id], now - SEEN_MS - 1);
    q.claim(id, ["ready"], now);
    expect(housekeep(q, now).expired).toBe(0);
    expect(q.get(id)).toBeDefined();
    done();
  });
});

describe("housekeeping", () => {
  test("a kept capture goes with its kept/ folder after the day; its note stays", async () => {
    const { q, vault, writer, captured, root, done } = setup();
    const id = await captured({ kind: "text", text: "kept words" });
    const now = Date.now();
    const kept = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me", now });
    expect(kept.state).toBe("kept");
    expect(existsSync(join(q.root, "kept", id))).toBe(true);
    expect(housekeep(q, now + KEPT_MS - 1000).kept).toBe(0);
    const after = (q.get(id)?.decided ?? now) + KEPT_MS + 1;
    expect(housekeep(q, after).kept).toBe(1);
    expect(q.get(id)).toBeUndefined();
    expect(existsSync(join(q.root, "kept", id))).toBe(false);
    expect(existsSync(join(root, kept.path))).toBe(true);
    done();
  });

  test("a checking answer stays past an hour; a new revision returns it", async () => {
    const { q, staged, done } = setup();
    const old = staged({ kind: "text", text: "old answer" });
    const moved = staged({ kind: "text", text: "new revision" });
    const fresh = staged({ kind: "text", text: "fresh answer" });
    const now = Date.now();
    keepWhenChecked(q, old, { to: { to: "inbox" } }, now - PENDING_MS - 1);
    keepWhenChecked(q, moved, { to: { to: "inbox" } }, now);
    q.db.prepare("update captures set revision = 2 where id = ?").run(moved);
    keepWhenChecked(q, fresh, { to: { to: "inbox" } }, now);
    housekeep(q, now);
    expect(q.get(old)?.pending_answer).not.toBeNull();
    expect(q.get(moved)).toMatchObject({ pending_answer: null, back: "changed" });
    expect(q.get(fresh)?.pending_answer).not.toBeNull();
    done();
  });

  test("a damaged queue.db copy goes after 7 days, not before", () => {
    const { q, done } = setup();
    const now = Date.now();
    const old = `queue.db.damaged-${now - DAMAGED_MS - 1}`;
    const recent = `queue.db.damaged-${now - 1000}`;
    for (const f of [old, `${old}-wal`, recent]) writeFileSync(join(q.root, f), "x");
    housekeep(q, now);
    const left = readdirSync(q.root).filter((n) => n.startsWith("queue.db.damaged"));
    expect(left).toEqual([recent]);
    done();
  });
});

describe("the list and show", () => {
  test("newest first, with the queue's use; the scoped terminal sees only clear, checked ones", async () => {
    const { q, captured, staged, done } = setup();
    const clear = await captured({ kind: "text", text: "plain words" });
    const priv = await captured({ kind: "text", text: `card ${CARD}` });
    const unread = await captured({
      kind: "file",
      name: "p.png",
      data: PNG.toString("base64"),
    });
    const checking = staged({ kind: "text", text: "not yet" });
    const all = listCaptures(q);
    expect(all.captures.map((c) => c.id).sort()).toEqual([clear, priv, unread, checking].sort());
    const received = all.captures.map((c) => c.received);
    expect([...received].sort((a, b) => b - a)).toEqual(received);
    expect(all.hidden).toBe(0);
    expect(all.used).toBe(q.used());
    expect(all.limit).toBe(q.limit);
    const scoped = listCaptures(q, { scoped: true });
    expect(scoped.captures.map((c) => c.id)).toEqual([clear]);
    expect(scoped.hidden).toBe(3);
    // Show follows the list: a capture the scoped terminal may not see is no capture.
    for (const id of [priv, unread, checking])
      expect(() => showCapture(q, id, { scoped: true })).toThrow(/No such capture/);
    expect(showCapture(q, clear, { scoped: true }).text).toBe("plain words");
    // "It is public" said for a private capture's revision: listed so, and Keep goes outside
    // Private; never for one not fully read, and no longer once a new revision comes.
    const said = (id: string) => listCaptures(q).captures.find((c) => c.id === id)?.saidPublic;
    expect(said(priv)).toBeUndefined();
    q.makePublic(priv, q.get(priv)?.revision ?? 0);
    expect(said(priv)).toBe(true);
    expect(showCapture(q, priv).saidPublic).toBe(true);
    expect(said(clear)).toBeUndefined();
    expect(() => q.makePublic(unread, q.get(unread)?.revision ?? 0)).toThrow(/could not be read/);
    expect(said(unread)).toBeUndefined();
    done();
  });

  test("show gives the parts, how each was read, and the words", async () => {
    const { q, captured, done } = setup();
    const file = await captured({ kind: "file", name: "p.png", data: PNG.toString("base64") });
    const shown = showCapture(q, file);
    expect(shown.parts).toEqual([
      { file: "file", as: "file", name: "p.png", type: "picture", read: "none", size: PNG.length },
    ]);
    expect(shown.text).toBe("");
    expect(shown.privacy).toBe("unread");
    const text = await captured({ kind: "text", text: "hello there" });
    const t = showCapture(q, text);
    expect(t.parts).toEqual([{ file: "text.txt", as: "text", type: "text", read: "full" }]);
    expect(t.text).toBe("hello there");
    expect(t.truncated).toBe(false);
    expect(t.revision).toBe(1);
    // Past 200,000 characters: the first of them shown and said to be cut, all of them for Copy.
    const long = "word ".repeat(50_000);
    const big = await captured({ kind: "text", text: long });
    const cut = showCapture(q, big);
    expect(cut.text.length).toBe(200_000);
    expect(cut.truncated).toBe(true);
    const whole = showCapture(q, big, { full: true });
    expect(whole.text).toBe(long);
    expect(whole.truncated).toBe(false);
    done();
  });

  test("a kept capture names its note and change, never for the scoped terminal", async () => {
    const { q, vault, writer, captured, done } = setup();
    const id = await captured({ kind: "text", text: "to keep" });
    const kept = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "Me" });
    const full = showCapture(q, id);
    expect(full.notePath).toBe(kept.path);
    expect(full.changeId).toBe(kept.changeId);
    expect(full.text).toBe("to keep");
    expect(listCaptures(q).captures[0]?.notePath).toBe(kept.path);
    const scoped = showCapture(q, id, { scoped: true });
    expect(scoped.notePath).toBeUndefined();
    expect(scoped.changeId).toBeUndefined();
    expect(listCaptures(q, { scoped: true }).captures[0]?.notePath).toBeUndefined();
    done();
  });

  test("each capture says what the tray and the card need: its revision, its picture's size, whether it has words, its change", async () => {
    const { q, vault, writer, captured, staged, done } = setup();
    // A PNG's header alone: its size is read from it, nothing decodes it.
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "latin1");
    png.writeUInt32BE(640, 16);
    png.writeUInt32BE(1200, 20);
    const picture = await captured({
      kind: "file",
      name: "tall.png",
      data: png.toString("base64"),
    });
    const svg = await captured({
      kind: "file",
      name: "a.svg",
      data: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
      ).toString("base64"),
    });
    const bmp = Buffer.alloc(54);
    bmp.write("BM", 0, "latin1");
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(30, 18);
    bmp.writeInt32LE(20, 22);
    const notShown = await captured({ kind: "file", name: "b.bmp", data: bmp.toString("base64") });
    const words = await captured({ kind: "text", text: "some words" });
    const link = await captured({ kind: "link", url: "https://example.com/a" });
    const checking = staged({ kind: "text", text: "not yet" });
    const byId = () => new Map(listCaptures(q).captures.map((c) => [c.id, c]));
    let list = byId();
    expect(list.get(picture)).toMatchObject({
      revision: 1,
      picture: { width: 640, height: 1200 },
      words: false,
    });
    // An SVG is words, never a picture shown; a BMP is a picture the card cannot show.
    expect(list.get(svg)).toMatchObject({ picture: null, words: true });
    expect(list.get(notShown)).toMatchObject({ picture: null, words: false });
    expect(list.get(words)).toMatchObject({ picture: null, words: true });
    expect(list.get(link)).toMatchObject({ picture: null, words: true });
    // Nothing is known before the check.
    expect(list.get(checking)).toMatchObject({ picture: null, words: false });
    expect(list.get(words)?.changeId).toBeUndefined();
    const kept = keepCapture(q, vault, writer, words, { to: { to: "inbox" }, author: "Me" });
    list = byId();
    expect(list.get(words)?.changeId).toBe(kept.changeId);
    expect(
      listCaptures(q, { scoped: true }).captures.find((c) => c.id === words)?.changeId,
    ).toBeUndefined();
    expect(listCaptures(q).full).toBe(false);
    done();
  });

  test("while checking, a capture whose file part starts as a picture says firstPicture (web I3)", async () => {
    const { q, staged, captured, done } = setup();
    const picture = staged({ kind: "file", name: "shot.png", data: PNG.toString("base64") });
    // Named as a picture, but its bytes are not one: its name never decides.
    const fake = staged({
      kind: "file",
      name: "notes.png",
      data: Buffer.from("plain words").toString("base64"),
    });
    const words = staged({ kind: "text", text: "not a picture" });
    const checked = await captured({
      kind: "file",
      name: "done.png",
      data: PNG.toString("base64"),
    });
    const byId = new Map(listCaptures(q).captures.map((c) => [c.id, c]));
    expect(byId.get(picture)?.firstPicture).toBe(true);
    expect(showCapture(q, picture).firstPicture).toBe(true);
    expect(byId.get(fake)?.firstPicture).toBeUndefined();
    expect(byId.get(words)?.firstPicture).toBeUndefined();
    // Once checked, its picture's facts say it: the hint is only for while it checks.
    expect(byId.get(checked)?.firstPicture).toBeUndefined();
    done();
  });

  test("the queue is full when less room is left than the largest capture takes", () => {
    const dir = mkdtempSync(join(work, "full-"));
    const open = (limit: number) =>
      CaptureQueue.open({
        root: join(dir, "captures", "vaultid0000000000"),
        vaultId: "vaultid0000000000",
        vaultPath: dir,
        vaultIdAt: () => undefined,
        queueLimit: limit,
      });
    let q = open(40 * 1024 * 1024);
    submitCapture(q, { kind: "text", text: "x".repeat(16 * 1024 * 1024) }, { route: "terminal" });
    expect(listCaptures(q).full).toBe(true);
    q.close();
    q = open(2 * 1024 * 1024 * 1024);
    expect(listCaptures(q).full).toBe(false);
    q.close();
  });

  test("a queue made before step 3 gains what the check learnt, and lists as before", () => {
    const dir = mkdtempSync(join(work, "old-"));
    const o = {
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: dir,
      vaultIdAt: () => undefined,
    };
    let q = CaptureQueue.open(o);
    const { id } = submitCapture(q, { kind: "text", text: "from before" }, { route: "terminal" });
    q.db.exec("alter table captures drop column facts");
    q.db.pragma("user_version = 1");
    q.close();
    q = CaptureQueue.open(o);
    expect(listCaptures(q).captures.map((c) => [c.id, c.picture, c.words])).toEqual([
      [id, null, false],
    ]);
    q.close();
  });

  test("the list and show write nothing, even with captures past their time", async () => {
    const { q, captured, done } = setup();
    const id = await captured({ kind: "text", text: "old" });
    letGo(q, id, 1);
    const before = JSON.stringify(q.db.prepare("select * from captures").all());
    expect(listCaptures(q).captures).toEqual([]);
    expect(() => showCapture(q, id)).toThrow(/No such capture/);
    expect(JSON.stringify(q.db.prepare("select * from captures").all())).toBe(before);
    expect(existsSync(join(q.root, id))).toBe(true);
    done();
  });
});

describe("the Claude review's cases (round 1)", () => {
  test("put back after its seven days would have run out: waiting again, not purged", async () => {
    const { q, captured, done } = setup();
    const id = await captured({ kind: "text", text: "late" });
    const now = Date.now();
    markSeen(q, [id], now);
    letGo(q, id, now + SEEN_MS - 2 * 3600_000);
    const back = now + SEEN_MS + 3600_000;
    expect(putBack(q, id, back).state).toBe("ready");
    expect(q.get(id)?.first_seen).toBeNull();
    expect(listCaptures(q, { now: back }).captures.map((c) => c.id)).toEqual([id]);
    expect(housekeep(q, back).expired).toBe(0);
    done();
  });
});
