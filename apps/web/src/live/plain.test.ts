import { describe, expect, it } from "vitest";
import { plainHeading } from "./plain.ts";

describe("a heading as plain text, for the contents", () => {
  it("shows links by their words", () => {
    expect(plainHeading("Proposal for [[Pompom]]: Recommendation Engine")).toBe(
      "Proposal for Pompom: Recommendation Engine",
    );
    expect(plainHeading("[[LEAP]] Engine")).toBe("LEAP Engine");
    expect(plainHeading("See [[World models|the overview]]")).toBe("See the overview");
    expect(plainHeading("From [[World models#Definition]]")).toBe("From World models > Definition");
    expect(plainHeading("Read [the paper](https://example.com) first")).toBe(
      "Read the paper first",
    );
  });
  it("drops the marks around words, and keeps the words", () => {
    expect(plainHeading("Rules into git (Drive retirement, step 1)")).toBe(
      "Rules into git (Drive retirement, step 1)",
    );
    expect(plainHeading("**Bold** and *italic* and ==marked== and ~~gone~~")).toBe(
      "Bold and italic and marked and gone",
    );
    expect(plainHeading("The `move` command")).toBe("The move command");
    expect(plainHeading("Notes<sup>1</sup>[^a] ^block-1")).toBe("Notes1");
    expect(plainHeading("机器人的[[规划]]")).toBe("机器人的规划");
  });
});
