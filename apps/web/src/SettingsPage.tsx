// Pompom's one settings page (rule 11; docs/settings-plan.md): seven groups from the most often and
// most personal to the rarest (Writing, Privacy, Model, Connected apps, Bringing notes in, Your
// computer, About Pompom; docs/settings-order-plan.md), drawn here in the catalogue's order, a search that
// narrows the page in place, and Needs you at the top when something waits for an answer. Every
// part is a command underneath; the key is typed here and goes to the system's secret store, never
// back to the page. Each row's title and line come from the catalogue in core, by id.

import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { OUTBOUND_LABELS, type OutboundKind } from "../../../packages/core/src/outbound/kinds.ts";
import {
  type Here,
  namesFor,
  openingWindowsSettings,
} from "../../../packages/core/src/platform/names.ts";
import {
  CATALOGUE,
  GROUPS,
  type GroupId,
  present,
  type SettingEntry,
  sectionsOf,
} from "../../../packages/core/src/settings/catalogue.ts";
import {
  absentMatch,
  type Extra,
  searchSettings,
} from "../../../packages/core/src/settings/match.ts";
import { CommandFailed, call, keyGlyphs, onChange } from "./api.ts";
import { refreshAtHand } from "./atHand.ts";
import { CAPTURE_KEY_EVENT, captureKeyName, onlyModifier } from "./captureKeyName.ts";
import { type CompletionStats, type Helped, helpedOf } from "./completionStats.ts";
import { countMark } from "./countSource.ts";
import { opensNowLine, type Restored, restoredLine } from "./defaultAppWords.ts";
import { dimOn, loadDim, onDim, setDim } from "./dimStore.ts";
import { ExamplesSettings } from "./ExamplesCard.tsx";
import { FEEDBACK_FORM, isFormAddress } from "./feedback.ts";
import { revealOnDisk } from "./fileActions.ts";
import { GuidelinesNeed, type GuidelinesState } from "./GuidelinesNeed.tsx";
import { AppWindowSection } from "./InstallApp.tsx";
import { askWhere, tryAsk } from "./KeyCard.tsx";
import { drafts } from "./live/drafts.ts";
import { forgetOpenedTargets } from "./live/opened.ts";
import { MoveInSection } from "./MoveIn.tsx";
import { asksLine, asksToPutBack, asksToUse } from "./macAsks.ts";
import { signal } from "./mascot/signals.ts";
import { askNeedsAgain } from "./needsStore.ts";
import { newest } from "./newest.ts";
import type { OpenedGrantRow } from "./OpenedPage.tsx";
import { cameBack, noteHref, openedHref } from "./route.ts";
import { SafeAddressNeed, useSafeAddress } from "./SafeAddress.tsx";
import { SETTINGS_LAND, SettingsContents, takePendingFocus } from "./SettingsContents.tsx";
import {
  type Finder,
  FinderContext,
  Marked,
  RowSwitch,
  SettingRow,
  SettingSection,
  ShowFive,
  useFinder,
  useSettingValues,
} from "./SettingsRow.tsx";
import { NAMES } from "./systemNames.ts";
import { chooseTheme, type Theme, themeChosen } from "./ThemeToggle.tsx";
import { usePiece } from "./usePiece.ts";
import { loadWriting, onWriting, setWriting, writingNow } from "./writingStore.ts";

interface Grant {
  granted: boolean;
  revision: number;
}
interface ProviderStatus {
  keySet: boolean;
  models: { answer: string; searches: string };
  month: { costMicro: number; unknown: number };
}
interface Call {
  id: number;
  at: number;
  purpose: string;
  model: string;
  state: string;
  costMicro?: number;
  notes?: { n: number; path: string; hash: string }[];
}

/** A web page's or an update's entry in the Call log. */
interface OutboundCall {
  id: string;
  kind: "outbound";
  at: number;
  what: OutboundKind;
  site: string;
  requests: number;
}

const OUTBOUND_WHAT = OUTBOUND_LABELS;

/** Pompom's own fixed sites say what they are; a clipped site is its own name. */
const outboundSite = (c: OutboundCall) =>
  c.what === "clip" || c.what === "link-title" ? c.site : `${c.site} (where Pompom's updates live)`;

const PURPOSE: Record<string, string> = {
  check: "Key check",
  "ask.searches": "Ask Pompom: searches",
  "ask.answer": "Ask Pompom: answer",
  "ask.open": "Ask Pompom: answer, with what Claude knows",
};

const dollars = (micro: number) =>
  micro === 0 ? "$0" : micro < 10_000 ? "under $0.01" : `$${(micro / 1_000_000).toFixed(2)}`;

/** A sum as a rough figure: "about $1.20", but never "about under $0.01". */
export const aboutDollars = (micro: number) =>
  micro > 0 && micro < 10_000 ? dollars(micro) : `about ${dollars(micro)}`;

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const problemOf = (e: unknown) =>
  e instanceof CommandFailed ? e.message : "That did not work just now. Try again.";

/** The vault's settings as `settings show` gives them, read again whenever the vault changes. */
interface Shown {
  settings: {
    private_tags: string[];
    ask_model: string;
    theme: Theme;
    at_hand_remember?: "on" | "off";
    screenshots_to_cloud?: "on" | "off";
    captures_copy?: "on" | "off";
  };
  problems: string[];
  /** Where the AGENTS note is (docs/agent-guidelines-plan.md, section 6). */
  guidelines?: GuidelinesState;
}
function useShown(version: number, again = 0): Shown | undefined {
  const [shown, setShown] = useState<Shown | undefined>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again
  useEffect(() => {
    // The newest read wins: one asked before a save can answer after the save's own read, and
    // would put the old value back and leave Save greyed out (seen in the model key test).
    let newest = true;
    call<Shown>("settings show", {}).then(
      (s) => {
        if (newest) setShown(s);
      },
      () => {},
    );
    return () => {
      newest = false;
    };
  }, [version, again]);
  return shown;
}

// ——— Screenshots ———

interface PictureReaderShown {
  supported: boolean;
  well: boolean | null;
  why: string | null;
}

/** The picture reader's row, in one sentence. */
export function pictureReaderState(f: PictureReaderShown): string {
  const why = f.why ? `, because ${f.why}` : "";
  if (!f.supported) return `This computer cannot read text in pictures${why}.`;
  if (f.well === false) return `Reading text in pictures is not working right now${why}.`;
  return "Pompom reads the words in pictures on this computer.";
}

/**
 * Ask can use words from screenshots (docs/capture-step5-plan.md, part B item 5): off until turned on here.
 * Pompom's own page has the authority to turn it on; the terminal needs the Private grant.
 */
function ScreenshotsSection({ shown }: { shown: Shown | undefined }) {
  const [on, setOn] = useState<boolean | undefined>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    if (shown) setOn(shown.settings.screenshots_to_cloud === "on");
  }, [shown]);
  useSettingValues("screenshots-to-cloud", [on === undefined ? undefined : on ? "on" : "off"]);
  const change = async (to: boolean) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call("settings set", { name: "screenshots_to_cloud", value: to ? "on" : "off" });
      setOn(to);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingSection id="screenshots">
      <SettingRow
        id="screenshots-to-cloud"
        control={
          <RowSwitch
            id="screenshots-to-cloud"
            checked={on ?? false}
            disabled={on === undefined || busy}
            onChange={(to) => void change(to)}
          />
        }
      >
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Captures ———

interface CaptureKey {
  key: string | null;
  default: string;
  held?: boolean;
}

/**
 * The key that captures the screen, the one way to it outside the terminal (19 December 2026): shown
 * as macOS writes it, with Change, which takes the next keys pressed, and Turn off.
 */
function CaptureKeyRow() {
  const [now, setNow] = useState<CaptureKey | undefined>();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const changeButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLButtonElement>(null);
  /** The newest answer wins: a read asked before a save never puts the old key back. */
  const asked = useRef(0);
  /** A save is under way: a read waits for its end, so it never hides what was saved. */
  const saving = useRef(false);
  const readAfter = useRef(false);
  const read = useCallback(() => {
    if (saving.current) {
      readAfter.current = true;
      return;
    }
    const mine = ++asked.current;
    call<CaptureKey>("capture key", {}).then(
      (got) => mine === asked.current && setNow(got),
      (e) => mine === asked.current && setProblem(problemOf(e)),
    );
  }, []);
  useEffect(() => {
    read();
    // Changed in the tray, or in the terminal while this page was behind.
    window.addEventListener(CAPTURE_KEY_EVENT, read);
    window.addEventListener("focus", read);
    return () => {
      window.removeEventListener(CAPTURE_KEY_EVENT, read);
      window.removeEventListener("focus", read);
    };
  }, [read]);
  const glyphs = now?.key ? keyGlyphs(now.key) : undefined;
  useSettingValues("capture-key", [now ? (glyphs ?? "off") : undefined]);
  const done = () => {
    // Back to Change, which the field took the place of, once it is drawn again; never taken from
    // somewhere the user has gone since.
    const here = () =>
      [field.current, changeButton.current, document.body, null].includes(
        document.activeElement as HTMLButtonElement | null,
      );
    const back = here();
    setChoosing(false);
    if (back) requestAnimationFrame(() => here() && changeButton.current?.focus());
  };
  const set = async (input: { key: string } | { off: true } | { default: true }) => {
    setBusy(true);
    setProblem(undefined);
    saving.current = true;
    // A read asked before this answers with the old key: not taken.
    asked.current++;
    try {
      setNow(await call<CaptureKey>("capture key", input));
      done();
    } catch (e) {
      // Still choosing: the words say what a key needs, and the next one pressed is tried, unless
      // the user has gone elsewhere, where the field would hear nothing.
      setProblem(problemOf(e));
      if (document.activeElement !== field.current) setChoosing(false);
    } finally {
      setBusy(false);
      saving.current = false;
      if (readAfter.current) {
        readAfter.current = false;
        read();
      }
    }
  };
  return (
    <SettingRow
      id="capture-key"
      control={
        !now ? undefined : choosing ? (
          <span className="capture-key-control">
            <button
              ref={field}
              type="button"
              className="capture-key-field"
              aria-describedby="setting-capture-key-title setting-capture-key-state"
              // biome-ignore lint/a11y/noAutofocus: Change was just pressed, and this takes its keys
              autoFocus
              onBlur={() => !busy && setChoosing(false)}
              onKeyDown={(e) => {
                // Tab leaves, as from any field.
                if (e.key === "Tab" && !e.metaKey && !e.ctrlKey) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat || busy) return;
                if (e.key === "Escape") {
                  setProblem(undefined);
                  done();
                  return;
                }
                const key = captureKeyName(e);
                if (key) void set({ key });
                else if (!onlyModifier(e))
                  setProblem("That key cannot be used. Press a letter, a digit or F1 to F20.");
              }}
            >
              Press the new keys
            </button>
          </span>
        ) : (
          <span className="capture-key-control">
            {glyphs ? <kbd className="keycap">{glyphs}</kbd> : null}
            <button
              ref={changeButton}
              type="button"
              className="settings-button"
              aria-describedby="setting-capture-key-title"
              disabled={busy}
              onClick={() => {
                setProblem(undefined);
                if (glyphs) setChoosing(true);
                else void set({ default: true });
              }}
            >
              {glyphs ? "Change" : "Turn on"}
            </button>
            {glyphs ? (
              <button
                type="button"
                className="settings-button"
                aria-describedby="setting-capture-key-title"
                disabled={busy}
                onClick={() => void set({ off: true })}
              >
                Turn off
              </button>
            ) : null}
          </span>
        )
      }
      state={
        choosing
          ? "Hold two of ⌃ ⌥ ⇧ ⌘, with ⌘ or ⌃ among them, and press a letter, a digit or F1 to F20. Esc cancels."
          : now && !glyphs
            ? "Off. Only the terminal captures the screen: pompom capture screen."
            : undefined
      }
    >
      {problem ? (
        <p className="edit-notice" role="alert">
          {problem}
        </p>
      ) : now?.key && now.held === false && !choosing ? (
        <p className="edit-notice" role="alert">
          Pompom couldn’t take {glyphs} just now. Another app may be using it.{" "}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => void set({ key: now.key as string })}
          >
            Try again
          </button>
        </p>
      ) : null}
    </SettingRow>
  );
}

/**
 * Always copy captures (docs/capture-step5-plan.md, item 17): on until turned off (6 December
 * 2026). With it off, the key with Control copies one capture.
 */
function CapturesSection({ shown }: { shown: Shown | undefined }) {
  const [on, setOn] = useState<boolean | undefined>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    if (shown) setOn(shown.settings.captures_copy === "on");
  }, [shown]);
  useSettingValues("captures-copy", [on === undefined ? undefined : on ? "on" : "off"]);
  const change = async (to: boolean) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call("settings set", { name: "captures_copy", value: to ? "on" : "off" });
      setOn(to);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingSection id="captures">
      <CaptureKeyRow />
      <SettingRow
        id="captures-copy"
        control={
          <RowSwitch
            id="captures-copy"
            checked={on ?? false}
            disabled={on === undefined || busy}
            onChange={(to) => void change(to)}
          />
        }
      >
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Words in pictures ———

