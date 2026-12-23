// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests
// The At hand tab, step 2 (docs/at-hand-tab-plan.md, sections 3, 4, 6 and 8): `at-hand`, its three
// groups composed in core so each thing is listed once, for the browser and the terminal without
// Private access, on a fixed clock.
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { featuresAtStart, type Piece } from "../features.ts";
import { runForClient } from "../privacy/egress.ts";
import { wall } from "../tasks/clock.ts";
import { macZone } from "../tasks/reminders.ts";
import { sha256 } from "../write/records.ts";
import { COMMANDS, commandsOn } from "./all.ts";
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
  }[];
};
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
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-at-hand-recent-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const tab = (input: Record<string, unknown> = {}, o: RunOptions = {}) => run("at-hand", input, o);
const paths = (rows: { path?: string; target?: string }[]) => rows.map((r) => r.path ?? r.target);
const DAILY = `Daily/${TODAY}.md`;
/** `to` opened soon after `from`, in one tab, `times` times over the last days. */
async function follows(from: string, to: string, times = 2) {
  for (let n = 0; n < times; n++) {
    const at = NOW - (n + 1) * 3_600_000;
    await opened(from, at);
    await opened(to, at + MIN);
  }
}

describe("at-hand", () => {
  it("lists Pinned before Next before Recent, each thing once", async () => {
    for (const n of ["Alpha", "Beta", "Gamma", "Delta", "Hands"]) put(`${n}.md`, `# ${n}\n`);
    put(DAILY, "# Today\n\n[[Alpha]] and [[Beta]] and [[Gamma]].\n");
    await run("pin add", { path: "Alpha" });
    await follows("Hands.md", "Delta.md");
    await opened("Beta.md", NOW - 30 * MIN);
    await opened("Gamma.md", NOW - 20 * MIN);
    const out = await tab({ note: "Hands.md" });
    expect(paths(out.pinned)).toEqual(["Alpha.md"]);
    expect(out.next.map((n: any) => [n.path, n.reason])).toEqual([
      ["Delta.md", "often"],
      ["Beta.md", "today"],
      ["Gamma.md", "today"],
    ]);
    const all = [...paths(out.pinned), ...paths(out.next), ...paths(out.recent)];
    expect(new Set(all).size).toBe(all.length);
    expect(paths(out.recent)).not.toContain("Hands.md");
    expect(paths(out.recent)).not.toContain(DAILY);
    expect(out.recent.every((r: any) => r.kind !== "waiting")).toBe(true);
  });

  it("Next: with no note in front, today's links alone; on today's daily note, Often next alone; with the record off, today's links alone", async () => {
    for (const n of ["Alpha", "Beta", "Hands"]) put(`${n}.md`, `# ${n}\n`);
    put(DAILY, "# Today\n\nSee [[Alpha#Grip]], [[Beta]], [[Alpha]] and [[Nowhere]].\n");
    await follows("Hands.md", "Beta.md");
    await follows(DAILY, "Hands.md");
    // A heading link counts as its note, once; a link to nothing is left out.
    expect((await tab()).next.map((n: any) => [n.path, n.reason])).toEqual([
      ["Alpha.md", "today"],
      ["Beta.md", "today"],
    ]);
    expect((await tab({ note: DAILY })).next.map((n: any) => [n.path, n.reason])).toEqual([
      ["Hands.md", "often"],
    ]);
    expect((await tab({ note: "Hands.md" })).next.map((n: any) => n.reason)).toEqual([
      "often",
      "today",
    ]);
    put("pompom.yaml", "version: 1\nat_hand_remember: false\n");
    expect((await tab({ note: "Hands.md" })).next.map((n: any) => [n.path, n.reason])).toEqual([
      ["Alpha.md", "today"],
      ["Beta.md", "today"],
    ]);
  });

  it("Often next with a pinned note among its three still lists three when there are", async () => {
    for (const n of ["Hands", "A", "B", "C", "D"]) put(`${n}.md`, `# ${n}\n`);
    await follows("Hands.md", "A.md", 5);
    await follows("Hands.md", "B.md", 4);
    await follows("Hands.md", "C.md", 3);
    await follows("Hands.md", "D.md", 2);
    await run("pin add", { path: "A" });
    const out = await tab({ note: "Hands.md" });
    expect(out.next.map((n: any) => n.path)).toEqual(["B.md", "C.md", "D.md"]);
    // recent next, the bar's, is as it was.
    expect((await run("recent next", { note: "Hands.md" })).notes.map((n: any) => n.path)).toEqual([
      "A.md",
      "B.md",
      "C.md",
    ]);
  });

  it("keeps at most six Next rows, at most five of them from today's note", async () => {
    const names = Array.from({ length: 8 }, (_, n) => `Link ${n}`);
    for (const n of [...names, "Hands", "X", "Y"]) put(`${n}.md`, `# ${n}\n`);
    put(DAILY, `# Today\n\n${names.map((n) => `[[${n}]]`).join(" ")}\n`);
    expect((await tab()).next).toHaveLength(5);
    await follows("Hands.md", "X.md");
    await follows("Hands.md", "Y.md");
    const out = await tab({ note: "Hands.md" });
    expect(out.next.map((n: any) => n.reason)).toEqual([
      "often",
      "often",
      "today",
      "today",
      "today",
      "today",
    ]);
  });

  it("Recent still fills ten rows when the newest candidates are all pinned or in Next, and the bar keeps eight", async () => {
    const saves: { path: string; text: string; author: string; now: number }[] = [];
    // 70 notes edited by you, the newest 66 pinned: past the first page of candidates.
    for (let n = 0; n < 70; n++) {
      put(`N${n}.md`, `# N${n}\n`);
      saves.push({
        path: `N${n}.md`,
        text: `# N${n}\nedited\n`,
        author: "you",
        now: NOW - ((n + 1) * DAY) / 10 - 3 * 3_600_000,
      });
    }
    await savedAll(saves);
    const pins = ["version: 1", "pins:", ...Array.from({ length: 66 }, (_, n) => `  - N${n}.md`)];
    put("pompom.yaml", `${pins.join("\n")}\n`);
    for (let n = 70; n < 76; n++) put(`N${n}.md`, `# N${n}\n`);
    const out = await tab();
    expect(out.pinned).toHaveLength(66);
    expect(out.recent.length).toBeGreaterThanOrEqual(4);
    expect(paths(out.recent).every((p) => !paths(out.pinned).includes(p))).toBe(true);
    // Ten when there are ten to give.
    for (let n = 70; n < 76; n++) await opened(`N${n}.md`, NOW - (n - 69) * MIN);
    expect((await tab()).recent).toHaveLength(10);
    expect((await run("recent", {})).rows).toHaveLength(8);
    expect((await tab({ limit: 6 })).recent).toHaveLength(6);
  });

  it("leaves the bar's rows as they were at the edge of a page of edits (Codex, 7 November 2026)", async () => {
    // One edit time for all, so the page's order is the path's: 48 agents' edits, today's daily
    // note, the note in front and Z00 to Z13 fill the first page of 64; a0 to a9 are on the next.
    const at = NOW - 3_600_000;
    const touch = (path: string) => {
      put(path, `# ${path}\n`);
      utimesSync(join(vault, path), new Date(at), new Date(at));
    };
    const agents = Array.from({ length: 48 }, (_, n) => `A${String(n).padStart(2, "0")}.md`);
    for (const p of agents) put(p, "# A\n");
    await savedAll(
      agents.map((path) => ({ path, text: "# A\nby an agent\n", author: "Claude", now: at })),
    );
    touch(DAILY);
    touch("F.md");
    for (let n = 0; n < 14; n++) touch(`Z${String(n).padStart(2, "0")}.md`);
    for (let n = 0; n < 10; n++) touch(`a${n}.md`);
    const rows = await list({ note: "F.md" });
    expect(rows.map((r) => r.target)).toEqual(
      Array.from({ length: 8 }, (_, n) => `Z${String(n).padStart(2, "0")}.md`),
    );
  });

  it("the terminal without Private access is told nothing of what was opened from outside the vault", async () => {
    expect(Object.keys(await tab({}, { scoped: true }))).not.toContain("outside");
    expect(await tab({}, { client: "browser" })).toHaveProperty("outside");
  });

  it("an asker that cannot open notes is given none: no pinned note, no Next, no edits (Codex, 7 November 2026)", async () => {
    for (const n of ["Alpha", "Beta", "Hands"]) put(`${n}.md`, `# ${n}\n`);
    put("Folder/Inside.md", "# Inside\n");
    put(DAILY, "# Today\n\n[[Alpha]] and [[Beta]].\n");
    await run("pin add", { path: "Alpha" });
    await run("pin add", { path: "Folder" });
    await follows("Hands.md", "Beta.md");
    await opened("Folder", NOW - 10 * MIN, { kind: "folder" });
    await saved("Hands.md", "# Hands\n\nWritten just now.\n", "you", NOW - 5 * MIN);
    // As before for everyone else: notes in every group.
    const all = await tab({ note: "Hands.md" });
    expect(paths(all.pinned)).toEqual(["Folder", "Alpha.md"]);
    expect(all.next.length).toBeGreaterThan(0);
    expect(all.recent.some((r: any) => r.what === "note")).toBe(true);
    const bar = await run("recent", {});
    expect(bar.rows.some((r: any) => r.what === "note")).toBe(true);
    // With notes skipped: only what is not a note, in every group and in the bar's list.
    const out = await tab({ note: "Hands.md", skip: ["note"] });
    expect(paths(out.pinned)).toEqual(["Folder"]);
    expect(out.next).toEqual([]);
    // The folder is pinned, so it takes no Recent row; nothing else is left.
    expect(out.recent).toEqual([]);
    const skipped = await run("recent", { skip: ["note"] });
    expect(skipped.rows.filter((r: any) => r.kind !== "waiting").map((r: any) => r.what)).toEqual([
      "folder",
    ]);
    // Folders skipped instead: the folder's pin and row go, the notes stay.
    const noFolders = await tab({ note: "Hands.md", skip: ["folder"] });
    expect(paths(noFolders.pinned)).toEqual(["Alpha.md"]);
    expect(paths(noFolders.recent)).not.toContain("Folder");
  });

  it("refuses with the piece off", async () => {
    const off = { ...featuresAtStart(), "at-hand": false };
    expect(commandsOn(off).some((c) => c.name === "at-hand")).toBe(false);
    expect(commandsOn(featuresAtStart()).some((c) => c.name === "at-hand")).toBe(true);
  });

  it("the terminal without Private access: a private daily note's links not read, links into Private left out, no private pin, Next or Carry on", async () => {
    for (const n of ["Alpha", "Hands"]) put(`${n}.md`, `# ${n}\n`);
    put("Private/Health.md", "# Health\n");
    put(DAILY, "# Today\n\n[[Health]] and [[Alpha]].\n");
    put("Private/Diary.md", "# Diary\n");
    await saved("Private/Diary.md", "# Diary\ndays\n", "you", NOW - 10 * MIN);
    // Carry on: the private note on Pompom's screens, never for this terminal.
    expect((await tab()).recent[0]).toMatchObject({ kind: "carry-on", target: "Private/Diary.md" });
    const scopedOut = JSON.stringify(await tab({}, { scoped: true }));
    expect(scopedOut).not.toContain("Diary");
    expect(scopedOut).not.toContain("Health");
    await run("pin add", { path: "Health" });
    await follows("Hands.md", "Private/Health.md");
    const full = await tab({ note: "Hands.md" });
    expect(full.next.map((n: any) => [n.path, n.reason, n.private ?? false])).toEqual([
      ["Alpha.md", "today", false],
    ]);
    expect(paths(full.pinned)).toEqual(["Private/Health.md"]);
    // Pinned, it is in no other group.
    expect(paths((await tab()).recent)).not.toContain("Private/Health.md");
    const out = await tab({ note: "Hands.md" }, { scoped: true });
    expect(out.pinned).toEqual([]);
    expect(out.next.map((n: any) => n.path)).toEqual(["Alpha.md"]);
    expect(JSON.stringify(out)).not.toContain("Health");
    // A private daily note: its links are not read at all.
    put(DAILY, "---\ntags: [secret]\n---\n\n[[Alpha]]\n");
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    expect((await tab({}, { scoped: true })).next).toEqual([]);
    expect((await tab({})).next.map((n: any) => n.path)).toEqual(["Alpha.md"]);
  });

  it("on Pompom's screens, a private daily note's links show, private ones with their ring", async () => {
    put("Alpha.md", "# Alpha\n");
    put("Private/Health.md", "# Health\n");
    put(DAILY, "# Today\n\n[[Health]] and [[Alpha]].\n");
    expect((await tab()).next.map((n: any) => [n.path, n.private ?? false])).toEqual([
      ["Private/Health.md", true],
      ["Alpha.md", false],
    ]);
  });

  it("the terminal without Private access: a saved answer made from a private note is pinned privately and left out", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put("Notes/Source.md", "# Source\n\nWords. #secret\n");
    put(
      "Answers/Made.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Notes/Source]]"\n---\n\nMade from it.\n',
    );
    await run("pin add", { path: "Answers/Made.md" });
    // Kept in the private pin file, never named in pompom.yaml.
    expect(readFileSync(join(vault, "pompom.yaml"), "utf8")).not.toContain("Made");
    expect(readFileSync(join(vault, "Private/pins.yaml"), "utf8")).toContain("Answers/Made.md");
    expect(paths((await tab()).pinned)).toEqual(["Answers/Made.md"]);
    expect(JSON.stringify(await tab({}, { scoped: true }))).not.toContain("Made");
  });

  it("the terminal without Private access: a hidden note in front answers as a missing one, and a name resolves to the public note", async () => {
    for (const n of ["Alpha", "Plan", "Hands"]) put(`${n}.md`, `# ${n}\n`);
    put("Private/Plan.md", "# Plan\n");
    put("Private/Health.md", "# Health\n");
    put(DAILY, "# Today\n\n[[Plan]] and [[Alpha]].\n");
    await follows("Private/Health.md", "Alpha.md");
    await opened("Hands.md", NOW - 5 * MIN);
    const hidden = await tab({ note: "Private/Health.md" }, { scoped: true });
    const missing = await tab({ note: "Nowhere.md" }, { scoped: true });
    expect(hidden).toEqual(missing);
    expect(hidden.next.map((n: any) => n.path)).toEqual(["Plan.md", "Alpha.md"]);
  });

  it("is never offered to a guest or Claude Desktop", () => {
    expect(allows(command("at-hand"), "guest")).toBe(false);
  });
});
