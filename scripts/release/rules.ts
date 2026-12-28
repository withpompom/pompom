// The rules the workflows keep (docs/release-workflow.md), so a later edit cannot quietly loosen
// them: test/release-workflow.test.ts runs these on the real files, and on copies loosened one way
// at a time to show each rule bites. `pnpm release:check` runs that test with actionlint and zizmor.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const { parse } = createRequire(join(ROOT, "packages/core/package.json"))("yaml") as {
  parse: (text: string) => unknown;
};

export interface Source {
  /** The path from the repository's root, such as .github/workflows/release.yml. */
  path: string;
  text: string;
}

type Obj = Record<string, unknown>;
const isMap = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const asMap = (v: unknown): Obj => (isMap(v) ? v : {});
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** The scripts the release runs where nothing is installed: Node's own modules only. */
const SELF_CONTAINED = ["scripts/release/verify-tag.ts", "scripts/release/private-strings.ts"];

/** The workflows, the repository's own actions and the self-contained scripts, as on disk. */
export function repoSources(root = ROOT): Source[] {
  const out: Source[] = [];
  const add = (path: string) => out.push({ path, text: readFileSync(join(root, path), "utf8") });
  for (const f of readdirSync(join(root, ".github/workflows")).sort())
    if (/\.ya?ml$/.test(f)) add(`.github/workflows/${f}`);
  for (const d of readdirSync(join(root, ".github/actions")).sort())
    add(`.github/actions/${d}/action.yml`);
  for (const f of SELF_CONTAINED) add(f);
  return out;
}

/** A script that must run with nothing installed imports Node's own modules and nothing else. */
function selfContained(src: Source): string[] {
  const bad: string[] = [];
  for (const m of src.text.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
  ))
    if (!(m[1] as string).startsWith("node:"))
      bad.push(`${src.path}: imports ${m[1]}, not one of Node's own modules`);
  return bad;
}

/** The checked Node: fetched, checked against release/node-sums.json, and nothing else used. */
function checkedNode(src: Source, doc: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const steps = stepsOf(doc).map(({ step }) => step);
  if (steps.some((s) => s.uses !== undefined)) at("uses another action");
  const run = steps.map((s) => String(s.run ?? "")).join("\n");
  if (!/jq -er [^\n]*release\/node-sums\.json/.test(run) || !/sha256sum -c -/.test(run))
    at("does not check Node's archive against release/node-sums.json");
  if (!/^\s*NODE_VERSION: v\d+\.\d+\.\d+$/m.test(src.text)) at("names no exact Node version");
  return bad;
}

/** GitHub's own actions, each pinned to a full commit with its version in a comment. */
const PINNED = /^actions\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const LOCAL = /^\.\/\.github\/actions\/[a-z0-9-]+$/;

function stepsOf(doc: Obj): { where: string; step: Obj }[] {
  const out: { where: string; step: Obj }[] = [];
  for (const [id, job] of Object.entries(asMap(doc.jobs)))
    asList(asMap(job).steps).forEach((s, i) => {
      out.push({ where: `job ${id}, step ${i + 1}`, step: asMap(s) });
    });
  const runs = asMap(doc.runs);
  asList(runs.steps).forEach((s, i) => {
    out.push({ where: `step ${i + 1}`, step: asMap(s) });
  });
  return out;
}

