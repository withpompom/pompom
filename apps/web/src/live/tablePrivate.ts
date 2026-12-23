// The private suggestion (docs/smart-table-plan.md, "Private tables", step 12). When a table in a
// note outside Private has an identifier column and names a document (passport, licence, visa,
// 护照…), the note offers "A table here holds document numbers. Move this note to Private?" with
// Move and Not this note. The question is about the whole note, so it shows with the note's other
// notices under the title's line, never in the note's words (23 November 2026, through Desk:
// "find a better place for that prompt"); NotePage draws it, told by the event below. It never
// moves anything by itself: Move moves the note into Private at once, since the question already
// named Private and what it means, and the note's line then says so with Undo (the same day:
// the second question "is not relevant"); any other question the move asks (a name taken) is
// still asked. Not this note is kept in the vault's settings by core (`table not-private`), so it
// is not asked again.
//
// Whether a table holds document numbers is read here, from the note's own words, by core's
// browser-safe `holdsDocumentNumbers`, once per table text and never while keys come; whether the
// note is private or was answered is asked of core for the note's words as they stand (again
// when they change), and an offer already shown goes when the answer says it no longer applies.

import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  holdsDocumentNumbers,
  readTable,
  tableCells,
} from "../../../../packages/core/src/tables/index.ts";
import { call } from "../api.ts";
import { announceMoved, type MoveQuestion, type MoveTarget, moveNote } from "../Move.tsx";
import { spellNote } from "./spelling.ts";
import { kindsSource } from "./tableKindsSource.ts";

export const PRIVATE_ASK = "A table here holds document numbers. Move this note to Private?";

/** The page's event: the note at this path is offered the move to Private, or no longer. */
export const PRIVATE_OFFER = "pompom-private-offer";
export interface PrivateOffer {
  path: string;
  offer: boolean;
}
const offer = (path: string, yes: boolean) =>
  window.dispatchEvent(
    new CustomEvent<PrivateOffer>(PRIVATE_OFFER, { detail: { path, offer: yes } }),
  );

/** What core says of a note: already private, or answered Not this note. */
interface Answer {
  asked: boolean;
  private: boolean;
}

/**
 * Core's answer for the note's words as they stand: asked again whenever the words change (a tag
 * added, a note made anew at the same path), so a note made private never keeps an old "public".
 * Asked only for a note whose table holds document numbers, when the browser is idle.
 */
const answers = new WeakMap<Text, { path: string; answer: Promise<Answer> }>();

function answerFor(path: string, doc: Text): Promise<Answer> {
  const known = answers.get(doc);
  if (known?.path === path) return known.answer;
  const answer = call<Answer>("table private-hint", { note: path, text: doc.toString() }).then(
    (r) => ({ asked: r.asked, private: r.private }),
    // Not known (the note not saved yet, the piece off): nothing is offered.
    () => ({ asked: true, private: false }),
  );
  answers.set(doc, { path, answer });
  return answer;
}

/** Whether a table's text holds document numbers, by its text. */
const holds = new Map<string, boolean>();
const HOLDS_KEPT = 64;

function holdsAt(view: EditorView, box: HTMLElement): boolean {
  const from = Number(box.dataset.from);
  if (!Number.isFinite(from) || from > view.state.doc.length) return false;
  return holdsFrom(view, view.state.doc.lineAt(from).number);
}

/** Whether the table starting at this line holds document numbers. */
function holdsFrom(view: EditorView, line: number): boolean {
  const state = view.state;
  const table = readTable(state.doc, line);
  if (!table) return false;
  const text = state.sliceDoc(table.from, table.to);
  const known = holds.get(text);
  if (known !== undefined) return known;
  // The kinds as the drawing reads them (none for a table too long to draw them).
  const kinds = kindsSource.get?.(state, table.from) ?? null;
  const yes =
    !!kinds &&
    kinds.some((k) => k.kind === "identifier") &&
    holdsDocumentNumbers(tableCells(state.doc.toString(), table), kinds);
  holds.set(text, yes);
  if (holds.size > HOLDS_KEPT) holds.delete(holds.keys().next().value as string);
  return yes;
}

/** The editor each offered note was drawn in, to look again before its Move. */
const shownIn = new Map<string, WeakRef<EditorView>>();

/**
 * Whether the note on screen still has a table holding document numbers, read from its words as
 * they are now (a table out of view counts): the offer goes when none does.
 */
export function stillOffered(path: string): boolean {
  const view = shownIn.get(path)?.deref();
  let yes = false;
  if (view?.dom.isConnected && view.state.facet(spellNote)() === path) {
    const doc = view.state.doc;
    for (let n = 1; n <= doc.lines && !yes; n++) {
      // Any line with a bar may start a table (no leading bar, in a quote): core's reader decides.
      if (!doc.line(n).text.includes("|")) continue;
      // A one-column table's header may have no bar: its table starts on the line before.
      const start =
        n > 1 && !doc.line(n - 1).text.includes("|") && readTable(doc, n - 1) ? n - 1 : n;
      const t = readTable(doc, start);
      if (!t) continue;
      yes = holdsFrom(view, start);
      n = doc.lineAt(t.to).number;
    }
  }
  if (!yes) {
    shownIn.delete(path);
    offer(path, false);
  }
  return yes;
}

/**
 * Move from the offer: into Private at once. Its privacy question is answered by the offer itself,
 * with the token core gave for the note as it was asked about (a note changed since is asked
 * again); any other question (a name taken in Private) is returned to be asked.
 */
export async function moveToPrivate(
  path: string,
  target: MoveTarget,
): Promise<MoveQuestion | undefined> {
  // A move into Private asks nothing (23 November 2026); bound to the version on screen
  // (`expected`), so a note changed or replaced since is refused, not moved. A name taken or a
  // day's note is still asked.
  const r = await moveNote(path, target);
  if ("question" in r) return r.question;
  shownIn.delete(path);
  offer(path, false);
  announceMoved(r.moved, r.release);
  return undefined;
}

/** Not this note: kept by core, and the offer goes for this note. */
export async function notThisNote(path: string): Promise<void> {
  await call("table not-private", { note: path });
  // The words as they stand are answered: a table drawn again asks nothing (core keeps the answer,
  // and follows the note when Pompom renames or moves it).
  const view = shownIn.get(path)?.deref();
  shownIn.delete(path);
  if (view)
    answers.set(view.state.doc, { path, answer: Promise.resolve({ asked: true, private: false }) });
  offer(path, false);
}

/**
 * A drawn table's box: the note offered the move to Private when the table holds document numbers and
 * the note is neither private nor answered. Read when the browser is idle, never while keys come.
 */
export function attachPrivate(view: EditorView, box: HTMLElement) {
  const path = view.state.facet(spellNote)();
  if (!path || /^Private\//.test(path)) return;
  const later =
    (window as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void })
      .requestIdleCallback ?? ((f: () => void) => setTimeout(f, 200));
  later(
    () => {
      if (!box.isConnected || !holdsAt(view, box)) return;
      void answerFor(path, view.state.doc).then((a) => {
        if (a.asked || a.private) return offer(path, false);
        if (!box.isConnected) return;
        if (view.state.facet(spellNote)() !== path) return;
        shownIn.set(path, new WeakRef(view));
        offer(path, true);
      });
    },
    { timeout: 1000 },
  );
}
