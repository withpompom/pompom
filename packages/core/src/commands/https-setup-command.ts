// "Give Pompom a safe address" on Windows (docs/windows-https-plan.md, section 4, decision W2):
// what Settings and Today offer, and the button that opens the terminal's move in a window of its
// own. Only the web screens' signed-in session runs them, never an outside client, a token or an
// MCP tool; nothing from the request reaches the window.
import { homedir } from "node:os";
import { z } from "zod";
import {
  openSetupWindow,
  putSafeAddressAway,
  safeAddressNotNow,
  safeAddressOffer,
} from "../https/setup.ts";
import { platform } from "../platform/platform.ts";
import { windowsLauncher } from "../platform/windows.ts";
import { machineDir } from "./config.ts";
import { CommandError, defineCommand } from "./registry.ts";

export const httpsOffer = defineCommand({
  name: "https offer",
  noNoteData: true,
  summary: "Whether Pompom offers to give itself a safe address here, and where",
  input: z.object({}),
  output: z.object({
    offer: z.enum(["offer", "finish", "by hand"]).optional(),
    /** Whether Today shows its quiet line (once, until Not now). */
    today: z.boolean(),
  }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: true,
  run(ctx) {
    const offer = safeAddressOffer({
      system: platform().system,
      machine: machineDir(),
      byService: ctx.options.byService === true,
    });
    return offer
      ? { offer, today: offer !== "by hand" && !safeAddressNotNow(machineDir()) }
      : { today: false };
  },
  format: (o) =>
    o.offer === "by hand"
      ? "Run pompom open in PowerShell to give Pompom a safe address."
      : o.offer
        ? "Pompom can be given a safe address: press Give Pompom a safe address in Settings."
        : "Pompom needs nothing set up for its address here.",
});

export const httpsSetup = defineCommand({
  name: "https setup",
  noNoteData: true,
  summary: "Open the window that gives Pompom its safe address, or put Today's line away",
  input: z.object({ notNow: z.boolean().optional() }),
  output: z.object({
    opened: z.boolean(),
    reason: z.enum(["open already", "too many", "failed"]).optional(),
    why: z.string().optional(),
  }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: true,
  async run(ctx, input) {
    const machine = machineDir();
    if (input.notNow) {
      putSafeAddressAway(machine);
      return { opened: false };
    }
    const offer = safeAddressOffer({
      system: platform().system,
      machine,
      byService: ctx.options.byService === true,
    });
    if (offer === "by hand")
      throw new CommandError(
        "refused",
        "Run pompom open in PowerShell to give Pompom a safe address.",
      );
    if (!offer)
      throw new CommandError("refused", "Pompom does not need a safe address set up here.");
    const w = ctx.options.setupWindow;
    if (process.env.VITEST && !w?.start)
      throw new Error("Tests must give their own window, never the system's.");
    return openSetupWindow({
      machine,
      vault: ctx.vault().root,
      launcher: w?.launcher ?? windowsLauncher(homedir(), process.env),
      ...(w?.start ? { start: w.start } : {}),
      ...(w?.alive ? { alive: w.alive } : {}),
    });
  },
  format: (o) =>
    o.opened
      ? "The window is open: follow it to give Pompom its safe address."
      : (o.why ?? "Put away for now."),
});
