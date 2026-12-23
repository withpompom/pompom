// What `pompom version --check` looks at: whether this version can really run on this computer
// (docs/update-resilience-plan.md, 1.3). A newer updater asks it of a version it has just unpacked.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CommandError } from "../commands/registry.ts";
import { platform } from "../platform/platform.ts";
import { isBundle } from "../platform/shipped.ts";
import { runnerFor, TINY_MODEL } from "./builtin-engine.ts";

export interface OptionalPart {
  name: string;
  loaded: boolean;
  /** Why it did not load; with `via`, why its native part did not. */
  why?: string;
  /**
   * Loaded through Pompom's built-in WebAssembly engine, as on Windows, because the native part
   * would not load here (an Intel Mac: onnxruntime-node ships no Intel Mac build). Search by
   * meaning and Related work, more slowly (packages/ai/src/embed.ts falls back the same way).
   */
  via?: "built-in";
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]?.slice(0, 200) ?? "";

/** An in-memory SQLite, which needs the native part and nothing of this computer's. */
function openSqlite(): void {
  const db = new Database(":memory:");
  try {
    db.prepare("select 1").get();
  } finally {
    db.close();
  }
}

/**
 * Put first in the loading process: nothing outside its working folder may load, at any depth.
 * Node also looks in every folder above and in the home folder, and some loaders try names a
 * version does not ship, which would run code that was never in the signed archive (Codex).
 */
const onlyThisFolder = () => `{
  const { registerHooks } = require("node:module");
  const { pathToFileURL } = require("node:url");
  const { realpathSync } = require("node:fs");
  const { sep } = require("node:path");
  const same = (u) => (${platform().system === "win32"} ? u.toLowerCase() : u);
  const root = same(pathToFileURL(realpathSync(process.cwd()) + sep).href);
  registerHooks({
    resolve(what, context, next) {
      const found = next(what, context);
      if (found.url.startsWith("file:") && !same(found.url).startsWith(root))
        throw new Error("Not part of this version: " + what);
      return found;
    },
  });
}`;

/** A part's process the system stopped (a signal, or ended for taking too long): not a plain refusal. */
export class StoppedPart extends Error {}

/**
 * One optional part loaded in a process of its own, from beside this code, so a native part that
 * brings the whole process down (an old processor, a killed signature) is only that part not
 * loading. Only ever a fixed name of Pompom's own. In a bundle it may load only from `within`, the
 * bundle's own folder.
 */
export function inOwnProcess(
  part: string,
  timeout = 60_000,
  within = isBundle ? import.meta.dirname : undefined,
  /** Run after loading, with the part as `m`: an async body that throws if the part cannot work. */
  then = "",
): Promise<void> {
  return new Promise((resolve, reject) => {
    const load = `(async()=>{try{const m=require(${JSON.stringify(part)});${then}process.exit(0)}catch(e){console.error(e&&e.message);process.exit(1)}})()`;
    execFile(
      process.execPath,
      ["-e", within ? `${onlyThisFolder()}\n${load}` : load],
      { cwd: within ?? import.meta.dirname, timeout, windowsHide: true, encoding: "utf8" },
      (error, _out, err) => {
        if (!error) return resolve();
        const signal = (error as { signal?: string | null }).signal;
        reject(
          signal
            ? new StoppedPart(`The system stopped it (${signal}).`)
            : new Error(err.trim() || error.message),
        );
      },
    );
  });
}

/** Said by a part's loader that loaded through the built-in engine instead of its native part. */
export const BUILT_IN = Symbol("built-in");

/**
 * The model runner's part: the native one, else the built-in WebAssembly engine where a bundle
 * carries it. Rejects with the native part's reason when neither loads. Only a native part that
 * plainly fails to load (no build for this computer) falls back, as the model runner does
 * (packages/ai/src/embed.ts): one the system stopped, or that hung, would bring the runner down
 * or hang it before any fallback, so it stays "did not load".
 */
export function withBuiltIn(
  native: () => Promise<unknown>,
  builtIn: (() => Promise<unknown>) | undefined,
): () => Promise<unknown> {
  return async () => {
    try {
      return await native();
    } catch (error) {
      if (!builtIn || error instanceof StoppedPart) throw error;
      try {
        await builtIn();
      } catch {
        throw error;
      }
      return { [BUILT_IN]: firstLine(error) };
    }
  };
}

