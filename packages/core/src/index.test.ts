import { VERSION } from "@pompom/core";
import { expect, test } from "vitest";

test("core resolves from source", () => {
  expect(VERSION).toBe("0.0.0");
});
