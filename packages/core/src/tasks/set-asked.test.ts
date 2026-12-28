// A reminder you asked for is set by itself (docs/reminders-review-plan.md, A3): core's part. Which
// words are the writer's own ask, when an offer may be set without a click, and `task set`, which
// sets it on leaving the note: the line read again as typed, the typed words checked, one journalled
// change that `change undo` takes back.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { changeUndo } from "../commands/file-commands.ts";
import { taskSet } from "../commands/task-commands.ts";
import { sha256 } from "../write/records.ts";
import { offerFor, ownReminderAsk } from "./offer.ts";
import { setAsked, setBracket, type TaskDeps } from "./task-writes.ts";

const zone = "Europe/London";
// Monday 19 October 2026, 10:00 in London.
const NOW = Date.UTC(2026, 9, 19, 9, 0);
const offer = (line: string, o: Partial<Parameters<typeof offerFor>[0]> = {}) =>
  offerFor({ line, typedAt: NOW, now: NOW, zone, newId: "k3f9q2", repeating: true, ...o });
const asked = (line: string) => {
  const r = ownReminderAsk(line);
  return r ? line.slice(r.start, r.end) : null;
};

describe("the writer's own ask for a reminder", () => {
  it("is remind me, remind with its moment or a length, 提醒我, or 提醒 at a pause", () => {
    expect(asked("- [ ] call the vet tomorrow 3pm, remind me")).toBe("remind me");
    expect(asked("- [ ] Remind me Thursday at 9am to call the supplier")).toBe("Remind me");
    expect(asked("- [ ] pay rent remind tomorrow 9am")).toBe("remind");
    expect(asked("- [ ] vet Wed 3pm remind 2 days before")).toBe("remind");
    expect(asked("- [ ] 明天下午三点给兽医打电话，提醒我")).toBe("提醒我");
    expect(asked("- [ ] 明天交房租 提醒")).toBe("提醒");
  });

  it("is never someone else's, a refusal, or words in code, a link or a tag", () => {
    expect(asked("- [ ] remind Sam tomorrow about the vet")).toBeNull();
    expect(asked("- [ ] 明天提醒小王交房租")).toBeNull();
    expect(asked("- [ ] don't remind me about the vet tomorrow")).toBeNull();
    expect(asked("- [ ] 明天交房租，不用提醒我")).toBeNull();
    expect(asked("- [ ] tomorrow fix `remind me` in the app")).toBeNull();
    expect(asked("- [ ] tomorrow read [[remind me notes]]")).toBeNull();
    expect(asked("- [ ] buy a reminder card tomorrow")).toBeNull();
    // "remind" then a person or a group, not a moment (review, 6 November 2026).
    expect(asked("- [ ] remind 3 students about homework Friday")).toBeNull();
    expect(asked("- [ ] remind this team tomorrow 9am")).toBeNull();
    expect(asked("- [ ] remind next door tomorrow about the bins")).toBeNull();
    expect(asked("- [ ] 明天提醒我妈交电费")).toBeNull();
    expect(asked("- [ ] 明天下午三点提醒我们开会")).toBeNull();
    // A moment after "remind" is still the writer's own.
    expect(asked("- [ ] pay rent remind on Friday")).toBe("remind");
    expect(asked("- [ ] pay rent remind next Monday")).toBe("remind");
  });
});

