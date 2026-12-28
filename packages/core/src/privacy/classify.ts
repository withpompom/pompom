// What is private, with three answers: public, private, or unknown. Unknown is never treated as
// public: wherever private text may not go, unknown text may not go either (rule 8, step 13).

import { createHash } from "node:crypto";
import { type ParsedNote, parseNoteAlone, privacyTags } from "../markdown/parse.ts";
import { FOLDER_RULE, inPrivateFolder } from "../vault/private.ts";
import { parseSettings, SETTINGS_FILE, type SettingsRead } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";

export type Privacy = "public" | "private" | "unknown";

/** The private tags in force, and a revision that changes whenever they do. */
export interface PrivacyPolicy {
  /** Lower case, without `#`. Null when the settings are missing, broken or make no sense. */
  tags: string[] | null;
  revision: string;
  /**
   * The screenshots setting (docs/capture-step5-plan.md, part B item 5): screenshots and their text
   * may go to the cloud model. Off when the settings cannot be read. Not part of the revision: it
   * changes what a cloud model may be sent, not how any note is classified.
   */
  screenshots: boolean;
}

/** The private tags from the vault's settings. Anything doubtful makes them unknown, never empty. */
export function readPolicy(vault: Vault): PrivacyPolicy {
  // The file is read every time; only the parse of the very same bytes is reused (the Ask bench:
  // the chain check asks for the policy once per note). A missing file is not kept.
  let bytes: Buffer;
  try {
    bytes = vault.readBytes(SETTINGS_FILE);
  } catch {
    return policyFromSettings(null);
  }
  if (!lastPolicy?.bytes.equals(bytes)) lastPolicy = { bytes, policy: policyFromSettings(bytes) };
  return copyPolicy(lastPolicy.policy);
}

/** The policy last parsed, by the exact bytes it was parsed from. */
let lastPolicy: { bytes: Buffer; policy: PrivacyPolicy } | undefined;
const copyPolicy = (p: PrivacyPolicy): PrivacyPolicy => ({
  tags: p.tags ? [...p.tags] : null,
  revision: p.revision,
  screenshots: p.screenshots,
});

/** The private tags in a settings file's bytes (null: no file), as at one point in history. */
export function policyFromSettings(bytes: Buffer | null): PrivacyPolicy {
  return policyOf(parseSettings(bytes));
}

function policyOf(r: SettingsRead): PrivacyPolicy {
  const broken =
    r.hash === null ||
    r.problems.some((p) => p.includes("could not be read")) ||
    (r.invalid ?? []).includes("private_tags");
  const tags = broken ? null : [...new Set(r.settings.private_tags.map(tagKey))].sort();
  // Read failing closed: on only when the file says so and can be read.
  const screenshots =
    r.hash !== null &&
    !r.problems.some((p) => p.includes("could not be read")) &&
    !(r.invalid ?? []).includes("screenshots_to_cloud") &&
    r.settings.screenshots_to_cloud === "on";
  return { tags, revision: policyRevision(tags), screenshots };
}

/**
 * A tag as compared: one Unicode form and lower case (Codex: "santé" typed with a separate accent
 * in settings must match the note's "santé", which the parser holds composed).
 */
