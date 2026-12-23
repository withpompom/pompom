import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sweepScreenFiles, takeScreenFile } from "./take.ts";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("rest of the picture"),
]);
const NAME = `${"a1".repeat(16)}.png`;

describe("a screen capture's picture, taken from Capture's folder (capture-step5-plan, C.2)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-screen-take-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a PNG once and removes it", () => {
    writeFileSync(join(dir, NAME), PNG);
    expect(takeScreenFile(dir, NAME)).toEqual({ bytes: PNG });
    expect(existsSync(join(dir, NAME))).toBe(false);
    expect(takeScreenFile(dir, NAME)).toEqual({ refused: "missing" });
  });

  it("refuses a name Capture never makes, never reading a path", () => {
    writeFileSync(join(dir, "x.png"), PNG);
    for (const bad of ["x.png", `../${NAME}`, `${"A1".repeat(16)}.png`, `${"a1".repeat(16)}.jpg`])
      expect(takeScreenFile(dir, bad)).toEqual({ refused: "bad-name" });
    expect(existsSync(join(dir, "x.png"))).toBe(true);
  });

  // Capture is a Mac app; Windows has no POSIX modes and needs a privilege for file links, so
  // these two run on Mac and Linux only.
  it.skipIf(process.platform === "win32")("never follows a link, and removes it", () => {
    const outside = join(dir, "outside.png");
    writeFileSync(outside, PNG);
    symlinkSync(outside, join(dir, NAME));
    expect(takeScreenFile(dir, NAME)).toEqual({ refused: "missing" });
    expect(existsSync(join(dir, NAME))).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it("refuses what is not a PNG, and a folder by that name", () => {
    writeFileSync(join(dir, NAME), "not a picture");
    expect(takeScreenFile(dir, NAME)).toEqual({ refused: "not-a-picture" });
    expect(existsSync(join(dir, NAME))).toBe(false);
    mkdirSync(join(dir, NAME));
    expect(takeScreenFile(dir, NAME)).toEqual({ refused: "not-a-picture" });
  });

  it("sweeps what a stop left, and nothing else", () => {
    writeFileSync(join(dir, NAME), PNG);
    writeFileSync(join(dir, "keep.txt"), "x");
    mkdirSync(join(dir, `${"b2".repeat(16)}.png`));
    expect(sweepScreenFiles(dir)).toBe(1);
    expect(existsSync(join(dir, NAME))).toBe(false);
    expect(existsSync(join(dir, "keep.txt"))).toBe(true);
    expect(sweepScreenFiles(join(dir, "none"))).toBe(0);
  });

  it("refuses a captures folder that is a link, reading and removing nothing through it (Codex review)", () => {
    const real = join(dir, "real");
    mkdirSync(real);
    writeFileSync(join(real, NAME), PNG);
    const link = join(dir, "screen-captures");
    symlinkSync(real, link);
    expect(takeScreenFile(link, NAME)).toEqual({ refused: "bad-folder" });
    expect(sweepScreenFiles(link)).toBe(0);
    expect(existsSync(join(real, NAME))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("refuses a captures folder others may write in", () => {
    writeFileSync(join(dir, NAME), PNG);
    chmodSync(dir, 0o770);
    expect(takeScreenFile(dir, NAME)).toEqual({ refused: "bad-folder" });
    expect(sweepScreenFiles(dir)).toBe(0);
    expect(existsSync(join(dir, NAME))).toBe(true);
    chmodSync(dir, 0o700);
  });
});
