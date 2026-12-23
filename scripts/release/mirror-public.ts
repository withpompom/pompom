// Copy the public channel's signed files from GitHub to its second address, withpompom.com/public/
// (docs/update-resilience-plan.md, 2.6 and Part 3), byte for byte, so a Pompom that has not reached
// GitHub for seven days finds the same release there, with the same serial and expiry.
//
//   pnpm release:mirror            fetch and check, then list the uploads (nothing goes up)
//   pnpm release:mirror --upload   the same, then upload them (by hand only: it publishes)
//   pnpm release:mirror --keys-only [--upload]   the key file alone, as after revoking a key
//
// Run after each public release, after every monthly renewal of its release.json, and after a new
// key file (docs/release-workflow.md). It fetches the latest public release's release.json and its
// signature, keys.json and its signature where the release has them, and every package
// release.json names; checks the key file against Pompom's recovery key, the release file as
// Pompom's updater reads it (the public channel, signed by a key Pompom trusts, not expired), and
// each package's size and SHA-256; and refuses to copy anything if one check fails.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BUILT_IN_TRUST } from "../../packages/core/src/update/keys.ts";
import {
  FILE_LIMIT,
  PACKAGE_LIMIT,
  readKeyFile,
  readRelease,
  type Trust,
  trustAfter,
} from "../../packages/core/src/update/release.ts";
import { PUBLIC_BASE } from "../../packages/core/src/update/updater.ts";

export const BUCKET = "withpompom-packages";
export const FOLDER = "public/";

export interface Upload {
  name: string;
  bytes: Buffer;
}

/** Fetches one file of the release by name, or null when the release has no such file. */
export type Fetch = (name: string, limit: number) => Promise<Buffer | null>;

/** The key file and its signature, checked against Pompom's recovery key, or null when there is none. */
async function keyFile(get: Fetch, trust: Trust, now: number) {
  const keys = await get("keys.json", FILE_LIMIT);
  if (!keys) return null;
  const sig = await get("keys.json.sig", FILE_LIMIT);
  if (!sig) throw new Error("The public release has no keys.json.sig.");
  return { keys, sig, trust: trustAfter(trust, readKeyFile(keys, sig, trust, now)) };
}

/**
 * The files to copy, checked as Pompom's updater checks them, in upload order: the packages first,
 * then the signatures, then the files they sign, so a reader never finds a release file that names
 * a package not yet there. Throws, copying nothing, if any check fails. With `keysOnly`, just the
 * key file and its signature: a key file that revokes the key the current release was signed with
 * must still reach this address (Codex, 15 November 2026), as the updater takes a key file before
 * it reads the release.
 */