/** Rules for every workflow and action. */
function common(src: Source, doc: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  // Every `uses:` line, with the comment after it.
  for (const line of src.text.split("\n")) {
    const m = /^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)["']?\s*(#.*)?$/.exec(line);
    if (!m) continue;
    const [, ref, comment] = m as unknown as [string, string, string | undefined];
    if (LOCAL.test(ref)) continue;
    if (!PINNED.test(ref)) at(`${ref} is not one of GitHub's own actions pinned to a full commit`);
    else if (!/^#\s*v\d+(\.\d+){0,2}\s*$/.test(comment ?? ""))
      at(`${ref} has no version comment (# vX.Y.Z)`);
  }
  for (const { where, step } of stepsOf(doc)) {
    const uses = typeof step.uses === "string" ? step.uses : "";
    const w = asMap(step.with);
    if (/^actions\/cache[@/]/.test(uses)) at(`${where}: a cache, which a later run could be fed`);
    if (/^actions\/checkout@/.test(uses) && w["persist-credentials"] !== false)
      at(`${where}: checkout keeps its credentials (persist-credentials: false)`);
    if (/^actions\/setup-node@/.test(uses) && (w["package-manager-cache"] !== false || w.cache))
      at(`${where}: setup-node caches (package-manager-cache: false, no cache)`);
  }
  for (const event of Object.keys(asMap(doc.on)))
    if (["pull_request_target", "workflow_run", "issue_comment"].includes(event))
      at(`runs on ${event}, which hands an outsider's change a privileged token`);
  return bad;
}

/** Every job a job waits for, however indirectly. */
function waitsFor(jobs: Obj, id: string, seen = new Set<string>()): Set<string> {
  for (const n of asList(asMap(jobs[id]).needs).map(String))
    if (!seen.has(n)) {
      seen.add(n);
      waitsFor(jobs, n, seen);
    }
  return seen;
}

function release(src: Source, doc: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const on = asMap(doc.on);
  const events = Object.keys(on);
  const tags = asList(asMap(on.push).tags).map(String);
  if (events.length !== 1 || events[0] !== "push" || Object.keys(asMap(on.push)).join() !== "tags")
    at(`runs on ${events.join(", ") || "nothing"}: only a pushed tag may start a release`);
  if (tags.length === 0 || tags.some((t) => !t.startsWith("v")))
    at("its tags are not all version tags (v*)");
  if (!isMap(doc.permissions) || Object.keys(doc.permissions).length > 0)
    at("permissions at the top must be {}: each job says what it needs");
  const conc = asMap(doc.concurrency);
  if (!conc.group || conc["cancel-in-progress"] !== false)
    at("no concurrency guard (a group, cancel-in-progress: false)");

  const jobs = asMap(doc.jobs);
  const verify = Object.entries(jobs).find(([, j]) =>
    stepsOf({ jobs: { x: j } }).some(({ step }) =>
      /"\$NODE" scripts\/release\/verify-tag\.ts "\$TAG"/.test(String(step.run ?? "")),
    ),
  )?.[0];
  if (!verify) at("no job checks the tag's signature (scripts/release/verify-tag.ts)");
  else if (asMap(jobs[verify])["continue-on-error"] !== undefined)
    at(`${verify} may fail without stopping the release`);

  if (verify) bad.push(...verifyJob(src, jobs, verify));
  bad.push(...builds(src, jobs));
  bad.push(...conditions(src, jobs, verify));
  bad.push(...tryJob(src, jobs));
  bad.push(...privateStrings(src, jobs));
  bad.push(...assemble(src, jobs));
  bad.push(...attest(src, jobs));

  const writers: Record<string, string[]> = {};
  for (const [id, j] of Object.entries(jobs)) {
    const job = asMap(j);
    if (verify && id !== verify && !waitsFor(jobs, id).has(verify))
      at(`job ${id} does not wait for the tag check`);
    if (!isMap(job.permissions)) {
      at(`job ${id} does not say its permissions`);
      continue;
    }
    for (const [scope, level] of Object.entries(job.permissions)) {
      if (level === "write") writers[scope] = [...(writers[scope] ?? []), id];
      else if (level !== "read" && level !== "none") at(`job ${id}: ${scope}: ${String(level)}`);
    }
  }
  const allowed: Record<string, number> = { contents: 1, "id-token": 1, attestations: 1 };
  for (const [scope, ids] of Object.entries(writers))
    if ((allowed[scope] ?? 0) < ids.length)
      at(
        `${scope}: write is given to ${ids.join(", ")}; at most ${allowed[scope] ?? 0} job may have it`,
      );
  const contentsWriter = writers.contents?.[0];
  const signer = writers["id-token"]?.[0];
  if (signer && writers.attestations?.[0] !== signer)
    at("id-token and attestations: write must be the same one job's");
  if (signer && contentsWriter === signer)
    at(`job ${signer} can both sign and change the repository`);
  for (const id of [signer, contentsWriter].filter((x): x is string => !!x)) {
    const steps = stepsOf({ jobs: { [id]: jobs[id] } });
    if (steps.some(({ step }) => /^(actions\/checkout@|\.\/)/.test(String(step.uses ?? ""))))
      at(`job ${id} holds write permissions and runs the repository's code`);
  }
  if (signer) {
    const steps = stepsOf({ jobs: { [signer]: jobs[signer] } });
    if (!steps.some(({ step }) => /^actions\/attest-build-provenance@/.test(String(step.uses))))
      at(`job ${signer} has id-token: write but makes no attestation`);
  }

  // The draft: made once, as a draft, and never published, edited or uploaded to afterwards.
  const runs = stepsOf(doc).map(({ step }) => String(step.run ?? ""));
  const creates = runs.filter((r) => /gh release create/.test(r));
  if (creates.length !== 1) at(`${creates.length} steps make a release; one must`);
  for (const r of creates)
    if (!/gh release create[^\n]*(\\\n[^\n]*)*--draft(\s|$)/.test(r))
      at("the release is not made as a draft");
  // Before it, every release is listed, drafts included, and the step goes on only on the one
  // answer "absent" from a list read whole: never `gh release view`, which can say "not found" when
  // its draft lookup failed. The guard is the step's first code, after its comments, so nothing
  // can make it conditional, and each of its branches ends in exit 1.
  const guard = new RegExp(
    [
      "^(#[^\\n]*\\n)*",
      `if ! answer=\\$\\(gh release list --repo "\\$REPO" --limit 100000 --json tagName \\\\\\n *`,
      `--jq 'if length >= 100000 then "full" elif any\\(\\.\\[\\]; \\.tagName == env\\.TAG\\) then "exists" else "absent" end'\\); then\\n`,
      " *echo [^\\n]*\\n *exit 1\\n *fi\\n",
      "( *#[^\\n]*\\n)*",
      ` *if \\[ "\\$answer" != "absent" \\]; then\\n *echo [^\\n]*\\n *exit 1\\n *fi\\n`,
    ].join(""),
  );
  for (const r of creates)
    if (/gh release view/.test(r) || !guard.test(r))
      at("the draft does not first list every release and stop on a failed list");
  // A pre-release tag (with a "-") is made a pre-release, never the latest: Pompom's updater and
  // release:mirror read releases/latest, so a release candidate published plainly would reach them.
  for (const r of creates)
    if (
      !/case "\$TAG" in \*-\*\) pre="--prerelease --latest=false" ;; esac/.test(r) ||
      !/gh release create[^\n]*--draft[^\n]*\$pre(\s|$)/.test(r)
    )
      at("a pre-release tag is not made a pre-release, kept from latest");
  for (const r of runs) {
    const more =
      /gh release (?:edit|upload|delete)|--draft[= ]false|npm publish|gh api|git push|git tag/.exec(
        r,
      );
    if (more) at(`a step does more than make a draft: ${more[0]}`);
  }
  if (contentsWriter && !creates.length) at("contents: write with no draft to make");

  // Secrets: only the private strings, in an environment; the token only where the draft is made.
  for (const [id, j] of Object.entries(jobs)) {
    const text = JSON.stringify(j);
    for (const s of text.match(/secrets\.[A-Za-z0-9_]+/g) ?? [])
      if (s !== "secrets.POMPOM_PRIVATE_STRINGS") at(`job ${id} uses ${s}`);
      else if (!asMap(j).environment) at(`job ${id} uses ${s} outside an environment`);
    if (/secrets\.GITHUB_TOKEN/.test(text)) at(`job ${id} hands the token to its steps`);
    else if (/github\.token/.test(text) && id !== contentsWriter) {
      // The tag check's fetch of main and the tag alone: read-only, in that one step's env.
      const fetches = stepsOf({ jobs: { [id]: j } }).filter(({ step }) =>
        /github\.token/.test(JSON.stringify(step)),
      );
      const only =
        id === verify &&
        JSON.stringify({ ...asMap(j), steps: undefined }).match(/github\.token/) === null &&
        fetches.length === 1 &&
        /^\$\{\{ github\.token \}\}$/.test(String(asMap(fetches[0]?.step.env).TOKEN)) &&
        /git fetch --no-tags /.test(String(fetches[0]?.step.run)) &&
        !/node|pnpm/.test(String(fetches[0]?.step.run));
      if (!only) at(`job ${id} hands the token to its steps`);
    }
  }
  return bad;
}

