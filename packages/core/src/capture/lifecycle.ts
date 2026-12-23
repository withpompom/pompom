// Let go, Put back, seen, expiry, housekeeping and the list (docs/capture-step2-plan.md part E).
// A capture let go waits under Recently let go for 24 hours and can be put back; a capture seen and
// left undecided goes 7 days after it was first seen, and one never seen never goes; a kept one
// goes with its kept/ folder after the 24 hours Undo has. Everything that leaves the queue leaves
// by `purge`, under a claim taken first, so a keeper or an Undo at work is never cut short. The
// list and show write nothing and never run recovery: a capture past its time is left out of them
// until housekeeping removes it.

import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { platform } from "../platform/platform.ts";
import { allowed, unread } from "./allowed.ts";
import { PARTS_FILE } from "./check.ts";
import { type Part, type PartType, pdfTextFile } from "./check-worker.ts";
import { type ClipCard, clipCard } from "./clip.ts";
import { type Answer, ASKING_SQL, PENDING_MS, WAITS_IN_HISTORY } from "./keep.ts";
import { notReadWords, type PdfPageText, pdfFactsOf, pdfWords } from "./pdf/pdf-capture.ts";
import { showableKind } from "./preview.ts";
import {
  alive,
  type CaptureQueue,
  CONTENT_LIMIT,
  type Facts,
  KEPT_MS,
  type Privacy,
  RECEIPT_MS,
  type Row,
  type State,
} from "./queue.ts";
import { pictureNotReadWords, pictureRead, pictureWords } from "./read/picture-capture.ts";
import { pictureReaderWhy, readsPicturesHere } from "./read/picture-reader.ts";
import { type Said, saidOf } from "./said.ts";

/** How long a capture let go can be put back, then it is purged. */
export const LET_GO_MS = 24 * 60 * 60_000;
/** How long a capture seen and left undecided waits before it goes. */
export const SEEN_MS = 7 * 24 * 60 * 60_000;
/** How long a damaged queue.db is kept, in case it can be recovered by hand. */
export const DAMAGED_MS = 7 * 24 * 60 * 60_000;
/** How much of a capture's text `show` gives. */
export const SHOW_TEXT = 200_000;
/** How many captures one `seen` names at most. */
export const SEEN_MOST = 500;

/** The states of a capture waiting for an answer: the tray's count. */
const UNDECIDED: readonly State[] = ["checking", "ready"];

/** Whether a capture's time has passed: still in the table until housekeeping, never listed. */
export function pastItsTime(
  row: Pick<Row, "state" | "decided" | "first_seen"> & Partial<Pick<Row, "pending_answer">>,
  now: number,
) {
  if (row.state === "let-go") return row.decided !== null && now - row.decided > LET_GO_MS;
  if (row.state === "kept") return row.decided !== null && now - row.decided > KEPT_MS;
  if (UNDECIDED.includes(row.state)) {
    // A recorded save is decided, even while the reader is deferred. Returned answers are
    // cleared, with first_seen reset, before housekeeping considers seven-day expiry.
    if (row.pending_answer && !isQuestion(row.pending_answer)) return false;
    return row.first_seen !== null && now - row.first_seen > SEEN_MS;
  }
  return false;
}

function isQuestion(answer: string): boolean {
  try {
    return (JSON.parse(answer) as Answer).asking === true;
  } catch {
    return false;
  }
}

/** Whether a capture is one the queue shows at all (not being made or removed, not past its time). */
function listable(row: Row, now: number): boolean {
  return row.state !== "staged" && row.state !== "purging" && !pastItsTime(row, now);
}

/**
 * Whether the terminal without the Private grant may see a capture's title and words: only once
 * its check has finished and found it clear, with nothing left unread.
 */
export function clearForAll(row: Pick<Row, "state" | "privacy" | "reasons">): boolean {
  return row.state !== "checking" && row.privacy === "clear" && !unread(row);
}

