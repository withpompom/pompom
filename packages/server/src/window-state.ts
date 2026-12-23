import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  WINDOW_STATE_EVENT,
  WINDOW_STATES,
  type WindowSlot,
  type WindowState,
  type WindowStates,
  writeAtomic,
} from "@pompom/core";

export const WINDOW_STATE_MAX = 4096;
const empty = (): WindowStates => ({ version: 1, slots: {} });

/** A bounded read, including a file which grows while it is read. Never follow a link. */
function read(path: string): Buffer | null {
  let fd: number;
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error("Not a state file.");
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Not a state file.");
    const bytes = Buffer.alloc(WINDOW_STATE_MAX + 1);
    let size = 0;
    for (;;) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      size += n;
      if (size > WINDOW_STATE_MAX) throw new Error("The state file is too large.");
      if (!n) return bytes.subarray(0, size);
    }
  } finally {
    closeSync(fd);
  }
}

function parse(bytes: Buffer | null): WindowStates {
  try {
    const json = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes ?? Buffer.alloc(0)),
    );
    return WINDOW_STATES.safeParse(json).data ?? empty();
  } catch {
    return empty();
  }
}

/** Machine state only: a failed read or write must never stop a window opening. */
export class WindowStateStore {
  #path: string | undefined;
  #state = empty();
  #pending = new Map<WindowSlot, WindowState>();
  #written = new Map<WindowSlot, number>();
  #timers = new Map<WindowSlot, NodeJS.Timeout>();

  constructor(machine?: string) {
    // No implicit machine folder: the CLI supplies it, and tests supply a temporary folder.
    if (!machine) return;
    this.#path = join(machine, "window-state.json");
    try {
      this.#state = parse(read(this.#path));
    } catch {}
  }

  snapshot(): WindowStates {
    const slots = { ...this.#state.slots };
    for (const [slot, state] of this.#pending) slots[slot] = state;
    return structuredClone({ version: 1 as const, slots });
  }

  fields(slot: WindowSlot): { slot: WindowSlot; state?: WindowState } {
    const state = this.snapshot().slots[slot];
    return { slot, ...(state ? { state } : {}) };
  }

  update(fields: unknown): boolean {
    const checked = WINDOW_STATE_EVENT.safeParse(fields);
    if (!checked.success) return false;
    const { slot: number, ...state } = checked.data;
    const slot = number as WindowSlot;
    this.#pending.set(slot, state);
    const wait = Math.max(0, (this.#written.get(slot) ?? -Infinity) + 1000 - Date.now());
    if (!wait) this.flush(slot);
    else if (!this.#timers.has(slot)) {
      const timer = setTimeout(() => this.flush(slot), wait);
      timer.unref();
      this.#timers.set(slot, timer);
    }
    return true;
  }

  /** A close may keep the last fraction of a second; ordinary updates wait for their slot. */
  flush(slot?: WindowSlot): void {
    const slots = slot === undefined ? [...this.#pending.keys()] : [slot];
    for (const key of slots) {
      clearTimeout(this.#timers.get(key));
      this.#timers.delete(key);
    }
    if (!slots.some((key) => this.#pending.has(key))) return;
    let bytes: Buffer | null = null;
    let next = this.#state;
    try {
      if (this.#path) {
        bytes = read(this.#path);
        next = parse(bytes);
      }
      for (const key of slots) {
        const state = this.#pending.get(key);
        if (state) next.slots[key] = state;
      }
      if (this.#path) writeAtomic(this.#path, `${JSON.stringify(next)}\n`, 0o600, bytes);
      this.#state = next;
      for (const key of slots) this.#pending.delete(key);
    } catch {
      // Unreadable, oversized or changed underneath: leave it alone and keep the latest in memory.
    }
    for (const key of slots) this.#written.set(key, Date.now());
  }
}
