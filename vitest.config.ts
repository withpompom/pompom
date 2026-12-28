import { defineConfig } from "vitest/config";
import { guardMacQueue } from "./scripts/test-queue-guard.mjs";

// The shared test computer requires the queue or one named test file.
guardMacQueue();

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    // Vitest's 5-second default failed tests that pass alone whenever other streams kept the Mac
    // busy (load 11 to 20; private run notes, item 2). A test that sets its own
    // limit keeps it; a hung test now fails after 30 seconds instead of 5.
    testTimeout: 30_000,
    // Windows takes longer to close a browser and clear its folder in a whole run (19 December 2026).
    hookTimeout: process.platform === "win32" ? 120_000 : 30_000,
    // Node 24's V8 can free a WebAssembly import wrapper twice while its code GC runs and abort the
    // process ("Check failed: jit_page_->allocations_.erase(addr) == 1", exit 0x80000003 on
    // Windows): 19 of 183 Windows unit stages from 13 to 21 November 2026, in test files that load
    // jieba-wasm or zxing-wasm (nodejs/node#66366; the fix, nodejs/node#66376, is not in a 24.x
    // release yet). Without wasm code GC there is nothing to free twice; a test file's process is
    // short-lived, so the code it keeps costs nothing. Remove once Node 24 carries the fix.
    execArgv: ["--no-wasm-code-gc"],
  },
});
