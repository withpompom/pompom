// Whether `pompom update` at the terminal moves to what it staged: only when no server of this
// install runs (docs/update-resilience-plan.md, 1.7). Windows has no `ps`, and that once read as
// "a server is running", so the move never happened.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateCommand } from "../commands/update-commands.ts";
import { activateStaged } from "./updater.ts";

// Before the imports below: on Windows test/setup.ts has already loaded these modules, with the real
// network, and a module already loaded does not see vi.mock (the Windows 11 test machine, 9 November 2026).
vi.hoisted(() => vi.resetModules());

const fake = vi.hoisted(() => ({
  asked: [] as string[],
  list: null as string | null,
  data: "",
}));

vi.mock("node:child_process", async (actual) => {
  const real = await actual<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const execFile = () => {
    throw new Error("Only through promisify.");
  };
  Object.defineProperty(execFile, promisify.custom, {
    value: async (file: string) => {
      fake.asked.push(file);
      const windows = process.platform === "win32";
      if (windows && file === "ps") throw new Error("spawn ps ENOENT");
      if (fake.list === null) throw new Error("It could not be listed.");
      return { stdout: fake.list, stderr: "" };
    },
  });
  return { ...real, execFile };
});
vi.mock("../platform/shipped.ts", async (actual) => ({
  ...(await actual<typeof import("../platform/shipped.ts")>()),
  isBundle: true,
}));
vi.mock("./stage.ts", async (actual) => ({
  ...(await actual<typeof import("./stage.ts")>()),
  ownInstall: () => ({ data: fake.data, running: `${fake.data}/versions/1.1.0` }),
}));
vi.mock("./updater.ts", async (actual) => ({
  ...(await actual<typeof import("./updater.ts")>()),
  checkForUpdate: async () => ({ state: "staged", said: "Ready.", version: "1.2.0" }),
  activateStaged: vi.fn(async () => ({ state: "moved", said: "Moved.", version: "1.2.0" })),
}));

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
const pretendToBe = (system: string) =>
  Object.defineProperty(process, "platform", { value: system });
const update = () => updateCommand.run({} as never, { check: false, back: false });
const base64Lines = (entries: string[]) =>
  entries.map((e) => Buffer.from(e, "utf8").toString("base64")).join("\r\n");

beforeEach(() => {
  fake.asked = [];
  vi.mocked(activateStaged).mockClear();
});
afterEach(() => {
  Object.defineProperty(process, "platform", realPlatform);
});

describe("pompom update on Windows", () => {
  const data = "C:\\Users\\Zoë 王\\AppData\\Local\\Programs\\Pompom";
  const node = `${data}\\versions\\1.1.0\\libexec\\node.exe`;
  const main = `${data}\\versions\\1.1.0\\lib\\main.js`;
  beforeEach(() => {
    pretendToBe("win32");
    fake.data = data;
  });

  it("moves when no server runs, asking the system's own list and never ps", async () => {
    fake.list = base64Lines([
      node,
      `"${node}" "${main}" update`,
      `D:\\Other\\versions\\1.0.0\\libexec\\node.exe D:\\Other\\versions\\1.0.0\\lib\\main.js serve`,
    ]);
    const r = await update();
    expect(activateStaged).toHaveBeenCalledOnce();
    expect(r.state).toBe("moved");
    expect(fake.asked).toHaveLength(1);
    expect(fake.asked[0]).toMatch(/powershell\.exe$/);
  });

  it("stays put while a server of this install runs, whatever the path's case", async () => {
    fake.list = base64Lines([
      node,
      `"${node.toUpperCase()}" "${main.toUpperCase()}" serve --port 4747`,
    ]);
    const r = await update();
    expect(activateStaged).not.toHaveBeenCalled();
    expect(r.said).toContain("is installed and ready");
  });

  it("stays put when the processes cannot be listed", async () => {
    fake.list = null;
    await update();
    expect(activateStaged).not.toHaveBeenCalled();
  });
});

describe("pompom update on a Mac", () => {
  const data = "/Users/zoe/.local/share/pompom";
  beforeEach(() => {
    pretendToBe("darwin");
    fake.data = data;
  });

  it("moves when no server runs", async () => {
    fake.list = `${data}/versions/1.1.0/libexec/node ${data}/versions/1.1.0/lib/main.js update\n`;
    await update();
    expect(activateStaged).toHaveBeenCalledOnce();
    expect(fake.asked).toEqual(["ps"]);
  });

  it("stays put while a server of this install runs", async () => {
    fake.list = `${data}/versions/1.1.0/libexec/node ${data}/versions/1.1.0/lib/main.js serve\n`;
    await update();
    expect(activateStaged).not.toHaveBeenCalled();
  });
});
