// Random testing of a task's day offered from its words (docs/task-reminder-offer-plan.md, parts A,
// B and C): generated task lines, English, Chinese and mixed, read at generated moments in three
// time zones, each checked against a rule that must always hold. The run in `pnpm test:unit` uses a
// fixed seed; `RANDOM_RUNS=<n>` runs longer with a new seed, printed, and `RANDOM_SEED=<seed>
// RANDOM_PATH=<path>` replays a failure as fast-check reported it.
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { mayHoldDate } from "../apps/web/src/live/offer.ts";
import { timeSpanInLine } from "../apps/web/src/live/taskTime.ts";
import { dueAt, wall } from "../packages/core/src/tasks/clock.ts";
import { type OfferInput, offerFor } from "../packages/core/src/tasks/offer.ts";
import { readTasks } from "../packages/core/src/tasks/tasks.ts";

const RUNS = Number(process.env.RANDOM_RUNS ?? 0);
if (process.env.RANDOM_SEED && !/^-?\d+$/.test(process.env.RANDOM_SEED))
  throw new Error("RANDOM_SEED must be a whole number");
const SEED = process.env.RANDOM_SEED
  ? Number(process.env.RANDOM_SEED)
  : RUNS
    ? (Date.now() ^ (Math.random() * 0x7fffffff)) | 0
    : 20261022;
if (RUNS) console.log(`offer.random: seed ${SEED}, ${RUNS} runs`);
const params = {
  seed: SEED,
  numRuns: RUNS || 2000,
  ...(process.env.RANDOM_PATH ? { path: process.env.RANDOM_PATH } : {}),
};

// ---- The moment ----

const ZONES = ["Europe/London", "Asia/Shanghai", "America/New_York"] as const;
/** London's clock changes, 2025 to 2028: 01:00 UTC on the last Sunday of March and of October. */
const CHANGES = [
  Date.UTC(2025, 2, 30, 1),
  Date.UTC(2025, 9, 26, 1),
  Date.UTC(2026, 2, 29, 1),
  Date.UTC(2026, 9, 25, 1),
  Date.UTC(2027, 2, 28, 1),
  Date.UTC(2027, 9, 31, 1),
  Date.UTC(2028, 2, 26, 1),
  Date.UTC(2028, 9, 29, 1),
];
const HOUR = 3_600_000;
const START = Date.UTC(2025, 0, 1);

/** Now: any hour of any day from 2025 to 2027, or within three hours of a clock change. */
const nowArb = fc.oneof(
  fc
    .record({
      day: fc.integer({ min: 0, max: 3 * 365 }),
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.constantFrom(0, 1, 15, 30, 59),
    })
    .map(({ day, hour, minute }) => START + day * 24 * HOUR + hour * HOUR + minute * 60_000),
  fc
    .record({ at: fc.constantFrom(...CHANGES), minutes: fc.integer({ min: -180, max: 180 }) })
    .map(({ at, minutes }) => at + minutes * 60_000),
);

type Ctx = {
  zone: string;
  now: number;
  /** When the line was written or typed: some hours before now, up to two years. */
  writtenAt: number;
  /** How a line not typed knows when it was written: its history, its daily note, or not at all. */
  known: "history" | "daily" | "none";
};
const ctxArb: fc.Arbitrary<Ctx> = fc
  .record({
    zone: fc.constantFrom(...ZONES),
    now: nowArb,
    ago: fc.oneof(
      fc.integer({ min: 0, max: 48 }),
      fc.integer({ min: 0, max: 24 * 60 }),
      fc.integer({ min: 0, max: 24 * 730 }),
    ),
    known: fc.constantFrom("history", "history", "daily", "none"),
  })
  .map(({ zone, now, ago, known }) => ({ zone, now, writtenAt: now - ago * HOUR, known }));

const dayOf = (t: number, zone: string) => wall(t, zone).slice(0, 10);

// ---- The words ----

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WD_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WD_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WD_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const ZH_NUM = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const zhNumber = (n: number) =>
  n <= 10
    ? ZH_NUM[n]
    : n < 20
      ? `十${ZH_NUM[n - 10]}`
      : `${ZH_NUM[Math.floor(n / 10)]}十${n % 10 ? ZH_NUM[n % 10] : ""}`;
