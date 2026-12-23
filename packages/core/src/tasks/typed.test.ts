// The offer's follow-up, part C (docs/task-reminder-offer-plan.md): kept offers of typed lines, and
// when a line was written, from the vault's history.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Context } from "../commands/context.ts";
import { allows } from "../commands/registry.ts";
import { taskOffer, taskOffers, taskTyped } from "../commands/task-commands.ts";
import { Records } from "../write/records.ts";
import { linesWrittenAt } from "./written.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-typed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 19, 9, 0);
const LINE = "- [ ] SECRET-WORDS call the vet tomorrow 3pm";

describe("kept offers", () => {
  test("found by exact text and copy; a changed line, or another copy, finds nothing", () => {
    const r = new Records(dir);
    r.keepOfferLine(
      "Private/Vet.md",
      { line: LINE, copy: 0, typedAt: NOW, state: "offered", day: "2026-10-20" },
      NOW,
      "2026-10-19",
    );
    const found = r.offerLines(
      "Private/Vet.md",
      [
        { line: LINE, copy: 0 },
        { line: LINE, copy: 1 },
        { line: `${LINE}!`, copy: 0 },
      ],
      NOW,
    );
    expect([...found.values()]).toEqual([{ typedAt: NOW, state: "offered", day: "2026-10-20" }]);
    expect(r.offerLines("Other.md", [{ line: LINE, copy: 0 }], NOW).size).toBe(0);
    r.close();
    // No words of the note, nor its path, are in the records.
    const bytes = readFileSync(join(dir, "records.db"));
    expect(bytes.includes(Buffer.from("SECRET-WORDS"))).toBe(false);
    expect(bytes.includes(Buffer.from("Private/Vet.md"))).toBe(false);
  });

  test("offered ones go after three days; left and answered stay until their day has passed", () => {
    const r = new Records(dir);
    const keep = (line: string, state: "offered" | "left" | "answered", day: string, at = NOW) =>
      r.keepOfferLine("A.md", { line, copy: 0, typedAt: at, state, day }, at, "2026-10-19");
    keep("offered", "offered", "2026-12-15");
    keep("left", "left", "2026-12-15");
    keep("answered", "answered", "2026-12-15");
    keep("left passed", "left", "2026-10-18");
    // Four days later, anything kept tidies the rest.
    r.keepOfferLine(
      "A.md",
      { line: "new", copy: 0, typedAt: NOW + 4 * DAY, state: "offered", day: "2026-10-24" },
      NOW + 4 * DAY,
      "2026-10-23",
    );
    const lines = ["offered", "left", "answered", "left passed", "new"].map((line) => ({
      line,
      copy: 0,
    }));
    expect(
      [...r.offerLines("A.md", lines, NOW + 4 * DAY).keys()].map((k) => k.split("\0")[1]),
    ).toEqual(["left", "answered", "new"]);
    r.close();
  });

  test("at most 2,000, offered ones going first, oldest first", () => {
    const r = new Records(dir);
    r.keepOfferLine(
      "A.md",
      { line: "left", copy: 0, typedAt: NOW, state: "left", day: "2026-12-15" },
      NOW,
      "2026-10-19",
    );
    for (let i = 0; i < 2000; i++)
      r.keepOfferLine(
        "A.md",
        { line: `l${i}`, copy: 0, typedAt: NOW + i, state: "offered", day: "2026-10-20" },
        NOW + i,
        "2026-10-19",
      );
    const got = r.offerLines(
      "A.md",
      [
        { line: "left", copy: 0 },
        { line: "l0", copy: 0 },
        { line: "l1999", copy: 0 },
      ],
      NOW + 2000,
    );
    expect([...got.keys()].map((k) => k.split("\0")[1])).toEqual(["left", "l1999"]);
    r.close();
  });

  test("a note moved by Pompom takes its kept offers with it", () => {
    const r = new Records(dir);
    r.keepOfferLine(
      "A.md",
      { line: LINE, copy: 0, typedAt: NOW, state: "offered", day: "2026-10-20" },
      NOW,
      "2026-10-19",
    );
    r.moveOfferLines("A.md", "Folder/B.md");
    expect(r.offerLines("A.md", [{ line: LINE, copy: 0 }], NOW).size).toBe(0);
    expect(r.offerLines("Folder/B.md", [{ line: LINE, copy: 0 }], NOW).size).toBe(1);
    r.close();
  });

  test("the commands are the browser's alone", () => {
    for (const c of [taskTyped, taskOffers]) {
      expect(allows(c as never, "browser")).toBe(true);
      expect(allows(c as never, "cli")).toBe(false);
      expect(allows(c as never, "guest")).toBe(false);
    }
  });

  test("task typed keeps, finds and marks through the editor's command", async () => {
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: NOW,
    });
    const run = (input: unknown) => taskTyped.run(ctx, taskTyped.input.parse(input) as never);
    await run({
      op: "keep",
      path: "A.md",
      lines: [{ line: LINE, copy: 0, typedAt: NOW, day: "2026-10-20" }],
    });
    expect(
      (await run({ op: "find", path: "A.md", lines: [{ line: LINE, copy: 0 }] })).lines,
    ).toEqual([{ line: LINE, copy: 0, typedAt: NOW, state: "offered" }]);
    await run({
      op: "answer",
      path: "A.md",
      lines: [{ line: LINE, copy: 0, typedAt: NOW, day: "2026-10-20" }],
    });
    expect(
      (await run({ op: "find", path: "A.md", lines: [{ line: LINE, copy: 0 }] })).lines[0]?.state,
    ).toBe("answered");
  });
});

