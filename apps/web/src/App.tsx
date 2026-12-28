import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  type Change,
  FEED_EVENT,
  feedDropsNow,
  feedUnbroken,
  heardVaultChange,
  loadSiteIcons,
  onChange,
  onSignedOut,
} from "./api.ts";
import { startAtHand } from "./atHand.ts";
import { DropOutline } from "./DropCapture.tsx";
import type { Current } from "./FilesPanel.tsx";
import { FolderPage } from "./FolderPage.tsx";
import { todayKey } from "./filesModel.ts";
import { loadFolderIcons, touchesFolderIcons } from "./folderIcons.tsx";
import { GraphPage } from "./GraphPage.tsx";
import { HandoverSheet } from "./HandoverSheet.tsx";
import { forgetPreviews } from "./HoverPreview.tsx";
import { ImageViewer } from "./ImageViewer.tsx";
import { LeftColumn, LeftKeys } from "./LeftColumn.tsx";
import { closeOver, setPlace, useLeftFor } from "./leftColumn.ts";
import { signal } from "./mascot/signals.ts";
import { useMinute } from "./minute.ts";
import { NewNotePage } from "./NewNotePage.tsx";
import { NotePage } from "./NotePage.tsx";
import { heardChange } from "./needsStore.ts";
import { OpenedPage } from "./OpenedPage.tsx";
import { parseRoute, useRoute } from "./route.ts";
import { SearchPage } from "./SearchPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { ShowLine } from "./ShowLine.tsx";
import { SignedOut } from "./SignedOut.tsx";
import { TodayPage } from "./TodayPage.tsx";
import { TopBar } from "./TopBar.tsx";
import { typedInto } from "./typed-into.ts";
import { tellWindowTitle } from "./windowLinks.ts";

/** The vault's change feed, as a counter screens can depend on to refetch. */
function useChanges(): {
  version: number;
  history: number;
  opened: number;
  last?: Change & { type: "changed" };
} {
  const [state, setState] = useState<{
    version: number;
    history: number;
    /** Files opened from outside the vault changed: only what shows them is read again. */
    opened: number;
    last?: Change & { type: "changed" };
  }>({ version: 0, history: 0, opened: 0 });
  // With the app's first data, and never held for: a note's opening does not wait for icons.
  useEffect(() => void loadSiteIcons(), []);
  // Needs you and the captures' count are asked for as the page loads, before its feed is open, and
  // what the server said in between reached no one: both are asked for once more when it opens.
  // Before the feed's own effect below, so its opening is never missed.
  useEffect(() => {
    const opened = () => {
      if (!feedUnbroken(feedDropsNow())) return;
      window.removeEventListener(FEED_EVENT, opened);
      window.dispatchEvent(new CustomEvent("pompom-needs"));
      window.dispatchEvent(new CustomEvent("pompom-captures"));
    };
    window.addEventListener(FEED_EVENT, opened);
    return () => window.removeEventListener(FEED_EVENT, opened);
  }, []);
  useEffect(
    () =>
      onChange((c) => {
        // A new checkpoint changes no note: only what shows history is fetched again.
        if (c.type === "history") return setState((s) => ({ ...s, history: s.history + 1 }));
        if (c.type === "site icons") return void loadSiteIcons();
        if (c.type === "opened") {
          // An opened file's render under way is not shared past it either (api.ts).
          heardVaultChange();
          return setState((s) => ({ ...s, opened: s.opened + 1 }));
        }
        // A reminder arriving: the bell shows its card. The Mac's own notification is the one
        // alert; the tab does not add another.
        if (c.type === "reminder") {
          window.dispatchEvent(new CustomEvent("pompom-reminder", { detail: c }));
          return setState((s) => ({ ...s, version: s.version + 1 }));
        }
        // The captures waiting changed: only the tray asks again, no note is read again.
        // Needs you: only its store asks again (needsStore.ts), no note is read again.
        if (c.type === "needs") {
          window.dispatchEvent(new CustomEvent("pompom-needs"));
          return;
        }
        if (c.type === "captures") {
          window.dispatchEvent(new CustomEvent("pompom-captures"));
          return;
        }
        // Changes the feed did not hear (it dropped, or opened after them): the tray asks for the
        // count again too, and the sites' icons are asked for.
        if (c.type === "changed" && c.all) {
          window.dispatchEvent(new CustomEvent("pompom-captures"));
          void loadSiteIcons();
        }
        if (c.type === "reminders answered") {
          window.dispatchEvent(new CustomEvent("pompom-reminders-answered", { detail: c.keys }));
          return setState((s) => ({ ...s, version: s.version + 1 }));
        }
        heardChange(c);
        heardVaultChange();
        forgetPreviews();
        if (c.type === "changed" && touchesFolderIcons(c)) void loadFolderIcons();
        setState((s) => ({ ...s, version: s.version + 1, last: c }));
      }),
    [],
  );
  return state;
}

function useSignedOut(): boolean {
  const [out, setOut] = useState(false);
  useEffect(() => onSignedOut(() => setOut(true)), []);
  return out;
}

