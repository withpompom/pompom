// The sheet of Copy for another AI (docs/chatbot-bridge-plan.md, 4.1 and 5): over the screen it
// came from, never a screen of its own (rule 11). A line for what you want next, the text exactly as
// it will be pasted with its size, Shorter · Longer, what was left out and why, then Copy and
// Download as a file. Copy asks core to check the text at that moment (`handover check`, bound to
// the receipt core gave with the text) and writes the clipboard from that check's promise, so a
// refused check copies nothing; only then are the four chatbots offered, as plain links opened by
// the click. The text never goes in an address. On close, the focus and the place go back where
// they were (rule 15).
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import {
  CHATBOTS,
  FIRST_SIZE,
  fileNameOf,
  type HandoverOpen,
  type HandoverStart,
  inputOf,
  noteOf,
  saveFirst,
  stepSize,
} from "./handover.ts";
import { Close } from "./icons.tsx";
import { dayName, noteWords } from "./route.ts";

/** What `handover` gives the browser. */
interface Built {
  text: string;
  chars: number;
  size: number;
  private: boolean;
  name: string;
  leftOut: { private?: number; cut: number; alone?: number; turns?: number[] };
  receipt?: string;
}

const n = (x: number) => x.toLocaleString("en-GB");
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** Where the text starts from, in a few words under the sheet's title. */
function fromLine(start: HandoverStart, name: string | undefined): string {
  // A daily note by its day, never its file name (Desk's consistency sweep, 22 November 2026).
  if ("note" in start)
    return dayName(start.note)
      ? `From ${noteWords(start.note)}`
      : `From the note ${name ?? titleOf(start.note)}`;
  if ("selection" in start)
    return `From the passage you selected in ${dayName(start.selection.path) ? noteWords(start.selection.path) : (name ?? titleOf(start.selection.path))}`;
  if ("topic" in start) return `From what your notes say about “${start.topic}”`;
  return "From this conversation";
}

const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** What was left out, in plain words; never the passages themselves. */
export function leftOutLines(b: Pick<Built, "leftOut">): string[] {
  const l = b.leftOut;
  const out: string[] = [];
  if (l.alone)
    out.push(`What you chose alone is ${n(l.alone)} characters, so nothing else was added.`);
  if (l.private) out.push(`Left out: ${plural(l.private, "private passage")}.`);
  if (l.turns?.length)
    out.push(
      `Left out: ${l.turns.length === 1 ? "answer" : "answers"} ${l.turns.join(", ")}, since ${
        l.turns.length === 1 ? "it used" : "they used"
      } private notes.`,
    );
  if (l.cut) out.push(`Cut to fit: ${plural(l.cut, "passage")}.`);
  return out;
}

type Phase =
  | { kind: "building" }
  | { kind: "shown" }
  | { kind: "copying" }
  | { kind: "downloading" }
  | { kind: "copied" }
  | { kind: "downloaded"; file: string };

/** How often, and how far apart, a build refused while Pompom catches up is asked again. */
const CATCH_UP_TRIES = 6;
const CATCH_UP_WAIT_MS = 500;

export function HandoverSheet() {
  const [opened, setOpened] = useState<(HandoverOpen & { n: number }) | undefined>();
  const count = useRef(0);
  useEffect(() => {
    const open = (e: Event) =>
      setOpened({ ...(e as CustomEvent<HandoverOpen>).detail, n: ++count.current });
    window.addEventListener("pompom-handover", open);
    return () => window.removeEventListener("pompom-handover", open);
  }, []);
  if (!opened) return null;
  // Each opening is a new sheet: nothing of the last one carries over.
  return (
    <Sheet
      key={opened.n}
      start={opened.start}
      back={opened.back}
      onClose={() => setOpened(undefined)}
    />
  );
}

