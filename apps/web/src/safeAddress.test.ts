import { expect, test } from "vitest";
import { safeAddressSentence } from "./SafeAddress.tsx";

test("the safe address names this person's own port, not 4747 for everyone", () => {
  expect(safeAddressSentence("4748")).toMatch(/becomes https:\/\/pompom\.localhost:4748\.$/);
});
