// The phrasing list (docs/reminders-review-plan.md, section 5, step 7): every line of
// phrasings.txt read as a task typed on Monday 19 October 2026 at 10:00 in London, and the number
// read as it should be counted. The count may only go up: READ_AT_LEAST is raised as the rules
// grow, and the number is kept in docs/test-coverage-proposal.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { offerFor } from "./offer.ts";
import { describeLong, describeNotice, readRepeat } from "./repeat.ts";

/** How many lines are read as they should be, at least (419 of 440 on 7 November 2026). */
const READ_AT_LEAST = 441;
/** How many are read as something they do not say, at most: these are worse than asking. */
const WRONG_AT_MOST = 2;

const zone = "Europe/London";
const NOW = Date.UTC(2026, 9, 19, 9, 0);

/** A reading in the list's own words (see the head of phrasings.txt). */
function readingOf(words: string): string {
  const off = offerFor({
    line: `- [ ] ${words}`,
    typedAt: NOW,
    now: NOW,
    zone,
    repeating: true,
    newId: "abc123",
  });
  if (!off) return "—";
  if (off.repeat) {
    const notice = readRepeat(off.line)?.notice;
    return `${describeLong(off.repeat.rule, "en")}${off.time ? ` ${off.time}` : ""}${notice ? `, ${describeNotice(notice, "en")}` : ""} from ${off.repeat.firstDate}`;
  }
  const bracket = /\(@(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\)/.exec(off.line);
  if (off.says.startsWith("Reminder") && bracket)
    return `remind ${bracket[1]} ${bracket[2]} due ${off.day}${off.time ? ` ${off.time}` : ""}`;
  return `${off.day}${off.time ? ` ${off.time}` : ""}`;
}

type Entry = { section: string; words: string; want: string; unsure: boolean };

function entries(): Entry[] {
  const text = readFileSync(join(import.meta.dirname, "phrasings.txt"), "utf8");
  let section = "";
  const out: Entry[] = [];
  for (const raw of text.split("\n")) {
    if (raw.startsWith("## ")) section = raw.slice(3).split(":")[0]?.trim() ?? "";
    if (!raw.trim() || raw.startsWith("#")) continue;
    const [words, want] = raw.split("\t");
    if (words === undefined || want === undefined) throw new Error(`No reading: ${raw}`);
    const unsure = want.startsWith("? ");
    out.push({ section, words, want: unsure ? want.slice(2) : want, unsure });
  }
  return out;
}

describe("the phrasing list", () => {
  const list = entries();

  it("is a list of more than 400 lines in English and Chinese, each with its reading", () => {
    expect(list.length).toBeGreaterThan(400);
    expect(list.filter((e) => e.section === "Z").length).toBeGreaterThan(100);
    expect(list.filter((e) => e.want === "—").length).toBeGreaterThan(30);
    expect(new Set(list.map((e) => e.words)).size).toBe(list.length);
  });

  it(`is read as it should be at least ${READ_AT_LEAST} times`, () => {
    const misses: string[] = [];
    let read = 0;
    let wrong = 0;
    for (const e of list) {
      const got = readingOf(e.words);
      if (got === e.want || (e.unsure && got === "—")) read++;
      else {
        misses.push(`${e.section}\t${e.words}\twant ${e.unsure ? "? " : ""}${e.want}\tgot ${got}`);
        // Read as something when the words name nothing, or as another day or time: worse than
        // asking, since a wrong reading may be set by itself.
        if (got !== "—") wrong++;
      }
    }
    const by = (s: string) => {
      const all = list.filter((e) => e.section === s);
      const ok = all.filter((e) => {
        const got = readingOf(e.words);
        return got === e.want || (e.unsure && got === "—");
      });
      return `${s} ${ok.length}/${all.length}`;
    };
    const summary = `${read} of ${list.length} read as they should be (${["C", "A", "Z", "N", "H"].map(by).join(", ")}); ${wrong} read wrongly rather than left unread`;
    // The misses, for growing the rules: written beside the list when asked for.
    if (process.env.PHRASINGS_OUT)
      writeFileSync(process.env.PHRASINGS_OUT, `${summary}\n${misses.join("\n")}\n`);
    console.log(summary);
    expect(read).toBeGreaterThanOrEqual(READ_AT_LEAST);
    expect(wrong).toBeLessThanOrEqual(WRONG_AT_MOST);
  });
});
