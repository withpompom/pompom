// Tasks (step 18): reading them from notes, the day's lists, and adding, ticking and moving them,
// as Pompom's own screens and as the terminal without its grant.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { asBody } from "../capture/keep.ts";
import { Context } from "../commands/context.ts";
import {
  taskAdd,
  taskMove,
  taskPreview,
  taskTick,
  todayCommand,
} from "../commands/task-commands.ts";
import { runForClient } from "../privacy/egress.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import { reminders } from "./reminders.ts";
import { addTask, moveTask, moveTasks, tickTask } from "./task-writes.ts";
import {
  dayLists,
  dayOfPath,
  readTasks,
  timeInWords,
  timeOf,
  withLineAdded,
  withLineRemoved,
  withTasksOnTop,
  wordsOf,
} from "./tasks.ts";

const VAULT_ID = "t5kv4c1t0k2zzzzz";
// Thursday 8 October 2026, 09:00 in Dublin.
const NOW = Date.UTC(2026, 9, 8, 8);
let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const read = (p: string) => readFileSync(join(root, p), "utf8");

beforeEach(() => {
  process.env.TZ = "Europe/Dublin";
  dir = mkdtempSync(join(tmpdir(), "pompom-tasks-"));
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put(
    "Daily/2026-10-08.md",
    "# Thursday\n\n- [ ] Order the sensor\n- [ ] 09:30 Call Bob\n- [x] Book the train\n",
  );
  put("Daily/2026-10-06.md", "- [ ] Late thing ^late1\n");
  put("Robot.md", "# Robot\n\n- [ ] Send the draft [[Daily/2026-10-09]]\n- [ ] No day\n");
  put("Daily/2026-10-09.md", "");
  put("Notes/2026-10-07.md", "# A note sharing a date-like name\n");
  put("Shared.md", "- [ ] Not dated by a mere name [[2026-10-07]]\n");
  put("Private/Plan.md", "- [ ] SECRET-PRIVATE plan [[Daily/2026-10-08]]\n");
  put("Sleep.md", "- [ ] SECRET-TAG sleep early #health [[Daily/2026-10-08]]\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ctxOf = (o: { granted?: boolean } = {}) =>
  new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: o.granted === false ? "cli" : "browser",
    now: NOW,
  });

async function as(
  ctx: Context,
  command: { input: { parse(x: unknown): unknown } },
  input: unknown,
) {
  return (await runForClient(command as never, ctx, command.input.parse(input))).output as never;
}

describe("reading tasks", () => {
  test("days from daily notes and from links that resolve to one; times from the start", () => {
    expect(dayOfPath("Daily/2026-10-08.md")).toBe("2026-10-08");
    expect(dayOfPath("Daily/2026-02-30.md")).toBeUndefined();
    expect(timeOf("9:05 call")).toBe("09:05");
    expect(timeOf("25:00 call")).toBeUndefined();
    // A space after the colon, two figures before it (a first install, 18 December 2026).
    expect(timeOf("15: 25 test the bell again")).toBe("15:25");
    expect(wordsOf("15: 25 test the bell again")).toBe("test the bell again");
    for (const words of [
      "1: 10 press-ups",
      "15: 250 sheets",
      "15: 75 x",
      "15: 25-30 people",
      "15: 25.5 kg",
      "15: 25% done",
      "25: 10 x",
      "10: 30 pm x",
    ])
      expect(timeOf(words)).toBeUndefined();
    const t = readTasks("Robot.md", read("Robot.md"), (l) =>
      l.target === "Daily/2026-10-09" ? "Daily/2026-10-09.md" : undefined,
    );
    expect(t.map((x) => [x.line, x.day])).toEqual([
      [3, "2026-10-09"],
      [4, undefined],
    ]);
  });

  test("in a daily note, a link to a later day moves a task on to it; an earlier day stays a reference", () => {
    const text =
      "# 19 October\n\n- [ ] 15:00 call the vet [[Daily/2026-10-20]]\n- [ ] follow up from [[Daily/2026-10-01]]\n- [ ] plain\n";
    const t = readTasks("Daily/2026-10-19.md", text, (l) =>
      /^Daily\/\d{4}-\d{2}-\d{2}$/.test(l.target) ? `${l.target}.md` : undefined,
    );
    expect(t.map((x) => [x.line, x.day, x.time])).toEqual([
      [3, "2026-10-20", "15:00"],
      [4, "2026-10-19", undefined],
      [5, "2026-10-19", undefined],
    ]);
  });

  test("a link back to where a task came from, ([[...]]), never dates it", () => {
    const t = readTasks(
      "Daily/2026-10-19.md",
      "- [ ] 15:00 call vet ([[Daily/2026-10-20]])\n",
      (l) => `${l.target}.md`,
    );
    expect(t[0]?.day).toBe("2026-10-19");
  });

  test("lists: due, overdue and timed; a note sharing a date-like name never dates a task", async () => {
    const ctx = ctxOf();
    const o = (await as(ctx, todayCommand, {})) as {
      today: { text: string }[];
      overdue: { text: string }[];
      timed: { time: string }[];
    };
    ctx.close();
    expect(o.today.map((t) => t.text)).toContain("Order the sensor");
    expect(o.timed.map((t) => t.time)).toEqual(["09:30"]);
    expect(o.overdue.map((t) => t.text)).toContain("Late thing");
    expect(JSON.stringify(o)).not.toMatch(/mere name|Book the train/);
    // Pompom's own screen sees private tasks, marked.
    expect(JSON.stringify(o)).toMatch(/SECRET-PRIVATE/);
  });

  // 15 December 2026: what the @ menu writes must give its task the day, whatever notes there are.
  test.each([
    ["no note of that day", []],
    ["the day's note", ["Daily/2026-10-08.md"]],
    ["another note of that name only", ["2026-10-08.md"]],
    ["both", ["Daily/2026-10-08.md", "2026-10-08.md"]],
  ])("a link to a day by its place dates a task and reminds: %s", async (_name, made) => {
    rmSync(join(root, "Daily/2026-10-08.md"));
    for (const p of made) put(p, "Words.\n");
    put(
      "Renew.md",
      "- [ ] 09:40 Renew [[Daily/2026-10-08]]\n- [ ] 09:50 Pay [[Daily/2026-10-08|it]]\n",
    );
    put("Odd.md", "- [ ] 09:45 Odd [[Daily/2026-02-30]]\n");
    const ctx = ctxOf();
    const o = (await as(ctx, todayCommand, {})) as { timed: { time: string; path: string }[] };
    ctx.close();
    expect(o.timed.map((t) => [t.path, t.time])).toEqual([
      ["Renew.md", "09:40"],
      ["Renew.md", "09:50"],
    ]);
  });

  test("today gives shorter words only alongside the task, with the original text and hash", async () => {
    const path = "Daily/2026-10-08.md";
    const note = [
      "- [ ] Call at 14:00",
      "- [ ] Arrive by 14:00",
      "- [ ] Read `meet at 14:00`",
      "- [ ] Read [[meet at 14:00]]",
      "- [ ] Read [meet at 14:00](plan)",
      "- [ ] Pack",
      "- [ ] 9:00 Read [[Guide]]",
      "- [ ] Read [[Guide]] at 10:00",
      "",
    ].join("\n");
    put(path, note);
    put("Daily/2026-10-09.md", "- [ ] Visit at noon (@2026-10-08 08:00)\n");
    put("Private/Plan.md", "- [ ] Private call at 2pm [[Daily/2026-10-08]]\n");
    for (const granted of [true, false]) {
      const ctx = ctxOf({ granted });
      const out = todayCommand.output.parse(await as(ctx, todayCommand, {}));
      ctx.close();
      expect(out.timed.find((t) => t.path === path && t.line === 1)).toMatchObject({
        text: "Call at 14:00",
        time: "14:00",
        withoutTime: "Call",
        hash: sha256(Buffer.from(note)),
      });
      expect(out.timed.find((t) => t.path === path && t.line === 7)?.withoutTime).toBe(
        "Read Guide",
      );
      expect(out.timed.find((t) => t.path === path && t.line === 8)?.withoutTime).toBe(
        "Read Guide",
      );
      const whole = [...out.timed, ...out.today].filter(
        (t) => t.path === path && t.line > 1 && t.line < 7,
      );
      expect(whole).toHaveLength(5);
      for (const t of whole) expect(t).not.toHaveProperty("withoutTime");
      expect(out.ahead[0]).toMatchObject({ text: "Visit at noon", withoutTime: "Visit" });
      if (granted)
        expect(out.timed.find((t) => t.private)).toMatchObject({
          withoutTime: "Private call Daily/2026-10-08",
        });
      else expect(JSON.stringify(out)).not.toContain("Private call");
    }
    expect(read(path)).toBe(note);
  });

  test("Later (reminders B3): the next days after today, each task once, a notice under its day, private ones for Pompom's own screen only", async () => {
    put(
      "Later.md",
      [
        "- [ ] Order the lamp [[Daily/2026-10-11]]",
        "- [ ] Renew the licence [[Daily/2026-11-20]] (@2026-10-12 09:00)",
        "- [ ] Paint the shed [[Daily/2026-10-30]]",
        "- [x] Done already [[Daily/2026-10-10]]",
        "- [ ] Vet [[Daily/2026-10-20]] (@2026-10-08 08:00)",
        "",
      ].join("\n"),
    );
    put("Private/Later.md", "- [ ] SECRET-LATER plan [[Daily/2026-10-10]]\n");
    const ctx = ctxOf();
    type Later = { text: string; on: string; day: string; notice?: true; private?: true };
    const o = (await as(ctx, todayCommand, { ahead: 14 })) as { later: Later[]; ahead: Later[] };
    const plain = (await as(ctx, todayCommand, {})) as { later?: unknown };
    const other = (await as(ctx, todayCommand, { date: "2026-10-09", ahead: 14 })) as {
      later?: unknown;
    };
    ctx.close();
    // The words keep the day's link as its path; the screen shows it as the day.
    const words = (t: Later) => t.text.replace(/ Daily\/\S+$/, "");
    expect(o.later.map((t) => [t.on, words(t), t.notice ?? false])).toEqual([
      ["2026-10-09", "Send the draft", false],
      ["2026-10-10", "SECRET-LATER plan", false],
      ["2026-10-11", "Order the lamp", false],
      ["2026-10-12", "Renew the licence", true],
    ]);
    // Coming up already (its notice has come) is not listed again; only today's page has Later.
    expect(o.ahead.map(words)).toEqual(["Vet"]);
    expect(o.later.find((t) => words(t) === "SECRET-LATER plan")?.private).toBe(true);
    expect(plain.later).toBeUndefined();
    expect(other.later).toBeUndefined();
    // The terminal without its grant gets Later without the private one.
    const cli = ctxOf({ granted: false });
    const out = await runForClient(todayCommand, cli, todayCommand.input.parse({ ahead: 14 }));
    cli.close();
    expect(JSON.stringify(out.output)).toMatch(/Order the lamp/);
    expect(JSON.stringify(out.output)).not.toMatch(/SECRET/);
  });

  test("Not dated (28 November 2026): open tasks with no day in ordinary notes, by note and line, private ones for Pompom's own screen only", async () => {
    put(
      "Projects/Shed.md",
      [
        "# Shed",
        "",
        "- [ ] Buy the hinges",
        "- [x] Measure the door",
        "- [ ] Paint it [[Daily/2026-10-30]]",
        "- [ ] Fit the lock",
        "",
      ].join("\n"),
    );
    put("Private/Shed.md", "- [ ] SECRET-UNDATED key\n");
    const ctx = ctxOf();
    type T = { text: string; path: string; line: number; day?: string; private?: true };
    const o = (await as(ctx, todayCommand, { ahead: 14 })) as {
      undated: T[];
      undatedTotal: number;
    };
    const plain = (await as(ctx, todayCommand, {})) as { undated?: unknown };
    const other = (await as(ctx, todayCommand, { date: "2026-10-09", ahead: 14 })) as {
      undated?: unknown;
    };
    ctx.close();
    const shed = o.undated.filter((t) => t.path.endsWith("Shed.md"));
    expect(shed.map((t) => [t.path, t.line, t.text])).toEqual([
      ["Private/Shed.md", 1, "SECRET-UNDATED key"],
      ["Projects/Shed.md", 3, "Buy the hinges"],
      ["Projects/Shed.md", 6, "Fit the lock"],
    ]);
    expect(shed[0]?.private).toBe(true);
    // Only the first ones are sent unless more are asked for; all are counted.
    expect(o.undated.length).toBeLessThanOrEqual(20);
    expect(o.undatedTotal).toBe(o.undated.length);
    const fewCtx = ctxOf();
    const few = (await as(fewCtx, todayCommand, { ahead: 14, undated: 1 })) as {
      undated: T[];
      undatedTotal: number;
    };
    fewCtx.close();
    expect(few.undated).toHaveLength(1);
    expect(few.undatedTotal).toBe(o.undatedTotal);
    expect(o.undated.every((t) => t.day === undefined)).toBe(true);
    expect(plain.undated).toBeUndefined();
    expect(other.undated).toBeUndefined();
    // The terminal without its grant gets them without the private one.
    const cli = ctxOf({ granted: false });
    const out = await runForClient(todayCommand, cli, todayCommand.input.parse({ ahead: 14 }));
    cli.close();
    expect(JSON.stringify(out.output)).toMatch(/Buy the hinges/);
    expect(JSON.stringify(out.output)).not.toMatch(/SECRET/);
  });

  test("Not dated leaves out boxes that are not your words: a clipped page, an Inbox, a saved answer (bug hunt r8, 4 December 2026)", async () => {
    put("Projects/Mine.md", "# Mine\n\n- [ ] MINE-UNDATED one\n");
    // A clipped page's properties (capture/clip.ts), either Inbox, a saved answer.
    put(
      "Clips/Roadmap.md",
      '---\ntitle: "Roadmap"\nsource: "web"\nurl: "https://example.com/readme"\nclipped: "2026-12-04"\n---\n- [ ] CLIP-UNDATED a\n- [ ] CLIP-UNDATED b\n',
    );
    // Yours all the same: a note moved in, one that names an address, a follow-up typed in a kept
    // capture, whose own boxes are written escaped (Codex review, 17 December 2026).
    put("Projects/Calls.md", "---\nsource: markdown\n---\n- [ ] MOVED-UNDATED a\n");
    put("Projects/Site.md", "---\nurl: https://example.com\n---\n- [ ] URL-UNDATED b\n");
    put(
      "Projects/Vendor.md",
      `---\nsource: "paste"\nfrom: "ChatGPT"\n---\n${asBody("- [ ] CHAT-UNDATED c")}\n- [ ] TYPED-UNDATED d\n`,
    );
    // The person's own list of what to clip, and a clip whose day another app wrote without quotes.
    put("Projects/Reading.md", "---\nclipped: false\n---\n- [ ] UNCLIPPED-UNDATED e\n");
    put("Clips/Bare.md", "---\nclipped: 2026-12-04\n---\n- [ ] CLIP-UNDATED c\n");
    put("Private/Inbox/Scrap.md", "- [ ] INBOX-UNDATED private\n");
    put("Inbox/Note.md", "- [ ] INBOX-UNDATED d\n");
    put("Answers/Steps.md", "---\nkind: answer\n---\n- [ ] ANSWER-UNDATED e\n");
    // A dated box in a clip is still the person's to see in its day: only Not dated leaves them out.
    put(
      "Clips/Dated.md",
      '---\nsource: "web"\nclipped: "2026-12-04"\n---\n- [ ] CLIP-DATED [[Daily/2026-10-09]]\n',
    );
    const ctx = ctxOf();
    const o = (await as(ctx, todayCommand, { ahead: 14 })) as {
      undated: { text: string }[];
      undatedTotal: number;
      overdue: { text: string }[];
    };
    const cli = ctxOf({ granted: false });
    const scoped = (await runForClient(todayCommand, cli, todayCommand.input.parse({ ahead: 14 })))
      .output as { undated: { text: string }[]; undatedTotal: number };
    ctx.close();
    cli.close();
    for (const out of [o, scoped]) {
      const words = JSON.stringify(out.undated);
      for (const mine of ["MINE", "MOVED", "URL", "TYPED", "UNCLIPPED"])
        expect(words).toContain(`${mine}-UNDATED`);
      expect(words).not.toMatch(/CLIP-UNDATED|CHAT-UNDATED|INBOX-UNDATED|ANSWER-UNDATED/);
      expect(out.undatedTotal).toBe(out.undated.length);
    }
    expect(JSON.stringify(o)).toMatch(/CLIP-DATED/);
  });

  test("Not dated's count without the grant never moves for a private note: the Private folder, a private tag, one made private after indexing, whatever its properties (bug hunt r8, Codex)", async () => {
    type Out = { undated: { text: string; path: string }[]; undatedTotal: number };
    const scopedOf = async (cli: Context, undated?: number) =>
      (
        await runForClient(
          todayCommand,
          cli,
          todayCommand.input.parse({ ahead: 14, ...(undated === undefined ? {} : { undated }) }),
        )
      ).output as Out;
    const seen = (o: Out) => ({
      list: o.undated.map((t) => [t.path, t.text]),
      total: o.undatedTotal,
    });
    const all = async (cli: Context) => ({
      full: seen(await scopedOf(cli)),
      none: seen(await scopedOf(cli, 0)),
      one: seen(await scopedOf(cli, 1)),
    });
    put("Projects/Mine.md", "- [ ] MINE-UNDATED one\n- [ ] MINE-UNDATED two\n");
    const granted0 = ctxOf();
    const grantedBefore = ((await as(granted0, todayCommand, { ahead: 14 })) as Out).undatedTotal;
    granted0.close();
    const cli0 = ctxOf({ granted: false });
    const baseline = await all(cli0);
    cli0.close();
    expect(baseline.full.total).toBeGreaterThan(1);
    expect(baseline.none).toEqual({ list: [], total: baseline.full.total });
    expect(baseline.one.list).toHaveLength(1);
    expect(baseline.one.total).toBe(baseline.full.total);

    // Private notes of every shape: the folder, a tag in the properties or the words, with a
    // clip's, a chat's or a saved answer's properties, one box or many.
    put("Private/One.md", "- [ ] SECRET-UNDATED a\n");
    put(
      "Private/Many.md",
      `${Array.from({ length: 7 }, (_, i) => `- [ ] SECRET-UNDATED many ${i}`).join("\n")}\n`,
    );
    put(
      "Private/Clip.md",
      '---\nsource: "web"\nurl: "https://example.com"\n---\n- [ ] SECRET-UNDATED clip\n',
    );
    put(
      "Private/Answer.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Robot]]"\n---\n- [ ] SECRET-UNDATED answer\n- [ ] SECRET-UNDATED answer 2\n',
    );
    put(
      "Tagged.md",
      "---\ntags: [health]\n---\n- [ ] SECRET-UNDATED tagged\n- [ ] SECRET-UNDATED tagged 2\n- [ ] SECRET-UNDATED tagged 3\n",
    );
    put(
      "Chat.md",
      '---\nsource: "paste"\nfrom: "ChatGPT"\n---\n- [ ] SECRET-UNDATED chat #health\n',
    );
    put(
      "Kind.md",
      "---\nkind: note\n---\n- [ ] SECRET-UNDATED kind #health\n- [ ] SECRET-UNDATED kind 2\n",
    );
    // One more, public when indexed, then made private before the list is asked for again.
    put("Turned.md", "- [ ] TURNED-UNDATED a\n- [ ] TURNED-UNDATED b\n");
    const cli = ctxOf({ granted: false });
    const withTurned = await scopedOf(cli);
    expect(JSON.stringify(withTurned.undated)).toMatch(/TURNED-UNDATED/);
    expect(withTurned.undatedTotal).toBe(baseline.full.total + 2);
    put("Turned.md", "- [ ] TURNED-UNDATED a #health\n- [ ] TURNED-UNDATED b\n");
    const after = await all(cli);
    cli.close();
    expect(after).toEqual(baseline);
    const fresh = ctxOf({ granted: false });
    const again = await all(fresh);
    fresh.close();
    expect(again).toEqual(baseline);
    expect(JSON.stringify(again)).not.toMatch(/SECRET|TURNED/);
    // Pompom's own screen does count them: the fixture is not empty.
    const granted = ctxOf();
    const own = (await as(granted, todayCommand, { ahead: 14 })) as Out;
    granted.close();
    expect(own.undatedTotal).toBeGreaterThan(grantedBefore);
  });

  test("a saved answer readable without the grant, its cites valid and public: its undated box and count stay out of Not dated on both routes, its dated box still shows (bug hunt r8, Codex)", async () => {
    type Out = { undated: { text: string }[]; undatedTotal: number; today: { text: string }[] };
    const both = async () => {
      const ctx = ctxOf();
      const own = (await as(ctx, todayCommand, { ahead: 14 })) as Out;
      ctx.close();
      const cli = ctxOf({ granted: false });
      const scoped = (
        await runForClient(todayCommand, cli, todayCommand.input.parse({ ahead: 14 }))
      ).output as Out;
      cli.close();
      return [own, scoped] as const;
    };
    const before = await both();
    put(
      "Answers/Steps.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Robot]]"\n  - "[[Shared]]"\n---\n\nFrom the robot note.\n\n- [ ] ANSWER-UNDATED step\n- [ ] ANSWER-DATED step [[Daily/2026-10-08]]\n',
    );
    const after = await both();
    for (const [i, out] of after.entries()) {
      expect(JSON.stringify(out.undated)).not.toMatch(/ANSWER-UNDATED/);
      expect(out.undatedTotal).toBe(before[i]?.undatedTotal);
      // The answer is read on both routes: its dated box is in the day's list.
      expect(JSON.stringify(out.today)).toMatch(/ANSWER-DATED/);
    }
  });

  test("Coming up's dates from tables (smart tables step 9): the next 30 days, soonest first, a date with a reminder under its table left out, private ones for Pompom's own screen only", async () => {
    put(
      "Renewals.md",
      [
        "# Renewals",
        "",
        "| Name | Renewal date | Type |",
        "| --- | --- | --- |",
        "| 📱 Mobile | 2026.10.01 | Other |",
        "| 🐾 Pet insurance | 2026.10.25 | Insurance |",
        "| 🏠 Property tax | 2026.10.20 | Tax |",
        "| 🇮🇪 Sam - Driving licence | 2026.12.01 | ID |",
        "| Gym | 2026.11.07 | Other |",
        "",
        "- [ ] Renew Pet insurance (2026.10.25) [[Daily/2026-09-25]]",
        "",
      ].join("\n"),
    );
    put(
      "Private/Papers.md",
      "| Name | Expires |\n| --- | --- |\n| SECRET passport | 2026-10-12 |\n| Visa | 2027-01-01 |\n| Card | 2026-10-30 |\n",
    );
    const ctx = ctxOf();
    type D = {
      path: string;
      line: number;
      words: string;
      header: string;
      written: string;
      day: string;
    };
    const o = (await as(ctx, todayCommand, { ahead: 14 })) as { dates?: D[] };
    const plain = (await as(ctx, todayCommand, {})) as { dates?: unknown };
    const other = (await as(ctx, todayCommand, { date: "2026-10-09", ahead: 14 })) as {
      dates?: unknown;
    };
    ctx.close();
    expect(o.dates?.map((d) => [d.day, d.words, d.header, d.written, d.path, d.line])).toEqual([
      ["2026-10-12", "SECRET passport", "Expires", "2026-10-12", "Private/Papers.md", 3],
      ["2026-10-20", "Property tax", "Renewal date", "2026.10.20", "Renewals.md", 7],
      ["2026-10-30", "Card", "Expires", "2026-10-30", "Private/Papers.md", 5],
      ["2026-11-07", "Gym", "Renewal date", "2026.11.07", "Renewals.md", 9],
    ]);
    expect(plain.dates).toBeUndefined();
    expect(other.dates).toBeUndefined();
    // The terminal without its grant: public notes only.
    const cli = ctxOf({ granted: false });
    const out = await runForClient(todayCommand, cli, todayCommand.input.parse({ ahead: 14 }));
    cli.close();
    expect(JSON.stringify(out.output)).toMatch(/Property tax/);
    expect(JSON.stringify(out.output)).not.toMatch(/SECRET|Card/);
  });

  test("the terminal without its grant gets no private task, and the notice", async () => {
    const ctx = ctxOf({ granted: false });
    const ran = await runForClient(todayCommand, ctx, todayCommand.input.parse({}));
    ctx.close();
    expect(JSON.stringify(ran.output)).not.toMatch(/SECRET/);
    expect(JSON.stringify(ran.output)).toMatch(/Order the sensor/);
    expect(ran.leftOut).toBe(true);
  });

  // The lists a day puts a task in. Today also lists the tasks with no day ("undated"), and there a
  // public task whose only day has gone private belongs: it is shown, only not dated.
  const dated = (o: unknown) => JSON.stringify({ ...(o as object), undated: undefined });
  const undated = (o: unknown) => JSON.stringify((o as { undated?: unknown }).undated);

  test("a day note made private after the index read it dates no public task, as after a fresh index (Codex, 4 December 2026)", async () => {
    // Reached by its alias: a link by the day's path dates the task by what it says, resolved or
    // not, so only an alias shows whether the private day itself is read.
    const day = "Daily/2026-10-09.md";
    const header = "---\naliases: [ProbeDay]\n---\n";
    put(day, header);
    put("Probe.md", "- [ ] Probe task [[ProbeDay]]\n");
    const input = { ahead: 14 };
    const stale = ctxOf({ granted: false });
    stale.index();
    const before = await as(stale, todayCommand, input);
    expect(dated(before)).toMatch(/Probe task/);
    expect(undated(before)).not.toMatch(/Probe task/);
    // Made private by an outside edit the index has not read yet.
    put(day, `${header}#health\n`);
    const ran = await as(stale, todayCommand, input);
    stale.close();
    const fresh = ctxOf({ granted: false });
    fresh.index();
    const now = await as(fresh, todayCommand, input);
    fresh.close();
    // Not dated by the now-private day: the stale view lists what a fresh one does.
    expect(dated(ran)).not.toMatch(/Probe task/);
    expect(undated(ran)).toMatch(/Probe task/);
    expect(ran).toEqual(now);
  });

  test("a day gone private by a same-length edit with its old time kept is read, not trusted from its size and time (Codex, 9 December 2026)", async () => {
    const day = "Daily/2026-10-09.md";
    const header = "---\naliases: [ProbeDay]\n---\n";
    put(day, `${header}#plainx\n`);
    put("Probe.md", "- [ ] Probe task [[ProbeDay]]\n");
    // A whole second, so the time put back is the very one the index read.
    const when = new Date(Date.UTC(2026, 9, 1, 12));
    utimesSync(join(root, day), when, when);
    const stale = ctxOf({ granted: false });
    stale.index();
    expect(dated(await as(stale, todayCommand, { ahead: 14 }))).toMatch(/Probe task/);
    const was = statSync(join(root, day));
    put(day, `${header}#health\n`);
    utimesSync(join(root, day), when, when);
    const now = statSync(join(root, day));
    expect([now.size, now.mtimeMs]).toEqual([was.size, was.mtimeMs]);
    const ran = await as(stale, todayCommand, { ahead: 14 });
    stale.close();
    expect(dated(ran)).not.toMatch(/Probe task/);
    expect(undated(ran)).toMatch(/Probe task/);
  });

  test("a day gone private is passed over for a public day of the same alias, as a fresh index does (Codex, 9 December 2026)", async () => {
    const alias = "---\naliases: [ProbeDay]\n---\n";
    put("Daily/2026-10-09.md", alias);
    put("Daily/2026-10-10.md", alias);
    put("Probe.md", "- [ ] Probe task [[ProbeDay]]\n");
    const stale = ctxOf({ granted: false });
    stale.index();
    const before = await runForClient(todayCommand, stale, todayCommand.input.parse({ ahead: 14 }));
    type Listed = { path: string; on?: string };
    const probe = (o: unknown) =>
      Object.values(o as Record<string, unknown>)
        .flatMap((v) => (Array.isArray(v) ? (v as Listed[]) : []))
        .find((t) => t?.path === "Probe.md");
    const first = `Daily/${probe(before.output)?.on}.md`;
    expect(["Daily/2026-10-09.md", "Daily/2026-10-10.md"]).toContain(first);
    put(first, `${alias}#health\n`);
    const ran = await runForClient(todayCommand, stale, todayCommand.input.parse({ ahead: 14 }));
    stale.close();
    const fresh = ctxOf({ granted: false });
    fresh.index();
    const now = await runForClient(todayCommand, fresh, todayCommand.input.parse({ ahead: 14 }));
    fresh.close();
    expect(dated(ran.output)).toMatch(/Probe task/);
    expect(ran.output).toEqual(now.output);
  });

  test("dayLists orders overdue oldest first and timed by time", () => {
    const l = dayLists(
      [
        { path: "a", line: 1, source: "", text: "b", done: false, day: "2026-10-05" },
        { path: "a", line: 2, source: "", text: "a", done: false, day: "2026-10-01" },
        {
          path: "a",
          line: 3,
          source: "",
          text: "t2",
          done: false,
          day: "2026-10-08",
          time: "15:00",
        },
        {
          path: "a",
          line: 4,
          source: "",
          text: "t1",
          done: false,
          day: "2026-10-08",
          time: "08:00",
        },
      ],
      "2026-10-08",
    );
    expect(l.overdue.map((t) => t.text)).toEqual(["a", "b"]);
    expect(l.timed.map((t) => t.text)).toEqual(["t1", "t2"]);
  });
});

describe("writing tasks", () => {
  // Night filing's piece on, as these tests check its links carried by a move (one says what
  // happens with it off).
  const deps = (restricted = false, carryLinks = true) => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    const writer = new VaultWriter(vault, join(dir, "cache"));
    return {
      d: { vault, index, writer, restricted, now: NOW, carryLinks },
      close: () => {
        index.close();
        writer.close();
      },
    };
  };

  test("add reads the day and time, takes them out of the words, and links back", () => {
    const { d, close } = deps();
    const r = addTask(d, { words: "call the supplier tomorrow at 9am", from: "Robot" });
    expect(r).toMatchObject({ path: "Daily/2026-10-09.md", day: "2026-10-09", time: "09:00" });
    // Daily/2026-10-09.md was there, empty: the task is its first line.
    expect(read("Daily/2026-10-09.md")).toBe("- [ ] 09:00 call the supplier ([[Robot]])\n");
    // Said on Thursday at 09:00, Thursday at nine has passed: Friday is asked for here.
    const zh = addTask(d, { words: "明天上午九点给供应商打电话" });
    expect(zh).toMatchObject({ day: "2026-10-09", time: "09:00" });
    // Added straight after the list, so the day stays one list.
    expect(read("Daily/2026-10-09.md")).toMatch(
      /- \[ \] 09:00 call the supplier \(\[\[Robot\]\]\)\n- \[ \] 09:00 给供应商打电话\n$/,
    );
    close();
  });

  test("added from a day's note there is no link back: only the day the task is for is on it; a private day keeps the task, dated (11 December 2026)", () => {
    const { d, close } = deps();
    const r = addTask(d, { words: "call the vet tomorrow at 3pm", from: "Daily/2026-10-08.md" });
    expect(r).toMatchObject({ path: "Daily/2026-10-09.md", day: "2026-10-09", time: "15:00" });
    expect(read("Daily/2026-10-09.md")).toBe("- [ ] 15:00 call the vet\n");
    put("Daily/2026-10-07.md", "---\ntags: [health]\n---\n\nA private day.\n");
    d.index.sync();
    const p = addTask(d, { words: "see the doctor friday", from: "Daily/2026-10-07.md" });
    expect(p.path).toBe("Daily/2026-10-07.md");
    expect(read("Daily/2026-10-07.md")).toMatch(
      /- \[ \] see the doctor \[\[Daily\/2026-10-09\]\]\n$/,
    );
    expect(read("Daily/2026-10-09.md")).not.toContain("doctor");
    close();
  });

  test.each([
    ["Asia/Shanghai", "2026-12-11T15:50:00Z"],
    ["America/Los_Angeles", "2026-12-12T07:50:00Z"],
    ["Europe/Dublin", "2026-12-11T23:50:00Z"],
  ])(
    "late in the evening in %s, a task from Today for tomorrow at three is due then, and its reminder rings then",
    (zone, at) => {
      const was = process.env.TZ;
      process.env.TZ = zone;
      const { d, close } = deps();
      try {
        put("Daily/2026-12-11.md", "# Friday\n");
        d.index.sync();
        // As the bar sends it: the day and time it showed, and the day's note it was asked from.
        const r = addTask(
          { ...d, now: Date.parse(at) },
          { words: "call the vet", on: "2026-12-12", at: "15:00", from: "Daily/2026-12-11.md" },
        );
        expect(r).toMatchObject({ path: "Daily/2026-12-12.md", day: "2026-12-12", time: "15:00" });
        expect(read("Daily/2026-12-12.md")).toMatch(/- \[ \] 15:00 call the vet\n$/);
        d.index.sync();
        const rings = reminders(d.vault, d.index, zone).filter((x) =>
          x.task.text.includes("call the vet"),
        );
        expect(rings.map((x) => x.due)).toEqual([Date.parse(at) + (15 * 60 + 10) * 60_000]);
      } finally {
        close();
        process.env.TZ = was;
      }
    },
  );

  test("add: flags that cannot be read are refused, never taken as today; ambiguity lists readings", () => {
    const { d, close } = deps();
    expect(() => addTask(d, { words: "call", on: "blursday" })).toThrow(/not a day I can read/);
    const r = addTask(d, { words: "water the plants" });
    expect(r.day).toBe("2026-10-08");
    close();
  });

  test("add from a Private note keeps the task in that note, dated by a link", () => {
    const { d, close } = deps();
    const r = addTask(d, { words: "see the doctor friday", from: "Private/Plan.md" });
    expect(r.path).toBe("Private/Plan.md");
    expect(read("Private/Plan.md")).toMatch(/- \[ \] see the doctor \[\[Daily\/2026-10-09\]\]\n$/);
    close();
  });

  test("restricted: a private, unknown or missing note is refused alike", () => {
    const { d, close } = deps(true);
    const msgs = [
      () => addTask(d, { words: "x", from: "Private/Plan.md" }),
      () => addTask(d, { words: "x", from: "Sleep" }),
      () => addTask(d, { words: "x", from: "Nope" }),
      () =>
        tickTask(d, {
          path: "Sleep.md",
          line: 1,
          hash: sha256(Buffer.from(read("Sleep.md"))),
          done: true,
        }),
    ].map((f) => {
      try {
        f();
        return "no error";
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(new Set(msgs).size).toBe(1);
    expect(read("Sleep.md")).not.toMatch(/\[x\]/);
    close();
  });

  test("tick names the note's hash: a stale list changes nothing", () => {
    const { d, close } = deps();
    const hash = sha256(Buffer.from(read("Daily/2026-10-08.md")));
    put("Daily/2026-10-08.md", `- [ ] Inserted above\n${read("Daily/2026-10-08.md")}`);
    expect(() => tickTask(d, { path: "Daily/2026-10-08.md", line: 3, hash, done: true })).toThrow(
      /changed since/,
    );
    const now = sha256(Buffer.from(read("Daily/2026-10-08.md")));
    tickTask(d, { path: "Daily/2026-10-08.md", line: 4, hash: now, done: true });
    expect(read("Daily/2026-10-08.md")).toMatch(/- \[x\] Order the sensor/);
    expect(() =>
      tickTask(d, { path: "Daily/2026-10-08.md", line: 2, hash: now, done: true }),
    ).toThrow();
    close();
  });

  test("move: one change across both notes, undone in one; a private note's task is dated in place", () => {
    const { d, close } = deps();
    const hash = sha256(Buffer.from(read("Daily/2026-10-08.md")));
    const r = moveTask(d, { path: "Daily/2026-10-08.md", line: 3, hash, to: "2026-10-12" });
    expect(read("Daily/2026-10-12.md")).toMatch(/- \[ \] Order the sensor\n$/);
    expect(read("Daily/2026-10-08.md")).not.toMatch(/Order the sensor/);
    expect(typeof r.change).toBe("number");
    // A task dated by a link has its link changed in place.
    const rh = sha256(Buffer.from(read("Robot.md")));
    moveTask(d, { path: "Robot.md", line: 3, hash: rh, to: "2026-10-20" });
    expect(read("Robot.md")).toMatch(/- \[ \] Send the draft \[\[Daily\/2026-10-20\]\]\n/);
    // The new day's note is made, so the link reaches it and the task keeps a day.
    expect(read("Daily/2026-10-20.md")).toMatch(/^---\nid: /);
    // A task in a private note moves too, its link changed in place: its words never leave the
    // note (Private I21, 23 November 2026).
    const ph = sha256(Buffer.from(read("Private/Plan.md")));
    moveTask(d, { path: "Private/Plan.md", line: 1, hash: ph, to: "2026-10-09" });
    expect(read("Private/Plan.md")).toBe("- [ ] SECRET-PRIVATE plan [[Daily/2026-10-09]]\n");
    expect(read("Daily/2026-10-09.md")).not.toContain("SECRET-PRIVATE");
    close();
  });

  test("move: other notes' links to the task's block follow it to the new day, in the same change (night filing)", () => {
    const { d, close } = deps();
    const filed =
      "---\ndays_section: Echoes from your daily notes\n---\n\n# Gripper\n\n## Echoes from your daily notes\n\n### Tuesday, 6 October 2026\n\n![[Daily/2026-10-06#^late1]]\n";
    put("Gripper.md", filed);
    put("Ref.md", "See [[2026-10-06#^late1|the late thing]] and [[Daily/2026-10-06]].\n");
    d.index.sync();
    const lh = sha256(Buffer.from(read("Daily/2026-10-06.md")));
    const r = moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: lh, to: "2026-10-09" });
    expect(read("Daily/2026-10-09.md")).toMatch(/- \[ \] Late thing \^late1\n/);
    // The entry stays under its own date heading, now showing the task where it went.
    expect(read("Gripper.md")).toBe(
      filed.replace("Daily/2026-10-06#^late1", "Daily/2026-10-09#^late1"),
    );
    // Only the link to the block changes, written as it was with the new day; its words and the
    // link to the day itself stay.
    expect(read("Ref.md")).toBe(
      "See [[2026-10-09#^late1|the late thing]] and [[Daily/2026-10-06]].\n",
    );
    // One undo puts all of it back.
    d.writer.undoChange(r.change as number, "you");
    expect(read("Gripper.md")).toBe(filed);
    expect(read("Daily/2026-10-06.md")).toBe("- [ ] Late thing ^late1\n");
    close();
  });

  test("move: a heading of the same name keeps its links, and two moved tasks linked from one note are both followed", () => {
    put(
      "Daily/2026-10-06.md",
      "- [ ] Late thing ^late1\n- [ ] Later thing ^late2\n\n## late1\n\nWords.\n",
    );
    put(
      "Ref.md",
      "[[Daily/2026-10-06#^late1]] then [[Daily/2026-10-06#late1]] and [[Daily/2026-10-06#^late2]]\n",
    );
    const { d, close } = deps();
    const h = sha256(Buffer.from(read("Daily/2026-10-06.md")));
    const r = moveTasks(d, {
      tasks: [
        { path: "Daily/2026-10-06.md", line: 1, hash: h },
        { path: "Daily/2026-10-06.md", line: 2, hash: h },
      ],
      to: "2026-10-09",
    });
    expect(r.moved).toBe(2);
    // The heading stays on the 6th, and so does the link to it.
    expect(read("Ref.md")).toBe(
      "[[Daily/2026-10-09#^late1]] then [[Daily/2026-10-06#late1]] and [[Daily/2026-10-09#^late2]]\n",
    );
    close();
  });

  test("move: a link whose new target would reach another note of that name keeps the task where it is", () => {
    put("Archive/Daily/2026-10-09.md", "An old copy.\n");
    put("Archive/Daily/Ref.md", "See [[Daily/2026-10-06#^late1]]\n");
    const { d, close } = deps();
    const lh = sha256(Buffer.from(read("Daily/2026-10-06.md")));
    expect(() =>
      moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: lh, to: "2026-10-09" }),
    ).toThrow(/links could not be updated safely/);
    expect(read("Archive/Daily/Ref.md")).toBe("See [[Daily/2026-10-06#^late1]]\n");
    close();
  });

  test("move: without night filing, a task other notes link to by its block is moved by hand", () => {
    const { d, close } = deps(false, false);
    put("Ref.md", "See [[Daily/2026-10-06#^late1]]\n");
    d.index.sync();
    const lh = sha256(Buffer.from(read("Daily/2026-10-06.md")));
    expect(() =>
      moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: lh, to: "2026-10-09" }),
    ).toThrow(/link to this task/);
    expect(read("Ref.md")).toBe("See [[Daily/2026-10-06#^late1]]\n");
    close();
  });

  test("move: a link to the task's block that cannot be changed safely keeps the task where it is", () => {
    const { d, close } = deps();
    put("Props.md", '---\nsee: "[[Daily/2026-10-06#^late1]]"\n---\n\nNotes.\n');
    d.index.sync();
    const lh = sha256(Buffer.from(read("Daily/2026-10-06.md")));
    expect(() =>
      moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: lh, to: "2026-10-09" }),
    ).toThrow(/links could not be updated safely/);
    expect(read("Daily/2026-10-06.md")).toBe("- [ ] Late thing ^late1\n");
    close();
  });

  test("line helpers keep the note's line endings", () => {
    expect(withLineAdded("a\r\n- [ ] x\r\n", "- [ ] y")).toBe("a\r\n- [ ] x\r\n- [ ] y\r\n");
    expect(withLineAdded("para\n", "- [ ] y")).toBe("para\n\n- [ ] y\n");
    // A lone CR ends a line for the parser, so it does here too.
    expect(withLineAdded("a\r- [ ] x\r", "- [ ] y")).toBe("a\r- [ ] x\r- [ ] y\r");
    expect(withLineRemoved("a\r\nb\r\nc\r\n", 2)).toBe("a\r\nc\r\n");
  });

  test("tasks moved to a day go at the top of its note: after properties and the title, joining the task list the words start with (21 October 2026)", () => {
    const t = ["- [ ] a", "- [ ] b"];
    // Before the first words, a blank line after.
    expect(withTasksOnTop("Writing at length.\n", t)).toBe(
      "- [ ] a\n- [ ] b\n\nWriting at length.\n",
    );
    // After the properties and the title heading: a heading that repeats the note's name.
    expect(withTasksOnTop("---\nid: x\n---\n# 2026-10-21\n\nMorning.\n", t, "2026-10-21")).toBe(
      "---\nid: x\n---\n# 2026-10-21\n\n- [ ] a\n- [ ] b\n\nMorning.\n",
    );
    // Any other first heading is a section the writer started: the tasks go above it, never
    // into it (24 October 2026), in English, Chinese and mixed, written with # or underlined.
    expect(withTasksOnTop("---\nid: x\n---\n# Wed 21 Oct\n\nMorning.\n", t, "2026-10-21")).toBe(
      "---\nid: x\n---\n- [ ] a\n- [ ] b\n\n# Wed 21 Oct\n\nMorning.\n",
    );
    expect(withTasksOnTop("# 会议 notes\n- [ ] 旧的\n", t, "2026-10-21")).toBe(
      "- [ ] a\n- [ ] b\n\n# 会议 notes\n- [ ] 旧的\n",
    );
    expect(withTasksOnTop("Plans\n===\n\nWords.\n", t, "2026-10-21")).toBe(
      "- [ ] a\n- [ ] b\n\nPlans\n===\n\nWords.\n",
    );
    expect(withTasksOnTop("# 2026-10-21 #\n\nWords.\n", t, "2026-10-21")).toBe(
      "# 2026-10-21 #\n\n- [ ] a\n- [ ] b\n\nWords.\n",
    );
    // Joining the list at the top, after its sub-items, never a second list.
    expect(withTasksOnTop("- [ ] old\n\t- [ ] sub\n- [x] done\n\nWords.\n", t)).toBe(
      "- [ ] old\n\t- [ ] sub\n- [x] done\n- [ ] a\n- [ ] b\n\nWords.\n",
    );
    // A list of plain items is words, not the task list: the tasks start their own list, in the
    // other marker, since past a blank line the same marker would join the two (1 November 2026).
    expect(withTasksOnTop("- milk\n", t)).toBe("* [ ] a\n* [ ] b\n\n- milk\n");
    expect(withTasksOnTop("* milk\n", t)).toBe("- [ ] a\n- [ ] b\n\n* milk\n");
    expect(withTasksOnTop("1. milk\n", t)).toBe("- [ ] a\n- [ ] b\n\n1. milk\n");
    // Indented up to three spaces it is still a list; the tasks' own two lists stay two (review).
    expect(withTasksOnTop(" - milk\n", t)).toBe("* [ ] a\n* [ ] b\n\n - milk\n");
    expect(withTasksOnTop("1) milk\n", ["1) [ ] a"])).toBe("1. [ ] a\n\n1) milk\n");
    expect(withTasksOnTop("- milk\n", ["* [ ] a", "- [ ] b"])).toBe("* [ ] a\n+ [ ] b\n\n- milk\n");
    expect(withTasksOnTop("- milk\n", ["- [ ] a", "* [ ] b"])).toBe("- [ ] a\n* [ ] b\n\n- milk\n");
    // Nothing but properties or a title; empty; the note's line endings kept.
    expect(withTasksOnTop("# Day\n", t, "Day")).toBe("# Day\n\n- [ ] a\n- [ ] b\n");
    expect(withTasksOnTop("", t)).toBe("- [ ] a\n- [ ] b\n");
    expect(withTasksOnTop("Words.\r\nMore.\r\n", t)).toBe(
      "- [ ] a\r\n- [ ] b\r\n\r\nWords.\r\nMore.\r\n",
    );
    expect(withTasksOnTop("Words.\n", [])).toBe("Words.\n");
    // Review, 21 October 2026. Every other line keeps its own ending, and blank lines at the end stay.
    expect(withTasksOnTop("a\r\nb\nc\n\n\n", ["- [ ] n"])).toBe("- [ ] n\r\n\r\na\r\nb\nc\n\n\n");
    // Words that follow an item as its own (a lazy line) stay with it; the new task comes after.
    expect(withTasksOnTop("- [ ] a\nlazy para\n", ["- [ ] n"])).toBe(
      "- [ ] a\nlazy para\n- [ ] n\n",
    );
    // A loose list: past a paragraph under an item and an item after a blank line, to its end.
    expect(withTasksOnTop("- [ ] a\n\n  para under a\n\n- [ ] b\n\nwords\n", ["- [ ] n"])).toBe(
      "- [ ] a\n\n  para under a\n\n- [ ] b\n- [ ] n\n\nwords\n",
    );
    // A new block straight after the list: a blank line between.
    expect(withTasksOnTop("- [ ] a\n## Later\n", ["- [ ] n"])).toBe(
      "- [ ] a\n- [ ] n\n\n## Later\n",
    );
    // A byte order mark stays first.
    expect(withTasksOnTop("\uFEFFwords\n", ["- [ ] n"])).toBe("\uFEFF- [ ] n\n\nwords\n");
    // Properties as the parser reads them, blank lines and comments included. Under an opening line
    // nothing closes, never above it: there a private tag would turn into words (rule 8, 12 December
    // 2026); over words alone, that line is a rule and the tasks go above it.
    expect(withTasksOnTop("---\nid: x\n\n# note\ntags: [home]\n---\nWords.\n", ["- [ ] n"])).toBe(
      "---\nid: x\n\n# note\ntags: [home]\n---\n- [ ] n\n\nWords.\n",
    );
    expect(withTasksOnTop("---\nid: x\n\nhello\n", ["- [ ] n"])).toBe(
      "---\n- [ ] n\n\nid: x\n\nhello\n",
    );
    expect(withTasksOnTop("---\n\nhello\n", ["- [ ] n"])).toBe("- [ ] n\n\n---\n\nhello\n");
    // Codex review: a list running straight into an HTML comment, or into what may be its words,
    // is not split (the tasks go above it); a title's block id stays with it; the list's own
    // bullet is used; a note of blank lines keeps them. Above a list they do not join, the tasks take
    // the other bullet, or the two would read as one (1 November 2026).
    expect(withTasksOnTop("- [ ] old\n<!--\nhello\n\nworld\n-->\n", ["- [ ] n"])).toBe(
      "* [ ] n\n\n- [ ] old\n<!--\nhello\n\nworld\n-->\n",
    );
    expect(withTasksOnTop("- [ ] old\n*so* it goes\n", ["- [ ] n"])).toBe(
      "* [ ] n\n\n- [ ] old\n*so* it goes\n",
    );
    expect(withTasksOnTop("# Day\n\n^title\n\nWords.\n", ["- [ ] n"], "Day")).toBe(
      "# Day\n\n^title\n\n- [ ] n\n\nWords.\n",
    );
    expect(withTasksOnTop("* [ ] old\n\n^list\n\nWords.\n", ["- [ ] n"])).toBe(
      "* [ ] old\n* [ ] n\n\n^list\n\nWords.\n",
    );
    expect(withTasksOnTop(" \r\n\t\r\n", ["- [ ] n"])).toBe(" \r\n\t\r\n- [ ] n\r\n");
    // Above a numbered list it does not join, the tasks keep their own bullets (Codex recheck).
    expect(withTasksOnTop("1. [ ] old\n*emphasis*\n", ["- [ ] n"])).toBe(
      "- [ ] n\n\n1. [ ] old\n*emphasis*\n",
    );
    // An underlined title stays first; a numbered task list counts on.
    expect(withTasksOnTop("Day\n===\n\nWords.\n", ["- [ ] n"], "Day")).toBe(
      "Day\n===\n\n- [ ] n\n\nWords.\n",
    );
    expect(withTasksOnTop("1. [ ] a\n2. [ ] b\n\nWords.\n", ["- [ ] n", "- [ ] m"])).toBe(
      "1. [ ] a\n2. [ ] b\n3. [ ] n\n4. [ ] m\n\nWords.\n",
    );
  });
});

