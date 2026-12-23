// What a bundle for another system needs that this Mac's install does not hold: that system's
// Node (from nodejs.org, checked against Node's own list of checksums and against the checksum kept
// in release/node-sums.json) and a native package's part for it (from npm's registry, checked
// against the integrity the lockfile records). Each archive is fetched once into build/cache/ and
// kept as it came. Every use copies it into a fresh folder only this account can open, outside the
// cache, checks that copy's bytes against the repository's record (node-sums.json, the lockfile)
// and unpacks that same copy into another such folder; so nothing in the cache is trusted, someone
// who can change the cache cannot swap the archive between the check and the unpacking, and the
// bundle's build and the friends' check see the same checked bytes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const CACHE = join(ROOT, "build/cache");
const SUMS = join(ROOT, "release/node-sums.json");

/** The systems and processors a bundle is built for. */
export const TARGETS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
] as const;
export type Target = (typeof TARGETS)[number];

export const isTarget = (t: string): t is Target => (TARGETS as readonly string[]).includes(t);
export const hostTarget = () => `${process.platform}-${process.arch}`;

/** Whether a target is Windows, whose bundle is a .zip with node.exe and a pompom.cmd. */
export const isWindows = (t: string) => t.startsWith("win32-");

/**
 * tar's flags for an archive owned by no one in particular (pompom, uid and gid 0), with nothing of
 * this computer's (extended attributes, access lists, Mac metadata) beside the files: bsdtar's on a
 * Mac, GNU tar's on Linux.
 */
export function neutralTar(): string[] {
  const bsd = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar");
  const owner = bsd
    ? ["--uid", "0", "--gid", "0", "--uname", "pompom", "--gname", "pompom", "--no-mac-metadata"]
    : ["--owner=pompom:0", "--group=pompom:0", "--sort=name"];
  return [...owner, "--no-xattrs", "--no-acls"];
}

/**
 * A .zip of a folder for Windows, with nothing of this computer's beside the files: no extra
 * fields (owner ids, Mac metadata), entries in name order. Windows' own Expand-Archive reads it.
 */
