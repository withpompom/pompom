import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { plainLines, propertiesAt, yamlIn } from "../markdown/properties-at.ts";
import { SOURCE_KINDS, type SourceKind } from "../migrate/kinds.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter, WriteResult } from "../write/writer.ts";
import { isMap, parseDocument } from "../yaml-quiet.ts";
import type { Vault } from "./vault.ts";

/** The vault's settings file, which also marks a folder as a Pompom vault. */
export const SETTINGS_FILE = "pompom.yaml";

/** Crockford's base 32, lower case: no i, l, o or u, so ids are easy to read and type. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export function randomId(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % 32];
  return out;
}

/**
 * A note's id: 10 characters, 50 bits, so even a vault of a million notes is unlikely to repeat
 * one. Short enough to read in a file.
 */
export const noteId = () => randomId(10);

/** A vault's id: 16 characters, so backups can be matched to their vault wherever it moves. */
export const vaultId = () => randomId(16);

/** on or off, and a YAML true or false read as the same (a hand edit may write either). */
const onOff = z.preprocess(
  (v) => (v === true ? "on" : v === false ? "off" : v),
  z.enum(["on", "off"]),
);

/** The settings Pompom knows, with the value used when one is missing or makes no sense. */
const SCHEMA = {
  version: { check: z.literal(1), fallback: 1 },
  id: { check: z.string().regex(/^[0-9a-hjkmnp-tv-z]{16}$/), fallback: undefined },
  private_tags: {
    check: z.array(z.string().regex(/^#?[^\s#]+$/)),
    fallback: [] as string[],
  },
  theme: { check: z.enum(["system", "light", "dark"]), fallback: "system" },
  /** The model that writes Ask's answers (step 15); one of Pompom's own list, so a typo sends nothing. */
  ask_model: {
    check: z.enum([
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-haiku-5-5",
      "claude-haiku-4-5-20251001",
    ]),
    fallback: "claude-sonnet-5-5",
  },
  /** Reminders as Mac and browser notifications (step 19); off, they still show in Today. */
  notifications: { check: onOff, fallback: "on" },
  /** Dim the rest (docs/keyboard-plan.md, section 5): while writing, every block but the one being written fades. Off until chosen. */
  dim_the_rest: { check: onOff, fallback: "off" },
  /** Spelling (docs/spelling-plan.md): marks under words that may be misspelt. On until switched off. */
  spelling: { check: onOff, fallback: "on" },
  /** Fixing clear typos as you type. Off until chosen. */
  fix_typos: { check: onOff, fallback: "on" },
  /** Completing a word from your own words, Tab to take it. Off until chosen. */
  complete_words: { check: onOff, fallback: "on" },
  /** Offering the next words of your phrases, with completion (docs/completion-plan.md, section 7). On until switched off. */
  complete_phrases: { check: onOff, fallback: "on" },
  /** Chinese names and terms of your own from Pinyin typed in Latin letters (docs/completion-plan.md, 15.3). On until switched off. */
  complete_pinyin: { check: onOff, fallback: "on" },
  /** Which English spelling is suggested; a word right in either is never marked. */
  english: { check: z.enum(["british", "american"]), fallback: "british" },
  /**
   * The skin tone new emoji are put in with (docs/emoji-plan.md, section 4), chosen at the picker's
   * tone button; emoji already in notes keep theirs. "none" is the default yellow.
   */
  emoji_skin_tone: {
    check: z.enum(["none", "light", "medium-light", "medium", "medium-dark", "dark"]),
    fallback: "none",
  },
  /**
   * Screenshots and their text may go to the cloud model (docs/capture-step5-plan.md, part B item
   * 5): off until turned on, which needs the authority to read private notes.
   */
  screenshots_to_cloud: { check: onOff, fallback: "off" },
  /**
   * Every screen capture is copied to the clipboard as well as saved (docs/capture-step5-plan.md,
   * item 17): on until turned off (6 December 2026, "yes, make it on by default"; off by default
   * from 24 November); a vault that set it off keeps it off; with it off, the key with Control copies
   * one capture.
   */
  captures_copy: { check: onOff, fallback: "on" },
  /** At hand's record of what you open (docs/at-hand-plan.md, section 3), kept on each Mac. On until switched off. */
  at_hand_remember: { check: onOff, fallback: "on" },
  /** Notes where the user dismissed the table's Private suggestion. */
  not_private: { check: z.array(z.string().min(1)), fallback: [] as string[] },
  /** Public pins in the Files panel: vault paths of notes and folders. Private ones are in Private/pins.yaml. */
  pins: { check: z.array(z.string().min(1)), fallback: [] as string[] },
  /**
   * The user's names for topics on the Graph (`graph: topics:`), read by the Graph with its own care;
   * here it is only known, so that it is not reported as a setting Pompom does not know.
   */
  graph: { check: z.object({}).loose(), fallback: undefined },
  /** Hours when only reminders marked ! interrupt, such as "22:00-07:30"; the rest wait. */
  /**
   * Each move in from another notebook (docs/migrate-plan.md): its id, a neutral label, the source
   * by a hash only, how many files, whether it was undone, and what stays quiet: a note's tasks, by
   * a hash of its path, or one task (tasks/quiet.ts), so no name and no words are in this file.
   */
  migrations: {
    check: z.array(
      z
        .object({
          id: z.string().regex(/^[0-9a-z-]{8,40}$/),
          label: z.string(),
          source: z.string().regex(/^[0-9a-f]{16,64}$/),
          at: z.number(),
          files: z.number(),
          undone: z.boolean().optional(),
          partial: z.boolean().optional(),
          from: z.enum(SOURCE_KINDS).optional(),
          note: z.string().optional(),
          done: z.number().int().min(0).optional(),
          landed: z.number().int().min(0).optional(),
          own: z.array(z.string().regex(/^[0-9a-f]{64}$/)).optional(),
          quiet: z.array(z.string().regex(/^[0-9a-f]{16,64}$/)).optional(),
          keptQuiet: z.array(z.string().regex(/^[0-9a-f]{16,64}$/)).optional(),
        })
        .loose(),
    ),
    fallback: [] as unknown[],
  },
  quiet_hours: {
    check: z.union([
      z.literal("off"),
      z.string().regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/),
    ]),
    hint: "off, or hours such as 22:00-07:30",
    fallback: "off",
  },
  // The morning notice of the day's tasks with no time (docs/reminders-review-plan.md, B4): on
  // at 09:00 by default (5 November 2026), another time, or off.
  morning_notice: {
    // Before 18:00, This evening: a later one would come after the day's work.
    check: z.union([z.literal("off"), z.string().regex(/^(0\d|1[0-7]):[0-5]\d$/)]),
    hint: "off, or a time before 18:00 such as 09:00",
    fallback: "09:00",
  },
} as const;

export type SettingName = keyof typeof SCHEMA;

export interface Settings {
  version: 1;
  /** Missing until the vault is first opened by a Pompom that writes. */
  id?: string;
  /** Tags that make a note private, without the `#`. */
  private_tags: string[];
  /** Light or dark screens; "system" follows the Mac. */
  theme: "system" | "light" | "dark";
  /** The model that writes Ask's answers. */
  ask_model:
    | "claude-sonnet-5-5"
    | "claude-opus-5-5"
    | "claude-haiku-5-5"
    | "claude-haiku-4-5-20251001";
  /** Reminders as notifications, or only in Today. */
  notifications: "on" | "off";
  /** Whether the blocks but the one being written fade while writing. */
  dim_the_rest: "on" | "off";
  /** Marks under words that may be misspelt. */
  spelling: "on" | "off";
  /** Fixing clear typos as you type. */
  fix_typos: "on" | "off";
  /** Completing a word from your own words. */
  complete_words: "on" | "off";
  /** Offering the next words of your phrases. */
  complete_phrases: "on" | "off";
  /** Chinese names from Pinyin. */
  complete_pinyin: "on" | "off";
  /** Which English spelling is suggested. */
  english: "british" | "american";
  /** The skin tone new emoji are put in with; "none" is the default yellow. */
  emoji_skin_tone: "none" | "light" | "medium-light" | "medium" | "medium-dark" | "dark";
  /** Whether At hand remembers what you open, on this Mac. */
  at_hand_remember: "on" | "off";
  /** Whether screenshots and their text may go to the cloud model. */
  screenshots_to_cloud: "on" | "off";
  /** Whether every screen capture is copied to the clipboard too. */
  captures_copy: "on" | "off";
  /** Quiet hours as "HH:MM-HH:MM", or "off". */
  quiet_hours: string;
  /** The morning notice's time as "HH:MM", or "off" (B4). */
  morning_notice: string;
  /** Notes where the user chose Not this note, by vault path. */
  not_private: string[];
  /** Pinned notes and folders that are public, by vault path. */
  pins: string[];
  /** The user's topic names, as written; the Graph reads them. */
  graph?: unknown;
  /** Each move in from another notebook. */
  migrations: MigrationRecord[];
}

/** A note's path as pompom.yaml keeps it in a move in's record: hashed, so no name is in the file. */
export const pathHash = (path: string) =>
  createHash("sha256").update(path.normalize("NFC")).digest("hex").slice(0, 24);

export interface MigrationRecord {
  id: string;
  label: string;
  source: string;
  at: number;
  files: number;
  undone?: boolean;
  /** Written before any file and cleared at the end: still set, the run was cut short. */
  partial?: boolean;
  from?: SourceKind;
  /** The run's own note, beside its lists. */
  note?: string;
  /** How many of its files had arrived, in the order of its lists. */
  done?: number;
  /** Of those, how many surely had: the rest are the batch that was being written. */
  landed?: number;
  /** The hashes its own note and lists had as written. */
  own?: string[];
  quiet?: string[];
  /** After an undo, the quiet notes it kept because the user had changed them: still quiet (Codex). */
  keptQuiet?: string[];
}

export interface SettingsRead {
  settings: Settings;
  /** Settings that were missing their file, did not parse, or made no sense. Never fixed silently. */
  problems: string[];
  /** The file's hash, for a safe write; null when there is no file. */
  hash: string | null;
  /** Settings written in the file that make no sense, so their usual value is used. */
  invalid?: SettingName[];
}

/**
 * Read the vault's settings. A setting that makes no sense is reported and its usual value used,
 * but the file is never changed to match: it is the user's to fix.
 */
export function readSettings(vault: Vault): SettingsRead {
  let bytes: Buffer;
  try {
    bytes = vault.readBytes(SETTINGS_FILE);
  } catch {
    return parseSettings(null);
  }
  return parseSettings(bytes);
}

/**
 * What a setting can be, in plain words, where there is something to say: its own hint, or the few
 * values it takes. Never the checker's own words, nor the values of one part of a longer setting.
 */
function canBe(name: SettingName, issue: z.core.$ZodIssue | undefined): string {
  const spec = SCHEMA[name];
  if ("hint" in spec) return `it can be ${spec.hint}`;
  if (issue?.code !== "invalid_value" || issue.path.length > 0) return "";
  const all = issue.values.map(String);
  return all.length === 1
    ? `it can only be ${all[0]}`
    : `it can be ${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;
}

/** Settings from the file's bytes, or null for no file, as readSettings reads them. */
export function parseSettings(bytes: Buffer | null): SettingsRead {
  if (bytes === null)
    return {
      settings: defaults(),
      problems: [`${SETTINGS_FILE} is missing; the usual settings are used.`],
      hash: null,
    };
  const hash = sha256(bytes);
  const doc = parseDocument(bytes.toString("utf8"));
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents)))
    return {
      settings: defaults(),
      problems: [
        `${SETTINGS_FILE} could not be read as settings (${doc.errors[0]?.message.split("\n")[0]?.replace(/:$/, "") ?? "not a list of settings"}); the usual settings are used until it is fixed.`,
      ],
      hash,
    };
  const raw = (doc.toJS() ?? {}) as Record<string, unknown>;
  const settings = defaults();
  const problems: string[] = [];
  const invalid: SettingName[] = [];
  for (const [name, value] of Object.entries(raw)) {
    const spec = SCHEMA[name as SettingName];
    if (!spec && RETIRED.has(name)) continue;
    if (!spec) {
      problems.push(`"${name}" is not a setting Pompom knows; it is left as it is and ignored.`);
      continue;
    }
    const parsed = spec.check.safeParse(value);
    if (parsed.success) {
      (settings as unknown as Record<string, unknown>)[name] =
        name === "private_tags"
          ? (parsed.data as string[]).map((t) => t.replace(/^#/, ""))
          : parsed.data;
    } else {
      invalid.push(name as SettingName);
      const can = canBe(name as SettingName, parsed.error.issues[0]);
      problems.push(
        `"${name}" makes no sense as written${can && ` (${can})`}; the usual value is used until it is fixed.`,
      );
    }
  }
  return { settings, problems, hash, invalid };
}

/**
 * Settings Pompom once kept and no longer does, left in the file as written and passed over in
 * silence: `echoes_by_meaning`, the Settings row the user dropped on 25 November 2026 (Maybes always on).
 */
const RETIRED = new Set(["echoes_by_meaning"]);

function defaults(): Settings {
  return {
    version: 1,
    private_tags: [],
    theme: "system",
    ask_model: "claude-sonnet-5-5",
    notifications: "on",
    dim_the_rest: "off",
    spelling: "on",
    fix_typos: "on",
    complete_words: "on",
    complete_phrases: "on",
    complete_pinyin: "on",
    english: "british",
    emoji_skin_tone: "none",
    at_hand_remember: "on",
    screenshots_to_cloud: "off",
    captures_copy: "on",
    quiet_hours: "off",
    morning_notice: "09:00",
    not_private: [],
    pins: [],
    migrations: [],
  };
}

/** A setting's value as it will be kept, or an error saying why it cannot be. */
export function checkSetting(name: SettingName, value: unknown): unknown {
  const parsed = SCHEMA[name].check.safeParse(value);
  if (!parsed.success) {
    const can = canBe(name, parsed.error.issues[0]);
    throw new Error(`"${name}" cannot be ${JSON.stringify(value)}${can && `: ${can}`}.`);
  }
  return parsed.data;
}

/**
 * Change one setting in the file, keeping everything else as written: comments, order, unknown
 * settings. Goes through the safe write path, so a hand edit made meanwhile is never overwritten.
 */
export function setSetting(
  writer: VaultWriter,
  name: SettingName,
  value: unknown,
  o: { author: string; expected?: string | null },
): WriteResult {
  const parsed = checkSetting(name, value);
  const current = readSettings(writer.vault);
  if (current.problems.some((p) => p.includes("could not be read")))
    throw new Error(`${SETTINGS_FILE} does not read as settings; fix it by hand first.`);
  const text = current.hash === null ? "" : writer.vault.read(SETTINGS_FILE);
  // An empty file starts as an empty map, written out in block style like the rest.
  const doc = parseDocument(text.trim() === "" ? "{}\n" : text);
  if (isMap(doc.contents) && doc.contents.items.length === 0) doc.contents.flow = false;
  doc.set(name, parsed);
  return writer.write({
    path: SETTINGS_FILE,
    content: doc.toString(),
    expected: o.expected === undefined ? current.hash : o.expected,
    author: o.author,
    reason: `Set ${name}`,
  });
}

/** Give the vault an id if it has none, as at the first start of a Pompom that writes. */
export function ensureVaultId(writer: VaultWriter): string {
  const { settings, invalid, problems } = readSettings(writer.vault);
  if (settings.id) return settings.id;
  // Only a missing id is made. One written but wrong is the user's to fix: a new one would cut
  // the vault off from its backups.
  if (invalid?.includes("id"))
    throw new Error(
      `The vault's id in ${SETTINGS_FILE} makes no sense as written. Put back the id it had: its backups are filed under it.`,
    );
  if (problems.some((p) => p.includes("could not be read")))
    throw new Error(`${SETTINGS_FILE} does not read as settings; fix it by hand first.`);
  const id = vaultId();
  setSetting(writer, "id", id, { author: "pompom" });
  return id;
}

