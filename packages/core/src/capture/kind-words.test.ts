import { expect, test } from "vitest";
import { captureKind, kindDatedName, kindOfRow } from "./kind-words.ts";

const k = (route: string, extra: Partial<Parameters<typeof captureKind>[0]> = {}) =>
  captureKind({ route, kind: "file", sourceName: null, ...extra });

test("each way in by its kind, in sentence case (6 December 2026)", () => {
  expect(k("screen")).toBe("Screen capture");
  expect(k("clip", { kind: "clip" })).toBe("Web page");
  expect(k("browser", { kind: "text", said: "claude" })).toBe("Pasted from Claude");
  expect(k("browser", { kind: "text", said: "other" })).toBe("Pasted from another AI");
  expect(k("terminal", { kind: "text", said: "chatgpt" })).toBe("Pasted from ChatGPT");
  expect(k("browser")).toBe("File");
  // A Markdown file dropped in the page comes as its text: still a file.
  expect(k("browser", { kind: "text" })).toBe("File");
  expect(k("program", { sourceName: "Notes bot" })).toBe("From Notes bot");
  expect(k("program")).toBe("From another program");
  expect(k("dock")).toBe("From the Dock");
  expect(k("terminal")).toBe("From the terminal");
});

test("a program's capture never passes as a pasted answer, and the Dock never shows a path", () => {
  expect(k("program", { sourceName: "Bot", said: "claude" })).toBe("From Bot");
  expect(k("dock", { title: "/Users/example/Desktop/a.pdf" } as never)).not.toContain("/");
  // A damaged stored value names no chatbot.
  expect(k("browser", { said: "evil" })).toBe("File");
});

test("a stored row reads the same", () => {
  expect(
    captureKind(kindOfRow({ route: "browser", kind: "text", said: "gemini", source_name: null })),
  ).toBe("Pasted from Gemini");
});

test('one with no title of its own is named by its kind and time ("Screen capture 3 Dec 09.28")', () => {
  expect(kindDatedName("Screen capture", new Date(2026, 11, 3, 9, 28))).toBe(
    "Screen capture 3 Dec 09.28",
  );
  expect(kindDatedName("File", new Date(2026, 0, 12, 23, 5))).toBe("File 12 Jan 23.05");
});
