import type { APIResponse, Route } from "playwright";

// Read by test/response-handlers.test.ts: the awaited calls in a browser test's route handler that
// reject once its page or context has gone. route.fetch rejects ("Request context disposed" or
// "read ECONNRESET"), and so does reading the fetched response's body. Either, unguarded, is an
// unhandled rejection that ends the whole stage (Linux, a-picture-select, 3 December 2026: the
// Living margin's /api/margin handlers). route.fulfill usually resolves when the page goes, but
// not when the browser's reply rejects before the close reaches Playwright (Playwright 1.63; Stream
// A hit it in 21be24b2e), so a handler that fetched answers through `fulfilled`. continue, fallback
// and abort race the close and resolve.

/** `.fetch(...)` with any receiver, and a body read of anything fetched. */
const RISKY = /\.fetch\(|await [\w.]+\.(?:json|text|body)\(\)/g;

/** Whether the statement starting at `lines[at]` (from column `from`) carries a .catch. */
function caught(lines: string[], at: number, from: number): boolean {
  for (let j = at; j < lines.length && j < at + 12; j++) {
    const l = j === at ? (lines[j] ?? "").slice(from) : (lines[j] ?? "");
    if (l.includes(".catch(")) return true;
    // The statement ends: a semicolon, or an arrow's body on one line closing its call.
    if (
      /;\s*(\/\/.*)?$/.test(l) ||
      (j > at && /^\s*[)}\]]/.test(l) && !/^\s*\)\s*\.catch\(/.test(l))
    )
      return false;
  }
  return false;
}

/** The lines of each handler, from the line it starts on to the line it ends on. */
function handlerSpans(lines: string[]): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const spanFrom = (i: number): [number, number] => {
    const indent = /^(\s*)/.exec(lines[i] ?? "")?.[1] ?? "";
    const first = lines[i] ?? "";
    // A whole call on one line: `page.route("x", (r) => r.fulfill({ status: 204 }));`
    if (/\);\s*(\/\/.*)?$/.test(first) && !/[{(,]\s*$/.test(first)) return [i, i];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j] ?? "";
      if (l.startsWith(`${indent}}`) || l.startsWith(`${indent})`)) return [i, j];
    }
    return [i, lines.length - 1];
  };
  lines.forEach((line, i) => {
    if (!/[\w)\]]\.route\(/.test(line) || /\.unroute\(/.test(line)) return;
    // A handler named, not written in the call: its own definition in the same file.
    const call = lines.slice(i, i + 4).join(" ");
    const named = /\.route\(\s*[^,]+,\s*([A-Za-z_$][\w$]*)\s*(?:,[^)]*)?\)/.exec(call)?.[1];
    if (named && !/^(async|function)$/.test(named)) {
      const def = lines.findIndex((l) =>
        new RegExp(`(?:const|let|function)\\s+${named}\\b.*(?:async|=>|\\()`).test(l),
      );
      if (def >= 0) spans.push(spanFrom(def));
      return;
    }
    spans.push(spanFrom(i));
  });
  return spans;
}

/** Each risky call in a route handler with no .catch of its own, as "line: text". */
export function unguardedInRoutes(source: string): string[] {
  const lines = source.split("\n");
  const found = new Set<string>();
  for (const [from, to] of handlerSpans(lines))
    for (let j = from; j <= to; j++) {
      const l = lines[j] ?? "";
      for (const m of l.matchAll(RISKY))
        if (!caught(lines, j, m.index ?? 0)) found.add(`${j + 1}: ${l.trim()}`);
    }
  return [...found].sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
}

/**
 * An error that says only that the page, its context or the browser went while it was asked. Not
 * "read ECONNRESET" by itself: with the page still open that is Pompom's own test server dying,
 * exactly what a test must show (Stream C); it counts as gone only once the page is closed.
 */
const GONE =
  /Request context disposed|Target page, context or browser has been closed|Target closed|has been disposed/;

/** Whether the request's page is closed, where the request has one (a worker's has none). */
function pageClosed(route: Route): boolean {
  try {
    return route.request().frame().page().isClosed();
  } catch {
    return false;
  }
}

/**
 * What a handler does when fetching or reading failed: nothing when the page has gone (the request
 * has no page left to answer; an unhandled rejection would end the whole stage), and otherwise
 * abort the request and say why with its address, so the test fails where it would have, never as
 * a silent wait (Stream C, 3 December 2026).
 */
async function failed(route: Route, e: unknown): Promise<null> {
  const message = e instanceof Error ? e.message : String(e);
  if (GONE.test(message) || pageClosed(route)) return null;
  const said = `A routed request failed: ${route.request().url()}: ${message}`;
  console.error(said);
  failures.push(said);
  await route.abort().catch(() => undefined);
  return null;
}

/**
 * Each routed request that failed with its page still open, kept until a test takes them: an error
 * that once was an unhandled rejection, failing the stage, now fails the test it happened in, in
 * each suite's afterEach (Stream C, 3 December 2026).
 */
const failures: string[] = [];

/** The routed requests that failed since last asked (see `failures`), and none kept. */
export function takeRouteFailures(): string[] {
  return failures.splice(0);
}

/**
 * Playwright's words when a request was answered already. A handler let go by
 * `unrouteAll({ behavior: "ignoreErrors" })` as its test ends answers after Playwright has passed
 * its request on; the request has its answer and nothing waits, so the guard lets it be, as
 * Playwright does for a handler that throws (A's a-empty-parent Mac run, 7 December 2026; Stream C,
 * 8 December). Only fulfil and continue say it (fetch never does). The cost: a test that answers one request
 * twice is no longer told, a test's own fault that leaves no request waiting.
 */
const HANDLED = /Route is already handled/;

/** A routed request answered: nothing when the page has gone or it was answered already, as `failed` says otherwise. */
export async function fulfilled(route: Route, options: Parameters<Route["fulfill"]>[0]) {
  await route.fulfill(options).catch((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    return HANDLED.test(message) ? undefined : failed(route, e);
  });
}

/** A routed request let through after a look at it: nothing when it was answered already, as `fulfilled`
 * (Linux, big-note-open, 17 December 2026: one unhandled rejection ended the unit stage unclean,
 * its tests green). */
export async function passedOn(route: Route) {
  await route.continue().catch((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    return HANDLED.test(message) ? undefined : failed(route, e);
  });
}

/** The real answer to a routed request, fetched; null when it could not be (see `failed`). */
export async function fetched(route: Route): Promise<APIResponse | null> {
  return await route.fetch().catch((e: unknown) => failed(route, e));
}

/**
 * The real answer to a routed request, fetched, and its body as JSON; null when either could not
 * be had (see `failed`), and the handler then answers nothing more.
 */
export async function fetchedJson<T = Record<string, unknown>>(
  route: Route,
): Promise<{ response: APIResponse; json: T } | null> {
  const response = await fetched(route);
  if (!response) return null;
  const gone = Symbol("gone");
  const json = await response.json().catch((e: unknown) => failed(route, e).then(() => gone));
  return json === gone ? null : { response, json: json as T };
}