/**
 * A note as Pompom makes one with nothing in it yet: an id it made at most, and no words. Any other
 * id or property is something set by someone, so a note with one is never taken as blank.
 */
export const isBlankNote = (text: string): boolean => BLANK.test(text);
const BLANK = new RegExp(String.raw`^(?:---\r?\nid: [${ALPHABET}]{10}\r?\n---(?:\r?\n|$))?\s*$`);

/**
 * Add an `id` property to a note Pompom is creating, keeping any properties it already has as
 * written. A note that already has an id keeps it; one whose properties nothing closes gets none.
 */
export function withNoteId(text: string, id: string = noteId()): { text: string; id: string } {
  const at = propertiesAt(text);
  // Properties opened and not closed: a block above them would make them words, a private tag among
  // them, so the words are kept as given, without an id.
  if (at.kind === "open") return { text, id: "" };
  if (at.kind === "none")
    return {
      text: `${text.slice(0, at.start)}---\nid: ${id}\n---\n\n${text.slice(at.start)}`,
      id,
    };
  const doc = parseDocument(yamlIn(text, at));
  if (doc.contents !== null && !isMap(doc.contents))
    throw new Error("The note's properties are not a list of names and values");
  const existing = isMap(doc.contents) ? doc.get("id") : undefined;
  if (typeof existing === "string" && existing.length > 0) return { text, id: existing };
  // An id that is a number or empty stays as written: a second `id:` line would make the whole block
  // unreadable, a private tag or a screenshot's mark with it.
  if (isMap(doc.contents) && doc.has("id")) return { text, id: "" };
  // A `{...}` map, or one indented whole: a line put in would break it, a private tag with it.
  if (!plainLines(yamlIn(text, at))) return { text, id: "" };
  return { text: `${text.slice(0, at.from)}id: ${id}${at.eol}${text.slice(at.from)}`, id };
}
