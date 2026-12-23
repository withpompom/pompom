// Change repeat (docs/reminders-review-plan.md, Part C and step 8): reading the field's words, the
// line rewritten from the next occurrence on, and core's `task change-repeat`, hash-checked,
// journalled and refused for a caller without permission.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { changeUndo } from "../commands/file-commands.ts";
import { taskChangeRepeat } from "../commands/task-commands.ts";
import { repeatRead } from "../commands/when-command.ts";
import { sha256 } from "../write/records.ts";
import { reminderKeys } from "./reminders.ts";
import { readChangeWords } from "./repeat-change.ts";
import { planChangeRepeat } from "./repeat-complete.ts";
import { changedLine, repeatWordsOf } from "./repeat-line.ts";
import { changeRepeat, type TaskDeps } from "./task-writes.ts";
import { readTasks } from "./tasks.ts";

// 10:00 on Sat 7 Nov 2026, London and UTC alike.
const NOW = Date.parse("2026-11-07T10:00:00Z");
const O = { now: new Date(NOW), timeZone: "UTC" };
const TODAY = "2026-11-07";
const INSURANCE =
  "- [ ] Renew insurance [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 20 days before · abc123 · 2026-12-13";
const WEEKLY =
  "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday · k7q2xd · 2026-11-09";

const change = (line: string, words: string, today = TODAY, noteDay?: string) => {
  const to = readChangeWords(words, "2026-12-13", O);
  if ("refused" in to) return to;
  // The task's time at the line's start, as the task reader gives it to the callers.
  return changedLine(line, to, today, noteDay, undefined, /\] (\d\d:\d\d) /.exec(line)?.[1]);
};

describe("reading Change repeat's words", () => {
  test("the field's starting words are the suffix's own and read back unchanged", () => {
    expect(repeatWordsOf(`${INSURANCE} (@2026-11-23 09:00) ^ins`)).toBe(
      "every year on 13 Dec, 20 days before",
    );
    expect(repeatWordsOf("- [ ] plain task")).toBeNull();
    expect(change(INSURANCE, "every year on 13 Dec, 20 days before")).toEqual({ kind: "same" });
    const zh = "- [ ] 续保 [[Daily/2026-12-13]] 🔁 每年12月13日，提前20天 · abc123 · 2026-12-13";
    expect(repeatWordsOf(zh)).toBe("每年12月13日，提前20天");
    expect(change(zh, "每年12月13日，提前20天")).toEqual({ kind: "same" });
  });

  test("words as a task's repeat is read, English and Chinese", () => {
    expect(
      readChangeWords("every year on 14 Dec, remind me 30 days before", "2026-12-13", O),
    ).toEqual({
      rule: { kind: "year-day", month: 12, day: 14 },
      notice: { days: 30 },
      lang: "en",
    });
    expect(readChangeWords("every monday", "2026-12-13", O)).toMatchObject({
      rule: { kind: "weeks", every: 1, weekday: 1 },
      lang: "en",
    });
    expect(readChangeWords("每周一", "2026-12-13", O)).toMatchObject({
      rule: { kind: "weeks", every: 1, weekday: 1 },
      lang: "zh",
    });
    expect(readChangeWords("every Monday from 7 Dec", "2026-12-13", O)).toMatchObject({
      first: "2026-12-07",
    });
  });

  test("never a guess: each refusal says why", () => {
    const why = (w: string) =>
      (readChangeWords(w, "2026-12-13", O) as { refused?: string }).refused;
    expect(why("  ")).toBe("Write the repeat, such as every Monday.");
    expect(why("tomorrow")).toMatch(/^Pompom cannot read this repeat/);
    expect(why("every Monday at 3pm")).toBe(
      "A time goes in the task's own words, not in its repeat.",
    );
    expect(why("every Monday please")).toBe("Only part of this reads: “please” does not.");
    expect(why("every hour")).toBe("Hourly repeats are not supported yet.");
  });
});

