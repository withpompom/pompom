// What a typed `[[` offers in an opened file: the folder's Markdown of every ending, its names kept
// for a few folders at most and forgotten when a grant closes (Codex review 3).
import { describe, expect, it, vi } from "vitest";

const asked: string[] = [];
vi.mock("../api.ts", () => ({
  call: async (_command: string, input: { id: string }) => {
    asked.push(input.id);
    return { files: ["README.md", "docs/Guide.markdown", "notes.txt", "Here.md"] };
  },
  openedFileHref: (g: string, f: string) => `/opened-file/${g}/${f}`,
}));

const { findOpenedTargets, forgetOpenedTargets, openedTargetsKept } = await import("./opened.ts");

describe("an opened folder's [[ targets", () => {
  it("offers every Markdown ending but the file itself, keeps eight folders, forgets at close", async () => {
    const got = await findOpenedTargets({ grant: "g0", file: "Here.md" })("");
    expect(got).toEqual([{ target: "README" }, { target: "Guide", detail: "docs" }]);
    for (let i = 1; i < 12; i++) await findOpenedTargets({ grant: `g${i}`, file: "Here.md" })("");
    expect(openedTargetsKept()).toBe(8);
    forgetOpenedTargets("g11");
    expect(openedTargetsKept()).toBe(7);
    asked.length = 0;
    await findOpenedTargets({ grant: "g11", file: "Here.md" })("");
    expect(asked).toEqual(["g11"]);
  });
});