describe("an offer that may be set by itself", () => {
  it("carries the ask's place when the line was typed and the reading is certain", () => {
    const line = "- [ ] call the vet tomorrow 3pm remind me";
    const o = offer(line);
    expect(o).toMatchObject({ day: "2026-10-20", time: "15:00", own: { start: 32, end: 41 } });
    expect(line.slice(32, 41)).toBe("remind me");
    // A reminder before a dated task, and a whole repeat with its notice (card 9).
    expect(offer("- [ ] vet Wed 3pm, remind me Tue 9am")?.own).toBeDefined();
    const yearly = offer("- [ ] Home Insurance Renewal Dec 13 every year remind me 20 days before");
    expect(yearly?.repeat).toBeDefined();
    expect(yearly?.own).toBeDefined();
  });

  it("keeps a bare remind me when nothing else would name the task, a time or a link aside", () => {
    expect(offer("- [ ] 15:00 remind me tomorrow")?.line).toBe(
      "- [ ] 15:00 remind me [[Daily/2026-10-20]]",
    );
    expect(offer("- [ ] call the vet tomorrow 3pm remind me")?.line).toBe(
      "- [ ] 15:00 call the vet [[Daily/2026-10-20]]",
    );
  });

  it("does not for words without remind, a line not typed, R, a time alone, a day that would not ring or a refused repeat", () => {
    expect(offer("- [ ] call the vet tomorrow 3pm")?.own).toBeUndefined();
    // A day with no time rings only once the morning notification is built (B4): the chip stays.
    const untimed = offer("- [ ] call the bank tomorrow remind me");
    expect(untimed?.says).toBe("Due Tue 20 Oct");
    expect(untimed?.own).toBeUndefined();
    expect(offer("- [ ] water the plants every Monday remind me")?.own).toBeUndefined();
    const line = "- [ ] call the vet 27 Oct 3pm remind me";
    expect(offer(line)?.own).toBeDefined();
    // Pasted, imported or old: offered, never set by itself.
    expect(offer(line, { typed: false, writtenAt: NOW })?.own).toBeUndefined();
    // Asked for by hand (R): the chip is the answer.
    expect(offer(line, { asked: true })?.own).toBeUndefined();
    // A time with no day is read as today: a guess, so the chip stays.
    const timeOnly = offer("- [ ] call mum 5pm remind me");
    expect(timeOnly?.says).toBe("Remind today, 17:00");
    expect(timeOnly?.own).toBeUndefined();
    // Repeat words Pompom cannot take yet beside a date it can: offered once, never set (A5).
    const once = offer("- [ ] renew passport Dec 13 biweekly remind me");
    expect(once?.once).toBeDefined();
    expect(once?.own).toBeUndefined();
  });
});

