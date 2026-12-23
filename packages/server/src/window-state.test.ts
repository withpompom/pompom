// Dock step 3.8: only this test's machine folder, never a vault or this Mac's own settings.
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOW_STATE_EVENT, WINDOW_STATES } from "@pompom/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WINDOW_STATE_MAX, WindowStateStore } from "./window-state.ts";

let dir: string;
let file: string;
const state = { x: -1200, y: 40, width: 1100, height: 760, zoom: 1.25, screen: "display-a" };
const document = { version: 1, slots: { 0: state } };
const stores: WindowStateStore[] = [];
function store() {
  const s = new WindowStateStore(dir);
  stores.push(s);
  return s;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-window-state-"));
  file = join(dir, "window-state.json");
});
afterEach(() => {
  for (const s of stores.splice(0)) s.flush();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

test("keeps three slots across a restart, with no display id required", () => {
  const s = store();
  expect(s.snapshot()).toEqual({ version: 1, slots: {} });
  expect(s.fields(0)).toEqual({ slot: 0 });
  for (const slot of [0, 1, 2] as const) {
    const { screen: _, ...plain } = state;
    expect(s.update({ slot, ...plain, x: slot * 100 })).toBe(true);
  }
  const restarted = store();
  expect(restarted.snapshot()).toEqual(s.snapshot());
  expect(Object.keys(restarted.snapshot().slots)).toEqual(["0", "1", "2"]);
  expect(restarted.fields(2)).toEqual({ slot: 2, state: s.snapshot().slots[2] });
  const snapshot = restarted.snapshot();
  if (snapshot.slots[0]) snapshot.slots[0].zoom = 3;
  expect(restarted.snapshot().slots[0]?.zoom).toBe(1.25);
});

test.each([
  ["invalid JSON", "{"],
  ["null", "null"],
  ["another version", JSON.stringify({ ...document, version: 2 })],
  ["unknown root field", JSON.stringify({ ...document, note: "private" })],
  ["an array of slots", JSON.stringify({ version: 1, slots: [state] })],
  ["a fourth slot", JSON.stringify({ version: 1, slots: { 3: state } })],
  ["another slot name", JSON.stringify({ version: 1, slots: { "01": state } })],
  ["a fractional frame", JSON.stringify({ version: 1, slots: { 0: { ...state, x: 0.5 } } })],
  ["a partial state", JSON.stringify({ version: 1, slots: { 0: { zoom: 1 } } })],
  ["a bad slot among good ones", JSON.stringify({ version: 1, slots: { 0: state, 1: {} } })],
  ["an oversized file", `${JSON.stringify(document)}${" ".repeat(WINDOW_STATE_MAX)}`],
  ["bad UTF-8", Buffer.concat([Buffer.from(JSON.stringify(document)), Buffer.from([0xff])])],
])("ignores %s as absent", (_, bytes) => {
  writeFileSync(file, bytes);
  expect(store().snapshot()).toEqual({ version: 1, slots: {} });
});

test("accepts the size limit itself, but refuses even one extra byte", () => {
  const json = JSON.stringify(document);
  writeFileSync(file, json.padEnd(WINDOW_STATE_MAX));
  expect(store().snapshot()).toEqual(document);
  writeFileSync(file, json.padEnd(WINDOW_STATE_MAX + 1));
  expect(store().snapshot()).toEqual({ version: 1, slots: {} });
});

test.each([
  { slot: -1 },
  { slot: 3 },
  { slot: 0.5 },
  { slot: true },
  { x: "1" },
  { x: true },
  { x: 0.1 },
  { x: Number.MAX_SAFE_INTEGER + 1 },
  { width: 0 },
  { width: -1 },
  { height: 0 },
  { height: Infinity },
  { zoom: 0.49 },
  { zoom: 3.01 },
  { zoom: NaN },
  { zoom: true },
  { screen: null },
  { screen: "" },
  { screen: "a".repeat(129) },
  { extra: 1 },
])("refuses a malformed update %j without writing it", (bad) => {
  const s = store();
  const fields = { slot: 0, ...state, ...bad };
  expect(WINDOW_STATE_EVENT.safeParse(fields).success).toBe(false);
  expect(s.update(fields)).toBe(false);
  expect(existsSync(file)).toBe(false);
});

test("keeps a new state in memory when an oversized file cannot safely be replaced", () => {
  const bytes = "x".repeat(WINDOW_STATE_MAX + 1);
  writeFileSync(file, bytes);
  const s = store();
  expect(() => s.update({ slot: 0, ...state })).not.toThrow();
  expect(() => s.flush()).not.toThrow();
  expect(s.fields(0)).toEqual({ slot: 0, state });
  expect(readFileSync(file, "utf8")).toBe(bytes);
});

test("the file and the event use the same state checks", () => {
  for (const zoom of [0.5, 3]) {
    const fields = { ...state, zoom };
    expect(WINDOW_STATE_EVENT.safeParse({ slot: 0, ...fields }).success).toBe(true);
    expect(WINDOW_STATES.safeParse({ version: 1, slots: { 0: fields } }).success).toBe(true);
  }
});

// Not on Windows: a file held open there cannot be replaced (the run there found the old state still
// on disk), and the store and the Dock app's window are a Mac's alone; to look at again if either
// ever runs on Windows.
test.skipIf(process.platform === "win32")(
  "writes a complete new file atomically with mode 0600; an open old file keeps its old bytes",
  () => {
    writeFileSync(file, JSON.stringify(document), { mode: 0o644 });
    const old = openSync(file, "r");
    try {
      const s = store();
      expect(s.update({ slot: 0, ...state, zoom: 2 })).toBe(true);
      expect(JSON.parse(readFileSync(old, "utf8"))).toEqual(document);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        version: 1,
        slots: { 0: { ...state, zoom: 2 } },
      });
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir)).toEqual(["window-state.json"]);
    } finally {
      closeSync(old);
    }
  },
);

