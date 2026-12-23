// The picture reader of Linux and Windows in a bundle (docs/picture-reader-plan.md, step 6):
// `<bundle>/reader/`, beside `lib/`, with the walled program, its models, its helpers and the QR
// reader's WebAssembly. A bundle without that folder holds no reader, and pictures are not read
// there, as before.
//
// The models come from POMPOM_READER_MODELS (a folder) or withpompom.com/models/, always checked
// against the sums in code. The helpers are compiled here when this computer can (gcc on Linux for
// its own processor; MinGW for Windows), or come ready from POMPOM_READER_HELPERS (a folder).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build, type Plugin } from "esbuild";
import { MODEL_FILES, MODEL_SUMS } from "../../packages/core/src/capture/read/paddle/models.ts";

const MODELS_AT = "https://withpompom.com/models";
const sumOf = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** The models, each checked; null when none can be had and none were asked for by name. */
async function modelFiles(): Promise<Map<string, Buffer> | null> {
  const asked = process.env.POMPOM_READER_MODELS;
  const out = new Map<string, Buffer>();
  for (const name of Object.values(MODEL_FILES)) {
    let bytes: Buffer;
    if (asked) bytes = readFileSync(join(asked, name));
    else {
      const got = await fetch(`${MODELS_AT}/${name}`).catch(() => null);
      if (!got?.ok) return null;
      bytes = Buffer.from(await got.arrayBuffer());
    }
    if (sumOf(bytes) !== MODEL_SUMS[name])
      throw new Error(`The model ${name} is not the one converted.`);
    out.set(name, bytes);
  }
  return out;
}

/**
 * The sum of the wall's sources for a system: what a helper built from them says inside itself.
 * Line endings do not count, so a Windows checkout's sources give the same sum (Codex). The same
 * as `cat filter.h shim.c wall.c | tr -d '\r' | sha256sum` (Linux, `wall.c` alone for Windows), for
 * a helper built by hand. It binds a helper to these sources; it does not prove who built it.
 */
export function wallSourceSum(root: string, windows: boolean): string {
  const src = join(root, "packages/core/native/reader-wall");
  const files = windows ? ["windows/wall.c"] : ["linux/filter.h", "linux/shim.c", "linux/wall.c"];
  const text = files.map((f) => readFileSync(join(src, f), "latin1").replace(/\r/g, "")).join("");
  return sumOf(Buffer.from(text, "latin1"));
}

/** A helper must say it was built from these sources: it is the wall (Codex). */
export function assertFromSource(name: string, b: Buffer, sum: string): void {
  if (!b.includes(`pompom-wall-source:${sum}`))
    throw new Error(`The helper ${name} was not built from this version's sources.`);
}

/** A helper given from outside must at least be a program for this target: it is the wall. */
export function assertForTarget(name: string, b: Buffer, target: string): void {
  const windows = target.startsWith("win32-");
  const arm = target.endsWith("-arm64");
  let right: boolean;
  if (windows) {
    const pe = b.length > 64 ? b.readUInt32LE(60) : 0;
    right =
      b.toString("latin1", 0, 2) === "MZ" &&
      b.length > pe + 6 &&
      b.toString("latin1", pe, pe + 4) === "PE\0\0" &&
      b.readUInt16LE(pe + 4) === 0x8664;
  } else {
    right =
      b.length > 20 &&
      b.toString("latin1", 0, 4) === "\x7fELF" &&
      b.readUInt16LE(18) === (arm ? 183 : 62);
  }
  if (!right) throw new Error(`The helper ${name} is not a program for ${target}.`);
}

