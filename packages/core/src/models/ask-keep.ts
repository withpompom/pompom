// Keep and Continue in Claude (docs/ask-followups-plan.md, 4.1a, 4.5 and 4.9(3)). Keep writes a
// whole thread as one note, its first question as the name: `Answers/`, or `Private/Answers/` when
// any turn is not public now. Continue in Claude gives the thread as plain text to copy: only the
// turns public now and given nothing that is not (the chain check is transitive), naming the turns
// left out by their numbers alone. Both check the chain first and keep any new private mark.

import { parseNote } from "../markdown/parse.ts";
import { answerOf, citable, citesFor } from "../privacy/answers.ts";
import { depPathNow, linkPathNow } from "../privacy/boundary.ts";
import type { SearchIndex } from "../search/store.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { noteId } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { AskThreads, Thread, ThreadOwner } from "../write/ask-threads.ts";
import type { VaultWriter } from "../write/writer.ts";
import { stringify as toYaml } from "../yaml-quiet.ts";
import {
  type AskSource,
  answerMarkdown,
  fileNameOf,
  plainText,
  questionTitle,
  questionWith,
  type Segment,
  shownNumbers,
} from "./ask.ts";
import { checkChain, depsOf, type TurnStatus } from "./ask-chain.ts";
import { ThreadNotFound } from "./ask-thread.ts";

export interface KeepDeps {
  threads: AskThreads;
  owner: ThreadOwner;
  vault: Vault;
  index: SearchIndex;
  writer: VaultWriter;
  now: number;
}

const segmentsOf = (x: unknown): Segment[] => (Array.isArray(x) ? (x as Segment[]) : []);
const sourcesOf = (x: unknown): AskSource[] => (Array.isArray(x) ? (x as AskSource[]) : []);

/**
 * Each turn's status now, by the chain check, with the note each turn's "Ask about this" words came
 * from. What the user typed decides nothing (docs/private-strictness-plan.md, card 1): a kept answer is as
 * private as the notes it used.
 */
function statusesOf(d: KeepDeps, thread: Thread): TurnStatus[] {
  try {
    return checkChain(d.vault, d.index, thread.turns);
  } catch {
    return thread.turns.map(() => "unknown");
  }
}

/** The thread as it is now, with each turn's status; a new private mark is kept for good. */
function checked(d: KeepDeps, id: string): { thread: Thread; statuses: TurnStatus[] } {
  let thread = d.threads.get(id, d.owner, d.now);
  if (!thread) throw new ThreadNotFound();
  const statuses = statusesOf(d, thread);
  const marks = statuses.flatMap((s, i) =>
    s === "private" && !thread?.turns[i]?.private ? [i] : [],
  );
  if (marks.length) thread = d.threads.markPrivate(thread.id, d.owner, marks, d.now) ?? thread;
  return { thread, statuses };
}

/** The thread changed, or a note it used went private, while Keep was writing: nothing written. */
export class KeepChanged extends Error {
  constructor() {
    super("The conversation or a note it used changed while it was kept. Keep it again.");
    this.name = "KeepChanged";
  }
}

/** A note's words after its properties: what Keep compares to tell a note it made unchanged. */
const bodyOf = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "");

/**
 * Keep: the whole thread as one note. The note it made before is given again only while it still
 * holds exactly this thread as it is now; after a follow-up, or an edit of that note, a new note is
 * made, and nothing is overwritten. A thread not wholly public now goes to `Private/Answers/`.
 */
export function keepThread(d: KeepDeps, id: string): { path: string; private: boolean } {
  const { thread, statuses } = checked(d, id);
  let toPrivate = statuses.some((s) => s !== "public");
  const first = thread.turns[0];
  if (!first) throw new ThreadNotFound();
  const asked = questionTitle(first.question, first.about);
  // Every note whose words the answer may hold (docs/answer-privacy-plan.md, section 5): each
  // passage any turn was sent, cited or not, earlier turns carried into a follow-up among them, and
  // the passage "Ask about this" quoted; each by its full path, where it is now if it moved.
  const paths: string[] = [];
  for (const t of thread.turns) {
    const sources = sourcesOf(t.sources);
    for (const s of sources) paths.push(s.now ?? s.path);
    const deps = depsOf(t.sent);
    // A receipt that cannot be read names no sources: nothing can vouch for the answer's words.
    if (deps === null) toPrivate = true;
    else
      for (const dep of deps) {
        // A name a link gave stays in the kept words: the note it leads to is cited, so the answer
        // is private once that note is.
        if (dep.kind === "link") {
          const to = linkPathNow(d.vault, dep, d.index);
          if (to === null) toPrivate = true;
          else if (to !== undefined) paths.push(to);
          continue;
        }
        // Where the chain check finds it now, by its id if it moved: never the note that took its
        // old path. One that cannot be told cannot be cited: the thread goes to Private/Answers/.
        const at = depPathNow(d.vault, dep, d.index);
        if (at === null) toPrivate = true;
        else paths.push(at);
      }
    if (t.origin?.path && citable(t.origin.path)) paths.push(t.origin.path);
  }
  const written = citesFor(paths);
  // A name no link can hold cannot be cited exactly: the thread goes to Private/Answers/.
  if (!written.exact) toPrivate = true;
  const cites = new Set(written.cites);
  const parts = thread.turns.map((t, i) => {
    const sources = sourcesOf(t.sources);
    const { body, list } = answerMarkdown(segmentsOf(t.answer), sources);
    // Each question after the first heads its turn; the first is the note's own question.
    const head =
      i === 0 ? "" : `## ${plainText(questionTitle(t.question, t.about)).replace(/\n+/g, " ")}\n\n`;
    return `${head}${body.trim()}${list ? `\n\n### Sources\n\n${list}` : ""}`;
  });
  const words = `\n${parts.join("\n\n")}\n`;
  if (thread.kept && (!toPrivate || thread.kept.startsWith("Private/"))) {
    try {
      const text = d.vault.read(thread.kept);
      // Only a note kept with every cite this thread has now; one kept before Keep wrote them all
      // (no `cites_version: 2`) is kept anew (docs/answer-privacy-plan.md, section 2).
      const was = answerOf(parseNote(thread.kept, text));
      const same =
        was?.ok === true &&
        was.cites.length === cites.size &&
        was.cites.every((c) => c !== null && cites.has(`[[${c}]]`));
      if (same && bodyOf(text) === words)
        return { path: thread.kept, private: thread.kept.startsWith("Private/") };
    } catch {
      // Gone: kept anew.
    }
  }
  const props = {
    id: noteId(),
    created_by: "pompom",
    kind: "answer",
    evidence: "inferred",
    question: asked,
    cites_version: 2,
    cites: [...cites],
    asked: dayOn(thread.createdAt),
  };
  const content = `---\n${toYaml(props).trimEnd()}\n---\n${words}`;
  const name = fileNameOf(asked);
  const folder = toPrivate ? "Private/Answers" : "Answers";
  const revision = thread.revision;
  // Last of all, just before the file is in place: the same thread, and still public if public.
  const lastCheck = () => {
    const now = d.threads.get(thread.id, d.owner, d.now);
    if (!now || now.revision !== revision) throw new KeepChanged();
    if (!toPrivate && statusesOf(d, now).some((s) => s !== "public")) throw new KeepChanged();
  };
  for (let i = 1; i < 100; i++) {
    const path = `${folder}/${i === 1 ? name : `${name} ${i}`}.md`;
    if (d.writer.hashOf(path) !== null) continue;
    d.writer.write({
      path,
      content,
      expected: null,
      author: "Ask",
      reason: "Kept a conversation",
      lastCheck,
    });
    d.threads.setKept(thread.id, d.owner, revision, path, d.now);
    return { path, private: toPrivate };
  }
  throw new Error("Too many answers with this name.");
}

