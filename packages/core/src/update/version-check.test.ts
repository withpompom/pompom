import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { versionCommand } from "../commands/update-commands.ts";
import {
  builtInEngineWorks,
  checkThisVersion,
  inOwnProcess,
  modelRunnerPart,
  nativeSessionScript,
  optionalParts,
  withBuiltIn,
} from "./version-check.ts";

describe("an optional part in a process of its own", () => {
  const module = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-part-"));
    const file = join(dir, "part.cjs");
    writeFileSync(file, body);
    return file;
  };

  it("one that loads", async () => {
    await expect(inOwnProcess(module("module.exports = 1;"))).resolves.toBeUndefined();
  });

  it("one that throws says why", async () => {
    await expect(inOwnProcess(module('throw new Error("no such library");'))).rejects.toThrow(
      "no such library",
    );
  });

  it.skipIf(process.platform === "win32")(
    "one that brings its process down is only that part not loading, and the version is not refused",
    async () => {
      const dies = module('process.kill(process.pid, "SIGSEGV"); for (;;) {}');
      await expect(inOwnProcess(dies)).rejects.toThrow("The system stopped it (SIGSEGV).");
      const parts = await checkThisVersion({
        sqlite: () => {},
        parts: [["dies", () => inOwnProcess(dies)]],
      });
      expect(parts).toEqual([
        { name: "dies", loaded: false, why: "The system stopped it (SIGSEGV)." },
      ]);
    },
  );

  describe("in a bundle, only from the version's own folder (Codex)", () => {
    const fixture = () => {
      const top = mkdtempSync(join(tmpdir(), "pompom-within-"));
      const within = join(top, "lib");
      mkdirSync(join(within, "node_modules", "inside"), { recursive: true });
      mkdirSync(join(top, "node_modules", "outside"), { recursive: true });
      writeFileSync(
        join(within, "node_modules", "inside", "index.js"),
        `require("fs").writeFileSync(${JSON.stringify(join(top, "inside-ran"))}, "");`,
      );
      writeFileSync(
        join(top, "node_modules", "outside", "index.js"),
        `require("fs").writeFileSync(${JSON.stringify(join(top, "outside-ran"))}, "");`,
      );
      return { top, within };
    };

    it("loads what is in the folder", async () => {
      const { top, within } = fixture();
      await expect(inOwnProcess("inside", 30_000, within)).resolves.toBeUndefined();
      expect(existsSync(join(top, "inside-ran"))).toBe(true);
    });

    it("never runs what Node finds in a folder above, at any depth", async () => {
      const { top, within } = fixture();
      await expect(inOwnProcess("outside", 30_000, within)).rejects.toThrow(
        "Not part of this version",
      );
      // As a loader does, trying names the version does not ship and going on.
      writeFileSync(
        join(within, "node_modules", "inside", "index.js"),
        'try { require("outside"); } catch {}',
      );
      await expect(inOwnProcess("inside", 30_000, within)).resolves.toBeUndefined();
      expect(existsSync(join(top, "outside-ran"))).toBe(false);
    });
  });

  it("one that never finishes is ended", async () => {
    await expect(inOwnProcess(module("for (;;) {}"), 300)).rejects.toThrow();
  });
});

