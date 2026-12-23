import { describe, expect, it } from "vitest";
import type { Context } from "./context.ts";
import { whenRead } from "./when-command.ts";

// Tuesday 6 October 2026, midday UTC.
const ctx = { now: Date.UTC(2026, 9, 6, 12, 0) } as Context;
const read = (text: string) =>
  whenRead.run(ctx, whenRead.input.parse({ text })) as ReturnType<typeof whenRead.run>;

describe("when read", () => {
  it("reads English and Chinese days", async () => {
    const tomorrow = await read("tomorrow");
    expect(tomorrow).toMatchObject({ found: true, choices: [{ date: "2026-10-07" }] });
    expect(await read("明天")).toMatchObject({ found: true, choices: [{ date: "2026-10-07" }] });
    expect(await read("next Monday")).toMatchObject({
      found: true,
      choices: [{ date: "2026-10-12" }],
    });
  });

  it("finds nothing in words that are no day, and refuses empty text", async () => {
    expect(await read("gripper torque")).toEqual({ found: false, choices: [] });
    expect(() => whenRead.input.parse({ text: "" })).toThrow();
  });
});

describe("when read, relative to a day and read whole (docs/completion-plan.md, 15.1)", () => {
  const ask = (input: Record<string, unknown>) =>
    whenRead.run(ctx, whenRead.input.parse(input)) as ReturnType<typeof whenRead.run>;

  it("reads relative to a base day", async () => {
    expect(await ask({ text: "tomorrow", base: "2026-11-01" })).toMatchObject({
      choices: [{ date: "2026-11-02" }],
    });
    expect(() => whenRead.input.parse({ text: "x", base: "2026-02-30" })).toThrow();
  });

  it("reads only an ending read in full", async () => {
    expect(await ask({ text: "call Mei tomorrow", whole: true, base: "2026-11-01" })).toEqual({
      found: true,
      choices: [{ date: "2026-11-02", matched: "tomorrow" }],
    });
    expect(await ask({ text: "tomorrow at 3pm", whole: true })).toEqual({
      found: false,
      choices: [],
    });
  });
});
