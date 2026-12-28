// The workflows keep their rules (scripts/release/rules.ts; docs/release-workflow.md): the real
// files break none, and each way of loosening them, made here on a copy, is caught.
import { describe, expect, it } from "vitest";
import { repoSources, ruleBreaks, type Source } from "../scripts/release/rules.ts";
import { SYSTEMS } from "../scripts/release/sign-release.ts";

const real = repoSources();
const text = (path: string) => real.find((s) => s.path === path)?.text ?? "";
const RELEASE = ".github/workflows/release.yml";
const CI = ".github/workflows/ci.yml";
/** A GitHub expression, as a workflow writes it. */
const EXPR = (e: string) => `$${"{{"} ${e} }}`;

/** The real files with one changed: `from` must occur in it. */
function loosened(path: string, from: string | RegExp, to: string): Source[] {
  return loosenedAll(path, [[from, to]]);
}

/** The real files with one changed in several places, each of which must occur in it. */
function loosenedAll(path: string, changes: [string | RegExp, string][]): Source[] {
  return real.map((s) => {
    if (s.path !== path) return s;
    let text = s.text;
    for (const [from, to] of changes) {
      const changed = text.replace(from, to);
      if (changed === text) throw new Error(`Not in ${path}: ${from}`);
      text = changed;
    }
    return { ...s, text };
  });
}
const SCAN = "scripts/release/private-strings.ts";
const NODE_ACTION = ".github/actions/node/action.yml";
const SECRET = `PRIVATE_STRINGS: ${EXPR("secrets.POMPOM_PRIVATE_STRINGS")}`;

