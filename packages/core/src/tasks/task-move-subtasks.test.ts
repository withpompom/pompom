import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { changeUndo } from "../commands/file-commands.ts";
import { taskMove, taskMoveAll } from "../commands/task-commands.ts";
import { sha256 } from "../write/records.ts";
import { checkReminders, dueAt, reminderKeys, subKey } from "./reminders.ts";
import { MOVE_LIMIT, moveTask, moveTasks, type TaskDeps } from "./task-writes.ts";
import { readTasks } from "./tasks.ts";

let dir: string;
let root: string;
let ctx: Context;
const source = "Daily/2026-10-08.md";
const target = "Daily/2026-10-09.md";
const to = "2026-10-09";
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");
const request = (line: number, path = source) => ({
  path,
  line,
  hash: sha256(Buffer.from(read(path))),
});
const deps = (): TaskDeps => ({
  vault: ctx.vault(),
  index: ctx.index(),
  writer: ctx.writer(),
  restricted: false,
  carryLinks: true,
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-subtasks-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put(target, "# 2026-10-09\n\n- [ ] Already here\n  - [ ] Its child\n\n## Words\n\nKeep these.\n");
  ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
});
afterEach(() => {
  vi.restoreAllMocks();
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

test("descendant anchors, cross-links and a referring source compose into one change", () => {
  const other = "Daily/2026-10-07.md";
  put(source, "- [ ] First\n  - [ ] Child ^child\n  See [[Daily/2026-10-07#^other]].\n");
  put(other, "- [ ] Second ^other\n  See [[Daily/2026-10-08#^child]].\n");
  put("Ref.md", "![[Daily/2026-10-08#^child]]\n");
  const paths = [source, other, target, "Ref.md"];
  const before = paths.map(read);
  const d = deps();
  const r = moveTasks(d, { tasks: [request(1), request(1, other)], to });
  expect(r).toMatchObject({ moved: 2, left: [] });
  expect(read(target)).toContain("[[Daily/2026-10-09#^other]]");
  expect(read(target)).toContain("[[Daily/2026-10-09#^child]]");
  expect(read("Ref.md")).toBe("![[Daily/2026-10-09#^child]]\n");
  const files = d.writer.changeInfo(r.change as number)?.files ?? [];
  expect(new Set(files.map((f) => f.path)).size).toBe(4);
  expect(files).toHaveLength(4);
  d.writer.undoChange(r.change as number, "you");
  expect(paths.map(read)).toEqual(before);
});

test("an in-place date edit in the destination joins the same write as incoming children", () => {
  put(source, "- [ ] Incoming\n  - [ ] Child\n");
  put("Daily/2026-10-10.md", "");
  put(target, "- [ ] Own [[Daily/2026-10-10]]\n  - [ ] Own child\n");
  const d = deps();
  const r = moveTasks(d, { tasks: [request(1), request(1, target)], to });
  expect(r).toMatchObject({ moved: 2, left: [] });
  expect(read(target)).toBe("- [ ] Own\n  - [ ] Own child\n- [ ] Incoming\n  - [ ] Child\n");
  expect(d.writer.changeInfo(r.change as number)?.files).toHaveLength(2);
});

test.each(["\n", "\r\n"])(
  "subtrees create a day and undo restores exact bytes with %j endings",
  (nl) => {
    const text = ["- [ ] Parent", "  - [ ] 孩子", "    - [x] Done"].join(nl);
    put(source, text);
    const d = deps();
    const r = moveTask(d, { ...request(1), to: "2026-10-21" });
    expect(read("Daily/2026-10-21.md")).toContain("- [ ] Parent\n  - [ ] 孩子\n    - [x] Done\n");
    d.writer.undoChange(r.change as number, "you");
    expect(read(source)).toBe(text);
    expect(() => read("Daily/2026-10-21.md")).toThrow();
  },
);

test("numbered destinations count roots and keep nested indentation", () => {
  put(source, "- [ ] First\n  - [ ] Child\n- [ ] Second\n  - [ ] Child two\n");
  put(target, "8. [ ] Existing\n   - [ ] Nested\n");
  const r = moveTasks(deps(), { tasks: [request(1), request(3)], to });
  expect(r).toMatchObject({ moved: 2, left: [] });
  expect(read(target)).toBe(
    "8. [ ] Existing\n   - [ ] Nested\n9. [ ] First\n   - [ ] Child\n10. [ ] Second\n    - [ ] Child two\n",
  );
});

test.each([source, target, "Ref.md"])("a changed %s refuses the whole journal write", (path) => {
  put(source, "- [ ] Parent\n  - [ ] Child ^child\n");
  put("Ref.md", "![[Daily/2026-10-08#^child]]\n");
  const d = deps();
  const before = [source, target, "Ref.md"].map(read);
  const change = d.writer.change.bind(d.writer);
  vi.spyOn(d.writer, "change").mockImplementationOnce((o) => {
    put(path, `${read(path)}Changed outside.\n`);
    return change(o);
  });
  expect(() => moveTask(d, { ...request(1), to })).toThrow(/changed|conflict/i);
  for (const [i, p] of [source, target, "Ref.md"].entries())
    expect(read(p)).toBe(before[i] + (p === path ? "Changed outside.\n" : ""));
});

test("a descendant id collision leaves the whole subtree but an independent task moves", () => {
  put(source, "- [ ] Parent\n  - [ ] Child ^same\n- [ ] Safe\n");
  put(target, "- [ ] Already ^same\n");
  const r = moveTasks(deps(), { tasks: [request(1), request(3)], to });
  expect(r.moved).toBe(1);
  expect(r.left).toEqual([
    { path: source, line: 1, reason: expect.stringMatching(/already has a block/) },
  ]);
  expect(read(source)).toBe("- [ ] Parent\n  - [ ] Child ^same\n");
});

test("checkbox text inside a fence is never a selected task", () => {
  put(source, "- [ ] Parent\n\n  ```\n  - [ ] Example\n  ```\n");
  const before = read(target);
  expect(() => moveTasks(deps(), { tasks: [request(1), request(4)], to })).toThrow(/no task/);
  expect(read(target)).toBe(before);
});

test.each([true, false])(
  "a later-dated descendant refuses its parent, with its day present: %s",
  (present) => {
    put(source, "- [ ] Parent\n  - [ ] Child [[Daily/2026-10-10]]\n- [ ] Safe\n");
    if (present) put("Daily/2026-10-10.md", "");
    const r = moveTasks(deps(), { tasks: [request(1), request(3)], to });
    expect(r).toMatchObject({
      moved: 1,
      left: [{ line: 1, reason: expect.stringMatching(/later day/) }],
    });
    expect(read(source)).toContain("- [ ] Parent\n  - [ ] Child [[Daily/2026-10-10]]");
  },
);

test("restricted descendant ids refuse before hidden backlinks are examined", () => {
  put(source, "- [ ] Parent\n  - [ ] Child ^child\n");
  const d = { ...deps(), restricted: true };
  const first = moveTasks(d, { tasks: [request(1)], to });
  put("Private/Hidden.md", "![[Daily/2026-10-08#^child]]\n");
  d.index.sync();
  expect(moveTasks(d, { tasks: [request(1)], to })).toEqual(first);
  expect(first).toMatchObject({ moved: 0, left: [{ reason: expect.stringMatching(/block id/) }] });
});

test("private tags anywhere under a parent ask before the words move, and keep them until answered", () => {
  put(source, "- [ ] Parent\n  - [ ] Child #health\n");
  const before = read(target);
  // Private I21: the move asks (the day it leaves is no longer private) instead of refusing.
  expect(() => moveTask(deps(), { ...request(1), to })).toThrow(/no longer private/);
  expect(read(target)).toBe(before);
});

test("a move that would turn a rule into unreadable properties refuses", () => {
  put(source, "- [ ] Parent\n---\n");
  const before = read(target);
  expect(() => moveTask(deps(), { ...request(1), to })).toThrow(/privacy/);
  expect(read(source)).toBe("- [ ] Parent\n---\n");
  expect(read(target)).toBe(before);
});

test("task undo refuses after the Private policy changes", async () => {
  put(source, "- [ ] Parent\n  - [ ] Child #later-private\n");
  const r = moveTask(deps(), { ...request(1), to });
  const after = read(target);
  put("pompom.yaml", "version: 1\nprivate_tags: [health, later-private]\n");
  await expect(async () =>
    changeUndo.run(ctx, changeUndo.input.parse({ id: r.change })),
  ).rejects.toThrow(/Private settings changed/);
  expect(read(target)).toBe(after);
  expect(taskMove.clients).toEqual(["cli", "browser"]);
  expect(taskMoveAll.clients).toEqual(["cli", "browser"]);
});

test("moving a parent retires every child's reminder and earlier notice, including snoozes", async () => {
  const text = "- [ ] Parent\n  - [ ] 09:30 Child (@2026-10-08 09:00)\n  - [ ] 10:00 Other\n";
  put(source, text);
  const d = deps();
  const tasks = readTasks(source, text);
  const keys = reminderKeys(source, text, tasks);
  const child = tasks[1] as (typeof tasks)[number];
  const base = keys.get(child) as string;
  const notice = subKey(base, "notice", "2026-10-08 09:00");
  const other = keys.get(tasks[2] as (typeof tasks)[number]) as string;
  for (const [key, state] of [
    [base, "snoozed"],
    [notice, "missed"],
    [other, "held"],
  ] as const)
    d.writer.records.claimReminder({
      key,
      state,
      at: 1,
      path: source,
      day: "2026-10-08",
      time: "09:30",
    });
  const retract = vi.fn();
  const r = moveTask({ ...d, retract }, { ...request(1), to });
  expect(retract).toHaveBeenCalledWith(expect.arrayContaining([base, notice, other]));
  for (const key of [base, notice, other])
    expect(d.writer.records.reminderStates().get(key)?.state).toBe("answered");
  d.writer.undoChange(r.change as number, "you");
  d.index.sync();
  const deliver = vi.fn();
  await checkReminders({
    vault: d.vault,
    index: d.index,
    records: d.writer.records,
    vaultId: "subtasks",
    now: dueAt("2026-10-08", "09:30"),
    notify: true,
    deliver,
  });
  expect(deliver).not.toHaveBeenCalled();
});

test.each([[[1, 2, 3]], [[3, 2, 1]], [[2, 1, 2]]])(
  "a selected parent carries three levels once: %j",
  (selection) => {
    const text = "- [ ] Parent\n  - [ ] 孩子\n    - [x] Done grandchild\n- [ ] Stays\n";
    put(source, text);
    const before = read(target);
    const d = deps();
    const r = moveTasks(d, { tasks: selection.map((line) => request(line)), to });
    expect(r).toMatchObject({ moved: new Set(selection).size, left: [] });
    expect(read(source)).toBe("- [ ] Stays\n");
    expect(read(target)).toBe(
      before.replace(
        "\n## Words",
        "- [ ] Parent\n  - [ ] 孩子\n    - [x] Done grandchild\n\n## Words",
      ),
    );
    expect(d.writer.changeInfo(r.change as number)?.files).toHaveLength(2);
    d.writer.undoChange(r.change as number, "you");
    expect(read(source)).toBe(text);
    expect(read(target)).toBe(before);
  },
);

test.each([" ", "x"])("a child becomes top level while its %s parent stays", (checked) => {
  const text = `- [${checked}] Parent\n  - [ ] Child\n    - [ ] Grandchild\n  - [ ] Sibling\n`;
  put(source, text);
  const r = moveTask(deps(), { ...request(2), to });
  expect(r.to).toBe(target);
  expect(read(source)).toBe(`- [${checked}] Parent\n  - [ ] Sibling\n`);
  expect(read(target)).toContain("\n- [ ] Child\n  - [ ] Grandchild\n");
});

test("a done parent carries separated children, descriptions and fenced text unchanged", () => {
  const text =
    "- [x] Parent\n\n  Details 中文\n\n  - [ ] First\n\n  A paragraph\n\n  - [ ] Second\n\n  ```text\n  - [ ] Not a task\n  ```\n\n- [ ] Outside\n";
  put(source, text);
  moveTask(deps(), { ...request(1), to });
  expect(read(source)).toBe("- [ ] Outside\n");
  expect(read(target)).toContain(text.slice(0, text.indexOf("\n\n- [ ] Outside")));
});

test("bulk moves the open children of a done parent without moving their parent", () => {
  put(
    source,
    "- [x] Done parent\n  - [ ] First\n    - [x] Finished\n\n  Details\n\n  - [ ] Second\n",
  );
  const tasks = readTasks(source, read(source))
    .filter((t) => !t.done)
    .map((t) => request(t.line));
  const r = moveTasks(deps(), { tasks, to });
  expect(r).toMatchObject({ moved: 2, left: [] });
  expect(read(source)).toBe("- [x] Done parent\n\n  Details\n");
  expect(read(target)).toContain("- [ ] First\n  - [x] Finished\n- [ ] Second\n");
});

test("tabs promote exactly, while mixed indentation refuses without writing", () => {
  put(source, "- [ ] Parent\n\t- [ ] Child\n\t\t- [ ] Grandchild\n");
  const d = deps();
  const r = moveTask(d, { ...request(2), to });
  expect(read(target)).toContain("- [ ] Child\n\t- [ ] Grandchild\n");
  d.writer.undoChange(r.change as number, "you");
  put(source, "- [ ] Parent\n\t- [ ] Child\n    continued\n");
  const before = read(target);
  expect(() => moveTask(d, { ...request(2), to })).toThrow(/indent is mixed|read differently/);
  expect(read(target)).toBe(before);
});

test("the daily note's nested tasks are a no-op alongside incoming tasks", () => {
  put(source, "- [ ] Incoming\n  - [ ] Child\n");
  // A link that names no day. (A link to a daily note's path dates a task even before that note is
  // made, docs/recurring-tasks-plan.md section 3, so it would be a real move.)
  put(target, read(target).replace("Its child", "Its child [[Notes/Elsewhere]]"));
  const d = deps();
  const own = [request(3, target), request(4, target)];
  expect(moveTasks(d, { tasks: own, to })).toMatchObject({ moved: 0, left: [] });
  const before = read(target);
  const r = moveTasks(d, { tasks: [...own, request(1)], to });
  expect(r).toMatchObject({ moved: 1, left: [] });
  expect(read(target)).toBe(
    before.replace("\n## Words", "- [ ] Incoming\n  - [ ] Child\n\n## Words"),
  );
});

test("a covered child's stale hash refuses the whole batch", () => {
  put(source, "- [ ] Parent\n  - [ ] Child\n");
  const before = read(target);
  expect(() =>
    moveTasks(deps(), { tasks: [request(1), { ...request(2), hash: "stale" }], to }),
  ).toThrow(/changed/);
  expect(read(source)).toBe("- [ ] Parent\n  - [ ] Child\n");
  expect(read(target)).toBe(before);
});

test("a refused ancestor leaves an independently selected child free to move", () => {
  put(source, "- [ ] Parent [ref][x]\n  - [ ] Child\n\n[x]: https://example.com\n");
  const r = moveTasks(deps(), { tasks: [request(2), request(1)], to });
  expect(r.moved).toBe(1);
  expect(r.left).toEqual([{ path: source, line: 1, reason: expect.stringMatching(/reference/) }]);
  expect(read(source)).toContain("- [ ] Parent [ref][x]");
  expect(read(target)).toContain("\n- [ ] Child\n");
});

test("the registered single and bulk commands carry subtrees with their existing JSON results", async () => {
  put(source, "- [ ] Parent\n  - [ ] Child\n- [ ] Other\n  - [ ] Last\n");
  const first = await taskMove.run(ctx, taskMove.input.parse({ ...request(1), to }));
  expect(taskMove.output.parse(first).change).toBeTypeOf("number");
  const bulk = await taskMoveAll.run(
    ctx,
    taskMoveAll.input.parse({ tasks: [request(1), request(2)], to }),
  );
  expect(taskMoveAll.output.parse(bulk)).toMatchObject({
    moved: 2,
    left: [],
    change: expect.any(Number),
  });
  expect(read(source)).toBe("");
  expect(read(target)).toContain("- [ ] Other\n  - [ ] Last");
});

test("links to an earlier day stay in a carried task, as references (Codex review 1)", () => {
  put("Daily/2026-10-07.md", "Words.\n");
  const text = "- [ ] Review [[Daily/2026-10-07]]\n- [ ] Seen ([[Daily/2026-10-07]]) there\n";
  put(source, text);
  const r = moveTasks(deps(), { tasks: [request(1), request(2)], to });
  expect(r).toMatchObject({ moved: 2, left: [] });
  expect(read(target)).toContain(text);
});

test("moving a parent leaves the reminder an identical unselected task still needs (Codex review 4)", () => {
  const text = "- [ ] Parent\n  - [ ] 09:30 Call\n- [ ] 09:30 Call\n";
  put(source, text);
  const d = deps();
  const tasks = readTasks(source, text);
  const key = reminderKeys(source, text, tasks).get(tasks[1] as (typeof tasks)[number]) as string;
  d.writer.records.claimReminder({
    key,
    state: "open",
    at: 1,
    path: source,
    day: "2026-10-08",
    time: "09:30",
  });
  const retract = vi.fn();
  moveTask({ ...d, retract }, { ...request(1), to });
  expect(d.writer.records.reminderStates().get(key)?.state).toBe("open");
  expect(retract).not.toHaveBeenCalled();
});

test("a destination holding only a byte order mark takes a task (Codex review 5)", () => {
  put(target, "﻿");
  put(source, "- [ ] Task\n");
  moveTask(deps(), { ...request(1), to });
  expect(read(target)).toBe("﻿- [ ] Task\n");
  expect(read(source)).toBe("");
});

test("a note made private since the last index never shows in a restricted refusal (Codex review 3)", () => {
  put(source, "- [ ] Plain task\n");
  put("Medical.md", "Notes.\n[[Daily/2026-10-08]]\n");
  const d = { ...deps(), restricted: true };
  d.index.sync();
  put("Medical.md", "#health\n[[Daily/2026-10-08]]\ncafé\n");
  const r = moveTasks(d, { tasks: [request(1)], to });
  expect(JSON.stringify(r)).not.toContain("Medical");
  expect(read("Medical.md")).toContain("#health");
});

test("joining a numbered list keeps a tab-indented code line at the same column (Codex review 2)", () => {
  put(target, "# 2026-10-09\n\n9. [ ] Existing\n");
  put(source, '- [ ] Run\n  ```python\n  if ready:\n\tprint("go")\n  ```\n');
  moveTask(deps(), { ...request(1), to });
  const text = read(target);
  expect(text).toContain("10. [ ] Run\n");
  // Under "10. " (4 columns) a tab's 4 columns were 2 beyond the old marker's 2; now 6 spaces.
  expect(text).toContain('\n      print("go")\n');
});

test("a parenthesised link to the task's own day stays (Codex recheck 1)", () => {
  put(source, "- [ ] Review ([[Daily/2026-10-08]])\n");
  moveTask(deps(), { ...request(1), to });
  expect(read(target)).toContain("- [ ] Review ([[Daily/2026-10-08]])\n");
});

test("a tab after the marker keeps its code line when the number grows (Codex recheck 2)", () => {
  put(target, "# 2026-10-09\n\n9. [ ] Existing\n");
  put(source, "-\t[ ] Run\n\n        print(1)\n");
  moveTask(deps(), { ...request(1), to });
  const text = read(target);
  // "-<tab>" and "10.<tab>" both put the words at column 4: the code line does not move.
  expect(text).toContain("10.\t[ ] Run\n");
  expect(text).toContain("\n        print(1)\n");
});

test.each([
  [
    "a list in the same marker",
    "- Is this by design?\n\n- Another thought\n",
    "* [ ]  Two left ^f-sq2p\n\n- Is this by design?\n",
  ],
  [
    "a task list it cannot join",
    "- [ ] Mine\n<b>words</b>\n",
    "* [ ]  Two left ^f-sq2p\n\n- [ ] Mine\n",
  ],
  ["a numbered list", "1. First\n", "- [ ]  Two left ^f-sq2p\n\n1. First\n"],
])("a task moved above %s starts a list of its own (1 November 2026)", (_, words, lands) => {
  // The Do card's "Move all to today" refused: the task joined the day's first list past the
  // blank line, which would have turned that list loose.
  put(source, "---\nid: x\n---\n\n- [ ]  Two left ^f-sq2p\n\n---\n\nAfter the rule.\n");
  put(target, `---\nid: y\n---\n\n${words}`);
  const r = moveTasks(deps(), { tasks: [request(5)], to });
  expect(r).toMatchObject({ moved: 1, left: [] });
  expect(read(target)).toBe(`---\nid: y\n---\n\n${lands}${words.slice(words.indexOf("\n") + 1)}`);
  expect(read(source)).toBe("---\nid: x\n---\n\n---\n\nAfter the rule.\n");
});

test("a task in a note not saved as UTF-8 stays, its letters kept, and the rest still move (18 December 2026)", () => {
  // "\u4e2d\u6587" in GBK, then the task: carried from a day, or dated by a link in a note.
  const gbk = (text: string) =>
    Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]), Buffer.from(text)]);
  const bad: [string, Buffer][] = [
    ["Daily/2026-10-07.md", gbk("- [ ] Call the vet\n")],
    ["Plan.md", gbk("- [ ] Pack [[Daily/2026-10-08]]\n")],
  ];
  for (const [path, bytes] of bad) writeFileSync(join(root, path), bytes);
  put(source, "- [ ] Water the plants\n");
  const d = deps();
  const r = moveTasks(d, {
    tasks: [...bad.map(([path, bytes]) => ({ path, line: 2, hash: sha256(bytes) })), request(1)],
    to,
  });
  expect(r.moved).toBe(1);
  expect(r.left.map((x) => [x.path, /not saved as UTF-8/.test(x.reason)])).toEqual(
    bad.map(([path]) => [path, true]),
  );
  for (const [path, bytes] of bad) expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
  expect(read(target)).toContain("- [ ] Water the plants");
});
