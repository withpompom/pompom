// Completing an occurrence of a repeating task (docs/recurring-tasks-plan.md, sections 3 and 6).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { changeUndo } from "../commands/file-commands.ts";
import { taskSkip, taskStopRepeat, taskTick } from "../commands/task-commands.ts";
import { sha256 } from "../write/records.ts";
import { reminderKeys } from "./reminders.ts";
import { defuseRepeats, readRepeat } from "./repeat.ts";
import {
  planCompletion,
  planSkip,
  planStopRepeat,
  repeatOfLine,
  successorOf,
} from "./repeat-complete.ts";
import {
  moveTask,
  skipTask,
  stopRepeat,
  type TaskDeps,
  tickTask,
  withDayLink,
} from "./task-writes.ts";
import { readTasks } from "./tasks.ts";

let dir: string;
let root: string;
let ctx: Context;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");
const hashOf = (path: string) => sha256(Buffer.from(read(path)));
// 10:00 on Tue 3 Nov 2026, Dublin and UTC alike.
const NOW = Date.parse("2026-11-03T10:00:00Z");
const deps = (o: Partial<TaskDeps> = {}): TaskDeps => ({
  vault: ctx.vault(),
  index: ctx.index(),
  writer: ctx.writer(),
  restricted: false,
  repeating: true,
  now: NOW,
  ...o,
});
const tick = (path: string, line: number, o: Partial<TaskDeps> = {}) =>
  tickTask(deps(o), { path, line, hash: hashOf(path), done: true });
const open = () => new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-repeat-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  ctx = open();
});
afterEach(() => {
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

const WEEKLY =
  "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02";

test("a tick writes the tick and the next occurrence below, due on its day", () => {
  put("Routines.md", `# Routines\n\n${WEEKLY}\n`);
  const r = tick("Routines.md", 3);
  expect(r.repeat).toMatchObject({ next: "2026-11-09" });
  expect(read("Routines.md")).toBe(
    "# Routines\n\n" +
      "- [x] 09:00 Weekly review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02\n" +
      "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09\n",
  );
  // The next day's note is not made, and its link still dates the task.
  expect(() => read("Daily/2026-11-09.md")).toThrow();
  const tasks = readTasks("Routines.md", read("Routines.md"), () => undefined);
  expect(tasks.map((t) => [t.done, t.day, t.time])).toEqual([
    [true, "2026-11-02", "09:00"],
    [false, "2026-11-09", "09:00"],
  ]);
});

test("ticking twice, or again after the cache is deleted, writes one next occurrence", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1);
  const once = read("Routines.md");
  expect(tick("Routines.md", 1).repeat).toEqual({ already: true });
  expect(read("Routines.md")).toBe(once);
  ctx.close();
  rmSync(join(dir, "cache"), { recursive: true, force: true });
  ctx = open();
  expect(tick("Routines.md", 1).repeat).toEqual({ already: true });
  expect(read("Routines.md")).toBe(once);
});

test("a stale hash refuses and writes nothing", () => {
  put("Routines.md", `${WEEKLY}\n`);
  const before = read("Routines.md");
  expect(() =>
    tickTask(deps(), { path: "Routines.md", line: 1, hash: "0".repeat(64), done: true }),
  ).toThrow(/changed/);
  expect(read("Routines.md")).toBe(before);
});

test("a late tick skips the dates that passed and names them", () => {
  const line = "- [ ] 19:00 Green bin 🔁 every 2 weeks on Thursday · m3ab9z · 2026-10-08";
  put("Home.md", `${line}\n`);
  const r = tick("Home.md", 1);
  // Ticked on 3 Nov: 22 Oct passed; the next still to come is 5 Nov, a fortnight on from 22 Oct.
  expect(r.repeat).toMatchObject({ next: "2026-11-05", skipped: ["2026-10-22"] });
  expect(read("Home.md")).toContain(
    "- [ ] 19:00 Green bin [[Daily/2026-11-05]] 🔁 every 2 weeks on Thursday · m3ab9z · 2026-11-05",
  );
});