describe("through the commands", () => {
  test("the terminal without its grant can add, tick and move in public notes", async () => {
    const ctx = ctxOf({ granted: false });
    const added = (await as(ctx, taskAdd, { words: "buy milk friday" })) as {
      path: string;
      line: number;
      hash: string;
    };
    expect(added.path).toBe("Daily/2026-10-09.md");
    const ticked = (await as(ctx, taskTick, { ...added })) as { hash: string };
    expect(read("Daily/2026-10-09.md")).toMatch(/- \[x\] buy milk/);
    await as(ctx, taskTick, { ...added, hash: ticked.hash, undo: true });
    const h = sha256(Buffer.from(read("Daily/2026-10-09.md")));
    await as(ctx, taskMove, { path: added.path, line: added.line, hash: h, to: "2026-10-10" });
    expect(read("Daily/2026-10-10.md")).toMatch(/buy milk/);
    ctx.close();
  });
});

describe("task add with a space after the time's colon (19 December 2026)", () => {
  test("the same task as without it, to the same day", async () => {
    const { whenOf } = await import("./task-writes.ts");
    const now = new Date(2026, 9, 8, 10).getTime();
    for (const words of ["09: 25 call Ann", "15: 25 call Ann", "15: 25 call Ann tomorrow"]) {
      const got = whenOf(words, { now });
      const want = whenOf(words.replace(": ", ":"), { now });
      expect(got).toEqual(want);
      expect(got.when?.time).toBe(words.slice(0, 5).replace(": ", ":") + (words[5] as string));
      expect(got.words).toBe("call Ann");
    }
    // The words between a time first and a day further on are the task's own.
    for (const words of ["15:25 vet 12 Oct", "15: 25 vet 12 Oct", "15:25 vet on Monday"])
      expect(whenOf(words, { now })).toMatchObject({
        when: { date: "2026-10-12", time: "15:25" },
        words: "vet",
      });
    const ctx = ctxOf();
    const added = (await as(ctx, taskAdd, {
      words: "15: 25 vet Saturday, remind me Saturday at 08:00",
    })) as { path: string };
    expect(added.path).toBe("Daily/2026-10-10.md");
    expect(read("Daily/2026-10-10.md")).toContain("- [ ] 15:25 vet (@2026-10-10 08:00)");
    ctx.close();
  });
});