describe("when a line was written", () => {
  // Checkpoints, newest first.
  const history = (versions: Array<[number, string | null]>) => ({
    log: async () => versions.map(([at], i) => ({ commit: String(i), at })),
    show: async (commit: string) => {
      const text = versions[Number(commit)]?.[1];
      return text === null || text === undefined ? null : Buffer.from(text);
    },
  });
  test("the oldest checkpoint from which the line stood without a break", async () => {
    const got = await linesWrittenAt(
      history([
        [300, "- [ ] a\n- [ ] b\n- [ ] c\n"],
        [200, "- [ ] a\n- [ ] b\n"],
        [100, "- [ ] a\n"],
        [50, "- [ ] b\n"],
      ]),
      "A.md",
      ["- [ ] a", "- [ ] b", "- [ ] c", "- [ ] d"],
    );
    expect(Object.fromEntries(got)).toEqual({ "- [ ] a": 100, "- [ ] b": 200, "- [ ] c": 300 });
    // Already there in the oldest checkpoint looked at (moved in, renamed, or older than the look
    // back): no moment, so no year is guessed.
    const first = await linesWrittenAt(
      history([
        [300, "- [ ] a\n- [ ] b\n"],
        [100, "- [ ] a\n"],
      ]),
      "A.md",
      ["- [ ] a", "- [ ] b"],
    );
    expect(Object.fromEntries(first)).toEqual({ "- [ ] b": 300 });
  });
  test("a checkpoint without the note ends the look back: the name was another's (Codex)", async () => {
    const got = await linesWrittenAt(
      history([
        [300, "- [ ] a\n"],
        [200, "- [ ] a\n"],
        [100, null],
        [50, "- [ ] a\n"],
      ]),
      "A.md",
      ["- [ ] a"],
    );
    expect(got.size).toBe(0);
  });
  test("a late keep never undoes a decision on the same typing; a newer typing starts afresh (Codex)", () => {
    const r = new Records(dir);
    const keep = (state: "offered" | "left", typedAt: number) =>
      r.keepOfferLine(
        "A.md",
        { line: LINE, copy: 0, typedAt, state, day: "2026-10-20" },
        NOW,
        "2026-10-19",
      );
    keep("left", NOW);
    keep("offered", NOW);
    expect([...r.offerLines("A.md", [{ line: LINE, copy: 0 }], NOW).values()][0]?.state).toBe(
      "left",
    );
    keep("offered", NOW + 1000);
    expect([...r.offerLines("A.md", [{ line: LINE, copy: 0 }], NOW).values()][0]?.state).toBe(
      "offered",
    );
    // Past three days, an offered record is not found even before a tidy.
    expect(r.offerLines("A.md", [{ line: LINE, copy: 0 }], NOW + 4 * DAY).size).toBe(0);
    r.close();
  });
  test("a line not in the latest checkpoint has no moment", async () => {
    const got = await linesWrittenAt(history([[300, "- [ ] a\n"]]), "A.md", ["- [ ] new"]);
    expect(got.size).toBe(0);
  });
  test("a note with Windows line endings", async () => {
    const got = await linesWrittenAt(
      history([
        [300, "- [ ] a\r\n"],
        [100, ""],
      ]),
      "A.md",
      ["- [ ] a"],
    );
    expect(got.get("- [ ] a")).toBe(300);
  });
});