test("a postponed occurrence keeps the series' rhythm", () => {
  // Scheduled 5 Nov, moved by hand to the 9th: the next is 19 Nov, not 23 Nov.
  put(
    "Home.md",
    "- [ ] Green bin [[Daily/2026-11-09]] 🔁 every 2 weeks on Thursday · m3ab9z · 2026-11-05\n",
  );
  expect(tick("Home.md", 1, { now: Date.parse("2026-11-09T10:00:00Z") }).repeat?.next).toBe(
    "2026-11-19",
  );
});

test("reopening an old occurrence, or ticking the next one early, never writes a second copy", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1);
  // Untick the old one by hand and tick it again: the next one is already there.
  const unticked = read("Routines.md").replace("- [x]", "- [ ]");
  put("Routines.md", unticked);
  expect(tick("Routines.md", 1).repeat).toEqual({ already: true });
  expect(read("Routines.md").match(/2026-11-09$/gm)).toHaveLength(1);
  // Completing the next one early writes the one after it, once.
  expect(tick("Routines.md", 2).repeat?.next).toBe("2026-11-16");
  expect(tick("Routines.md", 2).repeat).toEqual({ already: true });
  expect(read("Routines.md").match(/· 2026-11-16$/gm)).toHaveLength(1);
});

test("a line written between the occurrences does not cause a second one", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1);
  const lines = read("Routines.md").split("\n");
  put("Routines.md", [lines[0], "- [ ] Something else", lines[1], ""].join("\n"));
  put("Routines.md", read("Routines.md").replace("- [x]", "- [ ]"));
  expect(tick("Routines.md", 1).repeat).toEqual({ already: true });
  expect(read("Routines.md").match(/🔁/g)).toHaveLength(2);
});

test("a block anchor stays the done line's last word and is not copied", () => {
  put("Routines.md", `${WEEKLY} ^review\n`);
  tick("Routines.md", 1);
  const [done, next] = read("Routines.md").split("\n");
  expect(done).toMatch(/· 2026-11-02 \^review$/);
  expect(next).toMatch(/· 2026-11-09$/);
  expect(next).not.toContain("^review");
});

test("a bracket belongs to its occurrence: the next one is written without it (A4)", () => {
  put("Routines.md", `${WEEKLY} (@2026-11-01 18:00)\n`);
  tick("Routines.md", 1);
  expect(read("Routines.md").split("\n")).toEqual([
    `${WEEKLY.replace("- [ ]", "- [x]")} (@2026-11-01 18:00)`,
    WEEKLY.replaceAll("2026-11-02", "2026-11-09"),
    "",
  ]);
});

test("a notice in the suffix goes on to the next occurrence, worked out there (A4)", () => {
  const line = WEEKLY.replace("every Monday ·", "every Monday, 2 days before ·");
  put("Routines.md", `${line}\n`);
  expect(readTasks("Routines.md", read("Routines.md"), () => undefined)[0]).toMatchObject({
    remind: { day: "2026-10-31", time: "09:00" },
    remindFromRepeat: true,
  });
  tick("Routines.md", 1);
  const next = read("Routines.md").split("\n")[1] as string;
  expect(next).toBe(line.replaceAll("2026-11-02", "2026-11-09"));
  expect(readTasks("Routines.md", read("Routines.md"), () => undefined)[1]).toMatchObject({
    day: "2026-11-09",
    remind: { day: "2026-11-07", time: "09:00" },
  });
});

test("in a daily note the next occurrence links to its own day; old day links are replaced", () => {
  put(
    "Daily/2026-11-02.md",
    "- [ ] 交房租 [[Daily/2026-10-30]] 🔁 每月1日 · p8w4tc · 2026-11-01\n- [ ] Other\n",
  );
  tick("Daily/2026-11-02.md", 1);
  const [, next, other] = read("Daily/2026-11-02.md").split("\n");
  expect(next).toBe("- [ ] 交房租 [[Daily/2026-12-01]] 🔁 每月1日 · p8w4tc · 2026-12-01");
  expect(other).toBe("- [ ] Other");
  const tasks = readTasks("Daily/2026-11-02.md", read("Daily/2026-11-02.md"), () => undefined);
  expect(tasks[1]?.day).toBe("2026-12-01");
});

