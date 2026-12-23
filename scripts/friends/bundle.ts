// Make a bundle ready for the friends and check it: its licence notices written in, the archive made
// again with no owner names or extended attributes, that archive's bytes hashed and unpacked afresh,
// every check in check.ts run on what was unpacked, and on a pass the hash recorded in
// release/bundle-checks/, the only hashes the friends' link may serve. Pictures not looked at yet
// are written out to look at.
//
//   pnpm bundle && pnpm friends:bundle build/bundle/pompom-<version>-<system>-<processor>
//
// The private strings are kept outside the repository (--strings, by default
// private run notes); without them nothing passes.
//
// With --release, the release workflow's run on each system (docs/release-workflow.md): the same
// checks on the archive the release will carry, but no feedback form (that is the friends'), the
// record written beside the archive (<archive>.check.json) rather than into release/bundle-checks,
// and pictures not looked at only named, not written out. No private strings: the build runs
// dependency code, so the release looks for them in a job of its own that installs nothing
// (scripts/release/private-strings.ts). And no name in the log: each finding gives a hash of its
// path, as a name could hold a private string (--names, refused on GitHub's runners, shows them).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isFormAddress } from "../../apps/web/src/feedback.ts";
import {
  hostTarget,
  isTarget,
  isWindows,
  neutralTar,
  neutralZip,
  nodeFor,
  type Target,
} from "../bundle/sources.ts";
import { outRoot } from "../out-dir.ts";
import {
  byHandName,
  checkBundle,
  dataNotices,
  type Finding,
  type Look,
  noticesText,
  packagesFor,
  packagesOf,
  readKnownLeaks,
  readsAsTarDoes,
  readsAsUnzipDoes,
  windowsLibvips,
} from "./check.ts";

const HERE = join(import.meta.dirname, "../..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    /** The repository the bundle was built from, if not this one. */
    root: { type: "string", default: HERE },
    release: { type: "boolean", default: false },
    names: { type: "boolean", default: false },
    strings: {
      type: "string",
      default: join(outRoot(), "friends-bundle", "private-strings.txt"),
    },
  },
});
const given = positionals[0] ? resolve(positionals[0]) : undefined;
if (!given || !existsSync(join(given, "VERSION")))
  throw new Error("Give the bundle's folder: build/bundle/pompom-<version>-<system>-<processor>");
if (lstatSync(given).isSymbolicLink())
  throw new Error("Give the bundle's folder itself, not a link to it.");
const folder = realpathSync(given);
const ROOT = realpathSync(resolve(values.root));
if (!values.release && !existsSync(values.strings)) {
  console.error(
    "Private strings are missing; set POMPOM_RUNS to their root folder or use --strings.",
  );
  process.exit(1);
}
if (values.names && process.env.GITHUB_ACTIONS)
  throw new Error("--names shows the files' names: never on GitHub's runners.");
/** How a finding's path is shown: in the release's log, only its hash. */
const shown = (path: string) =>
  values.release && !values.names
    ? `#${createHash("sha256").update(path).digest("hex").slice(0, 16)}`
    : path;
const extraFindings: Finding[] = [];

// 0. The feedback form the friends' Pompom opens: a Google Form's address, set before their build.
const formFile = join(ROOT, "apps/web/src/feedback.ts");
const form = existsSync(formFile)
  ? /FEEDBACK_FORM =\s*"([^"]*)"/.exec(readFileSync(formFile, "utf8"))?.[1]
  : undefined;
if (!values.release && (!form || !isFormAddress(form)))
  extraFindings.push({
    check: "file",
    path: "apps/web/src/feedback.ts",
    detail: "FEEDBACK_FORM is not a Google Form's address",
  });

// 1. The notices: Node's own licence, then every package, with texts given by hand where a package
// ships none.
const listed = packagesOf(ROOT);
// The bundle's own Node: this Mac's, or the one fetched for another system.
const target =
  /-((?:darwin|linux|win32)-(?:arm64|x64))$/.exec(basename(folder))?.[1] ?? hostTarget();