describe("the line, from the next occurrence on", () => {
  test("a date that still fits keeps the line's words, link and bracket; only the suffix changes", () => {
    const line = `${INSURANCE} (@2026-11-23 09:00) ^ins`;
    expect(change(line, "every year on 13 Dec, 30 days before")).toEqual({
      kind: "done",
      next: "2026-12-13",
      line: "- [ ] Renew insurance [[Daily/2026-12-13]] 🔁 every year on 13 Dec, 30 days before · abc123 · 2026-12-13 (@2026-11-23 09:00) ^ins",
    });
    // The notice taken out, in words without one.
    expect(change(INSURANCE, "every year on 13 Dec")).toMatchObject({
      line: "- [ ] Renew insurance [[Daily/2026-12-13]] 🔁 every year on 13 Dec · abc123 · 2026-12-13",
    });
  });

  test("a date that no longer fits moves to the new rule's first on or after it, never earlier; the series id stays", () => {
    const line = `${INSURANCE} (@2026-11-23 09:00) ^ins`;
    // The bracket was for the old date, so it goes, as on Skip; the anchor stays the last word.
    expect(change(line, "every year on 14 Dec")).toEqual({
      kind: "done",
      next: "2026-12-14",
      line: "- [ ] Renew insurance [[Daily/2026-12-14]] 🔁 every year on 14 Dec · abc123 · 2026-12-14 ^ins",
    });
    expect(change(WEEKLY, "every Tuesday")).toMatchObject({
      next: "2026-11-10",
      line: "- [ ] 09:00 Weekly review [[Daily/2026-11-10]] 🔁 every Tuesday · k7q2xd · 2026-11-10",
    });
    // A later occurrence is not pulled forward to this week: on or after its own date.
    expect(change(WEEKLY.replaceAll("2026-11-09", "2026-11-23"), "every Tuesday")).toMatchObject({
      next: "2026-11-24",
    });
    expect(change(WEEKLY, "every Sunday")).toMatchObject({ next: "2026-11-15" });
    // In a daily note never before its own day.
    expect(change(WEEKLY, "every Saturday", TODAY, "2026-11-16")).toMatchObject({
      next: "2026-11-21",
    });
  });

  test("an overdue occurrence moves on from today, today included (A2)", () => {
    const late = WEEKLY.replaceAll("2026-11-09", "2026-11-02");
    expect(change(late, "every Saturday")).toMatchObject({ next: "2026-11-07" });
    expect(change(late, "every Monday, 2 hours before")).toMatchObject({
      next: "2026-11-09",
      line: "- [ ] 09:00 Weekly review [[Daily/2026-11-09]] 🔁 every Monday, 2 hours before · k7q2xd · 2026-11-09",
    });
  });

  test("a notice in hours goes by the task's own time, at the line's start or in its words (the Claude review)", () => {
    const inWords =
      "- [ ] Call mum at 18:00 [[Daily/2026-11-09]] 🔁 every day · abc123 · 2026-11-09";
    for (const words of ["every day, 2 hours before", "every day, remind me 2 hours before"]) {
      const to = readChangeWords(words, "2026-11-09", O);
      if ("refused" in to) throw new Error(to.refused);
      expect(changedLine(inWords, to, TODAY, undefined, undefined, "18:00")).toMatchObject({
        kind: "done",
      });
      // No time read for the task: refused with the reason.
      expect(changedLine(inWords, to, TODAY)).toMatchObject({
        reason: "Give the task a time for a notice in hours.",
      });
    }
  });

  test("refusals: done, not repeating, a notice too long or in hours without a time, an end passed", () => {
    expect(change(WEEKLY.replace("[ ]", "[x]"), "every Tuesday")).toEqual({
      kind: "refused",
      reason: "This one is done: change the repeat on the next one.",
    });
    expect(change("- [ ] plain [[Daily/2026-11-09]]", "every Tuesday")).toMatchObject({
      reason: "This task does not repeat.",
    });
    expect(change(WEEKLY, "every day, 2 days before")).toMatchObject({
      reason: "A notice must be shorter than the time between repeats.",
    });
    expect(change(INSURANCE, "every year on 13 Dec, 2 hours before")).toMatchObject({
      reason: "Give the task a time for a notice in hours.",
    });
    expect(change(WEEKLY, "every Monday until 2026-11-08")).toMatchObject({
      reason: "This repeat ends before its next date.",
    });
    expect(change(WEEKLY, "every Monday from 2 Nov 2026")).toMatchObject({
      reason: "That first date has passed.",
    });
  });

  test("the next one already in the note is changed instead", () => {
    const next = WEEKLY.replaceAll("2026-11-09", "2026-11-16");
    const text = `${WEEKLY}\n${next}\n`;
    const to = readChangeWords("every Tuesday", "2026-11-09", O);
    if ("refused" in to) throw new Error(to.refused);
    expect(planChangeRepeat(text, 1, to, TODAY)).toEqual({
      kind: "refused",
      reason: "The next one is already in this note: change that one instead.",
    });
    // On or after its own date, the 16th: never pulled forward.
    expect(planChangeRepeat(text, 2, to, TODAY)).toMatchObject({
      kind: "done",
      next: "2026-11-17",
    });
  });
});

