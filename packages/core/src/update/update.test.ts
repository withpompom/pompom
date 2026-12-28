// Keeping Pompom up to date (docs/auto-update-plan.md), with test keys only, never the real ones: the release
// and key files read strictly and checked, serials and the clock, staging a package with the
// install script's checks, moving `current` in one rename, the setting, and going back.
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { machineDir } from "../commands/config.ts";
import { allows } from "../commands/registry.ts";
import { updateSet, updateStatus } from "../commands/update-commands.ts";
import {
  compareVersions,
  readKeyFile,
  readRelease,
  type Trust,
  trustAfter,
  UpdateRefused,
} from "./release.ts";
import {
  FetchFailed,
  moveCurrent,
  ownInstall,
  pinnedLookup,
  stageVersion,
  tidyVersions,
} from "./stage.ts";
import { readTrial, writeTrial } from "./trial.ts";
import {
  activateStaged,
  checkDueAt,
  checkForUpdate,
  clearDeadGuard,
  copyRecordsOrSay,
  goBack,
  guardStuck,
  LOCK_STUCK,
  lockClock,
  lockStuckSaid,
  makeInstallLock,
  PUBLIC_BASE,
  RECORDS_STUCK,
  readState,
  SECOND_PUBLIC_BASE,
  SETTING_DAMAGED,
  setUpdates,
  takeAwayDeadLock,
  UpdateBusy,
  updateReport,
  withInstallLock,
} from "./updater.ts";

const keyPair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
  return { privateKey, raw };
};
// No spread's wait (2.7) unless a test asks for one: these stage at once, as before it.
const noSpread = () => 0;
const signing = keyPair();
const recovery = keyPair();
const trust: Trust = { recovery: recovery.raw, generation: 1, signing: { k1: signing.raw } };
const NOW = Date.parse("2026-11-01T12:00:00Z");
const day = 24 * 60 * 60 * 1000;
const RUNNING = "0.0.0";
// The version these tests stand on, whatever core's package names: at a release's own version the
// packages they offer would be older than the one running, and nothing would be staged.
vi.mock("../platform/shipped.ts", async (original) => ({
  ...(await original<typeof import("../platform/shipped.ts")>()),
  pompomVersion: () => "0.0.0",
}));

const signed = (value: unknown, key = signing.privateKey): [Buffer, Buffer] => {
  const bytes = Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  return [bytes, sign(null, bytes, key)];
};

function release(over: Record<string, unknown> = {}, pkg?: { size: number; sha256: string }) {
  return {
    schema: 1,
    product: "pompom",
    channel: "friends",
    serial: 5,
    issued: new Date(NOW - day).toISOString(),
    expires: new Date(NOW + 30 * day).toISOString(),
    version: "0.1.0-alpha.9",
    key: "k1",
    packages: {
      "darwin-arm64": {
        name: "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz",
        size: pkg?.size ?? 10,
        sha256: pkg?.sha256 ?? "a".repeat(64),
      },
    },
    ...over,
  };
}

const read = (
  value: unknown,
  o: { serial?: number; now?: number; key?: typeof signing.privateKey } = {},
) => {
  const [bytes, sig] = signed(value, o.key);
  return readRelease(bytes, sig, {
    trust,
    channel: "friends",
    acceptedSerial: o.serial ?? 0,
    now: o.now ?? NOW,
  });
};

describe("the release file", () => {
  it("is read when signed by a trusted key, and refused otherwise", () => {
    expect(read(release()).version).toBe("0.1.0-alpha.9");
    expect(() => read(release(), { key: recovery.privateKey })).toThrow(
      /not signed by a key Pompom trusts/,
    );
    const [bytes, sig] = signed(release());
    const changed = Buffer.from(bytes.toString().replace("alpha.9", "alpha.8"));
    expect(() =>
      readRelease(changed, sig, { trust, channel: "friends", acceptedSerial: 0, now: NOW }),
    ).toThrow(UpdateRefused);
  });

  it("refuses a lower serial, an equal serial with other bytes, another channel, and an unknown field", () => {
    expect(() => read(release(), { serial: 6 })).toThrow(/older than one already accepted/);
    const [bytes, sig] = signed(release());
    const other = Buffer.from(
      JSON.stringify({ ...release(), issued: new Date(NOW - 2 * day).toISOString() }),
    );
    expect(() =>
      readRelease(bytes, sig, {
        trust,
        channel: "friends",
        acceptedSerial: 5,
        acceptedBytes: other,
        now: NOW,
      }),
    ).toThrow(/same serial/);
    expect(() => read(release({ channel: "public" }))).toThrow(/another channel/);
    expect(() => read(release({ extra: 1 }))).toThrow(/does not know: extra/);
  });

  // Each rule of readRelease, signed by a trusted key: the signature alone never lets one through.
  const one = (over: Record<string, unknown>) => ({
    "darwin-arm64": { ...release().packages["darwin-arm64"], ...over },
  });
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["over 16 KB", { version: "9".repeat(17_000) }, /too large/],
    ["of another product", { product: "other" }, /not Pompom's/],
    ["of a later schema", { schema: 2 }, /not Pompom's/],
    ["with serial 0", { serial: 0 }, /not a whole number/],
    ["with a serial past whole numbers", { serial: 2 ** 53 }, /not a whole number/],
    ["with a version that is a path", { version: "../1.0.0" }, /not a version/],
    ["naming another next channel", { next: "friends" }, /unknown next channel/],
    ["naming no packages", { packages: [] }, /names no packages/],
    [
      "for an unknown system",
      { packages: { "plan9-x64": one({})["darwin-arm64"] } },
      /unknown system/,
    ],
    [
      "naming another version's package",
      { packages: one({ name: "pompom-0.1.0-alpha.8-darwin-arm64.tar.gz" }) },
      /not this version's/,
    ],
    [
      "naming a package by a path",
      { packages: one({ name: "../pompom-0.1.0-alpha.9-darwin-arm64.tar.gz" }) },
      /not this version's/,
    ],
    ["with an empty package", { packages: one({ size: 0 }) }, /out of bounds/],
    [
      "with a package over 300 MiB",
      { packages: one({ size: 300 * 1024 ** 2 + 1 }) },
      /out of bounds/,
    ],
    [
      "with a checksum that is not one",
      { packages: one({ sha256: "z".repeat(64) }) },
      /not a SHA-256/,
    ],
    [
      "with a package field it does not know",
      { packages: one({ url: "x" }) },
      /does not know: url/,
    ],
  ])("refuses one %s", (_name, over, why) => {
    expect(() => read(release(over))).toThrow(why);
  });

  it("refuses a key given twice", () => {
    const text = JSON.stringify(release()).replace('"serial":5', '"serial":5,"serial":9');
    expect(() => read(text)).toThrow(/twice/);
    // Spelled with an escape, it is still the same key (Codex).
    const escaped = JSON.stringify(release()).replace('"serial":5', '"serial":5,"ser\\u0069al":9');
    expect(() => read(escaped)).toThrow(/twice/);
  });

  it("says when the clock looks wrong: issued in the future, or expired", () => {
    try {
      read(release(), { now: NOW - 3 * day });
      throw new Error("not refused");
    } catch (error) {
      expect((error as UpdateRefused).clock).toBe(true);
    }
    // Expired is said as no new word since the file was issued, never as a wrong clock.
    try {
      read(release(), { now: NOW + 40 * day });
      throw new Error("not refused");
    } catch (error) {
      expect((error as UpdateRefused).clock).toBe(false);
      expect((error as Error).message).toMatch(
        /No new word from Pompom's update site since 31 October 2026/,
      );
    }
    expect(() => read(release({ expires: new Date(NOW + 90 * day).toISOString() }))).toThrow(
      /too long/,
    );
  });

  it("takes a new signing key only from the recovery key, and revokes the old", () => {
    const next = keyPair();
    const file = {
      schema: 1,
      product: "pompom",
      generation: 2,
      signing: { k2: next.raw },
      revoked: ["k1"],
    };
    const [kb, ks] = signed(file, recovery.privateKey);
    expect(readKeyFile(kb, ks, trust, NOW).generation).toBe(2);
    const [fb, fs] = signed(file, signing.privateKey);
    expect(() => readKeyFile(fb, fs, trust, NOW)).toThrow(/recovery key/);
    const [ob, os] = signed({ ...file, generation: 1 }, recovery.privateKey);
    expect(() => readKeyFile(ob, os, { ...trust, generation: 2 }, NOW)).toThrow(/older/);
  });

  // Codex's day review, 1 December 2026: key files may carry dates; none are issued yet.
  describe("a key file's optional dates", () => {
    const next = keyPair();
    const keyFile = (over: Record<string, unknown> = {}) => ({
      schema: 1,
      product: "pompom",
      generation: 2,
      signing: { k2: next.raw },
      revoked: ["k1"],
      ...over,
    });
    const dated = (issued: number, expires: number, over: Record<string, unknown> = {}) =>
      keyFile({
        issued: new Date(issued).toISOString(),
        expires: new Date(expires).toISOString(),
        ...over,
      });
    const readKeys = (value: unknown, held: Trust = trust, now = NOW) => {
      const [b, sg] = signed(value, recovery.privateKey);
      return readKeyFile(b, sg, held, now);
    };

    it("reads a key file with dates, and one without, as before", () => {
      expect(readKeys(keyFile()).generation).toBe(2);
      expect(readKeys(dated(NOW - day, NOW + 90 * day)).expires).toBe(
        new Date(NOW + 90 * day).toISOString(),
      );
      expect(() => readKeys(keyFile({ extra: 1 }))).toThrow(/does not know: extra/);
    });

    it("refuses dates that are not a pair, not dates, or valid for too long", () => {
      expect(() => readKeys(keyFile({ issued: new Date(NOW).toISOString() }))).toThrow(/not dates/);
      expect(() => readKeys(keyFile({ expires: new Date(NOW).toISOString() }))).toThrow(
        /not dates/,
      );
      expect(() => readKeys(keyFile({ issued: "soon", expires: "later" }))).toThrow(/not dates/);
      expect(() => readKeys(dated(NOW, NOW - day))).toThrow(/not dates/);
      expect(() => readKeys(dated(NOW - day, NOW + 400 * day))).toThrow(/too long/);
    });

    it("says the clock for one issued ahead, and no new word for one expired", () => {
      try {
        readKeys(dated(NOW + 3 * day, NOW + 30 * day));
        expect.unreachable();
      } catch (e) {
        expect((e as UpdateRefused).clock).toBe(true);
      }
      try {
        readKeys(dated(NOW - 100 * day, NOW - day));
        expect.unreachable();
      } catch (e) {
        expect((e as UpdateRefused).stale).toBe(true);
        expect((e as UpdateRefused).message).toMatch(/No new word .* since 24 July 2026/);
      }
    });

    it("refuses an undated or earlier copy of the generation held once a dated one is held", () => {
      const held = trustAfter(trust, readKeys(dated(NOW - day, NOW + 90 * day)));
      expect(held).toMatchObject({ generation: 2, issued: NOW - day, expires: NOW + 90 * day });
      // The replay Codex named: the same generation, undated, to lift the expiry.
      expect(() => readKeys(keyFile(), held)).toThrow(/older/);
      expect(() => readKeys(dated(NOW - 2 * day, NOW + 300 * day), held)).toThrow(/older/);
      // A renewal of the same generation, issued later, moves the dates on and keeps the keys.
      const renewed = trustAfter(held, readKeys(dated(NOW, NOW + 200 * day), held));
      expect(renewed).toMatchObject({ generation: 2, issued: NOW, expires: NOW + 200 * day });
      expect(renewed.signing).toEqual(held.signing);
      // A later undated generation drops the dates it does not carry.
      const g3 = trustAfter(held, readKeys(keyFile({ generation: 3 }), held));
      expect(g3.generation).toBe(3);
      expect(g3.expires).toBeUndefined();
    });

    it("accepts no release file under keys whose dated key file has expired", () => {
      const release2 = (now: number) =>
        release({
          key: "k2",
          issued: new Date(now - day).toISOString(),
          expires: new Date(now + 30 * day).toISOString(),
        });
      const held: Trust = {
        ...trust,
        generation: 2,
        signing: { k2: next.raw },
        issued: NOW - day,
        expires: NOW + 10 * day,
      };
      const [b, sg] = signed(release2(NOW), next.privateKey);
      expect(
        readRelease(b, sg, { trust: held, channel: "friends", acceptedSerial: 0, now: NOW }).key,
      ).toBe("k2");
      const later = NOW + 20 * day;
      const [lb, ls] = signed(release2(later), next.privateKey);
      expect(() =>
        readRelease(lb, ls, { trust: held, channel: "friends", acceptedSerial: 0, now: later }),
      ).toThrow(/No new word/);
    });

    it("adopts a dated copy of the generation held undated, and refuses one naming other keys", () => {
      const g1 = (over: Record<string, unknown>) =>
        keyFile({ generation: 1, signing: { k1: signing.raw }, revoked: [], ...over });
      const dates = {
        issued: new Date(NOW - day).toISOString(),
        expires: new Date(NOW + 399 * day).toISOString(),
      };
      const held = trustAfter(trust, readKeys(g1(dates)));
      expect(held).toMatchObject({ generation: 1, issued: NOW - day, expires: NOW + 399 * day });
      expect(held.signing).toEqual(trust.signing);
      expect(() => readKeys(g1({ ...dates, signing: { k9: next.raw } }))).toThrow(/other keys/);
      // Exactly 400 days is allowed; one ms more is not.
      expect(readKeys(dated(NOW - day, NOW - day + 400 * day)).generation).toBe(2);
      expect(() => readKeys(dated(NOW - day, NOW - day + 400 * day + 1))).toThrow(/too long/);
    });

    it("says older, not expired, for an expired earlier copy of the generation held", () => {
      const held = trustAfter(trust, readKeys(dated(NOW - day, NOW + 90 * day)));
      expect(() => readKeys(dated(NOW - 300 * day, NOW - 200 * day), held)).toThrow(/older/);
    });
  });

  it("answers Node's lookup with the checked address, one or all (Codex: Node 24 asks for all)", () => {
    const lookup = pinnedLookup({ address: "203.0.113.7", family: 4 }) as unknown as (
      h: string,
      o: { all?: boolean },
      cb: (...a: unknown[]) => void,
    ) => void;
    const got: unknown[][] = [];
    lookup("withpompom.com", { all: true }, (...a) => got.push(a));
    lookup("withpompom.com", {}, (...a) => got.push(a));
    expect(got[0]).toEqual([null, [{ address: "203.0.113.7", family: 4 }]]);
    expect(got[1]).toEqual([null, "203.0.113.7", 4]);
  });

  it("compares versions as releases name them", () => {
    expect(compareVersions("0.1.0-alpha.9", "0.1.0-alpha.10")).toBe(-1);
    expect(compareVersions("0.1.0-alpha.10", "0.1.0")).toBe(-1);
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("0.2.0", "0.1.9")).toBe(1);
  });
});

