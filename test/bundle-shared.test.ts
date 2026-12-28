// The files a package ships under `share/`, laid out by the build's own copy (scripts/bundle/shared.ts):
// nothing in them looks like a note of the person's to the updater or the install scripts (which
// test/install-script.test.ts and test/install-ps1.test.ts ask themselves), and a new vault made from
// them gets every example note byte for byte.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Where the examples ship: the repository, unless a test has laid a package out, as the installed
// Pompom finds them under its own `share/`.
const installed = vi.hoisted(() => ({ share: undefined as string | undefined }));
vi.mock("../packages/core/src/platform/shipped.ts", async (original) => {
  const real = await original<typeof import("../packages/core/src/platform/shipped.ts")>();
  return {
    ...real,
    shipped: (path: string) =>
      installed.share && path === "packages/core/examples"
        ? `${installed.share}/${path}`
        : real.shipped(path),
  };
});

import { Context } from "../packages/core/src/commands/context.ts";
import { init } from "../packages/core/src/commands/init.ts";
import { type ExampleFile, examplesRoot } from "../packages/core/src/examples/bundle.ts";
import { shippedName } from "../packages/core/src/examples/shipped-name.ts";
import { readFeatures } from "../packages/core/src/features.ts";
import { type Install, isStagingFolder, removeVersion } from "../packages/core/src/update/stage.ts";
import { sha256 } from "../packages/core/src/write/records.ts";
import { copyShared, looksLikeNotes } from "../scripts/bundle/shared.ts";

const ROOT = join(import.meta.dirname, "..");
const EXAMPLES = "packages/core/examples";
const list = JSON.parse(readFileSync(join(ROOT, EXAMPLES, "list.json"), "utf8")) as ExampleFile[];

let dir: string;
const saved: Record<string, string | undefined> = {};
const ENV = ["HOME", "POMPOM_NO_EXAMPLES"];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-bundle-shared-"));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.HOME = join(dir, "home");
  mkdirSync(process.env.HOME);
});
afterEach(() => {
  installed.share = undefined;
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});

/** A package's folder with the examples in it, as the build lays them out, and a program beside them. */
function laidOut(at: string): string {
  copyShared(ROOT, at, [EXAMPLES]);
  mkdirSync(join(at, "lib/node_modules/zod"), { recursive: true });
  writeFileSync(join(at, "lib/main.js"), "");
  writeFileSync(join(at, "lib/node_modules/zod/README.md"), "# zod\n");
  return at;
}

describe("what a package shares", () => {
  it("holds nothing that looks like a note of the person's: every path the build names, for every system", () => {
    const build = readFileSync(join(ROOT, "scripts/bundle/build.ts"), "utf8");
    const from = build.indexOf("const shared = [");
    const part = build.slice(from, build.indexOf("copyShared(ROOT, out, shared)", from));
    const paths = [...part.replace(/^\s*\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map(
      (m) => m[1] as string,
    );
    for (const known of [
      "apps/web/dist",
      EXAMPLES,
      "design/mascot/windows",
      "apps/open/peer.swift",
    ])
      expect(paths).toContain(known);
    const out = join(dir, "package");
    // The web app may not be built here: its own public files stand in for it. The build looks
    // through the whole package itself before it packs it (below).
    // Nor does every copy of the source hold `design/`: where it is missing, its paths are looked
    // at by their names alone.
    const away = existsSync(join(ROOT, "design"))
      ? []
      : paths.filter((p) => p.startsWith("design/"));
    expect(away.filter((p) => /\.md$/i.test(p))).toEqual([]);
    copyShared(
      ROOT,
      out,
      paths.filter((p) => p !== "apps/web/dist" && !away.includes(p)),
    );
    cpSync(join(ROOT, "apps/web/public"), join(out, "share/apps/web/dist"), { recursive: true });
    expect(looksLikeNotes(out)).toEqual([]);
    const packs = build.indexOf("// 6. The archive");
    expect(build.indexOf("looksLikeNotes(out)")).toBeGreaterThan(from);
    expect(build.indexOf("looksLikeNotes(out)")).toBeLessThan(packs);
  });

  it("is refused with a .md file in any case, or a notebook's mark, but for the packages' own README files", () => {
    const out = laidOut(join(dir, "package"));
    expect(looksLikeNotes(out)).toEqual([]);
    const marks = ["Guide.MD", "share/a/Pompom.yaml", "lib/node_modules/zod/pompom.yaml"];
    for (const path of marks) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), "");
    }
    mkdirSync(join(out, "share/b/.git"), { recursive: true });
    expect(looksLikeNotes(out).sort()).toEqual([...marks, "share/b/.git"].sort());
  });

  it("carries every example under its shipped name with the list's own bytes, and no drawing", () => {
    const at = join(laidOut(join(dir, "package")), "share", EXAMPLES);
    for (const f of list)
      expect(sha256(readFileSync(join(at, shippedName(f.path)))), f.path).toBe(f.hash);
    expect(readFileSync(join(at, "list.json"))).toEqual(
      readFileSync(join(ROOT, EXAMPLES, "list.json")),
    );
    expect(readdirSync(at).sort()).toEqual([".gitattributes", "Examples", "list.json"]);
    expect(shippedName("Examples/A.MD")).toBe("Examples/A.MD.example");
    expect(shippedName("Examples/Pictures/a.png")).toBe("Examples/Pictures/a.png");
  });
});

describe("the updater, on a version that ships the example notes and has no list of its files", () => {
  const V = "0.1.1";
  const install = () => ({ data: dir }) as Install;
  const mine = `share/${EXAMPLES}/Examples/My own note.md`;

  it("removes it, and keeps it once a note of the person's is beside them", () => {
    const folder = laidOut(join(dir, "versions", V));
    writeFileSync(join(folder, mine), "my words\n");
    expect(removeVersion(install(), V)).toBe("notes");
    expect(readFileSync(join(folder, mine), "utf8")).toBe("my words\n");
    rmSync(join(folder, mine));
    expect(removeVersion(install(), V)).toBe("gone");
    expect(existsSync(folder)).toBe(false);
  });

  it("knows a staging folder cut off before its list as its own, and not one with a note in it", () => {
    const staging = join(dir, ".update-abc123");
    const top = laidOut(join(staging, "out", `pompom-${V}`));
    expect(isStagingFolder(staging)).toBe(true);
    writeFileSync(join(top, mine), "my words\n");
    expect(isStagingFolder(staging)).toBe(false);
  });
});

describe("a new vault made by an installed Pompom, the examples on", () => {
  it("gets every example under its own name, byte for byte as the list says, and nothing more", async () => {
    const out = laidOut(join(dir, "package"));
    installed.share = join(out, "share");
    expect(examplesRoot()).toBe(`${out}/share/${EXAMPLES}`);
    const vault = join(dir, "Notes");
    const features = { ...readFeatures({}), examples: true };
    const ctx = new Context({ cacheDir: join(dir, "cache"), features });
    try {
      await init.run(ctx, init.input.parse({ path: vault, service: false, examples: true }));
    } finally {
      ctx.close();
    }
    const found = readdirSync(join(vault, "Examples"), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) =>
        join(e.parentPath, e.name)
          .slice(vault.length + 1)
          .replaceAll("\\", "/"),
      );
    expect(found.sort()).toEqual(list.map((f) => f.path).sort());
    for (const f of list) {
      const bytes = readFileSync(join(vault, ...f.path.split("/")));
      expect(sha256(bytes), f.path).toBe(f.hash);
      expect(bytes.equals(readFileSync(join(ROOT, EXAMPLES, f.path))), f.path).toBe(true);
    }
  });
});
