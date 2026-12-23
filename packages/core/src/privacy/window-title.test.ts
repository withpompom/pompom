// The Dock app's window titles (docs/dock-step3-plan.md, 3.3): a note's title only when core judges
// it not Private now; "Pompom" for anything else.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { WINDOW_TITLE, windowTitle } from "./window-title.ts";

const root = mkdtempSync(join(tmpdir(), "pompom-window-title-"));
const outside = mkdtempSync(join(tmpdir(), "pompom-window-title-out-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const put = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
put("pompom.yaml", "private_tags: [diary]\n");
put("Plans/Garden.md", "# Garden\n\nBeans.\n");
put("Plans/中文 笔记.md", "笔记\n");
put("Private/Letters.md", "Dear\n");
put("Private/Deep/Inner.md", "Deep\n");
put("Days/Monday.md", "Woke early. #diary\n");
put("Days/Tagged.md", "---\ntags: [Diary]\n---\nText\n");
put("Pictures/beans.png", "png");
writeFileSync(join(outside, "Away.md"), "Outside\n");
symlinkSync(join(outside, "Away.md"), join(root, "Away.md"));
const vault = new Vault(root);

describe("window titles", () => {
  test("a public note gives its own title", () => {
    expect(windowTitle(vault, "Plans/Garden.md")).toBe("Garden");
    expect(windowTitle(vault, "Plans/中文 笔记.md")).toBe("中文 笔记");
  });

  test("a note in the Private folder, at any depth, gives Pompom", () => {
    expect(windowTitle(vault, "Private/Letters.md")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, "Private/Deep/Inner.md")).toBe(WINDOW_TITLE);
  });

  test("a note with a private tag, in its text or its properties, gives Pompom", () => {
    expect(windowTitle(vault, "Days/Monday.md")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, "Days/Tagged.md")).toBe(WINDOW_TITLE);
  });

  test("an unknown path, a file that is not a note, and anything not a path give Pompom", () => {
    expect(windowTitle(vault, "Plans/Nowhere.md")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, "Pictures/beans.png")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, "")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, 7)).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, undefined)).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, `${"a/".repeat(600)}x.md`)).toBe(WINDOW_TITLE);
  });

  test("a path the vault refuses gives Pompom, never a name from outside", () => {
    expect(windowTitle(vault, "../Away.md")).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, `${outside}/Away.md`)).toBe(WINDOW_TITLE);
    expect(windowTitle(vault, "Away.md")).toBe(WINDOW_TITLE);
  });

  test("a note that becomes Private is Pompom from then on", () => {
    put("Plans/Turning.md", "Open\n");
    expect(windowTitle(vault, "Plans/Turning.md")).toBe("Turning");
    put("Plans/Turning.md", "Now closed #diary\n");
    expect(windowTitle(vault, "Plans/Turning.md")).toBe(WINDOW_TITLE);
  });

  test("private tags that cannot be read count every tagged note as Private", () => {
    put("pompom.yaml", "private_tags: [diary\n");
    put("Plans/Tagged.md", "Open #garden\n");
    expect(windowTitle(vault, "Plans/Tagged.md")).toBe(WINDOW_TITLE);
    put("pompom.yaml", "private_tags: [diary]\n");
    expect(windowTitle(vault, "Plans/Tagged.md")).toBe("Tagged");
  });
});
