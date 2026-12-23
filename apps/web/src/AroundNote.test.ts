import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AroundNote } from "./AroundNote.tsx";
import { call } from "./api.ts";

const hooks = vi.hoisted(() => ({
  dependencies: undefined as readonly unknown[] | undefined,
  stop: undefined as (() => void) | undefined,
}));
vi.mock("react", () => ({
  useState: (initial?: unknown) => [initial, vi.fn()],
  useEffect: (effect: () => (() => void) | undefined, dependencies: readonly unknown[]) => {
    if (hooks.dependencies?.every((value, i) => Object.is(value, dependencies[i]))) return;
    hooks.stop?.();
    hooks.dependencies = dependencies;
    hooks.stop = effect();
  },
}));
vi.mock("./api.ts", () => ({
  call: vi.fn().mockResolvedValue({ note: { path: "After.md", title: "After" }, notes: [] }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  hooks.dependencies = undefined;
  hooks.stop = undefined;
});
afterEach(() => {
  hooks.stop?.();
  vi.useRealTimers();
});

describe("Around this note during a move", () => {
  test("rechecks the current hold before a delayed read, even without another render", async () => {
    let moving = false;
    AroundNote({ path: "Before.md", version: 0, held: false, moving: () => moving });
    moving = true;
    await vi.runAllTimersAsync();
    expect(call).not.toHaveBeenCalled();
  });

  test("entering a hold cancels the pending read and releasing it reads the new path", async () => {
    const moving = () => false;
    AroundNote({ path: "Before.md", version: 0, held: false, moving });
    AroundNote({ path: "Before.md", version: 0, held: true, moving });
    await vi.runAllTimersAsync();
    expect(call).not.toHaveBeenCalled();
    AroundNote({ path: "After.md", version: 0, held: false, moving });
    await vi.runAllTimersAsync();
    expect(call).toHaveBeenCalledExactlyOnceWith("graph around", { note: "After.md", depth: 1 });
  });
});
