import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COMMANDS,
  EXIT_CODES,
  NOT_STARTED,
  onlyOn,
  readFeatures,
  START_THEN_OPEN,
} from "@pompom/core";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";

/** The commands this terminal offers: every one but those of a piece the build leaves off. */
const OFFERED = onlyOn(COMMANDS, readFeatures({}));

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { runCli } from "./cli.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
/** The sample vault's id, from its settings. */
const SAMPLE_ID = "s4mp1e5a7rt2z0k2";
const started: Parameters<typeof closeAndWait>[0][] = [];
const work = mkdtempSync(join(tmpdir(), "pompom-cli-test-"));
const saved = {
  home: process.env.POMPOM_HOME,
  cache: process.env.POMPOM_CACHE,
  vault: process.env.POMPOM_VAULT,
};
beforeAll(() => {
  // Never touch this Mac's real settings or cache.
  process.env.POMPOM_HOME = join(work, "home");
  process.env.POMPOM_CACHE = join(work, "cache");
  delete process.env.POMPOM_VAULT;
  // These tests use the terminal as the user would once he has let it see Private notes (decision 11);
  // what it leaves out without that is tested on its own below.
  setGrant(SAMPLE_ID, "cli", true);
});
afterAll(async () => {
  for (const [k, v] of [
    ["POMPOM_HOME", saved.home],
    ["POMPOM_CACHE", saved.cache],
    ["POMPOM_VAULT", saved.vault],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const server of started) await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** Let the terminal see Private notes in a vault made by a test, as the user would in Settings. */
function grantVault(vault: string) {
  const id = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1];
  if (!id) throw new Error("The vault has no id.");
  setGrant(id, "cli", true);
}

async function run(...args: string[]) {
  let out = "";
  let err = "";
  const code = await runCli(
    args,
    { out: (t) => (out += `${t}\n`), err: (t) => (err += `${t}\n`) },
    { cwd: work, now: Date.UTC(2026, 9, 6), ask: async () => null },
  );
  return { code, out, err, json: () => JSON.parse(out) };
}

describe("every command's --json output matches its output schema", () => {
  const cases: Record<string, string[]> = {
    index: [],
    "code guess": ["flowchart LR\n  a --> b"],
    search: ["world models"],
    links: ["World models"],
    graph: [],
    "graph map": [],
    "graph topics": [],
    "graph around": ["World models"],
    "graph filter": ["since March"],
    "graph ways": [],
    "graph summary": ["World models"],
    "graph why": ["World models", "Sim-to-real transfer"],
    "graph at": ["last month"],
    "graph changes": ["--since", "2026-01-01"],
    "graph views": [],
    "graph print": [],
  };
  for (const [name, args] of Object.entries(cases)) {
    test(name, async () => {
      const r = await run(...name.split(" "), ...args, "--vault", SAMPLE, "--json");
      expect(r.code, r.err).toBe(0);
      const command = COMMANDS.find((c) => c.name === name);
      expect(command?.output.safeParse(r.json()).success).toBe(true);
    });
  }
});

test("handover: the text alone on standard output, the private line and what was left out beside it", async () => {
  const r = await run("handover", "--note", "Private/Health.md", "--vault", SAMPLE);
  expect(r.code, r.err).toBe(0);
  expect(r.out).toMatch(/^Below is what I chose from my notes in Pompom/);
  expect(r.out).not.toMatch(/This note is private/);
  expect(r.err).toMatch(/This note is private\. What you paste may be kept by that chatbot\./);
  const j = await run("handover", "--note", "Private/Health.md", "--vault", SAMPLE, "--json");
  expect(j.json().private).toBe(true);
  expect(j.err).toMatch(/This note is private/);
});

test("search takes several words without quotes", async () => {
  const r = await run("search", "lighthouse", "marmalade", "--vault", SAMPLE, "--json");
  expect(r.json().results[0].path).toBe("Proximity.md");
});

test("errors have stable codes and exit codes", async () => {
  expect((await run("nope")).code).toBe(2);
  expect((await run("search", "--vault", SAMPLE)).code).toBe(2);
  const missing = await run("links", "No such note", "--vault", SAMPLE, "--json");
  expect(missing.code).toBe(3);
  expect(missing.json().error.code).toBe("not_found");
  const full = join(work, "full");
  mkdirSync(full, { recursive: true });
  writeFileSync(join(full, "a.txt"), "x");
  const notEmpty = await run("init", full, "--json");
  expect(notEmpty.code).toBe(4);
  expect(notEmpty.json().error.code).toBe("refused");
  // Its reason names only the folder typed, so it reaches the terminal, not "That was refused."
  expect(notEmpty.json().error.message).toMatch(/is not empty/);
  expect((await run("search", "x", "--vault", join(work, "no-such-folder"))).code).toBe(3);
});

describe("pompom alone", () => {
  const quiet = { out: () => {}, err: () => {} };
  /** Each command in turn answers with a code and, for `open`, what it says on the error stream. */
  const steps = (answers: Record<string, { code: number; says?: string }[]>) => {
    const ran: string[] = [];
    return {
      ran,
      runStep: async ([c]: string[], to: { err: (t: string) => void }) => {
        ran.push(c as string);
        const a = answers[c as string]?.shift() ?? { code: 0 };
        if (a.says) to.err(a.says);
        return a.code;
      },
    };
  };
  const notStarted = { code: EXIT_CODES.not_found, says: `${NOT_STARTED} Run pompom start.` };

  test("at a terminal it opens Pompom when it is running", async () => {
    const s = steps({ open: [{ code: 0 }] });
    expect(await runCli([], quiet, { interactive: true, runStep: s.runStep })).toBe(0);
    expect(s.ran).toEqual(["open", "settings"]);
  });

  test("at a terminal it starts Pompom first when it is not running, then opens it", async () => {
    const s = steps({ open: [notStarted, { code: 0 }], start: [{ code: 0 }] });
    const err: string[] = [];
    const code = await runCli(
      [],
      { out: () => {}, err: (t) => err.push(t) },
      { interactive: true, runStep: s.runStep },
    );
    expect(code).toBe(0);
    expect(s.ran).toEqual(["open", "start", "open", "settings"]);
    expect(err).toEqual([]);
  });

  test("a start that fails is said, and opens nothing", async () => {
    const s = steps({ open: [notStarted], start: [{ code: 7 }] });
    expect(await runCli([], quiet, { interactive: true, runStep: s.runStep })).toBe(7);
    expect(s.ran).toEqual(["open", "start"]);
  });

  test("a port taken or a key that cannot be read is said as it is, and starts nothing", async () => {
    const err: string[] = [];
    const says = "Pompom is waiting for its HTTPS key, which cannot be read.";
    const s = steps({ open: [{ code: EXIT_CODES.not_found, says }] });
    const code = await runCli(
      [],
      { out: () => {}, err: (t) => err.push(t) },
      { interactive: true, runStep: s.runStep },
    );
    expect(code).toBe(EXIT_CODES.not_found);
    expect(s.ran).toEqual(["open"]);
    expect(err).toEqual([says]);
  });

  test("what open says on its way is said as it happens", async () => {
    const err: string[] = [];
    const seenBeforeEnd: string[] = [];
    await runCli(
      [],
      { out: () => {}, err: (t) => err.push(t) },
      {
        interactive: true,
        runStep: async ([c], to) => {
          if (c !== "open") return 0;
          to.err("Waiting for open Pompom tabs");
          seenBeforeEnd.push(...err);
          return 0;
        },
      },
    );
    expect(seenBeforeEnd).toEqual(["Waiting for open Pompom tabs"]);
  });

  test("start's advice to run open is left out, since it is about to", async () => {
    const out: string[] = [];
    await runCli(
      [],
      { out: (t) => out.push(t), err: () => {} },
      {
        interactive: true,
        runStep: async ([c], to) => {
          if (c === "open" && out.length === 0) {
            to.err(NOT_STARTED);
            return EXIT_CODES.not_found;
          }
          if (c === "start") to.out(`Pompom is running.\n${START_THEN_OPEN}\nLog: /tmp/l`);
          return 0;
        },
      },
    );
    expect(out).toEqual(["Pompom is running.\nLog: /tmp/l"]);
  });

  test("run by a program it prints the usage and starts nothing", async () => {
    const s = steps({});
    const out: string[] = [];
    const code = await runCli(
      [],
      { out: (t) => out.push(t), err: () => {} },
      { interactive: false, runStep: s.runStep },
    );
    expect(code).toBe(EXIT_CODES.usage);
    expect(s.ran).toEqual([]);
    expect(out.join("\n")).toContain("Usage: pompom <command>");
  });

  test("the test run itself, with no terminal, counts as a program", async () => {
    const s = steps({});
    const code = await runCli([], { out: () => {}, err: () => {} }, { runStep: s.runStep });
    expect(code).toBe(EXIT_CODES.usage);
    expect(s.ran).toEqual([]);
  });
});

describe("the terminal without the grant (decision 11)", () => {
  test("leaves Private notes out of search, says so once, and refuses what is not checked yet", async () => {
    setGrant(SAMPLE_ID, "cli", false);
    try {
      const found = await run("search", "Health", "--vault", SAMPLE, "--json");
      expect(found.code, found.err).toBe(0);
      const paths = (found.json() as { results: { path: string }[] }).results.map((r) => r.path);
      expect(paths.some((p) => p.startsWith("Private/"))).toBe(false);
      expect(found.err).toMatch(/left out because they are private/);
      // Inside a private note: as if it did not exist.
      const inside = await run(
        "search",
        "Health",
        "--inside",
        "Private/Health.md",
        "--vault",
        SAMPLE,
        "--json",
      );
      expect((inside.json() as { inside: { total: number } }).inside.total).toBe(0);
      // A list of notes counts only what it may show.
      const all = await run("notes", "--limit", "1000", "--vault", SAMPLE, "--json");
      const listed = all.json() as { total: number; notes: { path: string }[] };
      expect(listed.notes.some((n) => n.path.startsWith("Private/"))).toBe(false);
      expect(listed.total).toBe(listed.notes.length);
      // A command that does not leave Private notes out yet is refused, and says how to grant.
      const history = await run("history", "list", "World models", "--vault", SAMPLE);
      expect(history.code).toBe(4);
      expect(history.err).toMatch(/let the terminal see Private notes in Pompom's settings/);
      // One that holds no note text still runs.
      expect((await run("grant", "status", "--vault", SAMPLE)).code).toBe(0);
      // The call log runs, but without the notes each call included.
      const calls = await run("calls", "list", "--vault", SAMPLE, "--json");
      expect(calls.code, calls.err).toBe(0);
      for (const c of (calls.json() as { calls: { notes?: unknown }[] }).calls)
        expect(c.notes).toBeUndefined();
      // Setting or removing the model key is not something the terminal can do at all.
      for (const args of [
        ["provider", "set-key"],
        ["provider", "remove-key"],
        ["provider", "check"],
      ])
        expect((await run(...args, "--vault", SAMPLE)).code, args.join(" ")).not.toBe(0);
      // Commands that could reveal a private note by its path, a count or an error ask for the grant.
      for (const args of [
        ["change", "undo", "1"],
        ["trash", "purge"],
        ["history", "checkpoint"],
      ]) {
        const r = await run(...args, "--vault", SAMPLE);
        expect(r.code, args.join(" ")).toBe(4);
        expect(r.err).toMatch(/let the terminal see Private notes/);
      }
    } finally {
      setGrant(SAMPLE_ID, "cli", true);
    }
  });

  test("with the grant, search shows Private notes as before", async () => {
    const found = await run("search", "Health", "--vault", SAMPLE, "--json");
    const paths = (found.json() as { results: { path: string }[] }).results.map((r) => r.path);
    expect(paths).toContain("Private/Health.md");
    expect(found.err).not.toMatch(/left out/);
  });
});

test("the terminal cannot grant itself Private notes, only ask whether it has them", async () => {
  for (const name of ["grant private", "revoke private"]) {
    const r = await run(...name.split(" "));
    expect(r.code, name).not.toBe(0);
    expect(r.err).toMatch(/Unknown command/);
  }
});

test("a command's words are its own arguments: a quoted name is unknown, never run with its options dropped", async () => {
  const r = await run("note new", "--help");
  expect(r.code).toBe(2);
  expect(r.err).toMatch(/Unknown command "note new"/);
  const h = await run("note", "new", "--help");
  expect(h.code).toBe(0);
  expect(h.out).toMatch(/Usage: pompom note new/);
});

test("a path takes no extra words: words copied after it never become part of it", async () => {
  const r = await run("init", join(work, "copied"), "makes", "your", "vault");
  expect(r.code).toBe(2);
  expect(r.err).toMatch(/Too many words for <path>/);
  expect(existsSync(join(work, "copied makes your vault"))).toBe(false);
  expect(existsSync(join(work, "copied"))).toBe(false);
});

test("a remembered vault that is not there is named as such", async () => {
  const file = join(work, "home", "config.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  mkdirSync(join(work, "home"), { recursive: true });
  writeFileSync(file, JSON.stringify({ defaultVault: join(work, "gone") }));
  try {
    const r = await run("search", "x");
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/The vault this computer remembers, .*gone, is not there/);
  } finally {
    if (before === undefined) rmSync(file);
    else writeFileSync(file, before);
  }
});

test("init on a vault says it is set up, changing nothing in it, and records it when no vault is recorded", async () => {
  const config = join(work, "home", "config.json");
  const before = {
    files: readdirSync(SAMPLE).sort(),
    config: existsSync(config) && readFileSync(config, "utf8"),
  };
  try {
    const r = await run("init", SAMPLE, "--service", "--json");
    expect(r.code, r.err).toBe(0);
    expect(r.json()).toMatchObject({ vault: SAMPLE, made: false, created: [] });
    expect(readdirSync(SAMPLE).sort()).toEqual(before.files);
    // No vault recorded on this computer: this one is, so pompom open finds it.
    if (!before.config) expect(JSON.parse(readFileSync(config, "utf8")).defaultVault).toBe(SAMPLE);
    else expect(readFileSync(config, "utf8")).toBe(before.config);
  } finally {
    // The next test makes the first vault on this computer.
    if (before.config) writeFileSync(config, before.config);
    else rmSync(config, { force: true });
  }
});

test("init creates a vault, remembers it, and the CLI finds it from inside", async () => {
  const vault = join(work, "fresh");
  const r = await run("init", vault, "--json");
  expect(r.code, r.err).toBe(0);
  for (const f of ["Inbox", "Daily", "Attachments", "Private", "AGENTS.md", "pompom.yaml"])
    expect(existsSync(join(vault, f))).toBe(true);
  expect(readFileSync(join(vault, "AGENTS.md"), "utf8")).toMatch(
    /^---\nid: [0-9a-hjkmnp-tv-z]{10}\ncreated_by: pompom\n---/,
  );
  expect(JSON.parse(readFileSync(join(work, "home", "config.json"), "utf8")).defaultVault).toBe(
    vault,
  );
  // The file that sends Claude Code to AGENTS.md is made, and is neither a note nor a file Pompom lists.
  expect(readFileSync(join(vault, ".claude", "CLAUDE.md"), "utf8")).toBe("@../AGENTS.md\n");
  for (const words of [
    ["files", "list"],
    ["search", "CLAUDE"],
    ["search", "AGENTS"],
  ]) {
    const seen = await run(...words, "--vault", vault, "--json");
    expect(seen.code, seen.err).toBe(0);
    expect(seen.out).not.toMatch(/\.claude|CLAUDE\.md/);
  }
  let out = "";
  const code = await runCli(
    ["search", "guidelines", "--json"],
    { out: (t) => (out += t), err: () => {} },
    { cwd: join(vault, "Daily") },
  );
  expect(code).toBe(0);
  expect(JSON.parse(out).results[0].path).toBe("AGENTS.md");
});

test("help lists every command the terminal can run, and no browser-only one", async () => {
  const r = await run("--help");
  for (const c of OFFERED)
    if (c.clients.includes("cli")) expect(r.out).toContain(c.name);
    else expect(r.out).not.toMatch(new RegExp(`^ {2}${c.name}\\b`, "m"));
  // A piece that is off (`pompom features`) offers none of its commands.
  for (const c of COMMANDS.filter((x) => !OFFERED.includes(x)))
    expect(r.out).not.toMatch(new RegExp(`^ {2}${c.name}\\b`, "m"));
  expect((await run("search", "--help")).out).toContain("--limit");
});

test("a server.json that points elsewhere is not trusted", async () => {
  const { mkdirSync, writeFileSync: write } = await import("node:fs");
  const { cacheDirFor } = await import("@pompom/core");
  const { realpathSync } = await import("node:fs");
  const dir = cacheDirFor(realpathSync(SAMPLE));
  mkdirSync(dir, { recursive: true });
  // A live pid (this process), a url on another host and a socket nothing listens on: the CLI must
  // ignore the url and, finding no server, refuse rather than work beside a possible server.
  write(
    join(dir, "server.json"),
    JSON.stringify({
      pid: process.pid,
      port: 9,
      url: "https://attacker.example",
      instance: "x",
      vault: realpathSync(SAMPLE),
      socket: join(dir, "nothing-listens-here.sock"),
    }),
  );
  const r = await run("search", "lighthouse", "--vault", SAMPLE, "--json");
  // Nothing answers on that port: the CLI neither trusts the url nor writes beside a possible server.
  expect(r.json().error.code).toBe("refused");
  expect(r.json().error.message).not.toContain("attacker");
  rmSync(join(dir, "server.json"));
});

describe("with a server running for the vault", () => {
  test("read commands go through it, index is refused, and a forged record is ignored", async () => {
    const {
      cpSync,
      writeFileSync: write,
      realpathSync,
      readFileSync: read,
    } = await import("node:fs");
    const { cacheDirFor } = await import("@pompom/core");
    const { startServer } = await import("@pompom/server");
    const vault = join(work, "served");
    cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
    const cacheDir = cacheDirFor(realpathSync(vault));
    const server = await startServer({ vault, cacheDir, port: 0, keychain: memoryKeychain() });
    try {
      while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
      const r = await run("search", "lighthouse", "--vault", vault, "--json");
      expect(r.json().results[0].path).toBe("Proximity.md");
      // A write goes through the server too, which holds the vault's lock.
      const made = await run(
        "note",
        "new",
        "From the CLI",
        "--text",
        "hello",
        "--vault",
        vault,
        "--json",
      );
      expect(made.json().path).toBe("From the CLI.md");
      expect(read(join(vault, "From the CLI.md"), "utf8")).toMatch(/hello$/);
      expect((await run("index", "--vault", vault, "--json")).json().error.code).toBe("refused");
      // A record whose socket answers for no server is not trusted, and the CLI will not act beside
      // a server that may be stuck: it stops with a plain message. That it stops also shows that
      // the search above went through the server.
      const record = JSON.parse(read(join(cacheDir, "server.json"), "utf8"));
      write(
        join(cacheDir, "server.json"),
        JSON.stringify({ ...record, socket: join(work, "no-such.sock") }),
      );
      const stuck = await run("search", "lighthouse", "--vault", vault, "--json");
      expect(stuck.json().error.code).toBe("refused");
      write(join(cacheDir, "server.json"), JSON.stringify(record));
    } finally {
      started.push(server);
      await closeAndWait(server);
    }
  }, 30000);
});

test("two-word commands run on their own, with no server", async () => {
  const { mkdtempSync: temp, readFileSync: readText } = await import("node:fs");
  const vault = temp(join(work, "plain-"));
  expect((await run("init", vault)).code).toBe(0);
  grantVault(vault);
  const r = await run(
    "daily",
    "append",
    "A thought",
    "--date",
    "2026-10-06",
    "--vault",
    vault,
    "--json",
  );
  expect(r.json().path).toBe("Daily/2026-10-06.md");
  expect(readText(join(vault, "Daily/2026-10-06.md"), "utf8")).toMatch(/A thought\n$/);
  const h = await run("history", "list", "Daily/2026-10-06.md", "--vault", vault, "--json");
  expect(h.json().versions).toHaveLength(1);
});

test("a move that would make a note public asks, and says which flag goes ahead", async () => {
  const { mkdtempSync: temp, existsSync: exists } = await import("node:fs");
  const vault = temp(join(work, "move-"));
  expect((await run("init", vault)).code).toBe(0);
  grantVault(vault);
  expect((await run("note", "new", "Diary", "--folder", "Private", "--vault", vault)).code).toBe(0);
  const asked = await run("note", "move", "Private/Diary.md", "Journal", "--vault", vault);
  expect(asked.code).toBe(6);
  expect(asked.err).toMatch(/no longer be private[\s\S]*run it again with --privacy accept/);
  const json = await run("note", "move", "Private/Diary.md", "Journal", "--vault", vault, "--json");
  expect(json.json().error).toMatchObject({ code: "privacy_change", data: { becomes: "public" } });
  const done = await run(
    "note",
    "move",
    "Private/Diary.md",
    "Journal",
    "--privacy",
    "accept",
    "--vault",
    vault,
  );
  expect(done.code, done.err).toBe(0);
  expect(exists(join(vault, "Journal/Diary.md"))).toBe(true);
});

describe("history without a server", () => {
  test("a write from the CLI becomes a checkpoint before the command ends", async () => {
    const vault = join(work, "history-vault");
    expect((await run("init", vault)).code).toBe(0);
    grantVault(vault);
    const made = await run("note", "new", "First thoughts", "--vault", vault);
    expect(made.code, made.err).toBe(0);
    const log = spawnSync("git", ["log", "--format=%an|%s", "main"], {
      cwd: vault,
      encoding: "utf8",
    });
    expect(log.stdout.trim().split("\n")[0]).toBe("You|Added First thoughts");
  });
});

describe("task move all from the command line", () => {
  test("moves several tasks as one change, and says what it left", async () => {
    const vault = join(work, "move-all-vault");
    expect((await run("init", vault)).code).toBe(0);
    grantVault(vault);
    mkdirSync(join(vault, "Daily"), { recursive: true });
    // Two links to a later day, so it would be due then, not on the day asked for, and which one
    // to change cannot be told: it stays. (One link to a day whose note is not made is its day,
    // and is changed, docs/recurring-tasks-plan.md section 3.)
    const note = "- [ ] One\n- [ ] Two [[Daily/2026-10-20]] [[Daily/2026-10-20]]\n- [ ] Three\n";
    writeFileSync(join(vault, "Daily/2026-10-05.md"), note);
    const hash = createHash("sha256").update(note).digest("hex");
    const tasks = [1, 2, 3].map((line) => ({ path: "Daily/2026-10-05.md", line, hash }));
    const r = await run(
      "task",
      "move",
      "all",
      "--tasks",
      JSON.stringify(tasks),
      "--to",
      "2026-10-14",
      "--vault",
      vault,
      "--json",
    );
    expect(r.code, r.err).toBe(0);
    const out = r.json();
    expect(out.moved).toBe(2);
    expect(out.left).toHaveLength(1);
    expect(out.left[0]).toMatchObject({ path: "Daily/2026-10-05.md", line: 2 });
    const command = COMMANDS.find((c) => c.name === "task move all");
    expect(command?.output.safeParse(out).success).toBe(true);
    expect(readFileSync(join(vault, "Daily/2026-10-14.md"), "utf8")).toMatch(
      /- \[ \] One\n- \[ \] Three\n$/,
    );
    expect(readFileSync(join(vault, "Daily/2026-10-05.md"), "utf8")).toBe(
      "- [ ] Two [[Daily/2026-10-20]] [[Daily/2026-10-20]]\n",
    );
    expect(
      (await run("task", "move", "all", "--tasks", "nope", "--to", "2026-10-14", "--vault", vault))
        .code,
    ).toBe(2);
  });
});

describe("forget from the command line", () => {
  test("reads the text to forget from input, never from the arguments", async () => {
    const vault = join(work, "forget-vault");
    expect((await run("init", vault)).code).toBe(0);
    grantVault(vault);
    const made = await run("note", "new", "Keys", "--vault", vault, "--text", "token-abcdef123456");
    expect(made.code, `${made.err}${made.out}`).toBe(0);
    const path = join(vault, "Keys.md");
    const text = readFileSync(path, "utf8");
    const hash = createHash("sha256").update(text).digest("hex");
    const cleaned = text.replace("token-abcdef123456", "(removed)");
    const wrote = await run(
      "note",
      "write",
      "Keys",
      "--vault",
      vault,
      `--text=${cleaned}`,
      "--expected",
      hash,
    );
    expect(wrote.code, wrote.err).toBe(0);
    let out = "";
    let err = "";
    const code = await runCli(
      ["forget", "--text", "-", "--vault", vault],
      { out: (t) => (out += t), err: (t) => (err += t) },
      { cwd: work, stdin: async () => "token-abcdef123456\n" },
    );
    expect(code, err).toBe(0);
    expect(out).toContain("History no longer holds it.");
  });
});

test("index reports no counts or paths: they would include private notes", async () => {
  const vault = join(work, "index-out");
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: 1nd3xv4c1t0k2zzz\nprivate_tags: []\n");
  const r = await run("index", "--vault", vault, "--json");
  expect(r.code, r.err).toBe(0);
  expect(Object.keys(r.json() as object).sort()).toEqual(["cacheDir", "seconds"]);
});

test("without the grant, a private tag can be added from the terminal but not removed", async () => {
  const vault = join(work, "untag");
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  writeFileSync(
    join(vault, "pompom.yaml"),
    "version: 1\nid: vnt4gv4c1t0k2zzz\nprivate_tags: [health]\n",
  );
  const untag = await run("settings", "set", "private_tags", "", "--vault", vault);
  expect(untag.code).toBe(4);
  expect(untag.err).toMatch(/added but not removed/);
  const more = await run("settings", "set", "private_tags", "health, money", "--vault", vault);
  expect(more.code, more.err).toBe(0);
  // Tags in force that cannot be read: any change needs the grant (Codex, step 15 review).
  writeFileSync(
    join(vault, "pompom.yaml"),
    "version: 1\nid: vnt4gv4c1t0k2zzz\nprivate_tags: [health, 123]\n",
  );
  expect((await run("settings", "set", "private_tags", "", "--vault", vault)).code).toBe(4);
  setGrant("vnt4gv4c1t0k2zzz", "cli", true);
  expect((await run("settings", "set", "private_tags", "money", "--vault", vault)).code).toBe(0);
});

describe("the Files panel's commands", () => {
  const command = (name: string) => COMMANDS.find((c) => c.name === name);
  const valid = (name: string, value: unknown) =>
    expect(command(name)?.output.safeParse(value).success, name).toBe(true);

  test("files list, folder view and pins give --json that matches their schemas", async () => {
    const top = await run("files", "list", "--vault", SAMPLE, "--json");
    expect(top.code, top.err).toBe(0);
    valid("files list", top.json());
    const rows = (top.json() as { rows: { kind: string; name?: string }[] }).rows;
    expect(rows.some((r) => r.kind === "folder" && r.name === "Private")).toBe(true);
    expect(rows.some((r) => r.kind === "note")).toBe(true);
    const sub = await run(
      "files",
      "list",
      "Projects",
      "--sort",
      "recent",
      "--vault",
      SAMPLE,
      "--json",
    );
    expect(sub.code, sub.err).toBe(0);
    valid("files list", sub.json());
    const found = await run("files", "list", "--filter", "世界", "--vault", SAMPLE, "--json");
    expect(found.code, found.err).toBe(0);
    expect((found.json() as { rows: { title: string }[] }).rows.map((r) => r.title)).toContain(
      "世界模型综述",
    );
    const view = await run("folder", "view", "Projects", "--vault", SAMPLE, "--json");
    expect(view.code, view.err).toBe(0);
    valid("folder view", view.json());
    const pins = await run("pins", "--vault", SAMPLE, "--json");
    expect(pins.code, pins.err).toBe(0);
    valid("pins", pins.json());
    expect((await run("files", "list", ".git", "--vault", SAMPLE)).code).not.toBe(0);
    expect((await run("folder", "view", "Nowhere", "--vault", SAMPLE)).code).toBe(3);
  });

  test("without the grant, nothing private shows in a list, a view or the pins, and a private note cannot be pinned", async () => {
    setGrant(SAMPLE_ID, "cli", false);
    try {
      const top = await run("files", "list", "--vault", SAMPLE, "--json");
      expect(top.code, top.err).toBe(0);
      expect(top.out).not.toMatch(/Private|Health/);
      const inside = await run("files", "list", "Private", "--vault", SAMPLE, "--json");
      expect(inside.code, inside.err).toBe(0);
      expect((inside.json() as { rows: unknown[] }).rows).toEqual([]);
      const view = await run("folder", "view", "Private", "--vault", SAMPLE, "--json");
      expect(view.code).toBe(3);
      expect(view.json().error.code).toBe("not_found");
      const pins = await run("pins", "--vault", SAMPLE, "--json");
      expect(pins.code, pins.err).toBe(0);
      // Pins of public things are open to this terminal now (docs/at-hand-tab-plan.md, section
      // 2); a private note is answered exactly as a missing one, and nothing is written.
      const add = await run("pin", "add", "Health", "--vault", SAMPLE, "--json");
      const none = await run("pin", "add", "No such note", "--vault", SAMPLE, "--json");
      expect(add.code).toBe(3);
      expect(add.json().error.code).toBe("not_found");
      expect(add.json().error.message.replace("Health", "X")).toBe(
        none.json().error.message.replace("No such note", "X"),
      );
    } finally {
      setGrant(SAMPLE_ID, "cli", true);
    }
  });

  test("pin add and remove, and attach into a folder, through the CLI", async () => {
    const vault = join(work, "files-write");
    cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
    const added = await run("pin", "add", "Projects", "--vault", vault, "--json");
    expect(added.code, added.err).toBe(0);
    expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).toMatch(/pins:\n\s+- Projects/);
    const listed = await run("pins", "--vault", vault, "--json");
    expect((listed.json() as { pins: { path: string }[] }).pins.map((p) => p.path)).toEqual([
      "Projects",
    ]);
    expect((await run("pin", "remove", "Projects", "--vault", vault)).code).toBe(0);
    expect((await run("pin", "remove", "Projects", "--vault", vault)).code).toBe(3);
    const file = join(work, "photo.png");
    writeFileSync(file, "not really a picture");
    const put = await run(
      "attach",
      file,
      "--folder",
      "Projects/Figures",
      "--vault",
      vault,
      "--json",
    );
    expect(put.code, put.err).toBe(0);
    expect(put.json().path).toBe("Projects/Figures/photo.png");
    expect((await run("attach", file, "--folder", ".trash", "--vault", vault)).code).not.toBe(0);
  });
});

/** A stand-in server recorded for the sample vault, answering /api/status with `status` and every
 * command with `answer`; counts what it was asked. */
async function withStandIn(
  status: Record<string, unknown>,
  answer: unknown,
  check: (asked: () => number) => Promise<void>,
) {
  const { createServer } = await import("node:http");
  const { cacheDirFor } = await import("@pompom/core");
  const { newProofKey, proofGuard, wayInText } = await import(
    "../../../packages/core/src/commands/server-file.ts"
  );
  const { realpathSync } = await import("node:fs");
  const dir = cacheDirFor(realpathSync(SAMPLE));
  mkdirSync(dir, { recursive: true });
  const socketDir = mkdtempSync(join(tmpdir(), "pp-"));
  const windows = process.platform === "win32";
  const socket = join(socketDir, windows ? "0123456789abcdef.key" : "s.sock");
  const key = newProofKey();
  let asked = 0;
  const listener: import("node:http").RequestListener = (req, res) => {
    asked++;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/api/status"
          ? { vault: realpathSync(SAMPLE), instance: "x", ...status }
          : answer,
      ),
    );
  };
  const server = createServer(windows ? proofGuard(key, listener) : listener);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (windows) server.listen(0, "127.0.0.1", resolve);
    else server.listen(socket, resolve);
  });
  try {
    if (windows) {
      const port = (server.address() as import("node:net").AddressInfo).port;
      writeFileSync(socket, wayInText({ key, port }));
    }
    writeFileSync(
      join(dir, "server.json"),
      JSON.stringify({
        pid: process.pid,
        port: 9,
        instance: "x",
        vault: realpathSync(SAMPLE),
        socket,
      }),
    );
    await check(() => asked);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    rmSync(join(dir, "server.json"), { force: true });
    rmSync(socketDir, { recursive: true, force: true });
  }
}

