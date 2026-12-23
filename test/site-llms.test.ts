// The agent guide on the web (docs/agent-guide-plan.md, 3.5, Part 2): llms.txt and llms-full.txt are
// made from the registry with the release's default switches, carry no version number, and, once in
// the site, are exactly what the generator makes; deploy.sh refuses a copy that differs.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandsOn, guideMarkdown, readFeatures } from "../packages/core/src/index.ts";
import { compare, llmsFiles } from "../scripts/site/llms.ts";

const ROOT = join(import.meta.dirname, "..");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-llms-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the agent guide's web files", () => {
  it("llms-full.txt is the whole guide, terminal part in full, with the release's default switches", () => {
    const { "llms-full.txt": full } = llmsFiles();
    expect(full).toBe(guideMarkdown(commandsOn(readFeatures({})), { full: true }));
    expect(full).toContain("## In the person's terminal");
    expect(full).toContain("### pompom note new");
  });

  it("llms.txt is a short index linking the whole guide, in the llms.txt form", () => {
    const { "llms.txt": index } = llmsFiles();
    expect(index.split("\n")[0]).toBe("# Pompom");
    expect(index).toMatch(/^> /m);
    expect(index).toContain("(https://withpompom.com/llms-full.txt)");
    expect(index.length).toBeLessThan(2000);
  });

  it("names no version, so a version bump never changes them", () => {
    const version = JSON.parse(readFileSync(join(ROOT, "apps/cli/package.json"), "utf8"))
      .version as string;
    for (const text of Object.values(llmsFiles())) {
      // A release's number (0.1.0, 0.1.0-alpha.30), never an address such as 127.0.0.1.
      expect(text).not.toMatch(/(?<![\d.])\d+\.\d+\.\d+(-[a-z]+\.\d+)?(?![\d.])/);
      expect(text).not.toContain(version);
    }
  });

  it("never depends on this Mac's switches: a piece switched off here still lists its commands", () => {
    const before = llmsFiles();
    const offHere = Object.fromEntries(Object.keys(readFeatures({})).map((p) => [p, false]));
    expect(guideMarkdown(commandsOn(readFeatures(offHere)), { full: true })).not.toBe(
      before["llms-full.txt"],
    );
    expect(llmsFiles()).toEqual(before);
  });

  it("passes the check when absent or exact, and refuses a copy that differs", () => {
    expect(compare(dir)).toEqual({ differ: [], absent: ["llms.txt", "llms-full.txt"] });
    for (const [name, text] of Object.entries(llmsFiles())) writeFileSync(join(dir, name), text);
    expect(compare(dir)).toEqual({ differ: [], absent: [] });
    writeFileSync(join(dir, "llms-full.txt"), "old guide\n");
    expect(compare(dir).differ).toEqual(["llms-full.txt"]);
  });

  it("the script's exit codes: 0 when absent or exact, 1 on a difference or a lone file, 2 on bad usage, also by a path with a space through a symlink", () => {
    // A symlinked script under a folder with a space: the entry guard must still run the check (it once
    // compared file:// + argv[1] as text, which did nothing there and exited 0).
    const linked = join(dir, "a folder", "llms.ts");
    mkdirSync(join(dir, "a folder"));
    symlinkSync(join(ROOT, "scripts/site/llms.ts"), linked);
    const site = join(dir, "site");
    mkdirSync(site);
    const run = (...args: string[]) =>
      // Node itself with tsx loaded: node_modules/.bin/tsx is a shell script, which Windows cannot
      // start without a shell (its first Windows run, 27 November 2026, had no exit code at all).
      spawnSync(process.execPath, ["--import", "tsx", "--conditions=source", linked, ...args], {
        cwd: ROOT,
        encoding: "utf8",
      }).status;
    expect(run("--check", site)).toBe(0);
    for (const [name, text] of Object.entries(llmsFiles())) writeFileSync(join(site, name), text);
    expect(run("--check", site)).toBe(0);
    writeFileSync(join(site, "llms.txt"), "old\n");
    expect(run("--check", site)).toBe(1);
    rmSync(join(site, "llms.txt"));
    expect(run("--check", site)).toBe(1);
    expect(run("--check")).toBe(2);
    expect(run("--check", join(dir, "missing"))).toBe(2);
  }, 60_000);

  it("deploy.sh runs the check before anything goes up", () => {
    const deploy = readFileSync(join(ROOT, "scripts/site/deploy.sh"), "utf8");
    const check = deploy.indexOf("scripts/site/llms.ts --check");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(deploy.indexOf("pages deploy"));
  });
});