test("the next occurrence goes after the done line's sub-tasks, at the same indent", () => {
  put(
    "Routines.md",
    `- Weekly\n  ${WEEKLY}\n    - [ ] Inbox to zero\n    More words\n  - [ ] Sibling\n`,
  );
  tick("Routines.md", 2);
  expect(read("Routines.md").split("\n")).toEqual([
    "- Weekly",
    `  ${WEEKLY.replace("- [ ]", "- [x]")}`,
    "    - [ ] Inbox to zero",
    "    More words",
    "  - [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
    "  - [ ] Sibling",
    "",
  ]);
});

test("a private note's task gets its next occurrence in the same note", () => {
  put("Health.md", `---\ntags: [health]\n---\n${WEEKLY}\n`);
  tick("Health.md", 4);
  expect(read("Health.md").match(/🔁/g)).toHaveLength(2);
  // The terminal without its grant cannot tick it at all.
  put("Health.md", `---\ntags: [health]\n---\n${WEEKLY}\n`);
  expect(() => tick("Health.md", 4, { restricted: true })).toThrow(/cannot be changed from here/);
});

test("words without an identity are only words: a plain tick", () => {
  // Clipped, imported or typed by hand: no series id, so not live (plan section 2).
  put("Clip.md", "- [ ] Water plants 🔁 every week 📅 2026-11-02\n");
  expect(tick("Clip.md", 1).repeat).toBeUndefined();
  expect(read("Clip.md")).toBe("- [x] Water plants 🔁 every week 📅 2026-11-02\n");
});

test("with the switch off a tick is only a tick", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1, { repeating: false });
  expect(read("Routines.md")).toBe(`${WEEKLY.replace("- [ ]", "- [x]")}\n`);
});

test("change undo takes back the tick and the next occurrence together", async () => {
  put("Routines.md", `${WEEKLY}\n`);
  const before = read("Routines.md");
  const r = tick("Routines.md", 1);
  expect(r.repeat?.change).toBeTypeOf("number");
  await changeUndo.run(ctx, changeUndo.input.parse({ id: r.repeat?.change }));
  expect(read("Routines.md")).toBe(before);
});

test("Windows line endings and a last line without one are kept", () => {
  put("Routines.md", `# R\r\n${WEEKLY}`);
  tick("Routines.md", 2);
  expect(read("Routines.md")).toBe(
    `# R\r\n${WEEKLY.replace("- [ ]", "- [x]")}\r\n` +
      "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
  );
});

test("task tick is not offered to agents: an agent proposes instead", () => {
  expect(taskTick.clients).toEqual(["cli", "browser"]);
});

test("the pure planner: a line where the suffix has a bracket and an anchor after it", () => {
  const line = `${WEEKLY} (@2026-11-01 18:00) ^a`;
  expect(repeatOfLine(line)).toMatchObject({ bracket: true, repeat: { id: "k7q2xd" } });
  expect(planCompletion(`${line}\n`, 1, "2026-11-03")).toMatchObject({
    kind: "done",
    next: "2026-11-09",
  });
  // An origin link `([[...]])` says where the task came from and stays.
  const origin =
    "- [ ] Review ([[Daily/2026-10-01]]) [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02";
  const r = repeatOfLine(origin).repeat;
  if (!r) throw new Error("no repeat");
  expect(successorOf(origin, r, "2026-11-09")).toBe(
    "- [ ] Review ([[Daily/2026-10-01]]) [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
  );
});

// Skip and Stop repeating (plan section 3): commands, so the Do card, the block menu and the
// terminal share them (rule 3).
const skip = (path: string, line: number, o: Partial<TaskDeps> = {}) =>
  skipTask(deps(o), { path, line, hash: hashOf(path) });
const stop = (path: string, line: number, o: Partial<TaskDeps> = {}) =>
  stopRepeat(deps(o), { path, line, hash: hashOf(path) });