test("a server of another Pompom version is refused, with how to restart it", async () => {
  await withStandIn({ version: "0.0.1" }, { results: [] }, async (asked) => {
    const r = await run("search", "lighthouse", "--vault", SAMPLE, "--json");
    expect(r.json().error.code).toBe("refused");
    expect(r.json().error.message).toMatch(
      /is version 0\.0\.1, and this pompom is version .*cannot work together.*pompom restart/,
    );
    // Only asked who it is: the command itself never went to it.
    expect(asked()).toBe(1);
  });
});

test("the version before, still running just after an update, is named when its answer is in an older shape", async () => {
  // Stream D's upgrade pass (27 November 2026): alpha.30's terminal against alpha.29's server, in
  // the two minutes before it moved, said only that the answer was not in the expected form.
  // Whatever version this pompom is (0.0.0 while developing, a release's own in its commit).
  const { PROTOCOL, pompomVersion } = await import("@pompom/core");
  const older = "0.0.0-alpha.29";
  await withStandIn({ version: older, protocol: PROTOCOL }, { old: "shape" }, async (asked) => {
    const r = await run("search", "lighthouse", "--vault", SAMPLE, "--json");
    expect(r.json().error.code).toBe("failed");
    expect(r.json().error.message).toContain(
      `is version ${older}, and this pompom is version ${pompomVersion()}. Just after an update`,
    );
    expect(r.json().error.message).toMatch(
      /Just after an update.*moves to the new version.*try again then.*pompom restart if it starts by itself, or stop pompom serve/,
    );
    expect(asked()).toBe(2);
  });
});

