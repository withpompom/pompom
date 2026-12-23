import { beforeEach, describe, expect, it, vi } from "vitest";

let stored = true;
const sent: unknown[] = [];
vi.mock("./api.ts", () => ({
  onChange: () => () => {},
  call: async (name: string, input: { on?: boolean }) => {
    if (name === "update status") return { updates: stored, own: true };
    if (name === "update set") {
      sent.push(input.on);
      stored = input.on === true;
      return {};
    }
    return {};
  },
}));

beforeEach(() => {
  stored = true;
  sent.length = 0;
  vi.stubGlobal("window", new EventTarget());
});

describe("the bar's Keep Pompom up to date switch (Codex review)", () => {
  it("says the stored value after a flip and after its Undo, so the switch never shows the old one", async () => {
    const { flipSetting } = await import("./BarSettings.tsx");
    const { settingById } = await import("../../../packages/core/src/settings/catalogue.ts");
    const heard: boolean[] = [];
    window.addEventListener("pompom-updates-set", (e) =>
      heard.push((e as CustomEvent<boolean>).detail),
    );
    const entry = settingById("keep-updated");
    if (!entry) throw new Error("no keep-updated row");
    const done = await flipSetting(entry);
    expect(done?.said).toBe("Keep Pompom up to date is off");
    expect(heard).toEqual([false]);
    await done?.undo();
    expect(sent).toEqual([false, true]);
    expect(heard).toEqual([false, true]);
  });
});