test("skip moves the open line to the next date still to come, in place, nothing ticked", () => {
  put("Routines.md", `# Routines\n\n${WEEKLY}\nAfter\n`);
  // Tue 3 Nov: the 2 Nov occurrence is overdue, so the skip lands on Mon 9 Nov.
  const r = skip("Routines.md", 3);
  expect(r).toMatchObject({ next: "2026-11-09", hash: hashOf("Routines.md") });
  expect(r.skipped).toBeUndefined();
  expect(read("Routines.md")).toBe(
    "# Routines\n\n" +
      "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09\n" +
      "After\n",
  );
  // Skipping again goes a week further; the next day's note is never made.
  expect(skip("Routines.md", 3).next).toBe("2026-11-16");
  expect(() => read("Daily/2026-11-09.md")).toThrow();
  const [t] = readTasks("Routines.md", read("Routines.md"), () => undefined);
  expect([t?.done, t?.day]).toEqual([false, "2026-11-16"]);
});

test("skip names the dates that passed besides the one skipped", () => {
  put("Routines.md", `${WEEKLY.replaceAll("2026-11-02", "2026-10-19")}\n`);
  expect(skip("Routines.md", 1)).toMatchObject({
    next: "2026-11-09",
    skipped: ["2026-10-26", "2026-11-02"],
  });
});

test("skip in a daily note links the line to its new day and keeps a block anchor last", () => {
  put("Daily/2026-11-02.md", "- [ ] Bins 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-02 ^bins\n");
  skip("Daily/2026-11-02.md", 1);
  expect(read("Daily/2026-11-02.md")).toBe(
    "- [ ] Bins [[Daily/2026-11-16]] 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-16 ^bins\n",
  );
  const [t] = readTasks("Daily/2026-11-02.md", read("Daily/2026-11-02.md"), () => undefined);
  expect(t?.day).toBe("2026-11-16");
});

test("skip drops this occurrence's bracket (A4)", () => {
  put("R.md", `${WEEKLY} (@2026-11-01 18:00)\n`);
  skip("R.md", 1);
  expect(read("R.md")).toBe(`${WEEKLY.replaceAll("2026-11-02", "2026-11-09")}\n`);
});

test("skip refuses a done line, a line that does not repeat and a stale hash", () => {
  put("R.md", `${WEEKLY.replace("[ ]", "[x]")}\n- [ ] Plain\n- [ ] Plain\n`);
  const before = read("R.md");
  expect(() => skip("R.md", 1)).toThrow(/done/);
  expect(() => skip("R.md", 3)).toThrow(/does not repeat/);
  expect(() =>
    skipTask(deps(), { path: "R.md", line: 3, hash: sha256(Buffer.from("old")) }),
  ).toThrow(/changed since/);
  expect(read("R.md")).toBe(before);
});

test("skip refuses when a later occurrence is already in the note: never two of one date", () => {
  const next = WEEKLY.replaceAll("2026-11-02", "2026-11-09");
  put("R.md", `${WEEKLY}\n${next}\n`);
  const before = read("R.md");
  expect(() => skip("R.md", 1)).toThrow(/already in this note/);
  expect(read("R.md")).toBe(before);
});

test("skip answers the skipped occurrence's open reminder", () => {
  put("R.md", `${WEEKLY}\n`);
  const d = deps();
  const text = read("R.md");
  const [task] = readTasks("R.md", text, () => undefined);
  const key = reminderKeys("R.md", text, [task as NonNullable<typeof task>]).get(
    task as NonNullable<typeof task>,
  ) as string;
  d.writer.records.claimReminder({
    key,
    state: "missed",
    at: 1,
    path: "R.md",
    day: "2026-11-02",
    time: "09:00",
  });
  const retract = vi.fn();
  skipTask({ ...d, retract }, { path: "R.md", line: 1, hash: hashOf("R.md") });
  expect(retract).toHaveBeenCalledWith([key]);
  expect(d.writer.records.reminderStates().get(key)?.state).toBe("answered");
});

test("skip with the switch off refuses; stop-repeat still works", () => {
  put("R.md", `${WEEKLY}\n`);
  expect(() => skip("R.md", 1, { repeating: false })).toThrow(/turned off/);
  stop("R.md", 1, { repeating: false });
  expect(read("R.md")).toBe("- [ ] 09:00 Weekly review [[Daily/2026-11-02]]\n");
});