test("a newer server's answer in another shape says this pompom is the one to update; the same version's, or one not named as a release, says only that the form was wrong", async () => {
  // Claude review r2: a newer server was told to wait for an update it had already had.
  const { PROTOCOL, pompomVersion } = await import("@pompom/core");
  const said = async (version: string) => {
    let message = "";
    await withStandIn({ version, protocol: PROTOCOL }, { old: "shape" }, async () => {
      message = (await run("search", "lighthouse", "--vault", SAMPLE, "--json")).json().error
        .message;
    });
    return message;
  };
  const newer = await said("99.0.0");
  expect(newer).toContain(
    `is version 99.0.0, newer than this pompom (version ${pompomVersion()}). Use the pompom that came with it, or update this one.`,
  );
  expect(newer).not.toMatch(/Just after an update/);
  for (const version of [pompomVersion(), "dev"])
    expect(await said(version)).toBe("The server's answer was not in the expected form.");
});

describe("shell completion", () => {
  /** What bash offers after these words, with the script pompom prints. */
  async function offered(words: string[]) {
    const script = join(work, "completion.bash");
    writeFileSync(script, (await run("completion", "bash")).out);
    const r = spawnSync(
      "bash",
      [
        "-c",
        `source "$1"; shift; COMP_WORDS=("$@"); COMP_CWORD=$(($# - 1)); _pompom; printf '%s\\n' "\${COMPREPLY[@]}"`,
        "bash",
        script,
        "pompom",
        ...words,
      ],
      { encoding: "utf8", cwd: work },
    );
    expect(r.error, r.stderr).toBeUndefined();
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.split("\n").filter(Boolean).sort();
  }

  test("offers every command the terminal runs, and no other", async () => {
    const firsts = new Set(
      OFFERED.filter((c) => c.clients.includes("cli")).map((c) => c.name.split(" ")[0]),
    );
    expect(await offered([""])).toEqual([...firsts].sort());
    expect(await offered(["note", ""])).toEqual(
      OFFERED.filter((c) => c.name.startsWith("note ") && c.clients.includes("cli"))
        .map((c) => c.name.split(" ")[1])
        .sort(),
    );
  });

  test("offers a command's own options, with the help's spelling, and folders where one is asked", async () => {
    for (const c of OFFERED.filter((x) => x.clients.includes("cli"))) {
      // The options help lists, each at the start of its line, with its --no- form if it has one.
      const flags = [
        ...(await run(...c.name.split(" "), "--help")).out.matchAll(
          /^ {2}(--[a-z-]+)(?: \(or (--no-[a-z-]+)\))?/gm,
        ),
      ].flatMap((m) => m.slice(1).filter(Boolean) as string[]);
      expect(flags.length, c.name).toBeGreaterThan(3);
      const got = await offered([...c.name.split(" "), "a*", "--"]);
      for (const f of flags) expect(got, `${c.name} ${f}`).toContain(f);
    }
    mkdirSync(join(work, "a folder"), { recursive: true });
    // Bash completes paths in its own syntax, including under Git Bash on Windows.
    const prefix = process.platform === "win32" ? "a f" : join(work, "a f");
    expect(await offered(["search", "--vault", prefix])).toEqual([
      process.platform === "win32" ? "a folder" : join(work, "a folder"),
    ]);
  }, 120000);

  // Some Linux runners have no zsh installed.
  test.skipIf(spawnSync("zsh", ["-f", "-c", "exit 0"]).error?.code === "ENOENT")(
    "zsh offers the same, through its own completion system",
    async () => {
      const script = join(work, "completion.zsh");
      writeFileSync(script, (await run("completion", "zsh")).out);
      // zsh's own parts stood in for: what is offered is printed, and zsh narrows it by what is typed.
      const zsh = (...words: string[]) =>
        spawnSync(
          "zsh",
          [
            "-f",
            "-c",
            'compdef() { :; }; source "$1"; shift; compadd() { while [ "$1" != "--" ]; do shift; done; shift; printf "%s\\n" "$@"; }; _files() { echo "folders $*"; }; words=("$@"); CURRENT=$#; _pompom',
            "zsh",
            script,
            "pompom",
            ...words,
          ],
          { encoding: "utf8" },
        )
          .stdout.split("\n")
          .filter(Boolean);
      expect(zsh("no")).toEqual(expect.arrayContaining(["note", "notes", "notifier"]));
      expect(zsh("note", "").sort()).toEqual((await offered(["note", ""])).sort());
      expect(zsh("search", "a*", "--li")).toContain("--limit");
      expect(zsh("search", "--vault", "")).toEqual(["folders -/"]);
    },
  );
});

