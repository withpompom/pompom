import { useEffect, useState } from "react";
import {
  NOT_CAPTURED_WORDS,
  REFUSED_WORDS,
  RELOAD_EVENT,
  reloadForUpdate,
  reloadOpening,
  reloadState,
  type ShowRequest,
  type TabNotice,
  writingHere,
} from "./api.ts";
import { DROP_LINE_EVENT } from "./DropCapture.tsx";
import { PANEL_EVENT, PANEL_WAITING, type PanelState } from "./openPanel.ts";
import { PIN_LINE_EVENT, type PinLine, showPin } from "./pinNotice.ts";
import { leaveTo } from "./route.ts";
import { NAMES } from "./systemNames.ts";
import { reloadWords } from "./versionCheck.ts";

/** The name a line gives a place when the server did not say it: the file's own name. */
export function nameOf(landing: string): string | undefined {
  const parts = landing.replace(/^#\/(?:note|opened)\//, "").split("/");
  // An opened grant alone names no file: the grant's id is not a name.
  if (landing.startsWith("#/opened/") && parts.length < 2) return undefined;
  try {
    return decodeURIComponent(parts[parts.length - 1] ?? "") || undefined;
  } catch {
    return undefined;
  }
}

/**
 * A file opened from Finder or the terminal, shown in this tab (docs/markdown-reader-step3-plan.md,
 * "Showing"): the page goes there as if clicked, keeping Back, unless the user is writing. Then one quiet
 * line offers it instead, which goes there only when clicked and never by itself (rule 15).
 */
/** A notice's words: fixed, the page's own, never anything a request carried. */
export function noticeWords(n: TabNotice): string {
  if (n.kind === "why") return `Not opened. ${REFUSED_WORDS[n.reason]}`;
  // Files dropped on the Dock app (docs/dock-steps4-6-plan.md, 4.4).
  if (n.kind === "captured")
    return n.count === 1 ? "Went to Captures" : `${n.count} files went to Captures`;
  if (n.kind === "not captured") return `Not captured. ${NOT_CAPTURED_WORDS[n.reason]}`;
  if (n.kind === "refused")
    // Spotlight, the Dock and other apps are counted alike, so the words blame no program: past
    // the panel limits (core opened/choose.ts PanelLimits), three an hour, and none for 10 minutes
    // for a file whose window was cancelled.
    return `A file was not opened: Pompom shows at most three of these windows an hour, and none for ten minutes for a file whose window was cancelled. Open it from ${NAMES.fileManager} or with ${NAMES.openRow}`;
  const many = n.count.toLocaleString("en-GB");
  return `${n.count === 1 ? "One more file was" : `${many} more files were`} not opened: Pompom opens up to 50 at once. Open the rest in smaller groups.`;
}

/**
 * The line offered while the user writes: the file opened, or, for Today's own address (files dropped on
 * the Dock app went to Captures, docs/dock-steps4-6-plan.md 4.4), where they went.
 */
export function waitingWords(landing: string, name: string | undefined): string {
  if (landing === "#/") return "Went to Captures";
  return name ? `${name} is open` : "What you opened is ready";
}

export function ShowLine() {
  const [waiting, setWaiting] = useState<ShowRequest>();
  const [notices, setNotices] = useState<TabNotice[]>([]);
  /** The open panel asked for from this page: waiting for it, or why it could not be shown. */
  const [panel, setPanel] = useState<PanelState>();
  /** What a drop on the window could not capture, in the page's own words (DropCapture.tsx). */
  const [dropLine, setDropLine] = useState<string>();
  useEffect(() => {
    const said = (e: Event) => setDropLine((e as CustomEvent<string>).detail);
    window.addEventListener(DROP_LINE_EVENT, said);
    return () => window.removeEventListener(DROP_LINE_EVENT, said);
  }, []);
  // Pinned or unpinned from the bar or the note's menu: said for 8 seconds, or until another.
  const [pinLine, setPinLine] = useState<PinLine>();
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const said = (e: Event) => {
      const line = (e as CustomEvent<PinLine | undefined>).detail;
      if (t) clearTimeout(t);
      setPinLine(line);
      if (line) t = setTimeout(() => setPinLine(undefined), 8000);
    };
    window.addEventListener(PIN_LINE_EVENT, said);
    return () => {
      if (t) clearTimeout(t);
      window.removeEventListener(PIN_LINE_EVENT, said);
    };
  }, []);
  useEffect(() => {
    const said = (e: Event) => setPanel((e as CustomEvent<PanelState>).detail);
    window.addEventListener(PANEL_EVENT, said);
    return () => window.removeEventListener(PANEL_EVENT, said);
  }, []);
  useEffect(() => {
    const told = (e: Event) => {
      const n = (e as CustomEvent<TabNotice>).detail;
      // The same kind said once: a second refusal replaces the first.
      setNotices((was) => [...was.filter((x) => x.kind !== n.kind), n]);
    };
    window.addEventListener("pompom-notice", told);
    return () => window.removeEventListener("pompom-notice", told);
  }, []);
  useEffect(() => {
    const asked = (e: Event) => {
      const r = (e as CustomEvent<ShowRequest>).detail;
      if (writingHere()) setWaiting(r);
      else {
        setWaiting(undefined);
        // An agent's show, followed by Pompom itself: drawn in place (docs/stale-page-plan.md, 3).
        void leaveTo(r.landing, { inPlace: true });
      }
    };
    window.addEventListener("pompom-show", asked);
    return () => window.removeEventListener("pompom-show", asked);
  }, []);
  // Pompom was updated under this page: the reload waits for a quiet moment, and says so, with
  // Reload to go now (docs/version-check-plan.md, What changes 2). It stays until the page goes.
  const [reload, setReload] = useState(reloadState);
  // Its own state: "Opening…" comes and goes while the reload's reason stays the same.
  const [opening, setOpening] = useState(reloadOpening);
  useEffect(() => {
    const said = () => {
      setReload(reloadState());
      setOpening(reloadOpening());
    };
    window.addEventListener(RELOAD_EVENT, said);
    return () => window.removeEventListener(RELOAD_EVENT, said);
  }, []);
  // Going anywhere else lets the offer go: it was for that moment.
  useEffect(() => {
    if (!waiting) return;
    const gone = () => setWaiting(undefined);
    window.addEventListener("hashchange", gone);
    return () => window.removeEventListener("hashchange", gone);
  }, [waiting]);
  const said = notices.map((n) => (
    <p key={n.kind} className="show-line is-notice" role="status">
      <span className="show-line-name">{noticeWords(n)}</span>
      <button
        type="button"
        className="show-line-close"
        aria-label="Dismiss"
        onClick={() => setNotices((was) => was.filter((x) => x !== n))}
      >
        ×
      </button>
    </p>
  ));
  if (dropLine)
    said.push(
      <p key="drop" className="show-line is-notice" role="status">
        <span className="show-line-name">{dropLine}</span>
        <button
          type="button"
          className="show-line-close"
          aria-label="Dismiss"
          onClick={() => setDropLine(undefined)}
        >
          ×
        </button>
      </p>,
    );
  if (pinLine)
    said.push(
      <p key="pin" className={`show-line${pinLine.problem ? " is-notice" : ""}`} role="status">
        <span className="show-line-name">{pinLine.words}</span>
        {pinLine.show || pinLine.undo ? <span aria-hidden="true"> · </span> : null}
        {pinLine.show ? (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              const path = pinLine.show as string;
              setPinLine(undefined);
              showPin(path);
            }}
          >
            Show
          </button>
        ) : null}
        {pinLine.undo ? (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              const undo = pinLine.undo;
              setPinLine(undefined);
              undo?.();
            }}
          >
            Undo
          </button>
        ) : null}
        <button
          type="button"
          className="show-line-close"
          aria-label="Dismiss"
          onClick={() => setPinLine(undefined)}
        >
          ×
        </button>
      </p>,
    );
  // A move loading afresh onto the new build (docs/stale-page-plan.md, 4): said at once, in the
  // line's place, so the move is seen taken.
  if (reload && opening)
    said.unshift(
      <p key="reload" className="show-line reload-line" role="status">
        <span className="show-line-name">Opening…</span>
      </p>,
    );
  else if (reload)
    said.unshift(
      <p key="reload" className="show-line reload-line" role="status">
        <span className="show-line-name">{reloadWords(reload)}</span>
        <span aria-hidden="true"> · </span>
        <button type="button" className="text-button" onClick={() => reloadForUpdate(true)}>
          Reload
        </button>
      </p>,
    );
  if (panel)
    said.push(
      <p
        key="panel"
        className={`show-line${panel.kind === "failed" ? " is-notice" : ""}`}
        role="status"
      >
        <span className="show-line-name">
          {panel.kind === "waiting" ? PANEL_WAITING : panel.words}
        </span>
        {panel.kind === "failed" ? (
          <button
            type="button"
            className="show-line-close"
            aria-label="Dismiss"
            onClick={() => setPanel(undefined)}
          >
            ×
          </button>
        ) : null}
      </p>,
    );
  if (!waiting) return said.length ? <div className="show-lines">{said}</div> : null;
  const name = waiting.name ?? nameOf(waiting.landing);
  return (
    <div className="show-lines">
      {said}
      <p className="show-line" role="status">
        <span className="show-line-name">{waitingWords(waiting.landing, name)}</span>
        <span aria-hidden="true"> · </span>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setWaiting(undefined);
            void leaveTo(waiting.landing);
          }}
        >
          Show
        </button>
        <button
          type="button"
          className="show-line-close"
          aria-label="Dismiss"
          onClick={() => setWaiting(undefined)}
        >
          ×
        </button>
      </p>
    </div>
  );
}