const ord = (d: number) =>
  d % 10 === 1 && d !== 11
    ? "st"
    : d % 10 === 2 && d !== 12
      ? "nd"
      : d % 10 === 3 && d !== 13
        ? "rd"
        : "th";
const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const FORMS = [
  "d Mon",
  "Mon d",
  "dth Month",
  "Month dth",
  "iso",
  "slashes",
  "dmy",
  "zh日",
  "zh号",
  "zh年",
  "zh numerals",
] as const;
type Form = (typeof FORMS)[number];
/** Forms that always carry their year. */
const WITH_YEAR: Form[] = ["iso", "slashes", "dmy", "zh年"];

type FixedSpec = {
  k: "fixed";
  form: Form;
  month: number;
  day: number;
  year: number | undefined;
  weekday: "none" | "agree" | "disagree";
  wdForm: 0 | 1 | 2 | 3;
  wdBefore: boolean;
  wdBrackets: boolean;
  shift: number;
};
type Seg =
  | { k: "word"; text: string }
  | { k: "keep"; text: string }
  | { k: "rel"; text: string }
  | { k: "time"; text: string }
  | FixedSpec
  | { k: "remind"; zh: boolean; moment: Seg[] };

const EN_WORDS = ["call", "the", "vet", "pay", "rent", "Sam", "send", "draft", "buy", "milk"];
// "sun" before a time reads as Sunday ("sun 3pm"): left to the user (the report), so not a plain word here.
// "page 12" before "Jan 26" reads as 12 January: also left to the user.
const MORE_WORDS = ["report", "dentist", "3 apples", "book", "with", "about"];
const ZH_WORDS = ["给兽医打电话", "交房租", "买牛奶", "开会", "写报告", "和小明"];
const MIXED_WORDS = ["发 report", "call 妈妈", "review PR", "买 iPad"];
const KEEP = [
  "[[Daily/2026-10-24]]",
  "[[Bob|tomorrow]]",
  "[[Project plan]]",
  "`npm run 24 Oct`",
  "`tomorrow`",
  "#work",
  "#家",
  "[next week](https://example.com)",
];
const RELATIVE = [
  "tomorrow",
  "Friday",
  "next week",
  "明天",
  "下周五",
  "24号",
  "月底",
  "next year",
  "2 years ago",
  "today",
  "后天",
];
const TIMES = [
  "3pm",
  "at 3pm",
  "3:30 pm",
  "8:00",
  "at 18:00",
  "晚上8:00",
  "下午三点",
  "八点",
  "at 8",
  "8:00 in the evening",
  "tonight",
  "9am",
  "10:15",
];

const wordArb = fc.constantFrom(...EN_WORDS, ...MORE_WORDS, ...ZH_WORDS, ...MIXED_WORDS);
const fixedArb: fc.Arbitrary<FixedSpec> = fc
  .record({
    form: fc.constantFrom(...FORMS),
    month: fc.integer({ min: 1, max: 12 }),
    day: fc.integer({ min: 1, max: 31 }),
    leap: fc.boolean(),
    withYear: fc.boolean(),
    year: fc.integer({ min: 2024, max: 2029 }),
    weekday: fc.constantFrom("none", "none", "agree", "disagree"),
    wdForm: fc.constantFrom(0, 1, 2, 3),
    wdBefore: fc.boolean(),
    wdBrackets: fc.boolean(),
    shift: fc.integer({ min: 1, max: 6 }),
  })
  .map((r): FixedSpec => {
    // 29 February one time in ten or so; otherwise a day the month has in every year.
    const leap = r.leap && r.day > 27;
    const month = leap ? 2 : r.month;
    const day = leap ? 29 : Math.min(r.day, daysIn(2025, r.month));
    const year =
      WITH_YEAR.includes(r.form) || r.withYear
        ? leap
          ? r.year < 2026
            ? 2024
            : 2028
          : r.year
        : undefined;
    return {
      k: "fixed",
      form: r.form,
      month,
      day,
      year,
      weekday: r.weekday as FixedSpec["weekday"],
      wdForm: r.wdForm as FixedSpec["wdForm"],
      wdBefore: r.wdBefore,
      wdBrackets: r.wdBrackets,
      shift: r.shift,
    };
  });
