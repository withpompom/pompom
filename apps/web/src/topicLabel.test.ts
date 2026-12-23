import { describe, expect, it } from "vitest";
import { topicLabel } from "./topicLabel.ts";

describe("topicLabel", () => {
  it("names the count, so it never reads as part of a name ending in a number", () => {
    expect(topicLabel("Robotics 2025", 12)).toBe("Robotics 2025 · 12 notes");
    expect(topicLabel("机器人", 1)).toBe("机器人 · 1 note");
    expect(topicLabel("Archive", 12000)).toBe("Archive · 12,000 notes");
  });
});
