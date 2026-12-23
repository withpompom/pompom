// How the release takes each target's bundle from its own build's artifact
// (scripts/release/take-bundle.sh): the download its build's upload step named by ID, that step's
// digest matching, holding exactly that target's three files, consistent with each other, and
// nothing that would stand in for another target's or land beside them.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "../scripts/release/take-bundle.sh");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let dir: string;
let stage: string;
let download: string;
let into: string;

/** A target's three files as its build job makes them, in the folder its upload step zips. */
function artifact(target: string, extension = "tar.gz") {
  const name = `pompom-0.1.0-${target}.${extension}`;
  const bytes = Buffer.from(`archive for ${target}`);
  const sum = sha(bytes);
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, name), bytes);
  writeFileSync(join(stage, `${name}.sha256`), `${sum}  ${name}\n`);
  writeFileSync(
    join(stage, `${name}.check.json`),
    `${JSON.stringify({ sha256: sum, archive: name }, null, 2)}\n`,
  );
  return { name, sum };
}
/** The staged folder zipped as upload-artifact zips it, into the download folder; its digest. */
function upload(): string {
  mkdirSync(download, { recursive: true });
  const zip = join(download, "bundle-linux-x64.zip");
  execFileSync("zip", ["-q", "-y", "-r", zip, ...readdirSync(stage)], { cwd: stage });
  return sha(readFileSync(zip));
}
const take = (digests: string, target = "linux-x64", version = "0.1.0") =>
  spawnSync("sh", [SCRIPT, download, version, target, into, digests], { encoding: "utf8" });
