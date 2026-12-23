// The picture reader in a bundle (scripts/bundle/reader.ts; docs/picture-reader-plan.md, step 6).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_FILES } from "../packages/core/src/capture/read/paddle/models.ts";
import {
  addPictureReader,
  assertForTarget,
  assertFromSource,
  wallSourceSum,
} from "../scripts/bundle/reader.ts";

let dir: string;
const options = () => ({
  root: join(import.meta.dirname, ".."),
  out: join(dir, "out"),
  target: "linux-arm64",
  host: "linux-arm64",
  pkgDir: (p: string) => p,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-reader-bundle-"));
  mkdirSync(join(dir, "out"));
  delete process.env.POMPOM_READER_HELPERS;
});
afterEach(() => {
  delete process.env.POMPOM_READER_MODELS;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("the picture reader in a bundle", () => {
  it("is not added for a Mac, whose reader is the app's", async () => {
    expect(await addPictureReader({ ...options(), target: "darwin-arm64" })).toBe(false);
    expect(existsSync(join(dir, "out/reader"))).toBe(false);
  });

  it("is left out when the build switches it off, before any model is fetched or helper built (0.1.0's release builds)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    process.env.POMPOM_READER = "off";
    // Models given too: switched off wins over everything the build machine has.
    process.env.POMPOM_READER_MODELS = dir;
    try {
      expect(await addPictureReader({ ...options(), target: "win32-x64", host: "linux-x64" })).toBe(
        false,
      );
    } finally {
      delete process.env.POMPOM_READER;
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "out/reader"))).toBe(false);
  });

  it("refuses a model that is not the one converted", async () => {
    const models = join(dir, "models");
    mkdirSync(models);
    for (const m of Object.values(MODEL_FILES)) writeFileSync(join(models, m), "other");
    process.env.POMPOM_READER_MODELS = models;
    await expect(addPictureReader(options())).rejects.toThrow(/not the one converted/);
    expect(existsSync(join(dir, "out/reader"))).toBe(false);
  });

  it("takes a helper from outside only if it is a program for this target", () => {
    const elf = Buffer.alloc(64);
    elf.write("\x7fELF", 0, "latin1");
    elf.writeUInt16LE(183, 18);
    expect(() => assertForTarget("wall", elf, "linux-arm64")).not.toThrow();
    expect(() => assertForTarget("wall", elf, "linux-x64")).toThrow(/not a program/);
    expect(() => assertForTarget("wall", Buffer.from("#!/bin/sh"), "linux-arm64")).toThrow();
    expect(() => assertForTarget("wall.exe", elf, "win32-x64")).toThrow();
  });

  it("the sources' sum does not depend on the checkout's line endings", () => {
    const one = mkdtempSync(join(tmpdir(), "pompom-sum-"));
    const two = mkdtempSync(join(tmpdir(), "pompom-sum-"));
    try {
      for (const [root, end] of [
        [one, "\n"],
        [two, "\r\n"],
      ] as const) {
        const src = join(root, "packages/core/native/reader-wall/windows");
        mkdirSync(src, { recursive: true });
        writeFileSync(join(src, "wall.c"), `int a;${end}int b;${end}`);
      }
      expect(wallSourceSum(two, true)).toBe(wallSourceSum(one, true));
    } finally {
      rmSync(one, { recursive: true, force: true });
      rmSync(two, { recursive: true, force: true });
    }
  });

  it("takes a helper only if it says it was built from these sources", () => {
    const sum = wallSourceSum(process.cwd(), false);
    expect(sum).toMatch(/^[0-9a-f]{64}$/);
    expect(sum).not.toBe(wallSourceSum(process.cwd(), true));
    const built = Buffer.from(`\0\0pompom-wall-source:${sum}\0`, "latin1");
    expect(() => assertFromSource("wall", built, sum)).not.toThrow();
    expect(() => assertFromSource("wall", Buffer.from("pompom-wall-source:unknown"), sum)).toThrow(
      /not built from this version/,
    );
    expect(() => assertFromSource("wall", built, "0".repeat(64))).toThrow();
  });

  it.each(["linux-arm64", "linux-x64", "win32-x64"])(
    "fails the build for %s when no models are to be had, and says how to leave the reader out by name",
    async (target) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("", { status: 404 })),
      );
      await expect(addPictureReader({ ...options(), target })).rejects.toThrow(
        /no models at .*POMPOM_READER=off/,
      );
      expect(existsSync(join(dir, "out/reader"))).toBe(false);
    },
  );
});
