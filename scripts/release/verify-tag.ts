// The release workflow's first step (docs/release-workflow.md): a release is built only from a
// version tag that Pompom's release key signed, on a commit that main holds, naming the version the
// code says it is. The key's fingerprint is kept in release/tag-signing-key.fingerprint and its
// public half in release/tag-signers (OpenSSH's allowed-signers format); both are placeholders
// until the key is made, and a placeholder refuses every tag.
//
//   node scripts/release/verify-tag.ts <tag> [--main refs/remotes/origin/main] [--commit <sha>]
//
// Every ref is named in full and read with `git show-ref --verify`, which takes no shorter form:
// git reads an abbreviated name such as origin/main as a tag first, so a tag pushed as
// refs/tags/origin/main could otherwise stand in for main. --commit (the release gives the commit
// the workflow runs from) must be the one the tag names.
//
// Uses Node's own modules only, so it runs before any dependency is installed.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

export const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;
const KEY =
  /(?:^|\s)((?:sk-)?(?:ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa)(?:@openssh\.com)?)\s+([A-Za-z0-9+/]+=*)(?:\s|$)/;

/** Lines that are not blank or a comment. */
const meaningful = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

export interface Signer {
  fingerprint: string;
  /** The allowed-signers file's path. */
  signers: string;
}

/** The release key as the repository keeps it; throws while it is still a placeholder. */
export function readSigner(root: string): Signer {
  const fpFile = join(root, "release/tag-signing-key.fingerprint");
  const signers = join(root, "release/tag-signers");
  const fp = meaningful(readFileSync(fpFile, "utf8"));
  if (fp.length !== 1 || !FINGERPRINT.test(fp[0] as string))
    throw new Error(
      "No release key yet: release/tag-signing-key.fingerprint holds no SHA256 fingerprint (docs/release-workflow.md).",
    );
  const lines = meaningful(readFileSync(signers, "utf8"));
  if (lines.length !== 1)
    throw new Error("release/tag-signers must name exactly one key (docs/release-workflow.md).");
  const key = KEY.exec(lines[0] as string);
  if (!key) throw new Error("release/tag-signers holds no SSH public key.");
  // The key's own fingerprint must be the one kept, so neither file can change alone.
  const work = mkdtempSync(join(tmpdir(), "pompom-tag-key-"));
  try {
    writeFileSync(join(work, "key.pub"), `${key[1]} ${key[2]}\n`);
    const listed = execFileSync("ssh-keygen", ["-l", "-E", "sha256", "-f", join(work, "key.pub")], {
      encoding: "utf8",
    });
    const actual = /(SHA256:[A-Za-z0-9+/]{43})/.exec(listed)?.[1];
    if (actual !== fp[0])
      throw new Error(
        `The key in release/tag-signers has the fingerprint ${actual}, not the one kept (${fp[0]}).`,
      );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { fingerprint: fp[0] as string, signers };
}

export interface VerifyOptions {
  /** The repository, checked out with the tag and main. */
  root: string;
  tag: string;
  /** The full name of the ref whose history must hold the tagged commit. */
  main?: string;
  /** The commit the tag must name, if given. */
  commit?: string;
}

/** A ref's full name: refs/heads/main, refs/remotes/origin/main, refs/tags/v0.1.0. */
const FULL_REF = /^refs\/(heads|remotes|tags)\/[A-Za-z0-9._/-]+$/;
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Throws unless the tag may be released; returns its version. */
export function verifyTag(o: VerifyOptions): string {
  const m = TAG.exec(o.tag);
  if (!m) throw new Error(`Not a version tag: ${o.tag}`);
  const version = m[1] as string;
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: o.root, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });

  const main = o.main ?? "refs/remotes/origin/main";
  if (!FULL_REF.test(main) || main.includes(".."))
    throw new Error(`Give main's full ref name, such as refs/remotes/origin/main, not ${main}.`);
  /** A ref's object, by its full name only. */
  const object = (ref: string) => {
    const r = git("show-ref", "--verify", "--hash", ref);
    const oid = r.stdout.trim();
    if (r.status !== 0 || !OID.test(oid)) throw new Error(`There is no ${ref}.`);
    return oid;
  };
  const tagObject = object(`refs/tags/${o.tag}`);
  const mainCommit = object(main);

  const type = git("cat-file", "-t", tagObject);
  if (type.status !== 0 || type.stdout.trim() !== "tag")
    throw new Error(`${o.tag} is not an annotated tag, so it cannot carry a signature.`);
  // A signed tag made for one version and pushed under another name is refused.
  const named = /^tag (.+)$/m.exec(git("cat-file", "tag", tagObject).stdout)?.[1];
  if (named !== o.tag) throw new Error(`The tag pushed as ${o.tag} was made as ${named}.`);

  const signer = readSigner(o.root);
  const v = git(
    "-c",
    "gpg.format=ssh",
    "-c",
    `gpg.ssh.allowedSignersFile=${signer.signers}`,
    "-c",
    "gpg.ssh.program=ssh-keygen",
    "verify-tag",
    tagObject,
  );
  const said = `${v.stdout}\n${v.stderr}`;
  if (v.status !== 0 || !/^Good "git" signature for /m.test(said))
    throw new Error(`${o.tag} is not signed by the release key.\n${said.trim()}`);
  const used = / with \S+ key (SHA256:[A-Za-z0-9+/]{43})/.exec(said)?.[1];
  if (used !== signer.fingerprint)
    throw new Error(`${o.tag} is signed by ${used ?? "an unknown key"}, not the release key.`);

  const peeled = git("rev-parse", "--verify", "--end-of-options", `${tagObject}^{commit}`);
  const commit = peeled.stdout.trim();
  if (peeled.status !== 0 || !OID.test(commit)) throw new Error(`${o.tag} names no commit.`);
  if (o.commit !== undefined && commit !== o.commit)
    throw new Error(`${o.tag} names ${commit}, not the commit this run is for (${o.commit}).`);
  const on = git("merge-base", "--is-ancestor", commit, mainCommit);
  if (on.status !== 0) throw new Error(`${o.tag} names a commit that ${main} does not hold.`);

  const shown = git("show", `${commit}:packages/core/package.json`);
  const coded = shown.status === 0 ? JSON.parse(shown.stdout).version : undefined;
  if (coded !== version)
    throw new Error(
      `${o.tag} is for ${version}, but packages/core/package.json there says ${coded}.`,
    );
  return version;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      main: { type: "string", default: "refs/remotes/origin/main" },
      commit: { type: "string" },
    },
  });
  const tag = positionals[0];
  if (!tag) throw new Error("Give the tag: node scripts/release/verify-tag.ts v0.1.0");
  try {
    const version = verifyTag({
      root: process.cwd(),
      tag,
      main: values.main,
      ...(values.commit ? { commit: values.commit } : {}),
    });
    console.log(`${tag}: signed by the release key, on ${values.main}, version ${version}.`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