// These Mac or Linux updater fixtures execute Unix shell programs, never run on Windows.
describe.skipIf(process.platform === "win32")("staging and moving", () => {
  let dir: string;
  let data: string;
  beforeEach(() => {
    // One start of the computer for every test, whatever the test computer's own (2.8 b).
    vi.spyOn(lockClock, "bootId").mockReturnValue("this-start");
    dir = mkdtempSync(join(tmpdir(), "pompom-update-"));
    data = join(dir, "Pompom");
    for (const part of ["bin", "libexec", "lib"])
      mkdirSync(join(data, "versions", RUNNING, part), { recursive: true });
    for (const part of ["bin/pompom", "libexec/node", "libexec/node.exe", "lib/main.js"])
      writeFileSync(join(data, "versions", RUNNING, part), "");
    symlinkSync(join("versions", RUNNING), join(data, "current"));
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({
        enabled: true,
        channel: "friends",
        base: "https://withpompom.com/preview/x",
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A package as the bundle makes one: a top folder whose bin/pompom says its version. */
  function pack(version: string, extra?: (top: string) => void): Buffer {
    const top = `pompom-${version}-darwin-arm64`;
    const src = join(dir, "src");
    rmSync(src, { recursive: true, force: true });
    mkdirSync(join(src, top, "bin"), { recursive: true });
    writeFileSync(
      join(src, top, "bin", "pompom"),
      `#!/bin/sh\n[ "$1" = version ] && echo ${version}\n`,
    );
    chmodSync(join(src, top, "bin", "pompom"), 0o755);
    mkdirSync(join(src, top, "libexec"));
    writeFileSync(join(src, top, "libexec", "node"), "");
    mkdirSync(join(src, top, "lib"));
    writeFileSync(join(src, top, "lib", "main.js"), "");
    extra?.(join(src, top));
    const out = join(dir, `${top}.tar.gz`);
    expect(spawnSync("tar", ["-czf", out, "-C", src, top]).status).toBe(0);
    return readFileSync(out);
  }
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const install = () => ({ data, running: join(data, "versions", RUNNING) });

  /** A stand-in channel serving these files by name. */
  const channel = (files: Record<string, Buffer>) => {
    const asked: string[] = [];
    /** The kind each file was asked as, for the Call log (outbound log, second merge). */
    const kinds: Record<string, string | undefined> = {};
    return {
      asked,
      kinds,
      fetch: async (url: string, _max?: number, _config?: unknown, kind?: string) => {
        asked.push(url);
        kinds[url.slice(url.lastIndexOf("/") + 1)] = kind;
        const name = url.slice(url.lastIndexOf("/") + 1);
        const f = files[name];
        if (!f) {
          const { FetchFailed } = await import("./stage.ts");
          throw new FetchFailed("withpompom.com answered 404.");
        }
        return f;
      },
    };
  };

  it("stages a checked package, and moves current to it in one rename only when asked to", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const c = channel({
      "release.json": rb,
      "release.json.sig": rs,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
    });
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: c.fetch,
    });
    // A check stages; it never moves current itself (the server does, after its records' copy).
    expect(r.state).toBe("staged");
    expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
    expect((await activateStaged(install())).state).toBe("moved");
    expect(readlinkSync(join(data, "current"))).toBe(join("versions", "0.1.0-alpha.9"));
    expect(existsSync(join(data, "versions", RUNNING))).toBe(true);
    expect(readState(install()).moved).toEqual({ from: RUNNING, to: "0.1.0-alpha.9" });
    // Only the channel's own files were asked for, nothing else.
    expect(c.asked.every((u) => u.startsWith("https://withpompom.com/preview/x/"))).toBe(true);
    // The package is an update's download in the Call log; the release and its signature, a check.
    expect(c.kinds).toEqual({
      "release.json": undefined,
      "release.json.sig": undefined,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": "update-download",
      ...("keys.json" in c.kinds ? { "keys.json": undefined, "keys.json.sig": undefined } : {}),
    });
  });

  it("removes nothing when it cannot tell which version current leads to (a pointer held by another program, 24 December 2026)", async () => {
    // The version just made current, as a plain shipped folder that tidying would otherwise remove.
    const folder = (v: string) => join(data, "versions", v);
    mkdirSync(join(folder("0.1.0-alpha.9"), "lib/node_modules/zod"), { recursive: true });
    writeFileSync(join(folder("0.1.0-alpha.9"), "lib/node_modules/zod/README.md"), "words\n");
    mkdirSync(join(folder("0.1.0-alpha.1"), "lib/node_modules/zod"), { recursive: true });
    writeFileSync(join(folder("0.1.0-alpha.1"), "lib/node_modules/zod/README.md"), "words\n");
    // current cannot be read: no link, no pointer.
    rmSync(join(data, "current"), { force: true });
    await tidyVersions(install(), []);
    expect(existsSync(folder("0.1.0-alpha.9"))).toBe(true);
    expect(existsSync(folder("0.1.0-alpha.1"))).toBe(true);
    // Once current can be read again, the old version goes and the current one stays.
    symlinkSync(join("versions", "0.1.0-alpha.9"), join(data, "current"));
    await tidyVersions(install(), []);
    expect(existsSync(folder("0.1.0-alpha.9"))).toBe(true);
    expect(existsSync(folder("0.1.0-alpha.1"))).toBe(false);
  });

  it("never removes a version's folder that holds notes: an old one, or the one to be staged (18 December 2026)", async () => {
    const folder = (v: string) => join(data, "versions", v);
    const make = (v: string, file: string) => {
      mkdirSync(join(folder(v), file, ".."), { recursive: true });
      writeFileSync(join(folder(v), file), "words\n");
    };
    // Old versions: one as shipped, others a notebook was made in, by each of its marks.
    make("0.1.0-alpha.1", "lib/node_modules/zod/README.md");
    make("0.1.0-alpha.2", "Notes/Today.MD");
    make("0.1.0-alpha.3", "lib/node_modules/Pompom.yaml");
    make("0.1.0-alpha.4", "deep/er/.git/HEAD");
    await tidyVersions(install(), []);
    expect(existsSync(folder("0.1.0-alpha.1"))).toBe(false);
    expect(readFileSync(join(folder("0.1.0-alpha.2"), "Notes/Today.MD"), "utf8")).toBe("words\n");
    expect(existsSync(join(folder("0.1.0-alpha.3"), "lib/node_modules/Pompom.yaml"))).toBe(true);
    expect(existsSync(join(folder("0.1.0-alpha.4"), "deep/er/.git/HEAD"))).toBe(true);
    // A folder already there under the new version's name: left, and said.
    make("0.1.0-alpha.9", "Mine.md");
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: channel({
        "release.json": rb,
        "release.json.sig": rs,
        "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
      }).fetch,
    });
    expect(r.state).toBe("failed");
    expect(r.said).toMatch(/holds files of yours/);
    expect(readFileSync(join(folder("0.1.0-alpha.9"), "Mine.md"), "utf8")).toBe("words\n");
  });

  it("switching off never removes a staged version notes were put in", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: channel({
        "release.json": rb,
        "release.json.sig": rs,
        "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
      }).fetch,
    });
    expect(r.state).toBe("staged");
    writeFileSync(join(data, "versions", "0.1.0-alpha.9", "Mine.md"), "words\n");
    await setUpdates(install(), false);
    expect(existsSync(join(data, "versions", "0.1.0-alpha.9", "Mine.md"))).toBe(true);
    expect(readState(install()).staged).toBeUndefined();
  });

  describe("removing a version takes only what was shipped in it (Codex, 19 December 2026)", () => {
    const at = (...p: string[]) => join(data, "versions", ...p);
    const put = (file: string, words = "words\n") => {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, words);
    };
    const words = (...p: string[]) => readFileSync(at(...p), "utf8");
    const stage = (archive: Buffer) => {
      const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
      return checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-arm64",
        fetch: channel({
          "release.json": rb,
          "release.json.sig": rs,
          "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
        }).fetch,
      });
    };

    it("leaves what is beside the versions: a loose note, a folder of another name", async () => {
      put(at("Today.md"));
      put(at("Pictures", "cat.png"));
      put(at("0.0.4", "Drafts.md", "cat.png"));
      await tidyVersions(install(), []);
      expect(words("0.0.4", "Drafts.md", "cat.png")).toBe("words\n");
      expect(words("Today.md")).toBe("words\n");
      expect(words("Pictures", "cat.png")).toBe("words\n");
    });

    it("keeps a version the notebook set up here is in, even with only attachments left", async () => {
      put(at("0.0.1", "Book", "cat.png"));
      put(at("0.0.2", "cat.png"));
      // Its settings are in the machine's own folder, which on Windows is not the versions' one.
      const machine = join(dir, "machine");
      vi.stubEnv("POMPOM_HOME", machine);
      expect(machineDir()).toBe(machine);
      put(join(machine, "config.json"), JSON.stringify({ defaultVault: at("0.0.1", "Book") }));
      await tidyVersions(install(), []);
      expect(words("0.0.1", "Book", "cat.png")).toBe("words\n");
      expect(existsSync(at("0.0.2"))).toBe(false);
      // Settings that cannot be read: nothing is removed.
      put(at("0.0.3", "cat.png"));
      writeFileSync(join(machine, "config.json"), "{");
      await tidyVersions(install(), []);
      expect(existsSync(at("0.0.3"))).toBe(true);
    });

    it("a staged version whose list was damaged by a power cut can still be replaced, its notes never", async () => {
      expect((await stage(pack("0.1.0-alpha.9"))).state).toBe("staged");
      writeFileSync(at("0.1.0-alpha.9", ".shipped.json"), "");
      put(at("0.1.0-alpha.9", "Mine.md"));
      await tidyVersions(install(), []);
      expect(words("0.1.0-alpha.9", "Mine.md")).toBe("words\n");
      rmSync(at("0.1.0-alpha.9", "Mine.md"));
      await tidyVersions(install(), []);
      expect(existsSync(at("0.1.0-alpha.9"))).toBe(false);
    });

    it("knows a staged version's own files: a note among the shipped packages stays, a desktop's litter does not keep it", async () => {
      const archive = pack("0.1.0-alpha.9", (top) => {
        put(join(top, "lib/node_modules/zod/README.md"));
        put(join(top, "share/Guide.md"));
        put(join(top, "share/example/pompom.yaml"));
      });
      expect((await stage(archive)).state).toBe("staged");
      put(at("0.1.0-alpha.9", ".DS_Store"));
      // A shipped file saved over is yours now.
      put(at("0.1.0-alpha.9", "share/Guide.md"), "my own guide\n");
      await tidyVersions(install(), []);
      expect(words("0.1.0-alpha.9", "share/Guide.md")).toBe("my own guide\n");
      rmSync(at("0.1.0-alpha.9", "share/Guide.md"));
      put(at("0.1.0-alpha.9", "lib/node_modules/Notes/Today.md"));
      await tidyVersions(install(), []);
      expect(words("0.1.0-alpha.9", "lib/node_modules/Notes/Today.md")).toBe("words\n");
      expect(existsSync(at("0.1.0-alpha.9", "lib", "main.js"))).toBe(true);
      rmSync(at("0.1.0-alpha.9", "lib/node_modules/Notes"), { recursive: true });
      await tidyVersions(install(), []);
      expect(existsSync(at("0.1.0-alpha.9"))).toBe(false);
    });

    it("updates switched off while a version is staged: one with a note in it stays", async () => {
      const archive = pack("0.1.0-alpha.9", (top) =>
        writeFileSync(
          join(top, "bin", "pompom"),
          `#!/bin/sh\necho words > "$(dirname "$0")/../Mine.md"\necho '${JSON.stringify({ enabled: false, channel: "friends", base: "https://withpompom.com/preview/x" })}' > '${join(data, "update.json")}'\necho 0.1.0-alpha.9\n`,
        ),
      );
      expect((await stage(archive)).state).toBe("off");
      expect(words("0.1.0-alpha.9", "Mine.md")).toBe("words\n");
    });

    it("a staged version that no longer starts: one with a note in it stays", async () => {
      expect((await stage(pack("0.1.0-alpha.9"))).state).toBe("staged");
      put(at("0.1.0-alpha.9", "Mine.md"));
      const moved = await activateStaged(install(), {
        ask: async () => {
          throw new FetchFailed("did not start");
        },
      });
      expect(moved.state).toBe("failed");
      expect(words("0.1.0-alpha.9", "Mine.md")).toBe("words\n");
    });
  });

  it("switched off, removes what was staged and moves nothing; and one update at a time", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const c = channel({
      "release.json": rb,
      "release.json.sig": rs,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
    });
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: c.fetch,
    });
    expect(r.state).toBe("staged");
    await setUpdates(install(), false);
    expect(existsSync(join(data, "versions", "0.1.0-alpha.9"))).toBe(false);
    expect((await activateStaged(install())).state).not.toBe("moved");
    expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
    // The install script's lock held: a check waits its turn and says so.
    await setUpdates(install(), true);
    mkdirSync(join(data, ".install-lock"));
    const held = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: c.fetch,
    });
    expect(held.said).toMatch(/under way/);
  });

  it("a clock put right: a last check in the future, or a wait past the longest, is due now (docs/update-resilience-plan.md, 1.5)", async () => {
    const { checkDueAt } = await import("./updater.ts");
    const hour = 60 * 60 * 1000;
    const due = (more: object) =>
      checkDueAt({ serials: {}, accepted: {}, rejected: [], ...more }, 0, NOW);
    // Due long ago, not "now": the server reads the clock just before asking, a moment earlier.
    expect(due({ lastDone: NOW + 30 * day })).toBe(0);
    expect(due({ lastCheck: NOW + 30 * day })).toBe(0);
    expect(due({ retryAt: NOW + 8 * hour + 1 })).toBe(0);
    // Ordinary waits stay as they are.
    expect(due({ retryAt: NOW + 8 * hour })).toBe(NOW + 8 * hour);
    expect(due({ retryAt: NOW + hour / 2 })).toBe(NOW + hour / 2);
    expect(due({ lastDone: NOW - day })).toBe(NOW - day + 20 * hour);
  });

  describe("a damaged setting (docs/update-resilience-plan.md, 1.6)", () => {
    const file = () => join(data, "update.json");
    const stateFile = () => join(data, "update-state.json");
    const channelOnly = channel({});
    const check = () =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        fetch: channelOnly.fetch as never,
      });

    it("a missing or unreadable file is still ours while versions and current are there", () => {
      rmSync(file());
      expect(ownInstall(join(data, "versions", RUNNING))?.data).toBe(realpathSync(data));
      writeFileSync(file(), "{ not json");
      expect(ownInstall(join(data, "versions", RUNNING))?.data).toBe(realpathSync(data));
      rmSync(file());
      rmSync(join(data, "current"));
      expect(ownInstall(join(data, "versions", RUNNING))).toBeUndefined();
      writeFileSync(join(data, "current.txt"), `${RUNNING}\r\n`);
      expect(ownInstall(join(data, "versions", RUNNING))?.data).toBe(realpathSync(data));
    });

    it("starts no check by itself, and says the setting could not be read", async () => {
      writeFileSync(file(), "");
      const r = await check();
      expect(r.state).toBe("off");
      expect(r.said).toBe(SETTING_DAMAGED);
      expect(channelOnly.asked).toEqual([]);
    });

    it("switching on writes a good file from the address the last check remembered", async () => {
      await check();
      const before = JSON.parse(readFileSync(file(), "utf8"));
      expect(readState(install()).address).toEqual({ channel: before.channel, base: before.base });
      writeFileSync(file(), "garbage");
      await setUpdates(install(), true, "0.1.0-alpha.9");
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ ...before, enabled: true });
    });

    it("with none remembered, a public version uses the public address", async () => {
      writeFileSync(file(), "");
      await setUpdates(install(), true, "0.1.0");
      expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
        enabled: true,
        channel: "public",
        base: PUBLIC_BASE,
      });
    });

    it("with none remembered, a friends' version says the install line is needed", async () => {
      writeFileSync(file(), "");
      await expect(setUpdates(install(), true, "0.1.0-alpha.9")).rejects.toThrow(
        /paste the install line/,
      );
      expect(readFileSync(file(), "utf8")).toBe("");
    });

    it("says so at the terminal", () => {
      const said = updateStatus.format?.({
        updates: false,
        own: true,
        damaged: true,
        version: "1",
        said: SETTING_DAMAGED,
      });
      expect(said).toContain("could not be read");
      expect(said).toContain("pompom update set --on");
    });

    it.each([
      ["rejected: null", { rejected: null }],
      ["serials as a list", { serials: [] }],
      ["accepted as a number", { accepted: 3 }],
      ["moved as words", { moved: "x" }],
      ["a trust with no signing", { trust: { generation: 2 } }],
      ["staged as a number", { staged: 7 }],
    ])("a state file with %s cannot fail every check", async (_n, s) => {
      writeFileSync(stateFile(), JSON.stringify(s));
      const archive = pack("0.1.0-alpha.9");
      const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
      const r = await checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-arm64",
        fetch: channel({
          "release.json": rb,
          "release.json.sig": rs,
          "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
        }).fetch,
      });
      expect(r.state).toBe("staged");
    });

    it("a state file that is a list reads as empty", () => {
      writeFileSync(stateFile(), "[1]");
      expect(readState(install())).toMatchObject({ serials: {}, accepted: {}, rejected: [] });
    });

    it("keeps a held key file's dates only as a pair of numbers", () => {
      const t = { generation: 2, signing: { k2: "x" } };
      writeFileSync(stateFile(), JSON.stringify({ trust: { ...t, issued: 1, expires: 2 } }));
      expect(readState(install()).trust).toEqual({ ...t, issued: 1, expires: 2 });
      for (const dates of [{ issued: 1 }, { expires: 2 }, { issued: 1, expires: "2" }]) {
        writeFileSync(stateFile(), JSON.stringify({ trust: { ...t, ...dates } }));
        expect(readState(install()).trust).toEqual(t);
      }
    });

    it("keeps the other fields of a state it reads", () => {
      writeFileSync(stateFile(), JSON.stringify({ rejected: ["a"], lastDone: 5, future: "x" }));
      expect(readState(install())).toMatchObject({ rejected: ["a"], lastDone: 5, future: "x" });
    });
  });

  describe("what is staged is true (docs/update-resilience-plan.md, 1.4)", () => {
    let serial = 5;
    const serve = (
      version: string,
      over: Record<string, unknown> = {},
      key = signing.privateKey,
      more: Record<string, Buffer> = {},
      extra?: (top: string) => void,
    ) => {
      const archive = pack(version, extra);
      const name = `pompom-${version}-darwin-arm64.tar.gz`;
      // A package's bytes differ each time it is packed, so each release file has its own serial.
      serial += 1;
      const [rb, rs] = signed(
        {
          ...release(),
          version,
          serial,
          packages: { "darwin-arm64": { name, size: archive.length, sha256: sha(archive) } },
          ...over,
        },
        key,
      );
      return {
        ...channel({ "release.json": rb, "release.json.sig": rs, [name]: archive, ...more }),
        name,
      };
    };
    const ask = (c: { fetch: (url: string) => Promise<Buffer> }, more = {}) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-arm64",
        fetch: c.fetch as never,
        ...more,
      });
    const folder = (v: string) => join(data, "versions", v);
    const fetched = (c: { asked: string[]; name: string }) =>
      c.asked.some((u) => u.endsWith(c.name));

    it("a new version waits its spread, picked once and kept, unless asked for by hand (2.7)", async () => {
      const half = () => 0.5;
      const c = serve("0.1.0-alpha.9");
      const first = await ask(c, { random: half });
      expect(first.state).toBe("newer");
      expect(first.said).toBe(
        "0.1.0-alpha.9 is out; Pompom installs it at its first daily check after about 24 hours from now.",
      );
      expect(fetched(c)).toBe(false);
      expect(readState(install()).spread).toEqual({ version: "0.1.0-alpha.9", at: NOW + day });
      // No check of its own when the wait ends: the check stays once a day (rule 7; ultrareview).
      expect(checkDueAt(readState(install()), 0, NOW)).toBe(NOW + 20 * 60 * 60 * 1000);
      // Asked again later the wait is the one picked first, never a new one.
      const later = await ask(serve("0.1.0-alpha.9"), { random: () => 0.99, now: NOW + day / 2 });
      expect(later.said).toBe(
        "0.1.0-alpha.9 is out; Pompom installs it at its first daily check after about 12 hours from now.",
      );
      const due = serve("0.1.0-alpha.9");
      expect((await ask(due, { random: () => 0.99, now: NOW + day })).state).toBe("staged");
      expect(fetched(due)).toBe(true);
      // A newer version picks a wait of its own; by hand it is staged at once.
      const next = serve("0.1.0-alpha.10");
      expect((await ask(next, { random: half, byHand: true })).state).toBe("staged");
      expect(fetched(next)).toBe(true);
    });

    it("a newer version seen while an earlier one waits keeps the earlier end, never a later one (ultrareview)", async () => {
      await ask(serve("0.1.0-alpha.9"), { random: () => 0.5 });
      expect(readState(install()).spread).toEqual({ version: "0.1.0-alpha.9", at: NOW + day });
      // Half a day on, a newer one, drawing the longest wait: it ends when the first one's would.
      const next = serve("0.1.0-alpha.10");
      const r = await ask(next, { random: () => 0.99, now: NOW + day / 2 });
      expect(r.state).toBe("newer");
      expect(readState(install()).spread).toEqual({ version: "0.1.0-alpha.10", at: NOW + day });
      expect(fetched(next)).toBe(false);
      const due = serve("0.1.0-alpha.10");
      expect((await ask(due, { random: () => 0.99, now: NOW + day })).state).toBe("staged");
    });

    it("a spread kept from the last move is over: the next version waits afresh (Claude review)", async () => {
      // Moved to the running version a while ago; its spread is still in the record.
      writeFileSync(
        join(data, "update-state.json"),
        JSON.stringify({
          serials: {},
          accepted: {},
          rejected: [],
          spread: { version: RUNNING, at: NOW - 10 * day },
        }),
      );
      const c = serve("0.1.0-alpha.9");
      expect((await ask(c, { random: () => 0.5 })).state).toBe("newer");
      expect(readState(install()).spread).toEqual({ version: "0.1.0-alpha.9", at: NOW + day });
      expect(fetched(c)).toBe(false);
    });

    it("a spread's wait of minutes is not waited, so the check never ends after it and waits a day more (2.7)", async () => {
      // Five minutes of 48 hours.
      const c = serve("0.1.0-alpha.9");
      expect((await ask(c, { random: () => 5 / (48 * 60) })).state).toBe("staged");
      expect(fetched(c)).toBe(true);
    });

    it("a version that could not be staged is tried again a week later, or at once by hand (2.4)", async () => {
      // A package whose program does not start on this computer.
      const broken = () =>
        serve("0.1.0-alpha.9", {}, signing.privateKey, {}, (top) =>
          writeFileSync(join(top, "bin", "pompom"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }),
        );
      const first = broken();
      expect((await ask(first)).said).toMatch(/did not start on this computer/);
      expect(fetched(first)).toBe(true);
      const soon = broken();
      const r = await ask(soon, { now: NOW + 2 * day });
      expect(r.said).toBe(
        "0.1.0-alpha.9 could not be made ready on this computer; Pompom tries it again in 5 days.",
      );
      expect(fetched(soon)).toBe(false);
      const byHand = broken();
      await ask(byHand, { now: NOW + 2 * day, byHand: true });
      expect(fetched(byHand)).toBe(true);
      const week = serve("0.1.0-alpha.9");
      expect((await ask(week, { now: NOW + 9 * day })).state).toBe("staged");
      expect(readState(install()).stageFailed).toBeUndefined();
    });

    it("a check clears staging left over from a day ago and versions nothing will use (2.4)", async () => {
      const old = join(data, ".update-oldold");
      const fresh = join(data, ".update-fresh1");
      mkdirSync(old);
      mkdirSync(fresh);
      utimesSync(old, (NOW - 2 * day) / 1000, (NOW - 2 * day) / 1000);
      utimesSync(fresh, NOW / 1000, NOW / 1000);
      const mine = [".update-notes", ".update-mynote", ".update-abc123/out"];
      for (const n of mine) {
        mkdirSync(join(data, n), { recursive: true });
        writeFileSync(join(data, n, "Today.md"), "words\n");
        utimesSync(
          join(data, n.split("/")[0] as string),
          (NOW - 2 * day) / 1000,
          (NOW - 2 * day) / 1000,
        );
      }
      mkdirSync(folder("0.0.1-unused"), { recursive: true });
      mkdirSync(folder("0.0.2-way-back"), { recursive: true });
      writeFileSync(
        join(data, "update-state.json"),
        JSON.stringify({
          serials: {},
          accepted: {},
          rejected: [],
          moved: { from: "0.0.2-way-back", to: RUNNING },
        }),
      );
      await ask(serve("0.1.0-alpha.9"));
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      // Named alike but not staging's own: left, whatever their age (Codex, 19 December 2026).
      for (const n of mine) expect(readFileSync(join(data, n, "Today.md"), "utf8")).toBe("words\n");
      expect(existsSync(folder("0.0.1-unused"))).toBe(false);
      expect(existsSync(folder("0.0.2-way-back"))).toBe(true);
      expect(existsSync(folder(RUNNING))).toBe(true);
      expect(existsSync(folder("0.1.0-alpha.9"))).toBe(true);
    });

    it("switched off, a check tidies nothing: no process list, no folders gone (ultrareview)", async () => {
      const old = join(data, ".update-oldold");
      mkdirSync(old);
      utimesSync(old, (NOW - 2 * day) / 1000, (NOW - 2 * day) / 1000);
      mkdirSync(folder("0.0.1-unused"), { recursive: true });
      writeFileSync(
        join(data, "update.json"),
        JSON.stringify({ enabled: false, channel: "public", base: PUBLIC_BASE }),
      );
      expect((await ask(serve("0.1.0-alpha.9"))).state).toBe("off");
      expect(existsSync(old)).toBe(true);
      expect(existsSync(folder("0.0.1-unused"))).toBe(true);
    });

    it("a staged folder that has gone is fetched again", async () => {
      const c = serve("0.1.0-alpha.9");
      expect((await ask(c)).state).toBe("staged");
      rmSync(folder("0.1.0-alpha.9"), { recursive: true });
      const again = serve("0.1.0-alpha.9");
      expect((await ask(again)).state).toBe("staged");
      expect(fetched(again)).toBe(true);
      expect(existsSync(join(folder("0.1.0-alpha.9"), "lib", "main.js"))).toBe(true);
    });

    it.each([["bin/pompom"], ["libexec/node"], ["lib/main.js"]])(
      "one lacking %s is fetched again, and never moved to",
      async (part) => {
        await ask(serve("0.1.0-alpha.9"));
        rmSync(join(folder("0.1.0-alpha.9"), part));
        const moved = await activateStaged(install());
        expect(moved.said).toMatch(/fetched again/);
        expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
        expect(readState(install()).staged).toBeUndefined();
        await ask(serve("0.1.0-alpha.9"));
        rmSync(join(folder("0.1.0-alpha.9"), part));
        const again = serve("0.1.0-alpha.9");
        await ask(again);
        expect(fetched(again)).toBe(true);
      },
    );

    it("is asked once more just before current moves: one that no longer starts goes, and is fetched again (2.8 c)", async () => {
      await ask(serve("0.1.0-alpha.9"));
      // As a power cut since staging might leave it: whole by its files, but it will not start.
      writeFileSync(join(folder("0.1.0-alpha.9"), "bin", "pompom"), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      const moved = await activateStaged(install());
      expect(moved.state).toBe("failed");
      expect(moved.said).toMatch(/no longer starts.*again in a week/);
      expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
      expect(existsSync(folder("0.1.0-alpha.9"))).toBe(false);
      expect(readState(install())).toMatchObject({ staged: undefined, moved: undefined });
      expect(readState(install()).stageFailed?.version).toBe("0.1.0-alpha.9");
      // Not fetched again the next day (2.4's week), only by hand.
      const daily = serve("0.1.0-alpha.9");
      expect((await ask(daily, { now: Date.now() + day })).state).toBe("failed");
      expect(fetched(daily)).toBe(false);
      const again = serve("0.1.0-alpha.9");
      expect((await ask(again, { byHand: true })).state).toBe("staged");
      expect(fetched(again)).toBe(true);
      expect((await activateStaged(install())).state).toBe("moved");
    });

    // What a crash or a power cut leaves after each write of a move, made here write by write.
    it.each([
      ["once the move is recorded", 1],
      ["once the trial is written too", 2],
      ["once current has moved", 3],
    ])("a move cut off %s is finished by the next one", async (_name, writes) => {
      const to = "0.1.0-alpha.9";
      const at = (v: string) => join("versions", v);
      await ask(serve(to));
      const f = join(data, "update-state.json");
      const left = { ...JSON.parse(readFileSync(f, "utf8")), moved: { from: RUNNING, to } };
      writeFileSync(f, JSON.stringify(left));
      if (writes >= 2) writeTrial(install(), RUNNING, to);
      if (writes >= 3) moveCurrent(install(), to);
      expect(readState(install()).staged).toBe(to);
      expect((await activateStaged(install())).state).toBe(writes === 3 ? "current" : "moved");
      expect(readlinkSync(join(data, "current"))).toBe(at(to));
      expect(readState(install())).toMatchObject({
        staged: undefined,
        moved: { from: RUNNING, to },
      });
      // The new version is on trial, and the way back still leads to the one before.
      expect(readTrial(install())).toMatchObject({ from: RUNNING, to });
      expect((await goBack(install())).state).toBe("moved");
      expect(readlinkSync(join(data, "current"))).toBe(at(RUNNING));
    });

    it("switched off while the staged version is asked: nothing is removed under the move, current stays, and the staged version goes after (Codex)", async () => {
      await ask(serve("0.1.0-alpha.9"));
      let during = false;
      const moved = await activateStaged(install(), {
        ask: async () => {
          // As another process would: the setting is written, the removal waits for the lock.
          await setUpdates(install(), false);
          during = existsSync(join(folder("0.1.0-alpha.9"), "lib", "main.js"));
        },
      });
      expect(during).toBe(true);
      expect(moved.state).toBe("off");
      expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
      // The lock's holder removed it, finding updates off.
      expect(existsSync(folder("0.1.0-alpha.9"))).toBe(false);
      expect(readState(install())).toMatchObject({ staged: undefined, moved: undefined });
      // The staged folder gone some other way while it was asked: nothing moves either.
      await setUpdates(install(), true);
      await ask(serve("0.1.0-alpha.10"));
      const gone = await activateStaged(install(), {
        ask: async () => {
          rmSync(folder("0.1.0-alpha.10"), { recursive: true });
        },
      });
      expect(gone.state).toBe("failed");
      expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
    });

    it("going back clears what is staged", async () => {
      await ask(serve("0.1.0-alpha.9"));
      await activateStaged(install());
      await ask(serve("0.1.0-alpha.10"));
      expect(readState(install()).staged).toBe("0.1.0-alpha.10");
      expect((await goBack(install())).state).toBe("moved");
      expect(readState(install()).staged).toBeUndefined();
    });

    it("activation refuses a version gone back from", async () => {
      await ask(serve("0.1.0-alpha.9"));
      const f = join(data, "update-state.json");
      writeFileSync(
        f,
        JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), rejected: ["0.1.0-alpha.9"] }),
      );
      expect((await activateStaged(install())).state).not.toBe("moved");
      expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
      expect(readState(install()).staged).toBeUndefined();
    });

    it("a release file older than what is staged clears it, so a withdrawn version is never moved to", async () => {
      await ask(serve("0.1.0-alpha.10"));
      await ask(serve("0.1.0-alpha.9"), { checkOnly: true });
      expect(readState(install()).staged).toBeUndefined();
      expect((await activateStaged(install())).said).toMatch(/Nothing is waiting/);
    });

    it("a withdrawal to the version running clears it too", async () => {
      await ask(serve("0.1.0-alpha.10"));
      await ask(serve(RUNNING));
      expect(readState(install()).staged).toBeUndefined();
    });

    it("keeps what is staged while the release file still names it", async () => {
      const c = serve("0.1.0-alpha.9");
      await ask(c);
      const same = serve("0.1.0-alpha.9");
      await ask(same);
      expect(readState(install()).staged).toBe("0.1.0-alpha.9");
      expect(fetched(same)).toBe(false);
    });

    it("a key revoked clears it even when the release file then cannot be had", async () => {
      await ask(serve("0.1.0-alpha.9"));
      const next = keyPair();
      const [kb, ks] = signed(
        { schema: 1, product: "pompom", generation: 2, signing: { k2: next.raw }, revoked: ["k1"] },
        recovery.privateKey,
      );
      const c = channel({ "keys.json": kb, "keys.json.sig": ks });
      expect((await ask(c)).state).toBe("failed");
      expect(readState(install()).staged).toBeUndefined();
      expect((await activateStaged(install())).said).toBe("Nothing is waiting to be installed.");
    });

    it("a key revoked since clears it, and the version is fetched again under the new key", async () => {
      await ask(serve("0.1.0-alpha.9"));
      expect(readState(install()).stagedKey).toBe("k1");
      const next = keyPair();
      const [kb, ks] = signed(
        { schema: 1, product: "pompom", generation: 2, signing: { k2: next.raw }, revoked: ["k1"] },
        recovery.privateKey,
      );
      const c = serve("0.1.0-alpha.9", { key: "k2" }, next.privateKey, {
        "keys.json": kb,
        "keys.json.sig": ks,
      });
      expect((await ask(c)).state).toBe("staged");
      expect(fetched(c)).toBe(true);
      expect(readState(install()).stagedKey).toBe("k2");
    });

    it("a dated key file's expiry holds when a later check comes without keys.json, and an undated copy cannot lift it", async () => {
      const next = keyPair();
      const keys = (over: Record<string, unknown> = {}) =>
        signed(
          {
            schema: 1,
            product: "pompom",
            generation: 2,
            signing: { k2: next.raw },
            revoked: ["k1"],
            ...over,
          },
          recovery.privateKey,
        );
      const [kb, ks] = keys({
        issued: new Date(NOW - day).toISOString(),
        expires: new Date(NOW + 10 * day).toISOString(),
      });
      const c = serve("0.1.0-alpha.9", { key: "k2" }, next.privateKey, {
        "keys.json": kb,
        "keys.json.sig": ks,
      });
      expect((await ask(c)).state).toBe("staged");
      expect(readState(install()).trust).toMatchObject({
        generation: 2,
        issued: NOW - day,
        expires: NOW + 10 * day,
      });
      // The same generation undated, replayed before the expiry: refused for itself (Claude review:
      // after the expiry the expiry alone would stop it), and the dates held stay.
      const [ub, us] = keys();
      const soon = NOW + 5 * day;
      const replay = serve(
        "0.1.0-alpha.10",
        {
          key: "k2",
          issued: new Date(soon - day).toISOString(),
          expires: new Date(soon + 30 * day).toISOString(),
        },
        next.privateKey,
        { "keys.json": ub, "keys.json.sig": us },
      );
      const refused = await ask(replay, { now: soon });
      expect(refused.state).toBe("failed");
      expect(refused.said).toMatch(/older than the one Pompom holds/);
      expect(fetched(replay)).toBe(false);
      expect(readState(install()).trust).toMatchObject({
        issued: NOW - day,
        expires: NOW + 10 * day,
      });
      const later = NOW + 20 * day;
      const fresh = {
        key: "k2",
        issued: new Date(later - day).toISOString(),
        expires: new Date(later + 30 * day).toISOString(),
      };
      // keys.json left out: the held expiry still counts.
      const without = serve("0.1.0-alpha.10", fresh, next.privateKey);
      const r = await ask(without, { now: later });
      expect(r.state).toBe("failed");
      expect(r.said).toMatch(/No new word/);
    });
  });

  describe("the install lock (docs/update-resilience-plan.md, 1.1)", () => {
    const lock = () => join(data, ".install-lock");
    const hold = (owner?: string, minutesOld = 0) => {
      mkdirSync(lock());
      if (owner !== undefined) writeFileSync(join(lock(), "pid"), owner);
      const then = new Date(Date.now() - minutesOld * 60_000);
      utimesSync(lock(), then, then);
    };
    const gonePid = () =>
      spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).stdout.trim();
    const take = () => withInstallLock(install(), () => "worked");

    it("takes over from a process that has gone, and lets go after", async () => {
      hold(gonePid());
      await expect(take()).resolves.toBe("worked");
      expect(existsSync(lock())).toBe(false);
    });

    it("waits for a process that is still there", async () => {
      hold(String(process.ppid));
      await expect(take()).rejects.toBeInstanceOf(UpdateBusy);
      expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(String(process.ppid));
    });

    it.each([
      ["no owner file", undefined],
      ["an empty one", ""],
      ["zero, which would look alive for ever", "0"],
      ["a negative number", "-1"],
      ["words", "abc"],
    ])("goes by the lock's age with %s", async (_name, owner) => {
      hold(owner, 1);
      await expect(take()).rejects.toBeInstanceOf(UpdateBusy);
      rmSync(lock(), { recursive: true });
      hold(owner, 31);
      await expect(take()).resolves.toBe("worked");
    });

    it("puts back a lock that is not the dead one it saw", () => {
      hold(String(process.ppid));
      expect(takeAwayDeadLock(lock(), "1234567")).toBe(false);
      expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(String(process.ppid));
      expect(readdirSync(data).filter((n) => n.startsWith(".install.taken"))).toEqual([]);
    });

    it("of two taking the same dead lock away, only one wins", () => {
      const pid = gonePid();
      hold(pid);
      expect(takeAwayDeadLock(lock(), pid)).toBe(true);
      expect(takeAwayDeadLock(lock(), pid)).toBe(false);
    });

    it("never touches a live lock made in place of the dead one it saw (Codex)", () => {
      const pid = gonePid();
      hold(String(process.ppid));
      const before = statSync(lock()).ino;
      expect(takeAwayDeadLock(lock(), pid)).toBe(false);
      expect(statSync(lock()).ino).toBe(before);
      expect(readdirSync(data).filter((n) => n.startsWith(".install-lock-"))).toEqual([]);
    });

    it("leaves a dead lock to the one already taking it away (Codex)", () => {
      const pid = gonePid();
      hold(pid);
      mkdirSync(`${lock()}-taking`);
      expect(takeAwayDeadLock(lock(), pid)).toBe(false);
      expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(pid);
      expect(existsSync(`${lock()}-taking`)).toBe(true);
    });

    it("is not held for ever by a guard a crash left behind", () => {
      const pid = gonePid();
      hold(pid);
      mkdirSync(`${lock()}-taking`);
      const then = new Date(Date.now() - 3 * 60_000);
      utimesSync(`${lock()}-taking`, then, then);
      expect(takeAwayDeadLock(lock(), pid)).toBe(true);
      expect(existsSync(lock())).toBe(false);
      expect(existsSync(`${lock()}-taking`)).toBe(false);
    });

    it("clears a guard whose taker has gone, at once, whatever its age (option b)", () => {
      const pid = gonePid();
      hold(pid);
      mkdirSync(`${lock()}-taking`);
      writeFileSync(join(`${lock()}-taking`, `owner-${gonePid()}`), "");
      expect(takeAwayDeadLock(lock(), pid)).toBe(true);
      expect(existsSync(lock())).toBe(false);
      expect(existsSync(`${lock()}-taking`)).toBe(false);
    });

    it("never clears a guard whose taker is alive, however old", () => {
      const pid = gonePid();
      hold(pid);
      const guard = `${lock()}-taking`;
      mkdirSync(guard);
      writeFileSync(join(guard, `owner-${process.ppid}`), "");
      const then = new Date(Date.now() - 60 * 60_000);
      utimesSync(guard, then, then);
      expect(takeAwayDeadLock(lock(), pid)).toBe(false);
      expect(readdirSync(guard)).toEqual([`owner-${process.ppid}`]);
      expect(readFileSync(join(lock(), "pid"), "utf8")).toBe(pid);
    });

    it("a taker that judged an old guard dead does not remove the guard made again in its place (Codex r3)", () => {
      // A and B both saw a guard left by a taker that has gone. A cleared it and made its own; B,
      // going on what it saw, now clears: the new guard names A, alive, so B touches nothing.
      const guard = `${lock()}-taking`;
      mkdirSync(guard);
      writeFileSync(join(guard, `owner-${process.ppid}`), "");
      clearDeadGuard(guard);
      expect(readdirSync(guard)).toEqual([`owner-${process.ppid}`]);
      // Nor does a guard with anything else in it go, nor one naming two.
      writeFileSync(join(guard, `owner-${gonePid()}`), "");
      clearDeadGuard(guard);
      expect(readdirSync(guard)).toHaveLength(2);
    });

    it("a guard naming no one goes by its age, as before", () => {
      const guard = `${lock()}-taking`;
      mkdirSync(guard);
      clearDeadGuard(guard);
      expect(existsSync(guard)).toBe(true);
      const then = new Date(Date.now() - 3 * 60_000);
      utimesSync(guard, then, then);
      clearDeadGuard(guard);
      expect(existsSync(guard)).toBe(false);
    });

    it("names its taker in the guard while it takes the lock away, and leaves nothing after", () => {
      const pid = gonePid();
      hold(pid);
      expect(takeAwayDeadLock(lock(), pid)).toBe(true);
      expect(readdirSync(data).filter((n) => n.startsWith(".install-lock"))).toEqual([]);
    });

    it("leaves no lock behind when the owner cannot be written, and says why", () => {
      const full = Object.assign(new Error("no space"), { code: "ENOSPC" });
      expect(() =>
        makeInstallLock(lock(), () => {
          throw full;
        }),
      ).toThrow(full);
      expect(existsSync(lock())).toBe(false);
    });

    it("a lock made in an earlier start of the computer is dead, whatever number it names; told by the start, not the clock (2.8 b)", async () => {
      // Made in this start by a process still there, however old it looks: busy.
      hold(String(process.ppid), 60 * 24 * 365);
      writeFileSync(join(lock(), "boot"), "this-start");
      await expect(take()).rejects.toBeInstanceOf(UpdateBusy);
      rmSync(lock(), { recursive: true });
      // Made in an earlier one, naming a number some process now has: dead.
      hold(String(process.ppid));
      writeFileSync(join(lock(), "boot"), "an-earlier-start");
      await expect(take()).resolves.toBe("worked");
      // This one's lock names this start, made new.
      let boot = "";
      await withInstallLock(install(), () => {
        boot = readFileSync(join(lock(), "boot"), "utf8");
      });
      expect(boot).toBe("this-start");
    });

    it("an owner file already there is another's: busy, and that lock is left as it is (2.8 a)", () => {
      // The install script's folder made over this one, and its owner file written first.
      expect(() =>
        makeInstallLock(lock(), (path, text) => {
          writeFileSync(path, "4242");
          writeFileSync(path, text, { flag: "wx" });
        }),
      ).toThrow(expect.objectContaining({ code: "EEXIST" }));
      expect(readFileSync(join(lock(), "pid"), "utf8")).toBe("4242");
    });

    it("a dead lock behind a guard nothing clears is said, with the folder to remove (2.8 b)", () => {
      const pid = gonePid();
      hold(pid);
      const guard = `${lock()}-taking`;
      mkdirSync(guard);
      writeFileSync(join(guard, "something else"), "");
      expect(lockStuckSaid(install())).toBeUndefined();
      const then = new Date(Date.now() - 25 * 60 * 60_000);
      utimesSync(guard, then, then);
      expect(lockStuckSaid(install())).toBe(guardStuck(guard));
      expect(updateReport(install()).facts.stuck).toBe(true);
      // One the next update would clear by itself (empty, or its taker gone) is not said.
      rmSync(join(guard, "something else"));
      utimesSync(guard, then, then);
      expect(lockStuckSaid(install())).toBeUndefined();
      writeFileSync(join(guard, `owner-${gonePid()}`), "");
      utimesSync(guard, then, then);
      expect(lockStuckSaid(install())).toBeUndefined();
    });

    it("does not call anything but a held lock busy", async () => {
      await expect(
        withInstallLock({ ...install(), data: join(data, "not-there") }, () => "worked"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("a network that is not there keeps the check due, each wait twice the last; a refused answer ends the day's check (27 October 2026)", async () => {
    const { FetchFailed } = await import("./stage.ts");
    const away = async () => {
      throw new FetchFailed(
        "withpompom.com could not be found; this computer may have been offline.",
        true,
      );
    };
    const run = (fetch: () => Promise<Buffer>, now = NOW) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now,
        system: "darwin-arm64",
        fetch,
      });
    const first = await run(away);
    expect(first).toMatchObject({ state: "failed", retrySoon: true });
    expect(first.said).toMatch(/could not be found.*within the hour, once this computer is online/);
    // Kept, so a restart keeps it; not yet a finished check.
    const kept = readState(install());
    expect(kept.retryAt).toBe(NOW + 30 * 60 * 1000);
    expect(kept.lastDone).toBeUndefined();
    // 30 minutes, then 1, 2, 4 and 8 hours, and never longer: about six checks a day at most.
    const waits = [];
    for (let i = 0; i < 5; i++) {
      await run(away);
      waits.push(((readState(install()).retryAt ?? 0) - NOW) / 3_600_000);
    }
    expect(waits).toEqual([1, 2, 4, 8, 8]);
    expect((await run(away)).said).toMatch(/in about 8 hours/);
    // A refusal ends the day's check: no sooner retry, the count starts again.
    const refused = await run(async () => {
      throw new FetchFailed("withpompom.com could not be reached as a public address.");
    });
    expect(refused.retrySoon).toBeUndefined();
    expect(refused.said).toMatch(/public address.*tomorrow/);
    const after = readState(install());
    expect(after.retryAt).toBeUndefined();
    expect(after.retries).toBeUndefined();
    expect(after.lastDone).toBe(NOW);
  });

  it("is due a day after the last finished check, or when an offline one said; online means a real connection", async () => {
    const { checkDueAt, looksOnline } = await import("./updater.ts");
    const h = 3_600_000;
    expect(
      checkDueAt({ serials: {}, accepted: {}, rejected: [], lastDone: NOW, lastCheck: NOW + h }, 0),
    ).toBe(NOW + 20 * h);
    expect(checkDueAt({ serials: {}, accepted: {}, rejected: [], lastDone: NOW }, 1)).toBe(
      NOW + 28 * h,
    );
    expect(
      checkDueAt({ serials: {}, accepted: {}, rejected: [], lastDone: NOW, retryAt: NOW + h }, 0),
    ).toBe(NOW + h);
    const nic = (address: string, internal = false) =>
      ({ address, internal, family: address.includes(":") ? "IPv6" : "IPv4" }) as never;
    expect(looksOnline({ lo0: [nic("127.0.0.1", true), nic("::1", true)] })).toBe(false);
    expect(looksOnline({ en0: [nic("169.254.3.4"), nic("fe80::1")] })).toBe(false);
    expect(looksOnline({ en0: [nic("fe80::1"), nic("192.168.1.20")] })).toBe(true);
    // All of fe80::/10 is link-local, not only fe80: (Codex).
    expect(looksOnline({ en0: [nic("fe90::1"), nic("febf::2")] })).toBe(false);
    expect(looksOnline({ en0: [nic("2001:db8::5")] })).toBe(true);
  });

  it("a host that cannot be found is said as offline, not as an address refused", async () => {
    const { fetchLimited } = await import("./stage.ts");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { rmSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "pompom-update-log-"));
    const err = await fetchLimited("https://nowhere.invalid/release.json", {
      hosts: ["nowhere.invalid"],
      maxBytes: 100,
      log: { dir, kind: "update-check" },
    })
      .catch((e) => e)
      .finally(() => rmSync(dir, { recursive: true, force: true }));
    expect(err).toMatchObject({ network: true });
    expect(err.message).toMatch(/could not be found/);
  });

  it("a certificate that does not hold is a refusal, not a network away (Codex)", async () => {
    const { networkError } = await import("./stage.ts");
    expect(networkError(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(networkError(Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }))).toBe(false);
    expect(networkError(Object.assign(new Error("x"), { code: "HPE_INVALID_CONSTANT" }))).toBe(
      false,
    );
    expect(
      networkError(Object.assign(new Error("x"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" })),
    ).toBe(false);
    expect(networkError(Object.assign(new Error("x"), { code: "EAI_AGAIN" }))).toBe(true);
  });

  it("refuses a later serial forced by a revoked key once the recovery key names a new one", async () => {
    // A stolen key signed a huge serial; the recovery key's new generation starts serials afresh.
    const [hb, hs] = signed(release({ serial: 9_000_000_000_000 }));
    const stolen = channel({ "release.json": hb, "release.json.sig": hs });
    await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: stolen.fetch,
      checkOnly: true,
    });
    const next = keyPair();
    const [kb, ks] = signed(
      { schema: 1, product: "pompom", generation: 2, signing: { k2: next.raw }, revoked: ["k1"] },
      recovery.privateKey,
    );
    const [rb, rs] = signed(release({ key: "k2", serial: 6 }), next.privateKey);
    const fresh = channel({
      "keys.json": kb,
      "keys.json.sig": ks,
      "release.json": rb,
      "release.json.sig": rs,
    });
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: fresh.fetch,
      checkOnly: true,
    });
    expect(r.state).toBe("newer");
  });

  it("a check after the version is staged says it waits for its move, not 'ready to install' (23 December 2026)", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const c = channel({
      "release.json": rb,
      "release.json.sig": rs,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
    });
    const ask = (checkOnly: boolean) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-arm64",
        fetch: c.fetch,
        checkOnly,
      });
    expect((await ask(true)).said).toBe("0.1.0-alpha.9 is ready to install.");
    expect((await ask(false)).state).toBe("staged");
    const checked = await ask(true);
    // Still "newer", so `pompom update --check` moves nothing.
    expect(checked.state).toBe("newer");
    expect(checked.said).toBe(
      "0.1.0-alpha.9 is ready; Pompom moves to it once it is running and nobody has written for half an hour.",
    );
    expect(readState(install()).said).toBe(checked.said);
    expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
  });

  it("a check says what an update would: no package for an Intel Mac is never 'ready to install' (7 December 2026)", async () => {
    // A newer, validly signed release with no darwin-x64 package (a public release may go without
    // Intel's build).
    const [rb, rs] = signed(release());
    const ask = (checkOnly: boolean) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-x64",
        fetch: channel({ "release.json": rb, "release.json.sig": rs }).fetch,
        checkOnly,
      });
    const checked = await ask(true);
    expect(checked.state).toBe("current");
    expect(checked.said).toBe("0.1.0-alpha.9 has no package for this computer yet.");
    expect(checked.said).not.toMatch(/ready to install/);
    const updated = await ask(false);
    expect(updated.said).toBe(checked.said);
    expect(existsSync(join(data, "versions", "0.1.0-alpha.9"))).toBe(false);
  });

  it("refuses a package whose bytes are not the signed ones, and stages nothing", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: "b".repeat(64) }));
    const c = channel({
      "release.json": rb,
      "release.json.sig": rs,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
    });
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: c.fetch,
    });
    expect(r.state).toBe("failed");
    expect(r.said).toMatch(/not the one the release file names/);
    expect(existsSync(join(data, "versions", "0.1.0-alpha.9"))).toBe(false);
  });

  it("refuses a package holding a link, and one whose program names another version", async () => {
    const linked = pack("0.1.0-alpha.9", (top) => symlinkSync("/etc/passwd", join(top, "evil")));
    await expect(
      stageVersion(
        install(),
        "0.1.0-alpha.9",
        {
          name: "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz",
          size: linked.length,
          sha256: sha(linked),
        },
        linked,
      ),
    ).rejects.toThrow(/other than a file or folder/);
    // The program says alpha.9: staged as alpha.10, it is refused.
    const text = pack("0.1.0-alpha.9");
    await expect(
      stageVersion(
        install(),
        "0.1.0-alpha.10",
        { name: "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz", size: text.length, sha256: sha(text) },
        text,
      ),
    ).rejects.toThrow(/does not say it is 0.1.0-alpha.10/);
    // Why it failed is said: a version that crashes, and one too slow to answer.
    const entry = (b: Buffer) => ({
      name: "pompom-0.1.0-alpha.11-darwin-arm64.tar.gz",
      size: b.length,
      sha256: sha(b),
    });
    const crashes = pack("0.1.0-alpha.11", (top) =>
      writeFileSync(join(top, "bin", "pompom"), "#!/bin/sh\nexit 3\n"),
    );
    await expect(
      stageVersion(install(), "0.1.0-alpha.11", entry(crashes), crashes),
    ).rejects.toThrow("0.1.0-alpha.11 did not start on this computer.");
    const slow = pack("0.1.0-alpha.11", (top) =>
      writeFileSync(join(top, "bin", "pompom"), "#!/bin/sh\nexec sleep 30\n"),
    );
    await expect(
      stageVersion(install(), "0.1.0-alpha.11", entry(slow), slow, { answerMs: 200 }),
    ).rejects.toThrow("0.1.0-alpha.11 took too long to start on this computer.");
  });

  describe("stuck is said (docs/update-resilience-plan.md, 1.8)", () => {
    const VERSION = "0.1.0-alpha.9";
    const stateFile = () => join(data, "update-state.json");
    const staged = (more: Record<string, unknown> = {}) => {
      for (const [folder, file] of [
        ["bin", "pompom"],
        ["libexec", "node"],
        ["lib", "main.js"],
      ] as const) {
        mkdirSync(join(data, "versions", VERSION, folder), { recursive: true });
        writeFileSync(join(data, "versions", VERSION, folder, file), "");
      }
      // A program that says its version, as the move asks it once more (2.8 c).
      writeFileSync(
        join(data, "versions", VERSION, "bin", "pompom"),
        `#!/bin/sh\n[ "$1" = version ] && echo ${VERSION}\n`,
      );
      // Made executable here: a mode given when writing applies only to a new file.
      chmodSync(join(data, "versions", VERSION, "bin", "pompom"), 0o755);
      writeFileSync(stateFile(), JSON.stringify({ staged: VERSION, ...more }));
    };
    const holdLock = (hoursOld: number) => {
      const lock = join(data, ".install-lock");
      mkdirSync(lock);
      writeFileSync(join(lock, "pid"), String(process.ppid));
      const then = new Date(Date.now() - hoursOld * 3_600_000);
      utimesSync(lock, then, then);
    };
    const report = () => updateReport(install());

    it("an ordinary wait for the lock is not recorded", async () => {
      staged({ said: "All well." });
      holdLock(23);
      expect((await activateStaged(install())).said).toBe(
        "An install or another update of Pompom is under way.",
      );
      expect(readState(install()).said).toBe("All well.");
      expect(report().state).toBe("ok");
    });

    it("a lock held for more than a day is said, by a move and by a check", async () => {
      staged({ said: "All well." });
      holdLock(25);
      const before = readFileSync(stateFile(), "utf8");
      expect((await activateStaged(install())).said).toBe(LOCK_STUCK);
      expect(report()).toMatchObject({ state: "warn", said: LOCK_STUCK });
      expect(report().facts.stuck).toBe(true);
      const r = await checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
      });
      expect(r.said).toBe(LOCK_STUCK);
      // Only the lock's holder writes the state: a revocation it records must not be overwritten.
      expect(readFileSync(stateFile(), "utf8")).toBe(before);
      // And it ends when the lock does.
      rmSync(join(data, ".install-lock"), { recursive: true, force: true });
      expect(report()).toMatchObject({ state: "ok", said: "All well." });
    });

    it("a day-old lock whose owner has gone is not called stuck: the next update takes it over (Codex)", () => {
      staged({ said: "All well." });
      holdLock(25);
      writeFileSync(
        join(data, ".install-lock", "pid"),
        spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).stdout.trim(),
      );
      const then = new Date(Date.now() - 25 * 60 * 60_000);
      utimesSync(join(data, ".install-lock"), then, then);
      expect(report()).toMatchObject({ state: "ok", said: "All well." });
    });

    it("a move that failed is said, and a later move that works replaces it", async () => {
      staged({ said: "All well." });
      const current = join(data, "current");
      rmSync(current, { recursive: true, force: true });
      mkdirSync(join(current, "in the way"), { recursive: true });
      const r = await activateStaged(install());
      expect(r.state).toBe("failed");
      expect(readState(install())).toMatchObject({ said: r.said, stuck: true });
      expect(report().state).toBe("warn");
      rmSync(current, { recursive: true });
      expect((await activateStaged(install())).state).toBe("moved");
      const after = readState(install());
      expect(after.said).toBe(`Updated to ${VERSION}.`);
      expect(after.stuck).toBeUndefined();
      expect(report().state).toBe("ok");
    });

    it("a records copy that failed is said and still stops the move", async () => {
      staged({ said: "All well." });
      await expect(
        copyRecordsOrSay(install(), async () => {
          throw new Error("The disk is full.");
        }),
      ).rejects.toThrow("The disk is full.");
      expect(readState(install())).toMatchObject({ said: RECORDS_STUCK, stuck: true });
      expect(existsSync(join(data, ".install-lock"))).toBe(false);
    });

    it("records copies failing for seven days: the move then goes ahead without one, and a copy that works starts the count afresh (2.5)", async () => {
      staged({ said: "All well." });
      const fail = async () => {
        throw new Error("The records file is damaged.");
      };
      for (let d = 0; d <= 6; d++) {
        await expect(copyRecordsOrSay(install(), fail, NOW + d * day)).rejects.toThrow("damaged");
        expect(readState(install()).recordsFailingSince).toBe(NOW);
      }
      await copyRecordsOrSay(install(), fail, NOW + 7 * day);
      await copyRecordsOrSay(install(), async () => "copied", NOW + 8 * day);
      expect(readState(install()).recordsFailingSince).toBeUndefined();
      await expect(copyRecordsOrSay(install(), fail, NOW + 9 * day)).rejects.toThrow("damaged");
    });

    it("one old failure, then a long gap: the next failure starts the seven days afresh (ultrareview)", async () => {
      staged({ said: "All well." });
      const fail = async () => {
        throw new Error("The records file is damaged.");
      };
      await expect(copyRecordsOrSay(install(), fail, NOW)).rejects.toThrow("damaged");
      // Weeks later, with nothing tried between (the staged version went, a clear was refused).
      await expect(copyRecordsOrSay(install(), fail, NOW + 30 * day)).rejects.toThrow("damaged");
      expect(readState(install()).recordsFailingSince).toBe(NOW + 30 * day);
      // A weekend off is still in a row.
      await expect(copyRecordsOrSay(install(), fail, NOW + 33 * day)).rejects.toThrow("damaged");
      expect(readState(install()).recordsFailingSince).toBe(NOW + 30 * day);
    });

    it("a records copy that works says nothing, and no install has nowhere to say it", async () => {
      staged({ said: "All well." });
      await copyRecordsOrSay(install(), async () => "copied");
      expect(readState(install())).toMatchObject({ said: "All well." });
      expect(readState(install()).stuck).toBeUndefined();
      await expect(
        copyRecordsOrSay(undefined, async () => {
          throw new Error("No.");
        }),
      ).rejects.toThrow("No.");
    });

    it("the next check that finishes replaces what was stuck", async () => {
      writeFileSync(stateFile(), JSON.stringify({ said: RECORDS_STUCK, stuck: true }));
      const r = await checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now: NOW,
        system: "darwin-arm64",
        fetch: channel({}).fetch as never,
      });
      expect(readState(install()).said).toContain(r.said);
      expect(readState(install()).stuck).toBeUndefined();
    });

    it("doctor gives the last result and the way back, only while that version is kept", () => {
      const from = "0.1.0-alpha.8";
      writeFileSync(
        stateFile(),
        JSON.stringify({ said: "Up to date.", moved: { from, to: VERSION } }),
      );
      expect(report().said).toBe("Up to date.");
      expect(report().facts.canGoBack).toBe(false);
      const kept = join(data, "versions", from);
      mkdirSync(join(kept, "bin"), { recursive: true });
      // A folder is not a version: with no Node or main code it could not start (Codex).
      expect(report().facts.canGoBack).toBe(false);
      mkdirSync(join(kept, "libexec"));
      mkdirSync(join(kept, "lib"));
      for (const part of ["bin/pompom", "libexec/node", "libexec/node.exe", "lib/main.js"])
        writeFileSync(join(kept, part), "");
      // Only once current leads to the version moved to.
      expect(report().facts.canGoBack).toBe(false);
      rmSync(join(data, "current"));
      symlinkSync(join("versions", VERSION), join(data, "current"));
      expect(report().said).toBe(`Up to date. pompom update --back goes back to ${from}.`);
      expect(report().facts.canGoBack).toBe(true);
    });

    it("offers no way back after a move that failed past its record, and going back refuses (Fable)", async () => {
      // The record says moved, but current still leads to the version running: nothing moved.
      const moved = { from: RUNNING, to: VERSION };
      writeFileSync(stateFile(), JSON.stringify({ said: "Moving failed.", moved }));
      expect(report().facts.canGoBack).toBe(false);
      expect(report().said).not.toContain("--back");
      expect((await goBack(install())).state).toBe("failed");
      expect(readState(install()).rejected).toEqual([]);
      expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
    });

    it("does not go back to a version that could not start, and keeps the record (Codex)", async () => {
      const from = "0.1.0-alpha.8";
      const moved = { from, to: VERSION };
      writeFileSync(stateFile(), JSON.stringify({ moved }));
      mkdirSync(join(data, "versions", from, "bin"), { recursive: true });
      expect((await goBack(install())).state).toBe("failed");
      expect(readState(install()).moved).toEqual(moved);
      expect(readState(install()).rejected).toEqual([]);
    });

    it("doctor says when updates are off or the setting is damaged, whatever was recorded", async () => {
      writeFileSync(stateFile(), JSON.stringify({ said: RECORDS_STUCK, stuck: true }));
      await setUpdates(install(), false);
      expect(report()).toMatchObject({
        state: "ok",
        said: "Updates are switched off on this computer.",
      });
      expect(report().facts.stuck).toBe(false);
      writeFileSync(join(data, "update.json"), "{ not json");
      expect(report()).toMatchObject({ state: "warn", said: SETTING_DAMAGED });
      expect(report().facts.damaged).toBe(true);
    });
  });

  describe("the real check for new updaters (docs/update-resilience-plan.md, 1.3)", () => {
    const entry = (b: Buffer) => ({
      name: "pompom-0.1.0-alpha.11-darwin-arm64.tar.gz",
      size: b.length,
      sha256: sha(b),
    });
    const program = (body: string) =>
      pack("0.1.0-alpha.11", (top) =>
        writeFileSync(join(top, "bin", "pompom"), `#!/bin/sh\n${body}\n`),
      );
    const asks = () => join(dir, "asks");
    const count = () => readFileSync(asks(), "utf8").trim().split("\n").length;

    it("asks for the check, not the bare version an old updater asks", async () => {
      const b = program(`echo "$*" >> '${asks()}'; echo 0.1.0-alpha.11`);
      await stageVersion(install(), "0.1.0-alpha.11", entry(b), b);
      expect(readFileSync(asks(), "utf8")).toBe("version --check\n");
    });

    it("takes the first line, so optional parts named after it do not refuse", async () => {
      const b = program("echo 0.1.0-alpha.11; echo 'Did not load here: canvas'");
      await expect(stageVersion(install(), "0.1.0-alpha.11", entry(b), b)).resolves.toContain(
        "0.1.0-alpha.11",
      );
    });

    it("a time-out keeps the unpacked copy and asks again", async () => {
      const b = program(
        `echo x >> '${asks()}'; [ "$(wc -l < '${asks()}')" -ge 3 ] && { echo 0.1.0-alpha.11; exit 0; }; exec sleep 30`,
      );
      // Three seconds each: the third starts a real shell, which took over one on a busy Mac.
      await stageVersion(install(), "0.1.0-alpha.11", entry(b), b, { answerMs: 3000 });
      expect(count()).toBe(3);
      expect(existsSync(join(data, "versions", "0.1.0-alpha.11", "bin", "pompom"))).toBe(true);
    });

    it("stops asking after three time-outs, and says it was too slow", async () => {
      const b = program(`echo x >> '${asks()}'; exec sleep 30`);
      await expect(
        stageVersion(install(), "0.1.0-alpha.11", entry(b), b, { answerMs: 1000 }),
      ).rejects.toThrow("took too long");
      expect(count()).toBe(3);
    });

    it("a refusal is not asked again, and is told apart from a time-out", async () => {
      const b = program(`echo x >> '${asks()}'; exit 3`);
      await expect(stageVersion(install(), "0.1.0-alpha.11", entry(b), b)).rejects.toThrow(
        "did not start",
      );
      expect(count()).toBe(1);
    });
  });

  it("crosses from the friends' channel to the public one once the version its last file names runs, then follows the public releases (docs/auto-update-plan.md, section 5)", async () => {
    const config = () => JSON.parse(readFileSync(join(data, "update.json"), "utf8"));
    const archive = pack("0.1.0");
    const last = release(
      { version: "0.1.0", next: "public", serial: 7 },
      { size: archive.length, sha256: sha(archive) },
    );
    last.packages["darwin-arm64"].name = "pompom-0.1.0-darwin-arm64.tar.gz";
    const [lb, ls] = signed(last);
    const friends = channel({
      "release.json": lb,
      "release.json.sig": ls,
      "pompom-0.1.0-darwin-arm64.tar.gz": archive,
    });
    const o = {
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      runningVersion: RUNNING,
    };
    // The version it names is fetched from the friends' link as any update is, and not crossed yet.
    expect(
      (
        await checkForUpdate({
          random: noSpread,
          ...o,
          fetch: friends.fetch,
        })
      ).state,
    ).toBe("staged");
    expect(config().channel).toBe("friends");
    expect((await activateStaged(install())).state).toBe("moved");
    expect(config().channel).toBe("friends");
    // `current` leads to it, but this process still runs the old version: not crossed yet (Codex).
    expect(
      (
        await checkForUpdate({
          random: noSpread,
          ...o,
          fetch: friends.fetch,
        })
      ).said,
    ).not.toMatch(/public/);
    expect(config().channel).toBe("friends");
    // Running it (the server started again as it), the same file moves the computer to the public channel.
    const crossed = await checkForUpdate({
      random: noSpread,
      ...o,
      runningVersion: "0.1.0",
      fetch: friends.fetch,
    });
    expect(crossed.said).toMatch(/follows its public releases/);
    expect(config()).toMatchObject({ enabled: true, channel: "public", base: PUBLIC_BASE });
    // Switched off in Settings while the request is out: the crossing keeps it off.
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({
        enabled: true,
        channel: "friends",
        base: "https://withpompom.com/preview/x",
      }),
    );
    await checkForUpdate({
      random: noSpread,
      ...o,
      runningVersion: "0.1.0",
      fetch: async (url, max, c) => {
        writeFileSync(
          join(data, "update.json"),
          JSON.stringify({
            enabled: false,
            channel: "friends",
            base: "https://withpompom.com/preview/x",
          }),
        );
        return friends.fetch(url, max, c);
      },
    });
    expect(config()).toMatchObject({ enabled: false, channel: "public" });
    writeFileSync(join(data, "update.json"), JSON.stringify({ ...config(), enabled: true }));
    // From then on only the public releases are asked, under their own serial count.
    const next = pack("0.1.1");
    const pub = release(
      { channel: "public", version: "0.1.1", serial: 1 },
      { size: next.length, sha256: sha(next) },
    );
    pub.packages["darwin-arm64"].name = "pompom-0.1.1-darwin-arm64.tar.gz";
    const [pb, ps] = signed(pub);
    const github = channel({
      "release.json": pb,
      "release.json.sig": ps,
      "pompom-0.1.1-darwin-arm64.tar.gz": next,
    });
    expect(
      (
        await checkForUpdate({
          random: noSpread,
          ...o,
          fetch: github.fetch,
        })
      ).state,
    ).toBe("staged");
    expect(github.asked.every((u) => u.startsWith(`${PUBLIC_BASE}/`))).toBe(true);
    // The friends' link is no longer asked, and a friends' file is refused on the public channel.
    const [fb, fs] = signed(release({ version: "0.1.2", serial: 9 }));
    await expect(
      checkForUpdate({
        random: noSpread,
        ...o,
        fetch: channel({ "release.json": fb, "release.json.sig": fs }).fetch,
      }),
    ).resolves.toMatchObject({ state: "failed" });
  });

  it("asks nothing when switched off, and says when it is up to date", async () => {
    const c = channel({});
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({
        enabled: false,
        channel: "friends",
        base: "https://withpompom.com/preview/x",
      }),
    );
    expect(
      (
        await checkForUpdate({
          random: noSpread,
          install: install(),
          trust,
          now: NOW,
          fetch: c.fetch,
        })
      ).state,
    ).toBe("off");
    expect(c.asked).toEqual([]);
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({
        enabled: true,
        channel: "friends",
        base: "https://withpompom.com/preview/x",
      }),
    );
    const [rb, rs] = signed(release({ version: RUNNING, packages: {} }));
    const up = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      fetch: channel({ "release.json": rb, "release.json.sig": rs }).fetch,
    });
    expect(up.said).toMatch(/Up to date/);
  });

  it("goes back to the version before and never installs the one gone back from again", async () => {
    const archive = pack("0.1.0-alpha.9");
    const [rb, rs] = signed(release({}, { size: archive.length, sha256: sha(archive) }));
    const c = channel({
      "release.json": rb,
      "release.json.sig": rs,
      "pompom-0.1.0-alpha.9-darwin-arm64.tar.gz": archive,
    });
    await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: c.fetch,
    });
    await activateStaged(install());
    // Run from the version before, as when the new one will not start: the record decides.
    expect((await goBack(install())).state).toBe("moved");
    const now = install();
    expect(readlinkSync(join(data, "current"))).toBe(join("versions", RUNNING));
    expect(readState(now).rejected).toContain("0.1.0-alpha.9");
  });

  it("a public install asks the second address once GitHub has failed for seven days in a row, never records it, and stops when GitHub answers (2.6)", async () => {
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({ enabled: true, channel: "public", base: PUBLIC_BASE }),
    );
    const next = pack("0.1.1");
    const pub = release(
      { channel: "public", version: "0.1.1", serial: 1 },
      { size: next.length, sha256: sha(next) },
    );
    pub.packages["darwin-arm64"].name = "pompom-0.1.1-darwin-arm64.tar.gz";
    const [pb, ps] = signed(pub);
    const files = {
      "release.json": pb,
      "release.json.sig": ps,
      "pompom-0.1.1-darwin-arm64.tar.gz": next,
    };
    const served = channel(files);
    const asked: string[] = [];
    let githubUp = false;
    const { FetchFailed } = await import("./stage.ts");
    const fetch = async (url: string, max?: number, c?: unknown, kind?: string) => {
      asked.push(url);
      if (url.startsWith(`${PUBLIC_BASE}/`) && !githubUp)
        throw new FetchFailed("github.com answered 503.");
      return served.fetch(url, max, c, kind);
    };
    const at = (now: number) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now,
        system: "darwin-arm64",
        fetch,
      });
    const second = () => asked.filter((u) => u.startsWith(`${SECOND_PUBLIC_BASE}/`));
    // Six days of failures: only GitHub is asked, and the first failure is when the count began.
    for (let d = 0; d <= 6; d++) {
      expect((await at(NOW + d * day)).state).toBe("failed");
      expect(readState(install()).publicFailingSince).toBe(NOW);
    }
    expect(second()).toEqual([]);
    // The seventh day: the same signed files come from the second address, and the check says so.
    const r = await at(NOW + 7 * day);
    expect(r.state).toBe("staged");
    expect(r.said).toMatch(/withpompom\.com/);
    expect(second().map((u) => u.slice(SECOND_PUBLIC_BASE.length + 1))).toEqual(
      expect.arrayContaining(Object.keys(files)),
    );
    // It is never recorded as this computer's address, and the count goes on.
    expect(readState(install()).address).toEqual({ channel: "public", base: PUBLIC_BASE });
    expect(JSON.parse(readFileSync(join(data, "update.json"), "utf8")).base).toBe(PUBLIC_BASE);
    expect(readState(install()).publicFailingSince).toBe(NOW);
    // GitHub answers: the count ends, and the second address is not asked.
    githubUp = true;
    asked.length = 0;
    const back = await at(NOW + 8 * day);
    expect(back.said).not.toMatch(/withpompom/);
    expect(second()).toEqual([]);
    expect(readState(install()).publicFailingSince).toBeUndefined();
  });

  it("a package GitHub serves wrong counts towards the second address, which then serves it whole (2.6; Codex)", async () => {
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({ enabled: true, channel: "public", base: PUBLIC_BASE }),
    );
    const next = pack("0.1.1");
    const pub = release(
      { channel: "public", version: "0.1.1", serial: 1 },
      { size: next.length, sha256: sha(next) },
    );
    pub.packages["darwin-arm64"].name = "pompom-0.1.1-darwin-arm64.tar.gz";
    const [pb, ps] = signed(pub);
    const name = "pompom-0.1.1-darwin-arm64.tar.gz";
    const served = channel({ "release.json": pb, "release.json.sig": ps, [name]: next });
    const asked: string[] = [];
    const fetch = async (url: string, max?: number, c?: unknown, kind?: string) => {
      asked.push(url);
      const got = await served.fetch(url, max, c, kind);
      // GitHub sends the package's size, but not its bytes.
      return url === `${PUBLIC_BASE}/${name}` ? Buffer.alloc(got.length, 7) : got;
    };
    const at = (now: number) =>
      checkForUpdate({
        random: noSpread,
        install: install(),
        trust,
        now,
        system: "darwin-arm64",
        fetch,
      });
    expect((await at(NOW)).said).toMatch(/not the one the release file names/);
    expect(readState(install())).toMatchObject({
      publicFailingSince: NOW,
      stageFailed: undefined,
    });
    // Not put off a week as a failure of this computer: asked again the next day.
    asked.length = 0;
    await at(NOW + day);
    expect(asked).toContain(`${PUBLIC_BASE}/${name}`);
    for (let d = 2; d <= 6; d++) await at(NOW + d * day);
    const r = await at(NOW + 7 * day);
    expect(r.state).toBe("staged");
    expect(asked).toContain(`${SECOND_PUBLIC_BASE}/${name}`);
  });

  it("GitHub answers, and what fails after is this computer's own: GitHub's run of failures ends (ultrareview)", async () => {
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({ enabled: true, channel: "public", base: PUBLIC_BASE }),
    );
    const next = pack("0.1.1");
    const pub = release(
      { channel: "public", version: "0.1.1", serial: 1 },
      { size: next.length, sha256: sha(next) },
    );
    pub.packages["darwin-arm64"].name = "pompom-0.1.1-darwin-arm64.tar.gz";
    const [pb, ps] = signed(pub);
    const served = channel({ "release.json": pb, "release.json.sig": ps });
    writeFileSync(
      join(data, "update-state.json"),
      JSON.stringify({
        serials: {},
        accepted: {},
        rejected: [],
        publicFailingSince: NOW - 3 * day,
        publicFailingLast: NOW - day,
        // Staging 0.1.1 failed two days ago: tried again only a week after.
        stageFailed: { version: "0.1.1", at: NOW - 2 * day },
      }),
    );
    const r = await checkForUpdate({
      random: noSpread,
      install: install(),
      trust,
      now: NOW,
      system: "darwin-arm64",
      fetch: served.fetch,
    });
    expect(r.state).toBe("failed");
    expect(r.said).toMatch(/could not be made ready on this computer/);
    expect(readState(install()).publicFailingSince).toBeUndefined();
    expect(readState(install()).publicFailingLast).toBeUndefined();
  });

  it("times kept while the clock was a year ahead are brought back once it is put right (Codex)", async () => {
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({ enabled: true, channel: "public", base: PUBLIC_BASE }),
    );
    const year = 365 * day;
    writeFileSync(
      join(data, "update-state.json"),
      JSON.stringify({
        serials: {},
        accepted: {},
        rejected: [],
        publicFailingSince: NOW + year,
        stageFailed: { version: "0.1.1", at: NOW + year },
        spread: { version: "0.1.1", at: NOW + year },
      }),
    );
    const { FetchFailed } = await import("./stage.ts");
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      throw new FetchFailed("github.com answered 503.");
    };
    const o = { random: noSpread, install: install(), trust, system: "darwin-arm64", fetch };
    await checkForUpdate({ ...o, now: NOW });
    const s = readState(install());
    expect(s.publicFailingSince).toBe(NOW);
    expect(s.stageFailed?.at).toBe(NOW);
    expect(s.spread).toBeUndefined();
    // Seven days of failures on, not a year: the second address is asked.
    for (let d = 1; d <= 7; d++) await checkForUpdate({ ...o, now: NOW + d * day });
    expect(asked.some((u) => u.startsWith(`${SECOND_PUBLIC_BASE}/`))).toBe(true);
    // The records' copy counts its seven days from now too.
    writeFileSync(
      join(data, "update-state.json"),
      JSON.stringify({ serials: {}, accepted: {}, rejected: [], recordsFailingSince: NOW + year }),
    );
    const failing = async () => {
      throw new Error("copy failed");
    };
    await expect(copyRecordsOrSay(install(), failing, NOW)).rejects.toThrow();
    expect(readState(install()).recordsFailingSince).toBe(NOW);
    for (let d = 1; d <= 6; d++)
      await expect(copyRecordsOrSay(install(), failing, NOW + d * day)).rejects.toThrow();
    await expect(copyRecordsOrSay(install(), failing, NOW + 7 * day)).resolves.toBeUndefined();
  });

  it("the second address is not asked for a computer's own clock, nor by the friends' channel (2.6)", async () => {
    const [fb, fs] = signed(release({ issued: new Date(NOW + 2 * day).toISOString() }));
    const { FetchFailed } = await import("./stage.ts");
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      if (url.includes("/keys.json")) throw new FetchFailed("withpompom.com answered 404.");
      return url.endsWith(".sig") ? fs : fb;
    };
    const o = { random: noSpread, install: install(), trust, system: "darwin-arm64", fetch };
    // A friends' install whose release file reads as from the future: refused, never counted.
    for (const n of [0, 8]) await checkForUpdate({ ...o, now: NOW + n * day });
    expect(readState(install()).publicFailingSince).toBeUndefined();
    // The same on the public channel: the clock is this computer's, not GitHub's failure.
    writeFileSync(
      join(data, "update.json"),
      JSON.stringify({ enabled: true, channel: "public", base: PUBLIC_BASE }),
    );
    const [pb, ps] = signed(
      release({ channel: "public", serial: 1, issued: new Date(NOW + 20 * day).toISOString() }),
    );
    const pubFetch = async (url: string) => {
      asked.push(url);
      if (url.includes("/keys.json")) throw new FetchFailed("github.com answered 404.");
      return url.endsWith(".sig") ? ps : pb;
    };
    for (const n of [0, 8]) {
      const r = await checkForUpdate({ ...o, fetch: pubFetch, now: NOW + n * day });
      expect(r.said).toMatch(/clock/);
    }
    expect(readState(install()).publicFailingSince).toBeUndefined();
    expect(asked.some((u) => u.startsWith(`${SECOND_PUBLIC_BASE}/`))).toBe(false);
  });
});

