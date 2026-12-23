import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import {
  closeCompiler,
  nativeIn,
  pathEndsWith,
  sources,
  workerViolations,
} from "./helpers/worker-guard.ts";

afterAll(closeCompiler);

const root = fileURLToPath(new URL("../", import.meta.url));
it("every worker has its own watch and ending, and termination references are centralised", () => {
  const violations: string[] = [];
  for (const kind of ["packages", "apps"])
    for (const entry of readdirSync(join(root, kind), { withFileTypes: true })) {
      if (!entry.isDirectory() || (kind === "apps" && entry.name === "web")) continue;
      const dir = join(root, kind, entry.name, "src");
      if (!existsSync(dir)) continue;
      for (const file of sources(dir)) {
        if (pathEndsWith(file, "/platform/worker-end.ts")) continue;
        violations.push(...workerViolations(file));
      }
    }
  expect(violations).toEqual([]);
});

it("matches guard path suffixes on Windows and POSIX", () => {
  for (const suffix of ["/platform/worker-end.ts", "/packages/server/src/server.ts"]) {
    expect(pathEndsWith(`C:\\pompom${suffix.replaceAll("/", "\\")}`, suffix)).toBe(true);
    expect(pathEndsWith(`/pompom${suffix}`, suffix)).toBe(true);
    expect(pathEndsWith(`/pompom${suffix}.bak`, suffix)).toBe(false);
  }
});

