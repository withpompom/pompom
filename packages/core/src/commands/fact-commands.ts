// The tag and property menus' commands (docs/completion-plan.md, 15.2): your tags that begin with
// what was typed after `#`, and in a note's properties the keys and the values used before, the
// most used first, weighed by the note being written and the notes around it. In a note that is
// not private, only public notes count, and your private tags are offered by name for what they
// do, with no count. A caller without Private access is told public notes only, with no context.
// And your own abbreviations (15.5), read the same way.

import { createHash } from "node:crypto";
import { z } from "zod";
import { parseNote } from "../markdown/parse.ts";
import { propertyKeyText, propertyValueText, type ValueKind } from "../markdown/property-value.ts";
import { classifyNote, readPolicy, tagKey } from "../privacy/classify.ts";
import { tagStarts } from "../search/facts.ts";
import type { FactNear } from "../search/store.ts";
import { type AbbrevRow, readAbbrevs } from "../spell/abbrevs.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { defineCommand } from "./registry.ts";
import { nearOf } from "./spell-commands.ts";

const READ = { vault: "read", cache: "read" } as const;
/** The properties' keys that hold tags, in any capitals, as the parser reads them (parse.ts). */
const TAG_KEYS = /^tags?$/i;

const note = z
  .string()
  .min(1)
  .optional()
  .describe("The note being written, by its path: its words and the notes around it weigh more");
const text = z
  .string()
  .max(4_000_000)
  .optional()
  .describe(
    "The note being written as it is now, unsaved changes and all: it counts as private only if these words are",
  );
const limit = z.number().int().min(1).max(50).default(8).describe("At most this many");
const start = z.string().max(200).default("").describe("What was typed so far");

/**
 * Who the rows are counted for: with no note, every note (Pompom's own screens and the terminal
 * holding its grant); in a note, every note only when it is private both as saved and as written
 * now, otherwise public notes only (section 8), so a private tag or value never reaches a public
 * note by a press of Tab.
 */
function audience(
  ctx: Context,
  path?: string,
  words?: string,
): { publicOnly: boolean; near: FactNear } {
  if (!path) return { publicOnly: false, near: {} };
  const saved = ctx.index().privacyOf(path) === "private";
  // Not private as saved: public notes only, whatever the words say, so they are not read (a whole
  // parse of a long note on every ask of the menu).
  const now =
    saved &&
    (words === undefined || classifyNote(path, words, readPolicy(ctx.vault())) === "private");
  const publicOnly = !(saved && now);
  return { publicOnly, near: nearOf(ctx, path, publicOnly)() };
}

const tagRow = z.object({
  tag: z.string(),
  /** How many notes use it, for this audience; none for a private tag offered in a public note. */
  notes: z.number().optional(),
  /** One of your private tags: taking it makes the note private. */
  private: z.boolean(),
  /** The tag as written in the properties' `tags` list, quoted when it needs to be. */
  write: z.string(),
});

