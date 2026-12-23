// Contents for the settings page (docs/settings-plan.md, section 2): the groups as top rows and their
// sections under them, as a note's headings are, with the current place marked as you scroll, the
// progress line, a quiet state beside each section in the wide column, and a small ink dot beside a
// group holding something that waits for you. It follows the page's search (no filter of its own).
// Drawn into the left column's slot, with the same rows, marks and keys as a note's Contents.
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GROUPS,
  type GroupId,
  type SettingEntry,
  sectionsOf,
} from "../../../packages/core/src/settings/catalogue.ts";
import { useProgressLine } from "./contentsProgress.ts";
import { useContentsSlot } from "./contentsSlot.ts";
import { useLeftFor } from "./leftColumn.ts";
import { Marked, useFinder } from "./SettingsRow.tsx";

interface Line {
  id: string;
  label: string;
  level: 1 | 2;
  group: GroupId;
}

/** Where a click or Return in Contents lands: in view, marked, and the focus on its first control. */
export const SETTINGS_LAND = "pompom-settings-land";
export function goToSetting(id: string, focus: boolean) {
  const hash = `#/settings/${id}`;
  if (location.hash === hash)
    window.dispatchEvent(new CustomEvent(SETTINGS_LAND, { detail: { id, focus } }));
  else {
    pendingFocus = focus ? id : undefined;
    location.hash = hash;
  }
}
/** The address change just made from Contents, whose landing takes the focus. */
let pendingFocus: string | undefined;
export const takePendingFocus = (id: string) => {
  const yes = pendingFocus === id;
  pendingFocus = undefined;
  return yes;
};

/** Drawn with the list, so it is measured once the column's slot is there. */
function Progress() {
  const line = useRef<HTMLDivElement>(null);
  useProgressLine(line, ".settings-page");
  return (
    <div className="contents-progress" ref={line} aria-hidden="true">
      <i />
    </div>
  );
}

const anchorOf = (line: Line) =>
  line.level === 1 ? `setting-group-${line.id}` : `setting-${line.id}`;

export function SettingsContents({
  present,
  quiet,
  waiting,
}: {
  present: (e: SettingEntry) => boolean;
  /** A section's quiet state, by its id ("on", "3 tags"). */
  quiet: Record<string, string>;
  /** Groups holding a matter for Needs you. */
  waiting: ReadonlySet<GroupId>;
}) {
  const slot = useContentsSlot();
  const beside = useLeftFor((l) => l.open && l.wide);
  const finder = useFinder();
  const list = useRef<HTMLOListElement>(null);

  const lines = useMemo(() => {
    const out: Line[] = [];
    for (const g of GROUPS) {
      const sections = sectionsOf(g.id).filter(
        (s) => present(s) && (!finder.active || finder.sections.has(s.id)),
      );
      if (!sections.length) continue;
      out.push({ id: g.id, label: g.title, level: 1, group: g.id });
      for (const s of sections) out.push({ id: s.id, label: s.title, level: 2, group: g.id });
    }
    return out;
  }, [present, finder.active, finder.sections]);

  // The current place: the last section whose top has passed under the search field.
  const [current, setCurrent] = useState<string | undefined>();
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      let at: string | undefined;
      for (const l of lines) {
        const el = document.getElementById(anchorOf(l));
        if (!el || el.offsetParent === null) continue;
        if (el.getBoundingClientRect().top <= 170) at = l.id;
        else break;
      }
      setCurrent(at ?? lines[0]?.id);
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(look);
    };
    look();
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    return () => {
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [lines]);

  const links = () => [...(list.current?.querySelectorAll<HTMLElement>("a.contents-link") ?? [])];
  const key = (i: number, e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const all = links();
    const to =
      e.key === "ArrowDown"
        ? i + 1
        : e.key === "ArrowUp"
          ? i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? all.length - 1
              : undefined;
    if (to !== undefined) {
      e.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, to))]?.focus();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const line = lines[i];
      if (line)
        goToSetting(
          line.level === 1
            ? (lines.find((x) => x.level === 2 && x.group === line.group)?.id ?? line.id)
            : line.id,
          true,
        );
    }
  };
  // The row that takes Tab: the current one.
  const tabbable = Math.max(
    0,
    lines.findIndex((l) => l.id === current),
  );

  if (!slot) return null;
  return createPortal(
    <nav className="contents settings-contents" aria-label="Settings contents">
      <div className="contents-head">
        <h2 className="rail-title">Contents</h2>
      </div>
      <div className="contents-tree">
        <div role="tree" aria-label="Settings">
          <ol ref={list} role="presentation">
            {lines.map((l, i) => {
              const isCurrent = l.id === current;
              // A group goes to its first section still shown.
              const target =
                l.level === 1
                  ? (lines.find((x) => x.level === 2 && x.group === l.group)?.id ?? l.id)
                  : l.id;
              return (
                <li
                  key={`${l.level}-${l.id}`}
                  role="none"
                  style={{ paddingLeft: `${(l.level - 1) * 14}px` }}
                >
                  <div className="contents-item">
                    <span className="contents-arrow none" aria-hidden="true" />
                    <a
                      href={`#/settings/${target}`}
                      role="treeitem"
                      aria-level={l.level}
                      aria-selected={isCurrent}
                      aria-current={isCurrent ? "location" : undefined}
                      tabIndex={i === tabbable ? 0 : -1}
                      className={isCurrent ? "contents-link current" : "contents-link"}
                      data-setting={l.id}
                      onClick={(e) => {
                        e.preventDefault();
                        goToSetting(target, false);
                      }}
                      onKeyDown={(e) => key(i, e)}
                    >
                      <Marked text={l.label} />
                    </a>
                    {l.level === 1 && waiting.has(l.group) ? (
                      <span
                        className="contents-dot"
                        role="img"
                        aria-label="Needs you"
                        title="Something here needs you"
                      />
                    ) : null}
                    {beside && l.level === 2 && quiet[l.id] ? (
                      <span className="contents-state" aria-hidden="true">
                        {quiet[l.id]}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
        <Progress />
      </div>
    </nav>,
    slot,
  );
}