/** The tag check: a checked Node, main and the tag by their full names, and nothing installed. */
function verifyJob(src: Source, jobs: Obj, id: string): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: job ${id}: ${m}`);
  const steps = stepsOf({ jobs: { [id]: jobs[id] } }).map(({ step }) => step);
  const uses = steps.map((s) => String(s.uses ?? ""));
  if (!uses.includes("./.github/actions/node")) at("its Node is not the checked one");
  if (uses.some((u) => /setup-node@|^\.\/\.github\/actions\/setup$/.test(u)))
    at("sets up Node or the dependencies, which it must not need");
  for (const s of steps)
    if (
      /^actions\/checkout@/.test(String(s.uses ?? "")) &&
      Object.keys(asMap(s.with)).join() !== "persist-credentials"
    )
      at("checkout fetches more than the tagged commit");
  const run = steps.map((s) => String(s.run ?? "")).join("\n");
  if (!/verify-tag\.ts "\$TAG" --main refs\/remotes\/origin\/main --commit /.test(run))
    at("the tag check does not name main in full and the run's commit");
  if (
    !/git fetch --no-tags --unshallow origin \\?\s*"\+refs\/heads\/main:refs\/remotes\/origin\/main" "\+refs\/tags\/\$TAG:refs\/tags\/\$TAG"\s*$/m.test(
      run,
    )
  )
    at("does not fetch main and the tag alone, by their full names");
  return bad;
}

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64"];
const TRIALS = {
  "Run the bundle from its archive": '\\bin\\pompom.cmd" --help',
  "Read a PDF with the bundle": "scripts/bundle/pdf-smoke.ts",
  "Read a picture with the bundle": "scripts/bundle/reader-smoke.ts",
};
const RUNNER_CHECK = "Check the build runner";
/** The one target the release may go without (release plan D14). */
const BEST_EFFORT = "build-darwin-x64";

/** One build job a target, alike but for their target, each uploading one artifact named for it. */
function builds(src: Source, jobs: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const ids = Object.keys(jobs).filter((id) => id.startsWith("build"));
  if (
    ids.sort().join() !==
    TARGETS.map((t) => `build-${t}`)
      .sort()
      .join()
  )
    at(`the build jobs are ${ids.join(", ")}: one for each of ${TARGETS.join(", ")}`);
  const native = asList(asMap(jobs["build-darwin-arm64"]).steps).map(asMap);
  for (const name of [RUNNER_CHECK, ...Object.keys(TRIALS)])
    if (native.filter((step) => step.name === name).length !== 1)
      at(`the native build must have one step named ${name}`);
  const across = native
    .filter((step) => !Object.hasOwn(TRIALS, String(step.name)))
    .map((step) =>
      step.name === RUNNER_CHECK
        ? { ...step, run: String(step.run).replaceAll("$TARGET", "linux-x64") }
        : step,
    );
  for (const t of TARGETS) {
    const id = `build-${t}`;
    const job = asMap(jobs[id]);
    if (asMap(job.env).TARGET !== t) at(`job ${id} does not build ${t}`);
    const windows = t === "win32-x64";
    if (asMap(job.env).ARCHIVE !== (windows ? "zip" : "tar.gz"))
      at(`job ${id} has the wrong archive extension`);
    // No picture reader on Linux or Windows in 0.1.0 (Windows card 1 (a); 12 December 2026 for Linux),
    // whatever the image holds. A build without this line fails when the reader is missing.
    if (!t.startsWith("darwin-") && asMap(job.env).POMPOM_READER !== "off")
      at(`job ${id} must build with POMPOM_READER: off`);
    if (windows) {
      if (job["runs-on"] !== "ubuntu-24.04") at(`job ${id} must run on ubuntu-24.04`);
      if (JSON.stringify(job.steps) !== JSON.stringify(across))
        at(`job ${id}'s steps are not the native build steps without the three trials`);
    } else if (JSON.stringify(job.steps) !== JSON.stringify(native))
      at(`job ${id}'s steps are not the other builds'`);
    if (job.environment !== undefined) at(`job ${id} uses an environment`);
    const uploads = asList(job.steps).filter((s) =>
      /^actions\/upload-artifact@/.test(String(asMap(s).uses ?? "")),
    );
    if (
      uploads.length !== 1 ||
      asMap(asMap(uploads[0]).with).name !== `bundle-$${"{{"} env.TARGET }}`
    )
      at(`job ${id} does not upload one artifact named for its target`);
  }
  bad.push(...artifacts(src, jobs));
  return bad;
}

