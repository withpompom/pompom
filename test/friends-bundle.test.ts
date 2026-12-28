// The checks a bundle passes before a friend is given it (scripts/friends/check.ts), on a small
// bundle made here: one that passes, and one for each way a bundle can fail, including text and
// pictures hidden in the ways a build or an accident can hide them.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { shippedName } from "../packages/core/src/examples/shipped-name.ts";
import { copyShared } from "../scripts/bundle/shared.ts";
import {
  checkBundle,
  type Finding,
  isKnownLeak,
  type KnownLeak,
  leakShape,
  licenceAccepted,
  noticesText,
  type Package,
  packagesFor,
  readKnownLeaks,
  readStrings,
  readsAsTarDoes,
  readsAsUnzipDoes,
  shippedOf,
  windowsLibvips,
  withFileLicence,
} from "../scripts/friends/check.ts";
import { ARM64, build, packed, thin } from "./macho-craft.ts";
import { blocks, crafted, header, pax } from "./tar-craft.ts";

// gitleaks is installed on the Macs that build a friends' bundle, not on CI's runners; the bundle
// check itself refuses to pass without it ("gitleaks could not run"), so only its tests wait for it.
const hasGitleaks = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

let dir: string;
let bundle: string;
let upstream: string;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const STRINGS = [
  "# test strings",
  "i:Secret-Person@example.invalid",
  "re:\\(Me[,)]",
  "own:LEAP",
  "Pikachoo",
  "私人日记",
].join("\n");
// Made up and split, so no scan of this repository mistakes them for real ones.
const ANTHROPIC = `${"sk-ant"}-api03-abcdefghijklmnopqrstuvwxyz`;
const GITHUB = `${"ghp_"}R4nd0mT0k3nV4lu3Xq9Lm2Pz8Wc7Vb6Nn5Kk`;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const put = (root: string, rel: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};

const packages: Package[] = [
  { name: "better-sqlite3", version: "12.0.0", license: "MIT", path: "/nowhere" },
];

let looked: Record<string, { where: string; by: string; on: string }>;
let webPublic: Map<string, string>;

function run(
  o: { gitleaks?: boolean; pkgs?: Package[]; strings?: string; knownLeaks?: KnownLeak[] } = {},
): Finding[] {
  return checkBundle(bundle, {
    root: dir,
    strings: o.strings ?? STRINGS,
    looked,
    packages: o.pkgs ?? packages,
    upstream: (rel) => join(upstream, rel),
    webPublic,
    gitleaks: o.gitleaks ?? false,
    ...(o.knownLeaks ? { knownLeaks: o.knownLeaks } : {}),
  }).findings;
}

