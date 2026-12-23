// Completion's phrases (docs/completion-plan.md, section 3): each note's phrases counted in a worker
// of its own, one note at a time, so a long note never delays a save or a search on the server's
// main thread. It is handed the text and reads nothing itself.
import { parentPort } from "node:worker_threads";
import { type ParagraphPhrases, yourPhrases } from "@pompom/core";

export type PhraseRequest = { id: number; path: string; text: string };
export type PhraseMessage =
  | { id: number; paragraphs: ParagraphPhrases[] }
  | { id: number; error: string }
  /** Said once its imports (core, and through it better-sqlite3's native module) have loaded. */
  | { type: "loaded" };

const port = parentPort;
// Ended before this, a worker still loading a native module would abort the server (worker-end.ts).
port?.postMessage({ type: "loaded" } satisfies PhraseMessage);
if (port)
  port.on("message", (m: PhraseRequest) => {
    try {
      port.postMessage({
        id: m.id,
        paragraphs: yourPhrases(m.path, m.text),
      } satisfies PhraseMessage);
    } catch (error) {
      port.postMessage({
        id: m.id,
        error: error instanceof Error ? error.message : String(error),
      } satisfies PhraseMessage);
    }
  });
