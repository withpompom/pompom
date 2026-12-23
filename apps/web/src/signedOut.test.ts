import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appRunning,
  askToOpenInApp,
  browserForSignIn,
  isSafariWebApp,
  signInCommand,
} from "./signedOut.ts";

describe("the signed-out page's command names the browser showing it", () => {
  it("Safari, Firefox and Edge by name; Chrome and the rest the default browser", () => {
    const safari =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
    const chrome =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
    const edge = `${chrome} Edg/141.0.0.0`;
    const firefox =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0";
    expect(signInCommand(safari)).toBe("pompom open --in safari");
    expect(signInCommand(firefox)).toBe("pompom open --in firefox");
    expect(signInCommand(edge)).toBe("pompom open --in edge");
    expect(signInCommand(chrome)).toBe("pompom open");
    expect(signInCommand("")).toBe("pompom open");
  });
});

describe("which browser the page asks Pompom to open (finding 7)", () => {
  const chrome =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
  const safari =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
  it("Brave by its own sign; Chrome only when Google Chrome is the one vendor named", () => {
    expect(browserForSignIn(chrome, { brave: true })).toBe("brave");
    expect(browserForSignIn(chrome, { brands: ["Not)A;Brand", "Chromium", "Google Chrome"] })).toBe(
      "chrome",
    );
    expect(signInCommand(chrome, { brands: ["Chromium", "Google Chrome"] })).toBe(
      "pompom open --in chrome",
    );
    // Vivaldi, Opera and others that look like Chrome go to the default browser.
    expect(browserForSignIn(chrome, { brands: ["Chromium", "Opera", "Not?A_Brand"] })).toBe(
      undefined,
    );
    expect(browserForSignIn(chrome, { brands: ["Chromium", "Google Chrome", "Vivaldi"] })).toBe(
      undefined,
    );
    expect(browserForSignIn(chrome, { brands: ["Chromium"] })).toBe(undefined);
    expect(browserForSignIn(chrome)).toBe(undefined);
  });
  it("Safari's Dock web app is told apart; Chrome's web app and a Safari tab are not", () => {
    expect(isSafariWebApp(safari, true)).toBe(true);
    expect(isSafariWebApp(safari, false)).toBe(false);
    expect(isSafariWebApp(chrome, true)).toBe(false);
  });
});

// "Open Pompom's own app" on Safari's signed-out page (dock-steps4-6-plan 6.4): offered only while
// the server says a copy runs, any failure a no; the ask is `{"app":true}` and nothing else.
describe("Pompom's own app from the signed-out page", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answering = (status: number, body: unknown) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    });
    return calls;
  };

  it("is offered only when the server says yes", async () => {
    answering(200, { app: true });
    expect(await appRunning()).toBe(true);
    for (const [status, body] of [
      [200, { app: false }],
      [200, { app: "yes" }],
      [404, { app: true }],
      [200, "not json"],
    ] as const) {
      answering(status, body);
      expect(await appRunning(), JSON.stringify(body)).toBe(false);
    }
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect(await appRunning()).toBe(false);
  });

  it("asks with {app: true} alone, and says the server's words when it is not open", async () => {
    const calls = answering(200, { opened: true, app: true });
    expect(await askToOpenInApp()).toEqual({ opened: true, app: true });
    expect(calls[0]?.url).toBe("/signin/open");
    expect(calls[0]?.init?.body).toBe('{"app":true}');
    answering(200, { opened: false, reason: "noApp", why: "Pompom's own app is not open." });
    expect(await askToOpenInApp()).toMatchObject({ opened: false, reason: "noApp" });
    answering(500, "broken");
    expect(await askToOpenInApp()).toMatchObject({ opened: false, reason: "failed" });
  });
});
