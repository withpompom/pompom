// The parts every settings row shares (docs/settings-plan.md, section 6): its title and one line from
// the catalogue by id, the control at the right edge, a state line, where its value is kept, and the
// search that narrows the page (section 3). The controls stay each section's own code.
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import {
  lineOf,
  type SettingEntry,
  settingById,
} from "../../../packages/core/src/settings/catalogue.ts";
import { changeWords, keptSentence } from "./keptWords.ts";
import { keysHere } from "./keysHere.ts";

const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** What the page's search found; with no words, everything shows. */
export interface Finder {
  active: boolean;
  /** The query's parts, folded, for marking matched words. */
  parts: string[];
  rows: ReadonlySet<string>;
  sections: ReadonlySet<string>;
  /** Your dictionary's words that matched, so its list opens far enough to show them. */
  dictionary: readonly string[];
  /** Hands the values a section has loaded to the matcher, by row id. */
  values: (id: string, values: string[]) => void;
}

export const FinderContext = createContext<Finder>({
  active: false,
  parts: [],
  rows: new Set(),
  sections: new Set(),
  dictionary: [],
  values: () => {},
});

export const useFinder = () => useContext(FinderContext);

/** Hand a row's current values to search, as the row shows them. */
export function useSettingValues(id: string, values: (string | undefined)[]) {
  const finder = useFinder();
  const key = values.filter(Boolean).join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the values
  useEffect(() => {
    finder.values(id, key ? key.split("\u0000") : []);
  }, [id, key]);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HAN = /\p{Script=Han}/u;

/** The text with the words search matched marked in the highlight colour. */
export function Marked({ text }: { text: string }) {
  const { active, parts } = useFinder();
  const re = useMemo(() => {
    if (!active || !parts.length) return undefined;
    const alts = parts.map((p) =>
      HAN.test(p) ? escapeRe(p) : `(?<![\\p{L}\\p{N}])${escapeRe(p)}`,
    );
    return new RegExp(`(${alts.join("|")})`, "giu");
  }, [active, parts]);
  if (!re) return <>{text}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <mark key={at} className="settings-mark">
        {m[0]}
      </mark>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

const entryOf = (id: string): SettingEntry => {
  const e = settingById(id);
  if (!e) throw new Error(`No setting ${id} in the catalogue`);
  return e;
};

/** The terminal's command to copy, when the terminal can change the row. */
const commandOf = (entry: SettingEntry) =>
  entry.change && entry.change !== "here" ? entry.change : undefined;

/** Where a row's value is kept, and the terminal's command to copy (section 6). */
function WhereItLives({
  entry,
  open,
  panel,
  tip,
}: {
  entry: SettingEntry;
  open: boolean;
  panel: string;
  tip?: string;
}) {
  const [copied, setCopied] = useState(false);
  const command = commandOf(entry);
  const kept = keptSentence(entry);
  const change = changeWords(entry);
  const copy = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <span className={`settings-where${open ? " is-open" : ""}`} id={panel}>
      {tip ? <span className="settings-where-tip">{tip}</span> : null}
      {kept ? <span className="settings-where-line">{kept}</span> : null}
      {command ? (
        <>
          <span>{change}</span>
          <code>{command}</code>
          {/* A command with a placeholder is shown, not offered to copy and run as it is. */}
          {/[<|]/.test(command) ? null : (
            <button type="button" className="settings-where-copy" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy"}
            </button>
          )}
        </>
      ) : change ? (
        <span>{change}</span>
      ) : null}
    </span>
  );
}

/**
 * Where a value is kept shows while the keyboard is on a row's control (styles.css). A press with
 * the pointer moves that focus as the button goes down, which hides the panel; the panel is in the
 * page's flow, so its row and every row under it move up before the button comes up, and the click
 * lands elsewhere (23 December 2026: Turn off, just after Change took a new key, 22 px). So a panel
 * shown when a press begins stays shown until the press is over, wherever on the page it is.
 */
let whereHoldOn = false;
function holdWhereThroughPresses() {
  if (whereHoldOn || typeof window === "undefined") return;
  whereHoldOn = true;
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      const shown = [
        ...document.querySelectorAll<HTMLElement>(
          ".settings-item:has(:focus-visible) .settings-where:not(.is-open)",
        ),
      ].filter((el) => getComputedStyle(el).display !== "none");
      if (!shown.length) return;
      for (const el of shown) el.classList.add("is-held");
      const release = () => {
        for (const t of ["pointerup", "pointercancel"])
          window.removeEventListener(t, release, true);
        // After the click the press makes, which comes just after the button is let go.
        setTimeout(() => {
          for (const el of shown) el.classList.remove("is-held");
        }, 0);
      };
      for (const t of ["pointerup", "pointercancel"]) window.addEventListener(t, release, true);
    },
    true,
  );
}

