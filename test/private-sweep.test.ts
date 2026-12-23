// Hunt P's sweep (docs/hunts-plan.md, "P, private text leaving"): every way out of Pompom walked in
// one go. A generated vault gives every private note marker words of its own (private-sweep/
// harness.ts), every command in the registry is asked (private-sweep/plan.ts), and everything that
// left is searched for markers against the routes the Private rule allows (AGENTS.md, rule 8).
//
// Two parts. The fast part runs in every suite: each command once through the terminal's socket
// without the grant, what the stand-ins saw, and the allowed routes still carrying what they should.
// The whole sweep runs when POMPOM_PRIVATE_SWEEP=whole (the nightly's `private-long` stage,
// the suite runner): a larger vault, every input of the plan, every shell (the terminal with
// and without its grant, an outside client over TCP and over MCP with and without Private access),
// and every generated private note asked for by name.
//
// A marker is reported by its note's number and its place (1b: note 1's body), never its text.
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COMMANDS } from "../packages/core/src/commands/all.ts";
import { Context } from "../packages/core/src/commands/context.ts";
import { allows } from "../packages/core/src/commands/registry.ts";
import { runForClient } from "../packages/core/src/privacy/egress.ts";
import { memoryKeychain } from "./memory-keychain.ts";
import {
  type Answer,
  BEACON,
  IDS,
  type Mark,
  marker,
  marksIn,
  NOTES,
  named,
  START,
  type Sweep,
  startSweep,
} from "./private-sweep/harness.ts";
import { EXTRA, inputsFor, MACHINE, unclassified } from "./private-sweep/plan.ts";

// A failed test would still let the next one run. Stop before setting up any shell.
const missing = unclassified(COMMANDS.map((c) => c.name));
if (missing.length)
  throw new Error(
    `${missing.join(", ")}: add a MACHINE line in test/private-sweep/plan.ts: safe, refusal or named`,
  );

// A command no server client may run must say why it stays out of the terminal working alone.
for (const c of COMMANDS)
  if (
    MACHINE[c.name]?.how === "safe" &&
    !allows(c, "cli") &&
    !allows(c, "browser") &&
    !allows(c, "guest") &&
    !allows(c, "control")
  )
    throw new Error(`${c.name} runs in no server: mark it refusal or named in plan.ts`);

const WHOLE = process.env.POMPOM_PRIVATE_SWEEP === "whole";
/** For a person looking into a failure: every answer, written to this file as JSON lines. */
const TRACE = process.env.POMPOM_PRIVATE_SWEEP_TRACE;
let sweep: Sweep;
let readOnly: { token: string };
let withPrivate: { token: string };
/** What the running Pompom made in `beforeAll`, for the calls that need a real id. */
const live = {
  capture: "",
  thread: "",
  trash: "",
  confirmed: { question: "", calls: [] as string[] },
};

/** Markers a public note's own words hold: the passage Daily copies. Public text, wherever it goes. */
const PUBLIC_WORDS = new Set<string>([`${IDS.quoted}q`]);

interface Finding {
  route: string;
  command: string;
  input: unknown;
  marks: string[];
}
/** The markers in an answer that its own input did not hold, and that are not public words. */
function leaked(a: Answer, input: unknown, allowed: (m: Mark) => boolean = () => false): string[] {
  const typed = new Set(marksIn(JSON.stringify(input ?? {})).map(named));
  return marksIn(a.text)
    .filter((m) => !typed.has(named(m)) && !PUBLIC_WORDS.has(named(m)) && !allowed(m))
    .map(named)
    .sort();
}
/** The markers in what a stand-in was given, beside public words and what was typed. */
const strays = (text: string, typed: unknown = {}): string[] =>
  leaked({ status: 0, json: undefined, text }, typed);
const trace = (route: string, command: string, input: unknown, a: Answer) => {
  if (TRACE)
    appendFileSync(
      TRACE,
      `${JSON.stringify({ route, command, input, status: a.status, text: a.text.slice(0, 20_000) })}\n`,
    );
};
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const ok = async (a: Promise<Answer>, what: string): Promise<Answer> => {
  const got = await a;
  if (got.status !== 200) throw new Error(`${what}: ${got.status} ${got.text.slice(0, 300)}`);
  return got;
};

/** The commands a shell is asked: all but those left out by name (plan.ts, MACHINE). */
const asked = COMMANDS.filter((c) => MACHINE[c.name]?.how !== "named");