export const tagKey = (t: string) => t.normalize("NFC").toLowerCase().replace(/^#/, "");

/**
 * What notes are judged by, to tell whether an index judged its own by it: the private tags, and
 * the test for the Private folder. In one value, so that a version of Pompom with an older test
 * judges them again too, and never leaves its own verdicts under the newer one's name.
 */
export const policyRevision = (tags: string[] | null) =>
  tags === null
    ? "unknown"
    : createHash("sha256")
        .update(JSON.stringify([FOLDER_RULE, tags]))
        .digest("hex")
        .slice(0, 16);

/** In the Private folder, at any depth, whatever the case. `Privateer.md` is not. One test, kept in vault/private.ts. */
export { inPrivateFolder };

/**
 * A note from its path and its tags (null when the note could not be read or parsed). The folder
 * decides first; a note with no tags cannot be private by tag, whatever the settings say.
 */
export function classifyTags(path: string, tags: string[] | null, policy: PrivacyPolicy): Privacy {
  if (inPrivateFolder(path)) return "private";
  if (tags === null) return "unknown";
  if (tags.length === 0) return "public";
  if (policy.tags === null) return "unknown";
  const marked = policy.tags;
  const hit = tags.some((t) => {
    const tag = tagKey(t);
    return marked.some((p) => tag === p || tag.startsWith(`${p}/`));
  });
  return hit ? "private" : "public";
}

/** An id that is safe to keep in records: short and plain, never text from the note. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * What privacy needs from a note: its tags, or null when they cannot be trusted (the properties
 * are broken, or the parser fell back), and its id if it is a plain one.
 */
export function noteFacts(path: string, text: string): { tags: string[] | null; id?: string } {
  const facts = keptFacts(path, text);
  return { tags: facts.tags ? [...facts.tags] : null, ...(facts.id ? { id: facts.id } : {}) };
}

/**
 * The screenshot mark in a note's properties (docs/capture-step5-plan.md, A.8, card 2): its own
 * property, `screenshot: true`, read failing closed, so any value but `false` marks (`yes`,
 * `"true"`, an imported note's own file name, an empty value); and the old spelling,
 * `captured: screenshot`, still read, so a note marked by hand under it stays protected.
 */
export function markedAsScreenshot(properties: Record<string, unknown>): boolean {
  if (properties.captured === "screenshot") return true;
  // Any capitalisation of the name marks too (an import's `Screenshot:`): it only ever closes.
  return Object.keys(properties).some(
    (k) => k.toLowerCase() === "screenshot" && properties[k] !== false,
  );
}

/**
 * The same of a parsed note: in its properties, or in ones an older writer left among its words
 * (`ParsedNote.hidden`), where one that cannot be read counts as a mark.
 */
export const noteMarkedAsScreenshot = (note: Pick<ParsedNote, "properties" | "hidden">): boolean =>
  markedAsScreenshot(note.properties) ||
  note.hidden.some((h) => h === null || markedAsScreenshot(h));

/**
 * Whether a note's properties say its text came from a screenshot (`markedAsScreenshot`); a note
 * the parser cannot take counts as one. Kept with the note's other facts.
 */
export function screenshotNote(path: string, text: string): boolean {
  return keptFacts(path, text).screenshot;
}

function keptFacts(path: string, text: string): NoteFacts {
  // The same path and the same text give the same facts: kept for the last few hundred notes, by
  // a hash of the text, so a check over many notes, again and again, parses each once.
  // Anything that is not text is not kept, and gets what the parser makes of it (fails closed).
  if (typeof text !== "string" || typeof path !== "string") return factsOf(path, text);
  const key = `${path}\0${createHash("sha256").update(text).digest("base64")}`;
  let facts = FACTS.get(key);
  if (facts) FACTS.delete(key);
  else facts = factsOf(path, text);
  FACTS.set(key, facts);
  if (FACTS.size > FACTS_KEPT) FACTS.delete(FACTS.keys().next().value as string);
  return facts;
}

/** Kept, never handed out: callers get copies. */
type NoteFacts = {
  readonly tags: readonly string[] | null;
  readonly id?: string;
  readonly screenshot: boolean;
};
const FACTS = new Map<string, NoteFacts>();
const FACTS_KEPT = 500;

function factsOf(path: string, text: string): NoteFacts {
  try {
    // Its own parse: a shared one could have been changed by whoever else holds it.
    const n = parseNoteAlone(path, text);
    const id = typeof n.id === "string" && SAFE_ID.test(n.id) ? n.id : undefined;
    return {
      tags: n.propertyError || !n.tagsComplete ? null : privacyTags(n),
      ...(id ? { id } : {}),
      screenshot: noteMarkedAsScreenshot(n),
    };
  } catch {
    return { tags: null, screenshot: true };
  }
}

/**
 * A note from its path and text (null when it could not be read). A file that is not a note,
 * outside the Private folder, is unknown here: whether it is private depends on the notes that
 * use it, which only the index knows.
 */
export function classifyNote(path: string, text: string | null, policy: PrivacyPolicy): Privacy {
  if (inPrivateFolder(path)) return "private";
  if (text === null) return "unknown";
  if (!/\.md$/i.test(path)) return "unknown";
  return classifyTags(path, noteFacts(path, text).tags, policy);
}

/** The stricter of two answers: private over unknown over public. */
export function stricter(a: Privacy, b: Privacy): Privacy {
  if (a === "private" || b === "private") return "private";
  if (a === "unknown" || b === "unknown") return "unknown";
  return "public";
}

export const PRIVACY_CODE: Record<Privacy, number> = { public: 0, private: 1, unknown: 2 };
export const PRIVACY_OF_CODE: Privacy[] = ["public", "private", "unknown"];

/**
 * A stored note's words for privacy (`privacyTags`): its tags and held `#` words, or null when its
 * tags were not sure or the row cannot be read, so the note counts as unknown.
 */
export function storedPrivacyTags(r: {
  tags: string;
  held?: string | null;
  tags_sure: number;
}): string[] | null {
  if (!r.tags_sure) return null;
  try {
    const tags = JSON.parse(r.tags) as string[];
    const held = r.held ? (JSON.parse(r.held) as string[]) : [];
    return [...tags, ...held];
  } catch {
    return null;
  }
}
