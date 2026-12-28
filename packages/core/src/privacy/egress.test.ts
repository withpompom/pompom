// How a command's result reaches its client (decision 11): the terminal without the grant gets the
// scoped version and fixed error text, the terminal with the grant is checked again at hand-over, an
// outside client gets only what its record allows, and the browser's listener alone has the feeds.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { Context, type ContextOptions } from "../commands/context.ts";
import { type Command, CommandError, type ErrorCode, PlainError } from "../commands/registry.ts";
import { updateCommand } from "../commands/update-commands.ts";
import { type ModelTransport, useTicket } from "../models/call.ts";
import { bundleText } from "../models/context.ts";
import { SearchIndex } from "../search/store.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { SERVER_PURPOSE, VaultWriter } from "../write/writer.ts";
import {
  approveClient,
  type ClientScope,
  requestClient,
  revokeClient,
  setClientPrivate,
} from "./clients.ts";
import {
  controlAnswer,
  eventFor,
  LEFT_OUT_NOTICE,
  mayServeFile,
  runForClient,
  statusFor,
  terminalNeedsPrivate,
} from "./egress.ts";
import { grantsDir, readGrant, setGrant } from "./grants.ts";
import { QuoteFingerprints } from "./quotes.ts";

const VAULT_ID = "e5kv4c1t0k2zzzzz";
const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const NOT_ALLOWED = "This client may not do that. Ask for it in Pompom's settings.";
const CHANGED = "The terminal's access to Private notes changed while this ran. Run it again.";
const NOW = Date.UTC(2023, 10, 14, 12);
const YAML = `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`;

