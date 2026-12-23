// The log of what Pompom sends out (docs/outbound-log-plan.md). One short line per attempt, in a
// file for the month: each entry opens, appends and closes, so the server and a terminal can both
// write and nothing is held open across a Clear. Only a kind from the list below, a time and a
// site: never an address's path or query, a note's name, or a word of what was fetched.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { iconsKept } from "../links/site-icons.ts";
import { makePrivateDir } from "../platform/private.ts";
import { OUTBOUND_KINDS, type OutboundKind } from "./kinds.ts";

export { OUTBOUND_KINDS, type OutboundKind } from "./kinds.ts";

/** Each month's file stops here, and the list says so. */
export const OUTBOUND_MONTH_LIMIT = 2 * 1024 * 1024;
/** A vault's web pages: three months. The machine's updates and downloads: two. */
export const VAULT_MONTHS = 3;
export const MACHINE_MONTHS = 2;

const NAME = /^outbound-(\d{4})-(\d{2})\.log$/;
/** A host, by shape: nothing with a path, query, fragment or space can be recorded. */
const SITE = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]{1,253})(:\d{1,5})?$/i;
const FILE_MODE = 0o600;
/** Longest line a reader accepts: a kind, a time, a site, a group. */
const LINE_MAX = 400;
/** The latest time a Date can hold. */
const MAX_TIME = 8.64e15;

const monthOf = (at: number) => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const fileFor = (dir: string, at: number) => join(dir, `outbound-${monthOf(at)}.log`);

/** Writes that failed in this process, by folder: the list says some may be missing. */
const failed = new Set<string>();

export interface OutboundCall {
  kind: OutboundKind;
  /** The host alone. Anything else is not recorded as given. */
  site: string;
  /** What ties a clip's requests together, so one clip is one row per site. */
  group?: string;
}

/**
 * Before a request is made. Never throws: a log that cannot be written lets a page or an update
 * check go ahead (the plan's decision 1), and the list says some calls may be missing.
 */
export function recordOutbound(dir: string, call: OutboundCall, at = Date.now(), months = 3): void {
  if (!OUTBOUND_KINDS.includes(call.kind)) throw new Error(`Not a kind of call: ${call.kind}`);
  const site = SITE.test(call.site) ? call.site.toLowerCase() : "unknown";
  const entry: { t: number; k: OutboundKind; s: string; g?: string } = {
    t: at,
    k: call.kind,
    s: site,
  };
  if (call.group && /^[a-zA-Z0-9_-]{1,64}$/.test(call.group)) entry.g = call.group;
  // The newline comes first, so a line a crash cut short cannot swallow this one.
  const line = Buffer.from(`\n${JSON.stringify(entry)}`);
  const file = fileFor(dir, at);
  try {
    makePrivateDir(dir);
    const fresh = !existsSync(file);
    const fd = openSync(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
      FILE_MODE,
    );
    try {
      if (
        fstatSync(fd).size + line.length <= OUTBOUND_MONTH_LIMIT &&
        writeSync(fd, line) !== line.length
      )
        failed.add(dir);
    } finally {
      closeSync(fd);
    }
    if (fresh) pruneOutbound(dir, months, at);
  } catch {
    failed.add(dir);
  }
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

function monthsAgo(name: string, at: number): number | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const now = new Date(at);
  return (now.getUTCFullYear() - Number(m[1])) * 12 + now.getUTCMonth() + 1 - Number(m[2]);
}

function remove(path: string) {
  rmSync(path, { force: true, maxRetries: 5, retryDelay: 100 });
}

/**
 * Months past keeping, gone from the disk and not only from the list: when a month begins, when the
 * list is read, and from the server's housekeeping, so a vault that clips nothing more keeps
 * nothing longer. Never throws, and a failure here loses no call, so it is not "some may be missing".
 */
export function pruneOutbound(dir: string, months: number, at = Date.now()): void {
  try {
    for (const name of readdirSync(dir)) {
      const ago = monthsAgo(name, at);
      if (ago !== null && ago >= months) remove(join(dir, name));
    }
  } catch {
    // Not there yet, or to be tried again next time.
  }
}

export interface OutboundRow {
  kind: OutboundKind;
  site: string;
  /** The newest attempt. */
  at: number;
  requests: number;
  key: string;
}