describe("task add with a reminder before it (part B)", () => {
  test("'remind me' with an earlier moment writes the event and the notice's bracket", async () => {
    const ctx = ctxOf();
    // Thursday 8 October 2026: the vet on Saturday at 3pm, reminded on Friday at 9am.
    const added = (await as(ctx, taskAdd, { words: "vet Saturday 3pm, remind me Friday 9am" })) as {
      path: string;
      line: number;
    };
    expect(added.path).toBe("Daily/2026-10-10.md");
    expect(read("Daily/2026-10-10.md")).toContain("- [ ] 15:00 vet (@2026-10-09 09:00)");
    await expect(
      as(ctx, taskAdd, { words: "vet Friday 3pm, remind me Saturday 9am" }),
    ).rejects.toThrow(/must come before/);
    ctx.close();
  });
});

describe("task preview of a day typed alone (22 October 2026)", () => {
  test("a day and nothing else is no task, but names the day, for its daily note", async () => {
    const ctx = ctxOf();
    // Thursday 8 October 2026.
    expect(await as(ctx, taskPreview, { words: "jan 29" })).toEqual({
      found: false,
      onlyDay: "2027-01-29",
    });
    expect(await as(ctx, taskPreview, { words: "2026-01-29" })).toEqual({
      found: false,
      onlyDay: "2026-01-29",
    });
    expect(await as(ctx, taskPreview, { words: "明天" })).toEqual({
      found: false,
      onlyDay: "2026-10-09",
    });
    // Words beside the day, or a time, still make a task.
    expect(await as(ctx, taskPreview, { words: "call Bob jan 29" })).toMatchObject({
      found: true,
      day: "2027-01-29",
      text: "call Bob",
    });
    expect(await as(ctx, taskPreview, { words: "friday 3pm" })).not.toHaveProperty("onlyDay");
    ctx.close();
  });

  test("today's weekday alone offers today and the same day next week, today first (26 October 2026)", async () => {
    // Monday 12 October 2026.
    const monday = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: Date.UTC(2026, 9, 12, 8),
    });
    expect(await as(monday, taskPreview, { words: "monday" })).toEqual({
      found: false,
      onlyDay: "2026-10-12",
      alsoDay: "2026-10-19",
    });
    // Another weekday is one day only; a task still asks which.
    expect(await as(monday, taskPreview, { words: "friday" })).toEqual({
      found: false,
      onlyDay: "2026-10-16",
    });
    expect(await as(monday, taskPreview, { words: "call Bob monday" })).toEqual({ found: false });
    monday.close();
  });
});

