// A link to a removed note (docs/trash-plan.md, 4.6): a click on a link nothing live answers to,
// whose note is in the trash, makes nothing. A small card at the link says so, with Put back, Look
// at it (the trash, open) and Make a new note (for when a fresh one is really wanted). Several of
// that name in the trash: listed, newest first, each with its own Put back.
import { type ChangeDesc, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { ago } from "../atHand.ts";
import { imeEvent } from "./ime.ts";
import { focusOwner, isResting } from "./resting.ts";

/** A deletion that answers to the link, as `note new --unless-trashed` lists it. */
export interface TrashMatch {
  id: string;
  path: string;
  title: string;
  private: boolean;
  /** When it went, in milliseconds. */
  deletedAt: number;
}

/** What the card's buttons do: the editor that shows it supplies them. */
export interface TrashCardActions {
  /** Put this deletion back and open it; a question to answer first comes back as its words. */
  putBack(
    m: TrashMatch,
  ): Promise<{ question: string; answer: string; run: () => Promise<unknown> } | undefined>;
  /** Show the trash. */
  look(m: TrashMatch): void;
  /** Make a fresh note for the link, as a click did before the trash, and open it. */
  makeNew(): void;
}

/** How the link was followed: by keys or a press, and how many keys had gone down by then. */
export interface LinkInput {
  byKeys: boolean;
  keys: number;
}

/**
 * A link's place, where a card about it shows: its offsets in `view`'s text when the link is in an
 * editor other than the note's (a table's cell), and how it was followed (`inputNow` at the click).
 */
export interface LinkPlace {
  from: number;
  to: number;
  view?: EditorView;
  input?: LinkInput;
}

export interface TrashCardSpec {
  from: number;
  to: number;
  found: TrashMatch[];
  actions: TrashCardActions;
  /** How its link was followed: the card takes the focus only if by keys, and none typed since. */
  input?: LinkInput;
}

export const showTrashCard = StateEffect.define<TrashCardSpec | null>();

/** The matches a refusal carries (`in_trash`, its data's `deletions`), newest first; none if unreadable. */
export function trashMatches(data: Record<string, string> | undefined): TrashMatch[] {
  try {
    const list = JSON.parse(data?.deletions ?? "[]") as TrashMatch[];
    return Array.isArray(list)
      ? list.filter((m) => m && typeof m.id === "string" && typeof m.title === "string")
      : [];
  } catch {
    return [];
  }
}

/** The card's sentence: "Gripper plan is in the trash, removed yesterday." */
export function trashWords(found: TrashMatch[], now = Date.now()): string {
  const first = found[0];
  if (!first) return "";
  return found.length === 1
    ? `${first.title} is in the trash, removed ${ago(first.deletedAt, now)}.`
    : `${found.length} notes of that name are in the trash.`;
}

function button(label: string, title: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = title;
  b.addEventListener("click", run);
  return b;
}

let cardIds = 0;

/**
 * Whether the last thing done was a key rather than a press, and how many keys have gone down: a
 * card opened by Enter takes the focus for its buttons, one opened by a click leaves it where it
 * was, so words typed on are never a card's (a Space would have pressed Put back). Read when the
 * link is followed (`inputNow`), not when the card is drawn after `note new` answers: a key typed
 * in between is writing, and the card then leaves the focus where it is (Stream E's review).
 */
let byKeys = false;
let keyCount = 0;
if (typeof document !== "undefined") {
  document.addEventListener(
    "keydown",
    () => {
      byKeys = true;
      keyCount++;
    },
    true,
  );
  document.addEventListener("pointerdown", () => (byKeys = false), true);
}

/** How a link is being followed, now: kept with its place for the card it may bring. */
export function inputNow(): LinkInput {
  return { byKeys, keys: keyCount };
}

/** The card takes the focus: followed by keys, and no key gone down since. */
const takesFocus = (input: LinkInput | undefined) =>
  input?.byKeys === true && input.keys === keyCount;

function card(spec: TrashCardSpec): Tooltip {
  return {
    pos: spec.from,
    above: true,
    arrow: false,
    create: (view) => {
      const dom = document.createElement("div");
      dom.className = "link-card trash-card";
      // A small dialog at the link: its sentence names it, and the keys stay inside it until it
      // closes (rule 12: nothing here is for the mouse only).
      dom.setAttribute("role", "dialog");
      const sayId = `trash-card-${++cardIds}`;
      dom.setAttribute("aria-labelledby", sayId);
      /**
       * The focus given back when the card leaves: the editor while writing; at rest, the link the
       * card is about, where Tab had reached (Stream E's recheck), or the page's owner if it is gone.
       */
      const giveBack = (from: number, to: number) => {
        if (!isResting(view.state)) return view.focus();
        const at = [...view.contentDOM.querySelectorAll<HTMLElement>("[tabindex='0']")].find(
          (el) => {
            const p = view.posAtDOM(el);
            return p >= from && p <= to;
          },
        );
        if (at) at.focus({ preventScroll: true });
        else focusOwner(view);
      };
      const close = (refocus = true) => {
        const inside = dom.contains(document.activeElement);
        const now = view.state.field(trashCard, false)?.spec ?? spec;
        view.dispatch({ effects: showTrashCard.of(null) });
        if (refocus && (inside || view.hasFocus)) giveBack(now.from, now.to);
      };
      const outside = (e: MouseEvent) => {
        if (!dom.contains(e.target as Node)) close(false);
      };
      // Before the editor's own keys (capture): one Escape closes the card and nothing else, and
      // only when the keys are the card's or the note's, never a bar opened over it.
      const keys = (e: KeyboardEvent) => {
        // An input method's keys are its own: Escape there cancels the composition (rule 15).
        if (imeEvent(e, view)) return;
        const at = e.target as Node;
        const ours = dom.contains(at) || view.dom.contains(at) || at === document.body;
        if (!ours) return;
        if (e.key === "Escape") {
          // One Escape closes one card: a cell's card and the note's each listen here.
          e.preventDefault();
          e.stopImmediatePropagation();
          close();
          return;
        }
        if (!dom.contains(at)) return;
        const buttons = [...dom.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const step =
          e.key === "Tab"
            ? e.shiftKey
              ? -1
              : 1
            : e.key === "ArrowRight" || e.key === "ArrowDown"
              ? 1
              : e.key === "ArrowLeft" || e.key === "ArrowUp"
                ? -1
                : 0;
        if (!step || !buttons.length) return;
        e.preventDefault();
        e.stopPropagation();
        buttons[(i + step + buttons.length) % buttons.length]?.focus();
      };
      const say = (text: string) => {
        const p = document.createElement("p");
        p.className = "link-card-text";
        p.id = sayId;
        p.textContent = text;
        return p;
      };
      const row = (...b: HTMLElement[]) => {
        const r = document.createElement("div");
        r.className = "link-card-row";
        r.append(...b);
        return r;
      };
      /** Show these parts, the first button focused if the card had the focus or is new. */
      const put = (parts: HTMLElement[], focus: boolean) => {
        dom.replaceChildren(...parts);
        if (focus) dom.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
      };
      const putBack = (m: TrashMatch, b: HTMLButtonElement) => async () => {
        b.disabled = true;
        try {
          const asked = await spec.actions.putBack(m);
          if (!asked) return close(false);
          // Putting it back would make a private note public: asked here, at the link.
          const yes = button(asked.answer, asked.answer, () => {
            yes.disabled = true;
            void asked.run().then(
              () => close(false),
              (e: Error) => show(e.message, true),
            );
          });
          put(
            [
              say(asked.question),
              row(
                yes,
                button("Cancel", "Leave it in the trash", () => close()),
              ),
            ],
            true,
          );
        } catch (e) {
          // Its button was disabled with the focus on it: the focus comes back to the card.
          show(`${m.title} was not put back: ${(e as Error).message}`, true);
        }
      };
      const show = (problem?: string, focus = dom.contains(document.activeElement)) => {
        const now = Date.now();
        const first = spec.found[0] as TrashMatch;
        const parts: HTMLElement[] = [say(problem ?? trashWords(spec.found, now))];
        const many = spec.found.length > 1;
        if (many) {
          const list = document.createElement("div");
          list.className = "trash-card-list";
          for (const m of spec.found) {
            const line = document.createElement("div");
            line.className = "trash-card-item";
            const name = document.createElement("span");
            name.className = "trash-card-name";
            name.textContent = m.path.replace(/\.md$/i, "");
            const when = document.createElement("span");
            when.className = "trash-card-when";
            when.textContent = `removed ${ago(m.deletedAt, now)}`;
            const b = button(
              "Put back",
              `Put ${m.path.replace(/\.md$/i, "")} back and open it`,
              () => {},
            );
            b.addEventListener("click", putBack(m, b));
            line.append(name, when, b);
            list.append(line);
          }
          parts.push(list);
        }
        const back = button("Put back", `Put ${first.title} back and open it`, () => {});
        back.addEventListener("click", putBack(first, back));
        parts.push(
          row(
            ...(many ? [] : [back]),
            button("Look at it", "Open the trash at it", () => {
              // The focus back at the link first: the sheet takes it from there, and gives it back.
              close();
              spec.actions.look(first);
            }),
            button("Make a new note", "Make a fresh note for this link and open it", () => {
              close(false);
              spec.actions.makeNew();
            }),
          ),
        );
        put(parts, focus);
      };
      show();
      document.addEventListener("mousedown", outside, true);
      document.addEventListener("keydown", keys, true);
      return {
        dom,
        // In the page, opened by keys: its first button takes the focus, so Tab and Enter reach every
        // choice. Opened by a click, the buttons are for the pointer and Escape still closes it.
        mount: () => {
          if (takesFocus(spec.input)) dom.querySelector<HTMLButtonElement>("button")?.focus();
        },
        destroy: () => {
          document.removeEventListener("mousedown", outside, true);
          document.removeEventListener("keydown", keys, true);
        },
      };
    },
  };
}

interface Shown {
  spec: TrashCardSpec;
  tip: Tooltip;
}

/**
 * Whether a change reaches into the link from `from` to `to`: words typed right against it, at
 * either edge, do not (they stay outside it, so writing on after `]]` keeps its card); a change
 * inside it, or across `[[` or `]]`, does (review of the a-link-unwritten fix, 6 December 2026).
 */
const intoLink = (changes: ChangeDesc, from: number, to: number) =>
  to - from < 2 ? changes.touchesRange(from, to) : changes.touchesRange(from + 1, to - 1);

/**
 * Links followed whose `note new` has not answered yet, by a number of the asker's: each kept at
 * its link as the text around it changes, so words typed meanwhile, before the link or after it,
 * never lose its card; null once an edit touches the link (Stream A, 6 December 2026: on a
 * loaded machine, keys typed on the line above moved the link and its card never came).
 */
type Waits = ReadonlyMap<number, { from: number; to: number } | null>;
const waitLink = StateEffect.define<{ id: number; from: number; to: number }>();
const endWait = StateEffect.define<number>();
const linkWaits = StateField.define<Waits>({
  create: () => new Map(),
  update(v, tr) {
    let out: Map<number, { from: number; to: number } | null> | undefined;
    const own = () => {
      out ??= new Map(v);
      return out;
    };
    if (tr.docChanged && v.size)
      for (const [id, at] of v)
        own().set(
          id,
          !at || intoLink(tr.changes, at.from, at.to)
            ? null
            : { from: tr.changes.mapPos(at.from, 1), to: tr.changes.mapPos(at.to, -1) },
        );
    for (const e of tr.effects) {
      if (e.is(waitLink)) own().set(e.value.id, { from: e.value.from, to: e.value.to });
      else if (e.is(endWait)) own().delete(e.value);
    }
    return out ?? v;
  },
});

let waitIds = 0;

/**
 * Keep a followed link's place in `view` while its answer is awaited: `place()` gives it as the
 * text is now (null once an edit touched the link), and `end()` lets it go. In an editor without
 * the card, the place is kept as it was given.
 */
export function holdLinkPlace(
  view: EditorView,
  from: number,
  to: number,
): { place(): { from: number; to: number } | null; end(): void } {
  if (view.state.field(linkWaits, false) === undefined)
    return { place: () => ({ from, to }), end: () => {} };
  const id = ++waitIds;
  const start = () => view.dispatch({ effects: waitLink.of({ id, from, to }) });
  try {
    start();
  } catch {
    // Followed from inside an update (a key's command): held as soon as it is over, long before
    // any answer can come.
    queueMicrotask(start);
  }
  return {
    place: () => view.state.field(linkWaits, false)?.get(id) ?? null,
    end: () => {
      // Dispatched on a detached or destroyed editor too (safe there), so no wait outlives it.
      if (view.state.field(linkWaits, false)?.has(id)) view.dispatch({ effects: endWait.of(id) });
    },
  };
}

/** The card, kept at its link as the text around it changes; gone when an edit touches the link. */
export const trashCard = StateField.define<Shown | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects)
      if (e.is(showTrashCard)) return e.value ? { spec: e.value, tip: card(e.value) } : null;
    if (!v || !tr.docChanged) return v;
    // Its words changed: the card would offer a note the link no longer names.
    if (intoLink(tr.changes, v.spec.from, v.spec.to)) return null;
    const from = tr.changes.mapPos(v.spec.from, 1);
    const to = tr.changes.mapPos(v.spec.to, -1);
    const spec = { ...v.spec, from, to };
    return { spec, tip: { ...v.tip, pos: from } };
  },
  // The places of links still waiting for their answer come with the card, in every editor it is in.
  provide: (f) => [showTooltip.from(f, (v) => v?.tip ?? null), linkWaits],
});

/**
 * Whether the focus is still where "Look at it" left it, on the trash card or on the page's body
 * (the card gone), so the asked row may take it; anywhere else, the user has moved on.
 */
export function focusFree(
  active: { closest(selector: string): unknown } | null,
  body: unknown,
): boolean {
  return !active || active === body || !!active.closest(".trash-card");
}