/** Whether this computer reads the words in pictures, and if not, in plain words, why. */
function PictureReaderSection() {
  const [facts, setFacts] = useState<PictureReaderShown | undefined>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  // Followed while the page is open, so a reader that fails or recovers shows here. Asking starts
  // nothing; it stops during Try again, whose answer is the newer one.
  useEffect(() => {
    if (busy) return;
    let on = true;
    const load = () =>
      void call<PictureReaderShown>("picture reader", {}).then(
        (r) => {
          if (on) setFacts(r);
        },
        () => {},
      );
    load();
    const t = setInterval(load, 5000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [busy]);
  const again = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      setFacts(await call<PictureReaderShown>("picture reader-again", {}));
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  const state = facts ? pictureReaderState(facts) : undefined;
  useSettingValues("picture-reader", [state]);
  return (
    <SettingSection id="picture-words">
      <SettingRow
        id="picture-reader"
        state={state}
        control={
          facts?.well === false ? (
            <button
              type="button"
              className="settings-button"
              disabled={busy}
              onClick={() => void again()}
            >
              Try again
            </button>
          ) : undefined
        }
      >
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Search by meaning ———

interface MeaningFile {
  model: "here" | "missing" | "getting" | "damaged";
  got: number;
  size: number;
  failed?: string;
}

/** What the file's row says, in the words the command bar uses. */
export function meaningFileState(f: MeaningFile): string {
  const mb = (n: number) => Math.round(n / 1_000_000);
  if (f.model === "here") return "On this computer";
  if (f.model === "getting") return `Downloading… ${mb(f.got)} of ${mb(f.size)} MB`;
  if (f.model === "damaged") return "The file is damaged. Download it again.";
  return f.failed ? `Not downloaded. The last try failed: ${f.failed}` : "Not downloaded yet";
}

/**
 * The file for search by meaning (docs/search-by-meaning-plan.md, section 3): always here, whatever
 * was said at the install or with Not now, with Get it, Stop while it comes, and Remove.
 */
function MeaningSection() {
  const [file, setFile] = useState<MeaningFile | undefined>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [again, setAgain] = useState(0);
  const finder = useFinder();
  // Filtered away by a search in Settings: not looked at, so not asked (Codex, step 8, finding 9).
  const shownNow = !(finder.active && !finder.sections.has("meaning"));
  // biome-ignore lint/correctness/useExhaustiveDependencies: again is the signal to read at once
  useEffect(() => {
    if (!shownNow) return;
    let on = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    // Ended (hidden, or asked again after Get it, Stop or Remove): the question still out is
    // withdrawn, so two are never out at once (Codex recheck).
    const ask = new AbortController();
    // One question at a time: the next is asked only once the last is answered, and not while the
    // page is in the background; often while the file comes, so its progress moves, rarely else.
    const load = () => {
      if (document.hidden) {
        t = setTimeout(load, 5000);
        return;
      }
      void call<MeaningFile>("meaning status", {}, ask.signal)
        .then(
          (r) => {
            if (on) setFile(r);
            return r.model;
          },
          () => undefined,
        )
        .then((model) => {
          if (on) t = setTimeout(load, model === "getting" ? 1000 : 5000);
        });
    };
    load();
    return () => {
      on = false;
      ask.abort();
      if (t !== undefined) clearTimeout(t);
    };
  }, [again, shownNow]);
  const act = async (name: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(name, {});
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
      setAgain((n) => n + 1);
    }
  };
  const state = file ? meaningFileState(file) : undefined;
  useSettingValues("meaning-file", [state]);
  const button = (label: string, name: string) => (
    <button
      type="button"
      className="settings-button"
      disabled={busy}
      onClick={() => void act(name)}
    >
      {label}
    </button>
  );
  return (
    <SettingSection id="meaning">
      <SettingRow
        id="meaning-file"
        state={state}
        control={
          !file
            ? undefined
            : file.model === "here"
              ? button("Remove", "meaning remove")
              : file.model === "getting"
                ? button("Stop", "meaning stop")
                : button("Download", "meaning get")
        }
      >
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Remembered on this computer ———

/**
 * At hand's record (docs/at-hand-plan.md, section 3, "The switch"): on or off in the vault's
 * settings, and Forget, which clears this Mac's record and says first that it cannot be undone.
 */
function RememberedSection({ shown }: { shown: Shown | undefined }) {
  const [on, setOn] = useState<boolean | undefined>();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    if (shown) setOn(shown.settings.at_hand_remember !== "off");
  }, [shown]);
  useSettingValues("at-hand-remember", [on === undefined ? undefined : on ? "on" : "off"]);
  const change = async (to: boolean) => {
    setBusy(true);
    setProblem(undefined);
    setSaid(undefined);
    try {
      await call("settings set", { name: "at_hand_remember", value: to ? "on" : "off" });
      setOn(to);
      refreshAtHand(undefined);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  // The focus goes to Keep it when the question opens, the safe choice, and back to Forget when it
  // closes, so the keyboard never falls to the top of the page (the Claude review, 6 November).
  const keepButton = useRef<HTMLButtonElement>(null);
  const forgetButton = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Forget is disabled while busy, so it is focused once busy ends
  useEffect(() => {
    if (asking) keepButton.current?.focus();
    else if (back.current && forgetButton.current && !forgetButton.current.disabled) {
      back.current = false;
      forgetButton.current.focus();
    }
  }, [asking, busy]);
  const keep = () => {
    back.current = true;
    setAsking(false);
  };
  const forget = async () => {
    back.current = true;
    setAsking(false);
    setBusy(true);
    setProblem(undefined);
    try {
      await call("recent forget", {});
      setSaid(
        on === false ? "Cleared." : "Cleared. Suggestions start again from what you open next.",
      );
      refreshAtHand(undefined);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingSection id="remembered">
      <SettingRow
        id="at-hand-remember"
        control={
          <RowSwitch
            id="at-hand-remember"
            checked={on ?? false}
            disabled={on === undefined || busy}
            onChange={(to) => void change(to)}
          />
        }
        state={said ? <span role="status">{said}</span> : undefined}
      >
        <div className="settings-row">
          {asking ? (
            <span
              className="settings-confirm"
              role="alert"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  keep();
                }
              }}
            >
              Clear the list of notes you opened on this computer? This cannot be undone.
              <button
                type="button"
                className="settings-button danger"
                onClick={() => void forget()}
              >
                Clear
              </button>
              <button type="button" className="settings-button" ref={keepButton} onClick={keep}>
                Keep it
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="settings-button"
              ref={forgetButton}
              disabled={busy}
              onClick={() => {
                setSaid(undefined);
                setAsking(true);
              }}
            >
              <Marked text="Clear" />
            </button>
          )}
        </div>
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Writing ———

const THEMES: [Theme, string][] = [
  ["system", "Follow the computer"],
  ["light", "Light"],
  ["dark", "Dark"],
];

function AppearanceSection() {
  const on = useSyncExternalStore(onDim, dimOn);
  const theme = useSyncExternalStore((l) => {
    window.addEventListener("pompom-theme", l);
    return () => window.removeEventListener("pompom-theme", l);
  }, themeChosen);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void loadDim().then(() => setLoaded(true));
  }, []);
  useSettingValues("theme", [THEMES.find(([t]) => t === theme)?.[1]]);
  useSettingValues("dim-the-rest", [on ? "on" : "off"]);
  return (
    <SettingSection id="appearance">
      <SettingRow
        id="theme"
        control={
          <fieldset className="settings-segments" aria-labelledby="setting-theme-title">
            {THEMES.map(([t, label]) => (
              <label key={t} className={theme === t ? "is-on" : undefined}>
                <input
                  type="radio"
                  name="settings-theme"
                  value={t}
                  checked={theme === t}
                  onChange={() => void chooseTheme(t)}
                />
                <span>
                  <Marked text={label} />
                </span>
              </label>
            ))}
          </fieldset>
        }
      />
      <SettingRow
        id="dim-the-rest"
        control={
          <RowSwitch
            id="dim-the-rest"
            checked={on}
            disabled={!loaded}
            onChange={(to) => void setDim(to)}
          />
        }
      />
    </SettingSection>
  );
}

function SpellingSections({ version }: { version: number }) {
  const writing = useSyncExternalStore(onWriting, writingNow);
  const finder = useFinder();
  const [loaded, setLoaded] = useState(false);
  const [words, setWords] = useState<string[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  // Each read keeps only its newest answer: one asked before a change cannot put the old back.
  const [wordsOnly] = useState(newest);
  const [helpedOnly] = useState(newest);
  const readWords = useCallback(
    () =>
      wordsOnly(call<{ words: string[] }>("spell dictionary", {})).then(
        (r) => setWords(r.words),
        (e) => setProblem(problemOf(e)),
      ),
    [wordsOnly],
  );
  const [helped, setHelped] = useState<Helped | undefined>();
  const readHelped = useCallback(
    () =>
      helpedOnly(call<CompletionStats>("spell complete stats", {})).then(
        (r) => setHelped(helpedOf(r)),
        () => setHelped(undefined),
      ),
    [helpedOnly],
  );
  // Read again when the vault changes: an edit to pompom.yaml or the dictionary by hand shows here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again
  useEffect(() => {
    void loadWriting().then(() => setLoaded(true));
    void readWords();
    void readHelped();
  }, [version]);
  const forgetLearned = () => {
    setProblem(undefined);
    call("spell complete forget", {}).then(
      () => readHelped(),
      (e) => setProblem(problemOf(e)),
    );
  };
  useSettingValues("check-spelling", [writing.spelling ? "on" : "off"]);
  useSettingValues("english", [writing.english]);
  const remove = (word: string) => {
    setProblem(undefined);
    call("spell remove", { word }).then(
      () => readWords(),
      (e) => setProblem(problemOf(e)),
    );
  };
  const toggle = (
    id: string,
    checked: boolean,
    name: "spelling" | "fix_typos" | "complete_words" | "complete_phrases" | "complete_pinyin",
  ) => (
    <SettingRow
      id={id}
      control={
        <RowSwitch
          id={id}
          checked={checked}
          disabled={!loaded}
          onChange={(to) => void setWriting(name, to)}
        />
      }
    />
  );
  return (
    <>
      <SettingSection id="spelling">
        {toggle("check-spelling", writing.spelling, "spelling")}
        {toggle("fix-typos", writing.fix_typos, "fix_typos")}
        <SettingRow
          id="complete-words"
          control={
            <RowSwitch
              id="complete-words"
              checked={writing.complete_words}
              disabled={!loaded}
              onChange={(to) => void setWriting("complete_words", to)}
            />
          }
          state={
            helped ? (
              <span className="settings-helped">
                {helped.line}{" "}
                <button type="button" className="settings-link-button" onClick={forgetLearned}>
                  Forget what it learned
                </button>
              </span>
            ) : undefined
          }
        />
        {toggle("complete-phrases", writing.complete_phrases, "complete_phrases")}
        {toggle("complete-pinyin", writing.complete_pinyin, "complete_pinyin")}
        <SettingRow
          id="english"
          control={
            <fieldset
              className="settings-segments"
              aria-labelledby="setting-english-title"
              disabled={!loaded}
            >
              {(["british", "american"] as const).map((e) => (
                <label key={e} className={writing.english === e ? "is-on" : undefined}>
                  <input
                    type="radio"
                    name="writing-english"
                    id={`writing-english-${e}`}
                    checked={writing.english === e}
                    onChange={() => void setWriting("english", e)}
                  />
                  <span>
                    <Marked text={e === "british" ? "British (colour)" : "American (color)"} />
                  </span>
                </label>
              ))}
            </fieldset>
          }
        />
      </SettingSection>
      <SettingSection id="dictionary">
        <SettingRow
          id="dictionary-words"
          stacked
          state={
            words === undefined
              ? undefined
              : words.length === 0
                ? "No words yet."
                : `${words.length === 1 ? "One word" : `${words.length.toLocaleString("en-GB")} words`}, kept in Private/dictionary.txt.`
          }
        >
          {words?.length ? (
            <ul className="settings-words">
              <ShowFive
                items={words}
                keep={(w) => finder.dictionary.includes(w)}
                render={(w) => (
                  <li key={w} className={finder.dictionary.includes(w) ? "is-found" : undefined}>
                    <span>
                      <Marked text={w} />
                    </span>
                    <button
                      type="button"
                      className="settings-word-remove"
                      aria-label={`Remove ${w}`}
                      onClick={() => remove(w)}
                    >
                      Remove
                    </button>
                  </li>
                )}
              />
            </ul>
          ) : null}
          {problem ? <p className="edit-notice">{problem}</p> : null}
        </SettingRow>
      </SettingSection>
    </>
  );
}

// ——— Privacy ———

/** The tags in the field, as written there ("#health, money"), without their # and blanks. */
function tagList(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);
}

/** The tags in force as the field shows them. */
const asField = (list: readonly string[]) => list.map((x) => `#${x.replace(/^#/, "")}`).join(", ");

/** A tag as core compares it (classify.ts tagKey): one Unicode form, lower case, no leading #. */
const tagKey = (t: string) => t.normalize("NFC").toLowerCase().replace(/^#/, "");

/**
 * Whether the private tags in force cannot be read: pompom.yaml missing or unreadable, or its
 * private_tags line not a list. Core then keeps every tagged note closed (classify.ts, policyOf), so
 * any list saved here may widen what is private, and it is asked about as a removal is.
 */
const tagsUnknown = (problems: string[] | undefined) =>
  (problems ?? []).some(
    (p) =>
      /^pompom\.yaml (is missing|could not be read)/.test(p) ||
      p.startsWith('"private_tags" makes no sense'),
  );

/**
 * The tags an edit takes away from those in force, as core would judge them: compared by tagKey, and
 * a tag still under a kept parent (#health/sleep while #health stays) is not taken away. The tags in
 * force come as the file lists them, never split again: one may hold a comma, which the field cannot
 * write back (Codex review, 13 December 2026).
 */
function tagsRemoved(saved: readonly string[], typed: string | undefined): string[] {
  const kept = tagList(typed).map(tagKey);
  return saved.filter((t) => {
    const k = tagKey(t);
    return !kept.some((x) => k === x || k.startsWith(`${x}/`));
  });
}

/** What the question asks about: the tags taken away, and whether the tags in force are unknown. */
interface Dropping {
  tags: string[];
  unknown: boolean;
}
const sameDropping = (a: Dropping, b: Dropping) =>
  a.unknown === b.unknown &&
  a.tags.length === b.tags.length &&
  a.tags.every((t, i) => tagKey(t) === tagKey(b.tags[i] as string));

function PrivateTagsSection({ shown }: { shown: Shown | undefined }) {
  const [tags, setTags] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  /** What the edit would widen, asked about before saving: those notes stop being private. */
  const [dropping, setDropping] = useState<Dropping | undefined>();
  const unknown = tagsUnknown(shown?.problems);
  // Read again when the vault changes; what is being typed here and not yet saved is kept. Judged
  // against the field's newest value, not the last drawn one: a key pressed in the same moment as a
  // read lands is not yet drawn, and was put back over (the model key test's flake, 5 November 2026).
  const savedNow = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!shown) return;
    const t = asField(shown.settings.private_tags);
    const was = savedNow.current;
    setTags((now) => (now === undefined || now === was ? t : now));
    savedNow.current = t;
    setSaved(t);
  }, [shown]);
  useSettingValues("private-tag-list", [saved]);

  // The focus goes to Keep them private when the question opens, the safe choice, and back to the
  // field when it closes, so the keyboard never falls to the top of the page (as the Remembered
  // section does; E's review, 4 December 2026).
  const keepButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const back = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the field is disabled while busy, so it is focused once busy ends
  useEffect(() => {
    // Only when nothing else has taken the focus meanwhile: a read or a save that ends late never
    // pulls the user out of another field (Codex review, 13 December 2026).
    const at = document.activeElement;
    const free =
      !at ||
      at === document.body ||
      document.querySelector('[data-setting-id="private-tag-list"]')?.contains(at) === true;
    if (dropping) {
      if (free) keepButton.current?.focus();
    } else if (back.current && field.current && !field.current.disabled) {
      back.current = false;
      if (free) field.current.focus();
    }
  }, [dropping, busy]);
  const close = () => {
    back.current = true;
    setDropping(undefined);
  };
  // Keep them private puts the tags it asked about back in the field, so they stay private and
  // anything added beside them can still be saved without the question.
  const keep = () => {
    // Not while the other answer is being carried out: it would look kept and be saved (Codex).
    if (busy) return;
    if (dropping?.tags.length)
      setTags((now) =>
        [now?.trim(), ...dropping.tags.map((t) => `#${t}`)].filter(Boolean).join(", "),
      );
    close();
  };

  const save = async (confirmed = false) => {
    if (tags === undefined) return;
    // Taking a tag away makes its notes public: their words may then go to the cloud model and to
    // programs without access to Private notes. So it asks first, as a move out of Private does
    // (the settings page widens access only in Privacy, with a confirmation). When the
    // tags in force cannot be read, core keeps every tagged note closed, so any save asks too.
    // Judged against the file as it is now, not as the page last read it: a tag added elsewhere a
    // moment ago would go with no question (Codex review, 13 December 2026).
    setBusy(true);
    setProblem(undefined);
    let inForce: Shown;
    try {
      inForce = await call<Shown>("settings show", {});
    } catch (e) {
      setProblem(problemOf(e));
      setBusy(false);
      return;
    }
    const t = asField(inForce.settings.private_tags);
    savedNow.current = t;
    setSaved(t);
    const now: Dropping = {
      tags: tagsRemoved(inForce.settings.private_tags, tags),
      unknown: tagsUnknown(inForce.problems),
    };
    const widens = now.unknown || now.tags.length > 0;
    // Confirmed only for what was asked: if the tags in force changed while the question was open
    // (pompom.yaml edited elsewhere), it asks again about what would be taken away now.
    if (widens && !(confirmed && dropping && sameDropping(dropping, now))) {
      setNote(undefined);
      setDropping(now);
      setBusy(false);
      return;
    }
    if (dropping) back.current = true;
    setDropping(undefined);
    setNote(undefined);
    try {
      await call("settings set", { name: "private_tags", value: tags });
      savedNow.current = tags;
      setSaved(tags);
      setNote(
        now.tags.length
          ? `Saved. Notes tagged ${now.tags.map((t) => `#${t}`).join(", ")} are no longer private, unless in the Private folder or under another private tag.`
          : tagList(tags).length
            ? "Saved. These notes are private from now on; search catches up in a moment."
            : "Saved. No tag keeps a note private now; the Private folder still does.",
      );
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingSection id="private-tags">
      <SettingRow id="private-tag-list" stacked>
        {tags !== undefined ? (
          <form
            className="settings-row"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label className="settings-field">
              <span>Tags, separated by commas</span>
              <input
                ref={field}
                type="text"
                spellCheck={false}
                placeholder="#health, #money"
                value={tags}
                onChange={(e) => {
                  setTags(e.currentTarget.value);
                  setDropping(undefined);
                }}
                disabled={busy}
              />
            </label>
            <button
              type="submit"
              className="settings-button"
              disabled={busy || (tags === saved && !unknown) || dropping !== undefined}
            >
              Save
            </button>
          </form>
        ) : null}
        {dropping ? (
          <span
            className="settings-confirm"
            role="alert"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                keep();
              }
            }}
          >
            {dropping.unknown
              ? "Pompom cannot read the private tags now in force (pompom.yaml is missing or has a problem), so every tagged note is kept private for now. Saving sets the list to what you typed: notes with only other tags will no longer be private, unless in the Private folder, and their words can go to the cloud model and to programs that cannot see Private notes."
              : `Notes tagged ${dropping.tags.map((t) => `#${t}`).join(", ")} will no longer be private, unless in the Private folder or under another private tag: their words can go to the cloud model and to programs that cannot see Private notes.`}
            <button
              type="button"
              className="settings-button danger"
              disabled={busy}
              onClick={(e) => {
                // A double-click's second press never answers: the first may have asked anew, about
                // other tags, in the same place (OpenAI review, 13 December 2026).
                if (e.detail > 1) return;
                void save(true);
              }}
            >
              Make them not private
            </button>
            <button
              ref={keepButton}
              type="button"
              className="settings-button"
              disabled={busy}
              onClick={keep}
            >
              Keep them private
            </button>
          </span>
        ) : null}
        <p className="settings-help">
          <code>#health</code> covers <code>#health/sleep</code>.
        </p>
        {note ? <p className="settings-note">{note}</p> : null}
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

interface Client {
  id: string;
  app?: "claude-desktop" | "codex" | "antigravity" | "gemini-cli";
  name: string;
  scope: "read" | "append";
  state: "waiting" | "approved" | "denied" | "revoked";
  private: boolean;
  asked: number;
  lastUsed?: number;
}
interface ClientCall {
  at: number;
  command: string;
  outcome: string;
}

const SCOPE: Record<Client["scope"], string> = {
  read: "read your notes",
  append: "read your notes and add notes of its own",
};

const providerOf = (c: Client) =>
  c.app === "claude-desktop"
    ? "Anthropic"
    : c.app === "codex"
      ? "OpenAI"
      : c.app === "antigravity" || c.app === "gemini-cli"
        ? "Google"
        : "its model provider";

/** The programs that asked to connect, loaded now and every few seconds while the page is open. */
function useClients() {
  const [clients, setClients] = useState<Client[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const load = useCallback(
    () =>
      call<{ clients: Client[] }>("client list", {}).then(
        (r) => {
          setClients(r.clients);
          setProblem(undefined);
        },
        (e) => setProblem(problemOf(e)),
      ),
    [],
  );
  // So a program that asks to connect shows up here without a reload.
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  return { clients, problem, load };
}
type Clients = ReturnType<typeof useClients>;

/** Widening asks first; narrowing is one click (section 5). */
function PrivateSwitch({
  name,
  on,
  warning,
  change,
  rowId,
}: {
  name: string;
  on: boolean;
  warning: ReactNode;
  change: (to: boolean) => Promise<void>;
  rowId: string;
}) {
  const [asking, setAsking] = useState(false);
  const { busy, run: once } = useOneAtATime();
  const run = (to: boolean) =>
    once(async () => {
      await change(to);
      setAsking(false);
    });
  return (
    <div className="settings-private">
      <label className="settings-switch">
        <input
          type="checkbox"
          role="switch"
          className="settings-toggle"
          aria-checked={on}
          checked={on}
          disabled={busy}
          aria-describedby={`setting-${rowId}-line`}
          onChange={(e) => (e.currentTarget.checked ? setAsking(true) : void run(false))}
        />
        <span>Let {name} see Private notes</span>
      </label>
      {asking ? (
        <span className="settings-confirm" role="alert">
          {warning}
          <button
            type="button"
            className="settings-button danger"
            disabled={busy}
            onClick={() => void run(true)}
          >
            Let it see them
          </button>
          <button type="button" className="settings-button" onClick={() => setAsking(false)}>
            Keep them hidden
          </button>
        </span>
      ) : null}
    </div>
  );
}

function PrivateAccessSection({ clients }: { clients: Clients }) {
  const [grant, setGrant] = useState<Grant | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    call<Grant>("grant status", {}).then(setGrant, (e: Error) => setProblem(e.message));
  }, []);
  const terminal = async (to: boolean) => {
    setProblem(undefined);
    try {
      setGrant(await call<Grant>(to ? "grant private" : "revoke private", {}));
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "Could not change it just now.");
    }
  };
  const app = async (c: Client, to: boolean) => {
    setProblem(undefined);
    try {
      await call("client private", { id: c.id, on: to, ...(to ? { warningAccepted: true } : {}) });
      await clients.load();
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  const approved = clients.clients?.filter((c) => c.state === "approved") ?? [];
  useSettingValues("terminal-private", [grant ? (grant.granted ? "on" : "off") : undefined]);
  useSettingValues(
    "app-private",
    approved.map((c) => c.name),
  );
  return (
    <SettingSection id="private-access">
      <SettingRow
        id="terminal-private"
        control={
          grant ? (
            <TerminalSwitch on={grant.granted} change={terminal} />
          ) : (
            <input
              type="checkbox"
              role="switch"
              className="settings-toggle"
              aria-labelledby="setting-terminal-private-title"
              aria-checked={false}
              disabled
              checked={false}
              readOnly
            />
          )
        }
      >
        <p className="settings-help">
          The <code>pompom</code> command leaves Private notes out unless you switch this on. This
          prevents accidents but is not a lock: any program you run can still read the vault folder
          directly.
        </p>
      </SettingRow>
      <SettingRow
        id="app-private"
        stacked
        state={
          clients.clients && !approved.length
            ? "No app is approved yet. Approved apps appear here, each with its own switch."
            : undefined
        }
      >
        {approved.length ? (
          <ul className="settings-calls">
            {approved.map((c) => (
              <li key={c.id} className="settings-call">
                <PrivateSwitch
                  name={c.name}
                  on={c.private}
                  rowId="app-private"
                  change={(to) => app(c, to)}
                  warning={
                    <>
                      {c.name} will be able to read your Private notes. What it reads may be sent to{" "}
                      {providerOf(c)}, and to other services it connects to.
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        ) : null}
      </SettingRow>
      {problem ? <p className="edit-notice">{problem}</p> : null}
    </SettingSection>
  );
}

/**
 * One change of access at a time: a second click (a double click on "Let it see them") is dropped
 * while the first is under way, so a grant still in flight can never land after a later revoke.
 */
function useOneAtATime() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}

/** The terminal's switch, named by its row, asking first when it widens (section 5). */
function TerminalSwitch({ on, change }: { on: boolean; change: (to: boolean) => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const { busy, run } = useOneAtATime();
  return (
    <span className="settings-private">
      <RowSwitch
        id="terminal-private"
        checked={on}
        disabled={busy}
        onChange={(to) => (to ? setAsking(true) : void run(() => change(false)))}
      />
      {asking ? (
        <span className="settings-confirm" role="alert">
          Every <code>pompom</code> command in a terminal on this computer, including scripts and AI
          agents, will be able to read your Private notes. What they read may be sent to their AI
          provider.
          <button
            type="button"
            className="settings-button danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await change(true);
                setAsking(false);
              })
            }
          >
            Let it see them
          </button>
          <button type="button" className="settings-button" onClick={() => setAsking(false)}>
            Keep them hidden
          </button>
        </span>
      ) : null}
    </span>
  );
}

// ——— Model ———

const ANSWER_MODELS: [string, string][] = [
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
  ["claude-opus-5-5", "Claude Opus 5.5 (about twice the cost)"],
  ["claude-haiku-5-5", "Claude Haiku 5.5 (cheapest)"],
];

/** What a call cost, as far as is known from how it ended. */
function costOf(c: Call): string {
  if (c.state === "not sent") return "not sent, no charge";
  if (c.state === "preparing" || c.state === "sent") return "under way";
  if (c.costMicro !== undefined) return dollars(c.costMicro);
  return "cost unknown";
}

function ModelSections({
  shown,
  onCalled,
}: {
  shown: Shown | undefined;
  /** A call was made here (saving, trying or removing the key): Recent calls, in Privacy, reloads. */
  onCalled: () => void;
}) {
  const [status, setStatus] = useState<ProviderStatus | undefined>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [removing, setRemoving] = useState(false);
  const [model, setModel] = useState<string | undefined>();
  const [modelProblem, setModelProblem] = useState<string | undefined>();

  const load = useCallback(
    () =>
      call<ProviderStatus>("provider status", {}).then(setStatus, (e) => setProblem(problemOf(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (shown) setModel(shown.settings.ask_model);
  }, [shown]);

  const answerName = ANSWER_MODELS.find(([id]) => id === model)?.[1];
  useSettingValues("answer-model", [model, answerName]);
  useSettingValues("api-key", [status ? (status.keySet ? "key set" : "no key") : undefined]);
  useSettingValues("month-cost", [status ? dollars(status.month.costMicro) : undefined]);

  const run = async (what: () => Promise<string | undefined>) => {
    setBusy(true);
    setProblem(undefined);
    setNote(undefined);
    try {
      setNote(await what());
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      // A call that failed is in the log too, and may have cost something.
      await load();
      onCalled();
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const r = await call<{ keptIn: string }>("provider set-key", { key });
      setKey("");
      return `The key is kept in ${r.keptIn}.`;
    });
  const check = () =>
    run(async () => {
      const r = await call<{ ok: boolean; model: string }>("provider check", {});
      return r.ok ? `The key works: ${r.model} answered.` : "The model gave no answer.";
    });
  const remove = () =>
    run(async () => {
      setRemoving(false);
      await call("provider remove-key", {});
      return "The key is removed. Anything already sent cannot be recalled.";
    });
  const changeModel = async (to: string) => {
    setModelProblem(undefined);
    const was = model;
    setModel(to);
    try {
      await call("settings set", { name: "ask_model", value: to });
      void load();
    } catch (e) {
      setModel(was);
      setModelProblem(problemOf(e));
    }
  };

  return (
    <>
      <SettingSection id="key">
        <SettingRow
          id="api-key"
          stacked
          state={
            status
              ? status.keySet
                ? "A key is set."
                : "No key is set: Ask Pompom cannot reach Claude."
              : undefined
          }
        >
          {status ? (
            <>
              <form
                className="settings-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (key.trim()) void save();
                }}
              >
                <label className="settings-field">
                  <span>{status.keySet ? "Replace the key" : "Add a key"}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="sk-ant-…"
                    value={key}
                    onChange={(e) => setKey(e.currentTarget.value)}
                    disabled={busy}
                  />
                </label>
                <button type="submit" className="settings-button" disabled={busy || !key.trim()}>
                  <Marked text="Save key" />
                </button>
              </form>
              {status.keySet ? (
                <div className="settings-row">
                  <button type="button" className="settings-button" disabled={busy} onClick={check}>
                    <Marked text="Check key" />
                  </button>
                  {removing ? (
                    <span className="settings-confirm">
                      Remove the key? Ask Pompom stops until you add one.
                      <button type="button" className="settings-button danger" onClick={remove}>
                        Remove
                      </button>
                      <button
                        type="button"
                        className="settings-button"
                        onClick={() => setRemoving(false)}
                      >
                        Keep it
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="settings-button"
                      disabled={busy}
                      onClick={() => setRemoving(true)}
                    >
                      <Marked text="Remove key" />
                    </button>
                  )}
                </div>
              ) : null}
            </>
          ) : null}
          {note ? <p className="settings-note">{note}</p> : null}
          {problem ? <p className="edit-notice">{problem}</p> : null}
          {status?.keySet ? (
            // Where the key is used, said where it is saved (13 November 2026).
            <div className="settings-row settings-key-where">
              <p className="settings-note">{askWhere()}</p>
              <button type="button" className="settings-button" onClick={tryAsk}>
                Try Ask Pompom
              </button>
            </div>
          ) : null}
        </SettingRow>
      </SettingSection>
      <SettingSection id="answers">
        <SettingRow
          id="answer-model"
          // 12 November 2026: not on the row, but still written behind its "i".
          tip={
            status
              ? `Before answering, ${status.models.searches} turns your question into search words; it sees only the question, never your notes.`
              : undefined
          }
          control={
            model === undefined ? null : (
              <select
                className="settings-select"
                aria-labelledby="setting-answer-model-title"
                value={model}
                onChange={(e) => void changeModel(e.currentTarget.value)}
              >
                {ANSWER_MODELS.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )
          }
        >
          {modelProblem ? <p className="edit-notice">{modelProblem}</p> : null}
        </SettingRow>
      </SettingSection>
      <SettingSection id="cost">
        <SettingRow
          id="month-cost"
          control={
            status ? (
              <span className="settings-figure">{aboutDollars(status.month.costMicro)}</span>
            ) : null
          }
          state={
            status?.month.unknown
              ? `And ${status.month.unknown} ${status.month.unknown === 1 ? "call" : "calls"} whose cost is unknown.`
              : undefined
          }
        />
      </SettingSection>
    </>
  );
}

/**
 * Recent calls: everything Pompom sent over the internet, in Privacy (docs/settings-order-plan.md):
 * it answers "what has left this computer?". Reloads when the page's version moves or a call was made
 * from the key's buttons in Model (`called`).
 */
function CallsSection({ called, version }: { called: number; version: number }) {
  const [calls, setCalls] = useState<(Call | OutboundCall)[] | undefined>();
  const [callsIncomplete, setCallsIncomplete] = useState(false);
  const [cleared, setCleared] = useState(0);
  const [callsClearable, setCallsClearable] = useState(false);
  const [callsProblem, setCallsProblem] = useState<string | undefined>();
  const [callsOnly] = useState(newest);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloaded when a call was made, or cleared
  useEffect(() => {
    callsOnly(
      call<{ calls: (Call | OutboundCall)[]; incomplete?: boolean; clearable?: boolean }>(
        "calls list",
        { limit: 50 },
      ),
    ).then(
      (r) => {
        setCalls(r.calls);
        setCallsIncomplete(r.incomplete === true);
        setCallsClearable(r.clearable === true);
      },
      (e) => setCallsProblem(problemOf(e)),
    );
  }, [called, version, cleared]);
  const clearOutbound = () => {
    call("calls clear", {}).then(
      () => setCleared((n) => n + 1),
      (e) => setCallsProblem(problemOf(e)),
    );
  };
  return (
    <SettingSection id="calls">
      <SettingRow
        id="call-log"
        stacked
        state={calls?.length === 0 ? "No calls recorded." : undefined}
      >
        {calls?.length ? (
          <ul className="settings-calls">
            <ShowFive
              items={calls}
              render={(c) => {
                if ("kind" in c)
                  return (
                    <li key={c.id} className="settings-call">
                      <span className="settings-call-head">
                        <span>{when(c.at)}</span>
                        <span>{OUTBOUND_WHAT[c.what]}</span>
                        <span className="settings-call-model">{outboundSite(c)}</span>
                        <span className="settings-call-cost">
                          {c.requests} {c.requests === 1 ? "request" : "requests"}
                        </span>
                      </span>
                    </li>
                  );
                const notes = [...new Set((c.notes ?? []).map((n) => n.path))];
                return (
                  <li key={c.id} className="settings-call">
                    <span className="settings-call-head">
                      <span>{when(c.at)}</span>
                      <span>{PURPOSE[c.purpose] ?? c.purpose}</span>
                      <span className="settings-call-model">{c.model}</span>
                      <span>{c.state}</span>
                      <span className="settings-call-cost">{costOf(c)}</span>
                    </span>
                    {notes.length ? (
                      <span className="settings-call-notes">
                        {notes.map((p) => (
                          <a key={p} href={noteHref(p)}>
                            {p.replace(/\.md$/i, "")}
                          </a>
                        ))}
                      </span>
                    ) : null}
                  </li>
                );
              }}
            />
          </ul>
        ) : null}
        {callsClearable ? (
          <button
            type="button"
            className="settings-link-button settings-calls-clear"
            onClick={clearOutbound}
          >
            Clear web pages, updates and site icons
          </button>
        ) : null}
        {callsIncomplete ? (
          <p className="edit-notice">Some calls may be missing from this list.</p>
        ) : null}
        {callsProblem ? <p className="edit-notice">{callsProblem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Connected apps ———

/** A client's own line: its scope, last use, Private state with Hide them, and its calls. */
function ClientFacts({
  c,
  onChange,
  revoke,
}: {
  c: Client;
  onChange: () => void;
  /** Revoke for a program; a known app has Disconnect instead. */
  revoke: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [calls, setCalls] = useState<ClientCall[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const run = async (command: string, input: Record<string, unknown>) => {
    setProblem(undefined);
    try {
      await call(command, { id: c.id, ...input });
      setAsking(false);
      onChange();
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  const showCalls = async () => {
    try {
      setCalls(
        (await call<{ calls: ClientCall[] }>("client calls", { id: c.id, limit: 50 })).calls,
      );
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  return (
    <div className="settings-client">
      <span className="settings-call-head">
        <span>May {SCOPE[c.scope]}</span>
        <span>{c.lastUsed ? `Last used ${when(c.lastUsed)}` : "Not used yet"}</span>
      </span>
      <span className="settings-row">
        {c.private ? (
          <span className="settings-private-state">
            Sees Private notes ·{" "}
            <button
              type="button"
              className="settings-link-button"
              onClick={() => void run("client private", { on: false })}
            >
              Hide them
            </button>
          </span>
        ) : (
          <span className="settings-private-state">Private notes hidden</span>
        )}
        <button type="button" className="settings-button" onClick={() => void showCalls()}>
          Recent calls
        </button>
        {revoke ? (
          asking ? (
            <span className="settings-confirm">
              It loses access straight away. To use it again, connect it again.
              <button
                type="button"
                className="settings-button danger"
                onClick={() => void run("client revoke", {})}
              >
                Remove access
              </button>
              <button type="button" className="settings-button" onClick={() => setAsking(false)}>
                Keep it
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="settings-button danger"
              onClick={() => setAsking(true)}
            >
              Remove access
            </button>
          )
        ) : null}
      </span>
      {calls ? (
        calls.length ? (
          <ul className="settings-calls">
            <ShowFive
              items={calls}
              render={(x) => (
                <li key={`${x.at}-${x.command}-${x.outcome}`} className="settings-call-head">
                  <span>{when(x.at)}</span>
                  <span>{x.command}</span>
                  <span>{x.outcome}</span>
                </li>
              )}
            />
          </ul>
        ) : (
          <p className="settings-state">No calls yet.</p>
        )
      ) : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
    </div>
  );
}

const CONNECT_APPS = [
  ["claude-desktop", "Claude Desktop"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
] as const;

/**
 * A known app: Connect, or Disconnect whenever its settings hold Pompom's entry (even with no
 * approved client, its status unreadable, or access closed but the entry not yet removed).
 */
function AppRow({
  app,
  name,
  client,
  clients,
}: {
  app: string;
  name: string;
  client: Client | undefined;
  clients: Clients;
}) {
  const [connected, setConnected] = useState<boolean>();
  const [configured, setConfigured] = useState(false);
  const [available, setAvailable] = useState(true);
  // When the status cannot be read (the app's settings changed shape), Disconnect still closes access.
  const [unreadable, setUnreadable] = useState(false);
  /** Pompom disconnected it by itself, in these words: Connect makes it again in place. */
  const [cancelled, setCancelled] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const run = async (action: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await call<{
        connected: boolean;
        available?: boolean;
        clientId?: string;
        cancelled?: "browser" | "move";
        message: string;
      }>(`${app} ${action}`, {});
      setConnected(result.connected);
      setCancelled(result.cancelled ? result.message : undefined);
      setConfigured((result.connected || !!result.clientId) && !result.cancelled);
      setAvailable(result.available !== false);
      setUnreadable(false);
      setMessage(action === "status" && result.available !== false ? undefined : result.message);
      if (action !== "status") void clients.load();
    } catch (e) {
      // Access may still be open after a failed disconnect: keep Disconnect until status says otherwise.
      if (action !== "connect") setUnreadable(true);
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: each row has a fixed app
  useEffect(() => {
    void run("status");
  }, []);
  const entryLeft = configured && !connected;
  useSettingValues(app, [connected ? "connected" : undefined]);
  return (
    <SettingRow
      id={app}
      state={
        connected
          ? "Connected"
          : cancelled
            ? cancelled
            : entryLeft
              ? client?.state === "approved"
                ? "Connection needs attention"
                : "Disconnected, but the app still lists Pompom"
              : undefined
      }
      control={
        available || configured || unreadable ? (
          <button
            type="button"
            className="settings-button"
            disabled={busy || (connected === undefined && !unreadable)}
            onClick={() => void run(configured || unreadable ? "disconnect" : "connect")}
          >
            <Marked
              text={
                configured || unreadable
                  ? `Disconnect ${name}`
                  : cancelled
                    ? `Connect ${name} again`
                    : `Connect ${name}`
              }
            />
          </button>
        ) : null
      }
    >
      {client?.state === "approved" ? (
        <ClientFacts c={client} onChange={() => void clients.load()} revoke={false} />
      ) : null}
      {message ? (
        <p className="settings-state" role="status">
          {message}
        </p>
      ) : null}
      {problem ? (
        <p className="edit-notice" role="alert">
          {problem}{" "}
          <button
            type="button"
            className="settings-button"
            disabled={busy}
            onClick={() => void run("status")}
          >
            Try again
          </button>
        </p>
      ) : null}
    </SettingRow>
  );
}

function AppsSection({ clients }: { clients: Clients }) {
  const [problem, setProblem] = useState<string | undefined>();
  const list = clients.clients;
  const decide = async (
    id: string,
    command: "client approve" | "client deny",
    scope?: Client["scope"],
  ) => {
    setProblem(undefined);
    try {
      await call(command, { id, ...(scope ? { scope } : {}) });
      await clients.load();
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  // The newest approved client of each known app is the one its row shows.
  const ofApp = (app: string) =>
    list
      ?.filter((c) => c.app === app && c.state !== "revoked" && c.state !== "denied")
      .sort((a, b) => b.asked - a.asked)[0];
  const waiting = list?.filter((c) => c.state === "waiting") ?? [];
  // A client made for an app with no row now (Gemini CLI, before Antigravity took its place) is
  // listed as a program, so its access can still be removed here (Codex review, 28 November 2026).
  const programs =
    list?.filter((c) => c.state === "approved" && !CONNECT_APPS.some(([app]) => app === c.app)) ??
    [];
  useSettingValues(
    "programs",
    [...waiting, ...programs].map((c) => c.name),
  );
  return (
    <SettingSection id="apps-list">
      <p className="settings-help">
        A connected app can search and read your notes, and save new notes marked as its own. What
        you wrote stays as you wrote it. Private notes stay hidden unless you allow them under
        Privacy.
      </p>
      {CONNECT_APPS.map(([app, name]) => (
        <AppRow key={app} app={app} name={name} client={ofApp(app)} clients={clients} />
      ))}
      <SettingRow
        id="programs"
        stacked
        tip="Approving gives the program its own access, kept on this computer outside the vault, so nothing written to the vault or synced can widen it. To see them from the terminal: pompom client list."
        state={
          list && !waiting.length && !programs.length ? "No other program is connected." : undefined
        }
      >
        {waiting.length ? (
          <ul className="settings-calls">
            {waiting.map((c) => (
              <li
                key={c.id}
                className="settings-call settings-waiting"
                id={`setting-client-${c.id}`}
                tabIndex={-1}
              >
                <span>
                  <strong>{c.name}</strong> asks to {SCOPE[c.scope]}.
                </span>
                <span className="settings-row">
                  {c.scope === "append" ? (
                    <button
                      type="button"
                      className="settings-button"
                      onClick={() => void decide(c.id, "client approve", "append")}
                    >
                      Approve
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => void decide(c.id, "client approve", "read")}
                  >
                    {c.scope === "append" ? "Approve to read only" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="settings-button danger"
                    onClick={() => void decide(c.id, "client deny")}
                  >
                    Deny
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {programs.length ? (
          <ul className="settings-calls">
            {programs.map((c) => (
              <li key={c.id} className="settings-call">
                <strong>{c.name}</strong>
                <ClientFacts c={c} onChange={() => void clients.load()} revoke />
              </li>
            ))}
          </ul>
        ) : null}
        <p className="settings-help">
          To connect Claude Code or another program, run{" "}
          <code>pompom client connect --name "Claude Code"</code>, approve it here, then add what it
          prints to that program's MCP settings.
        </p>
        {(problem ?? clients.problem) ? (
          <p className="edit-notice">{problem ?? clients.problem}</p>
        ) : null}
      </SettingRow>
    </SettingSection>
  );
}

// ——— Your computer and About Pompom (General until 7 December 2026) ———

function NotificationsSection({ version, mac }: { version: number; mac: boolean }) {
  const [on, setOn] = useState<boolean | undefined>();
  /** The morning notice's time, or "off" (B4). */
  const [morning, setMorning] = useState<string | undefined>();
  const [morningAt, setMorningAt] = useState("09:00");
  // A time being typed: a reading of the file meanwhile (the echo of the switch's own write, say)
  // never puts the old time back under the fingers (cloud runs, 17-18 November 2026).
  const typingAt = useRef(false);
  const [said, setSaid] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [route, setRoute] = useState<{ route: string; notifier: string } | undefined>();
  const look = useCallback(
    () =>
      call<{ route: string; notifier: string }>("notifications route", {}).then(setRoute, () => {}),
    [],
  );
  const [remindersOnly] = useState(newest);
  // Read again when the vault changes: an edit to pompom.yaml shows here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again
  useEffect(() => {
    remindersOnly(call<{ notifications: "on" | "off"; morning?: string }>("reminders", {})).then(
      (r) => {
        setOn(r.notifications === "on");
        setMorning(r.morning ?? "09:00");
        // Off, the field goes, and with it any typing in it.
        if (!r.morning || r.morning === "off") typingAt.current = false;
        else if (!typingAt.current) setMorningAt(r.morning);
      },
      (e) => setProblem(problemOf(e)),
    );
    // Asked again a moment later too, and on coming back from System Settings: the notifier
    // answers once macOS has told it.
    void look();
    const t = setTimeout(look, 1500);
    window.addEventListener("focus", look);
    return () => {
      clearTimeout(t);
      window.removeEventListener("focus", look);
    };
  }, [look, version]);
  useSettingValues("notifications-switch", [on === undefined ? undefined : on ? "on" : "off"]);
  useSettingValues("morning-notice", [morning]);
  const changeMorning = async (to: string) => {
    setProblem(undefined);
    try {
      await call("settings set", { name: "morning_notice", value: to });
      void remindersOnly(Promise.resolve(undefined));
      setMorning(to);
      if (to !== "off") setMorningAt(to);
      else typingAt.current = false;
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  const change = async (to: boolean) => {
    setProblem(undefined);
    try {
      await call("settings set", { name: "notifications", value: to ? "on" : "off" });
      // The change counts as the newest answer: a read asked before it cannot put the old back.
      void remindersOnly(Promise.resolve(undefined));
      setOn(to);
    } catch (e) {
      setProblem(problemOf(e));
    }
  };
  const act = async (command: string, done?: string) => {
    setProblem(undefined);
    setSaid(undefined);
    setBusy(true);
    try {
      await call(command, {});
      if (done) setSaid(done);
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
      setTimeout(look, 1500);
    }
  };
  const openSettings = (
    <button
      type="button"
      className="settings-button"
      disabled={busy}
      onClick={() => void act("notifications settings")}
    >
      <Marked text="Open notification settings" />
    </button>
  );
  const test = (
    <button
      type="button"
      className="settings-button"
      disabled={busy}
      onClick={() =>
        void act(
          "notifications test",
          "Sent. If you did not see it, look in Notification Centre: Focus may be holding it there.",
        )
      }
    >
      <Marked text="Send a test notification" />
    </button>
  );
  // What the Mac does with reminders now, and the one thing that changes it.
  const state = !route
    ? null
    : route.route === "notifier"
      ? {
          text: "Reminders come from Pompom, with Done, a snooze and Tomorrow on each.",
          control: test,
        }
      : route.notifier === "denied"
        ? {
            text: "Pompom is turned off in the Mac's notification settings, so reminders show only in Pompom's bell.",
            control: openSettings,
          }
        : route.notifier === "absent"
          ? {
              text: "Reminders show on the Mac without Pompom's name or buttons. Install Pompom's notifier to add both; it takes a few seconds.",
              control: (
                <button
                  type="button"
                  className="settings-button"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      "notifier install",
                      "Installed. The Mac now asks whether Pompom may show notifications.",
                    )
                  }
                >
                  <Marked text={busy ? "Installing…" : "Install Pompom's notifier"} />
                </button>
              ),
            }
          : {
              text: "The Mac is asking whether Pompom may show notifications. Answer there, or choose Pompom in notification settings.",
              control: openSettings,
            };
  return (
    <SettingSection id="notifications">
      <SettingRow
        id="notifications-switch"
        control={
          <RowSwitch
            id="notifications-switch"
            checked={on ?? false}
            disabled={on === undefined}
            onChange={(to) => void change(to)}
          />
        }
      >
        <p className="settings-help">
          A task with a time, such as <code>- [ ] 09:30 Call the dentist</code>, reminds you at that
          time. A task in a Private note shows only "Reminder from Pompom".
        </p>
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
      <SettingRow
        id="morning-notice"
        control={
          <RowSwitch
            id="morning-notice"
            checked={morning !== undefined && morning !== "off"}
            disabled={morning === undefined}
            onChange={(to) => void changeMorning(to ? morningAt : "off")}
          />
        }
      >
        {morning !== undefined && morning !== "off" ? (
          <label className="settings-field settings-time">
            <span>At</span>
            <input
              type="time"
              step={60}
              max="17:59"
              value={morningAt}
              onChange={(e) => {
                typingAt.current = true;
                setMorningAt(e.currentTarget.value);
              }}
              onBlur={() => {
                typingAt.current = false;
                // A time not kept (empty, or 18:00 and after) goes back to the one in force.
                if (!/^(0\d|1[0-7]):[0-5]\d$/.test(morningAt)) {
                  if (morning && morning !== "off") setMorningAt(morning);
                } else if (morningAt !== morning) void changeMorning(morningAt);
              }}
            />
          </label>
        ) : null}
        <p className="settings-help">
          Such as "3 tasks today: Call the bank, Order the force sensor, and 1 more". A task in a
          Private note is counted, never named. Quiet hours and Focus hold it until they end; it is
          not sent after 18:00.
        </p>
      </SettingRow>
      {mac ? (
        <SettingRow id="notifier" state={state?.text} control={state?.control}>
          {said ? <p className="settings-state">{said}</p> : null}
        </SettingRow>
      ) : null}
    </SettingSection>
  );
}

interface TypeState {
  ext: string;
  type: string;
  pompom: boolean;
  app?: string;
  before?: string;
}
/**
 * Markdown files (docs/markdown-reader-step3-plan.md, "Settings: Markdown files"): Pompom as the
 * app the file manager opens them with, made only here and put back as easily; and every file and
 * folder Pompom may reach outside the vault, each closed in one click. On Linux as on a Mac (step
 * 4, part 5); on Windows, where only its own Settings may choose the default app, a button opens
 * Settings there and nothing is put back (part 4).
 */
function MarkdownFilesSection({ here }: { here: Here }) {
  const names = namesFor(here);
  const mac = here === "mac";
  const windows = here === "windows";
  const [types, setTypes] = useState<TypeState[] | undefined>();
  const [notReady, setNotReady] = useState<string | undefined>();
  const [busy, setBusy] = useState<"set" | "restore" | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const look = useCallback(
    () =>
      call<{ types: TypeState[]; notReady?: string }>("default-app status", {}).then(
        (r) => {
          setTypes(r.types);
          setNotReady(r.notReady);
        },
        (e) => setNotReady(problemOf(e)),
      ),
    [],
  );
  // Asked again on coming back to the tab: the user may have chosen another app in the file manager or
  // the desktop's settings meanwhile.
  useEffect(() => {
    void look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [look]);
  const md = types?.find((t) => t.ext === "md");
  const isDefault = md?.pompom === true;
  // Windows: its Settings was asked for. This line, or the one saying it could not be opened, goes
  // once the choice changes there, or it would go on asking for what the line above says is done.
  const [opening, setOpening] = useState(false);
  const choice = windows ? `${isDefault} ${md?.app ?? ""}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice changing is what clears it.
  useEffect(() => {
    setOpening(false);
    setProblem(undefined);
  }, [choice]);
  const replaced = md?.before ?? types?.find((t) => t.before)?.before;
  useSettingValues("default-app", [
    md ? (isDefault ? "Pompom" : md.app) : undefined,
    isDefault ? replaced : undefined,
  ]);
  const act = async (which: "set" | "restore") => {
    setProblem(undefined);
    setSaid(undefined);
    setOpening(false);
    setBusy(which);
    try {
      if (which === "set") {
        const r = await call<{ set: string[]; failed: string[]; settings?: true }>(
          "default-app set",
          {},
        );
        if (r.settings) setOpening(true);
        else if (r.failed.length)
          setSaid(
            mac
              ? "Some Markdown files still open in another app: macOS did not change them."
              : "Some Markdown files still open in another app: Pompom could not change the desktop's list of default apps.",
          );
      } else {
        const r = await call<{ types: Restored[] }>("default-app restore", {});
        setSaid(restoredLine(r.types, names));
      }
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(undefined);
      void look();
    }
  };
  const defaultState = notReady
    ? notReady
    : !md
      ? undefined
      : isDefault
        ? opensNowLine(types ?? [], !windows)
        : windows
          ? // A ProgId is no name to show ("Applications\notepad.exe", "AppX…").
            "Right now another app does."
          : md.app
            ? `Right now ${md.app} does.`
            : undefined;
  // Each kind of Markdown file is changed on its own: Use Pompom while any is still another app's,
  // Put back while Pompom has any with an app to give back.
  const anyOther = types?.some((t) => !t.pompom) === true;
  const putBack = replaced !== undefined && types?.some((t) => t.pompom && t.before) === true;
  // How many times macOS will ask to confirm, said before either button is pressed (finding 9).
  // Linux asks nothing: the change is Pompom's own write, at the user's click.
  const asks =
    mac && types && !notReady
      ? asksLine(
          anyOther ? asksToUse(types) : undefined,
          putBack ? asksToPutBack(types) : undefined,
        )
      : undefined;
  const defaultControl =
    notReady || !md ? undefined : windows ? (
      <button
        type="button"
        className={isDefault && !anyOther ? "settings-button" : "settings-button primary"}
        disabled={busy !== undefined}
        onClick={() => void act("set")}
      >
        <Marked text="Open Settings" />
      </button>
    ) : (
      <>
        {putBack ? (
          <button
            type="button"
            className="settings-button"
            disabled={busy !== undefined}
            onClick={() => void act("restore")}
          >
            <Marked text={busy === "restore" ? "Switching back…" : `Use ${replaced} again`} />
          </button>
        ) : null}
        {anyOther ? (
          <button
            type="button"
            className="settings-button primary"
            disabled={busy !== undefined}
            onClick={() => void act("set")}
          >
            <Marked text={busy === "set" ? (mac ? "Asking macOS…" : "Changing…") : "Use Pompom"} />
          </button>
        ) : null}
      </>
    );

  // The grants: read again whenever one is made, used or closed anywhere.
  const [grants, setGrants] = useState<OpenedGrantRow[] | undefined>();
  const [asking, setAsking] = useState<string | undefined>();
  const [closeProblem, setCloseProblem] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    let reads = 0;
    let shown = 0;
    const read = () => {
      const mine = ++reads;
      return call<{ grants: OpenedGrantRow[] }>("opened list", {}).then(
        (r) => {
          // The newest answer that came: a later read that failed takes nothing from this one.
          if (!live || mine < shown) return;
          shown = mine;
          setGrants(r.grants);
        },
        () => {},
      );
    };
    void read();
    const off = onChange((c) => {
      if (c.type === "opened" || (c.type === "changed" && c.all)) void read();
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  useSettingValues(
    "opened-grants",
    (grants ?? []).map((g) => g.name),
  );
  const close = async (g: OpenedGrantRow, earlier: "keep" | "forget") => {
    setCloseProblem(undefined);
    try {
      const r = await call<{ forgetFailed?: boolean; top?: string }>("opened close", {
        id: g.id,
        earlier,
      });
      forgetOpenedTargets(g.id);
      if (earlier === "forget") drafts.forgetGrant(g.id, r.top);
      setGrants((was) => was?.filter((x) => x.id !== g.id));
      setAsking(undefined);
      // Asked for and not done is said (Claude's review r2): the close itself stands.
      if (r.forgetFailed) setCloseProblem("Closed. Its earlier saves could not be forgotten.");
    } catch (e) {
      setCloseProblem(problemOf(e));
    }
  };
  // Close all (30 November 2026: "better provide the option to close them all"): one ask in
  // place, earlier saves kept as a single Close keeps them by default.
  const [askingAll, setAskingAll] = useState(false);
  // The ids listed when the ask opened: its count and what Close all closes, so a file opened while
  // it is up (the list is read again at once) is neither counted nor closed (Claude's review r2).
  const [askIds, setAskIds] = useState<string[]>([]);
  const [closingAll, setClosingAll] = useState(false);
  // The ask's focus goes to Cancel, the answer that loses nothing (as Desk's ask); after it, back to
  // Close all, or, once all are closed, to the row's own words (Claude's review).
  const closeAllCancel = useRef<HTMLButtonElement>(null);
  const closeAllButton = useRef<HTMLButtonElement>(null);
  const openedEmpty = useRef<HTMLParagraphElement>(null);
  const openedList = useRef<HTMLUListElement>(null);
  // Where focus goes once the ask is gone: chosen from what is on the page then (Claude's review r2),
  // Close all while two or more are listed, the list while one is, the row's own words once none are.
  const focusAfter = useRef(false);
  useEffect(() => {
    if (askingAll) closeAllCancel.current?.focus();
  }, [askingAll]);
  const count = grants?.length ?? 0;
  useLayoutEffect(() => {
    if (askingAll || !focusAfter.current) return;
    focusAfter.current = false;
    const to =
      count >= 2 ? closeAllButton.current : count === 1 ? openedList.current : openedEmpty.current;
    to?.focus();
  });
  const endAsk = () => {
    focusAfter.current = true;
    setAskingAll(false);
  };
  const listed = new Set((grants ?? []).map((g) => g.id));
  const askCount = askIds.filter((id) => listed.has(id)).length;
  // Fewer than two of those asked about left (closed one by one, or elsewhere): the ask goes, and
  // never comes back unasked.
  useEffect(() => {
    if (askingAll && !closingAll && askCount < 2) endAsk();
  });
  const closeAll = async () => {
    if (closingAll) return;
    setCloseProblem(undefined);
    setClosingAll(true);
    // Only the ones the question counted: one opened while it was up stays open.
    const shown = askIds.filter((id) => listed.has(id));
    try {
      const r = await call<{ ids: string[]; failed?: string[] }>("opened close", {
        all: true,
        only: shown,
        earlier: "keep",
      });
      for (const id of r.ids) forgetOpenedTargets(id);
      const gone = new Set(r.ids);
      setGrants((was) => was?.filter((x) => !gone.has(x.id)));
      setAsking(undefined);
      if (r.failed?.length) {
        const n = r.failed.length;
        setCloseProblem(
          r.ids.length === 0
            ? "None could be closed."
            : `${r.ids.length.toLocaleString("en-GB")} closed; ${n === 1 ? "one" : n.toLocaleString("en-GB")} could not be closed.`,
        );
      }
      endAsk();
    } catch (e) {
      setCloseProblem(problemOf(e));
      // Show what the server holds now.
      void call<{ grants: OpenedGrantRow[] }>("opened list", {}).then(
        (r) => setGrants(r.grants),
        () => {},
      );
    } finally {
      setClosingAll(false);
    }
  };
  return (
    <SettingSection id="markdown-files">
      <SettingRow id="default-app" state={defaultState} control={defaultControl}>
        {windows && !notReady ? (
          <p className="settings-help">
            {isDefault && !anyOther
              ? "To use another app, choose it in Settings."
              : "Windows lets only you choose the app for Markdown files, in its own Settings."}
          </p>
        ) : null}
        {!windows && isDefault && !anyOther && !replaced ? (
          <p className="settings-help">
            No app opened them before Pompom. To choose another, {names.chooseApp}.
          </p>
        ) : null}
        {asks ? <p className="settings-help">{asks}</p> : null}
        {opening ? (
          <p className="settings-state">
            {openingWindowsSettings(isDefault && !anyOther ? "another app" : "Pompom")}
          </p>
        ) : null}
        {said ? <p className="settings-state">{said}</p> : null}
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
      <SettingRow
        id="opened-grants"
        stacked
        state={
          grants === undefined || count === 0
            ? undefined
            : count === 1
              ? "One is open."
              : `${count.toLocaleString("en-GB")} are open.`
        }
      >
        {grants === undefined ? null : count === 0 ? (
          <p className="settings-state" ref={openedEmpty} tabIndex={-1}>
            {`Files you open from ${names.fileManager} or with ${names.openRow} are listed here.`}
          </p>
        ) : (
          <ul className="settings-words settings-opened" ref={openedList} tabIndex={-1}>
            <ShowFive
              items={grants}
              render={(g) => (
                <li key={g.id}>
                  <a className="settings-opened-name" href={openedHref(g.id)}>
                    <span>
                      <Marked text={g.name} />
                    </span>
                    <span className="settings-opened-where">
                      {g.kind === "folder" ? "Folder · " : ""}
                      {g.where}
                      {g.readOnly ? " · Read only" : ""}
                    </span>
                  </a>
                  {asking === g.id ? (
                    <fieldset className="settings-opened-ask" aria-label={`Close ${g.name}`}>
                      <span>Keep its earlier saves for seven days?</span>
                      <button
                        type="button"
                        className="settings-word-remove"
                        onClick={() => void close(g, "keep")}
                      >
                        Keep them
                      </button>
                      <button
                        type="button"
                        className="settings-word-remove"
                        onClick={() => void close(g, "forget")}
                      >
                        Forget them
                      </button>
                      <button
                        type="button"
                        className="settings-word-remove"
                        onClick={() => setAsking(undefined)}
                      >
                        Cancel
                      </button>
                    </fieldset>
                  ) : (
                    <button
                      type="button"
                      className="settings-word-remove"
                      aria-label={`Close ${g.name}`}
                      aria-disabled={closingAll}
                      onClick={() => {
                        // Not while Close all is closing them (Claude's review r2).
                        if (closingAll) return;
                        setAskingAll(false);
                        setAsking(g.id);
                      }}
                    >
                      Close
                    </button>
                  )}
                </li>
              )}
            />
          </ul>
        )}
        {count >= 2 ? (
          askingAll ? (
            <fieldset
              className="settings-confirm settings-opened-all"
              aria-label="Close all"
              aria-describedby="settings-opened-all-ask"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  // Escape is Cancel, so not while closing either (Claude's review r2).
                  if (!closingAll) endAsk();
                }
              }}
            >
              <span id="settings-opened-all-ask">{`Close all ${askCount.toLocaleString("en-GB")}? Pompom can open none of them until you open each again.`}</span>
              <button
                type="button"
                className="settings-button danger"
                aria-describedby="settings-opened-all-ask"
                aria-disabled={closingAll}
                onClick={() => void closeAll()}
              >
                {closingAll ? "Closing…" : "Close all"}
              </button>
              <button
                ref={closeAllCancel}
                type="button"
                className="settings-button"
                aria-describedby="settings-opened-all-ask"
                aria-disabled={closingAll}
                onClick={() => {
                  if (!closingAll) endAsk();
                }}
              >
                Cancel
              </button>
            </fieldset>
          ) : (
            <div className="settings-opened-all">
              <button
                ref={closeAllButton}
                type="button"
                className="settings-button"
                onClick={() => {
                  setAsking(undefined);
                  setAskIds((grants ?? []).map((g) => g.id));
                  setAskingAll(true);
                }}
              >
                Close all
              </button>
            </div>
          )
        ) : null}
        {closeProblem ? (
          <p className="edit-notice" role="status">
            {closeProblem}
          </p>
        ) : null}
      </SettingRow>
    </SettingSection>
  );
}

interface UpdateStatus {
  updates: boolean;
  own: boolean;
  version: string;
  host?: string;
  said?: string;
  checked?: number;
}

/**
 * Apply a place again whenever the page changes height, until you scroll yourself, go somewhere
 * else (the browser's own Back sends the page no key or click) or 2.5 s pass.
 */
function holdAsPageGrows(apply: () => void) {
  const page = document.querySelector(".settings-page");
  if (!page || typeof ResizeObserver !== "function") return;
  const events = ["wheel", "keydown", "touchstart", "mousedown", "popstate", "hashchange"];
  const hold = new ResizeObserver(() => {
    if (page.isConnected) apply();
    else stop();
  });
  hold.observe(page);
  function stop() {
    hold.disconnect();
    for (const t of events) window.removeEventListener(t, stop, true);
  }
  for (const t of events) window.addEventListener(t, stop, true);
  setTimeout(stop, 2500);
}

function UpdatesSection({
  status,
  setStatus,
}: {
  status: UpdateStatus;
  setStatus: (s: UpdateStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  useSettingValues("keep-updated", [status.updates ? "on" : "off"]);
  const change = async (on: boolean) => {
    setBusy(true);
    setProblem(undefined);
    try {
      setStatus(await call<UpdateStatus>("update set", { on }));
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingSection id="updates">
      <SettingRow
        id="keep-updated"
        lineInTip
        control={
          <RowSwitch
            id="keep-updated"
            checked={status.updates}
            disabled={busy}
            onChange={(to) => void change(to)}
          />
        }
        state={
          status.said ? (
            <span role="status">
              {status.said}
              {status.checked
                ? ` Checked ${new Date(status.checked).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.`
                : ""}
            </span>
          ) : undefined
        }
      >
        <p className="settings-help">
          Pompom updates when your notes are saved and you are not typing. Updates never change your
          notes.
        </p>
        {problem ? <p className="edit-notice">{problem}</p> : null}
      </SettingRow>
    </SettingSection>
  );
}

interface DoctorCheck {
  id: string;
  state: string;
  facts: Record<string, string | number | boolean>;
}

/** The example notes a new vault starts with: Remove the examples (docs/examples-day0-plan.md). */
function ExamplesSection({ version }: { version: number }) {
  return (
    <SettingSection id="examples">
      <ExamplesSettings
        version={version}
        row={({ state, control, more }) => (
          <SettingRow id="examples-remove" state={state} control={control}>
            {more}
          </SettingRow>
        )}
      />
    </SettingSection>
  );
}

/**
 * Feedback: a report of this setup that holds no note text, names or paths (`doctor --public`),
 * shown before it is copied, and the form to paste it into. Nothing is sent from here.
 */
function FeedbackSection() {
  const [report, setReport] = useState<string | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  const text = useRef<HTMLTextAreaElement>(null);

  const make = async () => {
    setSaid(undefined);
    try {
      const r = await call<{ checks: DoctorCheck[] }>("doctor", { public: true });
      const lines = r.checks.map(
        (c) =>
          `${c.id}: ${c.state}${Object.entries(c.facts)
            .map(([k, v]) => ` ${k}=${v}`)
            .join("")}`,
      );
      return [...lines, `browser: ${navigator.userAgent}`].join("\n");
    } catch (e) {
      setSaid(problemOf(e));
      return undefined;
    }
  };

  const copy = async () => {
    const r = report ?? (await make());
    if (r === undefined) return;
    setReport(r);
    try {
      await navigator.clipboard.writeText(r);
      setSaid(
        form
          ? "Copied. Paste it into the form."
          : "Copied. Paste it into an issue on GitHub, with what you found.",
      );
    } catch {
      // No clipboard here: the report is shown, selected, to copy by hand.
      requestAnimationFrame(() => text.current?.select());
      setSaid("Select the report below and copy it.");
    }
  };

  const form = isFormAddress(FEEDBACK_FORM) ? FEEDBACK_FORM : undefined;
  return (
    <SettingSection id="feedback">
      <SettingRow id="feedback-report" stacked>
        <p className="settings-help">
          Pompom sends nothing by itself.{" "}
          {form
            ? "To tell us something, copy a report about this setup and paste it into the feedback form with what you found."
            : "A report about this setup helps when something goes wrong: copy it, and paste it into an issue at github.com/withpompom/pompom with what you found."}
        </p>
        <div className="settings-row">
          <button type="button" className="settings-button" onClick={() => void copy()}>
            <Marked text="Copy report" />
          </button>
          {form ? (
            <a className="settings-button" href={form} target="_blank" rel="noopener noreferrer">
              <Marked text="Open the feedback form" />
            </a>
          ) : null}
          {said ? <span className="settings-note">{said}</span> : null}
        </div>
        {report !== undefined ? (
          <details className="settings-report" open>
            <summary>What the report holds</summary>
            <textarea ref={text} readOnly value={report} rows={8} aria-label="The report" />
          </details>
        ) : null}
      </SettingRow>
    </SettingSection>
  );
}

function VersionSection({ version }: { version: string | undefined }) {
  useSettingValues("version-number", [version]);
  return (
    <SettingSection id="version">
      <SettingRow
        id="version-number"
        control={version ? <span className="settings-figure">Pompom {version}</span> : null}
      />
    </SettingSection>
  );
}

// ——— Needs you, and the page ———

/** A problem's row, when it names one setting of pompom.yaml. */
const rowOfProblem = (problem: string): string | undefined => {
  const name = /^"([a-z_]+)" makes no sense/.exec(problem)?.[1];
  if (!name) return undefined;
  return CATALOGUE_FILE_ROWS.get(name);
};
const CATALOGUE_FILE_ROWS = new Map(
  CATALOGUE.flatMap((e) => {
    const m = /^pompom\.yaml · ([a-z_]+)$/.exec(e.keptIn ?? "");
    return m?.[1] && e.kind === "row" ? [[m[1], e.id] as const] : [];
  }),
);

/** Whether pompom.yaml is there to show on disk: every problem but its missing one. */
const fileIsThere = (problems: string[]) =>
  !problems.some((p) => /^pompom\.yaml is missing/.test(p));

function NeedsYou({
  shown,
  clients,
  onChanged,
  found = false,
}: {
  shown: Shown | undefined;
  clients: Clients;
  onChanged: () => void;
  /** Settings' Find named it: shown even when empty, to say so. */
  found?: boolean;
}) {
  const waiting = clients.clients?.filter((c) => c.state === "waiting") ?? [];
  const problems = shown?.problems ?? [];
  const [revealProblem, setRevealProblem] = useState<string | undefined>();
  const [safeAddress] = useSafeAddress();
  // What a reveal said belongs to the problems it was asked for: gone when they change.
  const said = problems.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared on a change of problems
  useEffect(() => setRevealProblem(undefined), [said]);
  const reveal = async () => {
    setRevealProblem(undefined);
    try {
      await revealOnDisk("pompom.yaml");
    } catch (e) {
      setRevealProblem(e instanceof Error ? e.message : String(e));
    }
  };
  const guidelinesMissing = shown?.guidelines !== undefined && shown.guidelines !== "here";
  if (!waiting.length && !problems.length && !safeAddress?.offer && !guidelinesMissing)
    return found ? (
      <section id="setting-needs" className="settings-needs" tabIndex={-1}>
        <p>Nothing needs you now.</p>
      </section>
    ) : null;
  return (
    <section
      id="setting-needs"
      className="settings-needs"
      aria-labelledby="settings-needs-heading"
      tabIndex={-1}
    >
      <h2 id="settings-needs-heading">Needs you</h2>
      <ul>
        <SafeAddressNeed offered={safeAddress} />
        <GuidelinesNeed state={shown?.guidelines} onChanged={onChanged} />
        {waiting.map((c) => (
          <li key={c.id} id={`needs-program-${c.id}`}>
            <span>
              {c.name} asks to {SCOPE[c.scope]}
            </span>
            {" · "}
            <a href="#/settings/programs">Review</a>
          </li>
        ))}
        {problems.length ? (
          <li className="settings-needs-file" id="needs-settings-file">
            <span>
              A setting in <code>pompom.yaml</code> has a mistake. Pompom uses the usual value until
              it is fixed.
            </span>
            <ul aria-label="Problems in pompom.yaml">
              {problems.map((p) => {
                const row = rowOfProblem(p);
                // A problem with the whole file, or a setting with no row, is fixed in the file:
                // the first such problem offers to show it on disk.
                const opens =
                  !row && fileIsThere(problems) && p === problems.find((q) => !rowOfProblem(q));
                return (
                  <li key={p} className="edit-notice">
                    {p}
                    {row ? (
                      <>
                        {" "}
                        <a href={`#/settings/${row}`}>Go to the setting</a>
                      </>
                    ) : null}
                    {opens ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="settings-needs-reveal"
                          onClick={() => void reveal()}
                        >
                          {IS_MAC ? "Show pompom.yaml in Finder" : "Show pompom.yaml in its folder"}
                        </button>
                        {revealProblem ? <span> {revealProblem}</span> : null}
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** A group: its title, and its sections; hidden while a search leaves nothing in it. */
function Group({ id, children }: { id: GroupId; children: ReactNode }) {
  const finder = useFinder();
  const g = GROUPS.find((x) => x.id === id);
  const hidden = finder.active && !sectionsOf(id).some((s) => finder.sections.has(s.id));
  return (
    <section
      className="settings-group"
      id={`setting-group-${id}`}
      aria-labelledby={`setting-group-${id}-heading`}
      hidden={hidden}
    >
      <h2 id={`setting-group-${id}-heading`}>
        <Marked text={g?.title ?? id} />
      </h2>
      {children}
    </section>
  );
}

/**
 * Where the settings live: Pompom's own file has no row in Files, so this line names it and shows it
 * (29 November 2026, through Desk: "Made by Pompom" goes).
 */
function SettingsKept() {
  const [problem, setProblem] = useState<string>();
  return (
    <p className="settings-kept">
      Your settings are kept in <code>pompom.yaml</code>, a plain file at the top of your vault.{" "}
      <button
        type="button"
        className="text-button"
        onClick={() => {
          setProblem(undefined);
          revealOnDisk("pompom.yaml").catch((e) =>
            setProblem(e instanceof Error ? e.message : String(e)),
          );
        }}
      >
        {IS_MAC ? "Show it in Finder" : "Show it in its folder"}
      </button>
      {problem ? <span role="alert"> {problem}</span> : null}
    </p>
  );
}

const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const HERE = NAMES.here;

/** The page's own place in the browser's history, so Back restores it with the search's words. */
interface Kept {
  y: number;
  q: string;
}
const keptHere = (): Kept | undefined => {
  const k = (history.state as { settings?: Kept } | null)?.settings;
  return k && typeof k.y === "number" && typeof k.q === "string" ? k : undefined;
};
const keep = (k: Kept) => {
  try {
    history.replaceState({ ...(history.state ?? {}), settings: k }, "");
  } catch {
    // A browser that refuses: Back then opens the page at its top.
  }
};

/** A control to give the focus to in a row: never its small "i". */
const CONTROL =
  "input:not([disabled]), select:not([disabled]), textarea, button:not([disabled]):not(.settings-where-toggle), a[href]";

/** Whether the focus is in a field where `/` is typed, not a key for search. */
const typingIn = (el: Element | null) =>
  !!el &&
  (el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement &&
      !["checkbox", "radio", "button", "submit", "reset"].includes(el.type)) ||
    (el as HTMLElement).isContentEditable);

const THEME_SHORT: Record<string, string> = {
  "Follow the computer": "auto",
  Light: "light",
  Dark: "dark",
};

export function SettingsPage({ version = 0, target }: { version?: number; target?: string }) {
  // Read again after the Needs you row changed something itself.
  const [again, setAgain] = useState(0);
  // A call made from the key's buttons in Model: Recent calls, in Privacy, reads its list again.
  const [called, setCalled] = useState(0);
  const shown = useShown(version, again);
  const clients = useClients();
  const spellOn = usePiece("spelling");
  const atHandOn = usePiece("at-hand");
  const openedOn = usePiece("opened-files");
  const captureOn = usePiece("capture");
  const meaningOn = usePiece("search-meaning");
  const dockAppOn = usePiece("dock-app");
  const examplesRemoveOn = usePiece("examples-remove");
  const [update, setUpdate] = useState<UpdateStatus | undefined>();
  // What is in the field, and what search uses: the same, except while an input method composes.
  const [raw, setRaw] = useState(() => (cameBack() ? (keptHere()?.q ?? "") : ""));
  const [query, setQuery] = useState(raw);
  const composing = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  /** Where the page was when a search began: Escape goes back there. */
  const before = useRef<number | undefined>(undefined);
  // Where the page was when `/` or the find key took the focus, which can itself scroll the page
  // to show the field: the place to come back to, kept until the first letter.
  const fromKey = useRef<number | undefined>(undefined);
  // Values each section has loaded, by row id, for search to match as shown.
  const [values, setValues] = useState<Record<string, string[]>>({});
  const [dictionary, setDictionary] = useState<string[]>([]);
  const [dictionaryOnly] = useState(newest);
  useEffect(() => {
    document.title = "Settings · Pompom";
  }, []);
  useEffect(() => {
    call<UpdateStatus>("update status", {}).then(setUpdate, () => setUpdate(undefined));
  }, []);
  // Your dictionary's words, for search on this page only.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again
  useEffect(() => {
    if (!spellOn) return;
    dictionaryOnly(call<{ words: string[] }>("spell dictionary", {})).then(
      (r) => setDictionary(r.words),
      () => {},
    );
    return onChange((c) => {
      if (c.type === "changed")
        void dictionaryOnly(call<{ words: string[] }>("spell dictionary", {})).then(
          (r) => setDictionary(r.words),
          () => {},
        );
    });
  }, [spellOn, version]);
  const here = useMemo(
    () => ({
      pieces: {
        spelling: spellOn,
        "opened-files": openedOn,
        capture: captureOn,
        "at-hand": atHandOn,
        "search-meaning": meaningOn,
        "dock-app": dockAppOn,
        "examples-remove": examplesRemoveOn,
      },
      mac: IS_MAC,
      ownInstall: update?.own === true,
    }),
    [spellOn, openedOn, captureOn, atHandOn, meaningOn, dockAppOn, examplesRemoveOn, update?.own],
  );
  const isHere = useCallback((e: SettingEntry) => present(e, here), [here]);
  const putValues = useCallback((id: string, v: string[]) => {
    setValues((was) => {
      const old = was[id];
      if (old && old.length === v.length && old.every((x, i) => x === v[i])) return was;
      return { ...was, [id]: v };
    });
  }, []);
  const found = useMemo(() => {
    const extra: Record<string, Extra> = {};
    for (const [id, v] of Object.entries(values)) extra[id] = { values: v };
    extra["dictionary-words"] = { ...extra["dictionary-words"], dictionary };
    return searchSettings(query, { present: isHere, extra });
  }, [query, values, dictionary, isHere]);
  const active = found.parts.length > 0;
  const finder: Finder = useMemo(
    () => ({
      active,
      parts: found.parts,
      rows: new Set(found.rows.map((r) => r.id)),
      sections: new Set(found.sections),
      dictionary: found.rows.flatMap((r) => r.dictionary ?? []),
      values: putValues,
    }),
    [active, found, putValues],
  );
  const nothing = active && !found.rows.length && !found.needs;
  const absent = nothing ? absentMatch(query, isHere) : undefined;

  // The mascot, tinkering here, turns curious while nothing matches.
  useEffect(() => {
    signal({ settingsNothing: nothing && !absent });
    return () => signal({ settingsNothing: false });
  }, [nothing, absent]);

  // How many, said to a screen reader once typing pauses.
  const [said, setSaid] = useState("");
  useEffect(() => {
    const t = setTimeout(
      () =>
        setSaid(
          active ? (found.rows.length === 1 ? "1 setting" : `${found.rows.length} settings`) : "",
        ),
      500,
    );
    return () => clearTimeout(t);
  }, [active, found.rows.length]);

  const search = (v: string) => {
    if (!query.trim() && v.trim()) {
      before.current = fromKey.current ?? window.scrollY;
      fromKey.current = undefined;
    }
    setQuery(v);
  };

  // Where the page is and what search holds, kept with this place in history for Back.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(t);
      t = setTimeout(() => keep({ y: window.scrollY, q: raw }), 150);
    };
    save();
    window.addEventListener("scroll", save, { passive: true });
    return () => {
      clearTimeout(t);
      window.removeEventListener("scroll", save);
    };
  }, [raw]);

  // Arriving: Back restores the place and the words; an address lands on its row and marks it.
  const land = useCallback(
    (id: string, focus: boolean) => {
      let tries = 0;
      const go = () => {
        const el = document.getElementById(`setting-${id}`);
        // A row drawn after its answer comes (Updates, a known app) is waited for, up to 4 s.
        if (!el || el.hidden || el.offsetParent === null) {
          if (tries++ < 240) requestAnimationFrame(go);
          return;
        }
        el.scrollIntoView({ block: "start" });
        // Sections above it may still be loading: it is kept in view as they grow.
        holdAsPageGrows(() => el.scrollIntoView({ block: "start" }));
        el.classList.remove("is-landed");
        void el.offsetWidth;
        el.classList.add("is-landed");
        setTimeout(() => el.classList.remove("is-landed"), 1600);
        // Needs you's link (Today's card, the bar) takes the focus to the strip itself, where its
        // rows can be read in turn.
        if (id === "needs") el.focus({ preventScroll: true });
        else if (focus) {
          const control = el.querySelector<HTMLElement>(CONTROL);
          (control ?? el).focus({ preventScroll: true });
        }
      };
      // A row the search has hidden: the words give way to the address.
      if (query && !finder.rows.has(id) && !finder.sections.has(id)) {
        setRaw("");
        setQuery("");
      }
      requestAnimationFrame(go);
    },
    [query, finder],
  );
  const landRef = useRef(land);
  landRef.current = land;
  useEffect(() => {
    const kept = cameBack() ? keptHere() : undefined;
    if (kept) {
      setRaw(kept.q);
      setQuery(kept.q);
      let tries = 0;
      const back = () => {
        if (document.documentElement.scrollHeight - window.innerHeight >= kept.y || tries++ > 60)
          window.scrollTo(0, kept.y);
        else requestAnimationFrame(back);
      };
      requestAnimationFrame(back);
      return;
    }
    if (target) landRef.current(target, takePendingFocus(target));
  }, [target]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; focus: boolean }>).detail;
      landRef.current(d.id, d.focus);
    };
    window.addEventListener(SETTINGS_LAND, on);
    return () => window.removeEventListener(SETTINGS_LAND, on);
  }, []);

  // `/` and Cmd-F put the focus in the field, as they open find in a note, except while typing.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const mod = IS_MAC ? e.metaKey : e.ctrlKey;
      const find = mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
      const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!find && !slash) return;
      if (document.querySelector(".bar-panel")) return;
      if (typingIn(document.activeElement) && document.activeElement !== field.current) return;
      if (find && document.activeElement === field.current) return;
      e.preventDefault();
      if (document.activeElement !== field.current) fromKey.current = window.scrollY;
      field.current?.focus();
      field.current?.select();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // Down from the field walks the matches; Return on a match puts the focus on its control.
  /** The matches: the best first, then the rest in the page's order, as Down walks them. */
  const matchRows = () => {
    const els = found.rows
      .map((r) => document.getElementById(`setting-${r.id}`))
      .filter((el): el is HTMLElement => !!el && !el.hidden);
    const [first, ...rest] = els;
    rest.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return first ? [first, ...rest.filter((el) => el !== first)] : [];
  };
  const fieldKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      setRaw("");
      setQuery("");
      const y = before.current;
      before.current = undefined;
      fromKey.current = undefined;
      if (y !== undefined)
        requestAnimationFrame(() => {
          window.scrollTo(0, y);
          // The rows come back over more than one frame, and the browser moves the page to keep
          // what is on screen steady as they do (Windows: 100 px out).
          holdAsPageGrows(() => window.scrollTo(0, y));
        });
      return;
    }
    if (e.key === "Enter" && found.rows[0]) {
      e.preventDefault();
      const first = matchRows()[0];
      const control = first?.querySelector<HTMLElement>(CONTROL);
      first?.scrollIntoView({ block: "center" });
      (control ?? first)?.focus({ preventScroll: true });
      return;
    }
    if (e.key === "ArrowDown" && found.rows[0]) {
      e.preventDefault();
      const first = matchRows()[0];
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ block: "center" });
    }
  };
  const pageKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const row = e.target as HTMLElement;
    if (!active || !row.classList?.contains("settings-item")) return;
    const rows = matchRows();
    const i = rows.indexOf(row);
    if (i < 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? rows[i + 1] : i === 0 ? undefined : rows[i - 1];
      if (next) {
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "center" });
      } else if (e.key === "ArrowUp") field.current?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      row.querySelector<HTMLElement>(CONTROL)?.focus();
    }
  };

  // Contents' quiet states, from the values the rows show.
  const quiet = useMemo(() => {
    const first = (id: string) => values[id]?.[0];
    const tags = shown?.settings.private_tags.length ?? 0;
    const approved = clients.clients?.filter((c) => c.state === "approved") ?? [];
    const seeing =
      (first("terminal-private") === "on" ? 1 : 0) + approved.filter((c) => c.private).length;
    const q: Record<string, string> = {};
    const theme = first("theme");
    if (theme) q.appearance = THEME_SHORT[theme] ?? theme;
    if (first("check-spelling")) q.spelling = first("check-spelling") as string;
    if (spellOn) q.dictionary = dictionary.length === 1 ? "1 word" : `${dictionary.length} words`;
    if (shown) q["private-tags"] = tags === 0 ? "none" : tags === 1 ? "1 tag" : `${tags} tags`;
    if (first("terminal-private")) q["private-access"] = seeing ? `${seeing} may` : "none";
    if (first("api-key")) q.key = first("api-key") as string;
    const model = values["answer-model"]?.[1];
    if (model) q.answers = model.replace(/^Claude /, "").replace(/ \(.*$/, "");
    if (first("month-cost")) q.cost = first("month-cost") as string;
    if (clients.clients) q["apps-list"] = `${approved.length} connected`;
    if (first("notifications-switch")) q.notifications = first("notifications-switch") as string;
    if (first("at-hand-remember")) q.remembered = first("at-hand-remember") as string;
    if (first("screenshots-to-cloud"))
      q.screenshots = first("screenshots-to-cloud") === "on" ? "on" : "off";
    if (first("captures-copy")) q.captures = first("captures-copy") === "on" ? "copied" : "saved";
    if (first("keep-updated")) q.updates = first("keep-updated") === "on" ? "on" : "off";
    if (update?.version) q.version = update.version;
    return q;
  }, [values, shown, clients.clients, dictionary, spellOn, update?.version]);
  const waiting = useMemo(() => {
    const g = new Set<GroupId>();
    if (clients.clients?.some((c) => c.state === "waiting")) g.add("apps");
    for (const p of shown?.problems ?? []) {
      const row = rowOfProblem(p);
      const group = row ? CATALOGUE.find((e) => e.id === row)?.group : undefined;
      if (group) g.add(group);
    }
    return g;
  }, [clients.clients, shown]);

  return (
    <FinderContext.Provider value={finder}>
      <SettingsContents present={isHere} quiet={quiet} waiting={waiting} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrows walk the rows search found */}
      <div className="settings-page" onKeyDown={pageKey}>
        <h1>Settings</h1>
        <SettingsKept />
        <search className="settings-find">
          <svg
            className="settings-find-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="5" />
            <path d="m11 11 3.5 3.5" />
          </svg>
          <input
            ref={field}
            type="search"
            className="settings-find-input"
            aria-label="Find a setting"
            placeholder="Find a setting: dark, spelling, private"
            value={raw}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setRaw(e.currentTarget.value);
              // Waits while an input method is composing: it applies on the composition's end.
              if (!composing.current && !(e.nativeEvent as InputEvent).isComposing)
                search(e.currentTarget.value);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              search((e.target as HTMLInputElement).value);
            }}
            onKeyDown={fieldKey}
            onBlur={() => {
              fromKey.current = undefined;
            }}
          />
          {active ? (
            <span
              className="settings-find-count"
              aria-hidden="true"
              {...countMark("settings-found")}
            >
              {found.rows.length === 1 ? "1 setting" : `${found.rows.length} settings`}
            </span>
          ) : null}
          <span className="visually-hidden" aria-live="polite">
            {said}
          </span>
        </search>
        {nothing ? (
          <div className="settings-nothing">
            {absent ? (
              <p>{absent}</p>
            ) : (
              <>
                <p>
                  No setting matches <em>{query.trim()}</em>.
                </p>
                <p>
                  <button
                    type="button"
                    className="settings-link-button"
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent("pompom-search", { detail: { words: query.trim() } }),
                      )
                    }
                  >
                    Search your notes for <em>{query.trim()}</em>
                  </button>
                </p>
              </>
            )}
          </div>
        ) : null}
        {/* Settings' Find keeps the strip on screen when its words name it. */}
        {active && !found.needs ? null : (
          <NeedsYou
            shown={shown}
            clients={clients}
            found={active}
            onChanged={() => {
              setAgain((n) => n + 1);
              askNeedsAgain();
            }}
          />
        )}
        <Group id="writing">
          <AppearanceSection />
          {spellOn ? <SpellingSections version={version} /> : null}
        </Group>
        <Group id="privacy">
          <PrivateTagsSection shown={shown} />
          <PrivateAccessSection clients={clients} />
          {captureOn ? <ScreenshotsSection shown={shown} /> : null}
          <PictureReaderSection />
          {atHandOn ? <RememberedSection shown={shown} /> : null}
          <CallsSection called={called} version={version} />
        </Group>
        <Group id="model">
          <ModelSections shown={shown} onCalled={() => setCalled((n) => n + 1)} />
          {meaningOn ? <MeaningSection /> : null}
        </Group>
        <Group id="apps">
          <AppsSection clients={clients} />
        </Group>
        <Group id="bringing-in">
          <SettingSection id="import">
            <SettingRow id="import-notes" stacked>
              <MoveInSection />
            </SettingRow>
          </SettingSection>
          {examplesRemoveOn ? <ExamplesSection version={version} /> : null}
          {captureOn && IS_MAC ? <CapturesSection shown={shown} /> : null}
        </Group>
        <Group id="general">
          <NotificationsSection version={version} mac={IS_MAC} />
          {dockAppOn ? <AppWindowSection here={HERE} /> : null}
          {openedOn ? <MarkdownFilesSection here={HERE} /> : null}
        </Group>
        <Group id="about">
          <VersionSection version={update?.version} />
          {update?.own ? <UpdatesSection status={update} setStatus={setUpdate} /> : null}
          <FeedbackSection />
        </Group>
      </div>
    </FinderContext.Provider>
  );
}
