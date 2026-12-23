// Undo of a saved capture whose picture another note shows: refused before anything is touched,
// the note named, from the capture's own Undo and from History's, with the capture still there or
// gone; done as before once nothing uses it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { captureKeep, captureSubmit, captureUnkeep } from "../commands/capture-commands.ts";
import { Context, type ContextOptions } from "../commands/context.ts";
import { changeSettle, changeUndo } from "../commands/file-commands.ts";
import { SearchIndex } from "../search/store.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { openQueue } from "./place.ts";

const ID = "g5kv4c1t0k2zzzzx";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PICTURE = "Private/Attachments/shot.png";
const SHOWN = `![[${PICTURE}]]`;
let dir: string;
let root: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-used-"));
  root = join(dir, "vault");
  mkdirSync(root);
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");
/** One command in a context of its own, as from a new page or terminal: its index is up to date. */
async function as<T>(
  client: "browser" | "cli",
  run: (ctx: Context) => T | Promise<T>,
  more: Partial<ContextOptions> = {},
): Promise<T> {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client, ...more });
  try {
    return await run(ctx);
  } finally {
    ctx.close();
  }
}
const inQueue = <T>(run: (q: ReturnType<typeof openQueue>["queue"]) => T): T => {
  const { queue } = openQueue(root, ID);
  try {
    return run(queue);
  } finally {
    queue.close();
  }
};
const undo = (id: string, client: "browser" | "cli" = "browser") =>
  as(client, (ctx) => captureUnkeep.run(ctx, { id }));
const undoChange = (id: number) =>
  as("browser", (ctx) => changeUndo.run(ctx, changeUndo.input.parse({ id })));

/** A picture saved privately: its note in Private/Inbox, the picture in Private/Attachments. */
async function saved(where: object = { private: true }) {
  const { id } = await as("browser", (ctx) =>
    captureSubmit.run(ctx, { kind: "file", name: "shot.png", data: PNG.toString("base64") }),
  );
  await as("browser", (ctx) => captureKeep.run(ctx, captureKeep.input.parse({ id, ...where })));
  const row = inQueue((q) => q.get(id));
  expect(row?.state).toBe("kept");
  expect(existsSync(join(root, PICTURE))).toBe(true);
  return { id, change: Number(row?.change_id), note: String(row?.note_path) };
}
/** Nothing touched: the note, the picture and the capture as they were. */
const untouched = (s: { id: string; note: string }, note: string) => {
  expect(read(s.note)).toBe(note);
  expect(readFileSync(join(root, PICTURE))).toEqual(PNG);
  expect(inQueue((q) => q.get(s.id)?.state)).toBe("kept");
};

test("another note shows the picture: Undo is refused and names it; undone once it is taken out", async () => {
  const s = await saved();
  const note = read(s.note);
  put("Other.md", `# Other\n\n${SHOWN}\n`);
  await expect(undo(s.id)).rejects.toThrow(
    "“Other” uses the picture this capture saved. Take it out there first, then undo.",
  );
  untouched(s, note);
  put("Second.md", `# Second\n\n[the picture](${PICTURE})\n`);
  await expect(undo(s.id)).rejects.toThrow(/“Other” and 1 other note use the picture/);
  untouched(s, note);
  put("Other.md", "# Other\n");
  put("Second.md", "# Second\n");
  expect(await undo(s.id)).toEqual({ id: s.id, state: "ready" });
  expect(existsSync(join(root, PICTURE))).toBe(false);
});

test("History's Undo is refused the same, with the capture still kept and after it has gone", async () => {
  const s = await saved();
  const note = read(s.note);
  put("Other.md", `# Other\n\n${SHOWN}\n`);
  const row = inQueue((q) => q.get(s.id));
  await expect(undoChange(s.change)).rejects.toThrow(/“Other” uses the picture/);
  untouched(s, note);
  // Refused before the capture is claimed: its row is as it was, to the last field.
  expect(inQueue((q) => q.get(s.id))).toEqual(row);
  inQueue((q) => q.db.prepare("delete from captures where id = ?").run(s.id));
  await expect(undoChange(s.change)).rejects.toThrow(/“Other” uses the picture/);
  expect(read(s.note)).toBe(note);
  expect(readFileSync(join(root, PICTURE))).toEqual(PNG);
  put("Other.md", "# Other\n");
  expect(await undoChange(s.change)).toMatchObject({ id: s.change, captureGone: true });
  expect(existsSync(join(root, PICTURE))).toBe(false);
});

