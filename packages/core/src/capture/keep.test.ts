// Keep (docs/capture-step2-plan.md part D): each destination through the privacy gate, the note as
// kept (trusted properties, task boxes escaped, a file's own properties fenced, a link without its
// query), the four steps leaving the capture kept with its folder in kept/, a name taken underneath
// tried again with a new attempt, and a keeper that lost its claim writing nothing.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { captureList, captureShow } from "../commands/capture-commands.ts";
import { escapeTasks } from "../tasks/inert.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import type { ChangeRequest } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { allowed } from "./allowed.ts";
import { checkCapture } from "./check.ts";
import {
  ALREADY_KEEPING,
  asBody,
  cancelKeep,
  carryOut,
  type Destination,
  fenceProperties,
  keepCapture,
  keepWhenChecked,
  NOT_SEEN,
  PENDING_MS,
  PRIVATE_FOLDER_ONLY,
  PRIVATE_ONLY,
  pendingDue,
  settleCaptureChange,
  unkeepCapture,
  WAITS_IN_HISTORY,
  withoutAdded,
} from "./keep.ts";
import {
  housekeep,
  letGo,
  listCaptures,
  putBack,
  recheckCapture,
  SEEN_MS,
  showCapture,
  waitingCount,
} from "./lifecycle.ts";
import { CaptureQueue } from "./queue.ts";
import { journalOf, keyOf } from "./settle.ts";
import { type SubmitInput, submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-keep-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A card number that passes Luhn: the check makes its capture private. */
const CARD = "4111 1111 1111 1111";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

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
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  /** A capture submitted from the terminal and checked: waiting for an answer. */
  const captured = async (input: SubmitInput) => {
    const { id } = submitCapture(q, input, { route: "terminal" });
    await checkCapture(q, id);
    return id;
  };
  const done = () => {
    q.close();
    writer.close();
  };
  return { root, vault, writer, q, put, read, captured, done };
}

describe("the words as kept", () => {
  test("task boxes escaped, in lists, numbered lists and quotes; other brackets left", () => {
    expect(
      escapeTasks("- [ ] 09:00 call\n* [x] done\n1. [ ] one\n> - [ ] quoted\n[ ] not a task"),
    ).toBe("- \\[ ] 09:00 call\n* \\[x] done\n1. \\[ ] one\n> - \\[ ] quoted\n[ ] not a task");
  });

  test("a file's own properties kept as a fenced yaml block, never the note's", () => {
    expect(fenceProperties("---\ntags: [a]\nremind: 9am\n---\n# Body\n")).toBe(
      "```yaml\ntags: [a]\nremind: 9am\n```\n# Body\n",
    );
    expect(fenceProperties("```\n---\nx: 1\n---\n")).toBe("```\n---\nx: 1\n---\n");
    expect(fenceProperties("---\nx: ```\n---\n")).toBe("````yaml\nx: ```\n````\n");
    expect(asBody("---\r\nx: 1\r\n---\r\n- [ ] t\r\n")).toBe("```yaml\nx: 1\n```\n- \\[ ] t\n");
  });
});

describe("Keep", () => {
  test("a clear text: a note in Inbox, kept as one change under its key, the folder in kept/", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Grocery list\n- [ ] milk\n" });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out).toMatchObject({ id, state: "kept", path: "Inbox/Grocery list.md", private: false });
    const note = s.read(out.path);
    expect(note).toMatch(
      /^---\nid: \S+\nsource: "terminal"\ncaptured: "\d{4}-\d\d-\d\dT\d\d:\d\d"\n---\n/,
    );
    expect(note).toContain("Grocery list\n- \\[ ] milk\n");
    expect(s.writer.changeKeyed(keyOf(id, 1, 1))).toEqual({ id: out.changeId, state: "done" });
    expect(s.q.get(id)).toMatchObject({
      state: "kept",
      change_id: out.changeId,
      note_path: out.path,
      attempt: 1,
      claim_pid: null,
    });
    expect(existsSync(join(s.q.root, "kept", id))).toBe(true);
    expect(existsSync(join(s.q.root, id))).toBe(false);
    s.done();
  });

  test("words holding a NUL character are kept like any other (review of part F)", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Odd bytes\nbefore\u0000after\n" });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.state).toBe("kept");
    expect(s.read(out.path)).toContain("before\u0000after");
    s.done();
  });

  test("a private capture goes to Private/Inbox, and Keep private takes a clear one there", async () => {
    const s = setup();
    const secret = await s.captured({ kind: "text", text: `Card ${CARD}` });
    expect(s.q.get(secret)?.privacy).toBe("private");
    const a = keepCapture(s.q, s.vault, s.writer, secret, { to: { to: "inbox" }, author: "you" });
    expect(a).toMatchObject({ path: "Private/Inbox/Card 4111 1111 1111 1111.md", private: true });
    const clear = await s.captured({ kind: "text", text: "Plain words" });
    const b = keepCapture(s.q, s.vault, s.writer, clear, { to: { to: "private" }, author: "you" });
    expect(b.path).toBe("Private/Inbox/Plain words.md");
    s.done();
  });

  test("Add to a note: a private capture only to a private note, judged when written", async () => {
    const s = setup();
    s.put("Ideas.md", "# Ideas\n\nOne.\n");
    s.put("Private/Diary.md", "Today.");
    const secret = await s.captured({ kind: "text", text: `Card ${CARD}` });
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, secret, {
        to: { to: "note", path: "Ideas.md" },
        author: "you",
      }),
    ).toThrow(PRIVATE_ONLY);
    // Refused before anything began: still waiting, its claim given back.
    expect(s.q.get(secret)).toMatchObject({ state: "ready", attempt: 0, claim_pid: null });
    expect(s.read("Ideas.md")).toBe("# Ideas\n\nOne.\n");
    const out = keepCapture(s.q, s.vault, s.writer, secret, {
      to: { to: "note", path: "Private/Diary.md" },
      author: "you",
    });
    expect(out.path).toBe("Private/Diary.md");
    expect(s.read("Private/Diary.md")).toBe(
      `Today.\n\n## Card 4111 1111 1111 1111\n\nCard ${CARD}\n`,
    );
    const clear = await s.captured({ kind: "text", text: "Two" });
    keepCapture(s.q, s.vault, s.writer, clear, {
      to: { to: "note", path: "Ideas.md" },
      author: "you",
    });
    expect(s.read("Ideas.md")).toBe("# Ideas\n\nOne.\n\n## Two\n\nTwo\n");
    // A note written with CRLF gets the capture in CRLF too, never mixed.
    s.put("Windows.md", "# Windows\r\n\r\nOne.\r\n");
    const crlf = await s.captured({ kind: "text", text: "Four\nlines" });
    keepCapture(s.q, s.vault, s.writer, crlf, {
      to: { to: "note", path: "Windows.md" },
      author: "you",
    });
    expect(s.read("Windows.md")).toBe(
      "# Windows\r\n\r\nOne.\r\n\r\n## Four\r\n\r\nFour\r\nlines\r\n",
    );
    const other = await s.captured({ kind: "text", text: "Three" });
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, other, {
        to: { to: "note", path: "Missing.md" },
        author: "you",
      }),
    ).toThrow(/No such note/);
    s.done();
  });

  test("Add to today's note makes it when missing; a private capture is refused there", async () => {
    const s = setup();
    const now = Date.now();
    const id = await s.captured({ kind: "text", text: "For today" });
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today" },
      author: "you",
      now,
    });
    expect(out.path).toBe(dailyPathOf(dayOn(now)));
    // In the day, a line with its time, never a heading that would split the day (Day-first D).
    expect(s.read(out.path)).toMatch(/^---\nid: \S+\n---\n\n\d\d:\d\d · For today\n\nFor today\n$/);
    const secret = await s.captured({ kind: "text", text: `Card ${CARD}` });
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, secret, { to: { to: "today" }, author: "you", now }),
    ).toThrow(PRIVATE_ONLY);
    s.done();
  });

  test("today's default: a private capture goes to Private/Inbox while the day is public, nothing of it in the day; into a private day it goes (Day-first D, decision 10a)", async () => {
    const s = setup();
    const now = new Date(2026, 11, 2, 9, 42).getTime();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Wed\n\nMorning words.\n");
    const secret = await s.captured({ kind: "text", text: `Card ${CARD}` });
    const out = keepCapture(s.q, s.vault, s.writer, secret, {
      to: { to: "today", privateToInbox: true },
      author: "you",
      now,
    });
    expect(out.path.startsWith("Private/Inbox/")).toBe(true);
    expect(out.private).toBe(true);
    expect(s.read(day)).toBe("# Wed\n\nMorning words.\n");
    // A clear capture with the same answer lands in the day, after your words, with its time.
    const clear = await s.captured({ kind: "text", text: "Seen on the way" });
    const kept = keepCapture(s.q, s.vault, s.writer, clear, {
      to: { to: "today", privateToInbox: true },
      author: "you",
      now,
    });
    expect(kept.path).toBe(day);
    expect(s.read(day)).toBe(
      "# Wed\n\nMorning words.\n\n09:42 · Seen on the way\n\nSeen on the way\n",
    );
    // A name given on the card is the line's words, made words only.
    const named = await s.captured({ kind: "text", text: "Named one" });
    keepCapture(s.q, s.vault, s.writer, named, {
      to: { to: "today", name: "From the bus [[x]] #tag", privateToInbox: true },
      author: "you",
      now,
    });
    expect(s.read(day)).toContain("\n09:42 · From the bus");
    expect(s.read(day)).not.toContain("[[x]]");
    // A private day takes a private capture.
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    s.put(day, "# Wed #health\n");
    const second = await s.captured({ kind: "text", text: `Card again ${CARD}` });
    const inDay = keepCapture(s.q, s.vault, s.writer, second, {
      to: { to: "today", privateToInbox: true },
      author: "you",
      now,
    });
    expect(inDay.path).toBe(day);
    expect(s.read(day)).toContain("09:42 · ");
    s.done();
  });

  test("a submitted Markdown file becomes the body: its properties fenced, its tasks not tasks", async () => {
    const s = setup();
    const md = "---\ntags: [work]\n---\n# Plan\n- [ ] 09:00 call ⏰ 08:45\n";
    const id = await s.captured({
      kind: "file",
      name: "plan.md",
      data: Buffer.from(md).toString("base64"),
    });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    const note = s.read(out.path);
    expect(note).toContain("```yaml\ntags: [work]\n```\n# Plan\n- \\[ ] 09:00 call ⏰ 08:45\n");
    // Only Pompom's own properties: none of the file's.
    expect(note.split("---")[1]).not.toContain("tags");
    expect(existsSync(join(s.root, "Attachments"))).toBe(false);
    s.done();
  });

  test("a link kept without its query unless the whole address is asked for", async () => {
    const s = setup();
    const url = "https://example.com/a?utm=1&token=x#top";
    const a = await s.captured({ kind: "link", url });
    const out = keepCapture(s.q, s.vault, s.writer, a, { to: { to: "inbox" }, author: "you" });
    expect(s.read(out.path)).toContain('url: "https://example.com/a"');
    expect(s.read(out.path)).toContain("<https://example.com/a>");
    const b = await s.captured({ kind: "link", url });
    const full = keepCapture(s.q, s.vault, s.writer, b, {
      to: { to: "inbox" },
      author: "you",
      fullAddress: true,
    });
    expect(s.read(full.path)).toContain(`<${url}>`);
    s.done();
  });

  test("a picture is not read yet, so private: kept in Private/Attachments and shown", async () => {
    const s = setup();
    const id = await s.captured({ kind: "file", name: "shot.png", data: PNG.toString("base64") });
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out).toMatchObject({ path: "Private/Inbox/shot.md", private: true });
    expect(s.read(out.path)).toContain("![[Private/Attachments/shot.png]]");
    expect(readFileSync(join(s.root, "Private/Attachments/shot.png"))).toEqual(PNG);
    s.done();
  });
});

