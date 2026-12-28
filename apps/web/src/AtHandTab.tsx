// The At hand tab of the left column (docs/at-hand-tab-plan.md, sections 2 to 5): one question,
// "what will I want next?", in groups, Pinned (in your order, dragged, or moved by Move up and
// Move down or Alt-Up and Alt-Down), Next (for the note in front: Often next, then the notes today's
// daily note links to), Recent (opened and edited, one line a row) and Opened before (the files
// and folders opened from elsewhere on this computer, and how to open another). Each group folds, its fold
// remembered by the browser, and is not drawn when empty (Opened before always holds its first row). The tab holds still while the pointer is
// over it or the focus is in it; what you do to pins yourself shows at once. Moving to another note
// keeps the whole tab until that note's answer comes, then Next and Recent change together, eased.

import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { fileEmbed } from "../../../packages/core/src/links/file-link.ts";
import { AtHandIcon, handTitle, openHandRow } from "./AtHandList.tsx";
import { call, fileHref } from "./api.ts";
import { type AtHandRow, reasonWords, shortReason } from "./atHand.ts";
import {
  addPin,
  MARK_MS,
  markedNow,
  movePin,
  noteInFront,
  OUTSIDE_ROWS,
  onTab,
  outsidePlace,
  pinAbove,
  refreshTab,
  splitName,
  stepTarget,
  type TabAnswer,
  type TabKept,
  type TabNext,
  type TabPin,
  tabNow,
} from "./atHandTab.ts";
import { FilesMenu, type MenuItem } from "./FilesMenu.tsx";
import { showInFiles } from "./FilesPanel.tsx";
import { orSay } from "./failLine.ts";
import { NOT_SHOWN, showInLabel } from "./fileActions.ts";
import { type OpenedT, openPanelLabel } from "./filesModel.ts";
import { focusEditor } from "./focusEditor.ts";
import { pickOnGraph } from "./graphPick.ts";
import { showPictures } from "./ImageViewer.tsx";
import { OpenOutside } from "./icons.tsx";
import { showTab } from "./leftColumn.ts";
import { drafts } from "./live/drafts.ts";
import { forgetOpenedTargets } from "./live/opened.ts";
import { choosePanel } from "./openPanel.ts";
import { pinShownNotice, unpinWithUndo } from "./pinNotice.ts";
import { PrivateMark } from "./privateMark.tsx";
import { RowIcon } from "./RowIcon.tsx";
import {
  addressShown,
  dayName,
  leaveTo,
  noteHref,
  openedHref,
  parseRoute,
  previewHref,
  shownRoute,
} from "./route.ts";

/** What a row of the tab is. */
type Item =
  | { key: string; group: Group; kind: "pin"; pin: TabPin }
  | { key: string; group: Group; kind: "next"; next: TabNext }
  | { key: string; group: Group; kind: "recent"; row: AtHandRow }
  | { key: string; group: Group; kind: "outside"; grant: OpenedT }
  /** "Open a file or folder on this Mac…", at the head of Opened before. */
  | { key: string; group: Group; kind: "open-panel" }
  /** "Show all", under the first rows of Opened before. */
  | { key: string; group: Group; kind: "show-all"; count: number };
type Group = "pinned" | "next" | "recent" | "outside";

const GROUPS: { id: Group; label: string }[] = [
  { id: "pinned", label: "Pinned" },
  { id: "next", label: "Next" },
  { id: "recent", label: "Recent" },
  { id: "outside", label: "Opened before" },
];

/** Drag data: a pin of this tab, by path, so a drop inside Pinned reorders. */
export const AT_HAND_DRAG = "application/x-pompom-pin";
const NOTE_DRAG = "application/x-pompom-note";
const FOLDER_DRAG = "application/x-pompom-folder";
const FILE_DRAG = "application/x-pompom-file";

const FOLD = (g: Group) => `pompom.athand.tab.${g}`;
function readFolds(): Record<Group, boolean> {
  const one = (g: Group) => {
    try {
      return localStorage.getItem(FOLD(g)) !== "0";
    } catch {
      return true;
    }
  };
  return {
    pinned: one("pinned"),
    next: one("next"),
    recent: one("recent"),
    outside: one("outside"),
  };
}

