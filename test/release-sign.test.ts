// What `pnpm release:sign` puts in a channel's release file (scripts/release/sign-release.ts),
// read back by the same strict reader Pompom uses, with test keys only, never the user's.

import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FILE_LIMIT,
  PACKAGE_LIMIT,
  SYSTEMS as READER_SYSTEMS,
  readRelease,
  type Trust,
  VERSION,
} from "../packages/core/src/update/release.ts";
import {
  ENTRY_LIMIT,
  UNPACKED_LIMIT,
  VERSION_NAME,
  VERSION_NAME_LIMIT,
} from "../packages/core/src/update/stage.ts";
import { stampInstallScript, stampWindowsInstallScript } from "../scripts/install/stamp.ts";
import {
  glibcNeeded,
  machoMinimum,
  OLD_READER,
  packageProblems,
  releaseFileProblem,
  strayPackages,
  versionProblem,
} from "../scripts/release/package-check.ts";
import {
  fileList,
  installProblem,
  linkIn,
  missingFrom,
  packagesIn,
  releaseFile,
  SYSTEMS,
  stampedHashProblems,
  stampPage,
  sumFileProblem,
  sumFiles,
} from "../scripts/release/sign-release.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
const trust: Trust = { recovery: raw, generation: 1, signing: { k1: raw } };
const NOW = new Date("2026-12-01T12:00:00Z");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-sign-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (value: unknown, channel: "friends" | "public") => {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  return readRelease(bytes, sign(null, bytes, privateKey), {
    trust,
    channel,
    acceptedSerial: 0,
    now: NOW.getTime() + 60_000,
  });
};