export async function mirrorFiles(
  get: Fetch,
  trust: Trust,
  now: number,
  o: { keysOnly?: boolean } = {},
): Promise<Upload[]> {
  const must = async (name: string, limit: number) => {
    const bytes = await get(name, limit);
    if (!bytes) throw new Error(`The public release has no ${name}.`);
    return bytes;
  };
  const k = await keyFile(get, trust, now);
  const keyUploads = k
    ? { sig: { name: "keys.json.sig", bytes: k.sig }, file: { name: "keys.json", bytes: k.keys } }
    : null;
  if (o.keysOnly) {
    if (!keyUploads) throw new Error("The public release has no keys.json.");
    return [keyUploads.sig, keyUploads.file];
  }
  const packages: Upload[] = [];
  let release: Buffer;
  let releaseSig: Buffer;
  try {
    release = await must("release.json", FILE_LIMIT);
    releaseSig = await must("release.json.sig", FILE_LIMIT);
    const r = readRelease(release, releaseSig, {
      trust: k?.trust ?? trust,
      channel: "public",
      acceptedSerial: 0,
      now,
    });
    for (const p of Object.values(r.packages)) {
      const bytes = await must(p.name, PACKAGE_LIMIT);
      if (bytes.length !== p.size)
        throw new Error(`${p.name} is ${bytes.length} bytes; release.json says ${p.size}.`);
      if (createHash("sha256").update(bytes).digest("hex") !== p.sha256)
        throw new Error(`${p.name} is not the bytes release.json names (SHA-256 differs).`);
      packages.push({ name: p.name, bytes });
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(
      keyUploads ? `${why} The key file checks: copy it alone with --keys-only.` : why,
    );
  }
  return [
    ...packages,
    ...(keyUploads ? [keyUploads.sig] : []),
    { name: "release.json.sig", bytes: releaseSig },
    ...(keyUploads ? [keyUploads.file] : []),
    { name: "release.json", bytes: release },
  ];
}

/** The wrangler command that uploads one file, as docs/site-notes.md gives it. */
export const uploadCommand = (name: string, file: string) => [
  "--yes",
  "wrangler@4.147.0",
  "r2",
  "object",
  "put",
  `${BUCKET}/${FOLDER}${name}`,
  "--file",
  file,
  "--remote",
];

/** Fetches from GitHub's latest public release, following GitHub's own redirect to its file host. */
const fromGitHub: Fetch = async (name, limit) => {
  const response = await fetch(`${PUBLIC_BASE}/${name}`, { redirect: "follow" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${name}.`);
  if (Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel();
    throw new Error(`${name} is larger than Pompom accepts.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error(`${name} is larger than Pompom accepts.`);
  return bytes;
};

export interface RunOptions {
  upload: boolean;
  keysOnly: boolean;
  get: Fetch;
  /** Uploads one file already written to `file`. */
  put: (name: string, file: string, dir: string) => void;
  trust: Trust;
  now: number;
  log: (line: string) => void;
}

/** Checks, lists and (only with `upload`) uploads; returns the names uploaded. */
export async function runMirror(o: RunOptions): Promise<string[]> {
  const uploads = await mirrorFiles(o.get, o.trust, o.now, { keysOnly: o.keysOnly });
  // Outside the repository: npx refuses inside it (devEngines), as for site:deploy.
  const dir = mkdtempSync(join(tmpdir(), "pompom-mirror-"));
  try {
    for (const u of uploads) writeFileSync(join(dir, u.name), u.bytes);
    o.log(
      `Checked ${uploads.length} files of the latest public release; to ${BUCKET}/${FOLDER}, in order:`,
    );
    for (const u of uploads) o.log(`  ${u.name} (${u.bytes.length} bytes)`);
    if (!o.upload) {
      const flags = o.keysOnly ? "--keys-only --upload" : "--upload";
      o.log(
        `Nothing was uploaded. Upload by hand with: pnpm release:mirror ${flags} (it publishes).`,
      );
      return [];
    }
    for (const u of uploads) o.put(u.name, join(dir, u.name), dir);
    const check = o.keysOnly ? "keys.json" : "release.json";
    o.log(
      `Uploaded. Check: curl -s https://withpompom.com/public/${check} equals GitHub's, with no redirect.`,
    );
    return uploads.map((u) => u.name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Cloudflare's account, from the environment or this Mac's own file, never written here. */
function accountId(): { CLOUDFLARE_ACCOUNT_ID?: string } {
  const file = join(homedir(), ".config/pompom/cloudflare-account-id");
  const id =
    process.env.CLOUDFLARE_ACCOUNT_ID ??
    (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  return id ? { CLOUDFLARE_ACCOUNT_ID: id } : {};
}

const wrangler = (name: string, file: string, dir: string) =>
  execFileSync("npx", uploadCommand(name, file), {
    cwd: dir,
    stdio: "inherit",
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k !== "CLOUDFLARE_API_TOKEN"),
      ),
      WRANGLER_SEND_METRICS: "false",
      ...accountId(),
    },
  });

async function main() {
  const { values } = parseArgs({
    options: {
      upload: { type: "boolean", default: false },
      "keys-only": { type: "boolean", default: false },
    },
  });
  if (!BUILT_IN_TRUST) throw new Error("This build has no built-in trust to check against.");
  await runMirror({
    upload: values.upload === true,
    keysOnly: values["keys-only"] === true,
    get: fromGitHub,
    put: wrangler,
    trust: BUILT_IN_TRUST,
    now: Date.now(),
    log: (line) => console.log(line),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`release:mirror: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