describe("findings from review", () => {
  const deps = (restricted = false) => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    const writer = new VaultWriter(vault, join(dir, "cache"));
    return {
      d: { vault, index, writer, restricted, now: NOW },
      close: () => {
        index.close();
        writer.close();
      },
    };
  };
  const hashOf = (p: string) => sha256(Buffer.from(read(p)));
  const err = (f: () => unknown) => {
    try {
      f();
      return "no error";
    } catch (e) {
      return (e as Error).message;
    }
  };

  test("dates: flags read apart, choices and impossible days refused, exact spans taken out", () => {
    const { d, close } = deps();
    expect(addTask(d, { words: "call", on: "friday", at: "9am" })).toMatchObject({
      day: "2026-10-09",
      time: "09:00",
    });
    // As the command bar sends a preview: a day and a 24-hour time.
    expect(addTask(d, { words: "call", on: "2026-10-12", at: "14:30" })).toMatchObject({
      day: "2026-10-12",
      time: "14:30",
    });
    expect(err(() => addTask(d, { words: "call", on: "friday", at: "9" }))).toMatch(/could mean/);
    expect(err(() => addTask(d, { words: "call", on: "friday", at: "blursday" }))).toMatch(
      /not a time/,
    );
    expect(err(() => addTask(d, { words: "call", on: "blursday", at: "9am" }))).toMatch(
      /not a day/,
    );
    expect(err(() => addTask(d, { words: "call Feb 30 at 9am or 10am" }))).toMatch(
      /does not exist/,
    );
    expect(err(() => addTask(d, { words: "call friday or saturday" }))).toMatch(/more than one/);
    expect(err(() => addTask(d, { words: "call tomorrow at 9am or 10am" }))).toMatch(
      /more than one/,
    );
    expect(addTask(d, { words: "fix parseFeb 29 by Feb 29" }).text).toBe(
      "- [ ] fix parseFeb 29 by",
    );
    close();
  });

  test("a move is undone in one; a new day's note is made with an id", () => {
    const { d, close } = deps();
    const before = read("Daily/2026-10-08.md");
    const r = moveTask(d, {
      path: "Daily/2026-10-08.md",
      line: 3,
      hash: hashOf("Daily/2026-10-08.md"),
      to: "2026-10-15",
    });
    expect(read("Daily/2026-10-15.md")).toMatch(
      /^---\nid: \S+\n---\n\n- \[ \] Order the sensor\n$/,
    );
    d.writer.undoChange(r.change as number, "you");
    expect(read("Daily/2026-10-08.md")).toBe(before);
    expect(() => read("Daily/2026-10-15.md")).toThrow();
    close();
  });

  test("nested and multi-line tasks move; a day written another way is still refused", () => {
    put("Daily/2026-10-08.md", "- [ ] Parent\n  - [ ] Child\n- [ ] Two lines\n  more text\n");
    put("Md.md", "- [ ] Markdown dated [day](Daily/2026-10-09.md)\n- [ ] send [[Robot]]\n");
    const { d, close } = deps();
    const h = hashOf("Daily/2026-10-08.md");
    for (const line of [1, 2, 3]) {
      const r = moveTask(d, { path: "Daily/2026-10-08.md", line, hash: h, to: "2026-10-12" });
      expect(read("Daily/2026-10-12.md")).toContain(
        line === 3 ? "- [ ] Two lines\n  more text" : "- [ ] Child",
      );
      d.writer.undoChange(r.change as number, "you");
    }
    const mh = hashOf("Md.md");
    expect(err(() => moveTask(d, { path: "Md.md", line: 1, hash: mh, to: "2026-10-12" }))).toMatch(
      /by hand/,
    );
    // An undated task keeps its topic link and gains the day's.
    moveTask(d, { path: "Md.md", line: 2, hash: mh, to: "2026-10-12" });
    expect(read("Md.md")).toMatch(/- \[ \] send \[\[Robot\]\] \[\[Daily\/2026-10-12\]\]\n$/);
    close();
  });

  test("a task straight above a rule, a heading, a fence or a quote is one line, and moves (12 October 2026)", () => {
    for (const after of ["***", "_ _ _", "# Heading", "```", "> quoted"]) {
      const text = `- [ ] RTF docs\n${after}\n`;
      put("Daily/2026-10-11.md", text);
      const { d, close } = deps();
      moveTask(d, {
        path: "Daily/2026-10-11.md",
        line: 1,
        hash: hashOf("Daily/2026-10-11.md"),
        to: "2026-10-12",
      });
      expect(read("Daily/2026-10-11.md"), after).toBe(`${after}\n`);
      expect(read("Daily/2026-10-12.md"), after).toContain("- [ ] RTF docs");
      close();
    }
  });

  test("restricted: a hidden note never changes which note a name means, nor a move's answer", () => {
    put("Topic.md", "---\naliases: [Secret]\n---\n# Topic\n");
    const { d, close } = deps(true);
    expect(addTask(d, { words: "x", from: "Secret" }).text).toMatch(/\(\[\[Topic\]\]\)/);
    put("Secret.md", "#health hidden\n");
    d.index.sync();
    expect(addTask(d, { words: "y", from: "Secret" }).text).toMatch(/\(\[\[Topic\]\]\)/);
    // A block id: refused for the terminal whether or not a hidden note links to it.
    const h = hashOf("Daily/2026-10-06.md");
    const before = err(() =>
      moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: h, to: "2026-10-09" }),
    );
    put("Hidden.md", "#health [[Daily/2026-10-06#^late1]]\n");
    d.index.sync();
    const after = err(() =>
      moveTask(d, { path: "Daily/2026-10-06.md", line: 1, hash: h, to: "2026-10-09" }),
    );
    expect(after).toBe(before);
    close();
  });

  test("restricted: relinking a task's day answers alike for a hidden and a missing day note", () => {
    put("Errands.md", "- [ ] call the bank\n- [ ] post the letter\n");
    put("Daily/2026-10-25.md", "#health hidden\n");
    const { d, close } = deps(true);
    d.index.sync();
    const one = err(() =>
      moveTask(d, { path: "Errands.md", line: 1, hash: hashOf("Errands.md"), to: "2026-10-25" }),
    );
    const two = err(() =>
      moveTask(d, { path: "Errands.md", line: 2, hash: hashOf("Errands.md"), to: "2026-10-26" }),
    );
    expect(one).toBe("no error");
    expect(two).toBe(one);
    expect(read("Errands.md")).toMatch(/call the bank \[\[Daily\/2026-10-25\]\]/);
    expect(read("Daily/2026-10-25.md")).toBe("#health hidden\n");
    close();
  });

  test("a task kept in a private note gets a real day: the day's note is made, empty", () => {
    const { d, close } = deps();
    addTask(d, { words: "see the doctor", on: "2026-10-21", from: "Private/Plan.md" });
    expect(read("Daily/2026-10-21.md")).not.toMatch(/doctor/);
    d.index.sync();
    const ctx = ctxOf();
    return as(ctx, todayCommand, { date: "2026-10-21" }).then(
      (o: { today: { text: string }[] }) => {
        ctx.close();
        close();
        expect(o.today.map((t) => t.text).join()).toMatch(/see the doctor/);
      },
    );
  });

  test("the terminal's today: a hidden note sharing a day's name cannot date a public task", async () => {
    put("Elsewhere/2026-10-12.md", "#health\n");
    put("Daily/2026-10-12.md", "");
    put("Pub.md", "- [ ] Public task [[2026-10-12]]\n");
    const ctx = ctxOf({ granted: false });
    const ran = await runForClient(
      todayCommand,
      ctx,
      todayCommand.input.parse({ date: "2026-10-12" }),
    );
    ctx.close();
    expect(JSON.stringify(ran.output)).not.toMatch(/SECRET|health/);
  });
});