/**
 * Continue in Claude: the thread as plain text, for the user to copy. Only turns public now; the chain
 * check is transitive, so a turn given one that is not is left out too. Turns left out are named
 * by number only, never by their questions or sources.
 */
export function exportThread(d: KeepDeps, id: string): { text: string; left: number[] } {
  const { thread, statuses } = checked(d, id);
  const left: number[] = [];
  const blocks: string[] = [];
  thread.turns.forEach((t, i) => {
    if (statuses[i] !== "public") {
      left.push(i + 1);
      return;
    }
    const sources = sourcesOf(t.sources);
    const byN = new Map(sources.map((s) => [s.n, s]));
    const shown = shownNumbers(sources);
    const answer = segmentsOf(t.answer)
      .map((s) => ("cite" in s ? (byN.has(s.cite) ? `[${shown(s.cite)}]` : "") : s.text))
      .join("")
      .trim();
    const list = sources.map((s) => `[${shown(s.n)}] ${s.title}`).join("\n");
    blocks.push(
      [`Question: ${questionWith(t.question, t.about)}`, "", `Answer: ${answer}`]
        .concat(list ? ["", "From my notes:", list] : [])
        .join("\n"),
    );
  });
  const lead =
    "A conversation from my notes app, Pompom. The answers cite my notes by number. Please carry on from here.";
  const note = left.length
    ? `\n\n(${left.length === 1 ? "Turn" : "Turns"} ${listed(left)} ${left.length === 1 ? "is" : "are"} left out: ${left.length === 1 ? "it" : "they"} used private notes or notes that can't be checked now.)`
    : "";
  return { text: blocks.length ? `${lead}\n\n${blocks.join("\n\n---\n\n")}${note}` : "", left };
}

/**
 * A thread for a handover (docs/chatbot-bridge-plan.md, 4.1): the same check `exportThread` runs,
 * with what it lets out of each turn public now, given as parts so each goes in its own marked
 * block: the question as typed, the words it was asked about with the note they came from, and the
 * answer with its sources' titles. Turns not public now are named by number only.
 */
export function threadParts(
  d: KeepDeps,
  id: string,
): {
  revision: number;
  turns: {
    n: number;
    question: string;
    about?: { text: string; origin?: { path: string; hash?: string } };
    answer: string;
  }[];
  left: number[];
} {
  const { thread, statuses } = checked(d, id);
  const left: number[] = [];
  const turns: ReturnType<typeof threadParts>["turns"] = [];
  thread.turns.forEach((t, i) => {
    if (statuses[i] !== "public") {
      left.push(i + 1);
      return;
    }
    const sources = sourcesOf(t.sources);
    const byN = new Map(sources.map((s) => [s.n, s]));
    const shown = shownNumbers(sources);
    const answer = segmentsOf(t.answer)
      .map((s) => ("cite" in s ? (byN.has(s.cite) ? `[${shown(s.cite)}]` : "") : s.text))
      .join("")
      .trim();
    const list = sources.map((s) => `[${shown(s.n)}] ${s.title}`).join("\n");
    turns.push({
      n: i + 1,
      question: t.question,
      ...(t.about
        ? {
            about: {
              text: t.about,
              ...(t.origin
                ? {
                    origin: {
                      path: t.origin.path,
                      ...(t.origin.hash ? { hash: t.origin.hash } : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
      answer: list ? `${answer}\n\nFrom my notes:\n${list}` : answer,
    });
  });
  return { revision: thread.revision, turns, left };
}

const listed = (n: number[]) =>
  n.length === 1 ? String(n[0]) : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
