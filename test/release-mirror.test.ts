import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mirrorFiles, runMirror, uploadCommand } from "../scripts/release/mirror-public.ts";
import { releaseFile } from "../scripts/release/sign-release.ts";

// `pnpm release:mirror` (docs/update-resilience-plan.md, Part 3): what it copies to
// withpompom.com/public/, checked as Pompom's updater checks it. Generated keys, no network.
const raw = (k: KeyObject) =>
  Buffer.from(k.export({ format: "jwk" }).x as string, "base64url").toString("base64");
const recovery = generateKeyPairSync("ed25519");
const k1 = generateKeyPairSync("ed25519");
const k2 = generateKeyPairSync("ed25519");
const trust = {
  recovery: raw(recovery.publicKey),
  generation: 1,
  signing: { k1: raw(k1.publicKey) },
};
const now = Date.parse("2027-02-15T12:00:00Z");
const archive = Buffer.from("a public package");
const mac = "pompom-0.1.0-darwin-arm64.tar.gz";
const win = "pompom-0.1.0-win32-x64.zip";
const entry = (name: string, bytes = archive) => ({
  name,
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

function release(
  o: { channel?: "public" | "friends"; key?: string; by?: KeyObject; at?: number } = {},
) {
  const bytes = Buffer.from(
    JSON.stringify(
      releaseFile({
        version: "0.1.0",
        channel: o.channel ?? "public",
        packages: { "darwin-arm64": entry(mac), "win32-x64": entry(win) },
        now: new Date(o.at ?? now - 60_000),
        key: o.key ?? "k1",
      }),
    ),
  );
  return { bytes, sig: sign(null, bytes, o.by ?? k1.privateKey) };
}

function keyFile(by = recovery.privateKey, dates: { issued?: string; expires?: string } = {}) {
  const bytes = Buffer.from(
    JSON.stringify({
      schema: 1,
      product: "pompom",
      generation: 2,
      signing: { k2: raw(k2.publicKey) },
      revoked: ["k1"],
      ...dates,
    }),
  );
  return { bytes, sig: sign(null, bytes, by) };
}

const github = (files: Record<string, Buffer>) => {
  const asked: string[] = [];
  const get = async (name: string) => {
    asked.push(name);
    return files[name] ?? null;
  };
  return { get, asked };
};

const releaseFiles = (r = release()) => ({
  "release.json": r.bytes,
  "release.json.sig": r.sig,
  [mac]: archive,
  [win]: archive,
});

describe("release:mirror", () => {
  it("copies the packages first, then the signatures, then the files they sign, byte for byte", async () => {
    const r = release();
    const k = keyFile();
    const r2 = release({ key: "k2", by: k2.privateKey });
    const files = { ...releaseFiles(r2), "keys.json": k.bytes, "keys.json.sig": k.sig };
    const uploads = await mirrorFiles(github(files).get, trust, now);
    expect(uploads.map((u) => u.name)).toEqual([
      mac,
      win,
      "keys.json.sig",
      "release.json.sig",
      "keys.json",
      "release.json",
    ]);
    for (const u of uploads) expect(u.bytes.equals(files[u.name])).toBe(true);
    expect(r.bytes.equals(r2.bytes)).toBe(false);
  });

  it("copies a release with no key file", async () => {
    const uploads = await mirrorFiles(github(releaseFiles()).get, trust, now);
    expect(uploads.map((u) => u.name)).toEqual([mac, win, "release.json.sig", "release.json"]);
  });

  it.each([
    [
      "no release file",
      (f: Record<string, Buffer>) => delete f["release.json"],
      /no release\.json/,
    ],
    [
      "no signature",
      (f: Record<string, Buffer>) => delete f["release.json.sig"],
      /no release\.json\.sig/,
    ],
    [
      "a stranger's signature",
      (f: Record<string, Buffer>) => {
        f["release.json.sig"] = release({ by: k2.privateKey }).sig;
      },
      /not signed by a key Pompom trusts/,
    ],
    [
      "the friends' channel",
      (f: Record<string, Buffer>) => {
        const r = release({ channel: "friends" });
        f["release.json"] = r.bytes;
        f["release.json.sig"] = r.sig;
      },
      /another channel/,
    ],
    [
      "an expired release file",
      (f: Record<string, Buffer>) => {
        const r = release({ at: now - 46 * 24 * 3600_000 });
        f["release.json"] = r.bytes;
        f["release.json.sig"] = r.sig;
      },
      /No new word/,
    ],
    ["a missing package", (f: Record<string, Buffer>) => delete f[win], /no pompom-0\.1\.0-win32/],
    [
      "a package of another size",
      (f: Record<string, Buffer>) => {
        f[mac] = Buffer.from("a public package!");
      },
      /bytes; release\.json says/,
    ],
    [
      "a package with other bytes",
      (f: Record<string, Buffer>) => {
        f[mac] = Buffer.from("a public packagf");
      },
      /SHA-256 differs/,
    ],
    [
      "a key file not signed by the recovery key",
      (f: Record<string, Buffer>) => {
        const k = keyFile(k1.privateKey);
        f["keys.json"] = k.bytes;
        f["keys.json.sig"] = k.sig;
      },
      /recovery key/,
    ],
    [
      "a key file without its signature",
      (f: Record<string, Buffer>) => {
        f["keys.json"] = keyFile().bytes;
      },
      /no keys\.json\.sig/,
    ],
  ])("refuses, copying nothing, on %s", async (_, change, message) => {
    const files: Record<string, Buffer> = releaseFiles();
    change(files);
    await expect(mirrorFiles(github(files).get, trust, now)).rejects.toThrow(message);
  });

  it("asks GitHub only for the release's own names", async () => {
    const g = github(releaseFiles());
    await mirrorFiles(g.get, trust, now);
    expect(g.asked.sort()).toEqual(
      ["keys.json", mac, "release.json", "release.json.sig", win].sort(),
    );
  });

  // A key file revoking the key the current release was signed with (Codex, 15 November 2026).
  it("copies a revoking key file alone with keysOnly, though the release no longer checks", async () => {
    const k = keyFile();
    const files = { ...releaseFiles(), "keys.json": k.bytes, "keys.json.sig": k.sig };
    await expect(mirrorFiles(github(files).get, trust, now)).rejects.toThrow(
      /not signed by a key Pompom trusts.*--keys-only/,
    );
    const uploads = await mirrorFiles(github(files).get, trust, now, { keysOnly: true });
    expect(uploads.map((u) => u.name)).toEqual(["keys.json.sig", "keys.json"]);
    expect(uploads[1].bytes.equals(k.bytes)).toBe(true);
  });

  // Codex, 1 December 2026: the mirror reads a key file's dates against the time given, as the
  // updater does, so an expired or future key file is never copied.
  it("refuses to copy a key file whose dates the updater would refuse, keys-only too", async () => {
    const day = 24 * 3600_000;
    const iso = (t: number) => new Date(t).toISOString();
    for (const [dates, message] of [
      [{ issued: iso(now - 100 * day), expires: iso(now - day) }, /No new word/],
      [{ issued: iso(now + 3 * day), expires: iso(now + 30 * day) }, /future/],
    ] as const) {
      const k = keyFile(recovery.privateKey, dates);
      const files = { ...releaseFiles(), "keys.json": k.bytes, "keys.json.sig": k.sig };
      await expect(mirrorFiles(github(files).get, trust, now, { keysOnly: true })).rejects.toThrow(
        message,
      );
    }
    const k = keyFile(recovery.privateKey, {
      issued: iso(now - day),
      expires: iso(now + 90 * day),
    });
    const files = { ...releaseFiles(), "keys.json": k.bytes, "keys.json.sig": k.sig };
    const uploads = await mirrorFiles(github(files).get, trust, now, { keysOnly: true });
    expect(uploads.map((u) => u.name)).toEqual(["keys.json.sig", "keys.json"]);
  });

  it("a keys-only dry run says how to upload the key file alone", async () => {
    const k = keyFile();
    const lines: string[] = [];
    await runMirror({
      upload: false,
      keysOnly: true,
      get: github({ "keys.json": k.bytes, "keys.json.sig": k.sig }).get,
      put: () => {
        throw new Error("no upload");
      },
      trust,
      now,
      log: (l) => lines.push(l),
    });
    expect(lines.at(-1)).toMatch(/release:mirror --keys-only --upload/);
  });

  it("keysOnly still checks the key file against the recovery key", async () => {
    const k = keyFile(k1.privateKey);
    const files = { "keys.json": k.bytes, "keys.json.sig": k.sig };
    await expect(mirrorFiles(github(files).get, trust, now, { keysOnly: true })).rejects.toThrow(
      /recovery key/,
    );
    await expect(mirrorFiles(github({}).get, trust, now, { keysOnly: true })).rejects.toThrow(
      /no keys\.json/,
    );
  });

  describe("runMirror", () => {
    const run = (upload: boolean, files: Record<string, Buffer>) => {
      const put: string[] = [];
      const lines: string[] = [];
      const done = runMirror({
        upload,
        keysOnly: false,
        get: github(files).get,
        put: (name, file) => {
          put.push(name);
          expect(file.endsWith(name)).toBe(true);
        },
        trust,
        now,
        log: (l) => lines.push(l),
      });
      return { done, put, lines };
    };

    it("uploads nothing without upload, and says so", async () => {
      const r = run(false, releaseFiles());
      expect(await r.done).toEqual([]);
      expect(r.put).toEqual([]);
      expect(r.lines.at(-1)).toMatch(/Nothing was uploaded/);
    });

    it("uploads nothing when a check fails, even with upload", async () => {
      const files: Record<string, Buffer> = releaseFiles();
      delete files[win];
      const r = run(true, files);
      await expect(r.done).rejects.toThrow(/no pompom-0\.1\.0-win32/);
      expect(r.put).toEqual([]);
    });

    it("uploads in order with upload", async () => {
      const r = run(true, releaseFiles());
      expect(await r.done).toEqual([mac, win, "release.json.sig", "release.json"]);
      expect(r.put).toEqual([mac, win, "release.json.sig", "release.json"]);
    });
  });

  it("uploads only into the bucket's public/ folder, to R2 itself", () => {
    expect(uploadCommand("release.json", "/x/release.json")).toEqual([
      "--yes",
      "wrangler@4.147.0",
      "r2",
      "object",
      "put",
      "withpompom-packages/public/release.json",
      "--file",
      "/x/release.json",
      "--remote",
    ]);
  });
});
