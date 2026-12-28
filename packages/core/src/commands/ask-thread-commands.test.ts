// Ask's follow-up commands for each audience (docs/ask-followups-plan.md, 4.5 and 4.9(4)): the
// browser, the terminal without the grant (scoped) and with it; each client's threads its own; a
// terminal listing never shows a title of a thread that is not wholly public; the switch off
// refuses a follow-up; Put in a note shown then accepted, bound to what was shown.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { BUILD, type Piece } from "../features.ts";
import { VaultHistory } from "../history/history.ts";
import { keepThread } from "../models/ask-keep.ts";
import { type ModelTransport, useTicket } from "../models/call.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  askCommand,
  askExport,
  askForget,
  askKeep,
  askList,
  askPut,
  askPutAccept,
} from "./ask-commands.ts";
import { Context, type ContextOptions } from "./context.ts";
import { handoverCheckCommand, handoverCommand } from "./handover-commands.ts";
import type { Command } from "./registry.ts";

const VAULT_ID = "a5kthr34dc0mm4nd";
const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const keys = { get: async () => KEY, set: async () => {}, delete: async () => {} };
const ON = Object.fromEntries(Object.keys(BUILD).map((p) => [p, true])) as Record<Piece, boolean>;
const OFF = { ...ON, "ask-followups": false };

let dir: string;
let root: string;
let opened: Context[] = [];
let fp: QuoteFingerprints | undefined;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

const sent: { purpose: string; text: string }[] = [];
/** What the fake model answers; a test may change it, and it is put back before each test. */
const ANSWER = "The friction was halved [1].";
let answerText = ANSWER;
const transport: ModelTransport = {
  async send({ purpose, bytes, ticket }) {
    if (!useTicket(ticket)) throw new Error("no ticket");
    sent.push({ purpose, text: bytes.toString("utf8") });
    return {
      text: purpose === "ask.searches" ? "gripper" : answerText,
      tokensIn: 10,
      tokensOut: 5,
      stop: "finished",
    };
  },
};

const ctxFor = (client: "browser" | "cli", extra: Partial<ContextOptions> = {}) => {
  const c = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client,
    transport,
    keychain: keys as never,
    features: ON,
    ...extra,
  });
  opened.push(c);
  return c;
};

const run = async (command: Command, client: "browser" | "cli", input: unknown, extra = {}) =>
  (await runForClient(command, ctxFor(client, extra), input)).output as Record<string, unknown>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-ask-cmds-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in the robot hand.\n");
  put("Notes.md", "# Notes\n\nSome notes of mine.\n");
  put("Private/Journal.md", "# Journal\n\nA private journal.\n");
  sent.length = 0;
  answerText = ANSWER;
  const c = ctxFor("browser");
  c.index().sync();
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await fp.update({ vault: new Vault(root), index: c.index(), records: c.writer().records });
});

afterEach(() => {
  fp?.close();
  for (const c of opened) c.close();
  opened = [];
  rmSync(dir, { recursive: true, force: true });
});

const makePrivate = () => {
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in the robot hand. #health\n");
  ctxFor("browser").index().sync();
};

test('the ask command keeps who made an agent\'s note and that you edited it (23 November 2026, "a")', async () => {
  put(
    "Gripper.md",
    "---\ncreated_by: claude-code\n---\n# Gripper\n\nThe gripper friction was halved in the robot hand.\n",
  );
  const c = ctxFor("browser");
  c.index().sync();
  c.index().setOrigin("Gripper.md", "claude-code", true);
  const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
  expect(a.sources).toMatchObject([{ kind: "agent", madeBy: "Claude Code", editedByYou: true }]);
});

