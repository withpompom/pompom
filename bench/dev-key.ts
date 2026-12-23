// The development API key's Keychain entry is named by POMPOM_DEV_KEYCHAIN_SERVICE, set where the
// project's own sessions start (the private working settings), so no exported file names it
// (docs/release-plan.md: Keychain entry names stay out of the public repository).
import { execFileSync } from "node:child_process";

const UNSET =
  "Set POMPOM_DEV_KEYCHAIN_SERVICE to the name of the Keychain entry that holds the development API key (Pompom's own Claude sessions set it from .claude/settings.json).";

function serviceName(): string | undefined {
  const name = process.env.POMPOM_DEV_KEYCHAIN_SERVICE;
  return name?.trim() ? name : undefined;
}

// For the benches, run as scripts: one plain line and exit 2.
export function devKeyService(): string {
  const name = serviceName();
  if (!name) {
    process.stderr.write(`${UNSET}\n`);
    process.exit(2);
  }
  return name;
}

// For code inside a Vitest run (the explorer), where exiting the process would hide the line: throws it.
export function devKeyServiceOrThrow(): string {
  const name = serviceName();
  if (!name) throw new Error(UNSET);
  return name;
}

// Reads the key itself from the Keychain. The system's own `security` by full path (never one found
// on PATH), its error output dropped, and a failure reported in fixed words: an error object from
// the child could carry what it printed, and that might be the key.
export function readDevKey(service: string): string {
  try {
    return execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-a", process.env.USER ?? "", "-s", service, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    throw new Error("The Keychain entry named by POMPOM_DEV_KEYCHAIN_SERVICE could not be read.");
  }
}