describe("second review", () => {
  const deps = (restricted = false) => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    const writer = new VaultWriter(vault, join(dir, "cache"));
    return {
      d: { vault, index, writer, restricted, now: NOW },
      close: () => {
        index.close();
        writer.close();
      },
    };
  };
  const err = (f: () => unknown) => {
    try {
      f();
      return "no error";
    } catch (e) {
      return (e as Error).message;
    }
  };

  test("the terminal: a missing day's note is refused like a private one", () => {
    const { d, close } = deps(true);
    const missing = err(() => addTask(d, { words: "x", from: "Daily/2030-01-01.md" }));
    const hidden = err(() => addTask(d, { words: "x", from: "Private/Plan.md" }));
    expect(missing).toBe(hidden);
    close();
  });

  test("lazy and spaced continuation lines travel with their task", () => {
    put(
      "Daily/2026-10-08.md",
      "- [ ] Lazy\ncontinued here\n- [ ] Spaced\n\n  child para\n- [ ] Alone\n",
    );
    const { d, close } = deps();
    const h = sha256(Buffer.from(read("Daily/2026-10-08.md")));
    for (const line of [1, 3]) {
      const r = moveTask(d, { path: "Daily/2026-10-08.md", line, hash: h, to: "2026-10-12" });
      expect(read("Daily/2026-10-12.md")).toContain(
        line === 1 ? "- [ ] Lazy\ncontinued here" : "- [ ] Spaced\n\n  child para",
      );
      d.writer.undoChange(r.change as number, "you");
    }
    close();
  });

  test("impossible days in other forms; clocks changing; flags in their roles", () => {
    const { d, close } = deps();
    expect(err(() => addTask(d, { words: "call 二月三十日" }))).toMatch(/does not exist/);
    expect(err(() => addTask(d, { words: "call 31/02/2026" }))).toMatch(/does not exist/);
    expect(err(() => addTask(d, { words: "call", on: "10am", at: "2pm" }))).toMatch(
      /--on takes a day/,
    );
    // 23:30 on the Saturday the clocks go forward: 00:15 is the next calendar day.
    const late = { ...d, now: Date.UTC(2027, 2, 27, 23, 30) };
    expect(addTask(late, { words: "call", at: "00:15" }).day).toBe("2027-03-28");
    close();
  });
});

