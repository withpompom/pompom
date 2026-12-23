// The signed-out page's button: what the route lets through,
// what it refuses before anything starts, its limits, and that it never says more than fixed words.

import type { SignInAnswer } from "@pompom/core";
import { describe, expect, test } from "vitest";
import { PAGE_SIGN_IN_MAX, type PageSignInRequest, pageSignIn } from "./page-sign-in.ts";

const SHOWN = "http://pompom.localhost:4747";
const ACCEPTED = new Set([SHOWN, "http://127.0.0.1:4747", "http://localhost:4747"]);

function route(
  o: {
    answer?: (req: { browser?: string }) => SignInAnswer;
    app?: () => Promise<boolean | "none">;
  } = {},
) {
  let clock = 1_000_000;
  const asked: { browser?: string }[] = [];
  const lines: string[] = [];
  const ask = pageSignIn({
    shown: () => SHOWN,
    accepted: (origin) => ACCEPTED.has(origin),
    open: async (req) => {
      asked.push(req);
      return o.answer?.(req) ?? { opened: true, address: SHOWN, browser: "Safari" };
    },
    log: (l) => lines.push(l),
    now: () => clock,
    ...(o.app ? { app: o.app } : {}),
  });
  return {
    ask,
    asked,
    lines,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const ok = (over: Partial<PageSignInRequest> = {}): PageSignInRequest => ({
  contentType: "application/json",
  origin: SHOWN,
  fetchSite: "same-origin",
  body: '{"browser":"safari"}',
  ...over,
});

describe("the signed-out page's request to open Pompom", () => {
  test("a same-origin JSON request opens the browser it names, and the answer holds no link", async () => {
    const r = route();
    const got = await r.ask(ok());
    expect(got).toEqual({ status: 200, answer: { opened: true, browser: "Safari" } });
    expect(r.asked).toEqual([{ browser: "safari" }]);
    expect(JSON.stringify(got)).not.toMatch(/code=|\/signin|pompom\.localhost/);
    expect(r.lines).toEqual(["Asked from the signed-out page (safari): opened."]);
  });

  test("a charset, no name, or no Sec-Fetch-Site (Safari and Firefox on a plain address) are let through", async () => {
    for (const req of [
      ok({ contentType: "application/json; charset=utf-8" }),
      ok({ body: "{}" }),
      ok({ fetchSite: undefined }),
    ]) {
      const r = route();
      expect((await r.ask(req)).answer.opened).toBe(true);
    }
  });

  test("each refusal says its own reason, with nothing started", async () => {
    const cases: [Partial<PageSignInRequest>, string, number][] = [
      [{ origin: "https://evil.example" }, "request", 403],
      [{ origin: "null" }, "request", 403],
      [{ origin: undefined, fetchSite: undefined }, "request", 403],
      [{ origin: "http://pompom.localhost:4748" }, "request", 403],
      [{ fetchSite: "cross-site" }, "request", 403],
      [{ fetchSite: "same-site" }, "request", 403],
      [{ fetchSite: "none" }, "request", 403],
      [{ contentType: "text/plain" }, "request", 415],
      [{ contentType: "application/x-www-form-urlencoded" }, "request", 415],
      [{ contentType: "multipart/form-data; boundary=x" }, "request", 415],
      [{ contentType: undefined }, "request", 415],
      [{ contentType: "application/json; charset=latin1" }, "request", 415],
      [{ body: `{"browser":"safari","pad":"${"x".repeat(PAGE_SIGN_IN_MAX)}"}` }, "request", 413],
      // Bytes, not characters: under 256 characters, over 256 bytes.
      [{ body: `{"browser":"safari","pad":"${"\u00e9".repeat(130)}"}` }, "request", 413],
      [{ body: '{"browser":"evil"}' }, "request", 400],
      [{ body: '{"browser":"/Applications/Evil.app"}' }, "request", 400],
      [{ body: '{"browser":"safari","landing":"#/note/x"}' }, "request", 400],
      [{ body: '{"program":"/tmp/x"}' }, "request", 400],
      [{ body: "[]" }, "request", 400],
      [{ body: "null" }, "request", 400],
      [{ body: "{not json" }, "request", 400],
      [{ body: '{"browser":7}' }, "request", 400],
    ];
    for (const [over, reason, status] of cases) {
      const r = route();
      const got = await r.ask(ok(over));
      expect(got, JSON.stringify(over)).toMatchObject({
        status,
        answer: { opened: false, reason, why: "That is not a request Pompom takes." },
      });
      expect(r.asked, JSON.stringify(over)).toEqual([]);
    }
  });

  test("another of this server's addresses is pointed at the one Pompom uses, and nothing starts", async () => {
    for (const origin of ["http://127.0.0.1:4747", "http://localhost:4747"]) {
      const r = route();
      const got = await r.ask(ok({ origin }));
      expect(got).toEqual({
        status: 200,
        answer: {
          opened: false,
          reason: "address",
          why: "Pompom is at another address.",
          address: SHOWN,
        },
      });
      expect(r.asked).toEqual([]);
    }
  });

  test("at most one request every ten seconds and six an hour; refusals before the limit are not counted", async () => {
    const r = route();
    // A refused request uses up nothing.
    await r.ask(ok({ origin: "https://evil.example" }));
    expect((await r.ask(ok())).answer.opened).toBe(true);
    r.tick(5_000);
    expect(await r.ask(ok())).toMatchObject({ status: 429, answer: { reason: "limited" } });
    for (let i = 0; i < 5; i++) {
      r.tick(10_000);
      expect((await r.ask(ok())).answer.opened, `request ${i + 2}`).toBe(true);
    }
    r.tick(10_000);
    expect(await r.ask(ok())).toMatchObject({ status: 429, answer: { reason: "limited" } });
    expect(r.asked).toHaveLength(6);
    // An hour after the first, one frees up.
    r.tick(60 * 60 * 1000 - 60_000);
    expect((await r.ask(ok())).answer.opened).toBe(true);
    expect(r.lines.filter((l) => l.includes("limited"))).toHaveLength(2);
  });

  test("a flood is logged once until a request is let through, so it cannot fill the log", async () => {
    const r = route();
    await r.ask(ok());
    for (let i = 0; i < 1000; i++) await r.ask(ok());
    expect(r.lines.filter((l) => l.includes("limited"))).toHaveLength(1);
  });

  test("a refusal from the opener that started nothing gives its hour back", async () => {
    let reason: "busy" | "screen" | undefined = "screen";
    const r = route({
      answer: () =>
        reason ? { opened: false, reason, why: "x" } : { opened: true, address: SHOWN },
    });
    for (let i = 0; i < 10; i++) {
      reason = i % 2 ? "busy" : "screen";
      await r.ask(ok());
      // Asked again at once: still held for ten seconds, and the opener is not asked (Codex).
      expect(await r.ask(ok())).toMatchObject({ status: 429, answer: { reason: "limited" } });
      r.tick(10_000);
    }
    expect(r.asked).toHaveLength(10);
    reason = undefined;
    for (let i = 0; i < 6; i++) {
      expect((await r.ask(ok())).answer.opened, `open ${i + 1}`).toBe(true);
      r.tick(10_000);
    }
  });

  test("the opener's own words never reach the page: each reason has fixed words", async () => {
    const failed = route({
      answer: () => ({
        opened: false,
        reason: "failed",
        why: "The browser could not be opened: spawn /Users/person/Library/Application Support/Pompom/run/signin-1.html ENOENT",
      }),
    });
    const got = await failed.ask(ok());
    expect(got).toEqual({
      status: 200,
      answer: {
        opened: false,
        reason: "failed",
        why: "Pompom could not open the browser. Run pompom open in Terminal.",
      },
    });
    expect(JSON.stringify(got)).not.toContain("/Users");
    expect(failed.lines.join("\n")).not.toContain("/Users");
    const screen = route({ answer: () => ({ opened: false, reason: "screen", why: "x /tmp/y" }) });
    expect((await screen.ask(ok())).answer).toMatchObject({
      reason: "screen",
      why: "Pompom cannot open a browser on this computer's screen. Run pompom open in Terminal.",
    });
    const busy = route({ answer: () => ({ opened: false, reason: "busy", why: "x" }) });
    expect(await busy.ask(ok())).toMatchObject({ status: 429, answer: { reason: "busy" } });
  });

  test("a browser named that this computer's list lacks opens the default browser instead", async () => {
    const r = route({
      answer: (req) =>
        req.browser
          ? { opened: false, reason: "request", why: "Brave is not on this computer." }
          : { opened: true, address: SHOWN },
    });
    expect((await r.ask(ok({ body: '{"browser":"brave"}' }))).answer).toEqual({ opened: true });
    expect(r.asked).toEqual([{ browser: "brave" }, {}]);
  });
});

// Safari's signed-out page's "Open Pompom's own app" (dock-steps4-6-plan 6.4): only a copy already
// running is shown Pompom; the route never starts one and never ends the user's kept Quit.
describe("the signed-out page's request for Pompom's own app", () => {
  const app = (body = '{"app":true}') => ok({ body });

  test("a copy running is shown Pompom, and no browser is opened", async () => {
    let shown = 0;
    const r = route({
      app: async () => {
        shown++;
        return true;
      },
    });
    expect(await r.ask(app())).toEqual({ status: 200, answer: { opened: true, app: true } });
    expect(shown).toBe(1);
    expect(r.asked).toEqual([]);
  });

  test("with no copy running, it says so and starts nothing; the hour is given back", async () => {
    const r = route({ app: async () => "none" });
    const got = await r.ask(app());
    expect(got.answer).toMatchObject({ opened: false, reason: "noApp" });
    expect(r.asked).toEqual([]);
    // Six more within the hour still pass the hour's count (ten seconds apart).
    for (let i = 0; i < 6; i++) {
      r.tick(10_001);
      expect((await r.ask(app())).answer).toMatchObject({ reason: "noApp" });
    }
  });

  test("refused where the window is not set up, with a browser named, or as anything but true", async () => {
    expect((await route().ask(app())).answer).toMatchObject({ opened: false, reason: "request" });
    const r = route({ app: async () => true });
    for (const body of [
      '{"app":true,"browser":"safari"}',
      '{"app":1}',
      '{"app":"yes"}',
      '{"app":false}',
    ])
      expect((await r.ask(app(body))).answer, body).toMatchObject({ reason: "request" });
  });

  test("from another origin, or another site's page, nothing is shown", async () => {
    let shown = 0;
    const r = route({
      app: async () => {
        shown++;
        return true;
      },
    });
    expect((await r.ask(ok({ body: '{"app":true}', origin: "https://evil.example" }))).status).toBe(
      403,
    );
    expect((await r.ask(ok({ body: '{"app":true}', fetchSite: "cross-site" }))).status).toBe(403);
    expect(shown).toBe(0);
  });

  test("a copy that did not answer keeps the hour's count, as a browser's failure does", async () => {
    const r = route({ app: async () => false });
    for (let i = 0; i < 6; i++) {
      expect((await r.ask(app())).answer, String(i)).toMatchObject({ reason: "appFailed" });
      r.tick(10_001);
    }
    expect((await r.ask(app())).answer).toMatchObject({ reason: "limited" });
  });
});
