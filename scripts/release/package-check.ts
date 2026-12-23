// What `pnpm release:sign` refuses (docs/update-resilience-plan.md, 1.9). Every Pompom already
// installed reads new packages with the limits it shipped with, for ever, so these numbers are
// frozen; a test keeps them equal to the reader's. A package past one of them would strand those
// computers. Runs on the development Mac only (bsdtar reads the zip too), so it ships nothing.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { zipUnpackedSize } from "../../packages/core/src/update/stage.ts";
import { SYSTEMS } from "./sign-release.ts";

const MiB = 1024 * 1024;

export const OLD_READER = {
  packageBytes: 300 * MiB,
  entries: 20_000,
  /** Counted as the reader counts: the ungzipped archive, its tar headers included. */
  unpackedBytes: 1536 * MiB,
  releaseFileBytes: 16 * 1024,
  /** The file Windows uses to say which version is current holds at most this many characters. */
  versionNameLength: 64,
  version: /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/,
  versionName: /^[0-9A-Za-z][0-9A-Za-z.-]*$/,
};
export type Limits = Pick<typeof OLD_READER, "packageBytes" | "entries" | "unpackedBytes">;

/**
 * The oldest systems Pompom runs on: macOS 13.5, what alpha.25's Node asks for, and glibc 2.35,
 * what the oldest supported build system (Ubuntu 22.04) gives. Never raised without a plan
 * (Part 4 of the plan): a package that cannot run there strands those computers.
 */
export const OLDEST = { macos: [13, 5], glibc: [2, 35] } as const;

type Version = readonly [number, number];
const newer = (a: Version, b: Version) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
const said = (v: Version) => v.join(".");

const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;
const FAT = 0xcafebabe;
const MACHO_64 = 0xfeedfacf;

function thinMinimum(b: Buffer): Version | undefined {
  if (b.length < 32 || b.readUInt32LE(0) !== MACHO_64) return undefined;
  const commands = b.readUInt32LE(16);
  let at = 32;
  for (let i = 0; i < commands && at + 8 <= b.length; i++) {
    const kind = b.readUInt32LE(at);
    const size = b.readUInt32LE(at + 4);
    if (size < 8) return undefined;
    const field =
      kind === LC_BUILD_VERSION ? at + 12 : kind === LC_VERSION_MIN_MACOSX ? at + 8 : undefined;
    if (field !== undefined && field + 4 <= b.length) {
      const v = b.readUInt32LE(field);
      return [v >>> 16, (v >>> 8) & 0xff];
    }
    at += size;
  }
  return undefined;
}

/** The oldest macOS a program says it runs on: the newest asked for by any of its parts. */
export function machoMinimum(b: Buffer): Version | undefined {
  if (b.length < 8 || b.readUInt32BE(0) !== FAT) return thinMinimum(b);
  let most: Version | undefined;
  const count = b.readUInt32BE(4);
  for (let i = 0; i < count; i++) {
    const entry = 8 + i * 20;
    if (entry + 20 > b.length) return undefined;
    const offset = b.readUInt32BE(entry + 8);
    const size = b.readUInt32BE(entry + 12);
    if (offset + size > b.length) return undefined;
    const v = thinMinimum(b.subarray(offset, offset + size));
    if (!v) return undefined;
    if (!most || newer(v, most)) most = v;
  }
  return most;
}

const SHT_GNU_VERNEED = 0x6ffffffe;

const cString = (b: Buffer, at: number) => {
  const end = b.indexOf(0, at);
  return end < 0 ? undefined : b.toString("latin1", at, end);
};

/** The newest glibc a 64-bit little-endian Linux program needs; undefined when it cannot be read. */
export function glibcNeeded(b: Buffer): Version | undefined {
  if (b.length < 64 || b.readUInt32BE(0) !== 0x7f454c46 || b[4] !== 2 || b[5] !== 1)
    return undefined;
  const sections = Number(b.readBigUInt64LE(0x28));
  const entrySize = b.readUInt16LE(0x3a);
  const count = b.readUInt16LE(0x3c);
  const header = (i: number) => sections + i * entrySize;
  if (entrySize < 64 || header(count) > b.length) return undefined;
  let most: Version | undefined;
  let found = false;
  for (let i = 0; i < count; i++) {
    const h = header(i);
    if (b.readUInt32LE(h + 4) !== SHT_GNU_VERNEED) continue;
    found = true;
    const strings = Number(b.readBigUInt64LE(header(b.readUInt32LE(h + 40)) + 24));
    let need = Number(b.readBigUInt64LE(h + 24));
    for (let n = 0; n < b.readUInt32LE(h + 44); n++) {
      if (need + 16 > b.length) return undefined;
      let aux = need + b.readUInt32LE(need + 8);
      for (let a = 0; a < b.readUInt16LE(need + 2); a++) {
        if (aux + 16 > b.length) return undefined;
        const name = cString(b, strings + b.readUInt32LE(aux + 8));
        if (name === undefined) return undefined;
        const m = /^GLIBC_(\d+)\.(\d+)/.exec(name);
        if (m) {
          const v: Version = [Number(m[1]), Number(m[2])];
          if (!most || newer(v, most)) most = v;
        }
        aux += b.readUInt32LE(aux + 12);
      }
      need += b.readUInt32LE(need + 12);
    }
  }
  return found ? (most ?? [0, 0]) : undefined;
}

