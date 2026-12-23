import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { syncedFolderWarning } from "../search/cache.ts";
import { SearchIndex } from "../search/store.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

export const index = defineCommand({
  name: "index",
  noNoteData: true,
  summary: "Build or refresh the search index",
  input: z.object({
    rebuild: z.boolean().default(false).describe("Delete the index and build it again"),
  }),
  // No counts or paths: they would include notes the terminal may not see. `pompom notes` counts
  // what it may.
  output: z.object({
    seconds: z.number(),
    cacheDir: z.string(),
    warning: z.string().optional(),
  }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  run(ctx, { rebuild }) {
    const dir = ctx.cacheDir();
    // A running server keeps this index current and is its only writer.
    if (recordedServer(dir)) {
      throw new CommandError(
        "refused",
        "The server is running for this vault and keeps its index up to date. Stop it to rebuild the index here.",
      );
    }
    if (rebuild)
      for (const f of ["index.db", "index.db-wal", "index.db-shm"])
        rmSync(join(dir, f), { force: true });
    const idx = new SearchIndex(ctx.vault(), dir);
    try {
      const r = idx.sync({
        // Fixed text, said once: a count would include notes the terminal may not see.
        onProgress: once(() => ctx.progress("Indexing the vault…")),
      });
      const warning = syncedFolderWarning(dir);
      return {
        seconds: Math.round(r.seconds * 100) / 100,
        cacheDir: dir,
        ...(warning ? { warning } : {}),
      };
    } finally {
      idx.close();
    }
  },
  format: (o) =>
    [`The index is up to date (${o.seconds} s).`, `Index: ${o.cacheDir}`, o.warning ?? ""]
      .filter(Boolean)
      .join("\n"),
});

/** A callback that runs only the first time. */
function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (!done) fn();
    done = true;
  };
}
