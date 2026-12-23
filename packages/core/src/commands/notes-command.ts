import { z } from "zod";
import { defineCommand } from "./registry.ts";

export const notes = defineCommand({
  name: "notes",
  summary: "List notes, most recently edited first",
  input: z.object({
    limit: z.number().int().positive().max(1000).default(50).describe("How many notes"),
    folder: z.string().optional().describe("Only notes in this folder and below"),
  }),
  output: z.object({
    total: z.number(),
    notes: z.array(
      z.object({ path: z.string(), title: z.string(), folder: z.string(), modified: z.number() }),
    ),
  }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { limit, folder }) {
    const idx = ctx.index();
    const where = folder ? "where folder = ? or folder like ? escape '\\'" : "";
    // A folder's own % and _ are its letters, not patterns: My_Notes reaches its subfolders too.
    const args = folder ? [folder, `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`] : [];
    const total = (
      idx.db.prepare(`select count(*) n from notes ${where}`).get(...args) as { n: number }
    ).n;
    const rows = idx.db
      .prepare(
        `select path, title, icon, folder, mtime modified from notes ${where} order by mtime desc, path limit ?`,
      )
      .all(...args, limit) as {
      path: string;
      title: string;
      icon: string | null;
      folder: string;
      modified: number;
    }[];
    return { total, notes: rows };
  },
  scoped({ scope }, { limit, folder }) {
    return scope.notes({ limit, ...(folder !== undefined ? { folder } : {}) });
  },
  format: (o) =>
    [
      `${o.total} notes. Most recently edited:`,
      ...o.notes.map((n) => `  ${n.title}${n.folder ? `  ${n.folder}` : ""}`),
    ].join("\n"),
});
