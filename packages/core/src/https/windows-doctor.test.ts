// Doctor's HTTPS lines on Windows (docs/windows-https-plan.md, section 9), from what was read.
import { describe, expect, it } from "vitest";
import type { HttpsFile } from "./state.ts";
import { windowsHttpsNotes } from "./windows-doctor.ts";

const file = (fingerprints: string[]): HttpsFile => ({
  v: 1,
  state: "moved",
  host: "t.localhost",
  movedAt: 1,
  authorities: fingerprints.map((fingerprint, i) => ({
    fingerprint,
    cert: "",
    notAfter: 2,
    made: 1,
    stores: [],
    current: i === 0,
  })),
});

describe("doctor's HTTPS lines on Windows", () => {
  it("names a Pompom authority trusted for this user that this computer did not make", () => {
    const n = windowsHttpsNotes({
      state: "moved",
      file: file(["a".repeat(64), "b".repeat(64)]),
      inStore: [
        { fingerprint: "a".repeat(64), name: "Pompom on this computer" },
        { fingerprint: "b".repeat(64), name: "Pompom on this computer" },
        { fingerprint: "c".repeat(64), name: "Pompom on this computer" },
      ],
    });
    expect(n.problems).toEqual([
      expect.stringMatching(
        /^a Pompom certificate this computer did not make is trusted for you \(from an earlier install, or another computer through a roaming profile\)/,
      ),
    ]);
    expect(
      windowsHttpsNotes({ state: "moved", file: file(["a".repeat(64)]), inStore: null }),
    ).toEqual({
      problems: [],
      hints: [],
    });
  });

  it("says what would stop a move only while nothing has moved", () => {
    const stopped = "Pompom for 'Work' was started by hand (pompom serve). Stop it first.";
    expect(windowsHttpsNotes({ state: "plain", moveStopped: stopped }).problems).toEqual([
      "a move to HTTPS would stop now: Pompom for 'Work' was started by hand (pompom serve). Stop it first",
    ]);
    expect(windowsHttpsNotes({ state: "moved", moveStopped: stopped }).problems).toEqual([]);
    expect(windowsHttpsNotes({ state: "blocked", moveStopped: stopped }).problems).toEqual([]);
  });

  it("mentions Firefox's restart only where it is the default browser, once moved", () => {
    expect(windowsHttpsNotes({ state: "moved", firefoxDefault: true }).hints).toEqual([
      "Firefox, your default browser, reads Pompom's certificate when it starts: if it warns at Pompom's address, close it and open it again.",
    ]);
    expect(windowsHttpsNotes({ state: "moved", firefoxDefault: false }).hints).toEqual([]);
    expect(windowsHttpsNotes({ state: "plain", firefoxDefault: true }).hints).toEqual([]);
  });
});