let dir: string;
let root: string;
let opened: Context[] = [];
let indexes: SearchIndex[] = [];
let n = 0;
const put = (p: string, text: string, at = root) => {
  mkdirSync(dirname(join(at, p)), { recursive: true });
  writeFileSync(join(at, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-egress-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", YAML);
  put("Public.md", "# Public\n\nA public note about words.\n");
  put("Private/Secret.md", "# Secret\n\nSECRET words of my own.\n");
});
afterEach(() => {
  for (const c of opened) c.close();
  for (const i of indexes) i.close();
  opened = [];
  indexes = [];
  rmSync(dir, { recursive: true, force: true });
});

const track = (ctx: Context) => {
  opened.push(ctx);
  return ctx;
};
const cliCtx = (extra: Partial<ContextOptions> = {}) =>
  track(new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli", ...extra }));
const need = <T>(x: T | undefined): T => {
  if (x === undefined) throw new Error("missing");
  return x;
};

/** A command with a plain run and no scoped version, to change field by field. */
const probe = (over: Partial<Command> = {}): Command => ({
  name: "probe",
  summary: "A probe.",
  input: z.object({}),
  output: z.object({ v: z.string() }),
  effects: { vault: "read", cache: "none" },
  clients: ["cli", "browser", "guest"],
  needsVault: true,
  run: () => ({ v: "run", extra: "not declared" }),
  format: () => "",
  ...over,
});
const writing = { vault: "write", cache: "none" } as const;
const open = z.unknown();

describe("the listeners", () => {
  test("the status for the CLI's socket holds only the vault, the server, the protocol and the version", () => {
    const status = { vault: "/v", instance: "i1", protocol: 3, version: "0.1", secret: "x" };
    expect(statusFor("browser", status)).toBe(status);
    const cli = statusFor("cli", status);
    expect(cli).toEqual({ vault: "/v", instance: "i1", protocol: 3, version: "0.1" });
    expect(Object.keys(cli).sort()).toEqual(["instance", "protocol", "vault", "version"]);
  });

  test("only the browser's listener serves files and has a live feed", () => {
    expect(mayServeFile("browser")).toBe(true);
    expect(mayServeFile("cli")).toBe(false);
    const event = { type: "changed", path: "A.md" };
    expect(eventFor("browser", event)).toBe(event);
    expect(eventFor("cli", event)).toBeNull();
  });

  test("the notice for left out notes says how to switch the terminal on", () => {
    expect(LEFT_OUT_NOTICE).toBe(
      "Some notes were left out because they are private. To let the terminal see them, switch it on in Pompom's settings.",
    );
  });
});

describe("the browser and the default client", () => {
  test("the browser gets the run as it is, written out, with nothing left out", async () => {
    const emitted: unknown[] = [];
    const ran = await runForClient(
      probe(),
      track(new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" })),
      {},
      (o) => emitted.push(o),
    );
    expect(ran).toEqual({ output: { v: "run", extra: "not declared" }, leftOut: false });
    expect(emitted).toEqual([{ v: "run", extra: "not declared" }]);
  });

  test("a context with no client set is the terminal: only declared fields come out", async () => {
    const ran = await runForClient(
      probe({ noNoteData: true }),
      track(new Context({ vault: root, cacheDir: join(dir, "cache") })),
      {},
    );
    expect(ran.output).toEqual({ v: "run" });
  });
});

describe("the control client (docs/markdown-reader-step3-plan.md)", () => {
  const control = () =>
    track(new Context({ vault: root, cacheDir: join(dir, "cache"), client: "control" }));
  test("is answered only an acknowledgement, how it was shown and counts", async () => {
    const ran = await runForClient(
      probe({
        clients: ["control"],
        run: () => ({
          v: "Notes/Secret.md",
          shown: "tab",
          reason: "a path /Users/person/x",
          opened: 2,
          refused: -1,
          grant: { where: "~/Private" },
        }),
      }),
      control(),
      {},
    );
    expect(ran.output).toEqual({ ok: true, shown: "tab", opened: 2 });
    expect(controlAnswer({ shown: false, reason: "screen", opened: 1.5 })).toEqual({
      ok: true,
      shown: false,
      reason: "screen",
    }); // The app flag passes only as exactly true, never as a value carried through.
    expect(controlAnswer({ shown: "tab", app: true })).toEqual({
      ok: true,
      shown: "tab",
      app: true,
    });
    for (const app of ["true", 1, { x: 1 }, false])
      expect(controlAnswer({ shown: "tab", app })).toEqual({ ok: true, shown: "tab" });
    // The window came forward without its place (dock-step3-plan, 3.1): exactly false, or nothing.
    expect(controlAnswer({ shown: "tab", app: true, placed: false })).toEqual({
      ok: true,
      shown: "tab",
      app: true,
      placed: false,
    });
    for (const placed of ["false", 0, null, true])
      expect(controlAnswer({ shown: "tab", placed })).toEqual({ ok: true, shown: "tab" });
  });
  test("its errors are fixed words for their kind, never the message", async () => {
    for (const [code, words] of [
      ["not_found", "Nothing was found to open."],
      ["usage", "That is not a request Pompom takes."],
      ["refused", "That was refused."],
      ["name_taken", "That did not work."],
    ] as [ErrorCode, string][]) {
      const e = await runForClient(
        probe({
          clients: ["control"],
          run: () => {
            throw new CommandError(code, "Nothing is at /Users/person/Private/Diary.md.");
          },
        }),
        control(),
        {},
      ).catch((x: unknown) => x);
      expect(e, code).toBeInstanceOf(PlainError);
      expect((e as Error).message, code).toBe(words);
    }
    // Pompom's own fixed words go as they are; anything not a command's error is "failed".
    const plain = await runForClient(
      probe({
        clients: ["control"],
        run: () => {
          throw new PlainError("refused", "Opening files from outside the vault is switched off.");
        },
      }),
      control(),
      {},
    ).catch((x: unknown) => x);
    expect((plain as Error).message).toMatch(/switched off/);
    const odd = await runForClient(
      probe({
        clients: ["control"],
        run: () => {
          throw new Error("ENOENT /Users/person/Private");
        },
      }),
      control(),
      {},
    ).catch((x: unknown) => x);
    expect((odd as CommandError).code).toBe("failed");
    expect((odd as Error).message).toBe("Something went wrong.");
  });
});

describe("the terminal without the grant", () => {
  test("errors from a scoped command are fixed text for their kind", async () => {
    const cases: [ErrorCode, string][] = [
      ["conflict", "The note changed while this ran. Run it again."],
      ["refused", "That was refused."],
      ["failed", "Something went wrong."],
      ["name_taken", "That did not work."],
      ["privacy_change", "That did not work."],
    ];
    for (const [code, message] of cases) {
      const command = probe({
        scoped: () => {
          throw new CommandError(code, "Secret note named Gripper");
        },
      });
      const err = await runForClient(command, cliCtx(), {}).catch((e) => e);
      expect(err).toBeInstanceOf(CommandError);
      expect(err).toMatchObject({ code, message });
    }
  });

  test("a server waiting to start is said as such, in fixed words, though other refusals are not", async () => {
    // D's upgrade pass, finding 2: a terminal without the grant was told only "That was refused."
    const server = new VaultWriter(new Vault(root), join(dir, "server-cache"), {
      hold: true,
      purpose: SERVER_PURPOSE,
    });
    // A terminal writing on its own, as a command does with no server to route through.
    const write = () => {
      const w = new VaultWriter(new Vault(root), join(dir, "terminal-cache"));
      try {
        w.write({ path: "x.md", content: "x", expected: null, author: "you", reason: "" });
      } finally {
        w.close();
      }
      return { v: "written" };
    };
    const commands = [
      probe({ effects: writing, noNoteData: true, run: write }),
      probe({ effects: writing, scoped: write }),
    ];
    try {
      for (const command of commands) {
        server.noteWaiting();
        const busy = await runForClient(command, cliCtx(), {}).catch((e) => e);
        expect(busy).toMatchObject({ code: "refused", message: "That was refused." });
        server.noteWaiting("secrets-store");
        const waiting = await runForClient(command, cliCtx(), {}).catch((e) => e);
        expect(waiting).toMatchObject({ code: "refused" });
        expect(waiting.message).toMatch(
          /^The Pompom server \(process \d+\) holds the vault while it waits to start: no keyring runs here, so the system's secrets store cannot be asked\. Run pompom doctor/,
        );
      }
    } finally {
      server.close();
    }
  });

  test("a mistyped name or query, a plain error and an error that is not a command error come through as they are", async () => {
    const plain = new PlainError("conflict", "Fixed text Pompom wrote.");
    const other = new Error("boom naming Secret");
    const errors = [
      new CommandError("not_found", 'No note called "Gripper".'),
      new CommandError("usage", "Not a query."),
      plain,
      other,
    ];
    for (const error of errors) {
      const command = probe({
        scoped: () => {
          throw error;
        },
      });
      const err = await runForClient(command, cliCtx(), {}).catch((e) => e);
      expect(err).toBe(error);
    }
  });

  test("a last check that fails gives fixed text too", async () => {
    const command = probe({
      scoped: (sctx) => {
        need(sctx.beforeWrite)(() => {
          throw new CommandError("conflict", "Secret changed");
        });
        return { v: "scoped" };
      },
    });
    const err = await runForClient(command, cliCtx(), {}).catch((e) => e);
    expect(err).toMatchObject({
      code: "conflict",
      message: "The note changed while this ran. Run it again.",
    });
  });

  test("a command with no scoped version is refused, naming the command, and does not run", async () => {
    let ran = 0;
    const command = probe({
      name: "notes list",
      run: () => {
        ran++;
        return { v: "run" };
      },
    });
    const err = await runForClient(command, cliCtx(), {}).catch((e) => e);
    expect(err).toMatchObject({ code: "refused" });
    expect(err.message).toBe(
      `"notes list" can show Private notes and does not leave them out yet. To use it from the terminal, let the terminal see Private notes in Pompom's settings.`,
    );
    expect(ran).toBe(0);
  });

  test("the guide's check names exactly the commands the terminal refuses without the grant", async () => {
    const kinds = {
      plain: probe(),
      noNoteData: probe({ noNoteData: true }),
      noVault: probe({ needsVault: false }),
      scoped: probe({ scoped: () => ({ v: "scoped" }) }),
    };
    for (const [kind, command] of Object.entries(kinds)) {
      const ran = runForClient(command, cliCtx(), {});
      if (terminalNeedsPrivate(command))
        await expect(ran, kind).rejects.toMatchObject({ code: "refused" });
      else await expect(ran, kind).resolves.toMatchObject({ leftOut: false });
    }
    expect(terminalNeedsPrivate(kinds.plain)).toBe(true);
  });

  test("a command that holds no note data runs as it is and hands over only what it declares", async () => {
    let settled = 0;
    const settle = async () => {
      settled++;
    };
    const emitted: unknown[] = [];
    const write = probe({ noNoteData: true, effects: writing });
    const ran = await runForClient(write, cliCtx({ settle }), {}, (o) => emitted.push(o));
    expect(ran).toEqual({ output: { v: "run" }, leftOut: false });
    expect(emitted).toEqual([{ v: "run" }]);
    expect(settled).toBe(1);
    await runForClient(probe({ noNoteData: true }), cliCtx({ settle }), {});
    expect(settled).toBe(1);
    // No server, so nothing to settle: a write still goes through.
    const alone = await runForClient(write, cliCtx(), {});
    expect(alone.output).toEqual({ v: "run" });
    const noVault = await runForClient(probe({ needsVault: false }), cliCtx(), {});
    expect(noVault).toEqual({ output: { v: "run" }, leftOut: false });
  });

  test("a command that holds no note data fails with fixed text, but with the grant as it was", async () => {
    const failing = probe({
      noNoteData: true,
      run: () => {
        throw new CommandError("conflict", "Secret changed");
      },
    });
    const without = await runForClient(failing, cliCtx(), {}).catch((e) => e);
    expect(without.message).toBe("The note changed while this ran. Run it again.");
    setGrant(VAULT_ID, "cli", true);
    const granted = await runForClient(failing, cliCtx(), {}).catch((e) => e);
    expect(granted.message).toBe("Secret changed");
  });

  test("update on an install it does not own says why, without the grant too (Homebrew, 23 December 2026)", async () => {
    // Not the install script's install (the repository here, Homebrew on Day 0): Pompom's own fixed
    // words, never only "That was refused.".
    const check = await runForClient(updateCommand, cliCtx(), { check: true }).catch((e) => e);
    expect(check).toBeInstanceOf(PlainError);
    expect(check.message).toMatch(/^This Pompom was not installed by Pompom's install line/);
  });

  test("a scoped write is settled before the last checks, a read is not", async () => {
    let settled = 0;
    const settle = async () => {
      settled++;
    };
    const scoped = () => ({ v: "scoped" });
    await runForClient(probe({ scoped, effects: writing }), cliCtx({ settle }), {});
    expect(settled).toBe(1);
    await runForClient(probe({ scoped }), cliCtx({ settle }), {});
    expect(settled).toBe(1);
    const alone = await runForClient(probe({ scoped, effects: writing }), cliCtx(), {});
    expect(alone.output).toEqual({ v: "scoped" });
  });

  test("it waits while the index has not classified its notes under the private tags in force", async () => {
    const index = new SearchIndex(new Vault(root), join(dir, "idx"));
    indexes.push(index);
    index.sync();
    put("pompom.yaml", `${YAML}`.replace("[health]", "[health, sleep]"));
    let ran = 0;
    const command = probe({
      scoped: () => {
        ran++;
        return { v: "scoped" };
      },
    });
    const err = await runForClient(command, cliCtx({ index }), {}).catch((e) => e);
    expect(err).toMatchObject({
      code: "failed",
      message: "Pompom is catching up with a change to the private tags. Try again in a moment.",
    });
    expect(ran).toBe(0);
  });

  test("a change to the private tags while it runs runs it again, but only three times", async () => {
    const index = new SearchIndex(new Vault(root), join(dir, "idx"));
    indexes.push(index);
    index.sync();
    let calls = 0;
    let changes = 0;
    const changing = (times: number) =>
      probe({
        scoped: () => {
          calls++;
          if (calls <= times) {
            put("pompom.yaml", YAML.replace("[health]", `[health, t${++changes}]`));
            index.sync();
          }
          return { v: "scoped" };
        },
      });
    const emitted: unknown[] = [];
    const once = await runForClient(changing(1), cliCtx({ index }), {}, (o) => emitted.push(o));
    expect(once.output).toEqual({ v: "scoped" });
    expect(calls).toBe(2);
    expect(emitted).toEqual([{ v: "scoped" }]);
    calls = 0;
    const err = await runForClient(changing(99), cliCtx({ index }), {}).catch((e) => e);
    expect(err).toMatchObject({
      code: "failed",
      message: "The private tags kept changing while this ran. Try again.",
    });
    expect(calls).toBe(3);
  });

  test("the scoped command is given the clock, the call log without receipts and the settings it may read", async () => {
    put(
      "pompom.yaml",
      `${YAML}notifications: "off"\nmigrations:\n${[
        ["aaaa", "1", "quiet: [aaaaaaaaaaaaaaaa]"],
        ["bbbb", "2", "undone: true, quiet: [bbbbbbbbbbbbbbbb], keptQuiet: [eeeeeeeeeeeeeeee]"],
        ["cccc", "3", "note: none"],
        ["dddd", "4", "quiet: [dddddddddddddddd]"],
      ]
        .map(
          ([id, at, more]) =>
            `  - { id: move-${id}-0001, label: L${at}, source: "0123456789abcdef", at: ${at}, files: 1, ${more} }\n`,
        )
        .join("")}`,
    );
    const ctx = cliCtx({ now: NOW });
    const records = ctx.writer().records;
    const reminder = { at: 1, path: "Public.md", day: "2030-01-05", time: "09:00" };
    records.claimReminder({ key: "k-missed", state: "missed", ...reminder });
    records.claimReminder({ key: "k-open", state: "open", ...reminder });
    records.startFocus(NOW, 10);
    const id = records.callPreparing({ at: NOW, purpose: "ask.answer", model: "a-model" });
    records.callSent(id, {
      items: [{ field: "passages", n: 1, notes: [{ path: "S.md", hash: "h" }] }],
    });
    const command = probe({
      output: open,
      scoped: (sctx) => ({
        now: sctx.now,
        hasNow: "now" in sctx,
        calls: need(sctx.calls)(10),
        missed: [...need(sctx.missedKeys)()],
        quiet: [...need(sctx.quiet)()].sort(),
        notifications: need(sctx.notifications)(),
        open: need(sctx.openReminders)()
          .map((r) => r.key)
          .sort(),
        focus: need(sctx.focus)(),
        states: [...need(sctx.reminderStates)()].sort(),
      }),
    });
    const out = (await runForClient(command, ctx, {})).output as Record<string, unknown>;
    expect(out).toMatchObject({
      now: NOW,
      hasNow: true,
      missed: ["k-missed"],
      quiet: ["aaaaaaaaaaaaaaaa", "dddddddddddddddd", "eeeeeeeeeeeeeeee"],
      notifications: "off",
      open: ["k-missed", "k-open"],
      focus: { started: NOW, ends: NOW + 600_000 },
      states: [
        ["k-missed", "missed"],
        ["k-open", "open"],
      ],
    });
    const calls = out.calls as Record<string, unknown>[];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ purpose: "ask.answer", model: "a-model" });
    expect(calls[0]).not.toHaveProperty("receipt");
  });

  test("a bundle made inside a run is for a caller without the grant even if the grant is given meanwhile", async () => {
    const command = probe({
      output: open,
      scoped: async (sctx) => {
        setGrant(VAULT_ID, "cli", true);
        const b = await need(sctx.bundle)({ topic: "words", maxChars: 5000, max: 10 });
        return { text: bundleText(b) };
      },
    });
    const ran = await runForClient(command, cliCtx(), {});
    const text = (ran.output as { text: string }).text;
    expect(text).toContain("A public note about words");
    expect(text).not.toContain("SECRET");
    expect(ran.leftOut).toBe(true);
  });

  test("task writes are done once per request, kept apart per kind and request, and refuse a private note", async () => {
    const command = probe({
      output: open,
      scoped: (sctx) => {
        const tw = need(sctx.taskWrites);
        const a = tw.add({ words: "alpha", on: "2030-01-05" });
        const again = tw.add({ words: "alpha", on: "2030-01-05" });
        const b = tw.add({ words: "bravo", on: "2030-01-06" });
        const c = tw.add({ words: "charlie", on: "2030-01-07" });
        const d = tw.add({ words: "delta", on: "2030-01-08" });
        const e = tw.add({ words: "echo", on: "2030-01-09" });
        const ticked = tw.tick({ path: a.path, line: a.line, hash: a.hash, done: true });
        const tickedAgain = tw.tick({ path: a.path, line: a.line, hash: a.hash, done: true });
        const unticked = tw.tick({ path: a.path, line: a.line, hash: ticked.hash, done: false });
        const m1 = tw.move({ path: b.path, line: b.line, hash: b.hash, to: "2030-02-01" });
        const m2 = tw.move({ path: c.path, line: c.line, hash: c.hash, to: "2030-02-02" });
        const all1 = tw.moveAll({ tasks: [d], to: "2030-03-01" });
        const all2 = tw.moveAll({ tasks: [e], to: "2030-03-02" });
        return {
          same: [again === a, tickedAgain === ticked],
          distinct: [b !== a, unticked !== ticked, m2 !== m1, all2 !== all1],
          moved: [m1.to, m2.to],
          all: [all1.moved, all1.to, all2.moved, all2.to],
        };
      },
    });
    const ran = await runForClient(command, cliCtx(), {});
    expect(ran.output).toEqual({
      same: [true, true],
      distinct: [true, true, true, true],
      moved: [dailyPathOf("2030-02-01"), dailyPathOf("2030-02-02")],
      all: [1, "2030-03-01", 1, "2030-03-02"],
    });
    const read = (day: string) => readFileSync(join(root, dailyPathOf(day)), "utf8");
    expect(read("2030-01-05")).toMatch(/- \[ \] alpha/);
    expect(read("2030-01-05").match(/alpha/g)).toHaveLength(1);
    expect(read("2030-02-01")).toContain("bravo");
    expect(read("2030-02-02")).toContain("charlie");
    expect(read("2030-03-01")).toContain("delta");
    expect(read("2030-03-02")).toContain("echo");

    const before = readFileSync(join(root, "Private/Secret.md"), "utf8");
    const leak = probe({
      output: open,
      scoped: (sctx) =>
        need(sctx.taskWrites).add({ words: "leak", on: "2030-01-10", from: "Private/Secret" }),
    });
    const err = await runForClient(leak, cliCtx(), {}).catch((e) => e);
    expect(err).toMatchObject({ code: "refused" });
    expect(readFileSync(join(root, "Private/Secret.md"), "utf8")).toBe(before);
  });
});

describe("Ask for the terminal without the grant", () => {
  let fp: QuoteFingerprints | undefined;
  afterEach(() => fp?.close());
  const keys = { get: async () => KEY, set: async () => {}, delete: async () => {} };

  async function ready() {
    const writer = cliCtx().writer();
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
    await fp.update({ vault: new Vault(root), index: cliCtx().index(), records: writer.records });
  }

  function model() {
    const sent: { purpose: string; text: string }[] = [];
    const t: ModelTransport = {
      async send({ purpose, bytes, ticket }) {
        if (!useTicket(ticket)) throw new Error("no ticket");
        sent.push({ purpose, text: bytes.toString("utf8") });
        const text = purpose === "ask.searches" ? "words" : "A public note [1].";
        return { text, tokensIn: 100, tokensOut: 20, stop: "finished" };
      },
    };
    return { sent, t };
  }

  test("without a model connection it is refused, and says how to start Pompom", async () => {
    const command = probe({
      output: open,
      scoped: (sctx) => need(sctx.ask)({ question: "What are words?", save: false }),
    });
    const err = await runForClient(command, cliCtx(), {}).catch((e) => e);
    expect(err).toMatchObject({ code: "refused" });
    expect(err.message).toMatch(/needs Pompom running/);
  });

  test("it uses the context's clock for today's date and the saved note, and answers each request itself", async () => {
    put("Public.md", "# Public\n\nA public note about words, one more time.\n");
    await ready();
    const { sent, t } = model();
    const command = probe({
      output: open,
      scoped: async (sctx) => {
        const ask = need(sctx.ask);
        const first = await ask({ question: "What are words?", save: false });
        const second = await ask({ question: "What are words?", save: true });
        return { first: first.path ?? null, second: second.path ?? null };
      },
    });
    const ctx = cliCtx({ now: NOW, transport: t, keychain: keys as never });
    const ran = await runForClient(command, ctx, {});
    const { first, second } = ran.output as { first: string | null; second: string | null };
    expect(first).toBeNull();
    expect(second).toMatch(/^Answers\//);
    expect(sent.map((s) => s.purpose)).toEqual([
      "ask.searches",
      "ask.answer",
      "ask.searches",
      "ask.answer",
    ]);
    for (const s of sent) expect(s.text).toMatch(/14 November 2023|2023-11-14/);
    expect(readFileSync(join(root, second as string), "utf8")).toContain("asked: 2023-11-14");
  });
});

describe("the terminal with the grant", () => {
  beforeEach(() => {
    setGrant(VAULT_ID, "cli", true);
  });

  test("the answer is handed over with only the declared fields, after a write has settled", async () => {
    let settled = 0;
    const settle = async () => {
      settled++;
    };
    const emitted: unknown[] = [];
    const ran = await runForClient(probe({ effects: writing }), cliCtx({ settle }), {}, (o) =>
      emitted.push(o),
    );
    expect(ran).toEqual({ output: { v: "run" }, leftOut: false });
    expect(emitted).toEqual([{ v: "run" }]);
    expect(settled).toBe(1);
    await runForClient(probe(), cliCtx({ settle }), {});
    expect(settled).toBe(1);
    const alone = await runForClient(probe({ effects: writing }), cliCtx(), {});
    expect(alone.output).toEqual({ v: "run" });
  });

  test("an error is written out under the last check, then thrown as it was", async () => {
    const boom = new Error("boom naming Secret");
    const failing = probe({
      run: () => {
        throw boom;
      },
    });
    const seen: unknown[] = [];
    const err = await runForClient(failing, cliCtx(), {}, undefined, (e) => seen.push(e)).catch(
      (e) => e,
    );
    expect(err).toBe(boom);
    expect(seen).toEqual([boom]);
    const quiet = await runForClient(failing, cliCtx(), {}).catch((e) => e);
    expect(quiet).toBe(boom);
  });

  /** Run a command that changes the grant (or fails) in the middle, and report what went out. */
  async function changing(change: () => void, fails = false) {
    const emitted: unknown[] = [];
    const errors: unknown[] = [];
    const command = probe({
      run: () => {
        change();
        if (fails) throw new Error("names Secret");
        return { v: "run" };
      },
    });
    const err = await runForClient(
      command,
      cliCtx(),
      {},
      (o) => emitted.push(o),
      (e) => errors.push(e),
    ).catch((e) => e);
    return { err, emitted, errors };
  }

  test("a grant left alone lets the answer and an error go out", async () => {
    const ok = await changing(() => {});
    expect(ok.emitted).toEqual([{ v: "run" }]);
    const failed = await changing(() => {}, true);
    expect(failed.errors).toHaveLength(1);
  });

  test("a grant revoked while it ran withholds the answer and the error", async () => {
    for (const fails of [false, true]) {
      const r = await changing(() => setGrant(VAULT_ID, "cli", false), fails);
      expect(r.err).toBeInstanceOf(CommandError);
      expect(r.err).toMatchObject({ code: "refused", message: CHANGED });
      expect(r.emitted).toEqual([]);
      expect(r.errors).toEqual([]);
      setGrant(VAULT_ID, "cli", true);
    }
  });

  test("a command whose answer depends on the grant is not told if the grant changed while it ran (settings show's private tags)", async () => {
    const emitted: unknown[] = [];
    const byGrant = (change: () => void) =>
      probe({
        noNoteData: true,
        byGrant: true,
        run: () => {
          change();
          return { v: "run" };
        },
      });
    for (const change of [
      () => setGrant(VAULT_ID, "cli", false),
      // Not granted at the start, granted while it ran (and it may have read that), revoked again.
      () => {
        setGrant(VAULT_ID, "cli", false);
        setGrant(VAULT_ID, "cli", true);
        setGrant(VAULT_ID, "cli", false);
      },
    ]) {
      const err = await runForClient(byGrant(change), cliCtx(), {}, (o) => emitted.push(o)).catch(
        (e) => e,
      );
      expect(err).toMatchObject({ code: "refused", message: CHANGED });
      expect(emitted).toEqual([]);
    }
    setGrant(VAULT_ID, "cli", false);
    const changedFromOff = await runForClient(
      byGrant(() => setGrant(VAULT_ID, "cli", true)),
      cliCtx(),
      {},
    ).catch((e) => e);
    expect(changedFromOff).toMatchObject({ code: "refused", message: CHANGED });
    setGrant(VAULT_ID, "cli", true);
    // Left alone, it goes out as before; a command not depending on the grant is never held.
    expect(
      (
        await runForClient(
          byGrant(() => {}),
          cliCtx(),
          {},
        )
      ).output,
    ).toEqual({ v: "run" });
    const other = probe({
      noNoteData: true,
      run: () => {
        setGrant(VAULT_ID, "cli", false);
        return { v: "run" };
      },
    });
    expect((await runForClient(other, cliCtx(), {})).output).toEqual({ v: "run" });
    setGrant(VAULT_ID, "cli", true);
  });

  test("a grant revoked and given again withholds it, though it reads as granted", async () => {
    const r = await changing(() => {
      setGrant(VAULT_ID, "cli", false);
      setGrant(VAULT_ID, "cli", true);
    });
    expect(r.err).toMatchObject({ code: "refused", message: CHANGED });
    expect(r.emitted).toEqual([]);
  });

  test("a grant that reads as revoked at the same revision withholds it too", async () => {
    const revision = readGrant(VAULT_ID, "cli").revision;
    const r = await changing(() =>
      writeFileSync(
        join(grantsDir(), `${VAULT_ID}.json`),
        JSON.stringify({ v: 1, clients: { cli: { granted: false, revision } } }),
      ),
    );
    expect(r.err).toMatchObject({ code: "refused", message: CHANGED });
    expect(r.emitted).toEqual([]);
  });
});

describe("a guest", () => {
  const guestId = (o: { scope?: ClientScope; private?: boolean } = {}) => {
    const { client } = requestClient(VAULT_ID, { name: `Agent ${n++}`, scope: o.scope ?? "read" });
    approveClient(VAULT_ID, client.id);
    if (o.private) setClientPrivate(VAULT_ID, client.id, true);
    return client.id;
  };
  const guestCtx = (id?: string, extra: Partial<ContextOptions> = {}, at = root) =>
    track(
      new Context({
        vault: at,
        cacheDir: join(dir, at === root ? "cache" : "cache-open"),
        client: "guest",
        ...(id ? { guest: { id } } : {}),
        ...extra,
      }),
    );
  const asGuest = (command: Command, ctx: Context, emit?: (o: unknown) => void) =>
    runForClient(command, ctx, {}, emit);

  test("is refused before anything runs when the command is not for clients or the client has no rights", async () => {
    let ran = 0;
    const run = () => {
      ran++;
      return { v: "run" };
    };
    const id = guestId();
    const waiting = requestClient(VAULT_ID, { name: "Waiting", scope: "read" }).client.id;
    const refusals = [
      asGuest(probe({ run }), guestCtx(id)),
      asGuest(probe({ run, guest: "read" }), guestCtx()),
      asGuest(probe({ run, guest: "read" }), guestCtx("000000000000")),
      asGuest(probe({ run, guest: "read" }), guestCtx(waiting)),
    ];
    for (const refusal of refusals) {
      const err = await refusal.catch((e) => e);
      expect(err).toBeInstanceOf(PlainError);
      expect(err).toMatchObject({ code: "refused", message: NOT_ALLOWED });
    }
    expect(ran).toBe(0);
  });

  test("may ask to connect with no rights: the answer is parsed and written out, an error is fixed text", async () => {
    const emitted: unknown[] = [];
    const connect = probe({ guest: "connect" });
    const ran = await asGuest(connect, guestCtx(), (o) => emitted.push(o));
    expect(ran).toEqual({ output: { v: "run" }, leftOut: false });
    expect(emitted).toEqual([{ v: "run" }]);
    expect((await asGuest(connect, guestCtx())).output).toEqual({ v: "run" });
    const failing = probe({
      guest: "connect",
      run: () => {
        throw new CommandError("conflict", "Secret changed");
      },
    });
    const err = await asGuest(failing, guestCtx()).catch((e) => e);
    expect(err.message).toBe("The note changed while this ran. Run it again.");
  });

  test("needs the append scope for a command that appends, and a read command is open to both", async () => {
    const append = probe({ guest: "append" });
    const read = probe({ guest: "read" });
    const reader = guestId({ scope: "read" });
    const appender = guestId({ scope: "append" });
    const err = await asGuest(append, guestCtx(reader)).catch((e) => e);
    expect(err).toMatchObject({ code: "refused", message: NOT_ALLOWED });
    expect((await asGuest(append, guestCtx(appender))).output).toEqual({ v: "run" });
    expect((await asGuest(read, guestCtx(appender))).output).toEqual({ v: "run" });
    expect((await asGuest(read, guestCtx(reader))).output).toEqual({ v: "run" });
  });

  test("without Private access a command marked for it runs its scoped version, and nothing else does", async () => {
    const both = (guestScoped: boolean) =>
      probe({
        guest: "read",
        ...(guestScoped ? { guestScoped: true as const } : {}),
        run: () => ({ v: "run" }),
        scoped: () => ({ v: "scoped" }),
      });
    const plain = guestId();
    const private_ = guestId({ private: true });
    const v = async (c: Command, id: string) => (await asGuest(c, guestCtx(id))).output;
    expect(await v(both(true), plain)).toEqual({ v: "scoped" });
    expect(await v(both(false), plain)).toEqual({ v: "run" });
    expect(await v(both(true), private_)).toEqual({ v: "run" });
    expect(await v(both(false), private_)).toEqual({ v: "run" });
  });

  test("a command marked for the scoped version but without one is refused, unless the client has Private access", async () => {
    const command = probe({ guest: "read", guestScoped: true });
    const err = await asGuest(command, guestCtx(guestId())).catch((e) => e);
    expect(err).toMatchObject({ code: "refused", message: NOT_ALLOWED });
    const ran = await asGuest(command, guestCtx(guestId({ private: true })));
    expect(ran.output).toEqual({ v: "run" });
  });

  test("the scoped version is given the strong boundary and the clock", async () => {
    const command = probe({
      guest: "read",
      guestScoped: true,
      output: open,
      scoped: (sctx) => ({
        now: sctx.now,
        hasNow: "now" in sctx,
        public: sctx.scope.shows("Public.md"),
        secret: sctx.scope.shows("Private/Secret.md"),
      }),
    });
    const ran = await asGuest(command, guestCtx(guestId(), { now: NOW }));
    expect(ran.output).toEqual({ now: NOW, hasNow: true, public: true, secret: false });
  });

  test("a write is settled first, a read is not, and an error is fixed text", async () => {
    let settled = 0;
    const settle = async () => {
      settled++;
    };
    const id = guestId({ scope: "append" });
    await asGuest(probe({ guest: "append", effects: writing }), guestCtx(id, { settle }));
    expect(settled).toBe(1);
    await asGuest(probe({ guest: "read" }), guestCtx(id, { settle }));
    expect(settled).toBe(1);
    const alone = await asGuest(probe({ guest: "append", effects: writing }), guestCtx(id));
    expect(alone.output).toEqual({ v: "run" });
    const failing = (error: unknown) =>
      probe({
        guest: "read",
        run: () => {
          throw error;
        },
      });
    const fixed = await asGuest(
      failing(new CommandError("refused", "Secret is private")),
      guestCtx(id),
    ).catch((e) => e);
    expect(fixed.message).toBe("That was refused.");
    const boom = new Error("boom");
    const same = await asGuest(failing(boom), guestCtx(id)).catch((e) => e);
    expect(same).toBe(boom);
  });

  test("hears that notes were left out when it cannot see them, whether or not any matched", async () => {
    const plain = guestId();
    const withPrivate = guestId({ private: true });
    const read = probe({ guest: "read" });
    const emitted: unknown[] = [];
    const ran = await asGuest(read, guestCtx(plain), (o) => emitted.push(o));
    expect(ran).toEqual({ output: { v: "run" }, leftOut: true });
    expect(emitted).toEqual([{ v: "run" }]);
    expect((await asGuest(read, guestCtx(withPrivate))).leftOut).toBe(false);
    const openRoot = join(dir, "open");
    put("pompom.yaml", YAML, openRoot);
    put("Public.md", "# Public\n\nA public note.\n", openRoot);
    expect((await asGuest(read, guestCtx(plain, {}, openRoot))).leftOut).toBe(false);
  });

  test("gets nothing if its rights changed while the command ran", async () => {
    const id = guestId();
    const emitted: unknown[] = [];
    const command = probe({
      guest: "read",
      run: () => {
        revokeClient(VAULT_ID, id);
        return { v: "run" };
      },
    });
    const err = await asGuest(command, guestCtx(id), (o) => emitted.push(o)).catch((e) => e);
    expect(err).toBeInstanceOf(PlainError);
    expect(err).toMatchObject({
      code: "refused",
      message: "This client's access changed while this ran. Try again.",
    });
    expect(emitted).toEqual([]);
  });

  test("a last check that fails gives fixed text", async () => {
    const id = guestId();
    const ctx = guestCtx(id);
    ctx.beforeWrite.push(() => {
      throw new CommandError("conflict", "Secret changed");
    });
    const err = await asGuest(probe({ guest: "read" }), ctx).catch((e) => e);
    expect(err.message).toBe("The note changed while this ran. Run it again.");
  });
});