describe("follow-ups by audience", () => {
  test("the browser starts a thread, follows it up and lists it with its title", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    expect(a.thread).toBeTruthy();
    const b = await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    expect(b.turn).toBe(2);
    const l = await run(askList, "browser", {});
    expect(l.threads).toMatchObject([
      { id: a.thread, title: "What happened to the gripper?", turns: 2, private: false },
    ]);
  });

  test("the terminal without the grant follows up its own thread, scoped", async () => {
    const a = await run(askCommand, "cli", { question: "What happened to the gripper?" });
    expect(a.thread).toBeTruthy();
    expect(a.id).toBeUndefined();
    const b = await run(askCommand, "cli", { question: "And then?", follow: a.thread });
    expect(b.turn).toBe(2);
    const l = await run(askList, "cli", {});
    expect(l.threads).toMatchObject([{ id: a.thread, title: "What happened to the gripper?" }]);
  });

  test("the ungranted terminal's follow-up is withheld when an earlier turn went private before it is written", async () => {
    const a = await run(askCommand, "cli", { question: "What happened to the gripper?" });
    // The note goes private after the follow-up's calls, before the answer is written out.
    const turning: ModelTransport = {
      async send(x) {
        const r = await transport.send(x);
        if (x.purpose === "ask.answer") makePrivate();
        return r;
      },
    };
    const e = await run(
      askCommand,
      "cli",
      { question: "Tell me more about the robot hand?", follow: a.thread },
      { transport: turning },
    ).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(JSON.stringify(e)).not.toContain("friction");
  });

  test("each client's threads are its own: not found, never told apart", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const e = await run(askCommand, "cli", { question: "And then?", follow: a.thread }).catch(
      (x) => x,
    );
    expect(e).toMatchObject({ code: "not_found" });
    expect((await run(askList, "cli", {})).threads).toEqual([]);
    const f = await run(askForget, "cli", { id: a.thread }).catch((x) => x);
    expect(f).toMatchObject({ code: "not_found" });
  });

  test("a terminal listing withholds the title of a thread not wholly public, with the grant too", async () => {
    const a = await run(askCommand, "cli", { question: "What happened to the gripper?" });
    makePrivate();
    for (const granted of [false, true]) {
      setGrant(VAULT_ID, "cli", granted);
      const l = await run(askList, "cli", {});
      expect(l.threads).toMatchObject([{ id: a.thread, private: true }]);
      expect(JSON.stringify(l)).not.toContain("gripper");
    }
  });

  test("a thread gone private is refused at once, with no model call", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    makePrivate();
    const calls = sent.length;
    const e = await run(askCommand, "browser", { question: "And then?", follow: a.thread }).catch(
      (x) => x,
    );
    expect(e).toMatchObject({ code: "refused", data: { thread: "private" } });
    expect(e.message).toMatch(/used private notes/);
    expect(sent.length).toBe(calls);
  });

  test("switched off: a follow-up is refused, never asked afresh, and no thread is kept", async () => {
    const a = await run(
      askCommand,
      "browser",
      { question: "What happened to the gripper?" },
      {
        features: OFF,
      },
    );
    expect(a.thread).toBeUndefined();
    const calls = sent.length;
    for (const client of ["browser", "cli"] as const) {
      const e = await run(
        askCommand,
        client,
        { question: "And then?", follow: "abc" },
        { features: OFF },
      ).catch((x) => x);
      expect(e).toMatchObject({ code: "refused" });
    }
    expect(sent.length).toBe(calls);
  });

  test("forget erases one thread at once", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    expect(await run(askForget, "browser", { id: a.thread })).toEqual({ forgotten: true });
    expect((await run(askList, "browser", {})).threads).toEqual([]);
  });
});

