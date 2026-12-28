// The example notes (docs/examples-day0-plan.md, step 1): ticked tasks and plain undated list items
// in an ordinary note, as the examples hold, reach nothing that counts or reminds: To do (today,
// overdue, at a time, ahead, later, missed), the morning notice's count of earlier days, reminders
// and notifications, filing's daily notes and its earlier-days count, and the month's dots. A daily
// note beside them is the control: the same collectors do see its open tasks.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Context } from "../commands/context.ts";
import { dailyList } from "../commands/file-commands.ts";
import { todayCommand } from "../commands/task-commands.ts";
import { dailyNotes } from "../filing/plan.ts";
import { runForClient } from "../privacy/egress.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { Records } from "../write/records.ts";
import { type Approved, checkReminders, dueAt, reminders, untimedOn } from "./reminders.ts";

const DAY = "2026-10-08";
let dir: string;
let root: string;
let index: SearchIndex;
let records: Records;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

const EXAMPLE = [
  "An example from Pompom",
  "",
  "# Bread",
  "",
  "- [x] Feed the starter",
  "- [x] 09:00 Mix the dough",
  "- [x] Bake at 230 °C, then [[Examples/Cooling]]",
  "- [X] 烤面包",
  "",
  "- Flour, water, salt",
  "- 09:30 Shape the loaf",
  "* Plain item with a [[Examples/Starter]] link",
  "1. A numbered step",
  "",
].join("\n");

beforeEach(() => {
  process.env.TZ = "Europe/Dublin";
  dir = mkdtempSync(join(tmpdir(), "pompom-examples-quiet-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nid: x5kv4c1t0k2zzzzz\n");
  put("Examples/Bread.md", EXAMPLE);
  put("Examples/Starter.md", "An example from Pompom\n\n- [x] Keep it warm\n- Rye or wheat\n");
  put("Examples/Cooling.md", "An example from Pompom\n\nWait an hour.\n");
  // The control: a daily note's own open tasks, one earlier and one today.
  put("Daily/2026-10-07.md", "- [ ] Earlier untimed\n");
  put("Daily/2026-10-08.md", "- [ ] Today untimed\n- [ ] 10:00 Today timed\n");
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  records = new Records(join(dir, "cache"));
});

afterEach(() => {
  index.close();
  records.close();
  rmSync(dir, { recursive: true, force: true });
});

const fromExamples = (paths: readonly string[]) => paths.filter((p) => p.startsWith("Examples/"));

test("ticked tasks and undated items in an example reach no list, count, reminder or calendar", async () => {
  const now = dueAt(DAY, "12:00");
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), now, client: "browser" });
  type T = { path: string };
  let lists: Record<string, unknown>;
  let month: { days: string[] };
  try {
    lists = (await runForClient(todayCommand, ctx, todayCommand.input.parse({ ahead: 14 })))
      .output as Record<string, unknown>;
    month = (await runForClient(dailyList, ctx, dailyList.input.parse({ month: "2026-10" })))
      .output as { days: string[] };
  } finally {
    ctx.close();
  }
  // To do: every list, as Today asks for it.
  const listed = ["missed", "today", "overdue", "timed", "ahead", "later"].flatMap((k) =>
    ((lists[k] as T[] | undefined) ?? []).map((t) => t.path),
  );
  expect(fromExamples(listed)).toEqual([]);
  expect(listed).toEqual(expect.arrayContaining(["Daily/2026-10-07.md", "Daily/2026-10-08.md"]));

  // The morning notice's tasks and its count of open tasks from earlier days.
  const untimed = untimedOn(new Vault(root), index, DAY);
  expect(fromExamples(untimed.tasks.map((t) => t.path))).toEqual([]);
  expect(untimed.tasks.map((t) => t.path)).toEqual(["Daily/2026-10-08.md"]);
  expect(untimed.earlier).toBe(1);

  // Reminders, and a whole check with the morning notice: nothing from the examples is claimed
  // or sent.
  const found = reminders(new Vault(root), index, "Europe/Dublin");
  expect(fromExamples(found.map((r) => r.task.path))).toEqual([]);
  expect(found.map((r) => r.task.path)).toEqual(["Daily/2026-10-08.md"]);
  const sent: Approved[] = [];
  const claimed: string[] = [];
  await checkReminders({
    vault: new Vault(root),
    index,
    records,
    now: dueAt(DAY, "08:00"),
    notify: true,
    deliver: (a) => void sent.push(a),
    claimed: (p) => void claimed.push(...p),
    zone: "Europe/Dublin",
  });
  await checkReminders({
    vault: new Vault(root),
    index,
    records,
    now,
    notify: true,
    deliver: (a) => void sent.push(a),
    claimed: (p) => void claimed.push(...p),
    zone: "Europe/Dublin",
    morningNotice: "09:00",
  });
  expect(fromExamples(claimed)).toEqual([]);
  expect(sent.map((a) => `${a.title} ${a.body}`).join("\n")).not.toMatch(
    /starter|dough|230|烤面包|Flour|Shape|Plain item|numbered|warm|Rye/i,
  );

  // Filing's daily notes and its earlier-days count (the backlog line) read the Daily folder only.
  const days = dailyNotes(index, DAY, "2026-10-08");
  expect(fromExamples(days.days)).toEqual([]);
  expect(days).toEqual({ days: ["Daily/2026-10-08.md"], earlier: 1 });

  // The month's dots: days with a daily note, nothing else.
  expect(month.days).toEqual(["2026-10-07", "2026-10-08"]);
});
