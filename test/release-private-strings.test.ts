// The release's private strings scan (scripts/release/private-strings.ts), on archives made here
// in each tar format the release's systems write: it finds the strings in names and contents, keeps
// own: strings to Pompom's own files, and its log never shows a string or a name that holds one.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nameHash,
  readStrings,
  readTarGz,
  readZip,
  report,
  scanArchive,
  textViews,
} from "../scripts/release/private-strings.ts";
import { blocks, crafted, header, pax } from "./tar-craft.ts";

const STRINGS = [
  "# test strings",
  "i:Alice-Private",
  "re:\\(Me, \\d",
  "own:LEAP",
  "Pikachoo",
  "私人日记",
].join("\n");
const SCRIPT = join(import.meta.dirname, "../scripts/release/private-strings.ts");
const NAME = "pompom-0.1.0-linux-x64";
// Longer than a tar header's 100 bytes, in folders short enough for ustar's prefix.
const LONG = `share/apps/web/dist/assets/${"a".repeat(60)}/${"b".repeat(60)}-AbCd0001.js`;
const BSD = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar");

let dir: string;
const put = (rel: string, body: string | Buffer) => {
  mkdirSync(dirname(join(dir, NAME, rel)), { recursive: true });
  writeFileSync(join(dir, NAME, rel), body);
};
const archive = (format: string) => {
  const out = join(dir, `${NAME}-${format}.tar.gz`);
  // GNU tar calls its own format gnu; bsdtar, gnutar. No Mac metadata or extended attributes, as
  // the bundle's own (scripts/bundle/sources.ts, neutralTar): the scan refuses what it cannot read.
  const as = !BSD && format === "gnutar" ? "gnu" : format;
  const mac = BSD ? ["--no-mac-metadata"] : [];
  execFileSync("tar", [
    ...mac,
    "--no-xattrs",
    "--no-acls",
    "--format",
    as,
    "-czf",
    out,
    "-C",
    dir,
    NAME,
  ]);
  return out;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-strings-test-"));
  put("VERSION", "0.1.0\n");
  put("lib/main.js", "console.log('nothing here')");
  put("lib/node_modules/x/index.js", "LEAP is theirs to say");
  put(LONG, "fine");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the release's private strings scan", () => {
  // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
  it.skipIf(process.platform === "win32")(
    "passes an archive with none of the strings, and reads every entry's long name",
    () => {
      for (const format of ["pax", "gnutar", "ustar"]) {
        const path = archive(format);
        const bytes = readFileSync(path);
        const names = readTarGz(bytes).map((e) => e.name);
        expect(names).toContain(`${NAME}/${LONG}`);
        expect(scanArchive(bytes, readStrings(STRINGS), path).hits).toEqual([]);
      }
    },
  );

  // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
  it.skipIf(process.platform === "win32")(
    "finds the strings in names and in contents, however written, and own: in own files only",
    () => {
      put("share/notes/alice-private.txt", "x");
      put("lib/index-worker.js", Buffer.from("Pikachoo", "utf16le"));
      put("lib/keyring-worker.js", "var t='\\u79c1\\u4eba\\u65e5\\u8bb0', l='LEAP';");
      put(LONG, "said (Me, 9 October)");
      symlinkSync("VERSION", join(dir, NAME, "link"));
      for (const format of ["pax", "gnutar"]) {
        const path = archive(format);
        const { hits } = scanArchive(readFileSync(path), readStrings(STRINGS), path);
        const by = (n: string) =>
          hits
            .filter((h) => h.name === `${NAME}/${n}`)
            .map((h) => h.rule)
            .sort();
        expect(by("share/notes/alice-private.txt")).toEqual([1]);
        expect(by("lib/index-worker.js")).toEqual([4]);
        expect(by("lib/keyring-worker.js")).toEqual([3, 5]);
        expect(by(LONG)).toEqual([2]);
        expect(by("lib/node_modules/x/index.js")).toEqual([]);
        expect(by("link")).toEqual([0]);
      }
    },
  );

  // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
  it.skipIf(process.platform === "win32")(
    "reports a count, the rule's number and a keyed hash, never the text or the name",
    () => {
      put("share/notes/Alice-Private.txt", "Pikachoo");
      const path = archive("pax");
      const hits = scanArchive(readFileSync(path), readStrings(STRINGS), path).hits;
      const lines = report(hits, STRINGS).join("\n");
      const name = `${NAME}/share/notes/Alice-Private.txt`;
      expect(lines).toBe(
        `  rule 1: 1 matched: ${nameHash(STRINGS, name)}\n  rule 4: 1 matched: ${nameHash(STRINGS, name)}`,
      );
      expect(lines.toLowerCase()).not.toMatch(/alice|pikachoo|notes/);
      // The hash needs the strings: the same name under other strings hashes otherwise.
      expect(nameHash(`${STRINGS}\nother`, name)).not.toBe(nameHash(STRINGS, name));
    },
  );

  // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
  it.skipIf(process.platform === "win32")(
    "runs from the environment, records what passed, and keeps names off GitHub's runners",
    () => {
      const passing = archive("pax");
      const record = join(dir, "scanned");
      const env = { ...process.env, PRIVATE_STRINGS: STRINGS, GITHUB_ACTIONS: "" };
      const ok = spawnSync("node", [SCRIPT, "--record", record, passing], {
        env,
        encoding: "utf8",
      });
      expect(ok.status).toBe(0);
      expect(readFileSync(record, "utf8")).toMatch(
        new RegExp(`^[0-9a-f]{64}  ${NAME}-pax\\.tar\\.gz\\n$`),
      );

      put("share/notes/alice-private.txt", "私人日记");
      const failing = archive("gnutar");
      const bad = spawnSync("node", [SCRIPT, failing], { env, encoding: "utf8" });
      expect(bad.status).toBe(1);
      expect(`${bad.stdout}${bad.stderr}`).toMatch(/rule 1: 1 matched: [0-9a-f]{16}\n/);
      expect(`${bad.stdout}${bad.stderr}`.toLowerCase()).not.toMatch(/alice|私人日记|notes/);

      const named = spawnSync("node", [SCRIPT, "--names", failing], {
        env: { ...env, GITHUB_ACTIONS: "true" },
        encoding: "utf8",
      });
      expect(named.status).toBe(1);
      expect(named.stderr).toMatch(/never on GitHub's runners/);
      expect(named.stdout).not.toMatch(/alice/);
    },
  );

  // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
  it.skipIf(process.platform === "win32")(
    "refuses too few strings, and a regular expression that does not parse, by number alone",
    () => {
      const few = spawnSync("node", [SCRIPT, archive("pax")], {
        env: { ...process.env, PRIVATE_STRINGS: "# none\n" },
        encoding: "utf8",
      });
      expect(few.status).toBe(1);
      expect(few.stderr).toMatch(/Only 0 private strings/);
      expect(() => readStrings("a\nre:(Secret-Unclosed\n")).toThrow(
        /^Private string 2 is not a regular expression that parses\.$/,
      );
    },
  );

  // Codex's recheck: an archive's headers read as tar reads them, or the archive refused.
  describe("reads an archive's headers as tar does", () => {
    const strings = readStrings(STRINGS);
    const rules = (gz: Buffer, name: string) =>
      scanArchive(gz, strings, "crafted.tar.gz")
        .hits.filter((h) => h.name === name)
        .map((h) => h.rule)
        .sort();

    // These Mac or Linux release archive fixtures use Unix tar and never run on Windows.
    it.skipIf(process.platform === "win32")(
      "takes a pax size over a zero ordinary size, as tar does",
      () => {
        // The first block of contents is zeros, so a reader keeping the ordinary size of 0 would
        // read nothing and stop at what looks like the archive's end.
        const body = Buffer.concat([Buffer.alloc(512), Buffer.from("hid Pikachoo here")]);
        const payload = Buffer.concat([body, Buffer.alloc(1024 - body.length)]);
        const gz = crafted(pax({ size: "1024" }), header(`${NAME}/notes.txt`), payload);
        expect(rules(gz, `${NAME}/notes.txt`)).toEqual([4]);
        // The system's tar reads it so too.
        writeFileSync(join(dir, "crafted.tar.gz"), gz);
        mkdirSync(join(dir, "out"));
        execFileSync("tar", ["-xzf", join(dir, "crafted.tar.gz"), "-C", join(dir, "out")]);
        expect(readFileSync(join(dir, "out", NAME, "notes.txt"), "latin1")).toContain("Pikachoo");
      },
    );

    it("takes a pax path and linkpath over the ordinary name and link", () => {
      const gz = crafted(
        pax({ path: `${NAME}/notes/Alice-Private.txt` }),
        header(`${NAME}/innocent.txt`, { size: 2 }),
        blocks(Buffer.from("ok")),
        pax({ linkpath: "/home/Pikachoo/notes" }),
        header(`${NAME}/link`, { type: "2", link: "VERSION" }),
      );
      const names = readTarGz(gz).map((e) => e.name);
      expect(names).toEqual([`${NAME}/notes/Alice-Private.txt`, `${NAME}/link`]);
      expect(rules(gz, `${NAME}/notes/Alice-Private.txt`)).toEqual([1]);
      expect(rules(gz, `${NAME}/link`)).toEqual([0, 4]);
    });

    it("takes GNU's long names and long links", () => {
      const long = `${NAME}/${"d".repeat(90)}/Alice-Private-${"e".repeat(40)}.txt`;
      const target = `${"f".repeat(100)}/Pikachoo`;
      const gnu = "ustar  \0";
      const name = Buffer.from(`${long}\0`);
      const link = Buffer.from(`${target}\0`);
      const gz = crafted(
        header("././@LongLink", { type: "L", size: name.length, magic: gnu }),
        blocks(name),
        header(long.slice(0, 99), { size: 2, magic: gnu }),
        blocks(Buffer.from("ok")),
        header("././@LongLink", { type: "K", size: link.length, magic: gnu }),
        blocks(link),
        header(`${NAME}/l`, { type: "2", link: target.slice(0, 99), magic: gnu }),
      );
      expect(readTarGz(gz).map((e) => e.name)).toEqual([long, `${NAME}/l`]);
      expect(rules(gz, long)).toEqual([1]);
      expect(rules(gz, `${NAME}/l`)).toEqual([0, 4]);
    });

    it("refuses a sparse entry, and every other header it does not read", () => {
      const file = header(`${NAME}/f`, { size: 2 });
      const ok = blocks(Buffer.from("ok"));
      const refused: [string, Buffer][] = [
        ["sparse", crafted(header(`${NAME}/f`, { type: "S", size: 2 }), ok)],
        ["sparse", crafted(pax({ "GNU.sparse.major": "1", "GNU.sparse.minor": "0" }), file, ok)],
        ["sparse", crafted(pax({ "GNU.sparse.size": "4096" }), file, ok)],
        ["a type it does not read", crafted(pax({ comment: "x" }, "g"), file, ok)],
        [
          "an extended header key it does not read",
          crafted(pax({ "SCHILY.xattr.user.x": "y" }), file, ok),
        ],
        [
          "an extended header it cannot read",
          crafted(header("x", { type: "x", size: 5 }), blocks(Buffer.from("9 a=b")), file, ok),
        ],
        ["a size it cannot read", crafted(pax({ size: "-1" }), file, ok)],
        ["checksum is wrong", crafted(header(`${NAME}/f`, { size: 2, sum: 1 }), ok)],
        ["contents on a link", crafted(header(`${NAME}/l`, { type: "2", size: 2 }), ok)],
        ["two extended headers", crafted(pax({ path: "a" }), pax({ path: "b" }), file, ok)],
        ["no entry after it", crafted(pax({ path: "a" }))],
        [
          "data after its end",
          gzipSync(Buffer.concat([file, ok, Buffer.alloc(512), file, ok, Buffer.alloc(1024)])),
        ],
        [
          // Codex's second recheck: tars differ on these, so they are refused.
          "a ustar variant it does not read",
          crafted(header(`${NAME}/f`, { size: 2, magic: "ustar\u0000\u0000\u0000" }), ok),
        ],
        [
          "both a GNU long name and a pax one",
          crafted(
            header("././@LongLink", { type: "L", size: 6, magic: "ustar  \u0000" }),
            blocks(Buffer.from("x/a.md")),
            pax({ path: "x/b.md" }),
            file,
            ok,
          ),
        ],
        [
          "ends inside an entry",
          gzipSync(Buffer.concat([header(`${NAME}/f`, { size: 4096 }), ok])),
        ],
      ];
      for (const [why, gz] of refused) {
        expect(() => readTarGz(gz), why).toThrow(new RegExp(why));
        expect(() => scanArchive(gz, strings, "crafted.tar.gz"), why).toThrow(new RegExp(why));
      }
    });

    it.each([
      ["one trailing zero byte", Buffer.of(0)],
      ["a zero byte followed by a ZIP", Buffer.concat([Buffer.of(0), zipBytes([{}])])],
      ["a second gzip member", gzipSync("")],
    ] as const)("refuses %s after the gzip member", (_, tail) => {
      const gz = crafted(header("file"));
      expect(() => readTarGz(Buffer.concat([gz, tail]))).toThrow("data after the gzip member");
    });

    it("fails the run on an archive it refuses, naming nothing in it", () => {
      const gz = crafted(
        pax({ "GNU.sparse.major": "1", path: `${NAME}/Alice-Private` }),
        header("f"),
      );
      writeFileSync(join(dir, "sparse.tar.gz"), gz);
      const r = spawnSync("node", [SCRIPT, join(dir, "sparse.tar.gz")], {
        env: { ...process.env, PRIVATE_STRINGS: STRINGS, GITHUB_ACTIONS: "" },
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/has a sparse entry/);
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/Alice/);
    });
  });
});