describe("task offers", () => {
  test("many lines at once; a yearless date on a line not typed waits for its history", async () => {
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: NOW,
    });
    const out = await taskOffers.run(
      ctx,
      taskOffers.input.parse({
        path: "A.md",
        lines: [
          { line: "- [ ] pay the rent 24 Oct 2026", typed: false },
          { line: "- [ ] pay the rent 24 Oct", typed: false },
          { line: "- [ ] pay the rent 24 Oct", typed: false, writtenAt: NOW },
          { line: "- [ ] call the vet tomorrow 3pm", typed: false },
          { line: "- [ ] call the vet tomorrow 3pm", typedAt: NOW },
        ],
      }) as never,
    );
    expect(out.offers.map((o) => o.day ?? null)).toEqual([
      "2026-10-24",
      null,
      "2026-10-24",
      null,
      "2026-10-20",
    ]);
  });
});

describe("a repeat offered (docs/recurring-tasks-plan.md, sections 1 and 7)", () => {
  test("both offer commands write a fresh series id and send the first three dates", async () => {
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: NOW,
    });
    const line = "- [ ] 09:00 weekly review every Monday";
    const one = await taskOffer.run(ctx, taskOffer.input.parse({ line, typedAt: NOW }) as never);
    const many = await taskOffers.run(
      ctx,
      taskOffers.input.parse({ path: "A.md", lines: [{ line, typedAt: NOW }] }) as never,
    );
    for (const o of [one, many.offers[0]]) {
      expect(o?.says).toBe("Repeat every Monday, 09:00 · from Mon 26 Oct");
      expect(o?.line).toMatch(
        /^- \[ \] 09:00 weekly review \[\[Daily\/2026-10-26\]\] 🔁 every Monday · [0-9a-z]{6} · 2026-10-26$/,
      );
      expect(o?.dates).toEqual(["2026-10-26", "2026-11-02", "2026-11-09"]);
      expect(o).not.toHaveProperty("repeat");
    }
    // Each offer its own series: two lines never share one by being offered.
    expect(one.line).not.toBe(many.offers[0]?.line);
  });
});

