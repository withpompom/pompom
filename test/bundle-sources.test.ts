// The cache behind a bundle for another system (scripts/bundle/sources.ts): the archives fetched
// once are checked again on every use against the repository's own record (the lockfile's
// integrity, release/node-sums.json) through a private copy, which is what is unpacked, outside the
// cache; so neither a changed file beside them in the cache, nor a changed archive, nor one swapped
// after the check reaches a bundle.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  keyringPart,
  neutralZip,
  nodeArchive,
  nodeDir,
  packageDir,
  verifiedNode,
  verifiedPackage,
} from "../scripts/bundle/sources.ts";

let dir: string;
let cache: string;
const TMPDIR = process.env.TMPDIR;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-sources-"));
  cache = join(dir, "cache");
  // The private copies go here, so the test leaves none behind (a test worker never "exits").
  mkdirSync(join(dir, "tmp"), { mode: 0o700 });
  process.env.TMPDIR = join(dir, "tmp");
});
afterEach(() => {
  if (TMPDIR === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = TMPDIR;
  rmSync(dir, { recursive: true, force: true });
});

/** Outside the cache, in a folder only this account can open. */
function privateOutside(path: string, levels: number) {
  expect(relative(cache, path).startsWith("..")).toBe(true);
  let top = path;
  for (let i = 0; i < levels; i++) top = dirname(top);
  const st = lstatSync(top);
  expect(st.mode & 0o777).toBe(0o700);
  expect(st.uid).toBe(process.getuid?.());
}

/** A tar archive of `files` under `top`, compressed with `flag` (z or J). */
function archive(out: string, top: string, files: Record<string, string>, flag: "z" | "J") {
  const src = join(dir, "src");
  rmSync(src, { recursive: true, force: true });
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(src, top, name)), { recursive: true });
    writeFileSync(join(src, top, name), body);
  }
  mkdirSync(dirname(out), { recursive: true });
  execFileSync("tar", [`-c${flag}f`, out, "-C", src, top]);
  return readFileSync(out);
}