// This Mac or Linux installation layout is not used on Windows.
test.skipIf(process.platform === "win32")(
  "started from a version's own folder in Homebrew's Cellar, the service names opt's link instead",
  async () => {
    const { stablePath } = await import("./shell.ts");
    const prefix = join(work, "brew");
    mkdirSync(join(prefix, "opt/pompom/bin"), { recursive: true });
    writeFileSync(join(prefix, "opt/pompom/bin/pompom"), "");
    expect(stablePath(join(prefix, "Cellar/pompom/0.1.0/bin/pompom"))).toBe(
      join(prefix, "opt/pompom/bin/pompom"),
    );
    expect(stablePath(join(prefix, "bin/pompom"))).toBe(join(prefix, "bin/pompom"));
    // No opt link to lead there: left as it is.
    expect(stablePath(join(prefix, "Cellar/other/1/bin/other"))).toBe(
      join(prefix, "Cellar/other/1/bin/other"),
    );
    expect(stablePath(undefined)).toBeUndefined();
  },
);

// This Mac or Linux installation layout is not used on Windows.
test.skipIf(process.platform === "win32")(
  "started from a version's own folder of the install script (Linux or Mac), the service names the current link",
  async () => {
    const { stablePath } = await import("./shell.ts");
    const data = join(work, "share/pompom");
    mkdirSync(join(data, "versions/0.1.0/bin"), { recursive: true });
    writeFileSync(join(data, "versions/0.1.0/bin/pompom"), "");
    expect(stablePath(join(data, "versions/0.1.0/bin/pompom"))).toBe(
      join(data, "versions/0.1.0/bin/pompom"),
    );
    symlinkSync("versions/0.1.0", join(data, "current"));
    expect(stablePath(join(data, "versions/0.1.0/bin/pompom"))).toBe(
      join(data, "current/bin/pompom"),
    );
    // The Mac's folder is Pompom, capitalised.
    const macData = join(work, "Library/Application Support/Pompom");
    mkdirSync(join(macData, "versions/0.1.0/bin"), { recursive: true });
    writeFileSync(join(macData, "versions/0.1.0/bin/pompom"), "");
    symlinkSync("versions/0.1.0", join(macData, "current"));
    expect(stablePath(join(macData, "versions/0.1.0/bin/pompom"))).toBe(
      join(macData, "current/bin/pompom"),
    );
  },
);

