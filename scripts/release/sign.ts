// Sign a channel's release file (docs/auto-update-plan.md, section 2), on the development Mac, with the signing
// key from the Keychain (it asks for the password). Only packages that passed the friends' checks
// are named: each archive's SHA-256 must have its record in release/bundle-checks/.
//
//   pnpm release:sign --version 0.1.0-alpha.9 --from build/bundle --install build/install --out <upload folder>
//
// It writes release.json and release.json.sig into the upload folder, beside the archives, naming
// the package of every system found there, and refuses a version that leaves one out. Run it
// for every upload, and at least every 30 days even with no new version (a fresh file proves no
// newer release is being hidden; each lasts 45 days). It also signs files.json, naming the install
// scripts (stamped first), the archives' sums and the friends' page with their sizes and SHA-256:
// the friends' link serves those only as named there, and only while files.json is in force (45
// days, as the release file), so sign again after stamping a script anew. The page is written
// into the upload folder here, from site/preview/index.html with the link the scripts name.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, sign } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  packageProblems,
  releaseFileProblem,
  strayPackages,
  versionProblem,
} from "./package-check.ts";
import {
  fileList,
  installProblem,
  linkIn,
  missingFrom,
  packagesIn,
  releaseFile,
  stampedHashProblems,
  stampPage,
  sumFiles,
} from "./sign-release.ts";

// The public channel (docs/auto-update-plan.md, section 5), signed on the development Mac after the release
// workflow's draft release is downloaded into --from:
//   pnpm release:sign --channel public --version 0.1.0 --from <downloaded release> --out <folder>
// names only archives whose GitHub build attestation checks (`gh attestation verify`, from the release workflow and this version's tag only), and writes
// release.json and release.json.sig to attach to the release. The friends' last file, which makes
// their Pompom follow the public channel once it runs this version, is
//   pnpm release:sign --next public --version 0.1.0 --from <downloaded release> --install build/install --out <folder>
// (the same archives, put on the friends' link; the attestation is checked too).
const { values } = parseArgs({
  options: {
    version: { type: "string" },
    from: { type: "string", default: "build/bundle" },
    out: { type: "string" },
    install: { type: "string", default: "build/install" },
    channel: { type: "string", default: "friends" },
    next: { type: "string" },
    repo: { type: "string", default: "withpompom/pompom" },
  },
});
const version = values.version;
const out = values.out;
if (!version || !out) throw new Error("Give --version and --out.");
if (values.channel !== "friends" && values.channel !== "public")
  throw new Error("--channel is friends or public.");
if (values.next !== undefined && values.next !== "public")
  throw new Error("--next can only be public.");
if (values.next && values.channel !== "friends")
  throw new Error("--next public belongs to the friends' channel.");
const channel = values.channel;

const nameProblem = versionProblem(version);
if (nameProblem) throw new Error(`${nameProblem}.`);
const stray = strayPackages(readdirSync(values.from as string), version);
if (stray.length > 0)
  throw new Error(`Not for one of the five systems Pompom updates: ${stray.join(", ")}.`);

const repo = join(import.meta.dirname, "../..");
// Public archives (a release's, or the friends' last file's) are approved by their attestation;
// the friends' own by the record the friends' checks made.
const attested = channel === "public" || values.next === "public";
const packages = packagesIn(values.from as string, version, (path, sha256, name) => {
  // Before anything else, on the very bytes that will be signed: what old updaters could not take.
  const problems = packageProblems(path, name);
  if (problems.length > 0) throw new Error(`Not signed. ${problems.join("; ")}.`);
  if (attested) {
    try {
      execFileSync(
        "gh",
        [
          "attestation",
          "verify",
          path,
          "--repo",
          values.repo as string,
          // Built by the release workflow, from this version's tag, and nothing else (Codex).
          "--signer-workflow",
          `${values.repo}/.github/workflows/release.yml`,
          "--source-ref",
          `refs/tags/v${version}`,
        ],
        { stdio: "ignore" },
      );
    } catch {
      throw new Error(`${name} has no GitHub build attestation from ${values.repo} that checks.`);
    }
  } else if (!existsSync(join(repo, "release/bundle-checks", `${sha256}.json`))) {
    throw new Error(`${name} has not passed the friends' checks (no record for ${sha256}).`);
  }
});
if (Object.keys(packages).length === 0)
  throw new Error(`No package of ${version} in ${values.from}.`);