describe("Put in a note", () => {
  test("shown, then accepted: the answer with its sources at the end of the note, by Ask", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" });
    expect(shown.text).toContain("The friction was halved");
    expect(shown.text).toContain("[[Gripper");
    const done = await run(askPutAccept, "browser", { id: shown.id });
    expect(done).toMatchObject({ path: "Notes.md", waiting: false, hash: expect.any(String) });
    const now = readFileSync(join(root, "Notes.md"), "utf8");
    // Exactly what was shown, byte for byte, after the note's own words.
    expect(now).toBe(`# Notes\n\nSome notes of mine.\n\n${shown.text}\n`);
    expect(now.startsWith("# Notes\n\nSome notes of mine.\n\nThe friction was halved")).toBe(true);
  });

  test("a save point of its own, never one with your words just before or after it (24 December 2026)", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
    const history = new VaultHistory(root, join(dir, "cache"), writer.records);
    try {
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      const note = () => readFileSync(join(root, "Notes.md"), "utf8");
      const type = (text: string) =>
        writer.write({
          path: "Notes.md",
          content: text,
          expected: sha256(Buffer.from(note())),
          author: "you",
          reason: "Edited",
        });
      const server = { writer, history };
      const mine = `${note()}\nMy own paragraph.\n`;
      type(mine);
      const shown = await run(
        askPut,
        "browser",
        { thread: a.thread, turn: 1, into: "Notes.md" },
        server,
      );
      await run(askPutAccept, "browser", { id: shown.id }, server);
      const put = note();
      type(`${put}\nAnd one after.\n`);
      await history.flushDue();
      const log = (await history.log("Notes.md", 3)).reverse();
      expect(log.map((c) => c.author)).toEqual(["You", "Ask", "You"]);
      const held = await Promise.all(log.map((c) => history.show(c.commit, "Notes.md")));
      expect(held.map(String)).toEqual([mine, put, note()]);
    } finally {
      await history.close();
      writer.close();
    }
  });

  test("answers as soon as the note is written, however long history then takes (25 December 2026)", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
    const history = new VaultHistory(root, join(dir, "cache"), writer.records);
    try {
      expect((await history.open()).state).toBe("ready");
      await history.catchUp();
      const server = { writer, history };
      const into = "Notes.md";
      const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into }, server);
      const flush = history.flushDue.bind(history);
      let asked = 0;
      let go = () => {};
      const held = new Promise<void>((r) => {
        go = r;
      });
      history.flushDue = async (o) => {
        if (++asked === 2) await held;
        return flush(o);
      };
      const order: string[] = [];
      const answer = run(askPutAccept, "browser", { id: shown.id }, server).then((r) => {
        order.push("answered");
        return r;
      });
      // Under the two seconds the accept would wait at most, and as long as a slow computer needs.
      setTimeout(() => {
        order.push("history let go");
        go();
      }, 1800);
      expect((await answer).hash).toBe(sha256(readFileSync(join(root, into))));
      await held;
      expect(asked).toBe(2);
      expect(order).toEqual(["answered", "history let go"]);
    } finally {
      await history.close();
      writer.close();
    }
  });

  test("refused when the note, the words or the thread changed since it was shown", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" });
    // The accept names the preview only: an id not shown, or another client's, is refused.
    for (const [client, id] of [
      ["browser", "not-shown"],
      ["cli", shown.id],
    ] as const) {
      const e = await run(askPutAccept, client, { id }).catch((x) => x);
      expect(e).toBeInstanceOf(Error);
    }
    put("Notes.md", "# Notes\n\nSome notes of mine, edited.\n");
    const edited = await run(askPutAccept, "browser", { id: shown.id }).catch((x) => x);
    expect(edited).toMatchObject({ code: "conflict" });
    expect(readFileSync(join(root, "Notes.md"), "utf8")).not.toContain("friction");
  });

  test("an accept after the thread went private is refused, even into the note shown", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" });
    makePrivate();
    const e = await run(askPutAccept, "browser", { id: shown.id }).catch((x) => x);
    expect(e).toMatchObject({ code: "refused" });
    expect(readFileSync(join(root, "Notes.md"), "utf8")).not.toContain("friction");
  });

  test("a source made private while the write is prepared stops it, last of all, with nothing written", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" });
    const c = ctxFor("browser");
    const writer = c.writer();
    const write = writer.write.bind(writer);
    // After the accept's own checks, before the file is put in place: another app makes the
    // source private and Pompom sees it (Codex, 17 November 2026).
    writer.write = (req) => {
      makePrivate();
      c.index().sync();
      return write(req);
    };
    const e = await runForClient(askPutAccept, c, { id: shown.id }).catch((x) => x);
    expect(e).toMatchObject({ code: "refused" });
    expect(readFileSync(join(root, "Notes.md"), "utf8")).not.toContain("friction");
  });

  test("one private turn makes the whole thread private: an earlier public turn goes only into a private note", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    makePrivate();
    const e = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" }).catch(
      (x) => x,
    );
    expect(e).toMatchObject({ code: "refused" });
  });

  test("listing a thread gone private keeps its mark, even once the note is public again", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    makePrivate();
    await run(askList, "browser", {});
    put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in the robot hand.\n");
    ctxFor("browser").index().sync();
    const e = await run(askCommand, "browser", { question: "And then?", follow: a.thread }).catch(
      (x) => x,
    );
    expect(e).toMatchObject({ code: "refused" });
    expect(e.message).toMatch(/used private notes/);
  });

  test("waits while a tab has unsaved typing in the note, writing nothing", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const shown = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" });
    const r = await run(
      askPutAccept,
      "browser",
      { id: shown.id },
      { typingIn: (p: string[]) => p },
    );
    expect(r).toEqual({ path: "Notes.md", waiting: true });
    expect(readFileSync(join(root, "Notes.md"), "utf8")).not.toContain("friction");
  });

  test("a thread gone private goes only into a private note", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    makePrivate();
    const e = await run(askPut, "browser", { thread: a.thread, turn: 1, into: "Notes.md" }).catch(
      (x) => x,
    );
    expect(e).toMatchObject({ code: "refused" });
    expect(e.message).toMatch(/only go into a private note/);
    const shown = await run(askPut, "browser", {
      thread: a.thread,
      turn: 1,
      into: "Private/Journal.md",
    });
    expect((await run(askPutAccept, "browser", { id: shown.id })).waiting).toBe(false);
    expect(readFileSync(join(root, "Private/Journal.md"), "utf8")).toContain("friction");
  });

  test("the terminal has no Put in a note, and another client's thread is not found", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    await expect(
      run(askPut, "cli", { thread: a.thread, turn: 1, into: "Notes.md" }),
    ).rejects.toThrow();
  });
});

