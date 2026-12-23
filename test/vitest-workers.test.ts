// Node 24's V8 aborted Vitest's workers when WebAssembly code GC freed an import wrapper twice
// (exit 0x80000003 on Windows, 19 of 183 unit stages, 13 to 21 November 2026; nodejs/node#66366).
// vitest.config.ts turns that GC off in every worker until a Node 24 release carries the fix.
import { expect, it } from "vitest";

it("test workers run with WebAssembly code GC off, so Node 24's double free cannot abort them", () => {
  expect(process.execArgv).toContain("--no-wasm-code-gc");
});