const relArb = fc.constantFrom(...RELATIVE).map((text): Seg => ({ k: "rel", text }));
const timeArb = fc.constantFrom(...TIMES).map((text): Seg => ({ k: "time", text }));
const keepArb = fc.constantFrom(...KEEP).map((text): Seg => ({ k: "keep", text }));
const plainArb = wordArb.map((text): Seg => ({ k: "word", text }));
const momentArb: fc.Arbitrary<Seg[]> = fc.oneof(
  fc.tuple(fixedArb, timeArb).map(([d, t]) => [d, t]),
  fc.tuple(relArb, timeArb).map(([d, t]) => [d, t]),
  fixedArb.map((d) => [d]),
  relArb.map((d) => [d]),
);
const remindArb = fc
  .record({ zh: fc.boolean(), moment: momentArb })
  .map(({ zh, moment }): Seg => ({ k: "remind", zh, moment }));

type LineSpec = {
  bang: boolean;
  lead: string | undefined;
  segs: Seg[];
  seps: number[];
  bracket: string | undefined;
  anchor: boolean;
};
const lineArb = (seg: fc.Arbitrary<Seg>, extras = true): fc.Arbitrary<LineSpec> =>
  fc.record({
    bang: extras ? fc.boolean() : fc.constant(false),
    lead: extras
      ? fc.option(fc.constantFrom("15:00", "9:00", "08:00"), { freq: 6, nil: undefined })
      : fc.constant(undefined),
    segs: fc.array(seg, { minLength: 1, maxLength: 6 }),
    seps: fc.array(fc.nat(9), { minLength: 12, maxLength: 12 }),
    bracket: extras
      ? fc.option(
          fc
            .record({
              day: fc.integer({ min: 0, max: 4 * 365 }),
              h: fc.integer({ min: 0, max: 23 }),
            })
            .map(
              ({ day, h }) =>
                `(@${new Date(START + day * 24 * HOUR).toISOString().slice(0, 10)} ${pad(h)}:00)`,
            ),
          { freq: 5, nil: undefined },
        )
      : fc.constant(undefined),
    anchor: extras ? fc.boolean() : fc.constant(false),
  });

/** Every kind of part: a fixed date most often, since that is what a line not typed is offered. */
const anySeg: fc.Arbitrary<Seg> = fc.oneof(
  { weight: 4, arbitrary: plainArb },
  { weight: 3, arbitrary: fixedArb },
  { weight: 2, arbitrary: relArb },
  { weight: 3, arbitrary: timeArb },
  { weight: 1, arbitrary: keepArb },
  { weight: 1, arbitrary: remindArb },
);
/** At most one fixed date outside a reminder phrase, so the line names one day of its own. */
const oneDayLine = lineArb(anySeg).filter((l) => l.segs.filter((s) => s.k === "fixed").length <= 1);

// ---- Rendering a line, and the oracle's day ----

type Ymd = { y: number; m: number; d: number };
const ymdText = (a: Ymd) => `${a.y}-${pad(a.m)}-${pad(a.d)}`;
const isoWeekday = (a: Ymd) => ((new Date(Date.UTC(a.y, a.m - 1, a.d)).getUTCDay() + 6) % 7) + 1;

/**
 * The day a fixed date names, read as part C2 says, written independently of the reader: with its
 * year, that day; without, its next coming from the day it was written (that day included).
 * Undefined when it cannot be known: no year and no moment, or an all-number date with two readings.
 */
function oracleDay(f: FixedSpec, writtenDay: string | undefined): Ymd | undefined {
  if (f.form === "dmy" && f.day <= 12 && f.day !== f.month) return undefined;
  if (f.year !== undefined) return { y: f.year, m: f.month, d: f.day };
  if (writtenDay === undefined) return undefined;
  const [y0] = writtenDay.split("-").map(Number) as [number];
  for (let y = y0; y <= y0 + 8; y++) {
    if (f.day > daysIn(y, f.month)) continue;
    const c = { y, m: f.month, d: f.day };
    if (ymdText(c) >= writtenDay) return c;
  }
  return undefined;
}

const isCjk = (ch: string | undefined) => !!ch && /[㐀-鿿（）]/.test(ch);

type Part = { text: string; kind: "kept" | "read" };
type Rendered = {
  line: string;
  /** The words after the box, in order: what must be kept, and what may be taken out. */
  parts: Part[];
  /** The fixed dates in the words and the day each names, outside and inside a reminder phrase. */
  fixed: { spec: FixedSpec; day: Ymd | undefined; inRemind: boolean }[];
  disagrees: boolean;
};