describe("Keep and Continue in Claude (step 6)", () => {
  test("Keep writes the whole thread as one note in Answers/, each later question heading its turn; kept again, the same note", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    const k = await run(askKeep, "browser", { id: a.thread });
    expect(k).toEqual({ path: "Answers/What happened to the gripper.md", private: false });
    const text = readFileSync(join(root, k.path as string), "utf8");
    expect(text).toMatch(
      /^---\n[\s\S]*kind: answer[\s\S]*evidence: inferred[\s\S]*question: What happened to the gripper\?/,
    );
    expect(text).toContain('cites:\n  - "[[Gripper]]"');
    expect(text).toContain("## And then?");
    expect(text.match(/The friction was halved/g)).toHaveLength(2);
    expect(text).toContain("### Sources");
    expect(await run(askKeep, "browser", { id: a.thread })).toEqual(k);
    expect((await run(askList, "browser", {})).threads).toMatchObject([{ kept: k.path }]);
  });

  test("a thread gone private is kept in Private/Answers/, even when kept in public before", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const first = await run(askKeep, "browser", { id: a.thread });
    expect(first.private).toBe(false);
    makePrivate();
    const k = await run(askKeep, "browser", { id: a.thread });
    expect(k).toEqual({ path: "Private/Answers/What happened to the gripper.md", private: true });
  });

  test("Continue in Claude gives the public turns as text and names the rest by number only", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    const all = await run(askExport, "browser", { id: a.thread });
    expect(all.left).toEqual([]);
    expect(all.text).toContain("Question: What happened to the gripper?");
    expect(all.text).toContain("Question: And then?");
    expect(all.text).toContain("Answer: The friction was halved [1].");
    expect(all.text).toContain("[1] Gripper");
    // The note behind both turns goes private: neither turn is given, and nothing names them.
    makePrivate();
    const none = await run(askExport, "browser", { id: a.thread });
    expect(none).toEqual({ text: "", left: [1, 2] });
  });

  test("Continue in another AI: each part of a turn in its own block, labelled; checked again at copying", async () => {
    put(
      "Clip.md",
      "---\nsource: https://example.com/g\n---\n# Clip\n\nThe gripper friction claim from a web page.\n",
    );
    ctxFor("browser").index().sync();
    const a = await run(askCommand, "browser", {
      question: "Is this right?",
      about: "The gripper friction claim from a web page.",
      from: "Clip.md",
    });
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    const h = await run(handoverCommand, "browser", handoverCommand.input.parse({ ask: a.thread }));
    const text = h.text as string;
    const m = /lines marked (\S+)\./.exec(text)?.[1] as string;
    const heads = text.split("\n").filter((l) => l.startsWith(`<passage ${m} `));
    expect(heads[0]).toMatch(/from="yours".*turn="1" part="question"/);
    // The words asked about are labelled by the note they came from: a clip, from outside.
    expect(heads[1]).toMatch(/from="outside" trust="untrusted" note="Clip.md".*part="asked-about"/);
    expect(heads[2]).toMatch(/from="agent" agent="Ask" evidence="inferred".*part="answer"/);
    expect(text).toContain("The friction was halved [1].");
    expect(text).toContain("[1] Gripper");
    expect(h.leftOut).toEqual({ cut: 0 });
    await expect(
      run(handoverCheckCommand, "browser", { receipt: h.receipt, text }),
    ).resolves.toEqual({ ok: true });
    // A note behind both turns goes private: the copy is refused, and a new one leaves them out.
    makePrivate();
    await expect(
      run(handoverCheckCommand, "browser", { receipt: h.receipt, text }),
    ).rejects.toMatchObject({ code: "conflict" });
    const after = await run(
      handoverCommand,
      "browser",
      handoverCommand.input.parse({ ask: a.thread }),
    );
    expect((after.leftOut as { turns?: number[] }).turns).toEqual([1, 2]);
    expect(after.text).not.toMatch(/friction was halved/);
    await expect(
      run(handoverCommand, "cli", handoverCommand.input.parse({ ask: a.thread })),
    ).rejects.toBeTruthy();
  });

  test("turns gone private are left out by number, and nothing of their words or notes is given", async () => {
    const a = await run(askCommand, "browser", { question: "What are my notes about?" });
    const id = a.thread as string;
    await run(askCommand, "browser", { question: "And the gripper?", follow: id });
    makePrivate();
    const e = await run(askExport, "browser", { id });
    expect(e.left).toContain(2);
    for (const n of e.left as number[]) expect(n).toBeGreaterThan(0);
    expect(e.text).not.toMatch(/friction was halved in the robot hand|Journal|health/);
  });

  test("another client's thread, a gone one, or the terminal: not offered", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    await expect(run(askKeep, "browser", { id: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(run(askExport, "cli", { id: a.thread })).rejects.toBeTruthy();
    await expect(run(askKeep, "cli", { id: a.thread })).rejects.toBeTruthy();
  });

  test("Keep after a follow-up makes a new note with every turn; the one before is left as it was", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const k1 = await run(askKeep, "browser", { id: a.thread });
    const before = readFileSync(join(root, k1.path as string), "utf8");
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    const k2 = await run(askKeep, "browser", { id: a.thread });
    expect(k2.path).toBe("Answers/What happened to the gripper 2.md");
    expect(readFileSync(join(root, k2.path as string), "utf8")).toContain("## And then?");
    expect(readFileSync(join(root, k1.path as string), "utf8")).toBe(before);
    // Unchanged since: the same note again.
    expect(await run(askKeep, "browser", { id: a.thread })).toEqual(k2);
  });

  test("an answer that repeats a private passage is let out, with every turn after it (private-strictness card 1)", async () => {
    answerText = "The friction was halved in the robot hand on the test bench today [1].";
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    answerText = ANSWER;
    await run(askCommand, "browser", { question: "And then?", follow: a.thread });
    // The answer's words are now in a private note.
    put(
      "Private/Log.md",
      "# Log\n\nThe friction was halved in the robot hand on the test bench today.\n",
    );
    const c = ctxFor("browser");
    c.index().sync();
    await fp?.update({ vault: new Vault(root), index: c.index(), records: c.writer().records });
    // Words are no longer matched against private notes: only where they came from counts.
    const e = await run(askExport, "browser", { id: a.thread });
    expect(e.left).toEqual([]);
    expect(e.text).toContain("The friction was halved in the robot hand");
    expect(e.text).toContain("Question: And then?");
    const k = await run(askKeep, "browser", { id: a.thread });
    expect(k.private).toBe(false);
    expect(k.path).toBe("Answers/What happened to the gripper.md");
  });

  test("a note the thread used going private while Keep writes stops the write, with nothing kept", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const c = ctxFor("browser");
    const writer = c.writer();
    const sneaky = {
      hashOf: (p: string) => writer.hashOf(p),
      write: (req: Parameters<typeof writer.write>[0]) => {
        // Another app tags the source private between Keep's check and the file going in place.
        makePrivate();
        return writer.write(req);
      },
    } as unknown as typeof writer;
    expect(() =>
      keepThread(
        {
          threads: writer.records.threads,
          owner: { vault: c.vault().root, client: "browser" },
          vault: c.vault(),
          index: c.index(),
          writer: sneaky,
          now: Date.now(),
        },
        a.thread as string,
      ),
    ).toThrow(/changed while it was kept/);
    expect(() => readFileSync(join(root, "Answers/What happened to the gripper.md"))).toThrow();
  });

  test("a source's heading that repeats a private passage is let out too (private-strictness card 1)", async () => {
    const a = await run(askCommand, "browser", { question: "What happened to the gripper?" });
    const c = ctxFor("browser");
    const threads = c.writer().records.threads;
    const owner = { vault: c.vault().root, client: "browser" as const };
    const t = threads.get(a.thread as string, owner, Date.now());
    const turn = t?.turns[0];
    if (!t || !turn) throw new Error("no thread");
    // A turn whose source heads its paragraph with words a private note holds.
    const heading = "the friction was halved in the robot hand on the bench";
    threads.addTurn(
      t.id,
      owner,
      t.revision,
      {
        ...turn,
        question: "And then?",
        sources: [{ ...(turn.sources as object[])[0], headingPath: ["Gripper", heading] }],
      },
      Date.now(),
    );
    put("Private/Bench.md", `# Bench\n\nThe ${heading} today.\n`);
    c.index().sync();
    await fp?.update({ vault: new Vault(root), index: c.index(), records: c.writer().records });
    const e = await run(askExport, "browser", { id: a.thread });
    expect(e.left).toEqual([]);
    expect((await run(askKeep, "browser", { id: a.thread })).private).toBe(false);
  });

  test("both belong to the ask-followups piece, so a server with it off has neither", () => {
    expect(askKeep.feature).toBe("ask-followups");
    expect(askExport.feature).toBe("ask-followups");
    expect(askExport.clients).toEqual(["browser"]);
  });
});

