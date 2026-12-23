// Private I21 (docs/private-strictness-plan.md 4.2, 23 November 2026): a task in a private note
// moves too. Dated in place, its words never leave the note; carried from a private day, the move
// asks before the words are no longer private, and goes into a private day at once. Undo asks the
// same way, the other way round.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Context } from "../commands/context.ts";
import { changeUndo } from "../commands/file-commands.ts";
import { CommandError } from "../commands/registry.ts";
import { taskMove, taskMoveAll } from "../commands/task-commands.ts";
import { sha256 } from "../write/records.ts";
import { moveTasks, tickTask } from "./task-writes.ts";

let dir: string;
let root: string;
let ctx: Context;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");
const hash = (path: string) => sha256(Buffer.from(read(path)));
const PRIVATE_DAY = "Daily/2026-10-08.md";
const PUBLIC_DAY = "Daily/2026-10-07.md";
const TARGET = "Daily/2026-10-09.md";
const PRIVATE_TARGET = "Daily/2026-10-10.md";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-task-private-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put(PRIVATE_DAY, "#health\n\n- [ ] Ring the clinic\n");
  put(PUBLIC_DAY, "- [ ] Buy bread\n");
  put(TARGET, "# 2026-10-09\n\n- [ ] Already here\n");
  put(PRIVATE_TARGET, "#health\n\n- [ ] Rest\n");
  ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
});
afterEach(() => {
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

const asked = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (e) {
    if (e instanceof CommandError && e.code === "privacy_change") return e;
    throw e;
  }
  throw new Error("expected a privacy question");
};

test("a task in a private note that is not a day is dated in place: no question, words stay", async () => {
  put("Private/Plans.md", "- [ ] Book the scan [[Daily/2026-10-01]]\n");
  const r = await taskMove.run(
    ctx,
    taskMove.input.parse({
      path: "Private/Plans.md",
      line: 1,
      hash: hash("Private/Plans.md"),
      to: "2026-10-09",
    }),
  );
  expect(r.from).toBe("Private/Plans.md");
  expect(read("Private/Plans.md")).toContain("[[Daily/2026-10-09]]");
  expect(read(TARGET)).not.toContain("Book the scan");
});

test("a task carried from a private day to one that is not asks first, and moves once accepted", async () => {
  const before = [read(PRIVATE_DAY), read(TARGET)];
  const input = { path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY), to: "2026-10-09" };
  const e = await asked(() => taskMove.run(ctx, taskMove.input.parse(input)));
  expect(e.data?.becomes).toBe("public");
  expect(e.message).toMatch(/private note/);
  expect([read(PRIVATE_DAY), read(TARGET)]).toEqual(before);
  // A stale or missing token is no answer from the screen.
  await asked(() =>
    taskMove.run(
      ctx,
      taskMove.input.parse({ ...input, privacy: "accept", confirm: "0".repeat(32) }),
    ),
  );
  await asked(() => taskMove.run(ctx, taskMove.input.parse({ ...input, privacy: "accept" })));
  const r = await taskMove.run(
    ctx,
    taskMove.input.parse({ ...input, privacy: "accept", confirm: e.data?.token }),
  );
  expect(read(TARGET)).toContain("Ring the clinic");
  expect(read(PRIVATE_DAY)).not.toContain("Ring the clinic");
  // Undoing it puts the words back into Private at once.
  await changeUndo.run(ctx, changeUndo.input.parse({ id: r.change }));
  expect([read(PRIVATE_DAY), read(TARGET)]).toEqual(before);
});

test("moving several asks once for the batch, bound to the tasks it asked about", async () => {
  const input = {
    tasks: [
      { path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY) },
      { path: PUBLIC_DAY, line: 1, hash: hash(PUBLIC_DAY) },
    ],
    to: "2026-10-09",
  };
  const e = await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse(input)));
  expect(read(TARGET)).not.toContain("Buy bread");
  const r = await taskMoveAll.run(
    ctx,
    taskMoveAll.input.parse({ ...input, privacy: "accept", confirm: e.data?.token }),
  );
  expect(r.moved).toBe(2);
  expect(read(TARGET)).toContain("Ring the clinic");
  expect(read(TARGET)).toContain("Buy bread");
});

