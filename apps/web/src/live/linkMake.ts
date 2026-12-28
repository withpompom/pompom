// Making the note a link names, when nothing is there yet (a click, Enter on a focused link, the
// card's Make it): made and opened at once (22 October 2026), unless a note of that name is in
// the trash and nothing live answers to it, when the link's card offers it back instead
// (docs/trash-plan.md, 4.6; trashCard.ts).
import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { CommandFailed, call } from "../api.ts";
import { restoreDeleted } from "../fileActions.ts";
import { sayPinLine } from "../pinNotice.ts";
import { dayHref, dayOfLink, leaveTo, noteHref } from "../route.ts";
import {
  holdLinkPlace,
  type LinkPlace,
  showTrashCard,
  type TrashMatch,
  trashCard,
  trashMatches,
} from "./trashCard.ts";

/** The path of the note being written, read when a link in it makes a note (its privacy). */
export const linkSource = Facet.define<() => string, (() => string) | undefined>({
  combine: (v) => v[0],
});

/**
 * What `note new` takes for a link's target: `Projects/Plan#Goals` -> Plan in Projects, with the
 * note the link is written in and its words as they are now, saved or not, so core makes the note
 * in Private when that note is private, by its folder, a private tag (one typed a moment ago too)
 * or its sources (decided 4 December 2026).
 */
export function linkNoteName(
  target: string,
  source?: string,
  sourceText?: string,
): { name: string; folder: string; from?: string; fromText?: string } {
  const bare = target.replace(/#.*$/, "");
  const slash = bare.lastIndexOf("/");
  const name = bare.slice(slash + 1);
  const folder = slash < 0 ? "" : bare.slice(0, slash);
  // A draft with no path yet: its words alone, for core to judge.
  if (!source)
    return sourceText === undefined ? { name, folder } : { name, folder, fromText: sourceText };
  return sourceText === undefined
    ? { name, folder, from: source }
    : { name, folder, from: source, fromText: sourceText };
}

/** Make a fresh note for the link and open it, whatever the trash holds. */
export function makeFresh(
  target: string,
  failed: (message: string) => void,
  source?: string,
  sourceText?: string,
): Promise<void> {
  return call<{ path: string }>("note new", linkNoteName(target, source, sourceText)).then(
    (r) => void leaveTo(noteHref(r.path)),
    (e: Error) => failed(e.message),
  );
}

/** The trash, open at the note the card names, in its folder's or group's row when removed with others. */
const openTrash = (m: TrashMatch) =>
  window.dispatchEvent(
    new CustomEvent("pompom-open-trash", { detail: { id: m.id, path: m.path } }),
  );

/**
 * The link from `from` to `to` names a note not made yet: make it and open it; if its name is in
 * the trash, show the card there; if it cannot be made, say why through `failed`. `view` is the
 * note's editor; the link may be in another (a table's cell, `at.view`), whose offsets `at` are.
 * A day is not made but opened: its page says nothing is written yet and starts its note in Daily
 * (15 December 2026: a click made a note at the vault's top, or in Private from a private note, and
 * the links meant for the day went there).
 */
export function makeLinked(
  view: EditorView | undefined,
  target: string,
  at: LinkPlace | undefined,
  failed: (message: string) => void,
): Promise<void> {
  const day = dayOfLink(target);
  if (day) {
    void leaveTo(dayHref(day));
    return Promise.resolve();
  }
  const source = view?.state.facet(linkSource)?.();
  // The editor the link is in: a cell's own, where its offsets are (Stream E's review).
  const shown = at?.view ?? view;
  // The link's place, kept as words typed while `note new` is asked move it (rule 15: writing on
  // never costs the card).
  const held = shown && at ? holdLinkPlace(shown, at.from, at.to) : undefined;
  return call<{ path: string }>("note new", {
    ...linkNoteName(target, source, view?.state.doc.toString()),
    unlessTrashed: true,
  }).then(
    (r) => {
      held?.end();
      void leaveTo(noteHref(r.path));
    },
    (e: Error) => {
      const now = held?.place() ?? null;
      held?.end();
      const found = e instanceof CommandFailed && e.code === "in_trash" ? trashMatches(e.data) : [];
      // The link still there, wherever typing moved it: an edit to the link itself, or the note
      // left (its editor gone), and the card has nothing to stand at.
      const still =
        shown?.dom.isConnected && now && now.to <= shown.state.doc.length
          ? shown.state.sliceDoc(now.from, now.to).includes(target.replace(/#.*$/, ""))
          : false;
      // The card's field installed: its value is null while the card is closed, undefined only in
      // an editor without it (Codex's review, 4 December 2026).
      if (
        !found.length ||
        !shown ||
        !at ||
        !now ||
        !still ||
        shown.state.field(trashCard, false) === undefined
      )
        return failed(e.message);
      const putBack = async (m: TrashMatch) => {
        // That note alone: a folder or notes removed together leave the rest in the trash.
        const said = await restoreDeleted(m.id, undefined, m.path);
        const q = said?.question;
        if (q)
          return {
            question: q.message,
            answer: q.answer,
            run: async () => {
              await q.run();
              // Put back, then opened by Pompom: in place (docs/stale-page-plan.md, 3).
              void leaveTo(noteHref(m.path), { inPlace: true });
            },
          };
        // Put back into Private: said, as the Trash and Files say it, on the page's line, which
        // stays as the page goes to the note.
        if (said?.text) sayPinLine({ words: said.text });
        // Put back, then opened by Pompom, with the line handed over beside it: in place
        // (docs/stale-page-plan.md, 2 and 3), so a page behind its server never loads it away.
        void leaveTo(noteHref(m.path), { inPlace: true });
        return undefined;
      };
      shown.dispatch({
        effects: showTrashCard.of({
          from: now.from,
          to: now.to,
          found,
          ...(at.input ? { input: at.input } : {}),
          actions: {
            putBack,
            look: openTrash,
            makeNew: () => void makeFresh(target, failed, source, view?.state.doc.toString()),
          },
        }),
      });
    },
  );
}
