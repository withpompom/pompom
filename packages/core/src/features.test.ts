// The switch for the preview's optional pieces (docs/preview-additions-plan.md, "The switch" and
// appendix B): which setting wins, the command that sets it, and an off piece's commands in no shell.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COMMANDS, onlyOn } from "./commands/all.ts";
import { machineDir, readMachineConfig } from "./commands/config.ts";
import { Context } from "./commands/context.ts";
import { featuresList, featuresOff, featuresOn } from "./commands/features-commands.ts";
import { type Command, CommandError } from "./commands/registry.ts";
import { BUILD, PIECES, type PieceInfo, pieceState, readFeatures } from "./features.ts";

const ctx = () => new Context({});
const run = async (c: Command, input: Record<string, unknown> = {}) =>
  (await c.run(ctx(), c.input.parse(input))) as Record<string, any>;
const config = () => join(machineDir(), "config.json");

afterEach(() => {
  // Back to no choices at all, as a fresh install.
  rmSync(config(), { force: true });
});

describe("which setting wins", () => {
  const build = {
    ...BUILD,
    clipper: { label: "Clip", default: false, cut: false },
    tables: { label: "Tables", default: true, cut: true },
  } as Record<(typeof PIECES)[number], PieceInfo>;

  it("a piece cut from the build is off whatever this machine says", () => {
    expect(pieceState("tables", { tables: true }, build)).toEqual({ on: false, source: "cut" });
  });
  it("otherwise this machine's own entry, otherwise the build's default", () => {
    expect(pieceState("clipper", { clipper: true }, build)).toEqual({
      on: true,
      source: "machine",
    });
    expect(pieceState("clipper", {}, build)).toEqual({ on: false, source: "build" });
    expect(pieceState("spelling", { spelling: false }, build)).toEqual({
      on: false,
      source: "machine",
    });
    // Something that is not a yes or a no is no choice at all.
    expect(pieceState("clipper", { clipper: "yes" as unknown as boolean }, build).source).toBe(
      "build",
    );
  });
  it("this build: every piece on but filing by meaning (off until its bench and the check), the phone's drop folder (after 0.1) and Remove the examples (off in 0.1.1), none cut (the user uploads a friends' package only once its pieces passed his try)", () => {
    expect(readFeatures({})).toEqual({
      "code-and-pictures": true,
      emoji: true,
      spelling: true,
      clipper: true,
      capture: true,
      "night-filing": true,
      "related-notes": true,
      tables: true,
      "repeating-tasks": true,
      "ask-followups": true,
      trash: true,
      "opened-files": true,
      "at-hand": true,
      "chatbot-bridge": true,
      "link-titles": true,
      "links-drawn": true,
      "search-meaning": true,
      "list-writing": true,
      "graph-print": true,
      "filing-meaning": true,
      "drop-folder": false,
      "note-files": true,
      "dock-app": true,
      "find-replace": true,
      examples: true,
      "examples-remove": false,
    });
  });
});

describe("pompom features", () => {
  it("lists every piece with what decided it, and keeps a choice in this machine's config.json", async () => {
    expect((await run(featuresList)).pieces.map((p: any) => p.name)).toEqual([...PIECES]);
    const r = await run(featuresOff, { piece: "clipper" });
    expect(r).toEqual({ name: "clipper", on: false, restart: false });
    expect(featuresOff.format(r as never)).toBe(
      "Clip this page, with its private check is off on this computer. Pompom uses it from its next start.",
    );
    expect(JSON.parse(readFileSync(config(), "utf8")).features).toMatchObject({ clipper: false });
    const clip = (await run(featuresList)).pieces.find((p: any) => p.name === "clipper");
    expect(clip).toMatchObject({ on: false, source: "machine", default: true });
    await run(featuresOff, { piece: "spelling" });
    expect(readFeatures().spelling).toBe(false);
  });

  it("refuses a name that is not a piece, writing nothing", async () => {
    const before = existsSync(config()) ? readFileSync(config(), "utf8") : "";
    await expect(run(featuresOn, { piece: "telepathy" })).rejects.toThrow(
      /There is no piece called "telepathy"\. The pieces are: code-and-pictures, emoji/,
    );
    await expect(run(featuresOn, { piece: "telepathy" })).rejects.toBeInstanceOf(CommandError);
    expect(existsSync(config()) ? readFileSync(config(), "utf8") : "").toBe(before);
  });

  it("reads a file that is not as Pompom writes it as no choices, and will not write over it", async () => {
    await run(featuresList);
    for (const bad of ["null", "[1]", '{"features": "yes"}', "{not json"]) {
      writeFileSync(config(), bad);
      expect(readMachineConfig().features ?? {}).toEqual({});
      expect(readFeatures().spelling).toBe(true);
      await expect(run(featuresOn, { piece: "clipper" })).rejects.toThrow(
        /is not as Pompom wrote it/,
      );
      expect(readFileSync(config(), "utf8")).toBe(bad);
    }
    // One that cannot be read is left alone too.
    writeFileSync(config(), JSON.stringify({ defaultVault: "/v" }));
    chmodSync(config(), 0o000);
    try {
      // Windows chmod does not deny reads. Malformed-file checks above run everywhere.
      if (process.platform !== "win32" && process.getuid?.() !== 0)
        await expect(run(featuresOn, { piece: "clipper" })).rejects.toThrow(/cannot be read/);
    } finally {
      chmodSync(config(), 0o600);
    }
    expect(JSON.parse(readFileSync(config(), "utf8"))).toEqual({ defaultVault: "/v" });
    // Other settings survive a change.
    writeFileSync(config(), JSON.stringify({ defaultVault: "/v" }));
    await run(featuresOn, { piece: "clipper" });
    expect(JSON.parse(readFileSync(config(), "utf8"))).toEqual({
      defaultVault: "/v",
      features: { clipper: true },
    });
  });

  it("is the terminal's alone: never the browser, a guest or MCP, and never inside the server", () => {
    for (const c of [featuresList, featuresOn, featuresOff]) {
      expect(c.clients).toEqual(["cli"]);
      expect(c.local).toBe(true);
      expect(c.guest).toBeUndefined();
    }
  });
});

describe("an off piece's commands", () => {
  it("are in no shell while the piece is off, and back once it is on", () => {
    const plain = { name: "plain" } as Command;
    const clip = { name: "clip", feature: "clipper" } as Command;
    const off = { ...readFeatures({}), clipper: false };
    expect(onlyOn([plain, clip], off).map((c) => c.name)).toEqual(["plain"]);
    expect(onlyOn([plain, clip], { ...off, clipper: true }).map((c) => c.name)).toEqual([
      "plain",
      "clip",
    ]);
  });

  it("include spell check's: none while spelling is off", () => {
    const spell = COMMANDS.filter((c) => c.name.startsWith("spell "));
    expect(spell.length).toBeGreaterThan(0);
    expect(spell.every((c) => c.feature === "spelling")).toBe(true);
    const off = { ...readFeatures({}), spelling: false };
    expect(onlyOn(COMMANDS, off).some((c) => c.name.startsWith("spell "))).toBe(false);
  });
});