/** Windows' bundle is a .zip (docs/windows-build.md); the others a .tar.gz. */
const zip = isWindows(target);
if (!isTarget(target)) throw new Error(`Not a bundle's target: ${target}`);
// The native parts in the list are this computer's: the bundle carries the target's own instead.
const packages = packagesFor(listed, hostTarget() as Target, target);
const nodeLicence = (await nodeFor(target)).licence;
if (!existsSync(nodeLicence)) throw new Error(`Node's licence is missing: ${nodeLicence}`);
const byHand = (name: string) => {
  const f = join(HERE, "release/licences", `${byHandName(name)}.txt`);
  return existsSync(f) ? readFileSync(f, "utf8") : undefined;
};
// Written to a fresh file and renamed into place, never through what is there (Codex: a link
// there would have written over a file outside the bundle).
const replace = (path: string, text: string) => {
  const tmp = `${path}.${process.pid}.new`;
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, path);
};
replace(
  join(folder, "THIRD_PARTY_NOTICES.txt"),
  noticesText(
    packages,
    [
      { title: `Node.js ${process.version}`, text: readFileSync(nodeLicence, "utf8").trim() },
      ...(zip
        ? [
            {
              title:
                "Microsoft Visual C++ Runtime (vcruntime140.dll, vcruntime140_1.dll, msvcp140.dll, msvcp140_1.dll, msvcp140_atomic_wait.dll)",
              text: "Redistributable files from Microsoft's Visual C++ Redistributable, copied unchanged from a Windows Server 2025 installation of it and shipped beside node.exe under Microsoft's redistribution terms for these files (https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files). Copyright Microsoft Corporation.",
            },
            windowsLibvips(HERE),
          ]
        : []),
      ...dataNotices(ROOT),
    ],
    byHand,
  ),
);

// 2. The archive again, with the notices in it: owner and group neutral, no extended attributes,
// ACLs or Mac metadata, so nothing of this Mac's goes in beside the files.
const name = basename(folder);
const ext = zip ? ".zip" : ".tar.gz";
const archive = `${folder}${ext}`;
rmSync(archive, { force: true });
if (zip) neutralZip(archive, dirname(folder), name);
else execFileSync("tar", [...neutralTar(), "-czf", archive, "-C", dirname(folder), name]);

