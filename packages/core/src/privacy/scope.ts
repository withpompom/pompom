// What an audience that may not see private notes can read (the CLI without a grant, decision 11).
// A command's scoped version gets only this: no index, vault, history or writer. Every read leaves out
// private and unknown notes before any cut, ranking or count, and a hidden note is answered exactly
// as a missing one, so nothing shown depends on whether it exists.

import { closeSync, readdirSync } from "node:fs";
import { NoteLookup } from "../athand/notes.ts";
import type { OpenRow } from "../athand/record.ts";
import type { Listing, Shown } from "../capture/lifecycle.ts";
import { pictureOutline } from "../capture/read/picture-lines.ts";
import type { Box } from "../capture/read/reader.ts";
import { CommandError, PlainError } from "../commands/registry.ts";
import { guarded, unsafe } from "../files/fresh.ts";
import { type FileUse, groupUses, type NoteFile, toFile } from "../files/note-files.ts";
import type { addPin, movePin, removePin } from "../files/pin-writes.ts";
import { freshlyPublic } from "../files/pin-writes.ts";
import { type Deletion, publicTrash, trashReader } from "../files/trash.ts";
import {
  cursorOf,
  parseCursor,
  savedCopy,
  searchTrash,
  type TrashHit,
  trashIndexAt,
} from "../files/trash-index.ts";
import {
  type FilesList,
  folderState,
  folderViewOutput,
  listFolder,
  listPins,
  type TreeInput,
  viewFolder,
} from "../files/tree.ts";
import { coveredSpans, inSpans } from "../filing/covered.ts";
import { type NoteDates, readDates } from "../graph/dates.ts";
import { branchTip, type PastDay, PastGraph, scopedDay } from "../graph/past.ts";
import { FILING_SQL, isFiling } from "../graph/source.ts";
import { type LinkPassage, passageOf } from "../graph/why.ts";
import { indexedText, type MentionPassage, mentionPassages } from "../links/mention-passages.ts";
import { mentions } from "../links/mentions.ts";
import type { PublicNames, ResolvedLink } from "../links/resolve.ts";
import { LinkResolver } from "../links/resolve.ts";
import { type LinkRef, parseNote, parseTree, textOf } from "../markdown/parse.ts";
import { propertyWords } from "../markdown/remark-obsidian.ts";
import type { AskAnswer } from "../models/ask.ts";
import type { Bundle, BundleRequest } from "../models/context.ts";
import type { Handover, HandoverRequest } from "../models/handover.ts";
import type { OutboundCallRows } from "../outbound/log.ts";
import { type RenderEnvironment, renderNote } from "../render/render.ts";
import {
  matchesInNote,
  matchingNotes,
  matchingPaths,
  type SearchResult,
  search,
} from "../search/search.ts";
import type { IndexedTable, SearchIndex } from "../search/store.ts";
import type { English } from "../spell/check.ts";
import type { SpellSources } from "../spell/engine.ts";
import { backlinkRows } from "../tables/backlink-row.ts";
import { notOwnBoxes } from "../tasks/outside.ts";
import { reminderKeys, remindersOfText } from "../tasks/reminders.ts";
import type {
  addTask,
  changeRepeat,
  moveTask,
  moveTasks,
  skipTask,
  stopRepeat,
  tickTask,
} from "../tasks/task-writes.ts";
import { readTasks, type Task } from "../tasks/tasks.ts";
import { pathKey } from "../vault/paths.ts";
import { readSettings } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { CallRecord, ReminderRow } from "../write/records.ts";
import { sha256 } from "../write/records.ts";
import { answerHeld, answerStaleSources } from "./boundary.ts";
import { classifyNote, readPolicy } from "./classify.ts";
import { publicOnly, type ScopedLink, shadowedLinks } from "./shadow.ts";

/** What a link to something hidden reads as: exactly what the resolver says of a missing one. */
const MISSING = { to: null, status: "broken" as const, reason: "no such note or file" };

/** In SQL, a note row `alias` that may be shown: classified public, and current. */
const shownSql = (alias: string) =>
  `${alias}.private = 0 and ${alias}.path not in (select path from failed union select path from held)`;

/** Things worked out from a whole scoped view, kept for as long as what it shows and the settings stay as they were. */
const memos = new WeakMap<SearchIndex, Map<string, { key: string; value: unknown }>>();

/** At most this many other notes using a file are read and counted for a guest. */
const OTHERS_CHECKED = 200;

/**
 * At most this many linking notes past the page are read and counted for a guest's Backlinks, as
 * OTHERS_CHECKED; past them the answer says there are more (Stream C's recheck, 27 November 2026:
 * a hub with 20,000 backlinks took 370 ms counted exactly, over the 200 ms budget).
 */
const BACKLINK_SOURCES_COUNTED = OTHERS_CHECKED;

export class Scope {
  readonly #index: SearchIndex;
  readonly #vault: Vault;
  /** Whether a note or file may be shown, without noting anything left out. */
  readonly #visible: (path: string) => boolean;
  /** The public notes by name and alias, so a name's work follows public namesakes alone. */
  readonly #names: PublicNames;
  /** Something was left out, so the CLI can say so once. */
  #leftOut = false;
  /** Linked notes read now for this answer: whether each is still public on disk. */
  readonly #targetNow = new Map<string, boolean>();

  constructor(index: SearchIndex, vault: Vault) {
    this.#index = index;
    this.#vault = vault;
    // Files of a change set aside after a crash count as unknown until it is settled.
    index.syncHeld();
    this.#visible = publicOnly(index);
    this.#names = index.publicNames();
  }

  #shadowed(): readonly ScopedLink[] {
    // Asked anew each time: kept where it is made (shadow.ts) only while the index is unchanged,
    // so a Scope used across an update never answers from a stale view.
    return shadowedLinks(this.#index);
  }

  /**
   * A note's text as read now, if it is still public under the current settings. `tell` false for a
   * note met only as a link's target: it is then let go without saying something was left out, so a
   * target gone private reads as a deleted one would (Codex review, 9 December 2026).
   */
  #readPublic(path: string, tell = true): string | undefined {
    let text: string;
    try {
      // Exact: the words classified are the file at this very path, never one a linked folder leads
      // to, whose own place (under Private, say) this path does not show (Codex review, 8 November
      // 2026).
      text = this.#vault.readExact(path).toString("utf8");
    } catch {
      return undefined;
    }
    // The index may not have caught up with an edit: the bytes read decide, not the index; and a
    // saved answer goes only while its sources may, as the index knows them now and they are on
    // disk (docs/answer-privacy-plan.md, section 4).
    if (
      classifyNote(path, text, readPolicy(this.#vault)) !== "public" ||
      answerHeld(this.#vault, path, text, this.#index)
    ) {
      if (tell) this.#leftOut = true;
      return undefined;
    }
    return text;
  }

  get leftOut(): boolean {
    return this.#leftOut;
  }

  /** Whether a note may be shown. A note the index does not know is not shown either. */
  shows(path: string): boolean {
    const ok = this.#index.privacyOf(path) === "public";
    if (!ok && this.#index.privacyOf(path) !== undefined) this.#leftOut = true;
    return ok;
  }

  /** Whether a file that is not a note may be shown: by the notes that use it. */
  #showsFile(path: string): boolean {
    const ok = this.#index.attachmentLeaving(path) === "public";
    if (!ok) this.#leftOut = true;
    return ok;
  }

  /** Whether a link's target may be shown, note or file. */
  #showsTarget(path: string): boolean {
    return /\.md$/i.test(path) ? this.shows(path) : this.#showsFile(path);
  }

  /**
   * A link as it reads to this audience: resolved among what it may see, so a hidden note neither
   * takes the link nor shows by its absence.
   */
  #resolve(link: LinkRef, from: string, notesNow = true): ResolvedLink {
    const resolver = this.#index.resolver();
    let r = resolver.resolve(link, from, this.#visible, this.#names);
    // A note the index still takes as public may have gone private on disk since it was read (an
    // outside edit before the watcher catches up): as read now, it neither takes the link nor dates
    // a task (Codex, 4 December 2026). It is passed over as a fresh index would pass it over, so a
    // public namesake takes the link instead (Fable's and Codex's reviews, 9 December 2026). A
    // caller that keeps only files' links asks with notesNow false, so no note is read for nothing.
    if (notesNow) {
      const gone = new Set<string>();
      while (r.to && /\.md$/i.test(r.to) && this.#showsTarget(r.to) && !this.#publicNow(r.to)) {
        // A link to its own note (`[[#Heading]]`) comes back to it whatever is passed over.
        if (gone.has(r.to)) return { ...r, ...MISSING };
        gone.add(r.to);
        const visible = this.#visible;
        const names = this.#names;
        r = resolver.resolve(link, from, (p) => !gone.has(p) && visible(p), {
          notes: (key) => names.notes(key).filter((p) => !gone.has(p)),
          aliases: (key) => names.aliases(key).filter((p) => !gone.has(p)),
        });
      }
    }
    return r.to && !this.#showsTarget(r.to) ? { ...r, ...MISSING } : r;
  }

  /**
   * Whether a linked note is public as read now, judged once for this scope's answer: read at its
   * very path and classified each time, never trusted from its size and time (a same-length private
   * version, a path made a link) nor without the saved-answer check (Codex review, 9 December 2026).
   */
  #publicNow(path: string): boolean {
    let ok = this.#targetNow.get(path);
    if (ok === undefined) {
      ok = this.#readPublic(path, false) !== undefined;
      this.#targetNow.set(path, ok);
    }
    return ok;
  }