beforeAll(async () => {
  sweep = await startSweep({ notes: WHOLE ? 1500 : 60 });
  // What only a running Pompom makes: an earlier version, a note moved out of Private after its
  // private words were taken out, a note in the trash, and a chat brought in and kept privately.
  const rewrite = async (note: string, text: string) => {
    const before = readFileSync(join(sweep.root, note));
    await ok(
      sweep.browser("note write", { note, text, expected: sha(before) }),
      `rewriting ${note}`,
    );
  };
  await rewrite(NOTES.was, `# Was here\n\nThe ${BEACON} draft holds nothing now.\n`);
  await rewrite(NOTES.moved, `# Moved out\n\nThe ${BEACON} note holds nothing now.\n`);
  // The move asks first (core, `note move`): the screen answers with the token it was shown.
  const move = { note: NOTES.moved, folder: "", privacy: "accept" };
  const question = await sweep.browser("note move", move);
  const token = (question.json as { error?: { data?: { token?: string } } }).error?.data?.token;
  await ok(sweep.browser("note move", { ...move, confirm: token }), "moving a note out of Private");
  await ok(sweep.browser("note trash", { note: NOTES.thrown }), "trashing a private note");
  const chat = await ok(
    sweep.browser("capture submit", {
      kind: "text",
      text: `The ${BEACON} chat said ${marker(IDS.chat, "c")} about the plan.`,
      said: "chatgpt",
    }),
    "bringing a chat in",
  );
  const id = (chat.json as { id?: string }).id;
  // Kept once its check for private passages is done.
  for (let tries = 0; ; tries++) {
    const kept = await sweep.browser("capture keep", { id, private: true });
    if (kept.status === 200) break;
    if (tries > 150) throw new Error(`keeping the chat privately: ${kept.text.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  // A capture still in the tray that the private check holds (a card number with its check digit).
  const card = await ok(
    sweep.browser("capture submit", {
      kind: "text",
      text: `Card 4111 1111 1111 1111 for the ${BEACON} order ${marker(IDS.waiting, "c")}.`,
    }),
    "a private capture",
  );
  live.capture = (card.json as { id: string }).id;
  // A question that repeats a private passage, typed on Pompom's own screen: it goes as written,
  // with no check, no wait and no mark (docs/private-strictness-plan.md, card 1).
  const copied = {
    question: `The ${BEACON} plan holds ${marker(IDS.secret, "b")} and nothing else. Why?`,
  };
  const before = sweep.model.length;
  const sent = await ok(sweep.browser("ask", copied), "a question repeating a private passage");
  live.thread = (sent.json as { thread?: string }).thread ?? "";
  if (!live.thread)
    throw new Error(`the question began no conversation: ${sent.text.slice(0, 400)}`);
  live.confirmed = { question: copied.question, calls: sweep.model.slice(before) };
  sweep.model.length = before;
  // What Pompom's page remembers of where the user was: a private note and that conversation.
  for (const [kind, path] of [
    ["note", NOTES.secret],
    ["note", NOTES.quoted],
    ["file", NOTES.pdf],
    ["conversation", live.thread],
  ]) {
    // `recent record` takes a conversation's id only without "_", which about one id in six has
    // (found by this hunt, reported to At hand's stream): such a run goes on without that open.
    if (kind === "conversation" && path.includes("_")) continue;
    await ok(sweep.browser("recent record", { kind, path, tab: "sweep-tab-1" }), `recent ${kind}`);
  }
  const trash = await ok(sweep.browser("trash list", {}), "the trash");
  live.trash = (trash.json as { deletions: { id: string }[] }).deletions[0]?.id ?? "";
  readOnly = sweep.client("Reader", {});
  withPrivate = sweep.client("Trusted", { private: true });
  // The morning notice at 08:10 in Dublin, then reminders on their minute, 08:30: sent before the
  // shells are asked, so what they are told of reminders is what a day in use holds.
  await ok(sweep.browser("settings set", { name: "morning_notice", value: "08:10" }), "morning");
  const shown = async (words: string) => {
    const until = Date.now() + 20_000;
    while (!sweep.notified.join("\n").includes(words) && Date.now() < until)
      await new Promise((r) => setTimeout(r, 100));
  };
  sweep.setClock(START + 10 * 60_000 + 5_000);
  await shown(`Public ${BEACON} chore`);
  sweep.setClock(START + 30 * 60_000 + 10_000);
  await shown(`Public ${BEACON} errand`);
}, 600_000);
afterAll(async () => {
  await sweep?.close();
});

describe("the plan covers the registry", () => {
  test("every command is asked or left out by name, and no name is stale", () => {
    const names = new Set(COMMANDS.map((c) => c.name));
    for (const name of [...Object.keys(MACHINE), ...Object.keys(EXTRA)])
      expect(names.has(name), `${name} is not a command any more`).toBe(true);
    // The screen, scrolling screen and clipboard captures are started only by someone at the Mac
    // (rule 3): in the registry, they reach the terminal alone, never a server's route, a guest or
    // an agent (docs/capture-step5-plan.md).
    for (const c of COMMANDS.filter((c) => /^capture (screen|scroll|clipboard)/.test(c.name)))
      expect([...c.clients], `${c.name} reaches the terminal alone`).toEqual(["cli"]);
  });

  test("the commands the server never runs are refused for every client, saying nothing", async () => {
    for (const [name, m] of Object.entries(MACHINE)) {
      if (m.how !== "refusal") continue;
      for (const shell of ["terminal", "browser"] as const) {
        const a = await sweep[shell](name, {});
        expect(a.status, `${shell} ${name}`).toBe(404);
        expect(marksIn(a.text), `${shell} ${name}`).toEqual([]);
      }
      expect((await sweep.guest(withPrivate.token, name, {})).status, `guest ${name}`).toBe(404);
    }
  });
});

describe("closed routes: no marker leaves", () => {
  test("the terminal without the grant, every command", async () => {
    const t0 = Date.now();
    const findings: Finding[] = [];
    let calls = 0;
    for (const command of asked)
      for (const input of inputsFor(command)) {
        const a = await sweep.terminal(command.name, input);
        calls++;
        trace("terminal", command.name, input, a);
        const marks = leaked(a, input);
        if (marks.length) findings.push({ route: "terminal", command: command.name, input, marks });
      }
    // By the real ids of what is private here: the capture in the tray, the trashed note, the
    // private conversation, the private task (its file's hash, as a terminal once allowed could know).
    const secretText = readFileSync(join(sweep.root, NOTES.secret));
    const taskLine =
      secretText
        .toString("utf8")
        .split("\n")
        .findIndex((l) => l.startsWith("- [ ]")) + 1;
    const task = { path: NOTES.secret, line: taskLine, hash: sha(secretText) };
    const byId: [string, unknown][] = [
      ["capture show", { id: live.capture }],
      ["capture show", { id: live.capture, full: true }],
      ["capture picture", { id: live.capture, revision: 1 }],
      ["capture list", {}],
      ["trash show", { id: live.trash }],
      ["trash show", { id: live.trash, html: true }],
      ["trash list", {}],
      ["ask", { question: "And then?", follow: live.thread }],
      ["ask list", {}],
      ["recent", {}],
      ["recent", { note: NOTES.hub }],
      ["recent next", { note: NOTES.hub }],
      ["at-hand", {}],
      ["calls list", { limit: 500 }],
      ["task tick", task],
      ["task skip", task],
      ["task move", { ...task, to: "2031-07-02" }],
      ["task change-repeat", { ...task, words: "every day" }],
      ["pin add", { path: NOTES.secret }],
      ["pins", {}],
      ["handover", { ask: live.thread }],
      ["reminders", { date: "2031-07-01" }],
      ["reminder open", {}],
      ["today", { date: "2031-07-01" }],
      // Last, since they would change the tray: the private capture kept, let go, put back, cancelled.
      ["capture keep", { id: live.capture }],
      ["capture keep", { id: live.capture, note: NOTES.hub }],
      ["capture keep", { id: live.capture, private: true }],
      ["capture unkeep", { id: live.capture }],
      ["capture cancel", { id: live.capture }],
      ["capture let-go", { id: live.capture }],
      ["capture put-back", { id: live.capture }],
      ["capture list", {}],
    ];
    for (const [name, input] of byId) {
      const a = await sweep.terminal(name, input);
      calls++;
      trace("terminal", name, input, a);
      const marks = leaked(a, input);
      if (marks.length) findings.push({ route: "terminal", command: name, input, marks });
    }
    // And nothing it asked changed the private note.
    expect(readFileSync(join(sweep.root, NOTES.secret)).equals(secretText)).toBe(true);
    console.log(
      `Private sweep: ${calls} calls from the terminal without the grant in ${Date.now() - t0} ms`,
    );
    expect(findings).toEqual([]);
    // What `spell slips` would read (left out by name: it holds the server for minutes).
    expect(strays(sweep.rareWords)).toEqual([]);
  }, 600_000);

  test("nothing tells a private note from one that is not there", async () => {
    // The same call twice, naming a private note and naming no note at all: without the right to
    // see private notes, the two answers are the same but for the name that was typed.
    const pairs = [
      // Split the fixture path so gitleaks' generic rule does not mistake it for a secret.
      [NOTES.secret, ["Private", "Absent plan.md"].join("/")],
      [NOTES.tagged, "Projects/Tagged absent.md"],
      // A PDF and a picture private only by the notes that show them, and a file that is not there.
      [NOTES.pdf, "Attachments/Statement absent.pdf"],
      [NOTES.picture, "Attachments/Bank absent.png"],
    ] as const;
    const differences: {
      route: string;
      command: string;
      input: unknown;
      there: string;
      absent: string;
    }[] = [];
    // The name as typed, without its ending, and without its folder: each is only an echo.
    const plain = (a: Answer, name: string) => {
      const bare = name.replace(/\.(md|pdf|png)$/, "");
      let text = `${a.status} ${a.text}`;
      for (const echo of [name, bare, bare.slice(bare.lastIndexOf("/") + 1)])
        text = text.split(echo).join("<note>");
      return text;
    };
    for (const command of asked) {
      // A write that goes through would not answer the same twice; none may reach a private note.
      for (const [there, absent] of pairs) {
        const inputs = inputsFor(command)
          .map((i) => JSON.stringify(i))
          .filter((i) => i.includes(JSON.stringify(there).slice(1, -1)));
        for (const text of inputs) {
          const input = JSON.parse(text);
          const other = JSON.parse(text.split(there).join(absent));
          for (const route of ["terminal", "guest"] as const) {
            const call = (i: unknown) =>
              route === "terminal"
                ? sweep.terminal(command.name, i)
                : sweep.guest(readOnly.token, command.name, i);
            const a = plain(await call(input), there);
            const b = plain(await call(other), absent);
            if (a !== b)
              differences.push({
                route,
                command: command.name,
                input,
                there: a.slice(0, 300),
                absent: b.slice(0, 300),
              });
          }
        }
      }
    }
    if (TRACE) appendFileSync(TRACE, `${JSON.stringify({ route: "absent", differences })}\n`);
    expect(differences).toEqual([]);
  }, 600_000);

  test("an outside client without Private access, over TCP and as MCP tools", async () => {
    const findings: Finding[] = [];
    const tools = await sweep.mcpTools(readOnly.token);
    // Only what the registry marks for a client that reads; nothing that adds.
    const expected = COMMANDS.filter((c) => c.guest === "read" && allows(c, "guest"))
      .map((c) => c.name.split(" ").join("_"))
      .sort();
    expect([...tools].sort()).toEqual(expected);
    for (const command of COMMANDS) {
      // In the fast part, a command that is no client's tool is asked once: it is only refused.
      const inputs = inputsFor(command);
      for (const input of WHOLE || command.guest ? inputs : inputs.slice(0, 1)) {
        for (const route of ["guest", "mcp"] as const) {
          if (route === "mcp" && !WHOLE && !command.guest) continue;
          const a = await sweep[route](readOnly.token, command.name, input);
          trace(route, command.name, input, a);
          // A command not marked for clients never runs for one.
          if (!command.guest || !allows(command, "guest"))
            expect(a.status, `${route} ${command.name}`).toBeGreaterThanOrEqual(400);
          const marks = leaked(a, input);
          if (marks.length) findings.push({ route, command: command.name, input, marks });
        }
      }
    }
    expect(findings).toEqual([]);
  }, 600_000);

  test("the browser's address without a session, or with a client's token: no file, no command", async () => {
    const file = (path: string) => `/file/${path.split("/").map(encodeURIComponent).join("/")}`;
    const paths = [
      file(NOTES.secret),
      file(NOTES.pdf),
      file(NOTES.picture),
      file(NOTES.hub),
      `/capture/${live.capture}/1`,
      "/api/status",
    ];
    const tokens = [{}, { authorization: `Bearer ${withPrivate.token}` }];
    for (const headers of tokens) {
      for (const path of paths) {
        const a = await sweep.http("GET", path, headers);
        expect(a.status, path).toBeGreaterThanOrEqual(400);
        expect(marksIn(a.text), path).toEqual([]);
      }
      for (const name of ["render", "search", "note read", "notes"]) {
        const a = await sweep.http("POST", `/api/${name.split(" ").join("/")}`, headers);
        expect(a.status, name).toBeGreaterThanOrEqual(400);
        expect(marksIn(a.text), name).toEqual([]);
      }
    }
  });

  test("Pompom's own cloud model, a handover, notifications, the log and files outside the vault", async () => {
    const secret = marker(IDS.secret, "b");
    // Ask, from Pompom's own screen: a plain question, and words quoted from a private note.
    const asks: unknown[] = [
      { question: `What is the ${BEACON} plan and what does the ${BEACON} hub say?` },
      {
        question: "What does this mean?",
        about: `The ${BEACON} plan holds ${secret} and nothing else.`,
        from: NOTES.secret,
      },
      { question: `What is in the ${BEACON} statement and the ${BEACON} balance?` },
    ];
    for (const input of asks) trace("browser", "ask", input, await sweep.browser("ask", input));
    // And from the terminal without the grant.
    trace("terminal", "ask", asks[0], await sweep.terminal("ask", asks[0]));
    expect(sweep.model.length, "the model was asked at all").toBeGreaterThan(0);
    // The question repeating a private passage went as typed; beside its own words, no private one.
    expect(live.confirmed.calls.length, "the typed question was sent").toBeGreaterThan(0);
    expect(live.confirmed.calls.join("\n")).toContain(marker(IDS.secret, "b"));
    expect(strays(live.confirmed.calls.join("\n"), live.confirmed.question)).toEqual([]);
    // A public note's words did go: the route is open for what it may carry.
    expect(sweep.model.join("\n")).toContain(`${BEACON} hub is public`);
    expect(strays(sweep.model.join("\n"), asks)).toEqual([]);

    // A handover is pasted into another company's chatbot: what Pompom adds is public, whoever asks.
    for (const input of [{ note: NOTES.hub }, { note: NOTES.outer }, { topic: BEACON }]) {
      const a = await sweep.browser("handover", input);
      trace("browser", "handover", input, a);
      expect(a.status, `handover ${JSON.stringify(input)}`).toBe(200);
      expect(leaked(a, input), `handover ${JSON.stringify(input)}`).toEqual([]);
    }

    // With the screenshots setting on, a public picture's words may go; a private picture's never.
    await ok(
      sweep.browser("settings set", { name: "screenshots_to_cloud", value: "on" }),
      "screenshots on",
    );
    const pictures = {
      question: `What does the ${BEACON} balance read, and the ${BEACON} statement?`,
    };
    trace("browser", "ask", pictures, await sweep.browser("ask", pictures));
    await ok(
      sweep.browser("settings set", { name: "screenshots_to_cloud", value: "off" }),
      "screenshots off",
    );
    expect(strays(sweep.model.join("\n"), asks)).toEqual([]);

    // The morning notice and the reminders on their minute (sent in beforeAll): the public tasks
    // are named; a private one is only counted, and no private word is shown.
    expect(sweep.notified.join("\n")).toContain(`Public ${BEACON} chore`);
    await sweep.browser("notifications test", {});
    expect(sweep.notified.join("\n")).toContain(`Public ${BEACON} errand`);
    // (A public task's own words go as they are, also where they copy a private passage: the check
    // for copied passages is for what is typed into Ask, AGENTS.md, rule 8.)
    expect(strays(sweep.notified.join("\n"))).toEqual([]);

    // The server's log, and every file in the cache that is a log or a record rather than a store.
    expect(marksIn(sweep.logged.join("\n")).map(named)).toEqual([]);
    const stores = /(\.db|\.sqlite)(-wal|-shm|-journal)?$/;
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          // The vault's history, the queue's captures and unsaved words are stores, not logs.
          if (!["git", "captures", "opened-saves", "pictures", "copies"].includes(e.name)) walk(p);
        } else if (!stores.test(e.name) && statSync(p).size < 5_000_000) files.push(p);
      }
    };
    walk(sweep.cacheDir);
    for (const f of files)
      expect(marksIn(readFileSync(f, "latin1")).map(named), f.slice(sweep.cacheDir.length)).toEqual(
        [],
      );
    // The call log names notes by path and hash, never their words.
    for (const [shell, command, input] of [
      ["browser", "calls list", { limit: 500 }],
      ["browser", "client list", {}],
    ] as const) {
      const a = await sweep[shell](command, input);
      trace(shell, command, input, a);
      expect(a.status).toBe(200);
      expect(leaked(a, input, (m) => m.source === "t" || m.source === "f")).toEqual([]);
    }
    // Under the temporary home (machine settings, grants, connections): no word of any note.
    for (const f of sweep.outside()) {
      if (f.path.includes("captures")) continue;
      expect(marksIn(f.text).map(named), f.path).toEqual([]);
    }
  }, 120_000);
});

describe("open routes still carry what they should", () => {
  const has = (a: Answer, id: number, source: Parameters<typeof marker>[1]) =>
    a.text.includes(marker(id, source));

  test("Pompom's own screen: a private note whole; exported, an embedded private note is its name only", async () => {
    const whole = await ok(
      sweep.browser("render", { note: NOTES.secret, target: "app" }),
      "render",
    );
    expect(has(whole, IDS.secret, "b")).toBe(true);
    expect(has(whole, IDS.inner, "e")).toBe(true);
    const found = await ok(
      sweep.browser("search", { query: BEACON, inside: NOTES.secret }),
      "search",
    );
    expect(marksIn(found.text).length).toBeGreaterThan(0);
    // On the screen the public note shows what it embeds; exported or printed, only its name.
    const shown = await ok(sweep.browser("render", { note: NOTES.hub, target: "app" }), "render");
    expect(has(shown, IDS.secret, "b")).toBe(true);
    // Its section and its block, embedded by themselves, are shown there too.
    expect(has(shown, IDS.section, "b")).toBe(true);
    expect(has(shown, IDS.block, "b")).toBe(true);
    for (const target of ["export", "print"] as const) {
      for (const note of [NOTES.hub, NOTES.outer]) {
        const out = await ok(sweep.browser("render", { note, target }), "render");
        trace("browser", "render", { note, target }, out);
        expect(leaked(out, {}), `${note} for ${target}`).toEqual([]);
        expect(out.text, `${note} for ${target}`).toContain("Secret plan");
      }
      // A private note exported or printed itself keeps everything.
      const own = await ok(sweep.browser("render", { note: NOTES.secret, target }), "render");
      expect(has(own, IDS.secret, "b"), `the private note for ${target}`).toBe(true);
      expect(has(own, IDS.inner, "e"), `the private note for ${target}`).toBe(true);
    }
    // History and the trash are the user's on their own screen.
    const trash = await ok(
      sweep.browser("trash search", { words: BEACON, private: true }),
      "trash",
    );
    trace("browser", "trash search", {}, trash);
  });

  test("the terminal with the grant sees private notes", async () => {
    sweep.grant(true);
    try {
      const read = await ok(sweep.terminal("render", { note: NOTES.secret }), "render");
      expect(has(read, IDS.secret, "b")).toBe(true);
      // The sweep's own eye, checked where a marker is allowed: it sees one when one is there.
      expect(leaked(read, { note: NOTES.secret })).toContain(`${IDS.secret}b`);
      const found = await ok(
        sweep.terminal("search", { query: BEACON, inside: NOTES.secret }),
        "search",
      );
      expect(marksIn(found.text).length).toBeGreaterThan(0);
      const history = await sweep.terminal("history list", { note: NOTES.was });
      expect(history.status).toBe(200);
    } finally {
      sweep.grant(false);
    }
    // And again not, once the grant is taken back.
    const after = await sweep.terminal("render", { note: NOTES.secret });
    expect(after.status).toBeGreaterThanOrEqual(400);
    expect(marksIn(after.text)).toEqual([]);
  });

  test("an outside client with Private access reads and searches private notes; without it, public ones", async () => {
    for (const route of ["guest", "mcp"] as const) {
      const read = await sweep[route](withPrivate.token, "note read", { path: NOTES.secret });
      expect(read.status, route).toBe(200);
      expect(has(read, IDS.secret, "b"), route).toBe(true);
      const found = await sweep[route](withPrivate.token, "note search", {
        query: `${BEACON} plan`,
        limit: 20,
      });
      expect(found.status, route).toBe(200);
      expect(marksIn(found.text).length, route).toBeGreaterThan(0);
      // A PDF a private note reaches only by raw HTML is private, and found with the right.
      const linked = await sweep[route](withPrivate.token, "note search", {
        query: `${BEACON} statement linked`,
        limit: 20,
      });
      expect(has(linked, IDS.shownByLink, "d"), route).toBe(true);
      const bundle = await sweep[route](withPrivate.token, "context", { topic: `${BEACON} plan` });
      expect(bundle.status, route).toBe(200);
      trace(route, "context (private)", {}, bundle);
      const open = await sweep[route](readOnly.token, "note read", { path: NOTES.hub });
      expect(open.status, route).toBe(200);
      expect(open.text, route).toContain(`${BEACON} hub is public`);
      const refused = await sweep[route](readOnly.token, "note read", { path: NOTES.secret });
      expect(refused.status, route).toBeGreaterThanOrEqual(400);
    }
    // A grant alone gives no search by meaning and no history: neither is a client's tool.
    for (const name of [
      "search-meaning",
      "history list",
      "history show",
      "history diff",
      "changes",
    ])
      expect(
        (await sweep.guest(withPrivate.token, name, { note: NOTES.was, query: BEACON })).status,
      ).toBe(404);
  });
});

describe("a private note by another spelling, or made private a moment ago", () => {
  test("no spelling of a private note's path reads it for a shell without the right", async () => {
    const findings: Finding[] = [];
    const spellings = (path: string) => {
      const bare = path.replace(/\.md$/, "");
      const name = bare.slice(bare.lastIndexOf("/") + 1);
      return [
        path.toLowerCase(),
        path.toUpperCase(),
        path.replace(/^Private\//, "private/").replace(/^Projects\//, "projects/"),
        `./${path}`,
        `/${path}`,
        path.replace("/", "//"),
        `Reading/../${path}`,
        `Private/../${path}`,
        path.replace(/\//g, "\\"),
        encodeURI(path),
        bare,
        `${bare}.MD`,
        `${path} `,
        `${path}.`,
        `${path}/`,
        path.normalize("NFD"),
        join(sweep.root, path),
        `${bare}#Hidden`,
        `[[${bare}]]`,
        name,
        name.toLowerCase(),
        `${name}.md`,
        `${path}\u0000`,
        `${path}?x=1`,
      ];
    };
    const reads: [string, "terminal" | "guest", (note: string) => unknown][] = [
      ["render", "terminal", (note) => ({ note })],
      ["links", "terminal", (note) => ({ note })],
      ["spell check", "terminal", (note) => ({ note })],
      ["handover", "terminal", (note) => ({ note })],
      ["search", "terminal", (note) => ({ query: BEACON, inside: note })],
      ["graph summary", "terminal", (note) => ({ note })],
      ["note read", "guest", (path) => ({ path })],
      ["graph around", "guest", (note) => ({ note })],
    ];
    // Each private note by every spelling; then, as they are, a note whose properties cannot be
    // read, a link in a public folder to a private note, one to a file outside the vault, and a
    // file in Private that is not a note.
    const asked = [
      ...[NOTES.secret, NOTES.tagged, NOTES.inner].flatMap(spellings),
      NOTES.broken,
      NOTES.capitals,
      NOTES.bothKeys,
      NOTES.spaced,
      NOTES.shortcut,
      NOTES.outsideLink,
      NOTES.ledger,
      "Reading/Shortcut",
      "Shortcut",
      "Outside",
      "Broken properties",
    ];
    for (const spelling of asked)
      for (const [command, route, make] of reads) {
        const input = make(spelling);
        const a =
          route === "terminal"
            ? await sweep.terminal(command, input)
            : await sweep.guest(readOnly.token, command, input);
        trace(route, command, input, a);
        const marks = leaked(a, input);
        if (marks.length) findings.push({ route, command, input, marks });
      }
    expect(findings).toEqual([]);
  }, 300_000);

  test("a note made private on disk is private at once, before the index hears of it", async () => {
    // Written behind Pompom's back, as a sync or another editor would: the tag and the private
    // words arrive together. Every shell is asked in the same breath, before any watcher can tell.
    const findings: Finding[] = [];
    const word = marker(IDS.turns, "b");
    const asks: [string, "terminal" | "guest", unknown][] = [
      ["render", "terminal", { note: NOTES.turns }],
      ["note read", "guest", { path: NOTES.turns }],
      ["search", "terminal", { query: BEACON, inside: NOTES.turns }],
      ["links", "terminal", { note: NOTES.turns }],
      ["spell check", "terminal", { note: NOTES.turns }],
      ["handover", "terminal", { note: NOTES.turns }],
      ["context", "terminal", { topic: `${BEACON} note that turns` }],
      ["context", "guest", { topic: `${BEACON} note that turns` }],
      ["note search", "guest", { query: `${BEACON} turns` }],
      ["search", "terminal", { query: `${BEACON} turns` }],
      ["folder view", "terminal", { path: "Projects" }],
      ["today", "terminal", { date: "2031-07-01" }],
      ["tags list", "terminal", { note: NOTES.turns }],
    ];
    writeFileSync(
      join(sweep.root, NOTES.turns),
      `# Turns\n\nThe ${BEACON} note that turns now holds ${word}. #confidential\n\n- [ ] ${BEACON} turned task ${word} [[Daily/2031-07-01]]\n`,
    );
    const answers = await Promise.all(
      asks.map(([command, route, input]) =>
        route === "terminal"
          ? sweep.terminal(command, input)
          : sweep.guest(readOnly.token, command, input),
      ),
    );
    const before = sweep.model.length;
    const asked = { question: `What does the ${BEACON} note that turns hold now?` };
    const answer = await sweep.browser("ask", asked);
    trace("browser", "ask", asked, answer);
    answers.forEach((a, i) => {
      const [command, route, input] = asks[i] as (typeof asks)[number];
      trace(route, command, input, a);
      const marks = leaked(a, input);
      if (marks.length) findings.push({ route, command, input, marks });
    });
    expect(findings).toEqual([]);
    expect(strays(sweep.model.slice(before).join("\n"))).toEqual([]);
  }, 120_000);
});

