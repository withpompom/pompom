// Pompom's heavy readers in the Mac's background band (docs/heavy-work-priority-plan.md): the server
// runs as an Interactive launch agent so its window types at full speed (docs/dock-app-plan.md, step
// 2), and the processes that read pictures and PDFs, which used to share the Background agent's
// treatment, are started through `taskpolicy -b` (in /usr/sbin): efficiency cores and throttled disk, from their
// first instruction, with nothing else about their start changed. Elsewhere, and on a Mac without
// `taskpolicy`, a command is started as it is (Linux and Windows servers were never in a
// background class, and Pompom's own picture reader lowers itself there).
import { existsSync } from "node:fs";
import { platform } from "./platform.ts";

export const TASKPOLICY = "/usr/sbin/taskpolicy";

export interface Command {
  command: string;
  args: string[];
}

/** `how`, started in the background band on a Mac where `taskpolicy` is there; otherwise `how`. */
export function inBackgroundBand(
  how: Command,
  o: { system?: string; exists?: (path: string) => boolean } = {},
): Command {
  const system = o.system ?? platform().system;
  const exists = o.exists ?? existsSync;
  if (system !== "darwin" || !exists(TASKPOLICY)) return how;
  return { command: TASKPOLICY, args: ["-b", how.command, ...how.args] };
}
