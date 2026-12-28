import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { workerChild } from "../../../test/fixtures/worker-load-end/run.ts";
import { RelatedHost } from "./related-host.ts";

// The next finder a test gives, in place of the worker the host would start; every other worker is real.
const given = vi.hoisted(() => ({ finder: undefined as unknown }));
vi.mock("node:worker_threads", async (real) => {
  const threads = await real<typeof import("node:worker_threads")>();
  const Worker = new Proxy(threads.Worker, {
    construct(target, args) {
      const finder = given.finder;
      if (!finder || !String(args[0]).includes("/related-finder."))
        return new target(args[0], args[1]);
      given.finder = undefined;
      return finder as object;
    },
  });
  return { ...threads, Worker, default: { ...threads, Worker } };
});

const temps: string[] = [];
const hosts: RelatedHost[] = [];
afterAll(async () => {
  for (const h of hosts) await h.close();
  // Windows holds a folder a while after its worker has gone (a whole run, 19 December 2026).
  for (const t of temps)
    rmSync(t, { recursive: true, force: true, maxRetries: 100, retryDelay: 200 });
}, 120_000);
const tmp = (n: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-related-host-${n}-`));
  temps.push(d);
  return d;
};
const TOPICS: Record<string, string[]> = {
  gripper: ["gripper", "fingers", "torque", "servo", "grip", "slip", "pads", "load"],
  bread: ["sourdough", "flour", "starter", "proof", "oven", "crust", "dough", "bake"],
  tea: ["tea", "oolong", "brew", "leaves", "teapot", "steep", "gongfu", "cup"],
  garden: ["garden", "tomatoes", "soil", "compost", "seedlings", "water", "beds", "weeds"],
};
const until = async (ok: () => boolean | Promise<boolean>, ms = 15_000) => {
  const t = Date.now();
  while (!(await ok())) {
    if (Date.now() - t > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("related notes in the server (docs/related-notes-plan.md, section 5)", () => {
  it("reads the vault in its own worker and answers from the finder's", async () => {
    const vault = tmp("vault");
    for (const [topic, w] of Object.entries(TOPICS))
      for (let i = 0; i < 9; i++) {
        mkdirSync(join(vault, topic), { recursive: true });
        const pick = (k: number) => w[(i * 3 + k) % w.length];
        writeFileSync(
          join(vault, topic, `${i}.md`),
          `# ${topic} ${i}\n\nThe ${pick(0)} and the ${pick(1)} with ${pick(2)}.\n\nThe ${pick(3)} ${pick(4)} after ${pick(5)}.\n`,
        );
      }
    const errors: string[] = [];
    const host = new RelatedHost({
      vaultRoot: vault,
      cacheDir: tmp("cache"),
      modelDir: tmp("model"),
      writing: () => false,
      testModel: true,
      log: (line) => errors.push(line),
    });
    hosts.push(host);
    expect(host.status().model).toBe("here");
    host.changed("all");
    // Only the finder reports this count. Let it start and receive the fixture before giving
    // a request its ten-second answer budget; report worker startup errors as soon as they arrive.
    await until(() => {
      if (errors.length) throw new Error(errors.join("\n"));
      return host.status().notes === 36;
    }, 20_000);
    await until(async () => (await host.find("gripper/0.md", [])).state === "ready", 30_000);
    await until(() => !host.status().reading || host.status().read === 36, 30_000);
    const { related } = await host.find("gripper/0.md", []);
    for (const r of related) expect(r.path).toMatch(/^gripper\//);
    // Left out before the best are taken: what the note links to, and so on.
    const skipped = await host.find("gripper/0.md", ["gripper/1.md", "gripper/2.md"]);
    for (const r of skipped.related) expect(["gripper/1.md", "gripper/2.md"]).not.toContain(r.path);
    // A note not read yet answers as such, never as an error.
    expect((await host.find("nowhere.md", [])).state).toBe("unread");
  }, 90_000);

  // On a busy PC the finder's worker took longer to load than a request is given, and a note opened
  // meanwhile got an error in place of its list (props.test.ts on Windows, 12 to 15 December 2026).
  describe("a note asked about while the finder still starts", () => {
    /** A finder that answers as it starts, when told to, and nothing before. */
    class SlowFinder extends EventEmitter {
      asked: { type: string; id: number }[] = [];
      postMessage(m: { type: string; id: number }) {
        this.asked.push(m);
      }
      start() {
        this.emit("message", { type: "ready", notes: 0, stats: false, reader: "" });
        for (const { type, id } of this.asked)
          if (type === "find")
            this.emit("message", { type: "found", id, related: [], state: "unread" });
      }
      ref() {}
      unref() {}
      async terminate() {
        this.emit("exit", 0);
        return 0;
      }
    }
    const slow = () => {
      const finder = new SlowFinder();
      given.finder = finder;
      const host = new RelatedHost({
        vaultRoot: tmp("vault"),
        cacheDir: tmp("cache"),
        modelDir: tmp("model"),
        writing: () => false,
        answerMs: 50,
      });
      hosts.push(host);
      return { finder, host };
    };

    it("is answered once it has, however much longer than an answer's time that took", async () => {
      const { finder, host } = slow();
      const found = host.find("nowhere.md", []);
      setTimeout(() => finder.start(), 200);
      expect((await found).state).toBe("unread");
    });

    it("is told at once when the finder stops, and so is the next one", async () => {
      const { finder, host } = slow();
      const found = host.find("nowhere.md", []);
      finder.emit("error", new Error("out of memory"));
      await expect(found).rejects.toThrow("finder stopped");
      await expect(host.find("nowhere.md", [])).rejects.toThrow("not running");
    });

    it("is told at once when Pompom closes", async () => {
      const { finder, host } = slow();
      const found = expect(host.find("nowhere.md", [])).rejects.toThrow("closing");
      finder.emit("message", { type: "notes", notes: 0 });
      await host.close();
      await found;
    });
  });

  it("without the model's files, reads nothing and says so", () => {
    const host = new RelatedHost({
      vaultRoot: tmp("vault2"),
      cacheDir: tmp("cache2"),
      modelDir: tmp("model2"),
      writing: () => false,
    });
    hosts.push(host);
    expect(host.status().model).toBe("missing");
    host.changed("all");
    expect(host.status().reading).toBe(false);
  });
});

