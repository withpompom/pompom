// The release workflow's tag check (scripts/release/verify-tag.ts), in a repository made here with
// keys made here: a tag passes only when it is annotated, signed by the key whose fingerprint the
// repository keeps, on main, and for the version the code says.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSigner, verifyTag } from "../scripts/release/verify-tag.ts";

const MAIN = "refs/heads/main";
let dir: string;
let repo: string;
let releaseKey: string;
let otherKey: string;

const run = (cwd: string, cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
const git = (...args: string[]) => run(repo, "git", ...args);

function key(name: string): string {
  const k = join(dir, name);
  run(dir, "ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", k);
  return k;
}
const fingerprint = (k: string) =>
  /(SHA256:\S+)/.exec(run(dir, "ssh-keygen", "-l", "-E", "sha256", "-f", `${k}.pub`))?.[1] ?? "";

function keep(k: string) {
  writeFileSync(join(repo, "release/tag-signing-key.fingerprint"), `# kept\n${fingerprint(k)}\n`);
  writeFileSync(
    join(repo, "release/tag-signers"),
    `# kept\npompom-release namespaces="git" ${readFileSync(`${k}.pub`, "utf8")}`,
  );
}

function commit(version: string) {
  writeFileSync(join(repo, "packages/core/package.json"), JSON.stringify({ version }));
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", `version ${version}`);
}
const signedTag = (tag: string, k: string) =>
  git("-c", "gpg.format=ssh", "-c", `user.signingkey=${k}`, "tag", "-s", "-m", tag, tag);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-tag-test-"));
  repo = join(dir, "repo");
  mkdirSync(join(repo, "release"), { recursive: true });
  mkdirSync(join(repo, "packages/core"), { recursive: true });
  git("init", "-q", "-b", "main");
  releaseKey = key("release");
  otherKey = key("other");
  keep(releaseKey);
  commit("0.1.0");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the release tag check", () => {
  it("passes a tag the release key signed, on main, for the code's version", () => {
    signedTag("v0.1.0", releaseKey);
    expect(verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toBe("0.1.0");
  });

  it("refuses every tag while the key is a placeholder", () => {
    signedTag("v0.1.0", releaseKey);
    writeFileSync(
      join(repo, "release/tag-signing-key.fingerprint"),
      "# kept\nPLACEHOLDER: no release key yet\n",
    );
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(
      /No release key yet/,
    );
  });

  it("holds a real key in the repository's own files, whose fingerprint agrees, and refuses another's tag", () => {
    signedTag("v0.1.0", releaseKey);
    const here = join(import.meta.dirname, "..");
    for (const f of ["release/tag-signing-key.fingerprint", "release/tag-signers"])
      writeFileSync(join(repo, f), readFileSync(join(here, f)));
    // Past "No release key yet" and "has the fingerprint", to the signature itself.
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(
      /not signed by the release key/,
    );
  });

  it("refuses a tag signed by another key", () => {
    signedTag("v0.1.0", otherKey);
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(
      /not signed by the release key/,
    );
  });

  it("refuses an annotated tag with no signature, and a lightweight one", () => {
    git("tag", "-a", "-m", "v0.1.0", "v0.1.0");
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(
      /not signed by the release key/,
    );
    git("tag", "v0.1.1");
    expect(() => verifyTag({ root: repo, tag: "v0.1.1", main: MAIN })).toThrow(
      /not an annotated tag/,
    );
  });

  it("refuses when the kept fingerprint and the kept key disagree", () => {
    signedTag("v0.1.0", releaseKey);
    writeFileSync(join(repo, "release/tag-signing-key.fingerprint"), `${fingerprint(otherKey)}\n`);
    expect(() => readSigner(repo)).toThrow(/not the one kept/);
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(/not the one kept/);
  });

  it("refuses a second key beside the release key", () => {
    signedTag("v0.1.0", otherKey);
    writeFileSync(
      join(repo, "release/tag-signers"),
      `pompom-release namespaces="git" ${readFileSync(`${releaseKey}.pub`, "utf8")}` +
        `pompom-release namespaces="git" ${readFileSync(`${otherKey}.pub`, "utf8")}`,
    );
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(/exactly one/);
  });

  it("refuses a tag on a commit main does not hold", () => {
    git("switch", "-q", "-c", "side");
    commit("0.1.0");
    signedTag("v0.1.0", releaseKey);
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: MAIN })).toThrow(/does not hold/);
  });

  it("is not fooled by a tag named origin/main: every ref is read by its full name", () => {
    git("update-ref", "refs/remotes/origin/main", "refs/heads/main");
    git("switch", "-q", "-c", "side");
    commit("0.1.0");
    signedTag("v0.1.0", releaseKey);
    // A tag planted as refs/tags/origin/main, on the off-main commit: git reads the short name
    // as that tag before the remote's main.
    git("tag", "origin/main", "side");
    expect(git("rev-parse", "origin/main").trim()).toBe(git("rev-parse", "side").trim());
    const main = "refs/remotes/origin/main";
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main })).toThrow(/does not hold/);
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main: "origin/main" })).toThrow(
      /full ref name/,
    );
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(() => verifyTag({ root: repo, tag: "v0.1.0", main })).toThrow(/There is no/);
  });

  it("refuses a signed tag pushed under another name, and one not for this run's commit", () => {
    signedTag("v0.1.0", releaseKey);
    const object = git("rev-parse", "refs/tags/v0.1.0").trim();
    git("update-ref", "refs/tags/v0.1.1", object);
    expect(() => verifyTag({ root: repo, tag: "v0.1.1", main: MAIN })).toThrow(
      /pushed as v0\.1\.1 was made as v0\.1\.0/,
    );
    const head = git("rev-parse", "HEAD").trim();
    expect(verifyTag({ root: repo, tag: "v0.1.0", main: MAIN, commit: head })).toBe("0.1.0");
    expect(() =>
      verifyTag({ root: repo, tag: "v0.1.0", main: MAIN, commit: "0".repeat(40) }),
    ).toThrow(/not the commit this run is for/);
  });

  it("refuses a tag whose version is not the code's", () => {
    signedTag("v0.2.0", releaseKey);
    expect(() => verifyTag({ root: repo, tag: "v0.2.0", main: MAIN })).toThrow(/says 0\.1\.0/);
  });

  it("refuses a name that is not a version", () => {
    signedTag("release-1", releaseKey);
    expect(() => verifyTag({ root: repo, tag: "release-1", main: MAIN })).toThrow(
      /Not a version tag/,
    );
  });
});
