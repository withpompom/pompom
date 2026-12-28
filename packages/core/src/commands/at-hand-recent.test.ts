// At hand, step 2 (docs/at-hand-plan.md, section 8): `recent` and `recent next` as commands, for the
// browser, the terminal with Private access and the terminal without it.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { featuresAtStart, type Piece } from "../features.ts";
import { FilingStore } from "../filing/store.ts";
import { runForClient } from "../privacy/egress.ts";
import { Scope } from "../privacy/scope.ts";
import { wall } from "../tasks/clock.ts";
import { macZone, remindersIn } from "../tasks/reminders.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { allows, type Client } from "./registry.ts";

// Near the real time, not a fixed date: history keeps recent undo for 7 days by the real clock
// (history.ts, #prune), so edits dated a week before the run were let go and the rows changed
// (both files failed from 12 November 2026, 11:00 UTC, a week after the old fixed date). Noon UTC
// of the run's day, so no test's hours cross a midnight however late it runs.
const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 12 * 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;
const TODAY = wall(NOW, macZone()).slice(0, 10);
let dir: string;
let vault: string;
let cache: string;

/** A note written by another app long before the test's clock, so its file time counts little. */
const put = (path: string, text = "# Note\n") => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
  const t = new Date(NOW - 20 * DAY);
  utimesSync(join(vault, path), t, t);
};
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};
interface RunOptions {
  client?: Client;
  now?: number;
  off?: Piece[];
  /** The terminal without Private access: through its scope. */
  scoped?: boolean;
}
function contextOf(o: RunOptions) {
  const features = o.off?.length
    ? { ...featuresAtStart(), ...Object.fromEntries(o.off.map((p) => [p, false])) }
    : undefined;
  return new Context({
    vault,
    cacheDir: cache,
    now: o.now ?? NOW,
    client: o.client ?? (o.scoped ? "cli" : "browser"),
    ...(features ? { features } : {}),
  });
}
async function run(name: string, input: Record<string, unknown>, o: RunOptions = {}) {
  const ctx = contextOf(o);
  try {
    ctx.index().sync();
    const c = command(name);
    const parsed = c.input.parse(input);
    const out = o.scoped ? (await runForClient(c, ctx, parsed)).output : await c.run(ctx, parsed);
    await ctx.finish();
    return out as Record<string, any>;
  } finally {
    ctx.close();
  }
}
const opened = (path: string, at: number, o: { kind?: string; tab?: string } = {}) =>
  run(
    "recent record",
    { kind: o.kind ?? "note", path, tab: o.tab ?? "tab-0123456789" },
    { now: at },
  );
const list = async (o: RunOptions & { note?: string } = {}) => {
  const { note, ...rest } = o;
  return (await run("recent", note ? { note } : {}, rest)).rows as {
    kind: string;
    what: string;
    title: string;
    target: string;
    reason: { kind: string };
    private?: true;
    madeFrom?: true;
  }[];
};
const titles = async (o: RunOptions & { note?: string } = {}) =>
  (await list(o)).map((r) => r.title);