describe("the terminal without the Private grant", () => {
  test("keeps a clear capture into a public note only, and never a private one", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const clear = await s.captured({ kind: "text", text: "Plain" });
    const secret = await s.captured({ kind: "text", text: `Card ${CARD}` });
    for (const [id, to] of [
      [clear, { to: "note", path: "Private/Diary.md" }],
      [clear, { to: "private" }],
      [secret, { to: "inbox" }],
    ] as const)
      expect(() =>
        keepCapture(s.q, s.vault, s.writer, id, { to, author: "you", seesPrivate: false }),
      ).toThrow(NOT_SEEN);
    expect(s.read("Private/Diary.md")).toBe("Today.");
    const out = keepCapture(s.q, s.vault, s.writer, clear, {
      to: { to: "inbox" },
      author: "you",
      seesPrivate: false,
    });
    expect(out.path).toBe("Inbox/Plain.md");
    s.done();
  });
});

describe("Keep's steps", () => {
  test("a file appearing at the chosen name lands nothing: the next free name, a new attempt", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Taken" });
    const change = s.writer.change.bind(s.writer);
    let first = true;
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      if (first) {
        first = false;
        s.put("Inbox/Taken.md", "someone else's");
      }
      return change(req);
    };
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.path).toBe("Inbox/Taken 2.md");
    expect(s.read("Inbox/Taken.md")).toBe("someone else's");
    expect(s.q.get(id)).toMatchObject({ state: "kept", attempt: 2 });
    expect(s.writer.changeKeyed(keyOf(id, 1, 1))).toBeNull();
    s.done();
  });

  test("a retry keeps the privacy the first attempt chose: a note made public meanwhile is refused (Codex, bridge-3 finding 7)", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    s.put("Health.md", "---\ntags: [health]\n---\n# Health\n");
    const id = await s.captured({ kind: "text", text: "Walk after lunch" });
    expect(s.q.get(id)?.privacy).toBe("clear");
    const change = s.writer.change.bind(s.writer);
    let first = true;
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      if (first) {
        first = false;
        // Kept into a private note: chosen private. Its tag taken off before the write lands.
        s.put("Health.md", "# Health\n");
      }
      return change(req);
    };
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, {
        to: { to: "note", path: "Health.md" },
        author: "you",
      }),
    ).toThrow(PRIVATE_ONLY);
    expect(s.read("Health.md")).toBe("# Health\n");
    // Still private by the first attempt's choice, and waiting again with its claim given back.
    expect(s.q.get(id)).toMatchObject({ state: "ready", privacy: "private", claim_pid: null });
    s.done();
  });

  test("the same with the capture made public by capture public beforehand (Claude review)", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    s.put("Health.md", "---\ntags: [health]\n---\n# Health\n");
    const id = await s.captured({ kind: "text", text: "Walk after lunch" });
    s.q.db.prepare("update captures set public_rev = revision where id = ?").run(id);
    const change = s.writer.change.bind(s.writer);
    let first = true;
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      if (first) {
        first = false;
        s.put("Health.md", "# Health\n");
      }
      return change(req);
    };
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, {
        to: { to: "note", path: "Health.md" },
        author: "you",
      }),
    ).toThrow(PRIVATE_ONLY);
    expect(s.read("Health.md")).toBe("# Health\n");
    s.done();
  });

  test("a keeper whose claim was taken over meanwhile writes nothing", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Fenced" });
    const change = s.writer.change.bind(s.writer);
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      // Paused past its claim: another process took it over before the change.
      s.q.db.prepare("update captures set claim_gen = claim_gen + 1 where id = ?").run(id);
      return change(req);
    };
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" }),
    ).toThrow(/no longer yours/);
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    expect(s.writer.changesKeyed(`capture:${id}:`)).toEqual([]);
    // Left as the new holder has it, for it (or recovery) to settle.
    expect(s.q.get(id)?.state).toBe("keeping");
    s.done();
  });

  test("refused while checking, while partly kept, and once kept", async () => {
    const s = setup();
    const { id } = submitCapture(s.q, { kind: "text", text: "Soon" }, { route: "terminal" });
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" }),
    ).toThrow(/still being checked/);
    await checkCapture(s.q, id);
    s.q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" }),
    ).toThrow(WAITS_IN_HISTORY);
    s.q.db.prepare("update captures set state = 'ready' where id = ?").run(id);
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" }),
    ).toThrow(/already saved/);
    s.done();
  });
});

