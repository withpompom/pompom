// A screen's call to a command the server will not run answers 404 and "No such command", and only
// a person pressing the button finds out: a browser test that stands in for the route cannot.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { COMMANDS } from "../packages/core/src/commands/all.ts";
import { allows } from "../packages/core/src/commands/registry.ts";

const SRC = join(import.meta.dirname, "..", "apps", "web", "src");

/** The names the screens pass to `call(...)` as a plain string. */
function namesCalled(): Set<string> {
  const names = new Set<string>();
  for (const e of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue;
    const text = readFileSync(join(e.parentPath, e.name), "utf8");
    for (const m of text.matchAll(/\bcall(?:<[^(]*?>)?\(\s*"([a-z][a-z-]*(?: [a-z-]+)*)"/g))
      names.add(m[1] as string);
  }
  return names;
}

describe("the screens' commands", () => {
  // A name a screen works out as it runs is not in the text: this catches those too.
  test("every command offered to the browser is one the server runs", () => {
    const refused = COMMANDS.filter(
      (c) => c.clients.includes("browser") && !allows(c, "browser"),
    ).map((c) => c.name);
    expect(refused).toEqual([]);
  });

  test("every command a screen calls is one the server runs for a browser", () => {
    const called = namesCalled();
    expect(called.size).toBeGreaterThan(50);
    const refused = [...called].filter((name) => {
      const command = COMMANDS.find((c) => c.name === name);
      return !command || !allows(command, "browser");
    });
    expect(refused).toEqual([]);
  });
});
