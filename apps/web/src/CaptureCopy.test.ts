import { afterEach, expect, test, vi } from "vitest";
import { call } from "./api.ts";
import { copyCaptureText } from "./CaptureCopy.tsx";

vi.mock("./api.ts", () => ({ call: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test.each(["Short card text", "Full row text ".repeat(20_000)])(
  "text Copy starts the clipboard write before capture show resolves (%#)",
  async (text) => {
    let resolve!: (value: { text: string }) => void;
    vi.mocked(call).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { write, writeText } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(public data: Record<string, Promise<Blob>>) {}
      },
    );
    const copying = copyCaptureText("capture");
    try {
      expect(write).toHaveBeenCalledOnce();
      expect(call).toHaveBeenCalledWith("capture show", { id: "capture", full: true });
    } finally {
      resolve({ text });
      await copying;
    }
    const item = write.mock.calls[0]?.[0][0];
    expect(await (await item.data["text/plain"]).text()).toBe(text);
    expect(writeText).not.toHaveBeenCalled();
  },
);

test("text Copy falls back to writeText without ClipboardItem", async () => {
  vi.mocked(call).mockResolvedValue({ text: "Fallback text" });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("ClipboardItem", undefined);
  await copyCaptureText("capture");
  expect(writeText).toHaveBeenCalledWith("Fallback text");
});

test("a failed capture show rejects the clipboard item without copying text", async () => {
  vi.mocked(call).mockRejectedValue(new Error("No capture"));
  const writeText = vi.fn();
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(public data: Record<string, Promise<Blob>>) {}
    },
  );
  const write = vi.fn(async (items) => {
    await items[0].data["text/plain"];
  });
  vi.stubGlobal("navigator", { clipboard: { write, writeText } });
  await expect(copyCaptureText("capture")).rejects.toThrow("No capture");
  expect(write).toHaveBeenCalledOnce();
  expect(writeText).not.toHaveBeenCalled();
});
