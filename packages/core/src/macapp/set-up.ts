// Pompom's app for Finder set up from Pompom's own page, never from the terminal (rule 12). On two
// Intel Macs the app was never built and the open window said to run commands in Terminal (bug 3,
// 23 and 25 November 2026). Now a press of "Open a file or folder on this Mac…" with no app starts
// the build itself, or, when Apple's command-line tools are missing, asks macOS to show Apple's own
// installer for them: the user's press, so never Pompom opening that window by itself.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "../platform/platform.ts";
import {
  type AppPaths,
  appPaths,
  type BuildFailure,
  buildApp,
  readBuildFailure,
  toolsPresentAsync,
} from "./app.ts";

/** What a set-up needs, given by its test. */
export interface SetUpParts {
  tools: () => boolean | Promise<boolean>;
  build: () => Promise<unknown>;
  askForTools: () => void;
  failure: () => BuildFailure | undefined;
  now: () => number;
}

/** Said while the app is being built. */
export const SETTING_UP =
  "Pompom is setting up its app for Finder on this Mac. It takes a minute or two; then try again.";

/** Added when the last build did not work. */
export const TRYING_AGAIN = "The last try did not work, so Pompom is trying again.";

/** Said when Apple's tools were asked for. */
export const TOOLS_ASKED =
  "Pompom's app for Finder needs Apple's free command-line tools. Pompom asked macOS to show their installer; once they are installed, try again.";

/** How often macOS is asked for the tools' installer: once a minute at most. */
export const INSTALLER_ASKED_EVERY_MS = 60_000;

let building: Promise<unknown> | undefined;
let askedAt = Number.NEGATIVE_INFINITY;

/** Whether a set-up's build is under way in this server. */
export function settingUp(): boolean {
  return building !== undefined;
}

/**
 * Set up the app for a person's press: start its build (once at a time), or ask macOS for Apple's
 * tools. Returns the words to show; never waits for the build.
 */
export async function setUpAppForFinder(parts: SetUpParts = partsHere()): Promise<string> {
  if (building) return SETTING_UP;
  if (!(await parts.tools())) {
    if (parts.now() - askedAt >= INSTALLER_ASKED_EVERY_MS) {
      askedAt = parts.now();
      parts.askForTools();
    }
    return TOOLS_ASKED;
  }
  // Another press may have started one while the tools were asked about.
  if (building) return SETTING_UP;
  const failed = parts.failure();
  building = parts
    .build()
    .catch(() => {
      // Recorded beside the stamp by the build; said at the next press and by doctor.
    })
    .finally(() => {
      building = undefined;
    });
  // The failure's own words (a compiler line, a path) stay for doctor; the page says it plainly.
  return failed ? `${SETTING_UP} ${TRYING_AGAIN}` : SETTING_UP;
}

/** Forget what this server asked, for tests. */
export function resetSetUp(): void {
  building = undefined;
  askedAt = Number.NEGATIVE_INFINITY;
}

function partsHere(paths: AppPaths = appPaths()): SetUpParts {
  // Never under the test runner or the screenshot scripts (as openParts): no real build, no
  // installer window on the Mac running them (Claude review).
  if (process.env.VITEST || process.env.POMPOM_NO_DIALOGS === "1")
    return {
      tools: () => true,
      build: () => Promise.resolve(),
      askForTools: () => {},
      failure: () => undefined,
      now: Date.now,
    };
  return {
    tools: toolsPresentAsync,
    // Built only when Open is missing: a press never rebuilds an app that is there.
    build: () =>
      existsSync(paths.open) ? Promise.resolve() : buildApp({ secrets: platform().secrets() }),
    // Apple's own installer window; xcode-select returns at once, and says nothing we need.
    askForTools: () => {
      try {
        const child = spawn("/usr/bin/xcode-select", ["--install"], {
          stdio: "ignore",
          detached: true,
        });
        // A start that fails (no processes left, say) is reported as an event: never left to
        // end the server (Codex review).
        child.on("error", () => {});
        child.unref();
      } catch {
        // The words still say what is needed.
      }
    },
    failure: () => readBuildFailure(paths),
    now: Date.now,
  };
}