/** The native runner's session from the tiny model, in the loading process (`m` is the part). */
export const nativeSessionScript = `const o=m.default??m;const s=await o.InferenceSession.create(Buffer.from(${JSON.stringify(TINY_MODEL)},"base64"));await s.release?.();`;

const here = import.meta.dirname;
const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";

/**
 * The built-in WebAssembly engine making and running a session of the tiny model with the runner's
 * own settings (two threads, so a worker that cannot start fails it), in a process of its own
 * (builtin-probe.ts) that this one stops at the deadline: WebAssembly work cannot be interrupted
 * in the same process, and work left going there could keep the check from ending (Codex's
 * recheck, 10 December 2026). From source as in a bundle; a bundle also needs the engine's loader
 * beside its code (scripts/bundle/build.ts, ort-wasm-simd-threaded.*). `node` adds Node's options
 * (tests).
 */
export function builtInEngineWorks(timeout = 30_000, node: string[] = []): Promise<void> {
  if (isBundle && !existsSync(join(here, "ort-wasm-simd-threaded.mjs")))
    return Promise.reject(new Error("The built-in engine's loader is missing."));
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [...node, join(here, `builtin-probe.${ext}`)],
      { cwd: here, timeout, windowsHide: true, encoding: "utf8" },
      (error, _out, err) => {
        if (!error) return resolve();
        const signal = (error as { signal?: string | null }).signal;
        const said = err.trim().split("\n")[0];
        reject(new Error(signal ? "The built-in engine did not answer." : said || error.message));
      },
    );
  });
}

/**
 * The model runner's part, chosen as the runner chooses (embed.ts loadEmbedder): on Windows the
 * built-in engine only; elsewhere the native part making a session, else the built-in engine. A
 * native part the system stopped, or that hung, stays "did not load", as the runner would not reach
 * its fallback.
 */
export function modelRunnerPart(
  system: NodeJS.Platform,
  native: () => Promise<unknown>,
  builtIn: () => Promise<unknown>,
): () => Promise<unknown> {
  if (runnerFor(system) === "web")
    return async () => {
      await builtIn();
      return { [BUILT_IN]: "This system runs the built-in engine." };
    };
  return withBuiltIn(native, builtIn);
}

/** Parts Pompom runs without. The keyring ships only where secrets go through it. */
export function optionalParts(system: NodeJS.Platform): [string, () => Promise<unknown>][] {
  return [
    // Bundled, sharp's JavaScript is in main.js and only its native part is beside it.
    ["sharp", isBundle ? `@img/sharp-${system}-${process.arch}/sharp.node` : "sharp"],
    ["onnxruntime", "onnxruntime-node"],
    ["canvas", "@napi-rs/canvas"],
    ...(system === "darwin" ? [] : ([["keyring", "@napi-rs/keyring"]] as [string, string][])),
  ].map(([name, part]) => {
    if (name !== "onnxruntime") return [name as string, () => inOwnProcess(part as string)];
    const native = () =>
      inOwnProcess(
        part as string,
        60_000,
        isBundle ? import.meta.dirname : undefined,
        nativeSessionScript,
      );
    return [name, modelRunnerPart(system, native, () => builtInEngineWorks())];
  });
}

/**
 * Refuses if SQLite will not open: the main code has loaded to get this far. An optional part that
 * does not load is reported and never refuses, since Pompom runs without it, and one that never
 * loads on some computer would otherwise refuse every future version there.
 */
export async function checkThisVersion(
  o: { sqlite?: () => void; parts?: [string, () => Promise<unknown>][] } = {},
): Promise<OptionalPart[]> {
  try {
    (o.sqlite ?? openSqlite)();
  } catch (error) {
    throw new CommandError("refused", `SQLite will not open on this computer: ${firstLine(error)}`);
  }
  const parts = o.parts ?? optionalParts(platform().system);
  return Promise.all(
    parts.map(async ([name, load]) => {
      try {
        const r = await load();
        if (r && typeof r === "object" && BUILT_IN in r)
          return { name, loaded: true, via: "built-in" as const, why: String(r[BUILT_IN]) };
        return { name, loaded: true };
      } catch (error) {
        return { name, loaded: false, why: firstLine(error) };
      }
    }),
  );
}
