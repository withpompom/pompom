// The public repository's export (scripts/release/export.ts): only what release/export.txt lets
// in, and never what must stay private, whatever the rules say.
import * as childProcess from "node:child_process";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { EARLY_WINDOW } from "../apps/cli/src/dock-preview.ts";
import * as friendsCheck from "../scripts/friends/check.ts";
import * as releaseExport from "../scripts/release/export.ts";
import {
  decided,
  developmentSwitchFindings,
  exported,
  NEVER,
  never,
  PRIVATE_TESTS,
  RUNNER_PATH,
  readRules,
} from "../scripts/release/export.ts";
import * as privateStrings from "../scripts/release/private-strings.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn(actual.spawnSync),
    execFileSync: vi.fn(actual.execFileSync),
  };
});

const ROOT = join(import.meta.dirname, "..");
const rules = readRules(readFileSync(join(ROOT, "release/export.txt"), "utf8"));
const tracked = existsSync(join(ROOT, ".git"))
  ? execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
      .split("\0")
      .filter(Boolean)
  : [];
/** An exported tracked file's text, lower-cased; none for one gone from the folder or not a plain file. */
function exportedText(p: string): string {
  const full = join(ROOT, p);
  try {
    return lstatSync(full).isFile() ? readFileSync(full, "latin1").toLowerCase() : "";
  } catch {
    return "";
  }
}
const work = mkdtempSync(join(tmpdir(), "pompom-export-switch-"));
// The export is made on a Mac. It carries the sample notebook's link, which a Windows checkout
// holds as a plain file, so the tests that make and read that link run on the Mac and on Linux.
const withLinks = test.skipIf(process.platform === "win32");
/** A glob's paths as Git and the export's rules write them, with "/" on Windows too. */
const slashed = (paths: string[]) => paths.map((p) => p.replaceAll("\\", "/"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("the public repository's export", () => {
  test("lets in the code, its tests, the docs and the top-level files", () => {
    for (const p of [
      "README.md",
      "LICENSE",
      "AGENTS.md",
      "SECURITY.md",
      ".github/CODEOWNERS",
      ".github/pull_request_template.md",
      ".github/ISSUE_TEMPLATE/install-failure.yml",
      "packages/core/src/render/render.ts",
      "apps/web/src/NotePage.tsx",
      "test/browser.test.ts",
      "fixtures/sample-vault/Attention.md",
    ])
      expect(exported(p, rules), p).toBe(true);
  });

  test("leaves out the working notes kept beside the code", () => {
    for (const p of [
      "packages/testkit/src/edge/PROGRESS.md",
      "bench/filing-sure/work/labeller-brief.md",
      "bench/filing-sure/work/writer-brief.md",
      "test/whiskers/BY-HAND.md",
    ])
      expect(exported(p, rules), p).toBe(false);
  });

  test("lets in the notices the export writes, which the public repository tracks", () => {
    expect(exported("THIRD_PARTY_NOTICES.txt", rules)).toBe(true);
  });

  test("refuses the design doc, even where a list names it", () => {
    for (const list of ["docs/design-doc.md\n", "docs/\n"])
      expect(exported("docs/design-doc.md", readRules(list)), list).toBe(false);
    expect(exported("docs/design-doc.md", rules)).toBe(false);
  });

  test("never lets out the working notes, the private procedures, the API and backup scripts, or LEAP", () => {
    const everything = readRules(
      "apps/\npackages/\ndocs/\nscripts/\n.claude/\nCLAUDE.md\nspike/\n",
    );
    for (const p of [
      "CLAUDE.md",
      ".mcp.json",
      ".claude.json",
      "packages/core/.ENV.local",
      "packages/core/.env",
      "packages/core/.MCP.JSON",
      "apps/web/nested/.mcp.json",
      ".claude/skills/capacity-pompom/SKILL.md",
      "docs/cloud-tasks/anything.md",
      "docs/dev-backup.md",
      "docs/launch-saved-replies.md",
      "scripts/claude-api.sh",
      "scripts/dev-backup.sh",
      `scripts/${EARLY_WINDOW}.sh`,
      `scripts/${EARLY_WINDOW.toUpperCase()}.sh`,
      "test/dock-preview-script.test.ts",
      "docs/dock-step3-plan.md",
      "packages/leap/src/index.ts",
      "docs/leap.md",
      "spike/at-rest.ts",
      // In another case, or deeper in the tree.
      "apps/web/CLAUDE.md",
      "packages/core/.claude/settings.json",
      "docs/Cloud-Tasks/log.md",
      "scripts/Dev-Backup.sh",
      "Packages/LEAP/index.ts",
      "Docs/LEAP.md",
    ]) {
      expect(exported(p, rules), p).toBe(false);
      expect(exported(p, everything), p).toBe(false);
      expect(never(p), p).toBe(true);
    }
    // The never list holds in any case, whatever a rule lets in (the rules above are case-sensitive).
    for (const p of ["Docs/LEAP.md", "DOCS/leap.md"]) expect(never(p), p).toBe(true);
  });

  test("leaves out anything no rule names, and a later ! takes out what an earlier line let in", () => {
    expect(exported("notes-of-mine.txt", rules)).toBe(false);
    const r = readRules("docs/\n!docs/secret-plan.md\n");
    expect(exported("docs/a.md", r)).toBe(true);
    expect(exported("docs/secret-plan.md", r)).toBe(false);
  });

  test.skipIf(!existsSync(join(ROOT, ".git")))(
    "every tracked file off the never list is either let in or left out on purpose",
    () => {
      const out = tracked.filter((p) => !decided(p, rules));
      // Nothing tracked falls between the rules: a new top-level file must be named in
      // release/export.txt, one way or the other, before it can be left out unseen.
      expect(out).toEqual([]);
      expect(decided("notes-of-mine.txt", rules)).toBe(false);
      expect(decided("docs/any-new-plan.md", rules)).toBe(true);
    },
  );

  test.skipIf(!existsSync(join(ROOT, ".git")))(
    "one public contact address, security@withpompom.com, named where a report is made",
    () => {
      // Decided 8 December 2026: security and conduct reports to security@withpompom.com, beside
      // GitHub's private reporting; no other address of Pompom's in what goes public.
      for (const f of ["SECURITY.md", "CODE_OF_CONDUCT.md"])
        expect(readFileSync(join(ROOT, f), "utf8"), f).toContain("security@withpompom.com");
      const found = new Set<string>();
      for (const p of tracked.filter((t) => exported(t, rules))) {
        for (const m of exportedText(p).matchAll(
          // Only from a word's start: one unbroken line of two million letters would never finish.
          /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@([a-z0-9-]+\.)*withpompom\.com/g,
        ))
          found.add(m[0]);
      }
      expect([...found]).toEqual(["security@withpompom.com"]);
    },
  );

  test("the README's network promise names the update check, the one call Pompom makes by itself", () => {
    // The go-public audit, 25 November 2026: the promise left out the daily update check.
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const promise = readme.split("\n").find((l) => l.includes("no network call")) ?? "";
    expect(promise).toContain("update check");
    expect(promise).toContain("leave the update check on");
  });

  test.skipIf(!existsSync(join(ROOT, ".git")))(
    "the code names the public project, never the private working repository",
    () => {
      // The Homebrew formula's homepage named the private working repository (found 8 December 2026).
      const working = ["robonaissance", "pompom"].join("/");
      expect(readFileSync(join(ROOT, "scripts/bundle/formula.ts"), "utf8")).toContain(
        'homepage "https://withpompom.com"',
      );
      const named = tracked.filter(
        (t) => exported(t, rules) && !t.startsWith("docs/") && exportedText(t).includes(working),
      );
      expect(named).toEqual([]);
    },
  );

  // Only where docs/ and design/ are: some scripts are named only in a listed doc or in design/,
  // and the test machines' copies hold neither.
  test.skipIf(
    !existsSync(join(ROOT, ".git")) ||
      !existsSync(join(ROOT, "docs/privacy.md")) ||
      !existsSync(join(ROOT, "design/README.md")),
  )("a script directly in scripts/ goes public only when another public file names it", () => {
    // Found 14 December 2026: 40 scripts made for one job would have gone public, used by nothing.
    const open = tracked.filter((t) => exported(t, rules) && t !== "release/export.txt");
    const texts = open.map((path) => ({ path, text: exportedText(path) }));
    const scripts = open.filter((p) => /^scripts\/[^/]+$/.test(p));
    expect(scripts.length).toBeGreaterThan(10);
    const alone = scripts.filter((s) => {
      const name = s.slice("scripts/".length).replace(/\.\w+$/, "");
      const word = new RegExp(`(?<![\\w-])${name}(?![\\w-])`);
      return !texts.some((t) => t.path !== s && word.test(t.text));
    });
    expect(alone).toEqual([]);
  });

  test("the screens guide goes public without the committed pictures, which show older versions", () => {
    expect(exported("design/screens/README.md", rules)).toBe(true);
    const pictures = existsSync(join(ROOT, "design/screens"))
      ? readdirSync(join(ROOT, "design/screens")).filter((f) => f.endsWith(".png"))
      : [];
    expect(pictures.filter((f) => exported(`design/screens/${f}`, rules))).toEqual([]);
  });

  test("the top-level and listed docs send a reader only to files that go public too", () => {
    // Found 14 December 2026: AGENTS.md and CONTRIBUTING.md named plans that stay private.
    const own = [
      "README.md",
      "CONTRIBUTING.md",
      "AGENTS.md",
      "SECURITY.md",
      "CHANGELOG.md",
      "design/README.md",
      "design/screens/README.md",
      "bench/filing-sure/README.md",
      "site/README.md",
      "test/whiskers/README.md",
      "docs/known-issues.md",
      "docs/privacy.md",
      "docs/running-the-tests.md",
    ];
    // Those in docs/ and design/ only where they are: the test machines' copies hold neither.
    const here = own.filter((f) => !/^(docs|design)\//.test(f) || existsSync(join(ROOT, f)));
    const named = here.flatMap((f) =>
      [...readFileSync(join(ROOT, f), "utf8").matchAll(/\bdocs\/[\w./-]+\.(?:md|png|svg)/g)].map(
        (m) => ({ in: f, names: m[0] }),
      ),
    );
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter((n) => !exported(n.names, rules))).toEqual([]);
  });

  test.skipIf(!existsSync(join(ROOT, "docs/privacy.md")))(
    "privacy.md names each call Pompom makes by itself or when asked, and where to switch off",
    () => {
      const privacy = readFileSync(join(ROOT, "docs/privacy.md"), "utf8");
      for (const words of [
        "look for a new version",
        "switch it off in Settings",
        "search by meaning",
        "clip a web page",
        "model provider",
        "connect an AI app",
        "No telemetry",
        "--uninstall",
        "-Uninstall",
      ])
        expect(privacy, words).toContain(words);
    },
  );

  test("package.json says the licence and where the project lives, and can never be published to npm", () => {
    const p = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(p.private).toBe(true);
    expect(p.license).toBe("MIT");
    expect(p.homepage).toBe("https://withpompom.com");
    expect(p.repository.url).toBe("git+https://github.com/withpompom/pompom.git");
    expect(p.bugs.url).toBe("https://github.com/withpompom/pompom/issues");
  });

  test("docs/ is private by default: only the listed docs go, and a new doc stays private until listed", () => {
    // 8 December 2026: "docs/ private by default + an explicit allow list".
    for (const p of [
      "docs/a-new-plan-nobody-listed.md",
      "docs/release-pace-plan.md",
      "docs/capture-step5-plan.md",
      "docs/launch-plan.md",
      "docs/cloud-runner-plan.md",
      "docs/notes/inside-a-new-folder.md",
      "docs/diagrams/a-new-diagram.svg",
      "docs/name-use-record.md",
      "docs/test-coverage-proposal.md",
    ])
      expect(exported(p, rules), p).toBe(false);
    const listed = rules.filter((r) => !r.out && r.path.startsWith("docs/")).map((r) => r.path);
    expect(listed).toEqual([
      "docs/known-issues.md",
      "docs/privacy.md",
      "docs/running-the-tests.md",
    ]);
    // The cloud suites' archive can omit docs/, so there the listed
    // docs cannot be found; on this Mac's checkout they must be.
    const docsHere = tracked.some((p) => p.startsWith("docs/"));
    for (const p of listed) {
      // Each by its own name, never a folder, and there: a renamed or removed one leaves the list with it.
      expect(p.endsWith("/"), p).toBe(false);
      expect(exported(p, rules), p).toBe(true);
      if (docsHere) expect(tracked.includes(p), p).toBe(true);
    }
    // The list comes after the line that holds docs/ back, so that line cannot cancel the list.
    const back = rules.findIndex((r) => r.out && r.path === "docs/");
    expect(back).toBeGreaterThanOrEqual(0);
    expect(rules.findIndex((r) => !r.out && r.path === "docs/")).toBe(-1);
    for (const p of listed) expect(rules.findIndex((r) => r.path === p)).toBeGreaterThan(back);
  });

  test("only the reader's source and built JavaScript may name the development switch", () => {
    const out = join(work, "allowed");
    for (const file of [
      "apps/cli/src/dock-preview.ts",
      "apps/cli/dist/dock-preview.js",
      "README.md",
    ]) {
      mkdirSync(dirname(join(out, file)), { recursive: true });
      writeFileSync(join(out, file), file === "README.md" ? "Pompom\n" : EARLY_WINDOW);
    }
    expect(developmentSwitchFindings(out)).toEqual([]);
  });

  test.each([
    "README.md",
    "apps/cli/src/shell.ts",
    "packages/server/src/server.ts",
    "apps/cli/dist/dock-preview.js.map",
    "apps/cli/dist/dock-preview.d.ts",
    "somewhere/dock-preview.ts",
    "lib/main.js",
    "picture.bin",
  ])("the export refuses the switch in any other packaged file: %s", (file) => {
    const out = mkdtempSync(join(work, "refused-"));
    mkdirSync(dirname(join(out, file)), { recursive: true });
    writeFileSync(join(out, file), Buffer.from(`\0${EARLY_WINDOW}\0`));
    expect(developmentSwitchFindings(out)).toEqual([
      `development switch: ${EARLY_WINDOW} in ${file}`,
    ]);
  });

  test("the export's own checks and the CLI wiring do not name the switch", () => {
    for (const file of [
      "scripts/release/export.ts",
      "apps/cli/src/shell.ts",
      "test/release-export.test.ts",
    ]) {
      expect(readFileSync(join(ROOT, file), "utf8")).not.toContain(EARLY_WINDOW);
    }
  });
  // Each person said yes to being named in that file, and in no other (13 December 2026).
  test("the people ACKNOWLEDGEMENTS.md names are named in no other file that goes public", () => {
    const file = "ACKNOWLEDGEMENTS.md";
    const lines = readFileSync(join(ROOT, file), "utf8").match(/^- .+$/gm) ?? [];
    const names = lines.flatMap((l) => {
      const [, name, link] = /^- \[(.+)\]\((.+)\)$/.exec(l) ?? [];
      return name && link ? [name, link] : [l.slice(2)];
    });
    expect(names.length).toBeGreaterThan(0);
    const any = new RegExp(
      `(?<![\\p{L}\\p{N}])(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`,
      "u",
    );
    expect(any.test(readFileSync(join(ROOT, file), "utf8"))).toBe(true);
    const named = tracked.filter((p) => {
      if (p === file || !exported(p, rules) || !exportedText(p)) return false;
      const text = readFileSync(join(ROOT, p), "utf8");
      // Not a picture or a film, where two letters together mean nothing.
      return !text.includes("\0") && any.test(text);
    });
    expect(named).toEqual([]);
  });

  test("our own test machines' scripts, the session hooks and the tests that run them stay private (8 December 2026)", () => {
    for (const p of [
      ...PRIVATE_TESTS.map((t) => (t.endsWith("/") ? `${t}example.test.ts` : t)),
      "scripts/cloud/run.sh",
      "scripts/cloud/known-linux.txt",
      "scripts/githooks/commit-msg",
      "scripts/agy-run.sh",
      "scripts/handoff-start.sh",
      "scripts/hook-lane.sh",
      "scripts/mac-queue.sh",
    ])
      expect(exported(p, rules), p).toBe(false);
    // Tests and test tools stay public: the suites, Whiskers, the generated vaults.
    for (const p of [
      "test/browser.test.ts",
      "test/consistency.known.ts",
      "test/whiskers/checks.ts",
      "packages/testkit/src/messy.ts",
      "scripts/whiskers.ts",
      "scripts/test-on-day.sh",
    ])
      expect(exported(p, rules), p).toBe(true);
  });

  test.skipIf(!existsSync(join(ROOT, ".git")))(
    "no public code runs or reads a file that stays private",
    () => {
      // A test that ran a private script would fail in the public repository, and one that read a
      // private doc would fail or quietly stop checking (the go-public review, 8 December 2026).
      // Comments are left out: they may cite a private doc, and only code runs or reads one.
      expect(privateUses(tracked, rules)).toEqual([]);
    },
  );

  test("the scan finds a private path however code names it", () => {
    const r = readRules(
      "test/\nscripts/\npackage.json\n!scripts/withheld/\n!test/samples/\n!docs/\n",
    );
    const files = [
      "scripts/withheld/run.sh",
      "test/samples/run.ts",
      "docs/a-plan.md",
      "test/a.test.ts",
      "scripts/b.sh",
      "package.json",
    ];
    const uses = (text: string, file = "test/a.test.ts") =>
      privateUses(files, r, (f) => (f === file ? text : ""));
    // In a command line, a template, after ./, and in join()'s parts.
    expect(uses('"x": "sh scripts/withheld/run.sh --y"', "package.json")).toEqual([
      "package.json scripts/withheld/run.sh",
    ]);
    expect(uses("spawn(`${ROOT}/scripts/withheld/run.sh`)")).toEqual([
      "test/a.test.ts scripts/withheld/run.sh",
    ]);
    expect(uses('import { x } from "./samples/run.ts";')).toEqual([
      "test/a.test.ts test/samples/run.ts",
    ]);
    expect(uses('join(ROOT, "scripts", "withheld", "run.sh")')).toEqual([
      "test/a.test.ts scripts/withheld/run.sh",
    ]);
    expect(uses('readFileSync(join(ROOT, "docs/a-plan.md"))')).toEqual([
      "test/a.test.ts docs/a-plan.md",
    ]);
    // After a shell variable, from the file's own folder, through nested brackets, a doc in a template.
    expect(uses('sh "$ROOT/scripts/withheld/run.sh"', "scripts/b.sh")).toEqual([
      "scripts/b.sh scripts/withheld/run.sh",
    ]);
    expect(uses('join(import.meta.dirname, "samples", "run.ts")')).toEqual([
      "test/a.test.ts test/samples/run.ts",
    ]);
    expect(
      uses('join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "withheld", "run.sh")'),
    ).toEqual(["test/a.test.ts scripts/withheld/run.sh"]);
    expect(uses("readFileSync(`${ROOT}/docs/a-plan.md`)")).toEqual([
      "test/a.test.ts docs/a-plan.md",
    ]);
    // An apostrophe in a test's name does not hide a path later on its line; "dist/*" is no comment.
    expect(uses('test("an app\'s note", () => run("scripts/withheld/run.sh"));')).toEqual([
      "test/a.test.ts scripts/withheld/run.sh",
    ]);
    expect(uses('const g = "dist/*";\nrun("scripts/withheld/run.sh"); /** x */')).toEqual([
      "test/a.test.ts scripts/withheld/run.sh",
    ]);
    // Under another folder it is another file.
    expect(uses('"packages/x/scripts/withheld/run.sh"')).toEqual([]);
    // A private folder by its name; a doc cited in a comment or a test's name is not a use.
    expect(uses('cp -r "scripts/withheld/" x', "package.json")).toEqual([
      "package.json scripts/withheld",
    ]);
    expect(uses('// see docs/a-plan.md\ntest("x (docs/a-plan.md)", () => {});')).toEqual([]);
    expect(uses('"scripts/withheld-other.sh"')).toEqual([]);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("private cloud tooling and its lists stay out", () => {
  expect(exported("scripts/cloud/suite.sh", rules)).toBe(false);
  expect(exported("scripts/cloud/known-linux.txt", rules)).toBe(false);
  expect(exported("scripts/mac-queue.sh", rules)).toBe(false);
  expect(exported("test/mac-queue.test.ts", rules)).toBe(false);
});

test("gitleaks missing is a finding", () => {
  const run = vi.fn(() => {
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  });
  expect(releaseExport.gitleaksFindings(work, run)).toEqual([
    "gitleaks: not installed; install gitleaks before exporting",
  ]);
});

test("a fixture is allowed only as an exact value in a named file", () => {
  const dir = mkdtempSync(join(work, "fixtures-"));
  const value = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
  const fixtures = [{ value, files: ["allowed.ts"] }];
  writeFileSync(join(dir, "allowed.ts"), value);
  expect(releaseExport.secretFindings(dir, fixtures)).toEqual([]);
  writeFileSync(join(dir, "elsewhere.ts"), value);
  expect(releaseExport.secretFindings(dir, fixtures)).toEqual([
    "secret: an Anthropic key in elsewhere.ts",
  ]);
  writeFileSync(join(dir, "allowed.ts"), `x${value}`);
  expect(releaseExport.secretFindings(dir, fixtures)).not.toContain(
    "secret: an Anthropic key in allowed.ts",
  );
  writeFileSync(join(dir, "allowed.ts"), `${value}different`);
  expect(releaseExport.secretFindings(dir, fixtures)).toContain(
    "secret: an Anthropic key in allowed.ts",
  );
});

withLinks.each([
  ...[null, "install", "tsc", "unit"].map((failed) => ({
    checkOnly: true,
    withFindings: true,
    failed,
  })),
  ...[null, "install", "tsc", "unit"].map((failed) => ({
    checkOnly: false,
    withFindings: false,
    failed,
  })),
  ...(existsSync(join(ROOT, "scripts/release/audit.ts"))
    ? [{ checkOnly: false, withFindings: false, failed: null, planted: true }]
    : []),
  { checkOnly: false, withFindings: true, failed: null },
  { checkOnly: true, withFindings: false, failed: "floor" },
  { checkOnly: true, withFindings: false, failed: null, missingStrings: true },
  { checkOnly: false, withFindings: false, failed: null, missingStrings: true },
])("export stages: %j", async (scenario) => {
  const { checkOnly, withFindings, failed, missingStrings = false, planted = false } = scenario;
  vi.stubEnv("ANTHROPIC_API_KEY", "fake-parent-key");
  vi.stubEnv("GH_TOKEN", "fake-parent-token");
  vi.stubEnv("npm_execpath", join(work, failed === "unit" ? "pnpm.cjs" : "pnpm.js"));
  const root = mkdtempSync(join(work, "repo-"));
  const out = join(
    work,
    `checked-${checkOnly}-${withFindings}-${failed}-${missingStrings}-${planted}`,
  );
  mkdirSync(join(root, "release"));
  mkdirSync(join(root, "scripts/cloud"), { recursive: true });
  writeFileSync(
    join(root, "release/export.txt"),
    "README.md\nscripts/\nrelease/\ntest/\nfixtures/\npackage.json\npnpm-lock.yaml\npnpm-workspace.yaml\n",
  );
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: [absent]\n");
  writeFileSync(
    join(root, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\nimporters: {.: {}, absent: {}}\n",
  );
  writeFileSync(join(root, "release/pictures-looked-at.json"), "{}");
  writeFileSync(join(root, "release/secret-fixtures.json"), "[]");
  writeFileSync(
    join(root, "README.md"),
    withFindings ? ["sk-ant", "UNLISTEDabcdefghijklmnopqrstuvwxyz"].join("-") : "Pompom",
  );
  writeFileSync(join(root, "scripts/cloud/suite.sh"), "private");
  const reference = "example-fixture.mjs";
  if (planted) {
    mkdirSync(join(root, "scripts", "hooks"), { recursive: true });
    writeFileSync(join(root, "scripts", "hooks", reference), "");
    writeFileSync(join(root, "README.md"), reference);
  }
  const unitFiles = Array.from(
    { length: failed === "floor" ? 649 : 650 },
    (_, i) => `test/unit-${i}.test.ts`,
  );
  mkdirSync(join(root, "test"));
  for (const file of unitFiles)
    writeFileSync(join(root, file), 'import { test } from "vitest"; test("ok", () => {});');
  const link = "fixtures/sample-vault/Attachments/outside-link.md";
  mkdirSync(dirname(join(root, link)), { recursive: true });
  const target = readlinkSync(join(ROOT, link));
  symlinkSync(target, join(root, link));
  const strings = `${root}-strings.txt`;
  if (!missingStrings)
    writeFileSync(strings, "absent-one\nabsent-two\nabsent-three\nabsent-four\nabsent-five\n");
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      root,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      ...args,
    ]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  if (planted) writeFileSync(join(root, "README.md"), "clean working copy");
  // This fixture tests the checked copy; the independent archive scan refuses symlinks.
  vi.spyOn(privateStrings, "scanArchive").mockReturnValue({ hits: [], entries: 0 });
  vi.spyOn(friendsCheck, "packagesOf").mockReturnValue([]);
  vi.spyOn(friendsCheck, "dataNotices").mockReturnValue([]);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const actual = await vi.importActual<typeof childProcess>("node:child_process");
  vi.spyOn(childProcess, "execFileSync").mockImplementation(((
    command: string,
    args: string[],
    options: object,
  ) => {
    // This matrix isolates each publication stage, including in the public snapshot.
    if (
      !planted &&
      command === process.execPath &&
      args.at(-1) === join(ROOT, "scripts/release/audit.ts")
    )
      return "[]";
    if (command === "gitleaks") {
      const reportIndex = args.indexOf("--report-path");
      const report = reportIndex < 0 ? undefined : args[reportIndex + 1];
      if (report) writeFileSync(report, "[]");
      return Buffer.from("");
    }
    return actual.execFileSync(command, args, options);
  }) as typeof execFileSync);
  const stages: string[] = [];
  vi.spyOn(childProcess, "spawnSync").mockImplementation((_command, args, options) => {
    const stage = args?.includes("install") ? "install" : args?.includes("tsc") ? "tsc" : "unit";
    stages.push(stage);
    expect(readlinkSync(join(String(options?.cwd), link))).toBe(target);
    expect(_command).toBe(process.execPath);
    expect(args?.[0]).toBe(process.env.npm_execpath);
    expect(args).toContain("--config.verifyDepsBeforeRun=false");
    expect(args).toContain("--config.offline=true");
    expect(args).toContain("--store-dir");
    if (stage === "install") {
      expect(args).toEqual(expect.arrayContaining(["--frozen-lockfile", "--offline"]));
      for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml"])
        expect(readFileSync(join(String(options?.cwd), file), "utf8")).not.toContain("absent");
    }
    if (stage === "unit") expect(args).toContain("vitest.unit.config.ts");
    expect(options?.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(options?.env?.GH_TOKEN).toBeUndefined();
    if (checkOnly) expect(options?.cwd).toBe(out);
    else expect(String(options?.cwd)).not.toBe(out);
    if (stage === "unit") {
      const path = args?.find((a) => a.startsWith("--outputFile.json="))?.split("=")[1];
      if (path)
        writeFileSync(
          path,
          JSON.stringify({
            testResults: unitFiles.map((file) => ({
              name: join(String(options?.cwd), file),
              status: "passed",
              assertionResults: [{ status: "passed" }],
            })),
            success: failed !== "unit",
          }),
        );
    }
    expect(options?.env?.HOME).not.toBe(process.env.HOME);
    if (process.platform === "darwin")
      expect(
        Buffer.byteLength(
          join(
            options?.env?.TMPDIR ?? "",
            "pompom-test-home-123456",
            "run",
            "0123456789abcdef.sock",
          ),
        ),
      ).toBeLessThan(104);
    return {
      status: stage === failed ? 1 : 0,
      signal: null,
      pid: 0,
      output: [],
      stdout: "",
      stderr: "",
    };
  });
  const status = missingStrings
    ? releaseExport.main(
        [out, "--strings", strings, ...(checkOnly ? ["--check-only", "--no-gitleaks"] : [])],
        root,
      )
    : releaseExport.runExport({
        root,
        out,
        commit: "HEAD",
        strings,
        checkOnly,
        noGitleaks: checkOnly,
      });
  if (planted) {
    expect(status).toBe(1);
    expect(stages).toEqual([]);
    const report = readFileSync(`${out}.export-check/results.json`, "utf8");
    expect(JSON.parse(report)).toMatchObject({
      publishable: false,
      findings: ["Release audit: 1 hit"],
    });
    expect(report + output.mock.calls.flat().join("")).not.toContain(reference);
    // Where it is, said by file, line and column.
    expect(output.mock.calls.flat().join("\n")).toMatch(/^\S+:\d+:\d+$/m);
    expect(existsSync(join(out, "README.md"))).toBe(false);
    return;
  }
  if (missingStrings && !checkOnly) {
    expect(status).toBe(1);
    expect(stages).toEqual([]);
    expect(existsSync(out)).toBe(false);
    expect(errors.mock.calls.flat()).toEqual([
      "Private strings are missing; set POMPOM_RUNS to their root folder or use --strings.",
    ]);
    return;
  }
  if (missingStrings)
    expect(output.mock.calls.flat().join("\n")).toContain("private strings: no strings file");
  expect(status, output.mock.calls.flat().join("\n")).toBe(
    failed || (!checkOnly && withFindings) ? 1 : 0,
  );
  expect(stages).toEqual(!checkOnly && withFindings ? [] : ["install", "tsc", "unit"]);
  if (withFindings)
    expect(output.mock.calls.flat().join("\n")).toContain("secret: an Anthropic key in README.md");
  expect(() => readFileSync(join(out, "scripts/cloud/suite.sh"))).toThrow();
  const result = JSON.parse(
    readFileSync(
      checkOnly ? join(out, ".export-check/results.json") : `${out}.export-check/results.json`,
      "utf8",
    ),
  );
  expect(result.publishable).toBe(!checkOnly && !withFindings && !failed);
  if (stages.length) {
    expect(result.expectedUnitFileCount).toBe(unitFiles.length);
    expect(result.expectedUnitFiles).toHaveLength(unitFiles.length);
    expect(result.minimumUnitFileCount).toBe(650);
    if (failed === "floor")
      expect(
        result.stages.find((s: { name: string }) => s.name === "unit").failures,
      ).toContainEqual({ file: null, reason: "Unit inventory has 649 files; minimum is 650" });
  }
  expect(result.commit).toMatch(/^[a-f0-9]{40}$/);
  if (checkOnly) {
    expect(existsSync(join(out, "CHECK-ONLY-NOT-FOR-PUBLISHING"))).toBe(true);
    expect(existsSync(`${out}.sha256`)).toBe(false);
    expect(existsSync(`${out}.to-look-at`)).toBe(false);
    expect(existsSync(`${out}.export-check`)).toBe(false);
    expect(output.mock.calls.at(-1)?.[0]).toMatch(/^CHECK-ONLY: \d+ scan findings$/);
  } else {
    expect(existsSync(join(out, ".export-check"))).toBe(false);
    expect(existsSync(join(out, "node_modules"))).toBe(false);
  }
  expect(
    result.stages
      .filter((s: { status: number | null }) => s.status !== null)
      .map((s: { name: string }) => s.name),
  ).toEqual(stages);
});

withLinks(
  "only the sample notebook's own link passes the private strings scan, by its path and where it leads",
  () => {
    const dir = mkdtempSync(join(work, "link-"));
    const link = "fixtures/sample-vault/Attachments/outside-link.md";
    mkdirSync(dirname(join(dir, link)), { recursive: true });
    const target = readlinkSync(join(ROOT, link));
    const hit = { rule: 0, name: `./${link}` };
    const others = [
      { rule: 0, name: "./docs/another-link.md" },
      // A private string in the link's own name or target is still a finding.
      { rule: 3, name: `./${link}` },
    ];
    symlinkSync(target, join(dir, link));
    expect(releaseExport.withoutKnownLink(dir, [hit, ...others])).toEqual(others);
    rmSync(join(dir, link));
    symlinkSync("../../../elsewhere.md", join(dir, link));
    expect(releaseExport.withoutKnownLink(dir, [hit])).toEqual([hit]);
    rmSync(join(dir, link));
    expect(releaseExport.withoutKnownLink(dir, [hit])).toEqual([hit]);
  },
);

test("a real export cannot skip gitleaks", () => {
  expect(() =>
    releaseExport.runExport({
      root: work,
      out: join(work, "refused-export"),
      commit: "HEAD",
      strings: "missing",
      noGitleaks: true,
    }),
  ).toThrow("--no-gitleaks is only allowed with --check-only");
});

test("the public Whiskers catalogue keeps both public checks without extra files", () => {
  const dir = mkdtempSync(join(work, "catalogue-"));
  const file = join(dir, "checks.ts");
  writeFileSync(file, readFileSync(join(ROOT, "test/whiskers/checks.ts")));
  const paths = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { CHECKS } from ${JSON.stringify(pathToFileURL(file).href)}; process.stdout.write(JSON.stringify(CHECKS.map(c => c.path)));`,
      ],
      { encoding: "utf8" },
    ),
  );
  expect(paths).toContain("test/private-sweep.test.ts");
  expect(paths).toContain("test/plain-words.test.ts");
  expect(exported("test/private-sweep.test.ts", rules)).toBe(true);
  expect(exported("test/plain-words.test.ts", rules)).toBe(true);
});

test("no tracked lane runner or its tests ships in any snapshot", () => {
  const paths = tracked.length
    ? tracked
    : slashed(
        globSync("**/*", { cwd: ROOT, exclude: ["**/node_modules/**", "**/dist/**", ".git/**"] }),
      );
  const later = [...rules, ...readRules("test/\nscripts/\ndocs/\nfixtures/\n")];
  for (const p of [
    ...paths.filter((p) => RUNNER_PATH.test(p)),
    ...NEVER.map((p) => (p.endsWith("/") ? `${p}example` : p)),
  ]) {
    expect(never(p), p).toBe(true);
    expect(exported(p, later), p).toBe(false);
  }
  // Without Git metadata, the fallback walks the whole snapshot, including on a busy machine.
}, 120_000);

test("unit selection keeps every public Node test, including new nested folders", async () => {
  const base = (await import("../vitest.config.ts")).default;
  const unit = (await import("../vitest.unit.config.ts")).default;
  expect(unit.test?.include).toEqual(base.test?.include);
  const all = slashed(
    globSync(base.test?.include ?? [], {
      cwd: ROOT,
      exclude: ["**/node_modules/**", "**/dist/**"],
    }),
  ).filter((p) => exported(p, rules));
  const selected = slashed(
    globSync(unit.test?.include ?? [], {
      cwd: ROOT,
      exclude: unit.test?.exclude,
    }),
  ).filter((p) => exported(p, rules));
  const browser = (p: string) => {
    const source = readFileSync(join(ROOT, p), "utf8").replace(/^\s*import\s+type\b[^;]+;/gm, "");
    return (
      p === "test/table-spike.test.ts" ||
      (p.startsWith("test/") && /from\s*["']\.\/(?:engine|webkit-here)\.ts["']/.test(source)) ||
      /(?:from\s*|import\s*\()(["'])(?:[^"']*playwright[^"']*|[^"']*shared\/harness\.ts)\1/.test(
        source,
      )
    );
  };
  const expected = all.filter((p) => !browser(p));
  const { MINIMUM_UNIT_FILES } = await import("../scripts/release/unit-files.ts");
  expect(selected.length).toBeGreaterThanOrEqual(MINIMUM_UNIT_FILES);
  expect(selected).toContain("test/release-export.test.ts");
  expect(selected.length).toBeGreaterThanOrEqual(expected.length);
  expect(expected.filter((p) => !selected.includes(p))).toEqual([]);
  expect(selected.filter(browser)).toEqual([]);
  expect(expected.filter((p) => p.startsWith("test/whiskers/")).length).toBeGreaterThan(0);
  // Two repository-wide globs and reads of every public test need headroom on a busy machine.
}, 120_000);

test.each(["ENOENT", "ENOBUFS", "ETIMEDOUT", "exit", "signal"])(
  "gitleaks fails closed on %s",
  (code) => {
    const run = vi.fn(() => {
      throw Object.assign(new Error("do not print secret"), {
        code,
        status: code === "exit" ? 1 : null,
        signal: code === "signal" ? "SIGTERM" : null,
      });
    });
    const findings = releaseExport.gitleaksFindings(work, run);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.join("\n")).not.toContain("do not print secret");
  },
);

test("gitleaks cannot inherit bypasses and reports only file, line and rule", () => {
  const dir = mkdtempSync(join(work, "leaks-"));
  vi.stubEnv("GITLEAKS_CONFIG", "outside.toml");
  vi.stubEnv("GITLEAKS_CONFIG_TOML", "outside config");
  const run = vi.fn((_command, args, options) => {
    expect(options.cwd).not.toBe(dir);
    expect(options.env.GITLEAKS_CONFIG).toBeUndefined();
    expect(options.env.GITLEAKS_CONFIG_TOML).toBeUndefined();
    expect(options.timeout).toBe(600_000);
    expect(readFileSync(args[args.indexOf("--config") + 1], "utf8")).toContain("useDefault = true");
    expect(readFileSync(args[args.indexOf("--gitleaks-ignore-path") + 1], "utf8")).toBe("");
    expect(args).toContain("--ignore-gitleaks-allow");
    writeFileSync(
      args[args.indexOf("--report-path") + 1],
      JSON.stringify([
        {
          File: "example.ts",
          StartLine: 7,
          RuleID: "test-rule",
          Secret: "never show this",
          Match: "never show this",
        },
      ]),
    );
    throw Object.assign(new Error("scanner output withheld"), { status: 1 });
  });
  expect(releaseExport.gitleaksFindings(dir, run as unknown as typeof execFileSync)).toEqual([
    "gitleaks: test-rule in example.ts:7",
  ]);
});

test.each(["not json", "{}", '[{"Secret":"unreadable finding"}]'])(
  "gitleaks refuses a malformed report: %s",
  (report) => {
    const run = vi.fn((_command, args) => {
      expect(args).toContain("--report-path");
      writeFileSync(args[args.indexOf("--report-path") + 1], report);
      return Buffer.from("");
    });
    expect(
      releaseExport.gitleaksFindings(work, run as unknown as typeof execFileSync).length,
    ).toBeGreaterThan(0);
  },
);

test("in-tree scanner overrides and inline suppression are findings", () => {
  const dir = mkdtempSync(join(work, "overrides-"));
  mkdirSync(join(dir, "nested"));
  writeFileSync(join(dir, "nested/.gitleaks.toml"), "");
  writeFileSync(join(dir, ".gitleaksignore"), "");
  writeFileSync(join(dir, "example.ts"), ["gitleaks", "allow"].join(":"));
  expect(releaseExport.secretFindings(dir, [])).toHaveLength(3);
});

test("fixture list refuses plausible real keys, broad paths and long values", () => {
  const file = join(work, "fixtures.json");
  const valid = [{ value: "TEST-example", files: ["test/exact.test.ts"] }];
  writeFileSync(file, JSON.stringify(valid));
  expect(releaseExport.readSecretFixtures(file)).toEqual(valid);
  for (const value of [
    ["sk-ant-api03", "x".repeat(80)].join("-"),
    "TEST" + "x".repeat(60),
    ["ghp", "x".repeat(36)].join("_"),
  ]) {
    writeFileSync(file, JSON.stringify([{ value, files: ["test/example.ts"] }]));
    expect(() => releaseExport.readSecretFixtures(file)).toThrow();
  }
  for (const path of ["*.ts", "../test.ts", "/test.ts", "test/[ab].ts", "C:\\test.ts"]) {
    writeFileSync(file, JSON.stringify([{ value: "TEST-example", files: [path] }]));
    expect(() => releaseExport.readSecretFixtures(file)).toThrow();
  }
});

test("unit reports name missing files and assertion or setup failures", () => {
  const file = join(work, "unit-report.json");
  writeFileSync(
    file,
    JSON.stringify({
      success: false,
      testResults: [
        {
          name: join(work, "test/failed.test.ts"),
          status: "failed",
          assertionResults: [
            {
              status: "failed",
              fullName: "keeps words",
              failureMessages: ["expected saved words"],
            },
          ],
        },
        {
          name: join(work, "test/setup-failed.test.ts"),
          status: "failed",
          message: "listen EPERM",
          assertionResults: [],
        },
      ],
    }),
  );
  expect(
    releaseExport.unitReportFailures(file, work, [
      "test/failed.test.ts",
      "test/setup-failed.test.ts",
      "test/missing.test.ts",
    ]),
  ).toEqual([
    { file: "test/failed.test.ts", reason: "keeps words: expected saved words" },
    { file: "test/setup-failed.test.ts", reason: "listen EPERM" },
    { file: "test/missing.test.ts", reason: "Expected unit file missing from Vitest report" },
  ]);
});

test("secret scanning preserves flags and checks every match", () => {
  const dir = mkdtempSync(join(work, "flags-"));
  const pattern: [string, RegExp] = ["test pattern", /example-token/iu];
  friendsCheck.SECRETS.push(pattern);
  try {
    writeFileSync(join(dir, "test.ts"), "example-token EXAMPLE-TOKEN");
    expect(
      releaseExport.secretFindings(dir, [{ value: "example-token", files: ["test.ts"] }]),
    ).toContain("secret: test pattern in test.ts");
  } finally {
    friendsCheck.SECRETS.pop();
  }
});

test("fixture exceptions keep values and paths exact in gitleaks too", () => {
  const config = releaseExport.gitleaksConfig([
    { value: "TEST-example.with+punctuation", files: ["test/exact.test.ts"] },
  ]);
  expect(config).toContain('condition = "AND"');
  expect(config).toContain(JSON.stringify("^TEST-example\\.with\\+punctuation$"));
  expect(config).toContain(JSON.stringify("^test/exact\\.test\\.ts$"));
});

test("unit reports recognise the real path of an aliased output folder", () => {
  const dir = mkdtempSync(join(work, "real-root-"));
  const alias = `${dir}-alias`;
  symlinkSync(dir, alias, "dir");
  const report = join(dir, "unit.json");
  writeFileSync(
    report,
    JSON.stringify({
      success: true,
      testResults: [{ name: join(realpathSync(dir), "test/one.test.ts"), status: "passed" }],
    }),
  );
  expect(releaseExport.unitReportFailures(report, alias, ["test/one.test.ts"])).toEqual([]);
});

test("type-only Playwright imports remain in the Node inventory", async () => {
  const { unitInventory } = await import("../scripts/release/unit-files.ts");
  const root = mkdtempSync(join(work, "imports-"));
  mkdirSync(join(root, "test"));
  const moduleName = ["play", "wright"].join("");
  const engine = ["en", "gine.ts"].join("");
  const sources = {
    "types.test.ts": `import type { Page } from "${moduleName}";`,
    "multiline.test.ts": `import type {\n Page,\n Browser\n} from "@${moduleName}/test";`,
    "mixed.test.ts": `import type { Page } from "${moduleName}";\nimport { chromium } from "${moduleName}";`,
    "dynamic.test.ts": `const pw = await import("${moduleName}");`,
    "engine.test.ts": `import { launchEngine } from "./${engine}";`,
    "side-effect.test.ts": `import "${moduleName}";`,
  };
  for (const [file, text] of Object.entries(sources)) writeFileSync(join(root, "test", file), text);
  expect(unitInventory(root)).toEqual({
    files: ["test/multiline.test.ts", "test/types.test.ts"],
    browser: [
      "test/dynamic.test.ts",
      "test/engine.test.ts",
      "test/mixed.test.ts",
      "test/side-effect.test.ts",
    ],
  });
});
/** The private paths that exported code names: `"<file> <private path>"` for each, sorted. */
function privateUses(
  files: string[],
  r: { path: string; out: boolean }[],
  read: (f: string) => string = (f) => {
    try {
      return lstatSync(join(ROOT, f)).isFile() ? readFileSync(join(ROOT, f), "utf8") : "";
    } catch {
      return "";
    }
  },
): string[] {
  // Named on purpose: the never list and this test of it; another test's exemption by name; the
  // install lines' tests, which read the private build notes only where they are; and the
  // .claude/CLAUDE.md that init makes in a new vault, and the settings.json its tests put beside it,
  // which are not this repository's own.
  const allowed = new Set([
    "scripts/release/export.ts",
    "test/release-export.test.ts",
    "test/test-days.test.ts test/cloud-runner.test.ts",
    "test/install-ps1.test.ts docs/release-plan.md",
    "test/install-ps1.test.ts docs/friends-preview.md",
    "test/install-ps1.test.ts docs/windows-build.md",
    "test/install-script.test.ts docs/release-plan.md",
    "test/install-script.test.ts docs/friends-preview.md",
    "test/install-script.test.ts docs/linux-build.md",
    "packages/core/src/commands/init.ts .claude",
    "packages/core/src/commands/init.ts CLAUDE.md",
    "packages/core/src/commands/init.test.ts .claude",
    "packages/core/src/commands/init.test.ts .claude/settings.json",
    "packages/core/src/commands/init.test.ts CLAUDE.md",
    "packages/core/src/commands/init-examples.test.ts .claude",
    "packages/core/src/commands/init-examples.test.ts .claude/settings.json",
    "packages/core/src/commands/init-examples.test.ts CLAUDE.md",
    "apps/cli/src/cli.test.ts .claude",
    "apps/cli/src/cli.test.ts CLAUDE.md",
  ]);
  const priv = files.filter((f) => !exported(f, r));
  const privSet = new Set(priv);
  // Folders all of whose files are private, by every level: "scripts/cloud", "test/explorer".
  const dirs = new Set<string>();
  for (const f of priv)
    for (let d = dirname(f); d !== "."; d = dirname(d))
      if (files.every((g) => !g.startsWith(`${d}/`) || privSet.has(g))) dirs.add(d);
  const isPrivate = (p: string) => privSet.has(p) || dirs.has(p.replace(/\/$/, ""));
  // Scripts, tests and the other files named anywhere other than in a doc's text: a doc is read
  // by a path in a string, so for docs only whole strings and join()'s parts count (a test's name
  // may cite one).
  // A one-word folder ("spike") is too common a word to find in text: only as a whole string.
  // Nor the names that are never exported anywhere (".claude"): code may name Claude Code's own
  // folder in the home folder.
  const literal = [...priv.filter((f) => !f.endsWith(".md")), ...dirs]
    .filter((p) => (p.includes("/") || p.includes(".")) && !/(^|\/)\.claude(\/|$)/i.test(p))
    .sort((a, b) => b.length - a.length);
  const code =
    /\.(ts|tsx|mts|mjs|js|cjs|sh|py|json|yml|yaml|ps1|psm1|bat|cmd|swift)$|(^|\/)[^./]+$/;
  const found = new Set<string>();
  for (const f of files) {
    if (!code.test(f) || !exported(f, r) || allowed.has(f)) continue;
    const { text, strings } = codeOf(f, read(f));
    if (!text) continue;
    const uses: string[] = [];
    // Longest first, and each place once: a file's path is not counted again as its folder's.
    const taken: number[] = [];
    for (const p of literal) {
      let at = text.indexOf(p);
      while (at >= 0) {
        const before = text.slice(Math.max(0, at - 64), at);
        const after = text[at + p.length] ?? "";
        // Not inside a longer name, nor under another folder ("pkg/scripts/x"); after a variable
        // ("$ROOT/", "${ROOT}/") or "./" it counts.
        if (
          !taken.includes(at) &&
          !/[\w.-]$/.test(before) &&
          !/(^|[^$\w.-])[\w.-]*\w[\w.-]*\/$/.test(before) &&
          !/[\w.-]/.test(after)
        ) {
          uses.push(p);
          taken.push(at);
        }
        at = text.indexOf(p, at + 1);
      }
    }
    // join() and resolve()'s parts, the brackets counted: from the top folder, and from the
    // file's own folder when the first part is not a string (import.meta.dirname, ROOT).
    for (const call of callArgs(text, /\b(?:join|resolve)\(/g)) {
      const parts = [...call.matchAll(/["'`]([^"'`$]+)["'`]/g)].map((x) => x[1] as string);
      if (parts.length === 0) continue;
      strings.push(parts.join("/"));
      if (!/^\s*["'`]/.test(call)) strings.push(`./${parts.join("/")}`);
    }
    for (const s of strings) {
      // A template's text after its last ${...}: `${ROOT}/docs/x.md` names docs/x.md.
      const plain = s.includes("${") ? s.slice(s.lastIndexOf("}") + 1).replace(/^\//, "") : s;
      // One word alone ("scripts", an argument) is not a path; "spike/" is.
      if (!/[/.]/.test(plain) || /[\s$]/.test(plain)) continue;
      const tidy = plain.replace(/\/+/g, "/").replace(/\/$/, "");
      for (const p of [
        tidy.replace(/^(\.\.?\/)+/, ""),
        /^\.\.?\//.test(tidy)
          ? normalize(join(dirname(f), tidy))
              .split(sep)
              .join("/")
          : "",
      ])
        if (p && isPrivate(p)) uses.push(p);
    }
    for (const u of uses) if (!allowed.has(`${f} ${u}`)) found.add(`${f} ${u}`);
  }
  return [...found].sort();
}

/** The text inside each call's brackets, counting nested ones. */
function callArgs(text: string, opening: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(opening)) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let end = start;
    while (end < text.length && depth > 0) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")") depth--;
      end++;
    }
    out.push(text.slice(start, end - 1));
  }
  return out;
}

/**
 * A file's code without its comments, by its kind, and its strings: in TypeScript and JavaScript
 * one pass takes strings and comments together, so a "dist/*" in a string or an apostrophe in
 * another kind of quote is never taken for a comment's start or a string's end. In shell, YAML
 * and the like a comment never crosses a line.
 */
function codeOf(file: string, text: string): { text: string; strings: string[] } {
  const strings: string[] = [];
  if (/\.(ts|tsx|mts|mjs|js|cjs)$/.test(file)) {
    const code = text.replace(
      /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
      (all, str?: string) => {
        if (!str) return "";
        strings.push(str.slice(1, -1));
        return str;
      },
    );
    return { text: code, strings };
  }
  const code = /\.(sh|py|yml|yaml|ps1|psm1)$|(^|\/)[^./]+$/.test(file)
    ? text.replace(/(^|\s)#(?!!).*$/gm, "$1")
    : text;
  for (const m of code.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)) strings.push((m[1] ?? m[2]) as string);
  return { text: code, strings };
}
