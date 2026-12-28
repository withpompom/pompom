import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

/** A settings row as a browser on `platform` draws it. */
async function row(id: string, platform: string): Promise<string> {
  vi.stubGlobal("navigator", { platform, userAgent: platform });
  const { SettingRow } = await import("./SettingsRow.tsx");
  return renderToStaticMarkup(createElement(SettingRow, { id }));
}

test("a settings row names the keys this computer has", async () => {
  expect(await row("check-spelling", "Win32")).toContain("press Ctrl-;");
  vi.resetModules();
  expect(await row("fix-typos", "Linux x86_64")).toContain("Backspace or Ctrl-Z");
  vi.resetModules();
  expect(await row("check-spelling", "MacIntel")).toContain("press Cmd-;");
});

test('this month\'s cost never reads "about under"', async () => {
  vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "MacIntel" });
  const { aboutDollars } = await import("./SettingsPage.tsx");
  expect([0, 4_000, 1_200_000].map(aboutDollars)).toEqual([
    "about $0",
    "under $0.01",
    "about $1.20",
  ]);
});
