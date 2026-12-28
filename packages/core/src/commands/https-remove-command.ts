// Taking Pompom's HTTPS out of this computer (docs/https-plan.md, Removal): every authority it
// trusted out of every store it reached, and its keys out of the secrets store. Run by the
// install script's --uninstall before the program goes (Codex: uninstall left them trusted).

import { join } from "node:path";
import { z } from "zod";
import { runningNotebooks } from "../https/notebooks.ts";
import { removeHttps } from "../https/state.ts";
import { platform } from "../platform/platform.ts";
import { machineDir } from "./config.ts";
import { defineCommand, PlainError } from "./registry.ts";

export const httpsRemove = defineCommand({
  name: "https remove",
  noNoteData: true,
  summary:
    "Take Pompom's own certificate out of this computer's trust, and its keys out of the system's secrets store",
  input: z.object({}),
  output: z.object({ left: z.array(z.string()) }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  async run(ctx) {
    // A running server keeps serving the certificate taken out (seen on the Windows 11 test machine, 4 November
    // 2026), so nothing is removed while one runs. The uninstallers stop every server first.
    const running = await runningNotebooks({ run: join(machineDir(), "run") });
    // In Pompom's own words, which name no note: else the terminal is told only "That was refused."
    // (Fedora, 19 December 2026).
    if (running.length)
      throw new PlainError(
        "refused",
        `Pompom is running for ${running.join(", ")}. Stop it first (pompom stop), then run pompom https remove again. Nothing was removed.`,
      );
    const r = await removeHttps({
      machine: machineDir(),
      secrets: ctx.keychain(),
      trust: platform().trust,
    });
    if (r.left.length)
      throw new PlainError(
        "refused",
        `Pompom's own HTTPS setup could not all be taken out: ${r.left.join("; ")}. Its records are kept so it can be tried again.`,
      );
    return r;
  },
  format: () =>
    "Took Pompom's own certificate out of this computer's trust, and its keys out of the system's secrets store.",
});