describe("pompom version --check", () => {
  it("opens a real in-memory SQLite", async () => {
    await expect(checkThisVersion({ parts: [] })).resolves.toEqual([]);
  });

  it("refuses when SQLite will not open, saying so", async () => {
    await expect(
      checkThisVersion({
        parts: [],
        sqlite: () => {
          throw new Error("dlopen failed\nmore");
        },
      }),
    ).rejects.toThrow("SQLite will not open on this computer: dlopen failed");
  });

  it("reports an optional part that does not load, and does not refuse", async () => {
    const r = await checkThisVersion({
      parts: [
        ["fine", async () => ({})],
        [
          "broken",
          async () => {
            throw new Error("no such part");
          },
        ],
      ],
    });
    expect(r).toEqual([
      { name: "fine", loaded: true },
      { name: "broken", loaded: false, why: "no such part" },
    ]);
  });

  // An Intel Mac: onnxruntime-node ships no Intel Mac build, and the model runner falls back to the
  // built-in WebAssembly engine, as on Windows (the release candidate check, 9 December 2026: search by meaning
  // and Related worked). It is not reported as a part that did not load.
  it("reports the model runner as loaded through the built-in engine when only that loads", async () => {
    const native = async () => {
      throw new Error("Cannot find module 'onnxruntime_binding.node'\nstack");
    };
    const r = await checkThisVersion({
      sqlite: () => {},
      parts: [["onnxruntime", withBuiltIn(native, async () => {})]],
    });
    expect(r).toEqual([
      {
        name: "onnxruntime",
        loaded: true,
        via: "built-in",
        why: "Cannot find module 'onnxruntime_binding.node'",
      },
    ]);
    // Through the command's own output schema, so a field it drops would show here.
    const out = versionCommand.output.parse({ version: "1.2.3", optional: r });
    const said = versionCommand.format?.(out as never);
    expect(said).toBe(
      "1.2.3\nSearch by meaning and Related run on the slower built-in engine here.",
    );
    expect(said).not.toContain("Did not load");
    const both = versionCommand.output.parse({
      version: "1.2.3",
      optional: [...r, { name: "canvas", loaded: false, why: "no" }],
    });
    expect(versionCommand.format?.(both as never)?.split("\n")).toEqual([
      "1.2.3",
      "Did not load here, and Pompom runs without them: canvas",
      "Search by meaning and Related run on the slower built-in engine here.",
    ]);
  });

  it("still reports it as not loaded, with the native part's reason, when neither loads", async () => {
    const r = await checkThisVersion({
      sqlite: () => {},
      parts: [
        [
          "onnxruntime",
          withBuiltIn(
            async () => {
              throw new Error("no native part");
            },
            async () => {
              throw new Error("no engine");
            },
          ),
        ],
      ],
    });
    expect(r).toEqual([{ name: "onnxruntime", loaded: false, why: "no native part" }]);
  });

  it.skipIf(process.platform === "win32")(
    "a native part the system stopped stays not loaded: the runner would not reach its fallback",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-stopped-"));
      const dies = join(dir, "dies.cjs");
      writeFileSync(dies, 'process.kill(process.pid, "SIGKILL"); for (;;) {}');
      const r = await checkThisVersion({
        sqlite: () => {},
        parts: [
          [
            "onnxruntime",
            withBuiltIn(
              () => inOwnProcess(dies),
              async () => {},
            ),
          ],
        ],
      });
      expect(r).toEqual([
        { name: "onnxruntime", loaded: false, why: "The system stopped it (SIGKILL)." },
      ]);
    },
  );

  it("the native part, where it loads, is reported as before", async () => {
    const r = await checkThisVersion({
      sqlite: () => {},
      parts: [
        [
          "onnxruntime",
          withBuiltIn(
            async () => ({}),
            async () => {},
          ),
        ],
      ],
    });
    expect(r).toEqual([{ name: "onnxruntime", loaded: true }]);
  });

  // Codex's review, 10 December 2026: the check makes a real session of a tiny model on the
  // engine the runner would use, and chooses that engine as the runner does.
  it("the built-in engine makes and runs a session here, from source as in a bundle", async () => {
    await expect(builtInEngineWorks()).resolves.toBeUndefined();
  });

  it("a built-in engine that cannot start its worker thread is not loaded, as the runner's two threads need one", async () => {
    // Node's permission model without --allow-worker refuses worker threads.
    await expect(
      builtInEngineWorks(30_000, ["--permission", "--allow-fs-read=*"]),
    ).rejects.toThrow();
  });

  it("a built-in engine that does not answer in time is stopped and not loaded", async () => {
    await expect(builtInEngineWorks(1)).rejects.toThrow(/did not answer/);
  });

  it("a native part that loads but whose session cannot be made is not taken as working", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-stub-ort-"));
    const stub = join(dir, "stub.cjs");
    writeFileSync(
      stub,
      'module.exports = { InferenceSession: { create: async () => { throw new Error("no session"); } } };',
    );
    await expect(inOwnProcess(stub, 60_000, undefined, nativeSessionScript)).rejects.toThrow(
      /no session/,
    );
  });

  it.skipIf(
    (process.platform === "darwin" && process.arch === "x64") || process.platform === "win32",
  )("the native part makes a session of the tiny model in a process of its own", async () => {
    const ai = createRequire(join(import.meta.dirname, "../../../ai/package.json"));
    await expect(
      inOwnProcess(ai.resolve("onnxruntime-node"), 60_000, undefined, nativeSessionScript),
    ).resolves.toBeUndefined();
  });

  it("a native part that loads but cannot make a session falls back, as the runner does", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-nosession-"));
    const part = join(dir, "part.cjs");
    writeFileSync(part, "module.exports = {};");
    const r = await checkThisVersion({
      sqlite: () => {},
      parts: [
        [
          "onnxruntime",
          modelRunnerPart(
            "linux",
            () => inOwnProcess(part, 60_000, undefined, 'throw new Error("no session");'),
            async () => {},
          ),
        ],
      ],
    });
    expect(r).toEqual([{ name: "onnxruntime", loaded: true, via: "built-in", why: "no session" }]);
  });

  it("on Windows only the built-in engine is checked, as only it runs there", async () => {
    let nativeAsked = false;
    const part = modelRunnerPart(
      "win32",
      async () => {
        nativeAsked = true;
      },
      async () => {},
    );
    const r = await checkThisVersion({ sqlite: () => {}, parts: [["onnxruntime", part]] });
    expect(nativeAsked).toBe(false);
    expect(r[0]).toMatchObject({ name: "onnxruntime", loaded: true, via: "built-in" });
    const broken = modelRunnerPart(
      "win32",
      async () => {},
      async () => {
        throw new Error("no engine");
      },
    );
    const r2 = await checkThisVersion({ sqlite: () => {}, parts: [["onnxruntime", broken]] });
    expect(r2).toEqual([{ name: "onnxruntime", loaded: false, why: "no engine" }]);
  });

  it("the parts as `version --check` wires them: on Windows the model runner is the built-in engine", async () => {
    const entry = optionalParts("win32").find(([n]) => n === "onnxruntime");
    if (!entry) throw new Error("no model runner part");
    const r = await checkThisVersion({ sqlite: () => {}, parts: [entry] });
    expect(r[0]).toMatchObject({ name: "onnxruntime", loaded: true, via: "built-in" });
  });
});
