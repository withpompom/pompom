// The export of the public repository (docs/release-plan.md, section 1, "Export, do not copy";
// stage 2): one commit's files, only those `release/export.txt` lets in, copied into a fresh folder,
// with the third-party notices made beside them; then everything in it scanned, and its hashes
// recorded, so "publish" can name exactly this snapshot. It writes only the snapshot, its reports
// and disposable temporary files, and never pushes or publishes anything.
//
//   pnpm release:export <out folder> [--commit <rev>] [--strings <file>] [--names]
//   pnpm release:export-check <fresh temporary out folder> [--commit <rev>]
// Check-only findings are reported; install, TypeScript and Node-only units decide its exit status.
//
// The scans: the built-in secret patterns and gitleaks (required for a real export) over every file; the private
// strings kept outside the repository (`--strings`, by default the friends' file in private run notes), in every
// way a file can hold text, reported by rule number and a keyed hash of the name unless `--names`;
// the licence of every package the command and the web app use. Every picture in the export is
// listed by its hash, and those nobody has recorded looking at (`release/pictures-looked-at.json`)
// are copied to `<out>.to-look-at/` for a person to look at. A finding fails the export.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  byHandName,
  dataNotices,
  dataPictures,
  isNativePart,
  type Look,
  licenceAccepted,
  noticesText,
  packagesOf,
  pictureKind,
  SECRETS,
} from "../friends/check.ts";
import { outRoot } from "../out-dir.ts";
import { type Needle, readStrings, report, scanArchive, textViews } from "./private-strings.ts";
import { prunePublicLock, publicLockFindings } from "./public-lock.ts";
import { MINIMUM_UNIT_FILES, unitInventory } from "./unit-files.ts";

const ROOT = join(import.meta.dirname, "../..");
// The scan includes this script, so its needle must not itself appear as packaged text.
const DEVELOPMENT_SWITCH = ["early", "window"].join("-");

// Shared by the permanent refusal rule and the private filename audit.
export const LANE_DOCS = [
  "docs/cloud-runner-plan.md",
  "docs/cloud-mac-plan.md",
  "docs/mac-gate-rule-plan.md",
  "docs/parallel-suites-plan.md",
  "docs/run-efficiency-plan.md",
  "docs/imac-runner.md",
  "docs/small-batch-merges-plan.md",
  "docs/lighter-gates-plan.md",
  "docs/test-optimisation-plan.md",
  "docs/test-speed-plan.md",
] as const;

/**
 * Never exported, whatever the rules say: the working notes and procedures for Claude, the cloud
 * task logs, the scripts and notes about the API key and the backups, and LEAP until it is released
 * (D5): its package and its detailed design, `docs/leap.md`; and, decided 8 December 2026 ("tests
 * and test tools public; our own test machines' scripts, ledgers and test plans private"), the
 * scripts that drive our own test machines and the session hooks, with the tests that run or read
 * them (`PRIVATE_TESTS`). Each is a path or a folder ending in "/".
 */
export const PRIVATE_TESTS = [
  "test/agy-run-script.test.ts",
  "test/claude-api.test.ts",
  "test/cloud-baseline.test.ts",
  "test/cloud-mac.test.ts",
  "test/cloud-runner.test.ts",
  "test/dev-backup-script.test.ts",
  "test/dev-key-name.test.ts",
  "test/explorer/",
  "test/found-by.test.ts",
  "test/handoff-carry.acceptance.test.ts",
  "test/handoff-start.test.ts",
  "test/hooks.test.ts",
  "test/known-check.test.ts",
  "test/linux-gate.test.ts",
  "test/mac-lanes.test.ts",
  "test/mac-queue-guard.test.ts",
  "test/mac-queue.test.ts",
  "test/merge-message.test.ts",
  "test/nfc-names.test.ts",
  "test/night-rerun.test.ts",
  "test/oak-lane.test.ts",
  "test/order-hunt.test.ts",
  "test/public-no-name.test.ts",
  "test/second-look-hook.test.ts",
  "test/verdict-line.test.ts",
  "test/windows-gate.test.ts",
  "vitest.explorer.config.ts",
];

export const PRIVATE_RUNNERS = [
  "scripts/cloud/",
  "scripts/githooks/",
  "scripts/agy-run.sh",
  "scripts/commit-tests.sh",
  "scripts/at-priority.pl",
  "scripts/handoff-start.sh",
  "scripts/hook-lane.sh",
  "scripts/mac-queue.sh",
  "scripts/hooks/",
  "scripts/claude-api.sh",
  "scripts/dev-backup.sh",
  "scripts/mac-queue-guard.mjs",
];

