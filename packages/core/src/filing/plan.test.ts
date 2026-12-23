import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { filingStore } from "../commands/filing-commands.ts";
import { readPolicy } from "../privacy/classify.ts";
import {
  destKey,
  evidenceAt,
  type FilingMeaning,
  MAYBE_BECAUSE,
  MAYBES_PER_CARD,
  planFiling,
} from "./plan.ts";
import { shapeOf } from "./store.ts";

let dir: string;
let vault: string;
let ctx: Context;
// Noon on Friday 16 October 2026, so "today" is the 16th wherever the tests run.
const NOW = Date.UTC(2026, 9, 16, 12, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");

interface Plan {
  suggestions: Array<{
    id: string;
    from: string;
    to: string;
    text: string;
    because: string;
    also: Array<{ to: string }>;
    anchor: { id: string; added: boolean };
    entry: string;
    private: boolean;
  }>;
  questions: Array<{ because: string; choices: Array<{ to: string }> }>;
  repairs: Array<{ id: string }>;
  days: string[];
  earlier: number;
}

async function run(name: string, input: Record<string, unknown> = {}): Promise<Plan> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input)) as Promise<Plan>;
}
const plan = (input: Record<string, unknown> = {}) => run("file plan", input);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-filing-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  put("Gripper.md", "---\nid: g1\n---\n\n# Gripper\n\nThe soft gripper project.\n");
  put("Robot arm build.md", "---\nid: r1\naliases: [the arm]\n---\n\nNotes on building the arm.\n");
  put("机器人.md", "---\nid: z1\n---\n\n关于机器人的笔记。\n");
  put("软体机器人.md", "---\nid: z2\n---\n\n软体机器人的笔记。\n");
  put("Private/Diary.md", "---\nid: p1\n---\n\nMy own thoughts.\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("file plan", () => {
  it("offers a passage for the note it links to, and writes nothing", async () => {
    const day = "Tried the new fingers on [[Gripper]] today and they held the cup.\n";
    put("Daily/2026-10-16.md", day);
    const p = await plan();
    expect(p.suggestions).toHaveLength(1);
    const s = p.suggestions[0];
    expect(s?.to).toBe("Gripper.md");
    expect(s?.because).toBe("It links to [[Gripper]]");
    expect(s?.anchor.added).toBe(true);
    expect(s?.entry).toBe(`![[Daily/2026-10-16#^${s?.anchor.id}]]`);
    expect(s?.private).toBe(false);
    expect(read("Daily/2026-10-16.md")).toBe(day);
    expect(read("Gripper.md")).toContain("The soft gripper project.");
  });

  it("finds names said twice or early, tags, and Chinese names", async () => {
    put(
      "Daily/2026-10-15.md",
      [
        "Robot arm build: the base plate is cut and drilled now.",
        "",
        "Spent the evening reading about motors; nothing about any project in particular here.",
        "",
        "Long talk with Sam about the cup test #gripper and what to try next week.",
        "",
        "今天软体机器人的手臂终于可以转动了，很开心。",
      ].join("\n"),
    );
    const p = await plan();
    const by = Object.fromEntries(p.suggestions.map((s) => [s.text.slice(0, 12), s]));
    expect(by["Robot arm bu"]?.to).toBe("Robot arm build.md");
    expect(by["Robot arm bu"]?.because).toMatch(/Robot arm build/);
    expect(by["Long talk wi"]?.to).toBe("Gripper.md");
    expect(by["Long talk wi"]?.because).toBe("It is tagged #gripper");
    expect(by["今天软体机器人的手臂终于"]?.to).toBe("软体机器人.md");
    // The one about nothing in particular stays in the day.
    expect(p.suggestions).toHaveLength(3);
  });

  it("does not take a list of links, or one mention late in a long passage", async () => {
    put(
      "Daily/2026-10-14.md",
      [
        "Read [[Gripper]], [[Robot arm build]] and [[机器人]] again tonight.",
        "",
        "A long day of errands and calls and shopping and cooking, and then at the very end the gripper.",
      ].join("\n"),
    );
    expect((await plan()).suggestions).toEqual([]);
  });

  it("finds a note by a short name only beside a link or tag that found it (sure bench, 21 Nov)", async () => {
    put("People/Priya.md", "---\nid: pr\n---\n\nPriya, in the lab.\n");
    put("Research/Seeds.md", "---\nid: sd\n---\n\nRandom seeds.\n");
    put(
      "Daily/2026-10-15.md",
      [
        "Lunch with Priya near the market on Saturday, she picked the place.",
        "",
        "机器人今天又摔了一次，晚上再看。",
        "",
        "A slow day of errands and calls and shopping and cooking, then Robot arm build went slowly at the very end.",
        "",
        "Planted tomato seeds on the windowsill tonight #projects/gripper",
        "",
        "Reran the ablation with five seeds tonight #research/seeds",
        "",
        "Priya came by about the cup test #gripper, Robot arm build can wait.",
      ].join("\n"),
    );
    const p = await plan();
    const by = Object.fromEntries(p.suggestions.map((s) => [s.text.slice(0, 12), s]));
    // A person's name, or a short Chinese name, said once is not enough on its own.
    expect(by["Lunch with P"]).toBeUndefined();
    expect(by["机器人今天又摔了一次，晚"]).toBeUndefined();
    // A distinctive name counts once, even late.
    expect(by["A slow day o"]?.to).toBe("Robot arm build.md");
    expect(by["A slow day o"]?.because).toBe("It mentions Robot arm build");
    // A nested tag's last part names a note only under its parent folders.
    expect(by["Planted toma"]).toBeUndefined();
    expect(by["Reran the ab"]?.to).toBe("Research/Seeds.md");
    // A name alone is never an unticked extra beside a tag's home.
    expect(by["Priya came b"]?.to).toBe("Gripper.md");
    expect(by["Priya came b"]?.also).toEqual([]);
    expect(p.suggestions).toHaveLength(3);
  });

  it("takes no name on its own from a passage with a link", async () => {
    put(
      "Daily/2026-10-15.md",
      "Robot arm build plans, then tried the new fingers on [[Gripper]].\n",
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to)).toEqual(["Gripper.md"]);
    expect(p.suggestions[0]?.also).toEqual([]);
    expect(p.questions).toEqual([]);
  });

  it("says why nothing came: a paragraph a note already shows, and a name too short to find a home alone (bug, 24 Nov)", async () => {
    put(
      "Daily/2026-10-16.md",
      [
        "Fitted the new fingers on [[Gripper]] and they held the cup. ^f-held1",
        "",
        "Gripper diagnostics for the soft fingers tonight.",
      ].join("\n"),
    );
    put(
      "Gripper.md",
      "---\nid: g1\n---\n\n# Gripper\n\nThe soft gripper project.\n\n![[Daily/2026-10-16#^f-held1]]\n",
    );
    const p = (await plan()) as Plan & { showing?: number; shortName?: string };
    expect(p.suggestions).toEqual([]);
    expect(p.questions).toEqual([]);
    expect(p.showing).toBe(1);
    expect(p.shortName).toBe("Gripper");
  });

  it("names no short name of a note the day may not go to: a private day never names a public note", async () => {
    put("Daily/2026-10-16.md", "Gripper diagnostics for the soft fingers tonight. #secret\n");
    const p = (await plan()) as Plan & { showing?: number; shortName?: string };
    expect(p.showing).toBe(0);
    expect(p.shortName).toBeUndefined();
  });

  it("still finds a note by a distinctive name beside a link that places nothing: a day, a note not made yet (sure bench review, 21 Nov)", async () => {
    put("Daily/2026-10-14.md", "Yesterday.\n");
    put(
      "Daily/2026-10-15.md",
      [
        "Robot arm build went slowly, continued from [[2026-10-14]].",
        "",
        "Robot arm build needs new screws, see [[Someday idea]] later.",
      ].join("\n"),
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to)).toEqual(["Robot arm build.md", "Robot arm build.md"]);
  });

  it("a nested tag's parents are the note's nearest folders, in order; a tag after a bracket is still a tag; an underscore name is found (Codex review, 21 Nov)", async () => {
    put("World/Research/Models.md", "---\nid: wm\n---\n\nModels.\n");
    put("Papers/深度学习.md", "---\nid: dl\n---\n\n深度学习。\n");
    put("Research/World_Models.md", "---\nid: wo\n---\n\nWorld models.\n");
    put(
      "Daily/2026-10-15.md",
      [
        "Reviewed the latest experiments today #research/world/models",
        "",
        "今天整理了新的实验结果（#research/深度学习）",
        "",
        "Reviewed the latest model experiments #research/world-models",
      ].join("\n"),
    );
    const p = await plan();
    expect(p.suggestions.map((s) => [s.text.slice(0, 12), s.to])).toEqual([
      ["Reviewed the", "Research/World_Models.md"],
    ]);
    expect(p.suggestions[0]?.text).toContain("#research/world-models");
  });

  it("a list of links, or a link to a note a private day cannot go to, leaves a distinctive name free (Codex recheck, 21 Nov)", async () => {
    put("Alpha.md", "---\nid: al\n---\n\nAlpha.\n");
    put("Beta.md", "---\nid: be\n---\n\nBeta.\n");
    put("Gamma.md", "---\nid: ga\n---\n\nGamma.\n");
    put("Private/Soft hand design.md", "---\nid: sh\n---\n\nThe soft hand.\n");
    put(
      "Daily/2026-10-15.md",
      "Robot arm build needs another revision after consulting [[Alpha]], [[Beta]] and [[Gamma]].\n",
    );
    put(
      "Daily/2026-10-16.md",
      "---\ntags: [secret]\n---\n\nSoft hand design needs another revision after discussing [[Gripper]] today.\n",
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to).sort()).toEqual([
      "Private/Soft hand design.md",
      "Robot arm build.md",
    ]);
  });

  it("asks when two notes are equally likely", async () => {
    put("Daily/2026-10-13.md", "Compared [[Gripper]] with [[Robot arm build]] for the demo.\n");
    const p = await plan();
    expect(p.suggestions).toEqual([]);
    expect(p.questions[0]?.choices.map((c) => c.to).sort()).toEqual([
      "Gripper.md",
      "Robot arm build.md",
    ]);
    // One short reason for the tie, as every item on the card gives one (review, 21 Nov).
    expect(p.questions[0]?.because).toBe("It links to [[Gripper]] and [[Robot arm build]]");
  });

  it("a narrower name wins: a name found only inside another found note's name is not suggested (review, 21 November 2026)", async () => {
    put("Soft robot arm.md", "---\nid: c1\n---\n\nThe arm itself.\n");
    put("soft robot arm gripper.md", "---\nid: c2\n---\n\nThe hand at its end.\n");
    put(
      "Daily/2026-10-15.md",
      "Tried the soft robot arm gripper on a cup and the soft robot arm gripper held it.\n",
    );
    const p = await plan();
    expect(p.questions).toEqual([]);
    expect(p.suggestions.map((s) => s.to)).toEqual(["soft robot arm gripper.md"]);
    expect(p.suggestions[0]?.also).toEqual([]);
    // Said on its own too, the wider note keeps its own mention.
    put(
      "Daily/2026-10-14.md",
      "The soft robot arm moved first; the soft robot arm gripper closed, then the soft robot arm gripper let go.\n",
    );
    const q = await plan();
    const fromAlone = [
      ...q.suggestions
        .filter((s) => s.from === "Daily/2026-10-14.md")
        .flatMap((s) => [s.to, ...s.also.map((a) => a.to)]),
      ...q.questions.flatMap((x) => x.choices.map((c) => c.to)),
    ];
    expect(fromAlone).toContain("Soft robot arm.md"); // A wider note found by its link takes its words too (Sonnet review).
    put("Daily/2026-10-13.md", "Set up [[soft robot arm gripper]] on the bench today.\n");
    const r = await plan();
    const fromLink = r.suggestions.filter((s) => s.from === "Daily/2026-10-13.md");
    expect(fromLink.map((s) => s.to)).toEqual(["soft robot arm gripper.md"]);
    expect(fromLink[0]?.also).toEqual([]);
  });

  it("never offers a done task: it has done its work in the day (review, 21 November 2026)", async () => {
    put(
      "Daily/2026-10-15.md",
      "- [x] Order new fingers for the [[Gripper]] project\n- [ ] Test the [[Robot arm build]] base\n",
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to)).toEqual(["Robot arm build.md"]);
  });

  it("a link is sure only when the passage shares three words with the note; else it is one by one (links round, 23 Nov)", async () => {
    put(
      "Tea/Oolong.md",
      "---\nid: t1\n---\n\nRoasted oolong from Wuyi, brewed in the small clay teapot, three short infusions.\n",
    );
    // Tacked on after unrelated text: shares no words with the note.
    put(
      "Daily/2026-10-15.md",
      "Need two more receipts for the expenses form by Friday. [[Oolong]]\n",
    );
    // About the note's own subject: roasted, wuyi, clay, teapot.
    put(
      "Daily/2026-10-16.md",
      "The roasted [[Oolong]] from Wuyi tasted flat in the new clay teapot, maybe too hot.\n",
    );
    type Sure = Plan & { suggestions: Array<{ oneByOne?: true }> };
    const p = (await plan()) as Sure;
    const by = (q: Sure, from: string) => q.suggestions.find((s) => s.from === from);
    expect(by(p, "Daily/2026-10-15.md")?.to).toBe("Tea/Oolong.md");
    expect(by(p, "Daily/2026-10-15.md")?.oneByOne).toBe(true);
    expect(by(p, "Daily/2026-10-16.md")?.to).toBe("Tea/Oolong.md");
    expect(by(p, "Daily/2026-10-16.md")?.oneByOne).toBeUndefined();
    // A tag beside the link makes it sure whatever the words.
    put(
      "Daily/2026-10-14.md",
      "Need two more receipts for the expenses form by Friday. [[Oolong]] #oolong\n",
    );
    const q = (await plan()) as Sure;
    expect(by(q, "Daily/2026-10-14.md")?.to).toBe("Tea/Oolong.md");
    expect(by(q, "Daily/2026-10-14.md")?.oneByOne).toBeUndefined();
  });

  it("asks when a bare link's title is the title of two notes; a folder, a heading or an alias names one (links round, 23 Nov)", async () => {
    put("Tea/福建行程.md", "---\nid: f1\n---\n\n武夷山看茶园。\n\n## 第二天\n\n岩茶。\n");
    put("Travel/福建行程.md", "---\nid: f2\n---\n\n厦门，鼓浪屿。\n");
    put("Travel/Fujian.md", "---\nid: f3\naliases: [福建]\n---\n\n地图。\n");
    put(
      "Daily/2026-10-16.md",
      "[[福建行程]]这周要订民宿了，厦门那晚只想要安静，靠近海边的话更好。\n",
    );
    put(
      "Daily/2026-10-15.md",
      "[[Travel/福建行程]]这周要订民宿了，厦门那晚只想要安静，靠近海边的话更好。\n",
    );
    put("Daily/2026-10-14.md", "[[福建行程#第二天]]的岩茶要早点订，武夷山那边的茶园周末人很多。\n");
    put("Places/福建.md", "---\nid: f4\n---\n\n笔记。\n");
    put("Daily/2026-10-13.md", "[[福建]]的地图打印出来了，厦门和泉州之间的高铁要提前看好时间。\n");
    const p = await plan();
    expect(p.questions.map((q) => q.choices.map((c) => c.to).sort())).toEqual([
      ["Tea/福建行程.md", "Travel/福建行程.md"],
    ]);
    const to = (from: string) => p.suggestions.find((s) => s.from === from)?.to;
    expect(to("Daily/2026-10-15.md")).toBe("Travel/福建行程.md");
    expect(to("Daily/2026-10-14.md")).toBe("Tea/福建行程.md");
    expect(to("Daily/2026-10-13.md")).toBe("Places/福建.md");
  });

  it("two shared words are not support, three are; [[Oolong.md]] ties like [[Oolong]] (Codex review, 23 Nov)", async () => {
    put(
      "Tea/Oolong.md",
      "---\nid: t1\n---\n\nRoasted oolong from Wuyi, brewed in the small clay teapot.\n",
    );
    put(
      "Daily/2026-10-16.md",
      "Need receipts for the expenses form, roasted and clay. [[Oolong]]\n",
    );
    put(
      "Daily/2026-10-15.md",
      "Need receipts for the expenses form, roasted and clay and teapot. [[Oolong]]\n",
    );
    type Sure = Plan & { suggestions: Array<{ oneByOne?: true }> };
    const p = (await plan()) as Sure;
    const by = (from: string) => p.suggestions.find((s) => s.from === from);
    expect(by("Daily/2026-10-16.md")?.oneByOne).toBe(true);
    expect(by("Daily/2026-10-15.md")?.to).toBe("Tea/Oolong.md");
    expect(by("Daily/2026-10-15.md")?.oneByOne).toBeUndefined();
    put("Travel/Oolong.md", "---\nid: t2\n---\n\nThe Oolong café in Taipei.\n");
    put("Daily/2026-10-14.md", "Roasted and clay and teapot, then the café: [[Oolong.md]]\n");
    put("Daily/2026-10-13.md", "Roasted and clay and teapot, then the café: [[Oolong.MD]]\n");
    const q = await plan();
    const ties = q.questions.map((x) =>
      x.choices
        .map((c) => c.to)
        .sort()
        .join(" "),
    );
    expect(
      ties.filter((t) => t === "Tea/Oolong.md Travel/Oolong.md").length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("a namesake that cannot take the passage changes nothing: no tie, and two links stay two (review, 23 Nov)", async () => {
    put(
      "Archive/Gripper.md",
      "---\nid: g9\ncreated_by: librarian\n---\n\nAn agent's gripper notes.\n",
    );
    put(
      "Daily/2026-10-16.md",
      "Tried the new soft fingers on [[Gripper]] today and the [[Robot arm build]] held the cup.\n",
    );
    const p = await plan();
    // Two links tie as before (no namesake counted towards a list of three).
    expect(p.questions[0]?.choices.map((c) => c.to).sort()).toEqual([
      "Gripper.md",
      "Robot arm build.md",
    ]);
  });

  it("link words, addresses and a long note's common words are not support (review, 23 Nov)", async () => {
    put(
      "Tea/茶席.md",
      `---\nid: c1\n---\n\n${"我们这个时候一直没有好好准备，就是觉得应该可以。".repeat(40)}\n\nRoasted oolong, clay teapot, Wuyi rock tea, https://www.example.com/tea\n`,
    );
    put(
      "Daily/2026-10-16.md",
      "周三的组会改到周四了，提前通知大家。[[茶席]]这个词我们一直没有用好，就是觉得应该可以。\n",
    );
    put(
      "Daily/2026-10-15.md",
      "Expenses form due Friday, see https://www.example.com/form and [[茶席|Wuyi rock tea]]\n",
    );
    type Sure = Plan & { suggestions: Array<{ oneByOne?: true }> };
    const p = (await plan()) as Sure;
    for (const day of ["Daily/2026-10-16.md", "Daily/2026-10-15.md"])
      expect(p.suggestions.find((s) => s.from === day)?.oneByOne).toBe(true);
  });

  it("never offers a private day's passage to a public note, but may to a private one", async () => {
    put(
      "Daily/2026-10-12.md",
      "---\ntags: [secret]\n---\n\nThought about [[Gripper]] and the money.\n\nWrote in [[Diary]] about it all again.\n",
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to)).toEqual(["Private/Diary.md"]);
    expect(p.suggestions[0]?.private).toBe(true);
  });

  it("offers a public day's passage to a private note, the filing itself private", async () => {
    put("Daily/2026-10-12.md", "Wrote in [[Diary]] about the long walk by the river.\n");
    const p = await plan();
    expect(p.suggestions[0]?.to).toBe("Private/Diary.md");
    expect(p.suggestions[0]?.private).toBe(true);
  });

  it("leaves out notes nobody may file into, and an agent's own note", async () => {
    put("Agent note.md", "---\nid: a1\ncreated_by: librarian\n---\n\nMade by an agent.\n");
    put(
      "Daily/2026-10-11.md",
      "See [[Agent note]] about the plan for the week.\n\nAnd [[2026-10-12]] was a long day.\n\nSee [[AGENTS]] for the rules again today.\n",
    );
    put("AGENTS.md", "Rules.\n");
    put("Daily/2026-10-12.md", "Nothing.\n");
    expect((await plan()).suggestions).toEqual([]);
  });

  it("skips a passage already shown in that note, and one whose id is written twice", async () => {
    put(
      "Daily/2026-10-10.md",
      "About [[Gripper]] and the cup, filed already. ^done\n\nMore about [[Gripper]] and its fingers ^twice\n\nAnd again on [[Gripper]] here ^twice\n",
    );
    put(
      "Gripper.md",
      "---\nid: g1\n---\n\nThe soft gripper project.\n\n![[Daily/2026-10-10#^done]]\n",
    );
    const p = await plan();
    expect(p.suggestions).toEqual([]);
    expect(p.repairs.map((r) => r.id)).toEqual(["twice", "twice"]);
  });

  it("looks back 30 days and says how many earlier days wait", async () => {
    put("Daily/2026-09-01.md", "Old note about [[Gripper]] from September.\n");
    put("Daily/2026-10-16.md", "New note about [[Gripper]] from today.\n");
    put("Daily/2026-10-17.md", "Tomorrow's note about [[Gripper]] is not read yet.\n");
    const p = await plan();
    expect(p.days).toEqual(["Daily/2026-10-16.md"]);
    expect(p.earlier).toBe(1);
    expect((await plan({ all: true })).days).toEqual([
      "Daily/2026-09-01.md",
      "Daily/2026-10-16.md",
    ]);
    expect((await plan({ day: "2026-09-01" })).suggestions).toHaveLength(1);
  });

  it("does not touch a section headed Echoes from your daily notes that the user wrote", async () => {
    put(
      "Gripper.md",
      "---\nid: g1\n---\n\nThe project.\n\n## Echoes from your daily notes\n\nMy own words here.\n",
    );
    put("Daily/2026-10-16.md", "Tried the new fingers on [[Gripper]] today.\n");
    expect((await plan()).suggestions).toEqual([]);
  });
});