describe("Related while search by meaning reads (a friend's report, 13 November 2026)", () => {
  it("never says e5-small is missing, so never offers it, while search by meaning's model is here or coming", () => {
    let coming = true;
    const host = new RelatedHost({
      vaultRoot: tmp("vault3"),
      cacheDir: tmp("cache3"),
      modelDir: tmp("model3"),
      writing: () => false,
      // bge-m3 here but its pieces not yet complete: Related does not read by them yet.
      meaningOn: () => coming,
      meaningComing: () => coming,
    });
    hosts.push(host);
    const s = host.status();
    expect(s.model).toBe("here");
    expect(s.waitsForMeaning).toBe(true);
    expect(s.size).toBe(0);
    // Nothing to read with meanwhile: no reader starts.
    host.changed("all");
    expect(host.status().reading).toBe(false);
    // Search by meaning's file removed and not asked for: e5-small is offered again.
    coming = false;
    expect(host.status().model).toBe("missing");
    expect(host.status().waitsForMeaning).toBeUndefined();
  });

  it("still shows e5-small's own download under way", () => {
    const modelDir = tmp("model4");
    writeFileSync(join(modelDir, "download.json"), JSON.stringify({ got: 5, pid: process.pid }));
    const host = new RelatedHost({
      vaultRoot: tmp("vault4"),
      cacheDir: tmp("cache4"),
      modelDir,
      writing: () => false,
      meaningComing: () => true,
    });
    hosts.push(host);
    expect(host.status().model).toBe("getting");
    expect(host.status().waitsForMeaning).toBeUndefined();
  });
});

it("close settles during loading, keeps the child alive, then exits after release", async () => {
  const result = await workerChild("host");
  expect(result, JSON.stringify(result)).toMatchObject({
    code: 0,
    signal: null,
    ready: true,
    settled: true,
    released: true,
  });
}, 70_000);