describe("Keep once checked (--when-checked)", () => {
  const sent = (s: ReturnType<typeof setup>, text: string) =>
    submitCapture(s.q, { kind: "text", text }, { route: "terminal" }).id;

  test.each(["state", "privacy"])(
    "part C: an answer outlives an hour while %s is checking",
    async (checking) => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 3, 10));
      const s = setup();
      try {
        const id = sent(s, "Deferred answer");
        keepWhenChecked(s.q, id, { to: { to: "inbox" } });
        if (checking === "privacy")
          s.q.db.prepare("update captures set state = 'ready' where id = ?").run(id);
        else s.q.db.prepare("update captures set privacy = 'clear' where id = ?").run(id);
        clock.mockReturnValue(Date.now() + 2 * PENDING_MS);
        housekeep(s.q);
        expect(s.q.get(id)?.pending_answer).not.toBeNull();
        expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
        expect(s.q.get(id)?.pending_answer).not.toBeNull();
        expect(readdirSync(s.root)).toEqual([]);
        s.q.db
          .prepare("update captures set state = 'checking', privacy = 'checking' where id = ?")
          .run(id);
        await checkCapture(s.q, id);
        const finished = Date.now();
        clock.mockReturnValue(finished + PENDING_MS - 1);
        expect(pendingDue(s.q)).toContain(id);
        expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
          state: "kept",
        });
        expect(s.read("Inbox/Deferred answer.md")).toContain("Deferred answer");
      } finally {
        s.done();
        clock.mockRestore();
      }
    },
  );

  test("part C: a recorded save writes no vault file before publication", async () => {
    const s = setup();
    try {
      const id = sent(s, "Only after checking");
      keepWhenChecked(s.q, id, { to: { to: "inbox" } });
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
      expect(readdirSync(s.root)).toEqual([]);
      expect(s.q.get(id)?.pending_answer).not.toBeNull();
      await checkCapture(s.q, id);
      expect(readdirSync(s.root)).toEqual([]);
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
        state: "kept",
      });
      expect(s.read("Inbox/Only after checking.md")).toContain("Only after checking");
    } finally {
      s.done();
    }
  });

  test("part C: a recorded answer stays out of the waiting count and survives seven-day housekeeping", async () => {
    const s = setup();
    try {
      const id = sent(s, "Long deferred answer");
      keepWhenChecked(s.q, id, { to: { to: "inbox" } });
      s.q.db
        .prepare("update captures set first_seen = ? where id = ?")
        .run(Date.now() - SEEN_MS - 1, id);
      expect(waitingCount(s.q)).toBe(0);
      expect(listCaptures(s.q).goTomorrow).toBe(0);
      housekeep(s.q);
      expect(s.q.get(id)?.pending_answer).not.toBeNull();
      await checkCapture(s.q, id);
      housekeep(s.q, Date.now() + PENDING_MS + 1000);
      expect(s.q.get(id)).toMatchObject({
        back: "expired",
        first_seen: null,
        pending_answer: null,
      });
      expect(waitingCount(s.q)).toBe(1);
    } finally {
      s.done();
    }
  });

  test.each(["carry", "housekeep"])(
    "part C: expired and changed answers return with reasons through %s",
    async (route) => {
      const s = setup();
      try {
        for (const reason of ["expired", "changed"] as const) {
          const id = sent(s, reason);
          keepWhenChecked(s.q, id, { to: { to: "inbox" } });
          await checkCapture(s.q, id);
          if (reason === "changed")
            s.q.db.prepare("update captures set revision = revision + 1 where id = ?").run(id);
          const now = Date.now() + PENDING_MS + 1000;
          if (route === "carry") {
            expect(pendingDue(s.q)).toContain(id);
            carryOut(s.q, s.vault, s.writer, id, { author: "you", now });
          } else housekeep(s.q, now);
          expect(s.q.get(id)).toMatchObject({ state: "ready", back: reason, pending_answer: null });
          const shown = showCapture(s.q, id, { now });
          const listed = listCaptures(s.q, { now });
          expect(captureShow.output.parse(shown)).toMatchObject({ back: reason, pending: false });
          expect(captureList.output.parse(listed).captures.find((c) => c.id === id)).toMatchObject({
            back: reason,
            pending: false,
          });
          expect(captureShow.format?.(shown)).toContain(reason);
          expect(captureList.format?.(listed)).toContain(reason);
        }
        expect(readdirSync(s.root)).toEqual([]);
      } finally {
        s.done();
      }
    },
  );

  test("part C: a failed recorded save returns with its reason", async () => {
    const s = setup();
    try {
      const id = sent(s, "Cannot save");
      keepWhenChecked(s.q, id, { to: { to: "note", path: "Missing.md" } });
      await checkCapture(s.q, id);
      expect(() => carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toThrow();
      expect(s.q.get(id)).toMatchObject({ state: "ready", back: "failed", pending_answer: null });
      expect(listCaptures(s.q).captures.find((c) => c.id === id)).toMatchObject({
        back: "failed",
        pending: false,
      });
      expect(readdirSync(s.root)).toEqual([]);
    } finally {
      s.done();
    }
  });

  test("part C: recovery returns a recorded save interrupted before its journal write", async () => {
    const s = setup();
    const id = sent(s, "Interrupted answer");
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    await checkCapture(s.q, id);
    // Keep's first committed step, before writer.change is called. No journal change exists.
    s.q.db
      .prepare(`update captures set state = 'keeping', attempt = 1,
      records_id = ?, journal_high = ?, pending_answer = null, pending_rev = null,
      pending_at = null where id = ?`)
      .run(s.writer.records.recordsId(), s.writer.records.highestChangeId(), id);
    s.q.close();
    const q = CaptureQueue.open({
      root: s.q.root,
      vaultId: "vaultid0000000000",
      vaultPath: s.root,
      vaultIdAt: () => undefined,
      journal: () => journalOf(s.writer),
    });
    try {
      q.recover();
      expect(q.get(id)).toMatchObject({ state: "ready", back: "failed", pending_checked_at: null });
      expect(readdirSync(s.root)).toEqual([]);
    } finally {
      q.close();
      s.writer.close();
    }
  });

  test.each(["keep", "cancel", "discard", "record"])(
    "part C: %s clears a returned answer's reason",
    async (action) => {
      const s = setup();
      try {
        const id = sent(s, "Returned answer");
        if (action !== "record") await checkCapture(s.q, id);
        s.q.db.prepare("update captures set back = 'failed' where id = ?").run(id);
        if (action === "keep")
          keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
        if (action === "cancel") cancelKeep(s.q, id);
        if (action === "discard") letGo(s.q, id);
        if (action === "record") keepWhenChecked(s.q, id, { to: { to: "inbox" } });
        expect(s.q.get(id)?.back).toBeNull();
      } finally {
        s.done();
      }
    },
  );

  test("part C: a private result for Projects returns asking with destinations, without private words", async () => {
    const s = setup();
    try {
      s.put("Projects/.keep", "");
      const id = sent(s, `Card ${CARD}`);
      keepWhenChecked(s.q, id, { to: { to: "inbox", folder: "Projects", name: "Receipt" } });
      expect(listCaptures(s.q).captures.find((c) => c.id === id)).toMatchObject({ pending: true });
      await checkCapture(s.q, id);
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
        id,
        state: "turned-private",
      });
      const shown = captureList.output.parse(listCaptures(s.q)).captures.find((c) => c.id === id);
      expect(shown).toMatchObject({
        state: "ready",
        pending: false,
        asking: { name: "Receipt", requested: "Projects", destination: "Private's Inbox" },
      });
      expect(JSON.stringify(shown?.asking)).not.toContain(CARD);
      expect(readdirSync(join(s.root, "Projects"))).toEqual([".keep"]);
      expect(existsSync(join(s.root, "Private"))).toBe(false);
      housekeep(s.q, Date.now() + PENDING_MS * 2);
      expect(listCaptures(s.q).captures.find((c) => c.id === id)?.asking).toEqual(shown?.asking);
    } finally {
      s.done();
    }
  });

  test("recorded while checking, carried out once when the check ends", async () => {
    const s = setup();
    const id = sent(s, "Later");
    expect(keepWhenChecked(s.q, id, { to: { to: "inbox" } })).toBe("pending");
    expect(s.q.get(id)).toMatchObject({ pending_rev: 1 });
    // Still being checked: nothing yet, the answer kept.
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
    expect(s.q.get(id)?.pending_answer).not.toBeNull();
    expect(await checkCapture(s.q, id)).toEqual({ checked: true, pending: true });
    const out = carryOut(s.q, s.vault, s.writer, id, { author: "you" });
    expect(out).toMatchObject({ state: "kept", path: "Inbox/Later.md" });
    expect(s.q.get(id)).toMatchObject({ state: "kept", pending_answer: null, pending_rev: null });
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
    // A waiting capture is kept at once instead.
    const ready = await s.captured({ kind: "text", text: "Now" });
    expect(keepWhenChecked(s.q, ready, { to: { to: "inbox" } })).toBe("now");
    s.done();
  });

  test("Save to today from a page with the day open: left for that page once checked, carried out when it asks or its while is up (Day-first D, Codex)", async () => {
    const s = setup();
    const asked = new Date(2026, 11, 2, 23, 50).getTime();
    const id = sent(s, "For the page");
    expect(
      keepWhenChecked(s.q, id, { to: { to: "today", privateToInbox: true }, byTab: true }, asked),
    ).toBe("pending");
    await checkCapture(s.q, id);
    // The server's own carrying out leaves it for the page within its while (an hour; checked a
    // minute after asking, on the test's own clock, so it holds on any real day).
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you", now: asked + 60_000 })).toBeNull();
    expect(s.q.get(id)?.pending_answer).not.toBeNull();
    // The page (or the server, its while up) carries it out, as of when it was asked.
    const out = carryOut(s.q, s.vault, s.writer, id, {
      author: "you",
      force: true,
      // Forty minutes on, past midnight but within its while: the day is still the one asked on.
      now: asked + 40 * 60_000,
    });
    expect(out).toMatchObject({ state: "kept", path: dailyPathOf(dayOn(asked)) });
    expect(s.read(dailyPathOf(dayOn(asked)))).toContain("\n23:50 · For the page\n");
    s.done();
  });

  test("Save to today while checking: its line's time and its day are when it was asked, not when the check ended (Day-first D, Claude review)", async () => {
    const s = setup();
    const asked = new Date(2026, 11, 2, 23, 50).getTime();
    const id = sent(s, "Late at night");
    expect(keepWhenChecked(s.q, id, { to: { to: "today", privateToInbox: true } }, asked)).toBe(
      "pending",
    );
    await checkCapture(s.q, id);
    const out = carryOut(s.q, s.vault, s.writer, id, {
      author: "you",
      now: new Date(2026, 11, 3, 0, 20).getTime(),
    });
    expect(out).toMatchObject({ state: "kept", path: dailyPathOf(dayOn(asked)) });
    expect(s.read(dailyPathOf(dayOn(asked)))).toContain("\n23:50 · Late at night\n");
    s.done();
  });

  test("refused on a retry, after a note turned public: the card still asks (Codex review)", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    s.put("Health.md", "---\ntags: [health]\n---\n# Health\n");
    const id = sent(s, "Walk after lunch");
    const to = { to: "note", path: "Health.md" } as const;
    keepWhenChecked(s.q, id, { to });
    await checkCapture(s.q, id);
    const change = s.writer.change.bind(s.writer);
    let first = true;
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      if (first) {
        first = false;
        s.put("Health.md", "# Health\n");
      }
      return change(req);
    };
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
      id,
      state: "turned-private",
    });
    expect(s.read("Health.md")).toBe("# Health\n");
    expect(s.q.get(id)).toMatchObject({ state: "ready", pending_rev: 1 });
    expect(JSON.parse(s.q.get(id)?.pending_answer ?? "null")).toMatchObject({ to, asking: true });
    s.done();
  });

  test("turned private: nothing kept and the card asks again, unless the answer was private", async () => {
    const s = setup();
    s.put("Ideas.md", "Ideas\n");
    for (const to of [
      { to: "inbox" },
      { to: "today" },
      { to: "note", path: "Ideas.md" },
    ] as const) {
      const id = sent(s, `Card ${CARD}`);
      keepWhenChecked(s.q, id, { to });
      await checkCapture(s.q, id);
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
        id,
        state: "turned-private",
      });
      // The answer stays, as a question for the user (step 3), never carried out again.
      expect(s.q.get(id)?.state).toBe("ready");
      expect(JSON.parse(s.q.get(id)?.pending_answer ?? "null")).toMatchObject({ to, asking: true });
      expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
      expect(JSON.parse(s.q.get(id)?.reasons ?? "[]")).toContain("turned-private");
    }
    expect(s.read("Ideas.md")).toBe("Ideas\n");
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    const id = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, id, { to: { to: "private" } });
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
      private: true,
    });
    s.done();
  });

  test("a recheck that comes back clear withdraws the question where it is published: the first answer stands, found by recovery after a restart (decision 36, review round 2)", async () => {
    const s = setup();
    const id = sent(s, "Plain words, read the second time");
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    // Not read the first time (the checker stopped): not read, so private, and the Save asks.
    await checkCapture(s.q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(s.q.get(id)?.privacy).toBe("unread");
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
      id,
      state: "turned-private",
    });
    expect(pendingDue(s.q)).not.toContain(id);
    // Try again: read in full this time, and clear. The real recheck and check, nothing set by hand.
    recheckCapture(s.q, id);
    expect(await checkCapture(s.q, id)).toEqual({ checked: true, pending: true });
    expect(s.q.get(id)?.privacy).toBe("clear");
    // Withdrawn in the row itself, in the check's own transaction: the answer as first given.
    const given = JSON.parse(s.q.get(id)?.pending_answer ?? "null");
    expect(given).toMatchObject({ to: { to: "inbox" } });
    expect(given.asking).toBeUndefined();
    // A restart before it was carried out: a queue opened again finds it due (recovery), and
    // carrying it out keeps it where the user first said.
    const again = CaptureQueue.open({
      root: s.q.root,
      vaultId: "vaultid0000000000",
      vaultPath: s.root,
      vaultIdAt: () => undefined,
    });
    try {
      expect(pendingDue(again)).toContain(id);
      expect(carryOut(again, s.vault, s.writer, id, { author: "you" })).toMatchObject({
        state: "kept",
      });
    } finally {
      again.close();
    }
    expect(s.q.get(id)?.pending_answer ?? null).toBeNull();
    expect(existsSync(join(s.root, "Inbox"))).toBe(true);
    s.done();
  });

  test("a recheck that comes back private still asks: never carried out, never due (decision 36)", async () => {
    const s = setup();
    const id = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    await checkCapture(s.q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
      id,
      state: "turned-private",
    });
    recheckCapture(s.q, id);
    await checkCapture(s.q, id);
    expect(s.q.get(id)?.privacy).toBe("private");
    expect(JSON.parse(s.q.get(id)?.pending_answer ?? "null")).toMatchObject({
      to: { to: "inbox" },
      asking: true,
    });
    expect(pendingDue(s.q)).not.toContain(id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    s.done();
  });

  test("an hour passing or a new revision clears the answer, never carried out", async () => {
    const s = setup();
    const old = sent(s, "Old answer");
    const at = Date.now();
    keepWhenChecked(s.q, old, { to: { to: "inbox" } }, at);
    await checkCapture(s.q, old);
    expect(
      carryOut(s.q, s.vault, s.writer, old, {
        author: "you",
        now: (s.q.get(old)?.pending_checked_at ?? at) + PENDING_MS + 1,
      }),
    ).toBeNull();
    expect(s.q.get(old)).toMatchObject({ state: "ready", pending_answer: null });
    const changed = sent(s, "Changed since");
    keepWhenChecked(s.q, changed, { to: { to: "inbox" } });
    await checkCapture(s.q, changed);
    s.q.db.prepare("update captures set revision = 2 where id = ?").run(changed);
    expect(carryOut(s.q, s.vault, s.writer, changed, { author: "you" })).toBeNull();
    expect(s.q.get(changed)?.pending_answer).toBeNull();
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    s.done();
  });
});

