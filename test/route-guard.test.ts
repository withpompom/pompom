// fetchedJson and fetched (test/shared/route-guard.ts): a route handler answers nothing when its
// page has gone, and otherwise aborts the request and says why, never a silent wait (Stream C,
// 3 December 2026).
import type { Route } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetched, fetchedJson, fulfilled, takeRouteFailures } from "./shared/route-guard.ts";

function fakeRoute(o: {
  fetch?: () => Promise<unknown>;
  fulfill?: () => Promise<void>;
  closed?: boolean;
}) {
  const abort = vi.fn(async () => undefined);
  const route = {
    fetch: o.fetch ?? (async () => undefined),
    fulfill: o.fulfill ?? (async () => undefined),
    abort,
    request: () => ({
      url: () => "http://pompom.localhost/api/margin",
      frame: () => ({ page: () => ({ isClosed: () => o.closed ?? false }) }),
    }),
  } as unknown as Route;
  return { route, abort };
}

const answer = (json: () => Promise<unknown>) => ({ json, status: () => 200 });

afterEach(() => {
  vi.restoreAllMocks();
  takeRouteFailures();
});

describe("a route handler's fetch", () => {
  it("gives the answer and its JSON when all goes well", async () => {
    const { route, abort } = fakeRoute({ fetch: async () => answer(async () => ({ a: 1 })) });
    expect((await fetchedJson(route))?.json).toEqual({ a: 1 });
    expect(abort).not.toHaveBeenCalled();
  });

  it.each([
    "route.fetch: Request context disposed.",
    "Target page, context or browser has been closed",
  ])("answers nothing, silently, when the page has gone (%s)", async (message) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { route, abort } = fakeRoute({ fetch: async () => Promise.reject(new Error(message)) });
    expect(await fetchedJson(route)).toBeNull();
    expect(await fetched(route)).toBeNull();
    expect(abort).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("answers nothing when its page is closed, whatever the error says", async () => {
    const { route, abort } = fakeRoute({
      fetch: async () => answer(async () => Promise.reject(new Error("socket hang up"))),
      closed: true,
    });
    expect(await fetchedJson(route)).toBeNull();
    expect(abort).not.toHaveBeenCalled();
  });

  it("takes a reset connection as the page gone only once the page is closed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const closed = fakeRoute({
      fetch: async () => Promise.reject(new Error("read ECONNRESET")),
      closed: true,
    });
    expect(await fetched(closed.route)).toBeNull();
    expect(closed.abort).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    // The page still open: Pompom's own test server went, which the test must show.
    const open = fakeRoute({ fetch: async () => Promise.reject(new Error("read ECONNRESET")) });
    expect(await fetched(open.route)).toBeNull();
    expect(open.abort).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "A routed request failed: http://pompom.localhost/api/margin: read ECONNRESET",
    );
  });

  it("aborts the request and says why on any other error, of the fetch or of its body", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = fakeRoute({ fetch: async () => Promise.reject(new Error("Invalid URL")) });
    expect(await fetched(broken.route)).toBeNull();
    expect(broken.abort).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "A routed request failed: http://pompom.localhost/api/margin: Invalid URL",
    );
    const unparsable = fakeRoute({
      fetch: async () => answer(async () => Promise.reject(new SyntaxError("Unexpected token <"))),
    });
    expect(await fetchedJson(unparsable.route)).toBeNull();
    expect(unparsable.abort).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenLastCalledWith(
      "A routed request failed: http://pompom.localhost/api/margin: Unexpected token <",
    );
  });
});

// Stream C's review of e-route-guard-2, 3 December 2026.
describe("a route handler's answer, and what failed", () => {
  it("answers nothing, silently, when fulfil rejects because the page went first", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { route, abort } = fakeRoute({
      fulfill: async () =>
        Promise.reject(new Error("Target page, context or browser has been closed")),
    });
    await expect(fulfilled(route, { status: 200 })).resolves.toBeUndefined();
    expect(abort).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(takeRouteFailures()).toEqual([]);
  });

  it("answers nothing, silently, when the request was already answered after its handler was let go", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // The page still open: unrouteAll({ behavior: "ignoreErrors" }) let the handler go and
    // Playwright passed the request on before the handler's own answer (8 December 2026).
    const { route, abort } = fakeRoute({
      fulfill: async () => Promise.reject(new Error("route.fulfill: Route is already handled!")),
    });
    await expect(fulfilled(route, { status: 200 })).resolves.toBeUndefined();
    expect(abort).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(takeRouteFailures()).toEqual([]);
  });

  it("keeps each failure with the page still open for the test's afterEach, and gives each once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchFails = fakeRoute({ fetch: async () => Promise.reject(new Error("Invalid URL")) });
    await fetched(fetchFails.route);
    const fulfilFails = fakeRoute({ fulfill: async () => Promise.reject(new Error("bad header")) });
    await fulfilled(fulfilFails.route, { status: 200 });
    expect(takeRouteFailures()).toEqual([
      "A routed request failed: http://pompom.localhost/api/margin: Invalid URL",
      "A routed request failed: http://pompom.localhost/api/margin: bad header",
    ]);
    expect(takeRouteFailures()).toEqual([]);
  });
});
