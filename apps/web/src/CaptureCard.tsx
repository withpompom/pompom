// The capture card (docs/capture-step3-plan.md, part C): one capture over the page, where the
// command bar opens and as wide, so the eye does not move. From top to bottom: the capture itself
// (never rendered as Markdown or HTML, rule 9), its name (Pompom's proposal in blue and dashed, ink
// once yours), where it goes with Change, its privacy when not clear, and the answers with their
// keys: Keep (Enter), Add to the open note (N), Keep private (P), Copy its text (C), Let go
// (Delete); More holds Add to today's note (K). The keys are the card's alone while it has the focus.
import { captureKind } from "@pompom/core/capture-kind";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandFailed, call, capturePictureHref } from "./api.ts";
import { CaptureCopy, copyCaptureText } from "./CaptureCopy.tsx";
import {
  askingWords,
  backWords,
  goesPrivate,
  type Listed,
  pictureFrame,
  privacyWords,
  textCopyable,
  waiting,
} from "./captureData.ts";
import { todayKey } from "./filesModel.ts";
import { focusPage } from "./focusEditor.ts";
import { Close } from "./icons.tsx";
import { noteCaptureAdd, versionTaken } from "./live/putInto.ts";
import { FolderRows, folderLabel, folderRows, holdFor, pickable, useFolders } from "./Move.tsx";
import { moveInPlace, noteHref, noteWords, parseRoute } from "./route.ts";

interface Shown extends Listed {
  publicRev: number | null;
  pending: boolean;
  parts: {
    file: string;
    as: string;
    name?: string;
    type?: string;
    read?: string;
    /** A kind Pompom does not read, in words ("a .docx file"). */
    kind?: string;
    size?: number;
  }[];
  /** A PDF's page count, once checked. */
  pages?: number;
  /** Why a PDF, or a kind Pompom does not read, was not read in full, in words. */
  notRead?: string[];
  text: string;
  truncated: boolean;
  /** A clip's page (Clip this page): its addresses, how much was read, its reasons in words. */
  page?: {
    url: string;
    finalUrl: string;
    reasons: string[];
    read: "full" | "part";
    words: number;
    excerpt: string;
    pictures: number;
    picturesNotFetched: number;
  };
}

/** The line left where the card was, for 5 seconds, with what undoes it. */
export interface After {
  id: string;
  words: string;
  open?: string;
  /**
   * What Undo does: unkeep a save, put back a discard, or cancel a save recorded while checking and
   * not yet carried out (capture cancel), which unkeeps it instead once it has been.
   */
  undo: "unkeep" | "put-back" | "cancel";
  /** The Undo's own answer: said, with nothing more to undo. */
  answered?: true;
  /** Kept from Clip this page, its note opened: where the page was, to go back to after Undo. */
  back?: { from: string; note: string };
}

/** An answer the card can give again after it failed. */
type Again = "keep" | "keep-private" | "note" | "today" | "asking" | "let-go";

/** A key that is part of an input method's composing (a Chinese candidate chosen, say): not ours. */
const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** Whether a folder is in Private, as core judges it (case and Unicode form aside). */
const inPrivate = (folder: string) => /^private(\/|$)/.test(folder.normalize("NFC").toLowerCase());

/** The core's line for a kind Pompom does not read, said on the card's privacy line instead. */
const OTHER_NOT_READ = /^Pompom does not read this kind of file$/;

/** A file's size as the card says it (as core's sizeInWords). */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

type FileKind = "pdf" | "audio" | "video" | "archive" | "sheet" | "text" | "file";

/** Which icon a file part takes, from what the check found (never from its name alone). */
function fileKindOf(shown: Shown): FileKind {
  const part = shown.parts.find((p) => p.as === "file");
  if (part?.type === "pdf") return "pdf";
  if (part?.type === "text") return "text";
  const k = part?.kind?.toLowerCase() ?? "";
  if (/audio|sound/.test(k)) return "audio";
  if (/video|film|movie/.test(k)) return "video";
  if (/zip|archive|\.(tar|gz|7z|rar)\b/.test(k)) return "archive";
  if (/\.(xlsx|xls|numbers|ods|csv)\b|spreadsheet/.test(k)) return "sheet";
  return "file";
}

/** The file's line: its kind in words (as the check said it), its pages and its size. */
function fileLine(shown: Shown): string {
  const part = shown.parts.find((p) => p.as === "file");
  if (!part) return "";
  const bits: string[] = [];
  const kind = part.type === "pdf" ? "A PDF" : part.kind;
  if (kind) bits.push(kind.charAt(0).toUpperCase() + kind.slice(1));
  if (shown.pages !== undefined)
    bits.push(shown.pages === 1 ? "1 page" : `${shown.pages.toLocaleString()} pages`);
  if (part.size !== undefined) bits.push(sizeWords(part.size));
  return bits.join(" · ");
}

/** A page with its corner turned, and a small mark for its kind: thin ink, as the other icons. */
function FileKindIcon({ kind }: { kind: FileKind }) {
  return (
    <svg
      className="cap-file-icon"
      viewBox="0 0 28 34"
      width="28"
      height="34"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M17 2H5a2.5 2.5 0 0 0-2.5 2.5v25A2.5 2.5 0 0 0 5 32h18a2.5 2.5 0 0 0 2.5-2.5V10.5Z" />
      <path d="M17 2v8.5h8.5" />
      {kind === "pdf" || kind === "text" || kind === "file" ? (
        <path d="M8 17h12M8 21h12M8 25h8" />
      ) : kind === "audio" ? (
        <path d="M12 26a2 2 0 1 1-2-2 2 2 0 0 1 2 2Zm0 0v-9l7-2v8m0 0a2 2 0 1 1-2-2 2 2 0 0 1 2 2Z" />
      ) : kind === "video" ? (
        <path d="M11 17v9l7.5-4.5Z" />
      ) : kind === "archive" ? (
        <path d="M14 13v2m0 2v2m0 2v2m-2 2h4v3h-4Z" />
      ) : (
        <path d="M8 16h12v10H8Zm0 5h12m-6-5v10" />
      )}
    </svg>
  );
}

