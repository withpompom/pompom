// Pompom's own change of address, asked through the leaving guard (`leaveTo` with `inPlace`): drawn in
// place however long the guard takes over a save, and marked only once it lets the page go. Driven
// through the router itself (`useRoute`), React's two hooks standing still.

import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Route = typeof import("./route.ts");
let route: Route;
/** The screens drawn, and the moves a page behind its server loaded afresh instead. */
let drawn: string[];
let loaded: string[];
/** The change of address is heard. */
const tick = () => vi.advanceTimersByTimeAsync(1);

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  drawn = [];
  loaded = [];
  const heard = new Set<() => void>();
  let hash = "#/note/A.md";
  let state: unknown = null;
  vi.stubGlobal("window", {
    addEventListener: (kind: string, f: () => void) => kind === "hashchange" && heard.add(f),
    removeEventListener: (_kind: string, f: () => void) => heard.delete(f),
  });
  vi.stubGlobal("location", {
    get hash() {
      return hash;
    },
    set hash(to: string) {
      if (to === hash) return;
      hash = to;
      state = null;
      // As the browser sends it: after the turn that changed the address.
      setTimeout(() => {
        for (const f of heard) f();
      }, 0);
    },
  });
  vi.stubGlobal("history", {
    get state() {
      return state;
    },
    replaceState: (to: unknown) => {
      state = to;
    },
    back() {},
    go() {},
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.doMock("react", () => ({
    useState: (first: unknown) => [
      typeof first === "function" ? first() : first,
      (to: { path?: string }) => drawn.push(to.path ?? ""),
    ],
    useEffect: (run: () => void) => run(),
  }));
  route = await import("./route.ts");
  // A page behind its server: every move that counts is loaded afresh, unless made in place.
  route.loadOnMove(() => loaded.push(location.hash) > 0);
  route.useRoute();
});
afterEach(() => {
  vi.doUnmock("react");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const B = "#/note/B.md";

test("a save slower than the mark: Pompom's own move is still drawn in place", async () => {
  // The save takes five seconds; asked again once it is in, the guard answers at once.
  let asked = 0;
  route.guardLeaving(() => (asked++ ? true : new Promise((r) => setTimeout(() => r(true), 5000))));
  const gone = route.leaveTo(B, { inPlace: true });
  await vi.advanceTimersByTimeAsync(4999);
  expect(location.hash).toBe("#/note/A.md");
  await vi.advanceTimersByTimeAsync(1);
  expect(await gone).toBe(true);
  await tick();
  expect(drawn).toEqual(["B.md"]);
  expect(loaded).toEqual([]);
});

test("the user's own move, through the same guard, loads afresh", async () => {
  route.guardLeaving(() => true);
  await route.leaveTo(B);
  await tick();
  expect(loaded).toEqual([B]);
  expect(drawn).toEqual([]);
});

test("a leave refused leaves no mark: your own move there just after loads afresh", async () => {
  route.guardLeaving(async () => false);
  expect(await route.leaveTo(B, { inPlace: true })).toBe(false);
  route.guardLeaving(() => true);
  location.hash = B;
  await tick();
  expect(loaded).toEqual([B]);
});
