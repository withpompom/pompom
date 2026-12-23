import { expect, test } from "vitest";
import { CONTENT_LIMIT } from "../capture/queue.ts";
import {
  checkAnswer,
  checkEvent,
  encodeFrame,
  FrameError,
  FrameReader,
  MAX_FRAME,
  MOST_WINDOW_ID,
  STAGE_LIMIT,
} from "./frames.ts";

test("frames come out whole, however the bytes are split", () => {
  const a = encodeFrame({ v: 1, id: 1, op: "choose-path", fields: { message: "文件 “x.md”" } });
  const b = encodeFrame({ v: 1, id: 2, ok: true, fields: {} });
  const all = Buffer.concat([a, b]);
  const reader = new FrameReader();
  const out: unknown[] = [];
  for (let i = 0; i < all.length; i += 3) out.push(...reader.push(all.subarray(i, i + 3)));
  expect(out).toEqual([
    { v: 1, id: 1, op: "choose-path", fields: { message: "文件 “x.md”" } },
    { v: 1, id: 2, ok: true, fields: {} },
  ]);
});

test("too large, not JSON, or not an answer is refused", () => {
  expect(() =>
    encodeFrame({ v: 1, id: 1, op: "notify", fields: { x: "a".repeat(MAX_FRAME) } }),
  ).toThrow(FrameError);
  const big = Buffer.alloc(4);
  big.writeUInt32BE(MAX_FRAME + 1);
  expect(() => new FrameReader().push(big)).toThrow(FrameError);
  const bad = Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from("{x}")]);
  expect(() => new FrameReader().push(bad)).toThrow(FrameError);
  for (const x of [
    null,
    [],
    { v: 2, id: 1, ok: true, fields: {} },
    { v: 1, id: "1", ok: true, fields: {} },
    { v: 1, id: 1, ok: "yes", fields: {} },
  ])
    expect(() => checkAnswer(x)).toThrow(FrameError);
  expect(checkAnswer({ v: 1, id: 7, ok: false, fields: {} }).id).toBe(7);
});

// A click in a window's note text (docs/dock-step3-plan.md, 3.2, option b): the copy names its
// window and the address, nothing else, and anything else is not an event the server reads.
test("a link-asked event is a window this copy could number and one address, and nothing else", () => {
  const ev = (fields: Record<string, unknown>) => ({ v: 1, ev: "link-asked", fields });
  expect(checkEvent(ev({ window: 1, url: "https://example.com/a", ask: 1 })).ev).toBe("link-asked");
  for (const bad of [
    {},
    { window: 0, url: "https://example.com/a", ask: 1 },
    { window: 1.5, url: "https://example.com/a", ask: 1 },
    { window: MOST_WINDOW_ID + 1, url: "https://example.com/a", ask: 1 },
    { window: "1", url: "https://example.com/a", ask: 1 },
    { window: 1, url: "", ask: 1 },
    { window: 1, url: "x".repeat(4097), ask: 1 },
    { window: 1, url: 7, ask: 1 },
    { window: 1, url: "https://example.com/a", ask: 1, path: "A.md" },
    { window: 1, url: "https://example.com/a" },
    { window: 1, url: "https://example.com/a", ask: 0 },
    { window: 1, url: "https://example.com/a", ask: 2.5 },
  ])
    expect(() => checkEvent(ev(bad))).toThrow(FrameError);
});

