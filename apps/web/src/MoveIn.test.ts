import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NotCarried } from "./MoveIn.tsx";

const said = (rows: { why: string; paths: string[]; count: number }[]) =>
  renderToStaticMarkup(createElement(NotCarried, { rows })).replace(/<!-- -->/g, "");

describe("an import's report on the screen", () => {
  it("names each note left as written, since its words may not all show", () => {
    expect(
      said([
        {
          why: "In the export, Invalid YAML metadata kept as written",
          paths: ["Recipe.md", "Work/Plan.md"],
          count: 2,
        },
      ]),
    ).toBe(
      "<li>Not carried over: In the export, Invalid YAML metadata kept as written: Recipe.md, Work/Plan.md.</li>",
    );
  });

  it("names the first ten and counts the rest; a reason with no note named stays a sentence", () => {
    const paths = Array.from({ length: 12 }, (_, i) => `N${i + 1}.md`);
    expect(said([{ why: "Comments", paths, count: 12 }])).toBe(
      `<li>Not carried over: Comments: ${paths.slice(0, 10).join(", ")} and 2 more.</li>`,
    );
    expect(said([{ why: "Comments", paths: [], count: 3 }])).toBe(
      "<li>Not carried over: Comments.</li>",
    );
  });
});