function renderFixed(f: FixedSpec, at: Ymd | undefined): { date: string; wd: string | undefined } {
  const { month: m, day: d, year: y } = f;
  const yr = y ?? 2026;
  const date = (() => {
    switch (f.form) {
      case "d Mon":
        return `${d} ${MON[m - 1]}${y ? ` ${y}` : ""}`;
      case "Mon d":
        return `${MON[m - 1]} ${d}${y ? `, ${y}` : ""}`;
      case "dth Month":
        return `${d}${ord(d)} ${MONTH[m - 1]}${y ? ` ${y}` : ""}`;
      case "Month dth":
        return `${MONTH[m - 1]} ${d}${ord(d)}${y ? `, ${y}` : ""}`;
      case "iso":
        return `${yr}-${pad(m)}-${pad(d)}`;
      case "slashes":
        return `${yr}/${m}/${d}`;
      case "dmy":
        return `${d}/${m}/${yr}`;
      case "zh日":
        return `${y ? `${y}年` : ""}${m}月${d}日`;
      case "zh号":
        return `${y ? `${y}年` : ""}${m}月${d}号`;
      case "zh年":
        return `${yr}年${m}月${d}日`;
      case "zh numerals":
        return `${y ? `${y}年` : ""}${zhNumber(m)}月${zhNumber(d)}日`;
    }
  })();
  if (f.weekday === "none") return { date, wd: undefined };
  // The weekday that agrees with the day, or one that does not; any, when the day is not known.
  const real = at ? isoWeekday(at) : 1;
  const iso = f.weekday === "agree" || !at ? real : ((real - 1 + f.shift) % 7) + 1;
  const name = [WD_SHORT, WD_LONG, WD_ZH.map((c) => `周${c}`), WD_ZH.map((c) => `星期${c}`)][
    f.wdForm
  ]?.[iso - 1] as string;
  const zh = f.wdForm >= 2;
  const wd = f.wdBrackets ? (zh ? `（${name}）` : `(${name})`) : name;
  return { date, wd };
}

function render(spec: LineSpec, writtenDay: string | undefined): Rendered {
  const parts: Part[] = [];
  const fixed: Rendered["fixed"] = [];
  let disagrees = false;
  const add = (s: Seg, inRemind: boolean) => {
    switch (s.k) {
      case "word":
      case "keep":
        parts.push({ text: s.text, kind: "kept" });
        return;
      case "rel":
      case "time":
        parts.push({ text: s.text, kind: "read" });
        return;
      case "fixed": {
        const day = oracleDay(s, writtenDay);
        fixed.push({ spec: s, day, inRemind });
        // A weekday shown as disagreeing only says so when the day it disagrees with is known.
        if (s.weekday === "disagree" && day) disagrees = true;
        const { date, wd } = renderFixed(s, day);
        if (wd && s.wdBefore && !s.wdBrackets) parts.push({ text: wd, kind: "read" });
        parts.push({ text: date, kind: "read" });
        if (wd && !(s.wdBefore && !s.wdBrackets)) parts.push({ text: wd, kind: "read" });
        return;
      }
      case "remind":
        if (s.zh) {
          for (const m of s.moment) add(m, true);
          parts.push({ text: "提醒我", kind: "read" });
        } else {
          parts.push({ text: "remind me", kind: "read" });
          for (const m of s.moment) add(m, true);
        }
        return;
    }
  };
  for (const s of spec.segs) add(s, false);
  let words = "";
  for (const [i, p] of parts.entries()) {
    if (i > 0) {
      const n = spec.seps[i % spec.seps.length] ?? 0;
      const cjk = isCjk(words.slice(-1)) && isCjk(p.text[0]);
      words += cjk ? (["", "", " ", "，"][n % 4] as string) : n === 9 ? ", " : " ";
    }
    words += p.text;
  }
  // A `!` against a link would make it an embed: a space keeps it a mark, as `!\s*` allows.
  const bang = spec.bang ? (!spec.lead && words.startsWith("[") ? "! " : "!") : "";
  const head = `${bang}${spec.lead ? `${spec.lead} ` : ""}`;
  const tail = `${spec.bracket ? ` ${spec.bracket}` : ""}${spec.anchor ? " ^task1" : ""}`;
  return { line: `- [ ] ${head}${words}${tail}`, parts, fixed, disagrees };
}

