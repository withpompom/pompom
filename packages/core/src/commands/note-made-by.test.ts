// `note made-by` (30 November 2026): a note an agent made shows "Written by Claude · Undo" under
// its title while the file is as the agent left it; written in, moved or undone, nothing.
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "../write/records.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context;

const run = async (name: string, input: Record<string, unknown>) => {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
};

/** A note made as an approved client's note add makes it: an "app note" change, by its name. */
const agentNote = (path: string, content: string, author = "Claude") =>
  ctx.writer().change({
    kind: "app note",
    author,
    reason: `New note from ${author}`,
    ops: [{ op: "create", path, content }],
  }).id;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-made-by-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
  writeFileSync(join(vault, "Mine.md"), "My own words.\n");
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "browser" });
});
afterEach(async () => {
  await ctx.finish();
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("note made-by", () => {
  it("names the agent and its change while the note is as the agent left it", async () => {
    const text = '---\ncreated_by: "Claude"\n---\n\nKey points.\n';
    const id = agentNote("Agents/Claude/Points.md", text);
    expect(await run("note made-by", { path: "Agents/Claude/Points.md" })).toEqual({
      by: "Claude",
      change: id,
    });
    // The user's own note: nothing.
    expect(await run("note made-by", { path: "Mine.md" })).toEqual({ by: null, change: null });
    // A path that is not there, or not a note's: nothing, never an error.
    expect(await run("note made-by", { path: "Nowhere.md" })).toEqual({ by: null, change: null });
    expect(await run("note made-by", { path: "../outside.md" })).toEqual({
      by: null,
      change: null,
    });
  });

  it("says nothing once the note was written in, or its change undone", async () => {
    const path = "Agents/Claude/Edited.md";
    const text = "Agent words.\n";
    agentNote(path, text);
    ctx.writer().write({
      path,
      content: `${text}Mine too.\n`,
      expected: sha256(Buffer.from(text)),
      author: "you",
      reason: "Edited",
    });
    expect(await run("note made-by", { path })).toEqual({ by: null, change: null });

    const gone = "Agents/Claude/Gone.md";
    const id = agentNote(gone, "Soon gone.\n");
    await run("change undo", { id });
    expect(await run("note made-by", { path: gone })).toEqual({ by: null, change: null });
  });

  it("says nothing for a note moved away by hand, or one the user made", async () => {
    const path = "Agents/Claude/Moved.md";
    agentNote(path, "Moved later.\n");
    renameSync(join(vault, path), join(vault, "Agents/Claude/Elsewhere.md"));
    expect(await run("note made-by", { path })).toEqual({ by: null, change: null });
    expect(await run("note made-by", { path: "Agents/Claude/Elsewhere.md" })).toEqual({
      by: null,
      change: null,
    });
    ctx.writer().change({
      kind: "new note",
      author: "you",
      reason: "New note",
      ops: [{ op: "create", path: "Own.md", content: "Mine.\n" }],
    });
    expect(await run("note made-by", { path: "Own.md" })).toEqual({ by: null, change: null });
  });

  it("names the latest agent change when a note is made again at the same path", async () => {
    const path = "Agents/Claude/Again.md";
    const first = agentNote(path, "First.\n");
    await run("change undo", { id: first });
    const second = agentNote(path, "Second.\n");
    expect(await run("note made-by", { path })).toEqual({ by: "Claude", change: second });
  });

  it("is the browser's only: no terminal, no agent", () => {
    const command = COMMANDS.find((c) => c.name === "note made-by");
    expect(command?.clients).toEqual(["browser"]);
  });
});
