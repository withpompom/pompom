// Files from the Dock already captured (docs/dock-steps4-6-plan.md, 4.3): the same file sent again
// within the reservation time is answered as taken, also by a server started again on the same cache,
// but only when the capture its entry names is real; only digests, times and the capture's id are
// kept, and the record is read without blocking or following a link, bounded.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { DockTaken, readSmall, TAKEN_FILE } from "./dock-taken.ts";
import { STAGE_HOLD_MS } from "./window-staging.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-dock-taken-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const file = (n: number) => ({
  sha256: n.toString(16).padStart(64, "0"),
  length: 10 + n,
  name: `File ${n}.pdf`,
});
const capture = (n: number) => `c${String(n).padStart(15, "0")}`;
/** The queue as it stands: these captures are there. */
const queueHas =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);
const all = () => true;

test("a file captured is answered as taken after, a failed one may be sent again", () => {
  const dir = mkdtempSync(join(work, "c-"));
  const t = new DockTaken({ dir });
  expect(t.claim(file(1), all)).toBe("capture");
  // The same file at once, while the first is being captured: never captured twice.
  expect(t.claim(file(1), all)).toBe("busy");
  t.done(file(1), capture(1));
  expect(t.claim(file(1), all)).toBe("taken");
  // The same digest with another length is another file; so is a copy under another name.
  expect(t.claim({ ...file(1), length: 99 }, all)).toBe("capture");
  t.done({ ...file(1), length: 99 }, undefined);
  expect(t.claim({ ...file(1), name: "File 1 copy.pdf" }, all)).toBe("capture");
  t.done({ ...file(1), name: "File 1 copy.pdf" }, undefined);
  expect(t.claim(file(2), all)).toBe("capture");
  t.done(file(2), undefined);
  expect(t.claim(file(2), all)).toBe("capture");
});

test("the same file dropped from another place is captured afresh, so core judges that place", () => {
  const dir = mkdtempSync(join(work, "c-"));
  const t = new DockTaken({ dir });
  const outside = {
    ...file(8),
    source: { path: "/Users/x/Desktop/a.txt", held: "/Users/x/Desktop/a.txt", dev: 1, ino: 5 },
  };
  const inPrivate = {
    ...file(8),
    source: {
      path: "/Users/x/Vault/Private/a.txt",
      held: "/Users/x/Vault/Private/a.txt",
      dev: 1,
      ino: 6,
    },
  };
  expect(t.claim(outside, all)).toBe("capture");
  t.done(outside, capture(8));
  expect(t.claim(outside, all)).toBe("taken");
  // The same name, length and bytes from a private place: never answered by the clear capture.
  expect(t.claim(inPrivate, all)).toBe("capture");
  t.done(inPrivate, undefined);
  // And never a path in the record.
  expect(readFileSync(join(dir, TAKEN_FILE), "utf8")).not.toContain("Desktop");
});

test("the record survives a restart: a new server on the same cache answers taken", () => {
  const dir = mkdtempSync(join(work, "c-"));
  const first = new DockTaken({ dir });
  expect(first.claim(file(3), all)).toBe("capture");
  first.done(file(3), capture(3));
  expect(new DockTaken({ dir }).claim(file(3), queueHas(capture(3)))).toBe("taken");
  // Digests, lengths, times and the capture's id only: never the name or the bytes.
  const raw = readFileSync(join(dir, TAKEN_FILE), "utf8");
  const kept = JSON.parse(raw) as object[];
  expect(kept).toHaveLength(1);
  expect(Object.keys(kept[0] ?? {}).sort()).toEqual(["at", "capture", "length", "named", "sha256"]);
  expect(raw).not.toContain("File 3");
});

