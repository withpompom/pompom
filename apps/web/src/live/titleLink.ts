// Use page title (docs/link-titles-plan.md, sections 4.1, 4.2 and 4.4): a quiet button after an
// address is pasted, and a row in the link's menu. The fetch is on the server and the editor does
// nothing until it answers, so typing is never blocked (rule 15). The title lands only when the
// address is still there untouched and the writer has paused, as one undo step of its own.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Facet,
  Prec,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { type EditorView, showTooltip, type Tooltip, ViewPlugin } from "@codemirror/view";
import { call } from "../api.ts";
import type { Hit } from "./clicks.ts";
import { imeEvent } from "./ime.ts";
import { keepPlace } from "./keep-place.ts";
import { control } from "./resting.ts";

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export interface TitleDeps {
  /** The note's path in the vault, if it is a note of the vault. */
  path(): string | null;
  /** Saves now, saying how it went. */
  flush(): Promise<"saved" | "conflict" | "failed">;
  /** The saved version: its text as in the file, and its hash. */
  saved(): { text: string; hash: string } | undefined;
}

const LETTERS_QUIET_MS = 1000;
const STATUS_MS = 4000;
const LOOK_AGAIN_MS = 200;

const ADDRESS = /^https?:\/\/\S+$/i;
const NOT_PROSE = /Code|Frontmatter|YAML|Table|HTML|Comment|Autolink|LinkReference/i;
const WIKILINK = /\[\[[^\]\n]*\]\]/g;

/** A place in ordinary text: a paragraph, list item, quote or heading, and not in a `[[link]]`. */
function ordinary(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent as typeof n)
    if (NOT_PROSE.test(n.name) || n.name === "Image") return false;
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(WIKILINK)) {
    const from = line.from + (m.index ?? 0);
    if (pos > from && pos < from + m[0].length) return false;
  }
  return true;
}

/** Whether exactly `from` to `to` is one address the editor reads as written bare. */
function bareAddress(state: EditorState, from: number, to: number): boolean {
  let same = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter(n) {
      if (n.name === "URL" && n.from === from && n.to === to && n.node.parent?.name !== "Autolink")
        same = n.node.parent?.name !== "Link" && n.node.parent?.name !== "LinkReference";
    },
  });
  return same && ordinary(state, from);
}

const inLink = (state: EditorState, pos: number) => {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent as typeof n)
    if (n.name === "Link") return true;
  return false;
};

function plainlyLocal(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    /^(127|10|0)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.includes(":")
  );
}

/** A long random path, or a query with a name like a key's: fetching it could use it up. */
export function mayBeOneTime(address: string): boolean {
  const url = new URL(address);
  for (const name of url.searchParams.keys())
    if (/token|key|code|sig|auth/i.test(name)) return true;
  for (const raw of url.pathname.split("/")) {
    // Read as decoded: an encoded key must not slip past, nor encoded Chinese look like one
    // (Codex review).
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      // Not valid percent-encoding: read as written.
    }
    if (/[0-9a-f]{32}/i.test(segment.replace(/-/g, "")) && /[0-9]/.test(segment)) return true;
    for (const piece of segment.split(/[-_.~]/)) {
      const digits = piece.replace(/[^0-9]/g, "").length;
      const letters = piece.replace(/[^a-zA-Z]/g, "").length;
      if (piece.length >= 16 && digits >= 2 && letters >= 2) return true;
    }
  }
  return false;
}

/** Whether the button may be offered for this address at all. */
function offerable(address: string): boolean {
  if (!ADDRESS.test(address) || address.includes("\\")) return false;
  try {
    const url = new URL(address);
    return !plainlyLocal(url) && !mayBeOneTime(address);
  } catch {
    return false;
  }
}

/** What a press works on: the text to replace, and the address inside it. */
interface Target {
  from: number;
  to: number;
  text: string;
  url: string;
  /** Where the address is, for the saved version's place. */
  at: number;
  kind: "url" | "link";
}

type Status =
  | { state: "ask" }
  | { state: "getting" }
  | { state: "landing"; markdown: string }
  | { state: "said"; words: string };

interface Job extends Target {
  id: number;
  touched: boolean;
  status: Status;
  /** When it was pressed: a title asked for by the last thing done lands at once. */
  pressedAt: number;
}

