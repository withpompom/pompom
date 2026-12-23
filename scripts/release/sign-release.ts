// What `pnpm release:sign` signs (docs/auto-update-plan.md, sections 2 and 5): the release file of
// a channel, and the friends' link's file list. Pure, so it is tested with test keys; the script
// adds the Keychain's key and the files.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SYSTEMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"];
const DAY = 24 * 60 * 60 * 1000;

export interface PackageEntry {
  name: string;
  size: number;
  sha256: string;
}

export interface ReleaseInput {
  version: string;
  channel: "friends" | "public";
  /** The friends' last file: names the public channel, which Pompom follows once this version runs. */
  next?: "public";
  packages: Record<string, PackageEntry>;
  now: Date;
  key?: string;
}

/** The release file, in the format `readRelease` reads (docs/auto-update-plan.md, section 2). */
export function releaseFile(i: ReleaseInput) {
  if (Object.keys(i.packages).length === 0) throw new Error(`No package of ${i.version}.`);
  if (i.next !== undefined && i.channel !== "friends")
    throw new Error("Only the friends' last file names the public channel (--next public).");
  return {
    schema: 1,
    product: "pompom",
    channel: i.channel,
    // Seconds since 1970: grows with every signing, so a fresh file always has a higher serial.
    serial: Math.floor(i.now.getTime() / 1000),
    issued: i.now.toISOString(),
    expires: new Date(i.now.getTime() + 45 * DAY).toISOString(),
    version: i.version,
    key: i.key ?? "k1",
    ...(i.next ? { next: i.next } : {}),
    packages: i.packages,
  };
}

/**
 * What a release may not leave out (9 November 2026: one version for every system, so that no
 * new user is left with nothing to install). The friends' release has every package. A public one
 * may go without Intel Macs when their build fails (release plan, D14), and nothing else. The
 * friends' last file, which sends everyone to the public channel (`next: "public"`), names every
 * package, Intel Macs too, or Intel friends would never cross (docs/update-resilience-plan.md, 3.1;
 * decided 7 December 2026).
 */
export function missingFrom(
  packages: Record<string, PackageEntry>,
  release: { channel: "friends" | "public"; next?: "public" | undefined },
): string[] {
  const intelOptional = release.channel === "public" && release.next === undefined;
  return SYSTEMS.filter((s) => !packages[s] && !(intelOptional && s === "darwin-x64"));
}

/**
 * Why a package's sum file cannot go on the friends' link, or undefined when it can: it must be
 * there and say exactly the package's own hash and name, as the bundle build writes it
 * (`<sha256>  <name>`), so the link never serves a package without its sum, or a sum for other
 * bytes, unseen.
 */
export function sumFileProblem(name: string, sha256: string, text: string | undefined) {
  if (text === undefined) return `${name}.sha256 is missing`;
  if (text !== `${sha256}  ${name}\n`) return `${name}.sha256 does not say this package's hash`;
  return undefined;
}

/**
 * Each package's sum file as the friends' link serves it, named in files.json by these very bytes
 * and written into the upload folder beside the rest. The friends' own packages bring theirs from
 * the bundle build, checked (`sumFileProblem`); the friends' last file (`--next public`) takes
 * public archives from a GitHub release, which holds one SHA256SUMS and no sum per archive, so
 * theirs are written from the hash just checked against the attestation. `read` gives a file's
 * text in `from`, or undefined when it is not there.
 */
export function sumFiles(
  packages: Record<string, { name: string; sha256: string }>,
  attested: boolean,
  read: (name: string) => string | undefined,
): { name: string; bytes: Buffer }[] {
  return Object.values(packages).map(({ name, sha256 }) => {
    const line = `${sha256}  ${name}\n`;
    if (attested) return { name: `${name}.sha256`, bytes: Buffer.from(line) };
    const text = read(`${name}.sha256`);
    const problem = sumFileProblem(name, sha256, text);
    if (problem) throw new Error(`Not signed. ${problem}.`);
    return { name: `${name}.sha256`, bytes: Buffer.from(text as string) };
  });
}

