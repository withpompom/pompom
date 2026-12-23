// Keep as an answer (docs/chatbot-bridge-plan.md, 4.3 and 5): a pasted answer is a capture with
// `said` from the fixed list, set by the user only (browser or terminal), refused from a program
// and kept apart from `source_name`; kept, it is a note of its own labelled from outside, and added
// elsewhere it is linked, never its words; the queue's schema 3 leaves old rows working and a
// rebuild keeps `said`; a program is never shown the field.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";
import { captureKeep, captureSubmit, captureUnkeep } from "../commands/capture-commands.ts";
import { Context } from "../commands/context.ts";
import { guide } from "../commands/guide-commands.ts";
import { featuresAtStart } from "../features.ts";
import { AGENT_INSTRUCTIONS } from "../guide/agents.ts";
import { approveClient, requestClient } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import { keepCapture, NOT_SEEN, PRIVATE_ONLY, unkeepCapture } from "./keep.ts";
import { listCaptures } from "./lifecycle.ts";
import { CaptureQueue } from "./queue.ts";
import { type Said, saidOf } from "./said.ts";
import { journalOf } from "./settle.ts";
import { submitCapture, submitInput } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-said-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const VAULT = "vaultid0000000000";

/** A capture's facts rewritten, its manifest made to hold and its published mark set. */
function forge(dir: string, facts: object) {
  writeFileSync(join(dir, "capture.json"), `${JSON.stringify(facts)}\n`);
  writeFileSync(join(dir, "published"), "");
  const listed = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    name: string;
  }[];
  const again = listed.map(({ name }) => {
    const bytes = readFileSync(join(dir, name));
    return { name, sha256: sha256(bytes), size: bytes.length };
  });
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(again)}\n`);
}

function setup() {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const qroot = join(dir, "captures", VAULT);
  const open = () =>
    CaptureQueue.open({ root: qroot, vaultId: VAULT, vaultPath: root, vaultIdAt: () => undefined });
  const q = open();
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const answer = async (text: string, said: Said = "chatgpt") => {
    const { id } = submitCapture(q, { kind: "text", text, said }, { route: "browser" });
    await checkCapture(q, id);
    return id;
  };
  const done = () => {
    q.close();
    writer.close();
  };
  return { dir, root, qroot, vault, writer, q, open, put, read, answer, done };
}

describe("the capture", () => {
  test("said is from the fixed list, for text only", () => {
    expect(submitInput.safeParse({ kind: "text", text: "x", said: "chatgpt" }).success).toBe(true);
    expect(submitInput.safeParse({ kind: "text", text: "x", said: "bard" }).success).toBe(false);
    expect(
      submitInput.safeParse({ kind: "link", url: "https://a.example/", said: "claude" }).success,
    ).toBe(false);
    expect(saidOf("gemini")).toBe("gemini");
    expect(saidOf("Program")).toBeNull();
    expect(saidOf(null)).toBeNull();
  });

  test("kept on the row and listed, never as source_name; a program cannot say", async () => {
    const s = setup();
    const id = await s.answer("The answer.\n- [ ] a task in it", "claude");
    expect(s.q.get(id)).toMatchObject({ said: "claude", source_name: null, route: "browser" });
    const listed = listCaptures(s.q).captures.find((c) => c.id === id);
    expect(listed).toMatchObject({ said: "claude", sourceName: null });
    expect(() =>
      submitCapture(
        s.q,
        { id: "p1", kind: "text", text: "x", said: "chatgpt" },
        { route: "program", program: { id: "client1", name: "Script" } },
      ),
    ).toThrow(/cannot say/);
    // A capture without it lists none.
    const { id: plain } = submitCapture(
      s.q,
      { kind: "text", text: "plain" },
      { route: "terminal" },
    );
    expect(s.q.get(plain)?.said).toBeNull();
    expect(listCaptures(s.q).captures.find((c) => c.id === plain)).not.toHaveProperty("said");
    s.done();
  });
});

describe("the queue's schema 5", () => {
  test("a queue made before it gains the check's attempts, counted from none", async () => {
    const s = setup();
    const { id } = submitCapture(s.q, { kind: "text", text: "old one" }, { route: "terminal" });
    s.q.close();
    const db = new Database(join(s.qroot, "queue.db"));
    for (const c of ["check_rev", "check_attempts", "check_since"])
      db.exec(`alter table captures drop column ${c}`);
    db.pragma("user_version = 4");
    db.close();
    const q = s.open();
    expect(q.get(id)).toMatchObject({ check_rev: null, check_attempts: 0, check_since: null });
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    await checkCapture(q, id);
    expect(q.get(id)).toMatchObject({ check_attempts: 1, privacy: "clear" });
    q.close();
    s.writer.close();
  });
});

describe("the queue's schema 4", () => {
  test("a queue made before it gains clipped_by; its clips are not the terminal's", () => {
    const s = setup();
    const { id } = submitCapture(s.q, { kind: "text", text: "old one" }, { route: "terminal" });
    s.q.close();
    const db = new Database(join(s.qroot, "queue.db"));
    db.exec("alter table captures drop column clipped_by");
    db.pragma("user_version = 3");
    db.close();
    const q = s.open();
    expect(q.get(id)).toMatchObject({ clipped_by: null, kind: "text" });
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    q.close();
    s.writer.close();
  });
});

describe("the queue's schema 3", () => {
  test("a queue made before it gains the column; its rows keep working with none", async () => {
    const s = setup();
    const { id } = submitCapture(s.q, { kind: "text", text: "old one" }, { route: "terminal" });
    s.q.close();
    // As schema 2 left it: no said column.
    const db = new Database(join(s.qroot, "queue.db"));
    db.exec("alter table captures drop column said");
    db.pragma("user_version = 2");
    db.close();
    const q = s.open();
    expect(q.get(id)).toMatchObject({ said: null, kind: "text" });
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    await checkCapture(q, id);
    const out = keepCapture(q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(s.read(out.path)).not.toContain("from:");
    q.close();
    s.writer.close();
  });

  test("a rebuilt queue keeps said from the capture's folder, never beside a program's id", async () => {
    const s = setup();
    const id = await s.answer("Rebuilt answer", "chatgpt");
    s.q.close();
    rmSync(join(s.qroot, "queue.db"));
    // A folder claiming both a program and said: the program's word is not taken for it.
    const facts = JSON.parse(readFileSync(join(s.qroot, id, "capture.json"), "utf8"));
    expect(facts.said).toBe("chatgpt");
    const q = s.open();
    expect(q.get(id)?.said).toBe("chatgpt");
    q.close();
    // A folder whose facts name a program, or a program's route, or a link: restored, as a sound
    // folder is, but never as an answer.
    for (const over of [{ submitter: "client1" }, { route: "program" }, { kind: "link" }]) {
      forge(join(s.qroot, id), { ...facts, ...over });
      rmSync(join(s.qroot, "queue.db"));
      const again = s.open();
      const row = again.get(id);
      expect(row, JSON.stringify(over)).toMatchObject({ ...over, said: null });
      again.close();
    }
    s.writer.close();
  });
});

describe("Keep", () => {
  test("a note of its own labelled from outside, its task lines escaped", async () => {
    const s = setup();
    const id = await s.answer("Use a torque limiter.\n- [ ] order one", "chatgpt");
    const out = keepCapture(s.q, s.vault, s.writer, id, { to: { to: "inbox" }, author: "you" });
    expect(out.path).toMatch(/^Inbox\//);
    const note = s.read(out.path);
    expect(note).toMatch(/\nsource: "browser"\nfrom: "ChatGPT"\n/);
    expect(note).toContain("- \\[ ] order one");
    s.done();
  });

  test("added to today: its own note, and today gains a link, never its words; one Undo takes both", async () => {
    const s = setup();
    const now = Date.now();
    const today = dailyPathOf(dayOn(now));
    s.put(today, "---\nid: day1\n---\n\nMy own words.\n");
    const id = await s.answer("Gripper\nIt slips at 3 N, says Gemini.", "other");
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today" },
      author: "you",
      now,
    });
    expect(out.path).toBe(today);
    const day = s.read(today);
    expect(day).not.toContain("slips");
    const link = /From another AI: \[\[(Inbox\/[^\]]+)\]\]\n$/.exec(day);
    expect(link).not.toBeNull();
    expect(day.startsWith("---\nid: day1\n---\n\nMy own words.\n\nFrom another AI: [[")).toBe(true);
    const own = s.read(`${link?.[1]}.md`);
    expect(own).toContain("It slips at 3 N, says Gemini.");
    expect(own).toMatch(/\nfrom: "another AI"\n/);
    // The note asked for is the change's first, so a stop before the row is kept names it too.
    const j = journalOf(s.writer);
    if (j === "later") throw new Error("journal");
    expect(j.notePath(out.changeId)).toBe(today);
    // One change: Undo puts today back as it was and takes the answer's note away.
    unkeepCapture(s.q, s.writer, id, { author: "you" });
    expect(s.read(today)).toBe("---\nid: day1\n---\n\nMy own words.\n");
    // And the Inbox folder it made goes with it.
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    s.done();
  });

  test("added to a private note: its own note is private too; a private answer never into a public note", async () => {
    const s = setup();
    s.put("Private/Plans.md", "# Plans\n");
    s.put("Public.md", "# Public\n");
    const id = await s.answer("A private plan's answer.", "claude");
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "note", path: "Private/Plans.md" },
      author: "you",
    });
    expect(out.private).toBe(true);
    const link = /From Claude: \[\[(Private\/Inbox\/[^\]]+)\]\]\n$/.exec(
      s.read("Private/Plans.md"),
    );
    expect(link).not.toBeNull();
    const secret = await s.answer("Card 4111 1111 1111 1111", "chatgpt");
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, secret, {
        to: { to: "note", path: "Public.md" },
        author: "you",
      }),
    ).toThrow(PRIVATE_ONLY);
    expect(s.read("Public.md")).toBe("# Public\n");
    s.done();
  });
});

describe("Keep, the edges", () => {
  test("the terminal without the Private grant cannot link it from a private note; nothing is written", async () => {
    const s = setup();
    s.put("Private/Plans.md", "# Plans\n");
    const id = await s.answer("An answer.", "chatgpt");
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, {
        to: { to: "note", path: "Private/Plans.md" },
        author: "you",
        seesPrivate: false,
      }),
    ).toThrow(NOT_SEEN);
    expect(s.read("Private/Plans.md")).toBe("# Plans\n");
    expect(s.q.get(id)?.state).toBe("ready");
    s.done();
  });

  test("linked from a note whose privacy cannot be read, the answer's note goes in Private", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\n");
    s.put("Broken.md", "---\ntags: [unclosed\n---\n# Broken\n");
    const id = await s.answer("An answer for a broken note.", "chatgpt");
    keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "note", path: "Broken.md" },
      author: "you",
    });
    expect(s.read("Broken.md")).toMatch(/From ChatGPT: \[\[Private\/Inbox\/[^\]]+\]\]\n$/);
    expect(existsSync(join(s.root, "Inbox"))).toBe(false);
    // And the capture is private from now on, as its note is (Codex's recheck).
    expect(s.q.get(id)?.privacy).toBe("private");
    s.done();
  });

  test("an Undo refused under the writer's lock changes nothing: both notes stay, the capture kept", async () => {
    const s = setup();
    s.put("Target.md", "# Target\n");
    const id = await s.answer("Locked answer\nIts body.", "claude");
    keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "note", path: "Target.md" },
      author: "you",
    });
    const target = s.read("Target.md");
    let asked = 0;
    expect(() =>
      unkeepCapture(s.q, s.writer, id, {
        author: "you",
        mayUndo: () => {
          asked++;
          return false;
        },
        refusal: "Not here.",
      }),
    ).toThrow("Not here.");
    expect(asked).toBe(1);
    expect(s.read("Target.md")).toBe(target);
    expect(s.read("Inbox/Locked answer.md")).toContain("Its body.");
    expect(s.q.get(id)?.state).toBe("kept");
    // Allowed, it undoes both.
    unkeepCapture(s.q, s.writer, id, { author: "you", mayUndo: () => true });
    expect(s.read("Target.md")).toBe("# Target\n");
    s.done();
  });

  test("an answer private by a tag in its words is never linked from a public note", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    s.put("Public.md", "# Public\n");
    const id = await s.answer("Sleep notes #health\nMore.", "gemini");
    expect(() =>
      keepCapture(s.q, s.vault, s.writer, id, {
        to: { to: "note", path: "Public.md" },
        author: "you",
      }),
    ).toThrow(PRIVATE_ONLY);
    expect(s.read("Public.md")).toBe("# Public\n");
    s.done();
  });

  test("to today by the card's default, an answer private by a tag in its words goes to Private/Inbox, nothing of it in the public day (Day-first D, Claude review)", async () => {
    const s = setup();
    s.put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    const now = new Date(2026, 11, 2, 9, 42).getTime();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Wed\n");
    const id = await s.answer("Sleep notes #health\nMore.", "gemini");
    const out = keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today", privateToInbox: true },
      author: "you",
      now,
    });
    expect(out.path.startsWith("Private/Inbox/")).toBe(true);
    expect(out.private).toBe(true);
    expect(s.read(day)).toBe("# Wed\n");
    s.done();
  });

  test("to today with a name given on the card, the answer's own note takes that name (Day-first D, Codex)", async () => {
    const s = setup();
    const now = new Date(2026, 11, 2, 9, 42).getTime();
    const day = dailyPathOf(dayOn(now));
    s.put(day, "# Wed\n");
    const id = await s.answer("A plan for the week.", "claude");
    keepCapture(s.q, s.vault, s.writer, id, {
      to: { to: "today", name: "Week plan", privateToInbox: true },
      author: "you",
      now,
    });
    expect(s.read("Inbox/Week plan.md")).toContain("A plan for the week.");
    expect(s.read(day)).toContain("[[Inbox/Week plan]]");
    s.done();
  });

  test("a note written with CRLF stays all CRLF; a title of links, tags and tasks links harmlessly", async () => {
    const s = setup();
    // With settings, so a tag that is not private leaves a note public (without, it fails closed).
    s.put("pompom.yaml", "version: 1\n");
    s.put("Crlf.md", "# Crlf\r\n\r\nMine.\r\n");
    const id = await s.answer("[[Secret]] #tag - [ ] y\nThe body.", "chatgpt");
    keepCapture(s.q, s.vault, s.writer, id, { to: { to: "note", path: "Crlf.md" }, author: "you" });
    const text = s.read("Crlf.md");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(text.startsWith("# Crlf\r\n\r\nMine.\r\n\r\nFrom ChatGPT: [[Inbox/")).toBe(true);
    const line = text.split("\r\n").at(-2) ?? "";
    expect(line).toMatch(/^From ChatGPT: \[\[Inbox\/[^[\]#|]+\]\]$/);
    expect(line).not.toContain("[ ]");
    expect(text).not.toContain("The body.");
    s.done();
  });
});

describe("the command", () => {
  let dir: string;
  let root: string;
  const ID = "g5kv4c1t0k2zzzzy";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-said-cmd-"));
    root = join(dir, "vault");
    mkdirSync(dirname(join(root, "pompom.yaml")), { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("refused from a program, and when the switch is off; taken from the browser", async () => {
    const { client } = requestClient(ID, { name: "Writer", scope: "append" });
    approveClient(ID, client.id);
    const input = submitInput.parse({ id: "a1", kind: "text", text: "hi", said: "chatgpt" });
    const guest = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "guest",
      guest: { id: client.id },
      features: { ...featuresAtStart(), "chatbot-bridge": true },
    });
    await expect(runForClient(captureSubmit, guest, input)).rejects.toThrow(/may not do that/);
    await expect(captureSubmit.run(guest, input)).rejects.toThrow(/cannot say/);
    guest.close();
    for (const on of [false, true]) {
      const ctx = new Context({
        vault: root,
        cacheDir: join(dir, "cache"),
        client: "browser",
        features: { ...featuresAtStart(), "chatbot-bridge": on },
      });
      try {
        const { id: _, ...owner } = input;
        if (on) expect(await captureSubmit.run(ctx, owner)).toMatchObject({ received: true });
        else await expect(captureSubmit.run(ctx, owner)).rejects.toThrow(/switched off/);
      } finally {
        ctx.close();
      }
    }
    // The terminal too (`capture submit --said`), through its own path.
    const cli = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "cli",
      features: { ...featuresAtStart(), "chatbot-bridge": true },
    });
    try {
      const { id: _, ...owner } = input;
      const ran = await runForClient(captureSubmit, cli, { ...owner, said: "copilot" });
      expect(ran.output).toMatchObject({ received: true });
    } finally {
      cli.close();
    }
  });

  test("the terminal without the grant cannot undo it once the answer's own note turned private", async () => {
    writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
    writeFileSync(join(root, "Plain.md"), "# Plain\n");
    const browser = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      features: { ...featuresAtStart(), "chatbot-bridge": true },
    });
    let id: string;
    try {
      ({ id } = await captureSubmit.run(browser, {
        kind: "text",
        text: "Sleep answer #health\nMore.",
        said: "chatgpt",
      }));
      await captureKeep.run(browser, captureKeep.input.parse({ id, note: "Plain.md" }));
    } finally {
      browser.close();
    }
    // The tag made private afterwards: neither note's bytes change.
    writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\nprivate_tags: [health]\n`);
    const cli = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
    try {
      await expect(captureUnkeep.run(cli, { id })).rejects.toThrow(/cannot see private/);
    } finally {
      cli.close();
    }
    expect(readFileSync(join(root, "Plain.md"), "utf8")).toMatch(/From ChatGPT: \[\[Inbox\//);
  });

  test("a program is never shown said; the guide's two lines are there", async () => {
    const { client } = requestClient(ID, { name: "Shown", scope: "append" });
    approveClient(ID, client.id);
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "guest",
      guest: { id: client.id },
      features: { ...featuresAtStart(), capture: true },
    });
    try {
      const ran = await runForClient(guide, ctx, {});
      const tools = (
        ran.output as {
          tools: {
            name: string;
            description: string;
            inputSchema: { properties?: object };
            arguments: { name: string }[];
          }[];
        }
      ).tools;
      const submit = tools.find((t) => t.name === "capture_submit");
      expect(submit?.inputSchema.properties).not.toHaveProperty("said");
      expect(submit?.arguments.map((a) => a.name)).not.toContain("said");
      expect(submit?.description).not.toContain("said");
      expect(submit?.description).toContain("asks you to save something to Pompom");
      expect(tools.find((t) => t.name === "note_add")?.description).toContain("capture_submit");
    } finally {
      ctx.close();
    }
    expect(AGENT_INSTRUCTIONS).toContain("ask Pompom's context");
    expect(AGENT_INSTRUCTIONS).toContain("capture_submit");
    expect(AGENT_INSTRUCTIONS.split(/\s+/).length).toBeLessThan(150);
  });
});