let nextJob = 1;

const setOffer = StateEffect.define<Target | null>();
const addJob = StateEffect.define<Job>();
const setStatus = StateEffect.define<{ id: number; status: Status }>();
const dropJob = StateEffect.define<number>();

/** The address just pasted, if it may be offered: `deps` from the facet. */
function pasted(tr: Transaction, deps: TitleDeps): Target | null {
  if (!tr.isUserEvent("input.paste") || !tr.docChanged) return null;
  const before = tr.startState.selection;
  if (before.ranges.length > 1 || !before.main.empty) return null;
  // Any note, private or not: nothing is fetched until the user presses (docs/private-strictness-plan.md,
  // card 4).
  if (deps.path() === null) return null;
  let found: Target | null = null;
  let changes = 0;
  tr.changes.iterChanges((_a, _b, from, _to, inserted) => {
    changes++;
    const whole = inserted.toString();
    const url = whole.trim();
    if (!offerable(url)) return;
    const start = from + whole.indexOf(url);
    found = { from: start, to: start + url.length, text: url, url, at: start, kind: "url" };
  });
  if (changes !== 1 || !found) return null;
  const t = found as Target;
  // Only what will land: an address the editor reads whole, as one bare address (Claude review).
  return bareAddress(tr.state, t.from, t.to) && !inLink(tr.state, t.from) ? t : null;
}

const depsFacet = Facet.define<TitleDeps, TitleDeps | null>({
  combine: (v) => v[0] ?? null,
});

const offerField = StateField.define<Target | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setOffer)) return e.value;
    const deps = tr.state.facet(depsFacet);
    if (deps && tr.docChanged) {
      const made = pasted(tr, deps);
      if (made) return made;
    }
    // It stays beside the address until pressed, Escape, or the address itself changes, so you can
    // paste, press Enter, write on and still press it (16 November 2026: "a"). Writing elsewhere
    // or moving keeps it; it never takes the focus and fetches nothing until pressed.
    if (!value || !tr.docChanged) return value;
    return kept(value, tr);
  },
});

/** The offer after an edit: moved with the text, or gone if the address is no longer itself. */
function kept(value: Target, tr: Transaction): Target | null {
  let touched = false;
  tr.changes.iterChangedRanges((a, b) => {
    if (a < value.to && b > value.from) touched = true;
  });
  if (touched) return null;
  const from = tr.changes.mapPos(value.from, 1);
  const to = tr.changes.mapPos(value.to, -1);
  // Letters typed straight after it (or before it) make a longer address: no longer the one pasted.
  if (tr.state.sliceDoc(from, to) !== value.text || !bareAddress(tr.state, from, to)) return null;
  if (inLink(tr.state, from)) return null;
  return { ...value, from, to, at: from };
}

function mapJob(job: Job, tr: Transaction): Job {
  // Anything inside the address, or a deletion of any of it, counts, and goes on counting: an undo
  // that brings the same letters back is not the address that was pressed on.
  let touched = job.touched;
  tr.changes.iterChangedRanges((a, b) => {
    if (a < job.to && b > job.from) touched = true;
  });
  return {
    ...job,
    touched,
    from: tr.changes.mapPos(job.from, 1),
    to: tr.changes.mapPos(job.to, -1),
  };
}

const jobsField = StateField.define<Job[]>({
  create: () => [],
  update(value, tr) {
    // A question not answered goes at the next edit, as the button does.
    let jobs = tr.docChanged
      ? value.filter((j) => j.status.state !== "ask").map((j) => mapJob(j, tr))
      : value;
    for (const e of tr.effects) {
      if (e.is(addJob)) jobs = [...jobs, e.value];
      else if (e.is(setStatus)) {
        const { id, status } = e.value;
        // Fetching after the one-time link's question is the press: its time starts again.
        const again = status.state === "getting" ? { pressedAt: Date.now() } : {};
        jobs = jobs.map((j) => (j.id === id ? { ...j, ...again, status } : j));
      } else if (e.is(dropJob)) jobs = jobs.filter((j) => j.id !== e.value);
    }
    return jobs;
  },
});

