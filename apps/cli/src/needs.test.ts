import { describe, expect, it } from "vitest";
import { runCli } from "./cli.ts";

describe("bare pompom's Needs you line", () => {
  it.each([0, 1, 2])("counts %i waiting things only, after opening, on stderr", async (count) => {
    const out: string[] = [];
    const err: string[] = [];
    const steps: string[][] = [];
    const code = await runCli(
      [],
      { out: (s) => out.push(s), err: (s) => err.push(s) },
      {
        interactive: true,
        runStep: async (args, io) => {
          steps.push(args);
          if (args[0] === "open") io.out("Pompom is open.");
          else
            io.out(
              JSON.stringify({
                things: [
                  ...Array.from({ length: count }, () => ({ waits: true })),
                  { waits: false },
                ],
              }),
            );
          return 0;
        },
      },
    );
    expect(code).toBe(0);
    expect(steps).toEqual([["open"], ["settings", "needs", "--json"]]);
    expect(out).toEqual(["Pompom is open."]);
    expect(err).toEqual(
      count
        ? [
            `Settings: ${count} ${count === 1 ? "thing needs" : "things need"} you. Run pompom settings needs to see it.`,
          ]
        : [],
    );
  });

  it("does not add a line for noninteractive, JSON, or a failed open", async () => {
    for (const [args, interactive] of [
      [[], false],
      [["--json"], true],
      [[], true],
    ] as const) {
      const err: string[] = [];
      const steps: string[][] = [];
      await runCli(
        [...args],
        { out: () => {}, err: (s) => err.push(s) },
        {
          interactive,
          runStep: async (a) => {
            steps.push(a);
            return 4;
          },
        },
      );
      expect(steps).toEqual(interactive && !args.length ? [["open"]] : []);
      expect(err.join("\n")).not.toContain("needs you");
    }
  });
});