/** A save by someone, as the writer records it. */
async function saved(path: string, text: string, author: string, now = NOW) {
  await savedAll([{ path, text, author, now }]);
}
/** Several saves through one context and one index sync, so a long run stays quick under load. */
async function savedAll(saves: { path: string; text: string; author: string; now: number }[]) {
  const ctx = contextOf({ now: saves[0]?.now ?? NOW });
  try {
    ctx.index().sync();
    for (const { path, text, author, now } of saves) {
      const file = join(vault, path);
      const expected = existsSync(file) ? sha256(readFileSync(file)) : null;
      ctx.writer().write({ path, content: text, expected, author, reason: "test" });
      // The writer keeps the real time; the test's clock is fixed.
      ctx
        .writer()
        .records.db.prepare(
          "update versions set at = ? where id = (select max(id) from versions where path = ?)",
        )
        .run(now, path);
      utimesSync(file, new Date(now), new Date(now));
    }
    await ctx.finish();
  } finally {
    ctx.close();
  }
}
function records<T>(fn: (ctx: Context) => T): T {
  const ctx = contextOf({});
  try {
    ctx.index().sync();
    return fn(ctx);
  } finally {
    ctx.close();
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-at-hand-recent-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("recent", () => {
  it("a saved answer private only through its source says so; a private note does not", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Notes/Open.md", "# Open\n\nWords. #health\n");
    put("Secret.md", "# Secret\n\nWords. #health\n");
    put(
      "Answers/A.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Notes/Open]]"\n---\n\nAnswer.\n',
    );
    await opened("Answers/A.md", NOW - 2 * 3_600_000);
    await opened("Secret.md", NOW - 3 * 3_600_000);
    const rows = await list();
    const answer = rows.find((r) => r.target === "Answers/A.md");
    const secret = rows.find((r) => r.target === "Secret.md");
    expect(answer).toMatchObject({ private: true, madeFrom: true });
    expect(secret?.private).toBe(true);
    expect(secret?.madeFrom).toBeUndefined();
    // Its source public again: no mark at all.
    put("Notes/Open.md", "# Open\n\nWords.\n");
    const again = (await list()).find((r) => r.target === "Answers/A.md");
    expect(again?.private).toBeUndefined();
    expect(again?.madeFrom).toBeUndefined();
  });

  it("lists a note only read, leaves out the note this tab shows and today's daily note", async () => {
    put("Hands.md", "# Hands\n");
    put("World models.md", "# World models\n");
    put(`Daily/${TODAY}.md`, "# Today\n");
    await opened("Hands.md", NOW - 2 * 3_600_000);
    await opened("World models.md", NOW - 3 * 3_600_000);
    await opened(`Daily/${TODAY}.md`, NOW - MIN);
    expect(await titles()).toEqual(expect.arrayContaining(["Hands", "World models"]));
    expect(await titles()).not.toContain("Today");
    expect(await titles({ note: "Hands.md" })).not.toContain("Hands");
    const rows = await list();
    expect(rows.find((r) => r.title === "Hands")?.reason.kind).toBe("opened");
  });

  it("Carry on: the note you saved in the last two hours, not the one open, not today's daily", async () => {
    put("Grippers.md", "# Grippers\n");
    put("Hands.md", "# Hands\n");
    await saved("Grippers.md", "# Grippers\nmore\n", "you", NOW - 30 * MIN);
    await saved(`Daily/${TODAY}.md`, "# Today\nwords\n", "you", NOW - 5 * MIN);
    const rows = await list();
    expect(rows[0]).toMatchObject({
      kind: "carry-on",
      title: "Grippers",
      reason: { kind: "writing" },
    });
    expect(rows.filter((r) => r.title === "Grippers")).toHaveLength(1);
    expect((await list({ note: "Grippers.md" })).some((r) => r.kind === "carry-on")).toBe(false);
    expect((await list({ now: NOW + 3 * 3_600_000 })).some((r) => r.kind === "carry-on")).toBe(
      false,
    );
  });

  it("an agent's edit is not counted; yours and another app's are", async () => {
    put("Mine.md", "# Mine\n");
    put("Agent's.md", "# Agent's\n");
    await saved("Mine.md", "# Mine\nmore\n", "you", NOW - 3 * DAY);
    await saved("Agent's.md", "# Agent's\nmore\n", "Claude", NOW - MIN);
    const rows = await list({ now: NOW + 3 * 3_600_000 });
    expect(rows.map((r) => r.title)).toContain("Mine");
    expect(rows.map((r) => r.title)).not.toContain("Agent's");
  });

  it("an imported vault with no opens is listed by file time", async () => {
    for (const [i, n] of ["A", "B", "C"].entries()) {
      put(`${n}.md`, `# ${n}\n`);
      const t = new Date(NOW - (i + 1) * DAY);
      utimesSync(join(vault, `${n}.md`), t, t);
    }
    expect(await titles()).toEqual(["A", "B", "C"]);
  });

  it("a new note at a trashed note's path starts with no opens; one put back under another name keeps them", async () => {
    put("Hands.md", "# Hands\n");
    put("Other.md", "# Other\n");
    for (let i = 0; i < 3; i++) await opened("Hands.md", NOW - i * MIN);
    const { id } = (await run("note trash", { note: "Hands.md" }, { client: "cli" })) as {
      id: string;
    };
    expect(await titles()).not.toContain("Hands");
    put("Hands.md", "# Hands, new\n");
    const fresh = await list();
    expect(fresh.find((r) => r.title === "Hands, new")?.reason.kind).not.toBe("opened-today");
    rmSync(join(vault, "Hands.md"));
    await run("trash restore", { id, as: "Hands again.md" }, { client: "cli" });
    const back = await list();
    expect(back.find((r) => r.target === "Hands again.md")?.reason).toMatchObject({
      kind: "opened-today",
      count: 3,
    });
  });

  it("Waiting: an interrupted change and filing's passages, each gone with its piece off", async () => {
    put("Hands.md", "# Hands\n");
    records((ctx) => {
      ctx
        .writer()
        .records.db.prepare(
          "insert into changes(kind, author, reason, state, at) values ('folder move', 'you', 'Moved folder Projects to Archive', 'needs-you', ?)",
        )
        .run(NOW - MIN);
      new FilingStore(ctx.writer().records.db).show([
        {
          id: "s1",
          run: "abcdefabcdef",
          key: "k",
          day: `Daily/${TODAY}.md`,
          dayHash: "h",
          pos: 0,
          passageHash: "p",
          dest: "Hands.md",
          destId: "",
          destHash: "d",
          sectionHash: "s",
          at: NOW - MIN,
        },
      ]);
    });
    const rows = await list();
    expect(rows.filter((r) => r.kind === "waiting").map((r) => r.title)).toEqual([
      "Finish moving Projects",
      "1 passage to show in other notes",
    ]);
    expect((await list({ off: ["night-filing"] })).map((r) => r.what)).not.toContain("filing");
  });

  it("a reminder missed today is a Waiting row with its time and words", async () => {
    put(`Daily/${TODAY}.md`, "# Today\n\n- [ ] 09:00 Call the bank\n");
    const key = records(
      (ctx) => remindersIn(ctx.vault(), ctx.index(), `Daily/${TODAY}.md`, macZone())?.[0]?.key,
    );
    expect(key).toBeTypeOf("string");
    records((ctx) =>
      ctx.writer().records.claimReminder({
        key: key as string,
        state: "missed",
        at: NOW - 3 * 3_600_000,
        path: `Daily/${TODAY}.md`,
        day: TODAY,
        time: "09:00",
        actionId: "a1",
      }),
    );
    const row = (await list()).find((r) => r.kind === "waiting");
    expect(row).toMatchObject({
      what: "reminder",
      title: "09:00 Call the bank",
      reason: { kind: "missed" },
    });
    // It opens its note: not offered to an asker that cannot open notes.
    const skipped = (await run("recent", { skip: ["note"] })).rows as { kind: string }[];
    expect(skipped.filter((r) => r.kind === "waiting")).toEqual([]);
  });

  it("the terminal without Private access: no private note, no interrupted change or filing passage", async () => {
    put("Hands.md", "# Hands\n");
    put("Private/Secret plan.md", "# Secret plan\n");
    await opened("Hands.md", NOW - MIN);
    await opened("Private/Secret plan.md", NOW - 2 * MIN);
    records((ctx) =>
      ctx
        .writer()
        .records.db.prepare(
          "insert into changes(kind, author, reason, state, at) values ('folder move', 'you', 'Moved folder Private to Archive', 'needs-you', ?)",
        )
        .run(NOW - MIN),
    );
    const browser = await list();
    expect(browser.find((r) => r.title === "Secret plan")?.private).toBe(true);
    const terminal = await list({ scoped: true });
    const text = JSON.stringify(terminal);
    expect(text).not.toMatch(/Secret|Private/);
    expect(terminal.map((r) => r.title)).toContain("Hands");
    expect(terminal.some((r) => r.what === "change" || r.what === "filing")).toBe(false);
  });

  it("a private note's opens never count towards a public copy with the same id:", async () => {
    put("Private/Plan.md", "---\nid: plan-1\n---\n# Plan\n");
    put("Plan copy.md", "---\nid: plan-1\n---\n# Plan copy\n");
    for (let i = 0; i < 3; i++) await opened("Private/Plan.md", NOW - i * MIN);
    const terminal = await run("recent", {}, { scoped: true });
    const copy = (terminal.rows as { title: string; reason: { kind: string } }[]).find(
      (r) => r.title === "Plan copy",
    );
    expect(copy?.reason.kind ?? "absent").not.toBe("opened-today");
    // Nor does the record's size tell that private notes were opened.
    expect(terminal.remembered).toBe(0);
    expect((await run("recent", {})).remembered).toBe(3);
  });

  it("another app's edit after an agent's counts; an agent's newest edits do not hide yours", async () => {
    put("Shared.md", "# Shared\n");
    await saved("Shared.md", "# Shared\nby the agent\n", "Claude", NOW - 3 * DAY);
    // Then edited in another app: the file is newer than Pompom's last version of it.
    const later = new Date(NOW - 2 * DAY);
    utimesSync(join(vault, "Shared.md"), later, later);
    // The representative save above exercises the writer. Prepare the paging fixture directly:
    // seventy newer agent versions must not hide the older edit from another app.
    records((ctx) => {
      for (let i = 0; i < 70; i++) {
        const path = `Agent ${i}.md`;
        const text = `# Agent ${i}\nmore\n`;
        const at = NOW - i * MIN;
        put(path, text);
        ctx.writer().records.keepVersion(path, Buffer.from(text), {
          author: "Claude",
          reason: "test",
          at,
        });
        utimesSync(join(vault, path), new Date(at), new Date(at));
      }
    });
    const rows = await titles();
    expect(rows).toContain("Shared");
    expect(rows.filter((t) => t.startsWith("Agent"))).toEqual([]);
    // The terminal without Private access reads its scope a page at a time too.
    const terminal = await titles({ scoped: true });
    expect(terminal).toContain("Shared");
    expect(terminal.filter((t) => t.startsWith("Agent"))).toEqual([]);
  }, 120_000);

  it("an opened note's own edit counts, however many notes were edited since", async () => {
    for (let i = 0; i < 64; i++) {
      put(`Yesterday ${i}.md`, `# Yesterday ${i}\n`);
      const t = new Date(NOW - DAY);
      utimesSync(join(vault, `Yesterday ${i}.md`), t, t);
    }
    put("Target.md", "# Target\n");
    const t = new Date(NOW - 2 * DAY);
    utimesSync(join(vault, "Target.md"), t, t);
    await opened("Target.md", NOW - 3 * DAY);
    // Its edit (2 days) and its open (3 days) together outrank an edit from yesterday alone.
    expect((await titles())[0]).toBe("Target");
    expect((await titles({ scoped: true }))[0]).toBe("Target");
  });

  it("a public note made where a private one was opened inherits nothing in the terminal", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put("Plan.md", "# Plan\n\n#secret\n");
    for (let i = 0; i < 3; i++) await opened("Plan.md", NOW - i * MIN);
    rmSync(join(vault, "Plan.md"));
    await list();
    put("Plan.md", "# Plan\n");
    const terminal = await run("recent", {}, { scoped: true });
    const row = (terminal.rows as { title: string; reason: { kind: string } }[]).find(
      (r) => r.title === "Plan",
    );
    expect(row?.reason.kind ?? "absent").not.toBe("opened-today");
    expect(terminal.remembered).toBe(0);
  });

  it("private saves never push your public note out of the terminal's Carry on", async () => {
    put("Hands.md", "# Hands\n");
    await saved("Hands.md", "# Hands\nmore\n", "you", NOW - 60 * MIN);
    for (let i = 0; i < 51; i++) put(`Private/S${i}.md`, `# S${i}\n`);
    await savedAll(
      Array.from({ length: 51 }, (_, i) => ({
        path: `Private/S${i}.md`,
        text: `# S${i}\nmore\n`,
        author: "you",
        now: NOW - 30 * MIN + i * 1000,
      })),
    );
    const rows = await list({ scoped: true });
    expect(rows[0]).toMatchObject({ kind: "carry-on", title: "Hands" });
  }, 60_000);

  it("a private missed reminder costs the terminal nothing: no note is read for it", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put(`Daily/${TODAY}.md`, "# Today\n\n#secret\n\n- [ ] 09:00 Call the clinic\n");
    const key = records(
      (ctx) => remindersIn(ctx.vault(), ctx.index(), `Daily/${TODAY}.md`, macZone())?.[0]?.key,
    );
    records((ctx) =>
      ctx.writer().records.claimReminder({
        key: key as string,
        state: "missed",
        at: NOW - 3 * 3_600_000,
        path: `Daily/${TODAY}.md`,
        day: TODAY,
        time: "09:00",
        actionId: "a1",
      }),
    );
    const tasks = vi.spyOn(Scope.prototype, "tasks");
    const reads = vi.spyOn(Scope.prototype, "atHandReminders");
    try {
      const rows = await list({ scoped: true });
      expect(rows.some((r) => r.kind === "waiting")).toBe(false);
      expect(tasks).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
    } finally {
      tasks.mockRestore();
      reads.mockRestore();
    }
  });

  it("a missed notice before a task is a Waiting row in the terminal as in the browser", async () => {
    put(`Daily/${TODAY}.md`, `# Today\n\n- [ ] 15:00 Call the bank (@${TODAY} 09:00)\n`);
    const notice = records((ctx) =>
      remindersIn(ctx.vault(), ctx.index(), `Daily/${TODAY}.md`, macZone())?.find(
        (r) => r.kind === "notice",
      ),
    );
    expect(notice).toBeDefined();
    records((ctx) =>
      ctx.writer().records.claimReminder({
        key: notice?.key as string,
        state: "missed",
        at: NOW - 3 * 3_600_000,
        path: `Daily/${TODAY}.md`,
        day: TODAY,
        time: "09:00",
        actionId: "a1",
      }),
    );
    for (const scoped of [false, true]) {
      const row = (await list({ scoped })).find((r) => r.kind === "waiting");
      expect(row, String(scoped)).toMatchObject({ what: "reminder", reason: { kind: "missed" } });
    }
  });

  it("never records Pompom's own or hidden places", async () => {
    put(".obsidian/app.md", "x\n");
    await expect(opened(".obsidian/app.md", NOW)).rejects.toThrow(/no such thing/);
  });

  it("the browser lists its own conversations; the terminal never lists the browser's", async () => {
    put("Hands.md", "# Hands\n");
    records((ctx) => {
      const threads = ctx.writer().records.threads;
      const owner = { vault: ctx.vault().root, client: "browser" as const };
      const t = threads.create(owner, NOW - DAY);
      threads.addTurn(
        t.id,
        owner,
        t.revision,
        {
          question: "What did I decide about grippers?",
          answer: null,
          sources: null,
          sent: null,
          private: false,
        },
        NOW - DAY,
      );
    });
    const browser = await list();
    expect(browser.find((r) => r.what === "conversation")).toMatchObject({
      title: "What did I decide about grippers?",
      reason: { kind: "asked" },
    });
    expect((await list({ client: "cli" })).some((r) => r.what === "conversation")).toBe(false);
    expect((await list({ off: ["ask-followups"] })).some((r) => r.what === "conversation")).toBe(
      false,
    );
  });

  it("is never offered to a guest or Claude Desktop, nor is recent next", () => {
    for (const name of ["recent", "recent next"])
      for (const client of ["guest", "control"] as Client[])
        expect(allows(command(name), client), `${name} ${client}`).toBe(false);
  });
});