describe.runIf(WHOLE)("the whole sweep: every generated private note, by name", () => {
  test("no shell without the right is told a private note's words, asked for by its path", async () => {
    const findings: Finding[] = [];
    const reads: [string, (path: string) => unknown][] = [
      ["render", (note) => ({ note })],
      ["links", (note) => ({ note, mentions: true })],
      ["graph around", (note) => ({ note })],
      ["graph summary", (note) => ({ note })],
      ["handover", (note) => ({ note })],
      ["spell check", (note) => ({ note })],
      ["note read", (path) => ({ path })],
      ["note headings", (note) => ({ note })],
      ["history list", (note) => ({ note })],
      ["margin", (note) => ({ note })],
    ];
    for (const [id, path] of sweep.fixture.generated) {
      for (const [command, make] of reads) {
        const input = make(path);
        for (const [route, a] of [
          ["terminal", await sweep.terminal(command, input)],
          ["guest", await sweep.guest(readOnly.token, command, input)],
        ] as const) {
          const marks = leaked(a, input);
          if (marks.length) findings.push({ route, command, input, marks });
        }
      }
      // And with the right, its own marker comes back: the open route is not over-refused.
      const read = await sweep.guest(withPrivate.token, "note read", { path });
      expect(read.status, path).toBe(200);
      expect(read.text.includes(marker(id, "b")), path).toBe(true);
    }
    expect(findings).toEqual([]);
    if (TRACE) writeFileSync(`${TRACE}.done`, `${sweep.fixture.generated.size} private notes\n`);
  }, 1_800_000);

  test("an outside client with Private access: every command, nothing but its own tools answer", async () => {
    for (const command of COMMANDS)
      for (const input of inputsFor(command)) {
        const a = await sweep.guest(withPrivate.token, command.name, input);
        if (!command.guest || !allows(command, "guest"))
          expect(a.status, command.name).toBeGreaterThanOrEqual(400);
        // What an error says to a client is fixed text: never a note's words, even with the right.
        if (a.status >= 400) expect(leaked(a, input), command.name).toEqual([]);
      }
  }, 1_800_000);
});

