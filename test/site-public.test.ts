import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_TRUST } from "../packages/core/src/update/keys.js";
import {
  createPublicHandler,
  onRequestGet,
  onRequestHead,
} from "../site/functions/public/[[path]].js";
import { SIGNING_KEYS } from "../site/lib/signed-files.js";

// The public channel's second address, withpompom.com/public/<file> (docs/update-resilience-plan.md,
// Part 3): a plain module and an in-memory R2 stand-in, no Cloudflare, bucket or real signing key.
const trusted = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const rawKey = trusted.publicKey.export({ format: "jwk" }).x as string;
const serve = createPublicHandler([Buffer.from(rawKey, "base64url").toString("base64")]);
const prefix = "public/";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
let objects: Map<string, Buffer>;
// Each read gives a fresh body, as R2 does.
const object = (key: string) => {
  const bytes = objects.get(key);
  if (!bytes) return null;
  const etag = sha(bytes).slice(0, 16);
  return {
    size: bytes.length,
    etag,
    httpEtag: `"${etag}"`,
    version: etag,
    body: new Response(Uint8Array.from(bytes)).body,
    arrayBuffer: async () => Uint8Array.from(bytes).buffer,
  };
};
const PACKAGES = { get: vi.fn(object), head: vi.fn(object) };
function signed(name: string, value: unknown, signingKey = trusted.privateKey) {
  const bytes = Buffer.from(JSON.stringify(value));
  objects.set(prefix + name, bytes);
  objects.set(`${prefix}${name}.sig`, sign(null, bytes, signingKey));
}
const context = (path: string[], method = "GET") => ({
  request: new Request(`https://withpompom.example/public/${path.join("/")}`, { method }),
  params: { path },
  env: { PACKAGES },
});

const archive = Buffer.from("test archive");
const file = "pompom-macos-arm64.tar.gz";
const named = { name: file, size: archive.length, sha256: sha(archive) };

beforeEach(() => {
  objects = new Map();
  vi.clearAllMocks();
  objects.set(prefix + file, archive);
  objects.set(`${prefix}pompom-windows-x64.zip`, archive);
  signed("release.json", {
    packages: { mac: named, win: { ...named, name: "pompom-windows-x64.zip" } },
  });
  signed("keys.json", { generation: 1 });
});

describe("the public channel's second address", () => {
  it.each(["release.json", "release.json.sig", "keys.json", "keys.json.sig"])(
    "serves %s by name, for GET and HEAD",
    async (name) => {
      for (const method of ["GET", "HEAD"]) {
        const response = await serve(context([name], method));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
        expect(response.headers.get("location")).toBeNull();
        const body = Buffer.from(await response.arrayBuffer());
        const want = method === "HEAD" ? Buffer.alloc(0) : objects.get(prefix + name);
        expect(want && body.equals(want)).toBe(true);
      }
    },
  );

  it.each([file, "pompom-windows-x64.zip"])(
    "serves %s only as the signed release.json names it",
    async (name) => {
      for (const method of ["GET", "HEAD"]) {
        const response = await serve(context([name], method));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-length")).toBe(String(archive.length));
        expect(await response.text()).toBe(method === "HEAD" ? "" : "test archive");
      }
    },
  );

  it.each([
    "unsigned release",
    "wrong key",
    "changed release",
    "not named",
    "wrong size",
    "no hash",
  ])("refuses a package when the release has %s", async (fault) => {
    switch (fault) {
      case "unsigned release":
        objects.delete(`${prefix}release.json.sig`);
        break;
      case "wrong key":
        signed("release.json", { packages: { mac: named } }, stranger.privateKey);
        break;
      case "changed release":
        objects.set(
          `${prefix}release.json`,
          Buffer.from(`${objects.get(`${prefix}release.json`)} `),
        );
        break;
      case "not named":
        signed("release.json", { packages: { mac: { ...named, name: "other.tar.gz" } } });
        break;
      case "wrong size":
        signed("release.json", { packages: { mac: { ...named, size: archive.length + 1 } } });
        break;
      case "no hash":
        signed("release.json", { packages: { mac: { name: file, size: archive.length } } });
        break;
    }
    for (const method of ["GET", "HEAD"]) {
      const response = await serve(context([file], method));
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it.each([
    [[]],
    [["index.html"]],
    [["install.sh"]],
    [["install.ps1"]],
    [[`${file}.sha256`]],
    [["files.json"]],
    [["files.json.sig"]],
    [["constructor"]],
    [["toString"]],
    [["__proto__"]],
    [["release.json", "extra"]],
    [["sub", file]],
    [[".release.json"]],
    [["..", "preview", "release.json"]],
    [["%2e%2e"]],
    [["notes.txt"]],
  ])("answers %j with a plain 404, never a redirect", async (path) => {
    // Even if a file of that name sits in the bucket.
    for (const p of path) objects.set(prefix + p, Buffer.from("present"));
    for (const method of ["GET", "HEAD"]) {
      const response = await serve(context(path, method));
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  // Signed and named exactly as the friends' link would serve them: still never served here.
  it.each(["install.sh", "install.ps1", `${file}.sha256`])(
    "refuses %s even when a signed files.json names it",
    async (name) => {
      const bytes = Buffer.from("echo signed");
      objects.set(prefix + name, bytes);
      signed("files.json", { files: { [name]: { size: bytes.length, sha256: sha(bytes) } } });
      for (const method of ["GET", "HEAD"]) {
        const response = await serve(context([name], method));
        expect(response.status).toBe(404);
      }
    },
  );

  it("reads only the bucket's public/ folder", async () => {
    await serve(context([file]));
    await serve(context(["release.json"], "HEAD"));
    const keys = [...PACKAGES.get.mock.calls, ...PACKAGES.head.mock.calls].map(([k]) => k);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(k.startsWith("public/")).toBe(true);
  });

  it("the deployed entry points do not trust the generated test key", async () => {
    expect((await onRequestGet(context([file]))).status).toBe(404);
    expect((await onRequestHead(context([file], "HEAD"))).status).toBe(404);
  });

  it("trusts exactly the signing keys Pompom's updater trusts", () => {
    expect([...SIGNING_KEYS].sort()).toEqual(Object.values(BUILT_IN_TRUST?.signing ?? {}).sort());
  });
});
