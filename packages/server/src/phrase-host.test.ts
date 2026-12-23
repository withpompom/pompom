// The server's counter of completion's phrases (docs/completion-plan.md, section 3): counted in a
// worker of its own, one note at a time, a newer save of a waiting note replacing the older.
import { SupersededError, yourPhrases } from "@pompom/core";
import { afterEach, describe, expect, it } from "vitest";
import { PhraseCounterHost } from "./phrase-host.ts";

let host: PhraseCounterHost | undefined;
afterEach(async () => {
  await host?.close();
  host = undefined;
});

describe("counting phrases in a worker", () => {
  it("counts as the main thread would", async () => {
    host = new PhraseCounterHost();
    const text = "Dark forest theory. One.\n\nThe dark forest again.\n";
    const got = await host.count("A.md", text);
    expect(got).toEqual(yourPhrases("A.md", text));
  });

  it("a newer save of a note still waiting replaces the older", async () => {
    host = new PhraseCounterHost();
    const first = host.count("A.md", "Long words here. ".repeat(2000));
    const older = host.count("B.md", "Dark forest old.");
    const newer = host.count("B.md", "Dark forest new.");
    await expect(older).rejects.toBeInstanceOf(SupersededError);
    expect((await newer)[0]?.counts.has("forest\u0001new")).toBe(true);
    await first;
  });

  it("warm starts the worker before the first count, and not once closed", async () => {
    host = new PhraseCounterHost();
    expect(host.started).toBe(false);
    host.warm();
    expect(host.started).toBe(true);
    await host.close();
    host.warm();
    expect(host.started).toBe(false);
  });

  it("refuses work once closed", async () => {
    host = new PhraseCounterHost();
    await host.close();
    await expect(host.count("A.md", "Words.")).rejects.toThrow(/stopping/);
  });
});
