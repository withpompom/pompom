// Trash plan 4.6, the command part: a link to a removed note makes nothing new when nothing live
// answers to it (`note new --unless-trashed`), and lists every note in the trash it reaches.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PIECES, type Piece } from "../features.ts";
import { closeTrashIndexes } from "../files/trash-index.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let cache: string;
let now = Date.UTC(2026, 10, 2, 9, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const has = (path: string) => existsSync(join(vault, path));

async function run(
  name: string,
  input: Record<string, unknown>,
  client: "cli" | "browser" = "browser",
  more: Partial<ConstructorParameters<typeof Context>[0]> = {},
): Promise<Record<string, any>> {
  const ctx = new Context({ vault, cacheDir: cache, now, client, ...more });
  try {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    return (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
  } finally {
    ctx.close();
  }
}

async function refusal(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error("it did not refuse");
}

const trash = async (note: string) => {
  now += 60_000;
  return (await run("note trash", { note })).id as string;
};
const link = (name: string, folder = "") => run("note new", { name, folder, unlessTrashed: true });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trash-link-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a link to a removed note", { timeout: 30000 }, () => {
  it("makes nothing, and names the note in the trash, by its name, alias, title property and path", async () => {
    put(
      "Projects/plan-2026.md",
      "---\ntitle: Gripper plan\naliases: [Robot plan]\n---\n# Heading\n\nWords.\n",
    );
    const id = await trash("Projects/plan-2026.md");
    for (const [name, folder] of [
      ["plan-2026", ""],
      ["Gripper plan", ""],
      ["robot PLAN", ""],
      ["plan-2026", "Projects"],
      ["plan-2026.md", "Projects"],
    ] as const) {
      const e = await refusal(link(name, folder));
      expect(e.code, name).toBe("in_trash");
      expect(e.message).toBe("plan-2026 is in the trash. Put it back, or make a new note.");
      expect(JSON.parse(e.data.deletions)).toEqual([
        expect.objectContaining({
          id,
          path: "Projects/plan-2026.md",
          title: "plan-2026",
          private: false,
        }),
      ]);
    }
    expect(has("Gripper plan.md")).toBe(false);
    expect(has("plan-2026.md")).toBe(false);
  });

  it("lists every note of that name, newest first, private ones marked", async () => {
    put("Plan.md", "old\n");
    const older = await trash("Plan.md");
    put("Plan.md", "---\ntags: [health]\n---\nnew\n");
    const newer = await trash("Plan.md");
    const e = await refusal(link("plan"));
    expect(e.message).toBe(
      "2 notes of that name are in the trash. Put one back, or make a new note.",
    );
    expect(
      JSON.parse(e.data.deletions).map((d: { id: string; private: boolean }) => [d.id, d.private]),
    ).toEqual([
      [newer, true],
      [older, false],
    ]);
  });

  it("opens nothing new when a live note answers to it, as now: the note is made", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    put("Other.md", "---\naliases: [Plan]\n---\nlive\n");
    // The screen opens the live note; were it asked anyway, it makes the note as before.
    const r = await link("Plan");
    expect(r.path).toBe("Plan.md");
  });

  it("makes the note when asked without the flag, and when nothing in the trash is called that", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    expect((await link("Unrelated")).path).toBe("Unrelated.md");
    expect((await run("note new", { name: "Plan" })).path).toBe("Plan.md");
  });

  it("is never reached by a folder's name or a file that is not a note", async () => {
    put("Box/Inside.md", "inside\n");
    put("Box/Picture.png", "png");
    await run("folder trash", { folder: "Box" }, "cli");
    expect((await link("Box")).path).toBe("Box.md");
    expect((await link("Picture")).path).toBe("Picture.md");
    const e = await refusal(link("Inside"));
    expect(e.code).toBe("in_trash");
  });

  it("finds Chinese names, in either Unicode form", async () => {
    put("计划.md", "---\naliases: [抓手计划]\n---\n内容。\n");
    await trash("计划.md");
    expect((await refusal(link("抓手计划"))).code).toBe("in_trash");
    expect((await refusal(link("计划"))).code).toBe("in_trash");
    put("Café.md", "café\n");
    await trash("Café.md");
    expect((await refusal(link("Café"))).code).toBe("in_trash");
  });

  it("finds a link with folders in it by the end of the note's path, as a live link is found", async () => {
    put("Projects/Robots/Plan.md", "plan\n");
    await trash("Projects/Robots/Plan.md");
    expect((await refusal(link("Plan", "Robots"))).code).toBe("in_trash");
    expect((await refusal(link("Plan", "Projects/Robots"))).code).toBe("in_trash");
    // Not a folder that only ends the same way.
    expect((await link("Plan", "bots")).path).toBe("bots/Plan.md");
  });

  it("lets a live note of that name in another folder answer, even when the index still holds one that went", async () => {
    put("A/Plan.md", "a\n");
    put("B/Plan.md", "b\n");
    // This process's index is read while both are there; then A's goes to the trash elsewhere.
    const ctx = new Context({ vault, cacheDir: cache, now, client: "browser" });
    try {
      expect(ctx.index().resolver().resolveTarget("Plan", "", false).to).toBe("A/Plan.md");
      await trash("A/Plan.md");
      const c = COMMANDS.find((x) => x.name === "note new");
      const r = (await c?.run(ctx, c.input.parse({ name: "Plan", unlessTrashed: true }))) as {
        path: string;
      };
      expect(r.path).toBe("Plan.md");
    } finally {
      ctx.close();
    }
  });

  it("asked for exactly, answers for that path alone: what Today asks for its day", async () => {
    const day = (name: string) =>
      run("note new", { name, folder: "Daily", unlessTrashed: true, exact: true });
    // In the trash, with a live note of the day's name elsewhere: not made again.
    put("Daily/2026-12-14.md", "day\n");
    put("Archive/Daily/2026-12-14.md", "kept\n");
    put("Private/Daily/2026-12-14.md", "private\n");
    await trash("Daily/2026-12-14.md");
    expect((await refusal(day("2026-12-14"))).code).toBe("in_trash");
    // Another folder's in the trash, and never one here: made.
    put("Archive/Daily/2026-12-15.md", "kept\n");
    await trash("Archive/Daily/2026-12-15.md");
    expect((await day("2026-12-15")).path).toBe("Daily/2026-12-15.md");
  });

  it("makes the note when the trash piece is off", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    const off = Object.fromEntries(PIECES.map((p) => [p, p !== "trash"])) as Record<Piece, boolean>;
    const r = await run("note new", { name: "Plan", unlessTrashed: true }, "browser", {
      features: off,
    });
    expect(r.path).toBe("Plan.md");
  });

  it("makes the note, never failing the click, when the trash's index cannot be opened", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    closeTrashIndexes();
    rmSync(join(cache, "trash.sqlite"), { force: true });
    mkdirSync(join(cache, "trash.sqlite"));
    expect((await link("Plan")).path).toBe("Plan.md");
  });

  it("matches an alias as the live resolver does, .md and all", async () => {
    put("Guide.md", "---\naliases: [Readme.md]\n---\nguide\n");
    await trash("Guide.md");
    expect((await refusal(link("Readme.md"))).code).toBe("in_trash");
    put("Other.md", "---\naliases: [Plan]\n---\nother\n");
    await trash("Other.md");
    // "Plan.md" is a note's name, Plan, not the alias "Plan".
    expect((await link("Plan.md")).path).toBe("Plan.md");
  });

  it("trims a name and folder as making the note does", async () => {
    put("Projects/Plan.md", "plan\n");
    await trash("Projects/Plan.md");
    expect((await refusal(link(" Plan ", "Projects"))).code).toBe("in_trash");
    expect((await refusal(link(" Plan "))).code).toBe("in_trash");
  });

  it("never reads a trash its index has not read yet on a click (a deleted cache): makes the note", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    closeTrashIndexes();
    rmSync(join(cache, "trash.sqlite"), { force: true });
    expect((await link("Plan")).path).toBe("Plan.md");
  });

  it("is not answered by a live alias that the link's name does not reach", async () => {
    put("Plan.md", "old\n");
    await trash("Plan.md");
    put("Other.md", "---\naliases: [Plan]\n---\nother\n");
    // [[Plan.md]] is the name Plan, which nothing live has; the alias "Plan" does not answer it.
    expect((await refusal(link("Plan.md"))).code).toBe("in_trash");
  });

  it("strips one .md only, as making the note does", async () => {
    put("Plan.md.md", "odd\n");
    await trash("Plan.md.md");
    expect((await refusal(link("Plan.md.md"))).code).toBe("in_trash");
    expect((await link("Plan")).path).toBe("Plan.md");
  });

  it("never reads .trash on a click: a deletion not read yet (arrived by sync) is not found", async () => {
    put("Seen.md", "seen\n");
    await trash("Seen.md");
    const id = "20261001-090000-abcd";
    put(`.trash/${id}/files/Synced.md`, "synced\n");
    put(
      `.trash/${id}/manifest.yaml`,
      `path: Synced.md\nhash: ${createHash("sha256").update("synced\n").digest("hex")}\ndeletedAt: ${now - 864e5}\nprivate: false\nauthor: you\n`,
    );
    expect((await link("Synced")).path).toBe("Synced.md");
    expect((await refusal(link("Seen"))).code).toBe("in_trash");
  });
});
