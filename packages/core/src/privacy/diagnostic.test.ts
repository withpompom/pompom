import { describe, expect, test } from "vitest";
import { diagnostic } from "./diagnostic.ts";

describe("what a log may say about an error", () => {
  test("its kind and system code, never its message", () => {
    const e = Object.assign(new Error("ENOENT: Private/Secret plan.md: SECRET words"), {
      code: "ENOENT",
    });
    expect(diagnostic(e)).toBe("Error ENOENT");
    expect(diagnostic(new TypeError("SECRET in a type error"))).toBe("TypeError");
    expect(diagnostic("SECRET thrown as a string")).toBe("Unknown error");
    const odd = Object.assign(new Error("x"), { name: "SECRET name!", code: "a code with SECRET" });
    expect(diagnostic(odd)).toBe("Error");
  });

  test("a system call's name, which says which step failed, and never a path", () => {
    const held = Object.assign(new Error("EPERM: operation not permitted, rename 'C:\\Users\\x'"), {
      code: "EPERM",
      syscall: "rename",
      path: "C:\\Users\\x\\Private\\plan.md",
    });
    expect(diagnostic(held)).toBe("Error EPERM in rename");
    const odd = Object.assign(new Error("x"), { code: "EPERM", syscall: "C:\\Users\\SECRET" });
    expect(diagnostic(odd)).toBe("Error EPERM");
  });
});
