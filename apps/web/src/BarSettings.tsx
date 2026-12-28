// Settings in the command bar (docs/settings-plan.md, section 4): the bar offers settings under a
// Settings heading after notes, matching the catalogue's own text only (never values, never your
// dictionary: the bar shows on every screen and has not loaded them). Return on a setting opens
// Settings at its row; the few the catalogue marks may be flipped from the bar, with Undo.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  GROUPS,
  present,
  type SettingEntry,
  settingById,
} from "../../../packages/core/src/settings/catalogue.ts";
import { searchSettings } from "../../../packages/core/src/settings/match.ts";
import { call } from "./api.ts";
import { dimOn, loadDim, onDim, setDim } from "./dimStore.ts";
import { needsNow, needYou, onNeeds, type WaitingThing } from "./needsStore.ts";
import { goToSetting } from "./SettingsContents.tsx";
import { chooseTheme, otherTheme, type Theme, themeChosen } from "./ThemeToggle.tsx";
import { usePiece } from "./usePiece.ts";
import { loadWriting, onWriting, setWriting, writingNow } from "./writingStore.ts";

const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
/** At most this many settings under the notes. */
const MOST = 4;

/** Whether this install updates itself, asked once per page. */
let ownInstall: Promise<{ own: boolean; updates: boolean }> | undefined;
const install = () => {
  ownInstall ??= call<{ own: boolean; updates: boolean }>("update status", {}).catch(() => ({
    own: false,
    updates: false,
  }));
  return ownInstall;
};

