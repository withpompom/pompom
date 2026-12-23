// Draft test/gates/date-phrases.json for gate 1b, check 4: 100 English and 100 Chinese date and
// time phrases, each with the date and time a person would mean, or "ask" when it could mean two.
//
// One Sonnet pass writes the phrases and their answers. A second, independent Sonnet pass sees only
// the phrases and works out each answer again. Where the two disagree, the phrase is listed under
// "disputed"; neither answer is picked. Last, each phrase is read by readWhen from
// packages/core as it stands, and every place it reads a phrase differently is listed too, so
// it can be seen which conventions differ before the gate is run.
//
//   pnpm exec tsx scripts/gen/date-phrases.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readWhen } from "../../packages/core/src/tasks/dates.ts";
import { ask, parseJson, SONNET, spendReport } from "./claude.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "../../test/gates/date-phrases.json");
const CACHE = join(HERE, ".cache/dates");

const NOW = "2026-10-08T09:00:00+01:00";
const TIME_ZONE = "Europe/London";

type Answer = { date: string; time: string | null } | "ask";
type Drafted = { phrase: string; expected: Answer; note: string };

/** A calendar the model can read weekdays from, so no answer rests on its own day counting. */
function calendar(): string {
  const lines: string[] = [];
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  for (let d = new Date("2026-09-28T12:00:00Z"); d < new Date("2027-01-04T12:00:00Z"); ) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(`${names[d.getUTCDay()]} ${d.toISOString().slice(0, 10)}`);
      d = new Date(d.getTime() + 86400000);
    }
    lines.push(week.join(" | "));
  }
  return lines.join("\n");
}

const CONTEXT = `Reference moment ("now"): Thursday 8 October 2026, 09:00, local time in London
(British Summer Time; the clocks go back on Sunday 25 October 2026).

Calendar, one week per line, Monday first:
${calendar()}

Conventions, for a person typing a reminder or a task in a notes app:
- Weeks run Monday to Sunday.
- A bare weekday ("Friday", "周五") is the next one to come. "This Friday", "这周五", "本周五" is the
  Friday of this week. "Next Friday", "下周五" is the Friday of next week (16 October).
- A bare weekday that is today ("Thursday", "周四") with no time could be today or a week from now:
  "ask".
- A date with no year is the next time it comes round.
- A part of the day with no clock time ("tomorrow morning", "明天下午", "tonight") has time null; say
  which part in the note.
- A clock hour from 1 to 11 with no am/pm and no part of the day ("at 3", "三点") could be morning or
  afternoon: "ask". 12 with no word is "ask" too (noon or midnight).
- "Noon", "中午十二点" is 12:00. "Midnight" is 00:00 at the start of the next day.
- 晚上 and 傍晚 with an hour are evening (晚上八点 is 20:00). 中午 with 1 or 2 is 13:00 or 14:00.
  凌晨 is the small hours (凌晨两点 is 02:00).
- "In N hours" or "N minutes" counts from 09:00 now. "In N days", "N天后" counts calendar days, time
  null.
- "Next week" or "下周" with no day, and "next month" or "下个月" with no day: "ask".
- "This weekend", "周末" is Saturday 10 October, time null.
- "End of the month", "月底" is the last day of the month, time null.
- Numeric dates such as 3/11 could be 3 November or 11 March: "ask".
- A time already past today with no date ("at 8am") is tomorrow at that time.
- Nothing in the past; no holidays or lunar calendar dates.`;

async function cached(name: string, prompt: string, maxTokens: number): Promise<string> {
  mkdirSync(CACHE, { recursive: true });
  const hash = createHash("sha256").update(prompt).digest("hex").slice(0, 12);
  const file = join(CACHE, `${name}-${hash}.txt`);
  if (existsSync(file)) return readFileSync(file, "utf8");
  const text = await ask({ model: SONNET, prompt, maxTokens });
  writeFileSync(file, text);
  return text;
}

async function draft(lang: "en" | "zh"): Promise<Drafted[]> {
  const language =
    lang === "en" ? "British English" : "Simplified Chinese (as typed in mainland China)";
  const prompt = `${CONTEXT}

Write 100 different date and time phrases in ${language}, exactly as a person would type them when
setting a reminder or a task: relative days, weekdays with this and next, clock times written in
different ways (3pm, 15:00, half past four, quarter to six${lang === "zh" ? ", 三点半, 两点一刻, 下午3点, 15点" : ""}),
parts of the day, durations from now, dates with month names and day numbers, end of the month,
casual and abbreviated forms (${lang === "en" ? '"tmrw", "fri 3pm", "the 15th"' : '"明早", "礼拜六", "下礼拜三", "十月二十号"'}), and a few
longer ones with a date and a time together. Exactly 10 of them must be ambiguous under the conventions
above, with expected "ask". Each phrase is only the date or time words, not a whole task.

For each, give the expected answer under the conventions above: {"date": "YYYY-MM-DD", "time": "HH:MM"
or null}, or the string "ask". Add a short note in English naming any convention used (empty when
none).

Reply with JSON only: [{"phrase": "...", "expected": ..., "note": "..."}].`;
  const reply = await cached(`draft-${lang}`, prompt, 16000);
  return parseJson<Drafted[]>(reply);
}

