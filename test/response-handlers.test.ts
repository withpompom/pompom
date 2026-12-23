// A browser test's page.on("response") handler can still be reading a body when its page closes;
// an unguarded `await r.json()` then rejects with nothing to catch it, and Vitest counts the whole
// stage as one that did not end cleanly (Windows PC, 2 December 2026: the Ask follow-up test,
// browser.test.ts, "Target page, context or browser has been closed"; the Clip-a-page route was the
// same kind, fixed 2 December). Every body read in such a handler must carry its own .catch.
// Route handlers too (page.route, context.route): route.fetch and reading what it fetched reject
// once the page has gone ("route.fetch: Request context disposed", "read ECONNRESET": Linux,
// a-picture-select, 3 December 2026, the Living margin's /api/margin handlers), so each carries its
// own .catch or goes through fetchedJson, which answers nothing when the page has gone; a handler
// that fetched answers through `fulfilled` (route-guard.ts). The scan reads the text of each handler
// written in its route call or named beside it, so it does not see a fetch inside a helper it calls,
// nor a body read without `await` before it (a promise handed on): those are left to review.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { unguardedInRoutes } from "./shared/route-guard.ts";

const ROOT = join(import.meta.dirname, "..");

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : testFiles(p);
    return /\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

/** Body reads with no .catch inside each `.on("response", async ...)` handler of one source text. */
function unguardedReads(source: string): string[] {
  const lines = source.split("\n");
  const found: string[] = [];
  lines.forEach((line, i) => {
    const m = /^(\s*).*\.on\("response", async\b/.exec(line);
    if (!m) return;
    const indent = m[1] ?? "";
    for (let j = i; j < lines.length; j++) {
      const l = lines[j] ?? "";
      // A .catch may sit on the next line when the formatter wraps the chain.
      const next = (lines[j + 1] ?? "").trimStart();
      for (const read of l.matchAll(/await [\w.]+\.(?:json|text|body)\(\)(\.catch\()?(.*)$/g))
        if (!read[1] && !(read[2] === "" && next.startsWith(".catch(")))
          found.push(`${j + 1}: ${l.trim()}`);
      // A handler on one line ends on that line; a longer one at its closing `});`.
      if ((j === i && /\);\s*$/.test(l)) || (j > i && l.startsWith(`${indent}});`))) break;
    }
  });
  return found;
}

describe("page response handlers never leave a body read unguarded", () => {
  it("finds an unguarded read, and passes a guarded one", () => {
    const bad = `    page.on("response", async (r) => {\n      x.push((await r.json()).thread);\n    });\n`;
    const good = `    page.on("response", async (r) => {\n      x.push(await r.text().catch(String));\n    });\n`;
    expect(unguardedReads(bad)).toEqual(["2: x.push((await r.json()).thread);"]);
    expect(unguardedReads(good)).toEqual([]);
    const wrapped = `    page.on("response", async (r) => {\n      x.push(await r.json()\n        .catch(() => 0));\n    });\n`;
    expect(unguardedReads(wrapped)).toEqual([]);
    const oneLine = `    page.on("response", async (r) => x.push(await r.json().catch(() => 0)));\n    y(await r.json());\n`;
    expect(unguardedReads(oneLine)).toEqual([]);
  });

  it("every test file's response handlers catch their body reads", () => {
    // This file's own examples hold an unguarded read on purpose.
    const files = testFiles(join(ROOT, "test")).filter((f) => f !== import.meta.filename);
    const misses = files.flatMap((file) =>
      unguardedReads(readFileSync(file, "utf8")).map((m) => `${relative(ROOT, file)}:${m}`),
    );
    expect(misses).toEqual([]);
  });
});

/** Every TypeScript file under test/ a route handler may sit in (helpers too, not only tests). */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sourceFiles(p);
    return /\.ts$/.test(e.name) ? [p] : [];
  });
}

describe("route handlers never leave a fetch or its body read unguarded", () => {
  it("finds an unguarded fetch or read, and passes guarded ones and Playwright's own answers", () => {
    const bad = [
      '    await page.route("**/api/margin", async (route) => {',
      "      const res = await route.fetch();",
      "      const data = await res.json();",
      "      await route.fulfill({ response: res, json: data });",
      "    });",
      "",
    ].join("\n");
    expect(unguardedInRoutes(bad)).toEqual([
      "2: const res = await route.fetch();",
      "3: const data = await res.json();",
    ]);
    const good = [
      '    await page.route("**/api/margin", async (route) => {',
      "      const got = await fetchedJson(route);",
      "      if (!got) return;",
      "      await route.fulfill({ response: got.response, json: got.json });",
      "    });",
      "",
    ].join("\n");
    expect(unguardedInRoutes(good)).toEqual([]);
    // fulfill, continue and abort need nothing; one line or wrapped by the formatter.
    const oneLine =
      '    await page.route("**/x", (r) => r.fulfill({ status: 204 }));\n    y(await r.json());\n';
    expect(unguardedInRoutes(oneLine)).toEqual([]);
    const wrapped = [
      "    await context.route(",
      '      "**/api/x",',
      "      async (route) => {",
      "        const res = await route",
      "          .fetch()",
      "          .catch(() => null);",
      "        const nested = (await (await route.fetch()).json()) as object;",
      "      },",
      "    );",
      "",
    ].join("\n");
    expect(unguardedInRoutes(wrapped)).toEqual([
      "7: const nested = (await (await route.fetch()).json()) as object;",
    ]);
    // A handler given by name is read where it is defined.
    const named = [
      "    const slow = async (route: Route) => {",
      "      const r = await route.fetch();",
      "    };",
      '    await page.route("**/api/render", slow);',
      "",
    ].join("\n");
    expect(unguardedInRoutes(named)).toEqual(["2: const r = await route.fetch();"]);
  });

  it("every route handler under test/ guards its fetch and its body reads", () => {
    // This file's own examples hold unguarded calls on purpose.
    const files = sourceFiles(join(ROOT, "test")).filter((f) => f !== import.meta.filename);
    const misses = files.flatMap((file) =>
      unguardedInRoutes(readFileSync(file, "utf8")).map((m) => `${relative(ROOT, file)}:${m}`),
    );
    expect(misses).toEqual([]);
  });

  // The commit before the fix (3160ead62, merged in a61f1dfd9), when the repository holds it: the
  // scan must name the margin handler's unguarded fetch. Skipped, visibly, in a copy without that
  // history (a shallow clone, the release's own export): the examples above stand.
  const before = (() => {
    try {
      return execFileSync("git", ["show", "3160ead62^:test/browser.test.ts"], {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return undefined;
    }
  })();
  it.skipIf(before === undefined)(
    "finds the Living margin's handler as it was before its fix (a-margin-route, 3 December 2026)",
    () => {
      if (before === undefined) return;
      const found = unguardedInRoutes(before);
      expect(found.some((m) => m.endsWith("const res = await route.fetch();"))).toBe(true);
      expect(found.length).toBeGreaterThanOrEqual(10);
    },
  );
});