export function neutralZip(archive: string, from: string, name: string): void {
  const list = execFileSync("find", [name], { cwd: from, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .sort();
  execFileSync("zip", ["-q", "-X", "-D", "-@", archive], {
    cwd: from,
    input: `${list.join("\n")}\n`,
  });
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Fetched over HTTPS only, the whole body or an error. */
async function fetchBytes(url: string): Promise<Buffer> {
  if (!url.startsWith("https://")) throw new Error(`Not over HTTPS: ${url}`);
  const r = await fetch(url, { redirect: "error" });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
  return Buffer.from(await r.arrayBuffer());
}

const made: string[] = [];

/**
 * Whether no other account can rename or replace anything on the way to `folder`: every folder from
 * it up to `/` is this account's or the system's, and none lets others change its entries, except a
 * system folder with the sticky bit (as /tmp), where only an entry's owner may rename it (Codex).
 */
function safeAncestors(folder: string): boolean {
  const me = process.getuid?.();
  for (let f = realpathSync(folder); ; f = dirname(f)) {
    const st = lstatSync(f);
    const mine = st.uid === me || st.uid === 0;
    const othersWrite = (st.mode & 0o022) !== 0;
    const sticky = (st.mode & 0o1000) !== 0 && st.uid === 0;
    if (!st.isDirectory() || !mine || (othersWrite && !sticky)) return false;
    if (f === dirname(f)) return true;
  }
}

/** A fresh folder outside the cache that only this account can open, removed when the process ends. */
function privateDir(what: string): string {
  if (!safeAncestors(tmpdir()))
    throw new Error(
      `The temporary folder ${tmpdir()} lies under a folder other accounts can change; set TMPDIR to a private one.`,
    );
  const d = mkdtempSync(join(tmpdir(), `pompom-${what}-`));
  const st = lstatSync(d);
  if (!st.isDirectory() || (st.mode & 0o777) !== 0o700 || st.uid !== process.getuid?.())
    throw new Error(`${d} is not a folder only this account can open.`);
  if (made.length === 0)
    process.on("exit", () => {
      for (const m of made) rmSync(m, { recursive: true, force: true });
    });
  made.push(d);
  return d;
}

/**
 * The cached archive copied into a private folder, and that copy's bytes checked: the copy is what
 * is unpacked, so the cache's file changing after the check changes nothing. Throws `refused` when
 * the bytes differ.
 */
function checkedCopy(archive: string, ok: (bytes: Buffer) => boolean, refused: string): string {
  const copy = join(privateDir("archive"), basename(archive));
  copyFileSync(archive, copy, constants.COPYFILE_EXCL);
  if (!ok(readFileSync(copy))) throw new Error(refused);
  return copy;
}

/** For tests: called between the check and the unpacking. */
type Checked = { onChecked?: () => void };

/** The checksums kept in the repository, by Node version and target. */
function keptSums(): Record<string, Record<string, string>> {
  return existsSync(SUMS) ? JSON.parse(readFileSync(SUMS, "utf8")) : {};
}

/** Where a target's Node archive is kept once fetched. */
export function nodeDir(version: string, target: Target, cache = CACHE): string {
  return join(cache, "node", `${version}-${target}`);
}

/** Node's own name for a target's archive: `win` and a .zip for Windows, a .tar.xz elsewhere. */
export const nodeArchive = (version: string, target: Target) => {
  const [os, arch] = target.split("-") as [string, string];
  return isWindows(target)
    ? `node-${version}-win-${arch}.zip`
    : `node-${version}-${os}-${arch}.tar.xz`;
};

/**
 * A target's Node from the archive kept in the cache: a private copy's bytes checked against the
 * checksum kept in release/node-sums.json (never one stored in the cache), then `bin/node` and
 * `LICENSE` unpacked from that copy into a fresh private folder outside the cache. Throws when the
 * archive is missing, has no kept checksum, or differs.
 */
export function verifiedNode(
  version: string,
  target: Target,
  o: { cache?: string; kept?: string } & Checked = {},
): { node: string; licence: string } {
  const dir = nodeDir(version, target, o.cache);
  const file = nodeArchive(version, target);
  const kept = o.kept ?? keptSums()[version]?.[target];
  if (!kept)
    throw new Error(`release/node-sums.json keeps no checksum for Node ${version} ${target}.`);
  const archive = join(dir, file);
  if (!existsSync(archive))
    throw new Error(
      `Node ${version} for ${target} is not fetched yet: run pnpm bundle --target ${target}.`,
    );
  const copy = checkedCopy(
    archive,
    (b) => sha256(b) === kept,
    `${archive} is not the archive kept in release/node-sums.json; remove it.`,
  );
  o.onChecked?.();
  const out = privateDir("node");
  const top = file.replace(/\.(tar\.xz|zip)$/, "");
  // Windows' Node is node.exe at the top of a .zip; elsewhere bin/node in a .tar.xz.
  const inside = isWindows(target) ? "node.exe" : "bin/node";
  if (isWindows(target))
    execFileSync("unzip", ["-q", copy, `${top}/${inside}`, `${top}/LICENSE`, "-d", out]);
  else execFileSync("tar", ["-xJf", copy, "-C", out, `${top}/${inside}`, `${top}/LICENSE`]);
  mkdirSync(join(out, "bin"));
  const node = join(out, "bin", basename(inside));
  renameSync(join(out, top, inside), node);
  renameSync(join(out, top, "LICENSE"), join(out, "LICENSE"));
  rmSync(join(out, top), { recursive: true });
  return { node, licence: join(out, "LICENSE") };
}

/**
 * The Node binary for a target, the same version this script runs on. For this Mac's own target it
 * is the one running; for another, Node's release for it, fetched once. The archive must match
 * Node's SHASUMS256.txt and, where release/node-sums.json has one, the checksum kept there; a new
 * version's checksum is written there, to be committed, so a later build that fetches other bytes
 * is refused. Every use checks the kept archive again (verifiedNode).
 */
export async function nodeFor(target: Target): Promise<{ node: string; licence: string }> {
  const version = process.version;
  if (target === hostTarget())
    return {
      node: process.execPath,
      licence: join(dirname(dirname(process.execPath)), "LICENSE"),
    };
  const dir = nodeDir(version, target);
  const file = nodeArchive(version, target);
  if (!existsSync(join(dir, file))) {
    const kept = keptSums()[version]?.[target];
    const base = `https://nodejs.org/dist/${version}`;
    const list = (await fetchBytes(`${base}/SHASUMS256.txt`)).toString("utf8");
    const listed = new RegExp(`^([0-9a-f]{64})  ${file.replace(/\./g, "\\.")}$`, "m").exec(
      list,
    )?.[1];
    if (!listed) throw new Error(`Node's SHASUMS256.txt for ${version} does not list ${file}.`);
    if (kept && kept !== listed)
      throw new Error(`Node's checksum for ${file} is not the one kept in release/node-sums.json.`);
    const bytes = await fetchBytes(`${base}/${file}`);
    if (sha256(bytes) !== listed) throw new Error(`${file} does not match Node's checksum.`);
    // What an older build left here (an unpacked binary with its digest beside it) goes.
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${file}.part`), bytes);
    renameSync(join(dir, `${file}.part`), join(dir, file));
    if (!kept) {
      const all = keptSums();
      all[version] = { ...all[version], [target]: listed };
      writeFileSync(SUMS, `${JSON.stringify(all, null, 2)}\n`);
      console.log(
        `Kept Node ${version} ${target}'s checksum in release/node-sums.json: commit it.`,
      );
    }
  }
  return verifiedNode(version, target);
}

/** The integrity the lockfile records for a package at a version. */
export function lockedIntegrity(name: string, version: string): string {
  const lock = readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8");
  const at = lock.indexOf(`\n  '${name}@${version}':\n    resolution: {integrity: `);
  if (at < 0) throw new Error(`The lockfile has no ${name}@${version}.`);
  const m = /integrity: (sha512-[A-Za-z0-9+/=]+)\}/.exec(lock.slice(at, at + 300));
  if (!m) throw new Error(`The lockfile has no integrity for ${name}@${version}.`);
  return m[1] as string;
}