describe("withoutAdded: what a Keep added, taken out of the note as it is now", () => {
  const B = (t: string) => Buffer.from(t);
  test("found once anywhere, in bytes, CRLF and Chinese included", () => {
    expect(withoutAdded(B("x\r\n加了\r\ny\r\n"), B("y\r\n"), B("y\r\n加了\r\n"))?.toString()).toBe(
      "x\r\ny\r\n",
    );
  });
  test("refused when the block is there twice, edited, or the Keep was not a plain addition", () => {
    expect(withoutAdded(B("a\nZ\nZ\n"), B("a\n"), B("a\nZ\n"))).toBeNull();
    expect(withoutAdded(B("a\nZed\n"), B("a\nb\n"), B("a\nb\nZ\n"))).toBeNull();
    expect(withoutAdded(B("a\nZ\n"), B("a\nb\n"), B("a\nZ\n"))).toBeNull();
    expect(withoutAdded(B("a\n"), B("a\n"), B("a\n"))).toBeNull();
    // Nor from a note another app has since saved in UTF-16: those bytes are other letters there.
    expect(withoutAdded(B(`${"A\0".repeat(6)}Z\n`), B("a\n"), B("a\nZ\n"))).toBeNull();
    expect(withoutAdded(B(`${"A ".repeat(6)}Z\n`), B("a\n"), B("a\nZ\n"))).not.toBeNull();
  });
  test("a day note the Keep made keeps its properties: with a BOM and CRLF, and when they are empty", () => {
    const made = B("\uFEFF---\r\nid: x\r\n---\r\n09:42 · Z\r\n");
    expect(
      withoutAdded(
        B("\uFEFF---\r\nid: x\r\n---\r\nMine.\r\n09:42 · Z\r\n"),
        null,
        made,
      )?.toString(),
    ).toBe("\uFEFF---\r\nid: x\r\n---\r\nMine.\r\n");
    const empty = B("---\n---\n09:42 · Z\n");
    expect(withoutAdded(B("---\n---\n09:42 · Z\nMine.\n"), null, empty)?.toString()).toBe(
      "---\n---\nMine.\n",
    );
  });
});

