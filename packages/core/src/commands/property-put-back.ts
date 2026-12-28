// The properties an agent changed, read from the note's story, and the note with them put back:
// one reading for the margin's line, its refusal and `margin put-back-properties`, so they never
// disagree (docs/props-agent-line-plan.md, draft 5).

import { propertiesOf } from "../history/diff.ts";
import {
  type ClaimedProperty,
  claimProperties,
  GAP,
  type PropertyMap,
  type PropertyStep,
} from "../history/property-claims.ts";
import { propertiesAt, type TextEdit, withoutBlock, wordsFrom } from "../markdown/properties-at.ts";
import { isCollection, isMap, isScalar, parseDocument } from "../yaml-quiet.ts";
import type { Context } from "./context.ts";
import { putBackRefusal } from "./history-commands.ts";
import { CommandError } from "./registry.ts";

/** Steps read since the checkpoint, as the margin reads blocks' steps. */
const STEPS = 8;
/** A version is read only up to this many bytes. */
const CLAIMED = 100_000;
/**
 * The Private check reads a version up to the largest note Pompom reads at all (opened/writer.ts,
 * MAX_READ): a public note over CLAIMED is still put back (review, 22 November 2026).
 */
const CHECKED = 20 * 1024 * 1024;

/**
 * How private the version at a checkpoint was recorded as when it was saved (history's privacy
 * records, which keep the stricter mark when a session saved while private is checkpointed after
 * its tag was retired; Codex review, 22 November 2026). "private" refuses like a recent save's
 * record. A version with no record (older than the records, or not yet filled) is judged, as
 * before, by its own words under the settings of its time.
 */
export async function recordedAt(
  ctx: Context,
  path: string,
  commit: string,
): Promise<"private" | undefined> {
  try {
    const h = ctx.history();
    const tip = (await h.tip()) ?? commit;
    // A record that is listed but cannot be read is not the same as none. Read once, so the answer
    // and the check are of the same reading.
    const listed = await h.privacy.has(commit);
    const record = listed ? await h.privacy.read(commit) : null;
    if (listed && !record) return "private";
    const facts = await h.privacy.versionFacts(
      path,
      commit,
      tip,
      record?.files[path] ? { savedIn: commit, record } : {},
    );
    return facts.was === "private" ? "private" : undefined;
  } catch {
    // A record that cannot be read may say private: nothing is put back from it until it can be.
    return "private";
  }
}

/** The vault's settings at a commit, for the Private rule as it stood then; "unknown" if unread. */
export async function settingsAt(ctx: Context, commit: string): Promise<Buffer | null | "unknown"> {
  try {
    const got = await ctx.history().showWithin(commit, "pompom.yaml", 1024 * 1024);
    return got === "big" ? "unknown" : got;
  } catch {
    return "unknown";
  }
}

const byOf = (author: string): PropertyStep["by"] => {
  const a = author.toLowerCase();
  if (a === "you" || a === "pompom") return "you";
  if (a === "another app") return "another app";
  return { agent: author };
};

/** Where a value given back comes from: a checkpoint's commit, or a recent save's row. */
const SAVE = "save:";

/**
 * The note's property steps from the checkpoint `from` to `text`, oldest first: each checkpoint
 * after it (up to STEPS), then the saves not yet in a checkpoint. What cannot be read (a version
 * too big, front matter that is not a map, steps past the limit) is a gap.
 */
