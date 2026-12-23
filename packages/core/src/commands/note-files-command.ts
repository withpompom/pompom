// `pompom note files`: a note's own files (docs/note-files-plan.md, section 8), what the line
// under a note's title counts ("2 pictures, 1 PDF") and its row of tiles lists. Read-only; open,
// show in Finder and copy link stay on the screen.

import { z } from "zod";
import { noteFile, noteFilesFull } from "../files/note-files.ts";
import { PathError } from "../vault/paths.ts";
import type { Context } from "./context.ts";
import { READ } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const KIND_WORDS: Record<string, [string, string]> = {
  picture: ["picture", "pictures"],
  pdf: ["PDF", "PDFs"],
  audio: ["recording", "recordings"],
  video: ["video", "videos"],
  other: ["file", "files"],
};

/** A size in plain words: "2.4 MB". */
function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The note as it is spelt on disk: a page opened by another spelling of its name (another Unicode
 * form, as some apps write it, or another case) asks with that spelling, which the writer refuses
 * by naming the one on disk. Each part is put as named, so the answer is the note's, not a 500.
 */
function asSpeltOnDisk(ctx: Context, note: string): string {
  let path = note;
  for (let i = 0; i <= path.split("/").length; i++) {
    try {
      ctx.writer().read(path);
      return path;
    } catch (error) {
      const named =
        error instanceof PathError
          ? /^"([^"]+)" is named "([^"]+)" on disk/.exec(error.message)
          : null;
      if (!named) throw error;
      const parts = path.split("/");
      const at = parts.indexOf(named[1] as string);
      if (at < 0) throw error;
      parts[at] = named[2] as string;
      path = parts.join("/");
    }
  }
  return path;
}

export const noteFiles = defineCommand({
  name: "note files",
  summary:
    "A note's own files: the pictures, PDFs and other files it embeds or links to, in the order they first appear",
  input: z.object({
    path: z.string().min(1).describe("The note's path in the vault"),
  }),
  output: z.object({ path: z.string(), files: z.array(noteFile) }),
  positional: ["path"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  feature: "note-files",
  needsVault: true,
  run(ctx, { path }) {
    const note = /\.md$/i.test(path) ? path : `${path}.md`;
    // Inside the vault and not hidden, or refused; then it must be a note that is there.
    ctx.vault().resolve(note);
    const there = asSpeltOnDisk(ctx, note);
    if (!ctx.writer().read(there)) throw new CommandError("not_found", `No note called "${path}".`);
    // Answered under the path asked, which is the page's, so the page takes it as its own.
    return { path: note, files: noteFilesFull(ctx.index(), there) };
  },
  async scoped(ctx, { path }) {
    const note = /\.md$/i.test(path) ? path : `${path}.md`;
    // Every change seen so far taken in first, so a file is judged by the notes that use it now.
    await ctx.settle?.();
    return { path: note, files: ctx.scope.noteFiles(note) };
  },
  format: (o) =>
    o.files.length === 0
      ? "No files in this note."
      : o.files
          .map((f) => {
            const kind = (KIND_WORDS[f.kind] ?? ["file", "files"])[0];
            const where = f.line === null ? "in its properties" : `line ${f.line}`;
            const also =
              f.others > 0 ? `, also in ${f.others} other note${f.others === 1 ? "" : "s"}` : "";
            return `${f.path}  (${kind}, ${sizeWords(f.size)}, ${f.how}, ${where}${also})`;
          })
          .join("\n"),
});

export const NOTE_FILES_COMMANDS = [noteFiles];