/** A quiet control or a status line under the address; neither takes the focus. */
function offerTip(view: EditorView, target: Target): HTMLElement {
  const dom = document.createElement("button");
  dom.type = "button";
  dom.className = "title-offer";
  // A small mark, the words in ink and the key that presses it (17 November 2026: the button
  // was too quiet to see). Still Pompom's own control: never an agent's blue and dashed.
  const mark = document.createElement("span");
  mark.className = "title-mark";
  mark.setAttribute("aria-hidden", "true");
  const words = document.createElement("span");
  words.textContent = "Use page title";
  const key = document.createElement("kbd");
  key.className = "title-key";
  key.textContent = MAC ? "⌥↵" : "Alt ↵";
  key.setAttribute("aria-hidden", "true");
  dom.setAttribute("aria-keyshortcuts", "Alt+Enter");
  dom.append(mark, words, key);
  // The press keeps the focus where it is; a click from the keyboard works too.
  dom.addEventListener("mousedown", (e) => e.preventDefault());
  dom.addEventListener("click", () => press(view, target));
  return dom;
}

function statusTip(view: EditorView, id: number, status: Status): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "title-status";
  dom.setAttribute("role", "status");
  if (status.state === "ask") {
    dom.textContent = "This may be a one-time link, and fetching it could use it up. Fetch anyway?";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.textContent = "Fetch anyway";
    yes.addEventListener("mousedown", (e) => e.preventDefault());
    yes.addEventListener("click", () => fetchAnyway(view, id));
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Not now";
    no.addEventListener("mousedown", (e) => e.preventDefault());
    no.addEventListener("click", () => view.dispatch({ effects: dropJob.of(id) }));
    const keys = document.createElement("span");
    keys.className = "title-keys";
    keys.textContent = "Enter or Esc";
    dom.append(yes, no, keys);
  } else dom.textContent = status.state === "said" ? status.words : "Getting the title";
  return dom;
}

// One create function per job and status, so typing moves the tooltip and never rebuilds it.
const creators = new WeakMap<Status, (view: EditorView) => { dom: HTMLElement }>();
const offerCreators = new WeakMap<Target, (view: EditorView) => { dom: HTMLElement }>();

const tips = showTooltip.computeN([offerField, jobsField], (state) => {
  const out: Tooltip[] = [];
  const offer = state.field(offerField);
  if (offer) {
    let create = offerCreators.get(offer);
    if (!create) {
      create = (view) => ({ dom: offerTip(view, offer) });
      offerCreators.set(offer, create);
    }
    // Below the address's end, where the cursor is: an address that wraps keeps its last line
    // in view, where its start would put the control over the line under it (screens, 390 px).
    out.push({ pos: offer.to, above: false, strictSide: true, arrow: false, create });
  }
  for (const job of state.field(jobsField)) {
    let create = creators.get(job.status);
    if (!create) {
      const { id, status } = job;
      create = (view) => ({ dom: statusTip(view, id, status) });
      creators.set(job.status, create);
    }
    out.push({ pos: job.to, above: false, strictSide: true, arrow: false, create });
  }
  return out;
});

function fetchAnyway(view: EditorView, id: number) {
  view.dispatch({ effects: setStatus.of({ id, status: { state: "getting" } }) });
  void getTitle(view, id);
}

/** Shows words where the address is, then takes them away. */
function say(view: EditorView, id: number, words: string) {
  view.dispatch({ effects: setStatus.of({ id, status: { state: "said", words } }) });
  setTimeout(() => {
    if (view.dom.isConnected && view.state.field(jobsField).some((j) => j.id === id))
      view.dispatch({ effects: dropJob.of(id) });
  }, STATUS_MS);
}

/** The occurrence of the address in the saved text nearest to where it is in the editor. */
function placeInSaved(text: string, url: string, near: number): number | null {
  let best: number | null = null;
  for (let i = text.indexOf(url); i >= 0; i = text.indexOf(url, i + 1))
    if (best === null || Math.abs(i - near) < Math.abs(best - near)) best = i;
  return best;
}