test("an entry whose capture is not in the queue is not believed: a forged record drops no file (Codex)", () => {
  const dir = mkdtempSync(join(work, "c-"));
  const named = createHash("sha256")
    .update(JSON.stringify([file(7).name]))
    .digest("hex");
  // Well formed, naming this very file, now, and a capture that is not there.
  writeFileSync(
    join(dir, TAKEN_FILE),
    JSON.stringify([{ ...file(7), named, capture: capture(70), at: Date.now() }]),
  );
  const t = new DockTaken({ dir });
  let asked: [string, number] | undefined;
  expect(
    t.claim(file(7), (id, since) => {
      asked = [id, since];
      return false;
    }),
  ).toBe("capture");
  // Asked about the capture it names, since the reservation time began.
  expect(asked?.[0]).toBe(capture(70));
  expect(Date.now() - (asked?.[1] ?? 0)).toBeGreaterThanOrEqual(STAGE_HOLD_MS - 1000);
});

test("past the reservation time a file is captured again, and old entries are dropped", () => {
  const dir = mkdtempSync(join(work, "c-"));
  let now = 1_000_000;
  const t = new DockTaken({ dir, now: () => now });
  t.claim(file(4), all);
  t.done(file(4), capture(4));
  now += STAGE_HOLD_MS + 1;
  expect(t.claim(file(4), all)).toBe("capture");
  t.done(file(4), capture(41));
  t.claim(file(5), all);
  t.done(file(5), capture(5));
  const kept = JSON.parse(readFileSync(join(dir, TAKEN_FILE), "utf8")) as { length: number }[];
  expect(kept.map((k) => k.length)).toEqual([14, 15]);
});

test("a damaged, forged, oversized or FIFO record is read as nothing, never blocking", () => {
  const dir = mkdtempSync(join(work, "c-"));
  const t = new DockTaken({ dir });
  writeFileSync(join(dir, TAKEN_FILE), "not json");
  expect(t.claim(file(6), all)).toBe("capture");
  t.done(file(6), undefined);
  const named6 = createHash("sha256")
    .update(JSON.stringify([file(6).name]))
    .digest("hex");
  writeFileSync(
    join(dir, TAKEN_FILE),
    JSON.stringify([
      // A damaged digest; no name's digest; no capture; from the future.
      { sha256: "zz", length: 16, named: named6, capture: capture(6), at: Date.now() },
      { sha256: file(6).sha256, length: 16, capture: capture(6), at: Date.now() },
      { sha256: file(6).sha256, length: 16, named: named6, at: Date.now() },
      {
        sha256: file(6).sha256,
        length: 16,
        named: named6,
        capture: capture(6),
        at: Date.now() + 10 * 60_000,
      },
    ]),
  );
  expect(t.claim(file(6), all)).toBe("capture");
  t.done(file(6), undefined);
  // Larger than any record Pompom writes: not read at all.
  const real = { ...file(6), named: named6, capture: capture(6), at: Date.now() };
  writeFileSync(join(dir, TAKEN_FILE), JSON.stringify([real, ...Array(5000).fill(real)]));
  expect(t.claim(file(6), all)).toBe("capture");
  t.done(file(6), undefined);
  // A FIFO with no writer in its place: refused at once, never waited on (no FIFOs on Windows).
  if (process.platform === "win32") return;
  rmSync(join(dir, TAKEN_FILE));
  execFileSync("mkfifo", [join(dir, TAKEN_FILE)]);
  const start = Date.now();
  expect(t.claim(file(6), all)).toBe("capture");
  expect(Date.now() - start).toBeLessThan(1000);
  t.done(file(6), capture(6));
});

test("a capture's manifest the record points at is read the same safe way (Codex's second recheck)", () => {
  const dir = mkdtempSync(join(work, "m-"));
  const small = join(dir, "manifest.json");
  writeFileSync(small, "[]");
  expect(readSmall(small, 64)).toBe("[]");
  writeFileSync(small, "x".repeat(65));
  expect(readSmall(small, 64)).toBeUndefined();
  expect(readSmall(join(dir, "none.json"), 64)).toBeUndefined();
  if (process.platform === "win32") return;
  const fifo = join(dir, "fifo.json");
  execFileSync("mkfifo", [fifo]);
  const start = Date.now();
  expect(readSmall(fifo, 64)).toBeUndefined();
  expect(Date.now() - start).toBeLessThan(1000);
});
