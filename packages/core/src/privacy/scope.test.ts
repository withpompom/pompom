// Every command the terminal may run without the grant, on two vaults that differ only in hidden
// notes: the output must be exactly the same, as if the hidden notes were not there.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SAMPLE_VAULT } from "../../test/sample.ts";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { CommandError } from "../commands/registry.ts";
import { unsafe } from "../files/fresh.ts";
import { readDates } from "../graph/dates.ts";
import { type PastDay, PastGraph } from "../graph/past.ts";
import { privateDatabase } from "../platform/private.ts";
import { matchesInNote, matchingNotes, search } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { reminderKeys } from "../tasks/reminders.ts";
import { addTask } from "../tasks/task-writes.ts";
import { readTasks } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { Scope } from "./scope.ts";
import { publicOnly, shadowedLinks } from "./shadow.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

const dir = mkdtempSync(join(tmpdir(), "pompom-scope-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const NOW = Date.UTC(2026, 9, 8, 9);

function vault(name: string, hidden: boolean) {
  const root = join(dir, name);
  cpSync(SAMPLE_VAULT, root, { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  // In both: a public note that points at something private in the second vault.
  put(
    "Pointer.md",
    "# Pointer\n\nSee [[Secret plan]] and [[Secret plan#Steps]].\n\n![[Secret plan]]\n\nAlso [[World models]].\n\nThen [[Target]], [[Secret plan#Missing]] and ![[Target]].\n",
  );
  // A public note whose name a private note shares (Codex, 13B review, finding 10).
  put("Topics/Target.md", "# Target\n\nThe public target.\n");
  put("Daily/2026-10-02.md", "A public day. [[World models]]\n");
  if (hidden) {
    put(
      "Private/Secret plan.md",
      "# Secret plan\n\n## Steps\n\nWorld models, quietly. [[World models]] [[Pointer]]\n\n![[hidden.png]]\n",
    );
    put("Attachments/hidden.png", "PNG");
    put("Daily/2026-10-03.md", "A private day. #health [[World models]]\n");
    put("Health notes.md", "Pointer and World models, sleep. #health/sleep [[Pointer]]\n");
    put("Broken.md", "---\ntags: [health\n---\nWorld models Pointer [[Pointer]]\n");
    // Closer to the root, so the index prefers it for [[Target]].
    put("Target.md", "# Target\n\nSECRET target. #health\n");
  }
  // The same file times in both vaults, so only the hidden notes differ.
  const stamp = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) stamp(p);
      else if (e.isFile()) utimesSync(p, NOW / 1000, NOW / 1000);
    }
  };
  stamp(root);
  const v = new Vault(root);
  const index = new SearchIndex(v, join(dir, `${name}-cache`));
  index.sync();
  return { v, index };
}

const a = vault("plain", false);
const b = vault("hidden", true);

/** Run a command's scoped version on a vault, as the CLI without a grant would. */
async function scoped(on: typeof a, name: string, input: Record<string, unknown>) {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command?.scoped) throw new Error(`${name} has no scoped version`);
  try {
    return await command.scoped(
      { scope: new Scope(on.index, on.v), now: NOW },
      command.input.parse(input),
    );
  } catch (error) {
    return { error: (error as Error).message };
  }
}

const CASES: [string, Record<string, unknown>][] = [
  ["search", { query: "world models" }],
  ["search", { query: "pointer" }],
  ["search", { query: "secret plan" }],
  ["search", { query: "world", inside: "Pointer.md" }],
  ["search", { query: "world", inside: "Private/Secret plan.md" }],
  ["notes", { limit: 1000 }],
  ["emoji recent", {}],
  ["notes", { limit: 1000, folder: "Daily" }],
  ["graph", {}],
  ["graph map", {}],
  ["graph topics", {}],
  ["graph around", { note: "Pointer" }],
  ["graph around", { note: "Secret plan" }],
  ["graph filter", { text: "world models" }],
  ["graph ways", {}],
  ["graph summary", { note: "Pointer" }],
  ["graph summary", { note: "Secret plan" }],
  ["graph why", { a: "Pointer", b: "World models" }],
  ["graph why", { a: "Pointer", b: "Secret plan" }],
  ["graph print", {}],
  ["files list", {}],
  ["folder view", { path: "" }],
  ["folder view", { path: "Private" }],
  ["pins", {}],
  ["links", { note: "Pointer" }],
  ["links", { note: "Target" }],
  ["links", { note: "Topics/Target.md" }],
  ["search", { query: "target" }],
  ["render", { note: "Target" }],
  ["links", { note: "World models", limit: 5000 }],
  ["links", { note: "Secret plan" }],
  ["links", { note: "Private/Secret plan.md" }],
  ["render", { note: "Pointer" }],
  ["render", { note: "Pointer", target: "app" }],
  ["render", { note: "Secret plan" }],
  ["daily list", { month: "2026-10" }],
  ["daily show", { date: "2026-10-03" }],
  ["daily show", { date: "2026-10-02" }],
  ["note find", { note: "Pointer", find: "world" }],
  ["note find", { note: "Target", find: "target" }],
  ["note find", { note: "Secret plan", find: "world" }],
  ["note find", { note: "Private/Secret plan.md", find: "world", pattern: true }],
];

describe("the terminal without the grant", () => {
  it("accounts for every scoped or guest command in the registry", () => {
    // These need their real model, history, writer or client boundary, beyond the paired vaults.
    const elsewhere: Record<string, string> = {
      "graph at": "commands/graph-past-commands.test.ts: past notes checked for outside routes",
      "graph changes": "commands/graph-past-commands.test.ts: private and deleted notes hidden",
      "graph history": "commands/graph-past-commands.test.ts: scoped history",
      "calls list": "privacy/egress.test.ts: the scoped call log has no receipts",
      "link mention":
        "commands/link-mention.test.ts: refused for a client without the grant, which is never offered a place to link",
      "picture outline":
        "capture/read/picture-job.test.ts: a restricted audience's outline only over a public picture",
      "capture submit":
        "server/capture-submit.test.ts and server.test.ts: a program may submit only, answered with an id, never a capture's words",
      "capture list":
        "capture/lifecycle.test.ts and cli/capture.test.ts: only captures checked and found clear, the rest counted",
      "capture show":
        "capture/lifecycle.test.ts and cli/capture.test.ts: a capture not checked clear answered as no capture",
      "capture picture":
        "capture/preview.test.ts and cli/capture.test.ts: a picture is never clear for all, so no capture",
      ask: "models/ask.test.ts: private passages refused before a model call",
      recent:
        "commands/at-hand-recent.test.ts: no private note, interrupted change or filing passage for the terminal without Private access",
      "at-hand":
        "commands/at-hand-tab.test.ts: no private pin, Next, Recent or Carry on; a private daily note's links not read; a hidden note in front as a missing one",
      "recent next":
        "commands/at-hand-recent.test.ts: a private note answered as a missing one, private notes left out",
      "ask list": "commands/ask-thread-commands.test.ts: terminal titles only of public threads",
      context: "models/context.test.ts: private sources and second-hand text",
      handover:
        "models/handover.test.ts: links reaching no public note as (a note left out), private and missing alike; nothing added that is private, nothing said of private notes",
      "client connect": "privacy/clients.test.ts: approval required before any note is read",
      "note read": "privacy/clients.test.ts: private text withheld at hand-over",
      "note files":
        "commands/note-files-command.test.ts: a private note refused as a missing one, private files and users left out, judged by the bytes now",
      guide:
        "privacy/clients.test.ts: no note data, the same answer whatever notes are hidden, the client's own tools only",
      "note search":
        "privacy/client-search.test.ts: private notes and passages never in a client's results",
      "note add": "commands/connect-app-commands.test.ts: public reads and app-owned notes",
      "properties keys":
        "commands/fact-commands.test.ts: a private note's keys kept from a public note and from a restricted caller",
      "properties values":
        "commands/fact-commands.test.ts: a private note's values kept from a public note and from a restricted caller",
      "tags list":
        "commands/fact-commands.test.ts: a restricted caller told only public notes' tags, never private tags",
      "spell abbreviations":
        "commands/abbreviations.test.ts: a private note's abbreviations kept from a public note and from a restricted caller",
      "spell check":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "spell complete":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "spell fix":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "spell pinyin":
        "commands/pinyin-commands.test.ts: a restricted caller told nothing; a public note given only public notes' terms",
      "spell slips":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "spell suggest":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "spell words":
        "commands/spell-commands.test.ts: restricted callers told from public notes only",
      "trash list":
        "commands/trash-commands.test.ts: the terminal without the Private grant sees only entries public when deleted and public now",
      "trash search":
        "files/trash-index.test.ts: private entries absent from every scoped answer, judged under today's policy",
      "trash show":
        "files/trash-index.test.ts: a private deletion or entry answered exactly as one not there",
      today: "tasks/tasks.test.ts: scoped daily tasks",
      "task add": "tasks/tasks.test.ts: restricted task writes",
      "task tick": "tasks/tasks.test.ts: restricted task writes",
      "task move": "tasks/tasks.test.ts: restricted task writes",
      "task move all": "tasks/tasks.test.ts: restricted multi-note writes",
      "task skip":
        "tasks/repeat-complete.test.ts: skip and stop-repeat: a restricted caller is refused in a private note",
      "task stop-repeat":
        "tasks/repeat-complete.test.ts: skip and stop-repeat: a restricted caller is refused in a private note",
      "task change-repeat":
        "tasks/repeat-change.test.ts: refused for a restricted caller in a private note",
      reminders: "tasks/reminders.test.ts: private reminders",
      "pin add":
        "files/pin-order.test.ts: public pins only, pompom.yaml alone, a hidden path answered as a missing one",
      "pin remove":
        "files/pin-order.test.ts: public pins only, pompom.yaml alone, a hidden path answered as a missing one",
      "pin move":
        "files/pin-order.test.ts: the public run alone, the same answers whether private pins exist or not",
      "reminder open": "requires live reminder state; paired vaults do not exercise this route",
      "emoji search":
        "commands/emoji-commands.test.ts: static, from the bundled table; reads no note",
      "emoji list":
        "commands/emoji-commands.test.ts: static, from the bundled table; reads no note",
      "code guess":
        "markdown/code-guess.test.ts: reads no note (noNoteData), only the text it is given",
      "table private-hint":
        "commands/table-private.test.ts: the Private grant matrix, including a newly tagged note",
      "table kinds":
        "commands/table-read-commands.test.ts: the Private grant matrix; a note gone private since the index read it",
      "table show":
        "commands/table-read-commands.test.ts: the Private grant matrix; a note gone private since the index read it",
      "table sum":
        "commands/table-read-commands.test.ts: the Private grant matrix; a note gone private since the index read it",
      "table values":
        "commands/table-read-commands.test.ts: the Private grant matrix; a note gone private since the index read it",
      "table rows":
        "commands/table-read-commands.test.ts: the Private grant matrix; a note gone private since the index read it",
      "tables list":
        "commands/table-read-commands.test.ts: private notes left out and said to be; a note gone private since the index read it",
    };
    const covered = new Set([...CASES.map(([name]) => name), ...Object.keys(elsewhere)]);
    const exposed = COMMANDS.filter((c) => c.scoped || c.guest).map((c) => c.name);
    expect([...covered].sort()).toEqual(exposed.sort());
  });

  it("gives exactly the same output whether or not hidden notes exist", async () => {
    for (const [name, input] of CASES) {
      const x = await scoped(a, name, input);
      const y = await scoped(b, name, input);
      expect(JSON.stringify(y), `${name} ${JSON.stringify(input)}`).toBe(JSON.stringify(x));
    }
  });

  it("still shows what it may: the comparison is not empty", async () => {
    const links = (await scoped(b, "links", { note: "Pointer" })) as {
      outgoing: { raw: string; status: string; to: string | null }[];
    };
    expect(links.outgoing.find((l) => l.raw === "World models")?.status).toBe("ok");
    expect(links.outgoing.find((l) => l.raw === "Secret plan")?.status).toBe("broken");
    // The private Target is closer, but the public one takes the link here, as if the other did not exist.
    const target = (links.outgoing as { raw: string; to: string | null }[]).find(
      (l) => l.raw === "Target",
    );
    expect(target?.to).toBe("Topics/Target.md");
    expect(b.index.resolver().resolveTarget("Target", "Pointer.md", false).to).toBe("Target.md");
    const days = (await scoped(b, "daily list", { month: "2026-10" })) as { days: string[] };
    expect(days.days).toContain("2026-10-02");
    expect(days.days).not.toContain("2026-10-03");
  });
});