async function getTitle(view: EditorView, id: number) {
  const deps = view.state.facet(depsFacet);
  const job = view.state.field(jobsField).find((j) => j.id === id);
  if (!deps || !job) return;
  const path = deps.path();
  try {
    // Saved first, so core finds the address where the page says it is. Anything but saved sends
    // nothing.
    performance.mark(`title ${id}: pressed`);
    if (!path || (await deps.flush()) !== "saved") {
      if (view.dom.isConnected) say(view, id, "The note isn't saved, so nothing was fetched");
      return;
    }
    const now = view.state.field(jobsField).find((j) => j.id === id);
    const saved = deps.saved();
    const at = now && saved ? placeInSaved(saved.text, now.url, now.at) : null;
    if (!now || !saved || at === null) {
      if (view.dom.isConnected) say(view, id, "The address changed, so the title was left out");
      return;
    }
    // Each stage marked, so a test can say where a slow title's time went (docs/link-titles-plan.md,
    // "Asked to wait, and landing after a press").
    performance.mark(`title ${id}: saved`);
    const r = await call<{ title: string; markdown: string }>("link title", {
      url: now.url,
      note: path,
      hash: saved.hash,
      at,
    });
    performance.mark(`title ${id}: answered`);
    if (view.dom.isConnected)
      view.dispatch({
        effects: setStatus.of({ id, status: { state: "landing", markdown: r.markdown } }),
      });
  } catch (e) {
    if (view.dom.isConnected)
      say(view, id, e instanceof Error && e.message ? e.message : "Couldn't reach this page");
  }
}

/** Starts one press: the range is watched from here on. */
function press(view: EditorView, target: Target, askFirst = false) {
  const id = nextJob++;
  const job: Job = {
    ...target,
    id,
    touched: false,
    status: askFirst ? { state: "ask" } : { state: "getting" },
    pressedAt: Date.now(),
  };
  view.dispatch({ effects: [addJob.of(job), setOffer.of(null)] });
  if (!askFirst) void getTitle(view, id);
}

/** Whether what is at the job's range is still what was pressed on, as what it was. */
function stillThere(state: EditorState, job: Job): boolean {
  if (job.touched || job.to <= job.from) return false;
  if (state.sliceDoc(job.from, job.to) !== job.text) return false;
  // A `!` before it would make the link a picture.
  if (state.sliceDoc(Math.max(0, job.from - 1), job.from) === "!") return false;
  if (!ordinary(state, job.from)) return false;
  let same = false;
  const want = job.kind === "url" ? "URL" : "Link";
  syntaxTree(state).iterate({
    from: job.from,
    to: job.to,
    enter(n) {
      if (n.name === want && n.from === job.from && n.to === job.to) same = true;
    },
  });
  return same && (job.kind === "link" || !inLink(state, job.from));
}

/** Writes the title once nothing is going on; one undo step; the place on the screen is kept. */
function land(view: EditorView, job: Job, markdown: string) {
  const range = { from: job.from, to: job.to };
  const after = keepPlace(view, range);
  const head = view.state.selection.main.head;
  const inRange = head >= job.from && head <= job.to;
  const tr = view.state.update({
    changes: { from: job.from, to: job.to, insert: markdown },
    ...(inRange && view.state.selection.ranges.length === 1
      ? { selection: { anchor: job.from + markdown.length } }
      : {}),
    effects: dropJob.of(job.id),
    annotations: [isolateHistory.of("full"), control.of(true)],
  });
  view.dispatch(tr);
  after?.(tr.changes);
  performance.mark(`title ${job.id}: landed`);
}