describe("task change-repeat", () => {
  let dir: string;
  let root: string;
  let ctx: Context;
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const hashOf = (path: string) => sha256(Buffer.from(read(path)));
  const deps = (o: Partial<TaskDeps> = {}): TaskDeps => ({
    vault: ctx.vault(),
    index: ctx.index(),
    writer: ctx.writer(),
    restricted: false,
    repeating: true,
    now: NOW,
    ...o,
  });
  const run = (path: string, line: number, words: string, o: Partial<TaskDeps> = {}) =>
    changeRepeat(deps(o), { path, line, hash: hashOf(path), words });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-change-repeat-"));
    root = join(dir, "vault");
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  });
  afterEach(() => {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("rewrites the line, journalled: change undo takes it back", async () => {
    put("R.md", `# R\n\n${WEEKLY}\n`);
    const before = read("R.md");
    const r = run("R.md", 3, "every Tuesday");
    expect(r).toMatchObject({ next: "2026-11-10", repeat: "every Tuesday" });
    expect(read("R.md")).toBe(
      "# R\n\n- [ ] 09:00 Weekly review [[Daily/2026-11-10]] 🔁 every Tuesday · k7q2xd · 2026-11-10\n",
    );
    await changeUndo.run(ctx, changeUndo.input.parse({ id: r.change }));
    expect(read("R.md")).toBe(before);
  });

  test("a notice in hours on a task whose time is in its words (the Claude review)", () => {
    put(
      "R.md",
      "- [ ] Call mum at 18:00 [[Daily/2026-11-09]] 🔁 every day · abc123 · 2026-11-09\n",
    );
    run("R.md", 1, "every day, remind me 2 hours before");
    expect(read("R.md")).toBe(
      "- [ ] Call mum at 18:00 [[Daily/2026-11-09]] 🔁 every day, 2 hours before · abc123 · 2026-11-09\n",
    );
  });

  test("hash-checked: a note changed underneath is not written", () => {
    put("R.md", `${WEEKLY}\n`);
    const stale = hashOf("R.md");
    put("R.md", `${WEEKLY}\n- [ ] another\n`);
    expect(() =>
      changeRepeat(deps(), { path: "R.md", line: 1, hash: stale, words: "every Tuesday" }),
    ).toThrow();
    expect(read("R.md")).toBe(`${WEEKLY}\n- [ ] another\n`);
  });

  test("refused with the piece off, for words it cannot read, and for a restricted caller in a private note", () => {
    put("R.md", `${WEEKLY}\n`);
    expect(() => run("R.md", 1, "every Tuesday", { repeating: false })).toThrow(/turned off/);
    expect(() => run("R.md", 1, "tomorrow")).toThrow(/cannot read this repeat/);
    put("Health.md", `---\ntags: [health]\n---\n${WEEKLY}\n`);
    const before = read("Health.md");
    expect(() => run("Health.md", 4, "every Tuesday", { restricted: true })).toThrow(
      /cannot be changed from here/,
    );
    expect(read("Health.md")).toBe(before);
    expect(run("Health.md", 4, "every Tuesday").next).toBe("2026-11-10");
  });

  test("the old date's open reminder is answered, so it does not ring for a date the line left", () => {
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
      day: "2026-11-09",
      time: "09:00",
    });
    const retract = vi.fn();
    changeRepeat(
      { ...d, retract },
      { path: "R.md", line: 1, hash: hashOf("R.md"), words: "every Tuesday" },
    );
    expect(retract).toHaveBeenCalledWith([key]);
    expect(d.writer.records.reminderStates().get(key)?.state).toBe("answered");
  });

  test("a command for the terminal and the screens, as Skip and Stop are; its reading a command too", async () => {
    // The command works out the next date from today: held on Tuesday 10 November 2026, so the
    // answer below does not change with the day the suite runs (it failed from 11 November).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 10, 12, 0));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expect(taskChangeRepeat.clients).toEqual(["cli", "browser"]);
    put("R.md", `${WEEKLY}\n`);
    const o = await taskChangeRepeat.run(
      ctx,
      taskChangeRepeat.input.parse({
        path: "R.md",
        line: 1,
        hash: hashOf("R.md"),
        words: "every Tuesday",
      }),
    );
    expect(taskChangeRepeat.format?.(o)).toBe("Now repeats every Tuesday; next 2026-11-10.");
    const r = await repeatRead.run(
      ctx,
      repeatRead.input.parse({
        words: "every year on 14 Dec, 20 days before",
        anchor: "2026-12-13",
      }),
    );
    expect(r).toEqual({
      rule: { kind: "year-day", month: 12, day: 14 },
      notice: { days: 20 },
      lang: "en",
    });
    expect(repeatRead.format?.(r)).toBe("every year on 14 Dec, 20 days before");
  });
});
