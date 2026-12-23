import { describe, expect, test } from "vitest";
import { pictureTargets } from "./stay.ts";

const shape = { width: 1600, height: 900 };

describe("pictureTargets: where the note's pictures lead before its links arrive", () => {
  test("a picture's name, written as the note writes it, leads to its path", () => {
    const m = pictureTargets("![[Wide.png]]\n\n![[Tall.png|220]] ![x](pics/Sq%20one.png)", {
      "attachments/Wide.png": shape,
      "Tall.png": shape,
      "pics/Sq one.png": shape,
    });
    expect(m.get("Wide.png")).toBe("attachments/Wide.png");
    expect(m.get("Tall.png")).toBe("Tall.png");
    expect(m.get("pics/Sq one.png")).toBe("pics/Sq one.png");
  });

  test("a name two pictures share, and one core sent no shape for, are left to the links", () => {
    const m = pictureTargets("![[x.png]] ![[gone.png]]", {
      "a/x.png": shape,
      "b/x.png": shape,
    });
    expect(m.has("x.png")).toBe(false);
    expect(m.has("gone.png")).toBe(false);
  });

  test("a name that only ends like a path's last part does not match", () => {
    expect(pictureTargets("![[e.png]]", { "a/Wide.png": shape }).size).toBe(0);
  });
});