describe("recent next", () => {
  const follow = async (from: string, to: string, at: number, tab = "tab-0123456789") => {
    await opened(from, at, { tab });
    await opened(to, at + MIN, { tab });
  };

  it("from two follows in one tab, none from one, none across tabs", async () => {
    for (const n of ["Hands", "Grippers", "Once", "Elsewhere"]) put(`${n}.md`, `# ${n}\n`);
    await follow("Hands.md", "Grippers.md", NOW - 3 * DAY);
    await follow("Hands.md", "Grippers.md", NOW - DAY);
    await follow("Hands.md", "Once.md", NOW - 2 * DAY);
    await opened("Hands.md", NOW - 30 * MIN, { tab: "tab-aaaaaaaaaa" });
    await opened("Elsewhere.md", NOW - 29 * MIN, { tab: "tab-bbbbbbbbbb" });
    await opened("Hands.md", NOW - 20 * MIN, { tab: "tab-aaaaaaaaaa" });
    await opened("Elsewhere.md", NOW - 19 * MIN, { tab: "tab-bbbbbbbbbb" });
    const out = await run("recent next", { note: "Hands.md" });
    expect(out.notes).toEqual([{ path: "Grippers.md", title: "Grippers", count: 2 }]);
  });

  it("without Private access, a private note answers as a missing one, and a public note's list leaves private ones out", async () => {
    put("Hands.md", "# Hands\n");
    put("Private/Secret.md", "# Secret\n");
    await follow("Hands.md", "Private/Secret.md", NOW - 2 * DAY);
    await follow("Hands.md", "Private/Secret.md", NOW - DAY);
    await follow("Private/Secret.md", "Hands.md", NOW - 3 * DAY);
    await follow("Private/Secret.md", "Hands.md", NOW - 4 * DAY);
    expect((await run("recent next", { note: "Hands.md" })).notes).toHaveLength(1);
    expect((await run("recent next", { note: "Hands.md" }, { scoped: true })).notes).toEqual([]);
    // A missing note and a hidden one are answered alike, with nothing: a note just moved is asked
    // about under its old path by the browser, which must not see an error for it.
    const missing = await run("recent next", { note: "Nowhere.md" }, { scoped: true });
    const hidden = await run("recent next", { note: "Private/Secret.md" }, { scoped: true });
    expect(hidden).toEqual(missing);
    expect(missing).toEqual({ now: NOW, notes: [] });
    expect(await run("recent next", { note: "Nowhere.md" })).toEqual({ now: NOW, notes: [] });
  });
});

