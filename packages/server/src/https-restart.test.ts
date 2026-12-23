import { afterEach, expect, it, vi } from "vitest";
import { HttpsRestartGate } from "./https-restart.ts";

afterEach(() => vi.useRealTimers());
it("holds new commands after the quiet check, renews through a prompt and releases only its own hold", () => {
  vi.useFakeTimers();
  let busy = true;
  const gate = new HttpsRestartGate(() => busy);
  expect(gate.hold()).toBeNull();
  expect(gate.held).toBe(false);
  busy = false;
  const token = gate.hold();
  expect(typeof token).toBe("string");
  expect(gate.held).toBe(true);
  expect(gate.hold()).toBeNull();
  gate.release("another terminal");
  expect(gate.held).toBe(true);
  vi.advanceTimersByTime(20_000);
  expect(gate.hold(token)).toBe(token);
  vi.advanceTimersByTime(20_000);
  expect(gate.held).toBe(true);
  gate.release(token);
  expect(gate.held).toBe(false);
  gate.hold();
  vi.advanceTimersByTime(30_001);
  expect(gate.held).toBe(false);
});
