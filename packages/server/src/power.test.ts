// Whether the Mac is on battery, for the background reading of the vault's pictures (capture step 5,
// merge 2): read from pmset in the background at most once a minute; false where it cannot be told.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  batteryIn,
  onBatteryFrom,
  PowerSource,
  readSupplies,
  type Supply,
  WindowsPower,
} from "./power.ts";

const ON_BATTERY =
  "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t81%; discharging;";
const ON_MAINS = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged;";

describe("The power source", () => {
  test("pmset's line read", () => {
    expect(batteryIn(ON_BATTERY)).toBe(true);
    expect(batteryIn(ON_MAINS)).toBe(false);
    expect(batteryIn("")).toBe(false);
  });

  test("asked at most once a minute, in the background; the answer used once it comes", () => {
    let asked = 0;
    let answer: ((battery: boolean) => void) | undefined;
    const p = new PowerSource((done) => {
      asked++;
      answer = done;
    }, "darwin");
    // Until the first answer, counted as on battery: only private pictures (Codex, merge 2a).
    expect(p.onBattery(0)).toBe(true);
    answer?.(batteryIn(ON_BATTERY));
    expect(p.onBattery(30_000)).toBe(true);
    expect(asked).toBe(1);
    p.onBattery(61_000);
    expect(asked).toBe(2);
    answer?.(batteryIn(ON_MAINS));
    expect(p.onBattery(62_000)).toBe(false);
  });

  test("a start on the mains reads public pictures once pmset has answered", () => {
    let answer: ((battery: boolean) => void) | undefined;
    const p = new PowerSource((done) => {
      answer = done;
    }, "darwin");
    expect(p.onBattery(0)).toBe(true);
    answer?.(batteryIn(ON_MAINS));
    expect(p.onBattery(1_000)).toBe(false);
  });

  test("an answer long past says nothing: a picture added after a day waits for a new one", () => {
    let answer: ((battery: boolean) => void) | undefined;
    const p = new PowerSource((done) => {
      answer = done;
    }, "linux");
    p.onBattery(0);
    answer?.(false);
    expect(p.onBattery(1_000)).toBe(false);
    // A job reading steadily asks each minute, and the answer it holds stays good meanwhile.
    expect(p.onBattery(61_000)).toBe(false);
    answer?.(false);
    // A day later: unplugged perhaps, so as on battery until the new answer.
    expect(p.onBattery(86_400_000)).toBe(true);
    answer?.(false);
    expect(p.onBattery(86_401_000)).toBe(false);
  });

  test("where nothing can be told it is the mains, and nothing is asked", () => {
    const p = new PowerSource(undefined, "freebsd");
    expect(p.onBattery(0)).toBe(false);
  });

  test("Linux and Windows count as on battery until their first answer too", () => {
    for (const system of ["linux", "win32"] as const) {
      let answer: ((battery: boolean) => void) | undefined;
      const p = new PowerSource((done) => {
        answer = done;
      }, system);
      expect(p.onBattery(0)).toBe(true);
      answer?.(false);
      expect(p.onBattery(1_000)).toBe(false);
    }
  });
});