/** Your private tags, as written in the settings, that go on from `start`. */
function privateTagsFrom(ctx: Context, lo: string): string[] {
  if (readPolicy(ctx.vault()).tags === null) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of readSettings(ctx.vault()).settings.private_tags) {
    const tag = raw.normalize("NFC").replace(/^#/, "");
    const key = tagKey(tag);
    if (!tag || seen.has(key) || !tagStarts(tag).some((p) => p.startsWith(lo))) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** Rows with how each is written in the properties; one no line writes back the same is left out. */
function written<T>(rows: T[], of: (r: T) => [string, ValueKind]): (T & { write: string })[] {
  const out: (T & { write: string })[] = [];
  for (const r of rows) {
    const write = propertyValueText(...of(r));
    if (write !== undefined) out.push({ ...r, write });
  }
  return out;
}
const withWrite = <T extends { tag: string }>(rows: T[]) => written(rows, (r) => [r.tag, "text"]);

const typing = z
  .object({ from: z.number().int().min(0), to: z.number().int().min(0) })
  .optional()
  .describe(
    "Where in `text` the tag being typed is, `#` and all: the note's saved copy may hold it half typed, and it is not counted for the note",
  );

/**
 * The note being written's tags as saved that its words now, less the tag being typed, no longer
 * hold: a tag half typed and saved meanwhile (`#proj` on the way to `#project`) is not counted
 * for that note, nor offered back when only it used it. Tags as written, case and all, as the
 * index counts them.
 */
function goneFromNote(
  ctx: Context,
  path: string | undefined,
  words: string | undefined,
  span: { from: number; to: number } | undefined,
  lo: string,
  publicOnly: boolean,
): Set<string> {
  if (!path || words === undefined) return new Set();
  if (span && (span.from > span.to || span.to > words.length)) return new Set();
  const saved = ctx.index().noteTagsFrom(path, lo, publicOnly);
  if (!saved.length) return new Set();
  // With no tag being typed (a row taken: the words with it written), the words as they are.
  const left = span ? words.slice(0, span.from) + words.slice(span.to) : words;
  const now = tagsOf(path, left);
  return new Set(saved.filter((t) => !now.has(t.normalize("NFC"))));
}

/**
 * A note's tags from its words, kept for the last few by a hash of the words: while a tag is typed
 * the menu asks at each letter, and the words less the tag being typed are the same each time, so
 * a long note is parsed once per tag, not once per letter. The hash is of the UTF-16 code units, as
 * parseNoteKept's: as UTF-8 a lone surrogate and U+FFFD are the same bytes.
 */
function tagsOf(path: string, words: string): ReadonlySet<string> {
  const key = `${path}\0${createHash("sha256").update(Buffer.from(words, "utf16le")).digest("base64")}`;
  let tags = TAGS.get(key);
  if (tags) TAGS.delete(key);
  else tags = new Set(parseNote(path, words).tags.map((t) => t.normalize("NFC")));
  TAGS.set(key, tags);
  if (TAGS.size > TAGS_KEPT) TAGS.delete(TAGS.keys().next().value as string);
  return tags;
}
const TAGS = new Map<string, ReadonlySet<string>>();
const TAGS_KEPT = 8;

export const tagsList = defineCommand({
  name: "tags list",
  summary:
    "Your tags that begin with what was typed, or have a part after / that does, the most used first",
  input: z.object({ start, note, text, typing, limit }),
  output: z.object({ tags: z.array(tagRow) }),
  positional: ["start"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, input) {
    const lo = input.start.normalize("NFC").toLowerCase().replace(/^#/, "");
    const { publicOnly, near } = audience(ctx, input.note, input.text);
    const mine = privateTagsFrom(ctx, lo);
    const privateKeys = new Set(mine.map(tagKey));
    const gone = goneFromNote(ctx, input.note, input.text, input.typing, lo, publicOnly);
    const found = ctx
      .index()
      .factTags(lo, publicOnly, input.limit, { ...near, gone })
      .map((r) => ({ ...r, private: privateKeys.has(tagKey(r.tag)) }));
    // Your private tags are your own setting, not a note's text, so each is offered in every note,
    // by name, saying what it does; in a public note with no count, which would tell of private notes.
    const shown = new Set(found.map((r) => tagKey(r.tag)));
    const extra = mine.filter((t) => !shown.has(tagKey(t))).map((tag) => ({ tag, private: true }));
    const keep = Math.max(0, input.limit - extra.length);
    return { tags: withWrite([...found.slice(0, keep), ...extra].slice(0, input.limit)) };
  },
  scoped({ scope }, input) {
    // A restricted caller is not the editor: it sends no words, so nothing of the note is left out.
    const lo = input.start.normalize("NFC").toLowerCase().replace(/^#/, "");
    return {
      tags: withWrite(
        scope.factTags(lo, input.limit, input.note).map((r) => ({ ...r, private: false })),
      ),
    };
  },
  format: (o) =>
    o.tags
      .map(
        (t) =>
          `#${t.tag}${t.private ? "  (makes a note private)" : ""}${t.notes !== undefined ? `  ${t.notes}` : ""}`,
      )
      .join("\n"),
});

/** Keys with how each is written; one no line writes back as itself is left out. */
function keyed(rows: { key: string; notes: number }[]) {
  const out: { key: string; notes: number; write: string }[] = [];
  for (const r of rows) {
    const write = propertyKeyText(r.key);
    if (write !== undefined) out.push({ ...r, write });
  }
  return out;
}

export const propertiesKeys = defineCommand({
  name: "properties keys",
  summary: "The properties' keys used before that begin with what was typed, the most used first",
  input: z.object({ start, note, text, limit }),
  output: z.object({
    keys: z.array(
      z.object({
        key: z.string(),
        notes: z.number(),
        /** The key as written before `: `, quoted when it needs to be. */
        write: z.string(),
      }),
    ),
  }),
  positional: ["start"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, input) {
    const { publicOnly, near } = audience(ctx, input.note, input.text);
    return { keys: keyed(ctx.index().factKeys(input.start, publicOnly, input.limit, near)) };
  },
  scoped({ scope }, input) {
    return { keys: keyed(scope.factKeys(input.start, input.limit, input.note)) };
  },
  format: (o) => o.keys.map((k) => `${k.key}  ${k.notes}`).join("\n"),
});

export const propertiesValues = defineCommand({
  name: "properties values",
  summary:
    "The values used before for a property's key that begin with what was typed, the most used first, each with how it is written",
  input: z.object({
    key: z.string().min(1).max(200).describe("The property's key, as written"),
    start,
    note,
    text,
    limit,
  }),
  output: z.object({
    values: z.array(
      z.object({
        value: z.string(),
        kind: z.enum(["text", "number", "bool", "date"]),
        notes: z.number(),
        /** The value as written after `key: ` or `- `, quoted when it needs to be to keep its meaning. */
        write: z.string(),
      }),
    ),
  }),
  positional: ["key"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, input) {
    const { publicOnly, near } = audience(ctx, input.note, input.text);
    // Tags in the properties are the same list as after `#`.
    const rows = TAG_KEYS.test(input.key)
      ? ctx
          .index()
          .factTags(
            input.start.normalize("NFC").toLowerCase().replace(/^#/, ""),
            publicOnly,
            input.limit,
            near,
          )
          .map((t) => ({ value: t.tag, kind: "text" as const, notes: t.notes }))
      : ctx.index().factValues(input.key, input.start, publicOnly, input.limit, near);
    return { values: written(rows, (r) => [r.value, r.kind]) };
  },
  scoped({ scope }, input) {
    const rows = TAG_KEYS.test(input.key)
      ? scope
          .factTags(
            input.start.normalize("NFC").toLowerCase().replace(/^#/, ""),
            input.limit,
            input.note,
          )
          .map((t) => ({ value: t.tag, kind: "text" as const, notes: t.notes }))
      : scope.factValues(input.key, input.start, input.limit, input.note);
    return { values: written(rows, (r) => [r.value, r.kind]) };
  },
  format: (o) => o.values.map((v) => `${v.write}  ${v.notes}`).join("\n"),
});

const abbrevRow = z.object({
  /** The short form, in capitals: "WM", "LLM". */
  short: z.string(),
  /** Its one meaning, as written most. */
  long: z.string(),
  /** A Chinese long form: offered only after the short form, never from letters. */
  zh: z.boolean(),
  uses: z.number(),
  /** Where it is defined, by path, at most five, the note being written first. */
  notes: z.array(z.string()),
  /** How many notes define it, for this audience. */
  defined: z.number(),
});

/** The readings asked for, as rows: a start matches a short form or a long form's start. */
function abbrevRows(
  rows: AbbrevRow[],
  start: string,
  limit: number,
  near: { note?: string | undefined; context?: readonly string[] },
): z.infer<typeof abbrevRow>[] {
  const lo = start.normalize("NFC").toLowerCase();
  return readAbbrevs(rows, near)
    .filter(
      (a) => !lo || a.short.toLowerCase().startsWith(lo) || a.long.toLowerCase().startsWith(lo),
    )
    .slice(0, limit)
    .map((a) => {
      const own = near.note && a.notes.includes(near.note) ? [near.note] : [];
      return {
        short: a.short,
        long: a.long,
        zh: a.zh,
        uses: a.uses,
        notes: [...own, ...a.notes.filter((p) => p !== near.note)].slice(0, 5),
        defined: a.notes.length,
      };
    });
}

/** The query for a start: short forms beginning with it, and long forms; every one with none. */
const abbrevQuery = (start: string) =>
  start ? { short: start, long: start } : ({} as { short?: string; long?: string });

export const spellAbbreviations = defineCommand({
  name: "spell abbreviations",
  feature: "spelling",
  summary:
    "Your own abbreviations, as your notes define them (world model (WM)), with where each is defined",
  input: z.object({
    start: z
      .string()
      .max(200)
      .default("")
      .describe("Only those whose short or long form begins so"),
    note,
    text,
    limit: z.number().int().min(1).max(200).default(50).describe("At most this many"),
  }),
  output: z.object({ abbreviations: z.array(abbrevRow) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, input) {
    const { publicOnly, near } = audience(ctx, input.note, input.text);
    let rows = ctx.index().factAbbrevs(abbrevQuery(input.start), publicOnly);
    // For a note that is not private, only notes still public as read now: the index may not have
    // caught up with a private tag just added, and the editor asks this before Tab writes (Codex).
    if (publicOnly && input.note) {
      const policy = readPolicy(ctx.vault());
      const fresh = new Map<string, boolean>();
      rows = rows.filter((r) => {
        let ok = fresh.get(r.path);
        if (ok === undefined) {
          try {
            ok = classifyNote(r.path, ctx.vault().read(r.path), policy) === "public";
          } catch {
            ok = false;
          }
          fresh.set(r.path, ok);
        }
        return ok;
      });
    }
    return { abbreviations: abbrevRows(rows, input.start, input.limit, near) };
  },
  scoped({ scope }, input) {
    const rows = scope.factAbbrevs(abbrevQuery(input.start));
    const note = scope.factNote(input.note);
    return {
      abbreviations: abbrevRows(rows, input.start, input.limit, note ? { note } : {}),
    };
  },
  format: (o) =>
    o.abbreviations.length
      ? o.abbreviations
          .map(
            (a) =>
              `${a.short}  ${a.long}  (defined in ${a.defined} ${a.defined === 1 ? "note" : "notes"}: ${a.notes.join(", ")}${a.defined > a.notes.length ? ", …" : ""})`,
          )
          .join("\n")
      : "No abbreviations defined yet. Write one as world model (WM) and it is found.",
});

export const FACT_COMMANDS = [tagsList, propertiesKeys, propertiesValues, spellAbbreviations];
