// The page's one test for a window of its own (docs/dock-step3-plan.md, 3.5).
import { expect, test } from "vitest";
import { dockWindowAgent, ownWindow, WINDOW_APP_NAME } from "./ownWindow.ts";

const modes = (...on: string[]) => ({
  matchMedia: (q: string) => ({ matches: on.some((m) => q.includes(m)) }) as MediaQueryList,
});
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WEBKIT_VIEW =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

test("the Dock app's window is known by its name in the user agent", () => {
  expect(WINDOW_APP_NAME).toBe("PompomApp");
  expect(ownWindow(modes(), `${WEBKIT_VIEW} PompomApp/0.1.0-alpha.28`)).toBe(true);
  expect(ownWindow(modes(), `${WEBKIT_VIEW} PompomApp/0.1.0`)).toBe(true);
  expect(dockWindowAgent(`PompomApp/1.2.3 ${WEBKIT_VIEW}`)).toBe(true);
});

test("a browser tab is not its own window, whatever it looks like", () => {
  expect(ownWindow(modes(), SAFARI)).toBe(false);
  expect(ownWindow(modes(), CHROME)).toBe(false);
  expect(ownWindow(modes(), WEBKIT_VIEW)).toBe(false);
  // The name only as part of another word, or with no version, does not count.
  expect(ownWindow(modes(), `${SAFARI} NotPompomApp/1.0`)).toBe(false);
  expect(ownWindow(modes(), `${SAFARI} PompomApp/`)).toBe(false);
  expect(ownWindow(modes(), `${SAFARI} PompomApp`)).toBe(false);
});

test("an installed web app's window is its own, by either display mode", () => {
  expect(ownWindow(modes("standalone"), CHROME)).toBe(true);
  expect(ownWindow(modes("window-controls-overlay"), CHROME)).toBe(true);
  expect(ownWindow(modes("fullscreen"), CHROME)).toBe(false);
});

test("no window or a matchMedia that throws is a tab", () => {
  expect(ownWindow(undefined, SAFARI)).toBe(false);
  expect(
    ownWindow(
      {
        matchMedia: () => {
          throw new Error("no");
        },
      },
      SAFARI,
    ),
  ).toBe(false);
});