/** The helper's files by name, built or given; a string says why there are none. */
function helperFiles(root: string, target: string, host: string): Map<string, Buffer> | string {
  const windows = target.startsWith("win32-");
  const names = windows ? ["pompom-wall.exe"] : ["pompom-wall", "pompom-wall-shim.so"];
  const sum = wallSourceSum(root, windows);
  const given = process.env.POMPOM_READER_HELPERS;
  if (given) {
    const files = new Map(names.map((n) => [n, readFileSync(join(given, n))]));
    for (const [n, b] of files) {
      assertForTarget(n, b, target);
      assertFromSource(n, b, sum);
    }
    return files;
  }
  const src = join(root, "packages/core/native/reader-wall");
  const tmp = mkdtempSync(join(tmpdir(), "pompom-wall-"));
  try {
    const flags = ["-O2", "-Wall", "-Wextra", "-Werror", `-DPOMPOM_WALL_SOURCE="${sum}"`];
    if (windows) {
      const gcc = host.startsWith("win32-") ? "gcc" : "x86_64-w64-mingw32-gcc";
      execFileSync(
        gcc,
        [
          ...flags,
          "-municode",
          "-o",
          join(tmp, names[0] as string),
          join(src, "windows/wall.c"),
          "-luserenv",
          "-ladvapi32",
          "-luser32",
          "-lole32",
        ],
        { stdio: "inherit" },
      );
    } else {
      if (target !== host) return `a Linux helper is built on the same system (this is ${host})`;
      execFileSync("gcc", [...flags, "-o", join(tmp, "pompom-wall"), join(src, "linux/wall.c")], {
        stdio: "inherit",
      });
      execFileSync(
        "gcc",
        [
          ...flags,
          "-shared",
          "-fPIC",
          "-o",
          join(tmp, "pompom-wall-shim.so"),
          join(src, "linux/shim.c"),
        ],
        { stdio: "inherit" },
      );
    }
    return new Map(names.map((n) => [n, readFileSync(join(tmp, n))]));
  } catch {
    return "the helper could not be compiled here";
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The two native packages the program loads from `lib/node_modules`, beside `reader/`. */
const fromLib = (pkgDir: (p: string) => string): Plugin => ({
  name: "reader-native-packages",
  setup(b) {
    b.onResolve({ filter: /^(onnxruntime-node|@napi-rs\/canvas)$/ }, (a) => {
      const main = JSON.parse(readFileSync(join(pkgDir(a.path), "package.json"), "utf8"))
        .main as string;
      return { path: `../lib/node_modules/${a.path}/${main.replace(/^\.\//, "")}`, external: true };
    });
  },
});

/**
 * Adds `reader/` to the bundle in `out`. A Linux or Windows package without it is a named choice,
 * `POMPOM_READER=off`, never a quiet one: where the reader cannot be had, the build fails and says
 * why (12 December 2026: every Linux package so far had come without it, and no build had said so).
 */
export async function addPictureReader(o: {
  root: string;
  out: string;
  target: string;
  host: string;
  pkgDir: (p: string) => string;
}): Promise<boolean> {
  if (o.target.startsWith("darwin-")) return false;
  // A build that leaves the reader out on purpose (every release build of 0.1.0), whatever the build
  // machine happens to have.
  if (process.env.POMPOM_READER === "off") {
    console.warn("This package holds no picture reader: switched off for this build.");
    return false;
  }
  const none = (why: string) =>
    new Error(
      `This package would hold no picture reader: ${why}. To build it without one, say so: POMPOM_READER=off.`,
    );
  const models = await modelFiles();
  if (!models) {
    throw none(`no models at ${MODELS_AT} (set POMPOM_READER_MODELS)`);
  }
  const helpers = helperFiles(o.root, o.target, o.host);
  if (typeof helpers === "string") throw none(helpers);
  const reader = join(o.out, "reader");
  mkdirSync(join(reader, "models"), { recursive: true });
  for (const [name, bytes] of models) writeFileSync(join(reader, "models", name), bytes);
  for (const [name, bytes] of helpers) {
    const file = join(reader, name);
    writeFileSync(file, bytes);
    chmodSync(file, 0o755);
  }
  await build({
    entryPoints: [join(o.root, "packages/core/src/capture/read/paddle/main.ts")],
    outfile: join(reader, "main.js"),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    conditions: ["source"],
    minify: true,
    keepNames: true,
    legalComments: "linked",
    plugins: [fromLib(o.pkgDir)],
    banner: {
      js: 'import { createRequire as __pompomRequire } from "node:module"; const require = __pompomRequire(import.meta.url);',
    },
    logLevel: "warning",
  });
  // As lib/ has: Node looks for the nearest package.json, and the wall lets it look no higher.
  writeFileSync(
    join(reader, "package.json"),
    `${JSON.stringify({ name: "pompom-reader", private: true, type: "module" })}\n`,
  );
  // Its entry sits under a folder with a package.json of its own, which says only the module type.
  let zxing = o.pkgDir("zxing-wasm");
  const named = (d: string) =>
    existsSync(join(d, "package.json")) &&
    JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name === "zxing-wasm";
  while (!named(zxing)) zxing = dirname(zxing);
  const zxingOut = join(reader, "node_modules/zxing-wasm");
  mkdirSync(join(zxingOut, "dist/reader"), { recursive: true });
  for (const f of ["package.json", "LICENSE"]) copyFileSync(join(zxing, f), join(zxingOut, f));
  const wasm = join(zxing, "dist/reader/zxing_reader.wasm");
  if (!existsSync(wasm)) throw new Error("zxing-wasm has moved its WebAssembly.");
  mkdirSync(dirname(join(zxingOut, "dist/reader/zxing_reader.wasm")), { recursive: true });
  copyFileSync(wasm, join(zxingOut, "dist/reader/zxing_reader.wasm"));
  return true;
}