  /** The note a name means, if it may be shown; a hidden one is "no such note", as a missing one. */
  findNote(name: string): { id: number; path: string; title: string; aliases: string[] } {
    const db = this.#index.db;
    const exact = db
      .prepare("select id, path, title, aliases from notes where path = ? or path = ?")
      .get(name, `${name}.md`) as { path: string } | undefined;
    const byPath = exact && this.#visible(exact.path) ? exact : undefined;
    const row = (byPath ??
      (() => {
        const r = this.#index.resolver().resolveTarget(name, "", false, this.#visible, this.#names);
        return r.to
          ? db.prepare("select id, path, title, aliases from notes where path = ?").get(r.to)
          : undefined;
      })()) as { id: number; path: string; title: string; aliases: string } | undefined;
    // As read now: a note gone private since the index read it (an outside edit before the watcher
    // catches up) is no such note either (Codex review, 27 November 2026).
    if (!row || !this.shows(row.path) || this.#readPublic(row.path) === undefined)
      throw new CommandError("not_found", `No note called "${name}".`);
    return { ...row, aliases: JSON.parse(row.aliases) };
  }

  /**
   * Open tasks in shown notes (step 18), each note read as it is now and checked public, every link
   * resolved among what may be seen: a hidden note can neither date a task nor change a list.
   */
  tasks(): (Task & { hash: string; key: string; notOwn?: true })[] {
    this.#noteHiddenNotes();
    const rows = this.#index.db
      .prepare(
        `select distinct n.path from tasks t join notes n on n.id = t.note where t.done = 0 and ${shownSql("n")} order by n.path`,
      )
      .all() as { path: string }[];
    const out: (Task & { hash: string; key: string; notOwn?: true })[] = [];
    for (const { path } of rows) {
      const text = this.#readPublic(path);
      if (text === undefined) continue;
      const hash = sha256(Buffer.from(text, "utf8"));
      const tasks = readTasks(path, text, (link) => this.#resolve(link, path).to ?? undefined);
      const keys = reminderKeys(path, text, tasks);
      // Not dated leaves out boxes that are not the person's list (tasks/outside.ts).
      const notOwn = notOwnBoxes(path, text);
      for (const t of tasks)
        out.push({
          ...t,
          hash,
          key: keys.get(t) as string,
          ...(notOwn ? { notOwn: true as const } : {}),
        });
    }
    return out;
  }

  /** Links in and out of a shown note, and unlinked mentions, from shown notes only. */
  links(name: string, o: { limit: number; mentions: boolean }) {
    const db = this.#index.db;
    const note = this.findNote(name);
    // Each note is read and judged once in this call, so a note judged readable for one part of the
    // answer (a destination, a row, a table row) is never refused for another, and one refused is
    // refused everywhere (Codex recheck, 27 November 2026).
    const reads = new Map<string, string | undefined>();
    const read = (p: string) => {
      if (!reads.has(p)) reads.set(p, this.#readPublic(p));
      return reads.get(p);
    };
    // Every link out is resolved again among what may be seen, broken ones too: a broken heading
    // link into a hidden note must not name that note.
    // The note's embeds of daily blocks as they resolve here, for "no double showing" below.
    const dayEmbeds: Array<{ day: string; anchor: string }> = [];
    const outgoing = (
      db
        .prepare(
          "select raw, target, anchor, display, embed, source, line from links where src = ? order by line, rowid",
        )
        .all(note.id) as {
        raw: string;
        target: string;
        anchor: string | null;
        display: string | null;
        embed: number;
        source: string;
        line: number;
      }[]
    ).map((l) => {
      const r = this.#resolve(
        {
          raw: l.raw,
          target: l.target,
          ...(l.anchor ? { anchor: l.anchor } : {}),
          ...(l.display ? { display: l.display } : {}),
          embed: l.embed === 1,
          source: l.source as LinkRef["source"],
          line: l.line,
        },
        note.path,
      );
      // A destination gone private since the index read it is named as no note (Codex review).
      if (r.to && /\.md$/i.test(r.to) && read(r.to) === undefined) Object.assign(r, MISSING);
      if (
        r.to &&
        r.status === "ok" &&
        l.embed === 1 &&
        l.source === "body" &&
        l.anchor?.startsWith("^")
      )
        dayEmbeds.push({ day: r.to, anchor: l.anchor });
      return {
        raw: l.raw,
        to: r.to,
        status: r.status,
        ...(r.reason ? { reason: r.reason } : {}),
        embed: l.embed === 1,
        line: l.line,
      };
    });
    // Backlinks: links from shown notes that reach this one, plus links whose global target is a
    // hidden note but which, among what may be seen, reach this one.
    const shadowIn = this.#shadowed()
      .filter((l) => l.dest === note.path && l.status === "ok" && l.src !== note.path)
      .map((l) => ({
        id: l.srcId,
        path: l.src,
        raw: l.raw,
        line: l.line,
        source: l.source,
        embed: l.embed ? 1 : 0,
        k: l.order,
      }));
    // Passages this note already shows through its embeds are left out (night filing), before
    // counting and paging; only ever rows of notes that may be seen. Judged by the day's lines, so
    // a shadow link (reaching this note only among what may be seen) is left out as a direct one
    // is: a private namesake never brings an echoed passage back (Codex, 29 November 2026).
    // The embeds as they resolve here, never their global destinations: a private namesake of the
    // day must not bring an echoed passage back either (Codex recheck, 29 November 2026).
    const spans = coveredSpans(this.#index, read, note, (p) => this.shows(p), dayEmbeds);
    const isCovered = (b: { path: string; line: number; source: string }) =>
      b.source !== "property" && inSpans(spans, b.path, b.line);
    const direct = (
      db
        .prepare(
          `select n.id, n.path, l.raw, l.line, l.source, l.embed, l.rowid k from links l join notes n on n.id = l.src
         where l.dest = ? and l.status = 'ok' and n.id != ? and ${shownSql("n")} order by n.path, l.line, l.rowid`,
        )
        .all(note.path, note.id) as {
        id: number;
        path: string;
        raw: string;
        line: number;
        source: string;
        embed: number;
        k: number;
      }[]
    ).filter((b) => !isCovered(b));
    // A source that may not be read now (gone private since the index read it, before the watcher
    // catches up) shows no row at all: never its path, line or indexed words (Desk, 24 November
    // 2026, as for unlinked mentions), and is left out of the count. Every source counted is read
    // and judged in full, once (`read`), the page's and the rest alike, up to a cap past the page;
    // past it the answer says there are more, never taking the index's count, which still holds
    // sources gone private (Stream C's recheck, 27 November 2026).
    // Direct and shadowed rows in one order, SQLite's own (path bytes, line, the link's place in the
    // index), so a private namesake changes neither the page nor its order (Codex, 7 December 2026).
    const back: typeof direct = [];
    let backlinkCount = 0;
    let more = false;
    let past = 0;
    for (const b of [...direct, ...shadowIn.filter((l) => !isCovered(l))].sort(
      (a, b) => byteOrder(a.path, b.path) || a.line - b.line || a.k - b.k,
    )) {
      const capped =
        !reads.has(b.path) && back.length >= o.limit && ++past > BACKLINK_SOURCES_COUNTED;
      // Past the cap, "more" is said only of a source read and judged public, never of the index's
      // word alone (Codex recheck 3); the search for one stops after as many reads again.
      // A search that ends on refused sources leaves the count incomplete: said as "more", never as
      // an exact count, which would let the sources refused decide it (Codex, 29 November 2026).
      if (capped && past > 2 * BACKLINK_SOURCES_COUNTED) {
        more = true;
        break;
      }
      if (read(b.path) === undefined) continue;
      if (capped) {
        more = true;
        break;
      }
      if (back.length < o.limit) back.push(b);
      backlinkCount++;
    }
    // The index's paragraph only while the index holds the very bytes judged public (one statement,
    // so an index job committing a newer version meanwhile cannot slip in words never judged: Codex
    // recheck 3, 27 November 2026); else the link's own line, read from the judged bytes, as words.
    const paraOf = db.prepare(
      "select n.hash = ? as same, (select p.text from paras p where p.note = n.id and p.line <= ? order by p.line desc limit 1) as text from notes n where n.id = ?",
    );
    const paragraphAt = (id: number, path: string, line: number) => {
      const text = read(path);
      if (text === undefined) return "";
      const r = paraOf.get(sha256(Buffer.from(text, "utf8")), line, id) as
        | { same: number; text: string | null }
        | undefined;
      if (r?.same) return r.text ?? "";
      const own = text.split("\n")[line - 1] ?? "";
      return textOf(parseTree(own.replace(/<\/?[a-z][^<>]*>/gi, " ")))
        .replace(/\s+/g, " ")
        .trim();
    };
    const embedLabel = (raw: string) => {
      const anchor = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1).replace(/\|.*$/, "") : "";
      if (!anchor) return "Embeds this note";
      if (anchor.startsWith("^")) return "Embeds a paragraph from this note";
      return `Embeds the section "${anchor.split("#").pop()}"`;
    };
    // A row of a table, read from the note's bytes only when they may be shown (the Private
    // rule, as the passage itself).
    // A table row is read from the same judged text as its source's check (`read`), so a source
    // never passes its check and is then refused for its row (Codex review, 27 November 2026).
    const rowOf = backlinkRows(this.#index, read);
    const backlinks = back.map((b) => {
      const inRow = rowOf(b);
      return {
        from: b.path,
        raw: b.raw,
        line: b.line,
        embed: b.embed === 1,
        text: inRow
          ? inRow.text
          : b.source === "property"
            ? // As words, the way the link reads, never its brackets.
              `In its properties: ${propertyWords(b.raw)}`
            : b.embed === 1
              ? embedLabel(b.raw)
              : paragraphAt(b.id, b.path, b.line),
        ...(inRow ? { row: inRow.row } : {}),
      };
    });
    const names = [note.title, ...note.aliases];
    const candidates = new Set<number>();
    if (o.mentions)
      for (const n of names)
        for (const id of matchingNotes(this.#index, `"${n}"`, 300, { publicOnly: true }))
          candidates.add(id);
    const linked = new Set<string>(shadowIn.map((l) => l.path));
    if (candidates.size)
      for (const r of db
        .prepare(
          "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok'",
        )
        .all(note.path) as { path: string }[])
        linked.add(r.path);
    const unlinked: MentionPassage[] = [];
    const noteOf = db.prepare("select path, title, hash from notes where id = ?");
    const parasOf = db.prepare("select text, line from paras where note = ? order by pos");
    for (const id of candidates) {
      const n = noteOf.get(id) as { path: string; title: string; hash: string | null };
      if (n.path === note.path || linked.has(n.path) || !this.shows(n.path)) continue;
      const paras = parasOf.all(id) as { text: string; line: number }[];
      if (!paras.some((p) => names.some((name) => mentions(p.text, name)))) continue;
      // The note's bytes read only when they may be shown, as Backlinks' are; a note that may not
      // be read now (gone private since the index read it) shows no passage at all (Claude review).
      const raw = read(n.path);
      if (raw === undefined) continue;
      const text = indexedText(() => raw, n.path, n.hash);
      unlinked.push(...mentionPassages(n.path, n.title, paras, names, text));
    }
    unlinked.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    this.#noteHiddenNotes();
    return {
      note: note.path,
      outgoing,
      backlinks,
      backlinkCount,
      ...(more ? { more: true } : {}),
      unlinked,
    };
  }

  /**
   * The links between two shown notes, both ways, as they reach among what may be seen: a link
   * whose global target is a hidden note counts where, among shown notes, it reaches the other.
   */
  linksBetween(
    a: string,
    b: string,
    // Found already, when the caller names them too: looked up again, a name could by now mean
    // another note, and one pair would be told with another's words (OpenAI review, 13 December 2026).
    x = this.findNote(a),
    y = this.findNote(b),
  ): LinkPassage[] {
    const judgedX = this.#readPublic(x.path);
    const judgedY = this.#readPublic(y.path);
    // Gone private since it was found: no such note, as if found now, so its path goes nowhere.
    if (judgedX === undefined || judgedY === undefined)
      throw new CommandError("not_found", `No note called "${judgedX === undefined ? a : b}".`);
    const hashOf = (text: string) => sha256(Buffer.from(text, "utf8"));
    const sides = new Map([
      [x.path, { text: judgedX, hash: hashOf(judgedX) }],
      [y.path, { text: judgedY, hash: hashOf(judgedY) }],
    ]);
    const db = this.#index.db;
    const rows: {
      src: number;
      from: string;
      to: string;
      raw: string;
      line: number;
      source: string;
      embed: number;
      order: number;
    }[] = [];
    for (const [s, d] of [
      [x, y],
      [y, x],
    ] as const) {
      if (s.path === d.path) continue;
      for (const r of db
        .prepare(
          `select l.src src, l.raw raw, l.line line, l.source source, l.embed embed, l.rowid "order" from links l join notes n on n.id = l.src
           where l.src = ? and l.dest = ? and l.status = 'ok' and ${shownSql("n")} order by l.line, l.rowid`,
        )
        .all(s.id, d.path) as {
        src: number;
        raw: string;
        line: number;
        source: string;
        embed: number;
        order: number;
      }[])
        rows.push({ ...r, from: s.path, to: d.path });
      for (const l of this.#shadowed())
        if (l.src === s.path && l.dest === d.path && l.status === "ok")
          rows.push({
            src: l.srcId,
            from: s.path,
            to: d.path,
            raw: l.raw,
            line: l.line,
            source: l.source,
            embed: l.embed ? 1 : 0,
            order: l.order,
          });
    }
    this.#noteHiddenNotes();
    // Links on one line keep their order in the source, so a hidden namesake never shows in it.
    rows.sort(
      (p, q) =>
        (p.from === x.path ? 0 : 1) - (q.from === x.path ? 0 : 1) ||
        p.line - q.line ||
        p.order - q.order,
    );
    // The words come from the index only while it holds the very bytes judged public; else the
    // link's own line, read from those bytes (as Backlinks; Codex review, 13 December 2026).
    return rows.flatMap((r) => {
      const p = passageOf(this.#index, r);
      const judged = sides.get(r.from);
      if (p.kind !== "text" || !judged) return [p];
      const at = this.#paragraphAt(judged, r.src, r.line);
      // The note was edited since it was indexed and that line no longer holds the link: its words
      // now are about something else, so they are not given as what links the two.
      if (!at.indexed && !at.line.includes(r.raw.normalize("NFC"))) return [];
      return [{ ...p, text: at.text, headings: at.headings }];
    });
  }

  /**
   * The paragraph a link's line is in and the headings above it: the index's only while the index
   * holds the very bytes judged public (one statement, so an index job committing a newer version
   * meanwhile cannot slip in words never judged: Codex recheck 3, 27 November 2026); else the line
   * itself, read from the judged bytes, as words, with no headings.
   */
  #paragraphAt(
    judged: { text: string; hash: string },
    id: number,
    line: number,
  ): { text: string; headings: string[]; indexed: boolean; line: string } {
    const r = this.#index.db
      .prepare(
        `select n.hash = ? as same, p.text as text, p.heading_path as headings from notes n
         left join paras p on p.note = n.id and p.pos =
           (select q.pos from paras q where q.note = n.id and q.line <= ? order by q.line desc limit 1)
         where n.id = ?`,
      )
      .get(judged.hash, line, id) as
      | { same: number; text: string | null; headings: string | null }
      | undefined;
    if (r?.same) {
      let headings: string[] = [];
      try {
        headings = (JSON.parse(r.headings ?? "[]") as string[]).slice(1);
      } catch {
        // A row that does not read has no headings to show.
      }
      return { text: r.text ?? "", headings, indexed: true, line: "" };
    }
    const own = judged.text.split("\n")[line - 1] ?? "";
    return {
      indexed: false,
      line: own.normalize("NFC"),
      text: textOf(parseTree(own.replace(/<\/?[a-z][^<>]*>/gi, " ")))
        .replace(/\s+/g, " ")
        .trim(),
      headings: [],
    };
  }

  /** A shown note typeset: an embed or an attachment that may not be shown renders as missing. */
  render(
    name: string,
    hrefs: Pick<
      RenderEnvironment,
      "noteHref" | "fileHref" | "tagHref" | "mermaid" | "editable" | "codeAndPictures" | "emoji"
    >,
  ) {
    const note = this.findNote(name);
    const text = this.#readPublic(note.path);
    if (text === undefined) throw new CommandError("not_found", `No note called "${name}".`);
    const rendered = renderNote(note.path, text, {
      resolve: (link, from) => this.#resolve(link, from),
      read: (p) => {
        if (!this.#showsTarget(p)) return undefined;
        if (/\.md$/i.test(p)) return this.#readPublic(p);
        try {
          return this.#vault.readExact(p).toString("utf8");
        } catch {
          return undefined;
        }
      },
      ...hrefs,
    });
    const row = this.#index.db
      .prepare("select folder, tags, aliases, mtime from notes where id = ?")
      .get(note.id) as { folder: string; tags: string; aliases: string; mtime: number };
    return {
      note,
      text,
      rendered,
      meta: {
        folder: row.folder,
        tags: JSON.parse(row.tags) as string[],
        aliases: JSON.parse(row.aliases) as string[],
        modified: row.mtime,
        private: false,
      },
    };
  }

  /** Days with a shown daily note, in a month. */
  dailyDays(month: string): string[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.#vault.resolve("Daily"));
    } catch {
      names = [];
    }
    return names
      .filter((n) => n.startsWith(`${month}-`) && /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .filter((n) => this.shows(`Daily/${n}`))
      .map((n) => n.slice(0, 10))
      .sort();
  }

  /** Whether a day's note exists and may be shown: a hidden one does not exist here. */
  dailyExists(path: string): boolean {
    return this.#index.privacyOf(path) !== undefined && this.shows(path);
  }

  /** For reads made elsewhere (a context bundle): say once that notes were left out, if any are hidden. */
  noteHidden(): void {
    this.#noteHiddenNotes();
  }

  /** Whether any hidden note exists at all, to say once that some were left out. */
  #noteHiddenNotes(): void {
    const any = this.#index.db
      .prepare(`select 1 from notes n where not (${shownSql("n")}) limit 1`)
      .get();
    if (any) this.#leftOut = true;
  }

  /**
   * Search for this audience. With `pdfs`, PDFs' pages too (docs/capture-step4-1b-plan.md,
   * section 4), each PDF hit checked again against the vault before it is answered, as notes are:
   * its file as the index holds it, and every note that refers to it unchanged on disk. On any
   * disagreement the index is brought up to date and the whole search run again, so no hit, count
   * or order comes from the older picture; if it disagrees twice, the PDF hits are left out. With
   * `pictures`, words read from pictures too (docs/capture-step5-plan.md, part B item 3), checked
   * as PDFs are, the note a picture hit opens in among the notes checked.
   */
  search(
    query: string,
    o: { limit: number; now?: number; pdfs?: boolean; pictures?: boolean },
  ): SearchResult[] {
    for (let attempt = 0; ; attempt++) {
      const results = this.#searchOnce(query, o);
      if (!o.pdfs && !o.pictures) return results;
      const files = results.filter(isFileHit);
      // A note that took a picture's hit names the picture: checked as a picture hit is, with the
      // note itself among those checked, so the picture it names is still one it shows (Codex).
      const folded = results.filter((r) => r.picture !== undefined);
      const also = { rerun: false };
      const stale = this.#stalePdfs(
        [...files.map((r) => r.path), ...folded.map((r) => r.picture?.path as string)],
        [
          ...files.flatMap((r) => (r.shownIn ? [r.shownIn.path] : [])),
          ...folded.map((r) => r.path),
        ],
        also,
      );
      if (stale.size === 0 && !also.rerun) return results;
      if (attempt >= 1) {
        this.#leftOut = true;
        return results
          .filter((r) => !isFileHit(r))
          .map(({ picture: _, ...r }) => r as SearchResult);
      }
      try {
        this.#index.syncPaths([...stale]);
      } catch {
        // Left as it was: asked again below, and left out if still not current.
      }
    }
  }

  /**
   * Where a search's words sit in a picture, for the outline over it (docs/capture-step5-plan.md,
   * part B item 3): only for a picture this audience may see, judged as search judges it, with the
   * index current for it and every note that refers to it; otherwise none, the same as a picture
   * with no lines, so the answer never says whether a private picture exists.
   */
  pictureOutline(path: string, words: string[]): Box[] {
    if (this.#index.attachmentLeaving(path) !== "public") return [];
    // A note linking it not as the index read it: the index brought up to date for it and asked
    // once more, as a search is (docs/decisions.md, 6 December 2026), so a private note's edit
    // changes nothing here once read.
    for (let attempt = 0; ; attempt++) {
      const also = { rerun: false };
      const stale = this.#stalePdfs([path], [], also);
      if (stale.size === 0 && !also.rerun) break;
      if (attempt >= 1 || this.#index.attachmentLeaving(path) !== "public") return [];
      try {
        this.#index.syncPaths([...stale]);
      } catch {
        return [];
      }
    }
    return pictureOutline(this.#index, this.#vault, path, words);
  }

  /**
   * Of these PDFs, and the notes that refer to them, the paths where the vault and the index
   * disagree now: a PDF whose size or time differ from its row (its bytes may have changed), a
   * referring note whose text is not the one indexed (a private tag added, a link removed), or
   * either gone.
   */
  #stalePdfs(
    pdfs: string[],
    notes: string[] = [],
    also: { rerun: boolean } = { rerun: false },
  ): Set<string> {
    const out = new Set<string>();
    if (pdfs.length === 0) return out;
    const row = this.#index.db.prepare(
      "select size, mtime from files where path = ? and kind = 'file' and ftype in ('pdf', 'picture')",
    );
    const hashOf = this.#index.db.prepare("select hash from notes where path = ?");
    // A note a picture hit opens in: still the one indexed, so it is still one this audience may
    // see (a private tag added meanwhile) and still shows the picture.
    for (const path of new Set(notes)) {
      const was = hashOf.get(path) as { hash: string | null } | undefined;
      let text: string;
      try {
        text = this.#vault.readExact(path).toString("utf8");
      } catch {
        out.add(path);
        continue;
      }
      if (!was?.hash || was.hash !== sha256(Buffer.from(text))) out.add(path);
      // Current, but the index may have read it as private since the hit was ranked (the indexing
      // worker writes while this reads; Codex's review of c-restricted-agents): ranked again.
      else if (this.#index.privacyOf(path) !== "public") also.rerun = true;
      // A saved answer, its own words unchanged, is public only while its sources are as the index
      // read them and still public (as Files' check, files/fresh.ts): one gone private since keeps
      // the answer's name and path back (Codex recheck of design (a'), finding 4).
      else {
        const sources = answerStaleSources(this.#vault, path, this.#index);
        if (sources.length > 0 || answerHeld(this.#vault, path, text, this.#index)) {
          out.add(path);
          for (const p of sources) out.add(p);
        }
      }
    }
    // Every note linking each file, as the index read it, and then the index's own judgement asked
    // afresh, so an edit it took in meanwhile is in it (`referrersCurrent`; docs/decisions.md, 6
    // December 2026). Each note read once in the pass, however many hits it links.
    const seen = new Map<string, boolean>();
    for (const path of new Set(pdfs)) {
      const was = row.get(path) as { size: number; mtime: number } | undefined;
      const now = this.#vault.stat(path);
      // A link on the way: a folder moved under Private and linked back keeps size and time.
      if (
        !was ||
        !now ||
        now.size !== was.size ||
        now.mtimeMs !== was.mtime ||
        this.#vault.throughLink(path)
      )
        out.add(path);
      // Its notes already read into the index where they had changed: only a search run again sees
      // that, and the file itself is not read again for it.
      // A linking note not as indexed: named, so the search brings the index up to date and runs
      // again; until then the file is not given. Not public now (its set leaves out a file more
      // notes link than are read): the search runs again, and no longer chooses it.
      const { state, stale } = this.#index.referrersCurrent(path, seen);
      for (const s of stale) out.add(s);
      if (state !== "current" || this.#index.attachmentLeaving(path) !== "public")
        also.rerun = true;
    }
    return out;
  }

  #searchOnce(
    query: string,
    o: { limit: number; now?: number; pdfs?: boolean; pictures?: boolean },
  ): SearchResult[] {
    this.#noteHiddenNotes();
    // The index may not have caught up with an edit that made a note private: each result is
    // checked against its file as it is now, as the Files panel's pages are, before its passage
    // leaves (Codex review of daily search, 31 October 2026).
    const results = guarded(
      this.#index,
      this.#vault,
      "public",
      () =>
        search(this.#index, query, {
          limit: o.limit,
          ...(o.now !== undefined ? { now: o.now } : {}),
          ...(o.pdfs ? { pdfs: true } : {}),
          ...(o.pictures ? { pictures: true } : {}),
          publicOnly: true,
        }),
      // Notes only: a PDF's or picture's hit is checked by #stalePdfs, by its file and its
      // referring notes.
      (results) => results.filter((r) => !isFileHit(r)).map((r) => r.path),
      (results, bad) => {
        // Said only for a note still there: one deleted meanwhile was not left out for privacy.
        if ([...bad].some((p) => this.#vault.stat(p) !== undefined)) this.#leftOut = true;
        return results.filter((r) => !bad.has(r.path));
      },
      () => {
        this.#leftOut = true;
        return [];
      },
    );
    // A note the check brought up to date as private is hidden now: said once, as any other.
    this.#noteHiddenNotes();
    return results;
  }

  /**
   * Spelling (docs/spelling-plan.md, section 7): what the engine may know for this audience. Your
   * words from public notes only; never your dictionary or remembered choices, so nothing can tell
   * whether a private name exists; the note in front of you only if it may be shown.
   */
  spellSources(english: English, path?: string): SpellSources {
    const index = this.#index;
    return {
      english,
      known: (keys) => index.spellKnown(keys, true),
      near: (word) => index.spellNear(word, true),
      // The note in front of you weighs more, if it may be shown; no context, whose links and days
      // run through private notes' rows (docs/completion-plan.md, section 8).
      prefix: (start, limit) =>
        index.spellPrefix(start, true, limit, path && this.shows(path) ? { note: path } : {}),
      // No names: the names index is shared with private notes, so finding a public name would take
      // time that follows how many private names share the start (Codex, 3 November 2026). Names
      // complete in the editor, which is not a restricted caller; words still complete here.
      dictionary: new Set(),
      // Abbreviations defined in public notes only (docs/completion-plan.md, 15.5).
      shorts: (shorts) => index.abbrevShorts(shorts, true),
      ...(path && this.shows(path) ? { inNote: index.spellNoteWords(path, true) } : {}),
    };
  }

  /**
   * The tag and property menus (docs/completion-plan.md, 15.2) for this audience: public notes
   * only, read through indexes of public rows alone; the note in front of you weighs more if it
   * may be shown, and no context, whose links and days run through private notes' rows.
   */
  factTags(start: string, limit: number, path?: string) {
    return this.#index.factTags(start, true, limit, this.#factNear(path));
  }

  factKeys(start: string, limit: number, path?: string) {
    return this.#index.factKeys(start, true, limit, this.#factNear(path));
  }

  factValues(key: string, start: string, limit: number, path?: string) {
    return this.#index.factValues(key, start, true, limit, this.#factNear(path));
  }

  /**
   * Abbreviations' definitions (docs/completion-plan.md, 15.5) for this audience: public notes only;
   * the note in front of you weighs more if it may be shown.
   */
  factAbbrevs(q: { shorts?: readonly string[]; long?: string; short?: string }) {
    // The listing names the notes that define each: only those still public as read now, since
    // the index may not have caught up with a private tag just added (Codex review). The meanings
    // are read from what is left.
    const fresh = new Map<string, boolean>();
    return this.#index.factAbbrevs(q, true).filter((r) => {
      let ok = fresh.get(r.path);
      if (ok === undefined) {
        ok = this.#readPublic(r.path) !== undefined;
        fresh.set(r.path, ok);
      }
      return ok;
    });
  }

  /** The note in front of you, for weighing, if it may be shown. */
  factNote(path?: string): string | undefined {
    return path && this.shows(path) ? path : undefined;
  }

  #factNear(path?: string) {
    return path && this.shows(path) ? { note: path } : {};
  }

  /** Which English is suggested: a setting, no secret. */
  spellEnglish(): English {
    return readSettings(this.#vault).settings.english;
  }

  /** The table suggestion's answer, only for a note this reader may see now. */
  notPrivateAsked(path: string): boolean {
    return (
      this.noteText(path) !== undefined &&
      readSettings(this.#vault).settings.not_private.includes(path)
    );
  }

  /** A note's text as saved, if it may be shown (smart tables' reading commands). */
  noteText(path: string): string | undefined {
    return this.shows(path) ? this.#readPublic(path) : undefined;
  }

  /**
   * The vault's tables this audience may see (smart tables' `tables list`), at most `limit`. Only
   * notes the index holds as public are matched and ranked, so private words never steer the
   * answer; each is read again, and listed only if its bytes are public and are the very text the
   * index read (its hash), so a heading or columns from an older file at the same path never show
   * (Codex review). Whether something was left out is said whatever the words asked: some table
   * is in a note not known to be public.
   */
  tables(find: string | undefined, limit: number): IndexedTable[] {
    const out: IndexedTable[] = [];
    const seen = new Map<string, boolean>();
    for (const { hash, ...t } of this.#index.tablesRead(find, true)) {
      if (out.length >= limit) break;
      let ok = seen.get(t.path);
      if (ok === undefined) {
        ok = this.#sameAndPublic(t.path, hash);
        seen.set(t.path, ok);
      }
      // A note held public whose file is no longer (or no longer the text read) is left out, and
      // said so: only words the index held public matched it (Codex recheck).
      if (ok) out.push(t);
      else this.#leftOut = true;
    }
    if (this.#index.hasHiddenTables()) this.#leftOut = true;
    return out;
  }

  /**
   * Every public note holding a table, as it is now (Coming up's dates, smart tables step 9): the
   * index names the notes held public, and each file's bytes decide, so a note made private since
   * is left out.
   */
  *tableNotes(): Generator<{ path: string; title: string; text: string }> {
    const seen = new Set<string>();
    for (const t of this.#index.tablesRead(undefined, true)) {
      if (seen.has(t.path)) continue;
      seen.add(t.path);
      // Public now and the very text the index read (its hash), so the title given with it is that
      // text's, never an earlier note's at the same path (Codex review).
      const text = this.#publicAsRead(t.path, t.hash);
      if (text !== undefined) yield { path: t.path, title: t.title, text };
      else this.#leftOut = true;
    }
  }

  /** The file's text, when it is public now and is the text the index read (by its hash). */
  #publicAsRead(path: string, hash: string): string | undefined {
    let text: string;
    try {
      text = this.#vault.readExact(path).toString("utf8");
    } catch {
      return undefined;
    }
    if (classifyNote(path, text, readPolicy(this.#vault)) !== "public") return undefined;
    return sha256(Buffer.from(text, "utf8")) === hash ? text : undefined;
  }

  /** The file at `path` is public now and is the text the index read (by its hash). */
  #sameAndPublic(path: string, hash: string): boolean {
    let bytes: Buffer;
    try {
      bytes = this.#vault.readExact(path);
    } catch {
      return false;
    }
    const text = bytes.toString("utf8");
    if (classifyNote(path, text, readPolicy(this.#vault)) !== "public") return false;
    // As the index hashed it: the text read as UTF-8.
    return sha256(Buffer.from(text, "utf8")) === hash;
  }

  /** A note's text for spelling, if it may be shown. */
  spellText(path: string): string | undefined {
    return this.shows(path) ? this.#readPublic(path) : undefined;
  }

  /** Your words for this audience: public notes only. */
  spellTop(limit: number) {
    return this.#index.spellTop(limit, true);
  }

  /** Your recent and frequent emoji for this audience: public notes only (docs/emoji-plan.md). */
  emojiUses(limit: number) {
    return this.#index.emojiUses(true, limit);
  }

  spellRare(most: number, limit: number) {
    return this.#index.spellRare(most, true, limit);
  }

  /** Matches inside one note; none, as for a missing note, if it may not be shown. */
  matchesInNote(query: string, path: string, limit: number) {
    if (!this.shows(path)) return { matches: [], total: 0 };
    return matchesInNote(this.#index, query, path, limit, { publicOnly: true });
  }

  /** One folder's rows for the Files panel, from the public side of the index alone. */
  filesList(input: TreeInput, now: number): FilesList {
    this.#noteHiddenNotes();
    return listFolder(this.#index, this.#vault, "public", now, input);
  }

  /**
   * A note's own files (docs/note-files-plan.md, section 8), for a reader who may not see private
   * notes. Nothing is taken from the index's last reading alone: the note is read as it is now and
   * must be public by its bytes and the settings of this moment; its links are parsed from those
   * bytes and resolved among what may be seen; each file must be public by the notes that use it,
   * those notes checked against their bytes now (`freshlyPublic`); "other notes" counts only notes
   * public now. Whatever cannot be confirmed is left out, so the list may be shorter while the
   * index catches up, never longer. A note that may not be read is answered as a missing one.
   */
  noteFiles(path: string): NoteFile[] {
    const missing = () => new CommandError("not_found", `No note called "${path}".`);
    if (!/\.md$/i.test(path) || !this.shows(path)) throw missing();
    const text = this.#readPublic(path);
    if (text === undefined) throw missing();
    // A change of the private tags not yet taken in by the index: nothing is said of any file.
    if (!this.policyAgrees()) {
      this.#leftOut = true;
      return [];
    }
    const db = this.#index.db;
    const uses: FileUse[] = [];
    for (const link of parseNote(path, text).links) {
      const to = this.#resolve(link, path, false).to;
      if (!to || /\.md$/i.test(to)) continue;
      uses.push({ dest: to, embed: link.embed, source: link.source, line: link.line });
    }
    const known = db.prepare("select 1 from files where path = ? and kind = 'file'");
    // Who may use the file: notes whose link the index resolved to it, and notes whose link names
    // it (by its key) but went elsewhere for everyone, since a private namesake can take a link a
    // guest's resolution gives this file (Codex review). Each is read now and its links resolved
    // as this reader sees them, so the count is the guest's own, never the index's.
    const users = db.prepare(
      `select distinct n.path as path from links l join notes n on n.id = l.src
       where (l.dest = ? or l.key = ?) and n.path != ? and ${shownSql("n")}
       limit ${OTHERS_CHECKED}`,
    );
    const reaches = new Map<string, Set<string> | null>();
    const reachedBy = (note: string): Set<string> | null => {
      let got = reaches.get(note);
      if (got !== undefined) return got;
      const text = this.#readPublic(note);
      got =
        text === undefined
          ? null
          : new Set(
              parseNote(note, text)
                .links.map((l) => this.#resolve(l, note, false).to)
                .filter((t): t is string => !!t),
            );
      reaches.set(note, got);
      return got;
    };
    /** The file as it is on disk now: a plain file at this very path, through no link. */
    const sizeNow = (file: string): number | undefined => {
      try {
        const { fd, size } = this.#vault.open(file, { exact: true });
        closeSync(fd);
        return size;
      } catch {
        return undefined;
      }
    };
    /** Every namesake this reader may see, confirmed as public now; else undefined. */
    const namesakesNow = (file: string): string[] | undefined => {
      const all = this.#index.resolver().namesakes(file, this.#visible);
      const notes = all.filter((p) => /\.md$/i.test(p));
      if (unsafe(this.#index, this.#vault, notes).size > 0) return undefined;
      // A namesake file only shapes the link's form: past the notes a check reads, the index's
      // judgement stands, so it never hides the file the note links (Claude review of
      // c-restricted-agents, 6 December 2026).
      if (
        all.some(
          (p) =>
            !/\.md$/i.test(p) &&
            !freshlyPublic(this.#index, this.#vault, p, { beyondRead: "trust", leaving: true }),
        )
      )
        return undefined;
      return all;
    };
    const out: NoteFile[] = [];
    for (const f of groupUses(uses)) {
      if (!known.get(f.dest)) continue;
      const size = sizeNow(f.dest);
      // Only the namesakes this reader may see weigh on the link, so it never hints at a hidden
      // one; one whose evidence is stale leaves the file out, as the link would tell of it.
      const namesakes =
        size === undefined ||
        !this.#showsFile(f.dest) ||
        !freshlyPublic(this.#index, this.#vault, f.dest, { leaving: true })
          ? undefined
          : namesakesNow(f.dest);
      if (size === undefined || namesakes === undefined) {
        this.#leftOut = true;
        continue;
      }
      const rows = users.all(f.dest, LinkResolver.keyOf(f.dest), path) as { path: string }[];
      // Each counted note is read now, so a file used by thousands (a logo) is counted among the
      // first few hundred only: fewer, never more (Claude review).
      if (rows.length === OTHERS_CHECKED) this.#leftOut = true;
      let others = 0;
      for (const r of rows) {
        const to = reachedBy(r.path);
        if (to === null) this.#leftOut = true;
        else if (to.has(f.dest)) others++;
      }
      out.push(toFile(f, size, others, namesakes));
    }
    return out;
  }

  /** A folder's overview. A private or unknown folder is answered as one that is not there. */
  folderView(input: { path: string; limit: number; after?: string | undefined }) {
    const out = viewFolder(this.#index, this.#vault, "public", input);
    if (!out) throw new CommandError("not_found", `No folder called "${input.path}".`);
    return folderViewOutput.parse(out);
  }

  /**
   * The trash's public part: files public when deleted and public under the policy of this moment,
   * read from the trash itself, never from the index (trash plan 4.11).
   */
  trashList(): Deletion[] {
    return publicTrash(trashReader(this.#vault.root), readPolicy(this.#vault), (path) =>
      this.#index.attachmentLeaving(path),
    );
  }

  /**
   * A page of the trash's public part, newest first, with a single note's title and first words
   * where the trash's index read the very bytes judged public. The page is cut after leaving out,
   * so its length and `next` say nothing of what is hidden.
   */
  trashPage(o: { limit: number; after?: string | undefined }): {
    deletions: Array<{ deletion: Deletion; summary?: { title: string; first: string } }>;
    next?: string;
  } {
    const c = parseCursor(o.after);
    const all = this.trashList().filter(
      (d) => !c || d.deletedAt < c.at || (d.deletedAt === c.at && d.id < c.id),
    );
    const page = all.slice(0, o.limit);
    let index: ReturnType<typeof trashIndexAt> | undefined;
    try {
      index = trashIndexAt(this.#index.cacheDir);
      index.update(trashReader(this.#vault.root));
    } catch {
      index = undefined;
    }
    const last = page.at(-1);
    return {
      deletions: page.map((d) => {
        const summary = !d.entries ? index?.summary(d.id, d.path, d.hash) : undefined;
        return { deletion: d, ...(summary ? { summary } : {}) };
      }),
      ...(all.length > o.limit && last ? { next: cursorOf(last) } : {}),
    };
  }

  /**
   * The trash searched among its public part only: rows hidden before any cut or ranking, no typo
   * help, as the main search does for this reader (trash plan 4.11).
   */
  async trashSearch(query: string, o: { limit: number; now?: number }): Promise<TrashHit[]> {
    const index = trashIndexAt(this.#index.cacheDir);
    const reader = trashReader(this.#vault.root);
    await index.ready(reader);
    // Judged after indexing, never before: a manifest made private while it yielded counts. The
    // search that follows runs in this same turn, each row checked against this judgement.
    const shown = this.trashList();
    return searchTrash(index, query, {
      limit: o.limit,
      shown,
      ...(o.now !== undefined ? { now: o.now } : {}),
    });
  }

  /**
   * One deletion of the trash's public part, and one of its public files read from its saved copy.
   * Anything hidden is answered exactly as something not there.
   */
  trashShow(id: string, path?: string): { deletion: Deletion; path?: string; bytes?: Buffer } {
    const missing = () =>
      new PlainError("not_found", "Nothing in the trash is called that, or it holds no such file.");
    const d = this.trashList().find((x) => x.id === id);
    if (!d) throw missing();
    const pick = path ?? (d.entries ? undefined : d.path);
    if (pick === undefined) return { deletion: d };
    const e = (d.entries ?? [{ path: d.path, hash: d.hash, private: false }]).find(
      (x) => pathKey(x.path) === pathKey(pick),
    );
    if (!e) throw missing();
    const bytes = savedCopy(trashReader(this.#vault.root), { ...d, entries: [e] }, e.path);
    if (!bytes) throw missing();
    return { deletion: d, path: e.path, bytes };
  }

  /** Public pins of things that are public now. */
  pins() {
    return listPins(this.#index, this.#vault, "public");
  }

  /**
   * What a name to pin means, among what this reader may see: a public folder, a file public notes
   * use, or a shown note. Anything hidden is answered exactly as something missing.
   */
  pinTarget(what: string): string {
    const name = what.trim().replace(/\/+$/, "");
    if (name === "") throw new CommandError("usage", "Say what to pin: a note or a folder.");
    const db = this.#index.db;
    const missing = () => new CommandError("not_found", `No note called "${name}".`);
    // A hidden folder or file is passed over, as if it were not there, so it never shadows a
    // public note of the same name; one is taken only when a note read fresh shows it public
    // (Codex, 7 November 2026).
    if (
      (db.prepare("select 1 from folders where path = ?").get(name) ||
        db.prepare("select 1 from files where path = ?").get(name)) &&
      freshlyPublic(this.#index, this.#vault, name, { leaving: true })
    )
      return name;
    try {
      return this.findNote(name).path;
    } catch {
      throw missing();
    }
  }

  /** A pin this reader may see, named by its path or by what the name means; else the name. */
  pinnedTarget(what: string): string {
    const name = what.trim().replace(/\/+$/, "");
    if (this.pins().some((p) => p.path === name)) return name;
    try {
      return this.pinTarget(name);
    } catch {
      return name;
    }
  }

  /**
   * The notes a daily note links to, for the At hand tab's Next (docs/at-hand-tab-plan.md, section
   * 3): read from its words as they are now and only if it is public, each link resolved among what
   * may be seen, so a private daily note's links are not read and a link into Private is left out.
   * In the order written, each note once; titles only.
   */
  atHandDailyLinks(path: string): { path: string; title: string }[] {
    if (!this.shows(path)) return [];
    const text = this.#readPublic(path);
    if (text === undefined) return [];
    let links: LinkRef[];
    try {
      links = parseNote(path, text).links;
    } catch {
      return [];
    }
    const title = this.#index.db.prepare("select title from notes where path = ?");
    const out: { path: string; title: string }[] = [];
    const seen = new Set<string>();
    for (const link of links) {
      const to = this.#resolve(link, path).to;
      if (!to || seen.has(to) || !/\.md$/i.test(to) || !this.shows(to)) continue;
      seen.add(to);
      const row = title.get(to) as { title: string } | undefined;
      if (row) out.push({ path: to, title: row.title });
    }
    return out;
  }

  /**
   * At hand (docs/at-hand-plan.md, section 4): the note an open names now, found among every note
   * and then shown only if it may be: a private note is answered as a missing one, and its opens
   * never count towards another note. Titles only.
   */
  atHandNotes(): {
    prefetch: (paths: Iterable<string>) => void;
    find: (
      path: string,
      noteId?: string | null,
    ) => { path: string; title: string; mtime: number } | null;
  } {
    const lookup = new NoteLookup(this.#index.db);
    return {
      prefetch: (paths) => lookup.prefetch(paths),
      find: (path, noteId) => {
        const n = lookup.find(path, noteId);
        return n && !n.private ? { path: n.path, title: n.title, mtime: n.mtime } : null;
      },
    };
  }

  /**
   * At hand's missed reminders: the reminders of one note, read only when it is public now (the
   * bytes decide), with the keys of notices and undated reminders too. One note, never the vault.
   */
  atHandReminders(path: string, zone: string): { key: string; text: string; line: number }[] {
    const text = this.#readPublic(path);
    if (text === undefined) return [];
    return remindersOfText(
      path,
      text,
      zone,
      (link) => this.#resolve(link, path).to ?? undefined,
    ).map((r) => ({ key: r.key, text: r.task.text, line: r.task.line }));
  }

  /** Notes most recently edited first, counted after leaving out. */
  notes(o: { limit: number; offset?: number; folder?: string }) {
    this.#noteHiddenNotes();
    const folder = o.folder;
    const where = `where ${shownSql("notes")}${folder ? " and (folder = ? or folder like ? escape '\\')" : ""}`;
    // A folder's own % and _ are its letters, not patterns: My_Notes reaches its subfolders too.
    const args = folder ? [folder, `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`] : [];
    const db = this.#index.db;
    const total = (
      db.prepare(`select count(*) n from notes ${where}`).get(...args) as { n: number }
    ).n;
    const rows = db
      .prepare(
        `select path, title, folder, mtime modified from notes ${where} order by mtime desc, path limit ? offset ?`,
      )
      .all(...args, o.limit, o.offset ?? 0) as {
      path: string;
      title: string;
      folder: string;
      modified: number;
    }[];
    return { total, notes: rows };
  }

  /** The tags and headings of shown notes only, for naming topics of the scoped graph. */
  graphMeta(): Map<string, { tags: string[]; heads: string[] }> {
    this.#noteHiddenNotes();
    const rows = this.#index.db
      .prepare(`select path, tags, headings from notes where ${shownSql("notes")}`)
      .all() as { path: string; tags: string; headings: string }[];
    const out = new Map<string, { tags: string[]; heads: string[] }>();
    for (const r of rows) {
      let tags: string[] = [];
      let heads: string[] = [];
      try {
        tags = (JSON.parse(r.tags) as unknown[]).filter((t): t is string => typeof t === "string");
        heads = (JSON.parse(r.headings) as [number, string][]).map((h) => h[1]);
      } catch {
        // A row that does not read names nothing.
      }
      out.set(r.path, { tags, heads });
    }
    return out;
  }

  /** When shown notes were changed, by the index and by their own properties, for the Graph's times. */
  graphDates(): Map<string, NoteDates> {
    this.#noteHiddenNotes();
    const rows = this.#index.db
      .prepare(`select path, mtime, human_mtime human, dates from notes where ${shownSql("notes")}`)
      .all() as { path: string; mtime: number; human: number | null; dates: string | null }[];
    return new Map(rows.map((r) => [r.path, readDates(r)]));
  }

  /** Shown notes whose words match the query, as Search reads it, by path. */
  matching(query: string, limit: number): string[] {
    this.#noteHiddenNotes();
    return matchingPaths(this.#index, query, limit, { publicOnly: true });
  }

  /**
   * Something worked out from this view of the notes, made once for each state of the part of the
   * index this audience may see and of the privacy settings: a change to a shown note (its path or
   * words), to what is shown, or to the private tags makes it again. A change to a private note
   * does not, so how long a call takes and whether it builds anew say nothing about one.
   */
  memo<T>(name: string, build: () => T, also = ""): T {
    this.#noteHiddenNotes();
    const key = `${this.stamp()}:${also}`;
    const kept = memos.get(this.#index) ?? new Map<string, { key: string; value: unknown }>();
    memos.set(this.#index, kept);
    const hit = kept.get(name);
    if (hit && hit.key === key) return hit.value as T;
    const value = build();
    // Built from the state the key names: if a write landed meanwhile the key has moved on, so
    // the next call finds it stale and builds again.
    kept.set(name, { key, value });
    return value;
  }

  /**
   * The state of what this audience may see and of the privacy settings, in a few characters: it
   * changes when a shown note changes, when one is shown or hidden, or when the private tags do,
   * and not for a change to a hidden note alone. Work read at one stamp is handed over only at
   * the same stamp (Graph print).
   */
  /** Whether the index has classified its notes under the private tags in force now. */
  policyAgrees(): boolean {
    return this.#index.policyRevision() === readPolicy(this.#vault).revision;
  }

  stamp(): string {
    const db = this.#index.db;
    db.function("pompom_row_hash", { deterministic: true }, (v) => {
      let h = 2166136261;
      const s = String(v);
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
      return h >>> 0;
    });
    const shown = db
      .prepare(
        `select count(*) c, coalesce(sum(pompom_row_hash(path || char(0) || coalesce(hash, ''))), 0) h from notes where ${shownSql("notes")}`,
      )
      .get() as { c: number; h: number };
    return `${shown.c}:${shown.h}:${this.#index.policyRevision()}:${readPolicy(this.#vault).revision}`;
  }

  /**
   * The vault on past days, as this audience may see it (the time slider): versions that were
   * public when saved, of notes shown now, with links resolved among those alone. `began` is when
   * the first of them appeared; before it, and before history has been read once, a day is null
   * and is worked out from the notes' own dates instead. History is never read from here: only
   * what Pompom's own screens have read, so how long this takes says nothing of private commits.
   */
  past(moments: number[]): { began: number | null; days: (PastDay | null)[] } {
    this.#noteHiddenNotes();
    const none = { began: null, days: moments.map(() => null) };
    const pg = PastGraph.peek(this.#index.cacheDir);
    if (!pg) return none;
    try {
      // Only history read up to the branch as it is now: a commit not read yet may have moved a
      // note away and put another at its path, which the lines cannot tell until it is read.
      if (!pg.readOnce || pg.tip === null || pg.tip !== branchTip(this.#vault.root)) return none;
      const view = this.memo(
        "graph-past",
        () => {
          const c = pg.candidates();
          // Only lines whose note is shown now with the text history was last read at: a note
          // changed since, and not yet committed, waits for the next read.
          const hash = this.#index.db.prepare("select hash from notes where path = ?");
          const same = new Map<string, boolean>();
          const notes = c.notes.filter((r) => {
            const key = `${r.tip}\0${r.tipHash}`;
            let ok = same.get(key);
            if (ok === undefined) {
              ok =
                this.#visible(r.tip) &&
                (hash.get(r.tip) as { hash: string | null } | undefined)?.hash === r.tipHash;
              same.set(key, ok);
            }
            return ok;
          });
          const nids = new Set(notes.map((n) => n.nid));
          const links = c.links.filter((l) => nids.has(l.nid));
          // The moments where what is shown can change, for knowing two moments show the same.
          const marks = [
            ...new Set(notes.flatMap((r) => (r.to === null ? [r.from] : [r.from, r.to]))),
          ].sort((x, y) => x - y);
          const began = notes.reduce<number | null>(
            (m, n) => (m === null || n.from < m ? n.from : m),
            null,
          );
          return { past: { notes, links }, began, marks, days: new Map<number, PastDay>() };
        },
        pg.publicGen,
      );
      const began = view.began;
      if (began === null) return none;
      const dayAt = (at: number) => {
        // How many marks lie before the moment: moments with the same count show the same.
        let lo = 0;
        let hi = view.marks.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((view.marks[mid] as number) < at) lo = mid + 1;
          else hi = mid;
        }
        let d = view.days.get(lo);
        if (!d) {
          d = scopedDay(view.past, at, (p) => this.#visible(p));
          // A few days kept, for the slider moving back and forth.
          if (view.days.size >= 16) view.days.delete(view.days.keys().next().value as number);
          view.days.set(lo, d);
        }
        return d;
      };
      return {
        began,
        days: moments.map((m) => (m <= began ? null : dayAt(m))),
      };
    } finally {
      pg.close();
    }
  }

  /** Shown notes and the links between them; backlinks counted from shown notes only. */
  graph(o: { filing?: boolean } = {}) {
    this.#noteHiddenNotes();
    const db = this.#index.db;
    // With `filing: false`, a pair joined only by filing edges (a note embedding a passage of a
    // daily note) is left out, as the kept map leaves them out of what forms topics (Graph print).
    const filing = o.filing ?? true;
    const edges = db
      .prepare(
        `select n.path src, l.dest dst from links l join notes n on n.id = l.src join notes d on d.path = l.dest
         where l.status = 'ok' and l.dest != n.path and ${shownSql("n")} and ${shownSql("d")}
         group by n.path, l.dest ${filing ? "" : `having min(${FILING_SQL}) = 0`}
         order by n.path, l.dest`,
      )
      .all() as { src: string; dst: string }[];
    // Links whose global target is hidden, as they reach among what may be seen.
    const seen = new Set(edges.map((e) => `${e.src}\0${e.dst}`));
    for (const l of this.#shadowed()) {
      if (l.status !== "ok" || !l.dest || l.dest === l.src || !/\.md$/i.test(l.dest)) continue;
      if (!filing && isFiling(l.embed, l.anchor, l.dest)) continue;
      const key = `${l.src}\0${l.dest}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ src: l.src, dst: l.dest });
    }
    edges.sort((a, b) =>
      a.src < b.src ? -1 : a.src > b.src ? 1 : a.dst < b.dst ? -1 : a.dst > b.dst ? 1 : 0,
    );
    const inbound = new Map<string, Set<string>>();
    for (const e of edges) inbound.set(e.dst, (inbound.get(e.dst) ?? new Set()).add(e.src));
    const nodes = (
      db
        .prepare(`select path, title, folder from notes where ${shownSql("notes")} order by path`)
        .all() as { path: string; title: string; folder: string }[]
    ).map((n) => ({ ...n, backlinks: inbound.get(n.path)?.size ?? 0 }));
    return { nodes, edges: edges.map((e) => ({ from: e.src, to: e.dst })) };
  }
}

/** What a command's scoped version is given: reads that leave hidden notes out, and the time. */
export interface ScopedContext {
  scope: Scope;
  /** Who asks (a guest's id, or the terminal), so one caller's work never cancels another's. */
  caller?: string;
  now?: number;
  /** Aborted when the one asking has gone, so long work can stop (Graph print's workers). */
  signal?: AbortSignal;
  /**
   * Wait until the index has taken in every change seen so far (the server's watcher), so a PDF no
   * note seems to refer to is not answered while a note that may link it waits unseen
   * (docs/capture-step4-1b-plan.md, section 4). The terminal without a server reads the vault fresh.
   */
  settle?: () => Promise<void>;
  /** The call log without the notes each call included (step 15). */
  calls?: (limit: number) => CallRecord[];
  /** The Call log's web pages and updates, with clipped sites hidden. */
  outbound?: () => OutboundCallRows;
  /** A context bundle (step 17), through the strong boundary, without the grant. */
  bundle?: (o: BundleRequest) => Promise<Bundle & { check: () => void }>;
  /**
   * Copy for another AI (docs/chatbot-bridge-plan.md, 4.1) without the grant: public notes only,
   * every link reaching no public note as "(a note left out)", nothing said of private passages.
   */
  handover?: (o: HandoverRequest) => Promise<Handover & { check: () => void }>;
  /**
   * Ask (step 16) for the terminal: the answer, saved when asked, run once however often the
   * command is retried, and a check of every note it was sent, to run just before writing.
   */
  ask?: (o: {
    question: string;
    save: boolean;
    /** A follow-up in the terminal's own conversation (docs/ask-followups-plan.md, 4.5). */
    follow?: string;
    withModelKnowledge?: boolean;
  }) => Promise<{ answer: AskAnswer; path?: string; check: () => void }>;
  /**
   * The terminal's own Ask conversations: titles only of those wholly public now, checked in core
   * (a listing's title is withheld otherwise, with the grant or without).
   */
  askThreads?: {
    list: () => {
      id: string;
      title: string;
      turns: number;
      updated: number;
      private: boolean;
      kept?: string | undefined;
    }[];
  };
  /** Adding, ticking and moving tasks, refused for any note that is private or unknown now. */
  taskWrites?: {
    add: (o: Parameters<typeof addTask>[1]) => ReturnType<typeof addTask>;
    tick: (o: Parameters<typeof tickTask>[1]) => ReturnType<typeof tickTask>;
    move: (o: Parameters<typeof moveTask>[1]) => ReturnType<typeof moveTask>;
    moveAll: (o: Parameters<typeof moveTasks>[1]) => ReturnType<typeof moveTasks>;
    skip: (o: Parameters<typeof skipTask>[1]) => ReturnType<typeof skipTask>;
    stopRepeat: (o: Parameters<typeof stopRepeat>[1]) => ReturnType<typeof stopRepeat>;
    changeRepeat: (o: Parameters<typeof changeRepeat>[1]) => ReturnType<typeof changeRepeat>;
  };
  /**
   * Adding, removing and ordering pins for a caller without access to Private: public pins it may
   * see, `pompom.yaml` alone (docs/at-hand-tab-plan.md, section 2).
   */
  pinWrites?: {
    add: (o: Parameters<typeof addPin>[1]) => ReturnType<typeof addPin>;
    remove: (o: Parameters<typeof removePin>[1]) => ReturnType<typeof removePin>;
    move: (o: Parameters<typeof movePin>[1]) => ReturnType<typeof movePin>;
  };
  /**
   * At hand's own records (docs/at-hand-plan.md, section 4): paths and times only, never a note's
   * words; the command shows only what `scope` shows.
   */
  atHand?: {
    opens: () => OpenRow[];
    /** Whether the record is on (Settings, `at_hand_remember`): a setting, not note text. */
    remembering: () => boolean;
    lastSave: (
      since: number,
      accept: (path: string) => boolean,
    ) => { path: string; at: number } | null;
    authors: (paths: readonly string[]) => Map<string, { author: string; at: number }>;
  };
  /** The keys of reminders counted missed (step 19): hashes only, no note text. */
  missedKeys?: () => Set<string>;
  /** Notes moved in quietly, by their path's hash: no reminders and no Ahead rows from them. */
  quiet?: () => Set<string>;
  /** Reminders not yet answered: keys, states and times only, no note text. */
  openReminders?: () => ReminderRow[];
  /** The Focus session in force, if any. */
  focus?: () => { started: number; ends: number } | null;
  /** Whether notifications are on: a setting, not note text. */
  notifications?: () => "on" | "off";
  /** Each recorded reminder's state by key: hashes and states only, no note text. */
  reminderStates?: () => Map<string, string>;
  /** Register a check run in the same step as the output is written; it throws to withhold it. */
  beforeWrite?: (check: () => void) => void;
  /**
   * The capture queue as the terminal without the grant sees it (docs/capture-step2-plan.md part
   * E): only captures whose check finished and found them clear; the rest counted, or not found.
   */
  captures?: {
    list: () => Listing;
    /** `full`: all its words, as `capture show --full`. */
    show: (id: string, full?: boolean) => Shown;
  };
}

/** A hit on a PDF's page or a picture's words, rather than a note. */
const isFileHit = (r: SearchResult) => r.kind === "pdf" || r.kind === "picture";

/**
 * Two paths in SQLite's own order (its default collation compares UTF-8 bytes, which is code point
 * order), not JavaScript's UTF-16 order, so rows SQLite cut by its limit merge with rows worked out
 * here in one order: a path past U+FFFF and one in U+E000-U+FFFF would otherwise swap (Codex
 * review, 7 December 2026).
 */
export function byteOrder(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i) as number;
    const y = b.codePointAt(j) as number;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return a.length - i - (b.length - j);
}
