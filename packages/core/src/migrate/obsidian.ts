// What an Obsidian vault's own settings say that moving in needs (docs/migrate-plan.md, section 2):
// where its daily notes are and how they are named. Read from `.obsidian/` only, never copied, and
// never a link or anything large.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { compileFormat, type DateFormat } from "./moment.ts";

export interface ObsidianSettings {
  /** The daily notes' folder, `/`-separated, "" for the top. */
  dailyFolder: string;
  daily: DateFormat;
  /** Which settings files were read, for the report and the approval's token. */
  read: { path: string; text: string }[];
}

const SETTINGS = [
  ".obsidian/daily-notes.json",
  ".obsidian/plugins/periodic-notes/data.json",
  ".obsidian/app.json",
];

/**
 * A small settings file, if it is a plain file inside the vault's own `.obsidian/`: no part of its
 * path may be a link (a linked `.obsidian` or `plugins` could lead outside), and a pipe in its place
 * is never waited on (Codex).
 */
function readSmall(root: string, path: string): string | null {
  const full = join(root, ...path.split("/"));
  try {
    if (realpathSync(dirname(full)) !== join(realpathSync(root), ...path.split("/").slice(0, -1)))
      return null;
  } catch {
    return null;
  }
  let fd: number;
  try {
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 1024 * 1024) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = readSync(fd, buf, got, st.size - got, got);
      if (n <= 0) break;
      got += n;
    }
    return buf.subarray(0, got).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const json = (text: string | null): Record<string, unknown> => {
  try {
    const v = JSON.parse(text ?? "");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const folderOf = (v: unknown) =>
  typeof v === "string" ? v.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") : "";

export function readObsidianSettings(root: string): ObsidianSettings {
  const read: { path: string; text: string }[] = [];
  const get = (path: string) => {
    const text = readSmall(root, path);
    if (text !== null) read.push({ path, text });
    return json(text);
  };
  const daily = get(SETTINGS[0] as string);
  const periodic = get(SETTINGS[1] as string);
  get(SETTINGS[2] as string);
  // Periodic Notes, when it has daily notes on, overrides the core plugin, as in Obsidian.
  const p = (periodic.daily ?? {}) as Record<string, unknown>;
  const use = p.enabled === true ? p : daily;
  const format =
    typeof use.format === "string" && use.format.trim() ? use.format.trim() : "YYYY-MM-DD";
  return { dailyFolder: folderOf(use.folder), daily: compileFormat(format), read };
}
