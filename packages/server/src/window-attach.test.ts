// The window copy's re-attach token (docs/dock-step2-plan.md, 2.6): the hashes in the cache, their
// rotation across a crash at each point, and each hash used once by a server.
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AttachTokens, newCopyId } from "./window-attach.ts";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-attach-"));
  file = join(dir, "window-attach.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A new server reading the same cache. */
const server = () => new AttachTokens(file);
const copy = newCopyId();

test("a fresh copy's token is redeemed once by a server, and again by the next server", () => {
  const first = server();
  expect(first.held()).toBe(false);
  const token = first.issue(copy, 3);
  expect(first.held()).toBe(true);
  expect(first.generation()).toBe(3);
  // Only the hash is kept, in a file only this person can read.
  expect(readFileSync(file, "utf8")).not.toContain(token);
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  const next = server();
  expect(next.redeem(token)).toMatchObject({ copy, generation: 3 });
  // Used once by this server: a second attach with it is refused.
  expect(next.redeem(token)).toBeUndefined();
  // A redeemed token whose copy was not adopted may be tried again.
  next.unredeem();
  expect(next.redeem(token)).toMatchObject({ copy, generation: 3 });
});

test("a wrong or malformed token is refused", () => {
  const token = server().issue(copy, 1);
  const s = server();
  expect(s.redeem(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeUndefined();
  expect(s.redeem("")).toBeUndefined();
  expect(s.redeem(`${token}x`)).toBeUndefined();
  expect(s.redeem(token)).toBeDefined();
});

test("a crash at each point of a rotation leaves the copy a token the cache accepts", () => {
  const old = server().issue(copy, 2);
  // Crashed before the new hash was written: the copy still holds the old one.
  const s1 = server();
  const r1 = s1.redeem(old);
  expect(r1).toBeDefined();
  // The new hash written beside the old, then a crash before the copy got it.
  const fresh = s1.issue(copy, 2, r1?.kept);
  expect(server().redeem(old)).toBeDefined();
  // Delivered, then a crash before the copy's acknowledgement: the new one works too.
  expect(server().redeem(fresh)).toBeDefined();
  // Acknowledged: the old one is refused for good, the new one works.
  s1.acknowledged(fresh);
  expect(server().redeem(old)).toBeUndefined();
  expect(server().redeem(fresh)).toBeDefined();
});

test("when either hash is used, the other goes with the next rotation", () => {
  const old = server().issue(copy, 2);
  const s = server();
  const fresh = s.issue(copy, 2, s.redeem(old)?.kept);
  // The copy got the new one and came back with it before acknowledging.
  const next = server();
  const r = next.redeem(fresh);
  next.issue(copy, 2, r?.kept);
  expect(server().redeem(old)).toBeUndefined();
  expect(server().redeem(fresh)).toBeDefined();
});

test("an acknowledgement of a token not the newest changes nothing", () => {
  const old = server().issue(copy, 2);
  const s = server();
  const fresh = s.issue(copy, 2, s.redeem(old)?.kept);
  s.acknowledged(old);
  expect(server().redeem(old)).toBeDefined();
  expect(server().redeem(fresh)).toBeDefined();
});

test("a corrupted or hand-written cache file holds nothing", () => {
  for (const text of [
    "not json",
    "[]",
    JSON.stringify({ copy, generation: 1, hashes: [] }),
    JSON.stringify({
      copy,
      generation: 1,
      hashes: ["a".repeat(64), "b".repeat(64), "c".repeat(64)],
    }),
    JSON.stringify({ copy, generation: 0, hashes: ["a".repeat(64)] }),
    JSON.stringify({ copy: "short", generation: 1, hashes: ["a".repeat(64)] }),
    JSON.stringify({ copy, generation: 1, hashes: ["A".repeat(64)] }),
    JSON.stringify({ copy, generation: 1, hashes: ["a".repeat(64)], more: 1 }),
  ]) {
    writeFileSync(file, text);
    expect(server().held(), text).toBe(false);
    expect(server().generation()).toBe(0);
  }
});

test("clearing for one generation leaves another's hashes", () => {
  const token = server().issue(copy, 5);
  server().clear(4);
  expect(server().redeem(token)).toBeDefined();
  server().clear(5);
  expect(server().held()).toBe(false);
  server().issue(copy, 6);
  server().clear();
  expect(server().held()).toBe(false);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a cache that cannot be changed is said, never thrown",
  () => {
    const token = server().issue(copy, 3);
    chmodSync(dir, 0o500);
    try {
      expect(server().clear()).toBe(false);
      const s = server();
      const fresh = s.issue.bind(s);
      expect(() => fresh(copy, 3, s.redeem(token)?.kept)).toThrow();
      expect(server().acknowledged(token)).toBe(false);
    } finally {
      chmodSync(dir, 0o700);
    }
  },
);
