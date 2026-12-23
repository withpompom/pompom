// Needs you is kept between its own changes, never rebuilt for an ordinary note save or a poll.
import { statSync } from "node:fs";
import {
  type Context,
  grantsFile,
  httpsOffer,
  type NeedsAnswer,
  needsFilesChanged,
  readGrant,
  readNeeds,
  readSettings,
  type SafeAddress,
  type WaitingProgram,
  waitingPrograms,
} from "@pompom/core";

export class Needs {
  private vaultId: string | undefined;
  private stamp = "";
  private programs: WaitingProgram[] = [];
  private safeAddress: SafeAddress = { today: false };
  private answers = new Map<string, { grant: string; answer: Promise<NeedsAnswer> }>();
  private timer: ReturnType<typeof setInterval> | undefined;

  private readonly ctx: Context;
  private readonly tell: () => void;

  constructor(ctx: Context, tell: () => void) {
    this.ctx = ctx;
    this.tell = tell;
    this.vaultId = readSettings(ctx.vault()).settings.id;
    this.stamp = this.changeTime();
    this.programs = waitingPrograms(this.vaultId);
  }

  /** The server does not wait for it: the first answer is made after it is up (its 2-second
   * budget). The promise is for tests. */
  start(): Promise<void> {
    // Independent of the HTTP-only https.json check: HTTPS sees headless requests too.
    this.timer = setInterval(() => this.checkPrograms(), 1000);
    this.timer.unref();
    return (async () => {
      try {
        await this.safeAddressChanged();
        await this.get(this.ctx);
      } catch {
        // Made again on the next ask.
      }
    })();
  }

  close() {
    clearInterval(this.timer);
  }

  private changeTime(): string {
    if (!this.vaultId) return "";
    try {
      const st = statSync(grantsFile(this.vaultId, "clients"), { throwIfNoEntry: false });
      return st ? `${st.mtimeMs}:${st.size}:${st.ino}` : "";
    } catch {
      return "unreadable";
    }
  }

  private checkPrograms() {
    const stamp = this.changeTime();
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    const programs = waitingPrograms(this.vaultId);
    if (JSON.stringify(programs) === JSON.stringify(this.programs)) return;
    this.programs = programs;
    this.answers.clear();
    // This is the only sender: approval, refusal and a headless request each tell the page once.
    this.tell();
  }

  changed(event: { type?: string; all?: boolean; paths?: string[] }) {
    if (!needsFilesChanged(event)) return;
    this.answers.clear();
    const id = readSettings(this.ctx.vault()).settings.id;
    if (id !== this.vaultId) {
      this.vaultId = id;
      this.stamp = "unseen";
      this.checkPrograms();
    }
  }

  async safeAddressChanged() {
    this.safeAddress = await httpsOffer.run(this.ctx, {});
    this.answers.clear();
  }

  get(ctx: Context): Promise<NeedsAnswer> {
    const client = ctx.options.client ?? "cli";
    // A grant changed since the last answer must never reuse it. Filtering still belongs solely
    // to settings show; the grant here only chooses whether its earlier answer can be reused.
    const rights = client === "cli" ? readGrant(this.vaultId, "cli") : undefined;
    const grant = rights ? `${rights.granted}:${rights.revision}` : "browser";
    const cached = this.answers.get(client);
    if (cached?.grant === grant) return cached.answer;
    const answer = readNeeds(ctx, { programs: this.programs, safeAddress: this.safeAddress });
    const kept = { grant, answer };
    this.answers.set(client, kept);
    void answer.catch(() => {
      if (this.answers.get(client) === kept) this.answers.delete(client);
    });
    return answer;
  }
}