const escapePattern = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const runnerPaths = [...PRIVATE_TESTS, ...PRIVATE_RUNNERS].map(
  (p) => `^${escapePattern(p)}${p.endsWith("/") ? "" : "$"}`,
);
const runnerTests = PRIVATE_TESTS.filter((p) => p.endsWith(".test.ts")).map((p) =>
  escapePattern(basename(p)),
);
export const RUNNER_PATH = new RegExp(
  [
    ...runnerPaths,
    `(?:^|/)(?:${runnerTests.join("|")}|(?:handoff-[^/]*|imac-run|dev-backup[^/]*)\\.test\\.ts)$`,
  ].join("|"),
  "i",
);

export const NEVER = [
  ...PRIVATE_RUNNERS,
  "scripts/release/audit.ts",
  ...PRIVATE_TESTS,
  "CLAUDE.md",
  "CLAUDE.local.md",
  "REVIEW.md",
  ".claude/",
  "docs/cloud-tasks/",
  "docs/claude-md-plan.md",
  "docs/dev-backup.md",
  // The whole design stays with the maintainer, whatever the list says (16 December 2026).
  "docs/design-doc.md",
  // Claude's drafts for the maintainer's own GitHub account, rewritten by the maintainer: never public as drafts.
  "docs/launch-saved-replies.md",
  `scripts/${DEVELOPMENT_SWITCH}.sh`,
  "test/dock-preview-script.test.ts",
  "docs/dock-step3-plan.md",
  "packages/leap/",
  "docs/leap.md",
  "spike/",
  "runs/",
  "fixtures/merge-receipts/",
  "test/release-private.test.ts",
  ...LANE_DOCS,
];

/** The rules from `release/export.txt`: each a path or folder, let in or (`!`) taken out. */
export function readRules(text: string): { path: string; out: boolean }[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => (l.startsWith("!") ? { path: l.slice(1), out: true } : { path: l, out: false }));
}

const under = (path: string, rule: string) =>
  rule.endsWith("/") ? path.startsWith(rule) : path === rule;

/** Names never exported wherever they are, in any case: Claude's working notes and settings. */
const NEVER_ANYWHERE = new Set([
  "claude.md",
  "claude.local.md",
  ".claude",
  ".claude.json",
  ".mcp.json",
  ".env",
]);

/** Whether a path is on the never list: compared in any case, and those names at any depth. */
export function never(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower.split("/").some((part) => NEVER_ANYWHERE.has(part) || part.startsWith(".env.")))
    return true;
  return RUNNER_PATH.test(path) || NEVER.some((n) => under(lower, n.toLowerCase()));
}

/** Whether a path goes public: the last rule that matches it decides, and NEVER always wins. */
export function exported(path: string, rules: { path: string; out: boolean }[]): boolean {
  if (never(path)) return false;
  let keep = false;
  for (const r of rules) if (under(path, r.path)) keep = !r.out;
  return keep;
}

/**
 * Whether some rule names a path, to let it in or take it out: a path no rule names was never
 * decided, and the export's test refuses that for every tracked file.
 */
export function decided(path: string, rules: { path: string; out: boolean }[]): boolean {
  return never(path) || rules.some((r) => under(path, r.path));
}

const PICTURE = /\.(png|jpe?g|gif|webp|svg|ico|icns|pdf|heic|tiff?|bmp|avif)$/i;
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** Whether something is at a path, a link to nowhere included. */
const lstatExists = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

function filesUnder(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p, base));
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out.sort();
}

/** Only the CLI reader may name the development switch in an export. */
export function developmentSwitchFindings(dir: string): string[] {
  const readers = new Set(["apps/cli/src/dock-preview.ts", "apps/cli/dist/dock-preview.js"]);
  return filesUnder(dir)
    .filter(
      (file) => !readers.has(file) && readFileSync(join(dir, file)).includes(DEVELOPMENT_SWITCH),
    )
    .map((file) => `development switch: ${DEVELOPMENT_SWITCH} in ${file}`);
}

type Rules = ReturnType<typeof readRules>;

/**
 * The one link the export holds: the sample notebook's, which its tests follow to see that Pompom
 * never reads outside a notebook. The private strings scan refuses every entry that is neither a
 * file nor a folder, so this one is let through by its exact path and where it leads, nothing else.
 */