test("doctor from the terminal makes no cache, even when asking whether a server runs", async () => {
  const { cacheDirFor } = await import("@pompom/core");
  const { realpathSync } = await import("node:fs");
  const vault = join(work, "doctor-only");
  cpSync(SAMPLE, vault, { recursive: true });
  const r = await run("doctor", "--vault", vault, "--public");
  expect(r.code, r.err).toBe(0);
  expect(existsSync(cacheDirFor(realpathSync(vault)))).toBe(false);
  expect(r.err).not.toContain(work);
});

test("pompom version --check says the version first, and lists the optional parts with --json", async () => {
  const plain = await run("version");
  const checked = await run("version", "--check");
  expect(checked.code, checked.err).toBe(0);
  expect(checked.out.split("\n")[0]).toBe(plain.out.trim());
  const json = JSON.parse((await run("version", "--check", "--json")).out);
  expect(json.version).toBe(plain.out.trim());
  expect(json.optional.map((p: { name: string }) => p.name)).toContain("onnxruntime");
});

test("pompom --version and -V say the version, as pompom version does (found on Fedora)", async () => {
  const plain = await run("version");
  expect(plain.code).toBe(0);
  for (const flag of ["--version", "-V"]) {
    const r = await run(flag);
    expect(r.code, flag).toBe(0);
    expect(r.out, flag).toBe(plain.out);
    expect(r.err, flag).not.toMatch(/Unknown command/);
  }
});

test("code guess says what a block holds, from its argument or from input, and nothing when unsure (docs/code-language-guess-plan.md, section 7)", async () => {
  const diagram = await run(
    "code",
    "guess",
    "flowchart LR\n  a --> b",
    "--vault",
    SAMPLE,
    "--json",
  );
  expect(diagram.code, diagram.err).toBe(0);
  expect(diagram.json()).toEqual({ word: "mermaid", name: "Diagram", by: "mermaid" });
  let out = "";
  let err = "";
  const code = await runCli(
    ["code", "guess", "-", "--vault", SAMPLE],
    { out: (t) => (out += t), err: (t) => (err += t) },
    { cwd: work, stdin: async () => '{\n  "a": [1, 2]\n}\n' },
  );
  expect(code, err).toBe(0);
  expect(out).toContain("JSON (write `json` after the fence)");
  const none = await run("code", "guess", "Just some words.", "--vault", SAMPLE, "--json");
  expect(none.code, none.err).toBe(0);
  expect(none.json()).toEqual({});
  expect((await run("code", "guess", "Just some words.", "--vault", SAMPLE)).out).toContain(
    "No guess.",
  );
});