describe("a time anywhere in a task's words (9 October 2026)", () => {
  test("read as on the task's own day; another day, a choice or none gives no time", async () => {
    const { timeInWords } = await import("./tasks.ts");
    const z = "Europe/Dublin";
    expect(timeInWords("Tok Episode 4 review at 2:48 pm", "2026-10-09", z)).toBe("14:48");
    expect(timeInWords("下午三点给供应商打电话", "2026-10-09", z)).toBe("15:00");
    expect(timeInWords("call at 9am", "2026-10-09", z)).toBe("09:00");
    expect(timeInWords("call Bob tomorrow at 3pm", "2026-10-09", z)).toBeUndefined();
    expect(timeInWords("meet at 9am or 10am", "2026-10-09", z)).toBeUndefined();
    expect(timeInWords("review Episode 4", "2026-10-09", z)).toBeUndefined();
    // Words counted from now name no clock time (3 December 2026: "00:00 late" and a bell on a
    // line with no time).
    for (const words of [
      "[[Hosting]]: Plan-S: keep to Day 0 or end now (M1 already closed)",
      "call the bank now",
      "do it right now",
      "check the oven in 2 hours",
      "ring back in 30 minutes",
      "call him 2 hours from now",
      "an hour from now",
      "30 mins from now",
      "after 2 hours",
      "in a couple of hours",
      "in a few minutes",
      "within the hour",
      "an hour later",
      "两小时后给他回电话",
      "十分钟后出门",
    ])
      expect(timeInWords(words, "2026-10-09", z), words).toBeUndefined();
    // A clock time still counts, "at 12" too (read from noon it could be noon or midnight).
    expect(timeInWords("tonight at 8pm", "2026-10-09", z)).toBe("20:00");
    expect(timeInWords("lunch at 12", "2026-10-09", z)).toBe("12:00");
    expect(timeInWords("at noon", "2026-10-09", z)).toBe("12:00");
    expect(timeInWords("晚上八点", "2026-10-09", z)).toBe("20:00");
    // No time, so no reminder is sent for them (the bell came from the same time).
    const { remindersOfText } = await import("./reminders.ts");
    const asked = remindersOfText(
      "Daily/2026-10-09.md",
      "- [ ] [[Hosting]]: Plan-S: keep to Day 0 or end now (M1 already closed)\n- [ ] check the oven in 2 hours\n- [ ] call at 9am\n",
      z,
      () => undefined,
    );
    expect(asked.map((r) => r.task.time)).toEqual(["09:00"]);
    const t = readTasks(
      "Daily/2026-10-09.md",
      "- [ ] Tok Episode 4 review at 2:48 pm\n- [ ] 09:00 Call at 3pm\n",
      () => undefined,
    );
    // A time at the start still wins.
    expect(t.map((x) => x.time)).toEqual(["14:48", "09:00"]);
  });
});