// Fixtures must not inherit group-write access from the runner.
const savedUmask = process.umask(0o022);
afterAll(() => {
  process.umask(savedUmask);
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-friends-"));
  bundle = join(dir, "pompom-0.1.0-darwin-arm64");
  upstream = join(dir, "upstream");
  for (const root of [bundle, upstream]) {
    // A Mac bundle's native parts are Mach-O files that declare Pompom's minimum macOS.
    put(root, "libexec/node", thin(ARM64, [build(packed(13, 5))]));
    put(root, "lib/node_modules/better-sqlite3/package.json", '{"name":"better-sqlite3"}');
    put(root, "lib/node_modules/better-sqlite3/LICENSE", "MIT");
    put(
      root,
      "lib/node_modules/better-sqlite3/prebuilds/darwin-arm64.node",
      thin(ARM64, [build(packed(14))]),
    );
  }
  put(bundle, "VERSION", "0.1.0\n");
  put(bundle, "bin/pompom", "#!/bin/sh\nexec node main.js\n");
  put(bundle, "lib/main.js", 'console.log("Pompom");');
  put(bundle, "lib/index-worker.js", "export {};");
  put(
    bundle,
    "share/apps/web/dist/index.html",
    '<!doctype html><title>Pompom</title><script src="/assets/index-AbCd1234.js"></script>',
  );
  put(bundle, "share/apps/web/dist/assets/index-AbCd1234.js", "console.log(1)");
  put(bundle, "share/apps/web/dist/favicon.png", PNG);
  put(bundle, "share/design/mascot/pompom.png", PNG);
  put(bundle, "share/LICENSE", "MIT License");
  put(bundle, "share/design/LICENSE", "Attribution 4.0 International");
  put(
    bundle,
    "THIRD_PARTY_NOTICES.txt",
    noticesText(packages, [], () => "MIT licence text"),
  );
  webPublic = new Map([["favicon.png", sha(PNG)]]);
  looked = { [sha(PNG)]: { where: "the mascot", by: "test", on: "2026-10-18" } };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The bundle's notices with these packages' in them too. */
const notice = (...names: string[]) =>
  put(
    bundle,
    "THIRD_PARTY_NOTICES.txt",
    noticesText(
      [
        ...packages,
        ...names.map((name) => ({ name, version: "1.0.0", license: "MIT", path: "/none-here" })),
      ],
      [],
      () => "MIT licence text",
    ),
  );

const kinds = (f: Finding[]) => f.map((x) => `${x.check}${x.path ? ` ${x.path}` : ""}`);

// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")("the friends' bundle check", () => {
  it("passes a bundle of allowed files, upstream copies as they were, every picture looked at", () => {
    expect(run()).toEqual([]);
  });

  it("refuses another system's native part in a Mac bundle, even one the upstream package holds", () => {
    const part = "lib/node_modules/better-sqlite3/prebuilds/linux-x64.node";
    for (const root of [bundle, upstream]) put(root, part, "MZ, a Windows file");
    expect(run().map((f) => `${f.check} ${f.path}: ${f.detail}`)).toEqual([
      `macos ${part}: is not a Mach-O file, though a Mac bundle's native part`,
    ]);
  });

  it("refuses a Linux program in a Mac bundle whatever its name, and a Mac bundle without Node", () => {
    // reader/pompom-wall is a Linux bundle's extensionless helper; the allowlist admits the path.
    put(bundle, "reader/pompom-wall", "\x7fELF and the rest");
    for (const root of [bundle, upstream]) rmSync(join(root, "libexec/node"));
    expect(run().map((f) => `${f.check} ${f.path}: ${f.detail}`)).toEqual(
      expect.arrayContaining([
        "macos reader/pompom-wall: a Linux program (ELF), which a Mac bundle never holds",
        "macos libexec/node: missing: a Mac bundle starts Node from here",
      ]),
    );
  });

  it("refuses a Mac bundle's native file that needs a later macOS or is not Mach-O at all", () => {
    const part = "lib/node_modules/better-sqlite3/prebuilds/darwin-arm64.node";
    for (const root of [bundle, upstream]) {
      put(root, part, thin(ARM64, [build(packed(15))]));
      put(root, "libexec/node", "node binary");
    }
    expect(run().map((f) => `${f.check} ${f.path}: ${f.detail}`)).toEqual([
      `macos ${part}: needs macOS 15.0.0, later than 14.0.0`,
      "macos libexec/node: is not a Mach-O file, though a Mac bundle's native part",
    ]);
  });

  it("passes a Linux bundle's keyring module and thread, and only its glibc part", () => {
    // A Linux bundle by name: in a Mac bundle any native part that is not Mach-O is a finding.
    const linux = join(dir, "pompom-0.1.0-linux-arm64");
    renameSync(bundle, linux);
    bundle = linux;
    for (const root of [bundle, upstream]) {
      put(root, "lib/node_modules/@napi-rs/keyring/index.js", "module.exports = {};");
      put(root, "lib/node_modules/@napi-rs/keyring/package.json", '{"name":"@napi-rs/keyring"}');
      put(root, "lib/node_modules/@napi-rs/keyring-linux-arm64-gnu/package.json", "{}");
      put(
        root,
        "lib/node_modules/@napi-rs/keyring-linux-arm64-gnu/keyring.linux-arm64-gnu.node",
        "n",
      );
      put(
        root,
        "lib/node_modules/@napi-rs/keyring-linux-arm64-musl/keyring.linux-arm64-musl.node",
        "n",
      );
    }
    put(bundle, "lib/keyring-worker.js", "export {};");
    notice("@napi-rs/keyring", "@napi-rs/keyring-linux-arm64-gnu");
    expect(kinds(run())).toEqual([
      "allowlist lib/node_modules/@napi-rs/keyring-linux-arm64-musl/keyring.linux-arm64-musl.node",
    ]);
  });

  it("passes every program file the bundle's build writes into lib/ and share/apps, with its licence notes", () => {
    // The entry points as scripts/bundle/build.ts names them, so a worker added there is checked.
    const build = readFileSync(join(import.meta.dirname, "../scripts/bundle/build.ts"), "utf8");
    const names = [...build.matchAll(/^\s*(?:"([\w-]+)"|(main)): join\(ROOT, /gm)].map(
      (m) => (m[1] ?? m[2]) as string,
    );
    expect(names).toContain("check-worker");
    expect(names).toContain("builtin-probe");
    for (const name of names) {
      put(bundle, `lib/${name}.js`, "export {};");
      put(bundle, `lib/${name}.js.LEGAL.txt`, "MIT");
    }
    // And the Mac's app sources it copies into share/.
    const sources = [...build.matchAll(/"(apps\/[\w/-]+\.swift)"/g)].map((m) => m[1] as string);
    expect(sources).toContain("apps/open/peer.swift");
    expect(sources).toContain("apps/open/rules.swift");
    for (const source of sources) put(bundle, `share/${source}`, "// Swift");
    expect(kinds(run()).filter((k) => k.startsWith("allowlist"))).toEqual([]);
  });

  it("passes the example notes as the build copies them, their pictures looked at, and never their drawings", () => {
    const repo = join(import.meta.dirname, "..");
    const examples = join(repo, "packages/core/examples");
    copyShared(repo, bundle, ["packages/core/examples"]);
    const list = JSON.parse(readFileSync(join(examples, "list.json"), "utf8")) as {
      path: string;
    }[];
    expect(list.some((f) => f.path.endsWith(".png"))).toBe(true);
    for (const f of list)
      expect(existsSync(join(bundle, "share/packages/core/examples", shippedName(f.path)))).toBe(
        true,
      );
    looked = {
      ...looked,
      ...JSON.parse(readFileSync(join(repo, "release/pictures-looked-at.json"), "utf8")),
    };
    expect(kinds(run())).toEqual([]);
    // The drawings too, so the allowlist alone is seen to keep them out should the build's filter
    // ever go.
    cpSync(
      join(examples, "pictures-source"),
      join(bundle, "share/packages/core/examples/pictures-source"),
      { recursive: true },
    );
    const drawings = readdirSync(join(examples, "pictures-source")).map(
      (n) => `allowlist share/packages/core/examples/pictures-source/${n}`,
    );
    expect(kinds(run()).sort()).toEqual(drawings.sort());
  });

  it("refuses a .md file anywhere outside lib/node_modules, an example's own name included", () => {
    // The install scripts and the updater would take each for a note of the person's.
    const named = [
      "Guide.md",
      "lib/README.MD",
      "share/apps/web/dist/About.md",
      "share/packages/core/examples/Examples/Start here.md",
    ];
    for (const path of named) put(bundle, path, "words\n");
    expect(kinds(run()).sort()).toEqual(named.map((path) => `allowlist ${path}`).sort());
  });

  it("refuses a file not on the allowlist, a source map, a link and an empty folder", () => {
    put(bundle, "lib/main.js.map", "{}");
    put(bundle, "notes/Diary.md", "dear diary");
    put(bundle, "lib/index-worker.js", "export {};\n//# sourceMappingURL=index-worker.js.map\n");
    symlinkSync("/etc/passwd", join(bundle, "share/apps/web/dist/passwd.txt"));
    mkdirSync(join(bundle, "share/empty"));
    expect(kinds(run()).sort()).toEqual([
      "allowlist lib/main.js.map",
      "allowlist notes/Diary.md",
      "allowlist share/empty",
      "file share/apps/web/dist/passwd.txt",
      "source map lib/index-worker.js",
    ]);
  });

  it("lets into the web app only what its build made and uses, and its tracked public files", () => {
    put(bundle, "share/apps/web/dist/diary.txt", "a page from a diary, with no name in it");
    put(bundle, "share/apps/web/dist/assets/stray-ZzZz9999.js", "unused");
    put(bundle, "share/apps/web/dist/favicon.png", Buffer.concat([PNG, Buffer.from([1])]));
    expect(
      kinds(run())
        .filter((k) => k.startsWith("allowlist"))
        .sort(),
    ).toEqual([
      "allowlist share/apps/web/dist/assets/stray-ZzZz9999.js",
      "allowlist share/apps/web/dist/diary.txt",
      "allowlist share/apps/web/dist/favicon.png",
    ]);
  });

  it("refuses an upstream file that differs from where it came from, or has no origin", () => {
    put(bundle, "libexec/node", "a node someone changed");
    rmSync(join(upstream, "lib/node_modules/better-sqlite3/LICENSE"));
    expect(kinds(run()).sort()).toEqual([
      // Changed, it is no longer the Mach-O file a Mac bundle's Node must be.
      "macos libexec/node",
      "upstream lib/node_modules/better-sqlite3/LICENSE",
      "upstream libexec/node",
    ]);
  });

  it("compares related notes' WebAssembly runtime with its upstream copy, and refuses upstream source maps", () => {
    for (const root of [bundle, upstream]) {
      put(root, "lib/ort-wasm-simd-threaded.wasm", "wasm");
      put(root, "lib/ort-wasm-simd-threaded.mjs", "export {};");
      put(root, "lib/node_modules/onnxruntime-common/package.json", "{}");
      put(root, "lib/node_modules/onnxruntime-common/env.js", "export {};");
    }
    expect(run().filter((f) => f.check !== "notices")).toEqual([]);
    put(bundle, "lib/ort-wasm-simd-threaded.mjs", "export const changed = 1;");
    put(bundle, "lib/node_modules/onnxruntime-common/env.js.map", "{}");
    notice("onnxruntime-common");
    put(upstream, "lib/node_modules/onnxruntime-common/env.js.map", "{}");
    expect(kinds(run()).sort()).toEqual([
      "allowlist lib/node_modules/onnxruntime-common/env.js.map",
      "upstream lib/ort-wasm-simd-threaded.mjs",
    ]);
  });

  it("finds private text in an upstream copy too, though it is not scanned for secrets", () => {
    for (const root of [bundle, upstream])
      put(
        root,
        "lib/node_modules/better-sqlite3/lib/notes.js",
        `// Pikachoo was here, LEAP year ${GITHUB}`,
      );
    expect(kinds(run())).toEqual(["private lib/node_modules/better-sqlite3/lib/notes.js"]);
  });

  it("finds a private string in any case, a dated attribution and LEAP in code, and a secret", () => {
    put(
      bundle,
      "lib/main.js",
      `const a="secret-person@EXAMPLE.invalid",b="(Me, 9 October)",c="LEAP",k="${ANTHROPIC}";`,
    );
    const f = run();
    expect(f.filter((x) => x.check === "private").map((x) => x.detail)).toEqual([
      "i:Secret-Person@example.invalid",
      "re:\\(Me[,)]",
      "own:LEAP",
    ]);
    expect(f.filter((x) => x.check === "secret").map((x) => x.detail)).toEqual([
      "an Anthropic key",
    ]);
  });

  it("finds text however a build wrote it: UTF-8, escaped in code, UTF-16, base64, gzipped", () => {
    const cases: [string, string | Buffer][] = [
      ["share/apps/web/dist/assets/a-AbCd0001.js", "var t='私人日记';"],
      ["share/apps/web/dist/assets/b-AbCd0002.js", "var t='\\u79c1\\u4eba\\u65e5\\u8bb0';"],
      ["share/apps/web/dist/assets/c-AbCd0003.json", Buffer.from("Pikachoo", "utf16le")],
      [
        "share/apps/web/dist/assets/d-AbCd0004.js",
        `var t="${Buffer.from("a note about Pikachoo, the other project").toString("base64")}";`,
      ],
      [
        "share/apps/web/dist/assets/e-AbCd0005.js",
        `var t="${gzipSync(Buffer.from(`token ${GITHUB}`)).toString("base64")}";`,
      ],
    ];
    for (const [rel, body] of cases) put(bundle, rel, body);
    put(
      bundle,
      "share/apps/web/dist/index.html",
      `index-AbCd1234.js ${cases.map(([r]) => r.split("/").pop()).join(" ")}`,
    );
    expect(
      run()
        .filter((x) => x.check === "private" || x.check === "secret")
        .map((x) => `${x.path?.split("/").pop()} ${x.detail}`),
    ).toEqual([
      "a-AbCd0001.js 私人日记",
      "b-AbCd0002.js 私人日记",
      "c-AbCd0003.json Pikachoo",
      "d-AbCd0004.js Pikachoo",
      "e-AbCd0005.js a GitHub token",
    ]);
  });

  it("finds what the first pass missed: a short base64, a UTF-16 key, a gzip tucked mid-file", () => {
    const cases: [string, string | Buffer][] = [
      [
        "share/apps/web/dist/assets/f-AbCd0011.js",
        `x="${Buffer.from("Pikachoo").toString("base64")}"`,
      ],
      ["share/apps/web/dist/assets/g-AbCd0012.json", Buffer.from(`{"t":"${GITHUB}"}`, "utf16le")],
      [
        "share/apps/web/dist/assets/h-AbCd0013.js",
        Buffer.concat([Buffer.from("var a=1;/*"), gzipSync("私人日记"), Buffer.from("*/")]),
      ],
    ];
    for (const [rel, body] of cases) put(bundle, rel, body);
    put(
      bundle,
      "share/apps/web/dist/index.html",
      `index-AbCd1234.js ${cases.map(([r]) => r.split("/").pop()).join(" ")}`,
    );
    expect(
      run()
        .filter((x) => x.check === "private" || x.check === "secret")
        .map((x) => `${x.path?.split("/").pop()} ${x.detail}`),
    ).toEqual([
      "f-AbCd0011.js Pikachoo",
      "g-AbCd0012.json a GitHub token",
      "h-AbCd0013.js 私人日记",
    ]);
  });

  it("lets in no asset that only other unused assets name", () => {
    put(bundle, "share/apps/web/dist/assets/diary-AbCd0001.js", "old-AbCd0002.js");
    put(bundle, "share/apps/web/dist/assets/old-AbCd0002.js", "diary-AbCd0001.js");
    expect(kinds(run()).sort()).toEqual([
      "allowlist share/apps/web/dist/assets/diary-AbCd0001.js",
      "allowlist share/apps/web/dist/assets/old-AbCd0002.js",
    ]);
  });

  it("takes an SVG with a DOCTYPE for a picture, and any file named as one", () => {
    put(
      bundle,
      "share/apps/web/dist/assets/pic-AbCd0021.svg",
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg></svg>',
    );
    put(bundle, "share/apps/web/dist/index.html", "index-AbCd1234.js pic-AbCd0021.svg");
    expect(kinds(run()).map((k) => k.split(" ")[0])).toEqual(["picture"]);
  });

  it("finds a private string in a file's or a folder's name", () => {
    put(bundle, "share/apps/web/dist/Pikachoo.txt", "nothing");
    expect(kinds(run()).filter((k) => k.startsWith("private"))).toEqual([
      "private share/apps/web/dist/Pikachoo.txt",
    ]);
  });

  it("asks for every picture to be looked at: by its bytes, in data: in any case, in base64", () => {
    put(
      bundle,
      "share/apps/web/dist/assets/notes-AbCd0006.txt",
      Buffer.concat([PNG, Buffer.from([0])]),
    );
    put(
      bundle,
      "share/apps/web/dist/assets/app-AbCd0007.css",
      `.x{background:url(data:image/svg+xml,%3Csvg%3E%3Ctext%3Ehello%3C/text%3E%3C/svg%3E)}.y{background:url("data:image/PNG;base64,${Buffer.concat([PNG, Buffer.from([2])]).toString("base64")}")}`,
    );
    put(
      bundle,
      "share/apps/web/dist/index.html",
      "index-AbCd1234.js notes-AbCd0006.txt app-AbCd0007.css",
    );
    expect(
      kinds(run())
        .filter((k) => k.startsWith("picture"))
        .map((k) => k.replace(/ at \d+$/, ""))
        .sort(),
    ).toEqual([
      "picture share/apps/web/dist/assets/app-AbCd0007.css",
      "picture share/apps/web/dist/assets/app-AbCd0007.css",
      "picture share/apps/web/dist/assets/notes-AbCd0006.txt",
    ]);
  });

  it("needs a notice in full for every package, and a licence that allows passing it on", () => {
    const more: Package[] = [
      ...packages,
      { name: "left-pad", version: "1.0.0", license: "MIT", path: "/nowhere" },
      { name: "viral", version: "2.0.0", license: "GPL-3.0", path: "/nowhere" },
    ];
    expect(run({ pkgs: more }).map((x) => x.detail)).toEqual([
      "left-pad 1.0.0 has no notice",
      "viral 2.0.0 has no notice",
      "viral 2.0.0: GPL-3.0 needs a look",
    ]);
    put(bundle, "THIRD_PARTY_NOTICES.txt", noticesText(packages, []));
    expect(run().map((x) => x.detail)).toEqual([
      "better-sqlite3 12.0.0 ships no licence text: put it in release/licences/",
    ]);
    rmSync(join(bundle, "THIRD_PARTY_NOTICES.txt"));
    expect(run().map((x) => x.detail)).toEqual(["THIRD_PARTY_NOTICES.txt is missing"]);
  });

  it("needs Pompom's own licences: the code's and the pictures' (the hamster ships in the icons)", () => {
    rmSync(join(bundle, "share/design/LICENSE"));
    expect(run().map((x) => x.detail)).toEqual(["share/design/LICENSE is missing"]);
    rmSync(join(bundle, "share/LICENSE"));
    expect(run().map((x) => x.detail)).toEqual([
      "share/LICENSE is missing",
      "share/design/LICENSE is missing",
    ]);
  });

  it("refuses a package in the bundle that its notices leave out, and libvips without its licence", () => {
    const part = "lib/node_modules/@img/sharp-win32-x64/package.json";
    for (const root of [bundle, upstream]) put(root, part, "{}");
    // The picture reader's folder of packages too (Linux and Windows).
    const zxing = "reader/node_modules/zxing-wasm/package.json";
    put(bundle, zxing, "{}");
    const said = () =>
      run()
        .filter((x) => x.check === "notices")
        .map((x) => x.detail);
    expect(said()).toEqual([
      "@img/sharp-win32-x64 is in the bundle with no notice",
      "zxing-wasm is in the bundle with no notice",
      "libvips is in the bundle without its licence",
    ]);
    // A line that only begins with a package's name is no notice.
    put(bundle, "THIRD_PARTY_NOTICES.txt", "\nzxing-wasm reads codes\n");
    expect(said()).toContain("zxing-wasm is in the bundle with no notice");
    rmSync(join(bundle, zxing));
    notice("@img/sharp-win32-x64");
    expect(said()).toEqual(["libvips is in the bundle without its licence"]);
    const libvips = windowsLibvips(join(import.meta.dirname, ".."));
    put(
      bundle,
      "THIRD_PARTY_NOTICES.txt",
      noticesText(
        [
          ...packages,
          { name: "@img/sharp-win32-x64", version: "1.0.0", license: "MIT", path: "/none-here" },
        ],
        [libvips],
        () => "MIT licence text",
      ),
    );
    expect(said()).toEqual([]);
  });

  it("refuses a keyring part whose libraries its notice leaves out, or names at another version", () => {
    const part = "lib/node_modules/@napi-rs/keyring-linux-x64-gnu/keyring.linux-x64-gnu.node";
    const commit = "a1".repeat(20);
    const bytes = [
      "\x7fELF\0/root/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/zbus-5.19.0/src/lib.rs",
      "/rust/deps/gimli-0.32.3/src/read/unit.rs\0libdbus 1.14.4\n\0",
      `/rustc/${commit}/library/core/src/str/mod.rs`,
    ].join("");
    for (const root of [bundle, upstream]) put(root, part, bytes);
    const name = "@napi-rs/keyring-linux-x64-gnu";
    const listed = [
      ...packages,
      ...[name, "zz-later"].map((n) => ({
        name: n,
        version: "1.0.0",
        license: "MIT",
        path: "/none-here",
      })),
    ];
    // Another part's list names some of the same libraries, before or after: it does not stand in.
    const other = "Its libraries\ngimli 0.32.3 (MIT)\nzbus 5.19.0 (MIT)\n";
    const says = (...libraries: string[]) => {
      put(
        bundle,
        "THIRD_PARTY_NOTICES.txt",
        noticesText(listed, [{ title: "another part", text: other }], (n) =>
          n === name
            ? ["Its libraries", ...libraries].join("\n")
            : n === "zz-later"
              ? other
              : "MIT",
        ),
      );
      return run({ pkgs: listed })
        .filter((x) => x.check === "notices")
        .map((x) => `${x.path} ${x.detail}`);
    };
    const rust = `Rust's standard library (${commit})`;
    expect(says()).toEqual(
      ["gimli 0.32.3", "libdbus 1.14.4", "zbus 5.19.0", rust].map(
        (l) => `${part} ${l} in it has no notice`,
      ),
    );
    const from = `Source: https://github.com/rust-lang/rust/tree/${commit}/library`;
    const all = [from, "libdbus 1.14.4 (AFL-2.1)", "gimli 0.32.3 (MIT)", "zbus 5.19.0 (MIT)"];
    expect(says(...all.slice(0, 3), "zbus 5.18.0 (MIT)")).toEqual([
      `${part} zbus 5.19.0 in it has no notice`,
    ]);
    expect(says(...all)).toEqual([]);
  });

  it("lists what comes as an optional dependency, and leaves out only development's", () => {
    const one = (name: string) => ({ name, versions: ["1.0.0"], paths: [`/${name}`] });
    const all = {
      MIT: ["better-sqlite3", "hono", "vitest", "turndown", "@pompom/core", "@esbuild/x"].map(one),
      "LGPL-3.0-or-later": [one("@img/sharp-libvips-darwin-arm64")],
    };
    const prod = { MIT: [one("hono"), one("better-sqlite3")] };
    const dev = { MIT: [one("vitest"), one("better-sqlite3")] };
    expect(shippedOf(all, prod, dev).map((p) => `${p.name} ${p.license}`)).toEqual([
      "@img/sharp-libvips-darwin-arm64 LGPL-3.0-or-later",
      "better-sqlite3 MIT",
      "hono MIT",
      "turndown MIT",
    ]);
  });

  it("takes khroma's licence from its own lower-case file, where pnpm found none (Linux), and nothing else", () => {
    const at = (version: string, text: string, file = "license") => {
      const where = join(dir, "khroma", version, text.length.toString(), file);
      put(where, "package.json", JSON.stringify({ name: "khroma", version }));
      put(where, file, text);
      return where;
    };
    const unknown = (name: string, version: string, path: string) => ({
      name,
      version,
      license: "Unknown",
      path,
    });
    // khroma 2.1.0's own licence file, as installed from the lockfile (the check holds its hash).
    const mit = readFileSync(
      join(import.meta.dirname, "../node_modules/.pnpm/khroma@2.1.0/node_modules/khroma/license"),
      "utf8",
    );
    // Where pnpm saw no licence field and no file (a disk that tells case apart): the file is read.
    expect(withFileLicence(unknown("khroma", "2.1.0", at("2.1.0", mit))).license).toBe("MIT");
    expect(
      withFileLicence(unknown("khroma", "2.1.0", at("2.1.0", mit, "LICENSE.md"))).license,
    ).toBe("MIT");
    // Another version, another text, no file, another package: still looked at.
    expect(withFileLicence(unknown("khroma", "2.2.0", at("2.2.0", mit))).license).toBe("Unknown");
    expect(
      withFileLicence(unknown("khroma", "2.1.0", at("2.1.0", "Proprietary, all rights reserved\n")))
        .license,
    ).toBe("Unknown");
    // The same first line over another body, or one byte added, is not the text that was read.
    expect(
      withFileLicence(
        unknown(
          "khroma",
          "2.1.0",
          at("2.1.0", "The MIT License (MIT)\n\nExcept for commercial use.\n"),
        ),
      ).license,
    ).toBe("Unknown");
    expect(withFileLicence(unknown("khroma", "2.1.0", at("2.1.0", `${mit}\n`))).license).toBe(
      "Unknown",
    );
    expect(withFileLicence(unknown("khroma", "2.1.0", join(dir, "nowhere"))).license).toBe(
      "Unknown",
    );
    expect(withFileLicence(unknown("other", "2.1.0", at("2.1.0", mit))).license).toBe("Unknown");
    // Declared already: untouched.
    expect(
      withFileLicence({ name: "khroma", version: "2.1.0", license: "ISC", path: at("2.1.0", mit) })
        .license,
    ).toBe("ISC");
    // And the whole list: pnpm's "Unknown" for it ends as MIT, which the export and the check accept.
    const path = at("2.1.0", mit);
    const listed = shippedOf(
      { Unknown: [{ name: "khroma", versions: ["2.1.0"], paths: [path] }] },
      { Unknown: [{ name: "khroma", versions: ["2.1.0"], paths: [path] }] },
      {},
    );
    expect(listed.map((p) => `${p.name} ${p.license}`)).toEqual(["khroma MIT"]);
    expect(licenceAccepted(listed[0]?.license ?? "", "khroma")).toBe(true);
  });

  it("names each native part as the target's own, with its own licence", () => {
    const at = (name: string) => join(dir, "parts", name);
    const find = (name: string) => {
      const license = name.startsWith("@img/sharp-win32")
        ? "Apache-2.0 AND LGPL-3.0-or-later"
        : name.includes("libvips")
          ? "LGPL-3.0-or-later"
          : name.startsWith("@img/")
            ? "Apache-2.0"
            : "MIT";
      put(at(name), "package.json", JSON.stringify({ license }));
      return at(name);
    };
    const on = (host: string, libc = "") =>
      [
        "@napi-rs/keyring",
        `@napi-rs/keyring-${host}${libc}`,
        `@napi-rs/canvas-${host}${libc}`,
        `@img/sharp-${host}`,
        `@img/sharp-libvips-${host}`,
        // pnpm may list the other C library's part beside this computer's.
        "@img/sharp-libvips-linuxmusl-x64",
        "hono",
      ].map((name) => ({ name, version: "1.0.0", license: "MIT", path: "/none-here" }));
    const lines = (p: Package[]) => p.map((x) => `${x.name} ${x.license}`).sort();
    const windows = [
      "@img/sharp-win32-x64 Apache-2.0 AND LGPL-3.0-or-later",
      "@napi-rs/canvas-win32-x64-msvc MIT",
      "@napi-rs/keyring MIT",
      "@napi-rs/keyring-win32-x64-msvc MIT",
      "hono MIT",
    ];
    // The same list whether built on a Mac or on GitHub's Linux.
    expect(lines(packagesFor(on("darwin-arm64"), "darwin-arm64", "win32-x64", find))).toEqual(
      windows,
    );
    expect(lines(packagesFor(on("linux-x64", "-gnu"), "linux-x64", "win32-x64", find))).toEqual(
      windows,
    );
    expect(lines(packagesFor(on("darwin-arm64"), "darwin-arm64", "darwin-x64", find))).toEqual([
      "@img/sharp-darwin-x64 Apache-2.0",
      "@img/sharp-libvips-darwin-x64 LGPL-3.0-or-later",
      "@napi-rs/canvas-darwin-x64 MIT",
      "@napi-rs/keyring MIT",
      "hono MIT",
    ]);
  });

  it("has the licences of the keyring this version installs, libdbus and Rust's library included", () => {
    const need = createRequire(join(import.meta.dirname, "../packages/core/package.json"));
    const { version } = need("@napi-rs/keyring/package.json") as { version: string };
    const text = readFileSync(
      join(import.meta.dirname, "../release/licences/@napi-rs__keyring-native.txt"),
      "utf8",
    );
    // A new version holds other libraries: run scripts/bundle/keyring-notices.ts again.
    expect(text.startsWith(`@napi-rs/keyring ${version}'s native parts`)).toBe(true);
    // Titles the bundle's check reads, one of each kind; every one is followed by its licence.
    for (const library of ["libdbus 1.14.4", "gimli 0.32.3", "zbus 5.19.0", "windows-core 0.62.2"])
      expect(text).toContain(`\n${library} (`);
    expect(text).toContain("Academic Free License");
    expect(text).toContain("UNICODE LICENSE V3");
  });

  it("takes an empty licence file for no licence text", () => {
    const pkg = join(dir, "empty");
    put(pkg, "LICENSE", "  \n");
    const text = noticesText([{ name: "hollow", version: "1.0.0", license: "MIT", path: pkg }], []);
    expect(text).toContain("\nhollow 1.0.0\n(no licence text found) MIT");
  });

  it("puts every licence and NOTICE file a package ships into the notices", () => {
    const pkg = join(dir, "pkg");
    put(pkg, "LICENSE", "The MIT licence, in full.");
    put(pkg, "NOTICE", "Includes code from Lodash, with thanks.");
    const text = noticesText(
      [{ name: "es-toolkit", version: "1.0.0", license: "MIT", path: pkg }],
      [],
    );
    expect(text).toContain(
      "\nes-toolkit 1.0.0\nMIT\n\nThe MIT licence, in full.\n\nIncludes code from Lodash",
    );
  });

  it("refuses a file others may change", () => {
    chmodSync(join(bundle, "bin/pompom"), 0o775);
    expect(kinds(run())).toEqual(["file bin/pompom"]);
  });

  it("refuses to pass with a private strings file that is empty or cut short", () => {
    expect(run({ strings: "# nothing yet\n" }).map((x) => x.check)).toEqual(["strings"]);
  });

  it.runIf(hasGitleaks)("runs gitleaks over Pompom's own files", () => {
    put(bundle, "lib/main.js", `const t="${GITHUB}";`);
    const leaks = run({ gitleaks: true }).filter((x) => x.detail.startsWith("gitleaks"));
    expect(leaks.map((x) => x.path)).toEqual(["lib/main.js"]);
  });

  it.runIf(hasGitleaks)(
    "drops a gitleaks finding only when its rule and its text's hash were looked at and listed",
    () => {
      put(bundle, "lib/main.js", `const t="${GITHUB}";`);
      const all = run({ gitleaks: true }).filter((x) => x.detail.startsWith("gitleaks"));
      expect(all).toHaveLength(1);
      const rule = all[0]?.detail.replace("gitleaks: ", "") as string;
      const hash = (t: string) => createHash("sha256").update(t).digest("hex");
      const other = run({
        gitleaks: true,
        knownLeaks: [{ rule, sha256: hash("something else"), why: "another finding" }],
      }).filter((x) => x.detail.startsWith("gitleaks"));
      expect(other).toHaveLength(1);
      const known = run({
        gitleaks: true,
        knownLeaks: [{ rule, sha256: hash(GITHUB), why: "a test token" }],
      }).filter((x) => x.detail.startsWith("gitleaks"));
      expect(known).toEqual([]);
    },
  );

  it("knows a listed finding by its shape when only a minifier's short names changed", () => {
    const hash = (t: string) => createHash("sha256").update(t).digest("hex");
    const before = "e.PKCS12AttrSet.fromSchema(Ab.bagValue)";
    const after = "Xq.PKCS12AttrSet.fromSchema(t.bagValue)";
    expect(leakShape(before)).toBe(leakShape(after));
    const known: KnownLeak[] = [
      { rule: "generic-api-key", shape: hash(leakShape(before)), why: "asn1 names" },
    ];
    expect(isKnownLeak(known, "generic-api-key", after)).toBe(true);
    // Another rule, other long names, or a real key's long run are not the listed shape.
    expect(isKnownLeak(known, "private-key", after)).toBe(false);
    expect(isKnownLeak(known, "generic-api-key", "e.PKCS12KeyBag.fromSchema(Ab.bagValue)")).toBe(
      false,
    );
    expect(isKnownLeak(known, "generic-api-key", `e.PKCS12AttrSet.fromSchema(${GITHUB})`)).toBe(
      false,
    );
    // A real key in a short name's place, every long name the same, is not the listed shape.
    expect(
      isKnownLeak(known, "generic-api-key", `${GITHUB}.PKCS12AttrSet.fromSchema(Ab.bagValue)`),
    ).toBe(false);
    // An exact entry still needs the exact text.
    const exact: KnownLeak[] = [
      { rule: "generic-api-key", sha256: hash(before), why: "asn1 names" },
    ];
    expect(isKnownLeak(exact, "generic-api-key", before)).toBe(true);
    expect(isKnownLeak(exact, "generic-api-key", after)).toBe(false);
  });

  it("keeps a value in a key's place as written, against the shipped known list", () => {
    const shipped = readKnownLeaks(join(import.meta.dirname, "../release/secret-scan-known.json"));
    // Codex's case: a short value where the listed code has `new` is not the listed finding.
    expect(isKnownLeak(shipped, "generic-api-key", ["this.vocab", "new"].join("="))).toBe(true);
    expect(isKnownLeak(shipped, "generic-api-key", ["this.vocab", "aB9"].join("="))).toBe(false);
    expect(
      isKnownLeak(shipped, "generic-api-key", ["sx.RecipientIdentifier", "aB9"].join("=")),
    ).toBe(false);
    // The listed code under other short names is still known.
    expect(
      isKnownLeak(shipped, "generic-api-key", ["Qz.RecipientIdentifier", "void"].join("=")),
    ).toBe(true);
  });

  it("never matches by a shape made only of short names", () => {
    const hash = (t: string) => createHash("sha256").update(t).digest("hex");
    const known: KnownLeak[] = [
      { rule: "generic-api-key", shape: hash("_._-_._"), why: "nothing" },
    ];
    expect(isKnownLeak(known, "generic-api-key", "ab.cd-ef.gh")).toBe(false);
    // Nor does an entry with no sum at all, even unchecked by readKnownLeaks.
    expect(
      isKnownLeak([{ rule: "generic-api-key", why: "x" }], "generic-api-key", "ab.cd-ef"),
    ).toBe(false);
  });

  it("refuses a known list entry with neither or both of its sums", () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-known-"));
    const file = join(dir, "known.json");
    const sum = "a".repeat(64);
    for (const bad of [
      [{ rule: "r", why: "w" }],
      [{ rule: "r", sha256: sum, shape: sum, why: "w" }],
      [{ rule: "r", shape: "short", why: "w" }],
      [{ rule: "r", shape: sum, why: " " }],
      [{ rule: 3, shape: sum, why: "w" }],
      [null],
      { rule: "r", shape: sum, why: "w" },
    ]) {
      writeFileSync(file, JSON.stringify(bad));
      expect(() => readKnownLeaks(file), JSON.stringify(bad)).toThrow(
        /Not a (known finding|list of known findings)/,
      );
    }
    writeFileSync(file, JSON.stringify([{ rule: "r", shape: sum, why: "w" }]));
    expect(readKnownLeaks(file)).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes code that writes a PEM key for a key no more, and still finds a key with its body", () => {
    put(
      bundle,
      "lib/main.js",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text with an unevaluated placeholder
      ["const k=`-----BEGIN", "PRIVATE KEY-----\\n${b64(x)}\\n-----END PRIVATE KEY-----`;"].join(
        " ",
      ),
    );
    expect(run().filter((x) => /private key/.test(x.detail))).toEqual([]);
    const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
    const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    const rsaPem = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    for (const key of [
      `\`${pem}\n${body}\``,
      `"${rsaPem}\\n${body}"`,
      `\`${rsaPem}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n${body}\``,
    ]) {
      put(bundle, "lib/main.js", `const k=${key};`);
      expect(
        run().filter((x) => /private key/.test(x.detail)),
        key,
      ).toHaveLength(1);
    }
  });

  it("reads the strings file: comments left out, regular expressions and any-case marked", () => {
    expect(readStrings(STRINGS).map((s) => s.label)).toEqual([
      "i:Secret-Person@example.invalid",
      "re:\\(Me[,)]",
      "own:LEAP",
      "Pikachoo",
      "私人日记",
    ]);
  });
});

