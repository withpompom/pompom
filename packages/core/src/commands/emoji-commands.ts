// `pompom emoji search|list` (docs/emoji-plan.md, section 8): the bundled table only. Static: no
// vault, no note text and none of your use, so the answer is the same for every caller in any vault,
// and a command that needs no vault must read nothing from one (privacy/egress.ts). The screens rank
// by your use by merging this with `emoji recent`, which reads your notes' emoji from the index.
import { type Emoji, loadEmoji } from "@pompom/emoji";
import { z } from "zod";
import { CommandError, defineCommand } from "./registry.ts";

const NONE = { vault: "none", cache: "none" } as const;

const emoji = z.object({
  emoji: z.string(),
  name: z.string(),
  zhName: z.string(),
  shortNames: z.array(z.string()),
  group: z.string(),
  version: z.number(),
  /** The five tones, light to dark, when it takes one. */
  tones: z.array(z.string()).optional(),
});

const out = (e: Emoji): z.infer<typeof emoji> => ({
  emoji: e.emoji,
  name: e.name,
  zhName: e.zhName,
  shortNames: e.shortNames,
  group: e.group,
  version: e.version,
  ...(e.tones ? { tones: e.tones } : {}),
});

const line = (e: z.infer<typeof emoji>) =>
  [e.emoji, e.name, e.zhName, ...e.shortNames.map((s) => `:${s}:`)].filter(Boolean).join("  ");

export const emojiSearch = defineCommand({
  name: "emoji search",
  summary: "Find emoji by English or Chinese words, a short name or the emoji itself",
  input: z.object({
    words: z.string().describe("Words, a short name such as +1 or tada, or an emoji"),
    limit: z.number().int().min(1).max(200).default(20),
  }),
  output: z.object({ emoji: z.array(emoji) }),
  effects: NONE,
  forAgents: "use",
  clients: ["cli", "browser", "guest"],
  guest: "read",
  needsVault: false,
  noNoteData: true,
  feature: "emoji",
  positional: ["words"],
  async run(_ctx, { words, limit }) {
    const data = await loadEmoji();
    return { emoji: data.search(words, { limit }).map(out) };
  },
  format: (o) => (o.emoji.length ? o.emoji.map(line).join("\n") : "No emoji by that name."),
});

export const emojiList = defineCommand({
  name: "emoji list",
  summary: "The emoji categories, or one category's emoji in order",
  input: z.object({
    group: z.string().optional().describe("A category's key, such as food-drink"),
  }),
  output: z.object({
    groups: z.array(z.object({ key: z.string(), name: z.string(), count: z.number() })),
    emoji: z.array(emoji).optional(),
  }),
  effects: NONE,
  forAgents: "use",
  clients: ["cli", "browser", "guest"],
  guest: "read",
  needsVault: false,
  noNoteData: true,
  feature: "emoji",
  async run(_ctx, { group }) {
    const data = await loadEmoji();
    const groups = data.groups.map((g) => ({
      ...g,
      count: data.all.filter((e) => e.group === g.key).length,
    }));
    if (group === undefined) return { groups };
    const list = data.inGroup(group);
    if (!list)
      throw new CommandError(
        "usage",
        `There is no emoji category called "${group}". The categories are: ${groups.map((g) => g.key).join(", ")}.`,
      );
    return { groups, emoji: list.map(out) };
  },
  format: (o) =>
    o.emoji
      ? o.emoji.map(line).join("\n")
      : o.groups.map((g) => `${g.key.padEnd(18)}${g.name} (${g.count})`).join("\n"),
});

export const emojiRecent = defineCommand({
  name: "emoji recent",
  summary: "The emoji you used most recently and most often in your own notes",
  input: z.object({
    limit: z.number().int().min(1).max(100).default(24),
  }),
  output: z.object({
    /** In the notes you changed last, newest first. */
    recent: z.array(z.string()),
    /** By how often each is in your own prose. */
    frequent: z.array(z.object({ emoji: z.string(), uses: z.number() })),
  }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  // Which emoji fill your notes is a small fact about them: Pompom's screens and your terminal only.
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "emoji",
  run(ctx, { limit }) {
    return ctx.index().emojiUses(false, limit);
  },
  scoped({ scope }, { limit }) {
    return scope.emojiUses(limit);
  },
  format: (o) =>
    o.recent.length === 0 && o.frequent.length === 0
      ? "No emoji in your notes yet."
      : [
          `Recent: ${o.recent.join(" ") || "none"}`,
          `Frequent: ${o.frequent.map((f) => `${f.emoji} ${f.uses}`).join("  ") || "none"}`,
        ].join("\n"),
});

export const EMOJI_COMMANDS = [emojiSearch, emojiList, emojiRecent];