describe("the workflows' rules", () => {
  it("load .NET's zip library in every step that names it (Gemini, 12 December 2026)", () => {
    const steps = text(RELEASE)
      .split(/\n {6}- /)
      .filter((step) => step.includes("[IO.Compression.ZipFile]"));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) {
      const load = step.indexOf("Add-Type -AssemblyName System.IO.Compression.FileSystem");
      expect(load).toBeGreaterThan(-1);
      expect(load).toBeLessThan(step.indexOf("[IO.Compression.ZipFile]"));
    }
  });

  it("hold for the workflows as they are", () => {
    expect(real.map((s) => s.path)).toEqual(
      expect.arrayContaining([RELEASE, CI, ".github/actions/setup/action.yml"]),
    );
    expect(ruleBreaks(real)).toEqual([]);
  });

  const cases: [string, Source[], RegExp][] = [
    [
      "an action pinned to a tag, not a commit",
      loosened(RELEASE, /actions\/checkout@[0-9a-f]{40}/, "actions/checkout@v7"),
      /actions\/checkout@v7 is not one of GitHub's own actions pinned/,
    ],
    [
      "an action from outside GitHub",
      loosened(
        CI,
        "      - name: Lint\n",
        "      - uses: someone/lint@0123456789012345678901234567890123456789 # v1.0.0\n      - name: Lint\n",
      ),
      /someone\/lint@.* is not one of GitHub's own/,
    ],
    [
      "a pinned action with no version comment",
      loosened(RELEASE, / # v7\.0\.1\n/, "\n"),
      /has no version comment/,
    ],
    [
      "a pinned action in the shared setup unpinned",
      loosened(
        ".github/actions/setup/action.yml",
        /actions\/setup-node@[0-9a-f]{40}/,
        "actions/setup-node@main",
      ),
      /setup-node@main is not one of GitHub's own/,
    ],
    [
      "permissions at the top",
      loosened(RELEASE, "permissions: {}\n", "permissions:\n  contents: write\n"),
      /permissions at the top must be \{\}/,
    ],
    [
      "contents: write on a second job",
      loosened(RELEASE, /( {2}assemble:[\s\S]*?permissions:\n {6}contents: )read/, "$1write"),
      /contents: write is given to assemble, draft/,
    ],
    [
      "id-token: write on the build",
      loosened(
        RELEASE,
        /( {2}build-linux-x64:[\s\S]*? {4}permissions:\n {6}contents: read\n)/,
        "$1      id-token: write\n",
      ),
      /id-token: write is given to build-linux-x64, attest/,
    ],
    [
      "a job that writes and checks out the code",
      loosened(
        RELEASE,
        /( {2}draft:[\s\S]*? {4}steps:\n)/,
        "$1      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n",
      ),
      /job draft holds write permissions and runs the repository's code/,
    ],
    [
      "a job with no permissions of its own",
      loosened(RELEASE, /( {2}assemble:[\s\S]*?) {4}permissions:\n {6}contents: read\n/, "$1"),
      /job assemble does not say its permissions/,
    ],
    [
      "a release published, not drafted",
      loosened(
        RELEASE,
        'gh release create "$TAG" --repo "$REPO" --draft',
        'gh release create "$TAG" --repo "$REPO"',
      ),
      /not made as a draft/,
    ],
    [
      "the draft's guard back on gh release view, which can say not found when its draft lookup failed",
      loosened(
        RELEASE,
        /if ! answer=\$\(gh release list[^\n]*\n[^\n]*\n[^\n]*\n[^\n]*exit 1\n[^\n]*fi\n/,
        'if ! gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then answer=absent; fi\n',
      ),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      "a failed list of releases read as none",
      loosened(RELEASE, "if ! answer=$(gh release list", "if answer=$(gh release list"),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      'any answer but "exists" read as none, so a full list or a lost answer makes the draft',
      loosened(RELEASE, 'if [ "$answer" != "absent" ]; then', 'if [ "$answer" = "exists" ]; then'),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      "a list that reached its limit taken as whole",
      loosened(RELEASE, 'if length >= 100000 then "full" elif ', "if "),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      "a match that does not stop the step",
      loosened(RELEASE, /(if \[ "\$answer" != "absent" \]; then\n[^\n]*\n *)exit 1/, "$1true"),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      "the whole guard made conditional, its lines left where they were",
      loosenedAll(RELEASE, [
        [
          "          if ! answer=$(gh release list",
          '          if [ -z "$SKIP_GUARD" ]; then\n          if ! answer=$(gh release list',
        ],
        [/(if \[ "\$answer" != "absent" \]; then\n[^\n]*\n[^\n]*\n *fi\n)/, "$1          fi\n"],
      ]),
      /the draft does not first list every release and stop on a failed list/,
    ],
    [
      "a pre-release tag made a plain release",
      loosened(RELEASE, 'pre="--prerelease --latest=false"', 'pre=""'),
      /pre-release tag is not made a pre-release/,
    ],
    [
      "the pre-release flags left off the release",
      loosened(RELEASE, "--draft --verify-tag $pre", "--draft --verify-tag"),
      /pre-release tag is not made a pre-release/,
    ],
    [
      "a draft published afterwards",
      loosened(
        RELEASE,
        '--title "Pompom $VERSION" --notes-file "$RUNNER_TEMP/notes.md" dist/*\n',
        '--title "Pompom $VERSION" --notes-file "$RUNNER_TEMP/notes.md" dist/*\n          gh release edit "$TAG" --draft=false\n',
      ),
      /does more than make a draft: gh release edit/,
    ],
    [
      "the tag check removed",
      loosened(RELEASE, /"\$NODE" scripts\/release\/verify-tag\.ts "\$TAG"/, "true"),
      /no job checks the tag's signature/,
    ],
    [
      "a job that does not wait for the tag check",
      loosened(RELEASE, "    needs: verify-tag\n", ""),
      /job build-darwin-arm64 does not wait for the tag check/,
    ],
    [
      "the tag check allowed to fail",
      loosened(
        RELEASE,
        "    if: github.ref_type == 'tag'\n",
        "    if: github.ref_type == 'tag'\n    continue-on-error: true\n",
      ),
      /verify-tag may fail without stopping the release/,
    ],
    [
      "a release started by hand",
      loosened(
        RELEASE,
        'on:\n  push:\n    tags: ["v*"]\n',
        'on:\n  workflow_dispatch:\n  push:\n    tags: ["v*"]\n',
      ),
      /only a pushed tag may start a release/,
    ],
    [
      "a release started by any tag",
      loosened(RELEASE, 'tags: ["v*"]', 'tags: ["*"]'),
      /not all version tags/,
    ],
    [
      "no concurrency guard",
      loosened(RELEASE, "  cancel-in-progress: false\n", "  cancel-in-progress: true\n"),
      /no concurrency guard/,
    ],
    [
      "a cache",
      loosened(
        RELEASE,
        "      - name: Install gitleaks",
        "      - uses: actions/cache@0123456789012345678901234567890123456789 # v5.0.0\n        with:\n          path: x\n          key: y\n      - name: Install gitleaks",
      ),
      /a cache, which a later run could be fed/,
    ],
    [
      "setup-node caching",
      loosened(
        ".github/actions/setup/action.yml",
        "package-manager-cache: false",
        "package-manager-cache: true",
      ),
      /setup-node caches/,
    ],
    [
      "checkout keeping its credentials",
      loosened(RELEASE, "persist-credentials: false", "persist-credentials: true"),
      /checkout keeps its credentials/,
    ],
    [
      "another secret",
      loosened(RELEASE, "secrets.POMPOM_PRIVATE_STRINGS", "secrets.NPM_TOKEN"),
      /job private-strings uses secrets\.NPM_TOKEN/,
    ],
    [
      "the private strings outside their environment",
      loosened(RELEASE, "    environment: release-checks\n", ""),
      /uses secrets\.POMPOM_PRIVATE_STRINGS outside an environment/,
    ],
    [
      "the token handed to another job",
      loosened(
        RELEASE,
        /( {2}assemble:[\s\S]*? {4}env:\n)/,
        `$1      GH_TOKEN: ${EXPR("github.token")}\n`,
      ),
      /job assemble hands the token to its steps/,
    ],
    // Each target's bundle from its own build's artifact (Codex's P1).
    [
      "the bundles downloaded by pattern and merged",
      loosened(
        RELEASE,
        `          artifact-ids: ${EXPR("needs.build-linux-x64.outputs.artifact-id")}\n          path: build/artifacts/linux-x64\n`,
        "          pattern: bundle-*\n          path: build/bundle\n          merge-multiple: true\n",
      ),
      /downloaded by name or pattern, not by the ID its upload gave/,
    ],
    // Every artifact by the ID and digest its upload step gave, never by name (Codex's recheck).
    [
      "a bundle downloaded by its name",
      loosened(
        RELEASE,
        `artifact-ids: ${EXPR("needs.build-linux-x64.outputs.artifact-id")}`,
        "name: bundle-linux-x64",
      ),
      /downloaded by name or pattern, not by the ID its upload gave/,
    ],
    [
      "the release's files downloaded by their name",
      loosened(
        RELEASE,
        `artifact-ids: ${EXPR("needs.assemble.outputs.artifact-id")}`,
        "name: release-files",
      ),
      /job attest, step 1: an artifact downloaded by name or pattern/,
    ],
    [
      "an ID from a job the download does not wait for",
      loosenedAll(RELEASE, [
        [
          EXPR("needs.assemble.outputs.artifact-id"),
          EXPR("needs.build-linux-x64.outputs.artifact-id"),
        ],
        [
          EXPR("needs.assemble.outputs.artifact-digest"),
          EXPR("needs.build-linux-x64.outputs.artifact-digest"),
        ],
      ]),
      /job attest, step 1: an ID from build-linux-x64, which this job does not wait for/,
    ],
    [
      "a bundle unpacked by the download, unchecked against its digest",
      loosened(RELEASE, "          skip-decompress: true\n", ""),
      /not taken as uploaded \(skip-decompress: true, digest-mismatch: error\)/,
    ],
    [
      "a digest that does not match let through",
      loosened(RELEASE, "digest-mismatch: error", "digest-mismatch: warn"),
      /not taken as uploaded/,
    ],
    [
      "the release's files not checked against assemble's digest",
      loosened(
        RELEASE,
        `          DIGEST: ${EXPR("needs.assemble.outputs.artifact-digest")}\n`,
        "",
      ),
      /job attest, step 1: not checked against assemble's digest/,
    ],
    [
      "a build that does not hand on its upload's digest",
      loosened(
        RELEASE,
        `artifact-digest: ${EXPR("steps.upload.outputs.artifact-digest")}`,
        `artifact-digest: ${EXPR("env.TARGET")}`,
      ),
      /job build-darwin-arm64 does not hand on its upload's ID and digest/,
    ],
    [
      "an upload that may replace another of its name",
      loosened(
        RELEASE,
        "          if-no-files-found: error\n",
        "          if-no-files-found: error\n          overwrite: true\n",
      ),
      /job build-darwin-arm64: its upload overwrites or is not zipped/,
    ],
    [
      "a bundle taken without its build's digest",
      loosened(RELEASE, 'build/bundle "$DIGESTS"\n', "build/bundle\n"),
      /job private-strings, step \d+: take-bundle\.sh run without the digests/,
    ],
    [
      "a bundle checked against another build's digest",
      loosened(
        RELEASE,
        `linux-x64=${EXPR("needs.build-linux-x64.outputs.artifact-digest")}`,
        `linux-x64=${EXPR("needs.build-linux-arm64.outputs.artifact-digest")}`,
      ),
      /take-bundle\.sh is not given each build's own digest/,
    ],
    [
      "a bundle downloaded into a folder shared with others",
      loosened(RELEASE, "path: build/artifacts/linux-x64", "path: build/bundle"),
      /build-linux-x64's artifact is not downloaded into a folder of its own/,
    ],
    [
      "Intel's bundle taken whether or not its build succeeded",
      loosened(
        RELEASE,
        "      - if: needs.build-darwin-x64.result == 'success'\n        uses",
        "      - uses",
      ),
      /build-darwin-x64's artifact is taken whether or not its build succeeded/,
    ],
    [
      "Intel's build allowed to fail and say it succeeded",
      loosened(
        RELEASE,
        "    name: Bundle (darwin-x64, best effort)\n",
        "    name: Bundle (darwin-x64, best effort)\n    continue-on-error: true\n",
      ),
      /job build-darwin-x64 may fail and still say it succeeded/,
    ],
    [
      "a build's artifact named for another target",
      loosened(RELEASE, `name: bundle-${EXPR("env.TARGET")}`, "name: bundle-linux-x64"),
      /job build-darwin-arm64 does not upload one artifact named for its target/,
    ],
    [
      "a build whose steps are not the others'",
      loosened(
        RELEASE,
        /( {2}build-linux-x64:[\s\S]*?)run: pnpm -s bundle /,
        "$1run: pnpm -s bundle --fast ",
      ),
      /job build-linux-x64's steps are not the other builds'/,
    ],
    [
      "a build job for another target",
      loosened(RELEASE, /TARGET: linux-arm64\n/, "TARGET: linux-x64\n"),
      /job build-linux-arm64 does not build linux-arm64/,
    ],
    [
      "the builds back in one matrix job",
      loosened(RELEASE, "  build-linux-arm64:\n", "  build-linux:\n"),
      /the build jobs are .*: one for each of/,
    ],
    [
      "a job that goes on although a needed build failed",
      loosened(
        RELEASE,
        /( {2}assemble:[\s\S]*?) && needs\.build-linux-x64\.result == 'success'/,
        "$1",
      ),
      /job assemble runs although build-linux-x64 may have failed/,
    ],
    [
      "a job that runs always()",
      loosened(RELEASE, /( {2}attest:[\s\S]*?)!cancelled\(\)/, "$1always()"),
      /job attest runs always\(\)/,
    ],
    [
      "the bundles taken without the scan's record",
      loosened(
        RELEASE,
        `SCANNED: ${EXPR("needs.private-strings.outputs.scanned")}`,
        "SCANNED: anything",
      ),
      /job assemble takes the bundles without checking they are the ones the scan passed/,
    ],
    [
      "the Windows build left out",
      loosened(RELEASE, / {2}build-win32-x64:\n[\s\S]*?(?= {2}try-win32-x64:\n)/, ""),
      /the build jobs are .*: one for each of .*win32-x64/,
    ],
    [
      "Windows marked best effort",
      loosened(RELEASE, " && needs.build-win32-x64.result == 'success'", ""),
      /job private-strings runs although build-win32-x64 may have failed/,
    ],
    [
      "a step added to one native build",
      loosened(
        RELEASE,
        /( {2}build-linux-x64:\n[\s\S]*? {4}steps:\n)/,
        "$1      - run: echo extra\n",
      ),
      /job build-linux-x64's steps are not the other builds'/,
    ],
    [
      "a try step in the Windows build",
      loosened(
        RELEASE,
        /( {2}build-win32-x64:\n[\s\S]*? {4}steps:\n)/,
        "$1      - name: Run the bundle from its archive\n        run: echo extra\n",
      ),
      /job build-win32-x64's steps are not the native build steps without the three trials/,
    ],
    [
      "the Windows trial uploading a file",
      loosened(
        RELEASE,
        /( {2}try-win32-x64:\n[\s\S]*? {4}steps:\n)/,
        "$1      - uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1\n",
      ),
      /job try-win32-x64 uploads an artifact/,
    ],
    [
      "the Windows trial running take-bundle.sh",
      loosened(
        RELEASE,
        /( {2}try-win32-x64:\n[\s\S]*? {4}steps:\n)/,
        "$1      - run: sh scripts/release/take-bundle.sh\n",
      ),
      /job try-win32-x64 names take-bundle\.sh/,
    ],
    [
      "the comparison of the two Windows unpackers forgiven",
      loosened(
        RELEASE,
        "      - name: Compare the two Windows unpackers\n",
        "      - name: Compare the two Windows unpackers\n        continue-on-error: true\n",
      ),
      /job try-win32-x64 skips or forgives a step of the trial/,
    ],
    [
      "the comparison of the two Windows unpackers skipped",
      loosened(
        RELEASE,
        "      - name: Compare the two Windows unpackers\n",
        "      - name: Compare the two Windows unpackers\n        if: false\n",
      ),
      /job try-win32-x64 skips or forgives a step of the trial/,
    ],
    [
      "the Windows install script stamped as a test",
      loosened(
        RELEASE,
        'windows:install-script --version "$VERSION" --repo "$REPO"',
        'windows:install-script --version "$VERSION" --repo "$REPO" --test',
      ),
      /the install scripts are not stamped as a release's/,
    ],
    [
      "the Linux and Mac install script stamped as a test",
      loosened(
        RELEASE,
        'linux:install-script --version "$VERSION"',
        'linux:install-script --test --version "$VERSION"',
      ),
      /the install scripts are not stamped as a release's/,
    ],
    [
      "an install script stamped again after the release's",
      loosened(
        RELEASE,
        "          mkdir dist\n",
        '          pnpm exec tsx scripts/install/stamp.ts --windows --version "$VERSION" --repo "$REPO" --test\n          mkdir dist\n',
      ),
      /the install scripts are not stamped as a release's/,
    ],
    [
      "the Windows trial skipping its digest check",
      loosened(
        RELEASE,
        / {10}if \(\(Get-FileHash -LiteralPath \$artifact[^\n]+\n[^\n]+\n {10}\}\n/,
        "",
      ),
      /job try-win32-x64 does not check the download against the Windows build's digest/,
    ],
    [
      "backslashes in the Windows trial download path",
      loosened(RELEASE, "path: build/artifacts/win32-x64", "path: build\\artifacts\\win32-x64"),
      /job try-win32-x64, step \d+: build-win32-x64's artifact is not downloaded into a folder of its own/,
    ],
    [
      "assemble omitting the Windows trial from its needs",
      loosened(RELEASE, /( {2}assemble:\n[^\n]*\n {4}needs: [^\n]*?), try-win32-x64/, "$1"),
      /job assemble does not need try-win32-x64/,
    ],
    [
      "the scan omitting the Windows zip",
      loosened(RELEASE, "build/bundle/*.tar.gz build/bundle/*.zip", "build/bundle/*.tar.gz"),
      /the scan must cover both the tar.gz and zip archives/,
    ],
    [
      "assemble matching only tar.gz names against SCANNED",
      loosened(RELEASE, '*" $archive=$sum "*)', '*" pompom-$VERSION-$t.tar.gz=$sum "*)'),
      /assemble does not match each target's archive name and sum against SCANNED/,
    ],
    [
      "the Windows trial on a Linux runner",
      loosened(RELEASE, "    runs-on: windows-2025\n", "    runs-on: ubuntu-24.04\n"),
      /job try-win32-x64 must try the bundle on Windows/,
    ],
    [
      "a Windows trial step allowed to fail",
      loosened(
        RELEASE,
        /( {2}try-win32-x64:\n[\s\S]*? {6}- name: Read a PDF with the bundle\n)/,
        "$1        continue-on-error: true\n",
      ),
      /job try-win32-x64 does not run the trial named Read a PDF with the bundle/,
    ],
    [
      "the Windows trial building and trying a bundle of its own",
      loosened(
        RELEASE,
        /( {2}try-win32-x64:\n[\s\S]*? {4}steps:\n)/,
        '$1      - run: pnpm -s bundle --version "$env:VERSION" --target win32-x64\n',
      ),
      /job try-win32-x64 builds a bundle of its own/,
    ],
    [
      "the Windows trial reading another folder than the downloaded zip's",
      loosened(
        RELEASE,
        'scripts/bundle/pdf-smoke.ts "$env:TEMP\\tar\\pompom-$env:VERSION-win32-x64"',
        'scripts/bundle/pdf-smoke.ts "build/bundle/pompom-$env:VERSION-win32-x64"',
      ),
      /job try-win32-x64 does not run the trial named Read a PDF with the bundle/,
    ],
    [
      "the Windows trial without the two unpackers compared",
      loosened(RELEASE, "if (!$listing.SetEquals(", "if (!$listing.Overlaps("),
      /job try-win32-x64 does not compare what tar\.exe and \.NET unpack/,
    ],
    [
      "a picture reader let into the Windows zip",
      loosened(
        RELEASE,
        '          if (Test-Path -LiteralPath "$bundle\\reader") {\n',
        "          if ($false) {\n",
      ),
      /job try-win32-x64 does not refuse a Windows bundle holding a picture reader/,
    ],
    ...(["linux-x64", "linux-arm64", "win32-x64"] as const).map((t): [string, Source[], RegExp] => [
      `the ${t} build free to add a picture reader, or to miss it unsaid`,
      loosened(
        RELEASE,
        new RegExp(`(      TARGET: ${t}\\n[\\s\\S]*?)      POMPOM_READER: "off"\\n`),
        "$1",
      ),
      new RegExp(`job build-${t} must build with POMPOM_READER: off`),
    ]),
    [
      "attest omitting the Windows zip",
      loosened(RELEASE, "            dist/*.zip\n", ""),
      /attest has no subject for dist\/\*\.zip/,
    ],
    // main and the tag by their full names, fetched alone (Codex's P2).
    [
      "main named by a short name",
      loosened(RELEASE, "--main refs/remotes/origin/main", "--main origin/main"),
      /the tag check does not name main in full/,
    ],
    [
      "every branch and tag fetched",
      loosened(
        RELEASE,
        /( {2}verify-tag:[\s\S]*?persist-credentials: false\n)/,
        "$1          fetch-depth: 0\n",
      ),
      /job verify-tag: checkout fetches more than the tagged commit/,
    ],
    [
      "every tag fetched with main",
      loosened(RELEASE, "git fetch --no-tags --unshallow", "git fetch --tags --unshallow"),
      /does not fetch main and the tag alone/,
    ],
    [
      "the token in the tag check's other steps",
      loosened(
        RELEASE,
        "          COMMIT: ",
        `          TOKEN: ${EXPR("github.token")}\n          COMMIT: `,
      ),
      /job verify-tag hands the token to its steps/,
    ],
    // The private strings in a job that installs nothing, in one step (Codex's P2).
    [
      "the private strings given to a build",
      loosened(RELEASE, "      TARGET: linux-x64\n", `      TARGET: linux-x64\n      ${SECRET}\n`),
      /the private strings are named 2 times/,
    ],
    [
      "the private strings in the scan job's env",
      loosenedAll(RELEASE, [
        [`          ${SECRET}\n`, ""],
        [/( {2}private-strings:[\s\S]*? {4}env:\n)/, `$1      ${SECRET}\n`],
      ]),
      /the private strings in the job's env, not one step's/,
    ],
    [
      "the dependencies installed in the scan job",
      loosened(
        RELEASE,
        /( {2}private-strings:[\s\S]*?uses: \.\/\.github\/actions\/node\n)/,
        "$1      - uses: ./.github/actions/setup\n",
      ),
      /\.\/\.github\/actions\/setup in the job that holds the private strings/,
    ],
    [
      "the scan run through a dependency",
      loosened(RELEASE, '"$NODE" scripts/release/private-strings.ts', `pnpm exec tsx ${SCAN}`),
      /installs or runs a dependency[\s\S]*runs more than the scan/,
    ],
    [
      "the scan importing the repository's other code",
      loosened(
        SCAN,
        'import { parseArgs } from "node:util";\n',
        'import { parseArgs } from "node:util";\nimport { x } from "../friends/check.ts";\n',
      ),
      /private-strings\.ts: imports \.\.\/friends\/check\.ts/,
    ],
    [
      "the tag check importing a dependency",
      loosened(
        "scripts/release/verify-tag.ts",
        'import { parseArgs } from "node:util";\n',
        'import { parseArgs } from "node:util";\nimport yaml from "yaml";\n',
      ),
      /verify-tag\.ts: imports yaml/,
    ],
    // The tag check's Node checked before it runs (Codex's P2).
    [
      "the tag check on setup-node's Node",
      loosened(
        RELEASE,
        "      - name: Checked Node\n        id: node\n        uses: ./.github/actions/node\n      # Only main's",
        "      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0\n        with:\n          node-version: 24\n          package-manager-cache: false\n      # Only main's",
      ),
      /job verify-tag: its Node is not the checked one[\s\S]*sets up Node/,
    ],
    [
      "Node's archive not checked",
      loosened(NODE_ACTION, 'echo "$want  $archive" | sha256sum -c -\n', ""),
      /does not check Node's archive against release\/node-sums\.json/,
    ],
    [
      "Node's version not exact",
      loosened(NODE_ACTION, "NODE_VERSION: v24.21.0", "NODE_VERSION: v24"),
      /names no exact Node version/,
    ],
    [
      "CI with write permissions",
      loosened(CI, "permissions:\n  contents: read\n", "permissions:\n  contents: write\n"),
      /contents: read alone/,
    ],
    [
      "CI with a secret",
      loosened(
        CI,
        "        run: pnpm -s lint\n",
        `        run: pnpm -s lint\n        env:\n          X: ${EXPR("secrets.X")}\n`,
      ),
      /uses a secret or the token/,
    ],
    [
      "CI on pull_request_target",
      loosened(CI, "  pull_request:\n", "  pull_request_target:\n"),
      /pull_request_target/,
    ],
    [
      "CI on a timer",
      loosened(
        CI,
        "  workflow_dispatch:\n",
        '  schedule:\n    - cron: "0 3 * * *"\n  workflow_dispatch:\n',
      ),
      /pull requests, pushes and a run by hand only/,
    ],
    [
      "CI on workflow_run",
      loosened(CI, "  workflow_dispatch:\n", "  workflow_run:\n"),
      /workflow_run/,
    ],
    [
      // A comment on an issue or a pull request never starts a run (decided 10 December 2026).
      "CI on issue_comment",
      loosened(CI, "  workflow_dispatch:\n", "  issue_comment:\n"),
      /runs on issue_comment, which hands an outsider's change a privileged token/,
    ],
  ];

  for (const [what, sources, caught] of cases)
    it(`catch ${what}`, () => {
      const breaks = ruleBreaks(sources);
      expect(breaks.join("\n")).toMatch(caught);
    });

  it("catch a workflow they do not know", () => {
    const extra = [...real, { path: ".github/workflows/other.yml", text: text(CI) }];
    expect(ruleBreaks(extra).join("\n")).toMatch(/a workflow the rules do not know/);
  });
});

// The systems the release builds are the systems the signed release file names (Desk, 7 December
// 2026): a package the signer expects but no job builds would fail only on release day.
describe("the release's systems", () => {
  // Not built yet, each with its owner and end. Empty since the Windows job landed (December 2026);
  // the second check fails if a system stays here once a job builds it.
  const NOT_YET_BUILT: string[] = [];
  const built = [...text(RELEASE).matchAll(/^ {6}TARGET: (\S+)$/gm)].map((m) => m[1]);

  it("are the signed release file's, but for those not built yet", () => {
    expect(built.length).toBeGreaterThan(0);
    expect([...built].sort()).toEqual(SYSTEMS.filter((s) => !NOT_YET_BUILT.includes(s)).sort());
  });

  it("leave nothing in the not-yet-built list that a job now builds", () => {
    expect(built.filter((t) => NOT_YET_BUILT.includes(t))).toEqual([]);
    expect(NOT_YET_BUILT.every((s) => SYSTEMS.includes(s))).toBe(true);
  });
});

describe("CI's unit suites run by hand only (15 December 2026)", () => {
  it("no timer starts them, nor a pull request or a push", () => {
    expect(text(CI)).not.toMatch(/schedule|cron/);
    const unit = text(CI).slice(text(CI).indexOf("  unit:"));
    expect(unit).toContain("\n    if: github.event_name == 'workflow_dispatch'\n");
    // What a pull request is judged by runs everywhere.
    const checks = text(CI).slice(text(CI).indexOf("  checks:"), text(CI).indexOf("  unit:"));
    expect(checks).not.toContain("if:");
  });
});
