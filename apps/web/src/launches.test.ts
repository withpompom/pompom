import { describe, expect, it } from "vitest";
import { followLaunches, launchedLanding } from "./launches.ts";

const O = "https://pompom.localhost:4747";

describe("the installed app's launches", () => {
  it("follows a note's or an opened file's place on this page's own address", () => {
    expect(launchedLanding(`${O}/#/note/Ideas/Plan.md`, O)).toBe("#/note/Ideas/Plan.md");
    expect(launchedLanding(`${O}/#/opened/g1/a%20b.md`, O)).toBe("#/opened/g1/a%20b.md");
  });
  it("leaves the window where it is for a plain launch of the app", () => {
    expect(launchedLanding(`${O}/#/`, O)).toBeUndefined();
    expect(launchedLanding(`${O}/`, O)).toBeUndefined();
  });
  it("takes nothing from another address, path or query, or a place that is not a page route", () => {
    expect(launchedLanding("https://evil.example/#/note/a.md", O)).toBeUndefined();
    expect(launchedLanding("https://pompom.localhost:4748/#/note/a.md", O)).toBeUndefined();
    expect(launchedLanding(`${O}/signin?code=x#/note/a.md`, O)).toBeUndefined();
    expect(launchedLanding(`${O}/x/#/note/a.md`, O)).toBeUndefined();
    expect(launchedLanding(`${O}/#/settings`, O)).toBeUndefined();
    // The address is read as the browser reads it: odd characters come percent-encoded, harmless.
    expect(launchedLanding(`${O}/#/note/<script>`, O)).toBe("#/note/%3Cscript%3E");
    expect(launchedLanding(`${O}/#/note/${"a".repeat(2001)}`, O)).toBeUndefined();
    expect(launchedLanding(42, O)).toBeUndefined();
    expect(launchedLanding("not a url", O)).toBeUndefined();
  });
  it("hands a followed launch to the page as a show, and nothing else", () => {
    let consumer: ((p: { targetURL?: unknown }) => void) | undefined;
    const shown: unknown[] = [];
    const w = {
      launchQueue: { setConsumer: (c: typeof consumer) => (consumer = c) },
      location: { origin: O },
      dispatchEvent: (e: Event) => shown.push((e as CustomEvent).detail),
    } as unknown as Window;
    followLaunches(w);
    consumer?.({ targetURL: `${O}/#/note/a.md` });
    consumer?.({ targetURL: `${O}/#/` });
    consumer?.({});
    expect(shown).toEqual([{ landing: "#/note/a.md" }]);
  });
  it("does nothing in a browser without launches (Firefox, Safari)", () => {
    expect(() => followLaunches({ location: { origin: O } } as unknown as Window)).not.toThrow();
  });
});