describe("Undo after Keep (capture unkeep)", () => {
  test("words written under the block since never join the line above it (Codex, 18 December 2026)", () => {
    const undone = (before: string, added: string, since: string) =>
      withoutAdded(
        Buffer.from(before + added + since),
        Buffer.from(before),
        Buffer.from(before + added),
      )?.toString("utf8");
    const day = "---\nid: a\n---";
    expect(undone(day, "\n\n## Tea\n\ncup\n", "Later: yes\n---\nEnd")).toBe(
      `${day}\n\nLater: yes\n---\nEnd`,
    );
    expect(undone("Walked home", "\r\n\r\n## Tea\r\n", "后来")).toBe("Walked home\r\n\r\n后来");
    // Nothing written since, or a line of its own already: byte for byte what was there.
    expect(undone(day, "\n\n## Tea\n\ncup\n", "")).toBe(day);
    expect(undone(`${day}\n`, "\n## Tea\n", "Later")).toBe(`${day}\nLater`);
    expect(undone("\ufeff", "\n\n## Tea\n", "Later")).toBe("\ufeffLater");
    // The breaks above the block taken out by hand since: its own last one stays.
    const was = "Morning\n\n";
    const block = "## Tea\n";
    expect(
      withoutAdded(
        Buffer.from(`Morning${block}Later`),
        Buffer.from(was),
        Buffer.from(was + block),
      )?.toString("utf8"),
    ).toBe("Morning\nLater");
    // The block moved into the middle of a line: taken out, the line is whole again.
    expect(
      withoutAdded(
        Buffer.from(`Mor${block}ning\n\n`),
        Buffer.from(was),
        Buffer.from(was + block),
      )?.toString("utf8"),
    ).toBe(was);
  });

  test("an older block of the same words is never taken out for one edited since (Codex, 18 December 2026)", () => {
    const added = "\n## Tea\n\ncup\n";
    const before = `Day.\n${added}\nNoon.\n`;
    const now = `${before}\n## Tea\n\na green cup\n`;
    expect(
      withoutAdded(Buffer.from(now), Buffer.from(before), Buffer.from(before + added)),
    ).toBeNull();
  });

  test("an older private choice made public since is not taken for this Keep's on a retry (Codex review)", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const id = await s.captured({ kind: "text", text: "Taken twice" });
    keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "note", path: "Private/Diary.md" },
      author: "you",
    });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    // The user makes it public: an explicit decision, newer than the private choice.
    s.q.makePublic(id, s.q.get(id)?.revision ?? 0);
    const change = s.writer.change.bind(s.writer);
    let first = true;
    s.writer.change = (req: ChangeRequest & { precondition?: () => boolean }) => {
      if (first) {
        first = false;
        s.put("Inbox/Taken twice.md", "someone else's");
      }
      return change(req);
    };
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.path).toBe("Inbox/Taken twice 2.md");
    s.done();
  });

  test("a second Keep into a private place takes back a public approval given since (Codex review)", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const id = await s.captured({ kind: "text", text: "Twice private" });
    const intoDiary = () =>
      keepCapture(s.q, s.vault, s.writer, id, {
        to: { to: "note", path: "Private/Diary.md" },
        author: "you",
      });
    intoDiary();
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    s.q.makePublic(id, s.q.get(id)?.revision ?? 0);
    intoDiary();
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    const row = s.q.get(id);
    expect(row).toMatchObject({ state: "ready", privacy: "private", public_rev: null });
    expect(row && allowed(row, "keep-public")).toBe(false);
    s.done();
  });

  test("a capture made public, then kept into a private note, is not fit to keep publicly after Undo (Claude review)", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const id = await s.captured({ kind: "text", text: "Chosen words" });
    s.q.db.prepare("update captures set public_rev = revision where id = ?").run(id);
    keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "note", path: "Private/Diary.md" },
      author: "you",
    });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    const row = s.q.get(id);
    expect(row).toMatchObject({ state: "ready", privacy: "private", public_rev: null });
    expect(row && allowed(row, "keep-public")).toBe(false);
    s.done();
  });

  test("the note undone, the capture waiting again in its own place; kept again as a new attempt", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Undo me" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(unkeepCapture(s.q, s.writer, id, { author: "you" })).toEqual({ id, state: "ready" });
    expect(existsSync(join(s.root, kept.path))).toBe(false);
    expect(s.writer.changeKeyed(keyOf(id, 1, 1))?.state).toBe("reversed");
    expect(s.q.get(id)).toMatchObject({ state: "ready", change_id: null, claim_pid: null });
    expect(existsSync(join(s.q.root, id))).toBe(true);
    expect(existsSync(join(s.q.root, "kept", id))).toBe(false);
    const again = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(again.path).toBe(kept.path);
    expect(s.q.get(id)?.attempt).toBe(2);
    s.done();
  });

  test("refused when the note changed since: still kept, its folder in kept/", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Edited after" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    s.put(kept.path, "my own words now\n");
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow(/changed since/);
    expect(s.q.get(id)).toMatchObject({ state: "kept", change_id: kept.changeId });
    expect(existsSync(join(s.q.root, "kept", id))).toBe(true);
    expect(s.read(kept.path)).toBe("my own words now\n");
    s.done();
  });

  test("in today's note written in since, Undo takes out only the capture's block: the words above and below stay (Day-first D)", async () => {
    const s = setup();
    const now = Date.now();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Today\n\nMorning words.\n");
    const id = await s.captured({ kind: "text", text: "Caught words" });
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "today" }, author: "you", now });
    const kept = s.read(day);
    expect(kept).toMatch(
      /^# Today\n\nMorning words\.\n\n\d\d:\d\d · Caught words\n\nCaught words\n$/,
    );
    s.put(day, `${kept.replace("Morning words.", "Morning words, and more.")}Written after.\n`);
    expect(unkeepCapture(s.q, s.writer, id, { author: "you" })).toEqual({ id, state: "ready" });
    expect(s.read(day)).toBe("# Today\n\nMorning words, and more.\nWritten after.\n");
    expect(s.writer.changeKeyed(keyOf(id, 1, 1))?.state).toBe("reversed");
    s.done();
  });

  test("Undo that would make today's note public, with words written since, refuses and touches nothing (Day-first D, Codex)", async () => {
    const s = setup();
    const now = Date.now();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Today\n");
    const id = await s.captured({ kind: "text", text: "Clinic at ten #health" });
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "today" }, author: "you", now });
    // The tag made private since, and words written in the day, now private by it.
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    const written = `${s.read(day)}Results were fine.\n`;
    s.put(day, written);
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow(
      /would make .* public/,
    );
    expect(s.read(day)).toBe(written);
    expect(s.q.get(id)?.state).toBe("kept");
    s.done();
  });

  test("a day note the Keep made keeps what was written in it since, and its properties (Day-first D)", async () => {
    const s = setup();
    const now = Date.now();
    const day = dailyPathOf(dayOn(now));
    const id = await s.captured({ kind: "text", text: "First of the day" });
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "today" }, author: "you", now });
    const made = s.read(day);
    const head = /^---\nid: \S+\n---\n/.exec(made)?.[0] ?? "";
    expect(head).not.toBe("");
    s.put(day, `${made}\nMy own line.\n`);
    expect(unkeepCapture(s.q, s.writer, id, { author: "you" }).state).toBe("ready");
    expect(s.read(day)).toBe(`${head}\nMy own line.\n`);
    s.done();
  });

  test("the capture's block edited in today's note: Undo refuses and touches nothing (Day-first D)", async () => {
    const s = setup();
    const now = Date.now();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Today\n");
    const id = await s.captured({ kind: "text", text: "Mine now" });
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today" },
      author: "you",
      now,
    });
    const edited = s.read(day).replace("\nMine now\n", "\nMine now, rewritten by me\n");
    s.put(day, edited);
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow(/changed since/);
    expect(s.read(day)).toBe(edited);
    expect(s.q.get(id)).toMatchObject({ state: "kept", change_id: out.changeId });
    s.done();
  });

  test("only a kept capture can be undone", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Never kept" });
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow(/not saved/);
    expect(() => unkeepCapture(s.q, s.writer, "zzzzzzzzzzzzzzzz", { author: "you" })).toThrow(
      /No such capture/,
    );
    s.done();
  });
});