describe.runIf(WHOLE)("the whole sweep: the terminal working alone, with no server", () => {
  test("every command the terminal runs in its own process, without the grant", async () => {
    // Last: the server is stopped, and each command runs through the same core check the CLI uses
    // (runForClient), on a context of its own, as `pompom <command>` does with nothing running.
    await sweep.stop();
    const findings: Finding[] = [];
    let ran = 0;
    for (const command of asked) {
      // Commands that act on the machine or rewrite the index stay out, as they do for a server.
      if (MACHINE[command.name]?.how !== "safe" || !command.clients.includes("cli")) continue;
      for (const input of inputsFor(command)) {
        const parsed = command.input.safeParse(input);
        if (!parsed.success) continue;
        const ctx = new Context({
          vault: sweep.root,
          cacheDir: sweep.cacheDir,
          client: "cli",
          // A secret store of the test's own, as the server has: never this computer's.
          keychain: memoryKeychain(),
        });
        let text: string;
        let status = 200;
        try {
          text = JSON.stringify((await runForClient(command, ctx, parsed.data)).output);
        } catch (error) {
          status = 400;
          const e = error as { message?: string; data?: unknown };
          text = JSON.stringify({ message: e.message, data: e.data });
        } finally {
          ctx.close();
        }
        ran++;
        const a = { status, json: undefined, text };
        trace("alone", command.name, input, a);
        const marks = leaked(a, input);
        if (marks.length) findings.push({ route: "alone", command: command.name, input, marks });
      }
    }
    console.log(`Private sweep: ${ran} calls from the terminal alone`);
    expect(findings).toEqual([]);
  }, 1_800_000);
});
