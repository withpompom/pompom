// The Captures tray (docs/capture-step3-plan.md, part B): in the top bar beside the bell, the word
// and the number of captures waiting, in the bar's own quiet type, with no badge, colour, sound or
// motion. Click it, or press C where no field has the focus, for the list: newest first, each row
// with its small picture or its kind's icon, its name, its kind ("Screen capture", "File"), its
// privacy when not clear, where it goes with Change, and Save, Discard and a ⋯ menu for the card's
// other answers (30 November 2026); then Recently discarded, with Restore. Enter on a row opens
// its card.
// Every answer is a `capture` command; the count follows the server's `captures` messages.
import { captureKind } from "@pompom/core/capture-kind";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CAPTURE_SCREEN_EVENT,
  CommandFailed,
  call,
  capturePictureHref,
  captureScreen,
  pieceOn,
  SCREEN_WAIT_SECONDS,
  screenCaptureState,
  typedSince,
} from "./api.ts";
import { CaptureCards, type CardStart, serially } from "./CaptureCard.tsx";
import { CaptureCopy } from "./CaptureCopy.tsx";
import { CountPill } from "./CountPill.tsx";
import {
  askingWords,
  backWords,
  goesPrivate,
  type Listed,
  type Listing,
  pictureFrame,
  privacyWords,
  saving,
  secondCheckSaved,
  waiting,
} from "./captureData.ts";
import { countMark } from "./countSource.ts";
import { FilesMenu, type MenuItem } from "./FilesMenu.tsx";
import { inPrivate } from "./filesGroup.ts";
import { todayKey } from "./filesModel.ts";
import { holdFor } from "./Move.tsx";
import { noteHref, noteWords, parseRoute } from "./route.ts";
import { usePiece } from "./usePiece.ts";

/**
 * Ask for the count and the list; one asking at a time, the last answer kept. Only once the piece
 * is known to be on: off, the server has no such command, and the page asks it nothing.
 */
function useListing(on: boolean) {
  const [listing, setListing] = useState<Listing | undefined>();
  const ticket = useRef(0);
  const load = useCallback(() => {
    const mine = ++ticket.current;
    call<Listing>("capture list", {}).then(
      (r) => mine === ticket.current && setListing(r),
      () => {},
    );
  }, []);
  // Asked when the page loads, after each `captures` message, and after the feed reconnects.
  useEffect(() => {
    if (!on) return;
    load();
    window.addEventListener("pompom-captures", load);
    return () => window.removeEventListener("pompom-captures", load);
  }, [load, on]);
  return { listing, load };
}