describe("a partly kept capture settled in History", () => {
  /** A capture whose Keep a stop left set aside for you (the change's state as recovery leaves it). */
  async function setAside(s: ReturnType<typeof setup>, text: string) {
    const id = await s.captured({ kind: "text", text });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    s.writer.records.db
      .prepare("update changes set state = 'needs-you' where id = ?")
      .run(kept.changeId);
    // As recovery would leave it: partly kept, its folder back in the queue's own place.
    s.q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
    renameSync(join(s.q.root, "kept", id), join(s.q.root, id));
    return { id, kept };
  }

  test("finished: kept at once, its folder in kept/", async () => {
    const s = setup();
    const { id, kept } = await setAside(s, "Finish me");
    expect(settleCaptureChange(s.q, s.writer, id, kept.changeId, "finish", { author: "you" })).toBe(
      true,
    );
    expect(s.q.get(id)).toMatchObject({ state: "kept", change_id: kept.changeId, claim_pid: null });
    expect(existsSync(join(s.q.root, "kept", id))).toBe(true);
    s.done();
  });

  test("put back: the note undone and the capture waiting again at once", async () => {
    const s = setup();
    const { id, kept } = await setAside(s, "Put me back");
    settleCaptureChange(s.q, s.writer, id, kept.changeId, "put back", { author: "you" });
    expect(s.q.get(id)).toMatchObject({ state: "ready", change_id: null });
    expect(existsSync(join(s.root, kept.path))).toBe(false);
    expect(existsSync(join(s.q.root, id))).toBe(true);
    s.done();
  });
});

describe("the Claude review's cases (round 1)", () => {
  test("an Undo that lost its claim before reversing reverses nothing", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Fenced undo" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    // The Undo pauses past its claim; another process's recovery takes the row meanwhile.
    const real = s.writer.undoChange.bind(s.writer);
    s.writer.undoChange = (changeId, author, precondition) => {
      s.q.db.prepare("update captures set claim_until = 1 where id = ?").run(id);
      s.q.claim(id, ["unkeeping"]);
      real(changeId, author, precondition);
    };
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow(/no longer yours/);
    expect(existsSync(join(s.root, kept.path))).toBe(true);
    expect(s.writer.changeKeyed(keyOf(id, 1, 1))?.state).toBe("done");
    s.done();
  });

  test("a capture whose check never finished is checked again after an Undo or a put back", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Rebuilt" });
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    // As a rebuild leaves a kept capture: its privacy not known.
    s.q.db.prepare("update captures set privacy = 'checking' where id = ?").run(id);
    expect(unkeepCapture(s.q, s.writer, id, { author: "you" }).state).toBe("ready");
    expect(s.q.get(id)?.state).toBe("checking");
    expect((await checkCapture(s.q, id)).checked).toBe(true);
    expect(s.q.get(id)).toMatchObject({ state: "ready", privacy: "clear" });
    s.done();
  });

  test("waiting again after Undo, its seven days start again", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Seen long ago" });
    s.q.db.prepare("update captures set first_seen = 1 where id = ?").run(id);
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    expect(s.q.get(id)?.first_seen).toBeNull();
    s.done();
  });

  test("kept privately, a clear capture is private from then on, by the user's choice", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    for (const to of [{ to: "private" }, { to: "note", path: "Private/Diary.md" }] as const) {
      const id = await s.captured({ kind: "text", text: "Plain words" });
      keepCapture(s.q, s.vault, s.writer, id, { to, author: "you" });
      expect(s.q.get(id)?.privacy).toBe("private");
      expect(JSON.parse(s.q.get(id)?.reasons ?? "[]")).toContain("chosen");
      unkeepCapture(s.q, s.writer, id, { author: "you" });
      expect(s.q.get(id)?.privacy).toBe("private");
    }
    // Kept into a public place, it stays clear.
    const pub = await s.captured({ kind: "text", text: "Public words" });
    keepCapture(s.q, s.vault, s.writer, pub, { to: { to: "inbox" }, author: "you" });
    expect(s.q.get(pub)?.privacy).toBe("clear");
    s.done();
  });

  test("a Keep once checked into a private note is kept there, not turned private", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const id = submitCapture(s.q, { kind: "text", text: `Card ${CARD}` }, { route: "terminal" }).id;
    keepWhenChecked(s.q, id, { to: { to: "note", path: "Private/Diary.md" } });
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
      path: "Private/Diary.md",
    });
    s.done();
  });

  test("History's finish settles a partly kept capture whose folder is in kept/ already", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Half moved" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    s.writer.records.db
      .prepare("update changes set state = 'needs-you' where id = ?")
      .run(kept.changeId);
    s.q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
    expect(settleCaptureChange(s.q, s.writer, id, kept.changeId, "finish", { author: "you" })).toBe(
      true,
    );
    expect(s.q.get(id)?.state).toBe("kept");
    s.done();
  });
});

describe("Codex's review of merge 1", () => {
  test("Undo never reverses another change that now has the Keep's number", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Numbered" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    // A records file made anew gave the number again, to another change.
    s.writer.records.db
      .prepare("update changes set op_key = 'other' where id = ?")
      .run(kept.changeId);
    expect(() => unkeepCapture(s.q, s.writer, id, { author: "you" })).toThrow();
    expect(existsSync(join(s.root, kept.path))).toBe(true);
    s.done();
  });

  test("History's Undo of an older Keep is refused once the capture was kept again", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Twice" });
    const first = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    const second = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(() =>
      unkeepCapture(s.q, s.writer, id, { author: "you", changeId: first.changeId }),
    ).toThrow(/kept again/);
    expect(existsSync(join(s.root, second.path))).toBe(true);
    s.done();
  });

  test("a private capture's words never become its change's reason", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "pin code 9876" });
    const kept = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "private" }, author: "you" });
    const reason = s.writer.records.db
      .prepare("select reason from changes where id = ?")
      .get(kept.changeId) as { reason: string };
    expect(reason.reason).toBe("Saved a private capture");
    s.done();
  });

  test("kept privately, a capture stays private through a rebuilt queue and its new check", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Plain words" });
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "private" }, author: "you" });
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    s.q.close();
    rmSync(join(s.q.root, "queue.db"));
    const q = CaptureQueue.open({
      root: s.q.root,
      vaultId: "vaultid0000000000",
      vaultPath: s.root,
      vaultIdAt: () => undefined,
      journal: () => journalOf(s.writer),
    });
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    expect(JSON.parse(q.get(id)?.reasons ?? "[]")).toContain("chosen");
    q.close();
    s.writer.close();
  });

  test("a Keep once checked that a stop left undone is found and carried out; a conflict keeps it", async () => {
    const s = setup();
    const id = submitCapture(s.q, { kind: "text", text: "Due" }, { route: "terminal" }).id;
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    await checkCapture(s.q, id);
    // The checker's caller stopped before carrying it out.
    expect(pendingDue(s.q)).toEqual([id]);
    // Another holder has the capture: nothing done, and the answer stays.
    const held = s.q.claim(id, ["ready"]);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
    expect(s.q.get(id)?.pending_answer).not.toBeNull();
    s.q.release(id, held?.claim_gen ?? 0);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
    });
    expect(s.q.get(id)?.pending_answer).toBeNull();
    expect(pendingDue(s.q)).toEqual([]);
    s.done();
  });
});