test("coalesces each slot to one write a second, the last value winning, and flushes on close", () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const s = store();
  s.update({ slot: 0, ...state });
  const first = statSync(file).ino;
  for (let x = 1; x <= 50; x++) s.update({ slot: 0, ...state, x });
  vi.advanceTimersByTime(999);
  expect(statSync(file).ino).toBe(first);
  expect(JSON.parse(readFileSync(file, "utf8")).slots[0].x).toBe(state.x);
  vi.advanceTimersByTime(1);
  expect(JSON.parse(readFileSync(file, "utf8")).slots[0].x).toBe(50);
  s.update({ slot: 0, ...state, x: 51 });
  // Slot 1 may write at once, without writing slot 0's pending change early.
  s.update({ slot: 1, ...state, x: 100 });
  expect(JSON.parse(readFileSync(file, "utf8")).slots[0].x).toBe(50);
  expect(JSON.parse(readFileSync(file, "utf8")).slots[1].x).toBe(100);
  s.update({ slot: 1, ...state, x: 101 });
  s.flush(0);
  expect(JSON.parse(readFileSync(file, "utf8")).slots[0].x).toBe(51);
  expect(JSON.parse(readFileSync(file, "utf8")).slots[1].x).toBe(100);
  s.flush();
  expect(store().snapshot().slots[1]?.x).toBe(101);
  expect(vi.getTimerCount()).toBe(0);
});

test("re-reads before writing, preserving another slot changed since it was opened", () => {
  const s = store();
  writeFileSync(file, JSON.stringify({ version: 1, slots: { 2: state } }));
  s.update({ slot: 0, ...state, zoom: 2 });
  expect(store().snapshot()).toEqual({ version: 1, slots: { 0: { ...state, zoom: 2 }, 2: state } });
});

test("bad readable JSON can be replaced; a directory in its place never throws", () => {
  writeFileSync(file, "{");
  const s = store();
  s.update({ slot: 0, ...state });
  expect(store().snapshot()).toEqual(document);
  rmSync(file);
  mkdirSync(file);
  const blocked = store();
  expect(blocked.snapshot()).toEqual({ version: 1, slots: {} });
  expect(() => blocked.update({ slot: 0, ...state })).not.toThrow();
  expect(() => blocked.flush()).not.toThrow();
  expect(blocked.fields(0)).toEqual({ slot: 0, state });
});

test.skipIf(process.platform === "win32")(
  "ignores an unreadable file and never follows a symbolic link",
  () => {
    writeFileSync(file, JSON.stringify(document));
    chmodSync(file, 0);
    try {
      if (process.getuid?.() !== 0) expect(store().snapshot()).toEqual({ version: 1, slots: {} });
    } finally {
      chmodSync(file, 0o600);
    }
    const elsewhere = join(dir, "elsewhere.json");
    writeFileSync(elsewhere, JSON.stringify(document));
    rmSync(file);
    symlinkSync(elsewhere, file);
    const linked = store();
    expect(linked.snapshot()).toEqual({ version: 1, slots: {} });
    linked.update({ slot: 0, ...state, zoom: 3 });
    linked.flush();
    expect(JSON.parse(readFileSync(elsewhere, "utf8"))).toEqual(document);
  },
);
