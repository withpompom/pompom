// The minimum macOS a Mac bundle's native files declare (scripts/friends/macho.ts;
// docs/release-mac-fallback-plan.md, part 2), on small made-up Mach-O files: each way a file can be
// wrong is refused, and what v0.1.0 shipped passes.
import { describe, expect, it } from "vitest";
import { looksMachO, machoProblems, mustBeMachO } from "../scripts/friends/macho.ts";
import { ARM64, build, fat, legacy, packed, thin, X86_64 } from "./macho-craft.ts";

const ok = (b: Buffer, arch = "arm64", rel = "lib/x.dylib") => machoProblems(b, arch, rel);

describe("the Mac bundle's minimum macOS", () => {
  it("passes what v0.1.0 shipped: build version 14.0, and the older command at 10.13 and 10.7", () => {
    expect(ok(thin(ARM64, [build(packed(14))]))).toEqual([]);
    expect(ok(thin(ARM64, [build(packed(13, 5))]))).toEqual([]);
    expect(ok(thin(X86_64, [legacy(packed(10, 13))]), "x64")).toEqual([]);
    expect(ok(thin(X86_64, [legacy(packed(10, 7))]), "x64")).toEqual([]);
    expect(ok(thin(ARM64, [build(packed(14), 1, 2)]))).toEqual([]);
  });

  it("refuses a minimum past 14.0.0, the patch number included", () => {
    expect(ok(thin(ARM64, [build(packed(14, 0, 1))]))).toEqual([
      "needs macOS 14.0.1, later than 14.0.0",
    ]);
    expect(ok(thin(ARM64, [build(packed(15))]))).toEqual(["needs macOS 15.0.0, later than 14.0.0"]);
    expect(ok(thin(X86_64, [legacy(packed(14, 1))]), "x64")).toEqual([
      "needs macOS 14.1.0, later than 14.0.0",
    ]);
  });

  it("refuses a file that names no minimum, two that disagree, or another platform", () => {
    expect(ok(thin(ARM64, []))).toEqual(["names no minimum macOS"]);
    expect(ok(thin(ARM64, [build(packed(13)), legacy(packed(12))]))).toEqual([
      "names two minimums: 13.0.0 and 12.0.0",
    ]);
    expect(ok(thin(ARM64, [build(packed(14), 2)]))).toEqual(["built for platform 2, not macOS"]);
    expect(ok(thin(ARM64, [{ cmd: 0x25, words: [packed(14), 0] }]))).toEqual([
      "built for an Apple system other than macOS",
    ]);
  });

  it("refuses a thin file for the other processor", () => {
    expect(ok(thin(X86_64, [build(packed(14))]))).toEqual(["built for x86_64, not arm64"]);
  });

  it("reads big-endian and 32-bit thin files, and refuses them: a 64-bit Mac loads neither", () => {
    const loads = "a 32-bit or big-endian image, which a 64-bit Mac does not load";
    expect(ok(thin(ARM64, [build(packed(14))], { big: true }))).toEqual([loads]);
    expect(ok(thin(ARM64, [build(packed(15))], { wide: false }))).toEqual([
      loads,
      "needs macOS 15.0.0, later than 14.0.0",
    ]);
  });

  it("passes a file for macOS and Mac Catalyst together, as Apple's own libraries are, never Catalyst alone", () => {
    expect(ok(thin(ARM64, [build(packed(11)), build(packed(14), 6)]))).toEqual([]);
    expect(ok(thin(ARM64, [build(packed(15)), build(packed(14), 6)]))).toEqual([
      "needs macOS 15.0.0, later than 14.0.0",
    ]);
    expect(ok(thin(ARM64, [build(packed(14), 6)]))).toEqual([
      "built for Mac Catalyst alone, not macOS",
    ]);
  });

  it("says a bounded number of sentences about a file full of faults", () => {
    const many = Array.from({ length: 5000 }, (_, i) => build(packed(15, i % 256, i >> 8)));
    const said = ok(thin(ARM64, many));
    expect(said.length).toBeLessThanOrEqual(12);
    expect(said[0]).toBe("names two minimums: 15.0.0 and 15.1.0");
  });

  it("refuses load commands that do not fit", () => {
    const good = [build(packed(14))];
    expect(ok(thin(ARM64, good, { ncmds: 2 }))).toEqual([
      "load command 2 of 2 lies past sizeofcmds",
    ]);
    expect(ok(thin(ARM64, good, { sizeofcmds: 64 }))).toEqual([
      "its 1 load commands do not fill sizeofcmds exactly",
    ]);
    expect(ok(thin(ARM64, good, { sizeofcmds: 1 << 20 }))).toEqual([
      "its load commands run past its end",
    ]);
    expect(ok(thin(ARM64, [{ ...build(packed(14)), size: 28 }]))).toEqual([
      "load command 1 has a size that does not fit",
    ]);
    expect(
      ok(
        thin(
          ARM64,
          [build(packed(14), 1, 1)].map((c) => ({ ...c, words: c.words.slice(0, 4) })),
        ),
      ),
    ).toEqual(["a build version command whose tool count does not fit"]);
    expect(ok(thin(ARM64, [build(packed(14))]).subarray(0, 20))).toEqual([
      "cut short before its header ends",
    ]);
  });

  it("passes a universal file for both Mac processors, every slice checked, in both table forms", () => {
    const both = [
      { cpu: ARM64, body: thin(ARM64, [build(packed(14))]) },
      { cpu: X86_64, body: thin(X86_64, [legacy(packed(10, 13))]) },
    ];
    expect(ok(fat(both))).toEqual([]);
    expect(ok(fat(both, { wide: true }), "x64")).toEqual([]);
    const late = [both[0], { cpu: X86_64, body: thin(X86_64, [build(packed(15))]) }] as typeof both;
    expect(ok(fat(late))).toEqual(["slice 2 (x86_64): needs macOS 15.0.0, later than 14.0.0"]);
  });

  it("refuses a universal file with no slice for the bundle's processor, or a foreign one", () => {
    expect(ok(fat([{ cpu: X86_64, body: thin(X86_64, [build(packed(14))]) }]))).toEqual([
      "no slice for arm64",
    ]);
    expect(ok(fat([{ cpu: 0x12, body: thin(0x12, [build(packed(14))]) }]))).toEqual([
      "slice 1 is for processor 0x12, not a Mac's",
    ]);
    expect(ok(fat([{ cpu: X86_64, body: thin(ARM64, [build(packed(14))]) }]))).toEqual([
      "slice 1's own header names another processor",
    ]);
  });

  it("refuses a universal table that is broken", () => {
    const body = thin(ARM64, [build(packed(14))]);
    expect(ok(fat([{ cpu: ARM64, body, size: 1 << 20 }]))).toEqual([
      "slice 1 lies outside the file",
    ]);
    expect(ok(fat([{ cpu: ARM64, body, offset: 4 }]))).toEqual(["slice 1 lies outside the file"]);
    expect(ok(fat([{ cpu: ARM64, body, offset: 16388 }]))).toEqual([
      "slice 1 is not aligned as its table says",
    ]);
    // Aligned as the table says (2^12), but arm64 needs a 16 KiB page; Intel's 4 KiB is enough.
    expect(ok(fat([{ cpu: ARM64, body, offset: 4096, align: 12 }]))).toEqual([
      "slice 1 does not start on a 16 KiB page, as macOS needs",
    ]);
    const intel = thin(X86_64, [build(packed(14))]);
    expect(ok(fat([{ cpu: X86_64, body: intel, offset: 4096, align: 12 }]), "x64")).toEqual([]);
    expect(
      ok(
        fat([
          { cpu: ARM64, body, offset: 16384 },
          { cpu: X86_64, body, offset: 16384 },
        ]),
      ),
    ).toEqual(["slice 2 overlaps another"]);
    expect(
      ok(
        fat([
          { cpu: ARM64, body },
          { cpu: ARM64, body },
        ]),
      ),
    ).toEqual(["two slices for arm64"]);
    // arm64 beside arm64e (subtype 2), as Apple's own files ship: two kinds, not two of one. The
    // table's subtype must be the slice's own.
    const arm64e = thin(ARM64, [build(packed(14))], { sub: 2 });
    expect(
      ok(
        fat([
          { cpu: ARM64, body },
          { cpu: ARM64, sub: 2, body: arm64e },
        ]),
      ),
    ).toEqual([]);
    expect(
      ok(
        fat([
          { cpu: ARM64, body },
          { cpu: ARM64, sub: 2, body },
        ]),
      ),
    ).toEqual(["slice 2's own header names another processor"]);
    expect(ok(fat([{ cpu: ARM64, body }], { count: 9 }))).toEqual([
      "a universal file naming 9 slices",
    ]);
    expect(ok(fat([{ cpu: ARM64, body }], { count: 0 }))).toEqual([
      "a universal file naming 0 slices",
    ]);
  });

  it("refuses arm64e alone, which Node for arm64 does not load, thin or universal", () => {
    const e = thin(ARM64, [build(packed(14))], { sub: 2 });
    expect(ok(e)).toEqual(["built for arm64 subtype 2, not plain arm64"]);
    expect(ok(fat([{ cpu: ARM64, sub: 2, body: e }]))).toEqual(["no slice for arm64"]);
  });

  it("checks the arm64 entry macOS loads just past a 32-bit table's count, like any slice", () => {
    const intel = thin(X86_64, [build(packed(14))]);
    const late = thin(ARM64, [build(packed(15))]);
    // An Intel file whose table counts one slice, with an arm64 entry after it needing macOS 15.
    const hidden = fat(
      [
        { cpu: X86_64, body: intel },
        { cpu: ARM64, body: late },
      ],
      { count: 1 },
    );
    expect(ok(hidden, "x64")).toEqual(["slice 2 (arm64): needs macOS 15.0.0, later than 14.0.0"]);
    // And a good arm64 slice given that way is found, not "no slice for arm64".
    const good = thin(ARM64, [build(packed(14))]);
    const found = fat(
      [
        { cpu: X86_64, body: intel },
        { cpu: ARM64, body: good },
      ],
      { count: 1 },
    );
    expect(ok(found)).toEqual([]);
    // An arm64e entry there is one macOS ignores: so is it here.
    const ignored = fat(
      [
        { cpu: X86_64, body: intel },
        { cpu: ARM64, sub: 2, body: thin(ARM64, [build(packed(15))], { sub: 2 }) },
      ],
      { count: 1 },
    );
    expect(ok(ignored, "x64")).toEqual([]);
  });

  it("refuses an eight-byte 0xcafebabe file and a little-endian universal header: no Java exemption", () => {
    const eight = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 31]);
    expect(ok(eight, "arm64", "lib/a.class")).toEqual(["a universal file naming 31 slices"]);
    const swapped = Buffer.from([0xbe, 0xba, 0xfe, 0xca, 1, 0, 0, 0]);
    expect(ok(swapped)).toEqual([
      "a universal file in little-endian form, which macOS does not load",
    ]);
  });

  it("knows a Mach-O start by its bytes, and which Mac files must be Mach-O", () => {
    expect(looksMachO(Buffer.from("node binary"))).toBe(false);
    expect(looksMachO(thin(ARM64, []))).toBe(true);
    expect(mustBeMachO("libexec/node")).toBe(true);
    expect(mustBeMachO("lib/node_modules/better-sqlite3/prebuilds/darwin-arm64.node")).toBe(true);
    expect(mustBeMachO("lib/node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips.dylib")).toBe(
      true,
    );
    // Another system's native part, whatever its name, must be Mach-O in a Mac bundle too.
    expect(mustBeMachO("lib/node_modules/@napi-rs/keyring-linux-x64-gnu/keyring.node")).toBe(true);
    expect(mustBeMachO("lib/node_modules/better-sqlite3/prebuilds/linux-x64.node")).toBe(true);
    expect(
      mustBeMachO(
        "lib/node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1.20.0",
      ),
    ).toBe(true);
    expect(mustBeMachO("lib/node_modules/x/LICENSE")).toBe(false);
    expect(ok(Buffer.from("text"), "arm64", "libexec/node")).toEqual([
      "is not a Mach-O file, though a Mac bundle's native part",
    ]);
    expect(ok(Buffer.from("text"), "arm64", "lib/main.js")).toEqual([]);
  });
});
