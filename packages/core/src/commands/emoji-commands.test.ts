// `emoji search` and `emoji list` (docs/emoji-plan.md, section 8): static, from the bundled table.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS, onlyOn } from "./all.ts";
import { Context } from "./context.ts";
import { emojiList, emojiRecent, emojiSearch } from "./emoji-commands.ts";
import { allows, type Command, CommandError } from "./registry.ts";

// A vault that is not there: a static command must never ask for one.
const ctx = () => new Context({ vault: "/nowhere/at/all" });
const run = async (c: Command, input: Record<string, unknown> = {}) =>
  (await c.run(ctx(), c.input.parse(input))) as Record<string, any>;

describe("emoji search", () => {
  it("finds by English, Chinese, a short name or the emoji, with names, category and version", async () => {
    expect((await run(emojiSearch, { words: "rocket" })).emoji[0]).toEqual({
      emoji: "🚀",
      name: "rocket",
      zhName: "火箭",
      shortNames: ["rocket"],
      group: "travel-places",
      version: 0.6,
    });
    expect((await run(emojiSearch, { words: "火箭" })).emoji[0].emoji).toBe("🚀");
    expect((await run(emojiSearch, { words: "+1" })).emoji[0].emoji).toBe("👍");
    expect((await run(emojiSearch, { words: "👍🏾" })).emoji[0].tones).toHaveLength(5);
    expect((await run(emojiSearch, { words: "face", limit: 3 })).emoji).toHaveLength(3);
    expect((await run(emojiSearch, { words: "zzqqxx" })).emoji).toEqual([]);
    expect(emojiSearch.format?.({ emoji: [] } as never)).toBe("No emoji by that name.");
  });
});

describe("emoji list", () => {
  it("gives the categories, and one category in Unicode's order", async () => {
    const all = await run(emojiList);
    expect(all.groups.map((g: { key: string }) => g.key)).toEqual([
      "smileys-emotion",
      "people-body",
      "animals-nature",
      "food-drink",
      "travel-places",
      "activities",
      "objects",
      "symbols",
      "flags",
    ]);
    expect(all.emoji).toBeUndefined();
    const food = await run(emojiList, { group: "food-drink" });
    expect(food.emoji.length).toBe(
      food.groups.find((g: { key: string }) => g.key === "food-drink").count,
    );
    await expect(run(emojiList, { group: "nope" })).rejects.toThrow(CommandError);
  });
});

describe("who may run them", () => {
  it("every client, guests by the read scope, and nothing while the piece is off", () => {
    for (const c of [emojiSearch, emojiList]) {
      expect(c.needsVault).toBe(false);
      expect(c.noNoteData).toBe(true);
      expect(c.effects).toEqual({ vault: "none", cache: "none" });
      expect(c.guest).toBe("read");
      expect(allows(c, "guest")).toBe(true);
      expect(allows(c, "browser")).toBe(true);
      expect(c.feature).toBe("emoji");
    }
    const names = (on: boolean) =>
      onlyOn(COMMANDS, { emoji: on } as Parameters<typeof onlyOn>[1]).map((c) => c.name);
    expect(names(true)).toContain("emoji search");
    expect(names(false)).not.toContain("emoji search");
    expect(names(false)).not.toContain("emoji list");
  });
});

describe("emoji recent (docs/emoji-plan.md, section 4)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-emoji-recent-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const vault = join(dir, "v");
  const put = (path: string, text: string, at: number) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
    utimesSync(join(vault, path), at, at);
  };
  put("Old.md", "# Old\n\nLaunch 🚀 and 🚀 again, then 🎉.\n", 1_000_000);
  put("New.md", "# New\n\nA good day 👍🏽.\n\n```\nlet bug = '🐛';\n```\n", 2_000_000);
  put("Clip.md", "---\nsource: https://example.com\n---\n# Clip\n\nTheirs 😀 😀 😀.\n", 3_000_000);
  put("Agent.md", "---\ncreated_by: helper\n---\n# Agent\n\nMine? 🤖\n", 3_000_000);
  put("Private/Diary.md", "# Diary\n\nThe 🦄 🦄 🦄 🦄.\n", 1_500_000);
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
  ctx.index().sync();

  it("reads your own prose only, recent by the notes changed last, frequent by count", async () => {
    const got = (await emojiRecent.run(ctx, emojiRecent.input.parse({}))) as {
      recent: string[];
      frequent: { emoji: string; uses: number }[];
    };
    // Not a clip's, an agent's, or one inside code; a tone kept as written.
    expect(got.recent).toEqual(["👍🏽", "🦄", "🎉", "🚀"]);
    expect(got.frequent).toEqual([
      { emoji: "🦄", uses: 4 },
      { emoji: "🚀", uses: 2 },
      { emoji: "🎉", uses: 1 },
      { emoji: "👍🏽", uses: 1 },
    ]);
  });

  it("for a caller that may not see private notes, the private note's emoji are not there", async () => {
    const got = (await emojiRecent.scoped?.(
      { scope: new Scope(ctx.index(), ctx.vault()) },
      emojiRecent.input.parse({}),
    )) as { recent: string[]; frequent: { emoji: string }[] };
    expect(got.recent).toEqual(["👍🏽", "🎉", "🚀"]);
    expect(got.frequent.map((f) => f.emoji)).not.toContain("🦄");
  });

  it("Pompom's screens and your terminal only, never a guest, and nothing while the piece is off", () => {
    expect(allows(emojiRecent, "guest")).toBe(false);
    expect(allows(emojiRecent, "browser")).toBe(true);
    expect(emojiRecent.feature).toBe("emoji");
    expect(
      onlyOn(COMMANDS, { emoji: false } as Parameters<typeof onlyOn>[1]).map((c) => c.name),
    ).not.toContain("emoji recent");
  });
});
