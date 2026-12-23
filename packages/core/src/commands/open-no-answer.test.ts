import { expect, it } from "vitest";
import { noAnswer } from "./open-command.ts";

it("calls a server that ended meanwhile restarting, not stuck, and one still there stuck", () => {
  expect(noAnswer({ pid: 42 }, () => false).message).toBe(
    "Pompom stopped just then, perhaps to update or restart. Run pompom open again in a moment.",
  );
  expect(noAnswer({ pid: 42 }, () => true).message).toBe(
    "The server for this vault (process 42) does not answer. Stop it and start it again.",
  );
});
