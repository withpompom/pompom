// The leave guard is asked from the screen shown, not from the address (Codex's review of
// rail-leave-guard, 7 December 2026): while a move from Today waits for its save, the address is
// already the next note's, and a second move to today's own note on the Note screen must not be
// judged as if the Note screen were shown, which would let Today's editor close mid-save.

import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Route = typeof import("./route.ts");
let route: Route;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("location", { hash: "#/" });
  vi.stubGlobal("history", { state: null, replaceState() {}, back() {}, go() {} });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  });
  route = await import("./route.ts");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test("a move asked while another waits is judged from the screen shown", async () => {
  route.markShown("#/");
  // A move to another note is waiting for Today's save: the address already says so.
  location.hash = "#/note/Other.md";
  const asked: { to: string; from: string }[] = [];
  route.guardLeaving((to, from) => {
    asked.push({ to: to.screen, from: from.screen });
    return true;
  });
  await route.leaveTo("#/note/Daily/2031-05-06.md");
  expect(asked).toEqual([{ to: "note", from: "home" }]);
});

test("before any screen is marked, the address is what is shown", async () => {
  location.hash = "#/note/A.md";
  const asked: string[] = [];
  route.guardLeaving((_to, from) => {
    asked.push(from.screen);
    return true;
  });
  await route.leaveTo("#/note/B.md");
  expect(asked).toEqual(["note"]);
});

test("leaving for the address already in the bar leaves no approval for a later change to it", async () => {
  route.markShown("#/");
  // A move to the note waits on the router (Back, a link): its address is in the bar already.
  location.hash = "#/note/Daily/2031-05-06.md";
  route.guardLeaving(() => true);
  // The same link again: no change of address follows, so nothing would use an approval up.
  expect(await route.leaveTo("#/note/Daily/2031-05-06.md")).toBe(true);
  // A later change to that very address is asked about afresh.
  expect(route.takeApproved("#/note/Daily/2031-05-06.md")).toBe(false);
});
