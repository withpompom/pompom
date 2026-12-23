import { describe, expect, it } from "vitest";
import { FILE_EXTENSIONS, fileType } from "../../../packages/core/src/search/file-type.ts";
import { fileKind, LISTS } from "./fileKind.ts";

// The drawing a file row shows must say what core says the file is (docs/icons-plan.md, 7c).
describe("fileKind", () => {
  it("holds the same lists as core, no more and no fewer", () => {
    expect(Object.fromEntries(LISTS)).toEqual(FILE_EXTENSIONS);
  });

  it("agrees with core's fileType for every extension core knows, in any capitals", () => {
    for (const [kind, exts] of Object.entries(FILE_EXTENSIONS))
      for (const ext of exts)
        for (const name of [`a/b.${ext}`, `B.${ext.toUpperCase()}`]) {
          expect(fileKind(name)).toBe(kind);
          expect(fileType(name)).toBe(kind);
        }
  });

  it("calls anything else other, as core does", () => {
    for (const name of ["a.zip", "a", "a.", ".pdf/x", "a.constructor", "a.toString", "名字.docx"]) {
      expect(fileKind(name)).toBe("other");
      expect(fileType(name)).toBe("other");
    }
  });
});