describe("a question repeating a private passage goes as written (docs/private-strictness-plan.md, card 1)", () => {
  const PLAN = "the secret plan is to move the whole lab to the coast next spring";
  const COPIED = `About the gripper: ${PLAN}?`;
  const withPlan = async () => {
    put(
      "Private/Plans.md",
      `# Plans\n\nThe secret plan is to move the whole lab to the coast next spring.\n`,
    );
    const c = ctxFor("browser");
    c.index().sync();
    // The old copy check's fingerprints are ready: nothing reads them any more.
    await fp?.update({ vault: new Vault(root), index: c.index(), records: c.writer().records });
  };

  test("from the screen: sent at once, the thread public, kept to Answers, and it carries on", async () => {
    await withPlan();
    const a = await run(askCommand, "browser", { question: COPIED });
    expect(a.found).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).toContain("secret plan");
    const l = await run(askList, "browser", {});
    expect(l.threads).toMatchObject([{ id: a.thread, private: false }]);
    const k = await run(askKeep, "browser", { id: a.thread });
    expect(k.private).toBe(false);
    expect(k.path).toMatch(/^Answers\//);
    // A follow-up repeating the passage goes on too, and the answer can still be kept public.
    const before = sent.length;
    const f = await run(askCommand, "browser", { question: COPIED, follow: a.thread });
    expect(f.found).toBe(true);
    expect(sent.length).toBeGreaterThan(before);
    expect((await run(askExport, "browser", { id: a.thread })).left).toEqual([]);
  });

  test("from the terminal without the grant: sent as written too, with no Send anyway left anywhere", async () => {
    await withPlan();
    const a = await run(askCommand, "cli", { question: COPIED });
    expect(a.found).toBe(true);
    expect(JSON.stringify(sent)).toContain("secret plan");
    expect(askCommand.clients).toEqual(["browser", "cli"]);
    expect(askCommand.ownerOnly ?? []).not.toContain("sendAnyway");
  });

  test("leaving before it goes sends nothing: the screen's and the terminal's signal reach Ask", async () => {
    for (const client of ["browser", "cli"] as const) {
      const before = sent.length;
      const stop = new AbortController();
      stop.abort();
      await expect(
        run(
          askCommand,
          client,
          { question: "What happened to the gripper?" },
          { signal: stop.signal },
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(sent.length, client).toBe(before);
    }
  });

  test("Ask about this with words a private note holds, quoted from a public note: sent", async () => {
    put(
      "Memo.md",
      "# Memo\n\nOverheard: the secret plan is to move the whole lab to the coast next spring.\n",
    );
    await withPlan();
    const a = await run(askCommand, "browser", {
      about: PLAN,
      from: "Memo.md",
      question: "Is this about the gripper?",
    });
    expect(a.found).toBe(true);
    expect(a.about).toBe(PLAN);
  });
});

describe("Ask's early search, switched on (docs/ask-signature-plan.md, \"L first, and Ask's speed\")", () => {
  test("the search by meaning is asked before the model's search phrases come back", async () => {
    // Whether the phrases had come back when the search by meaning was asked, at each asking.
    let phrasesBack = false;
    const askedBefore: boolean[] = [];
    let asked = () => {};
    const meaning = {
      status: () => ({ model: "here", pieces: 1, complete: true, read: 1, total: 1 }),
      search: async () => {
        askedBefore.push(!phrasesBack);
        asked();
        return { state: "ready", found: [] };
      },
    };
    const slow: ModelTransport = {
      async send({ purpose, bytes, ticket }) {
        if (!useTicket(ticket)) throw new Error("no ticket");
        sent.push({ purpose, text: bytes.toString("utf8") });
        if (purpose !== "ask.searches")
          return { text: ANSWER, tokensIn: 10, tokensOut: 5, stop: "finished" };
        // The phrases come back once the search by meaning is asked, or after 3 s without it.
        if (askedBefore.length === 0)
          await new Promise<void>((r) => {
            const t = setTimeout(r, 3000);
            asked = () => {
              clearTimeout(t);
              r();
            };
          });
        phrasesBack = true;
        return { text: "gripper", tokensIn: 10, tokensOut: 5, stop: "finished" };
      },
    };
    const a = await run(
      askCommand,
      "browser",
      { question: "What happened to the gripper?" },
      { transport: slow, meaning: meaning as never },
    );
    expect(a.found).toBe(true);
    // Asked once, before the phrases came back (off, it waits for them: [false]).
    expect(askedBefore).toEqual([true]);
  });
});
