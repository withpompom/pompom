// The portable bundle (release plan, section 3): Pompom's code bundled into a few files, with its
// own pinned Node, the built web app, and the native part prebuilt for this system and processor.
// Nothing is compiled on the user's machine, and a Node they have for other reasons never matters.
//
//   pnpm bundle [--version 0.1.0] [--no-web] [--target linux-x64|linux-arm64|darwin-arm64|darwin-x64|win32-x64]
//
// Writes build/bundle/pompom-<version>-<system>-<processor>/ and a .tar.gz of it (a .zip for
// Windows, docs/windows-build.md) with its SHA-256.
// By default for this computer; with --target, for another system, its Node and native parts
// fetched and checked by sources.ts. Linux bundles are for glibc only (docs/linux-build.md).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { copyDataPackages, DATA_PACKAGES } from "./data-packages.ts";
import { posixLauncher } from "./launcher.ts";
import { addPictureReader } from "./reader.ts";
import { copyShared, looksLikeNotes } from "./shared.ts";
import {
  canvasPart,
  fetchedPackage,
  hostTarget,
  isTarget,
  isWindows,
  keyringPart,
  neutralTar,
  neutralZip,
  nodeFor,
} from "./sources.ts";

const ROOT = join(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    version: { type: "string" },
    web: { type: "boolean", default: true },
    target: { type: "string" },
  },
  allowNegative: true,
});
const version =
  values.version ??
  (JSON.parse(readFileSync(join(ROOT, "packages/core/package.json"), "utf8")).version as string);
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`Not a version: ${version}`);
const target = values.target ?? hostTarget();
if (!isTarget(target)) throw new Error(`Not a target: ${target}`);
const linux = target.startsWith("linux-");
const windows = isWindows(target);
/** Linux and Windows keep secrets through the keyring module, in a thread of its own. */
const keyring = linux || windows;
const name = `pompom-${version}-${target}`;
const out = join(ROOT, "build/bundle", name);

