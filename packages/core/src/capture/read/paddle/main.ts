// Pompom Read for Linux and Windows, its program (docs/picture-reader-plan.md, section 3, step 2):
// `node main.js --models <folder>`, run by its launcher inside the wall (step 3, `launch.ts`). Only a
// program: it serves from the moment it is loaded, so nothing imports it.
// The process runs below normal priority on two threads (section 2, item 8).
import { constants as os, setPriority } from "node:os";
import { isAbsolute } from "node:path";
import { paddleEngine } from "./engine.ts";
import { serve } from "./serve.ts";

function argument(name: string): string | undefined {
  const a = process.argv;
  const i = a.indexOf(name);
  return i >= 0 ? a[i + 1] : undefined;
}

function main(): void {
  // The reader runs only inside its wall, which says it is in place: on Linux the shim's filter
  // (no execve) sets the mark, so a shim that did not load leaves it unset and nothing is read; on
  // Windows the helper sets it in the AppContainer's environment (step 3).
  // 126, a step of the wall that failed: only the helper's own check of the system says 125, "no
  // wall can be built here", which would end a private picture's hold (Codex).
  if (process.env.POMPOM_WALL_FINAL !== "1") process.exit(126);
  const models = argument("--models");
  if (!models || !isAbsolute(models)) process.exit(2);
  try {
    setPriority(os.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Not allowed here: it reads at normal priority, one picture at a time.
  }
  void serve({
    input: process.stdin,
    output: process.stdout,
    engine: paddleEngine(models),
    exit: (code) => process.exit(code),
  });
}

main();