test("a task carried into a private day moves at once; its undo asks before the words leave Private", async () => {
  const before = [read(PUBLIC_DAY), read(PRIVATE_TARGET)];
  const r = await taskMove.run(
    ctx,
    taskMove.input.parse({ path: PUBLIC_DAY, line: 1, hash: hash(PUBLIC_DAY), to: "2026-10-10" }),
  );
  expect(read(PRIVATE_TARGET)).toContain("Buy bread");
  const e = await asked(() => changeUndo.run(ctx, changeUndo.input.parse({ id: r.change })));
  expect(e.data?.becomes).toBe("public");
  expect(e.message).toMatch(/2026-10-07/);
  expect(read(PRIVATE_TARGET)).toContain("Buy bread");
  await changeUndo.run(
    ctx,
    changeUndo.input.parse({ id: r.change, privacy: "accept", confirm: e.data?.token }),
  );
  expect([read(PUBLIC_DAY), read(PRIVATE_TARGET)]).toEqual(before);
});

test("from one private day to another moves at once, and undoes at once", async () => {
  const before = [read(PRIVATE_DAY), read(PRIVATE_TARGET)];
  const r = await taskMove.run(
    ctx,
    taskMove.input.parse({ path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY), to: "2026-10-10" }),
  );
  expect(read(PRIVATE_TARGET)).toContain("Ring the clinic");
  await changeUndo.run(ctx, changeUndo.input.parse({ id: r.change }));
  expect([read(PRIVATE_DAY), read(PRIVATE_TARGET)]).toEqual(before);
});

test("the restricted caller is still refused a private note, with no question", () => {
  const d = {
    vault: ctx.vault(),
    index: ctx.index(),
    writer: ctx.writer(),
    restricted: true,
    carryLinks: true,
  };
  const r = moveTasks(d, {
    tasks: [{ path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY) }],
    to: "2026-10-09",
    answer: () => true,
  });
  expect(r.moved).toBe(0);
  expect(read(PRIVATE_DAY)).toContain("Ring the clinic");
  expect(read(TARGET)).not.toContain("Ring the clinic");
});

test("the answer holds for a day the move creates: the question is bound to what was asked, not to a fresh note id", async () => {
  const input = { path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY), to: "2026-10-20" };
  const e = await asked(() => taskMove.run(ctx, taskMove.input.parse(input)));
  await taskMove.run(
    ctx,
    taskMove.input.parse({ ...input, privacy: "accept", confirm: e.data?.token }),
  );
  expect(read("Daily/2026-10-20.md")).toContain("Ring the clinic");
});

test("the answer is bound to every task of the move, the day as it was and the policy", async () => {
  const one = { path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY) };
  const input = { tasks: [one], to: "2026-10-09" };
  const e = await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse(input)));
  const answer = { privacy: "accept", confirm: e.data?.token };
  // Another task added to the move: asked again.
  const more = {
    tasks: [one, { path: PUBLIC_DAY, line: 1, hash: hash(PUBLIC_DAY) }],
    to: "2026-10-09",
  };
  await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse({ ...more, ...answer })));
  // The day changed since: asked again.
  put(TARGET, `${read(TARGET)}- [ ] Written since\n`);
  await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse({ ...input, ...answer })));
  const again = await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse(input)));
  // The Private settings changed since: asked again.
  put("pompom.yaml", "version: 1\nprivate_tags: [health, other]\n");
  await asked(() =>
    taskMoveAll.run(
      ctx,
      taskMoveAll.input.parse({ ...input, privacy: "accept", confirm: again.data?.token }),
    ),
  );
  expect(read(PRIVATE_DAY)).toContain("Ring the clinic");
  expect(read(TARGET)).not.toContain("Ring the clinic");
});