export async function propertyStepsFor(
  ctx: Context,
  path: string,
  from: { commit: string },
  log: { commit: string; author: string }[],
  text: string,
): Promise<(PropertyStep | typeof GAP)[]> {
  const out: (PropertyStep | typeof GAP)[] = [];
  const mapOf = (b: Buffer | null | "big"): PropertyMap | null =>
    b === "big" ? null : (propertiesOf(b?.toString("utf8") ?? "") ?? null);
  const push = (
    before: PropertyMap | null,
    after: PropertyMap | null,
    author: string,
    source: string,
  ) => {
    if (!before || !after) out.push(GAP);
    else out.push({ before, after, by: byOf(author), source });
  };
  const at = log.indexOf(from as (typeof log)[number]);
  const steps = log.slice(0, at < 0 ? 0 : at).reverse();
  let prev = from.commit;
  let prevMap = mapOf(await ctx.history().showWithin(prev, path, CLAIMED));
  for (const c of steps.slice(0, STEPS)) {
    const m = mapOf(await ctx.history().showWithin(c.commit, path, CLAIMED));
    push(prevMap, m, c.author, prev);
    prev = c.commit;
    prevMap = m;
  }
  if (steps.length > STEPS) {
    out.push(GAP);
    prevMap = null;
  }
  const records = ctx.writer().records;
  const { rows, more } = records.openVersions(path, STEPS);
  const now = propertiesOf(text) ?? null;
  for (let i = 0; i < rows.length; i++) {
    const v = rows[i];
    if (!v) continue;
    const before = v.hash ? mapOf(records.contentWithin(v.id, CLAIMED)) : {};
    // The text before the first save is the last checkpoint's: a difference is a change made
    // outside Pompom's saves, by another app.
    if (i === 0 && prevMap && before && JSON.stringify(prevMap) !== JSON.stringify(before))
      push(prevMap, before, "another app", prev);
    const next = rows[i + 1];
    const after = next
      ? next.hash
        ? mapOf(records.contentWithin(next.id, CLAIMED))
        : {}
      : more
        ? null
        : now;
    push(before, after, v.author, `${SAVE}${v.id}`);
  }
  // No saves since the last checkpoint read, yet the file differs: another app wrote it.
  if (!rows.length && prevMap && now && JSON.stringify(prevMap) !== JSON.stringify(now))
    push(prevMap, now, "another app", prev);
  return out;
}

/** The agents' property changes still standing, from the checkpoint `from`. */
export async function claimedProperties(
  ctx: Context,
  path: string,
  from: { commit: string },
  log: { commit: string; author: string }[],
  text: string,
): Promise<ClaimedProperty[]> {
  const now = propertiesOf(text);
  if (!now) return [];
  return claimProperties(await propertyStepsFor(ctx, path, from, log, text), now);
}

/** The front matter at the top of a note's text: where its YAML starts and ends, and its line ending. */
export function frontMatterAt(
  text: string,
): { start: number; from: number; to: number; end: number; eol: string } | null {
  // Where the parser reads them, after a byte order mark too, as propertiesOf does (Codex review):
  // else Undo would put a second block above the note's own.
  const at = propertiesAt(text);
  if (at.kind === "none") return null;
  // Opened and never closed, or with a line ending YAML does not know in them: nothing to put back into.
  if (at.kind === "open" || /\r(?!\n)/.test(text.slice(at.start, at.end)))
    throw new CommandError("refused", "These properties could not be read to put them back.");
  return at;
}

/**
 * The note with the claimed fields put back: edited as a YAML document, so comments, quoting and the
 * other fields' order stay; a value that is the checkpoint's own keeps the checkpoint's writing; the
 * body is byte for byte.
 */