function KindIcon({ kind }: { kind: string }) {
  const path =
    kind === "link"
      ? "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
      : kind === "text"
        ? "M5 6h14M5 10h14M5 14h10M5 18h7"
        : "M7 3h7l5 5v13H7zM14 3v5h5";
  return (
    <svg
      className="cap-kind"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

/**
 * A capture's small picture, its box sized from the check before the bytes come (rule 17); while
 * it is checked, in a 4:3 frame the picture fits inside, as the route serves it then. One that
 * cannot be shown takes its kind's icon, never an empty frame.
 */
export function CapturePicture({ c, width }: { c: Listed; width: number }) {
  const [src, setSrc] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const framed = pictureFrame(c);
  useEffect(() => {
    let live = true;
    setFailed(false);
    setSrc(undefined);
    if (framed)
      void capturePictureHref(c.id, c.revision, width).then(
        (h) => live && setSrc(h),
        () => live && setFailed(true),
      );
    return () => {
      live = false;
    };
  }, [c.id, c.revision, framed, width]);
  if (!framed || failed) return <KindIcon kind={c.kind} />;
  return (
    <span
      className="cap-thumb"
      style={{ aspectRatio: c.picture ? `${c.picture.width} / ${c.picture.height}` : "4 / 3" }}
    >
      {src ? <img src={src} alt="" decoding="async" onError={() => setFailed(true)} /> : null}
    </span>
  );
}

export function CaptureTray() {
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  // Empty, the tray says how to capture: from the screen, Clip this page is the way in for now.
  const clipperOn = usePiece("clipper");
  const [problem, setProblem] = useState<string | undefined>();
  const [foldedLetGo, setFoldedLetGo] = useState(true);
  const { listing, load } = useListing(on);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);

  useEffect(() => {
    void pieceOn("capture").then(setOn);
  }, []);
  // Capture the screen (24 November 2026): shown on a Mac where Pompom Capture runs, asked
  // again each time the tray opens, as Capture starts a moment after the server.
  const [screenOn, setScreenOn] = useState(false);
  /**
   * Pompom's own key, as macOS writes it ("⇧⌘7"), which the tray leads with ("a", 2 December
   * 2026); undefined when it is off, and the tray says so with a way to turn it on.
   */
  const [screenKey, setScreenKey] = useState<string>();
  /** The key as Pompom names it ("Cmd-Shift-7"), to take it again by Try again. */
  const [screenKeyName, setScreenKeyName] = useState<string>();
  /** False when Capture said it could not take the key (another app may have it). */
  const [screenHeld, setScreenHeld] = useState<boolean>();
  const askScreen = useCallback(
    () =>
      screenCaptureState().then((s) => {
        setScreenOn(s.available);
        setScreenKey(s.key);
        setScreenKeyName(s.keyName);
        setScreenHeld(s.held);
      }),
    [],
  );
  useEffect(() => {
    if (on && open) void askScreen();
  }, [on, open, askScreen]);
  /** The key turned on again from the tray: Pompom's default key, as `capture key --default`. */
  const [keyProblem, setKeyProblem] = useState<string>();
  const keyOn = useCallback(
    async (name?: string) => {
      setKeyProblem(undefined);
      try {
        // Turn it on takes the default; Try again takes the same key again.
        const got = (await call("capture key", name ? { key: name } : { default: true })) as {
          held?: boolean;
        };
        // Taken in the settings but not by Capture: said, never shown as working (Codex review).
        if (got.held === false)
          setKeyProblem("Pompom couldn’t take that key. Another app may be using it.");
      } catch (e) {
        setKeyProblem(e instanceof CommandFailed ? e.message : "The key could not be turned on.");
      }
      await askScreen();
    },
    [askScreen],
  );

  const rows = (listing?.captures ?? []).filter(waiting);
  const letGo = (listing?.captures ?? []).filter((c) => c.state === "let-go");
  const history = (listing?.captures ?? []).filter((c) => c.state === "partly-kept" && !c.pending);
  // Saves given while checking, not yet carried out: no longer waiting, so not counted, but there
  // to find, with Undo, until they are (capture fixes I1).
  const recorded = (listing?.captures ?? []).filter(saving);
  const listed = [...rows, ...history, ...recorded];
  const count = rows.length + history.length;

  const show = useCallback(
    (next: boolean) => {
      if (next) {
        back.current = document.activeElement;
        load();
      }
      setOpen(next);
      // A row's menu goes with the tray, never coming back when it opens again (Claude review).
      if (!next) setMenu(undefined);
      if (!next) {
        const to = back.current as HTMLElement | null;
        if (to?.isConnected) to.focus({ preventScroll: true });
        else button.current?.focus({ preventScroll: true });
      }
    },
    [load],
  );

  // The crosshair, from the tray's button or the bar's command: the tray closes first so nothing
  // of Pompom's covers the screen, the new capture's card opens after, and a refusal reopens the
  // tray saying why. Escape in the crosshair says nothing.
  const capturing = useRef(false);
  /** A capture refused while writing: said quietly on the button until the tray is opened. */
  const [missed, setMissed] = useState(false);
  useEffect(() => {
    if (open) setMissed(false);
  }, [open]);
  /**
   * Seconds left before the crosshair of "Capture in 5 seconds" ("a", 2 December 2026), counted
   * down by a line under the tray's button; undefined when no timed capture waits.
   */
  const [left, setLeft] = useState<number>();
  const screenNow = useCallback(async () => {
    if (capturing.current) return;
    capturing.current = true;
    show(false);
    setProblem(undefined);
    const asked = Date.now();
    // The page steps back for a few seconds, so the user can switch to what they want to take;
    // whether it is in front is checked now, as they clicked (captureScreen reads it first).
    // Counted from the click by the clock, not by the timer's own calls, which a busy page delays
    // (Codex review): the number is always the whole seconds still to wait.
    // performance.now, so a change of the computer's clock never moves it; the timer stops at the
    // end, so the number never comes back during the crosshair (Codex recheck).
    const due = performance.now() + SCREEN_WAIT_SECONDS * 1000;
    setLeft(SCREEN_WAIT_SECONDS);
    const tick = window.setInterval(() => {
      const n = Math.ceil((due - performance.now()) / 1000);
      setLeft(n >= 1 ? n : undefined);
      if (n < 1) window.clearInterval(tick);
    }, 200);
    try {
      const got = await captureScreen(SCREEN_WAIT_SECONDS);
      window.clearInterval(tick);
      setLeft(undefined);
      // Writing taken up again while the answer came: nothing takes the focus (rule 15). The
      // capture waits in the tray, and a refusal is said there when it is next opened.
      const quiet = typedSince(asked);
      if ("id" in got) {
        if (!quiet)
          window.dispatchEvent(new CustomEvent("pompom-capture-open", { detail: got.id }));
        return;
      }
      if ("cancelled" in got) return;
      setProblem(screenRefusedWords(got.refused, got.message));
      // Writing: a quiet word on the tray's button instead, taking nothing (Codex recheck).
      if (quiet) setMissed(true);
      else show(true);
    } finally {
      window.clearInterval(tick);
      setLeft(undefined);
      capturing.current = false;
    }
  }, [show]);
  useEffect(() => {
    if (!on) return;
    const go = () => void screenNow();
    window.addEventListener(CAPTURE_SCREEN_EVENT, go);
    return () => window.removeEventListener(CAPTURE_SCREEN_EVENT, go);
  }, [on, screenNow]);

  // At hand's captures row opens the tray.
  useEffect(() => {
    if (!on) return;
    const open = () => show(true);
    window.addEventListener("pompom-captures-show", open);
    return () => window.removeEventListener("pompom-captures-show", open);
  }, [on, show]);

  // C opens the tray where no field has the focus; a key a dialog or the note at rest has
  // already handled, or pressed inside a dialog, is not the tray's. Escape closes; a click away too.
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "Escape" && open) {
        if (!panel.current?.contains(t) && t !== button.current) return;
        e.preventDefault();
        show(false);
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const typing = t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
      if (typing || t.closest?.('[role="dialog"][aria-modal="true"], .files-menu')) return;
      if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        show(!open);
      }
    };
    const away = (e: MouseEvent) => {
      // A click on something that takes the focus takes it after this; on nothing, it goes back.
      // A row's menu is drawn on the page itself, outside the panel: a click in it is the tray's.
      if (open && !(e.target as Element).closest(".cap-panel, .cap-button, .files-menu"))
        show(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", away);
    };
  }, [on, open, show]);

  // The focus goes into the list when the tray opens: its first row, else its first button.
  useEffect(() => {
    if (!open) return;
    const first = panel.current?.querySelector<HTMLElement>(".cap-open, button");
    first?.focus({ preventScroll: true });
  }, [open]);

  const shownIds = rows.map((c) => c.id).join(" ");
  // Seen: a row at least half in view of the open tray for a second; sent at most once a second.
  const seenSent = useRef(new Set<string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rows shown are watched again when they change
  useEffect(() => {
    if (!open || !panel.current) return;
    const timers = new Map<string, number>();
    const due = new Set<string>();
    let flush: number | undefined;
    const send = () => {
      flush = undefined;
      const ids = [...due].filter((id) => !seenSent.current.has(id));
      due.clear();
      if (ids.length === 0) return;
      for (const id of ids) seenSent.current.add(id);
      void call("capture seen", { ids }).catch(() => {
        for (const id of ids) seenSent.current.delete(id);
      });
    };
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.capture as string;
          if (e.intersectionRatio >= 0.5 && !timers.has(id))
            timers.set(
              id,
              window.setTimeout(() => {
                timers.delete(id);
                due.add(id);
                flush ??= window.setTimeout(send, 0);
              }, 1000),
            );
          else if (e.intersectionRatio < 0.5) {
            clearTimeout(timers.get(id));
            timers.delete(id);
          }
        }
      },
      { root: panel.current, threshold: [0, 0.5, 1] },
    );
    for (const el of panel.current.querySelectorAll<HTMLElement>("[data-capture]"))
      if (!(el.dataset.seen === "1")) watch.observe(el);
    return () => {
      watch.disconnect();
      for (const t of timers.values()) clearTimeout(t);
      if (flush !== undefined) clearTimeout(flush);
      send();
    };
  }, [open, shownIds]);

  const act = useCallback(
    async (command: string, input: Record<string, unknown>) => {
      setProblem(undefined);
      try {
        await call(command, input);
      } catch (e) {
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
      }
      load();
    },
    [load],
  );
  /** Captures whose Try again is on its way: one recheck each, however often it is clicked. */
  const rechecking = useRef(new Set<string>());
  const [, setRecheckTick] = useState(0);
  /** Asking captures checked again, to say where each is saved (decision 36's line). */
  const askedAgain = useRef(new Set<string>());
  const [savedAgain, setSavedAgain] = useState<string | undefined>();
  useEffect(() => {
    if (!listing) return;
    const said: string[] = [];
    for (const id of askedAgain.current) {
      // Try again still on its way: this list may have been asked for before it, so it says nothing
      // of what comes of it. Another list is asked for once it is done.
      if (rechecking.current.has(id)) continue;
      const words = secondCheckSaved(listing.captures.find((c) => c.id === id));
      if (words === undefined) continue;
      askedAgain.current.delete(id);
      if (words) said.push(words);
    }
    if (said.length > 0) setSavedAgain(said.join(". "));
  }, [listing]);
  useEffect(() => {
    if (!savedAgain) return;
    const t = setTimeout(() => setSavedAgain(undefined), 6000);
    return () => clearTimeout(t);
  }, [savedAgain]);
  const recheck = async (id: string) => {
    if (rechecking.current.has(id)) return;
    if (listing?.captures.find((c) => c.id === id)?.asking) askedAgain.current.add(id);
    rechecking.current.add(id);
    setRecheckTick((n) => n + 1);
    try {
      await act("capture recheck", { id });
    } finally {
      rechecking.current.delete(id);
      setRecheckTick((n) => n + 1);
    }
  };
  /**
   * Undo a recorded save from its row, as the card's line does (CaptureCards' undoNow): the answer
   * withdrawn while it still waits (capture cancel); carried out meanwhile (conflict), undone as
   * any save is (capture unkeep), with the note it went into held while it comes out if that note
   * is open here, so nothing is written under the typing (rule 15). Where it went cannot be told:
   * not undone, and said plainly (Codex, review round 2). The whole of it in the one sequence the
   * card's saves, its carrying out and its Undo share, so it never begins while a Keep still holds
   * the note and its answer is on its way (Codex, review round 3).
   */
  const undoSaving = (c: Listed) => serially(() => undoSavingNow(c));
  const undoSavingNow = async (c: Listed) => {
    setProblem(undefined);
    try {
      await call("capture cancel", { id: c.id });
      load();
      return;
    } catch (e) {
      if (!(e instanceof CommandFailed && e.code === "conflict")) {
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
        load();
        return;
      }
    }
    let note: string | undefined;
    try {
      note = (await call<{ notePath?: string }>("capture show", { id: c.id })).notePath;
    } catch {
      note = undefined;
    }
    if (!note) {
      setProblem("It could not be undone here. Look in History.");
      load();
      return;
    }
    const held = holdFor(note).begin;
    const release = held ? await held() : () => {};
    if (release === false) {
      setProblem("Not undone: this note is not saved yet. Undo it from History.");
      load();
      return;
    }
    try {
      const r = await call<{ state?: string }>("capture unkeep", { id: c.id });
      if (r.state === "ready")
        window.dispatchEvent(
          new CustomEvent("pompom-capture-undone", { detail: { path: note, id: c.id } }),
        );
      else setProblem("Not undone in full: it waits for you in History.");
    } catch (e) {
      setProblem(
        e instanceof CommandFailed && e.code === "conflict"
          ? "Not undone: the note changed since. Undo it from History."
          : `Not undone: ${e instanceof Error ? e.message : "that did not work just now"}`,
      );
    } finally {
      release();
      load();
    }
  };
  const keep = (c: Listed, privately = false) =>
    act("capture keep", {
      id: c.id,
      ...(privately
        ? {
            private: true,
            ...(c.asking?.name ? { name: c.asking.name } : {}),
            ...(c.asking?.fullAddress !== undefined ? { fullAddress: c.asking.fullAddress } : {}),
          }
        : {}),
      ...(c.privacy === "checking" ? { whenChecked: true } : {}),
    });
  const openCard = (c: Listed, start?: CardStart) => {
    // The focus goes back to where it was before the tray first, so the card gives it back there
    // (the note being written, say) when it closes, never to a row that is gone.
    show(false);
    window.dispatchEvent(
      new CustomEvent("pompom-capture-open", { detail: start ? { id: c.id, start } : c.id }),
    );
  };
  // Where a row's Save puts it, as the card says (Day-first D): today's note, or Private/Inbox for
  // a private one, which leaves nothing in a public day (docs/where-it-belongs-plan.md 2b D, 10a).
  const route = parseRoute(location.hash);
  const today = todayKey();
  const todayNote = `Daily/${today}.md`;
  const openNote =
    route.screen === "note"
      ? route.path
      : route.screen === "home"
        ? todayNote
        : route.screen === "day"
          ? `Daily/${route.date}.md`
          : undefined;
  // A row answered from the tray gives the focus to the next row, as Delete does, so the keys go on
  // down the list (Claude review, nit 6); none left, the tray's button.
  const focusAfter = (i: number) => {
    const all = [...(panel.current?.querySelectorAll<HTMLElement>(".cap-open") ?? [])];
    (all[i + 1] ?? all[i - 1] ?? button.current)?.focus({ preventScroll: true });
  };
  const save = (c: Listed, i: number) => {
    // Today's note open here: through the card, which holds the note while the capture goes in,
    // so the editor takes it as one step of its history.
    if (!goesPrivate(c) && openNote === todayNote) return openCard(c, "save");
    focusAfter(i);
    // Said as Private/Inbox while still checking: sent as private, or it would be recorded for
    // Inbox and asked about again once checked (Codex review). Once checked, a plain Keep.
    if (goesPrivate(c)) return keep(c, c.privacy === "checking");
    void act("capture keep", {
      id: c.id,
      today: true,
      privateToInbox: true,
      ...(c.privacy === "checking" ? { whenChecked: true } : {}),
    });
  };
  const [menu, setMenu] = useState<{
    c: Listed;
    x: number;
    y: number;
    keys: boolean;
    from: HTMLElement;
  }>();
  const closeMenu = () => {
    // Opened from the keys, the focus goes back to its ⋯ when the menu closes.
    if (menu?.keys && menu.from.isConnected) menu.from.focus({ preventScroll: true });
    setMenu(undefined);
  };
  /**
   * A row's ⋯, like the Files rows' (30 November 2026): what the card's other answers do,
   * without opening it. Add to today's note is not here: it is already where Save puts a row.
   */
  const menuItems = (c: Listed): MenuItem[] => {
    const items: MenuItem[] = [];
    // The note open in this tab, as the card's Add; a private capture only into a private note.
    const addTo =
      openNote && (!goesPrivate(c) || inPrivate(openNote)) && openNote !== todayNote
        ? openNote
        : undefined;
    if (addTo) {
      const verb = c.said ? "Link from" : "Add to";
      items.push({
        label: `${verb} ${noteWords(addTo)}`,
        run: () => openCard(c, "note"),
      });
    }
    if (!goesPrivate(c))
      items.push({
        label: "Save privately",
        key: "P",
        run: () => {
          focusAfter(listed.findIndex((r) => r.id === c.id));
          void keep(c, true);
        },
      });
    items.push({ label: "Open its card", key: "Enter", run: () => openCard(c) });
    return items;
  };

  // Up and Down between rows; P keeps the row private; Delete or Backspace lets it go.
  const rowKeys = (e: React.KeyboardEvent, c: Listed, i: number) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const all = [...(panel.current?.querySelectorAll<HTMLElement>(".cap-open") ?? [])];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
    } else if ((e.key === "p" || e.key === "P") && !goesPrivate(c) && !c.pending) {
      e.preventDefault();
      focusAfter(i);
      void keep(c, true);
    } else if ((e.key === "Delete" || e.key === "Backspace") && !c.pending) {
      // A recorded save is not let go by a key: its row offers Undo, never Discard (Opus nit 4).
      e.preventDefault();
      void act("capture let-go", { id: c.id });
      focusAfter(i);
    }
  };

  if (!on) return null;
  // Undefined until the first listing comes, so a loaded count does not fade in as an arrival.
  const n = listing ? count : undefined;
  return (
    <>
      <CaptureCards />
      <button
        ref={button}
        type="button"
        className="cap-button"
        {...countMark("captures")}
        aria-expanded={open}
        aria-label={`${n ? `Captures, ${n} waiting` : "Captures"}${missed ? ", the screen was not captured" : ""}`}
        title="Captures (C)"
        onClick={() => show(!open)}
      >
        <svg
          className="cap-icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 13l2.5-7h11L20 13v5H4zM4 13h4.5l1.5 2.5h4l1.5-2.5H20" />
        </svg>
        <span className="cap-word">Captures</span>
        <CountPill n={n} className="cap-count" />
        {missed ? <span className="cap-missed"> · not captured</span> : null}
      </button>
      {left !== undefined ? (
        <>
          {/* Seen counting down; said once, as the wait starts, never again each second. */}
          <p className="cap-wait" aria-hidden="true">
            <span className="cap-left">{left}</span> Switch to what you want to capture. At the
            crosshair, Esc cancels.
          </p>
          <p className="sr-only cap-wait-said" role="status">
            Capture in {SCREEN_WAIT_SECONDS} seconds. Switch to what you want to capture. At the
            crosshair, Esc cancels.
          </p>
        </>
      ) : null}
      {open ? (
        <div ref={panel} className="cap-panel" role="dialog" aria-label="Captures">
          <header className="bell-head">
            <h2>Captures</h2>
            <span>{n ? `${n} waiting` : "Nothing waiting"}</span>
          </header>
          {screenOn ? (
            <div className="cap-screen">
              {/* The key: held, not held, or off. When Capture did not say in time (held unknown),
                  nothing is claimed about it (Codex recheck). */}
              {screenKey && screenHeld === false ? (
                <p className="cap-key-line cap-key-off">
                  Pompom couldn’t take <kbd className="keycap">{screenKey}</kbd> just now.{" "}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void keyOn(screenKeyName)}
                  >
                    Try again
                  </button>
                </p>
              ) : screenKey && screenHeld ? (
                <p className="cap-key-line">
                  Press <kbd className="keycap">{screenKey}</kbd> in any app to capture what’s in
                  front.
                </p>
              ) : screenKey ? null : (
                <p className="cap-key-line cap-key-off">
                  Pompom’s key for capturing the screen is off.{" "}
                  <button type="button" className="text-button" onClick={() => void keyOn()}>
                    Turn it on
                  </button>
                </p>
              )}
              {keyProblem ? <p className="cap-key-problem">{keyProblem}</p> : null}
              <button
                type="button"
                className="text-button cap-timed"
                title="Then drag across what to keep, or click a window. Esc cancels."
                onClick={() => void screenNow()}
              >
                Capture in {SCREEN_WAIT_SECONDS} seconds
              </button>
            </div>
          ) : null}
          {listing?.full ? (
            <div className="cap-note">
              <p>
                Captures are full ({Math.round(listing.limit / 1024 ** 3)} GB). New ones cannot be
                taken until some are saved, or Recently discarded is emptied.
              </p>
              <button
                type="button"
                className="rem-button"
                onClick={() => void act("capture let-go", { empty: true })}
              >
                Empty Recently discarded
              </button>
            </div>
          ) : null}
          {listing && listing.goTomorrow > 0 ? (
            <p className="cap-note">
              {listing.goTomorrow === 1
                ? "1 capture is removed tomorrow unless you save it"
                : `${listing.goTomorrow} captures are removed tomorrow unless you save them`}
            </p>
          ) : null}
          {listed.length === 0 ? (
            <div className="bell-empty cap-empty">
              {clipperOn ? (
                <>
                  <p>
                    To capture a web page, paste its address into the search box and choose Clip
                    this page. What you capture waits here until you save it.
                  </p>
                  <button
                    type="button"
                    className="rem-button"
                    onClick={() => {
                      setOpen(false);
                      window.dispatchEvent(new Event("pompom-clip"));
                    }}
                  >
                    Clip a web page
                  </button>
                </>
              ) : (
                <p>What you capture waits here until you save it.</p>
              )}
            </div>
          ) : (
            <ul className="cap-list" aria-label="Waiting">
              {listed.map((c, i) => {
                const priv = privacyWords(c);
                return (
                  <li
                    key={c.id}
                    className="cap-row"
                    data-capture={c.id}
                    data-seen={c.firstSeen ? "1" : "0"}
                  >
                    <button
                      type="button"
                      className="cap-open"
                      title="Open its card (Enter)"
                      onClick={() => openCard(c)}
                      onKeyDown={(e) => rowKeys(e, c, i)}
                    >
                      <CapturePicture c={c} width={480} />
                      <span className="cap-body">
                        <span className="cap-title">{c.title}</span>
                        <span className="cap-meta">
                          {captureKind(c)}
                          {priv ? ` · ${priv}` : ""}
                          {c.state === "partly-kept" ? " · Saving stopped part way" : ""}
                          {c.pending ? " · Saving…" : ""}
                        </span>
                      </span>
                    </button>
                    {c.back ? <p className="cap-meta cap-goes">{backWords(c.back)}</p> : null}
                    {c.asking ? <p className="cap-meta cap-goes">{askingWords(c)}</p> : null}
                    {c.state === "partly-kept" ||
                    c.pending ||
                    (c.asking && c.privacy !== "unread") ? null : (
                      <p className="cap-meta cap-goes">
                        {!c.asking ? (
                          <>
                            Goes to {goesPrivate(c) ? "Private/Inbox" : "Today"} ·{" "}
                            <button
                              type="button"
                              className="text-button"
                              aria-label={`Change where ${c.title} goes`}
                              onClick={() => openCard(c, "change")}
                            >
                              Change
                            </button>
                          </>
                        ) : null}
                        {/* Beside Change, as a quiet link: the row's buttons stay on one line. */}
                        {c.privacy === "unread" && waiting(c) ? (
                          <>
                            {!c.asking ? " · " : null}
                            <button
                              type="button"
                              className="text-button"
                              // One word for it on the row and the card (the plan's C), naming
                              // which capture, as Change does.
                              aria-label={`Try again to read ${c.title}`}
                              disabled={rechecking.current.has(c.id)}
                              onClick={(e) => {
                                // Move before the button disappears. A later response must not
                                // take focus back if the user has moved elsewhere meanwhile.
                                e.currentTarget
                                  .closest(".cap-row")
                                  ?.querySelector<HTMLElement>(".cap-open")
                                  ?.focus({ preventScroll: true });
                                void recheck(c.id);
                              }}
                            >
                              Try again
                            </button>
                          </>
                        ) : null}
                      </p>
                    )}
                    {c.pending ? (
                      // A recorded save: Copy stays the user's own act; Undo withdraws the
                      // answer while it still waits (capture cancel), as the card's line does.
                      <span className="rem-actions">
                        <CaptureCopy c={c} onProblem={setProblem} />
                        <button
                          type="button"
                          className="rem-button"
                          aria-label={`Undo saving ${c.title}`}
                          onClick={(e) => {
                            // Move before the button disappears, as Try again does (Opus nit 6).
                            e.currentTarget
                              .closest(".cap-row")
                              ?.querySelector<HTMLElement>(".cap-open")
                              ?.focus({ preventScroll: true });
                            void undoSaving(c);
                          }}
                        >
                          Undo
                        </button>
                      </span>
                    ) : c.state === "partly-kept" ? (
                      <span className="rem-actions">
                        {c.notePath ? (
                          <a
                            className="rem-button"
                            href={noteHref(c.notePath)}
                            onClick={() => setOpen(false)}
                          >
                            Open its note
                          </a>
                        ) : null}
                      </span>
                    ) : (
                      <span className="rem-actions">
                        <button
                          type="button"
                          className="rem-button solid"
                          onClick={() => {
                            if (!c.asking) return save(c, i);
                            focusAfter(i);
                            void keep(c, true);
                          }}
                        >
                          {c.asking
                            ? "Save privately"
                            : goesPrivate(c)
                              ? "Save as a note"
                              : "Save to today"}
                        </button>
                        <CaptureCopy c={c} onProblem={setProblem} />
                        <button
                          type="button"
                          className="rem-button"
                          title="Discard (Delete)"
                          onClick={() => void act("capture let-go", { id: c.id })}
                        >
                          Discard
                        </button>
                        {c.asking ? (
                          <button
                            type="button"
                            className="rem-button"
                            onClick={() => openCard(c, "change")}
                          >
                            Choose another place
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="rem-button cap-more-button"
                          aria-label={`More for ${c.title}`}
                          aria-haspopup="menu"
                          aria-expanded={menu?.c.id === c.id}
                          title="More"
                          onClick={(e) => {
                            const b = e.currentTarget.getBoundingClientRect();
                            // Opened from the keys (Enter or Space), the focus goes into the menu.
                            setMenu({
                              c,
                              x: b.left,
                              y: b.bottom + 2,
                              keys: e.detail === 0,
                              from: e.currentTarget,
                            });
                          }}
                        >
                          ⋯
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {letGo.length ? (
            <section className="cap-letgo">
              <button
                type="button"
                className="text-button"
                {...countMark("discarded-captures")}
                aria-expanded={!foldedLetGo}
                onClick={() => setFoldedLetGo((f) => !f)}
              >
                Recently discarded ({letGo.length})
              </button>
              {foldedLetGo ? null : (
                <ul className="cap-list">
                  {letGo.map((c) => (
                    <li key={c.id} className="cap-row is-gone">
                      <span className="cap-body">
                        <span className="cap-title">{c.title}</span>
                        <span className="cap-meta">{captureKind(c)}</span>
                      </span>
                      <span className="rem-actions">
                        <button
                          type="button"
                          className="rem-button"
                          onClick={() => void act("capture put-back", { id: c.id })}
                        >
                          Restore
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
          {savedAgain ? (
            <p className="cap-note" role="status">
              {savedAgain}
            </p>
          ) : null}
          {/* Said to a screen reader too, as the card's problems are (Copy's refusal among them). */}
          {problem ? (
            <p className="edit-notice" role="alert">
              {problem}
            </p>
          ) : null}
          {menu && rows.some((r) => r.id === menu.c.id) ? (
            <FilesMenu
              x={menu.x}
              y={menu.y}
              items={menuItems(menu.c)}
              label={`More for ${menu.c.title}`}
              focus={menu.keys}
              onClose={closeMenu}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Why the crosshair made no picture, in plain words. */
export function screenRefusedWords(why: string, message?: string): string {
  if (why === "no-permission")
    return "Pompom needs Screen Recording. Allow Pompom in System Settings, Privacy & Security, Screen Recording, then try again.";
  if (why === "busy") return "A capture is already open. Finish it or press Esc first.";
  if (why === "refused") return "Click Pompom's page first, then try again.";
  // The server's own plain words when it gave some (restarting, not on here); else a plain line.
  return message ?? "The screen could not be captured just now. Try again.";
}