test("stop-repeat takes out the rule and identity only; the line stays a task on its day", () => {
  put(
    "R.md",
    `${WEEKLY.replace("[ ]", "[x]")}\r\n- [ ] 交房租 [[Daily/2026-12-01]] 🔁 每月1日 · p8w4tc · 2026-12-01 ^rent\r\n`,
  );
  stop("R.md", 2);
  stop("R.md", 1);
  expect(read("R.md")).toBe(
    "- [x] 09:00 Weekly review [[Daily/2026-11-02]]\r\n- [ ] 交房租 [[Daily/2026-12-01]] ^rent\r\n",
  );
  const tasks = readTasks("R.md", read("R.md"), () => undefined);
  expect(tasks.map((t) => t.day)).toEqual(["2026-11-02", "2026-12-01"]);
  // Now plain: ticking it writes nothing more, and stopping again says why not.
  expect(tick("R.md", 2).repeat).toBeUndefined();
  expect(() => stop("R.md", 2)).toThrow(/does not repeat/);
});

test("stop-repeat keeps an earlier-notice bracket after the suffix", () => {
  expect(planStopRepeat(`${WEEKLY} (@2026-11-01 18:00) ^a\n`, 1)).toEqual({
    kind: "done",
    content: "- [ ] 09:00 Weekly review [[Daily/2026-11-02]] (@2026-11-01 18:00) ^a\n",
  });
  expect(planSkip("- [ ] x\n", 1, "2026-11-03")).toMatchObject({ kind: "refused" });
});

test("skip leaves a bracket Pompom does not read as it is, and says why (Codex's review)", () => {
  for (const b of ["(@2026-11-08 25:00)", "(@2026-11-08 09:61)", "(@2026-02-30)"]) {
    const text = `${WEEKLY} ${b}\n`;
    expect(planSkip(text, 1, "2026-11-03")).toEqual({
      kind: "refused",
      reason: "The reminder in brackets does not read: correct or delete it, then skip.",
    });
  }
  expect(planSkip(`${WEEKLY} (@2026-11-01 18:00)\n`, 1, "2026-11-03")).toMatchObject({
    kind: "done",
  });
});

test("skip and stop-repeat: a restricted caller is refused in a private note", () => {
  put("Health.md", `---\ntags: [health]\n---\n${WEEKLY}\n`);
  const before = read("Health.md");
  expect(() => skip("Health.md", 4, { restricted: true })).toThrow(/cannot be changed from here/);
  expect(() => stop("Health.md", 4, { restricted: true })).toThrow(/cannot be changed from here/);
  expect(read("Health.md")).toBe(before);
  // The user's own screens may.
  expect(skip("Health.md", 4).next).toBe("2026-11-09");
});

test("task skip and task stop-repeat are commands for the terminal and the screens, not agents", async () => {
  expect(taskSkip.clients).toEqual(["cli", "browser"]);
  expect(taskStopRepeat.clients).toEqual(["cli", "browser"]);
  put("R.md", `${WEEKLY}\n`);
  const o = await taskStopRepeat.run(
    ctx,
    taskStopRepeat.input.parse({ path: "R.md", line: 1, hash: hashOf("R.md") }),
  );
  expect(taskStopRepeat.format?.(o)).toBe("Stopped repeating, in R.md.");
});

test("a next occurrence linked to a day not yet made can be moved like any task", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1);
  // Line 2 is dated Mon 9 Nov by a link to a note not made yet; moving it changes that link.
  const r = moveTask(deps(), {
    path: "Routines.md",
    line: 2,
    hash: hashOf("Routines.md"),
    to: "2026-11-10",
  });
  expect(r.to).toBe("Routines.md");
  expect(read("Routines.md").split("\n")[1]).toBe(
    "- [ ] 09:00 Weekly review [[Daily/2026-11-10]] 🔁 every Monday · k7q2xd · 2026-11-09",
  );
  // And carried from a daily note back to its own day, the unmade day's link goes.
  put(
    "Daily/2026-11-03.md",
    "- [ ] Bins [[Daily/2026-11-16]] 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-16\n",
  );
  moveTask(deps(), {
    path: "Daily/2026-11-03.md",
    line: 1,
    hash: hashOf("Daily/2026-11-03.md"),
    to: "2026-11-03",
  });
  expect(read("Daily/2026-11-03.md")).toBe(
    "- [ ] Bins 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-16\n",
  );
});

