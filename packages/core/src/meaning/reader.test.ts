// The reader for search by meaning (docs/search-by-meaning-plan.md, section 8): daily notes read,
// but only at rest; hidden folders and the Trash out; one piece at a time; a true pause while the user
// writes and on battery; an edit reads only the pieces it touched, a rename none.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dayPassagesForMeaning, meaningEligible } from "../filing/meaning.ts";
import { textHash } from "../related/read.ts";
import { fakeModel } from "../related/testing.ts";
import { Vault } from "../vault/vault.ts";
import { MeaningReader, readableForMeaning } from "./reader.ts";
import { MeaningStore } from "./store.ts";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-meaning-${name}-`));
  temps.push(d);
  return d;
};

function setUp() {
  const root = tmp("vault");
  const put = (p: string, text: string) => {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  put(
    "Topics/Gripper.md",
    "# Gripper\n\nThe fingers slip on glass. More torque helps.\n\n## Tests\n\nHeld a cup.\n",
  );
  put("Topics/夹爪.md", "# 夹爪\n\n夹爪的力矩不够时会打滑。\n");
  put("Daily/2026-11-10.md", "A day's words about the gripper.\n");
  put(".pompom-trash/Old.md", "Gone words.\n");
  put("Pictures/cat.png", "not text");
  const store = new MeaningStore(tmp("cache"));
  return { root, put, store, vault: new Vault(root) };
}

describe("the reader for search by meaning", () => {
  it("reads Markdown notes, daily notes too, never hidden folders", () => {
    expect(readableForMeaning("Topics/A.md")).toBe(true);
    expect(readableForMeaning("Daily/2026-10-26.md")).toBe(true);
    expect(readableForMeaning(".pompom-trash/A.md")).toBe(false);
    expect(readableForMeaning("Pictures/cat.png")).toBe(false);
  });

  it("reads the vault one piece at a time, then only the pieces an edit touched, and none on a rename", async () => {
    const { root, put, store, vault } = setUp();
    const model = fakeModel();
    const sizes: number[] = [];
    const embed = model.embed.bind(model);
    model.embed = (texts) => {
      sizes.push(texts.length);
      return embed(texts);
    };
    const r = new MeaningReader({ vault, store, embedder: model });
    await r.queueAll();
    expect(store.paths(r.gen)).toEqual([
      "Daily/2026-11-10.md",
      "Topics/Gripper.md",
      "Topics/夹爪.md",
    ]);
    expect(store.isComplete(r.gen)).toBe(true);
    expect(sizes.every((n) => n === 1)).toBe(true);
    const first = sizes.length;
    expect(first).toBe([...store.readPieces(r.gen)].length);
    // An edit to one section reads only its piece.
    put(
      "Topics/Gripper.md",
      "# Gripper\n\nThe fingers slip on glass. More torque helps.\n\n## Tests\n\nHeld a mug.\n",
    );
    await r.queue(["Topics/Gripper.md"]);
    expect(sizes.length).toBe(first + 1);
    // A rename reads nothing.
    renameSync(join(root, "Topics/夹爪.md"), join(root, "Topics/Gripper zh.md"));
    await r.queue(["Topics/夹爪.md", "Topics/Gripper zh.md"]);
    expect(sizes.length).toBe(first + 1);
    expect(store.paths(r.gen)).toContain("Topics/Gripper zh.md");
    unlinkSync(join(root, "Topics/Gripper zh.md"));
    await r.queue(["Topics/Gripper zh.md"]);
    expect(store.paths(r.gen)).not.toContain("Topics/Gripper zh.md");
  });

  it("runs no model while the user writes or on battery, and a daily note waits for rest", async () => {
    const { put, store, vault } = setUp();
    const model = fakeModel();
    let writing = true;
    let battery = false;
    const r = new MeaningReader({
      vault,
      store,
      embedder: model,
      writing: () => writing,
      onBattery: () => battery,
    });
    const done = r.queueAll();
    await new Promise((res) => setTimeout(res, 700));
    expect(model.calls).toBe(0);
    writing = false;
    battery = true;
    await new Promise((res) => setTimeout(res, 700));
    expect(model.calls).toBe(0);
    battery = false;
    await done;
    expect(model.calls).toBeGreaterThan(0);
    // A daily note changed while writing is held, not read, until writing stops.
    writing = true;
    const before = model.calls;
    put("Daily/2026-11-10.md", "New words today.\n");
    const later = r.queue(["Daily/2026-11-10.md"]);
    await new Promise((res) => setTimeout(res, 700));
    expect(model.calls).toBe(before);
    writing = false;
    await later;
    expect(model.calls).toBe(before + 1);
  });

  it("puts a waiting search first, before each piece", async () => {
    const { store, vault } = setUp();
    const model = fakeModel();
    const order: string[] = [];
    const embed = model.embed.bind(model);
    model.embed = (texts) => {
      order.push("piece");
      return embed(texts);
    };
    const r = new MeaningReader({
      vault,
      store,
      embedder: model,
      between: async () => {
        order.push("search");
      },
    });
    await r.queueAll();
    expect(order.length).toBeGreaterThan(2);
    for (let i = 0; i < order.length; i += 2)
      expect(order.slice(i, i + 2)).toEqual(["search", "piece"]);
  });
});

describe("a generation completes only when it covered everything (Codex review)", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a note there but unreadable is not taken for gone: what was read of it stays, and it counts as failed",
    async () => {
      const { root, store, vault } = setUp();
      const reader = new MeaningReader({ vault, store, embedder: fakeModel() });
      await reader.queueAll();
      const had = [...store.readPieces(reader.gen, "Topics/Gripper.md")].length;
      expect(had).toBeGreaterThan(0);
      chmodSync(join(root, "Topics/Gripper.md"), 0o000);
      try {
        await reader.queue(["Topics/Gripper.md"]);
        // Not taken for gone: its pieces stay, and the failure is counted.
        expect(reader.failed).toBe(1);
        expect(store.paths(reader.gen)).toContain("Topics/Gripper.md");
        expect([...store.readPieces(reader.gen, "Topics/Gripper.md")].length).toBe(had);
      } finally {
        chmodSync(join(root, "Topics/Gripper.md"), 0o644);
      }
    },
  );

  it("a note the model fails on keeps the generation from completing", async () => {
    const { store, vault } = setUp();
    const model = fakeModel();
    const events: string[] = [];
    const reader = new MeaningReader({
      vault,
      store,
      embedder: {
        ...model,
        embed: async (texts: string[]) => {
          if (texts.some((t) => t.includes("夹爪"))) throw new Error("the model failed");
          return model.embed(texts);
        },
      },
      post: (e) => events.push(e.type),
    });
    await reader.queueAll();
    expect(reader.failed).toBe(1);
    expect(events).not.toContain("complete");
    expect(store.isComplete(reader.gen)).toBe(false);
    store.close();
  });
});

describe("filing by meaning's passages, read by the same reader (docs/filing-meaning-plan.md, 2.2)", () => {
  const LONG =
    "Spent the whole afternoon trying to work out why the left finger keeps sliding off the glass jar even with more pressure, and I think the surface is just too smooth for the silicone we used.";
  const DAY = `# 14 November\n\n${LONG}\n\nShort line.\n`;

  it("embeds a day's long passages at rest, each on its own, and lets go of edited ones", async () => {
    const { put, store, vault } = setUp();
    put("Daily/2026-11-14.md", DAY);
    const model = fakeModel();
    const texts: string[] = [];
    const embed = model.embed.bind(model);
    model.embed = (xs) => {
      texts.push(...xs);
      return embed(xs);
    };
    const r = new MeaningReader({
      vault,
      store,
      embedder: model,
      dayPassages: dayPassagesForMeaning,
    });
    await r.queueAll();
    const [hash] = dayPassagesForMeaning("Daily/2026-11-14.md", DAY).map((t) => textHash(t));
    expect(hash).toBeDefined();
    expect(store.passageVecs(r.model, hash as string)?.length).toBe(1);
    // Embedded on its own: no heading of the day in what the model read for it.
    expect(texts).toContain(LONG);
    // Edited: the old passage's vectors go at the next whole look.
    put("Daily/2026-11-14.md", DAY.replace("glass jar", "glass bottle"));
    await r.queueAll();
    expect(store.passageVecs(r.model, hash as string)).toBeUndefined();
    expect(
      store.unreadPassages(r.model, [textHash(LONG.replace("glass jar", "glass bottle"))]),
    ).toEqual([]);
  });

  it("marks a passage the model failed on, by its hash, until it is read or let go", async () => {
    const { put, store, vault } = setUp();
    put("Daily/2026-11-14.md", DAY);
    const model = fakeModel();
    const embed = model.embed.bind(model);
    let fail = true;
    model.embed = (xs) => {
      if (fail && xs.includes(LONG)) return Promise.reject(new Error("The model failed."));
      return embed(xs);
    };
    const r = new MeaningReader({
      vault,
      store,
      embedder: model,
      dayPassages: dayPassagesForMeaning,
    });
    await r.queueAll();
    const hash = textHash(LONG);
    expect(store.passageVecs(r.model, hash)).toBeUndefined();
    expect(store.failedPassages(r.model, [hash])).toEqual([hash]);
    // Tried again at the next pass: read, and the mark goes.
    fail = false;
    await r.queueAll();
    expect(store.passageVecs(r.model, hash)?.length).toBe(1);
    expect(store.failedPassages(r.model, [hash])).toEqual([]);
    // Failed again after an edit, then the day edited once more: the old mark is let go.
    fail = true;
    const edited = DAY.replace("glass jar", "glass bottle");
    const LONG2 = LONG.replace("glass jar", "glass bottle");
    model.embed = (xs) => {
      if (fail && xs.includes(LONG2)) return Promise.reject(new Error("The model failed."));
      return embed(xs);
    };
    put("Daily/2026-11-14.md", edited);
    await r.queueAll();
    expect(store.failedPassages(r.model, [textHash(LONG2)])).toEqual([textHash(LONG2)]);
    put("Daily/2026-11-14.md", DAY);
    await r.queueAll();
    expect(store.failedPassages(r.model, [textHash(LONG2)])).toEqual([]);
  });

  it("waits while the user writes, and reads a day read before the feature was on", async () => {
    const { put, store, vault } = setUp();
    put("Daily/2026-11-14.md", DAY);
    const model = fakeModel();
    // Read once without the feature: the day's pieces are in, no passage.
    await new MeaningReader({ vault, store, embedder: model }).queueAll();
    const [hash] = dayPassagesForMeaning("Daily/2026-11-14.md", DAY).map((t) => textHash(t));
    expect(store.passageVecs(model.reader, hash as string)).toBeUndefined();
    let writing = true;
    const r = new MeaningReader({
      vault,
      store,
      embedder: model,
      writing: () => writing,
      dayPassages: dayPassagesForMeaning,
    });
    r.queue(["Daily/2026-11-14.md"]);
    await new Promise((go) => setTimeout(go, 50));
    expect(store.passageVecs(r.model, hash as string)).toBeUndefined();
    writing = false;
    await r.idle();
    expect(store.passageVecs(r.model, hash as string)?.length).toBe(1);
  });

  it("only passages of 20 words or 40 Chinese characters", () => {
    expect(meaningEligible("one two three four five six seven eight nine ten")).toBe(false);
    expect(meaningEligible(LONG)).toBe(true);
    expect(meaningEligible("今天".repeat(19))).toBe(false);
    expect(meaningEligible("今天".repeat(20))).toBe(true);
  });
});
