import { describe, expect, test } from "vitest";
import { open } from "./open-command.ts";
import { show } from "./show-command.ts";

// What the terminal says after `pompom` or `pompom open` (11 November 2026): a whole sentence
// saying what happened and where; always "your browser" unless one was named with --in; Pompom's
// own window when it is installed as an app; an address last, with no brackets or full stop.
const url = "https://pompom.localhost:4747";
const grant = { id: "g1", name: "Notes.md", where: "~/Desktop", readOnly: false };
const opened = { grant: grant as never, made: true };
const second = (s: string) => s.split("\n")[1];

describe("open's words", () => {
  test("Pompom's tab brought forward", () => {
    expect(open.format({ url, shown: "tab" })).toBe(
      "Pompom is open: switched to its tab in your browser.",
    );
  });

  test("a browser named with --in is said", () => {
    expect(open.format({ url, shown: "tab", browser: "Firefox", named: true })).toBe(
      "Pompom is open: switched to its tab in Firefox.",
    );
    expect(open.format({ url, shown: "new tab", browser: "Firefox", named: true })).toBe(
      `Opened Pompom in Firefox at ${url}`,
    );
    // A browser in the data that was not named (an older server's sign-in) is not said.
    expect(open.format({ url, browser: "Chrome" })).toBe(`Opened Pompom in your browser at ${url}`);
  });

  test("Pompom installed as an app: its window, never a tab", () => {
    expect(open.format({ url, shown: "tab", app: true })).toBe(
      "Pompom is open: brought its window forward.",
    );
    expect(second(open.format({ url, shown: "tab", app: true, opened }))).toBe(
      "Showing it in Pompom's window.",
    );
  });

  test("opened fresh: your browser, and the address last to copy", () => {
    expect(open.format({ url, shown: "new tab" })).toBe(`Opened Pompom in your browser at ${url}`);
    // A server from before `show` opens a browser signed in.
    expect(open.format({ url })).toBe(`Opened Pompom in your browser at ${url}`);
  });

  test("a file opened: what it is, then where it is shown", () => {
    expect(second(open.format({ url, shown: "tab", opened }))).toBe(
      "Showing it in Pompom's tab in your browser.",
    );
    expect(second(open.format({ url, shown: "new tab", opened }))).toBe(
      `Showing it in your browser at ${url}`,
    );
  });
});

describe("show's words", () => {
  test("say what happened in a whole sentence", () => {
    expect(show.format({ shown: "tab", app: true })).toBe("Brought Pompom's window forward.");
    expect(show.format({ shown: "tab" })).toBe("Switched to Pompom's tab in your browser.");
    expect(show.format({ shown: "new tab" })).toBe("Opened Pompom in your browser.");
  });
});

describe("Pompom's app window opened again, with none open", () => {
  test("says its window", () => {
    expect(open.format({ url, shown: "new tab", app: true })).toBe("Opened Pompom's window.");
    expect(second(open.format({ url, shown: "new tab", app: true, opened }))).toBe(
      "Showing it in Pompom's window.",
    );
    expect(show.format({ shown: "new tab", app: true })).toBe("Opened Pompom's window.");
  });
});

describe("open's answer, for the terminal and a system's launch alike", () => {
  test("is what open's output takes, the app's flag and a named browser included", async () => {
    const { shownResult } = await import("./open-command.ts");
    const answers = [
      shownResult(url, { shown: "tab" }, undefined, undefined),
      shownResult(url, { shown: "tab", app: true }, { label: "Firefox" }, undefined),
      shownResult(url, { shown: "new tab" }, { label: "Firefox" }, undefined),
    ];
    for (const a of answers) expect(open.output.parse(a)).toEqual(a);
    expect(answers[1]).toEqual({ url, shown: "tab", app: true });
    expect(shownResult(url, { shown: "tab" }, undefined, opened)).toEqual({
      url,
      shown: "tab",
      opened,
    });
    expect(answers[2]).toEqual({ url, shown: "new tab", browser: "Firefox", named: true });
  });
});
