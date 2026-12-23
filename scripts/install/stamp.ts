// The install scripts for one release (Windows' too, for the friends: stampWindowsInstallScript).
// The Linux and Mac install script for one release: release/install.sh with the version, the
// repository and each archive's SHA-256 written in. For a release, the test-only part (a local folder or
// address in place of GitHub) is taken out, and a script that still names it, or still holds a
// placeholder, is refused. With --test it is kept, for trying a bundle built on this computer.
//
//   pnpm linux:install-script [--version 0.1.0] [--repo withpompom/pompom] [--test]
//   pnpm linux:install-script --mac [--version 0.1.0] [--link https://withpompom.com/preview/<code>]
//       (Macs only: the one it is made on, and the friends', fetching from their link)
//   pnpm windows:install-script --repo withpompom/pompom [--version 0.1.0] [--test]   (Windows, a release)
//   pnpm windows:install-script --source https://withpompom.com/preview/<code> [--version 0.1.0] [--test]   (Windows, the friends')
//       (the alias passes --windows; under it --repo has no default, so a release names its own)
//
// The SHA-256s are read from build/bundle/pompom-<version>-<linux|darwin>-<processor>.tar.gz.sha256,
// as `pnpm bundle --target …` (or `pnpm friends:bundle`, which makes the archive again) wrote
// them. A release needs both Linux archives; with --mac, both Mac ones instead (and no Linux). Writes build/install/install.sh. Nothing is published: the release workflow
// (.github/workflows/release.yml, docs/release-workflow.md) runs this and attaches the script to
// its draft release.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "../..");

export interface Stamp {
  version: string;
  repo: string;
  sums: { x64?: string; arm64?: string };
  /** The Mac archives'. */
  darwin?: { x64?: string; arm64?: string };
  /** For Macs only: both Mac archives needed, the Linux ones not. */
  mac?: boolean;
  /** An https:// address the archives are fetched from in place of GitHub (the friends' link). */
  source?: string;
  /** Keep the test-only part. */
  test?: boolean;
}

/** An https:// address with a host and plain path parts, no trailing slash, query or quote. */
const SOURCE = /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~-]+)*$/;

/** A GitHub repository, owner/name, whose name is never . or .. (both scripts and install.ps1). */
function isRepo(repo: string): boolean {
  return (
    /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo) && ![".", ".."].includes(repo.split("/")[1] ?? "")
  );
}

/** The address a release's Windows install line fetches install.ps1 from (Windows card 2 (b)). */
export const PUBLIC_WINDOWS_LINE = "https://withpompom.com/install.ps1";

const BEGIN = /^# >>> test only.*$/m;
const END = /^# <<< test only$/m;

/** The script for a release, from the template's text. */
export function stampInstallScript(template: string, s: Stamp): string {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(s.version))
    throw new Error(`Not a version: ${s.version}`);
  if (!isRepo(s.repo)) throw new Error(`Not a repository: ${s.repo}`);
  for (const [arch, sum] of [
    ...Object.entries(s.sums),
    ...Object.entries(s.darwin ?? {}).map(([a, v]) => [`darwin-${a}`, v] as const),
  ])
    if (sum !== undefined && !/^[0-9a-f]{64}$/.test(sum))
      throw new Error(`Not a SHA-256 for ${arch}: ${sum}`);
  if (s.source !== undefined && !SOURCE.test(s.source))
    throw new Error(`Not an https:// address to fetch from: ${s.source}`);
  const need = s.mac ? (s.darwin ?? {}) : s.sums;
  if (!s.test && (!need.x64 || !need.arm64))
    throw new Error(
      `A ${s.mac ? "Mac build" : "release"} needs the archives for both x64 and arm64.`,
    );
  // A Windows checkout may hold the template with CRLF lines.
  let text = template
    .replace(/\r\n/g, "\n")
    .replace("'@POMPOM_VERSION@'", `'${s.version}'`)
    .replace("'@POMPOM_REPO@'", `'${s.repo}'`)
    .replace("'@POMPOM_SOURCE@'", `'${s.source ?? ""}'`)
    // An archive not built for a test: a checksum nothing matches.
    .replace("'@POMPOM_SHA256_LINUX_X64@'", `'${s.sums.x64 ?? "not-built"}'`)
    .replace("'@POMPOM_SHA256_LINUX_ARM64@'", `'${s.sums.arm64 ?? "not-built"}'`)
    .replace("'@POMPOM_SHA256_DARWIN_X64@'", `'${s.darwin?.x64 ?? "not-built"}'`)
    .replace("'@POMPOM_SHA256_DARWIN_ARM64@'", `'${s.darwin?.arm64 ?? "not-built"}'`);
  const begin = BEGIN.exec(text);
  const end = END.exec(text);
  if (!begin || !end || end.index < begin.index)
    throw new Error("The template's test-only part is not marked as expected.");
  if (s.test)
    text = text.replace(
      /^# Filled in for each release/m,
      "# TEST BUILD: not for anyone else. It installs from a local folder or address when asked.\n# Filled in for each release",
    );
  else text = text.slice(0, begin.index) + text.slice(end.index + end[0].length + 1);
  if (text.includes("@POMPOM_")) throw new Error("A placeholder is left in the script.");
  if (!s.test && /POMPOM_INSTALL_TEST_|test only/.test(text))
    throw new Error("The test-only part is left in a release's script.");
  // A release's script fetches over HTTPS alone: no plain address anywhere in it.
  if (!s.test && /http:\/\//.test(text))
    throw new Error("A release's script names a plain http:// address.");
  return text;
}

