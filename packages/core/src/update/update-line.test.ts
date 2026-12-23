// The Updates row's one line as it reads now (by hand on the 2019 Air, 23 November 2026:
// Settings said "0.1.0-alpha.29 is out; Pompom installs it at its first daily check after about 20
// hours from now" while the Air ran alpha.29, installed by hand: "make it more clear and intuitive").
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pompomVersion } from "../platform/shipped.ts";
import { type UpdateState, updateLine, updateReport } from "./updater.ts";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 23, 13, 0);
const base = (s: Partial<UpdateState>): UpdateState => ({
  serials: {},
  accepted: {},
  rejected: [],
  ...s,
});

describe("the Updates row's line", () => {
  it("a version found newer, then reached by an install by hand, is not news: up to date", () => {
    const s = base({
      said: "0.1.0-alpha.29 is out; Pompom installs it at its first daily check after about 20 hours from now.",
      saidAbout: "0.1.0-alpha.29",
      spread: { version: "0.1.0-alpha.29", at: NOW + 20 * HOUR },
    });
    expect(updateLine(s, "0.1.0-alpha.29", NOW)).toBe("Up to date: 0.1.0-alpha.29.");
    expect(updateLine(s, "0.1.0-alpha.30", NOW)).toBe("Up to date: 0.1.0-alpha.30.");
  });

  it("a record kept before the version was (the Air's own): read from the words", () => {
    const s = base({
      said: "0.1.0-alpha.29 is out; Pompom installs it at its first daily check after about 20 hours from now.",
      spread: { version: "0.1.0-alpha.29", at: NOW + 20 * HOUR },
    });
    expect(updateLine(s, "0.1.0-alpha.29", NOW)).toBe("Up to date: 0.1.0-alpha.29.");
    expect(updateLine(base({ said: "Up to date: 0.1.0-alpha.28." }), "0.1.0-alpha.29", NOW)).toBe(
      "Up to date: 0.1.0-alpha.29.",
    );
    expect(
      updateLine(
        base({
          said: "0.1.0-alpha.29 is ready; Pompom moves to it once nobody has written for half an hour.",
        }),
        "0.1.0-alpha.29",
        NOW,
      ),
    ).toBe("Up to date: 0.1.0-alpha.29.");
  });

  it("a version still to come says how long from now, not from when it was checked", () => {
    const s = base({
      said: "0.1.0-alpha.30 is out; Pompom installs it at its first daily check after about 40 hours from now.",
      saidAbout: "0.1.0-alpha.30",
      spread: { version: "0.1.0-alpha.30", at: NOW + 40 * HOUR },
    });
    expect(updateLine(s, "0.1.0-alpha.29", NOW)).toBe(
      "0.1.0-alpha.30 is out; Pompom installs it by itself within 3 days.",
    );
    // Its wait over: the next daily check takes it.
    expect(updateLine(s, "0.1.0-alpha.29", NOW + 41 * HOUR)).toBe(
      "0.1.0-alpha.30 is out; Pompom installs it at its next daily check.",
    );
    expect(
      updateLine(
        { ...s, spread: { version: "0.1.0-alpha.30", at: NOW - HOUR } },
        "0.1.0-alpha.29",
        NOW - 30 * 60 * 1000 - 24 * HOUR,
      ),
    ).toMatch(/within 3 days\.$/);
  });

  it("everything else reads as it was said", () => {
    const network =
      "The last check did not finish: no network. Pompom tries again within the hour, once this computer is online.";
    expect(updateLine(base({ said: network }), "0.1.0-alpha.29", NOW)).toBe(network);
    const ready =
      "0.1.0-alpha.30 is ready; Pompom moves to it once nobody has written for half an hour.";
    expect(
      updateLine(
        base({ said: ready, saidAbout: "0.1.0-alpha.30", staged: "0.1.0-alpha.30" }),
        "0.1.0-alpha.29",
        NOW,
      ),
    ).toBe(ready);
    const pub = "Up to date: 0.1.0. From now on Pompom follows its public releases.";
    expect(updateLine(base({ said: pub }), "0.1.0", NOW)).toBe(pub);
    // Something holding updates back is said as it is, whatever version it names.
    const stuck = "0.1.0-alpha.29 is out; but the install lock is held.";
    expect(updateLine(base({ said: stuck, stuck: true }), "0.1.0-alpha.29", NOW)).toBe(stuck);
    expect(updateLine(base({}), "0.1.0-alpha.29", NOW)).toBeUndefined();
    // Going back, while the version gone back from still runs: said as it is (Claude review).
    const back =
      "Going back to 0.1.0-alpha.28; 0.1.0-alpha.29 will not be installed again. Pompom's own records stay as 0.1.0-alpha.29 left them, and your notes are untouched.";
    expect(updateLine(base({ said: back }), "0.1.0-alpha.29", NOW)).toBe(back);
  });

  it("up to date then and newer since: the version running, the rest of the words kept", () => {
    const pub = "Up to date: 0.1.0. From now on Pompom follows its public releases.";
    expect(updateLine(base({ said: pub, saidAbout: "0.1.0" }), "0.1.1", NOW)).toBe(
      "Up to date: 0.1.1. From now on Pompom follows its public releases.",
    );
  });

  it("doctor reads the same line from the record on disk (the Air's)", () => {
    const data = mkdtempSync(join(tmpdir(), "pompom-update-line-"));
    try {
      const running = join(data, "versions", pompomVersion());
      mkdirSync(running, { recursive: true });
      writeFileSync(
        join(data, "update.json"),
        JSON.stringify({ enabled: true, channel: "friends", base: "https://example.test/friends" }),
      );
      writeFileSync(
        join(data, "update-state.json"),
        JSON.stringify({
          said: `${pompomVersion()} is out; Pompom installs it at its first daily check after about 20 hours from now.`,
          spread: { version: pompomVersion(), at: NOW },
        }),
      );
      expect(updateReport({ data, running }).said).toBe(`Up to date: ${pompomVersion()}.`);
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  });
});