describe("wordsOf", () => {
  test("a task's words as shown leave out its ! mark and its leading time, shown apart", async () => {
    const { wordsOf } = await import("./tasks.ts");
    expect(wordsOf("!14:30 Call the bank")).toBe("Call the bank");
    expect(wordsOf("09:30 standup")).toBe("standup");
    expect(wordsOf("! 9:05 Pay")).toBe("Pay");
    expect(wordsOf("Call at 2:48 pm")).toBe("Call at 2:48 pm");
  });
});

describe("overdue goes by now, not by the page's day", () => {
  const t = (day: string, time?: string, text = "x") =>
    ({
      path: "a.md",
      line: 1,
      source: "",
      text,
      done: false,
      day,
      ...(time ? { time } : {}),
    }) as never;
  test("viewing tomorrow never makes today's tasks overdue; viewing a past day shows what is overdue now", async () => {
    const { dayLists, isLate } = await import("./tasks.ts");
    const now = { day: "2026-10-09", time: "10:00" };
    const tasks = [
      t("2026-10-08"),
      t("2026-10-09"),
      t("2026-10-09", "09:30"),
      t("2026-10-09", "11:00"),
    ];
    // Tomorrow's page: yesterday's task and today's 09:30, late by now; not today's untimed or 11:00.
    const ahead = dayLists(tasks, "2026-10-10", now).overdue as { day: string; time?: string }[];
    expect(ahead.map((x) => `${x.day} ${x.time ?? ""}`.trim())).toEqual([
      "2026-10-08",
      "2026-10-09 09:30",
    ]);
    // A past day's page: today's 09:30 is late by now, and listed with yesterday's.
    const past = dayLists(tasks, "2026-10-07", now).overdue as { day: string; time?: string }[];
    expect(past.map((x) => `${x.day} ${x.time ?? ""}`.trim())).toEqual([
      "2026-10-08",
      "2026-10-09 09:30",
    ]);
    // An untimed task is late only once its day is over; a timed one once its time has passed.
    expect(isLate(t("2026-10-09"), now)).toBe(false);
    expect(isLate(t("2026-10-09", "09:30"), now)).toBe(true);
    expect(isLate(t("2026-10-09", "11:00"), now)).toBe(false);
    expect(isLate(t("2026-10-08"), now)).toBe(true);
  });
});