/** Where a fetched package's archive is kept (beside this folder, as `<folder>.tgz`). */
export function packageDir(name: string, version: string, cache = CACHE): string {
  return join(cache, "npm", `${name.replace("/", "__")}@${version}`);
}

const tarball = (dir: string) => `${dir}.tgz`;

/**
 * A package from the archive kept in the cache: a private copy's bytes checked against `integrity`
 * (the lockfile's, never a mark stored in the cache), then unpacked from that copy into a fresh
 * private folder outside the cache (npm's `package/` folder). Returns that folder. Throws when the
 * archive is missing or differs.
 */
export function verifiedPackage(
  name: string,
  version: string,
  o: { cache?: string; integrity?: string } & Checked = {},
): string {
  const dir = packageDir(name, version, o.cache);
  const integrity = o.integrity ?? lockedIntegrity(name, version);
  const [algorithm, b64] = integrity.split("-") as [string, string];
  if (algorithm !== "sha512") throw new Error(`${name}@${version}: not a sha512 integrity.`);
  const archive = tarball(dir);
  if (!existsSync(archive))
    throw new Error(`${name}@${version} is not fetched yet: build the bundle first.`);
  const copy = checkedCopy(
    archive,
    (b) => createHash("sha512").update(b).digest("base64") === b64,
    `${archive} does not match the lockfile's integrity; remove it.`,
  );
  o.onChecked?.();
  const out = privateDir("package");
  execFileSync("tar", ["-xzf", copy, "-C", out]);
  return join(out, "package");
}

/**
 * A package for another system (a native part pnpm did not install on this Mac), from npm's
 * registry, its bytes checked against the lockfile's integrity, kept as it came; every use checks
 * a private copy again and unpacks it outside the cache (verifiedPackage). Returns its folder.
 */
export async function fetchedPackage(name: string, version: string): Promise<string> {
  const dir = packageDir(name, version);
  const archive = tarball(dir);
  if (!existsSync(archive)) {
    const [, b64] = lockedIntegrity(name, version).split("-") as [string, string];
    const short = name.split("/").pop() as string;
    const bytes = await fetchBytes(`https://registry.npmjs.org/${name}/-/${short}-${version}.tgz`);
    if (createHash("sha512").update(bytes).digest("base64") !== b64)
      throw new Error(`${name}@${version} from the registry does not match the lockfile.`);
    mkdirSync(dirname(archive), { recursive: true });
    writeFileSync(`${archive}.part`, bytes);
    renameSync(`${archive}.part`, archive);
  }
  return verifiedPackage(name, version);
}

/**
 * The keyring module's native package for a target: glibc on Linux (docs/linux-build.md), Microsoft's
 * C runtime on Windows (docs/windows-build.md).
 */
export const keyringPart = (target: Target) =>
  `@napi-rs/keyring-${target}-${isWindows(target) ? "msvc" : "gnu"}`;

/**
 * What a keyring part says is built into it, in its own strings: libraries as "name version" (the
 * crates whose source paths a Rust program keeps for its error messages, and libdbus), and the
 * commits of the Rust that built it, for its standard library. Not the whole list (a crate that
 * cannot fail leaves no path), but a new version of any of these shows here.
 */
export function builtInto(part: Buffer): { libraries: string[]; rust: string[] } {
  const text = part.toString("latin1");
  const libraries = new Set<string>();
  const path =
    /(?:index\.crates\.io-[0-9a-f]+|rust[/\\]deps)[/\\]([A-Za-z0-9_-]+?)-(\d+\.\d+\.\d+[\w.+-]*)[/\\]/g;
  for (const [, name, version] of text.matchAll(path)) libraries.add(`${name} ${version}`);
  for (const [, version] of text.matchAll(/libdbus (\d+\.\d+\.\d+)/g))
    libraries.add(`libdbus ${version}`);
  const rust = [...text.matchAll(/rustc[/\\]([0-9a-f]{40})[/\\]/g)].map((m) => m[1] as string);
  return { libraries: [...libraries].sort(), rust: [...new Set(rust)] };
}

/** The canvas module's native package (Skia) for a target, as @napi-rs/canvas names its parts. */
export const canvasPart = (target: Target) =>
  `@napi-rs/canvas-${target}${isWindows(target) ? "-msvc" : target.startsWith("linux-") ? "-gnu" : ""}`;
