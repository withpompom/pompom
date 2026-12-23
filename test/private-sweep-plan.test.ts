import { expect, test } from "vitest";
import { COMMANDS } from "../packages/core/src/commands/all.ts";
import { MACHINE, unclassified } from "./private-sweep/plan.ts";

test("the Private sweep has a MACHINE line for every command", () => {
  const names = COMMANDS.map((c) => c.name);
  expect(unclassified(names)).toEqual([]);
  expect(Object.keys(MACHINE).sort()).toEqual(names.sort());
});

test("the sweep names every command without a line", () => {
  expect(unclassified(["search", "made up", "constructor"])).toEqual(["made up", "constructor"]);
});

test("every safe command says what it touches", () => {
  for (const [name, m] of Object.entries(MACHINE))
    if (m.how === "safe") expect(m.does.trim(), name).not.toBe("");
});
