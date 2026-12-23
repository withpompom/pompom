import { describe, expect, it } from "vitest";
import { answered } from "./shell.ts";

const abort = () => Object.assign(new Error("aborted"), { name: "AbortError" });

describe("a question at the terminal", () => {
  it("gives the answer, or the fallback for Return alone", async () => {
    expect(await answered(async () => " n ", "")).toBe("n");
    expect(await answered(async () => "", "yes")).toBe("yes");
  });
  it("counts as unanswered when the caller's limit passes", async () => {
    const c = new AbortController();
    c.abort();
    expect(
      await answered(
        async () => {
          throw abort();
        },
        "",
        c.signal,
      ),
    ).toBeNull();
  });
  it("stops on Ctrl-D, which is not the limit", async () => {
    await expect(
      answered(
        async () => {
          throw abort();
        },
        "",
        new AbortController().signal,
      ),
    ).rejects.toThrow("Stopped.");
  });
});
