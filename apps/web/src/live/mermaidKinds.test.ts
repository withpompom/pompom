// Pompom's list of Mermaid's diagram kinds (packages/core/src/markdown/code-guess.ts) against the
// Mermaid Pompom ships (docs/code-language-guess-plan.md, section 3): every kind listed is one
// Mermaid draws, and every diagram Mermaid can draw is reached by a kind listed, but the ones left
// out on purpose. An upgrade that adds a kind fails here until the list has it.
import { expect, test } from "vitest";
import { MERMAID_KINDS } from "../../../../packages/core/src/markdown/code-guess.ts";

test("the Mermaid kinds Pompom offers are Mermaid's own, all of them", async () => {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false });
  const reached = new Set<string>();
  for (const kind of MERMAID_KINDS) {
    let id = "";
    try {
      id = mermaid.detectType(`${kind}\n  a`);
    } catch {}
    expect(id, `${kind} is not a kind Mermaid draws`).not.toBe("");
    reached.add(id);
  }
  // `graph TD` reaches the same flowchart as `flowchart`.
  expect(mermaid.detectType("graph TD\n  a")).toBe(mermaid.detectType("flowchart\n  a"));
  // Left out on purpose: the version line, and Mermaid's own entries that are not diagrams.
  const aside = new Set(["info", "error", "---"]);
  const registered = mermaid
    .getRegisteredDiagramsMetadata()
    .map((d) => d.id)
    .filter((id) => !aside.has(id));
  expect(registered.filter((id) => !reached.has(id))).toEqual([]);
});