export function propertiesBack(text: string, wasText: string, claims: ClaimedProperty[]): string {
  const at = frontMatterAt(text);
  const wasAt = frontMatterAt(wasText);
  const yamlOf = (t: string, a: ReturnType<typeof frontMatterAt>) =>
    a ? t.slice(a.from, a.to) : "";
  const doc = parseDocument(yamlOf(text, at).trim() === "" ? "{}\n" : yamlOf(text, at));
  const then = parseDocument(
    yamlOf(wasText, wasAt).trim() === "" ? "{}\n" : yamlOf(wasText, wasAt),
  );
  if (doc.errors.length || then.errors.length || !isMap(doc.contents) || !isMap(then.contents))
    throw new CommandError("refused", "These properties could not be read to put them back.");
  // Two keys that name one field (`true:` and `"true":`): which one Undo means cannot be told, so it
  // is refused rather than the wrong one changed (Claude review).
  const named = (d: typeof doc) =>
    isMap(d.contents)
      ? d.contents.items.map((p) => nameOf(isScalar(p.key) ? p.key.value : p.key))
      : [];
  for (const d of [doc, then]) {
    const names = named(d);
    if (new Set(names).size !== names.length)
      throw new CommandError("refused", "These properties could not be put back as they were.");
  }
  // Properties written from none are written one per line, as Pompom writes them.
  if (yamlOf(text, at).trim() === "") doc.contents.flow = false;
  const thenMap = propertiesOf(wasText) ?? {};
  // A field's key as the YAML has it: `1` is a number there, "1" in the claims (Codex review).
  const keyOf = (d: typeof doc, field: string): unknown => {
    if (!isMap(d.contents)) return field;
    for (const p of d.contents.items) {
      const k: unknown = isScalar(p.key) ? p.key.value : p.key;
      if (nameOf(k) === field) return k;
    }
    return field;
  };
  // The checkpoint's own value, type and all: a date is not the string that prints the same.
  const isTheirs = (c: ClaimedProperty) =>
    Object.hasOwn(c, "back") &&
    Object.hasOwn(thenMap, c.field) &&
    typed(thenMap[c.field]) === typed(c.back);
  for (const c of claims) {
    // A field the note no longer has comes back under the checkpoint's key (`true`, not "true").
    // Only a true/false or number key: any other is named by its text, as the claim has it (Codex).
    const old = keyOf(then, c.field);
    const key =
      named(doc).includes(c.field) || (typeof old !== "boolean" && typeof old !== "number")
        ? keyOf(doc, c.field)
        : old;
    if (!Object.hasOwn(c, "back")) {
      doc.delete(key);
      continue;
    }
    const node = then.get(keyOf(then, c.field), true) as { clone?: () => unknown } | undefined;
    if (isTheirs(c) && node?.clone) {
      doc.set(key, node.clone());
      continue;
    }
    // A value of the agents' or yours: written in the style the field has now ([a, b] stays so).
    const was = doc.get(key, true) as { flow?: boolean } | undefined;
    const fresh = doc.createNode(c.back) as { flow?: boolean };
    if (was && isCollection(was) && isCollection(fresh)) fresh.flow = was.flow === true;
    doc.set(key, fresh);
  }
  const eol = at?.eol ?? wasAt?.eol ?? (text.includes("\r\n") ? "\r\n" : "\n");
  const empty = isMap(doc.contents) && doc.contents.items.length === 0;
  // A value given back that is the checkpoint's own is copied from the checkpoint's text.
  const theirs = new Set(claims.filter(isTheirs).map((c) => c.field));
  const fields = new Set(claims.map((c) => c.field));
  const src = yamlOf(text, at);
  const was = yamlOf(wasText, wasAt);
  // The checkpoint's text first; if that does not read back as meant, the library's writing of the
  // same values (Codex review: a kept |+ scalar took the next blank line).
  const kept =
    spliced(src, was, doc, fields, theirs, eol) ?? spliced(src, was, doc, fields, new Set(), eol);
  // A block that splits by field but cannot be spliced is refused, never rewritten whole (rule 5).
  if (kept === null && spansOf(src) !== null)
    throw new CommandError("refused", "These properties could not be put back as they were.");
  // Your own comment lines stay even when no property is left (Claude review).
  const commentsOnly = empty && kept !== null && kept.trim() !== "";
  const yaml = commentsOnly ? (kept as string) : empty ? "" : (kept ?? whole(doc, eol));
  // Never write properties that do not read back as meant, such as an alias whose anchor was put back
  // without it (Claude review): refused, so the note stays as it is.
  if (!empty && readsAs(yaml) === null)
    throw new CommandError("refused", "These properties could not be put back as they were.");
  // A byte order mark stays first, before the properties, as the note had it.
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = at ? text.slice(at.end) : text.slice(bom.length);
  // A note that had no properties then, and has none left, gets no empty block.
  // Words under it that start with a fence line stay words: the block is kept, empty, then, as
  // taking out an icon or an alias does (Codex's read of every writer, 18 December 2026).
  return empty && !wasAt && !commentsOnly
    ? at
      ? withoutBlock(text, at)
      : text
    : `${at ? text.slice(0, at.from) : `${bom}---${eol}`}${yaml}${at ? text.slice(at.to, at.end) : `---${eol}`}${body}`;
}

/** The put-back as one edit on the properties, every word under them left (`joinsProperties`). */
export function propertiesEdit(text: string, next: string): TextEdit {
  const to = wordsFrom(text);
  return { from: 0, to, insert: next.slice(0, next.length - (text.length - to)) };
}

/** The whole block written by the YAML library; refused when it cannot be written (an alias left
 * without its anchor). */
function whole(doc: ReturnType<typeof parseDocument>, eol: string): string {
  try {
    return withEol(doc.toString({ lineWidth: 0, flowCollectionPadding: false }), eol);
  } catch {
    throw new CommandError("refused", "These properties could not be put back as they were.");
  }
}

/** A key as the properties name it: `null:` and `~:` are the field "", others their text. */
function nameOf(k: unknown): string {
  return k === null || k === undefined ? "" : String(k);
}

/** A value as JSON with every date and string marked by its type, so a date, the string that prints
 * the same and an object that looks like a marked date all differ (Codex recheck). */