test("the terminal may accept without a token, for the notes as they are", async () => {
  const cli = new Context({ vault: root, cacheDir: join(dir, "cache-cli"), client: "cli" });
  try {
    await taskMove.run(
      cli,
      taskMove.input.parse({
        path: PRIVATE_DAY,
        line: 3,
        hash: hash(PRIVATE_DAY),
        to: "2026-10-09",
        privacy: "accept",
      }),
    );
  } finally {
    cli.close();
  }
  expect(read(TARGET)).toContain("Ring the clinic");
});

test("undo asks even when the day it goes back to already holds the same words", async () => {
  put(PUBLIC_DAY, "- [ ] Buy bread\n- [ ] Buy bread\n");
  const r = await taskMove.run(
    ctx,
    taskMove.input.parse({ path: PUBLIC_DAY, line: 1, hash: hash(PUBLIC_DAY), to: "2026-10-10" }),
  );
  expect(read(PUBLIC_DAY)).toBe("- [ ] Buy bread\n");
  await asked(() => changeUndo.run(ctx, changeUndo.input.parse({ id: r.change })));
  expect(read(PUBLIC_DAY)).toBe("- [ ] Buy bread\n");
});

test("a task that could not move when asked asks again once it can, though its note did not change (Codex)", async () => {
  const tagged = "Daily/2026-10-06.md";
  put(tagged, "Notes here.\n\n- [ ] Clinic ^blk\n  - [ ] Checkup #health\n");
  // Linked from properties, which a move does not rewrite: this task cannot move yet.
  put("Ref.md", '---\nsee: "[[Daily/2026-10-06#^blk]]"\n---\n');
  const input = {
    tasks: [
      { path: PRIVATE_DAY, line: 3, hash: hash(PRIVATE_DAY) },
      { path: tagged, line: 3, hash: hash(tagged) },
    ],
    to: "2026-10-09",
  };
  const e = await asked(() => taskMoveAll.run(ctx, taskMoveAll.input.parse(input)));
  expect(e.message).not.toMatch(/2026-10-06 is no longer private/);
  rmSync(join(root, "Ref.md"));
  const again = await asked(() =>
    taskMoveAll.run(
      ctx,
      taskMoveAll.input.parse({ ...input, privacy: "accept", confirm: e.data?.token }),
    ),
  );
  expect(again.message).toMatch(/2026-10-06 is private only because of a tag/);
  expect(read(tagged)).toContain("Checkup #health");
});

test("the restricted caller is refused a note private only by what it cites, as core judges what may leave (Codex)", () => {
  put("Private/Plan.md", "The clinic plan.\n");
  const answer = "Answers/Clinic.md";
  put(
    answer,
    '---\nkind: answer\ncites:\n  - "[[Private/Plan]]"\ncites_version: 2\n---\n\n- [ ] Ring the clinic [[Daily/2026-10-08]]\n',
  );
  const d = {
    vault: ctx.vault(),
    index: ctx.index(),
    writer: ctx.writer(),
    restricted: true,
    carryLinks: true,
  };
  d.index.sync();
  expect(d.index.privacyOf(answer)).toBe("private");
  const before = read(answer);
  const r = moveTasks(d, {
    tasks: [{ path: answer, line: 7, hash: hash(answer) }],
    to: "2026-10-09",
  });
  expect(r.moved).toBe(0);
  expect(read(answer)).toBe(before);
});

test("the restricted caller cannot carry a task out of a day private only by what it cites (Codex)", () => {
  put("Private/Plan.md", "The clinic plan.\n");
  const day = "Daily/2026-10-05.md";
  put(
    day,
    '---\nkind: answer\ncites:\n  - "[[Private/Plan]]"\ncites_version: 2\n---\n\n- [ ] Ring the clinic\n',
  );
  const d = {
    vault: ctx.vault(),
    index: ctx.index(),
    writer: ctx.writer(),
    restricted: true,
    carryLinks: true,
  };
  d.index.sync();
  expect(d.index.privacyOf(day)).toBe("private");
  const before = [read(day), read(TARGET)];
  const r = moveTasks(d, { tasks: [{ path: day, line: 8, hash: hash(day) }], to: "2026-10-09" });
  expect(r.moved).toBe(0);
  expect(r.left[0]?.reason).not.toMatch(/no task on that line/i);
  expect([read(day), read(TARGET)]).toEqual(before);
});
