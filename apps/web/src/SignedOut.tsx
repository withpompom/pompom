// The page a browser sees before Pompom has been opened in it (docs/signin-button-plan.md,
// 3 November 2026). No "sign in" words: there is no account or password, only this browser,
// not yet opened in Pompom. The button asks the server to open Pompom here; the server opens a new tab itself,
// and this one follows by reloading once the new tab has kept its two parts.

import { useEffect, useMemo, useRef, useState } from "react";
import { ownWindow } from "./ownWindow.ts";
import {
  appRunning,
  askToOpenHere,
  askToOpenInApp,
  browserForSignIn,
  browserHints,
  isSafariWebApp,
  type OpenHereAnswer,
  signInCommand,
} from "./signedOut.ts";

/** How long the page waits for the new tab before saying what may have happened. */
const WAIT_MS = 15_000;

type State =
  | { at: "idle" }
  | { at: "opening" }
  | { at: "late" }
  | { at: "refused"; answer: OpenHereAnswer & { opened: false } };

export function SignedOut() {
  const ua = navigator.userAgent;
  const hints = useMemo(browserHints, []);
  const command = signInCommand(ua, hints);
  const webApp = useMemo(() => isSafariWebApp(navigator.userAgent, ownWindow()), []);
  const [state, setState] = useState<State>({ at: "idle" });
  const timer = useRef<number | undefined>(undefined);
  // Pompom's own app, offered only while it runs (dock-steps4-6-plan 6.4); asking starts nothing.
  const [ownApp, setOwnApp] = useState(false);
  const [appSaid, setAppSaid] = useState("");
  useEffect(() => {
    if (webApp) void appRunning().then(setOwnApp);
  }, [webApp]);
  const appAsking = useRef(false);
  /** Counts presses of either button, so a slower earlier answer never covers a later one's words. */
  const pressed = useRef(0);
  const openInApp = async () => {
    // One ask at a time: the route's limits count every press.
    if (appAsking.current) return;
    appAsking.current = true;
    pressed.current++;
    // The Safari button's words give way to the app's (Codex).
    window.clearTimeout(timer.current);
    setState({ at: "idle" });
    setAppSaid("Opening Pompom's own app…");
    const answer = await askToOpenInApp();
    setAppSaid(answer.opened ? "Pompom is open in its own app." : answer.why);
    if (!answer.opened && answer.reason === "noApp") setOwnApp(false);
    appAsking.current = false;
  };

  // Today may have named the tab before the server said this browser is not open yet.
  useEffect(() => {
    document.title = "Open Pompom · Pompom";
  }, []);

  // The new tab keeps its parts in this origin's storage: this tab sees it and opens Pompom too.
  useEffect(() => {
    const first = read();
    const check = () => {
      if (read() !== first) location.reload();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "pompom.header") check();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      window.clearTimeout(timer.current);
    };
  }, []);

  const open = async (browser = browserForSignIn(ua, hints)) => {
    if (state.at === "opening") return;
    setState({ at: "opening" });
    window.clearTimeout(timer.current);
    // Counted from the press, so the words come 15 seconds after it however slow the answer.
    timer.current = window.setTimeout(() => setState({ at: "late" }), WAIT_MS);
    const asked = ++pressed.current;
    const answer = await askToOpenHere(browser);
    // The app's button pressed meanwhile: its words stay (Codex recheck).
    if (asked !== pressed.current) return;
    if (!answer.opened) {
      window.clearTimeout(timer.current);
      setState({ at: "refused", answer });
    }
  };

  // Safari's Dock app keeps its own storage, and Pompom cannot open in it by itself yet: Pompom
  // opens in Safari instead, by the same button and route (12 November 2026, the session, 8).
  if (webApp) {
    const refusedHere = state.at === "refused" ? state.answer : undefined;
    return (
      <main className="page">
        <div className="signed-out">
          <h1>Open Pompom in Safari</h1>
          <p>
            Pompom cannot open in this Dock app yet. Open it in Safari instead. To keep Pompom in
            the Dock, open it in Chrome and add it to the Dock from that tab: Chrome's Dock app
            stays open.
          </p>
          <div className="signed-out-do">
            <button
              type="button"
              className="settings-button primary"
              aria-disabled={state.at === "opening"}
              onClick={() => void open("safari")}
            >
              Open Pompom in Safari
            </button>
            {ownApp && (
              <button type="button" className="settings-button" onClick={() => void openInApp()}>
                Open Pompom's own app
              </button>
            )}
          </div>
          <p className="signed-out-said" role="status" aria-live="polite">
            {state.at === "opening" && "Opening Pompom in Safari…"}
            {state.at === "late" &&
              "Opened in Safari? Use Pompom there. Nothing opened? This may be another person's Pompom on this computer."}
            {refusedHere && refusedHere.why}
            {appSaid && state.at === "idle" && appSaid}
          </p>
          <p className="signed-out-or">
            Or run <code>pompom open --in safari</code> in Terminal.{" "}
            <CopyButton text="pompom open --in safari" />
          </p>
        </div>
      </main>
    );
  }

  const refused = state.at === "refused" ? state.answer : undefined;
  const elsewhere = refused?.reason === "address" ? refused.address : undefined;
  return (
    <main className="page">
      <div className="signed-out">
        <h1>Open Pompom in this browser</h1>
        <p>
          Pompom opens once in each browser and web app. You have not opened it in this one yet, or
          not in the last 30 days.
        </p>
        {elsewhere ? (
          <p className="signed-out-said" role="status">
            Pompom is at <a href={elsewhere}>{elsewhere.replace(/^https?:\/\//, "")}</a>.
          </p>
        ) : (
          <>
            <div className="signed-out-do">
              <button
                type="button"
                className="settings-button primary"
                aria-disabled={state.at === "opening"}
                onClick={() => void open()}
              >
                Open Pompom here
              </button>
            </div>
            <p className="signed-out-said" role="status" aria-live="polite">
              {state.at === "opening" && "Opening Pompom in a new tab…"}
              {state.at === "late" &&
                "Nothing opened? This may be another person's Pompom on this computer, or Pompom opened in another browser, window or profile."}
              {refused && refused.why}
            </p>
          </>
        )}
        <p className="signed-out-why">
          Your notes stay on this computer, and Pompom shows them only where you have opened it.
        </p>
        <p className="signed-out-or">
          Or run <code>{command}</code> in Terminal. <CopyButton text={command} />
        </p>
      </div>
    </main>
  );
}

function read(): string {
  try {
    return localStorage.getItem("pompom.header") ?? "";
  } catch {
    return "";
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard here (an older browser on a plain address): the command stays to select.
    }
  };
  return (
    <button
      type="button"
      className="text-button"
      aria-label={copied ? "Copied" : "Copy the command"}
      onClick={() => void copy()}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