describe("the switch in Settings (at_hand_remember)", () => {
  const remember = (to: "on" | "off") =>
    run("settings set", { name: "at_hand_remember", value: to }, { client: "cli" });

  it("off: nothing recorded, what was kept unused, the list by edit time, no quiet line; on again, the kept opens count", async () => {
    for (const [i, n] of ["A", "B", "C"].entries()) {
      put(`${n}.md`, `# ${n}\n`);
      const t = new Date(NOW - (i + 1) * DAY);
      utimesSync(join(vault, `${n}.md`), t, t);
    }
    for (let i = 0; i < 3; i++) await opened("C.md", NOW - (i + 1) * MIN);
    expect((await titles())[0]).toBe("C");
    await remember("off");
    expect((await opened("B.md", NOW)).recorded).toBe(false);
    const off = await run("recent", {});
    expect(off.rows.map((r: { title: string }) => r.title)).toEqual(["A", "B", "C"]);
    expect(off).toMatchObject({ remembering: false, quietLine: false });
    // The terminal without Private access hears the same.
    expect(await run("recent", {}, { scoped: true })).toMatchObject({
      remembering: false,
      quietLine: false,
    });
    await remember("on");
    const on = await run("recent", {});
    expect(on.rows[0].title).toBe("C");
    expect(on).toMatchObject({ remembering: true, remembered: 3, quietLine: true });
    // The open asked to be kept while off was not kept.
    expect(on.rows.find((r: { title: string }) => r.title === "B")?.reason.kind).toBe("edited");
  });

  it("off: Often next is empty; settings show gives the value", async () => {
    for (const n of ["Hands", "Grippers"]) put(`${n}.md`, `# ${n}\n`);
    for (const at of [NOW - 2 * DAY, NOW - DAY]) {
      await opened("Hands.md", at);
      await opened("Grippers.md", at + MIN);
    }
    expect((await run("recent next", { note: "Hands.md" })).notes).toHaveLength(1);
    await remember("off");
    expect((await run("recent next", { note: "Hands.md" })).notes).toEqual([]);
    expect((await run("settings show", {}, { client: "cli" })).settings.at_hand_remember).toBe(
      "off",
    );
    expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).toMatch(/^at_hand_remember: off$/m);
  });
});