// A file dropped on the Dock tile (docs/dock-steps4-6-plan.md, 4.2): room asked for, the file told
// by its length and digest, or given up; a path only with the ask, and nothing past capture's limit.
test("the staging events carry an ask, an id, a length and a digest, the ask where it lies, nothing else", () => {
  expect(STAGE_LIMIT).toBe(CONTENT_LIMIT);
  const ev = (name: string, fields: Record<string, unknown>) => ({ v: 1, ev: name, fields });
  const id = "0123456789abcdef0123456789abcdef";
  const sha = "a".repeat(64);
  expect(checkEvent(ev("stage-ask", { ask: 1, size: STAGE_LIMIT, name: "a.pdf" })).ev).toBe(
    "stage-ask",
  );
  // Where the file lies comes with the ask, whole, for core to judge its place (rule 8).
  expect(
    checkEvent(
      ev("stage-ask", {
        ask: 1,
        size: 1,
        name: "a.pdf",
        path: "/Users/x/a.pdf",
        held: "/Users/x/a.pdf",
        dev: 16777232,
        ino: 9,
      }),
    ).ev,
  ).toBe("stage-ask");
  expect(checkEvent(ev("staged", { id, length: 0, sha256: sha })).ev).toBe("staged");
  expect(checkEvent(ev("stage-dropped", { id, reason: "grew" })).ev).toBe("stage-dropped");
  for (const [name, bad] of [
    ["stage-ask", { ask: 1, size: STAGE_LIMIT + 1, name: "a.pdf" }],
    ["stage-ask", { ask: 0, size: 1, name: "a.pdf" }],
    ["stage-ask", { ask: 1, size: 1, name: "" }],
    ["stage-ask", { ask: 1, size: 1, name: "é".repeat(128) }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: "/Users/x/a.pdf" }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", dev: 1, ino: 2 }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: "/x/a.pdf", dev: 1, ino: 2 }],
    [
      "stage-ask",
      { ask: 1, size: 1, name: "a.pdf", path: "/x/a.pdf", held: "y/a.pdf", dev: 1, ino: 2 },
    ],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: "x/a.pdf", dev: 1, ino: 2 }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: "/x/a\0.pdf", dev: 1, ino: 2 }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: `/${"a".repeat(4096)}`, dev: 1, ino: 2 }],
    ["stage-ask", { ask: 1, size: 1, name: "a.pdf", path: "/x/a.pdf", dev: 1, ino: -2 }],
    ["staged", { id: "../../a", length: 1, sha256: sha }],
    ["staged", { id: id.toUpperCase(), length: 1, sha256: sha }],
    ["staged", { id, length: -1, sha256: sha }],
    ["staged", { id, length: 1, sha256: "a".repeat(63) }],
    ["staged", { id, length: 1, sha256: sha, kind: "pdf" }],
    ["stage-dropped", { id, reason: "anything" }],
  ] as const)
    expect(() => checkEvent(ev(name, bad))).toThrow(FrameError);
});

// One drop told once its captures are answered (docs/dock-steps4-6-plan.md, 4.4): counts, a plain
// refusal word and two flags, never a name or a path.
test("a drop's event carries counts, one plain word and two flags, and nothing else", () => {
  const ev = (fields: Record<string, unknown>) => ({ v: 1, ev: "dropped", fields });
  const ok = { captured: 2, opened: false, windowOpen: true };
  expect(checkEvent(ev(ok)).ev).toBe("dropped");
  expect(checkEvent(ev({ ...ok, refused: "too-large" })).ev).toBe("dropped");
  expect(checkEvent(ev({ ...ok, drop: 3 })).ev).toBe("dropped");
  for (const bad of [
    { ...ok, captured: -1 },
    { ...ok, captured: 51 },
    { ...ok, captured: 1.5 },
    { ...ok, refused: "Too Large" },
    { ...ok, refused: "/Users/x/a.pdf" },
    { ...ok, refused: "a".repeat(33) },
    { ...ok, opened: "yes" },
    { captured: 1, opened: false },
    { ...ok, name: "a.pdf" },
    { ...ok, drop: 0 },
    { ...ok, drop: "3" },
  ])
    expect(() => checkEvent(ev(bad))).toThrow(FrameError);
});

// A copy says its own code's hash as it is ready, so one from before an update is told apart
// (docs/dock-steps4-6-plan.md, 6.2): a code directory hash in lower-case hex, or nothing; a field a
// later copy adds is ignored, never refused (4.6).
test("ready carries the copy's code hash or nothing, and a later field is ignored", () => {
  const ev = (fields: Record<string, unknown>) => ({ v: 1, ev: "ready", fields });
  expect(checkEvent(ev({})).ev).toBe("ready");
  expect(checkEvent(ev({ code: "0123456789abcdef0123456789abcdef01234567" })).ev).toBe("ready");
  expect(checkEvent(ev({ code: "a".repeat(40), later: 1 })).ev).toBe("ready");
  for (const bad of [
    { code: "A".repeat(40) },
    { code: "a".repeat(64) },
    { code: "a".repeat(39) },
    { code: 5 },
  ])
    expect(() => checkEvent(ev(bad))).toThrow(FrameError);
});