describe("text written as UTF-16", () => {
  // Node 24.21.0 can write past its own memory when the bytes are odd in number and in address: the
  // 0.1.1 release's scan was stopped by it, on a picture stored whole in the Windows zip.
  it("is decoded in whole pairs, wherever the file begins and however long it is", () => {
    const decode = vi.spyOn(Buffer.prototype, "toString");
    try {
      for (const start of [0, 1])
        for (const odd of [0, 1]) {
          const words = Buffer.from(`${"x".repeat(400)}Pikachoo`, "utf16le");
          const file = Buffer.alloc(start + words.length + odd, 0x41);
          words.copy(file, start);
          decode.mockClear();
          const { views } = textViews(file.subarray(start));
          const pieces = decode.mock.contexts.filter(
            (_, i) => decode.mock.calls[i]?.[0] === "utf16le",
          ) as Buffer[];
          expect(pieces.map((b) => b.length)).toEqual([words.length, words.length]);
          expect(views.some((v) => v.endsWith("Pikachoo"))).toBe(true);
        }
    } finally {
      decode.mockRestore();
    }
  });

  it("is read either way round, and down to a single pair", () => {
    const big = Buffer.from("Pikachoo", "utf16le").swap16();
    expect(textViews(big).views.at(2)).toBe("Pikachoo");
    // The raw bytes, then the pair read each way; a last odd byte stays in the raw view alone.
    expect(textViews(Buffer.from([0x41, 0, 0x5a])).views.slice(0, 2)).toEqual(["A\0Z", "A"]);
    expect(textViews(Buffer.from([0x41, 0])).views.slice(0, 2)).toEqual(["A\0", "A"]);
    expect(textViews(Buffer.from([0x41])).views).toEqual(["A"]);
    expect(textViews(Buffer.alloc(0)).views).toEqual([""]);
  });
});

