// The checks a bundle passes before any friend is given it (docs/release-pace-plan.md, "The friends,
// early"; docs/friends-preview.md): run on the archive as it will be served, unpacked afresh, so what
// is checked is what is sent. Only files on an allowlist, and in the web app only what its build
// made and uses; the parts made by others byte for byte what was installed; no secret (a built-in
// scan and gitleaks) and none of the private strings kept outside the repository, in file names or
// contents, in any of the ways a build writes text (UTF-8, escaped in code, UTF-16, base64,
// compressed); LEAP left out; no source maps; every picture, however it is named or wherever it is
// tucked, looked at; third-party licence notices in full for every package. Passing, the archive's
// hash is recorded, and only a recorded hash is ever served.
//
// Not caught, on purpose: text split into pieces by hand to hide it. The checks guard against
// something slipping in by accident; a bundle is built from a commit this repository holds.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { MODEL_SUMS } from "../../packages/core/src/capture/read/paddle/models.ts";
import {
  builtInto,
  canvasPart,
  hostTarget,
  isTarget,
  isWindows,
  keyringPart,
  type Target,
  verifiedNode,
  verifiedPackage,
} from "../bundle/sources.ts";
import {
  type Entry,
  readStrings,
  readTarGz,
  readZip,
  textViews,
} from "../release/private-strings.ts";
import { looksElf, looksMachO, machoProblems, mustBeMachO } from "./macho.ts";

export { readStrings };

export interface Finding {
  check:
    | "allowlist"
    | "file"
    | "upstream"
    | "secret"
    | "private"
    | "leap"
    | "source map"
    | "picture"
    | "notices"
    | "licence"
    | "strings"
    | "macos";
  path?: string;
  detail: string;
}

export interface Picture {
  sha256: string;
  /** Where it is: a file, or a file and the place in it of a picture inside it. */
  where: string;
  ext: string;
  bytes: Buffer;
}

/** Someone looked at a picture with this hash and found nothing personal in it. */
export interface Look {
  where: string;
  by: string;
  on: string;
}

export interface Package {
  name: string;
  version: string;
  license: string;
  path: string;
  homepage?: string;
}

export interface CheckOptions {
  /** The repository the bundle was built from. */
  root: string;
  /** The private strings, as their file holds them; left out by the release's build (see below). */
  strings?: string;
  /** Pictures looked at, by their SHA-256. */
  looked: Record<string, Look>;
  /** The packages whose code may be in the bundle, with their licences. */
  packages: Package[];
  /** Where an upstream file the bundle copies came from; null when it cannot be found. */
  upstream?: (rel: string) => string | null;
  /** The web app's own public files (path in dist → SHA-256), as the repository tracks them. */
  webPublic?: Map<string, string>;
  /** Run gitleaks (true unless a test says otherwise). */
  gitleaks?: boolean;
  /** gitleaks findings known not to be secrets (release/secret-scan-known.json). */
  knownLeaks?: KnownLeak[];
}

const WEB = "share/apps/web/dist/";

