// The names the vault knows, for joining a Chinese name into one word when the selection grows
// (grow.ts). The browser's word splitter cuts 叶文洁 into three characters; if the vault has a note
// of that name, or the note being written links to it, it is one word. The names are the note
// titles and file names from `notes` (read when the editor opens and again once a minute, never on
// a key), and the link targets, aliases and tags of the note itself, read from its text on the
// first key that needs them and kept for that version of the text.
import type { Text } from "@codemirror/state";
import { call } from "../api.ts";

/** How many notes' names are kept: the most recently edited, which is where names being written live. */
const KEPT = 1000;
const FRESH_MS = 60_000;

let fromVault = new Set<string>();
let readAt = -Infinity;
let reading = false;

/** Read the vault's note names again, if they are over a minute old. Never waits, never throws. */
export function refreshNames(): void {
  if (reading || performance.now() - readAt < FRESH_MS) return;
  reading = true;
  call<{ notes: { path: string; title: string }[] }>("notes", { limit: KEPT })
    .then(({ notes }) => {
      const next = new Set<string>();
      for (const n of notes) {
        next.add(n.title);
        next.add(n.path.slice(n.path.lastIndexOf("/") + 1).replace(/\.md$/i, ""));
      }
      fromVault = next;
      readAt = performance.now();
    })
    .catch(() => {
      // Offline or the server is busy: the names already read stand, and the next key tries again.
      readAt = performance.now() - FRESH_MS + 5000;
    })
    .finally(() => {
      reading = false;
    });
}

const LINK = /!?\[\[([^\]\n]+)\]\]/g;
const TAG = /(?:^|[\s(（])#([^\s#,.;:!?，。；：！？()（）[\]]+)/gu;
const ALIASES = /^aliases?:\s*(.*(?:\n[ \t]+-.*|\n- .*)*)/m;

/** Link targets and their shown names, tags and aliases written in a note's own text. */
export function namesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(LINK)) {
    const [target = "", shown] = (m[1] as string).split("|");
    const t = target.split("#")[0]?.trim() ?? "";
    out.add(t.slice(t.lastIndexOf("/") + 1));
    if (shown) out.add(shown.trim());
  }
  for (const m of text.matchAll(TAG)) {
    for (const part of (m[1] as string).split("/")) out.add(part);
    out.add(m[1] as string);
  }
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const alias = head ? ALIASES.exec(head)?.[1] : undefined;
  if (alias)
    for (const a of alias.split(/[\n,[\]]/))
      out.add(
        a
          .trim()
          .replace(/^-\s*/, "")
          .trim()
          .replace(/^["']|["']$/g, "")
          .trim(),
      );
  out.delete("");
  return out;
}

const own = new WeakMap<Text, Set<string>>();

/** Whether the vault, or the note itself, has a name spelt this way. */
export function knows(doc: Text): (name: string) => boolean {
  return (name) => {
    if (fromVault.has(name)) return true;
    let mine = own.get(doc);
    if (!mine) {
      mine = namesIn(doc.toString());
      own.set(doc, mine);
    }
    return mine.has(name);
  };
}