describe("filing by meaning in the plan (docs/filing-meaning-plan.md, section 2)", () => {
  const LONG =
    "Spent the afternoon working out why the left finger keeps sliding off the glass jar even with more pressure; the surface may just be too smooth for the silicone we cast.";
  const planWith = async (meaning: FilingMeaning) => {
    await plan(); // indexes the vault
    return planFiling(
      {
        index: ctx.index(),
        writer: ctx.writer(),
        policy: readPolicy(ctx.vault()),
        store: filingStore(ctx),
        meaning,
      },
      { today: "2026-10-16", now: NOW, lookBack: 7 },
    );
  };
  const fake = (
    found: { path: string; score: number; line?: number }[] | undefined,
    seen: string[][] = [],
  ): FilingMeaning => ({
    candidates: (_text, skip) => {
      seen.push([...skip]);
      // The finder always says where in the note its closest piece is.
      return found?.map((f) => ({ line: 1, ...f }));
    },
    on: (lang) => lang === "en",
    cut: (lang) => (lang === "en" ? { version: "t", cutoff: 0.5, margin: 0.05 } : undefined),
    complete: () => true,
  });

  it("offers a Maybe when links, tags and names find nothing, kept out of File all", async () => {
    put("Daily/2026-10-16.md", `${LONG}\n`);
    const seen: string[][] = [];
    const p = await planWith(
      fake(
        [
          { path: "Gripper.md", score: 0.7 },
          { path: "Robot arm build.md", score: 0.5 },
        ],
        seen,
      ),
    );
    expect(p.suggestions.map((s) => [s.to, s.because, s.maybe])).toEqual([
      ["Gripper.md", MAYBE_BECAUSE, true],
    ]);
    expect(p.shown[0]?.byMeaning).toBe(true);
    // The finder is told to leave out every note that can never take it: the day itself.
    expect(seen[0]).toContain("Daily/2026-10-16.md");
    expect(seen[0]).not.toContain("Gripper.md");
  });

  it("offers nothing when the two are close, the vectors are not read, the language is off, or the passage is short", async () => {
    put("Daily/2026-10-16.md", `${LONG}\n\nA short line about the jar.\n`);
    const close = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7 },
        { path: "Robot arm build.md", score: 0.68 },
      ]),
    );
    expect(close.suggestions).toEqual([]);
    expect((await planWith(fake(undefined))).suggestions).toEqual([]);
    put(
      "Daily/2026-10-16.md",
      `${"今天又试了一次新的手指，玻璃罐还是滑下去了，可能是硅胶的表面太光滑了".repeat(2)}\n`,
    );
    const zh = await planWith(
      fake([
        { path: "Gripper.md", score: 0.9 },
        { path: "Robot arm build.md", score: 0.1 },
      ]),
    );
    expect(zh.suggestions).toEqual([]);
  });

  it("a candidate this passage may not go to is not the second either: the margin is of what is left", async () => {
    // A capture still in Inbox can never take a filing, whatever the finder returns.
    put("Inbox/Clip.md", "A clipped page about jars.\n");
    put("Daily/2026-10-16.md", `${LONG}\n`);
    const p = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7 },
        { path: "Inbox/Clip.md", score: 0.69 },
        { path: "Robot arm build.md", score: 0.3 },
      ]),
    );
    expect(p.suggestions.map((s) => s.to)).toEqual(["Gripper.md"]);
  });

  it("a private capture still in Private/Inbox never takes a filing either, even from a private day (Codex review, 21 Nov)", async () => {
    put("Private/Inbox/Jar clip notes.md", "A clipped page about jars, kept private.\n");
    put("Private/Inbox/Lid clip notes.md", "A clipped page about lids, kept private.\n");
    // A folder spelt in lower case is the same Inbox (the Mac's disk ignores case).
    put("inbox/Pan clip notes.md", "A clipped page about pans.\n");
    put("Daily/2026-10-15.md", "Read [[Pan clip notes]] again tonight and liked the pans.\n");
    // The same kind of note out of the Inbox takes it: only the folder decides.
    put("Private/Jar notes.md", "My own notes about jars.\n");
    put(
      "Daily/2026-10-16.md",
      "---\ntags: [secret]\n---\n\nRead [[Jar clip notes]] again tonight and liked the lids.\n\nRead [[Lid clip notes]] again tonight and liked the jars.\n\nRead [[Jar notes]] again tonight and liked the lids.\n",
    );
    const p = await plan();
    expect(p.suggestions.map((s) => s.to)).toEqual(["Private/Jar notes.md"]);
  });

  it("quotes the start of the closest passage in the note, read from the note as it is now", async () => {
    put("Daily/2026-10-16.md", `${LONG}\n`);
    const p = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7, line: 7 },
        { path: "Robot arm build.md", score: 0.3 },
      ]),
    );
    expect(p.suggestions[0]?.evidence).toBe("The soft gripper project.");
    expect(evidenceAt("---\nid: x\n---\n\n# T\n\nWords here.\n", 1)).toBe("Words here.");
    expect(evidenceAt("Short.\n", 9)).toBeUndefined();
    expect(evidenceAt(`${"word ".repeat(40)}\n`, 1)?.endsWith("…")).toBe(true);
  });

  it("at most five Maybes a card", async () => {
    const days = Array.from({ length: MAYBES_PER_CARD + 2 }, (_, i) => i);
    for (const i of days)
      put(`Daily/2026-10-${String(10 + i).padStart(2, "0")}.md`, `${LONG} Day ${i}.\n`);
    const p = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7 },
        { path: "Robot arm build.md", score: 0.3 },
      ]),
    );
    // The newest days first: today's and the days nearest it.
    expect(p.suggestions.filter((s) => s.maybe).map((s) => s.day)).toEqual([
      "2026-10-16",
      "2026-10-15",
      "2026-10-14",
      "2026-10-13",
      "2026-10-12",
    ]);
  });

  it("no Maybe for a passage links, tags or names place, even where it cannot go now, nor a second home once filed", async () => {
    // It names Gripper by a link, and is already shown there: nothing more by meaning.
    put("Jars.md", "Notes about jars and lids.\n");
    put("Daily/2026-10-16.md", `${LONG} See [[Gripper]]. ^p1\n`);
    put("Gripper.md", `${read("Gripper.md")}\n![[Daily/2026-10-16#^p1]]\n`);
    const linked = await planWith(
      fake([
        { path: "Robot arm build.md", score: 0.7 },
        { path: "Jars.md", score: 0.3 },
      ]),
    );
    expect(linked.suggestions).toEqual([]);
    // Shown in a note by meaning already (embedded there): not offered a second home.
    put("Daily/2026-10-16.md", `${LONG} ^p1\n`);
    const shownThere = await planWith(
      fake([
        { path: "Robot arm build.md", score: 0.7 },
        { path: "Jars.md", score: 0.3 },
      ]),
    );
    expect(shownThere.suggestions).toEqual([]);
  });

  it("a link to a note that can never take a filing (a daily note) places nothing: meaning still looks", async () => {
    put("Daily/2026-10-10.md", "An earlier day.\n");
    put("Daily/2026-10-16.md", `${LONG} As I wrote in [[2026-10-10]].\n`);
    const p = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7 },
        { path: "Robot arm build.md", score: 0.3 },
      ]),
    );
    expect(p.suggestions.map((s) => s.to)).toEqual(["Gripper.md"]);
  });

  it("a note this passage was left out of by the user is left out before the finder's shortlist, not after", async () => {
    put("Daily/2026-10-16.md", `${LONG} ^p1\n`);
    await plan();
    filingStore(ctx).setPair({
      day: "Daily/2026-10-16.md",
      passage: "^p1",
      dest: destKey(ctx.index(), "Gripper.md"),
      state: "kept",
      at: NOW,
      shape: shapeOf(LONG),
    });
    const seen: string[][] = [];
    await planWith(
      fake(
        [
          { path: "Robot arm build.md", score: 0.7 },
          { path: "Jars.md", score: 0.3 },
        ],
        seen,
      ),
    );
    expect(seen[0]).toContain("Gripper.md");
  });

  it("the direction is the passage's language into the best note's: a direction left off offers nothing", async () => {
    put("夹爪.md", "软夹爪的项目，硅胶手指和玻璃罐的抓取实验记录。\n");
    put("Daily/2026-10-16.md", `${LONG}\n`);
    const intoEnglishOnly: FilingMeaning = {
      ...fake([]),
      candidates: () => [
        { path: "夹爪.md", score: 0.7, line: 1 },
        { path: "Robot arm build.md", score: 0.3, line: 1 },
      ],
      cut: (lang, into) =>
        lang === "en" && into === "en" ? { version: "t", cutoff: 0.5, margin: 0.05 } : undefined,
    };
    expect((await planWith(intoEnglishOnly)).suggestions).toEqual([]);
    const both: FilingMeaning = {
      ...intoEnglishOnly,
      cut: () => ({ version: "t", cutoff: 0.5, margin: 0.05 }),
    };
    expect((await planWith(both)).suggestions.map((s) => s.to)).toEqual(["夹爪.md"]);
  });

  it("a Maybe with no evidence to quote, or whose note changed since meaning read it, is not offered", async () => {
    put("Daily/2026-10-16.md", `${LONG}\n`);
    const none = await planWith(
      fake([
        { path: "Gripper.md", score: 0.7, line: 999 },
        { path: "Robot arm build.md", score: 0.3 },
      ]),
    );
    expect(none.suggestions).toEqual([]);
    const changed = await planWith({
      ...fake([]),
      candidates: () => [
        { path: "Gripper.md", score: 0.7, line: 7, noteHash: "not this text" },
        { path: "Robot arm build.md", score: 0.3, line: 1 },
      ],
    });
    expect(changed.suggestions).toEqual([]);
  });
});
