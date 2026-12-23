// Where Pompom's own files are: the repository while developing, the bundle once installed (release
// plan, section 3). The bundle's build sets `__POMPOM_BUNDLE__`; nothing else tells them apart.
import { readFileSync } from "node:fs";
import { join } from "node:path";

declare const __POMPOM_BUNDLE__: { version: string } | undefined;

const bundle = typeof __POMPOM_BUNDLE__ === "undefined" ? undefined : __POMPOM_BUNDLE__;

/** Whether this is the installed bundle, not the repository. */
export const isBundle = bundle !== undefined;

/**
 * A file Pompom ships beside its code (the web app, the Notifier's source), named by its place in
 * the repository. The bundle keeps the same places under its `share/` folder.
 */
export function shipped(repoPath: string): string {
  // In the bundle this code is lib/main.js; in the repository, packages/core/src/platform/.
  return bundle
    ? join(import.meta.dirname, "..", "share", repoPath)
    : join(import.meta.dirname, "../../../..", repoPath);
}

/** Pompom's own version: the bundle's, or core's package's while developing. */
export function pompomVersion(): string {
  if (bundle) return bundle.version;
  try {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}