describe("gzip streams inside a file", () => {
  it("are read past a header naming a file, as well as a plain one (audit, Codex)", async () => {
    const { gzipsInside } = await import("../scripts/release/private-strings.ts");
    const words = Buffer.from("a phrase that must be found");
    const plain = gzipSync(words);
    // The same stream with FNAME set and a name after the 10-byte header.
    const named = Buffer.concat([
      plain.subarray(0, 3),
      Buffer.from([0x08]),
      plain.subarray(4, 10),
      Buffer.from("notes.txt\0"),
      plain.subarray(10),
    ]);
    const inside = (g: Buffer) => Buffer.concat([Buffer.from("PNG...."), g, Buffer.from("tail")]);
    expect(gzipsInside(inside(plain)).map(String)).toContain(String(words));
    expect(gzipsInside(inside(named)).map(String)).toContain(String(words));
  });
});

interface ZipFile {
  name?: string;
  body?: Buffer;
  method?: number;
  flags?: number;
  packed?: Buffer;
  mode?: number;
  localExtra?: Buffer;
  centralExtra?: Buffer;
  comment?: Buffer;
  after?: Buffer;
  edit?: (local: Buffer, central: Buffer) => void;
}

function zipBytes(
  files: ZipFile[],
  options: {
    prefix?: Buffer;
    beforeDirectory?: Buffer;
    comment?: Buffer;
    editEnd?: (end: Buffer) => void;
  } = {},
): Buffer {
  const empty = Buffer.alloc(0);
  const localParts = [options.prefix ?? empty];
  const directory: Buffer[] = [];
  let offset = options.prefix?.length ?? 0;
  for (const file of files) {
    const name = Buffer.from(file.name ?? "bundle/file", "latin1");
    const body = file.body ?? Buffer.from("ok");
    const method = file.method ?? 0;
    const packed = file.packed ?? (method === 8 ? deflateRawSync(body) : body);
    const localExtra = file.localExtra ?? empty;
    const centralExtra = file.centralExtra ?? empty;
    const comment = file.comment ?? empty;
    const after = file.after ?? empty;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(method === 8 ? 20 : 10, 4);
    local.writeUInt16LE(file.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x031e, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE((file.mode ?? 0o100644) * 0x10000, 38);
    central.writeUInt32LE(offset, 42);
    file.edit?.(local, central);
    localParts.push(local, name, localExtra, packed, after);
    directory.push(central, name, centralExtra, comment);
    offset += local.length + name.length + localExtra.length + packed.length + after.length;
  }
  const before = options.beforeDirectory ?? empty;
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset + before.length, 16);
  end.writeUInt16LE(options.comment?.length ?? 0, 20);
  options.editEnd?.(end);
  return Buffer.concat([...localParts, before, central, end, options.comment ?? empty]);
}