describe("Codex's recheck of merge 1 (round 3)", () => {
  test("a clear capture kept privately or into a private note is never named in its change's reason", async () => {
    const s = setup();
    s.put("Private/Diary.md", "Today.");
    const reasonOf = (id: number) =>
      (
        s.writer.records.db.prepare("select reason from changes where id = ?").get(id) as {
          reason: string;
        }
      ).reason;
    const a = await s.captured({ kind: "text", text: "pin code 9876" });
    const one = keepCapture(s.q, s.vault, s.writer, a, { to: { to: "private" }, author: "you" });
    expect(reasonOf(one.changeId)).toBe("Saved a private capture");
    const b = await s.captured({ kind: "text", text: "door code 1234" });
    const two = keepCapture(s.q, s.vault, s.writer, b, {
      to: { to: "note", path: "Private/Diary.md" },
      author: "you",
    });
    expect(reasonOf(two.changeId)).toBe("Saved a private capture");
    s.done();
  });

  test("a Keep once checked left beside a kept capture is never carried out again after Undo", async () => {
    const s = setup();
    const id = submitCapture(s.q, { kind: "text", text: "Once" }, { route: "terminal" }).id;
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    const answer = s.q.get(id);
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
    });
    // A stop came after Keep published kept but before the answer was cleared.
    s.q.db
      .prepare(
        "update captures set pending_answer = ?, pending_rev = revision, pending_at = ? where id = ?",
      )
      .run(answer?.pending_answer, Date.now(), id);
    expect(unkeepCapture(s.q, s.writer, id, { author: "you" }).state).toBe("ready");
    expect(s.q.get(id)?.pending_answer).toBeNull();
    expect(pendingDue(s.q)).toEqual([]);
    s.done();
  });
});