test("a next occurrence in a daily note moved to an earlier day takes that day", () => {
  put(
    "Daily/2026-11-03.md",
    "- [ ] Bins [[Daily/2026-11-16]] 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-16\n",
  );
  moveTask(deps(), {
    path: "Daily/2026-11-03.md",
    line: 1,
    hash: hashOf("Daily/2026-11-03.md"),
    to: "2026-11-02",
  });
  const moved = read("Daily/2026-11-02.md");
  expect(moved).toContain("- [ ] Bins 🔁 every 2 weeks on Monday · p8w4tc · 2026-11-16");
  expect(readTasks("Daily/2026-11-02.md", moved, () => undefined).map((t) => t.day)).toEqual([
    "2026-11-02",
  ]);
});

// Review round 1 (31 October 2026).
test("in an ordinary note a short or Markdown day link is replaced, so the next one is due on its day", () => {
  put("Daily/2026-11-02.md", "# 2 Nov\n");
  put(
    "P.md",
    "- [ ] Review [[2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02\n" +
      "- [ ] Plan [see](Daily/2026-11-02.md) [[Notes]] 🔁 every Monday · m3n4p5 · 2026-11-02\n",
  );
  tick("P.md", 1);
  tick("P.md", 3);
  const lines = read("P.md").split("\n");
  expect(lines[1]).toBe("- [ ] Review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09");
  expect(lines[3]).toBe(
    "- [ ] Plan [[Notes]] [[Daily/2026-11-09]] 🔁 every Monday · m3n4p5 · 2026-11-09",
  );
  const open = readTasks(
    "P.md",
    read("P.md"),
    (l) => ctx.index().resolver().resolve(l, "P.md").to ?? undefined,
  ).filter((t) => !t.done);
  expect(open.map((t) => t.day)).toEqual(["2026-11-09", "2026-11-09"]);
});

test("a line moved forward into a later daily note: the next one is never before that note's day", () => {
  // Scheduled Mon 2 Nov, moved into Tue 10 Nov's note, ticked early on Thu 5 Nov.
  put("Daily/2026-11-10.md", `${WEEKLY.replace(" [[Daily/2026-11-02]]", "")}\n`);
  const r = tick("Daily/2026-11-10.md", 1, { now: Date.parse("2026-11-05T10:00:00Z") });
  expect(r.repeat?.next).toBe("2026-11-16");
  const tasks = readTasks("Daily/2026-11-10.md", read("Daily/2026-11-10.md"), () => undefined);
  expect(tasks.map((t) => t.day)).toEqual(["2026-11-10", "2026-11-16"]);
});

test("stop-repeat answers the old line's open reminder, whose key changed with its words", () => {
  put("R.md", `${WEEKLY}\n`);
  const d = deps();
  const text = read("R.md");
  const [task] = readTasks("R.md", text, () => undefined);
  const t = task as NonNullable<typeof task>;
  const key = reminderKeys("R.md", text, [t]).get(t) as string;
  d.writer.records.claimReminder({
    key,
    state: "missed",
    at: 1,
    path: "R.md",
    day: "2026-11-02",
    time: "09:00",
  });
  const retract = vi.fn();
  stopRepeat({ ...d, retract }, { path: "R.md", line: 1, hash: hashOf("R.md") });
  expect(retract).toHaveBeenCalledWith([key]);
});

test("the next occurrence in a day not yet made has its own reminder", () => {
  put("Routines.md", `${WEEKLY}\n`);
  tick("Routines.md", 1);
  const text = read("Routines.md");
  const tasks = readTasks("Routines.md", text, () => undefined);
  const next = tasks.find((t) => !t.done) as (typeof tasks)[number];
  expect([next.day, next.time]).toEqual(["2026-11-09", "09:00"]);
  expect(reminderKeys("Routines.md", text, tasks).get(next)).toBeTypeOf("string");
});

