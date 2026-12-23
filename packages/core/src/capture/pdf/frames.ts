// Length-prefixed frames between the checker and its PDF processes (docs/capture-step4-plan.md,
// part A item 2). Not Node's IPC channel, which buffers and decodes a whole message before any of
// Pompom's code sees it: here each frame's length is read and judged before anything is kept, so a
// process that lies about a frame, or never finishes one, cannot make the checker hold more than
// its limits. A frame is four bytes of length (big-endian) and that many bytes of UTF-8 JSON.
import { sep } from "node:path";
import { fileURLToPath } from "node:url";

/** A frame's header: its length in four bytes. */
const HEAD = 4;

/** One value as a frame. */
export function frame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const head = Buffer.alloc(HEAD);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** Why the stream of frames was refused: the checker ends the process that sent it. */
export class FrameError extends Error {}

/**
 * Reads frames from chunks as they come. `most` caps one frame and `total` all of them; both are
 * judged from the header, before the frame's bytes are kept.
 */
export class FrameReader {
  #pending: Buffer[] = [];
  #have = 0;
  #want = -1;
  #seen = 0;

  readonly most: number;
  readonly total: number;

  constructor(most: number, total: number) {
    this.most = most;
    this.total = total;
  }

  /** Whether part of a frame is waiting for the rest. */
  get unfinished(): boolean {
    return this.#have > 0 || this.#want >= 0;
  }

  /** The frames finished by this chunk, parsed; throws `FrameError` past a limit or on bad JSON. */
  push(chunk: Buffer): unknown[] {
    this.#pending.push(chunk);
    this.#have += chunk.length;
    const out: unknown[] = [];
    for (;;) {
      if (this.#want < 0) {
        if (this.#have < HEAD) break;
        const head = this.#take(HEAD);
        const length = head.readUInt32BE(0);
        if (length > this.most) throw new FrameError(`A frame of ${length} bytes is too long`);
        if (this.#seen + length > this.total) throw new FrameError("Too much was sent");
        this.#seen += length;
        this.#want = length;
      }
      if (this.#have < this.#want) break;
      const body = this.#take(this.#want);
      this.#want = -1;
      try {
        out.push(JSON.parse(body.toString("utf8")));
      } catch {
        throw new FrameError("A frame is not JSON");
      }
    }
    return out;
  }

  #take(n: number): Buffer {
    const all = this.#pending.length === 1 ? this.#pending[0] : Buffer.concat(this.#pending);
    if (!all) return Buffer.alloc(0);
    const head = all.subarray(0, n);
    const rest = all.subarray(n);
    this.#pending = rest.length > 0 ? [rest] : [];
    this.#have = rest.length;
    return Buffer.from(head);
  }
}

/**
 * pdf.js's own folder (fonts, CMaps, decoders) as a file path ending in a separator, from its
 * module's address: an address's path keeps spaces and other letters encoded (`%20`) and a
 * Windows drive as `/C:/`, which pdf.js would hand to the file system as they are.
 */
export function resourceDir(moduleUrl: string): string {
  const dir = fileURLToPath(new URL("../../", moduleUrl));
  return dir.endsWith(sep) ? dir : dir + sep;
}