test("schema 7 preserves schema 6 rows and adds return reasons and check completion time", () => {
  const s = setup();
  const { id } = submitCapture(s.q, { kind: "text", text: "old answer" }, { route: "terminal" });
  s.q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 2, check_since = 123, check_next = 456, pending_answer = ?, pending_rev = revision, pending_at = 100 where id = ?",
    )
    .run('{"to":{"to":"inbox"}}', id);
  const before = s.q.get(id);
  s.q.close();
  const db = new Database(join(s.qroot, "queue.db"));
  const columns = db.pragma("table_info(captures)") as { name: string }[];
  for (const name of ["back", "pending_checked_at"])
    if (columns.some((c) => c.name === name)) db.exec(`alter table captures drop column ${name}`);
  db.pragma("user_version = 6");
  db.close();
  const q = s.open();
  try {
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    expect(q.get(id)).toEqual({ ...before, back: null, pending_checked_at: null });
  } finally {
    q.close();
    s.writer.close();
  }
});

test("schema 8 adds how a revision's attempts ended, counting none of either, and keeps the rest (review round 2)", () => {
  const s = setup();
  const { id } = submitCapture(s.q, { kind: "text", text: "old one" }, { route: "terminal" });
  s.q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 2, check_since = 123, check_next = 456 where id = ?",
    )
    .run(id);
  s.q.close();
  const db = new Database(join(s.qroot, "queue.db"));
  const columns = db.pragma("table_info(captures)") as { name: string }[];
  for (const name of ["check_starved", "check_errors"])
    if (columns.some((c) => c.name === name)) db.exec(`alter table captures drop column ${name}`);
  db.pragma("user_version = 7");
  db.close();
  const q = s.open();
  try {
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    expect(q.get(id)).toMatchObject({
      check_attempts: 2,
      check_since: 123,
      check_next: 456,
      check_starved: 0,
      check_errors: 0,
    });
  } finally {
    q.close();
    s.writer.close();
  }
});

test("schema 6 migrates durable back-off without losing revision attempt counters", () => {
  const s = setup();
  const { id } = submitCapture(s.q, { kind: "text", text: "old one" }, { route: "terminal" });
  s.q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 2, check_since = 123 where id = ?",
    )
    .run(id);
  s.q.close();
  const db = new Database(join(s.qroot, "queue.db"));
  const columns = db.pragma("table_info(captures)") as { name: string }[];
  if (columns.some((c) => c.name === "check_next"))
    db.exec("alter table captures drop column check_next");
  db.pragma("user_version = 5");
  db.close();
  const q = s.open();
  try {
    expect(q.db.pragma("user_version", { simple: true })).toBe(8);
    expect(q.get(id)).toMatchObject({ check_attempts: 2, check_since: 123, check_next: null });
  } finally {
    q.close();
    s.writer.close();
  }
});