// Codex review (31 October 2026, xhigh).
test("an imported line with two identities in a row arrives with none live", () => {
  const crafted = "- [ ] Review 🔁 every Monday · k7q2xd · 2026-11-02 · m3ab9z · 2026-11-02\n";
  const plain = defuseRepeats(crafted);
  expect(plain).toBe("- [ ] Review 🔁 every Monday\n");
  expect(readRepeat(plain.trimEnd())).toBeNull();
  expect(
    defuseRepeats("🔁 every day · aaaaaa · 2026-11-02 🔁 every day · bbbbbb · 2026-11-03"),
  ).not.toMatch(/aaaaaa|bbbbbb/);
});

test("moving a repeating task out of its daily note puts the day link before the suffix", () => {
  put("Daily/2026-11-02.md", "- [ ] Review 🔁 every Monday · k7q2xd · 2026-11-02\n");
  put("Routines.md", "# Routines\n");
  // Relinked in place (an ordinary note's undated task gets a link) and carried by block move.
  expect(
    withDayLink("- [ ] Review 🔁 every Monday · k7q2xd · 2026-11-02 ^r", "[[Daily/2026-11-04]]"),
  ).toBe("- [ ] Review [[Daily/2026-11-04]] 🔁 every Monday · k7q2xd · 2026-11-02 ^r");
  put("Plain.md", "- [ ] Review 🔁 every Monday · k7q2xd · 2026-11-02\n");
  moveTask(deps(), { path: "Plain.md", line: 1, hash: hashOf("Plain.md"), to: "2026-11-04" });
  expect(read("Plain.md")).toBe(
    "- [ ] Review [[Daily/2026-11-04]] 🔁 every Monday · k7q2xd · 2026-11-02\n",
  );
  expect(tick("Plain.md", 1).repeat?.next).toBe("2026-11-09");
});

test("a block moved from a daily note to another note keeps its repeat live", async () => {
  put("Daily/2026-11-02.md", "- [ ] Review 🔁 every Monday · k7q2xd · 2026-11-02\n");
  put("Routines.md", "# Routines\n");
  const { blockMove } = await import("../commands/file-commands.ts");
  await blockMove.run(
    ctx,
    blockMove.input.parse({ note: "Daily/2026-11-02.md", line: 1, to: "Routines.md" }),
  );
  const moved = read("Routines.md")
    .split("\n")
    .find((l) => l.includes("🔁")) as string;
  expect(moved).toBe("- [ ] Review [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02");
});

test("decomposed accents: a short day link is still replaced", () => {
  put("Daily/2026-11-02.md", "# 2 Nov\n");
  put("Cafe.md", "- [ ] Café [[2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02\n");
  tick("Cafe.md", 1);
  const next = read("Cafe.md").split("\n")[1] as string;
  expect(next).toBe("- [ ] Cafe\u0301 [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09");
});

test("an example in a code block is not a later occurrence", () => {
  put(
    "Routines.md",
    `${WEEKLY}\n\n\`\`\`\n- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09\n\`\`\`\n`,
  );
  expect(tick("Routines.md", 1).repeat?.next).toBe("2026-11-09");
  put("R2.md", `${WEEKLY}\n\n\`\`\`\n${WEEKLY.replaceAll("2026-11-02", "2026-11-09")}\n\`\`\`\n`);
  expect(skip("R2.md", 1).next).toBe("2026-11-09");
});

test("decomposed text elsewhere in the words is written back exactly as it was", () => {
  put("Daily/2026-11-02.md", "# 2 Nov\n");
  const words = "Run `printf Café | sha256sum` [[2026-11-02]]";
  put("Cmd.md", `- [ ] ${words} 🔁 every Monday · k7q2xd · 2026-11-02\n`);
  tick("Cmd.md", 1);
  expect(read("Cmd.md").split("\n")[1]).toBe(
    "- [ ] Run `printf Café | sha256sum` [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09",
  );
});

