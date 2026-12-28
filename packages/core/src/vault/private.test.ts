// The one folder test every classifier uses.
import { describe, expect, it } from "vitest";
import { inPrivateFolder } from "./private.ts";

describe("whether a path is in the Private folder", () => {
  it("whatever its case or Unicode form, and never a folder whose name only begins so", () => {
    for (const p of [
      "Private",
      "Private/A.md",
      "Pr\u0131vate/A.md",
      "private/A.md",
      "PRIVATE",
      "Private/Deep/A.md",
    ])
      expect(inPrivateFolder(p), p).toBe(true);
    for (const p of ["Private notes/A.md", "Work/Private/A.md", "Privat/A.md", "Private.md"])
      expect(inPrivateFolder(p), p).toBe(false);
  });

  it("with characters that do not show, anywhere in it: some disks open the same folder by it", () => {
    // Every one a Mac OS Extended disk passes over, tried on one (21 December 2026).
    const unseen = [
      0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x206a, 0x206b,
      0x206c, 0x206d, 0x206e, 0x206f, 0xfeff,
    ].map((c) => String.fromCodePoint(c));
    for (const c of unseen)
      for (const p of [`Pri${c}vate/A.md`, `${c}Private/A.md`, `private${c}/A.md`])
        expect(inPrivateFolder(p), JSON.stringify(p)).toBe(true);
    // A name of your own that needs them stays as it is.
    expect(inPrivateFolder("می\u200cخواهم/A.md")).toBe(false);
  });
});