/** Every path a bundle may hold, relative to its folder. */
const ALLOWED: RegExp[] = [
  /^VERSION$/,
  /^THIRD_PARTY_NOTICES\.txt$/,
  // Pompom's own licences: the code's (MIT) and the pictures' (CC BY 4.0).
  /^share\/(design\/)?LICENSE$/,
  /^bin\/pompom$/,
  /^libexec\/node$/,
  // Windows: a batch file for the command, and Node's own node.exe.
  /^bin\/pompom\.cmd$/,
  /^libexec\/node\.exe$/,
  // Microsoft's C++ runtime, shipped beside each native part on Windows (vendor/windows-crt).
  /^lib\/node_modules\/.+\/(vcruntime140|vcruntime140_1|msvcp140|msvcp140_1|msvcp140_atomic_wait)\.dll$/,
  /^lib\/(main|index-worker|keyring-worker|related-worker|related-finder|meaning-worker|meaning-finder|phrase-worker|search-worker|print-worker|extract-worker|check-worker|title-worker|pdf-text|pdf-picture|guard|builtin-probe)\.js$/,
  /^lib\/(main|index-worker|keyring-worker|related-worker|related-finder|meaning-worker|meaning-finder|phrase-worker|search-worker|print-worker|extract-worker|check-worker|title-worker|pdf-text|pdf-picture|guard|builtin-probe)(\.js)?\.LEGAL\.txt$/,
  /^lib\/node_modules\/better-sqlite3\/(package\.json|LICENSE|lib\/[\w/-]+\.js|prebuilds\/(darwin|linux|win32)-(arm64|x64)\.node)$/,
  /^lib\/node_modules\/jieba-wasm\/(package\.json|LICENSE|pkg\/nodejs\/jieba_rs_wasm(_bg\.wasm|_bg\.wasm\.d\.ts|\.d\.ts|\.js))$/,
  // The spell check's English dictionaries, which read their word lists from beside their code.
  /^lib\/node_modules\/dictionary-en(-gb)?\/(package\.json|license|index\.(js|aff|dic))$/,
  /^share\/apps\/web\/dist\/[\w./@-]+\.(html|js|css|woff2?|ttf|png|svg|ico|webmanifest|json|txt)$/,
  // Linux's keyring module: its loader, and its native part for glibc on one processor.
  /^lib\/node_modules\/@napi-rs\/keyring\/(package\.json|LICENSE|index\.js)$/,
  /^lib\/node_modules\/@napi-rs\/keyring-linux-(x64|arm64)-gnu\/(package\.json|keyring\.linux-(x64|arm64)-gnu\.node)$/,
  // Windows' part of it, for x64 with Microsoft's C runtime.
  /^lib\/node_modules\/@napi-rs\/keyring-win32-x64-msvc\/(package\.json|keyring\.win32-x64-msvc\.node)$/,
  // The picture library's native part for one system (sharp, its JavaScript in main.js), and on
  // macOS and Linux the image library it loads beside it (libvips, LGPL-3.0, 26 October 2026).
  /^lib\/node_modules\/@img\/sharp-(darwin|linux|win32)-(arm64|x64)\/(package\.json|index\.cjs|LICENSE|README\.md|versions\.json|lib\/[\w.+-]+\.(node|dll))$/,
  /^lib\/node_modules\/@img\/sharp-libvips-(darwin|linux)-(arm64|x64)\/(package\.json|README\.md|versions\.json|lib\/index\.js|lib\/[\w.+-]+\.(dylib|so(\.[\d.]+)?))$/,
  // Related notes (docs/related-notes-plan.md): ONNX Runtime's native build for one system, its
  // JavaScript and the shared part it loads; the WebAssembly runtime for Macs with no native build.
  /^lib\/ort-wasm-simd-threaded\.(wasm|mjs)$/,
  /^lib\/node_modules\/onnxruntime-common\/(package\.json|[\w-]+\.(js|d\.ts))$/,
  /^lib\/node_modules\/onnxruntime-node\/(package\.json|dist\/[\w-]+\.(js|d\.ts))$/,
  /^lib\/node_modules\/onnxruntime-node\/bin\/napi-v6\/(darwin|linux|win32)\/(arm64|x64)\/(onnxruntime_binding\.node|libonnxruntime\.[\d.]*(dylib|so[\d.]*)|onnxruntime\.dll|DirectML\.dll)$/,
  // pdf.js for reading PDFs (capture step 4): its legacy build for Node and the data it reads, each
  // folder with its licence files; the canvas module and its native part (Skia) for one system.
  /^lib\/package\.json$/,
  /^lib\/node_modules\/pdfjs-dist\/(package\.json|LICENSE|legacy\/build\/pdf(\.worker)?\.mjs|cmaps\/([\w.-]+\.bcmap|LICENSE)|standard_fonts\/([\w-]+\.(pfb|ttf)|LICENSE_(FOXIT|LIBERATION))|iccs\/([\w-]+\.icc|LICENSE)|wasm\/([\w-]+\.(wasm|js)|LICENSE_[A-Z0-9_]+))$/,
  /^lib\/node_modules\/@napi-rs\/canvas\/(package\.json|LICENSE|[\w-]+\.js)$/,
  /^lib\/node_modules\/@napi-rs\/canvas-(darwin-(arm64|x64)|linux-(x64|arm64)-gnu|win32-x64-msvc)\/(package\.json|sbom\.cdx\.json|skia\.[\w-]+\.node)$/,
  // ICU's data for Skia, in Windows' part only (its licence is in @napi-rs__canvas-native.txt).
  /^lib\/node_modules\/@napi-rs\/canvas-win32-x64-msvc\/icudtl\.dat$/,
  // The picture reader of Linux and Windows (scripts/bundle/reader.ts).
  /^reader\/(main\.js(\.LEGAL\.txt)?|package\.json|pompom-wall(-shim\.so|\.exe)?)$/,
  /^reader\/models\/(ppocrv5-mobile-(det|rec)\.onnx|ppocrv5-cls\.onnx|ppocrv5_dict\.txt)$/,
  /^reader\/node_modules\/zxing-wasm\/(package\.json|LICENSE|dist\/reader\/zxing_reader\.wasm)$/,
  /^share\/apps\/notifier\/main\.swift$/,
  // Open, the Pompom app's part for opening any Markdown file, its peer check and its window's rules (Mac only).
  /^share\/apps\/open\/(main|peer|rules)\.swift$/,
  // Pompom Read, the app's sandboxed picture reader (Mac only).
  /^share\/apps\/read\/main\.swift$/,
  // Pompom Capture, the app's screen and scrolling capture helper (Mac only; docs/capture-step5-plan.md).
  /^share\/apps\/capture\/main\.swift$/,
  /^share\/design\/mascot\/pompom\.png$/,
  // The example notes a new vault gets, by their shipped names and never as .md (shipped-name.ts),
  // their pictures, their list of hashes and the attributes that keep their bytes
  // (docs/examples-day0-plan.md); never their pictures' drawings.
  /^share\/packages\/core\/examples\/(list\.json|\.gitattributes|Examples\/[\w '’,.()-]+\.md\.example|Examples\/Pictures\/[\w.-]+\.png)$/,
  // Windows' file type and Start menu icon (windows-files.ts, desktop-now.ts).
  /^share\/design\/mascot\/windows\/pompom\.ico$/,
  // The Linux desktop entry's icons (step 4, part 3).
  /^share\/design\/mascot\/linux\/pompom(-(48|128|256)\.png|\.svg)$/,
];

/** Made by others and copied in whole: checked against what was installed, not for secrets. */
const UPSTREAM =
  /^(libexec\/node(\.exe)?|lib\/node_modules\/.+|lib\/ort-wasm-simd-threaded\.(wasm|mjs))$/;

/** Licences that let the code be passed on with its notice. */
const LICENCES = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "OFL-1.1",
  "Zlib",
  "Python-2.0",
  "(MPL-2.0 OR Apache-2.0)",
  "(MIT OR Apache-2.0)",
  "(Apache-2.0 OR MIT)",
  "(MIT OR CC0-1.0)",
  // The English dictionaries for spell check (Hunspell's, by wooorm): both permissive, each with its notice.
  "(MIT AND BSD)",
]);
/** Licences that allow it with the notice and a pointer to the source, which the notices give. */
const WITH_SOURCE = new Set(["EPL-2.0", "MPL-2.0"]);
/**
 * The LGPL, for the image library sharp loads and nothing else (26 October 2026): a library of
 * its own, which can be replaced, passed on with its licence and a pointer to its source.
 */
const LGPL_FOR = /^@img\/sharp-(libvips-(darwin|linux)|win32)-(arm64|x64)$/;
const LGPL = new Set(["LGPL-3.0-or-later", "Apache-2.0 AND LGPL-3.0-or-later"]);

/**
 * Packages that declare no licence in their package.json but ship its text in a file, named in
 * lower case (khroma's `license`). pnpm finds such a file only on a disk that ignores case, so the
 * same package is "MIT" on a Mac and "Unknown" on Linux, where the Windows bundle is built too
 * (the rehearsal's run, 17 December 2026). Each is accepted by name and version, and only where a
 * licence file in its folder is, byte for byte, the one read and named here (its SHA-256: the
 * lockfile pins the package's bytes, so the file cannot change without a new hash there too). A new
 * version, or any change to the text, even below a familiar first line, is looked at again.
 */