const titleOfPath = (p: string) => dayName(p) ?? p.replace(/^.*\//, "").replace(/\.md$/i, "");
const folderHref = (path: string) =>
  `#/folder/${path.split("/").map(encodeURIComponent).join("/")}`;

function itemsOf(a: TabAnswer | undefined, closed: readonly string[], all: boolean): Item[] {
  if (!a) return [];
  const outside = (a.outside ?? []).filter((g) => !closed.includes(g.id));
  return [
    ...a.pinned.map((pin): Item => ({ key: `p:${pin.path}`, group: "pinned", kind: "pin", pin })),
    ...a.next.map((next): Item => ({ key: `x:${next.path}`, group: "next", kind: "next", next })),
    ...a.recent.map(
      (row): Item => ({
        key: `r:${row.what}:${row.target}`,
        group: "recent",
        kind: "recent",
        row,
      }),
    ),
    ...(a.outside
      ? [
          { key: "a:open", group: "outside", kind: "open-panel" } as Item,
          ...(all ? outside : outside.slice(0, OUTSIDE_ROWS)).map(
            (grant): Item => ({
              key: `o:${grant.id}`,
              group: "outside",
              kind: "outside",
              grant,
            }),
          ),
          ...(!all && outside.length > OUTSIDE_ROWS
            ? [{ key: "a:all", group: "outside", kind: "show-all", count: outside.length } as Item]
            : []),
        ]
      : []),
  ];
}

const itemPath = (it: Item) =>
  it.kind === "pin"
    ? it.pin.path
    : it.kind === "next"
      ? it.next.path
      : it.kind === "recent"
        ? it.row.target
        : it.kind === "outside"
          ? it.grant.id
          : it.key;
const itemTitle = (it: Item) =>
  it.kind === "pin"
    ? (dayName(it.pin.path) ?? it.pin.title)
    : it.kind === "next"
      ? (dayName(it.next.path) ?? it.next.title)
      : it.kind === "recent"
        ? handTitle(it.row)
        : it.kind === "outside"
          ? it.grant.name
          : it.kind === "open-panel"
            ? openPanelLabel()
            : `Show all ${it.count}`;
/** A note's icon, drawn before its title as in the bar's At hand (report, 12 November 2026). */
const itemIcon = (it: Item): string | null | undefined =>
  it.kind === "pin"
    ? it.pin.kind === "note"
      ? it.pin.icon
      : undefined
    : it.kind === "next"
      ? it.next.icon
      : it.kind === "recent"
        ? it.row.icon
        : undefined;
const itemWhat = (it: Item): AtHandRow["what"] =>
  it.kind === "pin"
    ? it.pin.kind
    : it.kind === "next"
      ? "note"
      : it.kind === "recent"
        ? it.row.what
        : it.kind === "outside" && it.grant.kind === "folder"
          ? "folder"
          : "outside";
const itemPrivate = (it: Item) =>
  it.kind === "pin"
    ? !!it.pin.private
    : it.kind === "next"
      ? !!it.next.private
      : it.kind === "recent" && !!it.row.private;
/** A saved answer private only through what it was made from (docs/answer-privacy-plan.md, 7). */
const itemMadeFrom = (it: Item) =>
  it.kind === "next" ? !!it.next.madeFrom : it.kind === "recent" && !!it.row.madeFrom;
/** The full reason, the row's tooltip and part of its accessible name. */
function reasonOf(it: Item, now: number): string | undefined {
  if (it.kind === "pin") return it.pin.gone ? "No longer there" : undefined;
  if (it.kind === "next")
    return it.next.reason === "often"
      ? `Often after this note${it.next.count ? `, ${it.next.count} times in 30 days` : ""}`
      : "In today's note";
  if (it.kind === "outside") return `${it.grant.where} · Not in your vault`;
  if (it.kind !== "recent") return undefined;
  return reasonWords(it.row.reason, now);
}

export function AtHandTab({ graph }: { graph: boolean }) {
  const [view, setView] = useState<TabKept | undefined>(tabNow);
  const [folds, setFolds] = useState(readFolds);
  const [active, setActive] = useState<string | undefined>();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; focus: boolean }>();
  const [said, setSaid] = useState<string>();
  // Opened before: every row, or the first few; rows just closed, gone at once even while the
  // tab holds still; the rows picked to close together; a question to answer before forgetting.
  const [allOutside, setAllOutside] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const pickFrom = useRef<string | undefined>(undefined);
  const [asking, setAsking] = useState<{ ids: string[]; message: string; answer: string }>();
  // Where the focus was when the question came, to go back to.
  const askBox = useRef<HTMLDivElement>(null);
  const askedFrom = useRef<HTMLElement | null>(null);
  // A move said to a screen reader alone: you see it happen.
  const [spoken, setSpoken] = useState<string>();
  const [drop, setDrop] = useState<{ before: string | null; group: Group } | undefined>();
  const [, setTick] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const held = useRef({ pointer: false, focus: false });
  const missed = useRef(false);
  // Each choice of a row has its number: another choice or another page ends it, so a check
  // answering late never navigates over what you did since.
  const choice = useRef(0);
  // The row to focus after the next render: one just moved, or the one after a row unpinned.
  const refocus = useRef<string | undefined>(undefined);
  // The pin being dragged from this tab, so its line is drawn and dropped within its own run.
  const dragging = useRef<string | undefined>(undefined);

  const take = () => {
    const k = tabNow();
    if (!k) return;
    if (held.current.pointer || held.current.focus) {
      // Held: your own pin change shows at once, but Next and Recent stay as they are until you
      // leave, so a row you clicked is never pulled from under the pointer.
      if (k.own)
        setView((v) =>
          v ? { ...v, answer: { ...v.answer, pinned: k.answer.pinned }, own: true } : k,
        );
      missed.current = true;
      return;
    }
    missed.current = false;
    setView(k);
  };
  const release = (which: "pointer" | "focus") => {
    held.current[which] = false;
    if (missed.current && !held.current.pointer && !held.current.focus) take();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: take reads refs
  useEffect(() => {
    take();
    refreshTab(noteInFront());
    const off = onTab(take);
    // Another page: a late check never acts, and the row of the note now in front is marked, even
    // while the tab holds still.
    const end = () => {
      choice.current++;
      setTick((n) => n + 1);
    };
    window.addEventListener("hashchange", end);
    return () => {
      off();
      window.removeEventListener("hashchange", end);
      choice.current = Number.NaN;
    };
  }, []);

  // A pin marked for a moment (just pinned, or shown by a notice's Show): drawn, then let go.
  const marked = markedNow();
  useEffect(() => {
    if (!marked) return;
    const t = setTimeout(() => setTick((n) => n + 1), MARK_MS);
    box.current
      ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(`p:${marked}`)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    return () => clearTimeout(t);
  }, [marked]);

  // A new answer for another note: Next and Recent change once, the height eased over 150 ms (none
  // with reduced motion). Your own changes to pins show at once, without easing.
  const height = useRef<number | undefined>(undefined);
  const eased = useRef<TabKept | undefined>(undefined);
  const easing = useRef<Animation | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fold or Show all changes the height to record
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    // An easing still running (notes opened one after another) starts the next from the height on
    // screen, and is let go first, so the new lists' own height is measured, not a moment of the
    // old easing: measured through it, the next easing aimed at the wrong height, or was skipped
    // and the panel snapped as the old one ended (Codex diagnosis, 30 November 2026).
    const state = easing.current?.playState;
    const running = state === "running" || state === "paused";
    const was = running ? el.getBoundingClientRect().height : height.current;
    easing.current?.cancel();
    easing.current = undefined;
    const now = el.offsetHeight;
    height.current = now;
    // A fold is your own act: its height is recorded, not eased.
    const fresh = eased.current !== view;
    eased.current = view;
    if (!fresh || was === undefined || Math.abs(was - now) < 0.5 || view?.own) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    easing.current = el.animate([{ height: `${was}px` }, { height: `${now}px` }], {
      duration: 150,
      easing: "ease-out",
    });
  }, [view, folds, allOutside, closed]);

  const answer = view?.answer;
  const items = itemsOf(answer, closed, allOutside);
  const now = Date.now();
  const here = noteInFront();
  const route = parseRoute(location.hash);
  const grantHere = route.screen === "opened" ? route.grant : undefined;
  const pins = answer?.pinned ?? [];

  const fold = (g: Group, open?: boolean) =>
    setFolds((f) => {
      const next = open ?? !f[g];
      try {
        localStorage.setItem(FOLD(g), next ? "1" : "0");
      } catch {
        // Not remembered: it opens next time.
      }
      return { ...f, [g]: next };
    });

  // --- Opening a row.
  const onMap = (it: Item): { kind: "note" | "folder"; path: string } | undefined => {
    // A file or folder outside the vault is not on the Graph: it opens as it does anywhere.
    if (!graph || it.kind === "outside") return undefined;
    const what = itemWhat(it);
    if (it.kind === "pin" && it.pin.gone) return undefined;
    if (what === "note" || what === "folder") return { kind: what, path: itemPath(it) };
    return undefined;
  };
  const go = (it: Item, beside = false) => {
    if (it.kind === "open-panel") return void choosePanel();
    if (it.kind === "show-all") {
      // A keyboard user's focus goes to the last row shown so far; a click moves none.
      if (box.current?.contains(document.activeElement))
        refocus.current = items.filter((x) => x.kind === "outside").at(-1)?.key;
      return setAllOutside(true);
    }
    if (it.kind === "outside") {
      location.hash = openedHref(it.grant.id);
      return;
    }
    if (it.kind === "pin") {
      if (it.pin.gone) return;
      if (it.pin.kind === "folder") location.hash = folderHref(it.pin.path);
      else if (it.pin.kind === "file") void openFile(it.pin.path, it.pin.title);
      else location.hash = (beside ? previewHref(it.pin.path) : undefined) ?? noteHref(it.pin.path);
      return;
    }
    const row: AtHandRow =
      it.kind === "recent"
        ? it.row
        : {
            kind: "recent",
            what: "note",
            title: it.next.title,
            target: it.next.path,
            reason: { kind: "opened" },
          };
    const mine = ++choice.current;
    void openHandRow(
      row,
      {
        close: () => {},
        openNote: (path, at) => {
          location.hash = noteHref(path, at);
        },
        peek: (path) => {
          location.hash = previewHref(path) ?? noteHref(path);
        },
        say: (words) => setSaid(words),
        drop: () => refreshTab(noteInFront()),
        current: () => choice.current === mine,
        since: answer?.now,
      },
      beside,
    );
  };
  const open = (it: Item, beside = false) => {
    setSaid(undefined);
    const pick = onMap(it);
    if (pick) return pickOnGraph(pick);
    go(it, beside);
  };

  // --- Pins.
  const pinnedNow = (path: string) => pins.some((p) => p.path === path);
  const announce = (path: string, list: readonly TabPin[]) => {
    const me = list.find((p) => p.path === path);
    if (!me) return;
    const run = list.filter((p) => !!p.private === !!me.private);
    setSpoken(`${dayName(me.path) ?? me.title} moved to ${run.indexOf(me) + 1} of ${run.length}`);
  };
  const step = (path: string, dir: -1 | 1) => {
    const to = stepTarget(pins, path, dir);
    if (to === undefined) return;
    // The moved row keeps the focus (React may move its node, which drops the focus to the page).
    if (box.current?.contains(document.activeElement) || menu?.focus) refocus.current = `p:${path}`;
    void movePin(path, to).then((problem) => {
      if (problem) setSaid(problem);
    });
    const after = tabNow()?.answer.pinned;
    if (after) announce(path, after);
  };
  const togglePin = (it: Item) => {
    const path = itemPath(it);
    if (pinnedNow(path)) {
      // The row goes: the focus, if it was in the tab, goes to the row after it, or before it.
      const at = order.indexOf(it.key);
      const near = order[at + 1] ?? order[at - 1];
      if (near && (box.current?.contains(document.activeElement) || menu?.focus)) {
        refocus.current = near;
        setActive(near);
      }
      void unpinWithUndo(path, pins).then((r) =>
        pinShownNotice(path, false, r.problem, r.undo, itemTitle(it)),
      );
      return;
    }
    const kind = it.kind === "pin" ? it.pin.kind : (itemWhat(it) as "note" | "folder" | "file");
    void addPin({
      path,
      kind,
      title: itemTitle(it),
      ...(itemPrivate(it) ? { private: true } : {}),
    }).then((problem) => {
      if (problem) setSaid(problem);
    });
  };
  // --- Opened before: closing a grant, and picking several to close together.
  const nameOf = (id: string) => answer?.outside?.find((g) => g.id === id)?.name ?? id;
  const backFromAsking = () => {
    const was = askedFrom.current;
    askedFrom.current = null;
    if (was?.closest(".live-editor")) focusEditor();
    else if (was?.isConnected) was.focus({ preventScroll: true });
  };
  const keepAsking = () => {
    setAsking(undefined);
    backFromAsking();
  };
  const closeGrants = async (ids: string[], earlier: "keep" | "forget") => {
    const wasEditor = !!askedFrom.current?.closest(".live-editor");
    const keyboard = !wasEditor && !!box.current?.contains(document.activeElement);
    if (wasEditor) backFromAsking();
    askedFrom.current = null;
    setAsking(undefined);
    // Off the page of a file being closed first, so it never asks for a file Pompom no longer reaches.
    // Its last words are saved before it closes: a file whose words cannot be, or that waits for you
    // to choose between two versions, stays open and says why (21 December 2026).
    // Asked of the screen shown, never the address: a leave from it may still wait for its save.
    const shown = () => {
      const r = shownRoute();
      return r.screen === "opened" ? r.grant : undefined;
    };
    for (let n = 0; n < 250 && !addressShown() && ids.includes(shown() ?? ""); n++)
      await new Promise((r) => setTimeout(r, 40));
    const here = shown();
    // Still being left after ten seconds: its save is not answered, so it stays open.
    const leaving = !addressShown() && !!here && ids.includes(here);
    // Gone somewhere else meanwhile, it was saved on the way: it closes too.
    const staying =
      leaving ||
      (!!here &&
        ids.includes(here) &&
        !(await leaveTo("#/", { inPlace: true })) &&
        shown() === here);
    const gone: string[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      if (staying && id === here) {
        failed.push(`${nameOf(id)}: it has words not saved or added yet`);
        continue;
      }
      try {
        const r = await call<{ top?: string }>("opened close", { id, earlier });
        gone.push(id);
        forgetOpenedTargets(id);
        if (earlier === "forget") drafts.forgetGrant(id, r.top);
      } catch (e) {
        failed.push(`${nameOf(id)}: ${(e as Error).message}`);
      }
    }
    // The rows go: a keyboard user's focus goes to the row after them, or before them.
    if (keyboard && gone.length) {
      const leaving = new Set(gone.map((id) => `o:${id}`));
      const at = Math.max(...[...leaving].map((k) => order.indexOf(k)));
      const near =
        order.slice(at + 1).find((k) => !leaving.has(k)) ??
        order.slice(0, at).findLast((k) => !leaving.has(k));
      if (near) {
        refocus.current = near;
        setActive(near);
      }
    }
    setClosed((c) => [...c, ...gone]);
    // The ones that closed leave the picked set; one that failed stays picked, to try again.
    setPicked((p) => p.filter((x) => !gone.includes(x)));
    if (failed.length)
      setSaid(
        ids.length === 1
          ? `Could not close ${failed[0]}`
          : `${failed.length} of ${ids.length} could not be closed: ${failed.join("; ")}`,
      );
    refreshTab(noteInFront());
  };
  const goOutside = (id: string) => {
    location.hash = openedHref(id);
  };
  const outsideMenu = (id: string): MenuItem[] => {
    // Only rows still on the screen: one pushed behind Show all or closed elsewhere is not taken in.
    const shown = picked.filter((p) => items.some((x) => x.key === `o:${p}`));
    const ids = shown.includes(id) && shown.length > 1 ? shown : [id];
    const n = ids.length;
    return [
      ...(n === 1
        ? [
            { label: "Open", key: "Enter", run: () => goOutside(id) },
            {
              label: showInLabel,
              run: () => void orSay(call("opened reveal", { id, file: "" }), NOT_SHOWN),
            },
            { separator: true, label: "" } as MenuItem,
          ]
        : []),
      {
        label: n === 1 ? "Close and remove from Pompom" : `Close ${n} and remove from Pompom`,
        run: () => void closeGrants(ids, "keep"),
      },
      {
        label:
          n === 1
            ? "Close and forget its earlier saves"
            : `Close ${n} and forget their earlier saves`,
        run: () =>
          setAsking({
            ids,
            message:
              n === 1
                ? "Forget the earlier saves of this file outside the vault? This cannot be undone."
                : `Forget the earlier saves of ${n} files outside the vault? This cannot be undone.`,
            answer: n === 1 ? "Close and forget" : `Close ${n} and forget`,
          }),
      },
    ];
  };
  /** Cmd-click picks or lets go of one row; Shift-click picks the run from the last one picked. */
  const pickOutside = (id: string, range: boolean) => {
    const list = items.flatMap((x) => (x.kind === "outside" ? [x.grant.id] : []));
    const from = pickFrom.current;
    if (range && from && list.includes(from)) {
      const [a, b] = [list.indexOf(from), list.indexOf(id)].sort((x, y) => x - y);
      setPicked(list.slice(a, (b as number) + 1));
      return;
    }
    pickFrom.current = id;
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  const showIn = (it: Item) => {
    const what = itemWhat(it);
    showInFiles({
      kind: what === "folder" ? "folder" : what === "file" ? "file" : "note",
      path: itemPath(it),
    });
  };
  const menuFor = (it: Item): MenuItem[] => {
    if (it.kind === "outside") return outsideMenu(it.grant.id);
    const out: MenuItem[] = [];
    const pick = onMap(it);
    if (pick)
      out.push(
        pick.kind === "folder"
          ? { label: "Show its notes on the graph", key: "Enter", run: () => open(it) }
          : { label: "Show on the graph", key: "Enter", run: () => open(it) },
        {
          label: pick.kind === "folder" ? "Open the folder" : "Open the note",
          run: () => go(it),
        },
      );
    else if (!(it.kind === "pin" && it.pin.gone))
      out.push({ label: "Open", key: "Enter", run: () => open(it) });
    out.push({
      label: pinnedNow(itemPath(it)) ? "Unpin" : "Pin to Desk",
      run: () => togglePin(it),
    });
    if (it.kind === "pin") {
      if (stepTarget(pins, it.pin.path, -1) !== undefined)
        out.push({ label: "Move up", key: "Alt-↑", run: () => step(it.pin.path, -1) });
      if (stepTarget(pins, it.pin.path, 1) !== undefined)
        out.push({ label: "Move down", key: "Alt-↓", run: () => step(it.pin.path, 1) });
    }
    if (!(it.kind === "pin" && it.pin.gone))
      out.push({ label: "Show in Files", run: () => showIn(it) });
    return out;
  };
  const openMenu = (it: Item, at: { x: number; y: number }, focus: boolean) => {
    setActive(it.key);
    setMenu({ ...at, items: menuFor(it), focus });
  };

  // --- Keys: Up and Down through the headings and rows of open groups, Left folds, Right opens,
  // Enter opens, Alt-Up and Alt-Down move a pin; Escape is the column's (back to the editor).
  // An empty group is not drawn, except Next while the tab holds anything: it says what will show
  // there, so a newcomer learns it exists (7 November 2026).
  const yours = items.filter((it) => it.group !== "outside");
  const shownGroups = GROUPS.filter(
    (g) => items.some((it) => it.group === g.id) || (g.id === "next" && yours.length > 0),
  );
  const order: string[] = [];
  for (const g of shownGroups) {
    order.push(`g:${g.id}`);
    if (folds[g.id]) for (const it of items) if (it.group === g.id) order.push(it.key);
  }
  // The question to forget is seen and answered from where it is drawn, below the whole list: it
  // comes into view, and the focus goes to Keep, the answer that loses nothing.
  useLayoutEffect(() => {
    if (!asking) return;
    askedFrom.current ??= document.activeElement as HTMLElement | null;
    askBox.current?.scrollIntoView({ block: "nearest" });
    askBox.current?.querySelector<HTMLElement>("button:last-of-type")?.focus({
      preventScroll: true,
    });
  }, [asking]);
  // After a render: the focus where a move or an unpin left it, and the hold let go when the focus
  // has gone from the tab without a blur (a focused node removed).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after every render
  useLayoutEffect(() => {
    const want = refocus.current;
    if (want) {
      const el = box.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(want)}"]`);
      if (el && document.activeElement !== el) el.focus({ preventScroll: true });
      if (el || !items.some((it) => it.key === want)) refocus.current = undefined;
    }
    if (held.current.focus && !menu && !box.current?.contains(document.activeElement))
      release("focus");
  });
  const focusKey = (key: string | undefined) => {
    if (!key) return;
    setActive(key);
    box.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  };
  const tabStop = active && order.includes(active) ? active : order[0];
  const key = (e: KeyboardEvent<HTMLElement>, k: string) => {
    if (e.nativeEvent.isComposing) return;
    const it = items.find((x) => x.key === k);
    const at = order.indexOf(k);
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (it?.kind !== "pin") return;
      e.preventDefault();
      step(it.pin.path, e.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        const to =
          order[Math.max(0, Math.min(order.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
        // Shift and an arrow picks the run of rows outside the vault, as Shift-click does.
        const next = items.find((x) => x.key === to);
        if (e.shiftKey && it?.kind === "outside" && next?.kind === "outside") {
          // From this row, unless it is already in the run being picked.
          if (!pickFrom.current || !picked.includes(it.grant.id)) pickFrom.current = it.grant.id;
          pickOutside(next.grant.id, true);
        }
        focusKey(to);
        return;
      }
      case "ArrowLeft": {
        e.preventDefault();
        const g = it ? it.group : (k.slice(2) as Group);
        if (folds[g]) fold(g, false);
        focusKey(`g:${g}`);
        return;
      }
      case "ArrowRight": {
        e.preventDefault();
        const g = it ? it.group : (k.slice(2) as Group);
        if (!folds[g]) fold(g, true);
        return;
      }
      case "Enter": {
        e.preventDefault();
        if (it) open(it, e.shiftKey);
        else fold(k.slice(2) as Group);
        return;
      }
      case "ContextMenu": {
        if (!it || it.kind === "open-panel" || it.kind === "show-all") return;
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openMenu(it, { x: r.left + 24, y: r.bottom }, true);
        return;
      }
    }
    if (e.key === "F10" && e.shiftKey && it && it.kind !== "open-panel" && it.kind !== "show-all") {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      openMenu(it, { x: r.left + 24, y: r.bottom }, true);
    }
  };

  // --- The mouse never takes the focus from the editor (the column's rule, as in Files): a press on
  // a heading keeps it where it is; a row that can be dragged must keep its mouse-down for the drag,
  // so for that moment it is not focusable, and the focus goes straight back if the press blurred it.
  const keepFocus = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    // A row's button (Unpin on a gone pin) acts without taking the focus from outside the tab.
    if (target.closest("button")) {
      if (!box.current?.contains(document.activeElement)) e.preventDefault();
      return;
    }
    const el = target.closest<HTMLElement>("[data-key]");
    if (!el) return;
    // Already in the tab (a keyboard user's click): the row takes it, as Up and Down would.
    if (box.current?.contains(document.activeElement)) return;
    if (el.getAttribute("draggable") !== "true") return void e.preventDefault();
    const was = document.activeElement as HTMLElement | null;
    const stop = el.getAttribute("tabindex");
    el.removeAttribute("tabindex");
    setTimeout(() => {
      if (stop !== null) el.setAttribute("tabindex", stop);
      if (was && was !== document.body && document.activeElement !== was) {
        if (was.closest(".live-editor")) focusEditor();
        else if (document.activeElement === document.body) was.focus({ preventScroll: true });
      }
    }, 0);
  };

  // --- Drags. A pinned row carries Files' meanings too (a link in the editor, a move onto a folder
  // in Files) and its own path, so a drop inside Pinned reorders it; a row dragged from Files and
  // dropped in Pinned pins it there, in one change.
  const dragStart = (e: DragEvent<HTMLElement>, it: Item) => {
    const path = itemPath(it);
    const what = itemWhat(it);
    if (it.kind === "pin") {
      if (it.pin.gone) return e.preventDefault();
      e.dataTransfer.setData(AT_HAND_DRAG, path);
      dragging.current = path;
    }
    // The tab holds still for the whole drag (the browser ends the pointer's events as it starts).
    held.current.pointer = true;
    if (what === "note") {
      e.dataTransfer.setData(NOTE_DRAG, JSON.stringify({ path, title: itemTitle(it) }));
      e.dataTransfer.setData(
        "text/plain",
        `[[${path.replace(/^.*\//, "").replace(/\.md$/i, "")}]]`,
      );
      e.dataTransfer.effectAllowed = "copyMove";
    } else if (what === "folder") {
      e.dataTransfer.setData(FOLDER_DRAG, JSON.stringify({ path, name: itemTitle(it) }));
      e.dataTransfer.effectAllowed = "move";
    } else if (what === "file") {
      e.dataTransfer.setData(FILE_DRAG, JSON.stringify({ path, link: fileEmbed(path) }));
      e.dataTransfer.setData("text/plain", fileEmbed(path));
      e.dataTransfer.effectAllowed = "copy";
    } else if (it.kind !== "pin") e.preventDefault();
  };
  const dragged = (
    e: DragEvent,
  ): { pin?: string; from?: { path: string; kind: TabPin["kind"]; title: string } } => {
    const types = e.dataTransfer.types;
    if (types.includes(AT_HAND_DRAG)) return { pin: "" };
    if (types.includes(NOTE_DRAG) || types.includes(FOLDER_DRAG) || types.includes(FILE_DRAG))
      return { from: { path: "", kind: "note", title: "" } };
    return {};
  };
  /**
   * The line for a drop landing below `below` (null: the top of the run): before which pin it is
   * drawn, null for the end of Pinned. `run` is the dragged pin's run, public for a row from Files.
   */
  const lineFor = (below: string | null, path: string | undefined, privateRun: boolean) => {
    const list = pins.filter((p) => p.path !== path);
    if (below === null) {
      const first = list.find((p) => !!p.private === privateRun);
      return first ? first.path : privateRun ? null : (list[0]?.path ?? null);
    }
    const at = list.findIndex((p) => p.path === below);
    return list[at + 1]?.path ?? null;
  };
  /** Where a drop lands among the pins: before which pin, by the pointer's height. */
  const dropBefore = (e: DragEvent): string | null => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-pin]") ?? [])];
    for (const r of rows) {
      const b = r.getBoundingClientRect();
      if (e.clientY < b.top + b.height / 2) return r.dataset.pin ?? null;
    }
    return null;
  };
  const over = (e: DragEvent) => {
    const d = dragged(e);
    // A pin's drag is marked by an empty string, so ask whether it is there, not whether it is truthy.
    if (d.pin === undefined && !d.from) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = d.pin !== undefined ? "move" : "copy";
    held.current.pointer = true;
    // Drawn where it will land: within the dragged pin's own run, the public run for a row from
    // Files (a private note is told so and goes first among the private pins).
    const path = d.pin !== undefined ? dragging.current : undefined;
    const privateRun = !!pins.find((p) => p.path === path)?.private;
    const before = lineFor(belowFor(dropBefore(e), path, privateRun), path, privateRun);
    setDrop((was) => (was && was.before === before ? was : { before, group: "pinned" }));
  };
  /** The pin a drop lands below, kept within the dragged pin's own run (public, then private). */
  const belowFor = (before: string | null, path?: string, privateRun?: boolean): string | null => {
    const at = before === null ? pins.length : pins.findIndex((p) => p.path === before);
    const me = path ? pins.find((p) => p.path === path) : undefined;
    const mine = privateRun ?? !!me?.private;
    const sameRun = (p: TabPin) => !!p.private === mine;
    for (let i = at - 1; i >= 0; i--) {
      const p = pins[i] as TabPin;
      if (p.path === path) continue;
      if (sameRun(p)) return p.path;
    }
    return null;
  };
  const dropped = (e: DragEvent) => {
    e.preventDefault();
    // Where the pointer is now: the line drawn on the last dragover may be a render behind.
    const before = dropBefore(e);
    setDrop(undefined);
    dragging.current = undefined;
    // The browser may not say when the pointer leaves after a drop: the hold is let go without
    // taking what was missed, so nothing moves under the pointer; the next movement over the tab
    // holds it again, and leaving takes the missed answer.
    held.current.pointer = false;
    const pinPath = e.dataTransfer.getData(AT_HAND_DRAG);
    if (pinPath) {
      const below = belowFor(before, pinPath);
      // Dropped where it already is: nothing to write.
      if (below === pinAbove(pins, pinPath)) return;
      void movePin(pinPath, below).then((problem) => {
        if (problem) setSaid(problem);
      });
      const after = tabNow()?.answer.pinned;
      if (after) announce(pinPath, after);
      return;
    }
    const raw =
      e.dataTransfer.getData(NOTE_DRAG) ||
      e.dataTransfer.getData(FOLDER_DRAG) ||
      e.dataTransfer.getData(FILE_DRAG);
    if (!raw) return;
    let from: { path?: string; title?: string; name?: string };
    try {
      from = JSON.parse(raw);
    } catch {
      return;
    }
    if (!from.path) return;
    const kind: TabPin["kind"] = e.dataTransfer.getData(NOTE_DRAG)
      ? "note"
      : e.dataTransfer.getData(FOLDER_DRAG)
        ? "folder"
        : "file";
    const path = from.path;
    const title = from.title ?? from.name ?? titleOfPath(path);
    // Already pinned: the drop moves it there instead.
    if (pinnedNow(path)) {
      const below = belowFor(before, path);
      if (below === pinAbove(pins, path)) return;
      void movePin(path, below).then((problem) => {
        if (problem) setSaid(problem);
      });
      return;
    }
    // Its privacy is the vault's to say: placed in the public run, and a private note refused
    // there goes first among the private pins.
    const below = belowFor(before, undefined, false);
    void addPin({ path, kind, title }, below, true).then((problem) => {
      if (problem) setSaid(problem);
    });
  };

  // --- Drawing.
  // What you open and pin: the empty line says how those begin, whatever Opened before holds.
  const empty = yours.length === 0;
  const common = (it: Item, label: string) => ({
    "data-key": it.key,
    "aria-level": 2,
    "aria-selected": active === it.key,
    "aria-label": label,
    onFocus: () => setActive(it.key),
  });
  const outsideRow = (it: Item) => {
    if (it.kind === "open-panel" || it.kind === "show-all")
      return (
        <div
          key={it.key}
          role="treeitem"
          tabIndex={tabStop === it.key ? 0 : -1}
          onKeyDown={(e) => key(e, it.key)}
          {...common(it, itemTitle(it))}
          className={`hand-tab-row hand-tab-action${it.kind === "show-all" ? " hand-tab-more" : ""}`}
          onClick={() => open(it)}
        >
          {it.kind === "open-panel" ? <OpenOutside /> : null}
          <span className="hand-tab-name">{itemTitle(it)}</span>
        </div>
      );
    if (it.kind !== "outside") return null;
    const [head, tail] = splitName(it.grant.name);
    const isHere = grantHere === it.grant.id;
    const on = picked.includes(it.grant.id);
    const why = reasonOf(it, now);
    return (
      <div
        key={it.key}
        role="treeitem"
        tabIndex={tabStop === it.key ? 0 : -1}
        onKeyDown={(e) => key(e, it.key)}
        {...common(it, `${it.grant.name}, ${why}`)}
        aria-selected={on || active === it.key}
        aria-current={isHere ? "page" : undefined}
        title={`${it.grant.name}\n${why}`}
        className={`hand-tab-row${isHere ? " cur" : ""}${on ? " picked" : ""}`}
        onClick={(e: MouseEvent) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey)
            return pickOutside(it.grant.id, e.shiftKey && !(e.metaKey || e.ctrlKey));
          setPicked([]);
          open(it);
        }}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          openMenu(
            it,
            { x: e.clientX, y: e.clientY },
            box.current?.contains(document.activeElement) ?? false,
          );
        }}
      >
        <AtHandIcon what={itemWhat(it)} path={itemPath(it)} />
        <span className="hand-tab-outside">
          <span className="hand-tab-outside-name">
            <span className="hand-tab-outside-head">{head}</span>
            {tail ? <span className="hand-tab-outside-tail">{tail}</span> : null}
          </span>
          <span className="hand-tab-outside-where">{outsidePlace(it.grant)}</span>
        </span>
      </div>
    );
  };
  const row = (it: Item) => {
    if (it.group === "outside") return outsideRow(it);
    const path = itemPath(it);
    const title = itemTitle(it);
    const why = reasonOf(it, now);
    const isPin = it.kind === "pin";
    const gone = isPin && it.pin.gone;
    // Why it is there, in a word or two, not when: the rows are ranked by frecency (8 November 2026).
    const because = it.kind === "recent" ? shortReason(it.row.reason) : undefined;
    const isHere = path === here;
    const lineBefore = drop && isPin && drop.before === it.pin.path;
    return (
      <div
        key={it.key}
        data-key={it.key}
        {...(isPin ? { "data-pin": it.pin.path } : {})}
        role="treeitem"
        aria-level={2}
        aria-selected={active === it.key}
        aria-current={isHere ? "page" : undefined}
        aria-label={`${title}${itemPrivate(it) ? ", private" : ""}${why ? `, ${why}` : ""}`}
        title={why}
        tabIndex={tabStop === it.key ? 0 : -1}
        draggable={!gone}
        className={`hand-tab-row${isHere ? " cur" : ""}${gone ? " gone" : ""}${marked === path && isPin ? " marked" : ""}${lineBefore ? " drop-before" : ""}`}
        onFocus={() => setActive(it.key)}
        onClick={(e: MouseEvent) => {
          if (gone) return;
          open(it, e.shiftKey);
        }}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          openMenu(
            it,
            { x: e.clientX, y: e.clientY },
            box.current?.contains(document.activeElement) ?? false,
          );
        }}
        onKeyDown={(e) => key(e, it.key)}
        onDragStart={(e) => dragStart(e, it)}
        onDragEnd={() => {
          setDrop(undefined);
          dragging.current = undefined;
          release("pointer");
        }}
      >
        {/* A note's icon in place of the drawn page, so every name starts at one x. */}
        <RowIcon icon={itemIcon(it)} or={<AtHandIcon what={itemWhat(it)} path={itemPath(it)} />} />
        <span className="hand-tab-name">{title}</span>
        {itemPrivate(it) ? <PrivateMark madeFrom={itemMadeFrom(it)} /> : null}
        {gone ? (
          <button
            type="button"
            className="text-button hand-tab-unpin"
            onClick={(e) => {
              e.stopPropagation();
              togglePin(it);
            }}
          >
            Unpin
          </button>
        ) : because ? (
          <span className="hand-tab-when">{because}</span>
        ) : null}
      </div>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: holds the tab still while the pointer is over it
    <div
      ref={box}
      className="hand-tab"
      onPointerEnter={() => {
        held.current.pointer = true;
      }}
      onPointerOver={() => {
        held.current.pointer = true;
      }}
      onMouseDown={keepFocus}
      onPointerLeave={() => release("pointer")}
      onFocus={() => {
        held.current.focus = true;
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release("focus");
      }}
      onDragOver={empty || pins.length === 0 ? over : undefined}
      onDragEnter={() => {
        held.current.pointer = true;
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDrop(undefined);
        release("pointer");
      }}
      onDrop={empty || pins.length === 0 ? dropped : undefined}
    >
      <div ref={body} className="hand-tab-body" role="tree" aria-label="Desk">
        {shownGroups.map((g) => {
          const open = folds[g.id];
          const rows = items.filter((it) => it.group === g.id);
          return (
            // biome-ignore lint/a11y/useSemanticElements: a tree's group of rows
            <div
              key={g.id}
              className={`hand-tab-group${drop && g.id === "pinned" && drop.before === null ? " drop-end" : ""}`}
              role="group"
              onDragOver={g.id === "pinned" ? over : undefined}
              onDrop={g.id === "pinned" ? dropped : undefined}
            >
              <div
                data-key={`g:${g.id}`}
                role="treeitem"
                aria-level={1}
                aria-expanded={open}
                aria-describedby={
                  g.id === "next" && open && rows.length === 0 ? "hand-tab-next-hint" : undefined
                }
                aria-selected={false}
                tabIndex={tabStop === `g:${g.id}` ? 0 : -1}
                className="hand-tab-head"
                onFocus={() => setActive(`g:${g.id}`)}
                onClick={() => fold(g.id)}
                onKeyDown={(e) => key(e, `g:${g.id}`)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true" className={open ? "open" : undefined}>
                  <path
                    d="M3.5 6 8 10.5 12.5 6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {g.label}
              </div>
              {open ? rows.map(row) : null}
              {open && g.id === "next" && rows.length === 0 ? (
                <p id="hand-tab-next-hint" className="hand-tab-hint">
                  {here && answer?.remembering
                    ? "Notes you often open after this one, and notes today's note links to, show here."
                    : "Notes today's note links to show here."}
                </p>
              ) : null}
            </div>
          );
        })}
        {empty && answer ? (
          <p className="hand-tab-empty">
            What you open shows here, and what you pin stays at the top. Pin a note from its menu:
            Pin to Desk. Your notes are all in{" "}
            <button
              type="button"
              className="hand-tab-to-files"
              onClick={() => showTab("files", true)}
            >
              Files
            </button>
            .
          </p>
        ) : null}
        {answer?.quietLine && !empty ? (
          <p className="hand-tab-quiet">
            Pompom remembers what you open, for 30 days on this computer.{" "}
            <a href="#/settings">Settings</a>
          </p>
        ) : null}
      </div>
      {asking ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape answers the question as Keep does
        <div
          ref={askBox}
          className="hand-tab-ask"
          role="alertdialog"
          aria-label={asking.message}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            e.preventDefault();
            keepAsking();
          }}
        >
          <p>{asking.message}</p>
          <button
            type="button"
            className="text-button"
            onClick={() => void closeGrants(asking.ids, "forget")}
          >
            {asking.answer}
          </button>
          <button type="button" className="text-button" onClick={keepAsking}>
            Keep
          </button>
        </div>
      ) : null}
      <p className="hand-tab-said" role="status" aria-live="polite">
        {said ?? ""}
      </p>
      <p className="hand-tab-spoken" aria-live="polite">
        {spoken ?? ""}
      </p>
      {menu ? (
        <FilesMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          label="Desk"
          focus={menu.focus}
          onClose={() => {
            setMenu(undefined);
            if (menu.focus) focusKey(active);
          }}
        />
      ) : null}
    </div>
  );
}

async function openFile(path: string, name: string) {
  const href = await fileHref(path);
  if (/\.(png|jpe?g|gif|webp|avif|svg|heic)$/i.test(path)) showPictures([{ src: href, name }], 0);
  else window.open(href, "_blank", "noopener");
}