describe("the commands", () => {
  it("run without a vault: version, and the status of updates", async () => {
    const { updateStatus, versionCommand } = await import("../commands/update-commands.ts");
    expect(versionCommand.needsVault).toBe(false);
    expect(updateStatus.needsVault).toBe(false);
    expect(updateStatus.localWhen?.({})).toBe(true);
  });

  it("update status shows this account's update checks and downloads, never a model's (outbound log)", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { recordOutbound } = await import("../outbound/log.ts");
    const { updateStatus } = await import("../commands/update-commands.ts");
    const home = mkdtempSync(join(tmpdir(), "pompom-status-home-"));
    const was = process.env.POMPOM_HOME;
    process.env.POMPOM_HOME = home;
    try {
      // An hour ago, so the reading (two months back from now) always holds them, and none is in
      // the future: 00:01 UTC today was, in the first minutes of a UTC day (the API sweep, d-test-dates).
      const t = Date.now() - 3_600_000;
      recordOutbound(home, { kind: "update-check", site: "withpompom.com" }, t);
      recordOutbound(home, { kind: "update-check", site: "withpompom.com" }, t + 60_000);
      recordOutbound(home, { kind: "update-download", site: "withpompom.com" }, t + 120_000);
      recordOutbound(home, { kind: "model-download", site: "withpompom.com" }, t + 180_000);
      const out = (await updateStatus.run({} as never, {})) as {
        calls?: { what: string; requests: number }[];
      };
      expect(out.calls?.map((c) => [c.what, c.requests])).toEqual([
        ["update-download", 1],
        ["update-check", 2],
      ]);
      const said = updateStatus.format?.({
        ...out,
        own: true,
        updates: true,
        host: "withpompom.com",
      } as never);
      expect(said).toMatch(/UTC {2}Update download {2}withpompom\.com {2}1 request\n/);
      expect(said).toMatch(/Update check {2}withpompom\.com {2}2 requests/);
      expect(said).not.toMatch(/Model download/);
    } finally {
      if (was === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = was;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the update commands' routes", () => {
  it("are answered by the server for Settings, and run in the terminal's own process", () => {
    // Settings showed nothing when they were local: the server had no route for them (22 October).
    for (const c of [updateStatus, updateSet]) {
      expect(allows(c, "browser")).toBe(true);
      expect(c.localWhen?.({})).toBe(true);
    }
  });

  it("let only the person at this computer change the setting: never an agent's client", () => {
    expect(updateSet.clients).toEqual(["cli", "browser"]);
    expect(updateSet.guest).toBeUndefined();
    for (const client of ["guest", "control"] as const)
      expect(allows(updateSet, client)).toBe(false);
  });
});