describe("recent check", () => {
  /** Pompom's own clock for changes: real time, so the answer's time is taken from it. */
  const answerNow = () => Date.now() - 1000;

  it("follows Pompom's renames and moves since the answer to where a note is now, never to a namesake", async () => {
    put("Hands.md", "# Hands\n");
    put("Elsewhere/Hands.md", "# Hands\n");
    const since = answerNow();
    await run("note rename", { note: "Hands.md", name: "Grippers" }, { client: "cli" });
    expect(await run("recent check", { path: "Hands.md", since })).toEqual({
      there: false,
      movedTo: "Grippers.md",
    });
    expect(await run("recent check", { path: "Grippers.md", since })).toEqual({ there: true });
    // Without the answer's time nothing is followed.
    expect(await run("recent check", { path: "Hands.md" })).toEqual({ there: false });
    // Moved twice: followed to the end.
    await run("note rename", { note: "Grippers.md", name: "Fingers" }, { client: "cli" });
    expect((await run("recent check", { path: "Hands.md", since })).movedTo).toBe("Fingers.md");
    // A new note at a path the chain passed through is another one: the chain's end is taken.
    put("Grippers.md", "# Someone else\n");
    expect((await run("recent check", { path: "Hands.md", since })).movedTo).toBe("Fingers.md");
    // Trashed: not there, and not moved anywhere a row should open.
    await run("note trash", { note: "Fingers.md" }, { client: "cli" });
    expect(await run("recent check", { path: "Hands.md", since })).toEqual({ there: false });
    // Gone outside Pompom: nothing to follow, whatever shares its title.
    put("Lost.md", "# Hands\n");
    rmSync(join(vault, "Lost.md"));
    expect(await run("recent check", { path: "Lost.md", since })).toEqual({ there: false });
  });

  it("an address with no time of its own never opens a note made since where the moved one went (Codex, 17 December 2026)", async () => {
    const at = () => run("recent check", { path: "Plan.md", once: true });
    put("Plan.md", "# Plan\n");
    await run("note move", { note: "Plan.md", folder: "Work" }, { client: "cli" });
    await run("note move", { note: "Work/Plan.md", folder: "Home" }, { client: "cli" });
    expect(await at()).toEqual({ there: false, movedTo: "Home/Plan.md" });
    // Where it passed through, then where it went: another note there now.
    rmSync(join(vault, "Home/Plan.md"));
    await run("note new", { name: "Plan", text: "Another.", folder: "Home" }, { client: "cli" });
    expect(existsSync(join(vault, "Home/Plan.md"))).toBe(true);
    expect(await at()).toEqual({ there: false });
  });

  it("an address with no time of its own follows a note its folder took along", async () => {
    put("Old/Trip.md", "# Trip\n");
    await run("folder rename", { folder: "Old", name: "New" }, { client: "cli" });
    expect(await run("recent check", { path: "Old/Trip.md", once: true })).toEqual({
      there: false,
      movedTo: "New/Trip.md",
    });
  });

  it("an address with no time of its own follows the one note moved from there, and no other (12 December 2026)", async () => {
    const at = () => run("recent check", { path: "Meeting.md", once: true });
    put("Meeting.md", "# Monday\n");
    put("Other/Meeting.md", "# Elsewhere\n");
    expect(await at()).toEqual({ there: true });
    await run("note move", { note: "Meeting.md", folder: "Work" }, { client: "cli" });
    expect(await at()).toEqual({ there: false, movedTo: "Work/Meeting.md" });
    // Another made there since, and gone: whose address it was is not known.
    await run("note new", { name: "Meeting", text: "Tuesday." }, { client: "cli" });
    rmSync(join(vault, "Meeting.md"));
    expect(await at()).toEqual({ there: false });
    // Two moved from there.
    put("Meeting.md", "# Wednesday\n");
    await run("note move", { note: "Meeting.md", folder: "Home" }, { client: "cli" });
    expect(await at()).toEqual({ there: false });
  });

  it("a move from the same path before the answer was of another note: not followed", async () => {
    put("Plan.md", "# Plan\n");
    await run("note rename", { note: "Plan.md", name: "Old plan" }, { client: "cli" });
    // A new Plan.md, listed after that rename, then removed outside Pompom.
    put("Plan.md", "# Plan, new\n");
    const since = Date.now() + 1;
    await new Promise((r) => setTimeout(r, 5));
    rmSync(join(vault, "Plan.md"));
    expect(await run("recent check", { path: "Plan.md", since })).toEqual({ there: false });
  });
});