const expr = (e: string) => `$${"{{"} ${e} }}`;
/** What a job that uploads an artifact hands on: the ID and digest its one upload step gave. */
const HANDED_ON = {
  "artifact-id": expr("steps.upload.outputs.artifact-id"),
  "artifact-digest": expr("steps.upload.outputs.artifact-digest"),
};
/** The digests take-bundle.sh is given: each target's, from its own build's upload step. */
export const DIGESTS = TARGETS.map(
  (t) => `${t}=${expr(`needs.build-${t}.outputs.artifact-digest`)}`,
).join(" ");

/**
 * Every artifact handed on by ID and digest, never by name (Codex's recheck): any job of the run
 * can delete an artifact and upload another under its name, but not under its ID or digest. Each
 * job that uploads hands on its one upload step's ID and digest; each download names one ID that a
 * job it waits for handed on, takes the zip as uploaded, and is checked against that job's digest.
 */
function artifacts(src: Source, jobs: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const uploaders = new Set<string>();
  for (const [id, j] of Object.entries(jobs)) {
    const job = asMap(j);
    const uploads = stepsOf({ jobs: { [id]: j } }).filter(({ step }) =>
      /^actions\/upload-artifact@/.test(String(step.uses ?? "")),
    );
    if (!uploads.length) continue;
    uploaders.add(id);
    const w = asMap(uploads[0]?.step.with);
    if (uploads.length !== 1 || uploads[0]?.step.id !== "upload")
      at(`job ${id} does not upload one artifact, from a step with the id upload`);
    if (w.overwrite !== undefined || w.archive !== undefined)
      at(`job ${id}: its upload overwrites or is not zipped`);
    if (JSON.stringify(job.outputs) !== JSON.stringify(HANDED_ON))
      at(`job ${id} does not hand on its upload's ID and digest as its outputs`);
  }
  for (const [id, j] of Object.entries(jobs)) {
    const job = asMap(j);
    const needs = asList(job.needs).map(String);
    for (const { where, step } of stepsOf({ jobs: { [id]: j } })) {
      if (!/^actions\/download-artifact@/.test(String(step.uses ?? ""))) continue;
      const w = asMap(step.with);
      const from = /^\$\{\{ needs\.([a-z0-9-]+)\.outputs\.artifact-id \}\}$/.exec(
        String(w["artifact-ids"] ?? ""),
      )?.[1];
      if (
        ["name", "pattern", "merge-multiple", "github-token", "run-id", "repository"].some(
          (k) => w[k] !== undefined,
        ) ||
        !from
      ) {
        at(`${where}: an artifact downloaded by name or pattern, not by the ID its upload gave`);
        continue;
      }
      if (!needs.includes(from) || !uploaders.has(from))
        at(
          `${where}: an ID from ${from}, which this job does not wait for or which uploads nothing`,
        );
      if (w["skip-decompress"] !== true || w["digest-mismatch"] !== "error")
        at(`${where}: not taken as uploaded (skip-decompress: true, digest-mismatch: error)`);
      const digest = `needs.${from}.outputs.artifact-digest`;
      const checked = stepsOf({ jobs: { [id]: j } }).some(
        ({ step: s }) =>
          s !== step && Object.values(asMap(s.env)).some((v) => String(v).includes(digest)),
      );
      if (!checked) at(`${where}: not checked against ${from}'s digest`);
      const t = /^build-(.+)$/.exec(from)?.[1];
      if (t === undefined) continue;
      if (w.path !== `build/artifacts/${t}`)
        at(`${where}: ${from}'s artifact is not downloaded into a folder of its own`);
      if (from === BEST_EFFORT && step.if !== `needs.${BEST_EFFORT}.result == 'success'`)
        at(`${where}: ${from}'s artifact is taken whether or not its build succeeded`);
    }
    // take-bundle.sh is given each target's digest from its own build, every time it runs.
    for (const { where, step } of stepsOf({ jobs: { [id]: j } })) {
      const run = String(step.run ?? "");
      const calls = run.match(/take-bundle\.sh[^\n)]*/g) ?? [];
      if (!calls.length) continue;
      if (asMap(step.env).DIGESTS !== DIGESTS)
        at(`${where}: take-bundle.sh is not given each build's own digest`);
      for (const c of calls)
        if (!/ "\$DIGESTS"$/.test(c.trim())) at(`${where}: take-bundle.sh run without the digests`);
    }
  }
  return bad;
}

