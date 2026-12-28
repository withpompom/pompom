// Moving a block to another note (docs/block-move-plan.md, item 5): one unit (a top-level block, a
// list item with everything under it, or a heading with its section) taken out of one note and put
// into another, with the links that reach into it, the links inside it and its tasks' days kept
// right, as one journalled change. Everything is worked out first, on the texts as read, and read
// again afterwards (rule 6); if anything would read differently than planned, nothing moves.

import { createHash } from "node:crypto";
import type { Nodes } from "mdast";
import { visit } from "unist-util-visit";
import { CommandError, PlainError } from "../commands/registry.ts";
import { findHeading } from "../links/heading-path.ts";
import { LinkResolver } from "../links/resolve.ts";
import { type HeadingRef, type LinkRef, parseNote } from "../markdown/parse.ts";
import { wordsFrom } from "../markdown/properties-at.ts";
import {
  blocksOf,
  lineSet,
  linesOf,
  type Shape,
  sectionEnd,
  shapeOf,
  type Unit,
  unitAt,
} from "../markdown/units.ts";
import { answerOf } from "../privacy/answers.ts";
import { classifyNote, type Privacy, type PrivacyPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import { type DayNames, dayLinkIn, reachIn } from "../tasks/day-link.ts";
import { reminderKeys } from "../tasks/reminders.ts";
import { tailStart } from "../tasks/repeat.ts";
import {
  dailyPathOf,
  dayOfPath,
  isLinkBack,
  placeTasksOnTop,
  readTasks,
  type Task,
} from "../tasks/tasks.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { guardOf, type VaultWriter } from "../write/writer.ts";
import { markdownTarget, offsetMap, readsBack, targetSpan, wikiTarget } from "./move.ts";

export interface BlockMoveRequest {
  from: string;
  line: number;
  to: string;
  under?: string | undefined;
  underLine?: number | undefined;
  leave: "link" | "nothing";
  expected?: string | undefined;
  targetExpected?: string | undefined;
  span?: [number, number] | undefined;
  /** Task commands place a carried item beside the day's first tasks. */
  taskTop?: boolean;
}

export interface PrivacyQuestion {
  message: string;
  /** "public" when any answer would be public, "private" when every one is, else "unknown". */
  becomes: "public" | "private" | "unknown";
  /** What the question was asked about: sent back with the acceptance. */
  token: string;
}

export interface BlockMovePlan {
  ops: ChangeOp[];
  updated: Array<{ path: string; links: number }>;
  lines: [number, number];
  at: [number, number];
  link?: string;
  question?: PrivacyQuestion;
  /** The private-tag settings judged, as a change's guard. */
  guard: string;
  reason: string;
  /** Reminders of the tasks that moved, answered once the move is written. */
  reminderKeys: string[];
}

interface Line {
  t: string;
  e: string;
}

const splitLines = (text: string): Line[] => {
  const parts = text.split(/(\r\n|\n|\r)/);
  const out: Line[] = [];
  for (let i = 0; i < parts.length; i += 2)
    out.push({ t: parts[i] as string, e: parts[i + 1] ?? "" });
  return out;
};
const joinLines = (lines: Line[]) => lines.map((l) => l.t + l.e).join("");
const blank = (l: Line | undefined) => !l || l.t.trim() === "";
/** How many lines the properties take at the note's top, a last one without a line ending too. */
const fmLinesOf = (text: string) => {
  const fm = text.slice(0, wordsFrom(text));
  return fm ? fm.split(/\r\n|\n|\r/).length - (/[\r\n]$/.test(fm) ? 1 : 0) : 0;
};
/** The line ending a note writes: its own when it has one kind, otherwise LF. */
const endingOf = (text: string) =>
  text.includes("\r\n") && !/(^|[^\r])\n/.test(text)
    ? "\r\n"
    : text.includes("\r") && !text.includes("\n")
      ? "\r"
      : "\n";
const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/;

/** Refusals, all in plain words that hold nothing from any note. */
const REFUSE = {
  changed: (path: string) =>
    new CommandError(
      "conflict",
      `${titleOf(path)} changed since it was read; nothing was moved. Try again.`,
    ),
  span: () => new PlainError("conflict", "That block reads differently here; nothing was moved."),
  meaning: () =>
    new PlainError(
      "refused",
      "The block would read differently where it lands, so nothing was moved.",
    ),
  references: () =>
    new PlainError(
      "refused",
      "This block uses or defines a footnote or a reference link, so it was not moved. Move it by hand.",
    ),
  indent: () =>
    new PlainError("refused", "This item's indent is mixed, so it was not moved. Move it by hand."),
  day: () =>
    new PlainError(
      "refused",
      "A task in this block names its day in a way I cannot change, so nothing was moved. Move it by hand.",
    ),
  fragment: () =>
    new PlainError(
      "refused",
      "This block uses, or is reached by, a link to a place in the note, so it was not moved. Move it by hand.",
    ),
  unicode: () =>
    new PlainError(
      "refused",
      "A note's text is not in a form I can edit safely, so nothing was moved.",
    ),
  encoding: (path: string) =>
    new CommandError(
      "refused",
      `${titleOf(path)} is not saved as UTF-8, so changing it here would damage its letters. Nothing was moved. Save it as UTF-8 in the app that made it, then try again.`,
    ),
};

/** A link's place: a block id or a heading, told apart by where it is now and whether it moves. */
type Place = string | null;

/** The edits to make in one note's text, by original offsets. */
type Edit = { start: number; end: number; text: string };

function applyEdits(text: string, edits: Edit[]): string | null {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  for (let i = 1; i < sorted.length; i++)
    if ((sorted[i] as Edit).end > (sorted[i - 1] as Edit).start) return null;
  let out = text;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

const plainLink = (l: LinkRef) =>
  l.source === "body" && !l.embed && !l.display && !l.anchor && l.raw.trim() === l.target;

type BlockMoveDeps = {
  index: DayNames & Pick<SearchIndex, "linkSources"> & Partial<Pick<SearchIndex, "privacyByKey">>;
  writer: Pick<VaultWriter, "read">;
  policy: PrivacyPolicy;
};

export function planBlockMove(d: BlockMoveDeps, req: BlockMoveRequest): BlockMovePlan {
  const { index, writer } = d;
  const source = req.from;
  const target = req.to;
  if (!/\.md$/i.test(source) || !/\.md$/i.test(target) || source === target)
    throw new PlainError("usage", "Blocks move only into another note.");
  const sBytes = writer.read(source);
  if (!sBytes) throw new CommandError("not_found", `${source} is not there.`);
  const tBytes = writer.read(target);
  if (!tBytes) throw new CommandError("not_found", `${target} is not there.`);
  const sHash = sha256(sBytes);
  const tHash = sha256(tBytes);
  if (req.expected && req.expected !== sHash) throw REFUSE.changed(source);
  if (req.targetExpected && req.targetExpected !== tHash) throw REFUSE.changed(target);
  // Either way round: a damaged line moved out would be lost in both notes.
  if (!savedAsUtf8(sBytes)) throw REFUSE.encoding(source);
  if (!savedAsUtf8(tBytes)) throw REFUSE.encoding(target);
  const S0 = sBytes.toString("utf8");
  const T0 = tBytes.toString("utf8");
  if (S0.normalize("NFC") !== S0 || T0.normalize("NFC") !== T0) throw REFUSE.unicode();

  // The unit, exactly as the caller saw it.
  const sParsed = parseNote(source, S0);
  const sBlocks = blocksOf(S0, sParsed.tree);
  const unit = unitAt(S0, req.line, sBlocks);
  if (!unit) throw new PlainError("usage", `There is no block on line ${req.line}.`);
  if (req.span && (req.span[0] !== unit.first || req.span[1] !== unit.last)) throw REFUSE.span();
  const inUnit = (line: number) => line >= unit.first && line <= unit.last;

  // Footnotes and reference links do not move to another note.
  let references = false;
  visit(sParsed.tree, (node: Nodes) => {
    const line = node.position?.start.line;
    if (line === undefined || !inUnit(line)) return;
    if (
      node.type === "footnoteReference" ||
      node.type === "footnoteDefinition" ||
      node.type === "linkReference" ||
      node.type === "imageReference" ||
      node.type === "definition"
    )
      references = true;
  });
  const sLines0 = linesOf(S0);
  if (
    references ||
    sLines0.slice(unit.first - 1, unit.last).some((l) => /^\s*\[[^\]]+\]:\s/.test(l))
  )
    throw REFUSE.references();

  // A markdown link to a place in the note (`[back](#plans)`) is not read as a link, so it cannot
  // follow: one in the unit, or one reaching a heading that moves, and nothing moves.
  const FRAGMENT = /\]\(\s*<?#/;
  const unitLines0 = sLines0.slice(unit.first - 1, unit.last);
  const movesHeadings = sParsed.headings.some((h) => inUnit(h.line));
  if (
    // Read across line breaks, as markdown reads a link written over two lines.
    FRAGMENT.test(unitLines0.join("\n")) ||
    (movesHeadings &&
      (FRAGMENT.test(sLines0.slice(0, unit.first - 1).join("\n")) ||
        FRAGMENT.test(sLines0.slice(unit.last).join("\n"))))
  )
    throw REFUSE.fragment();

  // Block ids: every one in the unit's own lines, once.
  const movedIds: string[] = [];
  for (const l of sLines0.slice(unit.first - 1, unit.last)) {
    const m = BLOCK_ID.exec(l);
    if (m) movedIds.push(m[1] as string);
  }
  if (new Set(movedIds).size !== movedIds.length)
    throw new PlainError(
      "refused",
      "This block holds the same block id twice, so it was not moved.",
    );
  const tParsed = parseNote(target, T0);
  for (const id of movedIds)
    if (tParsed.blockIds.includes(id) || new RegExp(`(?:^|\\s)\\^${id}[ \\t]*$`, "m").test(T0))
      throw new CommandError(
        "refused",
        `${titleOf(target)} already has a block marked ^${id}, so nothing was moved.`,
      );

  if (movesHeadings && FRAGMENT.test(T0)) throw REFUSE.fragment();
  // Words in brackets that a definition in the target would turn into a link or a footnote: the
  // unit is read again with the target's definitions after it, by the parser itself, so its own
  // rules for labels apply. It held no references before, so any it holds now were made so.
  const tLinesAll = linesOf(T0);
  const definitions: string[] = [];
  visit(tParsed.tree, (node: Nodes) => {
    if ((node.type === "definition" || node.type === "footnoteDefinition") && node.position)
      definitions.push(
        tLinesAll.slice(node.position.start.line - 1, node.position.end.line).join("\n"),
      );
  });
  if (definitions.length) {
    const together = `${unitLines0.join("\n")}\n\n${definitions.join("\n\n")}\n`;
    let captured = false;
    visit(parseNote("check.md", together).tree, (node: Nodes) => {
      const line = node.position?.start.line ?? 0;
      if (
        line <= unitLines0.length &&
        (node.type === "linkReference" ||
          node.type === "imageReference" ||
          node.type === "footnoteReference")
      )
        captured = true;
    });
    if (captured) throw REFUSE.references();
  }

  // Where it lands in the target.
  const tBlocks = blocksOf(T0, tParsed.tree);
  const tFm = fmLinesOf(T0);
  let headingIdx = -1;
  if (req.underLine !== undefined) {
    headingIdx = tParsed.headings.findIndex((h) => h.line === req.underLine);
    if (headingIdx < 0)
      throw new CommandError(
        "usage",
        `${titleOf(target)} has no heading on line ${req.underLine}.`,
      );
  } else if (req.under !== undefined) {
    headingIdx = findHeading(tParsed.headings, req.under);
    if (headingIdx < 0)
      throw new CommandError("usage", `${titleOf(target)} has no heading "${req.under}".`);
  }
  let after: number;
  if (headingIdx >= 0) {
    const hLine = (tParsed.headings[headingIdx] as HeadingRef).line;
    const hb = tBlocks.findIndex((b) => b.type === "heading" && b.first === hLine);
    if (hb < 0) throw new PlainError("usage", "That heading is inside another block.");
    if (unit.kind === "section")
      after = (tBlocks[sectionEnd(tBlocks, hb)] as { last: number }).last;
    else {
      let j = hb + 1;
      while (j < tBlocks.length && tBlocks[j]?.type !== "heading") j++;
      after = (tBlocks[j - 1] as { last: number }).last;
    }
  } else after = tBlocks.length ? (tBlocks[tBlocks.length - 1] as { last: number }).last : tFm;
  if (req.taskTop) after = placeTasksOnTop(T0, unitLines0, titleOf(target)).first - 1;
  const before = tBlocks.find((b) => b.last === after);
  const unitIsList = unit.kind === "item" || unit.type === "list";
  const join =
    unitIsList &&
    before?.type === "list" &&
    (() => {
      const u = unitAt(T0, before.first, tBlocks);
      return u?.ordered === unit.ordered && u?.bullet === unit.bullet;
    })();

  // Headings, before and after, each known by where it is: S (stays in the source), M (moves),
  // T (in the target already).
  const sHeads = sParsed.headings;
  const tHeads = tParsed.headings;
  const sIds = sHeads.map((h, k) => (inUnit(h.line) ? `M:${k}` : `S:${k}`));
  const tIds = tHeads.map((_, k) => `T:${k}`);
  const movedHeads = sHeads.filter((h) => inUnit(h.line));
  const sHeadsAfter = sHeads.filter((h) => !inUnit(h.line));
  const sIdsAfter = sIds.filter((id) => id.startsWith("S"));
  const cut = tHeads.filter((h) => h.line <= after).length;
  const tHeadsAfter = [...tHeads.slice(0, cut), ...movedHeads, ...tHeads.slice(cut)];
  const tIdsAfter = [
    ...tIds.slice(0, cut),
    ...sIds.filter((id) => id.startsWith("M")),
    ...tIds.slice(cut),
  ];
  const sBlockIds = new Set(sParsed.blockIds);
  const tBlockIds = new Set(tParsed.blockIds);

  /** Where a link to a note lands, before the move. */
  const placeBefore = (note: string, anchor: string | undefined): Place => {
    if (!anchor) return null;
    if (anchor.startsWith("^")) {
      const id = anchor.slice(1);
      if (note === source)
        return movedIds.includes(id) ? `M^${id}` : sBlockIds.has(id) ? `S^${id}` : null;
      if (note === target) return tBlockIds.has(id) ? `T^${id}` : null;
      return null;
    }
    if (note === source) return sIds[findHeading(sHeads, anchor)] ?? null;
    if (note === target) return tIds[findHeading(tHeads, anchor)] ?? null;
    return null;
  };
  /** And after it. */
  const placeAfter = (note: string, anchor: string | undefined): Place => {
    if (!anchor) return null;
    if (anchor.startsWith("^")) {
      const id = anchor.slice(1);
      if (note === source) return !movedIds.includes(id) && sBlockIds.has(id) ? `S^${id}` : null;
      if (note === target)
        return movedIds.includes(id) ? `M^${id}` : tBlockIds.has(id) ? `T^${id}` : null;
      return null;
    }
    if (note === source) return sIdsAfter[findHeading(sHeadsAfter, anchor)] ?? null;
    if (note === target) return tIdsAfter[findHeading(tHeadsAfter, anchor)] ?? null;
    return null;
  };
  const noteOf = (place: Place, was: string) =>
    place?.startsWith("M")
      ? target
      : place?.startsWith("S")
        ? source
        : place?.startsWith("T")
          ? target
          : was;

  const resolver: LinkResolver = index.resolver();
  const failures: string[] = [];
  const edits = new Map<string, Edit[]>();
  const counts = new Map<string, number>();

  /** Look at every link in one note: keep each reaching what it reached. */
  const examine = (path: string, text: string, parsed = parseNote(path, text)) => {
    const map = offsetMap(text);
    for (const link of parsed.links) {
      const where = path === source && inUnit(link.line) ? target : path;
      const was = resolver.resolveTarget(link.target, path, link.source === "markdown").to;
      if (!was) continue;
      const place = was === source || was === target ? placeBefore(was, link.anchor) : null;
      // A link to a place that does not exist, in either note, is left as it was.
      if (link.anchor && (was === source || was === target) && !place) continue;
      const want = place ? noteOf(place, was) : was;
      const now = resolver.resolveTarget(link.target, where, link.source === "markdown").to;
      const keeps = now === want && (!place || placeAfter(want, link.anchor) === place);
      if (keeps) continue;
      if (link.source === "property") {
        failures.push(`${path}, its properties`);
        continue;
      }
      // Only the note part changes; the place must then come out the same.
      let better: string | undefined;
      if (link.source === "markdown") better = markdownTarget(resolver, want, where, link.target);
      else better = want === where && link.anchor ? "" : wikiTarget(resolver, want, where);
      // A task's existing day-link spelling stays familiar when it still resolves correctly.
      if (req.taskTop && link.source === "body" && dayOfPath(source) && want === target) {
        const same = link.target.replace(
          new RegExp(`${dayOfPath(source)}$`),
          dayOfPath(target) ?? "",
        );
        if (
          same !== link.target &&
          resolver.resolveTarget(same, where, false).to === want &&
          readsBack(`[[${same}]]`, same)
        )
          better = same;
      }
      const span = map ? targetSpan(map.parsed, link) : undefined;
      if (
        better === undefined ||
        !span ||
        !map ||
        (place && placeAfter(want, link.anchor) !== place)
      ) {
        failures.push(`${path}, line ${link.line}`);
        continue;
      }
      const list = edits.get(path) ?? [];
      list.push({ start: map.original(span.start), end: map.original(span.end), text: better });
      edits.set(path, list);
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  };
  examine(source, S0, sParsed);
  examine(target, T0, tParsed);
  const others = new Set([...index.linkSources([], source), ...index.linkSources([], target)]);
  others.delete(source);
  others.delete(target);
  const otherTexts = new Map<string, Buffer>();
  for (const path of [...others].sort()) {
    const bytes = writer.read(path);
    if (!bytes) continue;
    const text = bytes.toString("utf8");
    if (text.normalize("NFC") !== text) {
      failures.push(`${path}, its text`);
      continue;
    }
    otherTexts.set(path, bytes);
    examine(path, text);
  }
  if (failures.length)
    throw new CommandError(
      "refused",
      `Some links could not be updated safely, so nothing was moved: ${failures.slice(0, 5).join("; ")}${failures.length > 5 ? ` and ${failures.length - 5} more` : ""}.`,
    );
  const S1 = applyEdits(S0, edits.get(source) ?? []);
  const T1 = applyEdits(T0, edits.get(target) ?? []);
  if (S1 === null || T1 === null) throw REFUSE.meaning();

  // The unit's lines, as they will be: links edited, an item's own indent taken off.
  const sLines1 = splitLines(S1);
  let moved = sLines1.slice(unit.first - 1, unit.last).map((l) => l.t);
  const indent = /^[ \t]*/.exec(moved[0] ?? "")?.[0] ?? "";
  if (unit.kind === "item" && indent) {
    moved = moved.map((l) => {
      if (l.startsWith(indent)) return l.slice(indent.length);
      if (l.trim() === "" || !/^[ \t]/.test(l)) return l;
      throw REFUSE.indent();
    });
  }

  // Tasks keep their day; one moved into a daily note takes that day.
  const resolveFrom = (from: string) => reachIn(index, from);
  const tasksBefore = readTasks(source, S0, resolveFrom(source)).filter(
    (t) => !t.done && inUnit(t.line),
  );
  const targetDay = dayOfPath(target);
  const want = new Map<number, { day: string; was: Task }>();
  // As `readTasks` reads it: a link to a daily note's path dates a task before the note is made.
  const dayOf = dayLinkIn(index, target);
  const dayHere = dayLinkIn(index, source);
  for (const t of tasksBefore) {
    const day = targetDay ?? t.day;
    if (!day) continue;
    const k = t.line - unit.first;
    want.set(k, { day, was: t });
    const lineText = moved[k] as string;
    const lead = /^[ \t]*/.exec(lineText)?.[0] ?? "";
    const body = lineText.slice(lead.length);
    const links = parseNote("line.md", body).links.filter(
      (l) => l.source !== "property" && !l.embed && !isLinkBack(body, l),
    );
    if (targetDay) {
      // The line names no other day: plain links to another day go.
      let next = body;
      for (const l of [...links].reverse()) {
        const ld = dayOf(l);
        if (
          !ld ||
          ld === targetDay ||
          // A task keeps its links to other days as references: only the link that dates it goes.
          (req.taskTop && (ld !== t.day || ld === dayOfPath(source))) ||
          !plainLink(l) ||
          l.start === undefined ||
          l.end === undefined
        )
          continue;
        const start = next[l.start - 1] === " " ? l.start - 1 : l.start;
        next = next.slice(0, start) + next.slice(l.end);
      }
      moved[k] = lead + next;
      continue;
    }
    const first = links.find((l) => dayOf(l));
    if (first && dayOf(first) === day) continue;
    const dated = `[[${dailyPathOf(day).replace(/\.md$/i, "")}]]`;
    if (!first) {
      // Before a repeat suffix, an earlier-notice bracket and a block anchor, which stay last.
      const at = tailStart(body);
      const rest = body.slice(at);
      moved[k] = rest.trim()
        ? `${lead}${body.slice(0, at)} ${dated}${rest}`
        : `${lead}${body.slice(0, at)} ${dated}`;
      continue;
    }
    // A reference in a daily note's task ("pack for [[...]]", the day before) is not what dates it: it
    // stays, with the task's own day before it, since the first link to a day is the one read.
    if (first.start !== undefined && dayHere(first) !== t.day) {
      moved[k] = `${lead}${body.slice(0, first.start)}${dated} ${body.slice(first.start)}`;
      continue;
    }
    if (!plainLink(first) || first.start === undefined || first.end === undefined)
      throw REFUSE.day();
    moved[k] = `${lead}${body.slice(0, first.start)}${dated}${body.slice(first.end)}`;
  }

  // The source without the unit, or with a link in its place.
  const name = wikiTarget(resolver, target, source);
  let link: string | undefined;
  if (req.leave === "link" && name === undefined)
    throw new CommandError(
      "refused",
      `A link to ${titleOf(target)} cannot be written here, so nothing was moved.`,
    );
  if (req.leave === "link" && name !== undefined) {
    const ownId = unit.kind !== "section" && movedIds.length === 1 ? movedIds[0] : undefined;
    const anchor =
      unit.kind === "section"
        ? movedHeads[0]?.text
        : ownId
          ? `^${ownId}`
          : headingIdx >= 0
            ? tHeads[headingIdx]?.text
            : undefined;
    const intended: Place =
      unit.kind === "section"
        ? (sIds.find((id) => id.startsWith("M")) ?? null)
        : ownId
          ? `M^${ownId}`
          : headingIdx >= 0
            ? (tIds[headingIdx] ?? null)
            : null;
    const full = anchor ? `${name}#${anchor}` : name;
    const ok =
      anchor !== undefined &&
      readsBack(`[[${full}]]`, name) &&
      parseNote("x.md", `[[${full}]]`).links[0]?.anchor === anchor &&
      placeAfter(target, anchor) === intended;
    link = `[[${ok ? full : name}]]`;
  }
  let sOut: Line[];
  {
    const lines = sLines1;
    const head = lines.slice(0, unit.first - 1);
    const tail = lines.slice(unit.last);
    const lastOfUnit = lines[unit.last - 1] as Line;
    if (link) {
      const firstLine = lines[unit.first - 1]?.t ?? "";
      const marker = /^([ \t]*(?:[-*+]|\d+[.)]))[ \t]+/.exec(firstLine)?.[1];
      const text = unit.kind === "item" && marker ? `${marker} ${link}` : link;
      sOut = [...head, { t: text, e: lastOfUnit.e }, ...tail];
    } else {
      const fm = fmLinesOf(S1);
      if (tail.every(blank)) {
        while (head.length > fm && blank(head[head.length - 1])) head.pop();
        const last = head[head.length - 1];
        // Only the properties left: their closing line keeps its own line break whatever the unit
        // ended with, or the next letter written would join the `---` (18 December 2026: a day whose
        // one line was moved away showed blank and took no letter).
        if (last && head.length !== fm) last.e = lastOfUnit.e || "";
        sOut = head;
        if (!head.length) sOut = [];
      } else {
        if (head.length === fm || blank(head[head.length - 1]))
          while (tail.length && blank(tail[0])) tail.shift();
        sOut = [...head, ...tail];
      }
    }
  }
  const S2 = joinLines(sOut);

  // The target with the unit in.
  const nlT = endingOf(T0);
  const tLines1 = splitLines(T1);
  const head = tLines1.slice(0, after);
  const rest = tLines1.slice(after);
  const lastHead = head[head.length - 1];
  if (lastHead && lastHead.e === "") lastHead.e = nlT;
  const gapBefore = head.length > 0 && !join;
  const out: Line[] = [...head];
  if (gapBefore) out.push({ t: "", e: nlT });
  const atFirst = out.length + 1;
  for (const t of moved) out.push({ t, e: nlT });
  const atLast = out.length;
  if (rest.some((l) => !blank(l))) {
    while (rest.length && blank(rest[0])) rest.shift();
    out.push({ t: "", e: nlT }, ...rest);
  } else out.push({ t: "", e: "" });
  const placed = req.taskTop ? placeTasksOnTop(T1, moved, titleOf(target)) : undefined;
  const T2 = placed?.text ?? joinLines(out);
  const landedAt: [number, number] = placed ? [placed.first, placed.last] : [atFirst, atLast];

  // Rule 6: nothing reads differently but what was meant.
  checkSource(S1, S2, unit, link);
  checkTarget(T1, T2, placed?.lines ?? moved, landedAt, unit, placed?.joined ?? !!join);
  // Every open task that moved has the day it should, its `!` as it was, and one that kept its day
  // its time: a link put before a label that held them would take its reminder away, and one taken
  // from before a `!` would let it through a Focus.
  const tasksAfter = readTasks(target, T2, resolveFrom(target));
  for (const [k, { day, was }] of want) {
    const t = tasksAfter.find((x) => x.line === landedAt[0] + k);
    if (!t || t.day !== day) throw REFUSE.day();
    if (!!t.important !== !!was.important || (was.day === day && was.time && t.time !== was.time))
      throw REFUSE.day();
  }

  // Privacy, judged on the texts as they would be.
  const cls = (path: string, text: string): Privacy => classifyNote(path, text, d.policy);
  // Release-candidate stopgap: use S0 alone, never the index's view of an answer or its cites.
  // Unreadable properties or citation metadata cannot establish that the source cites nothing.
  const answer = answerOf(sParsed);
  const sourceCites =
    !sParsed.tagsComplete || (answer && !answer.ok)
      ? "unknown"
      : answer?.cites.length
        ? "yes"
        : // The index cannot tell this note apart (a name clash) or holds it, held or failed: ask.
          // It can only add the question, never skip one.
          index.privacyByKey?.(source) === "unknown"
          ? "privacy"
          : undefined;
  const question = judge(
    {
      words: cls(source, S0),
      sourceCites,
      sourceBefore: cls(source, S0),
      sourceAfter: cls(source, S2),
      targetBefore: cls(target, T0),
      targetAfter: cls(target, T2),
    },
    titleOf(source),
    titleOf(target),
    "move",
    tokenOf({
      source,
      target,
      sHash,
      tHash,
      span: [unit.first, unit.last],
      under: req.under ?? null,
      underLine: req.underLine ?? null,
      leave: req.leave,
      policy: d.policy,
    }),
  );

  const ops: ChangeOp[] = [
    { op: "write", path: target, content: T2, expected: tHash },
    { op: "write", path: source, content: S2, expected: sHash },
  ];
  const updated: Array<{ path: string; links: number }> = [];
  for (const [path, bytes] of otherTexts) {
    const list = edits.get(path);
    if (!list?.length) continue;
    if (!savedAsUtf8(bytes)) throw REFUSE.encoding(path);
    const next = applyEdits(bytes.toString("utf8"), list);
    if (next === null) throw REFUSE.meaning();
    ops.push({ op: "write", path, content: next, expected: sha256(bytes) });
  }
  for (const [path, n] of counts) updated.push({ path, links: n });
  updated.sort((a, b) => (a.path < b.path ? -1 : 1));

  // The moved tasks' reminders, answered once the move is written.
  const all = readTasks(source, S0, resolveFrom(source));
  const keys = reminderKeys(source, S0, all);
  const reminderKeysOut = all
    .filter((t) => !t.done && inUnit(t.line) && t.day && t.time)
    .map((t) => keys.get(t) as string);

  const n = unit.last - unit.first + 1;
  return {
    ops,
    updated,
    lines: [unit.first, unit.last],
    at: landedAt,
    ...(link ? { link } : {}),
    ...(question ? { question } : {}),
    guard: guardOf(d.policy),
    reason: `Moved ${n} line${n === 1 ? "" : "s"} from ${titleOf(source)} to ${titleOf(target)}`,
    reminderKeys: reminderKeysOut,
  };
}

/**
 * Compose block moves on captured texts, without writing to the vault or index. Each accepted
 * step sees earlier link edits. A refused step changes nothing. Original non-blank line identities
 * survive removed units and tidied blank lines, so callers can keep using their original spans.
 * The result has one operation per path, checked against the bytes first read, for one journal.
 */
export function planBlockMoves(d: {
  index: Omit<DayNames, "resolver"> &
    Pick<SearchIndex, "nameData" | "linkSources"> &
    Partial<Pick<SearchIndex, "privacyByKey">>;
  writer: Pick<VaultWriter, "read">;
  policy: PrivacyPolicy;
}) {
  const original = new Map<string, Buffer | null>();
  const texts = new Map<string, Buffer>();
  const identities = new Map<string, Array<number | null>>();
  const read = (path: string): Buffer | null => {
    if (!original.has(path)) original.set(path, d.writer.read(path));
    return texts.get(path) ?? original.get(path) ?? null;
  };
  const ids = (path: string) => {
    let found = identities.get(path);
    if (!found) {
      found = linesOf(read(path)?.toString("utf8") ?? "").map((_, i) => i + 1);
      identities.set(path, found);
    }
    return found;
  };
  const lineNow = (path: string, line: number) => {
    const i = ids(path).indexOf(line);
    if (i < 0) throw REFUSE.span();
    return i + 1;
  };
  const names = d.index.nameData();
  const currentResolver = new LinkResolver(names.files, names.notes);
  const resolved = new Map<string, Buffer>();
  const resolver = () => {
    // Include newly created destinations and fresh snapshots, including original sources.
    // Only changed snapshots are parsed again; the vault's names are built once for the batch.
    for (const path of new Set([...original.keys(), ...texts.keys()])) {
      const bytes = read(path);
      if (!bytes || resolved.get(path) === bytes) continue;
      currentResolver.removeNote(path);
      currentResolver.addNote(parseNote(path, bytes.toString("utf8")));
      resolved.set(path, bytes);
    }
    return currentResolver;
  };
  const index = {
    resolver,
    linkSources: (keys: string[], dest: string) => [
      ...new Set([...d.index.linkSources(keys, dest), ...texts.keys()]),
    ],
    // Each task of the batch asks as one moved alone does.
    privacyByKey: (path: string) => d.index.privacyByKey?.(path),
    privacyOf: (path: string) => d.index.privacyOf(path),
    publicNames: () => d.index.publicNames(),
    attachmentLeaving: (path: string) => d.index.attachmentLeaving(path),
  };
  return {
    read,
    /** Seed a missing destination in memory only. It appears in ops only after a successful edit. */
    create(path: string, text: string) {
      if (read(path)) return;
      texts.set(path, Buffer.from(text));
      identities.set(
        path,
        linesOf(text).map(() => null),
      );
    },
    replaceLine(path: string, line: number, replace: (current: string) => string) {
      const bytes = read(path);
      if (!bytes) throw REFUSE.changed(path);
      if (!savedAsUtf8(bytes)) throw REFUSE.encoding(path);
      const rows = splitLines(bytes.toString("utf8"));
      const row = rows[lineNow(path, line) - 1];
      if (!row) throw REFUSE.span();
      row.t = replace(row.t);
      texts.set(path, Buffer.from(joinLines(rows)));
    },
    /**
     * `asks`: the task commands' own privacy flow (Private I21, 23 November 2026). Without it a
     * move that would change privacy is refused, as before; with it the question is handed to the
     * caller, which moves at once into Private and asks before anything is no longer private.
     */
    move(req: BlockMoveRequest, asks?: (q: PrivacyQuestion, paths: [string, string]) => void) {
      read(req.from);
      read(req.to);
      const source = original.get(req.from);
      const target = original.get(req.to);
      if (req.expected && (!source || sha256(source) !== req.expected))
        throw REFUSE.changed(req.from);
      if (req.targetExpected && (!target || sha256(target) !== req.targetExpected))
        throw REFUSE.changed(req.to);
      const line = lineNow(req.from, req.line);
      const plan = planBlockMove(
        { index, writer: { read }, policy: d.policy },
        {
          ...req,
          line,
          expected: undefined,
          targetExpected: undefined,
          span: req.span
            ? [lineNow(req.from, req.span[0]), lineNow(req.from, req.span[1])]
            : undefined,
        },
      );
      // Without a privacy flow of its own the caller cannot answer: the subtree stays where it is.
      if (plan.question && !asks)
        throw new PlainError(
          "refused",
          "This move would change a note's privacy. Move it in Pompom with the block menu.",
        );
      if (plan.question) asks?.(plan.question, [req.from, req.to]);
      const staged = new Map<string, { text: string; ids: Array<number | null> }>();
      for (const op of plan.ops) {
        if (op.op !== "write") throw REFUSE.meaning();
        const before = linesOf(read(op.path)?.toString("utf8") ?? "");
        const oldIds = ids(op.path);
        const remaining = before.flatMap((text, i) =>
          text.trim() && !(op.path === req.from && i + 1 >= plan.lines[0] && i + 1 <= plan.lines[1])
            ? [oldIds[i] ?? null]
            : [],
        );
        const text =
          typeof op.content === "string" ? op.content : Buffer.from(op.content).toString("utf8");
        if (
          !(plan.question && (op.path === req.from || op.path === req.to)) &&
          classifyNote(op.path, text, d.policy) !==
            classifyNote(op.path, (read(op.path) as Buffer).toString("utf8"), d.policy)
        )
          throw new PlainError(
            "refused",
            "This move would change a note's privacy. Use the block menu.",
          );
        let k = 0;
        const nextIds = linesOf(text).map((row, i) => {
          if (!row.trim() || (op.path === req.to && i + 1 >= plan.at[0] && i + 1 <= plan.at[1]))
            return null;
          return remaining[k++] ?? null;
        });
        if (k !== remaining.length) throw REFUSE.meaning();
        staged.set(op.path, { text, ids: nextIds });
      }
      for (const [path, next] of staged) {
        identities.set(path, next.ids);
        texts.set(path, Buffer.from(next.text));
      }
      return plan;
    },
    ops(): Array<Extract<ChangeOp, { op: "write" | "create" }>> {
      return [...texts].flatMap(
        ([path, content]): Array<Extract<ChangeOp, { op: "write" | "create" }>> => {
          const before = original.get(path);
          if (before?.equals(content)) return [];
          return [
            before
              ? { op: "write", path, content, expected: sha256(before) }
              : { op: "create", path, content },
          ];
        },
      );
    },
  };
}

const sortedKeys = (xs: Array<{ key: string }>) => xs.map((x) => x.key).sort();
const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const minus = (a: string[], b: string[]) => {
  const out = [...a];
  for (const x of b) {
    const i = out.indexOf(x);
    if (i >= 0) out.splice(i, 1);
  }
  return out.sort();
};

/** The source after: its lines and structure, less the unit (and plus the line left behind). */
function checkSource(S1: string, S2: string, unit: Unit, link: string | undefined) {
  const a = shapeOf(S1);
  const b = shapeOf(S2);
  const lines1 = linesOf(S1);
  const unitLines = lines1.slice(unit.first - 1, unit.last);
  const linkLine = link ? (linesOf(S2)[unit.first - 1] ?? "") : undefined;
  const expectLines = minus(lineSet(lines1), lineSet(unitLines))
    .concat(linkLine ? [linkLine] : [])
    .sort();
  if (!sameList(lineSet(linesOf(S2)), expectLines)) throw REFUSE.meaning();
  const inside = (first: number) => first >= unit.first && first <= unit.last;
  const keepBlocks = a.blocks.filter((x) => !inside(x.first)).map((x) => x.key);
  const leftBlock = link && unit.kind !== "item" ? [`paragraph:${linkLine}`] : [];
  if (!sameList(sortedKeys(b.blocks), [...keepBlocks, ...leftBlock].sort())) throw REFUSE.meaning();
  const keepItems = a.items.filter((x) => !inside(x.first)).map((x) => x.key);
  const depth = unit.kind === "item" ? itemDepth(a, unit.first) : 0;
  const leftItem =
    link && unit.kind === "item"
      ? [`${depth}:${(linkLine ?? "").replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]*/, "")}`]
      : [];
  if (!sameList(sortedKeys(b.items), [...keepItems, ...leftItem].sort())) throw REFUSE.meaning();
  // A list loses the unit; it vanishes only if it then holds nothing.
  const listsGone = a.lists.filter((l) => l.first >= unit.first && l.last <= unit.last).length;
  const emptied =
    unit.kind === "item" && !link
      ? a.lists.filter(
          (l) =>
            !(l.first >= unit.first && l.last <= unit.last) &&
            l.first <= unit.first &&
            l.last >= unit.last &&
            a.items.filter((x) => x.first >= l.first && x.first <= l.last && !inside(x.first))
              .length === 0,
        ).length
      : 0;
  if (b.lists.length !== a.lists.length - listsGone - emptied) throw REFUSE.meaning();
}

function itemDepth(shape: Shape, first: number): number {
  const it = shape.items.find((x) => x.first === first);
  return it ? Number(it.key.slice(0, it.key.indexOf(":"))) : 0;
}

/** The target after: its lines and structure, plus the unit, reading as one unit where it landed. */
function checkTarget(
  bomT1: string,
  bomT2: string,
  moved: string[],
  at: [number, number],
  unit: Unit,
  join: boolean,
) {
  // The file's byte order mark is no part of its first line.
  const T1 = bomT1.replace(/^\uFEFF/, "");
  const T2 = bomT2.replace(/^\uFEFF/, "");
  const a = shapeOf(T1);
  const b = shapeOf(T2);
  const m = shapeOf(moved.join("\n"));
  if (!sameList(lineSet(linesOf(T2)), [...lineSet(linesOf(T1)), ...lineSet(moved)].sort()))
    throw REFUSE.meaning();
  if (!sameList(sortedKeys(b.blocks), [...a.blocks, ...m.blocks].map((x) => x.key).sort()))
    throw REFUSE.meaning();
  if (!sameList(sortedKeys(b.items), [...a.items, ...m.items].map((x) => x.key).sort()))
    throw REFUSE.meaning();
  if (b.lists.length !== a.lists.length + m.lists.length - (join ? 1 : 0)) throw REFUSE.meaning();
  const landed = unitAt(T2, at[0]);
  if (!landed) throw REFUSE.meaning();
  // A list reads as its first item, at the line where it starts.
  const isList = unit.kind === "item" || unit.type === "list";
  if (join || isList) {
    if (landed.kind !== "item" || landed.first !== at[0]) throw REFUSE.meaning();
  } else if (landed.first !== at[0] || landed.kind !== unit.kind || landed.last !== at[1])
    throw REFUSE.meaning();
}

export const tokenOf = (o: unknown) =>
  createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 32);

