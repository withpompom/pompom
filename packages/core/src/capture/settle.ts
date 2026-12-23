// Settling a capture by the journal (docs/capture-plan.md section 4; docs/capture-step2-plan.md
// parts A and D): what became of a Keep or an Undo a stop cut short, asked of the journal by the
// capture's exact key. Nothing is guessed: a change not yet finished or undone settles nothing,
// and when the journal cannot be trusted to still hold the change (a records file deleted,
// restored or copied in, or changes pruned or forgotten past the capture's Keep), a capture comes
// back with words that say it may already be kept. A lost queue.db asks nothing of the journal:
// its captures come back waiting (queue.ts, #restore).
import type { VaultWriter } from "../write/writer.ts";
import type { Row, State } from "./queue.ts";

/** What the queue's row remembers of the journal when a Keep began. */
export interface Intent {
  records_id: string;
  journal_high: number;
}

/** The journal as the queue reads it. */
export interface JournalView {
  keyed(key: string): { id: number; state: string } | null;
  /** The note a change made first, for a capture settled kept. */
  notePath(changeId: number): string | undefined;
  recordsId: string;
  /** The highest change id the journal ever gave. */
  high: number;
  /** The highest change id prune or forget ever removed. */
  prunedThrough: number;
}

/** A capture's key for one revision and attempt. */
export const keyOf = (id: string, revision: number, attempt: number) =>
  `capture:${id}:${revision}:${attempt}`;

/**
 * The journal as the queue reads it, from the vault's writer: what a stop left finished first
 * (under the writer's lock), so no change is still being made while it is asked. "later" when that
 * cannot be done now (another program holds the vault's lock): then nothing is settled.
 */
export function journalOf(
  w: Pick<VaultWriter, "finishLeftovers" | "changeKeyed" | "changeInfo" | "records">,
): JournalView | "later" {
  try {
    w.finishLeftovers();
  } catch {
    return "later";
  }
  return {
    keyed: (key) => w.changeKeyed(key),
    // The note a Keep wrote: its first Markdown file, made or added to (attachments come after).
    notePath: (id) => w.changeInfo(id)?.files.find((f) => /\.md$/i.test(f.path))?.path,
    get recordsId() {
      return w.records.recordsId();
    },
    get high() {
      return w.records.highestChangeId();
    },
    get prunedThrough() {
      return w.records.prunedThroughId();
    },
  };
}

/**
 * Whether "no change" from the journal can be believed for a Keep that began with this intent:
 * the same records file, which has given at least the ids it had then, and has never removed one
 * the Keep could have made. Without an intent no Keep began, so there is nothing to hide.
 */
export function trusted(intent: Intent | null, j: JournalView): boolean {
  if (!intent) return true;
  return (
    intent.records_id === j.recordsId &&
    j.high >= intent.journal_high &&
    j.prunedThrough <= intent.journal_high
  );
}

/** A row's outcome: its new state and what goes with it, or "stay" to ask again later. */
export type Outcome =
  | "stay"
  | { state: Extract<State, "ready" | "kept" | "partly-kept">; changeId?: number; unsure?: true };

const TERMINAL = new Set(["done", "reversed", "needs-you"]);

/**
 * A `keeping`, `unkeeping` or `partly-kept` row settled by the change under its exact current key,
 * never an older attempt's (capture plan section 4's table).
 */
export function judgeRow(row: Row, j: JournalView): Outcome {
  const c = j.keyed(keyOf(row.id, row.revision, row.attempt));
  if (c && !TERMINAL.has(c.state)) return "stay";
  // Done in another records file than the Keep began in (one restored from a backup) may be an
  // older copy's word for a Keep undone since: waiting again, with the unsure words, never kept
  // and later purged.
  if (c?.state === "done" && row.records_id !== null && row.records_id !== j.recordsId)
    return { state: "ready", unsure: true };
  if (c?.state === "done") return { state: "kept", changeId: c.id };
  if (c?.state === "needs-you") return { state: "partly-kept", changeId: c.id };
  if (c?.state === "reversed") return { state: "ready" };
  // No change under the key.
  const intent =
    row.records_id !== null && row.journal_high !== null
      ? { records_id: row.records_id, journal_high: row.journal_high }
      : null;
  // A Keep that finished was once a change: if it is gone now, the journal lost it.
  if (row.state !== "keeping") return { state: "ready", unsure: true };
  return trusted(intent, j) ? { state: "ready" } : { state: "ready", unsure: true };
}