export function App() {
  const route = useRoute();
  // At hand's answer kept fresh for this tab, for the note it shows (docs/at-hand-plan.md, 6).
  useEffect(() => {
    startAtHand(() => {
      const r = parseRoute(location.hash);
      return r.screen === "note" ? r.path : undefined;
    });
  }, []);
  const changes = useChanges();
  // Only whether the column sits beside the page: a drag of its edge draws the column alone, and
  // the column sets the shell's width itself, so no screen draws again for each step of it.
  const beside = useLeftFor((l) => l.open && l.wide);
  const minute = useMinute();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the day changes with the minute
  const today = useMemo(() => todayKey(), [minute]);
  const column = ["home", "day", "note", "new", "folder", "graph", "settings", "opened"].includes(
    route.screen,
  );
  const graph = route.screen === "graph";
  const settings = route.screen === "settings";
  // The Graph and Settings keep their own tab and open choice; told before the screen is painted.
  useLayoutEffect(
    () => setPlace(graph ? "graph" : settings ? "settings" : "page"),
    [graph, settings],
  );
  const current: Current =
    route.screen === "graph"
      ? // On the Graph, the note selected on the map is the one marked in Files.
        route.note
        ? { kind: "note", path: route.note }
        : { kind: "none", path: "" }
      : route.screen === "note"
        ? { kind: "note", path: route.path }
        : route.screen === "opened"
          ? // Marked in Files' Opened group: the grant, and the file in it.
            { kind: "opened", path: `${route.grant}/${route.folder ?? route.file}` }
          : route.screen === "folder"
            ? { kind: "folder", path: route.path }
            : route.screen === "day"
              ? { kind: "note", path: `Daily/${route.date}.md` }
              : route.screen === "home"
                ? { kind: "note", path: `Daily/${today}.md` }
                : { kind: "none", path: "" };
  // The Dock app's window is titled by the note it shows, when core judges that note not Private,
  // else "Pompom" (docs/dock-step3-plan.md, 3.3). Only the path is told; the server judges.
  const titled =
    route.screen === "note" || route.screen === "day" || route.screen === "home"
      ? current.path
      : "";
  useEffect(() => {
    tellWindowTitle(titled);
  }, [titled]);
  // A narrow window's column closes when a note opens.
  const here = current.kind === "none" ? "" : `${current.kind}:${current.path}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each change of the open note or folder
  useEffect(() => closeOver(), [here]);
  useEffect(() => {
    signal({
      screen:
        route.screen === "note" ||
        route.screen === "new" ||
        route.screen === "folder" ||
        route.screen === "opened"
          ? "note"
          : route.screen === "graph"
            ? "graph"
            : route.screen === "search"
              ? "search"
              : route.screen === "settings"
                ? "settings"
                : "today",
    });
  }, [route.screen]);
  const notePath = route.screen === "note" ? route.path : undefined;
  const typedBefore = useMemo(
    () => (notePath === undefined ? undefined : typedInto(notePath)),
    [notePath],
  );
  if (useSignedOut()) return <SignedOut />;
  return (
    <>
      <TopBar route={route} changes={changes} />
      <ImageViewer />
      <HandoverSheet />
      <ShowLine />
      <DropOutline />
      <div className={`shell${column && beside ? " has-left" : ""}`}>
        {column ? (
          <>
            <LeftKeys />
            <LeftColumn current={current} changes={changes} />
          </>
        ) : null}
        <main className={graph ? "page page-graph" : "page"}>
          {route.screen === "note" ? (
            <NotePage
              path={route.path}
              {...(route.at ? { at: route.at } : {})}
              {...(route.peek ? { peek: route.peek } : {})}
              {...(route.words ? { words: route.words } : {})}
              {...(route.hl ? { hl: route.hl } : {})}
              {...(route.pic ? { pic: route.pic } : {})}
              {...(route.row ? { row: route.row } : {})}
              {...(typedBefore ? { typedBefore } : {})}
              changes={changes}
            />
          ) : route.screen === "opened" ? (
            <OpenedPage
              grant={route.grant}
              file={route.file}
              {...(route.folder !== undefined ? { folder: route.folder } : {})}
              {...(route.at ? { at: route.at } : {})}
              {...(route.q !== undefined ? { q: route.q } : {})}
              changes={changes}
            />
          ) : route.screen === "new" ? (
            <NewNotePage />
          ) : route.screen === "folder" ? (
            <FolderPage path={route.path} files={route.files === true} changes={changes} />
          ) : route.screen === "search" ? (
            <SearchPage q={route.q} changes={changes} />
          ) : route.screen === "graph" ? (
            // Never remounted for `?note=`: a note picked keeps the map, its filter and its view.
            <GraphPage changes={changes} {...(route.note ? { focus: route.note } : {})} />
          ) : route.screen === "settings" ? (
            <SettingsPage
              version={changes.version}
              {...(route.target ? { target: route.target } : {})}
            />
          ) : route.screen === "day" ? (
            <TodayPage
              day={route.date}
              changes={changes}
              {...(route.at ? { at: route.at } : {})}
              {...(route.hl ? { hl: route.hl } : {})}
              {...(route.pic ? { pic: route.pic } : {})}
              {...(route.row ? { row: route.row } : {})}
              {...(route.peek ? { peek: route.peek } : {})}
              {...(route.words ? { words: route.words } : {})}
            />
          ) : (
            <TodayPage
              changes={changes}
              {...(route.screen === "home" && route.at ? { at: route.at } : {})}
              {...(route.screen === "home" && route.hl ? { hl: route.hl } : {})}
              {...(route.screen === "home" && route.pic ? { pic: route.pic } : {})}
              {...(route.screen === "home" && route.row ? { row: route.row } : {})}
              {...(route.screen === "home" && route.peek ? { peek: route.peek } : {})}
              {...(route.screen === "home" && route.words ? { words: route.words } : {})}
            />
          )}
        </main>
      </div>
    </>
  );
}
