// `pompom local-name` (docs/local-name-plan.md): make sure a Mac before macOS 26 can find Pompom's
// address. Run by the install script after an update, so someone already installed is reached.
import { z } from "zod";
import { localNameCommand } from "../https/local-name.ts";
import { defineCommand } from "./registry.ts";

export const localNameCmd = defineCommand({
  name: "local-name",
  noNoteData: true,
  summary: "On a Mac before macOS 26, offer to add Pompom's address to this Mac's list of names",
  input: z.object({}),
  output: z.object({}),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  async run(ctx) {
    await localNameCommand(ctx);
    return {};
  },
  format: () => "",
});
