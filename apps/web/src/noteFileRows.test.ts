// copyAnswer: a failed server answer gives its reason, and is never an unhandled rejection when the
// clipboard turns the item down without reading it (Stream E's review of a-menus, 4 December 2026).
import { afterEach, describe, expect, test, vi } from "vitest";
import { copyAnswer, noteFileKey } from "./noteFileRows.ts";

// The page's system is read when noteFileRows loads: Linux here, whatever runs the test (Node has a
// navigator of its own with this computer's platform).
vi.hoisted(() => {
  Object.defineProperty(globalThis, "navigator", {
    value: { platform: "Linux x86_64" },
    configurable: true,
    writable: true,
  });
});

class FakeItem {
  constructor(readonly parts: Record<string, Promise<Blob>>) {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function clipboard(write: (items: FakeItem[]) => Promise<void>, writeText: () => Promise<void>) {
  vi.stubGlobal("ClipboardItem", FakeItem);
  vi.stubGlobal("navigator", { clipboard: { write, writeText } });
}

describe("copyAnswer", () => {
  test("copied: true", async () => {
    clipboard(
      async () => {},
      async () => {},
    );
    expect(await copyAnswer(Promise.resolve("/a/b.md"))).toBe(true);
  });

  test("the server's reason when its answer failed and the clipboard never read the item", async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      clipboard(
        async () => {
          throw new Error("NotAllowedError");
        },
        async () => {},
      );
      const said = await copyAnswer(Promise.reject(new Error("There is nothing at Plans/a.md.")));
      expect(said).toBe("There is nothing at Plans/a.md.");
      // Let any unhandled rejection surface before looking.
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", on);
    }
  });

  test("a clipboard that refused, with the answer fine: no reason", async () => {
    clipboard(
      async () => {
        throw new Error("NotAllowedError");
      },
      async () => {
        throw new Error("NotAllowedError");
      },
    );
    expect(await copyAnswer(Promise.resolve("/a/b.md"))).toBe("");
  });
});

describe("noteFileKey off a Mac", () => {
  const k = (key: string, code: string) =>
    noteFileKey({ key, code, altKey: true, shiftKey: true, metaKey: false, ctrlKey: false });
  test("by the letter the key gives, so Dvorak and AZERTY press the key marked C or R", () => {
    // Dvorak: the key marked C sits where QWERTY has I.
    expect(k("C", "KeyI")).toBe("copy-path");
    expect(k("R", "KeyO")).toBe("show-in");
    // The key in QWERTY's C place types J on Dvorak: not Copy path.
    expect(k("J", "KeyC")).toBeUndefined();
  });
  test("by place only when the key gives no plain letter", () => {
    expect(k("Ç", "KeyC")).toBe("copy-path");
    expect(k("Dead", "KeyR")).toBe("show-in");
  });
});