const others = `darwin-arm64=${"1".repeat(64)} linux-arm64=${"2".repeat(64)}`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-take-test-"));
  stage = join(dir, "stage");
  download = join(dir, "artifacts/linux-x64");
  into = join(dir, "bundle");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")("taking a target's bundle from its artifact", () => {
  it("takes the three files, by its build's digest among the others, and prints the sum", () => {
    const a = artifact("linux-x64");
    const d = upload();
    const r = take(`${others} linux-x64=${d}`);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(a.sum);
    expect(readFileSync(join(into, a.name), "utf8")).toBe("archive for linux-x64");
  });

  it("takes the Windows zip, its sum and its check", () => {
    const { name, sum } = artifact("win32-x64", "zip");
    const result = take(`${others} win32-x64=${upload()}`, "win32-x64");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(sum);
    expect(readdirSync(into).sort()).toEqual([name, `${name}.check.json`, `${name}.sha256`]);
  });

  it("refuses a tar.gz under the Windows target", () => {
    artifact("win32-x64", "tar.gz");
    const result = take(`win32-x64=${upload()}`, "win32-x64");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/holds other files than pompom-0\.1\.0-win32-x64\.zip/);
    expect(() => readdirSync(into)).toThrow();
  });

  it("refuses a download that is not the artifact its build's upload step named", () => {
    artifact("linux-x64");
    upload();
    expect(take(`linux-x64=${"0".repeat(64)}`).stderr).toMatch(/not the artifact its build/);
    expect(take(others).stderr).toMatch(/not one digest given for it/);
    expect(take(`linux-x64=${"0".repeat(64)} linux-x64=${"0".repeat(64)}`).stderr).toMatch(
      /not one digest/,
    );
    expect(take("linux-x64=").stderr).toMatch(/gave no SHA-256 digest/);
  });

  it("refuses a download of more than the one zip, or not a plain file", () => {
    artifact("linux-x64");
    const d = upload();
    writeFileSync(join(download, "more.zip"), "x");
    expect(take(`linux-x64=${d}`).stderr).toMatch(/not one file/);
    rmSync(download, { recursive: true });
    mkdirSync(download);
    symlinkSync(join(dir, "elsewhere.zip"), join(download, "bundle-linux-x64.zip"));
    expect(take(`linux-x64=${d}`).stderr).toMatch(/not a plain file/);
  });

  it("refuses another target's files in a target's artifact", () => {
    artifact("darwin-arm64");
    const d = upload();
    const r = take(`linux-x64=${d}`);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/holds other files/);
  });

  it("refuses an extra file, a folder or a link beside the three, and unpacks none of it", () => {
    for (const extra of [
      () => writeFileSync(join(stage, "pompom-0.1.0-darwin-arm64.tar.gz"), "x"),
      () => mkdirSync(join(stage, "more")),
      () => symlinkSync("/etc/passwd", join(stage, "x")),
    ]) {
      rmSync(stage, { recursive: true, force: true });
      rmSync(download, { recursive: true, force: true });
      artifact("linux-x64");
      extra();
      expect(take(`linux-x64=${upload()}`).stderr).toMatch(/holds other files/);
      expect(() => readdirSync(`${download}.files`)).toThrow();
    }
  });

  it("refuses one of the three as a link", () => {
    const a = artifact("linux-x64");
    rmSync(join(stage, `${a.name}.check.json`));
    symlinkSync(join(dir, "elsewhere.json"), join(stage, `${a.name}.check.json`));
    expect(take(`linux-x64=${upload()}`).stderr).toMatch(/not a plain file/);
  });

  it.each(["", ".sha256", ".check.json"])(
    "names a linked entry (%s) and refuses it before unpacking anything",
    (suffix) => {
      const a = artifact("linux-x64");
      const entry = `${a.name}${suffix}`;
      rmSync(join(stage, entry));
      symlinkSync(join(dir, "elsewhere"), join(stage, entry));
      const r = take(`linux-x64=${upload()}`);
      expect(r.status).toBe(1);
      expect.soft(r.stderr).toBe(`take-bundle: linux-x64: ${entry} is not a plain file\n`);
      expect(() => readdirSync(`${download}.files`)).toThrow();
      expect(() => readdirSync(into)).toThrow();
    },
  );

  it("refuses a sum that names another archive or more than one, or does not match", () => {
    const sums = (a: { name: string }) => join(stage, `${a.name}.sha256`);
    const cases: [(a: { name: string; sum: string }) => string, RegExp][] = [
      (a) => `${a.sum}  pompom-0.1.0-darwin-arm64.tar.gz\n`,
      (a) => `${a.sum}  ${a.name}\n${a.sum}  other.tar.gz\n`,
      (a) => `${"0".repeat(64)}  ${a.name}\n`,
    ].map((f, i) => [f, [/names another archive/, /not one line/, /not the one its sum names/][i]]);
    for (const [body, caught] of cases) {
      rmSync(stage, { recursive: true, force: true });
      rmSync(dir + "/artifacts", { recursive: true, force: true });
      const a = artifact("linux-x64");
      writeFileSync(sums(a), body(a));
      expect(take(`linux-x64=${upload()}`).stderr).toMatch(caught as RegExp);
    }
  });

  it("refuses a check of another archive", () => {
    const a = artifact("linux-x64");
    writeFileSync(join(stage, `${a.name}.check.json`), `{"sha256": "${"0".repeat(64)}"}\n`);
    expect(take(`linux-x64=${upload()}`).stderr).toMatch(/check was not of this archive/);
  });

  it("refuses a file already where it would be copied or unpacked, so nothing is overwritten", () => {
    const a = artifact("linux-x64");
    const d = upload();
    mkdirSync(into);
    writeFileSync(join(into, a.name), "planted");
    expect(take(`linux-x64=${d}`).stderr).toMatch(/there already/);
    rmSync(into, { recursive: true });
    rmSync(`${download}.files`, { recursive: true });
    mkdirSync(`${download}.files`);
    expect(take(`linux-x64=${d}`).stderr).toMatch(/\.files is there already/);
  });

  it("refuses a target or a version it does not know", () => {
    artifact("linux-x64");
    const d = upload();
    expect(take(`linux-riscv=${d}`, "linux-riscv").stderr).toMatch(/not a target/);
    expect(take(`linux-x64=${d}`, "linux-x64", "0.1.0;x").stderr).toMatch(/not a version/);
  });
});