/** Why an install script cannot go with this version, or undefined when it can. */
export function installProblem(name: string, text: string | undefined, version: string) {
  if (text === undefined) return `${name} is missing`;
  // Stamped with --test, it can be told to fetch from somewhere else: never for people to run.
  if (/POMPOM_INSTALL_TEST_|test only|^# TEST BUILD/m.test(text)) return `${name} is a test build`;
  const stamped = /^\$?VERSION\s*=\s*['"]([^'"]+)['"]/im.exec(text)?.[1];
  return stamped === version ? undefined : `${name} is for ${stamped ?? "no version"}`;
}

/** Check the installers' stamps against the approved archives before signing the friends' files. */
export function stampedHashProblems(
  scripts: Record<string, string>,
  packages: Record<string, { sha256: string }>,
): string[] {
  const problems: string[] = [];
  for (const system of SYSTEMS) {
    const windows = system === "win32-x64";
    const script = windows ? "install.ps1" : "install.sh";
    const prefix = windows
      ? "$Sha256Win32X64 = "
      : `SHA256_${system.toUpperCase().replace("-", "_")}=`;
    const lines = (scripts[script] ?? "").split(/\r?\n/).filter((line) => line.startsWith(prefix));
    const hashes = lines.map(
      (line) => /^'([0-9a-fA-F]{64})'[ \t]*$/.exec(line.slice(prefix.length))?.[1],
    );
    const archive = packages[system];
    if (!archive) {
      if (hashes.some((hash) => hash !== undefined))
        problems.push(`${script} stamps ${system} but the release has no such package`);
    } else if (lines.length === 0) {
      problems.push(`${script} has no ${system} stamp`);
    } else if (lines.length > 1) {
      problems.push(`${script} has more than one ${system} stamp`);
    } else if (!hashes[0]) {
      problems.push(`${script} has no SHA-256 in its ${system} stamp`);
    } else if (hashes[0] !== archive.sha256) {
      problems.push(
        `${script} stamps ${system} with ${hashes[0].slice(0, 12)} but the archive has ${archive.sha256.slice(0, 12)}`,
      );
    }
  }
  return problems;
}

/**
 * The packages found in a folder, named by size and SHA-256. Each must first pass `approve`: the
 * friends' bundle checks for the friends' channel, GitHub's build attestation for a public release
 * (only what was checked is signed; the file names carry the version, so a name never points at
 * other bytes later).
 */
export function packagesIn(
  folder: string,
  version: string,
  approve: (path: string, sha256: string, name: string) => void,
): Record<string, PackageEntry> {
  const out: Record<string, PackageEntry> = {};
  // Each archive is read once, into a private copy: that copy is what is hashed and approved, so
  // the digest signed is the digest of the bytes that passed, even if the file changes meanwhile (Codex).
  const snap = mkdtempSync(join(tmpdir(), "pompom-sign-"));
  try {
    for (const system of SYSTEMS) {
      // Windows' archive is a .zip (docs/windows-build.md); the others a .tar.gz.
      const name = `pompom-${version}-${system}${system.startsWith("win32") ? ".zip" : ".tar.gz"}`;
      const path = join(folder, name);
      if (!existsSync(path)) continue;
      const bytes = readFileSync(path);
      const copy = join(snap, name);
      writeFileSync(copy, bytes, { mode: 0o600 });
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      approve(copy, sha256, name);
      out[system] = { name, size: bytes.length, sha256 };
    }
  } finally {
    rmSync(snap, { recursive: true, force: true });
  }
  return out;
}

/** The friends' link the stamped install scripts fetch from: exactly one in each, the same in all. */
export function linkIn(scripts: Record<string, string>): string {
  const links = new Set<string>();
  for (const [name, text] of Object.entries(scripts)) {
    // The address the script fetches from is its SOURCE (or $Source) as assigned, whole: exactly
    // https://<host>/preview/<32 hex>, nothing before or after (Codex, d-sec6 r2 and r3).
    const assigned = /^[ \t]*(?:SOURCE|\$Source)[ \t]*=[ \t]*(['"])(.*?)\1/m.exec(text)?.[2] ?? "";
    if (!assigned.includes("/preview/"))
      throw new Error(`${name} names no friends' link: stamp it with one first.`);
    if (!/^https:\/\/withpompom\.com\/preview\/[0-9a-f]{32}$/.test(assigned))
      throw new Error(`${name} fetches from ${assigned}, which is not a whole friends' link.`);
    // Every other mention (the usage lines) is that link, or that link with the script's own name.
    for (const m of text.matchAll(
      /https:\/\/[A-Za-z0-9.-]+\/preview\/[0-9a-f]{32}[A-Za-z0-9._~%/-]*/g,
    )) {
      if (m[0] !== assigned && m[0].replace(/\/install\.(sh|ps1)$/, "") !== assigned)
        throw new Error(`${name} names more than one friends' link: ${assigned}, ${m[0]}.`);
    }
    links.add(assigned);
  }
  if (links.size !== 1)
    throw new Error(
      `${Object.keys(scripts).join(" and ")} name different friends' links: ${[...links].join(", ")}.`,
    );
  return [...links][0] as string;
}

/**
 * The friends' page (site/preview/index.html) with its link written in, as signed beside the
 * installers (security review area 6, card S6, 27 November 2026): its install lines name the
 * same link the signed scripts fetch from, and nothing is left to stamp.
 */
export function stampPage(template: string, link: string): string {
  if (!template.includes("@LINK@")) throw new Error("The friends' page has no @LINK@ to stamp.");
  const page = template.replaceAll("@LINK@", link);
  if (/@[A-Z_]+@/.test(page)) throw new Error("The friends' page still holds a placeholder.");
  return page;
}

/**
 * The friends' link's signed list of the small files it serves (the install scripts, the sums and
 * the page), each by size and SHA-256. It lasts as long as the release file, and the link serves
 * nothing of the set once it has run out, so an old genuine set cannot be put back (card S6).
 */
export function fileList(i: {
  version: string;
  files: Record<string, { size: number; sha256: string }>;
  now: Date;
}) {
  return {
    schema: 1,
    version: i.version,
    issued: i.now.toISOString(),
    expires: new Date(i.now.getTime() + 45 * DAY).toISOString(),
    files: i.files,
  };
}