/** Why the old readers would refuse this version's name, or undefined when they take it. */
export function versionProblem(version: string): string | undefined {
  if (!OLD_READER.version.test(version) || !OLD_READER.versionName.test(version))
    return `${version} is not a version name Pompom's updaters read`;
  if (version.length > OLD_READER.versionNameLength)
    return `${version} is longer than the ${OLD_READER.versionNameLength} characters Windows' record of the current version holds`;
  return undefined;
}

/** A release file too long for the old readers, which ask for no more than 16 KiB. */
export function releaseFileProblem(bytes: Buffer): string | undefined {
  return bytes.length > OLD_READER.releaseFileBytes
    ? `The release file is ${bytes.length} bytes; Pompom's updaters read at most ${OLD_READER.releaseFileBytes}`
    : undefined;
}

/** Archives of this version named for a system Pompom's updaters do not know. */
export function strayPackages(names: string[], version: string): string[] {
  const prefix = `pompom-${version}-`;
  return names.filter((n) => {
    const m = /^(.*)\.(tar\.gz|zip)$/.exec(n);
    const rest = m?.[1]?.startsWith(prefix) ? m[1].slice(prefix.length) : undefined;
    // Exactly a system's shape: signing 1.0.0 beside 1.0.0-alpha.2's archives names none of those.
    return rest !== undefined && /^[^-.]+-[^-.]+$/.test(rest) && !SYSTEMS.includes(rest);
  });
}

const FROM_ARCHIVE = { maxBuffer: 1024 * MiB, stdio: ["ignore", "pipe", "ignore"] } as const;
const inArchive = (archive: string, entry: string) =>
  execFileSync("tar", ["-xOf", archive, entry], FROM_ARCHIVE);

/** The size of a .tar.gz once ungzipped, counted without holding it in memory. */
const ungzippedSize = (archive: string) =>
  Number(
    execFileSync("sh", ["-c", 'gzip -dc -- "$1" | wc -c', "sh", archive], {
      encoding: "utf8",
    }).trim(),
  );

/**
 * Why a package cannot be signed, each reason in plain words; none means it can. `name` is its file
 * name, `archive` the private copy that was hashed, so what is checked is what is signed.
 */
export function packageProblems(
  archive: string,
  name: string,
  limits: Limits = OLD_READER,
): string[] {
  const top = name.replace(/\.(tar\.gz|zip)$/, "");
  const zip = name.endsWith(".zip");
  const system = SYSTEMS.find((s) => top.endsWith(`-${s}`));
  if (!system) return [`${name} is not for one of the five systems`];
  const problems: string[] = [];
  const say = (p: string) => problems.push(`${name}: ${p}`);

  const size = statSync(archive).size;
  if (size > limits.packageBytes) say(`it is over ${limits.packageBytes / MiB} MiB`);
  let unpacked = 0;
  if (zip)
    try {
      // The reader's own walk: it refuses a Zip64 and anything it could not read.
      unpacked = zipUnpackedSize(readFileSync(archive));
    } catch (error) {
      say((error as Error).message);
    }
  else unpacked = ungzippedSize(archive);
  if (unpacked > limits.unpackedBytes) say(`it unpacks to over ${limits.unpackedBytes / MiB} MiB`);

  const list = (flag: string) =>
    execFileSync("tar", [flag, archive], { ...FROM_ARCHIVE, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
  let names: string[];
  let verbose: string[];
  try {
    names = list("-tf");
    verbose = list("-tvf");
  } catch {
    say("it could not be read");
    return problems;
  }
  if (names.length > limits.entries) say(`it holds over ${limits.entries} entries`);
  if (verbose.some((l) => !/^[-d]/.test(l) || / link to | -> /.test(l)))
    say("it holds a link, or something else that is neither a file nor a folder");

  const windows = system.startsWith("win32");
  const required = windows
    ? ["bin/pompom.cmd", "libexec/node.exe", "lib/main.js"]
    : ["bin/pompom", "libexec/node", "lib/main.js"];
  const held = new Set(names);
  for (const f of required) if (!held.has(`${top}/${f}`)) say(`it has no ${f}`);

  // The install scripts refuse a package whose VERSION does not say its version (install.sh,
  // install.ps1), so signing refuses it first (Fable review).
  const version = top.slice("pompom-".length, -(system.length + 1));
  if (!held.has(`${top}/VERSION`)) say("it has no VERSION");
  else {
    const says = inArchive(archive, `${top}/VERSION`).toString("utf8");
    // trim() also takes off a byte order mark, which install.ps1 keeps and so refuses (Codex).
    if (says.includes("\uFEFF") || says.trim() !== version)
      say(`its VERSION does not say ${version}`);
  }
  if (windows) return problems;

  const mac = system.startsWith("darwin");
  const needs = (entry: string, part: string) => {
    if (!held.has(`${top}/${entry}`)) {
      say(`it has no ${entry}`);
      return;
    }
    const v = (mac ? machoMinimum : glibcNeeded)(inArchive(archive, `${top}/${entry}`));
    const [oldest, kind] = mac
      ? ([OLDEST.macos, "macOS"] as const)
      : ([OLDEST.glibc, "glibc"] as const);
    if (!v) say(`what ${part} needs of ${kind} could not be read`);
    else if (newer(v, oldest))
      say(`${part} needs ${kind} ${said(v)}, newer than the oldest supported, ${said(oldest)}`);
  };
  if (held.has(`${top}/libexec/node`)) needs("libexec/node", "its Node");
  needs(`lib/node_modules/better-sqlite3/prebuilds/${system}.node`, "SQLite");
  return problems;
}
