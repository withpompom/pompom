import { describe, expect, test } from "vitest";
import { ProviderError } from "../models/call.ts";
import { asCommandError } from "./provider-commands.ts";
import { CommandError } from "./registry.ts";

describe("a provider's failure as a command error", () => {
  test("keeps its kind, so a screen can say the service was not reached", () => {
    const e = asCommandError(new ProviderError("unreachable", "unknown")) as CommandError;
    expect(e).toBeInstanceOf(CommandError);
    expect(e.code).toBe("failed");
    expect(e.data).toEqual({ provider: "unreachable" });
    expect(e.message).toBe("The model service could not be reached just now.");
  });

  test("a key refused is refused, with its kind", () => {
    const e = asCommandError(new ProviderError("key_refused")) as CommandError;
    expect(e.code).toBe("refused");
    expect(e.data).toEqual({ provider: "key_refused" });
  });

  test("anything else passes through", () => {
    const other = new Error("x");
    expect(asCommandError(other)).toBe(other);
  });
});
