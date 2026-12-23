// How far a move in under way has got, for the screen and `migrate status` to show while it runs.
// Kept in the process that moves the files in (the server, or the terminal on its own), by vault;
// counts only, never a name.

export interface Moving {
  id: string;
  /** Files written so far, and in all. */
  done: number;
  total: number;
  /** Reading and checking the next files, writing them, or putting a run back after a stop. */
  phase: "writing" | "undoing";
}

const moving = new Map<string, Moving>();

export function setMoving(vault: string, m: Moving | null): void {
  if (m) moving.set(vault, m);
  else moving.delete(vault);
}

export function movingIn(vault: string): Moving | undefined {
  return moving.get(vault);
}