describe("asked by hand with nothing to offer", () => {
  test("says why", async () => {
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: NOW,
    });
    const why = async (line: string, noteDay?: string) =>
      (
        await taskOffers.run(
          ctx,
          taskOffers.input.parse({
            ...(noteDay ? { noteDay } : {}),
            lines: [{ line, typed: false, asked: true }],
          }) as never,
        )
      ).offers[0]?.why;
    expect(await why("- [ ] nothing here")).toBe("No day or time in its words");
    expect(await why("- [ ] the vet Friday or Saturday")).toBe(
      "Its words could mean more than one day",
    );
    expect(await why("- [ ] the vet yesterday")).toBe("That time has passed");
    // NOW is 10:00 in London on 19 October.
    expect(await why("- [ ] call the vet at 3pm", "2026-10-19")).toBe(
      "It already reminds today at 15:00",
    );
    // A reminder asked for before the event, worked out but already past (part D2): the user's line in
    // today's note, a moment earlier today, and a length before tomorrow.
    expect(await why("- [ ] Video meeting at 11:59pm remind me one day before", "2026-10-19")).toBe(
      "Already past",
    );
    expect(await why("- [ ] call the vet at 3pm remind me at 9am", "2026-10-19")).toBe(
      "Already past",
    );
    expect(await why("- [ ] meeting tomorrow at 9am remind me 2 days before")).toBe("Already past");
    expect(await why("- [ ] 晚上十一点开会 提前一天提醒我", "2026-10-19")).toBe("Already past");
    expect(await why("- [ ] vet tomorrow 3pm, remind me today 9am")).toBe("Already past");
    // Refused for another reason, or its event past too: not "Already past".
    expect(await why("- [ ] call the vet at 3pm remind me at 9am", "2026-10-18")).not.toBe(
      "Already past",
    );
    expect(await why("- [ ] vet Friday or Saturday at 3pm remind me one day before")).not.toBe(
      "Already past",
    );
    expect(
      await why("- [ ] call the vet at 3pm remind me at 9am (@2026-10-19 08:00)", "2026-10-19"),
    ).not.toBe("Already past");
    // A reminder after the event is no reminder at all, not one already past.
    expect(await why("- [ ] call the vet at 3pm remind me at 4pm", "2026-10-19")).not.toBe(
      "Already past",
    );
  });
});

describe("the reason at the line's end, and a date offered once (docs/reminders-review-plan.md, A5)", () => {
  test("both offer commands say why for repeat or day words they cannot take, nothing for other lines", async () => {
    const root = join(dir, "vault");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\n");
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: NOW,
    });
    const both = async (line: string, extra: Record<string, unknown> = {}) => {
      const one = await taskOffer.run(
        ctx,
        taskOffer.input.parse({ line, typedAt: NOW, ...extra }) as never,
      );
      const many = await taskOffers.run(
        ctx,
        taskOffers.input.parse({ lines: [{ line, typedAt: NOW, ...extra }] }) as never,
      );
      expect(many.offers[0]).toEqual(one);
      return one;
    };
    expect(await both("- [ ] review every hour")).toEqual({
      found: false,
      why: "Hourly repeats are not supported yet.",
    });
    expect(await both("- [ ] the vet Friday or Saturday")).toEqual({
      found: false,
      why: "Its words could mean more than one day",
    });
    // A line not typed here (an old or imported note) stays quiet.
    const untyped = await taskOffers.run(
      ctx,
      taskOffers.input.parse({
        lines: [{ line: "- [ ] review every hour", typed: false }],
      }) as never,
    );
    expect(untyped.offers[0]).toEqual({ found: false });
    // Words that name no day say nothing; nor does a line that has its day already.
    expect(await both("- [ ] buy milk")).toEqual({ found: false });
    expect(await both("- [ ] review biweekly", { hasDayLink: true })).toEqual({ found: false });
    // Once its repeat words read (B1), a dated line says only why its own day cannot repeat.
    expect(await both("- [ ] standup every Monday [[Daily/2026-10-21]]")).toEqual({
      found: false,
      why: "The first date does not fit the repeat.",
    });
    // Beside a date it can read: the date offered once, the repeat words kept, the reason with it.
    const once = await both("- [ ] Home insurance Dec 13 biweekly");
    expect(once).toMatchObject({
      found: true,
      day: "2026-12-13",
      says: "Due Sun 13 Dec",
      line: "- [ ] Home insurance biweekly [[Daily/2026-12-13]]",
      once: "This repeat could mean two different schedules.",
    });
    expect(once).not.toHaveProperty("dates");
  });
});