const KNOWN_LINK = {
  path: "fixtures/sample-vault/Attachments/outside-link.md",
  target: "../../../README.md",
};
export function withoutKnownLink<T extends { rule: number; name: string }>(
  dir: string,
  hits: T[],
): T[] {
  const path = join(dir, KNOWN_LINK.path);
  const known =
    lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() &&
    readlinkSync(path) === KNOWN_LINK.target;
  return known
    ? hits.filter((h) => h.rule !== 0 || h.name.replace(/^\.\//, "") !== KNOWN_LINK.path)
    : hits;
}

/**
 * What may be the start of the same name: letters or figures right before, or a word with a capital
 * first, in any alphabet that has them, parted by spaces (a no-break one too) or one line break.
 */
const SAME_NAME =
  /[\p{Lu}\p{Lt}\p{Ll}\p{N}_]$|[\p{Lu}\p{Lt}][\p{L}\p{M}\p{N}_.'’-]*[^\S\r\n]*(?:[^\S\r\n]|\r?\n)[^\S\r\n]*$/u;

/**
 * The private strings' findings less the exact words allowed in an exact file: the file is read
 * again with only those blanked, so the same string anywhere else in it is still a finding. Words
 * that are part of a longer word or name ("Ann Quill et al." for "Quill et al.") are not blanked.
 */
export function withoutAllowedWords<T extends { rule: number; name: string }>(
  dir: string,
  hits: T[],
  strings: Needle[],
  allowed: { path: string; value: string }[],
): T[] {
  // Every byte one character, so a file that is not UTF-8 is read as it is.
  const latin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1");
  const part = /[A-Za-z0-9_]/;
  return hits.filter((h) => {
    const path = h.name.replace(/^\.\//, "");
    const words = allowed.filter((a) => a.path === path).map((a) => latin1(a.value));
    const string = strings.find((s) => s.rule === h.rule);
    if (!string || words.length === 0 || !lstatSync(join(dir, path)).isFile()) return true;
    let text = readFileSync(join(dir, path)).toString("latin1");
    for (const w of words)
      text = text.replaceAll(w, (found, at: number, whole: string) => {
        const before = whole.slice(Math.max(0, at - 400), at);
        const after = whole[at + found.length] ?? "";
        const longer =
          (part.test(found[0] ?? "") &&
            SAME_NAME.test(Buffer.from(before, "latin1").toString("utf8"))) ||
          (part.test(found.at(-1) ?? "") && part.test(after));
        return longer ? found : " ".repeat(found.length);
      });
    return (
      string.test(latin1(path)) ||
      textViews(Buffer.from(text, "latin1")).views.some((v) => string.test(v))
    );
  });
}

/** Use this checkout's private policy, also when the selected files come from another commit. */
function auditHits(
  root: string,
  inventory: string[],
  rules: Rules,
  selected: string[],
): string[] | undefined {
  const hits = privatePolicy({ root, inventory, rules, selected });
  return hits?.every((h) => typeof h === "string") ? (hits as string[]) : undefined;
}

/** The exact words the private strings may find, each in its own file; none if it cannot be read. */
const allowedWords = () =>
  (privatePolicy({ exceptions: true }) ?? []) as { path: string; value: string }[];

function privatePolicy(input: object): unknown[] | undefined {
  try {
    const found = execFileSync(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        join(import.meta.dirname, "audit.ts"),
      ],
      {
        input: JSON.stringify(input),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const answer: unknown = JSON.parse(found);
    if (Array.isArray(answer)) return answer;
  } catch {
    // A missing private policy or an unreadable input must close the gate.
  }
  return undefined;
}

const auditSummary = (hits: string[] | undefined) =>
  hits === undefined
    ? "Release audit could not check the selection."
    : `Release audit: ${hits.length} hit${hits.length === 1 ? "" : "s"}`;

function auditSource(root: string): number {
  root = realpathSync(root);
  const manifest = join(root, "release/export.txt");
  if (realpathSync(manifest) !== manifest || !lstatSync(manifest).isFile())
    throw new Error("The release selection must be a regular file in the repository.");
  const rules = readRules(readFileSync(manifest, "utf8"));
  const inventory = [
    ...new Set(
      execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean),
    ),
  ];
  const selected = inventory.filter(
    (file) =>
      exported(file, rules) && lstatSync(join(root, file), { throwIfNoEntry: false }) !== undefined,
  );
  const hits = auditHits(root, inventory, rules, selected);
  // Where each one is, so it can be put right; the words found are never printed.
  for (const hit of hits ?? []) console.log(hit);
  console.log(auditSummary(hits));
  return hits?.length === 0 ? 0 : 1;
}

export interface ExportOptions {
  root?: string;
  out: string;
  commit: string;
  strings: string;
  names?: boolean;
  checkOnly?: boolean;
  noGitleaks?: boolean;
}

/** Export the committed tree. Check-only findings never authorise publication. */
export function runExport(options: ExportOptions): number {
  const root = options.root ?? ROOT;
  const out = resolve(options.out);
  if (options.noGitleaks && !options.checkOnly)
    throw new Error("--no-gitleaks is only allowed with --check-only");
  if (lstatExists(out) && lstatSync(out).isSymbolicLink())
    throw new Error("The output folder must not be a symbolic link.");
  if (existsSync(out) && readdirSync(out).length)
    throw new Error(`${out} is not empty: the export goes into a fresh folder.`);
  // The files beside it are made fresh too, never written through something already there.
  const base = options.checkOnly ? join(out, ".export-check/snapshot") : out;
  const reports = options.checkOnly ? join(out, ".export-check") : `${out}.export-check`;
  for (const side of [
    `${base}.sha256`,
    `${base}.to-look-at`,
    ...(options.checkOnly ? [] : [reports]),
  ])
    if (lstatExists(side)) throw new Error(`${side} is already there: move it away first.`);
  mkdirSync(out, { recursive: true });
  mkdirSync(reports, { recursive: true });
  const findings: string[] = [];

  // The commit's own files, as git holds them: nothing from the working folder.
  const commit = execFileSync("git", ["rev-parse", "--verify", `${options.commit}^{commit}`], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  if (options.checkOnly)
    writeFileSync(
      join(out, "CHECK-ONLY-NOT-FOR-PUBLISHING"),
      `Diagnostic export of ${commit}. This folder is never publishable.\n`,
    );
  const rules = readRules(
    execFileSync("git", ["show", `${commit}:release/export.txt`], { cwd: root, encoding: "utf8" }),
  );
  // macOS's per-user tmpdir is too long once unit fixtures append their Unix-socket paths.
  const work = mkdtempSync(
    join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "pompom-export-"),
  );
  try {
    const tar = join(work, "tree.tar");
    execFileSync("git", ["archive", "--format=tar", "-o", tar, commit], { cwd: root });
    const tree = join(work, "tree");
    mkdirSync(tree);
    execFileSync("tar", ["-xf", tar, "-C", tree]);
    const inventory = filesUnder(tree);
    const selected = inventory.filter((file) => exported(file, rules));
    const refuseAudit = (hits: string[] | undefined): number => {
      const finding = auditSummary(hits);
      const report = { commit, publishable: false, findings: [finding], stages: [] };
      writeFileSync(join(reports, "results.json"), `${JSON.stringify(report)}\n`);
      // Where each one is, the notices' own included; the words found are never printed.
      for (const hit of hits ?? []) console.log(hit);
      console.log(finding);
      return 1;
    };
    const hits = auditHits(tree, inventory, rules, selected);
    if (hits?.length !== 0) return refuseAudit(hits);
    for (const f of selected) {
      mkdirSync(dirname(join(out, f)), { recursive: true });
      cpSync(join(tree, f), join(out, f), { verbatimSymlinks: true });
    }
    prunePublicLock(out, selected);

    // The notices, and every package's licence accepted.
    // The source's: no system's native parts, which each package's notices name for its own system.
    const packages = packagesOf(root).filter((p) => !isNativePart(p.name));
    for (const p of packages)
      if (!licenceAccepted(p.license, p.name))
        findings.push(`licence: ${p.name} ${p.version} is ${p.license}, which needs a look`);
    const given = (name: string) => {
      const f = join(tree, "release/licences", `${byHandName(name)}.txt`);
      return existsSync(f) ? readFileSync(f, "utf8") : undefined;
    };
    const notices = noticesText(packages, dataNotices(tree), given);
    const generated = join(work, "generated");
    mkdirSync(generated);
    const noticeFile = "THIRD_PARTY_NOTICES.txt";
    writeFileSync(join(generated, noticeFile), notices);
    const noticeHits = auditHits(generated, inventory, rules, [noticeFile]);
    if (noticeHits?.length !== 0) return refuseAudit(noticeHits);
    cpSync(join(generated, noticeFile), join(out, noticeFile));
    if (notices.includes("(no licence text found)"))
      findings.push("notices: a package ships no licence text; put it in release/licences/");

    const files = filesUnder(out);
    findings.push(...developmentSwitchFindings(out));
    // Exact fixture values are permitted only in the files recorded in this commit.
    const fixtures = readSecretFixtures(join(tree, "release/secret-fixtures.json"));
    findings.push(...secretFindings(out, fixtures));
    if (!options.noGitleaks)
      findings.push(
        ...gitleaksFindings(out, execFileSync, fixtures, join(reports, "gitleaks.json")),
      );
    else
      console.log("gitleaks skipped explicitly for check-only; this is not a publishable export.");
    // The private strings, over the export as one archive.
    if (existsSync(options.strings)) {
      const text = readFileSync(options.strings, "utf8");
      const needles = readStrings(text);
      // Fewer than a few strings is a file emptied by mistake: the gate would pass anything.
      if (needles.length < 5)
        throw new Error(
          `${options.strings} holds ${needles.length} strings: at least 5 are needed.`,
        );
      const gz = join(work, "export.tar.gz");
      // Plain entries only: no extended attributes or Mac metadata, which the scan refuses to guess at.
      // Only bsdtar (the Mac's) knows --no-mac-metadata; GNU tar, on Linux, refuses it.
      const bsd = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar");
      execFileSync(
        "tar",
        [...(bsd ? ["--no-mac-metadata"] : []), "--no-xattrs", "-czf", gz, "-C", out, "."],
        { env: { ...process.env, COPYFILE_DISABLE: "1" } },
      );
      const hits = withoutAllowedWords(
        out,
        withoutKnownLink(out, scanArchive(readFileSync(gz), needles, gz).hits),
        needles,
        allowedWords(),
      );
      if (hits.length)
        findings.push(
          `private strings:\n${report(hits, text, { names: options.names }).join("\n")}`,
        );
    } else findings.push(`private strings: no strings file at ${options.strings}`);

    // Pictures: each by its hash; those not yet looked at, copied out for a person to look at.
    const looked = JSON.parse(
      readFileSync(join(tree, "release/pictures-looked-at.json"), "utf8"),
    ) as Record<string, Look>;
    const toLook = `${base}.to-look-at`;
    let pictures = 0;
    let unseen = 0;
    // A picture is known by its bytes as well as its name, and pictures written inside a file
    // (data: addresses) count too: each is looked at, whatever it is called.
    for (const f of files) {
      const bytes = readFileSync(join(out, f));
      const found: { hash: string; bytes: Buffer; name: string }[] = [];
      if (PICTURE.test(f) || pictureKind(bytes))
        found.push({ hash: sha256(bytes), bytes, name: f });
      for (const p of dataPictures(f, bytes.toString("latin1")))
        found.push({
          hash: p.sha256,
          bytes: p.bytes,
          name: `${f}.inside-${found.length}-${p.sha256.slice(0, 12)}.${p.ext}`,
        });
      const seen = new Set<string>();
      for (const p of found) {
        pictures++;
        // The same picture twice in one file is looked at once.
        if (looked[p.hash] || seen.has(p.hash)) continue;
        seen.add(p.hash);
        unseen++;
        mkdirSync(join(toLook, dirname(p.name)), { recursive: true });
        writeFileSync(join(toLook, p.name), p.bytes, { flag: "wx" });
      }
    }
    if (unseen)
      findings.push(`pictures: ${unseen} of ${pictures} not yet looked at, copied to ${toLook}`);

    // The snapshot: every file's hash, and one hash over them all.
    const manifest = files.map((f) => `${sha256(readFileSync(join(out, f)))}  ${f}`).join("\n");
    writeFileSync(`${base}.sha256`, `${manifest}\n`, { flag: "wx" });
    console.log(`Exported ${selected.length} files of ${commit.slice(0, 12)} to ${out}.`);
    console.log(`Snapshot: ${sha256(`${manifest}\n`)} (each file's hash in ${base}.sha256).`);
    if (findings.length) {
      console.log(`\n${findings.length} finding(s); nothing here may be published:\n`);
      for (const f of findings) console.log(`- ${f}`);
    } else console.log("No findings.");
    if (options.checkOnly) {
      const status = checkExport(out, work, root, findings, reports, commit, true);
      console.log(`CHECK-ONLY: ${findings.length} scan findings`);
      return status;
    }
    if (findings.length) {
      writeFileSync(
        join(reports, "results.json"),
        `${JSON.stringify(
          {
            commit,
            publishable: false,
            findings,
            stages: ["install", "tsc", "unit"].map((name) => ({
              name,
              status: null,
              reason: "Not run: scan findings",
            })),
          },
          null,
          2,
        )}\n`,
      );
      return 1;
    }
    // The checked tree must not acquire dependencies or generated files in the publication folder.
    const checked = join(work, "checked");
    cpSync(out, checked, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    return checkExport(checked, work, root, findings, reports, commit, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export interface SecretFixture {
  value: string;
  files: string[];
}

export function readSecretFixtures(file: string): SecretFixture[] {
  const entries: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) =>
        !entry ||
        typeof entry.value !== "string" ||
        !entry.value ||
        entry.value.length > 60 ||
        !/(?:TEST|EXAMPLE|BENCH|SHOTS|hunter2)/.test(entry.value) ||
        /^(?:gh[pousr]_|github_pat_|AKIA|sk-ant-api03-)/.test(entry.value) ||
        !Array.isArray(entry.files) ||
        !entry.files.length ||
        entry.files.some(
          (f: unknown) =>
            typeof f !== "string" ||
            !f ||
            /[*?[\]{}\\:]/.test(f) ||
            f.startsWith("/") ||
            f.split("/").includes(".."),
        ),
    )
  )
    throw new Error(
      "Invalid release/secret-fixtures.json: exact values and file paths are required.",
    );
  return entries;
}

/** The entire matched value must be allowed, not just a prefix or the first match in a file. */
export function secretFindings(dir: string, fixtures: SecretFixture[]): string[] {
  const findings: string[] = [];
  for (const file of filesUnder(dir)) {
    const text = readFileSync(join(dir, file)).toString("latin1");
    if ([".gitleaks.toml", ".gitleaksignore"].includes(basename(file).toLowerCase()))
      findings.push(`gitleaks override file: ${file}`);
    if (text.toLowerCase().includes(["gitleaks", "allow"].join(":")))
      findings.push(`gitleaks inline suppression: ${file}`);
    for (const [what, pattern] of SECRETS) {
      const matches = text.matchAll(
        new RegExp(pattern.source, pattern.flags.replace("g", "") + "g"),
      );
      if (
        [...matches].some((m) => !fixtures.some((f) => f.value === m[0] && f.files.includes(file)))
      )
        findings.push(`secret: ${what} in ${file}`);
    }
  }
  return findings;
}

/** Exact fixture exceptions are ANDed with exact paths; the built-in rules always stay on. */
export function gitleaksConfig(fixtures: SecretFixture[]): string {
  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    "[extend]\nuseDefault = true\n" +
    fixtures
      .map(
        (f) =>
          `\n[[allowlists]]\ncondition = "AND"\nregexTarget = "secret"\nregexes = [${JSON.stringify(`^${escapeRegex(f.value)}$`)}]\npaths = [${f.files.map((p) => JSON.stringify(`^${escapeRegex(p)}$`)).join(", ")}]\n`,
      )
      .join("")
  );
}

export function gitleaksFindings(
  dir: string,
  run: typeof execFileSync = execFileSync,
  fixtures: SecretFixture[] = [],
  reportPath?: string,
): string[] {
  const work = mkdtempSync(join(tmpdir(), "pompom-gitleaks-"));
  const config = join(work, "config.toml");
  const ignore = join(work, "ignore");
  const rawReport = join(work, "report.json");
  const findings: string[] = [];
  try {
    // This configuration is generated only from the snapshot's validated fixture list.
    writeFileSync(config, gitleaksConfig(fixtures));
    writeFileSync(ignore, "");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GITLEAKS_")),
    );
    let failure: { code?: string; status?: number | null; signal?: string | null } | undefined;
    try {
      run(
        "gitleaks",
        [
          "dir",
          resolve(dir),
          "--no-banner",
          "--redact=100",
          "--exit-code",
          "1",
          "--config",
          config,
          "--gitleaks-ignore-path",
          ignore,
          "--ignore-gitleaks-allow",
          "--report-format",
          "json",
          "--report-path",
          rawReport,
        ],
        { cwd: work, env, stdio: "pipe", timeout: 600_000 },
      );
    } catch (e) {
      failure = e as typeof failure;
    }
    const locations: { file: string; line: number; rule: string }[] = [];
    if (existsSync(rawReport)) {
      try {
        const entries: unknown = JSON.parse(readFileSync(rawReport, "utf8"));
        if (
          !Array.isArray(entries) ||
          entries.some(
            (e) =>
              !e ||
              typeof e.File !== "string" ||
              typeof e.RuleID !== "string" ||
              !Number.isInteger(e.StartLine),
          )
        )
          throw new Error("Invalid report");
        for (const e of entries) {
          const file = e.File.startsWith(resolve(dir)) ? relative(dir, e.File) : e.File;
          locations.push({ file, line: e.StartLine, rule: e.RuleID });
          findings.push(`gitleaks: ${e.RuleID} in ${file}:${e.StartLine}`);
        }
      } catch {
        findings.push("gitleaks: invalid JSON report; scan not verified");
      }
    } else if (!failure) findings.push("gitleaks: missing JSON report; scan not verified");
    if (failure && !(failure.status === 1 && locations.length && !failure.code && !failure.signal))
      findings.push(
        failure.code === "ENOENT"
          ? "gitleaks: not installed; install gitleaks before exporting"
          : `gitleaks: scan failed (${failure.code ?? failure.signal ?? `exit ${failure.status ?? "unknown"}`})`,
      );
    if (reportPath)
      writeFileSync(reportPath, `${JSON.stringify({ findings, locations }, null, 2)}\n`);
    return findings;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A successful runner exit is insufficient if a test file disappeared from the report. */
export function unitReportFailures(
  report: string,
  root: string,
  expected: string[],
): { file: string | null; reason: string }[] {
  try {
    const result = JSON.parse(readFileSync(report, "utf8"));
    if (!Array.isArray(result.testResults)) throw new Error("Missing testResults");
    const failures: { file: string | null; reason: string }[] = [];
    const seen = new Set<string>();
    const roots = [resolve(root), realpathSync(root)].map((p) => p.replaceAll("\\", "/"));
    for (const suite of result.testResults) {
      if (typeof suite.name !== "string") throw new Error("Missing suite name");
      const name = suite.name.replaceAll("\\", "/");
      const base = roots.find((p) => name.startsWith(`${p}/`));
      const file = base ? name.slice(base.length + 1) : name;
      seen.add(file);
      if (suite.status === "failed") {
        const messages = (suite.assertionResults ?? [])
          .filter((a: { status: string }) => a.status === "failed")
          .map(
            (a: { fullName: string; failureMessages?: string[] }) =>
              `${a.fullName}: ${(a.failureMessages ?? []).join("\n")}`,
          );
        failures.push({
          file,
          reason: messages.join("\n") || suite.message || "Suite failed before assertions",
        });
      }
    }
    for (const file of expected)
      if (!seen.has(file))
        failures.push({ file, reason: "Expected unit file missing from Vitest report" });
    if (result.success === false && !failures.length)
      failures.push({ file: null, reason: "Vitest reported failure; see unit.log" });
    return failures;
  } catch {
    return [{ file: null, reason: "Vitest JSON report missing or invalid; see unit.log" }];
  }
}

/** Install and test the exported files with disposable home, caches and a copy of the local store. */
function checkExport(
  out: string,
  work: string,
  root: string,
  findings: string[],
  reports: string,
  commit: string,
  checkOnly: boolean,
): number {
  const lockFindings = publicLockFindings(out, filesUnder(out));
  findings.push(...lockFindings);
  const inventory = unitInventory(out);
  const home = join(work, "home");
  const temp = join(work, "tmp");
  mkdirSync(home);
  mkdirSync(temp);
  // pnpm records the store used by this install. Reading it avoids an inherited store-dir
  // override accidentally pointing at a different, empty store. Never mutate the source store.
  const modules = join(root, "node_modules/.modules.yaml");
  const recorded = existsSync(modules)
    ? readFileSync(modules, "utf8").match(/^[ \t]*"?storeDir"?:[ \t]*"?([^"\r\n]+)"?,?$/m)?.[1]
    : undefined;
  const store = join(work, "store");
  const cache = join(home, ".cache/pnpm");
  const sourceCache =
    process.platform === "darwin"
      ? join(homedir(), "Library/Caches/pnpm")
      : join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "pnpm");
  if (recorded && existsSync(recorded)) {
    console.log(`Copying local pnpm store from ${recorded} for an offline install.`);
    cpSync(recorded, join(store, basename(recorded)), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    });
    // pnpm's offline resolver also reads registry metadata outside its content store.
    if (existsSync(sourceCache))
      cpSync(sourceCache, cache, { recursive: true, mode: constants.COPYFILE_FICLONE });
  } else
    console.log(
      `No installed pnpm store is available at ${recorded ?? modules}; offline install may fail.`,
    );
  const env: NodeJS.ProcessEnv = {
    PATH: [
      dirname(process.execPath),
      ...(process.env.PATH ?? "")
        .split(delimiter)
        .filter((p) => p && !p.includes("node_modules") && !p.startsWith(root)),
    ].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    PNPM_HOME: join(home, "pnpm"),
    npm_config_store_dir: store,
    npm_config_cache: join(home, "npm-cache"),
    npm_config_offline: "true",
    CI: "true",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  };
  const pnpm = process.env.npm_execpath ?? "pnpm";
  const jsEntry = /\.[cm]?js$/i.test(pnpm);
  const stages = [
    { name: "install", args: ["install", "--frozen-lockfile", "--offline"] },
    { name: "tsc", args: ["exec", "tsc", "-b"] },
    {
      name: "unit",
      args: [
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.unit.config.ts",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${join(reports, "unit.json")}`,
      ],
    },
  ].map(({ name, args }) => {
    const log = join(reports, `${name}.log`);
    console.log(`Checking export: pnpm ${args.join(" ")} (log: ${log})`);
    const fd = openSync(log, "wx");
    try {
      const result = spawnSync(
        jsEntry ? process.execPath : pnpm,
        [
          ...(jsEntry ? [pnpm] : []),
          "--config.verifyDepsBeforeRun=false",
          "--config.offline=true",
          "--config.fetchRetries=0",
          `--config.cacheDir=${cache}`,
          "--store-dir",
          store,
          "--state-dir",
          join(home, "pnpm-state"),
          ...args,
        ],
        {
          cwd: out,
          env,
          stdio: ["ignore", fd, fd],
        },
      );
      let status = result.status ?? 1;
      if (result.error) writeFileSync(fd, `${result.error.message}\n`);
      const failures: { file: string | null; reason: string }[] = [];
      if (result.error || result.signal)
        failures.push({
          file: null,
          reason: result.error?.message ?? `Terminated by ${result.signal}`,
        });
      if (name === "tsc") {
        for (const line of readFileSync(log, "utf8").split("\n")) {
          const diagnostic = line.match(/^(.+?)\(\d+,\d+\): (error TS\d+:.*)$/);
          if (diagnostic?.[1] && diagnostic[2])
            failures.push({ file: diagnostic[1], reason: diagnostic[2] });
        }
      }
      if (name === "unit") {
        if (inventory.files.length < MINIMUM_UNIT_FILES)
          failures.push({
            file: null,
            reason: `Unit inventory has ${inventory.files.length} files; minimum is ${MINIMUM_UNIT_FILES}`,
          });
        failures.push(...unitReportFailures(join(reports, "unit.json"), out, inventory.files));
        if (failures.length) status = 1;
      }
      if (status !== 0 && !failures.length)
        failures.push({ file: null, reason: `Exit ${status}; see ${log}` });
      console.log(`${name}: ${status === 0 ? "PASS" : `FAIL (exit ${status})`}`);
      return { name, status, signal: result.signal, log, failures };
    } finally {
      closeSync(fd);
    }
  });
  writeFileSync(
    join(reports, "results.json"),
    `${JSON.stringify(
      {
        commit,
        checkOnly,
        publishable: !checkOnly && !findings.length && stages.every((s) => s.status === 0),
        findings,
        stages,
        minimumUnitFileCount: MINIMUM_UNIT_FILES,
        expectedUnitFiles: inventory.files,
        expectedUnitFileCount: inventory.files.length,
        excludedBrowserFiles: inventory.browser,
      },
      null,
      2,
    )}\n`,
  );
  return (!checkOnly && lockFindings.length) || stages.some((s) => s.status !== 0) ? 1 : 0;
}

export function main(args = process.argv.slice(2), root?: string): number {
  if (args.length === 1 && args[0] === "--audit") {
    try {
      return auditSource(root ?? process.cwd());
    } catch {
      console.error("Release audit could not read the source selection.");
      return 1;
    }
  }
  root ??= ROOT;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      commit: { type: "string", default: "HEAD" },
      strings: {
        type: "string",
        default: join(outRoot(), "friends-bundle", "private-strings.txt"),
      },
      names: { type: "boolean", default: false },
      "check-only": { type: "boolean", default: false },
      "no-gitleaks": { type: "boolean", default: false },
    },
  });
  const out = positionals[0];
  if (!out || positionals.length !== 1)
    throw new Error(
      "Usage: export.ts <out folder> [--commit <rev>] [--check-only [--no-gitleaks]] [--strings <file>]",
    );
  if (!values["check-only"] && !existsSync(values.strings)) {
    console.error(
      "Private strings are missing; set POMPOM_RUNS to their root folder or use --strings.",
    );
    return 1;
  }
  return runExport({
    root,
    out,
    commit: values.commit,
    strings: values.strings,
    names: values.names,
    checkOnly: values["check-only"],
    noGitleaks: values["no-gitleaks"],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