/** How private the words and both notes are, before and after. */
export interface Judged {
  words: Privacy;
  /** Any saved-answer citation, or sources the source text cannot establish. */
  sourceCites?: "yes" | "unknown" | "privacy" | undefined;
  sourceBefore: Privacy;
  sourceAfter: Privacy;
  targetBefore: Privacy;
  targetAfter: Privacy;
}

/**
 * The privacy question a block move asks, if any (docs/block-move-plan.md, Private notes): every
 * change in how private the words or either note would be, said truthfully, unknown included.
 */
export function judge(
  j: Judged,
  sourceName: string,
  targetName: string,
  verb: "move" | "undo",
  token: string,
): PrivacyQuestion | undefined {
  const parts: string[] = [];
  const answers: Array<"public" | "private" | "unknown"> = [];
  // A folder and tags cannot establish how private a saved answer's words are. Always ask,
  // including into Private: unknown keeps every caller's make-private shortcut from skipping it.
  const words = j.sourceCites && j.words === "public" ? "unknown" : j.words;
  if (j.sourceCites) {
    parts.push(
      j.sourceCites === "yes"
        ? "This comes from a saved answer, which is as private as the notes it cites."
        : j.sourceCites === "privacy"
          ? "This note's privacy cannot be checked now."
          : "This note's sources cannot be read now.",
    );
    answers.push("unknown");
  }
  const which = (p: Privacy) =>
    p === "public"
      ? "which is not private"
      : p === "private"
        ? "which is private"
        : "whose privacy cannot be read now";
  if (words !== "public" && j.targetAfter !== "private") {
    parts.push(
      `These words come from ${words === "private" ? "a private note" : "a note whose privacy cannot be read now"}. In ${targetName}, ${which(j.targetAfter)}, they may be sent to Claude by Ask Pompom, and shown in notifications.`,
    );
    answers.push(j.targetAfter === "public" ? "public" : "unknown");
  }
  if (words === "public" && j.targetAfter !== "public") {
    parts.push(
      j.targetAfter === "private"
        ? `In ${targetName}, which is private, these words will be kept out of Ask Pompom and notifications.`
        : `In ${targetName}, whose privacy cannot be read now, these words may be kept out of Ask Pompom and notifications.`,
    );
    answers.push(j.targetAfter === "private" ? "private" : "unknown");
  }
  if (j.words !== "public" && j.targetBefore === "public" && j.targetAfter !== "public") {
    parts.push(
      j.targetAfter === "private"
        ? `This block has a private tag, so ${targetName} becomes private: all of it will be kept out of Ask Pompom and notifications.`
        : `With this block in it, ${targetName}'s privacy cannot be read now: all of it may be kept out of Ask Pompom and notifications.`,
    );
    answers.push(j.targetAfter === "private" ? "private" : "unknown");
  }
  if (j.sourceBefore !== "public" && j.sourceAfter === "public") {
    parts.push(
      `${sourceName} is private only because of a tag in this block. Without it, ${sourceName} is no longer private: its words may be sent to Claude by Ask Pompom, and shown in notifications.`,
    );
    answers.push("public");
  }
  if (!parts.length) return undefined;
  void verb;
  const becomes = answers.includes("public")
    ? "public"
    : answers.every((a) => a === "private")
      ? "private"
      : "unknown";
  return { message: parts.join(" "), becomes, token };
}

/** The question as the command throws it, with the flag that answers it and its token. */
export function privacyRefusal(q: PrivacyQuestion, verb: "move" | "undo") {
  const answer =
    verb === "move"
      ? q.becomes === "public"
        ? "Move, and it is no longer private"
        : q.becomes === "private"
          ? "Move, and make it private"
          : "Move anyway"
      : q.becomes === "public"
        ? "Undo, and it is no longer private"
        : q.becomes === "private"
          ? "Undo, and make it private"
          : "Undo anyway";
  return new CommandError("privacy_change", q.message, {
    becomes: q.becomes,
    flag: "--privacy accept",
    token: q.token,
    answer,
  });
}