function reasonsOf(row: Row): string[] {
  try {
    const r = JSON.parse(row.reasons) as unknown;
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Let go (`capture let-go <id>`): hidden from the tray, listed under Recently let go for 24 hours,
 * then purged. A capture still being checked can be let go too: its check finishes and its result
 * lands with it let go, so Put back finds it read. A Keep waiting for the check is cleared.
 */
export function letGo(
  q: CaptureQueue,
  id: string,
  now = Date.now(),
  o: { scoped?: boolean; allows?: { ok: (row: Row) => boolean; refusal: string } } = {},
): { id: string; state: "let-go" } {
  q.tx(() => {
    const row = q.get(id);
    // For the scoped terminal, a capture it may not see is no capture at all (Hunt P).
    if (
      !row ||
      row.state === "staged" ||
      row.state === "purging" ||
      (o.scoped && !clearForAll(row))
    )
      throw new CommandError("not_found", "No such capture.");
    // Judged in the same transaction as the change (Codex, 12 November 2026).
    if (o.allows && !o.allows.ok(row)) throw new CommandError("not_found", o.allows.refusal);
    if (row.state === "let-go") return;
    if (row.state === "partly-kept") throw new CommandError("conflict", WAITS_IN_HISTORY);
    if (row.state === "keeping" || row.state === "unkeeping")
      throw new CommandError("conflict", "That capture is being saved already.");
    if (row.state === "kept")
      throw new CommandError(
        "refused",
        "That capture is saved. Undo the save first to discard it.",
      );
    const clear =
      "pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null, back = null";
    if (row.state === "checking") {
      // Only the checker claims a checking capture, and it keeps its claim: its result lands with
      // the capture let go (publishResult leaves any state but checking as it is).
      q.db
        .prepare(`update captures set state = 'let-go', decided = ?, ${clear} where id = ?`)
        .run(now, id);
      return;
    }
    // Ready: never from under a live holder (a keeper at work); a lapsed one is fenced off.
    if (row.claim_until !== null && row.claim_until >= now && alive(row.claim_pid))
      throw new CommandError("conflict", "That capture is being saved or discarded already.");
    q.db
      .prepare(
        `update captures set state = 'let-go', decided = ?, ${clear}, claim_pid = null,
           claim_until = null, claim_gen = claim_gen + 1 where id = ?`,
      )
      .run(now, id);
  });
  return { id, state: "let-go" };
}

/**
 * Put back (`capture put-back <id>`) within the 24 hours: waiting again, or checking again when its
 * check never finished (the caller has it checked).
 */
export function putBack(
  q: CaptureQueue,
  id: string,
  now = Date.now(),
  o: { scoped?: boolean } = {},
): { id: string; state: "ready" | "checking" } {
  return q.tx(() => {
    const row = q.get(id);
    if (
      !row ||
      row.state === "staged" ||
      row.state === "purging" ||
      (o.scoped && !clearForAll(row))
    )
      throw new CommandError("not_found", "No such capture.");
    if (row.state === "checking" || row.state === "ready") return { id, state: row.state };
    if (row.state !== "let-go")
      throw new CommandError("refused", "Only a discarded capture can be restored.");
    if (pastItsTime(row, now))
      throw new CommandError(
        "refused",
        "That capture was discarded over a day ago, so it has gone.",
      );
    const state = row.privacy === "checking" ? "checking" : "ready";
    // Waiting again: its seven days start when it is seen again.
    q.db
      .prepare(
        "update captures set state = ?, decided = ?, first_seen = null where id = ? and state = 'let-go'",
      )
      .run(state, now, id);
    return { id, state };
  });
}

/** Try an unread, waiting capture again. Its revision, source and destination stay its own. */
export function recheckCapture(
  q: CaptureQueue,
  id: string,
  now = Date.now(),
  o: { scoped?: boolean } = {},
): { id: string; state: "checking" } {
  return q.fenced(() =>
    q.tx(() => {
      const row = q.get(id);
      if (
        !row ||
        row.state === "staged" ||
        row.state === "purging" ||
        (o.scoped && !clearForAll(row))
      )
        throw new CommandError("not_found", "No such capture.");
      if (
        row.state !== "ready" ||
        row.privacy !== "unread" ||
        pastItsTime(row, now) ||
        (row.pending_answer !== null && !askingOf(row))
      )
        throw new CommandError(
          "refused",
          "Only an unread capture still waiting can be checked again.",
        );
      if (row.claim_until !== null && row.claim_until >= now && alive(row.claim_pid))
        throw new CommandError("conflict", "That capture is being used already.");
      // The failed page readings belong to the old attempt, even at the same revision.
      rmSync(join(q.root, id, `pages-${row.revision}`), { recursive: true, force: true });
      // Only privacy and words change (plan, part C): a turned-private question keeps the place
      // the user chose (review nit 1). Once the check ends it still asks, unless the check found it clear,
      // when the answer the user first gave stands (decision 36, queue.ts publishResult).
      const keepsQuestion = askingOf(row) !== undefined;
      q.db
        .prepare(`update captures set state = 'checking', privacy = 'checking',
      check_rev = revision, check_attempts = 0, check_since = null, check_next = null,
      check_starved = 0, check_errors = 0,
      claim_pid = null, claim_until = null, claim_gen = claim_gen + 1,
      ${keepsQuestion ? "" : "pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null,"}
      back = null where id = ?`)
        .run(id);
      return { id, state: "checking" };
    }),
  );
}

/**
 * Empty Recently let go (`capture let-go --empty`): every capture let go purged now, each under
 * its claim. Returns how many went. The scoped terminal empties only those it may see.
 */
export function emptyLetGo(
  q: CaptureQueue,
  now = Date.now(),
  o: { scoped?: boolean } = {},
): number {
  let n = 0;
  const ids = o.scoped
    ? idsWhere(q, "state = 'let-go' and privacy = 'clear'").filter((id) => {
        const row = q.get(id);
        return row !== undefined && clearForAll(row);
      })
    : idsWhere(q, "state = 'let-go'");
  for (const id of ids) if (purgeHeld(q, id, ["let-go"], now)) n++;
  return n;
}

/**
 * Seen (`capture seen <id>...`, the browser only): `first_seen` recorded once, for captures still
 * waiting for an answer. Returns how many were seen for the first time.
 */
export function markSeen(q: CaptureQueue, ids: string[], now = Date.now()): number {
  return q.tx(() => {
    const st = q.db.prepare(
      "update captures set first_seen = ? where id = ? and first_seen is null and state in ('checking', 'ready')",
    );
    let n = 0;
    for (const id of new Set(ids)) n += st.run(now, id).changes;
    return n;
  });
}

function idsWhere(q: CaptureQueue, where: string, ...params: unknown[]): string[] {
  return q
    .tx(
      () =>
        q.db.prepare(`select id from captures where ${where}`).all(...params) as { id: string }[],
    )
    .map((r) => r.id);
}

/** Purge one capture under a claim of its own, so a holder at work is never cut short. */
function purgeHeld(q: CaptureQueue, id: string, states: readonly State[], now: number): boolean {
  const held = q.claim(id, states, now);
  return held ? q.purge(id, { state: held.state, gen: held.claim_gen }) : false;
}

export interface Housekept {
  /** Seen and undecided for 7 days. */
  expired: number;
  /** Let go over 24 hours ago. */
  letGo: number;
  /** Kept over 24 hours ago. */
  kept: number;
}

/**
 * Housekeeping (when the queue is opened to write, and hourly in the server): expiry, the 24-hour
 * purges of let-go and kept captures, Keeps waiting on a check cleared once stale, receipts after
 * 30 days, and damaged copies of queue.db after 7 days. Each purge is under
 * the capture's claim and checks its time again inside it.
 */
export function housekeep(q: CaptureQueue, now = Date.now()): Housekept {
  const out: Housekept = { expired: 0, letGo: 0, kept: 0 };
  const due = (states: readonly State[], column: "first_seen" | "decided", ms: number) =>
    idsWhere(
      q,
      `state in (${states.map(() => "?").join(", ")}) and ${column} is not null and ${column} < ?`,
      ...states,
      now - ms,
    );
  const purgeIfDue = (id: string, states: readonly State[]) => {
    const held = q.claim(id, states, now);
    if (!held) return false;
    // Judged again under the claim: put back or seen again meanwhile is not purged.
    if (!pastItsTime(held, now)) {
      q.release(id, held.claim_gen);
      return false;
    }
    // And once more as it goes: an answer may be recorded while the claim is held.
    const gone = q.purge(id, {
      state: held.state,
      gen: held.claim_gen,
      still: (row) => pastItsTime(row, now),
    });
    if (!gone) q.release(id, held.claim_gen);
    return gone;
  };
  // A recorded save returns with a reason. Its hour starts after checking, and the returned row
  // gets seven days from when it is next seen rather than disappearing on its old seen time.
  q.tx(() =>
    q.db
      .prepare(
        `update captures set back = case when pending_rev is not revision then 'changed'
             when pending_at is null then 'failed' else 'expired' end,
             first_seen = null, pending_answer = null, pending_rev = null, pending_at = null, pending_checked_at = null
           where pending_answer is not null
             and state in ('checking', 'ready')
             and (pending_rev is not revision or
               (state != 'checking' and privacy != 'checking' and
                 ((coalesce(pending_checked_at, pending_at) < ? and ${ASKING_SQL} is null)
                   or pending_at is null)))`,
      )
      .run(now - PENDING_MS),
  );
  for (const id of due(UNDECIDED, "first_seen", SEEN_MS))
    if (purgeIfDue(id, UNDECIDED)) out.expired++;
  for (const id of due(["let-go"], "decided", LET_GO_MS))
    if (purgeIfDue(id, ["let-go"])) out.letGo++;
  for (const id of due(["kept"], "decided", KEPT_MS)) if (purgeIfDue(id, ["kept"])) out.kept++;
  q.tx(() =>
    q.db.prepare("delete from receipts where state = 'published' and at < ?").run(now - RECEIPT_MS),
  );
  for (const name of readdirSync(q.root)) {
    const m = /^queue\.db\.damaged-(\d+)(?:-wal|-shm)?$/.exec(name);
    if (m && now - Number(m[1]) > DAMAGED_MS) rmSync(join(q.root, name), { force: true });
  }
  return out;
}

/** How many captures wait for an answer: the change feed's one number. */
export function waitingCount(q: CaptureQueue, now = Date.now()): number {
  const rows = q.db
    .prepare(`select state, decided, first_seen from captures where state in ('checking', 'ready')
      and (pending_answer is null or pending_rev is not revision or ${ASKING_SQL} = 1)`)
    .all() as Pick<Row, "state" | "decided" | "first_seen">[];
  return rows.filter((r) => !pastItsTime(r, now)).length;
}

export interface Listed {
  id: string;
  kind: string;
  route: string;
  sourceName: string | null;
  title: string;
  privacy: Privacy;
  reasons: string[];
  state: State;
  received: number;
  firstSeen: number | null;
  decided: number | null;
  /** The note it was kept into, while it is kept or partly kept (never for the scoped terminal). */
  notePath?: string;
  /** The revision its content is at: a picture is asked for by it. */
  revision: number;
  /** Its first picture the card can show, with its size, so its box is drawn before its bytes. */
  picture: { width: number; height: number } | null;
  /** Whether it has words to copy. */
  words: boolean;
  /** A PDF's page count, once checked. */
  pages?: number;
  /** While its PDF is being checked: the page being read and of how many. */
  reading?: { page: number; of: number };
  /** The change in History, for a kept or partly kept capture (never for the scoped terminal). */
  changeId?: number;
  /**
   * A Keep given while checking that turned private: the card asks the user, with the name given
   * (never for the scoped terminal, which sees no private capture).
   */
  asking?: {
    name?: string;
    fullAddress?: boolean;
    requested: string;
    destination: "Private's Inbox";
  };
  /** The save is recorded: the tray lists it as being saved, with Undo, until it saves or comes back. */
  pending: boolean;
  /**
   * While checking: its first file part starts as a picture the card can show, by its first bytes
   * (as the picture route judges them), so the tray draws a picture's frame, never a file icon.
   */
  firstPicture?: true;
  back?: NonNullable<Row["back"]>;
  /** Private, but "It is public" was said for this revision: Keep puts it outside Private. */
  saidPublic?: true;
  /** A pasted answer: which chatbot the user said it came from (Keep as an answer). */
  said?: Said;
}

export interface Listing {
  captures: Listed[];
  /** Captures left out: checking, private or not fully read, for the terminal without the grant. */
  hidden: number;
  /** The queue's use and its limit, in bytes. */
  used: number;
  limit: number;
  /** Seen, undecided captures that go within the next day. */
  goTomorrow: number;
  /** Less room left than the largest capture takes: the tray says the queue is full. */
  full: boolean;
}

/** The question a turned-private Keep left for this revision, if any. */
function askingOf(row: Row): Listed["asking"] {
  if (row.pending_answer === null || row.pending_rev !== row.revision) return undefined;
  if (row.state !== "ready" && row.state !== "checking") return undefined;
  try {
    const a = JSON.parse(row.pending_answer) as Answer;
    if (a.asking !== true) return undefined;
    const name = "name" in a.to ? a.to.name : undefined;
    const requested =
      a.to.to === "inbox"
        ? (a.to.folder ?? "Inbox")
        : a.to.to === "note"
          ? a.to.path
          : a.to.to === "today"
            ? "Today"
            : (a.to.folder ?? "Private/Inbox");
    return {
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      ...(a.fullAddress !== undefined ? { fullAddress: a.fullAddress } : {}),
      requested,
      destination: "Private's Inbox",
    };
  } catch {
    return undefined;
  }
}

/** How many first bytes say whether a file is a picture the card can show. */
const SNIFF_BYTES = 16;

/**
 * Whether a checking capture's first file part starts as a picture the card can show: its first
 * bytes only, read without following a link. Never its words, so nothing private is told.
 */
function firstPictureOf(root: string, row: Row): boolean {
  if (row.state !== "checking") return false;
  const dir = join(root, row.id);
  let parts: Part[];
  try {
    parts = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as Part[];
  } catch {
    return false;
  }
  if (!Array.isArray(parts)) return false;
  const p = parts.find((x) => x?.as === "file");
  if (!p || typeof p.file !== "string" || /[/\\]/.test(p.file) || p.file.startsWith("."))
    return false;
  let fd: number;
  try {
    fd = openSync(join(dir, p.file), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return false;
  }
  try {
    if (!fstatSync(fd).isFile()) return false;
    const head = Buffer.alloc(SNIFF_BYTES);
    const n = readSync(fd, head, 0, SNIFF_BYTES, 0);
    return showableKind(head.subarray(0, n)) !== null;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

function listedOf(row: Row, scoped: boolean, root: string): Listed {
  const facts = factsOfRow(row);
  const said = saidOf(row.said);
  const asking = scoped ? undefined : askingOf(row);
  return {
    id: row.id,
    kind: row.kind,
    route: row.route,
    sourceName: row.source_name,
    title: row.title,
    privacy: row.privacy,
    reasons: reasonsOf(row),
    state: row.state,
    received: row.received,
    firstSeen: row.first_seen,
    decided: row.decided,
    ...(!scoped && row.note_path && (row.state === "kept" || row.state === "partly-kept")
      ? { notePath: row.note_path }
      : {}),
    revision: row.revision,
    picture: facts.picture,
    words: facts.words,
    ...(facts.pdf ? { pages: facts.pdf.pages } : {}),
    ...(facts.reading && row.state === "checking" ? { reading: facts.reading } : {}),
    ...(!scoped && row.change_id !== null && (row.state === "kept" || row.state === "partly-kept")
      ? { changeId: row.change_id }
      : {}),
    ...(asking ? { asking } : {}),
    pending: row.pending_answer !== null && row.pending_rev === row.revision && !askingOf(row),
    ...(row.back ? { back: row.back } : {}),
    ...(row.privacy === "private" && allowed(row, "keep-public")
      ? { saidPublic: true as const }
      : {}),
    ...(said ? { said } : {}),
    ...(firstPictureOf(root, row) ? { firstPicture: true as const } : {}),
  };
}

/** What the check learnt, as the row keeps it; nothing before a check. */
function factsOfRow(row: Row): Facts {
  try {
    const f = row.facts ? (JSON.parse(row.facts) as Partial<Facts>) : {};
    const p = f.picture;
    const pdf = pdfFactsOf(f.pdf);
    const r = f.reading;
    const reading =
      r && Number.isInteger(r.page) && Number.isInteger(r.of) && r.page >= 1 && r.of >= r.page
        ? { page: r.page, of: r.of }
        : undefined;
    return {
      picture:
        p && Number.isInteger(p.width) && Number.isInteger(p.height) && p.width > 0 && p.height > 0
          ? { width: p.width, height: p.height }
          : null,
      words: f.words === true,
      ...(pdf ? { pdf } : {}),
      ...(reading ? { reading } : {}),
    };
  } catch {
    return { picture: null, words: false };
  }
}

/**
 * The tray's list (`capture list`), newest first. It writes nothing. `scoped` is the terminal
 * without the Private grant: only captures whose check finished and found them clear are listed;
 * the rest are counted.
 */
export function listCaptures(q: CaptureQueue, o: { scoped?: boolean; now?: number } = {}): Listing {
  const now = o.now ?? Date.now();
  const rows = (
    q.db.prepare("select * from captures order by received desc, id").all() as Row[]
  ).filter((r) => listable(r, now));
  const shown = o.scoped ? rows.filter(clearForAll) : rows;
  const goTomorrow = rows.filter(
    (r) =>
      UNDECIDED.includes(r.state) &&
      !(r.pending_answer !== null && r.pending_rev === r.revision && !askingOf(r)) &&
      r.first_seen !== null &&
      r.first_seen + SEEN_MS - now <= 24 * 60 * 60_000,
  ).length;
  return {
    captures: shown.map((r) => listedOf(r, o.scoped === true, q.root)),
    hidden: rows.length - shown.length,
    used: q.used(),
    limit: q.limit,
    goTomorrow,
    full: q.limit - q.used() < CONTENT_LIMIT,
  };
}

export interface ShownPart {
  file: string;
  /** How it came: text, a link, or a file. */
  as: Part["as"];
  /** The name it was sent with: untrusted, a hint only. */
  name?: string;
  /** What the check found it to be, and whether it was read; absent while checking. */
  type?: PartType;
  read?: "full" | "none";
  /** A kind Pompom does not read, in words ("a .docx file"). */
  kind?: string;
  /** A file's size in bytes, for the card's line. */
  size?: number;
}

export interface Shown extends Listed {
  /** The revision "It is public" was said for. */
  publicRev: number | null;
  /** A Keep given while checking waits for the check. */
  pending: boolean;
  parts: ShownPart[];
  /** Why a PDF was not read in full, in the card's words; absent for anything else. */
  notRead?: string[];
  /** The words read from it, at most SHOW_TEXT characters. */
  text: string;
  truncated: boolean;
  /** A clip's page: where it came from, how much was read, its reasons in words. */
  page?: Omit<ClipCard, "id" | "title" | "privateDefault">;
}

/** A PDF part's text by page, as its check published it; null when there is none to read. */
function pdfPagesOf(dir: string, result: string | null, part: string): PdfPageText[] | null {
  if (!result) return null;
  try {
    const v = JSON.parse(readFileSync(join(dir, result, pdfTextFile(part)), "utf8")) as {
      pages?: unknown;
    };
    if (!Array.isArray(v.pages)) return null;
    return v.pages.filter(
      (x): x is PdfPageText =>
        !!x && typeof x === "object" && typeof (x as PdfPageText).text === "string",
    );
  } catch {
    return null;
  }
}

/** A clip's page facts for its card, or nothing if its folder cannot tell them. */
function pageOf(q: CaptureQueue, row: Row): Shown["page"] {
  if (row.kind !== "clip") return undefined;
  try {
    const { id: _id, title: _title, privateDefault: _p, ...page } = clipCard(q, row);
    return page;
  } catch {
    return undefined;
  }
}

const pageWith = (page: Shown["page"]) => (page ? { page } : {});

/**
 * One capture (`capture show <id>`) with its parts and how each was read, and its words. It writes
 * nothing. For the scoped terminal, a capture it may not see is no capture at all.
 */
export function showCapture(
  q: CaptureQueue,
  id: string,
  o: { scoped?: boolean; now?: number; full?: boolean } = {},
): Shown {
  const now = o.now ?? Date.now();
  const row = q.get(id);
  if (!row || !listable(row, now) || (o.scoped && !clearForAll(row)))
    throw new CommandError("not_found", "No such capture.");
  const dir = row.state === "kept" ? join(q.root, "kept", id) : join(q.root, id);
  let parts: Part[] = [];
  try {
    const p = JSON.parse(readFileSync(join(dir, PARTS_FILE), "utf8")) as unknown;
    if (Array.isArray(p)) parts = p as Part[];
  } catch {
    parts = [];
  }
  const checked = new Map<string, { type: PartType; read: "full" | "none"; kind?: string }>();
  if (row.result_dir && row.state !== "checking") {
    try {
      const c = JSON.parse(readFileSync(join(dir, row.result_dir, "check.json"), "utf8")) as {
        parts?: { file: string; type: PartType; read: "full" | "none"; kind?: unknown }[];
      };
      for (const p of c.parts ?? [])
        checked.set(p.file, {
          type: p.type,
          read: p.read,
          ...(typeof p.kind === "string" ? { kind: p.kind.slice(0, 40) } : {}),
        });
    } catch {
      // No result to tell: the parts as they came.
    }
  }
  const shown: ShownPart[] = [];
  const texts: string[] = [];
  const pictureNotRead: string[] = [];
  for (const p of parts) {
    if (typeof p?.file !== "string" || /[/\\]/.test(p.file) || p.file.startsWith(".")) continue;
    // A clip's own parts (its fields, addresses and reasons) are the checker's, never shown.
    if (p.as !== "text" && p.as !== "link" && p.as !== "file") continue;
    const c = checked.get(p.file);
    let size: number | undefined;
    if (p.as === "file")
      try {
        size = statSync(join(dir, p.file)).size;
      } catch {
        // Gone with the folder: no size to say.
      }
    shown.push({
      file: p.file,
      as: p.as,
      ...(typeof p.name === "string" ? { name: p.name } : {}),
      ...(c ? { type: c.type, read: c.read, ...(c.kind ? { kind: c.kind } : {}) } : {}),
      ...(size !== undefined ? { size } : {}),
    });
    // A PDF's words are its text as read, page by page, never its bytes; what it read is shown
    // even when some pages were not.
    if (c?.type === "pdf") {
      const pages = pdfPagesOf(dir, row.result_dir, p.file);
      if (pages) texts.push(pdfWords(pages));
      continue;
    }
    // A picture's words are what Pompom Read found in it, never its bytes (step 5); a picture not
    // read, or read with nothing in it, adds none.
    if (c?.type === "picture") {
      const seen = row.result_dir ? pictureRead(join(dir, row.result_dir), p.file) : null;
      const words = seen ? pictureWords(seen) : "";
      if (words) texts.push(words);
      const why = pictureNotReadWords(seen, {
        platform: platform().system,
        reader: readsPicturesHere(),
        why: pictureReaderWhy(),
      });
      if (why) pictureNotRead.push(why);
      continue;
    }
    // Text and links are words whatever they hold; a file only when the check read it whole.
    if (p.as !== "file" || c?.read === "full") {
      try {
        texts.push(new TextDecoder("utf-8").decode(readFileSync(join(dir, p.file))));
      } catch {
        // Gone with the folder.
      }
    }
  }
  const all = texts.join("\n\n");
  const scoped = o.scoped === true;
  const pdf = factsOfRow(row).pdf;
  // A kind Pompom does not read says so; a PDF says what of it was not read.
  const others = [...checked.values()].filter((c) => c.type === "other");
  const notRead = [
    ...(pdf ? notReadWords(pdf) : []),
    ...new Set(pictureNotRead),
    ...(others.length > 0 ? ["Pompom does not read this kind of file"] : []),
  ];
  return {
    ...listedOf(row, scoped, q.root),
    publicRev: row.public_rev,
    pending: row.pending_answer !== null && row.pending_rev === row.revision && !askingOf(row),
    parts: shown,
    ...((pdf || others.length > 0 || pictureNotRead.length > 0) && row.state !== "checking"
      ? { notRead }
      : {}),
    text: o.full ? all : all.slice(0, SHOW_TEXT),
    truncated: !o.full && all.length > SHOW_TEXT,
    ...pageWith(pageOf(q, row)),
  };
}