describe("the release's ZIP scan", () => {
  const strings = readStrings(STRINGS);
  const win = "pompom-0.1.0-win32-x64";
  const zipName = `${win}.zip`;
  const byte = Buffer.of(1);
  it("finds private strings in stored and deflated files, file names and an embedded gzip", () => {
    const files = [
      { name: "stored", body: Buffer.from("Pikachoo") },
      { name: "deflated", method: 8, body: Buffer.from("Pikachoo") },
      { name: "Pikachoo.txt" },
      { name: "binary", body: Buffer.concat([byte, gzipSync("Pikachoo"), byte]) },
    ];
    expect(scanArchive(zipBytes(files), strings, zipName)).toEqual({
      entries: 4,
      hits: files.map(({ name }) => ({ rule: 4, name })),
    });
  });
  it("reports links and other special files as rule 0", () => {
    const files = [
      { name: "link", mode: 0xa1ff, body: Buffer.from("target") },
      { name: "fifo", mode: 0x11a4 },
    ];
    expect(scanArchive(zipBytes(files), strings, zipName).hits).toEqual(
      files.map(({ name }) => ({ rule: 0, name })),
    );
  });
  it("keeps own: words out of the Windows Node scan and finds them in Pompom's own file", () => {
    const body = Buffer.from("LEAP");
    const node = { name: `${win}/libexec/node.exe`, body };
    const own = { name: `${win}/lib/main.js`, body };
    expect(scanArchive(zipBytes([node, own]), strings, zipName).hits).toEqual([
      { rule: 3, name: own.name },
    ]);
  });
  it("reports own:LEAP in a Linux tarball's libexec/node.exe", () => {
    const name = `${NAME}/libexec/node.exe`;
    const body = Buffer.from("LEAP");
    const tar = crafted(header(name, { size: body.length }), blocks(body));
    expect(scanArchive(tar, strings, `${NAME}.tar.gz`).hits).toEqual([{ rule: 3, name }]);
  });
  it("requires the Windows ZIP name and its matching root to exempt node.exe", () => {
    const node = { name: `${win}/libexec/node.exe`, body: Buffer.from("LEAP") };
    const bytes = zipBytes([node]);
    for (const archive of [`${NAME}.zip`, "pompom-0.1.1-win32-x64.zip"]) {
      expect(scanArchive(bytes, strings, archive).hits).toEqual([{ rule: 3, name: node.name }]);
    }
  });

  it("refuses an entry over the inflated entry limit before inflating it", () => {
    const body = Buffer.alloc(17);
    const limits = { entry: 16, total: 64 };
    for (const packed of [deflateRawSync(body), Buffer.alloc(0)]) {
      expect(() => readZip(zipBytes([{ method: 8, body, packed }]), limits)).toThrow(
        "inflated entry size exceeds the entry limit",
      );
    }
  });
  it("refuses the first entry over the cumulative inflated limit before inflating it", () => {
    const body = Buffer.alloc(16);
    const files = Array.from({ length: 12 }, (_, i) => ({ name: `bundle/${i}`, method: 8, body }));
    const limits = { entry: 16, total: 64 };
    expect(readZip(zipBytes(files.slice(0, 4)), limits)).toHaveLength(4);
    // The fifth stream alone would fail to inflate in the second archive.
    const brokenFifth = files.map((file, i) =>
      i === 4 ? { ...file, packed: Buffer.alloc(0) } : file,
    );
    for (const entries of [files, brokenFifth]) {
      expect(() => readZip(zipBytes(entries), limits)).toThrow(
        "inflated archive size exceeds the cumulative limit",
      );
    }
  });
  it.each([
    ["bundle/a", "bundle/a/b"],
    ["bundle/a/b", "bundle/a"],
    ["bundle/A", "bundle/a/b"],
  ])("refuses a file/folder clash between %s and %s", (first, second) => {
    expect(() => readZip(zipBytes([{ name: first }, { name: second }]))).toThrow(
      "file name also used as a folder",
    );
  });
  it.each([
    ["deflated", 8, 10],
    ["stored", 0, 20],
  ] as const)("refuses a %s entry with the wrong version in both headers", (_, method, version) => {
    const bytes = zipBytes([
      {
        method,
        edit(local, central) {
          local.writeUInt16LE(version, 4);
          central.writeUInt16LE(version, 6);
        },
      },
    ]);
    expect(() => readZip(bytes)).toThrow("version needed does not match the compression method");
  });
  it("records the ZIP's SHA-256 and supplied name", () => {
    const bytes = zipBytes([{ name: `${win}/lib/node_modules/@scope/a+b(1)/com10!.js` }]);
    const sum = createHash("sha256").update(bytes).digest("hex");
    const path = join(dir, zipName);
    writeFileSync(path, bytes);
    const record = join(dir, "record");
    const result = spawnSync("node", [SCRIPT, "--record", record, path], {
      env: { ...process.env, PRIVATE_STRINGS: STRINGS },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(record, "utf8")).toBe(`${sum}  ${zipName}\n`);
  });

  it.each([
    ["a ZIP named .tar.gz", "renamed.tar.gz", zipBytes([{}]), "invalid gzip stream"],
    ["a tar.gz named .zip", "renamed.zip", crafted(header("file")), "missing ZIP end record"],
    ["an unknown suffix", "renamed.tgz", crafted(header("file")), "Unsupported archive suffix"],
  ] as const)("refuses %s at the command line", (_, name, bytes, reason) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    const result = spawnSync("node", [SCRIPT, path], {
      env: { ...process.env, PRIVATE_STRINGS: STRINGS },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
  });

  const one = (options: ZipFile) => zipBytes([options]);
  const headers = (edit: NonNullable<ZipFile["edit"]>) => one({ edit });
  const end = (editEnd: (buf: Buffer) => void) => zipBytes([{}], { editEnd });
  const localName = one({});
  localName[30] = 88;
  const badCrc = one({});
  badCrc[30 + "bundle/file".length] = 88;
  const extra = Buffer.from([0x55, 0x54, 0, 0]);
  // Zip64 field 0x0001 supplies the eight-byte size in place of the ordinary size marker.
  const zip64Size = Buffer.from([1, 0, 8, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeUInt32LE(1, 16);
  const withLocator = one({});
  const locatorAt = withLocator.length - 22;
  const located = Buffer.concat([
    withLocator.subarray(0, locatorAt),
    locator,
    withLocator.subarray(locatorAt),
  ]);

  it.each(Array.from('<>"|?*'))("refuses the Windows-reserved character %s in a name", (ch) => {
    expect(() => scanArchive(one({ name: `lib/a${ch}b.js` }), strings, zipName)).toThrow(
      "Windows-reserved character",
    );
  });
  it.each([".", " "])("refuses a name part ending in %j", (ending) => {
    expect(() => scanArchive(one({ name: `lib${ending}/a.js` }), strings, zipName)).toThrow(
      "name part ending in a dot or space",
    );
  });
  it.each(["CON", "prn", "Aux", "nul.txt", "CoM0", "nUl .txt", "com9.log", "lpt0.js", "LPT9"])(
    "refuses the Windows device name %s",
    (device) => {
      expect(() => scanArchive(one({ name: `lib/${device}/file` }), strings, zipName)).toThrow(
        "Windows device name",
      );
    },
  );

  const cases: [string, string, Buffer][] = [
    ["a disagreeing local name", "local name disagrees with the central name", localName],
    [
      "a disagreeing local compressed size",
      "local header disagrees with the central entry",
      headers((l) => l.writeUInt32LE(1, 18)),
    ],
    [
      "a disagreeing local uncompressed size",
      "local header disagrees with the central entry",
      headers((l) => l.writeUInt32LE(1, 22)),
    ],
    [
      "a disagreeing local method",
      "local header disagrees with the central entry",
      headers((l) => l.writeUInt16LE(8, 8)),
    ],
    [
      "a disagreeing local CRC",
      "local header disagrees with the central entry",
      headers((l) => l.writeUInt32LE(1, 14)),
    ],
    [
      "disagreeing flags",
      "local header disagrees with the central entry",
      headers((l) => l.writeUInt16LE(8, 6)),
    ],
    ["a local extra field", "local extra field", one({ localExtra: extra })],
    ["a central extra field", "central extra field", one({ centralExtra: extra })],
    ["a data descriptor flag", "unsupported entry flags", one({ flags: 8 })],
    [
      "a Zip64 extra field",
      "central extra field",
      one({
        localExtra: zip64Size,
        centralExtra: zip64Size,
        edit: (l, c) => {
          l.writeUInt32LE(0xffffffff, 22);
          c.writeUInt32LE(0xffffffff, 24);
        },
      }),
    ],
    ["a Zip64 locator 20 bytes before the end record", "Zip64 locator", located],
    [
      "a Zip64 size marker",
      "Zip64 entry",
      headers((l, c) => {
        l.writeUInt32LE(0xffffffff, 22);
        c.writeUInt32LE(0xffffffff, 24);
      }),
    ],
    ["a Zip64 offset marker", "Zip64 entry", headers((_, c) => c.writeUInt32LE(0xffffffff, 42))],
    [
      "a Zip64 count marker",
      "Zip64 end record",
      end((e) => {
        e.writeUInt16LE(0xffff, 8);
        e.writeUInt16LE(0xffff, 10);
      }),
    ],
    ["a second disk", "the disk numbers or counts disagree", end((e) => e.writeUInt16LE(1, 4))],
    [
      "a directory on another disk",
      "the disk numbers or counts disagree",
      end((e) => e.writeUInt16LE(1, 6)),
    ],
    [
      "an entry on another disk",
      "entry is not Unix on disk zero",
      headers((_, c) => c.writeUInt16LE(1, 34)),
    ],
    [
      "a wrong per-disk count",
      "the disk numbers or counts disagree",
      end((e) => e.writeUInt16LE(0, 8)),
    ],
    [
      "a prepended stub",
      "local entries do not cover the archive in order",
      zipBytes([{}], { prefix: byte }),
    ],
    ["a trailing byte", "missing ZIP end record", Buffer.concat([one({}), byte])],
    [
      "a declared archive comment without comment bytes",
      "archive comment",
      end((e) => e.writeUInt16LE(1, 20)),
    ],
    [
      "an archive comment",
      "missing ZIP end record",
      zipBytes([{}], { comment: Buffer.from("comment") }),
    ],
    ["an entry comment", "entry comment", one({ comment: byte })],
    [
      "an end record found only by searching back",
      "missing ZIP end record",
      Buffer.concat([one({}), Buffer.alloc(22)]),
    ],
    [
      "a wrong entry count",
      "unused bytes or wrong entry count",
      end((e) => {
        e.writeUInt16LE(0, 8);
        e.writeUInt16LE(0, 10);
      }),
    ],
    [
      "a wrong directory size",
      "wrong central directory bounds",
      end((e) => e.writeUInt32LE(e.readUInt32LE(12) - 1, 12)),
    ],
    [
      "a wrong directory offset",
      "wrong central directory bounds",
      end((e) => e.writeUInt32LE(e.readUInt32LE(16) - 1, 16)),
    ],
    [
      "overlapping entries",
      "local entries do not cover the archive in order",
      zipBytes([
        {},
        { name: "bundle/next", edit: (_, c) => c.writeUInt32LE(c.readUInt32LE(42) - 1, 42) },
      ]),
    ],
    [
      "a gap between entries",
      "local entries do not cover the archive in order",
      zipBytes([{ after: byte }, { name: "bundle/next" }]),
    ],
    [
      "a gap before the directory",
      "unused bytes or wrong entry count",
      zipBytes([{}], { beforeDirectory: byte }),
    ],
    ["a folder name", "folder entry", one({ name: "folder/" })],
    ["a Unix folder mode", "folder entry", one({ mode: 0o40755 })],
    ["a DOS folder attribute", "folder entry", headers((_, c) => (c[38] = 0x10))],
    ["flag bit 11", "unsupported entry flags", one({ flags: 1 << 11 })],
    ["a non-ASCII name byte", "name outside printable ASCII", one({ name: "caf\xe9" })],
    ["a control byte in a name", "name outside printable ASCII", one({ name: "a\nb" })],
    ["a duplicate name", "duplicate entry name", zipBytes([{}, {}])],
    ["names equal ignoring case", "duplicate entry name", zipBytes([{ name: "a" }, { name: "A" }])],
    [
      "a backslash in a name",
      "name that unpackers place differently",
      one({ name: "bundle\\file" }),
    ],
    ["a drive letter in a name", "name that unpackers place differently", one({ name: "C:file" })],
    ["an absolute name", "name that unpackers place differently", one({ name: "/bundle/file" })],
    [
      "a .. part in a name",
      "name that unpackers place differently",
      one({ name: "bundle/../file" }),
    ],
    ["a . part in a name", "name that unpackers place differently", one({ name: "bundle/./file" })],
    [
      "an empty part in a name",
      "name that unpackers place differently",
      one({ name: "bundle//file" }),
    ],
    ["method 12", "unsupported compression method", one({ method: 12 })],
    ["encryption", "unsupported entry flags", one({ flags: 1 })],
    ["a non-Unix origin", "entry is not Unix on disk zero", headers((_, c) => (c[5] = 0))],
    [
      "a stored size different from the content length",
      "wrong content size or CRC",
      headers((l, c) => {
        l.writeUInt32LE(1, 22);
        c.writeUInt32LE(1, 24);
      }),
    ],
    [
      "a deflated size different from the content length",
      "wrong content size or CRC",
      one({
        method: 8,
        edit: (l, c) => {
          l.writeUInt32LE(3, 22);
          c.writeUInt32LE(3, 24);
        },
      }),
    ],
    [
      "unused bytes in a deflated entry",
      "unused bytes after deflate",
      one({
        method: 8,
        after: byte,
        edit: (l, c) => {
          const size = l.readUInt32LE(18) + 1;
          l.writeUInt32LE(size, 18);
          c.writeUInt32LE(size, 20);
        },
      }),
    ],
    [
      "deflate output longer than the stated size",
      "deflate output exceeds the stated size",
      one({
        method: 8,
        edit: (l, c) => {
          l.writeUInt32LE(1, 22);
          c.writeUInt32LE(1, 24);
        },
      }),
    ],
    [
      "a cut-off deflate stream",
      "incomplete deflate stream",
      one({ method: 8, packed: deflateRawSync("ok").subarray(0, -1) }),
    ],
    ["a bad content CRC", "wrong content size or CRC", badCrc],
  ];
  it.each(cases)("refuses %s", (_, reason, bytes) => {
    expect(() => scanArchive(bytes, strings, zipName)).toThrow(
      new Error(`Malformed archive: ${reason}.`),
    );
  });
});