describe("Linux's power supplies", () => {
  const laptop = (online: string, status: string): Supply[] => [
    { type: "Mains", online },
    { type: "Battery", status },
  ];

  test("a laptop off the mains is on battery; on it, is not", () => {
    expect(onBatteryFrom(laptop("0", "Discharging"))).toBe(true);
    expect(onBatteryFrom(laptop("1", "Charging"))).toBe(false);
    expect(onBatteryFrom(laptop("1", "Full"))).toBe(false);
  });

  test("a USB-C charger counts as the mains", () => {
    expect(
      onBatteryFrom([
        { type: "Mains", online: "0" },
        { type: "USB", online: "1" },
        { type: "Battery", status: "Charging" },
      ]),
    ).toBe(false);
  });

  test("a desktop, and a desktop with a wireless mouse's battery, are not on battery", () => {
    expect(onBatteryFrom([])).toBe(false);
    expect(onBatteryFrom([{ type: "Battery", status: "Discharging", scope: "Device" }])).toBe(
      false,
    );
  });

  test("a mouse's supply does not count as the mains", () => {
    expect(
      onBatteryFrom([
        { type: "USB", online: "1", scope: "Device" },
        { type: "Mains", online: "0" },
        { type: "Battery", status: "Discharging" },
      ]),
    ).toBe(true);
  });

  test("with no mains listed, the battery's own status says", () => {
    expect(onBatteryFrom([{ type: "Battery", status: "Discharging" }])).toBe(true);
    expect(onBatteryFrom([{ type: "Battery", status: "Charging" }])).toBe(false);
  });

  test("read from the folder's own files, whatever a file is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "pompom-power-"));
    try {
      mkdirSync(join(root, "AC"));
      writeFileSync(join(root, "AC", "type"), "Mains\n");
      writeFileSync(join(root, "AC", "online"), "0\n");
      mkdirSync(join(root, "BAT0"));
      writeFileSync(join(root, "BAT0", "type"), "Battery\n");
      writeFileSync(join(root, "BAT0", "status"), "Discharging\n");
      expect(onBatteryFrom(await readSupplies(root))).toBe(true);
      expect(await readSupplies(join(root, "none"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Windows' power process", () => {
  /** A stand-in PowerShell: what is written to it is counted, what it says is the test's. */
  function standIn() {
    const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
    const asked: string[] = [];
    const stdout = new PassThrough();
    Object.assign(child, {
      stdin: Object.assign(new PassThrough(), {
        write: (s: string) => {
          asked.push(s);
          return true;
        },
      }),
      stdout,
      stderr: new PassThrough(),
      kill: () => {
        killed++;
        return true;
      },
    });
    let killed = 0;
    return { child, asked, say: (s: string) => stdout.write(s), killed: () => killed };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const answer = (w: WindowsPower) =>
    new Promise<boolean>((res) => {
      w.ask(res);
    });
  const flush = () => new Promise((r) => setImmediate(r));

  test("started when first asked, kept while asked, and each line answers one question", async () => {
    let starts = 0;
    const s = standIn();
    const w = new WindowsPower(() => {
      starts++;
      return s.child;
    });
    expect(w.running).toBe(false);
    const first = answer(w);
    expect(starts).toBe(1);
    s.say("Offline\r\n");
    await flush();
    expect(await first).toBe(true);
    const second = answer(w);
    expect(starts).toBe(1);
    expect(s.asked).toHaveLength(2);
    s.say("Online\r\n");
    await flush();
    expect(await second).toBe(false);
    w.close();
  });

  test("once closed nothing starts, whatever a job's last step asks", async () => {
    let starts = 0;
    const s = standIn();
    const w = new WindowsPower(() => {
      starts++;
      return s.child;
    });
    w.close();
    expect(await answer(w)).toBe(false);
    expect(starts).toBe(0);
  });

  test("ended by its linger, it starts again for the next question", async () => {
    let starts = 0;
    const s = standIn();
    const w = new WindowsPower(() => {
      starts++;
      return s.child;
    });
    const first = answer(w);
    s.say("Online\r\n");
    await flush();
    await first;
    vi.advanceTimersByTime(3 * 60_000 + 1);
    expect(w.running).toBe(false);
    void answer(w);
    expect(starts).toBe(2);
    w.close();
  });

  test("Unknown is not the battery", async () => {
    const s = standIn();
    const w = new WindowsPower(() => s.child);
    const a = answer(w);
    s.say("Unknown\r\n");
    await flush();
    expect(await a).toBe(false);
    w.close();
  });

  test("ended a few minutes after the last question, so it is gone once nothing waits", async () => {
    const s = standIn();
    const w = new WindowsPower(() => s.child);
    const a = answer(w);
    s.say("Online\r\n");
    await flush();
    await a;
    vi.advanceTimersByTime(2 * 60_000);
    expect(w.running).toBe(true);
    vi.advanceTimersByTime(60_000 + 1);
    expect(w.running).toBe(false);
    expect(s.killed()).toBe(1);
  });

  test("a question it never answers is answered as the mains, and the process is ended", async () => {
    const s = standIn();
    const w = new WindowsPower(() => s.child);
    const a = answer(w);
    vi.advanceTimersByTime(60_000 + 1);
    expect(await a).toBe(false);
    expect(w.running).toBe(false);
    w.close();
  });

  test("a process that cannot start answers as the mains, and the next question tries again", async () => {
    let starts = 0;
    const s = standIn();
    const w = new WindowsPower(() => {
      starts++;
      if (starts === 1) throw new Error("no PowerShell");
      return s.child;
    });
    expect(await answer(w)).toBe(false);
    const second = answer(w);
    s.say("Offline\r\n");
    await flush();
    expect(await second).toBe(true);
    w.close();
  });

  test("a process that ends answers as the mains", async () => {
    const s = standIn();
    const w = new WindowsPower(() => s.child);
    const a = answer(w);
    (s.child as unknown as EventEmitter).emit("exit", 1);
    expect(await a).toBe(false);
    expect(w.running).toBe(false);
    w.close();
  });
});
