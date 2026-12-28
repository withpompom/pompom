// Ask's chain check (docs/ask-followups-plan.md, 4.2, 4.3 and 4.9): before a follow-up, Keep, Put
// in a note or an export, every note any turn of a thread depended on is classified again. A turn
// is private if anything it used is private now, unknown, a screenshot or gone, and every later
// turn, which was given it, is private too. Private status only ever moves toward private. A
// thread with a private turn goes to no cloud model at all. What the user typed, and the words the user sent
// with "Ask about this", are the user's and close nothing on the way to the model (24 November 2026,
// docs/private-strictness-plan.md, cards 1 and 3); where those words came from counts only when the
// thread is written into a note or handed on.
import { createHash } from "node:crypto";
import {
  type Dep,
  depKey,
  depPrivacy,
  HISTORY_CHANGED,
  type LinkPass,
  privacyNow,
  screenshotText,
} from "../privacy/boundary.ts";
import { noteFacts, type Privacy, readPolicy, stricter } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import type { ThreadTurn } from "../write/ask-threads.ts";

/**
 * How private the note at a path is, from core's own reading: the file and what the index knows.
 * Anything that cannot be read or told is "unknown"; the stricter of the two answers wins.
 */
export function originPrivacy(
  vault: Vault,
  index: SearchIndex,
  path: string,
  same?: OriginIdentity,
): Privacy {
  let text: string | null = null;
  try {
    // Exactly this path, never through a link that leads elsewhere.
    text = vault.readExact(path).toString("utf8");
  } catch {
    return "unknown";
  }
  // Private by the file itself, or by a saved answer's sources (docs/answer-privacy-plan.md, held
  // back while the index is not current for them): so, whichever note it is, since more private is
  // never wrong.
  const fromFile = privacyNow(vault, path, text, index);
  if (fromFile !== "public") return fromFile;
  // Not the note that was quoted (another has taken the path): not known to be public.
  if (same && !sameNote(path, text, same)) return "unknown";
  // Two notes the index knows with its id: a copy cannot be told from the one quoted, which may
  // be the other, in Private.
  if (
    same?.id &&
    (
      index.db.prepare("select count(*) as n from notes where note_id = ?").get(same.id) as {
        n: number;
      }
    ).n > 1
  )
    return "unknown";
  // What only the index says (it may be catching up) is unknown.
  if (stricter(fromFile, index.privacyByKey(path) ?? "unknown") !== "public") return "unknown";
  // A screenshot's words go only with the screenshots setting on (docs/capture-step5-plan.md,
  // part B item 5): otherwise not known to be sendable.
  return screenshotText(path, text) && !readPolicy(vault).screenshots ? "unknown" : "public";
}

/**
 * Who an origin was when asked: a hash of its text, and its note id when it has one. It is the same
 * note only while its text is the same: an edit cannot be told from a copy that kept the id.
 */
