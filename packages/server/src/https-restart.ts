import { randomBytes } from "node:crypto";

/** A renewable lease: a crashed terminal cannot leave all commands blocked for ever. */
export class HttpsRestartGate {
  private token = "";
  private until = 0;
  private readonly busy: () => boolean;
  constructor(busy: () => boolean) {
    this.busy = busy;
  }

  get held(): boolean {
    return Date.now() < this.until;
  }

  /** The quiet check and hold happen synchronously, before any other command can enter. */
  hold(token?: unknown): string | null {
    if (this.held && token !== this.token) return null;
    if (this.busy()) return null;
    if (!this.held) this.token = randomBytes(16).toString("hex");
    this.until = Date.now() + 30_000;
    return this.token;
  }

  release(token: unknown): void {
    if (token === this.token) this.until = 0;
  }
}
