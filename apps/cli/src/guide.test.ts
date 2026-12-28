import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, commandsOn } from "@pompom/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCli } from "./cli.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-guide-cli-"));
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  vi.stubEnv("POMPOM_CACHE", join(dir, "cache"));
  vi.stubEnv("POMPOM_VAULT", undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    { out: (s) => out.push(s), err: (s) => err.push(s) },
    { cwd: dir },
  );
  expect(err).toEqual([]);
  return { code, text: out.join("\n") };
}

test("guide and machine-readable help work with no configured vault", async () => {
  const vault = vi.spyOn(Context.prototype, "vault").mockImplementation(() => {
    throw new Error("A guide must not look for a vault or its server");
  });
  const markdown = await run(["guide"]);
  expect(markdown.code).toBe(0);
  expect(markdown.text).toContain("## Connected over MCP");
  expect(markdown.text).toContain("## In the person's terminal");
  for (const name of ["guide", "help"]) {
    const result = await run([name, "--json"]);
    expect(result.code).toBe(0);
    const command = commandsOn().find((c) => c.name === name);
    expect(command?.output.safeParse(JSON.parse(result.text)).success).toBe(true);
  }
  expect(vault).not.toHaveBeenCalled();
});

test("the CLI entry point prints Markdown and valid JSON with an empty POMPOM_HOME", () => {
  const main = join(import.meta.dirname, "main.ts");
  for (const args of [["guide"], ["guide", "--json"], ["help", "--json"]]) {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "--conditions=source", main, ...args],
      {
        cwd: join(import.meta.dirname, "../../.."),
        env: { ...process.env, POMPOM_HOME: join(dir, "home"), POMPOM_VAULT: "" },
        encoding: "utf8",
        timeout: 20_000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    if (args.includes("--json")) {
      const c = commandsOn().find((c) => c.name === args[0]);
      expect(c?.output.safeParse(JSON.parse(result.stdout)).success).toBe(true);
    } else expect(result.stdout).toContain("## Rules of the house");
  }
});

test("plain help keeps the usage, with the agents line first", async () => {
  const commands = commandsOn();
  const width = Math.max(...commands.map((c) => c.name.length));
  const expected = [
    "Agents: run pompom guide first.",
    "pompom: a Markdown notebook where agents work as co-authors",
    "",
    "Usage: pompom <command> [arguments] [--json] [--vault <folder>]",
    "At a terminal, pompom alone starts Pompom if it is not running and opens it.",
    "",
    "Commands:",
    ...commands
      .filter((c) => c.clients.includes("cli"))
      .map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "Run pompom <command> --help for its options.",
  ].join("\n");
  for (const args of [["help"], ["--help"], ["-h"], []]) {
    const result = await run(args);
    expect(result.code).toBe(args.length ? 0 : 2);
    expect(result.text).toBe(expected);
  }
  expect((await run(["help", "--help"])).text).toContain("Usage: pompom help [options]");
  expect((await run(["help", "-h"])).text).toContain("--json");
});

test("off a Mac, help never calls the computer a Mac: what only a Mac does says so first", () => {
  const said = commandsOn()
    .filter((c) => c.clients.includes("cli") && /\b(this|the) Mac\b|macOS/.test(c.summary))
    .filter((c) => !c.summary.startsWith("On a Mac"))
    .map((c) => `${c.name}: ${c.summary}`);
  expect(said).toEqual([]);
  const summary = (name: string) => commandsOn().find((c) => c.name === name)?.summary;
  expect(summary("notifier status")).toMatch(/^On a Mac: /);
  expect(summary("ask list")).toBe(
    "Your recent conversations with Claude, kept 7 days on this computer",
  );
});