function typed(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, key, v) {
    const raw = this[key];
    if (raw instanceof Date) return `D:${raw.toISOString()}`;
    return typeof raw === "string" ? `S:${raw}` : v;
  });
}

/** The properties' values as JSON, or null when they cannot be read (an alias with no anchor). */
function readsAs(yaml: string | ReturnType<typeof parseDocument>): string | null {
  try {
    const d = typeof yaml === "string" ? parseDocument(yaml.trim() === "" ? "{}\n" : yaml) : yaml;
    if (d.errors.length) return null;
    return typed(d.toJS() ?? {});
  } catch {
    return null;
  }
}

/** Every line ending made the note's own. */
function withEol(s: string, eol: string): string {
  return eol === "\r\n" ? s.replace(/\r?\n/g, "\r\n") : s.replace(/\r\n/g, "\n");
}

/** Where each top-level property's own lines are: from its key's line to its value's last line. */
type Spans = Map<string, { from: number; to: number; key: string }>;

/** Null when the block is not a plain block map of distinct scalar keys (then it is written whole). */
function spansOf(src: string): Spans | null {
  const out: Spans = new Map();
  if (src.trim() === "") return out;
  const d = parseDocument(src);
  if (d.errors.length || !isMap(d.contents) || d.contents.flow) return null;
  const lineStart = (i: number) => src.lastIndexOf("\n", i - 1) + 1;
  const lineEnd = (i: number) => {
    if (i > 0 && src[i - 1] === "\n") return i;
    const n = src.indexOf("\n", i);
    return n < 0 ? src.length : n + 1;
  };
  for (const p of d.contents.items) {
    if (!isScalar(p.key) || !p.key.range) return null;
    // A key that is not text, a number or true/false (named as Pompom reads it: `True:` is the
    // field "true"), or an indented block, is written whole (Claude review; Codex recheck).
    const kind = typeof p.key.value;
    if (kind !== "string" && kind !== "number" && kind !== "boolean") return null;
    const key = String(p.key.value);
    if (out.has(key) || p.key.range[0] !== lineStart(p.key.range[0])) return null;
    const v = p.value as { range?: [number, number, number] } | null;
    // The value's own end, not its node's: comment lines after an empty value are not the value's
    // (Codex review), and stay in the gap between properties.
    const end = v?.range ? v.range[1] : p.key.range[1];
    out.set(key, {
      from: lineStart(p.key.range[0]),
      to: lineEnd(end),
      key: src.slice(p.key.range[0], p.key.range[1]),
    });
  }
  // Each property ends where the next begins, at the latest: a value's reach never takes another's lines.
  const spans = [...out.values()];
  for (let i = 0; i + 1 < spans.length; i++) {
    const s = spans[i] as { from: number; to: number; key: string };
    s.to = Math.min(s.to, (spans[i + 1] as { from: number }).from);
  }
  return out;
}

/**
 * The properties block with only the claimed fields' own lines changed (words, rule 5): every
 * other byte, spacing, quoting, comments and list indents included, is the note's as it stands. A
 * field given back as the checkpoint had it is copied from the checkpoint's text; any other is written
 * by the YAML library. Null when the block cannot be split by field, so the caller writes it whole.
 */