const UNDECLARED: Record<string, { license: string; sha256: string }> = {
  // khroma 2.1.0's `license`: the MIT text, "Copyright (c) 2019-present Fabio Spampinato, Andrew Maney".
  "khroma@2.1.0": {
    license: "MIT",
    sha256: "66b333b0f66759a0b710459e03f7029abe17f4358114a128d2c972e642961b49",
  },
};

/** The package with the licence its own file gives, when pnpm found none and it is a known one. */
export const withFileLicence = (p: Package): Package => {
  const known = UNDECLARED[`${p.name}@${p.version}`];
  if (!known || p.license !== "Unknown") return p;
  try {
    for (const f of readdirSync(p.path))
      if (
        /^licen[cs]e([.-]|$)/i.test(f) &&
        createHash("sha256")
          .update(readFileSync(join(p.path, f)))
          .digest("hex") === known.sha256
      )
        return { ...p, license: known.license };
  } catch {
    // Not installed here: it stays as pnpm listed it.
  }
  return p;
};

/** Whether a package's licence lets Pompom pass it on (the repository's export uses it too). */
export const licenceAccepted = (license: string, name = "") =>
  LICENCES.has(license) || WITH_SOURCE.has(license) || (LGPL.has(license) && LGPL_FOR.test(name));

/** The licence text given by hand for a package, in release/licences: libvips' for all its parts. */
export const byHandName = (name: string) =>
  /^@img\/sharp-libvips-/.test(name)
    ? "libvips"
    : /^@napi-rs\/canvas-/.test(name)
      ? "@napi-rs__canvas-native"
      : /^@napi-rs\/keyring-/.test(name)
        ? "@napi-rs__keyring-native"
        : name.replace(/\//g, "__");

export const SECRETS: [string, RegExp][] = [
  ["an Anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["an OpenAI-style key", /sk-(?:live|proj|test)-[A-Za-z0-9_-]{16,}/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ["a Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ["an AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["a Google key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  // A key's header followed by its base64 body (after any Proc-Type or DEK-Info lines, as an
  // encrypted key has; Codex), on the next line or after an escaped newline in code; a header alone is code that writes keys (the HTTPS authority's), not a key.
  [
    "a private key",
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\s|\\[nr])+(?:[A-Za-z-]+:[^\r\n\\]*(?:\s|\\[nr])+)*(?:[A-Za-z0-9+/]{4}){10}/,
  ],
];

/** Pictures by their first bytes, whatever their names say. */
const MAGIC: [string, (b: Buffer) => boolean][] = [
  ["png", (b) => b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))],
  ["jpg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ["gif", (b) => b.subarray(0, 4).toString("latin1") === "GIF8"],
  [
    "webp",
    (b) =>
      b.subarray(0, 4).toString("latin1") === "RIFF" &&
      b.subarray(8, 12).toString("latin1") === "WEBP",
  ],
  ["bmp", (b) => b.subarray(0, 2).toString("latin1") === "BM" && b.length > 26],
  [
    "ico",
    // Four bytes are too common by chance: the count of images, and the first one's size and
    // place, must make sense too.
    (b) => {
      if (b.length < 22 || b.readUInt32BE(0) !== 0x00000100) return false;
      const n = b.readUInt16LE(4);
      const size = b.readUInt32LE(14);
      const at = b.readUInt32LE(18);
      return (
        n >= 1 && n <= 64 && b[9] === 0 && at >= 6 + 16 * n && size > 0 && at + size <= b.length
      );
    },
  ],
  ["tiff", (b) => ["II*\0", "MM\0*"].includes(b.subarray(0, 4).toString("latin1"))],
  [
    "avif",
    (b) =>
      b.subarray(4, 8).toString("latin1") === "ftyp" &&
      /^(avif|avis|heic|heix|mif1)$/.test(b.subarray(8, 12).toString("latin1")),
  ],
  [
    "svg",
    (b) =>
      /^\s*(<\?xml[^>]*>\s*)?((<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*<svg[\s>]/i.test(
        b.subarray(0, 4096).toString("latin1"),
      ),
  ],
];
export const pictureKind = (b: Buffer) => MAGIC.find(([, is]) => is(b))?.[0];
/** And by their names, for what the bytes alone do not show. */
const PICTURE = /\.(png|jpe?g|gif|webp|svg|ico|avif|bmp|tiff?|heic)$/i;

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const posix = (p: string) => p.split(sep).join("/");

function walk(dir: string, base = dir, out = { files: [] as string[], dirs: [] as string[] }) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    const rel = posix(relative(base, p));
    if (e.isDirectory()) {
      out.dirs.push(rel);
      walk(p, base, out);
    } else out.files.push(rel);
  }
  return out;
}

/** The friends' check refuses what the release scan refuses and any file tar unpacks under a
 * different name or with different bytes. Both readers must see every file. */
export function readsAsTarDoes(archive: Buffer, work: string, name: string): Finding[] {
  return compareUnpacked(archive, work, name, "tar");
}

/** The friends' check refuses what the release scan refuses and any file unzip unpacks under a
 * different name or with different bytes. Both readers must see every file. */
export function readsAsUnzipDoes(archive: Buffer, work: string, name: string): Finding[] {
  return compareUnpacked(archive, work, name, "unzip");
}

/** Compare every file the release scan saw with the names and bytes left on disk. */
function compareUnpacked(
  archive: Buffer,
  work: string,
  name: string,
  tool: "tar" | "unzip",
): Finding[] {
  let entries: Entry[];
  try {
    entries = tool === "tar" ? readTarGz(archive) : readZip(archive);
  } catch (e) {
    return [{ check: "file", detail: (e as Error).message }];
  }
  const findings: Finding[] = [];
  // Tar leaves the last file with a given name. The ZIP reader refuses duplicate names.
  const read = new Map<string, string>();
  for (const e of entries) if (e.kind === "file") read.set(e.name, sha(e.data));
  const unpacked = new Map<string, string>();
  const top = join(work, name);
  if (existsSync(top))
    for (const rel of walk(top).files) {
      const at = join(top, rel);
      if (lstatSync(at).isFile()) unpacked.set(`${name}/${rel}`, sha(readFileSync(at)));
    }
  for (const [path, sum] of read) {
    const got = unpacked.get(path);
    if (got === undefined)
      findings.push({
        check: "file",
        path,
        detail: `read by the release's scan, not unpacked by ${tool}`,
      });
    else if (got !== sum)
      findings.push({
        check: "file",
        path,
        detail: `the release's scan reads other bytes than ${tool}`,
      });
  }
  for (const path of unpacked.keys())
    if (!read.has(path))
      findings.push({
        check: "file",
        path,
        detail: `unpacked by ${tool}, not read by the release's scan`,
      });
  return findings;
}

/**
 * Where the repository's copy of a package's file is, as the bundle's build found it. For a bundle
 * for another system (`target`, such as linux-arm64), its Node and the native parts this Mac's
 * install does not hold are the archives the build fetched into build/cache, checked again here
 * against release/node-sums.json and the lockfile and unpacked afresh.
 */
export function repoUpstream(root: string, target?: string): (rel: string) => string | null {
  const need = createRequire(join(root, "packages/core/package.json"));
  const known = target && isTarget(target) ? target : undefined;
  const other = known && known !== hostTarget() ? known : undefined;
  let node: string | undefined;
  const packages = new Map<string, string>();
  return (rel) => {
    const crt =
      /^lib\/node_modules\/.+\/((?:vcruntime140|vcruntime140_1|msvcp140|msvcp140_1|msvcp140_atomic_wait)\.dll)$/.exec(
        rel,
      );
    if (crt) return join(root, "vendor/windows-crt", crt[1] as string);
    if (rel === "libexec/node" || rel === "libexec/node.exe") {
      if (!other) return process.execPath;
      node ??= verifiedNode(process.version, other).node;
      return node;
    }
    // Related notes' WebAssembly runtime, beside the code that loads it: ONNX Runtime web's own files.
    const wasm = /^lib\/(ort-wasm-simd-threaded\.(?:wasm|mjs))$/.exec(rel);
    if (wasm) {
      let d = dirname(
        createRequire(join(root, "packages/ai/package.json")).resolve("onnxruntime-web"),
      );
      while (!existsSync(join(d, "package.json"))) d = dirname(d);
      return join(d, "dist", wasm[1] as string);
    }
    const m = /^lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(rel);
    if (!m) return null;
    // The picture library's native parts: fetched for every bundle by the version sharp names, this
    // computer's own included (build.ts), so checked against the same verified copy.
    const img = /^@img\/sharp-(libvips-)?(darwin|linux|win32)-(arm64|x64)$/.exec(m[1] as string);
    if (img) {
      const optional = JSON.parse(
        readFileSync(join(dirname(need.resolve("sharp")), "..", "package.json"), "utf8"),
      ).optionalDependencies as Record<string, string>;
      const version = optional[m[1] as string];
      if (!version) return null;
      const key = `${m[1]}@${version}`;
      if (!packages.has(key)) packages.set(key, verifiedPackage(m[1] as string, version));
      return join(packages.get(key) as string, m[2] as string);
    }
    // The PDF drawer's native part (Skia): fetched for every bundle by the version the canvas
    // module names (build.ts), so checked against the same verified copy, for its own target only.
    const canvas =
      /^@napi-rs\/canvas-(darwin-(arm64|x64)|linux-(x64|arm64)-gnu|win32-x64-msvc)$/.exec(
        m[1] as string,
      );
    if (canvas) {
      if (!known || canvasPart(known) !== m[1]) return null;
      const optional = JSON.parse(
        readFileSync(
          join(dirname(need.resolve("@napi-rs/canvas/package.json")), "package.json"),
          "utf8",
        ),
      ).optionalDependencies as Record<string, string>;
      const version = optional[m[1] as string];
      if (!version) return null;
      const key = `${m[1]}@${version}`;
      if (!packages.has(key)) packages.set(key, verifiedPackage(m[1] as string, version));
      return join(packages.get(key) as string, m[2] as string);
    }
    const part = /^@napi-rs\/keyring-(linux-(x64|arm64)-gnu|win32-x64-msvc)$/.exec(m[1] as string);
    if (part) {
      // Fetched for every Linux bundle, this computer's own included (build.ts).
      if (!known || keyringPart(known) !== m[1]) return null;
      const version = JSON.parse(
        readFileSync(join(dirname(need.resolve("@napi-rs/keyring")), "package.json"), "utf8"),
      ).version as string;
      const key = `${m[1]}@${version}`;
      if (!packages.has(key)) packages.set(key, verifiedPackage(m[1] as string, version));
      return join(packages.get(key) as string, m[2] as string);
    }
    try {
      let d = dirname(realpathSync(need.resolve(m[1] as string)));
      while (!existsSync(join(d, "package.json"))) d = dirname(d);
      return join(d, m[2] as string);
    } catch {
      return null;
    }
  };
}

/** The web app's public files, as the repository tracks them: what Vite copies into dist as is. */
export function repoWebPublic(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const listed = execFileSync("git", ["ls-files", "-z", "apps/web/public"], {
    cwd: root,
    encoding: "utf8",
  });
  for (const f of listed.split("\0").filter(Boolean))
    out.set(f.slice("apps/web/public/".length), sha(readFileSync(join(root, f))));
  return out;
}

/** The data: pictures inside a text file, each read to the quote or bracket that closes it. */
export function dataPictures(path: string, text: string): Picture[] {
  const out: Picture[] = [];
  const re =
    /data:image\/(png|jpe?g|gif|webp|svg\+xml|avif|x-icon|vnd\.microsoft\.icon|bmp|tiff)(;[\w=.-]+)*?(;base64)?,/gi;
  const closing: Record<string, string> = { '"': '"', "'": "'", "`": "`", "(": ")" };
  for (const m of text.matchAll(re)) {
    const ext = (m[1] as string)
      .toLowerCase()
      .replace("svg+xml", "svg")
      .replace(/.*icon$/, "ico");
    const start = m.index + m[0].length;
    const close = closing[text[m.index - 1] ?? ""];
    let end = close ? text.indexOf(close, start) : -1;
    if (end === -1) {
      end = start;
      while (end < text.length && !/[\s"'`)]/.test(text[end] as string)) end++;
    }
    const payload = Buffer.from(text.slice(start, end), "latin1");
    let bytes: Buffer;
    if (m[3]) bytes = Buffer.from(payload.toString("ascii"), "base64");
    else {
      try {
        bytes = Buffer.from(decodeURIComponent(payload.toString("utf8")), "utf8");
      } catch {
        bytes = payload;
      }
    }
    out.push({ sha256: sha(bytes), where: `${path} at ${m.index}`, ext, bytes });
  }
  return out;
}

/** Every check over a bundle's folder, as unpacked from its archive. Nothing in it is changed. */
export function checkBundle(
  dir: string,
  o: CheckOptions,
): { findings: Finding[]; pictures: Picture[]; files: number } {
  const findings: Finding[] = [];
  const pictures: Picture[] = [];
  // No strings given: the release, whose own job looks for them apart from this one
  // (scripts/release/private-strings.ts), so the build that runs dependency code never holds them.
  const strings = o.strings === undefined ? [] : readStrings(o.strings);
  if (o.strings !== undefined && strings.length < 5)
    findings.push({
      check: "strings",
      detail: `only ${strings.length} private strings: the file is empty or cut short`,
    });
  const upstream =
    o.upstream ?? repoUpstream(o.root, /-((?:darwin|linux|win32)-(?:arm64|x64))$/.exec(dir)?.[1]);
  const webPublic = o.webPublic ?? repoWebPublic(o.root);
  const { files, dirs } = walk(dir);
  const name = dir.slice(dir.lastIndexOf(sep) + 1);

  // Names, the folder's own included: nothing private in them, and no folder that holds no file.
  for (const n of [name, ...dirs, ...files]) {
    const latin1 = Buffer.from(n, "utf8").toString("latin1");
    for (const s of strings)
      if (s.test(latin1))
        findings.push({ check: "private", path: n, detail: `in its name: ${s.label}` });
    if (/leap/i.test(n)) findings.push({ check: "leap", path: n, detail: "a LEAP name" });
  }
  for (const d of dirs)
    if (!files.some((f) => f.startsWith(`${d}/`)))
      findings.push({ check: "allowlist", path: d, detail: "a folder with no file in it" });

  const own: string[] = [];
  const upstreamFiles: string[] = [];
  for (const rel of files) {
    const st = lstatSync(join(dir, rel));
    if (!st.isFile()) {
      findings.push({ check: "file", path: rel, detail: "not a plain file (a link or a device)" });
      continue;
    }
    if (st.mode & 0o6000)
      findings.push({
        check: "file",
        path: rel,
        detail: "runs as another user (setuid or setgid)",
      });
    if (st.mode & 0o022)
      findings.push({ check: "file", path: rel, detail: "others may change it" });
    if (!ALLOWED.some((re) => re.test(rel))) {
      findings.push({ check: "allowlist", path: rel, detail: "not on the bundle's allowlist" });
      continue;
    }
    const model = /^reader\/models\/(.+)$/.exec(rel)?.[1];
    if (model) {
      const sum = createHash("sha256")
        .update(readFileSync(join(dir, rel)))
        .digest("hex");
      if (sum !== (MODEL_SUMS as Record<string, string>)[model])
        findings.push({ check: "file", path: rel, detail: "not the model that was converted" });
    }
    if (UPSTREAM.test(rel)) {
      const from = upstream(rel);
      if (!from || !existsSync(from))
        findings.push({
          check: "upstream",
          path: rel,
          detail: "its upstream copy cannot be found",
        });
      else if (sha(readFileSync(from)) !== sha(readFileSync(join(dir, rel))))
        findings.push({ check: "upstream", path: rel, detail: "differs from its upstream copy" });
      upstreamFiles.push(rel);
      continue;
    }
    own.push(rel);
  }

  // A Mac bundle: every Mach-O file in it, found by its first bytes, declares macOS and Pompom's
  // minimum (scripts/friends/macho.ts), whichever kind of Mac built it.
  const macArch = /-darwin-(arm64|x64)$/.exec(name)?.[1];
  if (macArch)
    for (const rel of [...upstreamFiles, ...own]) {
      const path = join(dir, rel);
      const start = Buffer.alloc(4);
      const fd = openSync(path, "r");
      try {
        readSync(fd, start, 0, 4, 0);
      } finally {
        closeSync(fd);
      }
      if (!looksMachO(start) && !looksElf(start) && !mustBeMachO(rel)) continue;
      for (const detail of machoProblems(readFileSync(path), macArch, rel))
        findings.push({ check: "macos", path: rel, detail });
    }
  // And it holds the one it cannot start without: Node, where the launcher looks for it.
  if (macArch && ![...upstreamFiles, ...own].includes("libexec/node"))
    findings.push({
      check: "macos",
      path: "libexec/node",
      detail: "missing: a Mac bundle starts Node from here",
    });

  // The web app: only what its build made and uses, and the public files the repository tracks.
  // Reached from index.html, file by file, through the names each text file holds: an asset only
  // other unreached assets name is not the build's.
  const webOwn = own.filter((f) => f.startsWith(WEB));
  const reached = new Set<string>([`${WEB}index.html`]);
  for (let queue = [`${WEB}index.html`]; queue.length; ) {
    const at = queue.pop() as string;
    if (!/\.(html|js|css|json|webmanifest|svg)$/.test(at) || !own.includes(at)) continue;
    const text = readFileSync(join(dir, at), "latin1");
    for (const f of webOwn) {
      if (reached.has(f)) continue;
      const file = f.slice(f.lastIndexOf("/") + 1);
      if (text.includes(file)) {
        reached.add(f);
        queue.push(f);
      }
    }
  }
  for (const rel of webOwn) {
    const inDist = rel.slice(WEB.length);
    if (inDist === "index.html") continue;
    const tracked = webPublic.get(inDist);
    if (tracked !== undefined) {
      if (tracked !== sha(readFileSync(join(dir, rel))))
        findings.push({
          check: "allowlist",
          path: rel,
          detail: "differs from the repository's copy",
        });
      continue;
    }
    if (!/^assets\/[\w@.-]+-[\w-]{8}\.\w+$/.test(inDist) || !reached.has(rel))
      findings.push({
        check: "allowlist",
        path: rel,
        detail: "the web app's build neither made it as an asset it uses nor tracks it as public",
      });
  }

  const scan = (rel: string, bytes: Buffer, secrets: boolean) => {
    const { views, raw, runs, opened } = textViews(bytes);
    const said = new Set<string>();
    const say = (f: Finding) => {
      const key = `${f.check}\0${f.detail}`;
      if (!said.has(key)) findings.push(f);
      said.add(key);
    };
    for (const v of views) {
      for (const s of strings)
        if ((secrets || !s.ownOnly) && s.test(v))
          say({ check: "private", path: rel, detail: s.label });
      if (!secrets) continue;
      for (const [what, re] of SECRETS)
        if (re.test(v)) say({ check: "secret", path: rel, detail: what });
      if (/@pompom\/leap|packages\/leap/.test(v))
        say({ check: "leap", path: rel, detail: "names LEAP's package" });
    }
    return { raw, runs, opened };
  };

  for (const rel of [...upstreamFiles, ...own]) {
    const bytes = readFileSync(join(dir, rel));
    const isOwn = own.includes(rel);
    const { raw, runs, opened } = scan(rel, bytes, isOwn);
    if (isOwn && /[#@] ?sourceMappingURL=/.test(raw))
      findings.push({ check: "source map", path: rel, detail: "points to a source map" });
    const kind = pictureKind(bytes) ?? (PICTURE.test(rel) ? rel.split(".").pop() : undefined);
    if (kind) pictures.push({ sha256: sha(bytes), where: rel, ext: kind, bytes });
    if (/\.(woff2?|ttf)$/.test(rel)) continue;
    pictures.push(...dataPictures(rel, raw));
    for (const r of [...runs, ...opened.map((b) => ({ at: 0, bytes: b }))]) {
      const k = pictureKind(r.bytes);
      if (k && !pictures.some((p) => p.sha256 === sha(r.bytes)))
        pictures.push({
          sha256: sha(r.bytes),
          where: `${rel} at ${r.at}`,
          ext: k,
          bytes: r.bytes,
        });
    }
  }
  for (const p of pictures)
    if (!o.looked[p.sha256])
      findings.push({ check: "picture", path: p.where, detail: `not looked at (${p.sha256})` });

  if (o.gitleaks !== false) findings.push(...gitleaks(dir, own, o.knownLeaks));

  const notices = join(dir, "THIRD_PARTY_NOTICES.txt");
  const text = existsSync(notices) ? readFileSync(notices, "utf8") : null;
  if (text === null)
    findings.push({ check: "notices", detail: "THIRD_PARTY_NOTICES.txt is missing" });
  // Pompom's own licences, for its code and for the pictures it ships (the hamster in its icons).
  for (const own of OWN_LICENCES)
    if (!existsSync(join(dir, own)))
      findings.push({ check: "notices", detail: `${own} is missing` });
  // Data that is no package (dataNotices) is marked the same way when its notice is missing.
  if (text?.includes(`\n${NO_TEXT.trim()}\n`))
    findings.push({
      check: "notices",
      detail: "shipped data has no notice: put it in release/licences/",
    });
  // Every package's folder in the bundle has a notice of its own, whatever the list given here
  // says: the list itself once left out what pnpm calls optional (packagesOf).
  const folders = new Set(
    [...upstreamFiles, ...own].flatMap(
      (f) => /^(?:lib|reader)\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1] ?? [],
    ),
  );
  for (const name of text === null ? [] : [...folders].sort())
    if (!text?.split(`\n${name} `).some((after, i) => i > 0 && /^\d/.test(after)))
      findings.push({ check: "notices", detail: `${name} is in the bundle with no notice` });
  if (
    text !== null &&
    folders.has("@img/sharp-win32-x64") &&
    !text.includes("GNU LESSER GENERAL PUBLIC LICENSE")
  )
    findings.push({ check: "notices", detail: "libvips is in the bundle without its licence" });
  // The keyring's part has many libraries built into it: each one it names is in its own notice, at
  // that version, so a new version of the part cannot ship with the old one's list.
  for (const rel of upstreamFiles) {
    const part = /\/(@napi-rs\/keyring-[^/]+)\/[^/]+\.node$/.exec(rel)?.[1];
    if (text === null || !part) continue;
    const its = noticeOf(text, part, o.packages);
    const { libraries, rust } = builtInto(readFileSync(join(dir, rel)));
    for (const library of libraries)
      if (!its.includes(`\n${library} (`))
        findings.push({ check: "notices", path: rel, detail: `${library} in it has no notice` });
    for (const commit of rust)
      if (!its.includes(`/rust-lang/rust/tree/${commit}/`))
        findings.push({
          check: "notices",
          path: rel,
          detail: `Rust's standard library (${commit}) in it has no notice`,
        });
  }
  for (const p of o.packages) {
    if (text !== null && !text.includes(`\n${p.name} ${p.version}\n`))
      findings.push({ check: "notices", detail: `${p.name} ${p.version} has no notice` });
    if (text !== null && text.includes(`\n${p.name} ${p.version}\n${NO_TEXT}`))
      findings.push({
        check: "notices",
        detail: `${p.name} ${p.version} ships no licence text: put it in release/licences/`,
      });
    if (!licenceAccepted(p.license, p.name))
      findings.push({
        check: "licence",
        detail: `${p.name} ${p.version}: ${p.license} needs a look`,
      });
  }
  return { findings, pictures, files: files.length };
}

/**
 * gitleaks findings looked at and known not to be secrets: its rule and either the SHA-256 of the
 * text it took for one (`sha256`) or of that text's shape (`shape`, below), with why
 * (release/secret-scan-known.json). The text itself is never written down.
 */
export interface KnownLeak {
  rule: string;
  sha256?: string;
  shape?: string;
  why: string;
}

/**
 * A finding's text with every name of one to three letters or digits that stands where code's
 * names stand (before `.`, `(`, `)` or `,`), as a minifier makes them, put as `_`, so the same code
 * keeps one shape from build to build while its short names change. A name at the end of the text
 * or before `=` is kept, so a value in a key's place is matched as written, and a real secret's
 * long random run is kept whole.
 */
export function leakShape(text: string): string {
  return text.replace(/(?<![\w$])[A-Za-z_$][\w$]{0,2}(?=[.(),])/g, "_");
}

const SUM = /^[0-9a-f]{64}$/;

export function readKnownLeaks(file: string): KnownLeak[] {
  if (!existsSync(file)) return [];
  const known = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(known)) throw new Error(`Not a list of known findings: ${file}`);
  for (const k of known as KnownLeak[]) {
    const one = (k?.sha256 === undefined) !== (k?.shape === undefined);
    const sum = k?.sha256 ?? k?.shape;
    const words = (v: unknown) => typeof v === "string" && v.trim() !== "";
    if (!words(k?.rule) || !one || typeof sum !== "string" || !SUM.test(sum) || !words(k?.why))
      throw new Error(`Not a known finding: ${JSON.stringify(k)}`);
  }
  return known as KnownLeak[];
}

/** Whether a gitleaks finding was looked at and listed, by its exact text or by its shape. */
export function isKnownLeak(known: KnownLeak[], rule: string, secret: string): boolean {
  const hash = (t: string) => createHash("sha256").update(t).digest("hex");
  const sum = hash(secret);
  const kept = leakShape(secret);
  // A shape made only of short names says nothing about the text, so it never matches by shape.
  const shape = /[A-Za-z0-9]{4,}/.test(kept) ? hash(kept) : undefined;
  return known.some(
    (k) =>
      k.rule === rule &&
      (k.sha256 !== undefined
        ? k.sha256 === sum
        : k.shape !== undefined && shape !== undefined && k.shape === shape),
  );
}

/** gitleaks over Pompom's own files, copied apart so third-party binaries add no noise. */
function gitleaks(dir: string, own: string[], known: KnownLeak[] = []): Finding[] {
  const work = mkdtempSync(join(tmpdir(), "pompom-leaks-"));
  try {
    for (const rel of own) {
      mkdirSync(dirname(join(work, "files", rel)), { recursive: true });
      cpSync(join(dir, rel), join(work, "files", rel));
    }
    const report = join(work, "report.json");
    try {
      execFileSync(
        "gitleaks",
        [
          "dir",
          join(work, "files"),
          "--no-banner",
          "--report-format",
          "json",
          "--report-path",
          report,
          "--exit-code",
          "0",
        ],
        { stdio: "ignore" },
      );
    } catch {
      return [{ check: "secret", detail: "gitleaks could not run (brew install gitleaks)" }];
    }
    // Unredacted, in a folder only this account can read and removed below, so each finding's
    // text can be matched against the known list by its hash; it is never printed.
    const found = JSON.parse(readFileSync(report, "utf8")) as {
      File: string;
      RuleID: string;
      Secret: string;
    }[];
    const base = realpathSync(join(work, "files"));
    return found
      .filter((f) => !isKnownLeak(known, f.RuleID, f.Secret))
      .map((f) => ({
        check: "secret" as const,
        path: posix(relative(base, realpathSync(f.File))),
        detail: `gitleaks: ${f.RuleID}`,
      }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

type Listed = Record<
  string,
  { name: string; versions: string[]; paths: string[]; homepage?: string }[]
>;

/** pnpm's licence list for the command and the web app, workspace packages they use included. */
const pnpmLicences = (root: string, ...flags: string[]): Listed =>
  JSON.parse(
    execFileSync(
      "pnpm",
      [
        "licenses",
        "list",
        ...flags,
        "--json",
        "--filter",
        "@pompom/cli...",
        "--filter",
        "@pompom/web...",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 },
    ),
  );

/**
 * The packages Pompom's command and web app use, with their licences, as pnpm lists them: all but
 * those only development uses. Not its `--prod` list, which leaves out what comes as an optional
 * dependency: sharp's native part and libvips, Skia, the keyring, turndown and temml were shipped
 * with no notice (found 13 December 2026, in every bundle since alpha.29 at least).
 */
export function packagesOf(root: string): Package[] {
  return shippedOf(pnpmLicences(root), pnpmLicences(root, "--prod"), pnpmLicences(root, "--dev"));
}

/**
 * Everything listed but what only development uses, in order. A package both use is in pnpm's
 * `--prod` and `--dev` lists; one that comes as an optional dependency is in neither.
 */
export function shippedOf(all: Listed, prod: Listed, dev: Listed): Package[] {
  const flat = (listed: Listed): Package[] =>
    Object.entries(listed).flatMap(([license, pkgs]) =>
      pkgs.flatMap((p) =>
        p.versions.map((version, i) => ({
          name: p.name,
          version,
          license,
          path: (p.paths[i] ?? p.paths[0]) as string,
          ...(p.homepage ? { homepage: p.homepage } : {}),
        })),
      ),
    );
  const key = (p: Package) => `${p.name}@${p.version}`;
  const used = new Set(flat(prod).map(key));
  const only = new Set(
    flat(dev)
      .map(key)
      .filter((k) => !used.has(k)),
  );
  return flat(all)
    .filter(
      (p) =>
        !only.has(key(p)) &&
        !p.name.startsWith("@pompom/") &&
        // The build tool's own program for this computer: never shipped.
        !p.name.startsWith("@esbuild/"),
    )
    .map(withFileLicence)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
}

/** A package's native part for one system: which are installed depends on this computer. */
export const isNativePart = (name: string) =>
  /^@(img\/sharp|napi-rs\/(canvas|keyring))-/.test(name);

/**
 * The packages a bundle for `target` carries, from this computer's list: each native part pnpm
 * installed here is the target's own in the bundle (build.ts), so it is named, licensed and noticed
 * as that one. `find` gives a package's folder, its bytes checked.
 */
export function packagesFor(
  listed: Package[],
  host: Target,
  target: Target,
  find: (name: string, version: string) => string = verifiedPackage,
): Package[] {
  const own = (p: Package, name: string): Package => {
    const path = find(name, p.version);
    // Its own licence: Windows' sharp holds libvips too, so it is not only the Apache licence the
    // Mac's and Linux's parts have.
    const { license } = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as {
      license?: unknown;
    };
    if (typeof license !== "string" || !license)
      throw new Error(`${name}@${p.version} names no licence.`);
    return { ...p, name, path, license };
  };
  return listed.flatMap((p) => {
    // The canvas module's native part (Skia).
    if (/^@napi-rs\/canvas-/.test(p.name))
      return p.name === canvasPart(host) ? [own(p, canvasPart(target))] : [];
    // The keyring module's, whose parts are named by its loader's version: added below.
    if (/^@napi-rs\/keyring-/.test(p.name)) return [];
    // A Mac's bundle has its part nowhere: the Mac keeps its secrets in the Keychain.
    if (p.name === "@napi-rs/keyring")
      return target.startsWith("darwin-") ? [p] : [p, own(p, keyringPart(target))];
    const m = /^@img\/sharp-(libvips-)?(darwin|linux|linuxmusl|win32)-(arm64|x64)$/.exec(p.name);
    if (!m) return [p];
    if (`${m[2]}-${m[3]}` !== host) return [];
    // Windows' part holds libvips itself (windowsLibvips).
    if (m[1] && isWindows(target)) return [];
    return [own(p, `@img/sharp-${m[1] ?? ""}${target}`)];
  });
}

/**
 * libvips in a Windows bundle: inside sharp's own part, not a package of its own, so its licences
 * (the LGPL and the GPL it builds on, in full) are given as a notice of their own.
 */
export const windowsLibvips = (root: string) => ({
  title: "libvips (libvips-42.dll and libvips-cpp, in @img/sharp-win32-x64)",
  text: readFileSync(join(root, "release/licences/libvips.txt"), "utf8").trim(),
});

/**
 * Data Pompom ships that is no package, each with its notice from `release/licences/`: the English
 * word frequencies word completion uses (wordfreq's, CC BY-SA 4.0), the emoji table's names. Missing, the notice says so, and
 * the release export and the friends' check both refuse it.
 */
export function dataNotices(root: string): { title: string; text: string }[] {
  const text = (file: string) => {
    try {
      return readFileSync(join(root, "release/licences", file), "utf8").trim();
    } catch {
      return NO_TEXT.trim();
    }
  };
  return [
    { title: "wordfreq 3.1.1 (English word frequencies)", text: text("wordfreq.txt") },
    { title: "PP-OCRv5 mobile models and dictionary (PaddleOCR)", text: text("paddleocr.txt") },
    { title: "RapidOCR (the reading pipeline's steps)", text: text("rapidocr.txt") },
    { title: "zxing-cpp (the QR reader, inside zxing-wasm)", text: text("zxing-cpp.txt") },
    {
      title: "Emoji names (emojibase-data 18.0.0, from Unicode CLDR)",
      text: text("emoji-table.txt"),
    },
  ];
}

/** Folders of a package whose own licence files are shipped with them (build.ts copies them). */
const NESTED_LICENCES: Record<string, string[]> = {
  "pdfjs-dist": ["cmaps", "standard_fonts", "iccs", "wasm"],
};

/** Pompom's own licences in a bundle: the code's (MIT) and the pictures' (CC BY 4.0). */
export const OWN_LICENCES = ["share/LICENSE", "share/design/LICENSE"];

/** Written where a package ships no licence text and none was given by hand: the check refuses it. */
const NO_TEXT = "(no licence text found) ";

/** One package's own notice in the whole text: from its title to the next package's. */
function noticeOf(text: string, name: string, packages: Package[]): string {
  const at = (p: Package) => text.indexOf(`\n${p.name} ${p.version}\n`);
  const own = packages.find((p) => p.name === name);
  const start = own ? at(own) : -1;
  if (start < 0) return "";
  const after = packages.map(at).filter((i) => i > start);
  return text.slice(start, after.length ? Math.min(...after) : undefined);
}

/**
 * The notices: each package's name and version on a line of their own, then its licence text and
 * any NOTICE file it ships, in full. A package that ships none takes the text from
 * `release/licences/<name>.txt`; without that, it is marked, and the check refuses it.
 */
export function noticesText(
  packages: Package[],
  extra: { title: string; text: string }[],
  given = (_name: string): string | undefined => undefined,
): string {
  const parts = [
    "Pompom includes the software below, each under its own licence, given here in full.\n",
  ];
  for (const e of extra) parts.push(`\n${e.title}\n${"-".repeat(e.title.length)}\n${e.text}\n`);
  for (const p of packages) {
    const texts: string[] = [];
    let unread = false;
    let names: string[] = [];
    try {
      names = readdirSync(p.path).sort();
    } catch {
      // Not installed here.
    }
    for (const f of names)
      if (/^(licen[cs]e|copying|notice)([.-]|$)/i.test(f))
        try {
          const t = readFileSync(join(p.path, f), "utf8").trim();
          if (t) texts.push(t);
        } catch {
          unread = true;
        }
    // Licences of what a package ships in its own folders (pdf.js's fonts, maps and decoders).
    for (const d of NESTED_LICENCES[p.name] ?? []) {
      let inner: string[] = [];
      try {
        inner = readdirSync(join(p.path, d)).sort();
      } catch {
        unread = true;
      }
      for (const f of inner)
        if (/^(licen[cs]e|copying|notice)([._-]|$)/i.test(f))
          try {
            const t = readFileSync(join(p.path, d, f), "utf8").trim();
            if (t) texts.push(`[${d}/${f}]\n${t}`);
          } catch {
            unread = true;
          }
    }
    const byHand = given(p.name)?.trim();
    if (!texts.length && byHand) texts.push(byHand);
    if (unread) texts.length = 0;
    parts.push(
      `\n${p.name} ${p.version}\n${texts.length ? "" : NO_TEXT}${p.license}${p.homepage ? `, source at ${p.homepage}` : ""}\n\n${texts.join("\n\n")}\n`,
    );
  }
  return parts.join("");
}
