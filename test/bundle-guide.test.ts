// The guide for agents in a packaged install (docs/agent-guide-plan.md, section 5): the rules are a
// plain string in core, so the bundle needs no loader for them. Built here as the bundle builds the
// CLI (minified, names kept), `pompom guide` runs with no vault and no server and prints the guide,
// and `pompom help --json` gives the terminal's commands as data.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DATA_PACKAGES } from "../scripts/bundle/data-packages.ts";

const ROOT = join(import.meta.dirname, "..");
// Inside core, so the packages the bundle keeps outside resolve as a bundle's lib/node_modules does.
let lib: string;
let home: string;
beforeAll(async () => {
  mkdirSync(join(ROOT, "packages/core/dist"), { recursive: true });
  lib = mkdtempSync(join(ROOT, "packages/core/dist/bundle-guide-"));
  home = mkdtempSync(join(tmpdir(), "pompom-bundle-guide-"));
  await build({
    entryPoints: { main: join(ROOT, "apps/cli/src/main.ts") },
    outdir: lib,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    conditions: ["source"],
    external: [
      "better-sqlite3",
      "jieba-wasm",
      "@napi-rs/keyring",
      "onnxruntime-node",
      "pdfjs-dist",
      "@napi-rs/canvas",
      ...DATA_PACKAGES,
    ],
    minify: true,
    keepNames: true,
    define: { __POMPOM_BUNDLE__: JSON.stringify({ version: "0.0.0-test" }) },
    banner: {
      js: 'import { createRequire as __pompomRequire } from "node:module"; const require = __pompomRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
}, 120_000);
afterAll(() => {
  rmSync(lib, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const pompom = (...args: string[]) =>
  execFileSync(process.execPath, [join(lib, "main.js"), ...args], {
    cwd: home,
    // Nothing of this computer's: its own home, so no default vault and no server is found.
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      ...(process.platform === "win32"
        ? {
            SystemRoot: process.env.SystemRoot,
            USERPROFILE: home,
            APPDATA: join(home, "AppData", "Roaming"),
            LOCALAPPDATA: join(home, "AppData", "Local"),
          }
        : {}),
    },
    encoding: "utf8",
  });

it("prints the guide from a bundle with no vault and no server", () => {
  const out = pompom("guide");
  expect(out).toContain("# Pompom: a guide for agents");
  expect(out).toContain("## Rules of the house");
  expect(out).toContain("### note_read");
  expect(out).toContain("- `pompom guide`: ");
  const data = JSON.parse(pompom("guide", "--json")) as { tools: { name: string }[] };
  expect(data.tools.map((t) => t.name)).toContain("note_add");
  const help = JSON.parse(pompom("help", "--json")) as { name: string; forAgents: string }[];
  expect(help.find((c) => c.name === "note new")?.forAgents).toBe("ask");
}, 60_000);