/** A link's address, opened only when it is http or https. */
const openable = (url: string) => /^https?:\/\//i.test(url.trim());

const siteOf = (url: string) => {
  try {
    return new URL(url.trim()).host;
  } catch {
    return "";
  }
};

/** A page's first paragraphs, as text: the clip's Markdown escapes taken off, nothing drawn. */
const paragraphs = (excerpt: string) =>
  excerpt
    .split(/\n{2,}/)
    .slice(0, 4)
    .map((p) => p.replace(/\\([\\`*_[\]#+\-.!|>~=$%^&<])/g, "$1"));

/** An address with a query or a fragment: its whole address is kept only when asked. */
const hasQuery = (url: string) => /[?#]/.test(url.trim());

/** The few lines of a text shown on the card. */
const firstLines = (text: string, most = 12) => text.split("\n").slice(0, most).join("\n");

/** What a tray row asks of the card as it opens. */
export type CardStart = "change" | "note" | "save";

const isMac = () => /Mac|iP(hone|ad|od)/.test(navigator.platform);

export function CaptureCard({
  id,
  onClose,
  onAfter,
  openKept,
  onCarry,
  startWith,
}: {
  id: string;
  /**
   * What a tray row asked of the card as it opens (the tray rows' menu, 30 November 2026):
   * Change opens the folder box; Add to the open note and Save to today with today's note open go
   * through the card, which holds the open note while the capture goes in.
   */
  startWith?: CardStart;
  onClose: () => void;
  onAfter: (a: After) => void;
  /** A deferred addition to the open note: this tab carries it out under the editor hold. */
  onCarry?: (note: string) => void;
  /** Opened by Clip this page: a note it is kept as opens, as the clip's own card did. */
  openKept?: boolean;
}) {
  const [shown, setShown] = useState<Shown | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  /**
   * An answer that failed, to give again from the card as it is now (its name, folder and full
   * address choice as they are then; an addition takes its note's hold again).
   */
  const [retry, setRetry] = useState<Again | undefined>();
  const [addressChoice, setFullAddress] = useState<boolean>();
  const fullAddress = addressChoice ?? shown?.asking?.fullAddress ?? false;
  const [elsewhere, setElsewhere] = useState<string | undefined>();
  const [name, setName] = useState<string | undefined>();
  const [nameAtEdit, setNameAtEdit] = useState<string | undefined>();
  /**
   * What the name field showed when it took the focus, while the name was still Pompom's: held
   * there, so a suggested title that comes late never lands under the caret or joins the words
   * being typed (a test read "FirstBeing named", 2 December 2026). Left untouched, the field goes
   * back to Pompom's suggestion on blur, so a later title still shows. Kept apart from `name`, so
   * focus alone never makes the suggestion the user's name (in what is sent, or in ink).
   */
  const [heldName, setHeldName] = useState<string | undefined>();
  const [folder, setFolder] = useState<string | undefined>();
  const [changing, setChanging] = useState(false);
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [full, setFull] = useState(false);
  const [src, setSrc] = useState<string | undefined>();
  const card = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);
  /** Add to the open note is on its way. */
  const adding = useRef(false);

  const route = parseRoute(location.hash);
  const today = todayKey();
  // Today, or a day shown as Today is: its note is the one open, and Add puts the capture there.
  const onToday = route.screen === "home" || (route.screen === "day" && route.date === today);
  const openNote =
    route.screen === "note"
      ? route.path
      : route.screen === "home"
        ? `Daily/${today}.md`
        : route.screen === "day"
          ? `Daily/${route.date}.md`
          : undefined;

  // A Keep waiting for the check (given on this card or another, the queue holds one), and the
  // check has landed: said as a Keep is, once, however many reads saw it.
  const keptOnceChecked = useRef<((s: Shown) => boolean) | null>(null);
  const saidKept = useRef(false);
  const load = useCallback(async () => {
    try {
      const s = await call<Shown>("capture show", { id });
      if (keptOnceChecked.current?.(s)) return;
      setShown((was) => {
        // Decided in another window while this card was open: said, then closed.
        if (was && (was.state === "ready" || was.state === "checking")) {
          if (s.state === "kept" || s.state === "keeping") setElsewhere("Saved in another window");
          else if (s.state === "let-go") setElsewhere("Discarded in another window");
        }
        return s;
      });
    } catch (e) {
      if (e instanceof CommandFailed && e.code === "not_found")
        setElsewhere("Discarded in another window");
      else setProblem("This capture cannot be shown just now.");
    }
  }, [id]);
  useEffect(() => {
    void load();
    window.addEventListener("pompom-captures", load);
    return () => window.removeEventListener("pompom-captures", load);
  }, [load]);
  useEffect(() => {
    if (!elsewhere) return;
    const t = setTimeout(onClose, 2000);
    return () => clearTimeout(t);
  }, [elsewhere, onClose]);

  // A click or tap outside the card closes it, as Escape does, unless an answer is on its way.
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (busy || !card.current || card.current.contains(t)) return;
      if (t?.closest?.(".cap-full, .cap-after, .cap-panel, .cap-button")) return;
      onClose();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [busy, onClose]);

  // The focus: taken when the card opens (which counts as seeing it), given back when it closes.
  useEffect(() => {
    back.current = document.activeElement;
    card.current?.focus({ preventScroll: true });
    void call("capture seen", { ids: [id] }).catch(() => {});
    return () => {
      const to = back.current as HTMLElement | null;
      // Into the editor by its own focus, which writes its selection back; with nothing to go back
      // to (the bar a paste came from has closed), the page's editor or map (rule 15).
      if (to?.isConnected && to.closest(".live-editor")) focusPage();
      else if (to?.isConnected && to !== document.body) to.focus({ preventScroll: true });
      else focusPage();
    };
  }, [id]);

  const picture = shown?.picture ?? null;
  const pictureWidth = picture?.width;
  const filePart = shown?.parts.find((p) => p.as === "file");
  /** The picture route could not serve it: the file's icon, never an empty frame. */
  const [pictureFailed, setPictureFailed] = useState(false);
  // A picture-shaped frame for a part that starts as a picture: known once checked, and while it
  // is checked a screen capture or the server's word from its first bytes (`firstPicture`), never
  // its name: a .png of words keeps its file icon from the first paint (Codex, review round 2).
  const framed = !!shown && !pictureFailed && (pictureFrame(shown) || filePart?.type === "picture");
  // Its picture: once its size is known, and while it is checked as the route serves it then.
  const fetchPicture = !!pictureWidth || (framed && shown?.privacy === "checking");
  useEffect(() => {
    if (!fetchPicture || !shown?.id || !shown.revision) return;
    let live = true;
    setPictureFailed(false);
    void capturePictureHref(shown.id, shown.revision, 960).then(
      (h) => live && setSrc(h),
      () => live && setPictureFailed(true),
    );
    return () => {
      live = false;
      setSrc(undefined);
    };
  }, [shown?.id, shown?.revision, fetchPicture]);

  // "It is public", said for this revision: core keeps it outside Private, and the card says so.
  const saidPublic = shown?.saidPublic === true;
  const isPrivate = shown ? goesPrivate(shown) : false;
  const goes = folder ?? (isPrivate ? "Private/Inbox" : "Inbox");
  // Day-first writing: a capture goes to today's note unless a folder is chosen; a private one to
  // Private/Inbox, leaving nothing in a public day (docs/where-it-belongs-plan.md 2b D, 10a).
  const toToday = folder === undefined && !isPrivate;
  const todayNote = `Daily/${today}.md`;
  const named = name ?? heldName ?? shown?.title ?? "";
  const yours = name !== undefined && name !== shown?.title;
  // Add to: the note open in this tab (on Today, today's note); a private capture only into a
  // private note, which core checks again when writing.
  const addTo =
    openNote && (!isPrivate || inPrivate(openNote.split("/").slice(0, -1).join("/")))
      ? openNote
      : undefined;
  const folders = useFolders(undefined, changing);
  const rows = useMemo(() => {
    const all = folderRows(folders, typed, goes);
    return isPrivate ? all.filter((r) => r.kind === "section" || inPrivate(r.path)) : all;
  }, [folders, typed, goes, isPrivate]);

  const answered = (a: Omit<After, "id">) => {
    onAfter({ id, ...a });
    onClose();
  };

  const run = async (
    input: Record<string, unknown>,
    after: (r: Record<string, unknown>) => void | Promise<void>,
    /** Which answer this is, for Try again: carried with this request, never read back later. */
    as: Again,
    /** From Add to the open note, which has reserved the card's answer already. */
    adds = false,
  ) => {
    // One answer at a time: a Save waiting for the open note's hold has the card (Codex recheck).
    if (busy || (adding.current && !adds) || !shown) return;
    setBusy(true);
    setProblem(undefined);
    setRetry(undefined);
    try {
      const r = await call<Record<string, unknown>>("capture keep", {
        id,
        ...input,
        ...(fullAddress && keepsAddress ? { fullAddress: true } : {}),
      });
      await after(r);
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
      setRetry(as);
    } finally {
      setBusy(false);
    }
  };
  const checking = shown?.privacy === "checking";
  // A link's or a page's address with a query or a fragment: kept without them unless asked.
  const keepsAddress = shown
    ? shown.page
      ? hasQuery(shown.page.url)
      : shown.kind === "link" && hasQuery(shown.text)
    : false;
  /**
   * A Save given: said on the line where the card was. `recorded` is what a Save recorded while
   * checking says, worded for where it goes, never "checking": the card closes at once, as any save
   * does, and its Undo withdraws the answer while it still waits (docs/capture-fixes-plan.md, C).
   */
  const kept = (r: Record<string, unknown>, recorded?: { words: string; open?: string }) => {
    if (r.state === "pending") {
      const day = typeof r.path === "string" ? r.path : undefined;
      return answered({
        words:
          recorded?.words ??
          (day && /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(day)
            ? day === todayNote
              ? "Added to today's note"
              : `Added to ${noteWords(day)}`
            : `Saved in ${goes || "the top of the vault"}`),
        ...((recorded?.open ?? day) ? { open: recorded?.open ?? day } : {}),
        undo: "cancel",
      });
    }
    if (r.state === "turned-private") return void load();
    const path = typeof r.path === "string" ? r.path : undefined;
    // Kept once checked into the day: said as adding to it is.
    if (path && /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(path))
      return answered({
        words: path === todayNote ? "Added to today's note" : `Added to ${noteWords(path)}`,
        open: path,
        undo: "unkeep",
      });
    const where = path ? path.split("/").slice(0, -1).join("/") || "the top of the vault" : goes;
    // From Clip this page the note opens, as it did; the line still offers Undo.
    const from = location.hash;
    // A capture card's open: its line, with Undo, is in memory, so drawn in place
    // (docs/stale-page-plan.md, 2).
    if (openKept && path) {
      moveInPlace(noteHref(path));
      location.hash = noteHref(path);
    }
    answered({
      words: `Saved in ${where}`,
      ...(path && !openKept ? { open: path } : {}),
      ...(path && openKept ? { back: { from, note: location.hash } } : {}),
      undo: "unkeep",
    });
  };
  keptOnceChecked.current = (s: Shown) => {
    if (saidKept.current) return true;
    if (!shown?.pending || s.state !== "kept") return false;
    saidKept.current = true;
    kept({ path: s.notePath });
    return true;
  };
  const keep = (asked = false) => {
    if (!asked && toToday) return saveToday();
    // Still checking and said to go to Private/Inbox (sent as private, or kept privately): sent as
    // private, so it is not recorded for Inbox and asked about again once checked (Codex review).
    // Once checked, a plain Keep, which core keeps in Private/Inbox, as before.
    const privately = asked || (checking && isPrivate && folder === undefined);
    const into = privately && !inPrivate(goes) ? undefined : folder;
    // Where a recorded save goes, as the line says it.
    const where = into ?? (privately ? "Private/Inbox" : goes);
    void run(
      {
        ...(privately ? { private: true } : {}),
        ...(name !== undefined && name.trim() ? { name: name.trim() } : {}),
        ...(into !== undefined ? { folder: into } : {}),
        ...(checking ? { whenChecked: true } : {}),
      },
      (r) => kept(r, { words: `Saved in ${where || "the top of the vault"}` }),
      asked ? "keep-private" : "keep",
    );
  };
  /** The default: to today's note, by way of the open day when it is open here. */
  const saveToday = () => {
    const words = {
      privateToInbox: true,
      ...(name !== undefined && name.trim() ? { name: name.trim() } : {}),
    };
    // While checking, with the day open here: recorded by the server as any Save while checking
    // (its time, name and address choice kept), and carried out by this tab once checked, under the
    // open day's hold, never written by the server under the typing unless the tab has gone. Sent
    // under the hold too: a check that ends before it arrives has it written at once, as a step of
    // the editor's history (Codex recheck).
    if (openNote === todayNote && checking && onCarry)
      return void addToNote(todayNote, { ...words, whenChecked: true, byTab: true });
    const extra = { ...words, ...(checking ? { whenChecked: true } : {}) };
    if (openNote === todayNote) return void addToNote(todayNote, extra);
    void run(
      { today: true, ...extra },
      (r) =>
        r.state === "pending"
          ? kept(r, { words: `${shown?.said ? "Linked from" : "Added to"} today's note` })
          : r.path === todayNote
            ? answered({ words: "Added to today's note", open: todayNote, undo: "unkeep" })
            : kept(r),
      "keep",
    );
  };
  const addToNote = async (note: string, extra?: Record<string, unknown>) => {
    // Once: a second N (or one held down) while the first is on its way takes no second hold.
    if (busy || adding.current) return;
    adding.current = true;
    try {
      await serially(() => addOnce(note, extra));
    } finally {
      adding.current = false;
    }
  };
  const addOnce = async (note: string, extra?: Record<string, unknown>) => {
    // The note open here: its words saved and held still while the capture goes in at its end.
    const release = await (holdFor(note).begin?.() ?? Promise.resolve(() => {}));
    if (release === false) {
      // A Save to today while checking keeps Try again, which takes the hold anew (Codex recheck).
      setRetry(extra?.byTab ? "keep" : undefined);
      setProblem("Not added: this note is not saved yet");
      return;
    }
    let released = false;
    try {
      // Deferred additions return under this note's hold too, after the card has closed.
      const wait: { whenChecked?: boolean; byTab?: boolean } = checking
        ? { whenChecked: true, ...(onCarry ? { byTab: true } : {}) }
        : {};
      // Today's note is made if it is not there yet, as Add to today's note does.
      await run(
        note === todayNote ? { today: true, ...wait, ...extra } : { note, ...wait },
        async (r) => {
          // Pending until checked, or sent to Private/Inbox as private (today's default): said as
          // a Keep is, nothing added to the open day.
          if (
            r.state === "pending" ||
            r.state === "turned-private" ||
            (r.path && r.path !== note)
          ) {
            // This tab carries it out once checked, under the hold of the day it was given for.
            // The day the server gave, which is the day it writes, even past midnight since.
            if (r.state === "pending" && (extra?.byTab || wait.byTab))
              onCarry?.(typeof r.path === "string" ? r.path : note);
            const verb = shown?.said ? "Linked from" : "Added to";
            const into = typeof r.path === "string" ? r.path : note;
            return kept(
              r,
              r.state === "pending"
                ? {
                    words: onToday ? `${verb} today's note` : `${verb} ${noteWords(into)}`,
                    open: into,
                  }
                : undefined,
            );
          }
          const path = typeof r.path === "string" ? r.path : note;
          // The editor takes the Keep's version in as one step of its history, so one Cmd-Z there
          // takes the addition out (live/captureStep.ts). The hold goes as soon as the Keep answers,
          // and the card closes once the editor has that version, so the next key lands in the note
          // as it now is.
          const hash = typeof r.hash === "string" ? r.hash : undefined;
          // A pasted answer's link too: its Cmd-Z undoes the capture's whole change (capture
          // unkeep), its own note with the link.
          if (hash) noteCaptureAdd(path, id, hash);
          const took = hash ? versionTaken(path, hash) : Promise.resolve(false);
          released = true;
          release();
          await took;
          const verb = shown?.said ? "Linked from" : "Added to";
          answered({
            words: onToday ? `${verb} today's note` : `${verb} ${noteWords(path)}`,
            open: path,
            undo: "unkeep",
          });
        },
        extra ? "keep" : "note",
        true,
      );
    } finally {
      if (!released) release();
    }
  };
  const letGo = async () => {
    if (busy || adding.current) return;
    setBusy(true);
    setRetry(undefined);
    try {
      await call("capture let-go", { id });
      answered({ words: "Discarded", undo: "put-back" });
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
      setRetry("let-go");
    } finally {
      setBusy(false);
    }
  };
  const keepToday = () => {
    void run(
      { today: true },
      (r) =>
        answered({
          words: shown?.said ? "Linked from today's note" : "Added to today's note",
          ...(typeof r.path === "string" ? { open: r.path } : {}),
          undo: "unkeep",
        }),
      "today",
    );
  };
  /** The turned-private question's Keep it there. */
  const keepAsked = () => {
    const asked = name ?? shown?.asking?.name;
    void run({ private: true, ...(asked ? { name: asked } : {}) }, kept, "asking");
  };
  /** Try again: the answer that failed, given again from the card as it is now. */
  const again = (a: Again) => {
    if (a === "keep" || a === "keep-private") return keep(a === "keep-private");
    if (a === "note") return addTo ? void addToNote(addTo) : undefined;
    if (a === "today") return keepToday();
    if (a === "asking") return keepAsked();
    return void letGo();
  };
  // The row's ask, once, when the capture is shown and can still be answered.
  const started = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the capture first shows
  useEffect(() => {
    if (started.current || !startWith || !shown) return;
    if (shown.state !== "ready" && shown.state !== "checking") return;
    started.current = true;
    if (startWith === "change") {
      if (shown.asking) return void chooseAnother();
      setTyped("");
      setActive(0);
      setChanging(true);
    } else if (startWith === "note") {
      if (addTo) void addToNote(addTo);
    } else keep();
  }, [shown]);
  const recheck = async () => {
    if (busy || !shown || !waiting(shown) || shown.privacy !== "unread") return;
    setBusy(true);
    setProblem(undefined);
    setRetry(undefined);
    try {
      await call("capture recheck", { id });
      await load();
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
    } finally {
      setBusy(false);
    }
  };
  const chooseAnother = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      // Changing the destination keeps the recorded content choice, even after cancel clears
      // the question. A choice made on this card takes precedence over the recorded one.
      setFullAddress(fullAddress);
      await call("capture cancel", { id });
      if (name === undefined && shown?.asking?.name) setName(shown.asking.name);
      await load();
      setFolder(undefined);
      setTyped("");
      setActive(0);
      setChanging(true);
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!shown) return;
    setRetry(undefined);
    try {
      await copyCaptureText(id);
      setProblem("Copied its text.");
    } catch {
      setProblem("It could not be copied just now.");
    }
  };
  const sayPublic = async () => {
    if (!shown) return;
    try {
      await call("capture public", { id, revision: shown.revision });
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
    }
    void load();
  };

  // The card's keys, while the focus is inside it; each one it uses stops here.
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    // Composing words in the name or the folder box: every key is the input method's.
    if (composing(e)) {
      e.stopPropagation();
      return;
    }
    // A key held down answers once (typing in the name repeats as usual).
    if (e.repeat && !/^(INPUT|TEXTAREA)$/.test(t.tagName)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const inField = /^(INPUT|TEXTAREA)$/.test(t.tagName);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      // Never while an answer is on its way: it finishes and says where the capture went.
      if (busy) return;
      if (changing) return setChanging(false);
      if (inField && t.classList.contains("cap-name")) {
        setName(nameAtEdit);
        card.current?.focus();
        return;
      }
      if (full) return setFull(false);
      return onClose();
    }
    if (e.key === "Tab") {
      // The focus stays inside the card.
      const all = [
        ...(card.current?.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input, a[href], [tabindex='0']",
        ) ?? []),
      ];
      const first = all[0];
      const last = all[all.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (t === first || t === card.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && t === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (inField || e.metaKey || e.ctrlKey || e.altKey || !shown) {
      if (inField) e.stopPropagation();
      return;
    }
    const k = e.key.toLowerCase();
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (shown.asking) {
      if (e.key === "Enter" && (t === card.current || t.classList.contains("cap-keep"))) {
        take();
        return keepAsked();
      }
      return;
    }
    const deciding = shown.state === "ready" || shown.state === "checking";
    if (!deciding) return;
    if (e.key === "Enter") {
      // Enter keeps from the card itself or Keep; on another button it does that button.
      if (t === card.current || t.classList.contains("cap-keep")) {
        take();
        keep();
      }
      return;
    }
    if (k === "n" && addTo && !(toToday && addTo === todayNote)) {
      take();
      return void addToNote(addTo);
    }
    if (k === "p" && !isPrivate) {
      take();
      return keep(true);
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      take();
      return void letGo();
    }
    if (k === "k" && !onToday && !toToday && shown.privacy === "clear") {
      take();
      return keepToday();
    }
    if (k === "c" && textCopyable(shown)) {
      take();
      return void copy();
    }
  };

  const tall = picture ? picture.height / picture.width > 1.6 : false;
  // A page's reasons are its own words (an address that may carry a key among them).
  const priv = shown
    ? saidPublic
      ? "You said it is not private"
      : shown.page && shown.privacy === "private" && shown.page.reasons.length
        ? `Private: ${shown.page.reasons.map((r) => r.charAt(0).toLowerCase() + r.slice(1)).join("; ")}`
        : shown.privacy === "unread" &&
            !shown.picture &&
            fileKindOf(shown) !== "pdf" &&
            shown.parts.some((p) => p.type === "other")
          ? "Pompom does not read this kind of file, so it is kept as private"
          : privacyWords(shown)
    : null;
  const pictureAlone = !!shown && shown.parts.length === 1 && filePart === shown.parts[0];
  const pictureText =
    !checking && picture && pictureAlone && filePart?.type === "picture" && shown?.text.trim()
      ? shown.text.trim()
      : null;
  // When the question or an answer changes, keep the focus inside the card.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the swaps are what is watched
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body) card.current?.focus({ preventScroll: true });
  }, [!!shown?.asking, busy]);
  const keyHint = (k: string) => <kbd className="cap-key">{k}</kbd>;
  const del = isMac() ? "Delete" : "Del";

  return (
    <div className="cap-card-shade">
      <div
        ref={card}
        className="cap-card"
        role="dialog"
        aria-modal="true"
        aria-label={shown ? `Capture: ${shown.title}` : "Capture"}
        tabIndex={-1}
        onKeyDown={onKey}
      >
        <p className="sr-only" aria-live="polite">
          {shown
            ? `Capture ready: ${shown.picture || filePart?.type === "picture" || shown.route === "screen" ? "a picture" : shown.page ? "a page" : shown.kind === "link" ? "a link" : shown.kind === "text" ? "a text" : "a file"}`
            : ""}
        </p>
        <button
          type="button"
          className="icon-button cap-close"
          aria-label="Close"
          title="Close (Esc)"
          disabled={busy}
          onClick={onClose}
        >
          <Close />
        </button>
        {elsewhere ? <p className="cap-said">{elsewhere}</p> : null}
        {!shown ? (
          <p className="cap-said">{problem ?? "Opening the capture…"}</p>
        ) : (
          <>
            <div className="cap-what">
              {framed ? (
                <div className={`cap-picture${pictureText !== null ? " has-text" : ""}`}>
                  <figure className={`cap-figure${tall ? " is-tall" : ""}`}>
                    <span
                      className="cap-figure-box"
                      style={{
                        aspectRatio: picture ? `${picture.width} / ${picture.height}` : "4 / 3",
                      }}
                    >
                      {src ? (
                        <img
                          src={src}
                          alt=""
                          decoding="async"
                          onError={() => setPictureFailed(true)}
                        />
                      ) : null}
                    </span>
                    {tall ? (
                      <button type="button" className="text-button" onClick={() => setFull(true)}>
                        Open full size
                      </button>
                    ) : null}
                  </figure>
                  {pictureText !== null ? (
                    // The words Pompom Read found, as text to select and copy: nothing drawn.
                    <section className="cap-picture-words" aria-label="Text in the picture">
                      <pre className="cap-text cap-picture-text">{firstLines(pictureText, 40)}</pre>
                    </section>
                  ) : null}
                </div>
              ) : shown.kind === "link" ? (
                <div className="cap-link">
                  <p className="cap-address">{shown.text.trim()}</p>
                  <p className="cap-meta">
                    {siteOf(shown.text)}
                    {openable(shown.text) ? (
                      <>
                        {" · "}
                        <a href={shown.text.trim()} target="_blank" rel="noopener noreferrer">
                          Open link
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
              ) : shown.page ? (
                <div className="cap-page">
                  <p className="cap-meta cap-site">
                    {siteOf(shown.page.finalUrl)}
                    {openable(shown.page.finalUrl) ? (
                      <>
                        {" · "}
                        <a href={shown.page.finalUrl} target="_blank" rel="noopener noreferrer">
                          Open page
                        </a>
                      </>
                    ) : null}
                  </p>
                  <div className="cap-excerpt">
                    {paragraphs(shown.page.excerpt).map((para, i) => (
                      // The note's own words, as text: nothing of the page is drawn as HTML.
                      // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs in their fixed order
                      <p key={i}>{para}</p>
                    ))}
                  </div>
                  <p className="cap-meta">
                    {shown.page.words.toLocaleString()} words
                    {shown.page.pictures
                      ? ` · ${shown.page.pictures} picture${shown.page.pictures === 1 ? "" : "s"}`
                      : ""}
                    {shown.page.picturesNotFetched
                      ? ` · ${shown.page.picturesNotFetched} kept as link${shown.page.picturesNotFetched === 1 ? "" : "s"}`
                      : ""}
                    {shown.page.read === "part" ? " · Only part of this page could be read" : ""}
                  </p>
                </div>
              ) : shown.kind === "text" || shown.kind === "clip" ? (
                <pre className="cap-text">{firstLines(shown.text)}</pre>
              ) : (
                <div className="cap-file">
                  <FileKindIcon kind={fileKindOf(shown)} />
                  <div>
                    <p className="cap-address">{filePart?.name ?? shown.title}</p>
                    <p className="cap-meta">{fileLine(shown)}</p>
                  </div>
                </div>
              )}
              {picture && filePart ? <p className="cap-meta">{fileLine(shown)}</p> : null}
              {shown.notRead?.length ? (
                <ul className="cap-not-read">
                  {shown.notRead
                    .filter((w) => !OTHER_NOT_READ.test(w))
                    .map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                </ul>
              ) : null}
            </div>
            <label className="cap-name-row">
              <span className="sr-only">Its name</span>
              <input
                className={`cap-name${yours ? " is-yours" : ""}`}
                value={named}
                spellCheck={false}
                onFocus={() => {
                  setNameAtEdit(name);
                  setHeldName(name === undefined ? named : undefined);
                }}
                onBlur={() => {
                  // Typed and deleted back to what was held: still Pompom's suggestion.
                  if (heldName !== undefined && name === heldName) setName(undefined);
                  setHeldName(undefined);
                }}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (composing(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    card.current?.focus();
                  }
                }}
              />
            </label>
            <p className="cap-meta">
              {captureKind(shown)} · Goes to {toToday ? "Today" : folderLabel(goes)}{" "}
              <button
                type="button"
                className="text-button"
                aria-expanded={changing}
                disabled={busy}
                onClick={() => {
                  if (shown.asking) return void chooseAnother();
                  setTyped("");
                  setActive(0);
                  setChanging((c) => !c);
                }}
              >
                Change
              </button>
              {folder !== undefined && !isPrivate ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => {
                      setFolder(undefined);
                      setChanging(false);
                    }}
                  >
                    Back to Today
                  </button>
                </>
              ) : null}
            </p>
            {changing ? (
              <div className="cap-folders">
                <input
                  className="folder-input"
                  // biome-ignore lint/a11y/noAutofocus: the folder box is what Change opened
                  autoFocus
                  placeholder={isPrivate ? "A folder in Private" : "A folder"}
                  value={typed}
                  aria-label="Folder"
                  onChange={(e) => {
                    setTyped(e.target.value);
                    setActive(0);
                  }}
                  onKeyDown={(e) => {
                    if (composing(e)) return;
                    const can = pickable(rows);
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      setActive((a) =>
                        Math.max(0, Math.min(can.length - 1, a + (e.key === "ArrowDown" ? 1 : -1))),
                      );
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      const r = can[active];
                      if (r && (!isPrivate || inPrivate(r.path))) {
                        setFolder(r.path);
                        setChanging(false);
                        card.current?.focus();
                      }
                    }
                  }}
                />
                <FolderRows
                  rows={rows}
                  active={active}
                  onHover={setActive}
                  onPick={(path) => {
                    setFolder(path);
                    setChanging(false);
                    card.current?.focus();
                  }}
                />
              </div>
            ) : null}
            {priv ? (
              <p className="cap-private">
                {priv}
                {shown.privacy === "private" && !saidPublic && !shown.reasons.includes("chosen") ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => void sayPublic()}
                    >
                      It is not private
                    </button>
                  </>
                ) : null}
              </p>
            ) : null}
            {shown.back ? <p className="cap-said">{backWords(shown.back)}</p> : null}
            {waiting(shown) && shown.privacy === "unread" && !retry ? (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => void recheck()}
              >
                Try again
              </button>
            ) : null}
            {keepsAddress && (shown.state === "ready" || shown.state === "checking") ? (
              <label className="cap-full-address">
                <input
                  type="checkbox"
                  checked={fullAddress}
                  disabled={busy}
                  onChange={(e) => setFullAddress(e.target.checked)}
                />{" "}
                Keep the full address
              </label>
            ) : null}
            {shown.asking ? (
              <div className="cap-question">
                <p>{askingWords(shown)}</p>
                <div className="rem-actions">
                  <button
                    type="button"
                    className="rem-button solid cap-keep"
                    disabled={busy}
                    onClick={keepAsked}
                  >
                    Save privately {keyHint("Enter")}
                  </button>
                  <button
                    type="button"
                    className="rem-button"
                    disabled={busy}
                    onClick={() => void chooseAnother()}
                  >
                    Choose another place
                  </button>
                </div>
              </div>
            ) : shown.state === "ready" || shown.state === "checking" ? (
              <>
                <div className="rem-actions cap-answers">
                  <button
                    type="button"
                    className="rem-button solid cap-keep"
                    disabled={busy}
                    onClick={() => keep()}
                  >
                    {toToday ? "Save to today" : "Save as a note"} {keyHint("Enter")}
                  </button>
                  {addTo && !(toToday && addTo === todayNote) ? (
                    <button
                      type="button"
                      className="rem-button"
                      disabled={busy}
                      onClick={() => void addToNote(addTo)}
                    >
                      {/* A pasted answer is saved as a note of its own and linked from here,
                          never its words added (docs/chatbot-bridge-plan.md, section 5). */}
                      {shown.said
                        ? onToday
                          ? "Link from today's note"
                          : `Link from ${noteWords(addTo)}`
                        : onToday
                          ? "Add to today's note"
                          : `Add to ${noteWords(addTo)}`}{" "}
                      {keyHint("N")}
                    </button>
                  ) : null}
                  {isPrivate ? null : (
                    <button
                      type="button"
                      className="rem-button"
                      disabled={busy}
                      onClick={() => keep(true)}
                    >
                      Save privately in {inPrivate(goes) ? goes : "Private/Inbox"} {keyHint("P")}
                    </button>
                  )}
                  {framed ? (
                    <CaptureCopy
                      c={shown}
                      asPicture
                      disabled={busy}
                      onProblem={(words) => {
                        setRetry(undefined);
                        setProblem(words);
                      }}
                    />
                  ) : null}
                  {/* In sight, never inside More (8 December 2026). */}
                  {textCopyable(shown) ? (
                    <button
                      type="button"
                      className="rem-button"
                      disabled={busy}
                      onClick={() => void copy()}
                    >
                      Copy its text {keyHint("C")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="rem-button"
                    disabled={busy}
                    onClick={() => void letGo()}
                  >
                    Discard {keyHint(del)}
                  </button>
                </div>
                {!onToday && !toToday && shown.privacy === "clear" ? (
                  <div className="cap-more">
                    <button
                      type="button"
                      className="text-button"
                      aria-expanded={more}
                      disabled={busy}
                      onClick={() => setMore((m) => !m)}
                    >
                      More
                    </button>
                    {more ? (
                      <div className="rem-actions">
                        <button
                          type="button"
                          className="rem-button"
                          disabled={busy}
                          onClick={keepToday}
                        >
                          {shown.said ? "Link from today's note" : "Add to today's note"}{" "}
                          {keyHint("K")}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
            {problem ? (
              <div className="cap-problem" role={retry ? "alert" : "status"}>
                <p className="edit-notice">{problem}</p>
                {retry ? (
                  <button
                    type="button"
                    className="rem-button"
                    disabled={busy}
                    onClick={() => again(retry)}
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
      {full && src ? (
        <div
          className="cap-full"
          role="dialog"
          aria-modal="true"
          aria-label="The picture, full size"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setFull(false);
              card.current?.focus();
            }
          }}
          // A click or tap anywhere on it goes back to the card, as Escape does.
          onClick={() => {
            setFull(false);
            card.current?.focus();
          }}
          ref={(el) => el?.focus()}
        >
          <button
            type="button"
            className="icon-button cap-full-close"
            aria-label="Close"
            title="Close (Esc)"
          >
            <Close />
          </button>
          <img src={src.replace(/w=\d+/, "w=1440")} alt="" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * One at a time, whatever holds the open note: a capture going in, one carried out once checked,
 * the line's Undo and the tray's Undo, so no hold begins while another holds the note (Day-first
 * D, Codex; the tray's, review round 3).
 */
let holdChain: Promise<unknown> = Promise.resolve();
export function serially<T>(run: () => Promise<T>): Promise<T> {
  const next = holdChain.then(run, run);
  holdChain = next.catch(() => {});
  return next;
}

/** The open card and the 5-second line after an answer, for one tab. */
export function CaptureCards() {
  const [id, setId] = useState<string | undefined>();
  const [openKept, setOpenKept] = useState(false);
  const [startWith, setStartWith] = useState<CardStart | undefined>();
  const [after, setAfter] = useState<After | undefined>();
  useEffect(() => {
    // A capture's id, or Clip this page's { id, openKept }, whose kept note opens.
    const open = (e: Event) => {
      const d = (e as CustomEvent<string | { id: string; openKept?: boolean; start?: CardStart }>)
        .detail;
      setOpenKept(typeof d !== "string" && d.openKept === true);
      setStartWith(typeof d === "string" ? undefined : d.start);
      setId(typeof d === "string" ? d : d.id);
    };
    window.addEventListener("pompom-capture-open", open);
    return () => window.removeEventListener("pompom-capture-open", open);
  }, []);
  useEffect(() => {
    if (!after) return;
    const t = setTimeout(() => setAfter(undefined), 5000);
    return () => clearTimeout(t);
  }, [after]);
  const close = useCallback(() => setId(undefined), []);
  /**
   * Additions given here while checking, with their note open: carried out
   * by this tab once checked, under the open note's hold, so the capture is one step of the
   * editor's history and nothing is written under the typing. The server holds the answer itself
   * (its time, name and address choice), and carries it out after a short while if this tab has
   * not, so a tab closed or gone loses nothing.
   */
  /** Each Save this tab carries out, with the note it was given for. */
  const carrying = useRef(new Map<string, string>());
  const openId = useRef<string | undefined>(undefined);
  openId.current = id;
  const afterNow = useRef<After | undefined>(undefined);
  afterNow.current = after;
  const carryAll = useCallback(
    () =>
      serially(async () => {
        for (const [cid, day] of [...carrying.current]) {
          // Still being checked: left until the check's own change is heard.
          const s = await call<{ state?: string; privacy?: string; pending?: unknown }>(
            "capture show",
            { id: cid },
          ).catch(() => undefined);
          if (s && (s.state === "checking" || s.privacy === "checking")) continue;
          if (s && !s.pending) {
            carrying.current.delete(cid);
            continue;
          }
          // The day it was given for, which the server writes, even if midnight has passed since.
          const begin = holdFor(day).begin;
          const release = begin ? await begin() : () => {};
          // Typing not saved: left to the server, which takes it in its while.
          if (release === false) {
            carrying.current.delete(cid);
            continue;
          }
          let released = false;
          try {
            const r = await call<Record<string, unknown>>("capture keep", {
              id: cid,
              carryOut: true,
            });
            if (r.state === "pending") continue;
            carrying.current.delete(cid);
            const path = typeof r.path === "string" ? r.path : undefined;
            const hash = typeof r.hash === "string" ? r.hash : undefined;
            if (!path) continue;
            if (path === day && hash && begin) {
              // One step of the editor's history, as Add to the open note is (live/captureStep.ts).
              noteCaptureAdd(path, cid, hash);
              const took = versionTaken(path, hash);
              released = true;
              release();
              await took;
            }
            // Said on its own card's line when that card is open, as a Keep is; with no card open,
            // on the line if it is free; otherwise it goes in quietly, never over another's line.
            if (openId.current !== cid && (openId.current !== undefined || afterNow.current))
              continue;
            setAfter({
              id: cid,
              words:
                path === day
                  ? day === `Daily/${todayKey()}.md`
                    ? "Added to today's note"
                    : `Added to ${noteWords(day)}`
                  : `Saved in ${path.split("/").slice(0, -1).join("/") || "the top of the vault"}`,
              open: path,
              undo: "unkeep",
            });
            setId((open) => (open === cid ? undefined : open));
          } catch {
            // Refused or gone: the server's own carrying out, or the card, says what became of it.
            carrying.current.delete(cid);
          } finally {
            if (!released) release();
          }
        }
      }),
    [],
  );
  const carry = useCallback(
    (cid: string, day: string) => {
      carrying.current.set(cid, day);
      // At once too: its check may have ended before this was heard.
      void carryAll();
    },
    [carryAll],
  );
  useEffect(() => {
    const look = () => void (carrying.current.size ? carryAll() : undefined);
    window.addEventListener("pompom-captures", look);
    return () => window.removeEventListener("pompom-captures", look);
  }, [carryAll]);
  const undo = (a: After) => serially(() => undoNow(a));
  const undoNow = async (a: After): Promise<void> => {
    setAfter(undefined);
    const said = (words: string) => setAfter({ id: a.id, undo: a.undo, words, answered: true });
    if (a.undo === "cancel") {
      // Still waiting for its check: the recorded answer withdrawn, the capture waiting again.
      try {
        await call("capture cancel", { id: a.id });
        carrying.current.delete(a.id);
        return;
      } catch (e) {
        if (!(e instanceof CommandFailed && e.code === "conflict")) {
          said(`Not undone: ${e instanceof Error ? e.message : "that did not work just now"}`);
          return;
        }
      }
      // Carried out meanwhile: undone as any save is, under the hold of the note it went into,
      // found from the capture now, since a Save recorded while checking said no note (one from
      // Graph to today's note, that note opened and typed in since). Not found: not undone, never
      // written under the typing (Codex, review round 4).
      let into: string | undefined;
      try {
        into =
          (await call<{ notePath?: string }>("capture show", { id: a.id })).notePath ?? undefined;
      } catch {
        into = undefined;
      }
      if (!into) {
        said("It could not be undone here. Look in History.");
        return;
      }
      return undoNow({ ...a, undo: "unkeep", open: into });
    }
    // The note open here (today's, after writing in it since): its words saved and held still
    // while the Undo takes the capture out, as the Keep went in (Day-first D, Claude review).
    const held = a.undo === "unkeep" && a.open ? holdFor(a.open).begin : undefined;
    const release = held ? await held() : () => {};
    if (release === false) {
      said("Not undone: this note is not saved yet. Undo it from History.");
      return;
    }
    try {
      const r = await call<{ state?: string }>(
        a.undo === "unkeep" ? "capture unkeep" : "capture put-back",
        { id: a.id },
      );
      if (a.undo === "unkeep" && r.state === "ready" && a.open)
        window.dispatchEvent(
          new CustomEvent("pompom-capture-undone", { detail: { path: a.open, id: a.id } }),
        );
      if (a.undo === "unkeep" && r.state !== "ready")
        said("Not undone in full: it waits for you in History.");
      // Its note, opened by the Keep, is gone: back to where the page was, if still on it.
      else if (a.back && location.hash === a.back.note) {
        moveInPlace(a.back.from);
        location.hash = a.back.from;
      }
    } catch (e) {
      // Kept as it was: the line says why, and where it can be undone instead.
      said(
        e instanceof CommandFailed && e.code === "conflict"
          ? "Not undone: the note changed since. Undo it from History."
          : `Not undone: ${e instanceof Error ? e.message : "that did not work just now"}`,
      );
    } finally {
      release();
    }
  };
  return (
    <>
      {id ? (
        <CaptureCard
          key={id}
          id={id}
          onClose={close}
          onAfter={setAfter}
          openKept={openKept}
          startWith={startWith}
          onCarry={(day) => carry(id, day)}
        />
      ) : null}
      {after ? (
        <div className="cap-after" role="status">
          <span>{after.words}</span>
          {after.open ? (
            <a href={noteHref(after.open)} onClick={() => setAfter(undefined)}>
              Open
            </a>
          ) : null}
          {after.answered ? null : (
            <button type="button" className="text-button" onClick={() => void undo(after)}>
              {after.undo === "put-back" ? "Restore" : "Undo"}
            </button>
          )}
        </div>
      ) : null}
    </>
  );
}
