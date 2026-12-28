import { useSyncExternalStore } from "react";
import { CaptureTray } from "./CaptureTray.tsx";
import { CommandBar } from "./CommandBar.tsx";
import { Gear, SidePanel } from "./icons.tsx";
import { arriveOnGraph, modName, setOpen, TAB_KEYS, useLeft } from "./leftColumn.ts";
import { LiveMascot } from "./mascot/LiveMascot.tsx";
import { NavArrows } from "./NavArrows.tsx";
import { needsShown, needYou, onNeeds } from "./needsStore.ts";
import { ReminderBell } from "./ReminderBell.tsx";
import type { Route } from "./route.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { TrashSheet } from "./TrashSheet.tsx";

const COLUMN_SCREENS = new Set<Route["screen"]>([
  "home",
  "day",
  "note",
  // A file opened from outside the vault has the column too (2 November 2026: the toggle was gone).
  "opened",
  "folder",
  "graph",
  "settings",
]);

export function TopBar({ route, changes }: { route: Route; changes: { version: number } }) {
  const left = useLeft();
  return (
    <header className="topbar">
      {/* Three parts: the field sits in the middle of the window and the icons reach its right edge,
          so the open command bar is centred over the field (a friend, 10 November 2026). */}
      <div className="topbar-start">
        <a className="brand" href="#/" aria-label="Pompom">
          <LiveMascot />
          <span className="brand-name">Pompom</span>
        </a>
        {COLUMN_SCREENS.has(route.screen) ? (
          <button
            type="button"
            className="icon-button left-toggle"
            aria-label={left.settings ? "Settings contents" : "Desk, files and contents"}
            aria-pressed={left.open}
            title={`${left.open ? "Close" : "Show"} ${left.settings ? "the contents of Settings" : left.graph ? "Desk, files, contents and the graph's controls" : "Desk, files and contents"} (${modName()} ${TAB_KEYS.files.label})`}
            // The editor keeps the focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen(!left.open)}
          >
            <SidePanel open={left.open} />
          </button>
        ) : (
          // Its place is kept on every screen, so Today, Graph and the rest never move (14 October 2026).
          <span className="icon-button left-toggle left-toggle-space" aria-hidden="true" />
        )}
        <NavArrows />
        <nav>
          <a
            href="#/"
            aria-current={route.screen === "home" || route.screen === "day" ? "page" : undefined}
          >
            Today
          </a>
          {/* biome-ignore lint/a11y/useValidAnchor: a real link to the Graph; the click also says it came from here */}
          <a
            href="#/graph"
            aria-current={route.screen === "graph" ? "page" : undefined}
            onClick={arriveOnGraph}
          >
            Graph
          </a>
        </nav>
      </div>
      <CommandBar version={changes.version} />
      <div className="topbar-end">
        <CaptureTray />
        <ReminderBell version={changes.version} />
        <TrashSheet version={changes.version} />
        <ThemeToggle version={changes.version} />
        <SettingsGear current={route.screen === "settings"} />
      </div>
    </header>
  );
}

/**
 * The Settings gear, with a small dot while something in Needs you waits on the user
 * (docs/needs-you-plan.md): no number, no pulse; it comes and goes with a fade, and only when the
 * page is at rest (needsStore.ts). Its name says how many; its coming is not announced aloud.
 */
function SettingsGear({ current }: { current: boolean }) {
  const things = useSyncExternalStore(onNeeds, needsShown);
  const waits = things?.filter((t) => t.waits).length ?? 0;
  const name = waits ? `Settings: ${needYou(waits)}` : "Settings";
  return (
    <a
      className={`icon-button settings-link${current ? " is-current" : ""}`}
      href="#/settings"
      aria-label={name}
      title={name}
      aria-current={current ? "page" : undefined}
    >
      <span className="settings-gear">
        <Gear />
        <span className={`needs-dot${waits ? " is-on" : ""}`} aria-hidden="true" />
      </span>
    </a>
  );
}
