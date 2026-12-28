// Capturing the screen (docs/capture-step5-plan.md, part C items 1 and 2), behind the piece
// `capture`. `capture screen` runs macOS's own crosshair in the terminal's own process (CLAUDE.md
// rule 3: someone is at the Mac) and stages the picture like `capture submit --from`; `capture key`
// shows or changes Pompom's own key, a setting of this Mac, which Pompom Capture holds while Pompom
// runs. Neither is offered to a program or an agent's tool: a capture always waits for the user's
// crosshair, and the key is the user's.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { kindDatedName } from "../capture/kind-words.ts";
import { CAPTURE_ENV, screenSettingName } from "../capture/screen/helper.ts";
import { DEFAULT_KEY, type HeldKey, KEY_WORDS, parseKey } from "../capture/screen/key.ts";
import { isPng, SCREEN_MOST_BYTES } from "../capture/screen/take.ts";
import { platform } from "../platform/platform.ts";
import { runSubmit } from "./capture-commands.ts";
import { changeMachineConfig, readMachineConfig } from "./config.ts";
import { CommandError, defineCommand } from "./registry.ts";

const PIECE = "capture" as const;

/** macOS's screenshot program. Tests put a stand-in here; nothing else changes it. */
export const screenTool = { program: "/usr/sbin/screencapture" };

/** What the terminal is told when macOS gave no picture and Escape was not pressed. */
export const NO_PICTURE = `No picture was taken. If macOS asked to record the screen, allow your terminal in System Settings, Privacy & Security, ${screenSettingName()}, and try again.`;

/** The key this Mac has: its own choice if it is still a key Pompom takes, else the default. */
export function screenKey(config = readMachineConfig()): HeldKey | null {
  const chosen = config.captureKey;
  if (chosen === false) return null;
  const parsed = parseKey(typeof chosen === "string" ? chosen : DEFAULT_KEY);
  if ("refused" in parsed) return parseKey(DEFAULT_KEY) as HeldKey;
  return parsed;
}

/**
 * What the crosshair took, filled in by `prepare`: Escape (`cancelled`), or the picture. One object,
 * as every command's input is (the guide and the terminal read its fields), with exactly one of
 * the two forms.
 */
const screenInput = z
  .object({
    cancelled: z
      .literal(true)
      .optional()
      .describe("Escape was pressed (filled in by the crosshair)"),
    kind: z.literal("file").optional().describe("Filled in by the crosshair"),
    name: z.string().min(1).max(255).optional().describe("Filled in by the crosshair"),
    data: z
      .string()
      .max(Math.ceil((SCREEN_MOST_BYTES * 4) / 3) + 4)
      .optional()
      .describe("Filled in by the crosshair"),
  })
  .strict()
  .refine(
    (v) =>
      v.cancelled === true
        ? v.kind === undefined && v.name === undefined && v.data === undefined
        : v.kind === "file" && v.name !== undefined && v.data !== undefined,
    { message: "Either cancelled, or the picture the crosshair took" },
  );