/**
 * Each job's result tells the truth (no continue-on-error), and a job that runs although one it
 * waits for failed (!cancelled()) still asks that each it waits for succeeded, but for Intel's.
 */
function conditions(src: Source, jobs: Obj, verify: string | undefined): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  for (const [id, j] of Object.entries(jobs)) {
    const job = asMap(j);
    if (job["continue-on-error"] !== undefined && id !== verify)
      at(`job ${id} may fail and still say it succeeded (continue-on-error)`);
    const cond = String(job.if ?? "");
    if (/always\(\)|failure\(\)/.test(JSON.stringify(job))) at(`job ${id} runs always()`);
    if (!/!cancelled\(\)/.test(cond)) continue;
    const needs = asList(job.needs).map(String);
    if (verify && !needs.includes(verify)) at(`job ${id} runs past failures without the tag check`);
    for (const n of needs)
      if (n !== BEST_EFFORT && !cond.includes(`needs.${n}.result == 'success'`))
        at(`job ${id} runs although ${n} may have failed`);
  }
  return bad;
}

/** The Windows artifact must be tried on Windows before either consumer takes it. */
function tryJob(src: Source, jobs: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const build = "build-win32-x64";
  const trials = Object.entries(jobs).filter(
    ([id, j]) =>
      id !== "private-strings" &&
      id !== "assemble" &&
      asList(asMap(j).steps)
        .map(asMap)
        .some(
          (step) =>
            /^actions\/download-artifact@/.test(String(step.uses)) &&
            asMap(step.with)["artifact-ids"] === expr(`needs.${build}.outputs.artifact-id`),
        ),
  );
  if (trials.length !== 1) at("one job must download and try the Windows build");
  for (const [id, j] of trials) {
    const job = asMap(j);
    const steps = asList(job.steps).map(asMap);
    if (!/^windows-/.test(String(job["runs-on"]))) at(`job ${id} must try the bundle on Windows`);
    if (JSON.stringify(job.permissions) !== JSON.stringify({ contents: "read" }))
      at(`job ${id} must have contents: read alone`);
    // A failure anywhere in the trial stops the release: no step is skipped or forgiven.
    if (
      job["continue-on-error"] !== undefined ||
      steps.some((s) => s["continue-on-error"] !== undefined || s.if !== undefined)
    )
      at(`job ${id} skips or forgives a step of the trial`);
    const text = JSON.stringify(job);
    if (/\bsecrets\b/i.test(text) || job.environment !== undefined)
      at(`job ${id} may hold a secret`);
    if (text.includes("take-bundle.sh")) at(`job ${id} names take-bundle.sh`);
    // It tries the zip it downloaded, never a bundle of its own making.
    if (/\bbundle --(version|target)\b|scripts\/bundle\/build\.ts/.test(text))
      at(`job ${id} builds a bundle of its own`);
    const runs = steps.map((s) => String(s.run ?? ""));
    if (
      !runs.some(
        (r) =>
          r.includes("& 'C:\\Windows\\System32\\tar.exe' -xf $archive") &&
          r.includes("[IO.Compression.ZipFile]::ExtractToDirectory($archive") &&
          r.includes(".SetEquals("),
      )
    )
      at(`job ${id} does not compare what tar.exe and .NET unpack`);
    if (!runs.some((r) => /if \(Test-Path -LiteralPath "\$bundle\\reader"\) \{\s*throw /.test(r)))
      at(`job ${id} does not refuse a Windows bundle holding a picture reader`);
    if (steps.some((s) => /^actions\/upload-artifact@/.test(String(s.uses))))
      at(`job ${id} uploads an artifact`);
    if (
      asMap(asMap(job.defaults).run).shell !== "pwsh" ||
      steps.some((s) => s.shell !== undefined && s.shell !== "pwsh")
    )
      at(`job ${id} must run its commands in pwsh`);

    const digest = `needs.${build}.outputs.artifact-digest`;
    if (
      steps.some((s) => String(s.run).includes(digest)) ||
      !steps.some(
        (s) =>
          s.if === undefined &&
          !s["continue-on-error"] &&
          asMap(s.env).DIGEST === expr(digest) &&
          /if \(\(Get-FileHash -LiteralPath \$artifact -Algorithm SHA256\)\.Hash -ne \$env:DIGEST\) \{\s*throw /.test(
            String(s.run),
          ),
      )
    )
      at(`job ${id} does not check the download against the Windows build's digest`);
    for (const [name, command] of Object.entries(TRIALS))
      if (
        !steps.some(
          (s) =>
            s.name === name &&
            s.if === undefined &&
            !s["continue-on-error"] &&
            String(s.run).includes(command) &&
            String(s.run).includes("\\tar\\pompom-$env:VERSION-win32-x64"),
        )
      )
        at(`job ${id} does not run the trial named ${name}`);

    for (const consumer of ["private-strings", "assemble"]) {
      const job = asMap(jobs[consumer]);
      for (const need of [build, id]) {
        if (!asList(job.needs).includes(need)) at(`job ${consumer} does not need ${need}`);
        else if (!String(job.if).includes(`needs.${need}.result == 'success'`))
          at(`job ${consumer} must require ${need} to succeed`);
      }
    }
  }
  return bad;
}

/** Assemble checks the name and digest together, using the suffix for this target. */
function assemble(src: Source, jobs: Obj): string[] {
  const steps = asList(asMap(jobs.assemble).steps).map(asMap);
  const block = [
    'archive="pompom-$VERSION-$t.tar.gz"',
    'if [ "$t" = win32-x64 ]; then archive="pompom-$VERSION-$t.zip"; fi',
    'case " $SCANNED " in',
    '*" $archive=$sum "*) ;;',
  ].join("\n");
  const bad: string[] = [];
  // The install scripts people run are stamped by these two lines alone, so never with --test, which
  // keeps the part that fetches from somewhere else.
  const stamps = Object.values(jobs)
    .flatMap((j) => asList(asMap(j).steps))
    .flatMap((s) => String(asMap(s).run ?? "").split("\n"))
    .map((line) => line.trim())
    .filter((line) => /install-script|install\/stamp\.ts/.test(line));
  const wanted = ["linux", "windows"].map(
    (s) => `pnpm -s ${s}:install-script --version "$VERSION" --repo "$REPO"`,
  );
  if (JSON.stringify(stamps) !== JSON.stringify(wanted) || /POMPOM_INSTALL_TEST_/.test(src.text))
    bad.push(`${src.path}: the install scripts are not stamped as a release's`);
  const match = steps.some(
    (s) =>
      asMap(s.env).SCANNED === expr("needs.private-strings.outputs.scanned") &&
      String(s.run)
        .split("\n")
        .map((line) => line.trim())
        .join("\n")
        .includes(block) &&
      /\*\) [^\n]*exit 1 ;;/.test(String(s.run)),
  );
  if (!match)
    bad.push(
      `${src.path}: assemble does not match each target's archive name and sum against SCANNED`,
    );
  return bad;
}

/** Every file copied into dist must be among the attestation subjects. */
function attest(src: Source, jobs: Obj): string[] {
  const steps = asList(asMap(jobs.attest).steps).map(asMap);
  const subjects = new Set(
    steps
      .filter((s) => /^actions\/attest-build-provenance@/.test(String(s.uses)))
      .flatMap((s) =>
        String(asMap(s.with)["subject-path"] ?? "")
          .trim()
          .split(/\s+/),
      ),
  );
  const gather = asList(asMap(jobs.assemble).steps)
    .map((s) => String(asMap(s).run ?? ""))
    .join("\n")
    .matchAll(/^\s*cp (.+) dist\/$/gm);
  const files = Array.from(gather).flatMap((m) => (m[1] as string).split(/\s+/));
  if (!files.length) return [`${src.path}: no files gathered for attestation`];
  return files
    .map((path) => `dist/${basename(path).replace('pompom-"$VERSION"-', "")}`)
    .filter((subject) => !subjects.has(subject))
    .map((subject) => `${src.path}: attest has no subject for ${subject}`);
}

/** The private strings: one step's env, in a job that installs nothing and runs only the scan. */
function privateStrings(src: Source, jobs: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const uses = src.text.match(/secrets\.POMPOM_PRIVATE_STRINGS/g) ?? [];
  if (uses.length !== 1)
    at(`the private strings are named ${uses.length} times; once, in the scan`);
  const holders = Object.entries(jobs).filter(([, j]) =>
    JSON.stringify(j).includes("secrets.POMPOM_PRIVATE_STRINGS"),
  );
  for (const [id, j] of holders) {
    const job = asMap(j);
    const where = `job ${id}`;
    if (JSON.stringify({ ...job, steps: undefined }).includes("secrets."))
      at(`${where}: the private strings in the job's env, not one step's`);
    if (JSON.stringify(job.permissions) !== JSON.stringify({ contents: "read" }))
      at(`${where}: asks for more than contents: read`);
    for (const { where: w, step } of stepsOf({ jobs: { [id]: j } })) {
      const u = String(step.uses ?? "");
      if (u && !/^(actions\/(checkout|download-artifact)@|\.\/\.github\/actions\/node$)/.test(u))
        at(`${w}: ${u} in the job that holds the private strings`);
      const run = String(step.run ?? "");
      if (/\b(pnpm|npm|npx|yarn|tsx|corepack|bun)\b|node_modules|setup-node/.test(run))
        at(`${w}: installs or runs a dependency in the job that holds the private strings`);
      if (!JSON.stringify(step).includes("secrets.POMPOM_PRIVATE_STRINGS")) continue;
      if (!/^"\$NODE" scripts\/release\/private-strings\.ts [^\n;&|`<>]*$/.test(run.trim()))
        at(`${w}: the step with the private strings runs more than the scan`);
      if (!run.trim().endsWith(" build/bundle/*.tar.gz build/bundle/*.zip"))
        at(`${w}: the scan must cover both the tar.gz and zip archives`);
    }
  }
  // Whatever else takes the bundles takes only the archives the scan passed.
  const scan = holders[0]?.[0];
  for (const [id, j] of Object.entries(jobs)) {
    if (id === scan || !JSON.stringify(j).includes("scripts/release/take-bundle.sh")) continue;
    if (!scan || !JSON.stringify(j).includes(`needs.${scan}.outputs.scanned`))
      at(`job ${id} takes the bundles without checking they are the ones the scan passed`);
  }
  return bad;
}

function ci(src: Source, doc: Obj): string[] {
  const bad: string[] = [];
  const at = (m: string) => bad.push(`${src.path}: ${m}`);
  const perms = asMap(doc.permissions);
  if (Object.keys(perms).join() !== "contents" || perms.contents !== "read")
    at("permissions at the top must be contents: read alone");
  for (const [id, j] of Object.entries(asMap(doc.jobs))) {
    if (asMap(j).permissions !== undefined) at(`job ${id} asks for permissions of its own`);
    if (asMap(j).environment !== undefined) at(`job ${id} uses an environment`);
  }
  if (/secrets\.|github\.token/.test(src.text)) at("uses a secret or the token");
  // Pull requests and pushes, plus a run by hand, with the same read-only permissions. No timer: its
  // night and Sunday runs never passed and were taken out (15 December 2026).
  const events = Object.keys(asMap(doc.on)).sort();
  const allowed = ["pull_request", "push", "workflow_dispatch"];
  if (
    !events.includes("pull_request") ||
    !events.includes("push") ||
    events.some((e) => !allowed.includes(e))
  )
    at(`runs on ${events.join()}: pull requests, pushes and a run by hand only`);
  return bad;
}

/** What breaks a rule, one line each; none when every rule holds. */
export function ruleBreaks(sources: Source[] = repoSources()): string[] {
  const bad: string[] = [];
  const paths = sources.map((s) => s.path);
  for (const need of [
    ".github/workflows/release.yml",
    ".github/workflows/ci.yml",
    ".github/actions/node/action.yml",
    ...SELF_CONTAINED,
  ])
    if (!paths.includes(need)) bad.push(`${need} is missing`);
  for (const src of sources) {
    if (src.path.endsWith(".ts")) {
      bad.push(...selfContained(src));
      continue;
    }
    const doc = asMap(parse(src.text));
    bad.push(...common(src, doc));
    if (src.path.endsWith("/release.yml")) bad.push(...release(src, doc));
    else if (src.path.endsWith("/ci.yml")) bad.push(...ci(src, doc));
    else if (src.path === ".github/actions/node/action.yml") bad.push(...checkedNode(src, doc));
    else if (src.path.startsWith(".github/workflows/"))
      bad.push(`${src.path}: a workflow the rules do not know; add its rules first`);
  }
  return bad;
}