export interface OriginIdentity {
  id?: string;
  hash?: string;
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

export function identityOf(vault: Vault, path: string): OriginIdentity {
  try {
    const text = vault.readExact(path).toString("utf8");
    const id = noteFacts(path, text).id;
    return { ...(id ? { id } : {}), hash: hashOf(text) };
  } catch {
    return {};
  }
}

const sameNote = (path: string, text: string, who: OriginIdentity) =>
  who.hash !== undefined &&
  hashOf(text) === who.hash &&
  (who.id === undefined || noteFacts(path, text).id === who.id);

/** Whether a link's target says anything once decoded, as the resolver reads it. */
const reaches = (to: string): boolean => {
  try {
    return decodeURIComponent(to).trim() !== "";
  } catch {
    return to.trim() !== "";
  }
};

/**
 * The notes a turn's receipt says it depended on: every item's sources (with the paragraph a
 * passage gave, so a note with no id is known again), the notes behind any history it carried,
 * the links its answer names, and the receipt's own list of every note. Null when the receipt is
 * not exactly that shape, which counts as not public.
 */
export function depsOf(sent: unknown): Dep[] | null {
  const isList = (x: unknown): x is unknown[] => Array.isArray(x) && x.length <= 10_000;
  if (typeof sent !== "object" || sent === null) return null;
  const {
    items,
    sources,
    links = [],
  } = sent as { items?: unknown; sources?: unknown; links?: unknown };
  if (!isList(items) || !isList(sources) || !isList(links)) return null;
  const out: Dep[] = [];
  const link = (l: Record<string, unknown>): boolean => {
    const { from, to, markdown, words, at, id, hash } = l;
    // An empty target would lead to the note it stands in, and pass as public.
    if (typeof from !== "string" || !from || typeof to !== "string" || !reaches(to)) return false;
    if (typeof words !== "string") return false;
    for (const x of [at, id, hash])
      if (x !== undefined && (typeof x !== "string" || !x)) return false;
    out.push({
      path: from,
      kind: "link",
      to,
      words,
      ...(markdown === true ? { markdown: true as const } : {}),
      ...(typeof at === "string" ? { at } : {}),
      ...(typeof id === "string" ? { id } : {}),
      ...(typeof hash === "string" ? { hash } : {}),
    });
    return true;
  };
  const dep = (d: unknown, para?: string): boolean => {
    if (typeof d !== "object" || d === null) return false;
    const { path, id, hash, kind } = d as {
      path?: unknown;
      id?: unknown;
      hash?: unknown;
      kind?: unknown;
    };
    if (typeof path !== "string" || (id !== undefined && typeof id !== "string")) return false;
    // A kind it does not know (a picture's words) is never taken as a note: the chain is refused.
    if (kind !== undefined && kind !== "pdf") return false;
    out.push({
      path,
      ...(typeof id === "string" && id ? { id } : {}),
      ...(typeof hash === "string" && hash ? { hash } : {}),
      ...(para ? { para } : {}),
      // A PDF stays one: checked as an attachment, never read as a note.
      ...(kind === "pdf" ? { kind: "pdf" as const } : {}),
    });
    return true;
  };
  for (const item of items) {
    if (typeof item !== "object" || item === null) return null;
    const {
      field,
      sources: own,
      deps,
      locator,
    } = item as {
      field?: unknown;
      sources?: unknown;
      deps?: unknown;
      locator?: unknown;
    };
    if (typeof field !== "string" || !isList(own)) return null;
    // A passage came from a note: one with none, or whose place names a note it does not list,
    // is not a receipt the boundary made.
    if ((field === "passages" || field === "labelled") && own.length === 0) return null;
    const loc = locator as { path?: unknown; hash?: unknown } | undefined;
    if (
      loc !== undefined &&
      (typeof loc !== "object" ||
        loc === null ||
        !own.some((d) => (d as { path?: unknown })?.path === loc.path))
    )
      return null;
    for (const d of own) {
      const para =
        loc && loc.path === (d as { path?: unknown })?.path && typeof loc.hash === "string"
          ? loc.hash
          : undefined;
      if (!dep(d, para)) return null;
    }
    if (field === "history" && !isList(deps)) return null;
    if (deps !== undefined) {
      if (!isList(deps)) return null;
      for (const d of deps) if (!dep(d, (d as { para?: string })?.para)) return null;
    }
  }
  // The receipt's own list of every note is checked too, each entry on its own identity.
  for (const d of sources) if (!dep(d)) return null;
  for (const l of links) if (!link((l ?? {}) as Record<string, unknown>)) return null;
  return uniqueDeps(out);
}

/** Each dependency once: earlier turns' notes are carried into later ones, and must not pile up. */
export function uniqueDeps(deps: Dep[]): Dep[] {
  const seen = new Map<string, Dep>();
  for (const d of deps) seen.set(depKey(d), d);
  return [...seen.values()];
}

/**
 * Each turn of a thread now: "private" when something it used is private (kept as a mark, which
 * is never cleared), "unknown" when something is gone, cannot be told, or is a screenshot (it
 * goes nowhere this time, but is not marked, since an index catching up or a note put back can
 * change it). A turn is at least as closed as every turn before it, which it was given.
 */
export type TurnStatus = "public" | "private" | "unknown";

/**
 * How a turn answered from screenshot text is judged (capture step 5, merge 2d): by the
 * screenshots setting for Pompom's own cloud calls; always as not public for anything else, which
 * writes it into a note (Keep, Save, Put) or hands it to another chatbot, so the text never loses
 * its mark there (Codex review).
 */
export type ScreenshotsRule = "setting" | "closed";

export function checkChain(
  vault: Vault,
  index: SearchIndex,
  turns: ThreadTurn[],
  screenshots: ScreenshotsRule = "closed",
): TurnStatus[] {
  // Each dependency, which later turns carry again, is classified once in this pass (bench/ask.ts;
  // at eight turns this was most of a follow-up's time). A note's privacy facts are kept by its
  // text (classify.ts), so a note is parsed once across passes too.
  return checkChainOnce(vault, index, turns, screenshots);
}

function checkChainOnce(
  vault: Vault,
  index: SearchIndex,
  turns: ThreadTurn[],
  screenshots: ScreenshotsRule,
): TurnStatus[] {
  const seen = new Map<string, Privacy>();
  const links: LinkPass = {};
  let on: boolean | undefined;
  const screenshotsOn = () => {
    on ??= screenshots === "setting" && readPolicy(vault).screenshots;
    return on;
  };
  const privacyOf = (d: Dep) => {
    const key = depKey(d);
    let p = seen.get(key);
    if (p === undefined) {
      p = depPrivacy(vault, d, index, undefined, links);
      seen.set(key, p);
    }
    return p;
  };
  let carried: TurnStatus = "public";
  return turns.map((t) => {
    let status: TurnStatus = t.private ? "private" : "public";
    const worse = (p: Privacy | TurnStatus) => {
      if (p === "private") status = "private";
      else if (p === "unknown" && status === "public") status = "unknown";
    };
    // Screenshot text went into it: sendable again only while the setting is still on.
    if (t.screenshotDerived && !screenshotsOn()) worse("unknown");
    const deps = depsOf(t.sent);
    if (deps === null) worse("unknown");
    else for (const d of deps) worse(privacyOf(d));
    // The note the user's selected words came from: nothing on the way to the model, since they are
    // the user's words (card 3); written out, the turn is not public while that note is not, as its
    // words may be in the answer. Never a mark kept for good, which would close the thread too.
    if (t.origin && screenshots === "closed")
      if (originPrivacy(vault, index, t.origin.path, t.origin) !== "public") worse("unknown");
    worse(carried);
    carried = status;
    return status;
  });
}

/**
 * Where a thread's next turn may go, chosen before any model call of it, search phrases included:
 * nowhere if any turn is not public (no local model can answer in 0.1), else the cloud model.
 */
export const routeFor = (turns: TurnStatus[]): "cloud" | "none" =>
  turns.every((t) => t === "public") ? "cloud" : "none";

export { HISTORY_CHANGED };