export interface OutboundRead {
  rows: OutboundRow[];
  /** Some calls may be missing: a month filled up, or a write failed in this process. */
  incomplete: boolean;
  /** A month's file is here, whatever could be read of it: there is something for Clear. */
  present: boolean;
}

/** One row per clip and site; without a clip, per day, kind and site. Newest first. */
export function readOutbound(dir: string, at = Date.now(), months = 3): OutboundRead {
  const rows = new Map<string, OutboundRow>();
  let incomplete = failed.has(dir);
  pruneOutbound(dir, months, at);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch (e) {
    // No folder yet is an empty log; anything else means the list cannot be trusted.
    return { rows: [], incomplete: incomplete || !missing(e), present: false };
  }
  const present = names.some((n) => NAME.test(n));
  for (const name of names) {
    const ago = monthsAgo(name, at);
    if (ago === null || ago >= months) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf8");
    } catch {
      incomplete = true;
      continue;
    }
    if (Buffer.byteLength(text) + LINE_MAX > OUTBOUND_MONTH_LIMIT) incomplete = true;
    for (const line of text.split("\n")) {
      const e = parse(line);
      if (!e) continue;
      const key = `${e.k}|${e.s}|${e.g ?? new Date(e.t).toISOString().slice(0, 10)}`;
      const row = rows.get(key);
      if (row) {
        row.requests++;
        row.at = Math.max(row.at, e.t);
      } else rows.set(key, { kind: e.k, site: e.s, at: e.t, requests: 1, key: `o:${key}` });
    }
  }
  return { rows: [...rows.values()].sort((a, b) => b.at - a.at), incomplete, present };
}

function parse(line: string): { t: number; k: OutboundKind; s: string; g?: string } | null {
  // A line cut short by a crash, or not one of ours.
  if (!line || line.length > LINE_MAX) return null;
  try {
    const e = JSON.parse(line) as { t?: unknown; k?: unknown; s?: unknown; g?: unknown };
    if (
      // A time a Date can hold: a line that says otherwise is not ours, and must not stop the list.
      typeof e.t !== "number" ||
      !Number.isSafeInteger(e.t) ||
      Math.abs(e.t) > MAX_TIME ||
      !OUTBOUND_KINDS.includes(e.k as OutboundKind) ||
      typeof e.s !== "string" ||
      !(SITE.test(e.s) || e.s === "unknown")
    )
      return null;
    return e as { t: number; k: OutboundKind; s: string; g?: string };
  } catch {
    return null;
  }
}

/** A row of the Call log for a web page or an update. */
export interface OutboundCallRow {
  id: string;
  kind: "outbound";
  at: number;
  what: OutboundKind;
  site: string;
  requests: number;
}

export interface OutboundCallRows {
  rows: OutboundCallRow[];
  incomplete: boolean;
  /** Any file holds entries, even ones too damaged to list. */
  clearable: boolean;
}

/** Clipped sites can be private words; Pompom's own fixed sites are not. */
const WEB_PAGES: ReadonlySet<OutboundKind> = new Set<OutboundKind>(["clip", "link-title"]);

/**
 * Both logs' rows for the Call log. With `hide`, for a terminal without the Private grant, a
 * clipped site is "a web page" and no field holds it: a row's own key is made of its site, so
 * hidden rows are numbered instead.
 */
export function outboundCallRows(
  vaultDir: string,
  machineDir: string,
  hide: boolean,
): OutboundCallRows {
  const vault = readOutbound(vaultDir, Date.now(), VAULT_MONTHS);
  const machine = readOutbound(machineDir, Date.now(), MACHINE_MONTHS);
  return {
    rows: [...vault.rows, ...machine.rows].map((r, i) => ({
      id: hide ? `o:${i}` : r.key,
      kind: "outbound" as const,
      at: r.at,
      what: r.kind,
      site: hide && WEB_PAGES.has(r.kind) ? "a web page" : r.site,
      requests: r.requests,
    })),
    incomplete: vault.incomplete || machine.incomplete,
    // Kept site icons name sites too, and Clear removes them, so it is offered while one is.
    clearable: vault.present || machine.present || iconsKept(vaultDir),
  };
}

/** Clear: every month's file in this folder. */
export function clearOutbound(dir: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    // Nothing there is cleared; a folder that cannot be read has not been.
    if (missing(e)) return;
    throw e;
  }
  for (const name of names) if (NAME.test(name)) remove(join(dir, name));
  failed.delete(dir);
}
