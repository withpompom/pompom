// The Ask conversation the bar was showing when it closed, so opening the bar again brings it back
// just as it was (11 November 2026: a click outside had thrown it away). Held in this page's
// memory only, never in the browser's storage: answers can carry private passages, and those stay
// on Pompom's own screen. A reload starts clean.

import type { AskAnswer, AskState } from "./AskView.tsx";

/** How long a closed conversation is offered again: half an hour from when the bar closed. */
export const KEPT_MS = 30 * 60 * 1000;

export interface KeptAsk {
  /** The words in the bar's box. */
  query: string;
  /** The answer shown last, whole: never one still being asked or a refusal. */
  answer: AskAnswer;
  /** The thread's answers before it, oldest first. */
  earlier: AskAnswer[];
  /** The words typed for the next question, unsent. */
  followText: string;
  withKnowledge: boolean;
  closed: { message: string; copied?: true } | undefined;
  tab: "answer" | "notes";
  /** How far the conversation was scrolled. */
  scrollTop: number;
  at: number;
}

export interface Showing {
  query: string;
  asking: AskState | undefined;
  earlier: AskAnswer[];
  followText: string;
  withKnowledge: boolean;
  closed: { message: string; copied?: true } | undefined;
  tab: "answer" | "notes";
  scrollTop: number;
}

let kept: KeptAsk | undefined;

/**
 * What the bar showed as it closed, kept when it is a conversation that can be shown again: its
 * last answer whole and in a thread. A follow-up still being asked was stopped by the close, so the
 * answer before it is kept, with the follow-up's words back in the box to send again. A first
 * question unanswered or refused forgets what was kept; an opening with no Ask in it keeps it.
 */
export function keepShowing(s: Showing, now = Date.now()): void {
  // An opening that showed nothing of Ask (a search, a paste, a clip) leaves the one kept as it is:
  // only a new question, New question or the server's answer forgets it (Stream C's review).
  if (!s.asking && s.earlier.length === 0) return;
  const base = { query: s.query, withKnowledge: s.withKnowledge, closed: s.closed, tab: s.tab };
  if (s.asking?.status === "done" && s.asking.answer.thread) {
    kept = {
      ...base,
      answer: s.asking.answer,
      earlier: s.earlier,
      followText: s.followText,
      scrollTop: s.scrollTop,
      at: now,
    };
    return;
  }
  const before = s.earlier.at(-1);
  if (s.asking && s.asking.status !== "done" && before?.thread) {
    kept = {
      ...base,
      answer: before,
      earlier: s.earlier.slice(0, -1),
      // The follow-up stopped or refused: its words are kept to send again.
      followText: s.asking.question,
      scrollTop: s.scrollTop,
      at: now,
    };
    return;
  }
  kept = undefined;
}

/** The conversation to show on opening the bar, while it is within its half hour. */
export function keptAsk(now = Date.now()): KeptAsk | undefined {
  if (kept && now - kept.at > KEPT_MS) kept = undefined;
  return kept;
}

/** A new question, or the conversation gone from the server: nothing to bring back. */
export function forgetKeptAsk(): void {
  kept = undefined;
}
