import { describe, expect, it } from "vitest";
import { coresInCpuinfo, physicalCores, readerThreads } from "./cores.ts";

const cpu = (p: number, c: number) => `processor : 0\nphysical id : ${p}\ncore id : ${c}\n`;

describe("The reader's threads", () => {
  it("counts physical cores, not logical processors", () => {
    expect(coresInCpuinfo([cpu(0, 0), cpu(0, 0), cpu(0, 1), cpu(0, 1)].join("\n"))).toBe(2);
    expect(coresInCpuinfo([cpu(0, 0), cpu(1, 0)].join("\n"))).toBe(2);
  });
  it("says nothing where the file does not (arm64)", () => {
    expect(coresInCpuinfo("processor : 0\nBogoMIPS : 48\n")).toBeNull();
    expect(
      physicalCores(() => {
        throw new Error("no file");
      }),
    ).toBeNull();
  });
  it("uses four on four cores or more, two below, and two when it cannot tell", () => {
    expect(readerThreads(8)).toBe(4);
    expect(readerThreads(4)).toBe(4);
    expect(readerThreads(3)).toBe(2);
    expect(readerThreads(null)).toBe(2);
  });
});