function Sheet({
  start,
  back,
  onClose,
}: {
  start: HandoverStart;
  back: HTMLElement | undefined;
  onClose: () => void;
}) {
  const [goal, setGoal] = useState("");
  const [size, setSize] = useState(FIRST_SIZE);
  const [built, setBuilt] = useState<Built | undefined>();
  /** The goal the text shown was made with: Copy waits while the typing has not been built yet. */
  const [builtGoal, setBuiltGoal] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  /** Said after a refused copy, kept while the sheet builds afresh. */
  const [refused, setRefused] = useState<string | undefined>();
  const [phase, setPhase] = useState<Phase>({ kind: "building" });
  /** A word on what to do, such as Enter pressed before the goal's text was ready. */
  const [hint, setHint] = useState<string | undefined>();
  const ticket = useRef(0);
  // A sheet gone (closed, or replaced by a newer opening) drops its pending builds and retries.
  useEffect(
    () => () => {
      ticket.current++;
    },
    [],
  );
  const sheet = useRef<HTMLDivElement>(null);
  const goalBox = useRef<HTMLInputElement>(null);

  // Where the focus and the place were, given back on close (rule 15).
  const before = useRef<{ focus: Element | null; x: number; y: number } | null>(null);
  if (!before.current)
    before.current = {
      focus: document.activeElement,
      x: window.scrollX,
      y: window.scrollY,
    };
  const close = useCallback(() => {
    ticket.current++;
    onClose();
    const b = before.current;
    if (!b) return;
    // After the sheet has gone from the page, so the focus lands where it was.
    requestAnimationFrame(() => {
      const f = b.focus instanceof HTMLElement && b.focus.isConnected ? b.focus : back;
      if (f?.isConnected) f.focus({ preventScroll: true });
      if (window.scrollX !== b.x || window.scrollY !== b.y) window.scrollTo(b.x, b.y);
    });
  }, [onClose, back]);

  /** Build the text in core: the open note's typing saved first, an older answer dropped. */
  const build = useCallback(
    async (g: string, s: number, tries = 0) => {
      const mine = tries === 0 ? ++ticket.current : ticket.current;
      setPhase({ kind: "building" });
      setProblem(undefined);
      try {
        const saved = await saveFirst(noteOf(start));
        if (mine !== ticket.current) return;
        if (!saved) {
          setBuilt(undefined);
          setProblem("Your typing in the note could not be saved, so nothing can be copied yet.");
          setPhase({ kind: "shown" });
          return;
        }
        const b = await call<Built>("handover", { ...inputOf(start), size: s, goal: g });
        if (mine !== ticket.current) return;
        setBuilt(b);
        setBuiltGoal(g);
        setPhase({ kind: "shown" });
      } catch (e) {
        if (mine !== ticket.current) return;
        // Pompom catching up with a change (a note it would send changed a moment ago, and the
        // index has not read it yet): asked again by itself for a few seconds, as the index takes
        // under one, before saying so.
        if (
          !("selection" in start) &&
          e instanceof CommandFailed &&
          e.code === "conflict" &&
          tries < CATCH_UP_TRIES
        ) {
          setTimeout(() => {
            if (mine === ticket.current) void build(g, s, tries + 1);
          }, CATCH_UP_WAIT_MS);
          return;
        }
        setBuilt(undefined);
        setProblem(
          // A passage whose note changed or moved since it was selected: chosen again.
          "selection" in start &&
            e instanceof CommandFailed &&
            (e.code === "conflict" || e.code === "not_found" || e.code === "usage")
            ? "The passage changed or moved since it was selected. Select it again."
            : e instanceof CommandFailed
              ? e.message
              : "It could not be made just now.",
        );
        setPhase({ kind: "shown" });
      }
    },
    [start],
  );

  // Built at once on opening and with each size, and a moment after typing stops for the goal.
  const goalAsked = useRef<string | undefined>(undefined);
  useEffect(() => {
    const typed = goalAsked.current !== undefined && goalAsked.current !== goal;
    goalAsked.current = goal;
    if (!typed) {
      void build(goal, size);
      return;
    }
    const t = setTimeout(() => void build(goal, size), 350);
    return () => clearTimeout(t);
  }, [goal, size, build]);

  useEffect(() => {
    goalBox.current?.focus({ preventScroll: true });
  }, []);

  // Escape closes it even when the focus has fallen out of it (a press on its plain words), and
  // Tab brings the focus back in: the page under it hears neither.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const box = sheet.current;
      if (!box || box.contains(document.activeElement)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        goalBox.current?.focus();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close]);

  /** The check at the moment of copying: core's word that nothing changed since it was shown. */
  const check = (b: Built) =>
    call<{ ok: true }>("handover check", { receipt: b.receipt, text: b.text });

  /** After a refusal: say why, copy nothing, offer nothing, and build afresh. */
  const refuse = (e: unknown) => {
    setRefused(
      e instanceof CommandFailed
        ? e.message
        : "Something changed since this was shown. Look again.",
    );
    void build(goal, size);
  };

  const copy = () => {
    const b = built;
    if (!b?.receipt) return;
    if (!ready) {
      // Enter at once after typing the goal: its text is made now, and said so.
      if (!busy && builtGoal !== goal) {
        setHint("Putting it together with your words. Press Enter again to copy.");
        void build(goal, size);
      }
      return;
    }
    setRefused(undefined);
    setHint(undefined);
    setPhase({ kind: "copying" });
    const checked = check(b);
    // Its refusal is answered below, through the clipboard's own promise.
    checked.catch(() => {});
    // The clipboard item is made on the click, with the check's promise: Safari and Chrome let it
    // finish after the click, and a refused check leaves the clipboard as it was.
    let write: Promise<void>;
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const blob = checked.then(() => new Blob([b.text], { type: "text/plain" }));
      blob.catch(() => {});
      write = navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } else write = checked.then(() => navigator.clipboard.writeText(b.text));
    const mine = ticket.current;
    write.then(
      () => {
        if (mine === ticket.current) setPhase({ kind: "copied" });
      },
      (e: unknown) => {
        if (mine !== ticket.current) return;
        // The check's own refusal is said as core says it; otherwise the browser would not copy.
        void e;
        void checked.then(
          () => {
            setPhase({ kind: "shown" });
            setRefused("This browser did not let Pompom copy. Download it as a file instead.");
          },
          (ce: unknown) => refuse(ce),
        );
      },
    );
  };

  const download = async () => {
    const b = built;
    if (!b?.receipt || !ready) return;
    setRefused(undefined);
    setHint(undefined);
    setPhase({ kind: "downloading" });
    const mine = ticket.current;
    try {
      await check(b);
    } catch (e) {
      if (mine === ticket.current) refuse(e);
      return;
    }
    if (mine !== ticket.current) return;
    const file = fileNameOf(b.name);
    const url = URL.createObjectURL(new Blob([b.text], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file;
    a.rel = "noopener";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    // The browser never says whether it saved the file, so the line says only that it was asked to.
    setPhase({ kind: "downloaded", file });
  };

  // Escape closes it (an input method's Escape is its own), and Tab stays inside it.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      const all = [
        ...(sheet.current?.querySelectorAll<HTMLElement>(
          "button, input, a[href], [tabindex='0']",
        ) ?? []),
      ];
      const first = all[0];
      const last = all[all.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    // Every other key stays here: the page under it hears none of them.
    e.stopPropagation();
  };

  const shorter = stepSize(size, -1);
  const longer = stepSize(size, 1);
  const busy =
    phase.kind === "building" || phase.kind === "copying" || phase.kind === "downloading";
  // The text shown is the one for the goal as typed, and nothing is under way.
  const ready = !busy && !!built?.receipt && builtGoal === goal;
  const left = built ? leftOutLines(built) : [];
  return (
    // A press on the dim ground around the sheet closes it, as Escape and Close do.
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys close it through the sheet's Escape
    <div
      className="handover-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={sheet}
        className="handover-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="handover-title"
        // A press on its plain words keeps the focus in it, so its keys still work.
        tabIndex={-1}
        onKeyDown={onKey}
      >
        <div className="handover-head">
          <div>
            <h2 id="handover-title">Copy for another AI</h2>
            <p className="handover-from">{fromLine(start, built?.name)}</p>
          </div>
          <button
            type="button"
            className="icon-button handover-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={close}
          >
            <Close />
          </button>
        </div>
        <label className="handover-goal">
          <span>What you want next</span>
          <input
            ref={goalBox}
            type="text"
            value={goal}
            maxLength={2000}
            // Not changed while copying: the text copied is the one shown.
            readOnly={phase.kind === "copying"}
            placeholder="Optional, such as: Help me turn this into a talk outline"
            onChange={(e) => {
              setGoal(e.target.value);
              setHint(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                copy();
              }
            }}
          />
        </label>
        <div className="handover-what">
          <span>What will be copied, exactly</span>
          <span className="handover-size" aria-live="polite">
            {built ? `${n(built.chars)} ${built.chars === 1 ? "character" : "characters"}` : ""}
          </span>
        </div>
        {problem ? (
          <div className="handover-problem" role="alert">
            <p>{problem}</p>
            {"selection" in start ? null : (
              <button type="button" className="text-button" onClick={() => void build(goal, size)}>
                Try again
              </button>
            )}
          </div>
        ) : (
          <section className="handover-text-box" aria-label="The text that will be copied">
            <pre
              className={`handover-text${busy && !built ? " empty" : ""}${
                phase.kind === "building" && built ? " again" : ""
              }`}
              // Scrolled by the keys too, so the text can be read without a pointer.
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is reached by Tab
              tabIndex={0}
            >
              {built ? built.text : "Putting it together…"}
            </pre>
          </section>
        )}
        <div className="handover-steps">
          <button
            type="button"
            className="text-button"
            // Off, but able to keep the focus: a button disabled under it would drop it.
            aria-disabled={!shorter || busy}
            onClick={() => shorter && !busy && setSize(shorter)}
          >
            Shorter
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="text-button"
            aria-disabled={!longer || busy}
            onClick={() => longer && !busy && setSize(longer)}
          >
            Longer
          </button>
          <span className="handover-limit">Up to {n(size)} characters</span>
        </div>
        {left.length ? (
          <ul className="handover-left">
            {left.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : null}
        {built?.private ? (
          <p className="handover-private">
            This note is private. What you paste may be kept by that chatbot.
          </p>
        ) : null}
        {hint ? (
          <p className="handover-hint" role="status">
            {hint}
          </p>
        ) : null}
        {refused ? (
          <p className="handover-refused" role="alert">
            {refused}
          </p>
        ) : null}
        {phase.kind === "copied" ? (
          <p className="handover-done" role="status">
            Copied. Open{" "}
            {CHATBOTS.map((c, i) => (
              <span key={c.name}>
                {i ? <span aria-hidden="true"> · </span> : null}
                <a href={c.href} target="_blank" rel="noopener noreferrer">
                  {c.name}
                </a>
              </span>
            ))}
            , then paste.
          </p>
        ) : phase.kind === "downloaded" ? (
          <p className="handover-done" role="status">
            Download requested: {phase.file}
          </p>
        ) : null}
        <div className="handover-actions">
          <button type="button" className="primary" aria-disabled={!ready} onClick={copy}>
            {phase.kind === "copying" ? "Copying…" : "Copy"}
          </button>
          <button type="button" aria-disabled={!ready} onClick={() => void download()}>
            Download as a file
          </button>
        </div>
        <p className="handover-foot">
          What you paste is kept by that chatbot. Pompom cannot take it back.
        </p>
      </div>
    </div>
  );
}