// The friends' last file names every package, Intel Macs too, each attested from this version's tag:
// the crossing waits for a missing one rather than leaving Intel friends behind (3.1).
const missing = missingFrom(packages, { channel, next: values.next });
if (missing.length > 0)
  throw new Error(
    `${version} has no package for ${missing.join(", ")} in ${values.from}: every system gets each version together.`,
  );

const signedAt = new Date();
const release = releaseFile({
  version,
  channel,
  packages,
  now: signedAt,
  ...(values.next ? { next: "public" as const } : {}),
});
// The small files the friends' link serves beside the packages, each by its exact bytes. The
// public channel has none: GitHub serves the release's files.
const files: Record<string, { size: number; sha256: string }> = {};
const nameBytes = (file: string, bytes: Buffer) => {
  files[file] = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
};
let page: Buffer | undefined;
let sums: { name: string; bytes: Buffer }[] = [];
if (channel === "friends") {
  const scripts: Record<string, string> = {};
  for (const script of ["install.sh", "install.ps1"]) {
    const path = join(values.install as string, script);
    const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    const problem = installProblem(script, text, version);
    if (problem) throw new Error(`${problem} in ${values.install}: stamp it first.`);
    scripts[script] = text as string;
    nameBytes(script, Buffer.from(text as string));
  }
  const problems = stampedHashProblems(scripts, packages);
  if (problems.length > 0)
    throw new Error(
      `Not signed. ${problems.join("; ")}. Stamp the scripts again after the last check (pnpm linux:install-script / windows:install-script).`,
    );
  // Each read once: the bytes checked are the bytes named and written.
  sums = sumFiles(packages, attested, (name) => {
    const path = join(values.from as string, name);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  });
  for (const { name, bytes } of sums) nameBytes(name, bytes);
  // The page friends copy the install line from, with the link the signed scripts fetch from.
  page = Buffer.from(
    stampPage(readFileSync(join(repo, "site/preview/index.html"), "utf8"), linkIn(scripts)),
  );
  nameBytes("index.html", page);
}
const list = Buffer.from(
  `${JSON.stringify(fileList({ version, files, now: signedAt }), null, 2)}\n`,
);
const bytes = Buffer.from(`${JSON.stringify(release, null, 2)}\n`);
const tooLong = releaseFileProblem(bytes);
if (tooLong) throw new Error(`${tooLong}.`);
const secret = execFileSync(
  "security",
  [
    "find-generic-password",
    "-a",
    "pompom-release-signing",
    "-s",
    "Pompom release signing key",
    "-w",
  ],
  { encoding: "utf8" },
).trim();
const key = createPrivateKey({ key: Buffer.from(secret, "base64"), format: "der", type: "pkcs8" });
writeFileSync(join(out, "release.json"), bytes);
writeFileSync(join(out, "release.json.sig"), sign(null, bytes, key));
if (channel === "friends") {
  writeFileSync(join(out, "index.html"), page as Buffer);
  for (const { name, bytes } of sums) writeFileSync(join(out, name), bytes);
  writeFileSync(join(out, "files.json"), list);
  writeFileSync(join(out, "files.json.sig"), sign(null, list, key));
}
console.log(
  `Signed ${version} for the ${channel} channel${values.next ? ", naming the public channel next" : ""}, valid until ${release.expires.slice(0, 10)}: ${Object.keys(packages).join(", ")}${channel === "friends" ? `; and ${Object.keys(files).join(", ")}` : ""}.`,
);