// The friends' check refuses what the release's scan refuses, and any file the two read otherwise
// (Codex's recheck): the scan reads the archive in memory, the check what tar unpacked.
// These Mac or Linux shell scripts never run on Windows.
describe.skipIf(process.platform === "win32")(
  "the friends' check and the release's scan read an archive alike",
  () => {
    const NAME = "pompom-0.1.0-linux-x64";
    let work: string;
    beforeEach(() => {
      work = mkdtempSync(join(tmpdir(), "pompom-reading-test-"));
    });
    afterEach(() => rmSync(work, { recursive: true, force: true }));
    const unpack = (gz: Buffer) => {
      writeFileSync(join(work, "a.tar.gz"), gz);
      mkdirSync(join(work, "out"));
      execFileSync("tar", ["-xzf", join(work, "a.tar.gz"), "-C", join(work, "out")]);
      return join(work, "out");
    };

    it("agrees on an archive tar made, and on one whose pax size overrides a zero size", () => {
      mkdirSync(join(work, "src", NAME, "lib"), { recursive: true });
      writeFileSync(join(work, "src", NAME, "lib/main.js"), "x");
      const made = join(work, "made.tar.gz");
      // As the bundle's own archive: no extended attributes or Mac metadata (neutralTar).
      const bsd = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar");
      const flags = [...(bsd ? ["--no-mac-metadata"] : []), "--no-xattrs", "--no-acls"];
      execFileSync("tar", [...flags, "-czf", made, "-C", join(work, "src"), NAME]);
      expect(readsAsTarDoes(readFileSync(made), unpack(readFileSync(made)), NAME)).toEqual([]);
      rmSync(join(work, "out"), { recursive: true });
      const gz = crafted(
        pax({ size: "1024" }),
        header(`${NAME}/notes.txt`),
        Buffer.concat([Buffer.alloc(512), blocks(Buffer.from("Pikachoo"))]),
      );
      expect(readsAsTarDoes(gz, unpack(gz), NAME)).toEqual([]);
    });

    it("compares the ZIP names and bytes with unzip and refuses disagreeing local names", () => {
      const name = "pompom-0.1.0-win32-x64";
      const file = `${name}/libexec/node.exe`;
      const made = join(work, "made.zip");
      const out = join(work, "out");
      put(work, file, "node binary".repeat(100));
      put(work, `${name}/VERSION`, "0.1.0");
      execFileSync("zip", ["-q", "-X", "-D", made, file, `${name}/VERSION`], { cwd: work });
      execFileSync("unzip", ["-q", made, "-d", out]);
      const bytes = readFileSync(made);
      expect(readsAsUnzipDoes(bytes, out, name)).toEqual([]);

      put(out, file, "changed");
      rmSync(join(out, name, "VERSION"));
      put(out, `${name}/extra`, "only on disk");
      expect(readsAsUnzipDoes(bytes, out, name)).toEqual([
        { check: "file", path: file, detail: "the release's scan reads other bytes than unzip" },
        {
          check: "file",
          path: `${name}/VERSION`,
          detail: "read by the release's scan, not unpacked by unzip",
        },
        {
          check: "file",
          path: `${name}/extra`,
          detail: "unpacked by unzip, not read by the release's scan",
        },
      ]);

      // Change just the name in the first local header. The central directory still names node.exe.
      bytes.write("X", 30 + file.length - 1);
      expect(readsAsUnzipDoes(bytes, out, name)).toEqual([
        { check: "file", detail: expect.stringMatching(/local.*name/) },
      ]);
    });

    it("refuses an archive the scan refuses: a sparse entry", () => {
      const gz = crafted(
        pax({ "GNU.sparse.major": "1", "GNU.sparse.minor": "0" }),
        header(`${NAME}/f`, { size: 2 }),
        blocks(Buffer.from("ok")),
      );
      expect(readsAsTarDoes(gz, work, NAME).map((f) => f.detail)).toEqual([
        expect.stringMatching(/has a sparse entry/),
      ]);
    });

    it("refuses a file the two read otherwise, or one only tar unpacked", () => {
      const gz = crafted(header(`${NAME}/f`, { size: 2 }), blocks(Buffer.from("ok")));
      const out = unpack(gz);
      writeFileSync(join(out, NAME, "f"), "changed");
      writeFileSync(join(out, NAME, "g"), "only here");
      expect(readsAsTarDoes(gz, out, NAME).map((f) => `${f.path}: ${f.detail}`)).toEqual([
        `${NAME}/f: the release's scan reads other bytes than tar`,
        `${NAME}/g: unpacked by tar, not read by the release's scan`,
      ]);
    });
  },
);
