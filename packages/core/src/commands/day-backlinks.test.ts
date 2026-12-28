// On a day's page a task is in To do or in Backlinks, never both and never neither (the user,
// 17 December 2026: "leave tasks already in To do out of Backlinks").
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let ctx: Context;

async function run(name: string, input: Record<string, unknown>) {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no ${name} command`);
  return command.run(ctx, command.input.parse(input));
}
type Links = {
  backlinks: { from: string; line: number }[];
  backlinkCount: number;
  inTodo?: number;
};
const linksOf = async (note: string, limit?: number) =>
  (await run("links", { note, withoutTodo: true, ...(limit ? { limit } : {}) })) as Links;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-day-links-"));
  const vault = join(dir, "vault");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  };
  put("pompom.yaml", "version: 1\n");
  put("Daily/2026-12-17.md", "Quiet.\n");
  put("Daily/2026-12-18.md", "Friday.\n");
  put(
    "House.md",
    [
      "- [ ] Pay the rent [[Daily/2026-12-17]]",
      "- [x] Water the fern [[Daily/2026-12-17]]",
      "- [ ] 10:00 Bins [[Daily/2026-12-17]] 🔁 every Thursday · r84md5 · 2026-12-17",
      "- [ ] Paint [[Daily/2026-12-18]] as said on [[Daily/2026-12-17]]",
      "",
      "We agreed it on [[Daily/2026-12-17]].",
      "",
    ].join("\n"),
  );
  put("Other.md", "Seen [[Daily/2026-12-17]].\n");
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: Date.UTC(2026, 11, 17, 9) });
});
afterEach(() => {
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

it("leaves out the open tasks due that day, counts them, and keeps the rest", async () => {
  const r = await linksOf("Daily/2026-12-17");
  // The done task is off the card, and the one due on the 18th only mentions this day.
  expect(r.backlinks.map((b) => `${b.from}:${b.line}`)).toEqual([
    "House.md:2",
    "House.md:4",
    "House.md:6",
    "Other.md:1",
  ]);
  expect(r).toMatchObject({ backlinkCount: 4, inTodo: 2 });
});

it("has each of those tasks on that day's card, and none of the ones kept", async () => {
  const card = (await run("today", { date: "2026-12-17" })) as Record<
    string,
    { path: string; line: number }[]
  >;
  const listed = ["today", "timed", "missed"].flatMap((k) => card[k] ?? []);
  const onCard = listed.map((t) => `${t.path}:${t.line}`).sort();
  expect(onCard).toEqual(["House.md:1", "House.md:3"]);
  // What the links leave out is what the card lists, and nothing else.
  const of = (r: Links) => r.backlinks.map((b) => `${b.from}:${b.line}`);
  const all = of((await run("links", { note: "Daily/2026-12-17" })) as Links);
  const kept = of(await linksOf("Daily/2026-12-17"));
  expect(all.filter((l) => !kept.includes(l)).sort()).toEqual(onCard);
});

it("a short page still fills with the links that stay", async () => {
  const r = await linksOf("Daily/2026-12-17", 2);
  expect(r.backlinks.map((b) => b.line)).toEqual([2, 4]);
  expect(r.backlinkCount).toBe(4);
});

it("the other day has its own task in To do, and a plain note leaves nothing out", async () => {
  expect(await linksOf("Daily/2026-12-18")).toMatchObject({ backlinks: [], inTodo: 1 });
  expect((await linksOf("Other")).inTodo).toBeUndefined();
});

it("where no To do card is asked for, every link stays: the Note screen, the terminal, agents", async () => {
  const r = (await run("links", { note: "Daily/2026-12-17" })) as Links;
  expect(r).toMatchObject({ backlinkCount: 6 });
  expect(r.inTodo).toBeUndefined();
});

it("a Markdown link, two links on a line and one on a line under it leave with their task, counted once", async () => {
  const day = "Daily/2026-12-19";
  for (const [path, text] of [
    ["Daily/2026-12-19.md", "Saturday.\n"],
    ["A md.md", "- [ ] Pay [Saturday](Daily/2026-12-19.md)\n"],
    ["B two.md", "- [ ] Pay [Saturday](Daily/2026-12-19.md) [[Daily/2026-12-19]]\n"],
    ["C under.md", "- [ ] Rent [[Daily/2026-12-19]]\n  See [[Daily/2026-12-19|Saturday]] too\n"],
    ["D plain.md", "Seen [[Daily/2026-12-19]].\n"],
  ] as const)
    writeFileSync(join(dir, "vault", path), text);
  ctx.close();
  ctx = new Context({ vault: join(dir, "vault"), cacheDir: join(dir, "cache2") });
  for (const limit of [1, undefined]) {
    const r = await linksOf(day, limit);
    expect(r.backlinks.map((b) => b.from)).toEqual(["D plain.md"]);
    expect(r).toMatchObject({ backlinkCount: 1, inTodo: 3 });
  }
});

it("a heading under a task stays; a task shown as an echo is counted once, as an echo", async () => {
  const put = (path: string, text: string) => writeFileSync(join(dir, "vault", path), text);
  put("Daily/2026-12-20.md", "Sunday.\n\n![[Daily/2026-12-16#^rent1]]\n");
  put("Daily/2026-12-16.md", "- [ ] Pay [[Daily/2026-12-20]] ^rent1\n");
  put(
    "E head.md",
    "- [ ] Rent [[Daily/2026-12-20]]\n\n## Agenda for [[Daily/2026-12-20|Sunday]]\n",
  );
  ctx.close();
  ctx = new Context({ vault: join(dir, "vault"), cacheDir: join(dir, "cache2") });
  const r = await linksOf("Daily/2026-12-20");
  expect(r.backlinks.map((b) => `${b.from}:${b.line}`)).toEqual(["E head.md:3"]);
  expect(r).toMatchObject({ backlinkCount: 1, inTodo: 1, echoed: 1 });
});

it("keeps a paragraph of its own after a task due that day (an outside review, 18 December 2026)", async () => {
  // Under a rule, a blank line, a table and code: none is the task's own words.
  const under = ["***", "- - -", "", "```\ncode\n```", "| a |\n| --- |\n| b |\n"];
  const task = "- [ ] Pay the plumber [[Daily/2026-12-19]]";
  const paths = under.map((_, i) => `After ${i}.md`);
  for (const [i, u] of under.entries())
    writeFileSync(
      join(dir, "vault", `After ${i}.md`),
      `${task}\n${u}\nThe minutes are in [[Daily/2026-12-19]].\n`,
    );
  writeFileSync(join(dir, "vault/Under.md"), `${task}\n  and again [[Daily/2026-12-19]]\n`);
  writeFileSync(join(dir, "vault/Daily/2026-12-19.md"), "Saturday.\n");
  ctx.close();
  ctx = new Context({
    vault: join(dir, "vault"),
    cacheDir: join(dir, "cache-2"),
    now: Date.UTC(2026, 11, 17, 9),
  });
  const r = await linksOf("Daily/2026-12-19");
  expect(r.backlinks.map((b) => b.from)).toEqual(paths);
  expect(r.inTodo).toBe(6);
});
