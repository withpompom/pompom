// How a capture came, in words (captureData.ts): from its route and the trusted program name only,
// never anything the capture itself says, and never a file's path.
import { expect, test } from "vitest";
import {
  askingWords,
  backWords,
  goesPrivate,
  pictureFrame,
  privacyWords,
  saving,
  secondCheckSaved,
  textCopyable,
  waiting,
} from "./captureData.ts";
import { todayKey } from "./filesModel.ts";

test("a check has no privacy words, even with an earlier public answer", () => {
  expect(privacyWords({ privacy: "checking", reasons: [] })).toBeNull();
  expect(privacyWords({ privacy: "checking", reasons: [], saidPublic: true })).toBeNull();
});

test("a recorded save leaves the waiting list; a question or returned save stays", () => {
  const row = { state: "checking", pending: true } as Parameters<typeof waiting>[0];
  expect(waiting(row)).toBe(false);
  expect(waiting({ ...row, pending: false })).toBe(true);
  expect(waiting({ ...row, state: "ready", pending: false })).toBe(true);
  expect(waiting({ ...row, state: "kept", pending: false })).toBe(false);
});

test("a recorded save is saving until carried out, never waiting (I1)", () => {
  expect(saving({ state: "checking", pending: true })).toBe(true);
  expect(saving({ state: "ready", pending: true })).toBe(true);
  expect(saving({ state: "kept", pending: true })).toBe(false);
  expect(saving({ state: "checking", pending: false })).toBe(false);
});

test("words may be copied once checked, and a text or link's while checked (I2)", () => {
  expect(textCopyable({ words: true, privacy: "clear", kind: "file" })).toBe(true);
  expect(textCopyable({ words: false, privacy: "checking", kind: "text" })).toBe(true);
  expect(textCopyable({ words: false, privacy: "checking", kind: "link" })).toBe(true);
  expect(textCopyable({ words: false, privacy: "checking", kind: "file" })).toBe(false);
  expect(textCopyable({ words: false, privacy: "unread", kind: "text" })).toBe(false);
});

test("returned saves say why without losing their ordinary choices", () => {
  expect(backWords("failed")).toBe("Pompom couldn't save this. It's still here.");
  expect(backWords("changed")).toBe("This capture changed before it was saved. Choose again.");
  expect(backWords("expired")).toBe("This waited too long to save. Choose again.");
  expect(backWords(undefined)).toBeNull();
});

test("a destination question uses the card's reason words and the requested place", () => {
  const row = {
    privacy: "private" as const,
    reasons: ["card"],
    asking: {
      requested: "Projects",
      destination: "Private's Inbox" as const,
      name: "My name",
    },
  };
  expect(askingWords(row)).toBe(
    "It looks like it has a card number, so it would go to Private's Inbox, not Projects. Save it there?",
  );
  expect(askingWords({ ...row, privacy: "unread" })).toMatch(/^Some of it could not be read, so/);
  expect(askingWords({ ...row, reasons: ["marked"] })).toMatch(/^It was sent as private, so/);
  expect(askingWords({ ...row, reasons: ["chosen"] })).toMatch(/^You kept it privately, so/);
  expect(askingWords({ ...row, reasons: ["unknown"] })).toMatch(/^It looks private, so/);
  expect(askingWords({ ...row, asking: undefined })).toBeNull();
});

test("pictures, and while checking only a part that starts as a picture, keep a frame; other files use their icon", () => {
  const row = { kind: "file", privacy: "checking" as const, picture: null, route: "screen" };
  expect(pictureFrame(row)).toBe(true);
  expect(pictureFrame({ ...row, route: "browser" })).toBe(false);
  expect(pictureFrame({ ...row, route: "browser", firstPicture: true })).toBe(true);
  expect(pictureFrame({ ...row, kind: "text" })).toBe(false);
  expect(pictureFrame({ ...row, privacy: "unread" })).toBe(false);
  expect(pictureFrame({ ...row, privacy: "unread", picture: { width: 640, height: 480 } })).toBe(
    true,
  );
});

test("a capture sent as private, or kept privately, goes to Private/Inbox while its check still runs", () => {
  const g = (privacy: string, reasons: string[], saidPublic = false) =>
    goesPrivate({ privacy, reasons, saidPublic } as Parameters<typeof goesPrivate>[0]);
  expect(g("checking", ["found-again", "marked"])).toBe(true);
  expect(g("checking", ["found-again", "chosen"])).toBe(true);
  expect(g("checking", ["found-again"])).toBe(false);
  expect(g("clear", [])).toBe(false);
  expect(g("private", [])).toBe(true);
  expect(g("unread", [])).toBe(true);
  expect(g("private", [], true)).toBe(false);
});

test("decision 36's line: saved after a second check only once the list says it is saved", () => {
  const now = {
    privacy: "clear" as const,
    pending: false,
    state: "kept",
    notePath: "Notes/A page.md",
  };
  expect(secondCheckSaved(now)).toBe("Saved to Notes after a second check");
  // Still checking, recorded and waiting its turn, or being written: not yet known, so it waits.
  for (const still of [
    { state: "checking", privacy: "checking" as const },
    { state: "ready", pending: true },
    { state: "keeping" },
  ])
    expect(secondCheckSaved({ ...now, ...still })).toBeUndefined();
  // Came back private and still asks, came back unsaved, was discarded or undone, or stopped part
  // way: nothing is said.
  expect(secondCheckSaved({ ...now, state: "ready", privacy: "private" })).toBeNull();
  for (const state of ["ready", "let-go", "unkeeping", "partly-kept"])
    expect(secondCheckSaved({ ...now, state })).toBeNull();
  // Where the note is, whoever saved it: never where it was first asked.
  expect(secondCheckSaved({ ...now, notePath: "Private/Inbox/A page.md" })).toBe(
    "Saved to Private/Inbox after a second check",
  );
  // A folder called Today is a folder; a day's note is named as a day; the vault's top has no name.
  expect(secondCheckSaved({ ...now, notePath: "Today/A page.md" })).toBe(
    "Saved to Today after a second check",
  );
  expect(secondCheckSaved({ ...now, notePath: `Daily/${todayKey()}.md` })).toBe(
    "Saved to today's note after a second check",
  );
  expect(secondCheckSaved({ ...now, notePath: "A page.md" })).toBe(
    "Saved to the top of the vault after a second check",
  );
  // Where it is was not told.
  expect(secondCheckSaved({ ...now, notePath: undefined })).toBeNull();
  // Gone from the list is no proof of a save.
  expect(secondCheckSaved(undefined)).toBeNull();
});
