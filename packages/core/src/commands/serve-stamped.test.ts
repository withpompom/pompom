import { expect, it } from "vitest";
import { stamped } from "./serve-command.ts";

it("puts the time before the server's lines in a log file, never in a terminal", () => {
  const at = new Date("2026-11-04T08:10:00.000Z");
  expect(stamped("Pompom is running.", true, at)).toBe(
    "2026-11-04T08:10:00.000Z Pompom is running.",
  );
  expect(stamped("Pompom is running.", false, at)).toBe("Pompom is running.");
});