describe("the switch off, past 30 days", () => {
  it("opens past 30 days are let go while the switch is off too", async () => {
    put("Old.md", "# Old\n");
    await opened("Old.md", NOW);
    await run("settings set", { name: "at_hand_remember", value: "off" }, { client: "cli" });
    await run("recent", {}, { now: NOW + 31 * DAY });
    // Read straight from the file, without the reading that lets old opens go.
    const db = new Database(join(cache, "at-hand.sqlite"), { readonly: true });
    try {
      expect((db.prepare("select count(*) as n from opens").get() as { n: number }).n).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe("a server's held record (docs/at-hand-plan.md, section 6)", () => {
  /** As the server asks: one index and one writer, a new Context for each ask. */
  function server() {
    const host = contextOf({});
    host.index().sync();
    const ask = async (name: string, input: Record<string, unknown>, now = NOW) => {
      const ctx = new Context({
        index: host.index(),
        writer: host.writer(),
        cacheDir: cache,
        now,
        client: "browser",
      });
      const c = command(name);
      const out = (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
      await ctx.finish();
      return out;
    };
    const titles = async (now = NOW) =>
      ((await ask("recent", {}, now)).rows as { title: string }[]).map((r) => r.title);
    return { host, ask, titles };
  }

  it("opens the record once for many asks, and still sees every open, Forget and a cache made again", async () => {
    put("A.md", "# Alpha\n");
    put("B.md", "# Beta\n");
    const s = server();
    try {
      const { OpenRecord } = await import("../athand/record.ts");
      const opens = vi.spyOn(OpenRecord, "ifExists");
      const tab = "tab-0123456789";
      await s.ask("recent record", { kind: "note", path: "A.md", tab }, NOW - 5 * MIN);
      await s.ask("recent record", { kind: "note", path: "A.md", tab }, NOW - 4 * MIN);
      opens.mockClear();
      expect((await s.titles())[0]).toBe("A");
      for (const m of [3, 2, 1])
        await s.ask("recent record", { kind: "note", path: "B.md", tab }, NOW - m * MIN);
      expect((await s.titles())[0]).toBe("B");
      await s.titles();
      // The writer's held record: opened by the first ask, never again (each ask used to open
      // the file and run the access check, a few milliseconds at every keystroke's bar).
      expect(opens).toHaveBeenCalledTimes(1);
      expect((await s.ask("recent", {})).remembered).toBe(5);
      await s.ask("recent forget", {});
      expect((await s.ask("recent", {})).remembered).toBe(0);
      opens.mockRestore();
      // The cache deleted while the server runs, then an open made again: the new file is read.
      // Windows keeps an open file from being deleted, so there it cannot happen.
      if (process.platform === "win32") return;
      rmSync(join(cache, "at-hand.sqlite"));
      rmSync(join(cache, "at-hand.sqlite-wal"), { force: true });
      rmSync(join(cache, "at-hand.sqlite-shm"), { force: true });
      expect((await s.ask("recent", {})).remembered).toBe(0);
      await s.ask("recent record", { kind: "note", path: "A.md", tab }, NOW - MIN);
      expect((await s.ask("recent", {})).remembered).toBe(1);
    } finally {
      s.host.close();
    }
  });
});