// 3. What is served is these bytes: hashed once, and unpacked afresh from the same bytes to check.
const bytes = readFileSync(archive);
const sum = createHash("sha256").update(bytes).digest("hex");
replace(`${archive}.sha256`, `${sum}  ${name}${ext}\n`);
const work = mkdtempSync(join(tmpdir(), "pompom-friends-check-"));
try {
  const copy = join(work, `${name}${ext}`);
  writeFileSync(copy, bytes);
  if (zip) extraFindings.push(...zipEntries(copy, name));
  // Each entry: a plain file or a folder, inside the bundle's one folder, owned by no one in
  // particular.
  const listing = (zip ? "" : execFileSync("tar", ["-tvzf", copy], { encoding: "utf8" }))
    .split("\n")
    .filter(Boolean);
  for (const line of listing) {
    // bsdtar lists "mode links owner group size month day time path"; GNU tar (Linux) lists
    // "mode owner/group size date time path".
    const m =
      /^([-d])[rwxsStT-]{9}[+@]?\s+\d+\s+(\S+)\s+(\S+)\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(
        line,
      ) ??
      /^([-d])[rwxsStT-]{9}[+@]?\s+([^/\s]+)\/(\S+)\s+\d+\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d(?::\d\d)?\s+(.+)$/.exec(
        line,
      );
    if (!m) {
      extraFindings.push({
        check: "file",
        path: line,
        detail: "an archive entry not a file or folder",
      });
      continue;
    }
    const [, , owner, group, path] = m as unknown as string[];
    if (owner !== "pompom" || group !== "pompom")
      extraFindings.push({ check: "private", path, detail: `owned by ${owner}:${group}` });
    if (
      !(path === name || path === `${name}/` || path?.startsWith(`${name}/`)) ||
      path?.includes("..")
    )
      extraFindings.push({ check: "file", path, detail: "outside the bundle's folder" });
    if (/(^|\/)\._/.test(path ?? ""))
      extraFindings.push({ check: "file", path, detail: "Mac metadata" });
  }
  if (zip) execFileSync("unzip", ["-q", copy, "-d", work]);
  else execFileSync("tar", ["-xzf", copy, "-C", work]);
  const unpacked = join(work, name);
  const compare = zip ? readsAsUnzipDoes : readsAsTarDoes;
  extraFindings.push(...compare(bytes, work, name));

  const lookedFile = join(HERE, "release/pictures-looked-at.json");
  const looked = existsSync(lookedFile)
    ? (JSON.parse(readFileSync(lookedFile, "utf8")) as Record<string, Look>)
    : {};
  const r = checkBundle(unpacked, {
    root: ROOT,
    ...(values.release ? {} : { strings: readFileSync(values.strings, "utf8") }),
    looked,
    packages,
    knownLeaks: readKnownLeaks(join(ROOT, "release/secret-scan-known.json")),
  });
  r.findings.push(...extraFindings);
  const unseen = r.pictures.filter((p) => !looked[p.sha256]);
  if (unseen.length && values.release)
    for (const p of unseen) console.log(`  not looked at: ${shown(p.where)} (${p.sha256})`);
  else if (unseen.length) {
    const to = join(outRoot(), "friends-bundle", "to-look-at");
    mkdirSync(to, { recursive: true });
    for (const p of unseen) writeFileSync(join(to, `${p.sha256.slice(0, 16)}.${p.ext}`), p.bytes);
    console.log(`${unseen.length} pictures to look at, in ${to}`);
  }
  console.log(`${r.files} files, ${r.pictures.length} pictures, ${packages.length} packages.`);
  if (r.findings.length) {
    for (const f of r.findings)
      console.log(`  ${f.check}: ${f.path ? `${shown(f.path)}: ` : ""}${f.detail}`);
    console.log(`Not passed: ${r.findings.length} findings. Nothing recorded.`);
    process.exitCode = 1;
  } else if (
    execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim() !== ""
  ) {
    // Only a bundle built from a commit can be told apart from the next one, and checked again.
    console.log("Passed, but built from a tree with uncommitted changes: not recorded.");
    process.exitCode = 1;
  } else {
    const record = values.release
      ? `${archive}.check.json`
      : join(HERE, "release/bundle-checks", `${sum}.json`);
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(
      record,
      `${JSON.stringify(
        {
          sha256: sum,
          archive: `${name}${ext}`,
          version: readFileSync(join(unpacked, "VERSION"), "utf8").trim(),
          checked: new Date().toISOString(),
          commit: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: ROOT,
            encoding: "utf8",
          }).trim(),
          files: r.files,
          pictures: r.pictures.length,
          packages: packages.length,
          // The release looks for the private strings in a job of its own.
          privateStrings: values.release ? "not here: the release's own job" : "none",
        },
        null,
        2,
      )}\n`,
    );
    console.log(`Passed. ${archive}\n${sum}\nRecorded in ${record}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

/**
 * Each entry of a .zip, as `zipinfo` lists it: a plain file or a folder, inside the bundle's one
 * folder, with no `..` and no Mac metadata. A link (`l`) or anything else is a finding.
 */
function zipEntries(
  file: string,
  name: string,
): Array<{ check: "file"; path: string; detail: string }> {
  const out: Array<{ check: "file"; path: string; detail: string }> = [];
  const lines = execFileSync("zipinfo", ["-l", file], { encoding: "utf8" }).split("\n");
  for (const line of lines) {
    const m = /^([-dl?])[rwxsStT-]{9}\s+\S+\s+\S+\s+\d+\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(
      line,
    );
    if (!m) continue;
    const [, kind, path] = m as unknown as [string, string, string];
    if (kind !== "-" && kind !== "d")
      out.push({ check: "file", path, detail: "an archive entry not a file or folder" });
    if (!(path === `${name}/` || path.startsWith(`${name}/`)) || path.split("/").includes(".."))
      out.push({ check: "file", path, detail: "outside the bundle's folder" });
    if (/(^|\/)\._|__MACOSX/.test(path)) out.push({ check: "file", path, detail: "Mac metadata" });
  }
  return out;
}