/** The offer's input for a line not typed, as the editor asks for it. */
function untyped(line: string, ctx: Ctx): OfferInput {
  return {
    line,
    typed: false,
    typedAt: 0,
    now: ctx.now,
    zone: ctx.zone,
    hasDayLink: /\[\[Daily\/\d{4}-\d{2}-\d{2}\]\]/.test(line),
    ...(ctx.known === "history" ? { writtenAt: ctx.writtenAt } : {}),
    ...(ctx.known === "daily" ? { noteDay: dayOf(ctx.writtenAt, ctx.zone) } : {}),
  };
}
const writtenDayOf = (ctx: Ctx) =>
  ctx.known === "none" ? undefined : dayOf(ctx.writtenAt, ctx.zone);

const show = (line: string, ctx: Ctx, extra = {}) =>
  JSON.stringify({
    line,
    ...ctx,
    now: new Date(ctx.now).toISOString(),
    writtenAt: new Date(ctx.writtenAt).toISOString(),
    ...extra,
  });

// ---- The properties ----

describe("a task's day offered from its words, on generated lines", () => {
  test("1. a line not typed: no relative day, and the fixed date's own day", () => {
    fc.assert(
      fc.property(oneDayLine, ctxArb, (spec, ctx) => {
        const r = render(spec, writtenDayOf(ctx));
        const o = offerFor(untyped(r.line, ctx));
        if (r.fixed.length === 0) {
          expect(o, show(r.line, ctx)).toBeNull();
          return;
        }
        if (!o) return;
        // One fixed date: its day. Two, one in the reminder phrase: the other is the event's.
        const event = r.fixed.length === 1 ? r.fixed[0] : r.fixed.find((f) => !f.inRemind);
        expect(event?.day, show(r.line, ctx, { offered: o.day })).toBeDefined();
        expect(o.day, show(r.line, ctx)).toBe(ymdText(event?.day as Ymd));
      }),
      params,
    );
  });

  test("2. never a past day or time, never a weekday that disagrees", () => {
    fc.assert(
      fc.property(
        oneDayLine,
        ctxArb,
        fc.constantFrom("untyped", "typed", "asked"),
        (spec, ctx, how) => {
          // A typed line is read at its typing time; asked, as of now (the weekday is then shown
          // against that moment's reading).
          const at = how === "asked" ? ctx.now : ctx.writtenAt;
          const r = render(spec, how === "untyped" ? writtenDayOf(ctx) : dayOf(at, ctx.zone));
          const input: OfferInput =
            how === "untyped"
              ? untyped(r.line, ctx)
              : {
                  line: r.line,
                  typedAt: ctx.writtenAt,
                  now: ctx.now,
                  zone: ctx.zone,
                  ...(how === "asked" ? { typed: false, asked: true } : {}),
                };
          const o = offerFor(input);
          if (!o) return;
          const said = show(r.line, ctx, { how, offered: `${o.day} ${o.time ?? ""}` });
          expect(o.day >= dayOf(ctx.now, ctx.zone), said).toBe(true);
          if (o.time) expect(dueAt(o.day, o.time, ctx.zone) > ctx.now, said).toBe(true);
          expect(r.disagrees, said).toBe(false);
        },
      ),
      params,
    );
  });

  test("3. the editor never marks a time core does not remind at", () => {
    // Words with no day of their own: plain words, times, links, code and tags.
    // A day link goes at the end of the words, where Pompom writes it: one before a time with a
    // day part is read differently by core and the editor, left to the user (the report).
    const noDay = fc
      .tuple(
        lineArb(
          fc.oneof(
            { weight: 3, arbitrary: plainArb },
            { weight: 2, arbitrary: timeArb },
            {
              weight: 1,
              arbitrary: keepArb.filter((k) => !("text" in k && k.text.startsWith("[[Daily/"))),
            },
          ),
        ),
        fc.boolean(),
      )
      .map(
        ([l, link]): LineSpec =>
          link ? { ...l, segs: [...l.segs, { k: "keep", text: "[[Daily/2026-10-24]]" }] } : l,
      );
    fc.assert(
      fc.property(noDay, ctxArb, (spec, ctx) => {
        const r = render(spec, undefined);
        const day = dayOf(ctx.now, ctx.zone);
        // The line in that day's daily note, as the editor draws it and core reads it.
        const after = r.line.slice("- [ ]".length);
        const end = spec.bracket ? after.lastIndexOf(` ${spec.bracket}`) : after.length;
        const words = after.slice(0, end);
        const span = timeSpanInLine(words);
        if (!span) return;
        // A link to an earlier daily note, in a daily note, is a reference that core reads as naming
        // another day, which the editor cannot tell from the words alone: left to the user (the report).
        const linked = /\[\[Daily\/(\d{4}-\d{2}-\d{2})\]\]/.exec(r.line)?.[1];
        if (linked && linked < day) return;
        // Core reads the day link's path as words, beside "tonight" or "in the evening": also left
        // to the user (the report).
        if (linked && /tonight|evening|today|今晚|今天/i.test(r.line)) return;
        const [task] = readTasks(`Daily/${day}.md`, `${r.line}\n`, (l) =>
          /^Daily\/\d{4}-\d{2}-\d{2}$/.test(l.target) ? `${l.target}.md` : undefined,
        );
        const said = show(r.line, ctx, { editor: span.time, core: task?.time });
        expect(task?.time, said).toBe(span.time);
        // The mark is on the time's own words, inside the part that was written as a time.
        const marked = words.slice(span.from, span.to);
        expect(marked.trim(), said).toBe(marked);
        expect(/[\d点]/.test(marked), said).toBe(true);
        const at = after.indexOf(marked, span.from);
        expect(at, said).toBe(span.from);
      }),
      params,
    );
  });

  test("4. the quick date check never hides a line core would offer", () => {
    fc.assert(
      fc.property(oneDayLine, ctxArb, (spec, ctx) => {
        const r = render(spec, writtenDayOf(ctx));
        const o = offerFor(untyped(r.line, ctx));
        if (o) expect(mayHoldDate(r.line), show(r.line, ctx)).toBe(true);
      }),
      params,
    );
  });

  test("5. accepting keeps every other word", () => {
    fc.assert(
      fc.property(oneDayLine, ctxArb, (spec, ctx) => {
        const r = render(spec, dayOf(ctx.writtenAt, ctx.zone));
        const o = offerFor({
          line: r.line,
          typedAt: ctx.writtenAt,
          now: ctx.now,
          zone: ctx.zone,
          hasDayLink: /\[\[Daily\//.test(r.line),
        });
        if (!o) return;
        const said = show(r.line, ctx, { offered: o.line });
        expect(o.line.startsWith("- [ ] "), said).toBe(true);
        let body = o.line.slice("- [ ] ".length);
        // The `!` stays first, then the time: the line's own, or the one read.
        expect(body.startsWith("!"), said).toBe(spec.bang);
        if (spec.bang) body = body.slice(1);
        // Words that start with a time (no `!` or time before them) start with the line's own time.
        const own = spec.lead ?? /^-\s\[ \]\s!?(\d{1,2}:\d{2})(?![\d:])/.exec(r.line)?.[1];
        const parts = [...r.parts];
        if (own && !spec.lead && parts[0]) {
          parts[0] = { text: parts[0].text.slice(own.length), kind: "read" };
        }
        const lead = own ?? o.time;
        if (lead) {
          expect(body.startsWith(`${lead} `), said).toBe(true);
          body = body.slice(lead.length + 1);
        }
        // The day link once, before a bracket and the anchor, which stay last.
        const link = `[[Daily/${o.day}]]`;
        // A notice asked for in words is written as a bracket after the link (part B).
        const notice = o.says.startsWith("Reminder ")
          ? / \(@[\d-]+ [\d:]+\)/.exec(o.line)?.[0]
          : "";
        expect(notice, said).toBeDefined();
        const tail = `${notice}${spec.bracket ? ` ${spec.bracket}` : ""}${spec.anchor ? " ^task1" : ""}`;
        expect(body.endsWith(`${link}${tail}`), said).toBe(true);
        body = body.slice(0, body.length - link.length - tail.length);
        // Every kept part in order, exactly once; each part read either kept whole or taken out.
        const norm = (s: string) => s.replace(/[\s,，、:;：；]/g, "");
        const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const shape = parts
          .map((p) => (p.kind === "kept" ? esc(norm(p.text)) : `(?:${esc(norm(p.text))})?`))
          .join("");
        expect(norm(body), said).toMatch(new RegExp(`^${shape}$`));
      }),
      params,
    );
  });

  test("6. asked by hand is as typed now", () => {
    fc.assert(
      fc.property(oneDayLine, ctxArb, fc.boolean(), (spec, ctx, daily) => {
        const r = render(spec, dayOf(ctx.now, ctx.zone));
        const where = {
          zone: ctx.zone,
          hasDayLink: /\[\[Daily\//.test(r.line),
          ...(daily ? { noteDay: dayOf(ctx.writtenAt, ctx.zone) } : {}),
        };
        const asked = offerFor({
          line: r.line,
          typed: false,
          asked: true,
          typedAt: 0,
          now: ctx.now,
          ...where,
        });
        const typed = offerFor({
          line: r.line,
          typed: true,
          typedAt: ctx.now,
          now: ctx.now,
          ...where,
        });
        // Typed, a ringing reminder also carries its ask's place, and a bare "remind me" goes
        // once set (A3); everything else reads the same.
        const bare = (s: string) =>
          s
            .replace(/[\s,，、;；]*(?:remind me|提醒我?)[\s,.;!，。；！]*/gi, " ")
            .replace(/\s+/g, " ")
            .trim();
        if (typed?.own && asked) {
          const { own: _own, line: typedLine, ...rest } = typed;
          const { line: askedLine, ...askedRest } = asked;
          expect(askedRest, show(r.line, ctx)).toEqual(rest);
          expect(bare(typedLine), show(r.line, ctx)).toBe(bare(askedLine));
        } else expect(asked, show(r.line, ctx)).toEqual(typed);
      }),
      params,
    );
  });

  // A day in brackets that say more ("(check on Dec 26)" was left as "(check )", 23 December 2026).
  test("7. inside brackets, nothing is torn out, and the line reads as offered", () => {
    const now = Date.UTC(2026, 11, 23, 9);
    const zone = "Europe/London";
    const some = (...of: string[]) => fc.constantFrom(...of);
    const line = fc.record({
      before: some("dentist", "看牙医", "report 2", "ring Bob :)", "run `f( x )`", "15:00 vet"),
      open: some(" (", "(", "（", "【"),
      lead: some(
        "check on ",
        "due ",
        "after ",
        "",
        "ask Ann, ",
        "看 ",
        "[[Ann]] ",
        "🎂 ",
        "3pm, ",
        "3pm, on ",
      ),
      day: some("Dec 26", "26 Dec", "Saturday", "tomorrow", "12月26日", "2026-12-26", "Sat 26 Dec"),
      time: some("", "", " 3pm", " at 14:30", "下午三点", " 9am sharp", ", 3pm", " - 3pm", ",3pm"),
      after: some(
        "",
        " with Ann",
        "看看",
        ", bring card",
        "'s talk",
        " (big one)",
        " https://a.com",
      ),
      end: some("", " today", " and pay", " ^ab12", " #teeth"),
    });
    fc.assert(
      fc.property(line, (l) => {
        const shut = { "(": ")", "（": "）", "【": "】" }[l.open.trim()] as string;
        const words = `${l.before}${l.open}${l.lead}${l.day}${l.time}${l.after}${shut}${l.end}`;
        const o = offerFor({ line: `- [ ] ${words}`, typedAt: now, now, zone });
        if (!o) return;
        const left = o.line.slice(6);
        const marks = (s: string) => s.replace(/\[\[[^\]]*\]\]|[^()（）【】]/g, "");
        // The brackets as they were, or gone with a day that was all they held.
        if (marks(left) !== marks(words)) expect(left).not.toMatch(/[(（【][^)）】]*$/);
        const outside = left.replace("`f( x )`", "");
        expect(outside).not.toMatch(/[(（【]\s*[)）】]|\s[)）】]|[(（【]\s/);
        if (l.before.includes("`")) expect(left).toContain(l.before);
        const lead = l.lead.startsWith("3pm") ? "" : l.lead.replace(/\b(?:on|ask)\b/g, "").trim();
        for (const w of [lead, l.after.trim()]) if (w) expect(left).toContain(w);
        const t = readTasks("Note.md", o.line, () => undefined)[0];
        expect([t?.day, t?.time]).toEqual([o.day, o.time]);
      }),
      params,
    );
  });
});