function withWorkerFiles(check: (host: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "pompom-worker-flow-"));
  const sqlite = createRequire(join(root, "packages/core/package.json")).resolve("better-sqlite3");
  try {
    writeFileSync(
      join(dir, "load-native.js"),
      `import Database from ${JSON.stringify(sqlite)}; new Database(":memory:").close();`,
    );
    writeFileSync(join(dir, "native-worker.js"), 'import "./load-native.js";');
    writeFileSync(join(dir, "empty-worker.js"), 'import {} from "./load-native.js";');
    writeFileSync(join(dir, "plain-worker.ts"), 'import "node:worker_threads";');
    check(join(dir, "host.ts"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("follows empty named imports into SQLite before allowing a plain ending", () => {
  withWorkerFiles((host) => {
    const source = `const w = watchLoaded(new Worker(new URL("./empty-worker.js", import.meta.url))); stopPlainWorker(w);`;
    expect(workerViolations(host, source).join("\n")).toMatch(
      /stopPlainWorker loads native.*better-sqlite3/,
    );
  });
});

it.each([
  ['"./native-worker.js"', /stopPlainWorker loads native.*better-sqlite3/],
  ['"./missing-worker.ts"', /cannot resolve/],
  ["unknownPath()", /unknown worker URL/],
] as const)("checks a conditional worker URL's false branch: %s", (branch, error) => {
  withWorkerFiles((host) => {
    const source = `const w = watchLoaded(new Worker(new URL(flag ? "./plain-worker.ts" : ${branch}, import.meta.url))); stopPlainWorker(w);`;
    expect(workerViolations(host, source).join("\n")).toMatch(error);
  });
});

it("checks both conditional URL branches using TypeScript sources for built JavaScript", () => {
  withWorkerFiles((host) => {
    const source = `const w = watchLoaded(new Worker(new URL(ext === "ts" ? "./plain-worker.ts" : "./plain-worker.js", import.meta.url))); stopPlainWorker(w);`;
    expect(workerViolations(host, source)).toEqual([]);
  });
});

it("inspects a JavaScript worker the URL names even when a plain TypeScript twin exists (Codex recheck 3)", () => {
  withWorkerFiles((host) => {
    writeFileSync(join(dirname(host), "twin-worker.ts"), 'import "node:worker_threads";');
    writeFileSync(join(dirname(host), "twin-worker.js"), 'import "./load-native.js";');
    const source = `const w = watchLoaded(new Worker(new URL("./twin-worker.js", import.meta.url))); stopPlainWorker(w);`;
    expect(workerViolations(host, source).join("\n")).toMatch(
      /stopPlainWorker loads native.*better-sqlite3/,
    );
  });
});

it("rejects shared helper flow instead of borrowing another worker's ending", () => {
  const source = `function observe(w) { w.on("message", () => {}); }
    const a = watchLoaded(new Worker('a'));
    const b = watchLoaded(new Worker('b'));
    const alias = b;
    observe(a); observe(alias); endWorker(a);`;
  const errors = workerViolations(join(root, "shared-helper.ts"), source).join("\n");
  expect(errors).toContain(
    "ambiguous worker flow through observe: pass one worker per helper, or end it where it is made",
  );
  expect(errors).toMatch(/no end on its binding/);
});

it("rejects native and plain workers sharing a helper without conflating their endings", () => {
  withWorkerFiles((host) => {
    const source = `function observe(w) { w.on("message", () => {}); }
      const a = watchLoaded(new Worker(new URL("./native-worker.js", import.meta.url)));
      const b = watchLoaded(new Worker(new URL("./plain-worker.ts", import.meta.url)));
      observe(a); observe(b); endWorker(a); stopPlainWorker(b);`;
    const errors = workerViolations(host, source);
    expect(errors).toEqual([
      `${host}: ambiguous worker flow through observe: pass one worker per helper, or end it where it is made`,
    ]);
  });
});

it("keeps worker flow through a helper with one call site", () => {
  const source = `function finish(w) { endWorker(w); }
    const a = watchLoaded(new Worker('a')); finish(a);`;
  expect(workerViolations(join(root, "single-helper.ts"), source)).toEqual([]);
});

it("finds SQLite through a native worker's real import graph", () => {
  expect(nativeIn(join(root, "packages/server/src/phrase-worker.ts"))).toMatch(/better-sqlite3/);
});

it("rejects native optional packages behind pnpm-style symlinks", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-worker-guard-"));
  const put = (path: string, text: string) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  try {
    put(
      "store/sharp/package.json",
      JSON.stringify({
        name: "sharp",
        main: "index.cjs",
        optionalDependencies: { "@img/sharp-test": "1" },
      }),
    );
    put("store/sharp/index.cjs", "module.exports = {};");
    put(
      "store/sharp/node_modules/@img/sharp-test/package.json",
      JSON.stringify({ name: "@img/sharp-test", os: [process.platform], main: "index.js" }),
    );
    put("store/sharp/node_modules/@img/sharp-test/index.js", "module.exports = {};");
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(join(dir, "store/sharp"), join(dir, "node_modules/sharp"), "junction");
    expect(nativeIn(put("worker.ts", 'import "sharp";'))).toMatch(/sharp.*@img\/sharp-test/);
    const host = put(
      "host.ts",
      `const worker = watchLoaded(new Worker(new URL("./worker.ts", import.meta.url))); stopPlainWorker(worker);`,
    );
    expect(workerViolations(host).join("\n")).toMatch(/stopPlainWorker loads native/);
    put("node_modules/deep/package.json", '{"name":"deep","main":"index.js"}');
    put("node_modules/deep/index.js", "module.exports = {};");
    put("node_modules/deep/build/Release/native.node", "");
    expect(nativeIn(put("worker.ts", 'import "deep";'))).toMatch(/native.node|deep/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([
  ['import("./x.node");', /x\.node/, false],
  ['import "missing-worker-package";', /worker.ts: cannot resolve missing-worker-package/, true],
  ["import(name);", /non-literal import/, true],
  ['import "./broken.cjs";', /broken.cjs: cannot parse/, true],
  ['import "./broken.js";', /broken.js: cannot parse/, true],
] as const)("rejects unsafe import %s", (source, message, throws) => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-worker-import-"));
  try {
    const entry = join(dir, "worker.ts");
    writeFileSync(entry, source);
    writeFileSync(join(dir, "broken.cjs"), "function {");
    writeFileSync(join(dir, "broken.js"), "const = ;");
    if (throws) expect(() => nativeIn(entry)).toThrow(message);
    else expect(nativeIn(entry)).toMatch(message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rejects an eval worker with a dynamic native import", () => {
  const file = join(root, "eval-fixture.ts");
  const source = `const w = watchLoaded(new Worker('import("./x.node")', { eval: true })); stopPlainWorker(w);`;
  expect(workerViolations(file, source).join("\n")).toMatch(/stopPlainWorker loads native/);
});

it("rejects removing only RelatedHost's finder watch while the reader keeps its watch", () => {
  const file = join(root, "packages/server/src/related-host.ts");
  const source = readFileSync(file, "utf8")
    .replace("const finder = watchLoaded(", "const finder = (")
    .replace("      }),\n    );", "      })\n    );");
  expect(workerViolations(file, source).join("\n")).toMatch(/missing immediate watchLoaded/);
});
it("rejects removing secret-service's watch even though it ends through the stuck helper", () => {
  const file = join(root, "packages/core/src/secrets/secret-service.ts");
  const source = readFileSync(file, "utf8")
    .replace("const w = watchLoaded(", "const w = (")
    .replace("      }),\n    );", "      })\n    );");
  expect(workerViolations(file, source).join("\n")).toMatch(/missing immediate watchLoaded/);
});

it("requires the same binding, even when two locals share a name", () => {
  const file = join(root, "binding-fixture.ts");
  const source = `function first() { const worker = watchLoaded(new Worker('a')); }
    function second() { const worker = somethingElse; endWorker(worker); }`;
  expect(workerViolations(file, source).join("\n")).toMatch(/no end on its binding/);
  const fields = `class Host { #a; #b;
    start() { this.#a = new Worker('a'); watchLoaded(this.#b); }
    end() { endWorker(this.#a); }
  }`;
  expect(workerViolations(file, fields).join("\n")).toMatch(/missing immediate watchLoaded/);
  expect(
    workerViolations(file, fields.replace("watchLoaded(this.#b)", "watchLoaded(this.#a)")),
  ).toEqual([]);
});

it.each([
  "w.terminate()",
  "w.terminate?.()",
  "w?.terminate()",
  "w.terminate.bind(w)",
  "consume(w.terminate)",
  'w["terminate"]()',
  "const { terminate } = w",
])("rejects termination reference %s", (expression) => {
  expect(workerViolations(join(root, "fixture.ts"), `${expression};`).join("\n")).toMatch(
    /termination reference/,
  );
});