describe("the release file the user signs", () => {
  it("is what Pompom's reader takes, for the friends' channel and for the public one", () => {
    mkdirSync(join(dir, "r"));
    writeFileSync(join(dir, "r", "pompom-0.1.0-darwin-arm64.tar.gz"), "mac");
    writeFileSync(join(dir, "r", "pompom-0.1.0-linux-x64.tar.gz"), "linux");
    const approved: string[] = [];
    const packages = packagesIn(join(dir, "r"), "0.1.0", (_p, _sha, name) => approved.push(name));
    expect(Object.keys(packages)).toEqual(["darwin-arm64", "linux-x64"]);
    expect(approved).toEqual(["pompom-0.1.0-darwin-arm64.tar.gz", "pompom-0.1.0-linux-x64.tar.gz"]);
    for (const channel of ["friends", "public"] as const) {
      const r = read(releaseFile({ version: "0.1.0", channel, packages, now: NOW }), channel);
      expect(r.version).toBe("0.1.0");
      expect(r.next).toBeUndefined();
    }
  });

  it("signs Windows' .zip beside the .tar.gz of the others", () => {
    mkdirSync(join(dir, "r"));
    writeFileSync(join(dir, "r", "pompom-0.1.0-win32-x64.zip"), "windows");
    writeFileSync(join(dir, "r", "pompom-0.1.0-win32-x64.tar.gz"), "not it");
    const packages = packagesIn(join(dir, "r"), "0.1.0", () => {});
    expect(Object.keys(packages)).toEqual(["win32-x64"]);
    expect(packages["win32-x64"]?.name).toBe("pompom-0.1.0-win32-x64.zip");
    const r = read(
      releaseFile({ version: "0.1.0", channel: "friends", packages, now: NOW }),
      "friends",
    );
    expect(Object.keys(r.packages)).toEqual(["win32-x64"]);
  });

  it("names the public channel in the friends' last file only", () => {
    const packages = {
      "darwin-arm64": { name: "pompom-0.1.0-darwin-arm64.tar.gz", size: 3, sha256: "a".repeat(64) },
    };
    const last = releaseFile({
      version: "0.1.0",
      channel: "friends",
      next: "public",
      packages,
      now: NOW,
    });
    expect(read(last, "friends").next).toBe("public");
    expect(() =>
      releaseFile({ version: "0.1.0", channel: "public", next: "public", packages, now: NOW }),
    ).toThrow(/friends' last file/);
    // A public file cannot be read as the friends', nor the other way round.
    expect(() =>
      read(releaseFile({ version: "0.1.0", channel: "public", packages, now: NOW }), "friends"),
    ).toThrow(/another channel/);
  });

  it("names no package that was not approved, and none at all is refused", () => {
    mkdirSync(join(dir, "r"));
    writeFileSync(join(dir, "r", "pompom-0.1.0-darwin-arm64.tar.gz"), "mac");
    expect(() =>
      packagesIn(join(dir, "r"), "0.1.0", () => {
        throw new Error("no attestation");
      }),
    ).toThrow(/no attestation/);
    expect(packagesIn(join(dir, "r"), "0.2.0", () => {})).toEqual({});
    expect(() =>
      releaseFile({ version: "0.2.0", channel: "public", packages: {}, now: NOW }),
    ).toThrow(/No package/);
  });
});

describe("one version for every system (9 November 2026)", () => {
  const entry = { name: "a", size: 1, sha256: "b" };
  const all = {
    "darwin-arm64": entry,
    "darwin-x64": entry,
    "linux-x64": entry,
    "linux-arm64": entry,
    "win32-x64": entry,
  };
  const without = (...gone: string[]) =>
    Object.fromEntries(Object.entries(all).filter(([s]) => !gone.includes(s)));

  it("the friends' release names every package, and a Mac-only one is refused", () => {
    expect(missingFrom(all, { channel: "friends" })).toEqual([]);
    expect(missingFrom(without("win32-x64"), { channel: "friends" })).toEqual(["win32-x64"]);
    expect(
      missingFrom(without("linux-x64", "linux-arm64", "win32-x64"), { channel: "friends" }),
    ).toEqual(["linux-x64", "linux-arm64", "win32-x64"]);
  });

  it("accepts a public set with the Windows zip", () => {
    for (const name of [
      "pompom-0.1.0-darwin-arm64.tar.gz",
      "pompom-0.1.0-darwin-x64.tar.gz",
      "pompom-0.1.0-linux-x64.tar.gz",
      "pompom-0.1.0-linux-arm64.tar.gz",
      "pompom-0.1.0-win32-x64.zip",
    ]) {
      writeFileSync(join(dir, name), name);
    }
    expect(
      missingFrom(
        packagesIn(dir, "0.1.0", () => {}),
        { channel: "public" },
      ),
    ).toEqual([]);
  });

  it("a public release may go without Intel Macs, and nothing else", () => {
    expect(missingFrom(without("darwin-x64"), { channel: "public" })).toEqual([]);
    expect(missingFrom(without("win32-x64"), { channel: "public" })).toEqual(["win32-x64"]);
    expect(missingFrom(without("linux-arm64"), { channel: "public" })).toEqual(["linux-arm64"]);
    expect(missingFrom(without("darwin-arm64"), { channel: "public" })).toEqual(["darwin-arm64"]);
  });

  it("the friends' last file, which crosses to the public channel, names Intel Macs too (3.1)", () => {
    const crossing = { channel: "friends", next: "public" } as const;
    // The other four, attested, are not enough: Intel friends would never cross.
    expect(missingFrom(without("darwin-x64"), crossing)).toEqual(["darwin-x64"]);
    expect(missingFrom(all, crossing)).toEqual([]);
    // An ordinary public release keeps its best-effort Intel build.
    expect(missingFrom(without("darwin-x64"), { channel: "public" })).toEqual([]);
  });

  it("the signer asks it of the release it signs, the crossing included (Codex, 7 December 2026)", () => {
    // sign.ts runs as a script, so its call is checked here: the release's own channel and next,
    // never a rule picked from whether the archives were attested.
    const signer = readFileSync(join(import.meta.dirname, "../scripts/release/sign.ts"), "utf8");
    expect(signer).toContain("missingFrom(packages, { channel, next: values.next })");
  });

  it("each package's sum file is there and says that package's hash and name (S7)", () => {
    const name = "pompom-0.1.0-darwin-arm64.tar.gz";
    const sum = "a".repeat(64);
    expect(sumFileProblem(name, sum, `${sum}  ${name}\n`)).toBeUndefined();
    expect(sumFileProblem(name, sum, undefined)).toBe(`${name}.sha256 is missing`);
    expect(sumFileProblem(name, sum, `${"b".repeat(64)}  ${name}\n`)).toMatch(/does not say/);
    expect(sumFileProblem(name, sum, `${sum}  other.tar.gz\n`)).toMatch(/does not say/);
    expect(sumFileProblem(name, sum, `${sum}  ${name}\n${sum}  ${name}\n`)).toMatch(/does not say/);
    expect(sumFileProblem(name, sum, `${sum} ${name}\n`)).toMatch(/does not say/);
    expect(sumFileProblem(name, sum, `${sum}  ${name}\r\n`)).toMatch(/does not say/);
    expect(sumFileProblem(name, sum, `${sum}  ${name}`)).toMatch(/does not say/);
  });

  it("sum files: the friends' own checked as read once; the friends' last file's written from the attested hash", () => {
    const name = "pompom-0.1.0-linux-x64.tar.gz";
    const sum = "c".repeat(64);
    const packages = { "linux-x64": { name, size: 1, sha256: sum } };
    let reads = 0;
    const got = sumFiles(packages, false, (n) => {
      reads++;
      return n === `${name}.sha256` ? `${sum}  ${name}\n` : undefined;
    });
    expect(reads).toBe(1);
    expect(got).toEqual([{ name: `${name}.sha256`, bytes: Buffer.from(`${sum}  ${name}\n`) }]);
    expect(() => sumFiles(packages, false, () => undefined)).toThrow(/sha256 is missing/);
    // A GitHub release holds one SHA256SUMS and no sum per archive: nothing is read for them.
    const next = sumFiles(packages, true, () => {
      throw new Error("not read");
    });
    expect(next).toEqual([{ name: `${name}.sha256`, bytes: Buffer.from(`${sum}  ${name}\n`) }]);
  });

  it("each install script is there and stamped with this version", () => {
    expect(installProblem("install.sh", "#!/bin/sh\nVERSION='0.1.0'\n", "0.1.0")).toBeUndefined();
    expect(installProblem("install.ps1", '$Version = "0.1.0"\n', "0.1.0")).toBeUndefined();
    expect(installProblem("install.ps1", undefined, "0.1.0")).toBe("install.ps1 is missing");
    // A script stamped with --test, for either system, is never signed (Codex, 12 December 2026).
    const release = (f: string) => readFileSync(join(import.meta.dirname, "../release", f), "utf8");
    const source = `https://withpompom.com/preview/${"1".repeat(32)}`;
    const a = "a".repeat(64);
    for (const test of [false, true]) {
      const answer = (f: string) => (test ? `${f} is a test build` : undefined);
      const sh = stampInstallScript(release("install.sh"), {
        version: "0.1.0",
        repo: "withpompom/pompom",
        source,
        sums: { x64: a, arm64: a },
        test,
      });
      expect(installProblem("install.sh", sh, "0.1.0")).toBe(answer("install.sh"));
      const ps1 = stampWindowsInstallScript(release("install.ps1"), {
        version: "0.1.0",
        source,
        sha256: a,
        test,
      });
      expect(installProblem("install.ps1", ps1, "0.1.0")).toBe(answer("install.ps1"));
    }
    expect(installProblem("install.sh", "VERSION='0.0.9'\n", "0.1.0")).toBe(
      "install.sh is for 0.0.9",
    );
    expect(installProblem("install.sh", "echo hello\n", "0.1.0")).toBe(
      "install.sh is for no version",
    );
  });
});

describe("install script hashes for the friends' release", () => {
  const packages = {
    "linux-x64": { sha256: "a".repeat(64) },
    "linux-arm64": { sha256: "b".repeat(64) },
    "darwin-x64": { sha256: "c".repeat(64) },
    "darwin-arm64": { sha256: "d".repeat(64) },
    "win32-x64": { sha256: "e".repeat(64) },
  };
  const version = "0.1.0-rc.1";
  const source = `https://withpompom.com/preview/${"1".repeat(32)}`;
  const scripts = {
    "install.sh": stampInstallScript(
      readFileSync(join(import.meta.dirname, "../release/install.sh"), "utf8"),
      {
        version,
        source,
        repo: "withpompom/pompom",
        sums: { x64: packages["linux-x64"].sha256, arm64: packages["linux-arm64"].sha256 },
        darwin: { x64: packages["darwin-x64"].sha256, arm64: packages["darwin-arm64"].sha256 },
      },
    ),
    "install.ps1": stampWindowsInstallScript(
      readFileSync(join(import.meta.dirname, "../release/install.ps1"), "utf8"),
      {
        version,
        source,
        sha256: packages["win32-x64"].sha256,
      },
    ),
  };

  it("accepts all five matching stamps", () => {
    expect(stampedHashProblems(scripts, packages)).toEqual([]);
  });

  it("reports both hashes for a repacked darwin-x64 archive", () => {
    const repacked = { ...packages, "darwin-x64": { sha256: "f".repeat(64) } };
    expect(stampedHashProblems(scripts, repacked)).toEqual([
      "install.sh stamps darwin-x64 with cccccccccccc but the archive has ffffffffffff",
    ]);
  });

  it("reports a missing win32-x64 stamp", () => {
    const missing = { ...scripts, "install.ps1": "# No archive hash here" };
    expect(stampedHashProblems(missing, packages)).toEqual(["install.ps1 has no win32-x64 stamp"]);
  });

  it("reports an unstamped placeholder", () => {
    const unstamped = scripts["install.sh"].replace(
      packages["linux-x64"].sha256,
      "@POMPOM_SHA256_LINUX_X64@",
    );
    expect(stampedHashProblems({ ...scripts, "install.sh": unstamped }, packages)).toEqual([
      "install.sh has no SHA-256 in its linux-x64 stamp",
    ]);
  });

  it("reports a duplicate stamp", () => {
    const duplicate = `${scripts["install.sh"]}\nSHA256_LINUX_ARM64='@POMPOM_SHA256_LINUX_ARM64@'\n`;
    expect(stampedHashProblems({ ...scripts, "install.sh": duplicate }, packages)).toEqual([
      "install.sh has more than one linux-arm64 stamp",
    ]);
  });

  it("reports a stamp for an absent package", () => {
    const { "darwin-arm64": absent, ...remaining } = packages;
    expect(stampedHashProblems(scripts, remaining)).toEqual([
      "install.sh stamps darwin-arm64 but the release has no such package",
    ]);
    const unbuilt = scripts["install.sh"].replace(absent.sha256, "not-built");
    expect(stampedHashProblems({ ...scripts, "install.sh": unbuilt }, remaining)).toEqual([]);
  });
});

// Card S6 (27 November 2026): the page is signed with the installers, for their link, and the
// list runs out as the release file does.
describe("the friends' page and file list", () => {
  const link = "https://withpompom.com/preview/0123456789abcdef0123456789abcdef";
  const template = readFileSync(join(import.meta.dirname, "../site/preview/index.html"), "utf8");

  it("stamps the page with the one link both scripts name, leaving nothing to stamp", () => {
    const found = linkIn({
      "install.sh": `SOURCE='${link}'\n`,
      "install.ps1": `$Source = "${link}"\n`,
    });
    expect(found).toBe(link);
    const page = stampPage(template, found);
    expect(page).not.toMatch(/@[A-Z_]+@/);
    expect(page).toContain(
      `curl --proto '=https' --tlsv1.2 -fsSL ${link}/install.sh | sh -s -- --init`,
    );
    expect(page).toContain(`irm ${link}/install.ps1`);
  });

  it("refuses scripts naming no link, or two", () => {
    expect(() => linkIn({ "install.sh": "VERSION='0.1.0'\n" })).toThrow(/names no friends' link/);
    // Each script on its own: one stamped without the link is refused, not covered by the other.
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${link}'`, "install.ps1": "$Source = ''" }),
    ).toThrow(/install.ps1 names no friends' link/);
    expect(() =>
      linkIn({
        "install.sh": `SOURCE='${link}'`,
        "install.ps1": `$Source = "${link.replace("0123", "9999")}"`,
      }),
    ).toThrow(/different friends' links/);
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${link}' # ${link.replace("0123", "9999")}` }),
    ).toThrow(/more than one/);
    // The whole address counts, not its first 32 hex characters (Codex, d-sec6 r2).
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${link}'`, "install.ps1": `$Source = '${link}-other'` }),
    ).toThrow(/not a whole friends' link/);
    // The source itself is the bare link: not with a script's name after it, nor a longer code
    // (Codex, d-sec6 r3).
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${link}/install.sh'`, "install.ps1": `$Source = '${link}'` }),
    ).toThrow(/not a whole friends' link/);
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${link}0'`, "install.ps1": `$Source = '${link}0'` }),
    ).toThrow(/not a whole friends' link/);
    // Only withpompom.com's friends' links: a script stamped for another host is refused (Claude's
    // review of d-sec6).
    const elsewhere = link.replace("withpompom.com", "withpompom.example");
    expect(() =>
      linkIn({ "install.sh": `SOURCE='${elsewhere}'`, "install.ps1": `$Source = '${elsewhere}'` }),
    ).toThrow(/not a whole friends' link/);
    // A usage line naming a longer code than the source is another link.
    expect(() =>
      linkIn({ "install.sh": `# curl ${link}f/install.sh | sh\nSOURCE='${link}'\n` }),
    ).toThrow(/more than one/);
    // An install script's own name after the link is the same link.
    expect(
      linkIn({ "install.ps1": `# irm ${link}/install.ps1 | iex\n$Source = '${link}'\n` }),
    ).toBe(link);
    expect(() => stampPage("<p>no placeholder</p>", link)).toThrow(/no @LINK@/);
    expect(() => stampPage("@LINK@ @OTHER@", link)).toThrow(/placeholder/);
  });

  it("lasts 45 days from signing, as the release file", () => {
    const list = fileList({ version: "0.1.0", files: {}, now: NOW });
    const release = releaseFile({
      version: "0.1.0",
      channel: "friends",
      packages: { "linux-x64": { name: "x", size: 1, sha256: "0".repeat(64) } },
      now: NOW,
    });
    expect(list.expires).toBe(release.expires);
    expect(list.issued).toBe(NOW.toISOString());
  });
});

describe("the archives are approved as copied once", () => {
  it("hashes and approves one private copy, so a file changed meanwhile cannot be signed as another", () => {
    mkdirSync(join(dir, "r"));
    const original = join(dir, "r", "pompom-0.1.0-linux-x64.tar.gz");
    writeFileSync(original, "attested bytes");
    let seen = "";
    const packages = packagesIn(join(dir, "r"), "0.1.0", (path, sha256) => {
      // The file in the release folder is swapped while it is being approved.
      writeFileSync(original, "other bytes!!");
      seen = `${readFileSync(path, "utf8")} ${sha256}`;
      expect(path).not.toBe(original);
    });
    expect(seen.startsWith("attested bytes ")).toBe(true);
    expect(packages["linux-x64"]?.size).toBe("attested bytes".length);
  });
});

/** A 64-bit Mach-O with one load command naming the oldest macOS it runs on. */
function macho(major: number, minor: number, command: "build" | "min" = "build"): Buffer {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(1, 16);
  b.writeUInt32LE(command === "build" ? 0x32 : 0x24, 32);
  b.writeUInt32LE(24, 36);
  b.writeUInt32LE((major << 16) | (minor << 8), command === "build" ? 32 + 12 : 32 + 8);
  return b;
}

/** A fat Mach-O holding these thin ones. */
function fat(parts: Buffer[]): Buffer {
  const head = Buffer.alloc(8 + parts.length * 20);
  head.writeUInt32BE(0xcafebabe, 0);
  head.writeUInt32BE(parts.length, 4);
  let at = head.length;
  parts.forEach((p, i) => {
    head.writeUInt32BE(at, 8 + i * 20 + 8);
    head.writeUInt32BE(p.length, 8 + i * 20 + 12);
    at += p.length;
  });
  return Buffer.concat([head, ...parts]);
}

/** A 64-bit ELF with a version-needs section naming these versions, as ld writes one. */
function elf(versions: string[]): Buffer {
  const names = Buffer.from(`\0${versions.join("\0")}\0`, "latin1");
  const needs = Buffer.alloc(16 + versions.length * 16);
  needs.writeUInt16LE(1, 0);
  needs.writeUInt16LE(versions.length, 2);
  needs.writeUInt32LE(16, 8);
  let name = 1;
  versions.forEach((v, i) => {
    const aux = 16 + i * 16;
    needs.writeUInt32LE(name, aux + 8);
    needs.writeUInt32LE(i === versions.length - 1 ? 0 : 16, aux + 12);
    name += v.length + 1;
  });
  const header = Buffer.alloc(64);
  header.writeUInt32BE(0x7f454c46, 0);
  header[4] = 2;
  header[5] = 1;
  const needsAt = 64;
  const stringsAt = needsAt + needs.length;
  const sections = stringsAt + names.length;
  header.writeBigUInt64LE(BigInt(sections), 0x28);
  header.writeUInt16LE(64, 0x3a);
  header.writeUInt16LE(2, 0x3c);
  const table = Buffer.alloc(128);
  table.writeUInt32LE(0x6ffffffe, 4);
  table.writeBigUInt64LE(BigInt(needsAt), 24);
  table.writeUInt32LE(1, 40); // sh_link: the strings
  table.writeUInt32LE(1, 44); // sh_info: one library
  table.writeUInt32LE(3, 64 + 4);
  table.writeBigUInt64LE(BigInt(stringsAt), 64 + 24);
  return Buffer.concat([header, needs, names, table]);
}

describe("what signing refuses (docs/update-resilience-plan.md, 1.9)", () => {
  it("keeps every number equal to the reader's", () => {
    expect(OLD_READER.packageBytes).toBe(PACKAGE_LIMIT);
    expect(OLD_READER.entries).toBe(ENTRY_LIMIT);
    expect(OLD_READER.unpackedBytes).toBe(UNPACKED_LIMIT);
    expect(OLD_READER.releaseFileBytes).toBe(FILE_LIMIT);
    expect(OLD_READER.versionNameLength).toBe(VERSION_NAME_LIMIT);
    expect(OLD_READER.version.source).toBe(VERSION.source);
    expect(OLD_READER.versionName.source).toBe(VERSION_NAME.source);
    expect([...READER_SYSTEMS].sort()).toEqual([...SYSTEMS].sort());
  });

  it("reads the oldest macOS from thin and fat programs", () => {
    expect(machoMinimum(macho(13, 5))).toEqual([13, 5]);
    expect(machoMinimum(macho(11, 0, "min"))).toEqual([11, 0]);
    expect(machoMinimum(fat([macho(13, 5), macho(14, 2)]))).toEqual([14, 2]);
    expect(machoMinimum(Buffer.from("not a program at all, not one bit of it"))).toBeUndefined();
  });

  it("reads the newest glibc a Linux program needs", () => {
    expect(glibcNeeded(elf(["GLIBC_2.17", "GLIBC_2.35", "GLIBC_2.4"]))).toEqual([2, 35]);
    expect(glibcNeeded(elf(["GLIBC_ABI_DT_RELR", "GLIBC_2.36", "CXXABI_1.3"]))).toEqual([2, 36]);
    expect(glibcNeeded(Buffer.alloc(100))).toBeUndefined();
  });

  it("refuses a version name, a release file and a system the old readers cannot take", () => {
    expect(versionProblem("0.1.0-alpha.25")).toBeUndefined();
    expect(versionProblem("0.1.0-alpha_25")).toMatch(/not a version name/);
    expect(versionProblem("v0.1.0")).toMatch(/not a version name/);
    expect(versionProblem(`0.1.0-${"a".repeat(59)}`)).toMatch(/64 characters/);
    expect(versionProblem(`0.1.0-${"a".repeat(58)}`)).toBeUndefined();
    expect(releaseFileProblem(Buffer.alloc(16 * 1024))).toBeUndefined();
    expect(releaseFileProblem(Buffer.alloc(16 * 1024 + 1))).toMatch(/at most 16384/);
    expect(
      strayPackages(
        [
          "pompom-1.0.0-darwin-arm64.tar.gz",
          "pompom-1.0.0-freebsd-x64.tar.gz",
          "pompom-1.0.0-win32-arm64.zip",
          "pompom-0.9.0-freebsd-x64.tar.gz",
          "pompom-1.0.0-darwin-arm64.tar.gz.sha256",
          "pompom-1.0.0-alpha.25-darwin-arm64.tar.gz",
          "pompom-1.0.0-rc.1-win32-x64.zip",
        ],
        "1.0.0",
      ),
    ).toEqual(["pompom-1.0.0-freebsd-x64.tar.gz", "pompom-1.0.0-win32-arm64.zip"]);
  });

  // bsdtar reads the zip as it does the tarball; signing runs on a Mac.
  describe.skipIf(process.platform !== "darwin")("real archives", () => {
    const V = "1.0.0";
    const sqlite = (s: string) => `lib/node_modules/better-sqlite3/prebuilds/${s}.node`;
    /** Packs a package for this system, after `change` has had its folder; returns the archive. */
    function pack(
      system: string,
      files: Record<string, Buffer | string>,
      change?: (top: string) => void,
    ) {
      const name = `pompom-${V}-${system}`;
      const src = join(dir, "src");
      const top = join(src, name);
      mkdirSync(top, { recursive: true });
      for (const [f, body] of Object.entries(files)) {
        mkdirSync(join(top, f, ".."), { recursive: true });
        writeFileSync(join(top, f), body);
      }
      change?.(top);
      const windows = system.startsWith("win32");
      const file = `${name}${windows ? ".zip" : ".tar.gz"}`;
      const out = join(dir, file);
      const made = spawnSync("tar", [windows ? "-acf" : "-czf", out, "-C", src, name]);
      expect(made.status).toBe(0);
      return { out, file };
    }
    const macFiles = (node = macho(13, 5), sql = macho(11, 0)) => ({
      "bin/pompom": "#!/bin/sh\n",
      VERSION: `${V}\n`,
      "libexec/node": node,
      "lib/main.js": "",
      [sqlite("darwin-arm64")]: sql,
    });
    const linuxFiles = (node = elf(["GLIBC_2.28"]), sql = elf(["GLIBC_2.35"])) => ({
      "bin/pompom": "#!/bin/sh\n",
      VERSION: `${V}\n`,
      "libexec/node": node,
      "lib/main.js": "",
      [sqlite("linux-x64")]: sql,
    });
    const check = (a: { out: string; file: string }, limits = OLD_READER) =>
      packageProblems(a.out, a.file, limits);

    it("takes good packages for a Mac, Linux and Windows", () => {
      expect(check(pack("darwin-arm64", macFiles()))).toEqual([]);
      rmSync(join(dir, "src"), { recursive: true });
      expect(check(pack("linux-x64", linuxFiles()))).toEqual([]);
      rmSync(join(dir, "src"), { recursive: true });
      expect(
        check(
          pack("win32-x64", {
            "bin/pompom.cmd": "@echo off\r\n",
            "libexec/node.exe": "MZ",
            "lib/main.js": "",
            VERSION: `${V}\r\n`,
          }),
        ),
      ).toEqual([]);
    });

    it("refuses a Node or SQLite that needs a newer macOS", () => {
      expect(check(pack("darwin-arm64", macFiles(macho(14, 0))))).toEqual([
        expect.stringMatching(/its Node needs macOS 14\.0, newer than the oldest supported, 13\.5/),
      ]);
      expect(check(pack("darwin-arm64", macFiles(macho(13, 5), macho(15, 1))))).toEqual([
        expect.stringMatching(/SQLite needs macOS 15\.1/),
      ]);
    });

    it("refuses a Node or SQLite that needs a newer glibc", () => {
      expect(check(pack("linux-x64", linuxFiles(elf(["GLIBC_2.36"]))))).toEqual([
        expect.stringMatching(/its Node needs glibc 2\.36, newer than the oldest supported, 2\.35/),
      ]);
      expect(
        check(pack("linux-x64", linuxFiles(elf(["GLIBC_2.17"]), elf(["GLIBC_2.39"])))),
      ).toEqual([expect.stringMatching(/SQLite needs glibc 2\.39/)]);
    });

    it("refuses one whose need cannot be read, or that lacks SQLite", () => {
      expect(check(pack("linux-x64", linuxFiles(Buffer.from("no"))))).toEqual([
        expect.stringMatching(/what its Node needs of glibc could not be read/),
      ]);
      const { [sqlite("darwin-arm64")]: _gone, ...noSqlite } = macFiles();
      expect(check(pack("darwin-arm64", noSqlite))[0]).toMatch(/has no lib\/node_modules/);
    });

    it("refuses a package missing its program, Node or main code", () => {
      const a = pack("win32-x64", { "lib/main.js": "", VERSION: V });
      expect(check(a)).toEqual([
        expect.stringMatching(/no bin\/pompom\.cmd/),
        expect.stringMatching(/no libexec\/node\.exe/),
      ]);
      rmSync(join(dir, "src"), { recursive: true });
      const { "bin/pompom": _b, "lib/main.js": _m, ...rest } = macFiles();
      const problems = check(pack("darwin-arm64", rest));
      expect(problems).toEqual([
        expect.stringMatching(/no bin\/pompom/),
        expect.stringMatching(/no lib\/main\.js/),
      ]);
    });

    it("refuses a Mac or Linux package whose VERSION is missing or names another (Fable)", () => {
      const { VERSION: _v, ...noVersion } = macFiles();
      expect(check(pack("darwin-arm64", noVersion))).toEqual([
        expect.stringMatching(/has no VERSION/),
      ]);
      rmSync(join(dir, "src"), { recursive: true });
      expect(check(pack("linux-x64", { ...linuxFiles(), VERSION: "0.9.0\n" }))).toEqual([
        expect.stringMatching(/its VERSION does not say 1\.0\.0/),
      ]);
    });

    it("refuses a Windows package whose VERSION is missing or names another (outside review)", () => {
      const files = { "bin/pompom.cmd": "", "libexec/node.exe": "MZ", "lib/main.js": "" };
      expect(check(pack("win32-x64", files))).toEqual([expect.stringMatching(/has no VERSION/)]);
      rmSync(join(dir, "src"), { recursive: true });
      rmSync(join(dir, `pompom-${V}-win32-x64.zip`));
      // A byte order mark after the version: install.ps1 would refuse the signed package (Codex).
      for (const says of ["0.9.0", `${V}\uFEFF`]) {
        expect(check(pack("win32-x64", { ...files, VERSION: says }))).toEqual([
          expect.stringMatching(/its VERSION does not say 1\.0\.0/),
        ]);
        rmSync(join(dir, "src"), { recursive: true });
        rmSync(join(dir, `pompom-${V}-win32-x64.zip`));
      }
    });

    it("refuses a link", () => {
      const a = pack("darwin-arm64", macFiles(), (top) =>
        symlinkSync("main.js", join(top, "lib", "other.js")),
      );
      expect(check(a)).toEqual([expect.stringMatching(/holds a link/)]);
    });

    it("refuses a package over each limit", () => {
      const a = pack("darwin-arm64", macFiles());
      expect(check(a, { ...OLD_READER, entries: 3 })).toEqual([
        expect.stringMatching(/over 3 entries/),
      ]);
      expect(check(a, { ...OLD_READER, packageBytes: 1 })[0]).toMatch(/is over/);
      expect(check(a, { ...OLD_READER, unpackedBytes: 1 })[0]).toMatch(/unpacks to over/);
    });

    it("refuses a Zip64, which the old reader cannot read", () => {
      const a = pack("win32-x64", {
        "bin/pompom.cmd": "",
        "libexec/node.exe": "",
        "lib/main.js": "",
      });
      const bytes = readFileSync(a.out);
      const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      bytes.writeUInt16LE(0xffff, end + 10);
      writeFileSync(a.out, bytes);
      expect(check(a)[0]).toMatch(/kind of zip Pompom does not read/);
    });
  });
});
