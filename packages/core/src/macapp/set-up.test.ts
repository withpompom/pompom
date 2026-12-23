// Pompom's app for Finder set up from Desk's open button (bug 3, 25 November 2026): a press starts
// the build once at a time, or asks macOS for Apple's tools at most once a minute, and never waits.
import { afterEach, describe, expect, it } from "vitest";
import {
  INSTALLER_ASKED_EVERY_MS,
  resetSetUp,
  SETTING_UP,
  type SetUpParts,
  settingUp,
  setUpAppForFinder,
  TOOLS_ASKED,
  TRYING_AGAIN,
} from "./set-up.ts";

afterEach(() => resetSetUp());

function parts(o: Partial<SetUpParts> = {}) {
  const seen = { builds: 0, asked: 0 };
  let finish: (ok: boolean) => void = () => {};
  const p: SetUpParts = {
    tools: () => true,
    build: () => {
      seen.builds++;
      return new Promise<void>((resolve, reject) => {
        finish = (ok) => (ok ? resolve() : reject(new Error("swiftc did not finish")));
      });
    },
    askForTools: () => {
      seen.asked++;
    },
    failure: () => undefined,
    now: () => 0,
    ...o,
  };
  return { p, seen, finish: (ok: boolean) => finish(ok) };
}

const settled = () => new Promise((r) => setTimeout(r, 0));

describe("Pompom's app for Finder set up at a press (bug 3, 25 November 2026)", () => {
  it("with Apple's tools: starts the build, once at a time, and says so without waiting", async () => {
    const { p, seen, finish } = parts();
    expect(await setUpAppForFinder(p)).toBe(SETTING_UP);
    expect(settingUp()).toBe(true);
    // A second press while it builds starts nothing more.
    expect(await setUpAppForFinder(p)).toBe(SETTING_UP);
    expect(seen.builds).toBe(1);
    // A build that fails is quiet here (kept beside the stamp); the next press tries again.
    finish(false);
    await settled();
    expect(settingUp()).toBe(false);
    expect(await setUpAppForFinder(p)).toBe(SETTING_UP);
    expect(seen.builds).toBe(2);
    expect(seen.asked).toBe(0);
  });

  it("says plainly that the last try did not work, never the failure's own words", async () => {
    const { p } = parts({
      failure: () => ({
        version: 4,
        at: 0,
        message: "Apple's command-line tools are needed: run xcode-select --install.",
      }),
    });
    const words = await setUpAppForFinder(p);
    expect(words).toBe(`${SETTING_UP} ${TRYING_AGAIN}`);
    expect(words).not.toMatch(/xcode-select|swiftc|\//);
  });

  it("without Apple's tools: asks macOS for their installer, at most once a minute, and builds nothing", async () => {
    let now = 1_000_000;
    const { p, seen } = parts({ tools: () => false, now: () => now });
    expect(await setUpAppForFinder(p)).toBe(TOOLS_ASKED);
    expect(await setUpAppForFinder(p)).toBe(TOOLS_ASKED);
    expect(seen.asked).toBe(1);
    now += INSTALLER_ASKED_EVERY_MS;
    expect(await setUpAppForFinder(p)).toBe(TOOLS_ASKED);
    expect(seen.asked).toBe(2);
    expect(seen.builds).toBe(0);
    expect(settingUp()).toBe(false);
  });

  it("never names the terminal or a command to type", () => {
    for (const words of [SETTING_UP, TOOLS_ASKED, TRYING_AGAIN])
      expect(words).not.toMatch(/terminal|Terminal|pompom |xcode-select/);
  });
  it("two presses while the tools are asked about start one build", async () => {
    let answer: (yes: boolean) => void = () => {};
    const { p, seen } = parts({ tools: () => new Promise<boolean>((r) => (answer = r)) });
    const first = setUpAppForFinder(p);
    const second = setUpAppForFinder({ ...p, tools: () => true });
    expect(await second).toBe(SETTING_UP);
    answer(true);
    expect(await first).toBe(SETTING_UP);
    expect(seen.builds).toBe(1);
  });
});