describe("Keep with a name and a folder (docs/capture-step3-plan.md, part A item 2)", () => {
  const keep = (s: ReturnType<typeof setup>, id: string, to: Destination, more = {}) =>
    keepCapture(s.q, s.vault, s.writer, id, { to, author: "you", ...more });

  test("a name made safe, a clash numbered, and the note's hash given back", async () => {
    const s = setup();
    const a = await s.captured({ kind: "text", text: "One" });
    const out = keep(s, a, { to: "inbox", name: "Plans: a/b?" });
    expect(out.path).toBe("Inbox/Plans a b.md");
    expect(out.hash).toBe(sha256(readFileSync(join(s.root, out.path))));
    const b = await s.captured({ kind: "text", text: "Two" });
    expect(keep(s, b, { to: "inbox", name: "Plans: a/b?" }).path).toBe("Inbox/Plans a b 2.md");
    // An empty name is the capture's own.
    const c = await s.captured({ kind: "text", text: "Three" });
    expect(keep(s, c, { to: "inbox", name: "  " }).path).toBe("Inbox/Three.md");
    s.done();
  });

  test("a folder new or existing, a slash at the end dropped; outside, hidden and dot names refused", async () => {
    const s = setup();
    s.put("Reading/Old.md", "Old\n");
    const a = await s.captured({ kind: "text", text: "Into reading" });
    expect(keep(s, a, { to: "inbox", folder: "Reading/" }).path).toBe("Reading/Into reading.md");
    const b = await s.captured({ kind: "text", text: "Deep" });
    expect(keep(s, b, { to: "inbox", folder: "Reading/New one" }).path).toBe(
      "Reading/New one/Deep.md",
    );
    const c = await s.captured({ kind: "text", text: "Top" });
    expect(keep(s, c, { to: "inbox", folder: "" }).path).toBe("Top.md");
    const d = await s.captured({ kind: "text", text: "Refused" });
    for (const folder of [
      "..",
      "../outside",
      "Private/../Reading",
      "./Reading",
      ".git",
      "a/.hidden",
    ])
      expect(() => keep(s, d, { to: "inbox", folder }), folder).toThrow();
    expect(() => keep(s, d, { to: "inbox", folder: "Bad:name" })).toThrow(/folder name/);
    expect(s.q.get(d)?.state).toBe("ready");
    expect(existsSync(join(s.root, "Bad:name"))).toBe(false);
    s.done();
  });

  test("a private capture only into a private folder, whatever its spelling; a public one refused", async () => {
    const s = setup();
    // The vault's own Private, and a folder in it with an accent in the other Unicode form.
    s.put("Private/Café/Old.md", "Old\n".normalize("NFC"));
    const id = await s.captured({ kind: "text", text: `Card ${CARD}` });
    expect(() => keep(s, id, { to: "inbox", folder: "Reading" })).toThrow(PRIVATE_FOLDER_ONLY);
    expect(existsSync(join(s.root, "Reading"))).toBe(false);
    expect(s.q.get(id)?.state).toBe("ready");
    // Spelt as on disk: never refused by the writer for its case or form.
    const out = keep(s, id, { to: "inbox", folder: "private/CAFÉ".normalize("NFD") });
    expect(out).toMatchObject({
      state: "kept",
      private: true,
      path: `Private/Café/Card ${CARD}.md`,
    });
    const other = await s.captured({ kind: "text", text: `Card ${CARD} again` });
    expect(keep(s, other, { to: "inbox", folder: "PRIVATE/New" }).path).toBe(
      `Private/New/Card ${CARD} again.md`,
    );
    // A file where a folder should be: refused before anything is made.
    s.put("Notes.md", "x\n");
    const third = await s.captured({ kind: "text", text: "Third" });
    expect(() => keep(s, third, { to: "inbox", folder: "Notes.md/Sub" })).toThrow();
    expect(() => keep(s, third, { to: "inbox", folder: "Notes.md" })).toThrow(/not a folder/);
    expect(s.q.get(third)?.state).toBe("ready");
    s.done();
  });

  test("a capture kept to Private never lands in a public look-alike, a dotless Prıvate (Codex, 9 December 2026)", async () => {
    const s = setup();
    s.put("Pr\u0131vate/Open.md", "Open\n");
    const id = await s.captured({ kind: "text", text: "Kept as asked" });
    expect(() => keep(s, id, { to: "inbox", folder: "Private" })).toThrow();
    expect(existsSync(join(s.root, "Pr\u0131vate", "Kept as asked.md"))).toBe(false);
    expect(s.q.get(id)?.state).toBe("ready");
    s.done();
  });

  test("a folder reached through a link is judged where it really is", async () => {
    const s = setup();
    mkdirSync(join(s.root, "Private", "Stuff"), { recursive: true });
    symlinkSync(join(s.root, "Private", "Stuff"), join(s.root, "Looks public"), "dir");
    const id = await s.captured({ kind: "text", text: "Through a link" });
    const out = keep(s, id, { to: "inbox", folder: "Looks public" });
    expect(out).toMatchObject({ path: "Private/Stuff/Through a link.md", private: true });
    // Kept into a private place: the capture is private from now on.
    expect(s.q.get(id)?.privacy).toBe("private");
    s.done();
  });

  test("a clear capture into a private folder is private, its pictures in Private/Attachments", async () => {
    const s = setup();
    const id = await s.captured({ kind: "file", name: "shot.png", data: PNG.toString("base64") });
    const out = keep(s, id, { to: "inbox", folder: "Private/Reading", name: "Shot" });
    expect(out).toMatchObject({ path: "Private/Reading/Shot.md", private: true });
    expect(s.read(out.path)).toContain("![[Private/Attachments/Shot.png]]");
    const clear = await s.captured({ kind: "text", text: "Clear words" });
    expect(keep(s, clear, { to: "inbox", folder: "Private/Reading" })).toMatchObject({
      path: "Private/Reading/Clear words.md",
      private: true,
    });
    expect(s.q.get(clear)?.privacy).toBe("private");
    s.done();
  });

  test("Keep private goes to the chosen folder if private, else Private/Inbox", async () => {
    const s = setup();
    const a = await s.captured({ kind: "text", text: "Public choice" });
    expect(keep(s, a, { to: "private", folder: "Reading" }).path).toBe(
      "Private/Inbox/Public choice.md",
    );
    expect(existsSync(join(s.root, "Reading"))).toBe(false);
    const b = await s.captured({ kind: "text", text: "Private choice" });
    expect(keep(s, b, { to: "private", folder: "Private/Ideas" }).path).toBe(
      "Private/Ideas/Private choice.md",
    );
    s.done();
  });

  test("the terminal without the grant is refused a private folder before anything is made", async () => {
    const s = setup();
    const id = await s.captured({ kind: "text", text: "Clear" });
    expect(() =>
      keep(s, id, { to: "inbox", folder: "Private/New" }, { seesPrivate: false }),
    ).toThrow(NOT_SEEN);
    expect(() =>
      keep(s, id, { to: "inbox", folder: "PRIVATE/New" }, { seesPrivate: false }),
    ).toThrow(NOT_SEEN);
    expect(existsSync(join(s.root, "Private"))).toBe(false);
    // Nothing tells it whether a private folder is there: the same refusal either way, even for
    // a name no system takes.
    mkdirSync(join(s.root, "Private", "Tax"), { recursive: true });
    for (const folder of ["Private/Tax/New", "Private/None/New", "private/tax"])
      expect(() => keep(s, id, { to: "inbox", folder }, { seesPrivate: false }), folder).toThrow(
        NOT_SEEN,
      );
    // A name no system takes is refused for its name alone, there or not.
    const said = (folder: string) => {
      try {
        keep(s, id, { to: "inbox", folder }, { seesPrivate: false });
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(said("Private/Tax/a:b")).toBe(said("Private/None/a:b"));
    // A public-looking folder that is a link into Private: refused once resolved.
    symlinkSync(join(s.root, "Private", "Tax"), join(s.root, "Plain"), "dir");
    expect(() => keep(s, id, { to: "inbox", folder: "Plain" }, { seesPrivate: false })).toThrow(
      NOT_SEEN,
    );
    expect(s.q.get(id)?.state).toBe("ready");
    expect(keep(s, id, { to: "inbox", folder: "Open" }, { seesPrivate: false }).path).toBe(
      "Open/Clear.md",
    );
    s.done();
  });

  test("a name and a folder are refused with Add to a note and Add to today", async () => {
    const s = setup();
    s.put("Ideas.md", "Ideas\n");
    const id = await s.captured({ kind: "text", text: "Add" });
    for (const to of [
      { to: "note", path: "Ideas.md", name: "x" },
      { to: "today", folder: "Reading" },
    ])
      expect(() => keep(s, id, to as unknown as Destination)).toThrow(/for Keep only/);
    expect(s.read("Ideas.md")).toBe("Ideas\n");
    s.done();
  });

  test("Undo takes out the folders the Keep left empty, and keeps one that is not", async () => {
    const s = setup();
    const a = await s.captured({ kind: "text", text: "Alone" });
    keep(s, a, { to: "inbox", folder: "Reading/Deep/Er" });
    expect(unkeepCapture(s.q, s.writer, a, { author: "you" }).state).toBe("ready");
    expect(existsSync(join(s.root, "Reading"))).toBe(false);
    s.put("Kept/Other.md", "Other\n");
    const b = await s.captured({ kind: "text", text: "Beside" });
    keep(s, b, { to: "inbox", folder: "Kept/Sub" });
    unkeepCapture(s.q, s.writer, b, { author: "you" });
    expect(existsSync(join(s.root, "Kept/Sub"))).toBe(false);
    expect(s.read("Kept/Other.md")).toBe("Other\n");
    s.done();
  });
});

describe("a Keep given while checking, with its name and folder; Cancel", () => {
  const sent = (s: ReturnType<typeof setup>, text: string) =>
    submitCapture(s.q, { kind: "text", text }, { route: "terminal" }).id;

  test("its name and folder carried out once checked", async () => {
    const s = setup();
    const id = sent(s, "Later");
    keepWhenChecked(s.q, id, { to: { to: "inbox", name: "Read later", folder: "Reading" } });
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
      path: "Reading/Read later.md",
    });
    s.done();
  });

  test("turning private: into a private folder kept without asking", async () => {
    const s = setup();
    const id = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, id, { to: { to: "inbox", name: "Card", folder: "Private/Money" } });
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toMatchObject({
      state: "kept",
      path: "Private/Money/Card.md",
      private: true,
    });
    s.done();
  });

  test("turning private elsewhere: the question kept with its name, past the hour, until Cancel", async () => {
    const s = setup();
    const id = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, id, { to: { to: "inbox", name: "My card", folder: "Reading" } });
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toEqual({
      id,
      state: "turned-private",
    });
    expect(existsSync(join(s.root, "Reading"))).toBe(false);
    const listed = () => listCaptures(s.q).captures.find((c) => c.id === id);
    expect(listed()?.asking).toEqual({
      name: "My card",
      requested: "Reading",
      destination: "Private's Inbox",
    });
    // Through the commands' own output schemas too, as the terminal and the page get it.
    expect(
      captureList.output.parse(listCaptures(s.q)).captures.find((c) => c.id === id)?.asking,
    ).toEqual({ name: "My card", requested: "Reading", destination: "Private's Inbox" });
    expect(captureShow.output.parse(showCapture(s.q, id)).asking).toEqual({
      name: "My card",
      requested: "Reading",
      destination: "Private's Inbox",
    });
    // Never carried out, never due, and not lapsing by the hour.
    expect(pendingDue(s.q)).toEqual([]);
    housekeep(s.q, Date.now() + PENDING_MS + 60_000);
    expect(listed()?.asking).toEqual({
      name: "My card",
      requested: "Reading",
      destination: "Private's Inbox",
    });
    // The terminal without the grant sees no private capture, so no question either.
    expect(listCaptures(s.q, { scoped: true }).captures.find((c) => c.id === id)).toBeUndefined();
    // Keep it there: its name, in Private/Inbox.
    expect(keep2(s, id, { to: "private", name: "My card" }).path).toBe("Private/Inbox/My card.md");
    expect(s.q.get(id)?.pending_answer).toBeNull();
    const other = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, other, { to: { to: "inbox", name: "Not now" } });
    await checkCapture(s.q, other);
    carryOut(s.q, s.vault, s.writer, other, { author: "you" });
    expect(cancelKeep(s.q, other)).toBe(true);
    expect(listCaptures(s.q).captures.find((c) => c.id === other)?.asking).toBeUndefined();
    // Not now never throws the capture away: it waits in the tray, its words there (Desk's
    // consistency sweep, 22 November 2026).
    expect(s.q.get(other)?.state).toBe("ready");
    expect(listCaptures(s.q).captures.find((c) => c.id === other)).toBeDefined();
    // Let go clears it too, and a Keep made afterwards and undone never brings it back.
    const third = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, third, { to: { to: "inbox", name: "Gone" } });
    await checkCapture(s.q, third);
    carryOut(s.q, s.vault, s.writer, third, { author: "you" });
    letGo(s.q, third);
    putBack(s.q, third);
    expect(listCaptures(s.q).captures.find((c) => c.id === third)?.asking).toBeUndefined();
    const fourth = sent(s, `Card ${CARD}`);
    keepWhenChecked(s.q, fourth, { to: { to: "inbox", name: "Undone" } });
    await checkCapture(s.q, fourth);
    carryOut(s.q, s.vault, s.writer, fourth, { author: "you" });
    keep2(s, fourth, { to: "private" });
    unkeepCapture(s.q, s.writer, fourth, { author: "you" });
    expect(listCaptures(s.q).captures.find((c) => c.id === fourth)?.asking).toBeUndefined();
    // The terminal without the grant cannot cancel what it may not see.
    const fifth = sent(s, `Card ${CARD}`);
    await checkCapture(s.q, fifth);
    expect(() => cancelKeep(s.q, fifth, { scoped: true })).toThrow(/No such capture/);
    s.done();
  });

  test("Cancel before the check lands: nothing kept; a Keep already made answers Already being kept", async () => {
    const s = setup();
    const id = sent(s, "Cancelled");
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    expect(cancelKeep(s.q, id)).toBe(true);
    expect(cancelKeep(s.q, id)).toBe(false);
    await checkCapture(s.q, id);
    expect(carryOut(s.q, s.vault, s.writer, id, { author: "you" })).toBeNull();
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(() => cancelKeep(s.q, id)).toThrow(ALREADY_KEEPING);
    // While a Keep is being made too.
    const mid = sent(s, "Mid");
    await checkCapture(s.q, mid);
    s.q.db.prepare("update captures set state = 'keeping' where id = ?").run(mid);
    expect(() => cancelKeep(s.q, mid)).toThrow(ALREADY_KEEPING);
    s.done();
  });

  test("a Cancel that lands while the answer is being carried out wins: nothing written", async () => {
    const s = setup();
    const id = sent(s, "Raced");
    keepWhenChecked(s.q, id, { to: { to: "inbox" } });
    await checkCapture(s.q, id);
    const at = s.q.get(id)?.pending_at ?? null;
    const text = s.q.get(id)?.pending_answer ?? "";
    cancelKeep(s.q, id);
    // The carrier read the answer before the Cancel: its Keep is fenced on that answer.
    const fenced = { to: { to: "inbox" } as Destination, author: "you", answer: { at, text } };
    expect(() => keepCapture(s.q, s.vault, s.writer, id, fenced)).toThrow(/no longer yours/);
    // A new answer given in the same millisecond is not the one read either.
    keepWhenChecked(s.q, id, { to: { to: "private" } }, at ?? 0);
    expect(() => keepCapture(s.q, s.vault, s.writer, id, fenced)).toThrow(/no longer yours/);
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    expect(s.q.get(id)?.state).toBe("ready");
    s.done();
  });
});

function keep2(s: ReturnType<typeof setup>, id: string, to: Destination) {
  return keepCapture(s.q, s.vault, s.writer, id, { to, author: "you" });
}
