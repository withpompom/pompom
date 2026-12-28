// The release's draft step goes ahead only when the list of every release, drafts included, came
// back whole and holds no release of the tag's name (docs/release-mac-fallback-plan.md, part 2b).
// Run here as release.yml's own step text, against a stand-in `gh` that records what it was asked.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { parse } = createRequire(join(import.meta.dirname, "../packages/core/package.json"))(
  "yaml",
) as { parse: (text: string) => unknown };

type Step = { name?: string; run?: string };
const workflow = parse(
  readFileSync(join(import.meta.dirname, "../.github/workflows/release.yml"), "utf8"),
) as { jobs: { draft: { steps: Step[] } } };
const step = workflow.jobs.draft.steps.find((s) => s.name === "Make the draft")?.run ?? "";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-draft-guard-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "SHA256SUMS"), "0  pompom.tar.gz\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Runs the step for `tag` with `gh release list` answering `listed` (its tags, put through the
 * step's own --jq filter by jq, as gh's own jq does), that many made-up tags, or failing;
 * `said` makes gh print that text in place of the filter's answer.
 */
function run(
  listed: string[] | number | "fails",
  o: { tag?: string; said?: string } = {},
): { status: number | null; out: string; asked: string[] } {
  const log = join(dir, "asked");
  const gh = join(dir, "bin", "gh");
  const json =
    typeof listed === "number"
      ? `jq -n '[range(${listed}) | {tagName: "v9.\\(.).0"}]'`
      : `printf '%s' '${JSON.stringify(Array.isArray(listed) ? listed.map((tagName) => ({ tagName })) : [])}'`;
  writeFileSync(
    gh,
    [
      "#!/bin/bash",
      `printf '%s\\n' "$*" >> '${log}'`,
      'if [ "$1 $2" = "release list" ]; then',
      listed === "fails" ? '  echo "HTTP 502: Bad Gateway" >&2; exit 1' : "",
      o.said === undefined ? "" : `  printf '%s' '${o.said}'; exit 0`,
      '  while [ "$#" -gt 0 ] && [ "$1" != "--jq" ]; do shift; done',
      `  ${json} | jq -r "$2"; exit`,
      "fi",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(gh, 0o755);
  writeFileSync(log, "");
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
      TAG: o.tag ?? "v0.1.1",
      VERSION: (o.tag ?? "v0.1.1").slice(1),
      REPO: "withpompom/pompom",
      RUNNER_TEMP: dir,
    },
  });
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    asked: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}
const created = (asked: string[]) => asked.some((a) => a.startsWith("release create"));

// bash and the stand-in are Mac and Linux only; the rules test checks the step's text everywhere.
describe.skipIf(process.platform === "win32")("the release's draft guard", () => {
  it("is in release.yml's draft step", () => {
    expect(step).toContain("gh release list");
    expect(step).not.toContain("gh release view");
  });

  it("makes the draft when no release, draft or not, has the tag's name", () => {
    const r = run(["v0.1.0", "v0.1.1-rc.1", "v0.1.10"]);
    expect(r.status).toBe(0);
    expect(created(r.asked)).toBe(true);
    expect(r.asked[0]).toContain(
      "release list --repo withpompom/pompom --limit 100000 --json tagName",
    );
  });

  it("stops when a release of that name is anywhere in the list, a draft included", () => {
    const r = run(["v0.0.9", "v0.1.0", "v0.1.1"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("A release for v0.1.1 may already exist (the list said: exists)");
    expect(created(r.asked)).toBe(false);
  });

  it("stops on a match at the top of a long list, run as Actions runs it (pipefail)", () => {
    // An earlier guard piped the list into grep -q, whose early exit could kill the writer and
    // read the match as none under pipefail; the match is now made inside the list's own filter.
    const many = Array.from({ length: 20000 }, (_, i) => `v9.${i}.0`);
    const r = run(["v0.1.1", ...many]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("A release for v0.1.1 may already exist (the list said: exists)");
    expect(created(r.asked)).toBe(false);
  });

  it("stops when the list could not be read, never reading a failure as none", () => {
    const r = run("fails");
    expect(r.status).toBe(1);
    expect(r.out).toContain("The list of releases could not be read");
    expect(created(r.asked)).toBe(false);
  });

  it("guards a pre-release tag the same way", () => {
    const tag = "v0.1.1-rc.1";
    const stopped = run(["v0.1.0", tag], { tag });
    expect(stopped.status).toBe(1);
    expect(created(stopped.asked)).toBe(false);
    const made = run(["v0.1.0", "v0.1.1-rc.10"], { tag });
    expect(made.status).toBe(0);
    expect(created(made.asked)).toBe(true);
  });

  it('makes the draft only on the answer "absent": nothing, or anything else, stops it', () => {
    for (const said of ["", "absent\nexists", "Absent", "null"]) {
      const r = run(["v0.1.0"], { said });
      expect(r.status, said).toBe(1);
      expect(r.out).toContain("may already exist");
      expect(created(r.asked)).toBe(false);
    }
  });

  it("stops when the list reached its limit and so may not be whole", () => {
    const r = run(100000);
    expect(r.status).toBe(1);
    expect(r.out).toContain("the list said: full");
    expect(created(r.asked)).toBe(false);
  });

  it("makes the draft when there is no release at all", () => {
    const r = run([]);
    expect(r.status).toBe(0);
    expect(created(r.asked)).toBe(true);
  });
});