const pacer = ViewPlugin.fromClass(
  class {
    lastKey = 0;
    pressed = false;
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      window.addEventListener("mouseup", this.up);
    }
    up = () => {
      this.pressed = false;
    };
    update() {
      this.soon();
    }
    soon() {
      if (this.timer !== undefined) return;
      const landing = this.view.state.field(jobsField).filter((j) => j.status.state === "landing");
      if (!landing.length) return;
      // A title nothing has been typed over since its press is looked at in the next task, not
      // after the usual pause: the press was the last thing done (17 November 2026).
      // Not while composing either, or the look would come round every few milliseconds until the
      // composition ends (Claude review, 17 November 2026).
      const now =
        landing.some((j) => this.lastKey <= j.pressedAt) &&
        !this.pressed &&
        !this.view.composing &&
        !this.view.compositionStarted;
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.look();
        },
        now ? 0 : LOOK_AGAIN_MS,
      );
    }
    look() {
      const { view } = this;
      if (!view.dom.isConnected) return;
      let waiting = false;
      for (const job of view.state.field(jobsField)) {
        if (job.status.state !== "landing") continue;
        if (!stillThere(view.state, job)) {
          say(view, job.id, "The address changed, so the title was left out");
          continue;
        }
        if (view.state.readOnly) {
          say(view, job.id, "This note can't be changed just now, so the title was left out");
          continue;
        }
        // The quiet second is for keys typed after the press; a plain press with nothing after it
        // lands at once. It still waits while you type, compose or hold the mouse.
        const typedSince = this.lastKey > job.pressedAt;
        if (
          // From compositionstart, before its first change, too (Codex review, 17 November 2026).
          view.composing ||
          view.compositionStarted ||
          this.pressed ||
          (typedSince && Date.now() - this.lastKey < LETTERS_QUIET_MS)
        ) {
          waiting = true;
          continue;
        }
        land(view, job, job.status.markdown);
        // One at a time: the others' places have moved.
        waiting = true;
        break;
      }
      if (waiting) this.soon();
    }
    destroy() {
      window.removeEventListener("mouseup", this.up);
      if (this.timer !== undefined) clearTimeout(this.timer);
    }
  },
  {
    eventHandlers: {
      keydown(e, view) {
        if (e.key === "Shift" || e.key === "Meta" || e.key === "Control" || e.key === "Alt")
          return false;
        // Option-Enter presses Use page title while it shows, before the block menu takes the key
        // (17 November 2026); an input method's own Alt-Enter is left to it.
        const offer = view.state.field(offerField);
        if (
          offer &&
          e.key === "Enter" &&
          e.altKey &&
          !e.shiftKey &&
          !e.metaKey &&
          !e.ctrlKey &&
          !imeEvent(e, view)
        ) {
          e.preventDefault();
          press(view, offer);
          return true;
        }
        this.lastKey = Date.now();
        // The one-time link's question answered from the keyboard: Enter fetches, Escape does not.
        const ask = view.state.field(jobsField).find((j) => j.status.state === "ask");
        if (ask && (e.key === "Enter" || e.key === "Escape")) {
          e.preventDefault();
          if (e.key === "Enter") fetchAnyway(view, ask.id);
          else view.dispatch({ effects: dropJob.of(ask.id) });
          return true;
        }
        if (e.key === "Escape" && view.state.field(offerField)) {
          view.dispatch({ effects: setOffer.of(null) });
          return true;
        }
        return false;
      },
      mousedown() {
        this.pressed = true;
      },
    },
  },
);

/** The press a link or address offers, if it can have one; null if it cannot. */
export function titleAction(view: EditorView, hit: Hit): (() => void) | null {
  const deps = view.state.facet(depsFacet);
  if (!deps || deps.path() === null || view.state.readOnly) return null;
  let target: Target | null = null;
  if (hit.kind === "url" && ADDRESS.test(hit.url) && bareAddress(view.state, hit.from, hit.to))
    target = { from: hit.from, to: hit.to, text: hit.url, url: hit.url, at: hit.from, kind: "url" };
  // A link with a title of its own keeps it: no press offered (Claude review).
  else if (hit.kind === "link" && !hit.title && hit.text === hit.url && ADDRESS.test(hit.url))
    target = {
      from: hit.from,
      to: hit.to,
      text: view.state.sliceDoc(hit.from, hit.to),
      url: hit.url,
      at: hit.from + hit.text.length + 3,
      kind: "link",
    };
  if (!target || target.url.includes("\\") || !ordinary(view.state, target.from)) return null;
  const t = target;
  return () => press(view, t, safeOneTime(t.url));
}

function safeOneTime(url: string): boolean {
  try {
    return mayBeOneTime(url);
  } catch {
    return false;
  }
}

/** The press for the link or address the caret is on, for the block menu's row. */
export const caretTitle = Facet.define<
  (view: EditorView) => (() => void) | null,
  ((view: EditorView) => (() => void) | null) | null
>({ combine: (v) => v[0] ?? null });

/** The whole feature, for a note of the vault with the piece on. */
export function titleLinks(deps: TitleDeps): Extension {
  // Before the editor's own Escape, which puts the note at rest: the question is answered first.
  return [depsFacet.of(deps), offerField, jobsField, tips, Prec.highest(pacer)];
}