/** The settings the words name, for the bar. */
export function useBarSettings(q: string): SettingEntry[] {
  const things = useSyncExternalStore(onNeeds, needsNow);
  const spelling = usePiece("spelling");
  const atHand = usePiece("at-hand");
  const meaning = usePiece("search-meaning");
  const dockApp = usePiece("dock-app");
  // The page's own list (SettingsPage.tsx): without these two the bar never offered Screenshots,
  // Captures or the Markdown files rows (review, 8 December 2026).
  const opened = usePiece("opened-files");
  const capture = usePiece("capture");
  const [own, setOwn] = useState(false);
  useEffect(() => {
    let live = true;
    void install().then((s) => live && setOwn(s.own));
    return () => {
      live = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer draws the needs row's count again
  return useMemo(() => {
    if (!q.trim()) return [];
    const here = {
      pieces: {
        spelling,
        "opened-files": opened,
        capture,
        "at-hand": atHand,
        "search-meaning": meaning,
        "dock-app": dockApp,
      },
      mac: IS_MAC,
      ownInstall: own,
    };
    const found = searchSettings(q, { present: (e) => present(e, here) });
    const rows = found.rows.slice(0, MOST).flatMap((r) => settingById(r.id) ?? []);
    // Needs you comes first when named: what waits on you before the settings themselves.
    const needs = found.needs ? settingById("needs") : undefined;
    return needs ? [needs, ...rows.slice(0, MOST - 1)] : rows;
  }, [q, spelling, opened, capture, atHand, meaning, dockApp, own, things]);
}

/** "1 thing needs you, 1 to know", or "Nothing needs you now.": the needs row's place line. */
export function needsLine(things: WaitingThing[] | undefined): string {
  const waits = things?.filter((t) => t.waits).length ?? 0;
  const know = (things?.length ?? 0) - waits;
  if (!waits && !know) return "Nothing needs you now.";
  return [waits ? needYou(waits) : "", know ? `${know} to know` : ""].filter(Boolean).join(", ");
}

/** "Section · Group", as the bar shows where a setting lives. */
export const whereOf = (e: SettingEntry) => {
  if (e.kind === "needs") return needsLine(needsNow());
  const group = GROUPS.find((g) => g.id === e.group)?.title ?? "";
  const section = e.section ? settingById(e.section)?.title : undefined;
  return section ? `${section} · ${group}` : group;
};

type WritingName =
  | "spelling"
  | "fix_typos"
  | "complete_words"
  | "complete_phrases"
  | "complete_pinyin";
const WRITING: Record<string, WritingName> = {
  "check-spelling": "spelling",
  "fix-typos": "fix_typos",
  "complete-words": "complete_words",
  "complete-phrases": "complete_phrases",
  "complete-pinyin": "complete_pinyin",
};

/** Said on the window once the update check's switch is stored, with its new value. */
const UPDATES_SET = "pompom-updates-set";
async function storeUpdates(on: boolean) {
  await call("update set", { on });
  window.dispatchEvent(new CustomEvent(UPDATES_SET, { detail: on }));
}

/** A flippable setting's state now, read as the page knows it. */
export function useFlipState(id: string): boolean | undefined {
  const dim = useSyncExternalStore(onDim, dimOn);
  const writing = useSyncExternalStore(onWriting, writingNow);
  const theme = useSyncExternalStore(
    (l) => {
      window.addEventListener("pompom-theme", l);
      return () => window.removeEventListener("pompom-theme", l);
    },
    () => document.documentElement.dataset.theme ?? "",
  );
  const [updates, setUpdates] = useState<boolean | undefined>();
  useEffect(() => {
    if (id === "dim-the-rest") void loadDim();
    if (WRITING[id]) void loadWriting();
    if (id !== "keep-updated") return;
    // A flip or its Undo says the stored value, so the switch never shows the old one; a status
    // read begun before it, answering after, is older and is dropped.
    let told = false;
    void call<{ updates: boolean }>("update status", {}).then(
      (s) => told || setUpdates(s.updates),
      () => {},
    );
    const heard = (e: Event) => {
      told = true;
      setUpdates((e as CustomEvent<boolean>).detail);
    };
    window.addEventListener(UPDATES_SET, heard);
    return () => window.removeEventListener(UPDATES_SET, heard);
  }, [id]);
  if (id === "dim-the-rest") return dim;
  const w = WRITING[id];
  if (w) return writing[w];
  // On while dark shows: its quick switch, as the sun and moon in the top bar are.
  void theme;
  if (id === "theme") return otherTheme() === "light";
  if (id === "keep-updated") return updates;
  return undefined;
}

export interface Flipped {
  said: string;
  undo: () => Promise<void>;
}

/** Flip a setting the catalogue marks so, saying what happened and how to undo it. */
export async function flipSetting(e: SettingEntry): Promise<Flipped | undefined> {
  if (!e.flip) return undefined;
  if (e.id === "theme") {
    const was: Theme = themeChosen();
    const to = otherTheme();
    await chooseTheme(to);
    return {
      said: `Dark mode is ${to === "dark" ? "on" : "off"}`,
      undo: async () => void (await chooseTheme(was)),
    };
  }
  if (e.id === "dim-the-rest") {
    await loadDim();
    const to = !dimOn();
    await setDim(to);
    return { said: `Dim the rest is ${to ? "on" : "off"}`, undo: () => setDim(!to) };
  }
  const w = WRITING[e.id];
  if (w) {
    await loadWriting();
    const to = !writingNow()[w];
    await setWriting(w, to);
    return { said: `${e.title} is ${to ? "on" : "off"}`, undo: () => setWriting(w, !to) };
  }
  if (e.id === "keep-updated") {
    const now = await call<{ updates: boolean }>("update status", {});
    const to = !now.updates;
    await storeUpdates(to);
    return {
      said: `Keep Pompom up to date is ${to ? "on" : "off"}`,
      undo: () => storeUpdates(!to),
    };
  }
  return undefined;
}

/** Open Settings at the row, marked. */
export const openSetting = (e: SettingEntry) => goToSetting(e.id, false);

/** A switch drawn in the bar's row: a click flips it too. */
export function BarSwitch({ e, onFlip }: { e: SettingEntry; onFlip: () => void }) {
  const on = useFlipState(e.id);
  return (
    <input
      type="checkbox"
      role="switch"
      className="settings-toggle bar-setting-switch"
      aria-label={e.id === "theme" ? "Dark mode" : e.title}
      aria-checked={on ?? false}
      checked={on ?? false}
      disabled={on === undefined}
      tabIndex={-1}
      onMouseDown={(ev) => ev.preventDefault()}
      onClick={(ev) => ev.stopPropagation()}
      onChange={() => onFlip()}
    />
  );
}
