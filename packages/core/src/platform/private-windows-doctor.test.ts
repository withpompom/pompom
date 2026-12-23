import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const access = vi.hoisted(() => new Map<string, string>());
vi.mock("./platform.ts", () => ({
  platform: () => ({
    othersAllowed: (p: string) => access.get(p) ?? null,
    othersMayChange: () => null,
  }),
}));
let privacy: typeof import("./private.ts");
const dir = mkdtempSync(join(tmpdir(), "pompom-windows-look-"));
beforeAll(async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, "getuid");
  Object.defineProperty(process, "getuid", { configurable: true, value: undefined });
  try {
    // On Windows test/setup.ts loads the platform layer before this file's mock is in place, which
    // keeps the real private.ts (and its real platform) in the module cache: start afresh so the mock
    // is the one used (Windows CI 41877444024).
    vi.resetModules();
    privacy = await import("./private.ts");
  } finally {
    if (descriptor) Object.defineProperty(process, "getuid", descriptor);
    else Reflect.deleteProperty(process, "getuid");
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("doctor reports Windows child access lists as startup does, without changing files or following links", () => {
  const root = join(dir, "records");
  const nested = join(root, "vaults", "one");
  mkdirSync(nested, { recursive: true });
  const file = join(nested, "records.db");
  writeFileSync(file, "private words");
  access.set(file, "Users: Read");
  access.set(nested, "Users: Read");
  const outside = join(dir, "outside");
  mkdirSync(outside);
  const link = join(root, "link");
  symlinkSync(outside, link, "junction");
  const startup = privacy.checkPrivateTree(root);
  expect(startup.refused.map((r) => r.path)).toEqual(expect.arrayContaining([file, nested, link]));
  const look = privacy.lookPrivateTree(root);
  expect(look.open).toEqual(expect.arrayContaining([file, nested]));
  expect(look.foreign).toContain(link);
  expect(look.exposed).toBeNull();
  expect(readFileSync(file, "utf8")).toBe("private words");
});
