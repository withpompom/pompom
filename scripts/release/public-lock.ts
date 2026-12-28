import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { parseDocument } from "../../packages/core/src/yaml-quiet.ts";

type Dependencies<Version> = {
  dependencies?: Record<string, Version>;
  optionalDependencies?: Record<string, Version>;
};
type Pin = { version: string };
type Lock = {
  importers: Record<string, Dependencies<Pin> & { devDependencies?: Record<string, Pin> }>;
  snapshots?: Record<string, Dependencies<string>>;
  packages?: Record<string, unknown>;
};

function readYaml(root: string, name: string) {
  const file = join(root, name);
  if (!lstatSync(file).isFile()) throw new Error(`Not a regular file: ${name}`);
  const document = parseDocument(readFileSync(file, "utf8"));
  if (document.errors.length) throw document.errors[0];
  return document;
}

function publicFiles(root: string, files: string[]) {
  const folders = new Set(
    files
      .filter(
        (file) => posix.basename(file) === "package.json" && lstatSync(join(root, file)).isFile(),
      )
      .map(posix.dirname),
  );
  const lock = readYaml(root, "pnpm-lock.yaml");
  if (lock.get("lockfileVersion") !== "9.0") throw new Error("Expected pnpm lockfile version 9.0");
  const workspace = readYaml(root, "pnpm-workspace.yaml");
  const entries: Lock = lock.toJS();
  const patterns: string[] = workspace.toJS().packages;
  const missingImporters = Object.keys(entries.importers).filter((folder) => !folders.has(folder));
  const missingPatterns = patterns.flatMap((pattern, index) => {
    const glob = pattern.replace(/^!/, "").replace(/^\.\//, "").replace(/\/$/, "");
    return [...folders].some((folder) => posix.matchesGlob(folder, glob))
      ? []
      : [{ pattern, index }];
  });
  return { lock, workspace, entries, missingImporters, missingPatterns };
}

export function prunePublicLock(root: string, files: string[]): void {
  const { lock, workspace, entries, missingImporters, missingPatterns } = publicFiles(root, files);
  for (const { index } of missingPatterns.reverse()) workspace.deleteIn(["packages", index]);
  for (const folder of missingImporters) lock.deleteIn(["importers", folder]);

  const snapshots = entries.snapshots ?? {};
  const reached = new Set<string>();
  const visit = (name: string, version: string) => {
    if (version.startsWith("link:")) return;
    const named = `${name}@${version}`;
    const key = Object.hasOwn(snapshots, named) ? named : version;
    if (!Object.hasOwn(snapshots, key)) throw new Error(`Missing lockfile snapshot: ${named}`);
    reached.add(key);
  };
  for (const [folder, importer] of Object.entries(entries.importers)) {
    if (missingImporters.includes(folder)) continue;
    for (const group of [
      importer.dependencies,
      importer.devDependencies,
      importer.optionalDependencies,
    ])
      for (const [name, pin] of Object.entries(group ?? {})) visit(name, pin.version);
  }
  for (const key of reached) {
    const snapshot = snapshots[key];
    for (const group of [snapshot.dependencies, snapshot.optionalDependencies])
      for (const [name, version] of Object.entries(group ?? {})) visit(name, version);
  }
  const packages = new Set([...reached].map((key) => key.split("(", 1)[0]));
  for (const key of Object.keys(snapshots))
    if (!reached.has(key)) lock.deleteIn(["snapshots", key]);
  for (const key of Object.keys(entries.packages ?? {}))
    if (!packages.has(key)) lock.deleteIn(["packages", key]);
  const format = { lineWidth: 0, flowCollectionPadding: false };
  writeFileSync(join(root, "pnpm-lock.yaml"), lock.toString(format));
  writeFileSync(join(root, "pnpm-workspace.yaml"), workspace.toString(format));
}

export function publicLockFindings(root: string, files: string[]): string[] {
  const { missingImporters, missingPatterns } = publicFiles(root, files);
  return [
    ...missingImporters.map((folder) => `lockfile: no exported package.json for ${folder}`),
    ...missingPatterns.map(({ pattern }) => `workspace: no exported package.json for ${pattern}`),
  ];
}