describe("task set, on leaving the note", () => {
  let dir: string;
  let root: string;
  let ctx: Context;
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const hashOf = (path: string) => sha256(Buffer.from(read(path)));
  const deps = (): TaskDeps => ({
    vault: ctx.vault(),
    index: ctx.index(),
    writer: ctx.writer(),
    restricted: false,
    repeating: true,
    now: NOW,
  });
  const LINE = "- [ ] call the vet tomorrow 3pm remind me";
  const all = (text: string): [number, number][] => [[0, text.length]];
  /** Why nothing was set; "set" when it was. */
  const whyNot = (o: Parameters<typeof setAsked>[1]) => {
    const r = setAsked(deps(), o);
    return r.set ? "set" : r.why;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-set-asked-"));
    root = join(dir, "vault");
    put("pompom.yaml", "version: 1\n");
    ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  });
  afterEach(() => {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes the line its offer would, makes the day's note, and change undo takes both back", async () => {
    put("Plans.md", `# Plans\r\n\r\n${LINE}\r\nmore\r\n`);
    const before = read("Plans.md");
    const r = setAsked(deps(), {
      path: "Plans.md",
      line: 3,
      hash: hashOf("Plans.md"),
      text: LINE,
      typedAt: NOW,
      typed: all(LINE),
    });
    if (!r.set) throw new Error(r.why);
    expect(r.line).toBe("- [ ] 15:00 call the vet [[Daily/2026-10-20]]");
    expect(read("Plans.md")).toBe(`# Plans\r\n\r\n${r.line}\r\nmore\r\n`);
    expect(existsSync(join(root, "Daily/2026-10-20.md"))).toBe(true);
    await changeUndo.run(ctx, changeUndo.input.parse({ id: r.change }));
    expect(read("Plans.md")).toBe(before);
  });

  // Claude review, 19 December 2026: the page counts no line at a stray \r; the parser does.
  it("in a file with a stray \\r, the editor's line is found, and Tomorrow moves its own task's reminder", () => {
    put("Stray.md", `Intro\rmore\n${LINE}\n`);
    const r = setAsked(deps(), {
      path: "Stray.md",
      line: 2,
      hash: hashOf("Stray.md"),
      text: LINE,
      typedAt: NOW,
      typed: all(LINE),
    });
    if (!r.set) throw new Error(r.why);
    expect(read("Stray.md")).toBe(`Intro\rmore\n${r.line}\n`);
    const two = (a: string) =>
      `Intro\rmore\n- [ ] Call Ann (@${a} 09:00)\n- [ ] Pay rent (@2026-10-20 10:00)\n`;
    put("Two.md", two("2026-10-20"));
    setBracket(deps(), {
      path: "Two.md",
      line: 3,
      hash: hashOf("Two.md"),
      day: "2026-10-21",
      time: "09:00",
    });
    expect(read("Two.md")).toBe(two("2026-10-21"));
  });

  // Codex, 15 December 2026: each was set by itself, the first time gone or the 9am passed over.
  it.each([
    "meeting tomorrow at 15：00 remind me at 9am",
    "明天15：00看牙，9：00提醒我",
    "dentist tomorrow at quarter past 3pm remind me at 9am",
    "dentist tomorrow at half past 3pm remind me at 9am",
  ])("%s: two times, so the file waits for a click", (words) => {
    const line = `- [ ] ${words}`;
    put("Plans.md", `# Plans\r\n\r\n${line}\r\nmore\r\n`);
    const o = { path: "Plans.md", line: 3, text: line, typedAt: NOW, typed: all(line) };
    expect(whyNot({ ...o, hash: hashOf("Plans.md") })).not.toBe("set");
    expect(read("Plans.md")).toBe(`# Plans\r\n\r\n${line}\r\nmore\r\n`);
    expect(existsSync(join(root, "Daily/2026-10-20.md"))).toBe(false);
  });

  it("sets a line whose two times are both kept, as before", () => {
    const line = "- [ ] remind me tomorrow at 9am about the call at half past 3pm";
    put("Plans.md", `${line}\n`);
    const o = { path: "Plans.md", line: 1, text: line, typedAt: NOW, typed: all(line) };
    expect(whyNot({ ...o, hash: hashOf("Plans.md") })).toBe("set");
    expect(read("Plans.md")).toMatch(/^- \[ \] 09:00 .*half past 3pm/);
  });

  it("sets nothing when the line changed, the note changed, or the words ask nothing", () => {
    put("Plans.md", `${LINE}\n`);
    const base = { path: "Plans.md", line: 1, typedAt: NOW };
    // The line as typed is no longer there.
    expect(
      whyNot({
        ...base,
        hash: hashOf("Plans.md"),
        text: `${LINE} now`,
        typed: all(LINE),
      }),
    ).toMatch(/changed meanwhile/);
    // The note's hash is not the one the editor saved.
    expect(
      whyNot({
        ...base,
        hash: sha256(Buffer.from("old")),
        text: LINE,
        typed: all(LINE),
      }),
    ).toMatch(/changed/);
    put("Plans.md", "- [ ] remind Sam tomorrow 3pm\n");
    expect(
      whyNot({
        ...base,
        hash: hashOf("Plans.md"),
        text: "- [ ] remind Sam tomorrow 3pm",
        typed: all("- [ ] remind Sam tomorrow 3pm"),
      }),
    ).toMatch(/do not ask/);
    expect(read("Plans.md")).toBe("- [ ] remind Sam tomorrow 3pm\n");
  });

  it("sets nothing unless every character of the ask was typed here", () => {
    put("Plans.md", `${LINE}\n`);
    const at = LINE.indexOf("remind me");
    const o = { path: "Plans.md", line: 1, text: LINE, typedAt: NOW };
    // Pasted "remind me", the words around it typed: not set.
    expect(
      whyNot({
        ...o,
        hash: hashOf("Plans.md"),
        typed: [
          [0, at],
          [at + 9, LINE.length],
        ],
      }),
    ).toMatch(/not typed here/);
    // Typed except one letter in the middle of it.
    expect(
      whyNot({
        ...o,
        hash: hashOf("Plans.md"),
        typed: [
          [0, at + 3],
          [at + 4, LINE.length],
        ],
      }),
    ).toMatch(/not typed here/);
    expect(read("Plans.md")).toBe(`${LINE}\n`);
    // Typed in two runs that meet: set.
    setAsked(deps(), {
      ...o,
      hash: hashOf("Plans.md"),
      typed: [
        [0, at + 3],
        [at + 3, LINE.length],
      ],
    });
    expect(read("Plans.md")).toContain("[[Daily/2026-10-20]]");
  });

  it("is the editor's alone: no agent and no terminal sets a reminder by itself", () => {
    expect(taskSet.clients).toEqual(["browser"]);
  });
});