describe("the bytes read decide, not an index that has not caught up", () => {
  it("a note made private after the last index renders as missing", async () => {
    const v = vault("stale", false);
    // Edited after indexing: the index still thinks it is public.
    writeFileSync(join(v.v.root, "Pointer.md"), "# Pointer\n\nSECRET-LATE words. #health\n");
    const out = (await scoped(v, "render", { note: "Pointer" })) as {
      error?: string;
      html?: string;
    };
    expect(out.error).toMatch(/No note called/);
    expect(JSON.stringify(out)).not.toMatch(/SECRET/);
  });
  it("a search finds no note made private after the last index, its passage never shown, and says some were left out (Codex review of daily search)", async () => {
    const v = vault("stale-search", false);
    writeFileSync(join(v.v.root, "Pointer.md"), "# Pointer\n\nSECRET-LATE words. #health\n");
    const scope = new Scope(v.index, v.v);
    const found = scope.search("pointer", { limit: 10 });
    expect(found.map((r) => r.path)).not.toContain("Pointer.md");
    expect(JSON.stringify(found)).not.toMatch(/SECRET/);
    expect(scope.leftOut).toBe(true);
  });
  it("a folder swapped for a link into Private after the last index shows nothing from there (Codex review, 8 November 2026)", () => {
    const w = site("link-into-private", {
      "Topics/Night.md": "# Night\n\nPlain public words.\n",
      "Private/Diary/Night.md": "# Night\n\nSECRET-LINKED words.\n",
    });
    const scope = w.scope();
    rmSync(join(w.root, "Topics"), { recursive: true });
    symlinkSync(join(w.root, "Private", "Diary"), join(w.root, "Topics"), "junction");
    // A note read by itself, as a page shows it.
    expect(refusal(() => scope.render("Topics/Night.md", HREFS)).code).toBe("not_found");
    // And the check just before a page leaves takes the note out too.
    expect(unsafe(w.index, w.v, ["Topics/Night.md"]).has("Topics/Night.md")).toBe(true);
    const found = scope.search("night", { limit: 10 });
    expect(found.map((r) => r.path)).not.toContain("Topics/Night.md");
    expect(JSON.stringify(found)).not.toMatch(/SECRET/);
    // Bringing the index up to date drops the path, and never takes the private words in under it.
    const rows = w.index.db.prepare("select path from notes where path like 'Topics/%'").all();
    expect(rows).toEqual([]);
    w.index.syncPaths(["Topics/Night.md"]);
    expect(w.index.db.prepare("select path from notes where path like 'Topics/%'").all()).toEqual(
      [],
    );
    // And a swap after the path was listed: the read itself refuses.
    const through = vi.spyOn(w.v, "throughLink").mockReturnValue(false);
    w.index.syncPaths(["Topics/Night.md"]);
    through.mockRestore();
    expect(w.index.db.prepare("select path from notes where path like 'Topics/%'").all()).toEqual(
      [],
    );
  });
  it("what a page embeds through a folder swapped for a link into Private is withheld (review of private-link-read)", async () => {
    const w = site("embed-through-link", {
      "Shown.md": "# Shown\n\n![[Topics/Night]]\n",
      "Topics/Night.md": "# Night\n\nPlain public words.\n",
      "Private/Diary/Night.md": "# Night\n\nSECRET-LINKED words.\n",
    });
    const scope = w.scope();
    rmSync(join(w.root, "Topics"), { recursive: true });
    symlinkSync(join(w.root, "Private", "Diary"), join(w.root, "Topics"), "junction");
    expect(JSON.stringify(scope.render("Shown.md", HREFS))).not.toMatch(/SECRET/);
    const command = COMMANDS.find((c) => c.name === "render");
    if (!command) throw new Error("no render command");
    const ctx = new Context({ index: w.index, now: NOW });
    const page = await command.run(
      ctx,
      command.input.parse({ note: "Shown.md", target: "export" }),
    );
    expect(JSON.stringify(page)).not.toMatch(/SECRET/);
  });
  it("a search whose results were deleted meanwhile says nothing was left out for privacy", () => {
    const w = site("deleted-search", {
      "Daily/2026-10-24.md": "October words.\n",
      "Daily/2026-10-23.md": "October words.\n",
      "Plain.md": "Nothing here.\n",
    });
    for (const d of ["2026-10-24", "2026-10-23"]) rmSync(join(w.root, "Daily", `${d}.md`));
    const scope = w.scope();
    expect(scope.search("Oct", { limit: 1 })).toEqual([]);
    // Two deletions: the first brought up to date, the second found by the second check.
    expect(scope.leftOut).toBe(false);
  });
  it("unsaved text cannot make a private note look public, and a private tag typed counts", async () => {
    const command = COMMANDS.find((c) => c.name === "render");
    if (!command) throw new Error("no render command");
    const ctx = new Context({ index: b.index, now: NOW });
    const run = async (note: string, text: string) =>
      (
        (await command.run(ctx, command.input.parse({ note, target: "app", text }))) as {
          meta: { private: boolean };
        }
      ).meta.private;
    // Target.md carries #health: its tag taken out in the editor, it is still private.
    expect(await run("Target.md", "# Target\n\nThe tag taken out.\n")).toBe(true);
    // A public note with a private tag just typed is private.
    expect(await run("Pointer.md", "# Pointer\n\nNow about sleep. #health\n")).toBe(true);
    // And a public note stays public.
    expect(await run("Pointer.md", "# Pointer\n\nStill public.\n")).toBe(false);
  });
  it("unsaved text is never rendered for the terminal without the grant: an embed could pull in a private note", async () => {
    const v = vault("unsaved", false);
    const out = (await scoped(v, "render", {
      note: "Pointer",
      target: "app",
      text: "![[Secret plan]]\n",
    })) as { error?: string; html?: string };
    expect(out.error).toMatch(/Pompom's own screens/);
    expect(out.html).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// What mutation testing found unguarded. Each test names the behaviour a caller can see; none
// compares two vaults, so a fault that shows the same in both cannot hide.

/** A small vault of the given files, indexed, with a way to make a scope on it and to change it. */
function site(
  name: string,
  files: Record<string, string>,
  o: { yaml?: string; mtimes?: Record<string, number> } = {},
) {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  put("pompom.yaml", o.yaml ?? "version: 1\nprivate_tags: [health]\n");
  for (const [p, t] of Object.entries(files)) put(p, t);
  for (const [p, s] of Object.entries(o.mtimes ?? {})) utimesSync(join(root, p), s, s);
  const v = new Vault(root);
  const index = new SearchIndex(v, join(dir, `${name}-cache`));
  index.sync();
  return { root, v, index, put, scope: () => new Scope(index, v) };
}

/** The error a call refuses with. */
function refusal(run: () => unknown): CommandError {
  try {
    run();
  } catch (error) {
    return error as CommandError;
  }
  throw new Error("expected a refusal");
}

const HREFS = {
  noteHref: (p: string) => `/n/${p}`,
  fileHref: (p: string) => `/f/${p}`,
  tagHref: (t: string) => `/t/${t}`,
  mermaid: "code" as const,
};

const T0 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const at = (day: number) => T0 + day * DAY;
const contexts: Context[] = [];
afterAll(() => {
  for (const c of contexts) c.close();
});

/** A vault with git history, read the way the time slider reads it. */
function timeline(name: string) {
  const root = join(dir, name);
  const cache = join(dir, `${name}-cache`);
  mkdirSync(root, { recursive: true });
  const git = (args: string[], when = T0) => {
    const date = `@${Math.floor(when / 1000)} +0000`;
    const r = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GIT_AUTHOR_NAME: "you",
        GIT_AUTHOR_EMAIL: "a@pompom.invalid",
        GIT_COMMITTER_NAME: "Pompom",
        GIT_COMMITTER_EMAIL: "c@pompom.invalid",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  git(["init", "-q", "-b", "main"]);
  const ctx = new Context({ vault: root, cacheDir: cache, now: at(400) });
  contexts.push(ctx);
  const commit = async (day: number) => {
    git(["add", "-A"], at(day));
    git(["commit", "-q", "--allow-empty", "-m", `day ${day}`], at(day));
    await ctx.history().privacy.recordNow(git(["rev-parse", "HEAD"]));
  };
  const hidden = () => {
    const index = ctx.index();
    const rows = index.db.prepare("select path from notes").all() as { path: string }[];
    return new Set(rows.map((r) => r.path).filter((p) => index.privacyOf(p) !== "public"));
  };
  /** Bring the index and the past graph up to the branch. */
  const read = async () => {
    ctx.index().sync();
    const pg = new PastGraph(cache);
    try {
      await pg.sync(ctx.history(), { hidden, now: at(400) });
    } finally {
      pg.close();
    }
  };
  return {
    root,
    cache,
    put,
    git,
    commit,
    read,
    scope: () => new Scope(ctx.index(), ctx.vault()),
    ctx,
  };
}

describe("what mutation testing found unguarded", () => {
  describe("which notes a scope shows", () => {
    const s = site("shows", {
      "Pub.md": "# Pub\n",
      "Alias.md": "---\naliases: [Nick]\n---\n# Alias\n",
      "Tagged.md": "Sleep. #health\n",
      "Private/Vault.md": "# Vault\n",
      "Broken.md": "---\ntags: [health\n---\nbody\n",
      "Daily/2026-10-02.md": "# A public day\n",
      "Daily/2026-10-03.md": "A private day. #health\n",
    });

    it("starts with nothing left out and shows a public note without noting anything", () => {
      const scope = s.scope();
      expect(scope.leftOut).toBe(false);
      expect(scope.shows("Pub.md")).toBe(true);
      expect(scope.leftOut).toBe(false);
    });

    it("hides a private or unknown note and notes that something was left out", () => {
      expect(s.index.privacyOf("Broken.md")).toBe("unknown");
      for (const path of ["Tagged.md", "Private/Vault.md", "Broken.md"]) {
        const scope = s.scope();
        expect(scope.shows(path), path).toBe(false);
        expect(scope.leftOut, path).toBe(true);
      }
    });

    it("treats a path the index does not know as not there, noting nothing left out", () => {
      const scope = s.scope();
      expect(scope.shows("Nothing.md")).toBe(false);
      expect(scope.leftOut).toBe(false);
    });

    it("answers a hidden name exactly as a missing one", () => {
      for (const name of ["Tagged", "Private/Vault", "Broken", "Nobody"]) {
        const error = refusal(() => s.scope().findNote(name));
        expect(error, name).toBeInstanceOf(CommandError);
        expect(error.code, name).toBe("not_found");
        expect(error.message, name).toBe(`No note called "${name}".`);
      }
    });

    it("finds a shown note by its path, its name or an alias", () => {
      const scope = s.scope();
      expect(scope.findNote("Pub.md")).toMatchObject({ path: "Pub.md", title: "Pub", aliases: [] });
      expect(scope.findNote("Pub").path).toBe("Pub.md");
      expect(scope.findNote("Nick")).toMatchObject({ path: "Alias.md", aliases: ["Nick"] });
    });

    it("says a day's note exists only when it exists and may be shown", () => {
      const scope = s.scope();
      expect(scope.dailyExists("Daily/2026-10-02.md")).toBe(true);
      expect(scope.dailyExists("Daily/2026-10-03.md")).toBe(false);
      expect(scope.dailyExists("Daily/2026-10-09.md")).toBe(false);
    });

    it("counts a file set aside by an unfinished change as unknown as soon as a scope is made", () => {
      const held = site("held", { "Pub.md": "# Pub\n", "Other.md": "# Other\n" });
      expect(held.scope().shows("Pub.md")).toBe(true);
      // What a crash leaves in the records: a change waiting for the user, with Pub.md in it.
      const records = new Database(privateDatabase(join(dir, "held-cache", "records.db")));
      records.exec(
        `create table changes(id integer primary key, kind text, author text, reason text, state text, at integer);
         create table change_ops(change_id integer, seq integer, op text, path text, to_path text);
         insert into changes values (900, 'edit', 'you', 'Edited', 'needs-you', 1);
         insert into change_ops values (900, 0, 'write', 'Pub.md', null);`,
      );
      records.close();
      const scope = held.scope();
      expect(scope.shows("Pub.md")).toBe(false);
      expect(scope.shows("Other.md")).toBe(true);
      expect(scope.notes({ limit: 10 }).notes.map((n) => n.path)).toEqual(["Other.md"]);
    });
  });

  describe("daily notes", () => {
    // Made newest first, so the folder is not read back in order by luck.
    const s = site("daily", {
      "Daily/2026-10-30.md": "# Thirtieth\n",
      "Daily/2026-10-20.md": "# Twentieth\n",
      "Daily/2026-10-15.md": "# Fifteenth\n",
      "Daily/2026-10-09.md": "# Ninth\n",
      "Daily/2026-10-03.md": "A private day. #health\n",
      "Daily/2026-10-02.md": "# Second\n",
      "Daily/2026-11-01.md": "# Another month\n",
      "Daily/notes.md": "# Not a day\n",
      "Daily/2026-10-1234-56-78.md": "# Not a day either\n",
      "Daily/2026-10-07.md.md": "# Not a day name\n",
    });

    it("lists the shown days of a month in order, and only real day names", () => {
      expect(s.scope().dailyDays("2026-10")).toEqual([
        "2026-10-02",
        "2026-10-09",
        "2026-10-15",
        "2026-10-20",
        "2026-10-30",
      ]);
      expect(s.scope().dailyDays("2026-11")).toEqual(["2026-11-01"]);
      expect(s.scope().dailyDays("2026-12")).toEqual([]);
    });

    it("lists no days for a vault with no Daily folder", () => {
      expect(site("no-daily", { "Pub.md": "# Pub\n" }).scope().dailyDays("2026-10")).toEqual([]);
    });
  });

  describe("tasks", () => {
    const todo =
      "# Todo\n\n- [ ] Plain task\n- [ ] Dated [[2026-10-12]] task\n- [ ] Hidden date [[2026-10-14]] task\n- [x] Done task\n";
    const files = {
      "Daily/2026-10-12.md": "# Day\n",
      "Daily/2026-10-14.md": "Private day. #health\n",
      "Todo.md": todo,
      "Another.md": "- [ ] Another\n",
      "Private/Vault.md": "- [ ] Private task\n",
      "Tagged.md": "- [ ] Tagged task #health\n",
    };

    it("lists the tasks of shown notes with the note's hash and each task's reminder key", () => {
      const found = site("tasks", files).scope().tasks();
      expect(found.map((t) => [t.path, t.line, t.text, t.day])).toEqual([
        ["Another.md", 1, "Another", undefined],
        ["Todo.md", 3, "Plain task", undefined],
        ["Todo.md", 4, "Dated 2026-10-12 task", "2026-10-12"],
        ["Todo.md", 5, "Hidden date 2026-10-14 task", "2026-10-14"],
        ["Todo.md", 6, "Done task", undefined],
      ]);
      const mine = found.filter((t) => t.path === "Todo.md");
      for (const t of mine) expect(t.hash).toBe(sha256(Buffer.from(todo, "utf8")));
      const parsed = readTasks("Todo.md", todo, (l) =>
        l.target === "2026-10-12" ? "Daily/2026-10-12.md" : undefined,
      );
      const keys = reminderKeys("Todo.md", todo, parsed);
      expect(mine.map((t) => t.key)).toEqual(parsed.map((t) => keys.get(t)));
      expect(new Set(mine.map((t) => t.key)).size).toBe(4);
    });

    it("lets no hidden note date a task or change a list", () => {
      const found = site("tasks-hidden", files).scope().tasks();
      expect(JSON.stringify(found)).not.toMatch(/Private task|Tagged task/);
      // The date is the link's own words (19 December 2026): the same with the hidden day's note, with
      // a hidden note of that name elsewhere, and with none.
      const { "Daily/2026-10-14.md": _hidden, ...without } = files;
      expect(site("tasks-no-day", without).scope().tasks()).toEqual(found);
      const elsewhere = { ...without, "Private/2026-10-14.md": "# Trip\n" };
      expect(site("tasks-elsewhere", elsewhere).scope().tasks()).toEqual(found);
    });

    it("reads each note as it is now: a note made private since indexing is left out", () => {
      const s = site("tasks-stale", { ...files, "Late.md": "- [ ] Late task\n" });
      s.put("Late.md", "- [ ] Late task #health\n");
      const found = s.scope().tasks();
      expect(found.map((t) => t.path)).not.toContain("Late.md");
      expect(JSON.stringify(found)).not.toMatch(/Late task/);
    });

    it("notes it when a note made private since indexing is left out, though nothing else is hidden", () => {
      const s = site("tasks-late", {
        "Late.md": "- [ ] Late task\n",
        "Pub.md": "- [ ] Pub task\n",
      });
      expect(
        s
          .scope()
          .tasks()
          .map((t) => t.path),
      ).toEqual(["Late.md", "Pub.md"]);
      const clean = s.scope();
      clean.tasks();
      expect(clean.leftOut).toBe(false);
      s.put("Late.md", "- [ ] Late task #health\n");
      const scope = s.scope();
      expect(scope.tasks().map((t) => t.path)).toEqual(["Pub.md"]);
      expect(scope.leftOut).toBe(true);
    });

    it("skips a note whose file has gone since indexing, without failing or saying it was hidden", () => {
      const s = site("tasks-gone", {
        "Gone.md": "- [ ] Gone task\n",
        "Pub.md": "- [ ] Pub task\n",
      });
      rmSync(join(s.root, "Gone.md"));
      const scope = s.scope();
      expect(scope.tasks().map((t) => t.path)).toEqual(["Pub.md"]);
      expect(scope.leftOut).toBe(false);
    });
  });

  describe("links, backlinks and mentions", () => {
    // A private Target.md sits at the root, so the index gives every [[Target]] to it; to a reader
    // who cannot see it, those links reach Topics/Target.md.
    const t = site("links-target", {
      "Target.md": "# Target\n\nSECRET target. #health\n",
      "Topics/Target.md": "# Target\n\n## Steps\n\nThe public target.\n",
      "A.md":
        "# A\n\nShadow one [[Target]].\n\nSkip.\n\nSkip.\n\nDirect [[Topics/Target]].\n\nSkip.\n\nSkip.\n\nShadow two [[Target]].\n",
      "B.md": "# B\n\nB links [[Topics/Target]].\n",
      "Z.md": "# Z\n\n\n\nZ links [[Topics/Target]].\n",
      "M.md": "[[Target]] from M.\n",
      "Bad.md": "# Bad\n\nBroken anchor [[Target#Nope]].\n",
      "P.md": "---\naliases: [Zed]\n---\n# P\n\nSelf [[Zed]].\n",
      "Zed.md": "# Zed\n\nHidden. #health\n",
    });
    const back = (limit: number) =>
      t
        .scope()
        .links("Topics/Target.md", { limit, mentions: false })
        .backlinks.map((b) => `${b.from}:${b.line}`);

    it("lists backlinks in path and line order, direct and reaching through a hidden namesake", () => {
      const out = t.scope().links("Topics/Target.md", { limit: 100, mentions: false });
      expect(out.backlinks.map((b) => [b.from, b.line, b.text])).toEqual([
        ["A.md", 3, "Shadow one Target."],
        ["A.md", 9, "Direct Topics/Target."],
        ["A.md", 15, "Shadow two Target."],
        ["B.md", 3, "B links Topics/Target."],
        ["M.md", 1, "Target from M."],
        ["Z.md", 5, "Z links Topics/Target."],
      ]);
      expect(out.backlinkCount).toBe(6);
      expect(JSON.stringify(out)).not.toMatch(/SECRET/);
    });

    it("cuts the backlinks at the limit after ordering, and still counts all of them", () => {
      expect(back(3)).toEqual(["A.md:3", "A.md:9", "A.md:15"]);
      const out = t.scope().links("Topics/Target.md", { limit: 3, mentions: false });
      expect(out.backlinkCount).toBe(6);
    });

    it("does not count a link to a missing heading, or a note's link to itself, as a backlink", () => {
      expect(back(100)).not.toContain("Bad.md:3");
      const p = t.scope().links("P", { limit: 100, mentions: false });
      expect(p.backlinks).toEqual([]);
      expect(p.backlinkCount).toBe(0);
      expect(p.outgoing).toEqual([{ raw: "Zed", to: "P.md", status: "ok", embed: false, line: 6 }]);
    });

    const hub = site("links-hub", {
      "Hub.md":
        "---\naliases: [Centre]\n---\n# Hub\n\nIntro.\n\nThis hub is the centre of it.\n\n## Section\n\nWords. ^para\n\n### Sub\n\nDeep.\n",
      "Embedder.md":
        "# Embedder\n\n![[Hub]]\n\n![[Hub#^para]]\n\n![[Hub#Section]]\n\n![[Hub#Section#Sub|my alias]]\n",
      "Prop.md": '---\nrelated: "[[Hub]]"\n---\n\nBody.\n',
      "Head.md": "# See [[Hub]]\n",
      "Plain.md": "# Plain\n\nFirst para.\n\nAbout the [[Hub]] here.\n",
      "Out.md":
        "# Out\n\n[[Plain]] and [[Plain#Missing heading]] and ![[Plain]].\n\n[[Nobody]] and [[Private/Vault note]] and [[Fig.md.png]] and [[secret.png]] and [[Plain#^nope]].\n",
      "Files/Fig.md.png": "PNG",
      "Private/secret.png": "PNG",
      "Private/Vault note.md": "# Vault note\n",
      "Apple.md": "# Apple\n\nOnly the Centre is named here.\n",
      "Mention1.md":
        "# Mention one\n\nWe talked about the hub on Monday.\n\nUnrelated paragraph here.\n\nThe Centre again.\n",
      "Zebra.md": "# Zebra\n\nThe hub, once.\n\nThe hub, twice.\n",
      "Private/Secret mention.md": "The hub is secret.\n",
      "Tagged.md": "hub secret #health\n",
    });

    it("says in words what each kind of backlink is", () => {
      const out = hub.scope().links("Hub", { limit: 100, mentions: false });
      expect(out.backlinks.map((b) => [b.from, b.line, b.embed, b.text])).toEqual([
        ["Embedder.md", 3, true, "Embeds this note"],
        ["Embedder.md", 5, true, "Embeds a paragraph from this note"],
        ["Embedder.md", 7, true, 'Embeds the section "Section"'],
        ["Embedder.md", 9, true, 'Embeds the section "Sub"'],
        ["Head.md", 1, false, ""],
        ["Plain.md", 5, false, "About the Hub here."],
        ["Prop.md", 1, false, "In its properties: Hub"],
      ]);
      expect(out.backlinkCount).toBe(7);
      expect(out.unlinked).toEqual([]);
    });

    it("gives each link out with its status, reason, line and whether it embeds", () => {
      const out = hub.scope().links("Out", { limit: 100, mentions: false });
      const missing = { to: null, status: "broken", reason: "no such note or file", embed: false };
      expect(out.outgoing).toEqual([
        { raw: "Plain", to: "Plain.md", status: "ok", embed: false, line: 3 },
        {
          raw: "Plain#Missing heading",
          to: "Plain.md",
          status: "broken",
          reason: 'no heading "Missing heading"',
          embed: false,
          line: 3,
        },
        { raw: "Plain", to: "Plain.md", status: "ok", embed: true, line: 3 },
        { raw: "Nobody", ...missing, line: 5 },
        // A hidden note and a hidden picture read exactly as a note that is not there.
        { raw: "Private/Vault note", ...missing, line: 5 },
        // A shown picture whose name has ".md" in it is still a picture, and shown.
        { raw: "Fig.md.png", to: "Files/Fig.md.png", status: "ok", embed: false, line: 5 },
        { raw: "secret.png", ...missing, line: 5 },
        {
          raw: "Plain#^nope",
          to: "Plain.md",
          status: "broken",
          reason: "no block ^nope",
          embed: false,
          line: 5,
        },
      ]);
    });

    it("finds unlinked mentions by title and by alias, in path order, from shown notes only", () => {
      const out = hub.scope().links("Hub", { limit: 100, mentions: true });
      // Not Hub itself, not notes that already link to it, and none of the hidden ones.
      // Link is the user's own action: no place to act on goes to a client without the grant.
      for (const u of out.unlinked) expect(u.at ?? u.hash ?? u.line).toBeUndefined();
      expect(out.unlinked).toEqual([
        { from: "Apple.md", text: "Only the Centre is named here." },
        { from: "Mention1.md", text: "We talked about the hub on Monday." },
        { from: "Mention1.md", text: "The Centre again." },
        { from: "Zebra.md", text: "The hub, once." },
        { from: "Zebra.md", text: "The hub, twice." },
      ]);
      expect(JSON.stringify(out)).not.toMatch(/secret/);
    });

    it("looks for mentions only when asked", () => {
      expect(hub.scope().links("Hub", { limit: 100, mentions: false }).unlinked).toEqual([]);
    });

    it("is not crowded out of the mentions by hidden notes that name it more strongly", () => {
      const files: Record<string, string> = {
        "Hub.md": "# Hub\n",
        "Late.md":
          "# Late\n\nA long note with plenty of ordinary words around it, and the hub named once in the middle of all this prose.\n",
      };
      for (let i = 0; i < 310; i++)
        files[`Private/Hub ${String(i).padStart(3, "0")}.md`] = "# Hub\n\nhub hub hub\n";
      const s = site("links-crowd", files);
      // Without the filter before the cut, the three hundred strongest matches are all hidden.
      const late = (
        s.index.db.prepare("select id from notes where path = ?").get("Late.md") as { id: number }
      ).id;
      expect(matchingNotes(s.index, '"Hub"', 300)).not.toContain(late);
      const out = s.scope().links("Hub", { limit: 10, mentions: true });
      expect(out.unlinked.map((u) => u.from)).toEqual(["Late.md"]);
    });
  });

  describe("backlinks from a source gone private since the index read it (Desk, 24 November 2026)", () => {
    it("shows no row of it, paragraph or table row, and leaves it out of the count", () => {
      const s = site("backlinks-gone-private", {
        "Hub.md": "# Hub\n",
        "Para.md": "# Para\n\nA secret plan about the [[Hub]].\n",
        "Table.md": "# Table\n\n| Who | Where |\n| --- | --- |\n| Mia, secret | [[Hub]] |\n",
        "Open.md": "# Open\n\nStill open, see [[Hub]].\n",
      });
      const before = s.scope().links("Hub", { limit: 10, mentions: false });
      expect(before.backlinks.map((b) => b.from).sort()).toEqual([
        "Open.md",
        "Para.md",
        "Table.md",
      ]);
      // Outside edits that make both private, before the index has caught up.
      s.put("Para.md", "# Para\n\nA secret plan about the [[Hub]]. #health\n");
      s.put(
        "Table.md",
        "# Table\n\n#health\n\n| Who | Where |\n| --- | --- |\n| Mia, secret | [[Hub]] |\n",
      );
      const out = s.scope().links("Hub", { limit: 10, mentions: false });
      expect(out.backlinks.map((b) => b.from)).toEqual(["Open.md"]);
      expect(out.backlinkCount).toBe(1);
      expect(JSON.stringify(out)).not.toContain("secret");
    });
    it("fills the page past refused rows and counts exactly; the note asked for and its destinations as on disk (Codex review)", () => {
      const s = site("backlinks-gone-private-2", {
        "Hub.md": "# Hub\n\nSee [[Treatment]].\n",
        "A.md": "# A\n\nA links [[Hub]].\n",
        "Treatment.md": "# Treatment\n\nBack to [[Hub]].\n",
        "Z.md": "# Z\n\nZ links [[Hub]].\n",
        "S.md": "# S\n\nS links [[Hub]].\n",
      });
      s.put("A.md", "# A\n\nA links [[Hub]]. #health\n");
      s.put("Treatment.md", "# Treatment\n\nBack to [[Hub]]. #health\n");
      const one = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(one.backlinks.map((b) => b.from)).toEqual(["S.md"]);
      expect(one.backlinkCount).toBe(2);
      expect(s.scope().links("Hub", { limit: 5, mentions: false }).backlinkCount).toBe(2);
      expect(one.outgoing.map((l) => l.to)).toEqual([null]);
      expect(JSON.stringify(one)).not.toContain("Treatment.md");
      s.put("S.md", "# S\n\nS links [[Hub]]. #health\n");
      expect(refusal(() => s.scope().links("S", { limit: 5, mentions: false })).code).toBe(
        "not_found",
      );
    });
    it("a saved answer past the page is judged in full, its own file unchanged but a source gone private (Codex recheck)", () => {
      const s = site("backlinks-answer-held", {
        "Hub.md": "# Hub\n",
        "A.md": "# A\n\nA links [[Hub]].\n",
        "S.md": "# S\n\nThe source.\n",
        "Z.md":
          '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[S]]"\n---\n\nZ answers about [[Hub]].\n',
      });
      expect(s.scope().links("Hub", { limit: 1, mentions: false }).backlinkCount).toBe(2);
      s.put("S.md", "# S\n\nThe source. #health\n");
      const one = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(one.backlinks.map((b) => b.from)).toEqual(["A.md"]);
      expect(one.backlinkCount).toBe(1);
      expect(s.scope().links("Hub", { limit: 2, mentions: false }).backlinkCount).toBe(1);
    });
    it("a shadow link's source gone private, and a source moved into Private, show no row and are not counted", () => {
      const s = site("backlinks-shadow-moved", {
        "Target.md": "# Target\n\nHidden. #health\n",
        "Topics/Target.md": "# Target\n\nThe public one.\n",
        "Echo.md": "# Echo\n\nShadow to [[Target]], secret.\n",
        "Moved.md": "# Moved\n\nTo [[Topics/Target]], secret too.\n",
        "Open.md": "# Open\n\nOpen to [[Topics/Target]].\n",
      });
      const before = s.scope().links("Topics/Target.md", { limit: 10, mentions: false });
      expect(before.backlinks.map((b) => b.from)).toEqual(["Echo.md", "Moved.md", "Open.md"]);
      s.put("Echo.md", "# Echo\n\nShadow to [[Target]], secret. #health\n");
      mkdirSync(join(s.root, "Private"), { recursive: true });
      renameSync(join(s.root, "Moved.md"), join(s.root, "Private/Moved.md"));
      for (const limit of [1, 10]) {
        const out = s.scope().links("Topics/Target.md", { limit, mentions: false });
        expect(out.backlinks.map((b) => b.from)).toEqual(["Open.md"]);
        expect(out.backlinkCount).toBe(1);
        expect(JSON.stringify(out)).not.toContain("secret");
      }
    });
    it("a source moved into Private with a link left at its old place is refused, as its read finds the link (Codex recheck 2)", () => {
      const s = site("backlinks-moved-linked", {
        "Hub.md": "# Hub\n\nSee [[Treatment]].\n",
        "A.md": "# A\n\nA links [[Hub]].\n",
        "Medical/Treatment.md": "# Treatment\n\nBack to [[Hub]].\n",
      });
      expect(s.scope().links("Hub", { limit: 1, mentions: false }).backlinkCount).toBe(2);
      mkdirSync(join(s.root, "Private"), { recursive: true });
      renameSync(join(s.root, "Medical/Treatment.md"), join(s.root, "Private/Treatment.md"));
      symlinkSync(join(s.root, "Private/Treatment.md"), join(s.root, "Medical/Treatment.md"));
      const one = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(one.backlinks.map((b) => b.from)).toEqual(["A.md"]);
      expect(one.backlinkCount).toBe(1);
      expect(one.outgoing.map((l) => l.to)).toEqual([null]);
    });
    it("counts at most 200 linking notes past the page, then says there are more (Stream C's recheck)", () => {
      const files: Record<string, string> = { "Hub.md": "# Hub\n" };
      for (let i = 0; i < 205; i++)
        files[`N/n${String(i).padStart(4, "0")}.md`] = `# N${i}\n\nTo [[Hub]].\n`;
      const s = site("backlinks-capped", files);
      const out = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(out.backlinks.map((b) => b.from)).toEqual(["N/n0000.md"]);
      expect(out.backlinkCount).toBe(201);
      expect(out.more).toBe(true);
      const all = s.scope().links("Hub", { limit: 10, mentions: false });
      expect(all.backlinkCount).toBe(205);
      expect(all.more).toBeUndefined();
    });
    it("says there are more only of a source read and judged public (Codex recheck 3)", () => {
      const files: Record<string, string> = { "Hub.md": "# Hub\n", "Z.md": "# Z\n\nTo [[Hub]].\n" };
      for (let i = 0; i < 201; i++)
        files[`N/n${String(i).padStart(4, "0")}.md`] = `# N${i}\n\nTo [[Hub]].\n`;
      const s = site("backlinks-more-judged", files);
      expect(s.scope().links("Hub", { limit: 1, mentions: false }).more).toBe(true);
      s.put("Z.md", "# Z\n\nTo [[Hub]]. #health\n");
      const out = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(out.backlinkCount).toBe(201);
      expect(out.more).toBeUndefined();
    });
    it("a search for more that ends on refused sources says the count may be incomplete, never exact (Codex, merged scope)", () => {
      const files: Record<string, string> = {
        "Hub.md": "# Hub\n",
        "A.md": "# A\n\nTo [[Hub]].\n",
        "Z.md": "# Z\n\nTo [[Hub]].\n",
      };
      for (let i = 0; i < 400; i++)
        files[`M/n${String(i).padStart(4, "0")}.md`] = `# M${i}\n\nTo [[Hub]].\n`;
      const s = site("backlinks-refused-run", files);
      // Outside edits that make the 400 private, before the index has caught up.
      for (let i = 0; i < 400; i++)
        s.put(`M/n${String(i).padStart(4, "0")}.md`, `# M${i}\n\nTo [[Hub]]. #health\n`);
      const one = s.scope().links("Hub", { limit: 1, mentions: false });
      expect(one.backlinks.map((b) => b.from)).toEqual(["A.md"]);
      expect(one.backlinkCount).toBe(1);
      expect(one.more).toBe(true);
      const two = s.scope().links("Hub", { limit: 2, mentions: false });
      expect(two.backlinkCount).toBe(2);
      expect(two.more).toBeUndefined();
    });
    it("a passage the note shows through its embed stays out of Backlinks when its link reaches the note only as a shadow (Codex, merged scope)", () => {
      const s = site("backlinks-covered-shadow", {
        "Topics/Holder.md": "# Holder\n\n![[Daily/2026-11-01#^b1]]\n",
        "Daily/2026-11-01.md": "Met about [[Holder]] today. ^b1\n\nLater [[Holder]] again.\n",
      });
      const before = s.scope().links("Topics/Holder.md", { limit: 10, mentions: false });
      expect(before.backlinks.map((b) => `${b.from}:${b.line}`)).toEqual(["Daily/2026-11-01.md:3"]);
      // A private namesake: the day's links now reach Topics/Holder.md only as shadows.
      s.put("Holder.md", "# Holder\n\nHidden. #health\n");
      s.index.sync();
      const after = s.scope().links("Topics/Holder.md", { limit: 10, mentions: false });
      expect(after.backlinks.map((b) => `${b.from}:${b.line}`)).toEqual(["Daily/2026-11-01.md:3"]);
      expect(after.backlinkCount).toBe(1);
    });
    it("a passage the note shows through its embed stays out of Backlinks when the embed's global destination is a private namesake of the day (Codex recheck)", () => {
      const s = site("backlinks-covered-embed-shadow", {
        "Hub.md": "# Hub\n\n![[2026-11-01#^b1]]\n",
        "Daily/2026-11-01.md": "Met about [[Hub]] today. ^b1\n\nLater [[Hub]] again.\n",
      });
      const lines = () =>
        s
          .scope()
          .links("Hub", { limit: 10, mentions: false })
          .backlinks.map((b) => `${b.from}:${b.line}`);
      expect(lines()).toEqual(["Daily/2026-11-01.md:3"]);
      s.put("2026-11-01.md", "A namesake. #health ^b1\n");
      s.index.sync();
      expect(lines()).toEqual(["Daily/2026-11-01.md:3"]);
    });
    it("a backlink's paragraph comes from the bytes judged public, never an index holding other words (Codex recheck 3)", () => {
      const s = site("backlinks-para-judged", {
        "Hub.md": "# Hub\n",
        "A.md": "# A\n\nOld words about the [[Hub]].\n",
      });
      s.put("A.md", "# A\n\nNew words about the [[Hub]].\n");
      const out = s.scope().links("Hub", { limit: 5, mentions: false });
      expect(out.backlinks.map((b) => b.text)).toEqual(["New words about the Hub."]);
    });
  });

  describe("the links between two notes", () => {
    const s = site("between", {
      "Target.md": "# Target\n\nHidden. #health\n",
      "Echo.md": "# Echo\n\nHidden. #health\n",
      "Places/Ghost.md": "# Ghost\n\nHidden. #health\n",
      "Topics/Target.md": "Y says [[Echo]] first.\n\n\n\nY direct [[Places/Echo]].\n",
      "Places/Echo.md":
        "# Echo\n\nShadow to [[Target]].\n\nSkip.\n\nDirect to [[Topics/Target]].\n\nBroken shadow [[Target#Nope]].\n\nThird [[Ghost]].\n\nSelf [[Places/Echo]].\n",
      "Zeta/Ghost.md": "# Ghost\n",
      "Other.md": "# Other\n\nO1 [[Target]].\n\nO2 [[Ghost]].\n",
    });

    it("lists the links from the first note, then those from the second, each by line", () => {
      // The links that must stay out of the answer are there: ones to other notes and from others.
      const shadows = shadowedLinks(s.index).map((l) => `${l.src}:${l.raw}>${l.dest}:${l.status}`);
      expect(shadows).toEqual(
        expect.arrayContaining([
          "Places/Echo.md:Ghost>Zeta/Ghost.md:ok",
          "Places/Echo.md:Target#Nope>Topics/Target.md:broken",
          "Other.md:Target>Topics/Target.md:ok",
          "Other.md:Ghost>Zeta/Ghost.md:ok",
        ]),
      );
      const out = s.scope().linksBetween("Places/Echo.md", "Topics/Target.md");
      // The hidden Target and Echo take the links by name; here they reach the shown ones.
      expect(out.map((p) => [p.from, p.to, p.line, p.kind, p.text])).toEqual([
        ["Places/Echo.md", "Topics/Target.md", 3, "text", "Shadow to Target."],
        ["Places/Echo.md", "Topics/Target.md", 7, "text", "Direct to Topics/Target."],
        ["Topics/Target.md", "Places/Echo.md", 1, "text", "Y says Echo first."],
        ["Topics/Target.md", "Places/Echo.md", 5, "text", "Y direct Places/Echo."],
      ]);
      const back = s.scope().linksBetween("Topics/Target.md", "Places/Echo.md");
      expect(back.map((p) => [p.from, p.line])).toEqual([
        ["Topics/Target.md", 1],
        ["Topics/Target.md", 5],
        ["Places/Echo.md", 3],
        ["Places/Echo.md", 7],
      ]);
    });

    it("counts no link of a note to itself", () => {
      const self = s.index.db
        .prepare(
          "select count(*) n from links l join notes n on n.id = l.src where n.path = 'Places/Echo.md' and l.dest = 'Places/Echo.md'",
        )
        .get() as { n: number };
      expect(self.n).toBe(1);
      expect(s.scope().linksBetween("Places/Echo.md", "Places/Echo.md")).toEqual([]);
    });

    it("refuses a note that is hidden as it does one that is missing", () => {
      const hidden = refusal(() => s.scope().linksBetween("Places/Echo.md", "Nobody"));
      expect(hidden.code).toBe("not_found");
      expect(hidden.message).toBe('No note called "Nobody".');
    });
  });

  describe("a note typeset", () => {
    const files = {
      "Main.md":
        "---\ntags: [one]\naliases: [Primary]\n---\n# Main\n\nSee [[Side]] and [[Fig.md.png]].\n\n![[Side]]\n\n![[Secret]]\n\n![[Gone]]\n",
      "Side.md": "# Side\n\nSIDEWORDS here.\n",
      "Secret.md": "# Secret\n\nSECRETWORDS. #health\n",
      "Files/Fig.md.png": "PNG",
    };

    it("sets a shown note with its links, its embeds and its details", () => {
      const r = site("render", files).scope().render("Main", HREFS);
      expect(r.note).toMatchObject({ path: "Main.md", title: "Main", aliases: ["Primary"] });
      expect(r.text).toBe(files["Main.md"]);
      expect(r.meta).toMatchObject({
        folder: "",
        tags: ["one"],
        aliases: ["Primary"],
        private: false,
      });
      expect(r.meta.modified).toBeGreaterThan(0);
      expect(r.rendered.html).toContain(
        '<a class="internal" href="/n/Side.md" data-path="Side.md">Side</a>',
      );
      // A shown picture whose name has ".md" in it is linked, not shown as missing.
      expect(r.rendered.html).toContain('href="/n/Files/Fig.md.png"');
      expect(r.rendered.html).toContain("SIDEWORDS here.");
    });

    it("sets an embed of a hidden or missing note as missing, with nothing of its words", () => {
      const html = site("render-hidden", files).scope().render("Main", HREFS).rendered.html;
      expect(html).toContain("Missing: Secret");
      expect(html).toContain("Missing: Gone");
      expect(html).not.toMatch(/SECRETWORDS/);
    });

    it("reads an embedded note as it is now: one made private since indexing shows none of its words", () => {
      const s = site("render-stale", files);
      s.put("Side.md", "# Side\n\nSIDEWORDS here. #health\n");
      const html = s.scope().render("Main", HREFS).rendered.html;
      expect(html).toContain("Missing: Side");
      expect(html).not.toMatch(/SIDEWORDS/);
    });

    it("refuses a note made private since indexing, as it does one that is missing", () => {
      const s = site("render-late", files);
      s.put("Main.md", "# Main\n\nSECRET-LATE. #health\n");
      const scope = s.scope();
      const error = refusal(() => scope.render("Main", HREFS));
      expect(error.code).toBe("not_found");
      expect(error.message).toBe('No note called "Main".');
      expect(scope.leftOut).toBe(true);
    });
  });

  describe("the graph", () => {
    const s = site("graph", {
      "Target.md": "# Target\n\nHidden. #health\n",
      "C.md": "# C\n\nHidden. #health\n",
      "D.md": "# D\n\nHidden. #health\n",
      "E.md": "# E\n\nHidden. #health\n",
      "Zed.md": "# Zed\n\nHidden. #health\n",
      "Fig.md.png.md": "# Fig\n\nHidden. #health\n",
      "Files/Fig.md.png": "PNG",
      "Topics/Target.md": "# Target\n",
      "Dest/B.md": "# B\n",
      "Dest/C.md": "# C public\n",
      "Dest/D.md": "# D public\n",
      "Dest/E.md": "# E public\n",
      "A.md": "# A\n\n[[Dest/B]] [[Dest/D]] [[C]] [[D]] [[E]] [[Topics/Target]] [[Target]]\n",
      "Z.md": "# Z\n\n[[Dest/B]]\n",
      "Bad.md": "# Bad\n\nBroken anchor [[Target#Nope]].\n",
      "P.md": "---\naliases: [Zed]\n---\n# P\n\nSelf [[Zed]].\n",
      "Q.md": "# Q\n\n[[Fig.md.png]]\n",
      "Lonely.md": "# Lonely\n",
    });

    it("draws the shown notes and the links between them, each link once, in order", () => {
      // Links that a hidden namesake takes by name still reach the shown note of that name.
      const shadows = shadowedLinks(s.index);
      expect(shadows.find((l) => l.src === "Q.md")?.dest).toBe("Files/Fig.md.png");
      expect(shadows.find((l) => l.src === "Bad.md")?.status).toBe("broken");
      expect(shadows.find((l) => l.src === "P.md")?.dest).toBe("P.md");
      const g = s.scope().graph();
      expect(g.edges).toEqual([
        { from: "A.md", to: "Dest/B.md" },
        { from: "A.md", to: "Dest/C.md" },
        { from: "A.md", to: "Dest/D.md" },
        { from: "A.md", to: "Dest/E.md" },
        { from: "A.md", to: "Topics/Target.md" },
        { from: "Z.md", to: "Dest/B.md" },
      ]);
    });

    it("counts each note's backlinks from shown notes only, and lists shown notes only", () => {
      const g = s.scope().graph();
      expect(g.nodes.map((n) => [n.path, n.backlinks])).toEqual([
        ["A.md", 0],
        ["Bad.md", 0],
        ["Dest/B.md", 2],
        ["Dest/C.md", 1],
        ["Dest/D.md", 1],
        ["Dest/E.md", 1],
        ["Lonely.md", 0],
        ["P.md", 0],
        ["Q.md", 0],
        ["Topics/Target.md", 1],
        ["Z.md", 0],
      ]);
      expect(g.nodes[0]).toEqual({ path: "A.md", title: "A", folder: "", backlinks: 0 });
    });
  });

  describe("lists of shown notes", () => {
    const s = site(
      "lists",
      {
        "Daily/a.md": "# a\n",
        "Daily/Deep/b.md": "# b\n",
        "Dailyx/c.md": "# c\n",
        "Top.md": "# Top\n",
        "My_Notes/x.md": "# x\n",
        "Private/p.md": "# p\n",
        "Tagged.md": "# t #health\n",
        "Meta.md":
          "---\ntags: [alpha, beta]\ncreated: 2026-01-05\n---\n# Meta Title\n\n## Second\n",
      },
      {
        mtimes: {
          "Daily/a.md": 3000,
          "Daily/Deep/b.md": 4000,
          "Dailyx/c.md": 2000,
          "Top.md": 5000,
          "My_Notes/x.md": 1000,
          "Meta.md": 100,
        },
      },
    );
    const paths = (o: { limit: number; folder?: string }) =>
      s
        .scope()
        .notes(o)
        .notes.map((n) => n.path);

    it("lists shown notes, most recently edited first, and counts them before the cut", () => {
      const all = s.scope().notes({ limit: 100 });
      expect(all.total).toBe(6);
      expect(all.notes).toEqual([
        { path: "Top.md", title: "Top", folder: "", modified: 5_000_000 },
        { path: "Daily/Deep/b.md", title: "b", folder: "Daily/Deep", modified: 4_000_000 },
        { path: "Daily/a.md", title: "a", folder: "Daily", modified: 3_000_000 },
        { path: "Dailyx/c.md", title: "c", folder: "Dailyx", modified: 2_000_000 },
        { path: "My_Notes/x.md", title: "x", folder: "My_Notes", modified: 1_000_000 },
        { path: "Meta.md", title: "Meta", folder: "", modified: 100_000 },
      ]);
      const cut = s.scope().notes({ limit: 2 });
      expect(cut.total).toBe(6);
      expect(cut.notes.map((n) => n.path)).toEqual(["Top.md", "Daily/Deep/b.md"]);
    });

    it("lists a folder with the folders inside it, and not a folder that only starts the same", () => {
      const daily = s.scope().notes({ limit: 100, folder: "Daily" });
      expect(daily.total).toBe(2);
      expect(daily.notes.map((n) => n.path)).toEqual(["Daily/Deep/b.md", "Daily/a.md"]);
      expect(paths({ limit: 100, folder: "Nothing" })).toEqual([]);
    });

    it("lists a folder whose name holds _ or %, with its subfolders (mutation testing, 24 October 2026)", () => {
      const u = site("underscores", {
        "My_Notes/x.md": "# x\n",
        "My_Notes/Sub/y.md": "# y\n",
        "MyANotes/z.md": "# z\n",
        "50%/Off/w.md": "# w\n",
      });
      const mine = u.scope().notes({ limit: 100, folder: "My_Notes" });
      expect(mine.total).toBe(2);
      expect(mine.notes.map((n) => n.path).sort()).toEqual(["My_Notes/Sub/y.md", "My_Notes/x.md"]);
      expect(u.scope().notes({ limit: 100, folder: "50%" }).total).toBe(1);
    });

    it("does not read a percent sign in a folder name as a wildcard", () => {
      const out = s.scope().notes({ limit: 100, folder: "%" });
      expect(out).toEqual({ total: 0, notes: [] });
    });

    it("names the tags and headings of shown notes only", () => {
      const meta = s.scope().graphMeta();
      expect([...meta.keys()].sort()).toEqual([
        "Daily/Deep/b.md",
        "Daily/a.md",
        "Dailyx/c.md",
        "Meta.md",
        "My_Notes/x.md",
        "Top.md",
      ]);
      expect(meta.get("Meta.md")).toEqual({
        tags: ["alpha", "beta"],
        heads: ["Meta Title", "Second"],
      });
      expect(meta.get("Top.md")).toEqual({ tags: [], heads: ["Top"] });
    });

    it("names nothing for a row that does not read", () => {
      const own = site("lists-corrupt", {
        "Fine.md": "# Fine\n",
        "Odd.md": "---\ntags: [odd]\n---\n# Odd\n",
      });
      own.index.db.prepare("update notes set tags = 'not json' where path = 'Odd.md'").run();
      const meta = own.scope().graphMeta();
      expect(meta.get("Odd.md")).toEqual({ tags: [], heads: [] });
      expect(meta.get("Fine.md")).toEqual({ tags: [], heads: ["Fine"] });
    });

    it("gives the times of shown notes only, from the index and from their own properties", () => {
      const dates = s.scope().graphDates();
      expect([...dates.keys()].sort()).toEqual([...s.scope().graphMeta().keys()].sort());
      expect(dates.get("Meta.md")).toEqual({
        mtime: 100_000,
        human: 0,
        // A bare date is that day's midnight on the Mac's own clock, wherever the test runs.
        created: new Date(2026, 0, 5).getTime(),
      });
      expect(dates.get("Top.md")).toEqual({ mtime: 5_000_000, human: 0 });
      const row = s.index.db
        .prepare("select mtime, human_mtime human, dates from notes where path = 'Meta.md'")
        .get() as { mtime: number; human: number | null; dates: string | null };
      expect(dates.get("Meta.md")).toEqual(readDates(row));
    });
  });

  describe("searching", () => {
    const hour = 3_600_000;
    const s = site(
      "searching",
      {
        "Alpha.md": "# Alpha\n\nThe world is large.\n",
        "Beta.md": "# Beta\n\nA world apart.\n",
        "Sleep1.md": "# Sleep one\n\nSleep well.\n",
        "Sleep2.md": "# Sleep two\n\nSleep more.\n",
        "Sleep3.md": "# Sleep three\n\nSleep again.\n",
        "Tagged.md": "Sleep. #health\n",
        "Private/P.md": "# P\n\nA wrold of secrets, worlds. Sleep.\n",
      },
      { mtimes: { "Alpha.md": 1_000_000, "Beta.md": 1_000_000 } },
    );
    const mtime = 1_000_000_000;

    it("ranks from the time it is given, as the public search does", () => {
      const scope = s.scope();
      for (const now of [mtime, mtime + 90 * 24 * hour]) {
        const found = scope.search("world", { limit: 5, now });
        expect(found).toEqual(search(s.index, "world", { limit: 5, now, publicOnly: true }));
        expect(found.map((r) => r.path).sort()).toEqual(["Alpha.md", "Beta.md"]);
      }
      const early = scope.search("world", { limit: 5, now: mtime })[0]?.score as number;
      const late = scope.search("world", { limit: 5, now: mtime + 90 * 24 * hour })[0]
        ?.score as number;
      expect(early).toBeGreaterThan(late);
    });

    it("lists the paths of shown notes the words match, and cuts after leaving hidden ones out", () => {
      const scope = s.scope();
      expect(scope.matching("sleep", 10).sort()).toEqual(["Sleep1.md", "Sleep2.md", "Sleep3.md"]);
      expect(scope.matching("sleep", 3)).toHaveLength(3);
      expect(scope.matching("sleep", 2)).toHaveLength(2);
    });

    it("finds the matches inside a shown note, with no help from the words of hidden notes", () => {
      const scope = s.scope();
      const found = scope.matchesInNote("world", "Alpha.md", 5);
      expect(found.total).toBe(1);
      expect(found.matches[0]).toMatchObject({ text: "The world is large.", line: 3 });
      // The index's word list would mend this typo; it holds every note's words, so it is not used.
      expect(matchesInNote(s.index, "worlld ", "Alpha.md", 5).total).toBe(1);
      expect(scope.matchesInNote("worlld ", "Alpha.md", 5)).toEqual({ matches: [], total: 0 });
    });

    it("finds nothing inside a hidden or missing note", () => {
      for (const path of ["Private/P.md", "Tagged.md", "Nothing.md"])
        expect(s.scope().matchesInNote("sleep", path, 5), path).toStrictEqual({
          matches: [],
          total: 0,
        });
    });
  });

  describe("the Files panel", () => {
    const s = site(
      "files",
      {
        "Pub.md": "# Pub\n\nFirst line of pub.\n",
        "Folder/One.md": "# One\n\nBody one.\n",
        "Folder/Two.md": "# Two\n\nBody two. #health\n",
        "Private/Hidden.md": "# H\n",
      },
      {
        yaml: "version: 1\nprivate_tags: [health]\npins: [Pub.md, Folder/Two.md, Gone.md, Folder]\n",
      },
    );

    it("lists one folder's rows without the hidden ones", () => {
      const root = s.scope().filesList({ folder: "", sort: "name", limit: 50 }, NOW);
      expect(root.rows.map((r) => r.path)).toEqual(["Folder", "Pub.md"]);
      expect(root.noteCount).toBe(1);
      const folder = s.scope().filesList({ folder: "Folder", sort: "name", limit: 50 }, NOW);
      expect(folder.rows.map((r) => r.path)).toEqual(["Folder/One.md"]);
    });

    it("gives a folder's overview from its shown notes", () => {
      const view = s.scope().folderView({ path: "Folder", limit: 10 });
      expect(view.noteCount).toBe(1);
      expect(view.notes.map((n) => [n.path, n.firstLine])).toEqual([
        ["Folder/One.md", "Body one."],
      ]);
    });

    it("answers a hidden folder as one that is not there", () => {
      for (const path of ["Private", "Nope"]) {
        const error = refusal(() => s.scope().folderView({ path, limit: 10 }));
        expect(error, path).toBeInstanceOf(CommandError);
        expect(error.code, path).toBe("not_found");
        expect(error.message, path).toBe(`No folder called "${path}".`);
      }
    });

    it("lists the pins of things that are shown now", () => {
      expect(s.scope().pins()).toEqual([
        { path: "Pub.md", kind: "note", title: "Pub", gone: false },
        { path: "Folder", kind: "folder", title: "Folder", gone: false },
      ]);
    });
  });

  describe("the memo of a scoped view", () => {
    const files = { "Pub.md": "# Pub\n\nWords.\n", "Pub2.md": "# Pub2\n", "Private/P.md": "# P\n" };

    it("builds once for a state of the shown notes, and again when one of them changes", () => {
      const s = site("memo", files);
      let builds = 0;
      const build = () => ++builds;
      expect(s.scope().memo("k", build)).toBe(1);
      // Another scope on the same index finds it.
      expect(s.scope().memo("k", build)).toBe(1);
      // What the call also depends on is part of the state, and an empty one is the default.
      expect(s.scope().memo("k", build, "")).toBe(1);
      expect(s.scope().memo("k", build, "more")).toBe(2);
      expect(s.scope().memo("k", build, "more")).toBe(2);
      expect(s.scope().memo("other", build)).toBe(3);
      // Different words in a shown note, with the same notes shown.
      s.put("Pub.md", "# Pub\n\nOther words.\n");
      s.index.sync();
      expect(s.scope().memo("k", build, "more")).toBe(4);
    });

    it("builds again when a shown note moves, though no words changed", () => {
      const s = site("memo-move", files);
      let builds = 0;
      const build = () => ++builds;
      s.scope().memo("k", build);
      rmSync(join(s.root, "Pub2.md"));
      s.put("Pub3.md", "# Pub2\n");
      s.index.sync();
      expect(s.scope().memo("k", build)).toBe(2);
    });

    it("does not build again for a change to a hidden note", () => {
      const s = site("memo-hidden", files);
      let builds = 0;
      const build = () => ++builds;
      s.scope().memo("k", build);
      s.put("Private/P.md", "# P\n\nMuch longer words that change nothing for the shown notes.\n");
      s.put("Private/New.md", "# New\n");
      s.index.sync();
      expect(s.scope().memo("k", build)).toBe(1);
    });

    it("builds again when the private tags change", () => {
      const s = site("memo-tags", files);
      let builds = 0;
      const build = () => ++builds;
      s.scope().memo("k", build);
      s.put("pompom.yaml", "version: 1\nprivate_tags: [health, other]\n");
      expect(s.scope().memo("k", build)).toBe(2);
    });

    it("builds again when a note becomes hidden", () => {
      const s = site("memo-hide", files);
      let builds = 0;
      const build = () => ++builds;
      s.scope().memo("k", build);
      s.put("Pub2.md", "# Pub2 #health\n");
      s.index.sync();
      expect(s.scope().memo("k", build)).toBe(2);
    });
  });

  describe("saying that notes were left out", () => {
    const pub = {
      "Pub.md": "# Pub\n\nA pub word.\n\n- [ ] A task\n",
      "Pub2.md": "# Pub2\n\n[[Pub]]\n",
      "Out.md": "# Out\n\nA picture: [[Fig.md.png]]\n",
      "Files/Fig.md.png": "PNG",
    };
    const clean = site("left-clean", pub);
    const dirty = site("left-dirty", { ...pub, "Private/Vault.md": "# Vault\n" });
    const calls: [string, (scope: Scope) => unknown][] = [
      ["tasks", (s) => s.tasks()],
      ["links", (s) => s.links("Pub", { limit: 5, mentions: false })],
      ["linksBetween", (s) => s.linksBetween("Pub", "Pub2")],
      ["filesList", (s) => s.filesList({ folder: "", sort: "name", limit: 10 }, NOW)],
      ["graphMeta", (s) => s.graphMeta()],
      ["graphDates", (s) => s.graphDates()],
      ["memo", (s) => s.memo("left", () => 1)],
      ["noteHidden", (s) => s.noteHidden()],
      ["search", (s) => s.search("pub", { limit: 5 })],
      ["notes", (s) => s.notes({ limit: 5 })],
      ["graph", (s) => s.graph()],
      ["matching", (s) => s.matching("pub", 5)],
      ["past", (s) => s.past([NOW])],
    ];

    for (const [name, call] of calls) {
      it(`${name} says nothing was left out when nothing is hidden`, () => {
        const scope = clean.scope();
        call(scope);
        expect(scope.leftOut).toBe(false);
      });
      it(`${name} says so when a note is hidden`, () => {
        const scope = dirty.scope();
        call(scope);
        expect(scope.leftOut).toBe(true);
      });
    }

    it("shows a picture a shown note uses, without saying anything was left out", () => {
      const scope = clean.scope();
      const out = scope.links("Out", { limit: 5, mentions: false });
      expect(out.outgoing.map((l) => [l.raw, l.to, l.status])).toEqual([
        ["Fig.md.png", "Files/Fig.md.png", "ok"],
      ]);
      expect(scope.leftOut).toBe(false);
    });
  });

  describe("the vault on past days", () => {
    /** The notes and links of a day by path, for comparing. */
    const shape = (d: PastDay | null) =>
      d && {
        notes: d.notes.map((n) => n.path),
        links: d.links.map(([x, y]) => {
          const path = (nid: number) => d.notes.find((n) => n.nid === nid)?.path;
          return `${path(x)}>${path(y)}`;
        }),
      };

    /** A is public, then private for three days, then public again; B joins on day 3. */
    async function history(name: string) {
      const w = timeline(name);
      w.put("A.md", "# A\n\nSee [[B]]. #sleep\n");
      await w.commit(0);
      w.put("B.md", "# B\n\nNapping. #nap\n");
      await w.commit(3);
      w.put("A.md", "# A\n\nSee [[B]]. #sleep #health\n");
      await w.commit(6);
      w.put("A.md", "# A\n\nSee [[B]] again. #sleep\n");
      await w.commit(9);
      await w.read();
      return w;
    }
    const moments = [at(0) - 1, at(0), at(0) + 1, at(1), at(4), at(7), at(10), at(3) + 1, at(3)];
    const both = { notes: ["A.md", "B.md"], links: ["A.md>B.md"] };
    const onlyA = { notes: ["A.md"], links: [] };

    it("shows each day as it was, leaving a private stretch of a note out without a trace", async () => {
      const out = (await history("past-main")).scope().past(moments);
      expect(out.began).toBe(at(0));
      expect(out.days.map(shape)).toEqual([
        // Before the first version, and at the moment it began: nothing yet.
        null,
        null,
        onlyA,
        onlyA,
        both,
        // While A was private, it is as if it did not exist.
        { notes: ["B.md"], links: [] },
        both,
        // The moment B began leaves it out; a moment later it is in.
        both,
        onlyA,
      ]);
    });

    it("keeps a day it has worked out, for moments that show the same", async () => {
      const w = await history("past-kept");
      const scope = w.scope();
      const first = scope.past(moments);
      expect(first.days[2]).toBe(first.days[3]);
      const again = scope.past([at(1), at(4), at(1) + 5, at(7)]);
      expect(again.days[0]).toBe(first.days[3]);
      expect(again.days[1]).toBe(first.days[4]);
      expect(again.days[2]).toBe(first.days[3]);
      expect(again.days[3]).toBe(first.days[5]);
    });

    it("leaves out a note whose words have changed since history was read", async () => {
      const w = await history("past-edited");
      w.put("A.md", "# A\n\nSee [[B]] again, edited since. #sleep\n");
      w.ctx.index().sync();
      const out = w.scope().past([at(4), at(10)]);
      expect(out.days.map(shape)).toEqual([
        { notes: ["B.md"], links: [] },
        { notes: ["B.md"], links: [] },
      ]);
      // Put back as it was committed, it is shown again.
      w.put("A.md", "# A\n\nSee [[B]] again. #sleep\n");
      w.ctx.index().sync();
      expect(
        w
          .scope()
          .past([at(4)])
          .days.map(shape),
      ).toEqual([both]);
    });

    it("leaves out a note made private since, though its words are as they were", async () => {
      const w = await history("past-policy");
      w.put("pompom.yaml", "version: 1\nprivate_tags: [health, nap]\n");
      w.ctx.index().sync();
      expect(
        w
          .scope()
          .past([at(4), at(10)])
          .days.map(shape),
      ).toEqual([onlyA, onlyA]);
      // Nothing left to show: as if history had not been read.
      w.put("pompom.yaml", "version: 1\nprivate_tags: [health, nap, sleep]\n");
      w.ctx.index().sync();
      expect(w.scope().past([at(4), at(10)])).toStrictEqual({ began: null, days: [null, null] });
    });

    it("begins at the earliest version, though it was not the first one read", async () => {
      const w = timeline("past-early");
      w.put("A.md", "# A\n");
      await w.commit(5);
      w.put("B.md", "# B\n");
      await w.commit(2);
      await w.read();
      const out = w.scope().past([at(1), at(2), at(2) + 1, at(6)]);
      expect(out.began).toBe(at(2));
      expect(out.days.map(shape)).toEqual([
        null,
        null,
        { notes: ["B.md"], links: [] },
        { notes: ["A.md", "B.md"], links: [] },
      ]);
    });

    it("answers as if there were no history when it has not been read through once", async () => {
      const w = await history("past-unread");
      const pg = new PastGraph(w.cache);
      pg.db.prepare("delete from meta where k = 'read-once'").run();
      pg.close();
      expect(w.scope().past(moments)).toStrictEqual({
        began: null,
        days: moments.map(() => null),
      });
      await w.read();
      expect(
        w
          .scope()
          .past([at(4)])
          .days.map(shape),
      ).toEqual([both]);
    });

    it("answers as if there were no history when the branch has moved on since it was read", async () => {
      const w = await history("past-moved");
      w.put("C.md", "# C\n");
      await w.commit(12);
      expect(w.scope().past([at(4), at(10)])).toStrictEqual({ began: null, days: [null, null] });
      await w.read();
      expect(
        w
          .scope()
          .past([at(13)])
          .days.map(shape),
      ).toEqual([{ notes: ["A.md", "B.md", "C.md"], links: ["A.md>B.md"] }]);
    });

    it("answers as if there were no history when none has been read", () => {
      const s = site("past-none", { "Pub.md": "# Pub\n" });
      expect(s.scope().past([at(1), at(2)])).toStrictEqual({ began: null, days: [null, null] });
    });

    it("lets go of the history file after every call", async () => {
      const w = await history("past-closed");
      const close = vi.spyOn(PastGraph.prototype, "close");
      try {
        w.scope().past(moments);
        expect(close).toHaveBeenCalledTimes(1);
        w.put("C.md", "# C\n");
        await w.commit(12);
        w.scope().past(moments);
        expect(close).toHaveBeenCalledTimes(2);
      } finally {
        close.mockRestore();
      }
    });
  });
});

describe("a restricted reader's link names (docs/scoped-names-plan.md)", () => {
  const many = (n: number) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, k) => [
        `Private/P${k}/Plan.md`,
        "---\naliases: [Roadmap]\n---\nNot for the terminal.",
      ]),
    );
  const files = {
    "Notes/Today.md": "See [[Plan]] and [[Roadmap]].",
    "Projects/Work/Notes/Plan.md": "---\naliases: [Roadmap]\n---\nThe public plan.",
    ...many(60),
  };

  it("resolves names and aliases without asking about the private namesakes ranked above the answer", () => {
    const s = site("scoped-names-count", files);
    const asked: string[] = [];
    const real = {
      note: s.index.privacyOf.bind(s.index),
      file: s.index.attachmentPrivacy.bind(s.index),
    };
    vi.spyOn(s.index, "privacyOf").mockImplementation((p) => {
      asked.push(p);
      return real.note(p);
    });
    vi.spyOn(s.index, "attachmentPrivacy").mockImplementation((p) => {
      asked.push(p);
      return real.file(p);
    });
    const out = s.scope().links("Notes/Today", { limit: 50, mentions: false });
    expect(out.outgoing.map((l) => [l.raw, l.to])).toEqual([
      ["Plan", "Projects/Work/Notes/Plan.md"],
      ["Roadmap", "Projects/Work/Notes/Plan.md"],
    ]);
    // Without the public names each shallower private Plan.md was asked about, one read each.
    expect(asked.filter((p) => p.startsWith("Private/"))).toEqual([]);
    vi.restoreAllMocks();
  });

  it("follows a note made private by a tag or a move, and made public again", () => {
    const s = site("scoped-names-follow", files);
    const pub = "Projects/Work/Notes/Plan.md";
    const names = () => s.index.publicNames();
    expect(names().notes("plan")).toEqual([pub]);
    expect(names().aliases("roadmap")).toEqual([pub]);
    s.put(pub, "---\naliases: [Roadmap]\n---\nThe public plan. #health");
    s.index.sync();
    expect(names().notes("plan")).toEqual([]);
    expect(names().aliases("roadmap")).toEqual([]);
    expect(() => s.scope().findNote("Plan")).toThrow(/No note called/);
    s.put(pub, "---\naliases: [Roadmap]\n---\nThe public plan.");
    s.index.sync();
    expect(names().aliases("roadmap")).toEqual([pub]);
    renameSync(join(s.root, pub), join(s.root, "Private/Plan.md"));
    s.index.sync();
    expect(names().notes("plan")).toEqual([]);
    expect(names().aliases("roadmap")).toEqual([]);
    renameSync(join(s.root, "Private/Plan.md"), join(s.root, "Public Plan.md"));
    s.index.sync();
    expect(names().notes("public plan")).toEqual(["Public Plan.md"]);
    expect(names().aliases("roadmap")).toEqual(["Public Plan.md"]);
    // Duplicate aliases, folded alike, are one row; the key is not trimmed, as the resolver's is not.
    s.put("Twice.md", "---\naliases: [Twice over, twice over, ' Twice over']\n---\nx");
    s.index.sync();
    const rows = s.index.db
      .prepare(
        "select a.key from note_aliases a join notes n on n.id = a.note where n.path = 'Twice.md' order by a.key",
      )
      .all();
    expect(rows).toEqual([{ key: " twice over" }, { key: "twice over" }]);
  });

  it("reads them through indexes of public rows alone, and keeps them by note through the primary key", () => {
    const s = site("scoped-names-plan", files);
    const plan = (sql: string) =>
      (s.index.db.prepare(`explain query plan ${sql}`).all() as { detail: string }[])
        .map((r) => r.detail)
        .join(" | ");
    expect(plan("select path from notes where link_key = 'plan' and link_pub = 1")).toMatch(
      /notes_public_link/,
    );
    expect(
      plan(
        "select n.path from note_aliases a join notes n on n.id = a.note where a.key = 'roadmap' and a.pub = 1",
      ),
    ).toMatch(/note_aliases_public/);
    expect(plan("update note_aliases set pub = 0 where note = 1")).toMatch(
      /PRIMARY KEY|primary key/i,
    );
    expect(plan("delete from note_aliases where note = 1")).toMatch(/PRIMARY KEY|primary key/i);
  });

  /** Every privacy question asked while `run` runs, notes and files alike. */
  const counting = <T>(index: SearchIndex, run: () => T): { out: T; asked: string[] } => {
    const asked: string[] = [];
    const real = {
      note: index.privacyOf.bind(index),
      file: index.attachmentPrivacy.bind(index),
    };
    const a = vi.spyOn(index, "privacyOf").mockImplementation((p) => {
      asked.push(p);
      return real.note(p);
    });
    const b = vi.spyOn(index, "attachmentPrivacy").mockImplementation((p) => {
      asked.push(p);
      return real.file(p);
    });
    try {
      return { out: run(), asked };
    } finally {
      a.mockRestore();
      b.mockRestore();
    }
  };
  /** A name for a restricted reader with the public names, and as before without them: the same. */
  const both = (index: SearchIndex, target: string, from = "Notes/Today.md") => {
    const resolver = index.resolver();
    const visible = publicOnly(index);
    const withNames = resolver.resolveTarget(target, from, false, visible, index.publicNames()).to;
    expect([target, withNames]).toEqual([
      target,
      resolver.resolveTarget(target, from, false, visible).to,
    ]);
    return withNames;
  };

  it("passes over held and failed namesakes without asking about them, and takes them back once known", () => {
    const s = site("scoped-names-held", {
      ...files,
      "Plan.md": "---\naliases: [Roadmap]\n---\nShallowest, then held.",
      "B/Plan.md": "Next, then failed.",
    });
    const deep = "Projects/Work/Notes/Plan.md";
    expect([both(s.index, "Plan"), both(s.index, "Roadmap")]).toEqual(["Plan.md", "Plan.md"]);
    // Held: a change waiting for the user, with Plan.md in it, as a crash leaves the records.
    const records = new Database(
      privateDatabase(join(dir, "scoped-names-held-cache", "records.db")),
    );
    records.exec(
      `create table changes(id integer primary key, kind text, author text, reason text, state text, at integer);
       create table change_ops(change_id integer, seq integer, op text, path text, to_path text);
       insert into changes values (901, 'edit', 'you', 'Edited', 'needs-you', 1);
       insert into change_ops values (901, 0, 'write', 'Plan.md', null);`,
    );
    s.index.syncHeld();
    expect([both(s.index, "Plan"), both(s.index, "Roadmap")]).toEqual(["B/Plan.md", deep]);
    // Failed: changed on disk, and its read throws.
    s.put("B/Plan.md", "Next, changed, and now unreadable.");
    const realRead = s.v.readExact.bind(s.v);
    const read = vi.spyOn(s.v, "readExact").mockImplementation((p) => {
      if (p === "B/Plan.md") throw new Error("unreadable");
      return realRead(p);
    });
    expect(s.index.sync().failed).toContain("B/Plan.md");
    expect(s.index.privacyOf("B/Plan.md")).toBe("unknown");
    expect(both(s.index, "Plan")).toBe(deep);
    // Neither unknown namesake, nor any private one, costs a question; the answer is shown as before.
    const { out, asked } = counting(s.index, () =>
      s.scope().links("Notes/Today", { limit: 50, mentions: false }),
    );
    expect(out.outgoing.map((l) => [l.raw, l.to])).toEqual([
      ["Plan", deep],
      ["Roadmap", deep],
    ]);
    expect(asked.filter((p) => p !== deep && p !== "Notes/Today.md")).toEqual([]);
    // Read again, and let go: each is an answer once more.
    read.mockRestore();
    s.put("B/Plan.md", "Next, readable again.");
    expect(s.index.sync().failed).toEqual([]);
    expect(both(s.index, "Plan")).toBe("B/Plan.md");
    records.exec("update changes set state = 'done' where id = 901");
    records.close();
    s.index.syncHeld();
    expect([both(s.index, "Plan"), both(s.index, "Roadmap")]).toEqual(["Plan.md", "Plan.md"]);
  });

  it("counts a link whose global target is hidden where it reaches among public notes, in backlinks and search, asking nothing of the namesakes", () => {
    const s = site("scoped-names-shadow", {
      ...files,
      // The global answer for [[Plan]]: shallowest of all, private by its tag.
      "Plan.md": "Hidden plan. #health",
      "Notes/Other.md": "Also [[Plan]].",
    });
    const deep = "Projects/Work/Notes/Plan.md";
    expect(s.index.resolver().resolveTarget("Plan", "Notes/Today.md", false).to).toBe("Plan.md");
    const back = counting(s.index, () =>
      s.scope().links("Projects/Work/Notes/Plan.md", { limit: 50, mentions: false }),
    );
    expect(back.out.backlinks.map((b) => [b.from, b.raw])).toEqual([
      ["Notes/Other.md", "Plan"],
      ["Notes/Today.md", "Plan"],
      ["Notes/Today.md", "Roadmap"],
    ]);
    const hidden = (asked: string[]) =>
      asked.filter((p) => p === "Plan.md" || p.startsWith("Private/"));
    // Without the public names, every shallower namesake (61) was asked about for each link.
    expect(hidden(back.asked)).toEqual([]);
    // Restricted search works the shadowed links out afresh after a change: still no question.
    s.put("Notes/Other.md", "Also [[Plan]], again.");
    s.index.sync();
    const found = counting(s.index, () =>
      search(s.index, "public plan", { publicOnly: true, limit: 10 }),
    );
    expect(found.out.map((r) => r.path)).toContain(deep);
    expect(hidden(found.asked)).toEqual([]);
    expect(shadowedLinks(s.index).map((l) => [l.src, l.raw, l.dest])).toEqual([
      ["Notes/Other.md", "Plan", deep],
      ["Notes/Today.md", "Plan", deep],
      ["Notes/Today.md", "Roadmap", deep],
    ]);
  });

  it("leaves out a backlink a note's embed already shows the same with or without a private namesake (docs/day-first-g-plan.md, section 6b)", () => {
    const shared = {
      // The day's first block holds [[Target]] and Topics/Target.md embeds it: shown once, not twice.
      "Daily/2026-11-02.md":
        "Morning with [[Target]] and the arm. ^s1\n\nLater, [[Target]] again.\n",
      "Topics/Target.md": "# Target\n\nThe public target.\n\n![[Daily/2026-11-02#^s1]]\n",
      "Notes/Other.md": "Also [[Target]].\n",
    };
    const without = site("covered-namesake-without", shared);
    // The shorter path wins in the index, so every [[Target]] now reaches this private note there.
    const withHidden = site("covered-namesake-with", {
      ...shared,
      "Target.md": "Hidden target. #health\n",
    });
    expect(withHidden.index.resolver().resolveTarget("Target", "Notes/Other.md", false).to).toBe(
      "Target.md",
    );
    const backlinks = (s: ReturnType<typeof site>) => {
      const r = s.scope().links("Topics/Target.md", { limit: 50, mentions: false });
      return { rows: r.backlinks, count: r.backlinkCount };
    };
    const seen = backlinks(without);
    expect(seen.rows.map((b) => [b.from, b.line])).toEqual([
      ["Daily/2026-11-02.md", 3],
      ["Notes/Other.md", 1],
    ]);
    expect(seen.count).toBe(2);
    // The guest cannot tell the private Target.md exists: the same rows, the same count.
    expect(backlinks(withHidden)).toEqual(seen);
  });

  it("keeps two links on one line in their order, and the first page the same, with or without a private namesake (Codex review, 5 December 2026)", () => {
    const shared = {
      "Notes/Line.md": "Both [[Target|first]] and [[Topics/Target|second]] here.\n",
      "Topics/Target.md": "# Target\n\nThe public target.\n",
    };
    const without = site("same-line-without", shared);
    const withHidden = site("same-line-with", {
      ...shared,
      "Target.md": "Hidden target. #health\n",
    });
    expect(withHidden.index.resolver().resolveTarget("Target", "Notes/Line.md", false).to).toBe(
      "Target.md",
    );
    const page = (s: ReturnType<typeof site>, limit: number) =>
      s
        .scope()
        .links("Topics/Target.md", { limit, mentions: false })
        .backlinks.map((b) => b.raw);
    expect(page(without, 2)).toHaveLength(2);
    expect(page(without, 2)[0]).toMatch(/first/);
    expect(page(without, 2)[1]).toMatch(/second/);
    expect(page(withHidden, 2)).toEqual(page(without, 2));
    expect(page(withHidden, 1)).toEqual(page(without, 1));
  });

  it("shows two embeds on one line between two notes in their order, with or without a private namesake (12 December 2026)", () => {
    const shared = {
      "Notes/Line.md": "![[Target#One]] ![[Topics/Target#Two]]\n",
      "Topics/Target.md": "# Target\n\n## One\n\nFirst.\n\n## Two\n\nSecond.\n",
    };
    const without = site("between-without", shared);
    const withHidden = site("between-with", {
      ...shared,
      "Target.md": "Hidden target. #health\n",
    });
    expect(withHidden.index.resolver().resolveTarget("Target", "Notes/Line.md", false).to).toBe(
      "Target.md",
    );
    const between = (s: ReturnType<typeof site>) =>
      s
        .scope()
        .linksBetween("Notes/Line.md", "Topics/Target.md")
        .map((p) => p.text);
    expect(between(without)).toEqual(['Embeds the section "One"', 'Embeds the section "Two"']);
    expect(between(withHidden)).toEqual(between(without));
  });

  it("gives no words of a version made private while the passages between two notes are read, gone again by the end (13 December 2026)", () => {
    const s = site("between-gone-private", {
      "Notes/A.md": "The old words about [[B]].\n",
      "Notes/B.md": "And back to [[A]].\n",
    });
    const between = () =>
      s
        .scope()
        .linksBetween("Notes/A.md", "Notes/B.md")
        .map((p) => p.text);
    expect(between()).toHaveLength(2);
    // The note is written and read in again after it was found public, before its words are fetched.
    const real = s.index.namesGeneration.bind(s.index);
    let done = false;
    vi.spyOn(s.index, "namesGeneration").mockImplementation(() => {
      if (!done) {
        done = true;
        s.put("Notes/A.md", "New private words about [[B]]. #health\n");
        s.index.sync();
        // Back on disk as it was, so a look at the file afterwards finds nothing private.
        s.put("Notes/A.md", "The old words about [[B]].\n");
      }
      return real();
    });
    expect(between()).toEqual(["The old words about B.", "And back to A."]);
    expect(done).toBe(true);
    // Private by the second look: no such note, as if it were private from the start.
    vi.restoreAllMocks();
    const found = Scope.prototype.findNote;
    let looks = 0;
    vi.spyOn(Scope.prototype, "findNote").mockImplementation(function (this: Scope, name) {
      const n = found.call(this, name);
      if (++looks === 2) s.put("Notes/A.md", "The old words about [[B]]. #health\n");
      return n;
    });
    const no = refusal(() => s.scope().linksBetween("A", "B"));
    vi.restoreAllMocks();
    expect([no.code, no.message]).toEqual(["not_found", 'No note called "A".']);
  });

  it("gives no words about something else as what links two notes, when a line changed before it was indexed (13 December 2026)", () => {
    const s = site("between-changed-line", {
      "Notes/A.md": "# A\n\nThe plan is in [[B]].\n",
      "Notes/B.md": "And back to [[A]].\n",
      "Notes/C.md": "Another note.\n",
    });
    const between = () =>
      s
        .scope()
        .linksBetween("Notes/A.md", "Notes/B.md")
        .map((p) => p.text);
    expect(between()).toEqual(["The plan is in B.", "And back to A."]);
    s.put("Notes/A.md", "# A\n\nThe decision was reversed; see [[C]].\n");
    expect(between()).toEqual(["And back to A."]);
    // Still about B on that line: its words as they are now.
    s.put("Notes/A.md", "# A\n\nThe new plan is in [[B]].\n");
    expect(between()).toEqual(["The new plan is in B.", "And back to A."]);
  });

  it("tells of the two notes already found, though a name means another note by then (13 December 2026)", () => {
    const s = site("between-found", {
      "Folder/Plan.md": "The first plan, with [[Other]].\n",
      "Other.md": "Other words.\n",
    });
    const scope = s.scope();
    const x = scope.findNote("Plan");
    const y = scope.findNote("Other");
    s.put("Plan.md", "A newer plan, also with [[Other]].\n");
    s.index.sync();
    expect(scope.linksBetween("Plan", "Other", x, y).map((p) => p.from)).toEqual([
      "Folder/Plan.md",
    ]);
  });

  it("pages backlinks in one path order whether a private namesake takes the links or not, past U+FFFF too (Codex review, 7 December 2026)", () => {
    const shared = {
      "\uFF21.md": "See [[Target]] here.\n",
      "\u{1F600}.md": "And [[Target]] there.\n",
      "Topics/Target.md": "# Target\n\nThe public target.\n",
    };
    const without = site("unicode-order-without", shared);
    const withHidden = site("unicode-order-with", {
      ...shared,
      "Target.md": "Hidden target. #health\n",
    });
    const page = (s: ReturnType<typeof site>, limit: number) =>
      s
        .scope()
        .links("Topics/Target.md", { limit, mentions: false })
        .backlinks.map((b) => b.from);
    // SQLite's order: UTF-8 bytes, so U+FF21 (EF BC A1) before U+1F600 (F0 9F 98 80).
    expect(page(without, 1)).toEqual(["\uFF21.md"]);
    expect(page(withHidden, 1)).toEqual(page(without, 1));
    expect(page(withHidden, 2)).toEqual(page(without, 2));
  });

  it("dates a restricted caller's task from a public note named among private namesakes, asking nothing of them", () => {
    const root = join(dir, "scoped-names-task");
    site("scoped-names-task", files);
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "scoped-names-task-ctx"),
      client: "browser",
    });
    try {
      const index = ctx.index();
      index.sync();
      const d = { vault: ctx.vault(), index, writer: ctx.writer(), now: NOW, restricted: true };
      const { out, asked } = counting(index, () =>
        addTask(d, { words: "Call the printer", on: "2026-10-09", from: "Plan" }),
      );
      expect(out.path).toBe("Daily/2026-10-09.md");
      expect(out.text).toContain("Projects/Work/Notes/Plan");
      expect(asked.filter((p) => p.startsWith("Private/"))).toEqual([]);
      // An alias names it the same way; a private note's own name, never.
      const viaAlias = addTask(d, { words: "Call again", on: "2026-10-09", from: "Roadmap" });
      expect(viaAlias.text).toContain("Projects/Work/Notes/Plan");
      expect(() =>
        addTask(d, { words: "Never", on: "2026-10-09", from: "Private/P3/Plan" }),
      ).toThrow(/cannot be changed from here/);
    } finally {
      ctx.close();
    }
  });

  it("takes a YAML title as an alias, never a body heading, as for everyone", () => {
    const s = site("scoped-names-title", {
      "Notes/Today.md": "See [[Quarter plan]] and [[Quarter goals]].",
      "Topics/Q.md": "---\ntitle: Quarter plan\n---\n# Quarter goals\n\nThe quarter.",
      "Private/Q.md": "---\ntitle: Quarter plan\n---\nNot yours.",
    });
    expect(s.index.publicNames().aliases("quarter plan")).toEqual(["Topics/Q.md"]);
    expect(s.index.publicNames().aliases("quarter goals")).toEqual([]);
    expect(both(s.index, "Quarter plan")).toBe("Topics/Q.md");
    expect(both(s.index, "Quarter goals")).toBe(null);
    expect(s.index.resolver().resolveTarget("Quarter goals", "Notes/Today.md", false).to).toBe(
      null,
    );
  });

  it("finds a picture by name as it moves into Private and out again", () => {
    const s = site("scoped-names-photo", {
      "Notes/Today.md": "![[photo.png]]",
      "Attachments/photo.png": "PNG",
      "Topics/photo.png.md": "A note named like the picture.",
    });
    // The picture is shallower, so it is the answer while it may be seen.
    expect(both(s.index, "photo.png")).toBe("Attachments/photo.png");
    mkdirSync(join(s.root, "Private"));
    renameSync(join(s.root, "Attachments/photo.png"), join(s.root, "Private/photo.png"));
    s.index.sync();
    expect(s.index.resolver().resolveTarget("photo.png", "Notes/Today.md", false).to).toBe(
      "Private/photo.png",
    );
    expect(both(s.index, "photo.png")).toBe("Topics/photo.png.md");
    renameSync(join(s.root, "Private/photo.png"), join(s.root, "Attachments/photo.png"));
    s.index.sync();
    expect(both(s.index, "photo.png")).toBe("Attachments/photo.png");
  });

  it("follows another connection's commits: a privacy change at once, a new name once the resolver knows it", () => {
    const s = site("scoped-names-two", files);
    const other = new SearchIndex(s.v, join(dir, "scoped-names-two-cache"));
    try {
      const deep = "Projects/Work/Notes/Plan.md";
      expect(both(s.index, "Plan")).toBe(deep);
      // The other connection sees the public plan made private by a tag: this one's names follow
      // at once, though its resolver has not been told.
      s.put(deep, "---\naliases: [Roadmap]\n---\nNow private. #health");
      other.sync();
      const visible = publicOnly(s.index);
      const resolver = s.index.resolver();
      expect(
        resolver.resolveTarget("Plan", "Notes/Today.md", false, visible, s.index.publicNames()).to,
      ).toBe(null);
      expect(
        resolver.resolveTarget("Roadmap", "Notes/Today.md", false, visible, s.index.publicNames())
          .to,
      ).toBe(null);
      // A new public note written by the other connection is an answer once this resolver knows it.
      s.put("Notes/Plan.md", "A new public plan.");
      other.sync();
      expect(s.index.publicNames().notes("plan")).toEqual(["Notes/Plan.md"]);
      expect(both(s.index, "Plan")).toBe(null);
      // Told of the change, as the server's reader is (index-host.ts).
      s.index.refreshNames(["Notes/Plan.md", deep]);
      expect(both(s.index, "Plan")).toBe("Notes/Plan.md");
    } finally {
      other.close();
    }
  });
});
