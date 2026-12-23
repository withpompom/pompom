// Back and Forward in Pompom's own window (19 October 2026): installed as an app, Pompom has no
// browser toolbar, so these two arrows stand in for its buttons. In a browser tab they are left out,
// as the browser's own sit just above. Each goes through the browser's history, so coming back
// keeps the place, the selection and the undo, as Back always has.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Back, Forward } from "./icons.tsx";
import { ownWindow } from "./ownWindow.ts";
import { parseRoute } from "./route.ts";

interface NavEntry {
  url: string | null;
}
interface Navigation extends EventTarget {
  canGoBack: boolean;
  canGoForward: boolean;
  currentEntry: { index: number } | null;
  entries(): NavEntry[];
}
const nav = (): Navigation | undefined =>
  (globalThis as unknown as { navigation?: Navigation }).navigation;

/** In its own window: installed as an app, the Dock app's window (ownWindow.ts), or a test saying so. */
const OWN_WINDOW = "(display-mode: standalone), (display-mode: window-controls-overlay)";
function useOwnWindow(): boolean {
  const [own, setOwn] = useState(
    () => (globalThis as { pompomOwnWindow?: boolean }).pompomOwnWindow === true || ownWindow(),
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const q = matchMedia(OWN_WINDOW);
    const on = () =>
      setOwn(
        q.matches ||
          ownWindow() ||
          (globalThis as { pompomOwnWindow?: boolean }).pompomOwnWindow === true,
      );
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return own;
}

const subscribe = (l: () => void) => {
  const n = nav();
  n?.addEventListener("currententrychange", l);
  window.addEventListener("hashchange", l);
  return () => {
    n?.removeEventListener("currententrychange", l);
    window.removeEventListener("hashchange", l);
  };
};

/** Where a step goes, as a name: a note's, a day's, a screen's. */
export function placeName(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "#/";
  const r = parseRoute(hash);
  switch (r.screen) {
    case "home":
      return "Today";
    case "day": {
      const [y, m, d] = r.date.split("-").map(Number) as [number, number, number];
      return new Date(y, m - 1, d).toLocaleDateString("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
      });
    }
    case "note":
      return r.path.replace(/^.*\//, "").replace(/\.md$/i, "");
    case "folder":
      return r.path === "" ? "the vault" : r.path.replace(/^.*\//, "");
    case "graph":
      return "the Graph";
    case "search":
      return "the search";
    case "settings":
      return "Settings";
  }
}

/** Where Back and Forward go now, as names; undefined where there is no step that way. */
function steps(): string {
  const n = nav();
  if (!n) return JSON.stringify({ back: "", forward: "" });
  const all = n.entries();
  const i = n.currentEntry?.index ?? -1;
  return JSON.stringify({
    back: n.canGoBack ? (placeName(all[i - 1]?.url) ?? "") : null,
    forward: n.canGoForward ? (placeName(all[i + 1]?.url) ?? "") : null,
  });
}

/** The browser's own keys for the same steps, named as this system names them. */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const KEYS = MAC ? { back: "Cmd [", forward: "Cmd ]" } : { back: "Alt Left", forward: "Alt Right" };

export function NavArrows() {
  const own = useOwnWindow();
  const s = JSON.parse(useSyncExternalStore(subscribe, steps)) as {
    back: string | null;
    forward: string | null;
  };
  if (!own) return null;
  const label = (way: "Back" | "Forward", to: string | null) =>
    to === null ? `${way}: nowhere to go yet` : to ? `${way} to ${to}` : way;
  return (
    <span className="nav-arrows">
      <button
        type="button"
        className="icon-button nav-arrow"
        aria-label={label("Back", s.back)}
        title={`${label("Back", s.back)} (${KEYS.back})`}
        disabled={s.back === null}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => history.back()}
      >
        <Back />
      </button>
      <button
        type="button"
        className="icon-button nav-arrow"
        aria-label={label("Forward", s.forward)}
        title={`${label("Forward", s.forward)} (${KEYS.forward})`}
        disabled={s.forward === null}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => history.forward()}
      >
        <Forward />
      </button>
    </span>
  );
}