/**
 * What the Windows script needs for one build: its version, where it fetches from, its archive's
 * sum. A release names its repository and fetches from its GitHub release; a friends' build names
 * its link. Exactly one of the two.
 */
export interface WindowsStamp {
  version: string;
  /** The repository whose GitHub release a public install fetches from. */
  repo?: string;
  /** The https:// address a friends' build fetches its archive from (their unlisted link). */
  source?: string;
  sha256?: string;
  test?: boolean;
}

/** The Windows script for a build, from release/install.ps1's text: the same rules as Linux's. */
export function stampWindowsInstallScript(template: string, s: WindowsStamp): string {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(s.version))
    throw new Error(`Not a version: ${s.version}`);
  if ((s.repo === undefined) === (s.source === undefined))
    throw new Error(
      "A Windows build names its repository (a release) or its link (the friends'), one of the two.",
    );
  if (s.repo !== undefined && !isRepo(s.repo)) throw new Error(`Not a repository: ${s.repo}`);
  if (s.source !== undefined && !SOURCE.test(s.source))
    throw new Error(`Not an https:// address to fetch from: ${s.source}`);
  if (s.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(s.sha256))
    throw new Error(`Not a SHA-256: ${s.sha256}`);
  if (!s.test && !s.sha256) throw new Error("A build needs the Windows archive's SHA-256.");
  // A Windows checkout may hold the template with CRLF lines.
  let text = template
    .replace(/\r\n/g, "\n")
    .replace("'@POMPOM_VERSION@'", `'${s.version}'`)
    .replace("'@POMPOM_SOURCE@'", `'${s.source ?? ""}'`)
    .replace("'@POMPOM_REPO@'", `'${s.repo ?? ""}'`)
    .replace("'@POMPOM_SHA256_WIN32_X64@'", `'${s.sha256 ?? "not-built"}'`)
    .replaceAll("@POMPOM_LINE@", s.source ? `${s.source}/install.ps1` : PUBLIC_WINDOWS_LINE);
  const begin = BEGIN.exec(text);
  const end = END.exec(text);
  if (!begin || !end || end.index < begin.index)
    throw new Error("The template's test-only part is not marked as expected.");
  if (!s.test) text = text.slice(0, begin.index) + text.slice(end.index + end[0].length + 1);
  if (text.includes("@POMPOM_")) throw new Error("A placeholder is left in the script.");
  if (!s.test && /POMPOM_INSTALL_TEST_|test only/.test(text))
    throw new Error("The test-only part is left in a build's script.");
  if (!s.test && /http:\/\//.test(text))
    throw new Error("A build's script names a plain http:// address.");
  return text;
}

// pathToFileURL, not file:// and the path: on Windows the path has a drive and backslashes.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      // No default under --windows: a release's Windows script names its repository itself.
      repo: { type: "string" },
      windows: { type: "boolean", default: false },
      test: { type: "boolean", default: false },
      mac: { type: "boolean", default: false },
      // The friends' link the sh script fetches its archives from, in place of GitHub.
      link: { type: "string" },
      // Windows: the https:// address its archive is fetched from (the friends' link).
      source: { type: "string" },
      // Where the script is written (default build/install): a test writes it outside the tree.
      out: { type: "string" },
    },
  });
  const version =
    values.version ??
    (JSON.parse(readFileSync(join(ROOT, "packages/core/package.json"), "utf8")).version as string);
  const out = values.out ?? join(ROOT, "build/install");
  mkdirSync(out, { recursive: true });
  if (values.source && !values.windows)
    throw new Error("--source is for the Windows script (--windows).");
  // With --windows, the Windows script alone: a release's (--repo) or the friends' (--source).
  if (values.windows && (values.mac || values.link))
    throw new Error("--mac and --link are for install.sh, not the Windows script (--windows).");
  if (values.windows) {
    const winSum = join(ROOT, "build/bundle", `pompom-${version}-win32-x64.zip.sha256`);
    const sha = existsSync(winSum) ? readFileSync(winSum, "utf8").split(/\s+/)[0] : undefined;
    const ps1 = stampWindowsInstallScript(readFileSync(join(ROOT, "release/install.ps1"), "utf8"), {
      version,
      ...(values.repo !== undefined ? { repo: values.repo } : {}),
      ...(values.source !== undefined ? { source: values.source } : {}),
      ...(sha ? { sha256: sha } : {}),
      test: values.test,
    });
    writeFileSync(join(out, "install.ps1"), ps1, { mode: 0o644 });
    console.log(join(out, "install.ps1"));
  } else {
    const sum = (arch: string, os = "linux") => {
      const f = join(ROOT, "build/bundle", `pompom-${version}-${os}-${arch}.tar.gz.sha256`);
      return existsSync(f) ? (readFileSync(f, "utf8").split(/\s+/)[0] as string) : undefined;
    };
    const text = stampInstallScript(readFileSync(join(ROOT, "release/install.sh"), "utf8"), {
      version,
      repo: values.repo ?? "withpompom/pompom",
      sums: values.mac ? {} : { x64: sum("x64"), arm64: sum("arm64") },
      darwin: { x64: sum("x64", "darwin"), arm64: sum("arm64", "darwin") },
      mac: values.mac,
      ...(values.link ? { source: values.link } : {}),
      test: values.test,
    });
    writeFileSync(join(out, "install.sh"), text, { mode: 0o644 });
    console.log(join(out, "install.sh"));
  }
}
