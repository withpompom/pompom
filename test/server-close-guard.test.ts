import { expect, it } from "vitest";
import { bareServerCloses } from "./helpers/server-close-guard.ts";

// Simple, deliberately stronger rule: every typed server close in tests uses closeAndWait,
// even if removal/reuse lives in another hook or helper. This checks direct property calls,
// including optional calls and aliases with a known type. It does not analyse `any`, computed
// properties, extracted methods, generated code strings or control flow after a caught failure.
it("test servers close through the shared worker-exit wait before folder removal or reuse", () => {
  expect(
    bareServerCloses(process.cwd()).map(({ file, line }) => `${file}:${line}: use closeAndWait`),
  ).toEqual([]);
}, 60_000);
