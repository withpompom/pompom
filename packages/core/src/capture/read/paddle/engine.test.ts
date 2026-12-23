// The reader's engine (docs/picture-reader-plan.md, step 2): one thing at a time on the models. A
// capture's warm status and its picture arrive together, and a session cannot run twice at once.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { paddleEngine } from "./engine.ts";
import type { Models, readBytes } from "./pipeline.ts";

describe("the engine", () => {
  const pause = () => new Promise((r) => setTimeout(r, 5));
  /** A pipeline that fails if two runs overlap, as a real session does. */
  function oneAtATime() {
    let busy = false;
    const ran: string[] = [];
    const run = (async (bytes: Buffer) => {
      if (busy) throw new Error("run while another is running");
      busy = true;
      await pause();
      busy = false;
      ran.push(bytes.length > 100 ? "warm" : "picture");
      return { ok: false, reason: "not-a-picture" };
    }) as unknown as typeof readBytes;
    return { run, ran };
  }
  const loaded = async () => ({}) as Models;

  it("a warm status and a picture wait for each other, whichever comes first", async () => {
    const { run, ran } = oneAtATime();
    const e = paddleEngine("", { run, loaded });
    await Promise.all([e.warm?.(), e.read(Buffer.from("x"), () => false)]);
    expect(ran).toEqual(["warm", "picture"]);
  });

  it("a failure is the caller's alone: what comes next still runs", async () => {
    const { run, ran } = oneAtATime();
    let first = true;
    const failing = (async (...a: Parameters<typeof run>) => {
      if (first) {
        first = false;
        throw new Error("broken");
      }
      return run(...a);
    }) as typeof readBytes;
    const e = paddleEngine("", { run: failing, loaded });
    await expect(e.read(Buffer.from("x"), () => false)).rejects.toThrow("broken");
    await e.read(Buffer.from("x"), () => false);
    expect(ran).toEqual(["picture"]);
  });

  it("a picture stopped while waiting is not read", async () => {
    const { run, ran } = oneAtATime();
    const e = paddleEngine("", { run, loaded });
    const warm = e.warm?.();
    await expect(e.read(Buffer.from("x"), () => true)).rejects.toThrow();
    await warm;
    expect(ran).toEqual(["warm"]);
  });
});

const dir = process.env.POMPOM_PADDLE_MODELS ?? "";
describe.skipIf(!dir || !existsSync(join(dir, "ppocrv5-mobile-rec.onnx")))(
  "with the real models",
  () => {
    it("reads a picture while the warm status runs", async () => {
      const picture = readFileSync(
        join(import.meta.dirname, "../../../../../../fixtures/reader/private-grey-12px.png"),
      );
      const e = paddleEngine(dir);
      const [, read] = await Promise.all([e.warm?.(), e.read(picture, () => false)]);
      expect(read?.ok).toBe(true);
    }, 60_000);
  },
);