/**
 * One row: title and line from the catalogue, the control at the right edge, a state line, and
 * anything below (a confirmation, a list). Its title names the control.
 */
export function SettingRow({
  id,
  control,
  state,
  children,
  stacked,
  tip,
  lineInTip,
}: {
  id: string;
  control?: ReactNode;
  state?: ReactNode;
  children?: ReactNode;
  /** A sentence more, shown with where the setting is kept, behind the row's "i". */
  tip?: string;
  /** The control under the words, for a field or a list too wide for the edge. */
  stacked?: boolean;
  /**
   * The row's line goes behind its "i", first, for a row whose state says enough (Updates: 24 November 2026); screen readers still have it, as the switch's description.
   */
  lineInTip?: boolean;
}) {
  const entry = entryOf(id);
  const finder = useFinder();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const hidden = finder.active && !finder.rows.has(id);
  const line = keysHere(lineOf(entry, IS_MAC));
  const more = lineInTip ? [line, tip].filter(Boolean).join(" ") : tip;
  const where = Boolean(entry.keptIn || entry.change || more);
  useEffect(holdWhereThroughPresses, []);
  return (
    <div
      className={`settings-item${stacked ? " stacked" : ""}`}
      data-setting-id={id}
      id={`setting-${id}`}
      hidden={hidden}
      tabIndex={-1}
    >
      <div className="settings-item-text">
        <span className="settings-item-head">
          <span className="settings-item-title" id={`setting-${id}-title`}>
            <Marked text={entry.title} />
          </span>
          {where ? (
            <button
              type="button"
              className="settings-where-toggle"
              aria-label={`Where ${entry.title} is kept`}
              title="Where this is kept, and how to change it"
              aria-expanded={open}
              aria-controls={panel}
              onClick={() => setOpen((o) => !o)}
            >
              i
            </button>
          ) : null}
        </span>
        <span
          className={`settings-item-line${lineInTip ? " visually-hidden" : ""}`}
          id={`setting-${id}-line`}
        >
          <Marked text={line} />
        </span>
        {state ? (
          <span className="settings-item-state" id={`setting-${id}-state`}>
            {state}
          </span>
        ) : null}
        {where ? <WhereItLives entry={entry} open={open} panel={panel} tip={more} /> : null}
      </div>
      {control ? <div className="settings-item-control">{control}</div> : null}
      {children ? <div className="settings-item-more">{children}</div> : null}
    </div>
  );
}

/** A switch named by its row's title. */
export function RowSwitch({
  id,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (to: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="settings-toggle"
      aria-labelledby={`setting-${id}-title`}
      aria-describedby={`setting-${id}-line`}
      aria-checked={checked}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.currentTarget.checked)}
    />
  );
}

/** A section: its card, title and rows; hidden while a search leaves none of its rows. */
export function SettingSection({ id, children }: { id: string; children: ReactNode }) {
  const entry = entryOf(id);
  const finder = useFinder();
  const hidden = finder.active && !finder.sections.has(id);
  return (
    <section
      className="settings-section"
      data-setting-id={id}
      id={`setting-${id}`}
      aria-labelledby={`setting-${id}-heading`}
      hidden={hidden}
      tabIndex={-1}
    >
      <h3 id={`setting-${id}-heading`}>
        <Marked text={entry.title} />
      </h3>
      {children}
    </section>
  );
}

/** Long lists show five lines, then "Show all 50" (section 6); a search's hits always show. */
export function ShowFive<T>({
  items,
  render,
  keep,
  label = "Show all",
}: {
  items: T[];
  render: (item: T) => ReactNode;
  /** Items that must show anyway, such as a dictionary word search found. */
  keep?: (item: T) => boolean;
  label?: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.filter((x, i) => i < 5 || keep?.(x));
  return (
    <>
      {shown.map(render)}
      {!all && items.length > shown.length ? (
        <li className="settings-show-all">
          <button type="button" className="settings-link-button" onClick={() => setAll(true)}>
            {label} {items.length.toLocaleString("en-GB")}
          </button>
        </li>
      ) : null}
    </>
  );
}