// The Node this repository pins (devEngines), which pnpm runs this script with.
if (!process.version.startsWith("v24."))
  throw new Error(`Run through pnpm: Node ${process.version}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "bin"), { recursive: true });
mkdirSync(join(out, "libexec"));
mkdirSync(join(out, "lib/node_modules"), { recursive: true });

// 1. The web app.
if (values.web)
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "inherit" });
if (!existsSync(join(ROOT, "apps/web/dist/index.html")))
  throw new Error("Build the web app first.");

// 2. Pompom's code: the CLI (with the server) and the index's worker thread, beside each other as the
// server expects. Two packages stay files of their own, since they load their own binary parts.
// On Linux the keyring's calls run in a thread of their own, from lib/keyring-worker.js
// (secrets/secret-service.ts), and the keyring module is a package of its own too.
// ONNX Runtime's native build too: it loads its own binary part, found by its package's layout.
// The spell check's dictionaries read their word lists from beside their own code (data-packages.ts).
const EXTERNAL = [
  "better-sqlite3",
  "jieba-wasm",
  "@napi-rs/keyring",
  "onnxruntime-node",
  // pdf.js and the canvas, loaded by the PDF processes from their own folders (pdf-reader.ts).
  "pdfjs-dist",
  "@napi-rs/canvas",
  ...DATA_PACKAGES,
];
await build({
  entryPoints: {
    main: join(ROOT, "apps/cli/src/main.ts"),
    "index-worker": join(ROOT, "packages/server/src/index-worker.ts"),
    // The clipper reads each page in a process of its own, which can reach nothing (capture/extract.ts).
    "extract-worker": join(ROOT, "packages/core/src/capture/extract-worker.ts"),
    // The capture checker reads each capture in a worker of its own (capture/check.ts).
    "check-worker": join(ROOT, "packages/core/src/capture/check-worker.ts"),
    // A link's page title and icons, read in a worker of its own (capture/title-read.ts).
    "title-worker": join(ROOT, "packages/core/src/capture/title-worker.ts"),
    // A PDF's text reader and first-page drawer, processes of their own started by the checker
    // under the guard (capture/pdf/pdf-reader.ts), which finds them beside it by these names.
    "pdf-text": join(ROOT, "packages/core/src/capture/pdf/pdf-text.ts"),
    "pdf-picture": join(ROOT, "packages/core/src/capture/pdf/pdf-picture.ts"),
    guard: join(ROOT, "packages/core/src/capture/pdf/guard.ts"),
    // Related notes' reader and finder (docs/related-notes-plan.md, section 5).
    "related-worker": join(ROOT, "packages/server/src/related-worker.ts"),
    "related-finder": join(ROOT, "packages/server/src/related-finder.ts"),
    // Search by meaning's model reader and finder (docs/search-by-meaning-plan.md, section 9).
    "meaning-worker": join(ROOT, "packages/server/src/meaning-worker.ts"),
    "meaning-finder": join(ROOT, "packages/server/src/meaning-finder.ts"),
    // Ask's searches, run off the main thread (search/search-thread.ts).
    "search-worker": join(ROOT, "packages/core/src/search/search-worker.ts"),
    // The Graph's printout, placed and written off the main thread (graph/print/thread.ts).
    "print-worker": join(ROOT, "packages/core/src/graph/print/print-worker.ts"),
    // Completion's phrases, counted one note at a time (docs/completion-plan.md, section 3).
    "phrase-worker": join(ROOT, "packages/server/src/phrase-worker.ts"),
    // The built-in engine's check, a process of its own started by `version --check`
    // (update/version-check.ts builtInEngineWorks), which finds it beside it by this name.
    "builtin-probe": join(ROOT, "packages/core/src/update/builtin-probe.ts"),
    ...(keyring
      ? { "keyring-worker": join(ROOT, "packages/core/src/secrets/keyring-worker.ts") }
      : {}),
  },
  outdir: join(out, "lib"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  conditions: ["source"],
  external: EXTERNAL,
  minify: true,
  // Errors are told apart by their class names (privacy/diagnostic.ts).
  keepNames: true,
  legalComments: "linked",
  define: { __POMPOM_BUNDLE__: JSON.stringify({ version }) },
  // Packages written as CommonJS still call require; give them one.
  banner: {
    js: 'import { createRequire as __pompomRequire } from "node:module"; const require = __pompomRequire(import.meta.url);',
  },
  logLevel: "warning",
});

// lib/ is a package of its own: Node looks for the package.json nearest each script it loads, and the
// PDF processes, in the macOS sandbox, may not look above lib/ (pdf-reader.ts reads only lib/).
writeFileSync(
  join(out, "lib/package.json"),
  `${JSON.stringify({ name: "pompom-bundle", private: true, type: "module" })}\n`,
);

// 3. The two packages, with only what this system needs.
const need = createRequire(join(ROOT, "packages/core/package.json"));
const pkgDir = (p: string) => {
  let d = dirname(realpathSync(need.resolve(p)));
  while (!existsSync(join(d, "package.json"))) d = dirname(d);
  return d;
};
const sqlite = pkgDir("better-sqlite3");
const sqliteOut = join(out, "lib/node_modules/better-sqlite3");
mkdirSync(join(sqliteOut, "prebuilds"), { recursive: true });
for (const f of ["package.json", "LICENSE"]) copyFileSync(join(sqlite, f), join(sqliteOut, f));
cpSync(join(sqlite, "lib"), join(sqliteOut, "lib"), { recursive: true });
const native = join(sqlite, "prebuilds", `${target}.node`);
if (!existsSync(native)) throw new Error(`better-sqlite3 has no prebuilt part for ${target}.`);
copyFileSync(native, join(sqliteOut, "prebuilds", `${target}.node`));
copyDataPackages(ROOT, join(out, "lib"));
const jieba = pkgDir("jieba-wasm");
const jiebaOut = join(out, "lib/node_modules/jieba-wasm");
mkdirSync(join(jiebaOut, "pkg"), { recursive: true });
for (const f of ["package.json", "LICENSE"]) copyFileSync(join(jieba, f), join(jiebaOut, f));
cpSync(join(jieba, "pkg/nodejs"), join(jiebaOut, "pkg/nodejs"), { recursive: true });
// Related notes' model runner (docs/related-notes-plan.md, decision 3): ONNX Runtime's native build
// with only this system's files (none exist for Intel Macs, which use the WebAssembly build), and
// the WebAssembly build's own file beside the code that loads it.
{
  const aiNeed = createRequire(join(ROOT, "packages/ai/package.json"));
  const aiPkg = (p: string) => {
    let d = dirname(realpathSync(aiNeed.resolve(p)));
    while (!existsSync(join(d, "package.json"))) d = dirname(d);
    return d;
  };
  const ortNode = aiPkg("onnxruntime-node");
  const ortOut = join(out, "lib/node_modules/onnxruntime-node");
  mkdirSync(ortOut, { recursive: true });
  for (const f of ["package.json", "LICENSE"])
    if (existsSync(join(ortNode, f))) copyFileSync(join(ortNode, f), join(ortOut, f));
  // Upstream source maps are not shipped (the friends' check refuses them).
  const noMaps = (f: string) => !f.endsWith(".map");
  cpSync(join(ortNode, "dist"), join(ortOut, "dist"), { recursive: true, filter: noMaps });
  const [system, processor] = target.split("-") as [string, string];
  // On Windows related notes never load these (embed.ts, runnerFor: the native build registers an
  // ETW telemetry provider there, rule 7); they stay for the picture reader, which loads them only
  // inside its wall (docs/picture-reader-plan.md), where the provider cannot register.
  const binDir = join("bin/napi-v6", system, processor);
  // The library under its versioned name is a second copy of the one the binding loads.
  if (existsSync(join(ortNode, binDir)))
    cpSync(join(ortNode, binDir), join(ortOut, binDir), {
      recursive: true,
      // Also not the DirectX shader compiler (Windows): only DirectML, which Pompom does not use,
      // loads it, and it would need a licence notice of its own.
      filter: (f) => !/(libonnxruntime\.\d+\.\d+\.\d+\.dylib|[\\/](dxcompiler|dxil)\.dll)$/.test(f),
    });
  const common = dirname(
    realpathSync(createRequire(join(ortNode, "package.json")).resolve("onnxruntime-common")),
  );
  let commonDir = common;
  while (!existsSync(join(commonDir, "package.json"))) commonDir = dirname(commonDir);
  cpSync(commonDir, join(out, "lib/node_modules/onnxruntime-common"), {
    recursive: true,
    filter: noMaps,
  });
  const ortWeb = join(aiPkg("onnxruntime-web"), "dist");
  for (const f of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"])
    copyFileSync(join(ortWeb, f), join(out, "lib", f));
}
if (keyring) {
  // The keyring module's loader, and its native part for this system and processor (glibc on
  // Linux, Microsoft's runtime on Windows), which it finds as a package beside it.
  const keyring = pkgDir("@napi-rs/keyring");
  const keyringOut = join(out, "lib/node_modules/@napi-rs/keyring");
  mkdirSync(keyringOut, { recursive: true });
  for (const f of ["package.json", "LICENSE", "index.js"])
    copyFileSync(join(keyring, f), join(keyringOut, f));
  const part = keyringPart(target);
  const version = JSON.parse(readFileSync(join(keyring, "package.json"), "utf8")).version;
  const partDir = await fetchedPackage(part, version);
  const partOut = join(out, "lib/node_modules", part);
  mkdirSync(partOut, { recursive: true });
  const binary = `keyring.${target}-${windows ? "msvc" : "gnu"}.node`;
  for (const f of ["package.json", binary]) copyFileSync(join(partDir, f), join(partOut, f));
}

// pdf.js for reading PDFs (capture step 4): its legacy build for Node, and the data it reads (the
// character maps, the standard fonts, the colour profile, the image decoders), each folder with its
// own licence files. Not its modern build, its viewer or its types.
{
  const pdfjs = pkgDir("pdfjs-dist");
  const pdfjsOut = join(out, "lib/node_modules/pdfjs-dist");
  mkdirSync(join(pdfjsOut, "legacy/build"), { recursive: true });
  for (const f of ["package.json", "LICENSE"]) copyFileSync(join(pdfjs, f), join(pdfjsOut, f));
  for (const f of ["pdf.mjs", "pdf.worker.mjs"])
    copyFileSync(join(pdfjs, "legacy/build", f), join(pdfjsOut, "legacy/build", f));
  for (const d of ["cmaps", "standard_fonts", "iccs", "wasm"])
    cpSync(join(pdfjs, d), join(pdfjsOut, d), { recursive: true });
  // The first page's drawer: the canvas module, and its native part (Skia) for this system.
  const canvas = pkgDir("@napi-rs/canvas");
  const canvasOut = join(out, "lib/node_modules/@napi-rs/canvas");
  mkdirSync(canvasOut, { recursive: true });
  for (const f of readdirSync(canvas))
    if (/^(package\.json|LICENSE|[\w-]+\.js)$/.test(f))
      copyFileSync(join(canvas, f), join(canvasOut, f));
  const optional = JSON.parse(readFileSync(join(canvas, "package.json"), "utf8"))
    .optionalDependencies as Record<string, string>;
  const part = canvasPart(target);
  const partVersion = optional[part];
  if (!partVersion) throw new Error(`@napi-rs/canvas has no ${part}.`);
  const partDir = await fetchedPackage(part, partVersion);
  const partOut = join(out, "lib/node_modules", part);
  mkdirSync(partOut, { recursive: true });
  // Windows' part brings ICU's data beside Skia (icudtl.dat): without it Skia stops the process on
  // the first paragraph it lays out, and a PDF in a font not in it has no picture.
  for (const f of readdirSync(partDir))
    if (/^(package\.json|sbom\.cdx\.json|skia\.[\w-]+\.node|icudtl\.dat)$/.test(f))
      copyFileSync(join(partDir, f), join(partOut, f));
}

// The picture library's native part for this system (sharp; its JavaScript is in main.js), and on
// macOS and Linux the image library it loads beside it (libvips, LGPL-3.0, a library of its own that
// can be replaced), which sharp finds as packages next to it (docs/code-and-pictures-plan.md, item 9).
{
  const sharpVersion = JSON.parse(readFileSync(join(pkgDir("sharp"), "package.json"), "utf8"))
    .version as string;
  const optional = JSON.parse(readFileSync(join(pkgDir("sharp"), "package.json"), "utf8"))
    .optionalDependencies as Record<string, string>;
  const parts = [`@img/sharp-${target}`, ...(windows ? [] : [`@img/sharp-libvips-${target}`])];
  for (const part of parts) {
    const partVersion = optional[part];
    if (!partVersion) throw new Error(`sharp ${sharpVersion} has no ${part}.`);
    const partDir = await fetchedPackage(part, partVersion);
    const partOut = join(out, "lib/node_modules", part);
    // What it loads, its licence and its description: not the headers it ships for building.
    cpSync(partDir, partOut, {
      recursive: true,
      filter: (from) => {
        // With forward slashes, as on a Mac, whatever the system builds it.
        const rel = from.slice(partDir.length + 1).replace(/\\/g, "/");
        return (
          rel === "" ||
          rel === "lib" ||
          // index.cjs: since sharp 0.35 the part's `sharp.node` is this file, which loads lib's.
          /^(package\.json|index\.cjs|LICENSE|README\.md|versions\.json)$/.test(rel) ||
          /^lib\/[\w.+-]+\.(node|dll|dylib|so(\.[\d.]+)?|js)$/.test(rel)
        );
      },
    });
    // Every file the part's package says it serves is here: a new layout fails the build, never
    // the previews in a release (sharp 0.35 moved `sharp.node` to index.cjs).
    const files = (e: unknown): string[] =>
      typeof e === "string"
        ? [e]
        : e && typeof e === "object"
          ? Object.values(e).flatMap(files)
          : [];
    const served = JSON.parse(readFileSync(join(partOut, "package.json"), "utf8")).exports;
    for (const file of files(served))
      if (!existsSync(join(partOut, file))) throw new Error(`${part} serves ${file}, not copied.`);
    // And the native part itself, which `index.cjs` loads by a versioned name.
    if (
      !part.includes("libvips") &&
      !readdirSync(join(partOut, "lib")).some((f) => f.endsWith(".node"))
    )
      throw new Error(`${part} has no native part in lib.`);
  }
}

await addPictureReader({ root: ROOT, out, target, host: hostTarget(), pkgDir });

// 4. Node itself, and the files Pompom ships (shipped.ts names them by their places here).
/** Microsoft's redistributable C++ runtime files (vendor/windows-crt), shipped app-local. */
export const WINDOWS_RUNTIME = [
  "vcruntime140.dll",
  "vcruntime140_1.dll",
  "msvcp140.dll",
  "msvcp140_1.dll",
  "msvcp140_atomic_wait.dll",
];
const nodeName = windows ? "libexec/node.exe" : "libexec/node";
copyFileSync((await nodeFor(target)).node, join(out, nodeName));
chmodSync(join(out, nodeName), 0o755);
// Windows: Microsoft's C++ runtime beside every native part (the keyring, SQLite, the picture and
// ONNX libraries). A clean Windows has none of it (found on a fresh Server 2025: the keyring would
// not load), installing it needs an administrator, and Node loads a .node file looking in that
// file's own folder first and not in node.exe's.
if (windows) {
  const natives = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? natives(join(dir, e.name)) : e.name.endsWith(".node") ? [dir] : [],
    );
  for (const dir of new Set(natives(join(out, "lib"))))
    for (const dll of WINDOWS_RUNTIME)
      copyFileSync(join(ROOT, "vendor/windows-crt", dll), join(dir, dll));
}
// The picture library loads, as main.js loads it, when this computer can run the bundle's Node.
if (target === hostTarget()) {
  const loads = spawnSync(
    join(out, nodeName),
    [
      "-e",
      `require("node:module").createRequire(process.argv[1])("@img/sharp-${target}/sharp.node")`,
      join(out, "lib/main.js"),
    ],
    { encoding: "utf8" },
  );
  if (loads.status !== 0) throw new Error(`The bundle cannot load sharp: ${loads.stderr}`);
}
// Pompom's own licences go with what they cover: the code's (MIT) and the pictures' (CC BY 4.0, which
// asks for its notice wherever the hamster is passed on, as in the app's icons; D6, applied 3 December
// 2026). The friends' check refuses a bundle without them.
const shared = ["apps/web/dist", "design/mascot/pompom.png", "LICENSE", "design/LICENSE"];
// The example notes a new vault gets, with their list of paths and hashes (examples/bundle.ts); the
// notes under their shipped names (shared.ts).
shared.push("packages/core/examples");
// The desktop entry's icons, written into the user's own icon folder (step 4, part 3).
if (linux) shared.push("design/mascot/linux");
// The Markdown file type's and the Start menu shortcut's icon (step 4, part 4).
if (windows) shared.push("design/mascot/windows");
// The Pompom app's sources (Open, its peer check, the Notifier) are the Mac's alone.
if (!linux && !windows)
  shared.push(
    "apps/notifier/main.swift",
    "apps/open/main.swift",
    "apps/open/peer.swift",
    "apps/open/rules.swift",
    "apps/read/main.swift",
    "apps/capture/main.swift",
  );
copyShared(ROOT, out, shared);

// 5. The command: its own Node and code, wherever the folder is or however it is linked to. The path
// it was started by is kept, since a link the package manager keeps (Homebrew's bin) is the stable
// path a login service should name, not this version's folder.
/** Variables cleared before Pompom's own Node runs, as it was built and tested. */
const CLEARED =
  "NODE_OPTIONS NODE_PATH NODE_PRESERVE_SYMLINKS NODE_COMPILE_CACHE NODE_V8_COVERAGE NODE_REPL_EXTERNAL_MODULE UV_THREADPOOL_SIZE NAPI_RS_NATIVE_LIBRARY_PATH NAPI_RS_ENFORCE_VERSION_CHECK";
if (windows)
  // Windows: a batch file beside the version's own Node. The install's stable launcher, outside
  // the versions, does the same through its `current` folder (release/install.ps1).
  writeFileSync(
    join(out, "bin/pompom.cmd"),
    `@echo off\r
rem Pompom ${version}: its own Node and its bundled code. Generated by scripts/bundle/build.ts.\r
setlocal\r
for %%v in (${CLEARED}) do set "%%v="\r
set "POMPOM_STARTED_AS=%~f0"\r
"%~dp0..\\libexec\\node.exe" "%~dp0..\\lib\\main.js" %*\r
exit /b %ERRORLEVEL%\r
`,
  );
else writeFileSync(join(out, "bin/pompom"), posixLauncher(version, CLEARED));
if (!windows) chmodSync(join(out, "bin/pompom"), 0o755);
writeFileSync(join(out, "VERSION"), `${version}\n`);

// Nothing in it may look like a note of the person's to the install scripts or the updater: such a
// version could never be tidied, replaced or uninstalled.
const notes = looksLikeNotes(out);
if (notes.length > 0)
  throw new Error(`The package holds what looks like notes: ${notes.join(", ")}`);

// 6. The archive and its checksum: owned by no one in particular, with nothing of this computer's
// (its user's name, extended attributes, access lists, Mac metadata) beside the files.
const archive = `${out}${windows ? ".zip" : ".tar.gz"}`;
rmSync(archive, { force: true });
if (windows) neutralZip(archive, dirname(out), name);
else execFileSync("tar", [...neutralTar(), "-czf", archive, "-C", dirname(out), name]);
const sum = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(`${archive}.sha256`, `${sum}  ${basename(archive)}\n`);
console.log(`${archive}\n${sum}`);