test("the day it was saved to shows it again in a line of the user's own: refused", async () => {
  const day = dailyPathOf(dayOn(Date.now()));
  put(day, "---\ntags: [diary]\n---\n# Today\n");
  put("pompom.yaml", `version: 1\nid: ${ID}\nprivate_tags: [diary]\n`);
  const s = await saved({ today: true });
  expect(s.note).toBe(day);
  const written = `${read(day)}\nMy own line: ${SHOWN}\n`;
  put(day, written);
  await expect(undo(s.id)).rejects.toThrow(/uses the picture this capture saved/);
  untouched(s, written);
  // Words of another kind written since stay, and do not hold the Undo back.
  put(day, written.replace(`My own line: ${SHOWN}`, "My own line: a walk"));
  expect((await undo(s.id)).state).toBe("ready");
  expect(read(day)).toContain("My own line: a walk");
  expect(existsSync(join(root, PICTURE))).toBe(false);
});

test("a save in another tab a moment ago counts, before the Undo and while it waits for the lock", async () => {
  const s = await saved();
  const note = read(s.note);
  const index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  try {
    put("Other.md", `# Other\n\n${SHOWN}\n`);
    const settle = async () => void index.sync();
    const unkeep = (ctx: Context) => captureUnkeep.run(ctx, { id: s.id });
    await expect(as("browser", unkeep, { index, settle })).rejects.toThrow(/“Other” uses/);
    untouched(s, note);
    // Free when first asked; the other tab's save lands just before the change is undone.
    put("Other.md", "# Other\n");
    index.sync();
    await expect(
      as(
        "browser",
        (ctx) => {
          const writer = ctx.writer();
          const real = writer.undoChange.bind(writer);
          writer.undoChange = (...args) => {
            put("Other.md", `# Other\n\n${SHOWN}\n`);
            index.sync();
            real(...args);
          };
          return unkeep(ctx);
        },
        { index },
      ),
    ).rejects.toThrow(/“Other” uses/);
    untouched(s, note);
  } finally {
    index.close();
  }
});

test("the terminal is never told the note's name: its grant could be taken back meanwhile", async () => {
  // The capture's own note made public since, so the terminal may undo it.
  const s = await saved();
  put("Private/Secret plan.md", `# Secret plan\n\n${SHOWN}\n`);
  const said = await undo(s.id, "cli").then(
    () => "",
    (e: Error) => e.message,
  );
  expect(said).not.toBe("");
  expect(said).not.toContain("Secret");
  // Nor of one made private since the index was read, nor by History's Undo.
  const history = await as("cli", (ctx) =>
    changeUndo.run(ctx, changeUndo.input.parse({ id: s.change })),
  ).then(
    () => "",
    (e: Error) => e.message,
  );
  expect(history).toBe(
    "Another note uses the picture this capture saved. Take it out there first, then undo.",
  );
});

test("a save cut short, put back from History, is refused the same; another file in its place is not", async () => {
  const s = await saved();
  const aside = () => {
    inQueue((q) =>
      q.db.prepare("update captures set state = 'partly-kept' where id = ?").run(s.id),
    );
    return as("browser", (ctx) => {
      ctx.writer();
      return changeSettle.run(ctx, changeSettle.input.parse({ id: s.change, how: "put-back" }));
    });
  };
  put("Other.md", `# Other\n\n${SHOWN}\n`);
  await expect(aside()).rejects.toThrow(/“Other” uses the picture/);
  expect(readFileSync(join(root, PICTURE))).toEqual(PNG);
  // Someone's own picture under that name: not the capture's, so nothing is said of it.
  writeFileSync(join(root, PICTURE), "theirs");
  await expect(aside()).rejects.not.toThrow(/uses the picture/);
});

test("a capture of words alone never waits for the index", async () => {
  const { id } = await as("browser", (ctx) =>
    captureSubmit.run(ctx, { kind: "text", text: "Only words" }),
  );
  await as("browser", (ctx) =>
    captureKeep.run(ctx, captureKeep.input.parse({ id, private: true })),
  );
  const settle = () => Promise.reject(new Error("the index cannot be read"));
  expect((await as("browser", (ctx) => captureUnkeep.run(ctx, { id }), { settle })).state).toBe(
    "ready",
  );
});