test.each(["every year on 13 Dec", "每年12月13日"])(
  "a yearly tick writes next year's occurrence with %s",
  (words) => {
    const line = `- [ ] Home Insurance Renewal [[Daily/2026-12-13]] 🔁 ${words} · k7q2xd · 2026-12-13`;
    put("Home.md", `${line}\n`);
    expect(tick("Home.md", 1, { now: Date.parse("2026-12-13T12:00:00Z") }).repeat?.next).toBe(
      "2027-12-13",
    );
    expect(read("Home.md")).toBe(
      `${line.replace("[ ]", "[x]")}\n- [ ] Home Insurance Renewal [[Daily/2027-12-13]] 🔁 ${words} · k7q2xd · 2027-12-13\n`,
    );
  },
);

test("yearly completion restores 29 February after a clamped occurrence", () => {
  put(
    "Home.md",
    "- [ ] Renew [[Daily/2027-02-28]] 🔁 every year on 29 Feb · k7q2xd · 2027-02-28\n",
  );
  expect(tick("Home.md", 1, { now: Date.parse("2027-02-28T12:00:00Z") }).repeat?.next).toBe(
    "2028-02-29",
  );
  expect(read("Home.md")).toContain(
    "- [ ] Renew [[Daily/2028-02-29]] 🔁 every year on 29 Feb · k7q2xd · 2028-02-29",
  );
});

test.each([
  ["every Monday until 2026-11-05", "2026-11-02", "2026-11-02"],
  ["每周一直到2026-11-05", "2026-11-02", "2026-11-09"],
  ["every day until 2026-11-05", "2026-11-02", "2026-11-09"],
  ["每天直到2026-11-05", "2026-11-05", "2026-11-05"],
])("the final tick finishes %s, including a late tick", (words, scheduled, today) => {
  const line = `- [ ] Review [[Daily/${scheduled}]] 🔁 ${words} · k7q2xd · ${scheduled} ^review`;
  put("R.md", `${line}\n`);
  expect(planCompletion(`${line}\n`, 1, today)).toMatchObject({
    kind: "finished",
    content: `${line.replace("[ ]", "[x]")}\n`,
  });
  const result = tick("R.md", 1, { now: Date.parse(`${today}T12:00:00Z`) });
  expect(result.repeat).toMatchObject({ finished: true, change: expect.any(Number) });
  expect(result.repeat?.next).toBeUndefined();
  expect(read("R.md")).toBe(`${line.replace("[ ]", "[x]")}\n`);
  expect(taskTick.output.parse(result).repeat?.finished).toBe(true);
  expect(taskTick.format?.(result)).toBe("Saved R.md. Series finished.");
  expect(tick("R.md", 1).repeat).toEqual({ already: true });
});

test.each(["every day until 2026-11-05", "每天直到2026-11-05"])(
  "the last occurrence of %s can be ticked, never skipped",
  (words) => {
    const line = `- [ ] Review 🔁 ${words} · k7q2xd · 2026-11-05`;
    put("R.md", `${line}\n`);
    for (const today of ["2026-11-05", "2026-11-09"]) {
      expect(planSkip(`${line}\n`, 1, today)).toEqual({
        kind: "refused",
        reason: "This is the last one: tick it or stop repeating",
      });
      expect(() => skip("R.md", 1, { now: Date.parse(`${today}T12:00:00Z`) })).toThrow(
        "This is the last one: tick it or stop repeating",
      );
      expect(read("R.md")).toBe(`${line}\n`);
    }
  },
);

test("ticking into the included end writes it once, and the final tick is undoable", async () => {
  const line = "- [ ] Review 🔁 every day until 2026-11-05 · k7q2xd · 2026-11-04";
  put("R.md", `${line}\n`);
  expect(tick("R.md", 1, { now: Date.parse("2026-11-04T12:00:00Z") }).repeat?.next).toBe(
    "2026-11-05",
  );
  const before = read("R.md");
  const result = tick("R.md", 2, { now: Date.parse("2026-11-05T12:00:00Z") });
  expect(result.repeat?.finished).toBe(true);
  await changeUndo.run(ctx, changeUndo.input.parse({ id: result.repeat?.change }));
  expect(read("R.md")).toBe(before);
});
