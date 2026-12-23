// `pompom features list|on|off <piece>`: which of the preview's optional pieces this machine runs
// (docs/preview-additions-plan.md, "The switch"). Owner-only: the terminal on this machine, never a
// guest, MCP or the browser; kept in this machine's config.json, outside the vault. A change takes
// effect when Pompom next starts.
import { z } from "zod";
import { BUILD, isPiece, PIECES, type Piece, pieceState } from "../features.ts";
import { clearFetchAsked } from "../related/model.ts";
import { changeMachineConfig, readMachineConfig } from "./config.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

const NONE = { vault: "none", cache: "none" } as const;

const piece = z.object({
  name: z.string(),
  label: z.string(),
  /** On now, as this machine's settings say (from the next start, if Pompom is running). */
  on: z.boolean(),
  /** What decided it: taken out of this build, this machine's own choice, or the build's default. */
  source: z.enum(["cut", "machine", "build"]),
  default: z.boolean(),
});

export const featuresList = defineCommand({
  name: "features list",
  summary: "The optional features of this version, and which are on here",
  input: z.object({}),
  output: z.object({ pieces: z.array(piece) }),
  effects: NONE,
  forAgents: "use",
  clients: ["cli"],
  local: true,
  needsVault: false,
  noNoteData: true,
  run() {
    const machine = readMachineConfig().features ?? {};
    return {
      pieces: PIECES.map((name) => ({
        name,
        label: BUILD[name].label,
        ...pieceState(name, machine),
        default: BUILD[name].default,
      })),
    };
  },
  format: (o) =>
    o.pieces
      .map(
        (p) =>
          `${p.on ? "on " : "off"}  ${p.name.padEnd(18)}${p.label}${
            p.source === "cut"
              ? " (not in this version)"
              : p.source === "machine"
                ? ` (your choice; ${p.default ? "on" : "off"} by default)`
                : ""
          }`,
      )
      .join("\n"),
});

const switched = z.object({
  name: z.string(),
  on: z.boolean(),
  /** Pompom is running for some vault: the change waits for its next start. */
  restart: z.boolean(),
});

function setPiece(name: string, on: boolean, ctx: { cacheDir(): string } | undefined) {
  if (!isPiece(name))
    throw new CommandError(
      "usage",
      `There is no piece called "${name}". The pieces are: ${PIECES.join(", ")}.`,
    );
  if (BUILD[name as Piece].cut && on)
    throw new CommandError(
      "refused",
      `${BUILD[name as Piece].label} is not in this version of Pompom, so it cannot be turned on.`,
    );
  changeMachineConfig((config) => ({
    ...config,
    features: { ...(config.features ?? {}), [name]: on },
  }));
  let running = false;
  try {
    running = ctx !== undefined && recordedServer(ctx.cacheDir()) !== undefined;
  } catch {
    running = false;
  }
  return { name, on, restart: running };
}

const said = (o: { name: string; on: boolean; restart: boolean }) =>
  `${BUILD[o.name as Piece]?.label ?? o.name} is ${o.on ? "on" : "off"} on this computer.${
    o.restart ? " Run pompom restart for Pompom to use it." : " Pompom uses it from its next start."
  }`;

export const featuresOn = defineCommand({
  name: "features on",
  summary: "Turn on an optional feature on this computer",
  input: z.object({
    piece: z
      .string()
      .min(1)
      .describe(`One of: ${PIECES.join(", ")}`),
  }),
  output: switched,
  positional: ["piece"],
  effects: NONE,
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  noNoteData: true,
  run(ctx, { piece: name }) {
    const out = setPiece(name, true, safeCtx(ctx));
    // Switching related notes on yourself asks for its model again, at the next start.
    if (name === "related-notes") clearFetchAsked();
    return out;
  },
  format: said,
});

export const featuresOff = defineCommand({
  name: "features off",
  summary: "Turn off an optional feature on this computer",
  input: z.object({
    piece: z
      .string()
      .min(1)
      .describe(`One of: ${PIECES.join(", ")}`),
  }),
  output: switched,
  positional: ["piece"],
  effects: NONE,
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  noNoteData: true,
  run(ctx, { piece: name }) {
    return setPiece(name, false, safeCtx(ctx));
  },
  format: said,
});

/** The context's cache folder, when there is a vault to have one; none outside a vault. */
function safeCtx(ctx: { cacheDir(): string }) {
  try {
    ctx.cacheDir();
    return ctx;
  } catch {
    return undefined;
  }
}

export const FEATURES_COMMANDS = [featuresList, featuresOn, featuresOff];