function spliced(
  src: string,
  was: string,
  doc: ReturnType<typeof parseDocument>,
  fields: Set<string>,
  theirs: Set<string>,
  eol: string,
): string | null {
  if (!isMap(doc.contents)) return null;
  const now = spansOf(src);
  if (!now) return null;
  const then = spansOf(was);
  const order: string[] = [];
  for (const p of doc.contents.items) {
    // A field set by the code above has a plain key, one read from the note a scalar node.
    const k: unknown = isScalar(p.key) ? p.key.value : p.key;
    if (typeof k !== "string" && typeof k !== "number" && typeof k !== "boolean") return null;
    order.push(nameOf(k));
  }
  // New lines take the block's own line ending, where it has one.
  const own = src === "" ? eol : src.includes("\r\n") ? "\r\n" : "\n";
  const written = (key: string): string => {
    const span = theirs.has(key) ? then?.get(key) : undefined;
    if (span) {
      const piece = was.slice(span.from, span.to);
      return withEol(piece.endsWith("\n") ? piece : `${piece}\n`, own);
    }
    const one = parseDocument("{}\n");
    if (isMap(one.contents)) one.contents.flow = false;
    const real = isMap(doc.contents)
      ? doc.contents.items.find((p) => nameOf(isScalar(p.key) ? p.key.value : p.key) === key)
      : undefined;
    const node = real?.value as { clone?: () => unknown } | undefined;
    const realKey: unknown = real ? (isScalar(real.key) ? real.key.value : real.key) : key;
    // The library writes a `false` key as `? false` on a line of its own: written by its text, then
    // given the note's own spelling below (Codex review).
    one.set(
      typeof realKey === "boolean" ? String(realKey) : realKey,
      node?.clone ? node.clone() : node,
    );
    let line = one.toString({ lineWidth: 0, flowCollectionPadding: false });
    // The key as the note (or the checkpoint) wrote it, `True:` and `0x10:` included: only the
    // value is the library's (Claude review).
    const asWritten = now?.get(key)?.key ?? then?.get(key)?.key;
    const libKey = (() => {
      const k = parseDocument(line).contents;
      const first = isMap(k) ? k.items[0]?.key : undefined;
      return isScalar(first) && first.range
        ? line.slice(first.range[0], first.range[1])
        : undefined;
    })();
    const spelt = asWritten ?? (typeof realKey === "boolean" ? String(realKey) : undefined);
    if (spelt !== undefined && libKey !== undefined && line.startsWith(libKey))
      line = spelt + line.slice(libKey.length);
    return withEol(line, own);
  };
  // A value that cannot be written alone (an alias whose anchor is elsewhere) gives up the splice.
  try {
    return splice();
  } catch {
    return null;
  }
  function splice(): string | null {
    let out = "";
    let at = 0;
    for (const [key, span] of now as Spans) {
      out += src.slice(at, span.from);
      if (!fields.has(key)) out += src.slice(span.from, span.to);
      else if (order.includes(key)) out += written(key);
      at = span.to;
    }
    out += src.slice(at);
    for (const key of order) {
      if ((now as Spans).has(key)) continue;
      if (out !== "" && !out.endsWith("\n")) out += own;
      out += written(key);
    }
    // The text must read back as exactly the properties meant, in the same order: an alias whose
    // anchor moved, or anything the spans got wrong, falls back to writing the block whole.
    const read = readsAs(out);
    return read !== null && read === readsAs(doc) ? out : null;
  }
}

/**
 * The Private rule for putting the claimed fields back, on the note as it would be after: checked
 * against every version a value given back comes from, each with the settings of its time (a
 * recent save's, today's: saves are minutes old). A source that cannot be read counts as private.
 */
export async function propertiesRefusal(
  ctx: Context,
  path: string,
  text: string,
  next: string,
  claims: ClaimedProperty[],
): Promise<string | undefined> {
  const after = Buffer.from(next, "utf8");
  // The words as they are now first: taking out a tag an agent added must not make a private
  // note's words public.
  const nowRefused = putBackRefusal(ctx, path, after, Buffer.from(text, "utf8"));
  if (nowRefused) return nowRefused;
  return sourcesRefusal(
    ctx,
    path,
    after,
    claims.flatMap((c) => c.sources),
  );
}

/**
 * The Private rule for values given back from these versions into the note as it would be
 * (`after`): each source judged with the settings of its time, a recent save by its privacy as
 * recorded. A source that cannot be read counts as private.
 */
export async function sourcesRefusal(
  ctx: Context,
  path: string,
  after: Buffer,
  list: string[],
): Promise<string | undefined> {
  const sources = new Set(list);
  for (const s of sources) {
    if (s.startsWith(SAVE)) {
      const id = Number(s.slice(SAVE.length));
      const bytes = ctx.writer().records.contentWithin(id, CHECKED);
      // The save's privacy as recorded when it was saved, as History's put-back judges it (Codex
      // review): a tag unmarked since must not let a private value back into a public note.
      const recorded = ctx.writer().records.versionPrivacy(id);
      const r = putBackRefusal(
        ctx,
        path,
        after,
        bytes === "big" ? null : bytes,
        undefined,
        bytes === "big" ? "unknown" : recorded,
      );
      if (r) return r;
      continue;
    }
    const bytes = await ctx.history().showWithin(s, path, CHECKED);
    const r = putBackRefusal(
      ctx,
      path,
      after,
      bytes === "big" ? null : bytes,
      await settingsAt(ctx, s),
      bytes === "big" ? "unknown" : await recordedAt(ctx, path, s),
    );
    if (r) return r;
  }
  return undefined;
}
