// On Linux the file dialog is found at once and the default app only once Pompom's desktop entry is
// there (docs/markdown-reader-step4-plan.md, part 3): looked for again at most every 10 seconds.
import { afterEach, expect, test, vi } from "vitest";
import type { Chooser } from "../opened/choose.ts";
import type { DefaultApps } from "../opened/default-app.ts";
import { withOpenParts } from "./open.ts";

vi.mock("../platform/platform.ts", async (original) => {
  const m = await original<typeof import("../platform/platform.ts")>();
  return { ...m, platform: () => m.platformFor("linux") };
});

afterEach(() => vi.useRealTimers());

test("the default app is looked for at most every 10 seconds until found, the dialog kept", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let looks = 0;
  let entry = false;
  const apps = {} as DefaultApps;
  const find = () => {
    looks++;
    const chooser: Chooser = async () => undefined;
    return { chooser, ...(entry ? { defaultApps: apps } : {}) };
  };
  const o = withOpenParts({}, ["chooser", "defaultApps"], undefined, find) as {
    chooser?: Chooser;
    defaultApps?: DefaultApps;
  };
  const chooser = o.chooser;
  expect(o.defaultApps).toBeUndefined();
  // Many reads, as each command makes: no new look within 10 seconds.
  for (let i = 0; i < 20; i++) void o.defaultApps;
  expect(looks).toBe(1);
  entry = true;
  vi.advanceTimersByTime(9_000);
  expect(o.defaultApps).toBeUndefined();
  vi.advanceTimersByTime(1_500);
  expect(o.defaultApps).toBe(apps);
  expect(looks).toBe(2);
  // Found: kept, with the same dialog, and never looked for again.
  expect(o.chooser).toBe(chooser);
  vi.advanceTimersByTime(60_000);
  void o.defaultApps;
  expect(looks).toBe(2);
});
