// The public export's Node-only suite. Browser suites keep their usual configuration.
import { defineConfig } from "vitest/config";
import { unitInventory } from "./scripts/release/unit-files.ts";
import base from "./vitest.config.ts";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    exclude: ["**/node_modules/**", "**/dist/**", ...unitInventory(import.meta.dirname).browser],
  },
});
