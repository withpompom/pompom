import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { parse } from "../packages/core/src/yaml-quiet.ts";
import { exported, readRules } from "../scripts/release/export.ts";
import { prunePublicLock, publicLockFindings } from "../scripts/release/public-lock.ts";

const root = join(import.meta.dirname, "..");
const workspaces = "pnpm-workspace.yaml";
const lockfile = "pnpm-lock.yaml";
const files = ["package.json", "apps/web/package.json", "tools/old/README.md"];
let copy: string;

function fixture() {
  copy = mkdtempSync(join(tmpdir(), "public-lock-"));
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    writeFileSync(join(copy, file), "{}");
  }
  writeFileSync(join(copy, workspaces), "packages:\n  - apps/*\n  - tools/*\n");
  writeFileSync(
    join(copy, lockfile),
    `lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      web: {specifier: 'workspace:*', version: 'link:apps/web'}
      foo: {specifier: 1.0.0, version: 1.0.0(bar@2.0.0)}
  tools/old:
    dependencies:
      retired: {specifier: 3.0.0, version: 3.0.0}
packages:
  foo@1.0.0: {}
  bar@2.0.0: {}
  shared@1.0.0: {}
  retired@3.0.0: {}
snapshots:
  foo@1.0.0(bar@2.0.0):
    dependencies: {bar: 2.0.0}
  bar@2.0.0:
    optionalDependencies: {shared: 1.0.0}
  shared@1.0.0: {}
  retired@3.0.0:
    dependencies: {shared: 1.0.0}
`,
  );
}

afterEach(() => rmSync(copy, { recursive: true, force: true }));

test("the public lock keeps shared packages and their peer snapshots", () => {
  fixture();
  prunePublicLock(copy, files);
  const lock = parse(readFileSync(join(copy, lockfile), "utf8"));
  expect(Object.keys(lock.importers)).toEqual(["."]);
  expect(Object.keys(lock.packages)).toEqual(["foo@1.0.0", "bar@2.0.0", "shared@1.0.0"]);
  expect(Object.keys(lock.snapshots)).toEqual([
    "foo@1.0.0(bar@2.0.0)",
    "bar@2.0.0",
    "shared@1.0.0",
  ]);
  expect(parse(readFileSync(join(copy, workspaces), "utf8")).packages).toEqual(["apps/*"]);
});

test("the public lock fits the repository's exported folders", () => {
  copy = mkdtempSync(join(tmpdir(), "public-lock-"));
  for (const file of [lockfile, workspaces]) cpSync(join(root, file), join(copy, file));
  const rules = readRules(readFileSync(join(root, "release/export.txt"), "utf8"));
  const manifests = globSync("**/package.json", {
    cwd: root,
    exclude: ["**/node_modules/**", "**/dist/**"],
  })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => exported(file, rules));
  for (const file of manifests) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(root, file), join(copy, file));
  }
  prunePublicLock(copy, manifests);
  const lock = parse(readFileSync(join(copy, lockfile), "utf8"));
  expect(Object.keys(lock.importers)).toContain("packages/inject-bench");
  expect(Object.keys(lock.importers)).not.toContain("spike");
  for (const folder of Object.keys(lock.importers)) {
    expect(manifests).toContain(folder === "." ? "package.json" : `${folder}/package.json`);
    expect(existsSync(join(root, folder, "package.json"))).toBe(true);
  }
  for (const section of [lock.packages, lock.snapshots])
    expect(Object.keys(section).some((key) => /^(chokidar|readdirp)@/.test(key))).toBe(false);
  expect(parse(readFileSync(join(copy, workspaces), "utf8")).packages).not.toContain("spike");
  const node = lock.importers["."].devDependencies.node;
  const runtime = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devEngines.runtime;
  expect(runtime.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(node.specifier).toBe(`runtime:${runtime.version}`);
  expect(node.version).toBe(node.specifier);
});

test("the export check names missing importers and workspace members", () => {
  fixture();
  expect(publicLockFindings(copy, files)).toEqual([
    "lockfile: no exported package.json for tools/old",
    "workspace: no exported package.json for tools/*",
  ]);
});
