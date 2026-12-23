import { describe, expect, it } from "vitest";
import { renameTarget } from "./NoteTools.tsx";

describe("the title's rename question", () => {
  it.each(["  ", "\u3000", "\u00a0"])("keeps inner spaces %j as written", (space) => {
    const title = `World${space}models`;
    expect(renameTarget(title, title)).toBeNull();
    expect(renameTarget(`New${space}title`, title)).toBe(`New${space}title`);
  });

  it.each([" ", "\u3000", "\u00a0"])("trims only the edges %j of both titles", (space) => {
    const edged = `${space}World models${space}`;
    expect(renameTarget(edged, "World models")).toBeNull();
    expect(renameTarget("World models", edged)).toBeNull();
    expect(renameTarget(edged, "Old title")).toBe("World models");
    expect(renameTarget(`${space}New  title${space}`, "Old title")).toBe("New  title");
  });

  it("makes line breaks spaces without changing the spaces beside them", () => {
    expect(renameTarget("World\r\nmodels", "Old title")).toBe("World models");
    expect(renameTarget("World\nmodels", "World models")).toBeNull();
    expect(renameTarget("World models", "World\nmodels")).toBeNull();
    expect(renameTarget("World \nmodels", "Old title")).toBe("World  models");
  });

  it("asks only for a different non-empty title, including the fixed title's comparison", () => {
    expect(renameTarget(" \u3000\u00a0\n", "World models")).toBeNull();
    expect(renameTarget("AGENTS", "AGENTS")).toBeNull();
    expect(renameTarget(" AGENTS ", "AGENTS")).toBeNull();
    expect(renameTarget("New title", "Old title")).toBe("New title");
  });
});
