// Safari's engine for the few tests that check it beside Chromium: asked first whether it can run
// here, so no test waits out a launch that never answers. No test hooks here, so importing it
// changes nothing else in a test file.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { type Browser, webkit } from "playwright";
/**
 * Why Playwright's WebKit cannot run on this computer, or undefined when it can. Asked before a
 * launch, so a test does not wait out a launch that never answers: on a Mac nobody is logged in at
 * (the leased cloud Mac), WebKit's app starts and never answers, while Chromium needs no screen
 * session (Stream C's probes, 23 November 2026; 24 November 2026: skip at once there, saying
 * so).
 */
export function webkitMissing(): string | undefined {
  if (!existsSync(webkit.executablePath())) return "WebKit is not installed here";
  if (process.platform === "darwin") {
    const owner = spawnSync("stat", ["-f", "%Su", "/dev/console"], {
      encoding: "utf8",
    }).stdout?.trim();
    if (!owner || owner === "root")
      return "nobody is logged in at this Mac's screen, which WebKit needs";
  }
  return undefined;
}

/**
 * Launches Safari's engine for one test, or says in one line why it cannot run here and gives
 * nothing, so the test returns at once as it did when WebKit was missing (above).
 */
export async function launchWebkit(): Promise<Browser | undefined> {
  const why = webkitMissing();
  if (why) {
    console.warn(`Skipped, Safari's engine: ${why}`);
    return undefined;
  }
  try {
    return await webkit.launch({ timeout: 15_000 });
  } catch (e) {
    console.warn(
      `Skipped, Safari's engine: WebKit did not start (${(e as Error).message.split("\n")[0]})`,
    );
    return undefined;
  }
}