export const captureScreen = defineCommand({
  name: "capture screen",
  feature: PIECE,
  summary:
    "On a Mac: capture the screen or part of it with the crosshair (Space for a window, Escape to cancel)",
  // The picture is taken by `prepare`, in this terminal's process; the input is what it took.
  input: screenInput,
  output: z.union([
    z.object({ cancelled: z.literal(true) }),
    z.object({ received: z.literal(true), id: z.string() }),
  ]),
  cliOnly: z.object({
    delay: z.coerce
      .number()
      .int()
      .min(0)
      .max(10)
      .optional()
      .describe("Seconds to wait before the crosshair, 0 to 10"),
  }),
  async prepare(cli) {
    if (platform().system !== "darwin")
      throw new CommandError("refused", "Pompom captures the screen on a Mac only, for now.");
    const dir = mkdtempSync(join(tmpdir(), "pompom-screen-"));
    try {
      const file = join(dir, "screen.png");
      // Waited here, before the crosshair: screencapture's own -T takes the mouse at once, so
      // nobody could switch windows or open a menu meanwhile (8 December 2026).
      if (typeof cli.delay === "number" && cli.delay > 0) await sleep(cli.delay * 1000);
      // The crosshair waits for the user; the terminal waits with it.
      const r = spawnSync(screenTool.program, ["-i", file], {
        stdio: "inherit",
        env: CAPTURE_ENV,
      });
      let bytes: Buffer | undefined;
      try {
        bytes = readFileSync(file);
      } catch {
        bytes = undefined;
      }
      if (!bytes || bytes.length === 0) {
        // Escape: macOS ends well and writes nothing. Said nothing (part C, item 1).
        if (r.status === 0) return { cancelled: true };
        throw new CommandError("refused", NO_PICTURE);
      }
      if (bytes.length > SCREEN_MOST_BYTES)
        throw new CommandError("refused", "That is too large to capture: the limit is 25 MB.");
      if (!isPng(bytes)) throw new CommandError("failed", NO_PICTURE);
      return {
        kind: "file",
        name: `${kindDatedName("Screen capture", new Date())}.png`,
        data: bytes.toString("base64"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  // The terminal alone: the crosshair runs in its own process, never in the server's.
  clients: ["cli"],
  noNoteData: true,
  needsVault: true,
  async run(ctx, input) {
    if (input.cancelled || input.kind === undefined || input.name === undefined || !input.data)
      return { cancelled: true as const };
    return runSubmit(ctx, { kind: input.kind, name: input.name, data: input.data }, true);
  },
  format: (o) => ("cancelled" in o ? "" : `Captured (${o.id}). Open Pompom to keep it.`),
});

export const captureKey = defineCommand({
  name: "capture key",
  feature: PIECE,
  summary: "On a Mac: show or change Pompom's key for capturing the screen",
  input: z
    .object({
      key: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("The new key, as Cmd-Shift-7 or Cmd-Ctrl-S"),
      off: z.boolean().optional().describe("No key"),
      default: z.boolean().optional().describe("Back to the default, Cmd-Shift-7"),
    })
    .strict(),
  output: z.object({
    key: z.string().nullable(),
    default: z.string(),
    /** Whether Pompom Capture holds it now: undefined when Pompom is not running here. */
    held: z.boolean().optional(),
    /** Whether macOS lets Pompom record the screen, as Capture says (asking nothing). */
    recording: z.boolean().optional(),
    words: z.object({ clash: z.string(), switchOff: z.string(), running: z.string() }),
  }),
  positional: ["key"],
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: false,
  async run(ctx, input) {
    const asked = [input.key !== undefined, input.off === true, input.default === true].filter(
      Boolean,
    ).length;
    if (asked > 1) throw new CommandError("usage", "Give a key, --off or --default, not two.");
    if (asked === 1) {
      if (platform().system !== "darwin")
        throw new CommandError("refused", "Pompom's key captures the screen on a Mac only.");
      let next: string | false | undefined;
      if (input.off) next = false;
      else if (input.key !== undefined) {
        const parsed = parseKey(input.key);
        if ("refused" in parsed) throw new CommandError("usage", parsed.refused);
        next = parsed.name;
      }
      changeMachineConfig((c) => {
        const { captureKey: _, ...rest } = c;
        return next === undefined || next === DEFAULT_KEY ? rest : { ...rest, captureKey: next };
      });
    }
    const key = screenKey();
    const helper = ctx.options.screenCapture;
    let held: boolean | undefined;
    if (helper && asked === 1) held = await helper.setKey(key);
    const status = helper ? await helper.status() : undefined;
    // The very key set, as the tray asks: one held from before the change is not this one.
    if (held === undefined && status)
      held =
        key !== null &&
        status.held &&
        (!status.key || (status.key.code === key.code && status.key.mods === key.mods));
    return {
      key: key?.name ?? null,
      default: DEFAULT_KEY,
      ...(held !== undefined ? { held } : {}),
      ...(status ? { recording: status.recording } : {}),
      words: { clash: KEY_WORDS.clash, switchOff: KEY_WORDS.switchOff, running: KEY_WORDS.running },
    };
  },
  format: (o) => {
    if (!o.key) return KEY_WORDS.off;
    const lines = [`Capture the screen: ${o.key}. ${o.words.running}`];
    if (o.held === false) lines.push("Pompom could not hold it just now: choose another key.");
    if (o.recording === false)
      lines.push(
        "macOS asks to let Pompom record the screen the first time you capture: choose Open System Settings and turn Pompom on.",
      );
    lines.push(o.words.clash);
    return lines.join("\n");
  },
});

export const SCREEN_COMMANDS = [captureScreen, captureKey];
