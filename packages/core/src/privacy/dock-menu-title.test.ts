// The Dock menu's judge for Markdown files opened from outside the vault (docs/dock-steps4-6-plan.md,
// 5.1): it fails closed, leaving the file out unless its whole tag classification found no private
// tag and its place is not guarded.
import { expect, test } from "vitest";
import { policyFromSettings } from "./classify.ts";
import { DOCK_MENU_READ_MOST, DOCK_MENU_TITLE_MOST, dockMenuTitle } from "./dock-menu-title.ts";

const policy = policyFromSettings(Buffer.from("version: 1\nprivate_tags: [health, work/hr]\n"));
const judge = (path: string, text: string | (() => string), o: { guarded?: boolean } = {}) =>
  dockMenuTitle({
    path,
    policy,
    guarded: o.guarded ?? false,
    read: typeof text === "function" ? text : () => text,
  });

test("a public outside note is shown by its file's name", () => {
  expect(judge("/Users/x/Notes/Garden plan.md", "# Garden\nSeeds #garden\n")).toBe("Garden plan");
  expect(judge("/Users/x/Notes/读书 notes.md", "无标签\n")).toBe("读书 notes");
});

test("a private tag, inline or in its properties, or under a sub-tag, leaves it out", () => {
  expect(judge("/a/Visit.md", "Doctor on Friday #health\n")).toBeUndefined();
  expect(judge("/a/Visit.md", "---\ntags: [Health]\n---\nWords\n")).toBeUndefined();
  expect(judge("/a/Review.md", "Notes #work/hr/2026\n")).toBeUndefined();
});

test("anything doubtful leaves it out: unreadable, too large, unknown tags policy, a guarded place, a Private folder, not Markdown", () => {
  expect(
    judge("/a/Gone.md", () => {
      throw new Error("ENOENT");
    }),
  ).toBeUndefined();
  expect(judge("/a/Big.md", "a".repeat(DOCK_MENU_READ_MOST + 1))).toBeUndefined();
  expect(
    dockMenuTitle({
      path: "/a/Plain.md",
      policy: { tags: null, revision: "unknown", screenshots: false },
      guarded: false,
      read: () => "Words #anything\n",
    }),
  ).toBeUndefined();
  expect(judge("/a/Plain.md", "Words\n", { guarded: true })).toBeUndefined();
  expect(judge("/a/Private/Plain.md", "Words\n")).toBeUndefined();
  expect(judge("/a/Plain.txt", "Words\n")).toBeUndefined();
});

test("a title is plain and at most 120 characters", () => {
  const long = `${"长".repeat(200)}.md`;
  expect([...(judge(`/a/${long}`, "x\n") ?? "")]).toHaveLength(DOCK_MENU_TITLE_MOST);
  expect(judge("/a/Tab\there.md", "x\n")).toBe("Tab here");
});