describe("moving several tasks as one change", () => {
  const deps = (restricted = false) => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    const writer = new VaultWriter(vault, join(dir, "cache"));
    return {
      d: { vault, index, writer, restricted, now: NOW },
      close: () => {
        index.close();
        writer.close();
      },
    };
  };
  const hashOf = (p: string) => sha256(Buffer.from(read(p)));
  const err = (f: () => unknown) => {
    try {
      f();
      return "no error";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const snapshot = () =>
    Object.fromEntries(
      ["Daily/2026-10-08.md", "Daily/2026-10-06.md", "Robot.md", "Daily/2026-10-09.md"].map((p) => [
        p,
        read(p),
      ]),
    );

  test("a task moved on by a link to a later day: to another later day, back to its own, and earlier", () => {
    const put = (p: string, text: string) => writeFileSync(join(root, p), text);
    put(
      "Daily/2026-10-07.md",
      "# Wednesday\n\n- [ ] 15:00 call the vet [[Daily/2026-10-08]] ^vet\n",
    );
    put("Plans.md", "# Plans\n\n- [ ] mum (@2026-10-08 09:00) ^mum\n- [ ] dad ^dad\n");
    const vet = () => ({
      path: "Daily/2026-10-07.md",
      line: 3,
      hash: hashOf("Daily/2026-10-07.md"),
    });
    {
      // Later still: the link changes in place.
      const { d, close } = deps();
      expect(moveTasks(d, { tasks: [vet()], to: "2026-10-09" })).toMatchObject({
        moved: 1,
        left: [],
      });
      expect(read("Daily/2026-10-07.md")).toContain(
        "- [ ] 15:00 call the vet [[Daily/2026-10-09]] ^vet",
      );
      // Back to its own day: the link goes, the line stays.
      moveTasks(d, { tasks: [vet()], to: "2026-10-07" });
      expect(read("Daily/2026-10-07.md")).toContain("- [ ] 15:00 call the vet ^vet\n");
      // An undated task's reminder moves to that day at its time; the task stays undated.
      moveTasks(d, {
        tasks: [{ path: "Plans.md", line: 3, hash: hashOf("Plans.md") }],
        to: "2026-10-09",
      });
      expect(read("Plans.md")).toContain("- [ ] mum (@2026-10-09 09:00) ^mum");
      // An undated task with none gets its day before a block anchor.
      moveTasks(d, {
        tasks: [{ path: "Plans.md", line: 4, hash: hashOf("Plans.md") }],
        to: "2026-10-09",
      });
      expect(read("Plans.md")).toContain("- [ ] dad [[Daily/2026-10-09]] ^dad");
      close();
    }
    {
      // Earlier than its note: carried there as any daily task, without the forward link.
      put("Daily/2026-10-07.md", "# Wednesday\n\n- [ ] 15:00 call the vet [[Daily/2026-10-08]]\n");
      const { d, close } = deps();
      expect(moveTasks(d, { tasks: [vet()], to: "2026-10-06" })).toMatchObject({ moved: 1 });
      expect(read("Daily/2026-10-06.md")).toContain("- [ ] 15:00 call the vet\n");
      expect(read("Daily/2026-10-07.md")).not.toContain("call the vet");
      close();
    }
  });

  test("a task carried to an earlier day with a link to a later one is refused, never left due elsewhere", () => {
    writeFileSync(
      join(root, "Daily/2026-10-08.md"),
      "# Thursday\n\n- [ ] 15:00 vet, following up [[Daily/2026-10-07]]\n",
    );
    const { d, close } = deps();
    const r = moveTasks(d, {
      tasks: [{ path: "Daily/2026-10-08.md", line: 3, hash: hashOf("Daily/2026-10-08.md") }],
      to: "2026-10-06",
    });
    expect(r.moved).toBe(0);
    expect(r.left[0]?.reason).toMatch(/links to a later day/);
    close();
  });

  test("tasks from several notes go to an existing day and to a new one, in one change, undone in one", () => {
    const { d, close } = deps();
    const before = snapshot();
    const tasks = [
      { path: "Daily/2026-10-08.md", line: 3, hash: hashOf("Daily/2026-10-08.md") },
      { path: "Daily/2026-10-08.md", line: 4, hash: hashOf("Daily/2026-10-08.md") },
      { path: "Robot.md", line: 4, hash: hashOf("Robot.md") },
      { path: "Robot.md", line: 3, hash: hashOf("Robot.md") },
    ];
    const r = moveTasks(d, { tasks, to: "2026-10-09" });
    expect(r).toMatchObject({ moved: 4, left: [], to: "2026-10-09" });
    // Lines come in the order given, in one write of the day's note.
    expect(read("Daily/2026-10-09.md")).toBe("- [ ] Order the sensor\n- [ ] 09:30 Call Bob\n");
    expect(read("Daily/2026-10-08.md")).toBe("# Thursday\n\n- [x] Book the train\n");
    // A task in another note has its day written there, as a link, and is not carried off.
    expect(read("Robot.md")).toBe(
      "# Robot\n\n- [ ] Send the draft [[Daily/2026-10-09]]\n- [ ] No day [[Daily/2026-10-09]]\n",
    );
    d.writer.undoChange(r.change as number, "you");
    expect(snapshot()).toEqual(before);
    // Into a day that does not exist yet: made once, with an id.
    const n = moveTasks(d, {
      tasks: [
        { path: "Daily/2026-10-08.md", line: 3, hash: hashOf("Daily/2026-10-08.md") },
        { path: "Daily/2026-10-06.md", line: 1, hash: hashOf("Daily/2026-10-06.md") },
      ],
      to: "2026-10-21",
    });
    expect(read("Daily/2026-10-21.md")).toMatch(
      /^---\nid: \S+\n---\n\n- \[ \] Order the sensor\n- \[ \] Late thing \^late1\n$/,
    );
    d.writer.undoChange(n.change as number, "you");
    expect(snapshot()).toEqual(before);
    expect(() => read("Daily/2026-10-21.md")).toThrow();
    close();
  });

  test("a task that cannot move stays and says why; the rest move together", () => {
    put(
      "Daily/2026-10-08.md",
      "- [ ] One\n- [ ] Two lines\n  more text\n- [ ] Three ^blk\n- [ ] Four\n",
    );
    // Linked from properties, which a move does not rewrite.
    put("Ref.md", '---\nsee: "[[Daily/2026-10-08#^blk]]"\n---\n');
    const { d, close } = deps();
    const h = hashOf("Daily/2026-10-08.md");
    const r = moveTasks(d, {
      tasks: [
        { path: "Daily/2026-10-08.md", line: 1, hash: h },
        { path: "Daily/2026-10-08.md", line: 2, hash: h },
        { path: "Daily/2026-10-08.md", line: 4, hash: h },
        { path: "Daily/2026-10-08.md", line: 5, hash: h },
      ],
      to: "2026-10-12",
    });
    d.index.sync();
    expect(r.moved).toBe(3);
    expect(r.left.map((l) => [l.path, l.line])).toEqual([["Daily/2026-10-08.md", 4]]);
    expect(r.left[0]?.reason).toMatch(/link to this task/);
    expect(read("Daily/2026-10-08.md")).toBe("- [ ] Three ^blk\n");
    expect(read("Daily/2026-10-12.md")).toContain(
      "- [ ] One\n- [ ] Two lines\n  more text\n- [ ] Four\n",
    );
    // None can move: nothing is written.
    const none = moveTasks(d, {
      tasks: [{ path: "Daily/2026-10-08.md", line: 1, hash: hashOf("Daily/2026-10-08.md") }],
      to: "2026-10-13",
    });
    expect(none).toMatchObject({ moved: 0 });
    expect(none.change).toBeUndefined();
    expect(() => read("Daily/2026-10-13.md")).toThrow();
    close();
  });

  test("a note that changed underneath refuses the whole change", () => {
    const { d, close } = deps();
    const tasks = [
      { path: "Daily/2026-10-08.md", line: 3, hash: hashOf("Daily/2026-10-08.md") },
      { path: "Robot.md", line: 4, hash: hashOf("Robot.md") },
    ];
    put("Robot.md", `- [ ] Inserted above\n${read("Robot.md")}`);
    const before = snapshot();
    expect(err(() => moveTasks(d, { tasks, to: "2026-10-12" }))).toMatch(/changed since/);
    expect(snapshot()).toEqual(before);
    expect(() => read("Daily/2026-10-12.md")).toThrow();
    close();
  });

  test("restricted: a hidden note's task is left; a private day's note is not written to", () => {
    put("Daily/2026-10-14.md", "---\ntags: [health]\n---\n\n- [ ] SECRET-TAG\n");
    const { d, close } = deps(true);
    const tasks = [{ path: "Daily/2026-10-08.md", line: 3, hash: hashOf("Daily/2026-10-08.md") }];
    expect(err(() => moveTasks(d, { tasks, to: "2026-10-14" }))).toMatch(
      /cannot be changed from here/,
    );
    expect(read("Daily/2026-10-08.md")).toMatch(/Order the sensor/);
    const hidden = moveTasks(d, {
      tasks: [{ path: "Sleep.md", line: 1, hash: hashOf("Sleep.md") }],
      to: "2026-10-12",
    });
    expect(hidden.moved).toBe(0);
    expect(hidden.left[0]?.reason).toMatch(/cannot be changed from here/);
    close();
  });

  test("moving one task is the same as moving it alone", () => {
    const { d, close } = deps();
    const r = moveTask(d, {
      path: "Daily/2026-10-08.md",
      line: 3,
      hash: hashOf("Daily/2026-10-08.md"),
      to: "2026-10-08",
    });
    // Already in that day's note: nothing to do.
    expect(r.change).toBeUndefined();
    close();
  });
});

describe("a time with am or pm at the start of a task (the cloud's random testing, 22 October 2026)", () => {
  test("is read with its am or pm, never as the morning", () => {
    expect(timeOf("3:30 pm call the vet")).toBeUndefined();
    expect(wordsOf("3:30 pm call the vet")).toBe("3:30 pm call the vet");
    expect(timeInWords("3:30 pm call the vet", "2026-10-08", "Europe/Dublin")).toBe("15:30");
    expect(timeOf("15:30 call the vet")).toBe("15:30");
  });
});