// These Mac or Linux build scripts never run on Windows.
describe.skipIf(process.platform === "win32")("a native package kept in the build's cache", () => {
  const name = "@napi-rs/keyring-linux-arm64-gnu";
  const binary = "keyring.linux-arm64-gnu.node";

  function kept() {
    const bytes = archive(
      `${packageDir(name, "2.1.0", cache)}.tgz`,
      "package",
      { [binary]: "native code" },
      "z",
    );
    return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  }

  it("is unpacked afresh from the checked archive, so a file changed beside it does not count", () => {
    const integrity = kept();
    const first = verifiedPackage(name, "2.1.0", { cache, integrity });
    expect(readFileSync(join(first, binary), "utf8")).toBe("native code");
    // Someone changes the unpacked part, and writes the mark the old cache trusted.
    writeFileSync(join(first, binary), "planted");
    writeFileSync(join(first, ".integrity"), `${integrity}\n`);
    const again = verifiedPackage(name, "2.1.0", { cache, integrity });
    expect(readFileSync(join(again, binary), "utf8")).toBe("native code");
  });

  it("is unpacked outside the cache, from the copy it checked, so a swap after the check changes nothing", () => {
    const integrity = kept();
    const out = verifiedPackage(name, "2.1.0", {
      cache,
      integrity,
      // Someone who can change the cache swaps the archive once it has been checked.
      onChecked: () =>
        archive(`${packageDir(name, "2.1.0", cache)}.tgz`, "package", { [binary]: "planted" }, "z"),
    });
    privateOutside(out, 1);
    expect(readFileSync(join(out, binary), "utf8")).toBe("native code");
  });

  it("refuses a temporary folder under a folder other accounts can change", () => {
    const integrity = kept();
    const open = join(cache, "..", "open-tmp");
    mkdirSync(open, { recursive: true });
    chmodSync(open, 0o777);
    const was = process.env.TMPDIR;
    process.env.TMPDIR = open;
    try {
      expect(() => verifiedPackage(name, "2.1.0", { cache, integrity })).toThrow(
        /other accounts can change/,
      );
    } finally {
      if (was === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = was;
    }
  });

  it("is refused when the archive's bytes are not the lockfile's", () => {
    const integrity = kept();
    archive(`${packageDir(name, "2.1.0", cache)}.tgz`, "package", { [binary]: "planted" }, "z");
    expect(() => verifiedPackage(name, "2.1.0", { cache, integrity })).toThrow(
      /does not match the lockfile's integrity/,
    );
  });
});

// These Mac or Linux build scripts never run on Windows.
describe.skipIf(process.platform === "win32")("Node kept in the build's cache", () => {
  const version = "v24.21.0";
  const top = `node-${version}-linux-arm64`;
  const file = () => join(nodeDir(version, "linux-arm64", cache), `${top}.tar.xz`);

  function keptSum() {
    const bytes = archive(file(), top, { "bin/node": "node itself", LICENSE: "MIT" }, "J");
    return createHash("sha256").update(bytes).digest("hex");
  }

  it("is checked against release/node-sums.json's checksum and unpacked afresh on every use", () => {
    const kept = keptSum();
    const first = verifiedNode(version, "linux-arm64", { cache, kept });
    expect(readFileSync(first.node, "utf8")).toBe("node itself");
    writeFileSync(first.node, "planted");
    // A digest written beside it, as the old cache kept, is not what is trusted.
    writeFileSync(join(nodeDir(version, "linux-arm64", cache), "node.sha256"), "anything\n");
    expect(readFileSync(verifiedNode(version, "linux-arm64", { cache, kept }).node, "utf8")).toBe(
      "node itself",
    );
  });

  it("is unpacked outside the cache, from the copy it checked, so a swap after the check changes nothing", () => {
    const kept = keptSum();
    const { node, licence } = verifiedNode(version, "linux-arm64", {
      cache,
      kept,
      onChecked: () => archive(file(), top, { "bin/node": "planted", LICENSE: "MIT" }, "J"),
    });
    privateOutside(node, 2);
    privateOutside(licence, 1);
    expect(readFileSync(node, "utf8")).toBe("node itself");
  });

  it("has a kept checksum for the Node this repository builds with, for each bundle made across", () => {
    // Without one, the build writes it into the tracked file, the checkout is no longer clean, and
    // the release's Windows job ends with no zip (Codex, 12 December 2026).
    const root = join(import.meta.dirname, "..");
    const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
    const pinned = /^ {2}node@runtime:(\d+\.\d+\.\d+):$/m.exec(lock)?.[1];
    const sums = JSON.parse(readFileSync(join(root, "release/node-sums.json"), "utf8"));
    for (const target of ["win32-x64", "darwin-x64", "linux-x64", "linux-arm64"])
      expect(sums[`v${pinned}`]?.[target], `v${pinned} ${target}`).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is refused when the archive is not the one kept", () => {
    const kept = keptSum();
    archive(file(), top, { "bin/node": "planted", LICENSE: "MIT" }, "J");
    expect(() => verifiedNode(version, "linux-arm64", { cache, kept })).toThrow(
      /not the archive kept in release\/node-sums\.json/,
    );
  });
});

describe("Windows' Node kept in the build's cache", () => {
  const version = "v24.21.0";
  const top = `node-${version}-win-x64`;

  // Build-host tooling uses Unix zip; this does not exercise the installed Windows app.
  it.skipIf(process.platform === "win32")(
    "is node.exe from Node's own .zip, checked against its kept checksum, and its part is Microsoft's runtime's",
    () => {
      const src = join(dir, "zsrc");
      mkdirSync(join(src, top), { recursive: true });
      writeFileSync(join(src, top, "node.exe"), "node for Windows");
      writeFileSync(join(src, top, "LICENSE"), "MIT");
      writeFileSync(join(src, top, "npm.cmd"), "left out");
      const file = join(nodeDir(version, "win32-x64", cache), `${top}.zip`);
      mkdirSync(dirname(file), { recursive: true });
      execFileSync("zip", ["-q", "-r", file, top], { cwd: src });
      expect(nodeArchive(version, "win32-x64")).toBe(`${top}.zip`);
      const kept = createHash("sha256").update(readFileSync(file)).digest("hex");
      const { node, licence } = verifiedNode(version, "win32-x64", { cache, kept });
      expect(node.endsWith("node.exe")).toBe(true);
      expect(readFileSync(node, "utf8")).toBe("node for Windows");
      expect(readFileSync(licence, "utf8")).toBe("MIT");
      expect(() => verifiedNode(version, "win32-x64", { cache, kept: "0".repeat(64) })).toThrow(
        /not the archive kept/,
      );
      expect(keyringPart("win32-x64")).toBe("@napi-rs/keyring-win32-x64-msvc");
      expect(keyringPart("linux-x64")).toBe("@napi-rs/keyring-linux-x64-gnu");
    },
  );

  // Build-host tooling uses Unix find, zip, unzip and zipinfo, unavailable on Windows.
  it.skipIf(process.platform === "win32")(
    "goes into a .zip with entries in name order and nothing of this computer's beside them",
    () => {
      const src = join(dir, "bundle");
      mkdirSync(join(src, "pompom-0.1.0-win32-x64", "bin"), { recursive: true });
      writeFileSync(join(src, "pompom-0.1.0-win32-x64", "VERSION"), "0.1.0\n");
      writeFileSync(join(src, "pompom-0.1.0-win32-x64", "bin", "pompom.cmd"), "@echo off\r\n");
      const out = join(dir, "out.zip");
      neutralZip(out, src, "pompom-0.1.0-win32-x64");
      expect(execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).trim().split("\n")).toEqual([
        "pompom-0.1.0-win32-x64/VERSION",
        "pompom-0.1.0-win32-x64/bin/pompom.cmd",
      ]);
      // No extra fields: no owner ids, no Mac metadata.
      expect(execFileSync("zipinfo", ["-v", out], { encoding: "utf8" })).not.toMatch(
        /Unix UID|extended timestamp|Mac/,
      );
    },
  );
});
