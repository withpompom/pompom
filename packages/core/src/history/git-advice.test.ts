// What Pompom says about a git history cannot use, per system and per macOS (Air bug 1, 23
// November 2026: macOS 14 has Apple's git 2.39 and no newer one, so "update the tools" was a dead
// end). The same words reach `init`, `doctor`, the install script and the History panel.
import { describe, expect, it } from "vitest";
import { historyOffLine } from "../commands/history-commands.ts";
import { appleGitCanUpdate, gitAdvice } from "./git.ts";
import { NOT_OPENED } from "./history.ts";

const tooOld = {
  state: "off" as const,
  reason: "git 2.39 is too old; history needs 2.41 or later.",
};

describe("Apple's git, per macOS", () => {
  it("can be updated from macOS 15.6 (Darwin 24.6) on, and not before", () => {
    expect(appleGitCanUpdate("23.6.0")).toBe(false); // macOS 14.6, the Air
    expect(appleGitCanUpdate("24.5.0")).toBe(false); // macOS 15.5
    expect(appleGitCanUpdate("24.6.0")).toBe(true); // macOS 15.6
    expect(appleGitCanUpdate("25.1.0")).toBe(true); // macOS 26.1
    expect(appleGitCanUpdate("")).toBe(false);
  });

  it("never tells an older Mac to install or update tools that cannot help", () => {
    const old = gitAdvice(true, {
      system: "darwin",
      darwin: "23.6.0",
      install: "xcode-select --install",
    });
    expect(old).toMatch(/Apple's git stops at 2\.39; a newer one needs macOS 15\.6 or later/);
    expect(old).toMatch(/last 7 days/);
    expect(old).not.toMatch(/xcode-select|Software Update/);

    const newer = gitAdvice(true, {
      system: "darwin",
      darwin: "24.6.0",
      install: "xcode-select --install",
    });
    expect(newer).toMatch(/update Apple's command-line tools in System Settings, Software Update/);
    expect(newer).not.toMatch(/xcode-select/);
  });

  it("gives the one install command where git is missing, and elsewhere", () => {
    expect(
      gitAdvice(false, { system: "darwin", darwin: "23.6.0", install: "xcode-select --install" }),
    ).toBe("To install it: xcode-select --install");
    expect(gitAdvice(true, { system: "win32", install: "winget install Git.Git" })).toBe(
      "To install it: winget install Git.Git",
    );
    expect(gitAdvice(true, { system: "linux", install: undefined })).toBe("");
  });
});

describe("the History panel's quiet line", () => {
  it("says nothing while history is on, stopped, or not yet opened here", () => {
    expect(historyOffLine({ state: "ready", git: "2.50.1" })).toBeNull();
    expect(historyOffLine({ state: "stopped", reason: "x" })).toBeNull();
    expect(historyOffLine({ state: "off", reason: NOT_OPENED })).toBeNull();
  });

  it("on an older Mac, says what still shows and why the rest does not", () => {
    const line = historyOffLine(tooOld, { system: "darwin", darwin: "23.6.0" });
    expect(line).toMatch(/^Saves from the last 7 days show here\./);
    expect(line).toMatch(/macOS 15\.6 or later/);
    expect(line).not.toMatch(/xcode-select|Software Update/);
    expect(historyOffLine(tooOld, { system: "darwin", darwin: "24.6.0" })).toMatch(
      /Software Update/,
    );
  });

  it("elsewhere names the install command, or the reason history is off", () => {
    expect(historyOffLine(tooOld, { system: "win32", install: "winget install Git.Git" })).toMatch(
      /newer git\. To install it: winget install Git\.Git$/,
    );
    expect(
      historyOffLine({
        state: "off",
        reason: "The vault's history uses sha256 objects, which Pompom does not write.",
      }),
    ).toMatch(
      /Older history is off: The vault's history uses sha256 objects, which Pompom does not write\.$/,
    );
    expect(
      historyOffLine(
        { state: "off", reason: "spawn git ENOENT" },
        { system: "linux", install: "sudo apt install git" },
      ),
    ).toMatch(/Older history is off: spawn git ENOENT\. To install it: sudo apt install git$/);
  });
});