/** The second pass sees only the phrases, in a shuffled order, never the first pass's answers. */
async function check(lang: "en" | "zh", phrases: string[]): Promise<Map<string, Answer>> {
  const order = [...phrases].sort((a, b) =>
    createHash("md5")
      .update(a)
      .digest("hex")
      .localeCompare(createHash("md5").update(b).digest("hex")),
  );
  const prompt = `${CONTEXT}

Below are date and time phrases a person typed when setting reminders. For each, work out what they
mean under the conventions above. Be careful with weekdays: read them off the calendar.
Answer {"date": "YYYY-MM-DD", "time": "HH:MM" or null}, or the string "ask" when the phrase could
mean two different days or times.

Phrases:
${order.map((p, i) => `${i + 1}. ${p}`).join("\n")}

Reply with JSON only: [{"phrase": "<copied exactly>", "answer": ...}].`;
  const reply = await cached(`check-${lang}`, prompt, 12000);
  const list = parseJson<Array<{ phrase: string; answer: Answer }>>(reply);
  return new Map(list.map((x) => [x.phrase, x.answer]));
}

const same = (a: Answer | undefined, b: Answer | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

/** What readWhen in packages/core gives for a phrase, in the same shape as an expected answer. */
function readWhenAnswer(phrase: string): Answer | "nothing" | { choices: string[] } {
  const r = readWhen(phrase, { now: new Date(NOW), timeZone: TIME_ZONE });
  if (r === null) return "nothing";
  if ("ambiguous" in r)
    return { choices: r.choices.map((c) => `${c.date} ${c.time ?? ""}`.trim()) };
  return { date: r.date, time: r.time ?? null };
}

async function main() {
  const phrases: Array<Record<string, unknown>> = [];
  const disputed: Array<Record<string, unknown>> = [];
  const differs: Array<Record<string, unknown>> = [];
  for (const lang of ["en", "zh"] as const) {
    const seen = new Set<string>();
    const drafted = (await draft(lang)).filter((d) => {
      const key = d.phrase.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // A repeat was dropped: ask for as many new ones as are missing, none of them ambiguous.
    if (drafted.length < 100) {
      const more = await cached(
        `more-${lang}`,
        `${CONTEXT}

These phrases are already written: ${JSON.stringify(drafted.map((d) => d.phrase))}
Write ${100 - drafted.length} more ${lang === "en" ? "British English" : "Chinese"} date and time phrases, different from all of those, with an answer that is not "ask".
Reply with JSON only: [{"phrase": "...", "expected": {"date": "YYYY-MM-DD", "time": "HH:MM" or null}, "note": "..."}].`,
        2000,
      );
      for (const d of parseJson<Drafted[]>(more)) {
        if (drafted.length < 100 && !seen.has(d.phrase.trim().toLowerCase())) drafted.push(d);
      }
    }
    drafted.splice(100);
    if (drafted.length !== 100) console.warn(`${lang}: ${drafted.length} phrases, not 100`);
    const second = await check(
      lang,
      drafted.map((d) => d.phrase),
    );
    drafted.forEach((d, i) => {
      const id = `${lang}-${String(i + 1).padStart(3, "0")}`;
      const other = second.get(d.phrase);
      const agreed = same(d.expected, other);
      const rw = readWhenAnswer(d.phrase);
      const rwAgrees =
        same(d.expected, rw as Answer) ||
        (d.expected === "ask" && typeof rw === "object" && "choices" in rw);
      phrases.push({
        id,
        phrase: d.phrase,
        lang,
        expected: agreed ? d.expected : "disputed",
        note: d.note,
      });
      if (!agreed) {
        disputed.push({ id, phrase: d.phrase, first: d.expected, second: other ?? "no answer" });
      }
      if (!rwAgrees) {
        differs.push({
          id,
          phrase: d.phrase,
          expected: agreed ? d.expected : "disputed",
          readWhen: rw,
        });
      }
    });
  }

  const count = (f: (p: Record<string, unknown>) => boolean) => phrases.filter(f).length;
  const file = {
    status: "draft",
    about:
      'Gate 1b, check 4 (docs/phase-1-plan.md, Gates): date and time phrases as a person would type them, each with the date and time it means, or "ask" when it could mean two. Drafted by one Sonnet pass and answered again by a second, independent pass that never saw the first answers (scripts/gen/date-phrases.ts). Where they disagree, expected is "disputed" and both answers are under "disputed".',
    reference: { now: NOW, timeZone: TIME_ZONE, weekday: "Thursday" },
    conventions: CONTEXT.split(
      "Conventions, for a person typing a reminder or a task in a notes app:\n",
    )[1]
      ?.split("\n- ")
      .map((c) => c.replace(/^- /, "").replace(/\s+/g, " ").trim()),
    totals: {
      en: count((p) => p.lang === "en"),
      zh: count((p) => p.lang === "zh"),
      ask: count((p) => p.expected === "ask"),
      disputed: disputed.length,
      readWhenDiffers: differs.length,
    },
    readWhen: {
      note: 'readWhen (packages/core/src/tasks/dates.ts) already reads dates in both languages without a model. Its conventions, from the code: a part of the day with no clock time gives a date only, with no time; morning, 早上 and 上午 are a.m., afternoon, evening, 下午 and 傍晚 p.m., night, tonight and 晚上 p.m. (night 12 is midnight), 凌晨 the small hours, 中午 1 to 5 is p.m.; an hour from 1 to 11 with no a.m., p.m. or part of the day gives both readings (ambiguous); "next Friday" and 下周五 are in next Monday-to-Sunday week, a bare weekday is the next one to come, and a bare weekday that is today is ambiguous (today or in a week) until its time has passed; "next week" and 下周 with no day give its Monday or the same weekday; "next month" the 1st or the same day; 3/11 gives both readings; a time with no date is today if still to come, else tomorrow. "differs" lists every phrase where readWhen, run at the reference moment on this commit, gives something else than expected: "nothing" means it read no date, choices means it asks. These are where the gate would fail today, or where a convention here and readWhen disagree; which is right is decided by hand.',
      differs,
    },
    phrases,
    disputed,
  };
  writeFileSync(OUT, `${JSON.stringify(file, null, 2)}\n`);
  console.log(JSON.stringify(file.totals));
  console.log(spendReport());
}

await main();
