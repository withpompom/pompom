// The Dock app's window titles (docs/dock-step3-plan.md, 3.3): a window's page names the note it
// shows (`title-for`, over the copy's channel, never by HTTP), and the server answers the title
// core allows (`windowTitle`: the note's own title when it is not Private, else "Pompom"). Each
// answer carries a revision, counted up by this server; the copy shows an answer, or drops it as
// older than the one it shows, and acknowledges either way.
//
// What a window may be showing is therefore not one title but several: the last acknowledged and
// every one sent after it and not yet acknowledged (Codex xhigh, finding 1: recording a title as
// shown when it was only sent let a note made Private stay named). When the vault changes, each of
// those is judged again; if any is no longer allowed, or the latest was never acknowledged, the
// window is sent the title allowed now under a new revision, and the change waits for the copy's
// acknowledgement, up to TITLE_ACK_MS. One not acknowledged is sent again on a timer (doubling)
// while the copy stays attached, change or no change (finding 2). A window only hidden (the last
// one, kept with its page) is still judged. A window past MOST_TITLED is sent "Pompom" and kept
// until the copy acknowledges it. A closed channel forgets every title: the copy shows "Pompom" in
// every window when it loses its server, and a copy that attaches names its notes again.
import { LINK_ASKED_EVENT, TITLE_FOR_EVENT, WINDOW_TITLE, type WindowChannel } from "@pompom/core";

/** How long a privacy change waits for the copy to acknowledge a window's "Pompom". */
export const TITLE_ACK_MS = 2_000;

/**
 * How soon a title not acknowledged is sent again while the copy stays attached, doubling at each
 * try up to TITLE_RETRY_MOST_MS, back to the first once one is acknowledged.
 */
export const TITLE_RETRY_MS = 5_000;
export const TITLE_RETRY_MOST_MS = 60_000;

/** The most windows named at once: past it the oldest is sent "Pompom" and forgotten once shown. */
export const MOST_TITLED = 64;

export interface WindowTitlesOptions {
  /** The title core allows for a window showing `path` now. */
  judge: (path: string) => string;
  log: (message: string) => void;
  ackMs?: number;
  retryMs?: number;
}

/** One title sent: the path it was judged for (none: plain "Pompom") and its revision. */
interface Sent {
  path: string | undefined;
  title: string;
  revision: number;
  /** Not acknowledged in time: sent again. */
  failed: boolean;
}

interface Win {
  /** The note the page names now; none once forgotten (it is to show "Pompom"). */
  want: string | undefined;
  /** What the copy may be showing: the last acknowledged and each sent after it. */
  maybe: Sent[];
}

export class WindowTitles {
  #o: WindowTitlesOptions;
  #channel: WindowChannel | undefined;
  #windows = new Map<number, Win>();
  #revision = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #retryMs: number | undefined;

  constructor(o: WindowTitlesOptions) {
    this.#o = o;
  }

  /** A copy attached: its windows' notes are named again by the copy itself. */
  attach(channel: WindowChannel): void {
    this.#forget();
    this.#channel = channel;
    void channel.closed.then(() => {
      if (this.#channel !== channel) return;
      this.#channel = undefined;
      this.#forget();
    });
  }

  /** A page named its note (`title-for`): answered at once with the title core allows. */
  asked(fields: Record<string, unknown>): void {
    const channel = this.#channel;
    const asked = TITLE_FOR_EVENT.safeParse(fields);
    if (!channel || !asked.success) return;
    const { window, path } = asked.data;
    const win = this.#windows.get(window) ?? { want: path, maybe: [] };
    win.want = path;
    // Most recently named last, so the oldest named is the first forgotten.
    this.#windows.delete(window);
    this.#windows.set(window, win);
    const named = [...this.#windows].filter(([, w]) => w.want !== undefined);
    for (const [oldest, w] of named.slice(0, Math.max(0, named.length - MOST_TITLED))) {
      // Forgotten fails closed: "Pompom", kept until shown, until its page names a note again.
      w.want = undefined;
      void this.#send(channel, oldest, w);
    }
    void this.#send(channel, window, win);
  }

  /**
   * A window's page asked to open an outside address clicked in its note's text (`link-asked`,
   * docs/dock-step3-plan.md, 3.2, option b): the copy opens it only on `open-link-ok`, sent when
   * the note this window last named holds a link to exactly that address (`holds`). Otherwise
   * nothing is sent, and never why. A window forgotten, or one that named no note, gets nothing.
   */
  linkAsked(fields: Record<string, unknown>, holds: (path: string, url: string) => boolean): void {
    const channel = this.#channel;
    const asked = LINK_ASKED_EVENT.safeParse(fields);
    if (!channel || !asked.success) return;
    const { window, url, ask } = asked.data;
    const path = this.#windows.get(window)?.want;
    if (path === undefined) return;
    let ok = false;
    try {
      ok = holds(path, url);
    } catch {
      ok = false;
    }
    if (!ok) {
      this.#o.log("The Dock app's window asked to open an address its note does not link to.");
      return;
    }
    void channel.request("open-link-ok", { window, url, ask }).catch(() => {});
  }

  /**
   * A window let go: nothing more is sent to it. The last window only hides with its page and its
   * title (`hidden`), so it is still judged and comes back retitled if its note became Private.
   */
  closed(fields: Record<string, unknown>): void {
    const window = fields.window;
    if (fields.hidden === true) return;
    if (typeof window === "number") this.#windows.delete(window);
  }

  /**
   * The vault changed: each window that may show a title no longer allowed, or whose latest title
   * was never acknowledged, is told the one allowed now, and this settles once the copy
   * acknowledged each, or TITLE_ACK_MS went by. Called by the indexing job after the index took
   * the change and before it is told to anyone, so a privacy change finishes only after the copy
   * shows "Pompom".
   */
  async recheck(): Promise<void> {
    const channel = this.#channel;
    if (!channel) return;
    const waits: Promise<boolean>[] = [];
    for (const [window, win] of this.#windows) {
      if (this.#settled(win)) continue;
      waits.push(this.#send(channel, window, win));
    }
    if (waits.length === 0) return;
    const told = await Promise.all(waits);
    if (told.every(Boolean)) return;
    // Not acknowledged in time: the change goes on, and the titles are sent again on a timer while
    // the copy stays attached, so a stalled copy is never left showing one (Codex xhigh, 2).
    this.#o.log("The Dock app's window did not acknowledge a window's title in time.");
  }

  /** Whether everything this window may show is allowed now, and its latest title was shown. */
  #settled(win: Win): boolean {
    const latest = win.maybe.at(-1);
    if (!latest || latest.failed) return false;
    if (latest.title !== this.#target(win)) return false;
    return win.maybe.every((s) => s.path === undefined || s.title === this.#judge(s.path));
  }

  #target(win: Win): string {
    return win.want === undefined ? WINDOW_TITLE : this.#judge(win.want);
  }

  #judge(path: string): string {
    try {
      return this.#o.judge(path);
    } catch {
      return WINDOW_TITLE;
    }
  }

  /** Sends the window the title allowed now under the next revision: whether it was acknowledged. */
  #send(channel: WindowChannel, window: number, win: Win): Promise<boolean> {
    const sent: Sent = {
      path: win.want,
      title: this.#target(win),
      revision: ++this.#revision,
      failed: false,
    };
    win.maybe.push(sent);
    return channel
      .request(
        "title",
        { window, title: sent.title, revision: sent.revision },
        { timeoutMs: this.#o.ackMs ?? TITLE_ACK_MS },
      )
      .then(
        () => {
          // Shown, or dropped as older than one shown: nothing older can be showing now.
          win.maybe = win.maybe.filter((s) => s.revision >= sent.revision);
          this.#retryMs = undefined;
          if (win.want === undefined && win.maybe.length === 1 && this.#windows.get(window) === win)
            this.#windows.delete(window);
          return true;
        },
        () => {
          sent.failed = true;
          this.#retryLater();
          return false;
        },
      );
  }

  #retryLater(): void {
    if (this.#retry || !this.#channel) return;
    const first = this.#o.retryMs ?? TITLE_RETRY_MS;
    const wait = this.#retryMs ?? first;
    this.#retryMs = Math.min(wait * 2, Math.max(first, TITLE_RETRY_MOST_MS));
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      void this.recheck();
    }, wait);
    this.#retry.unref?.();
  }

  #forget(): void {
    this.#windows.clear();
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#retryMs = undefined;
  }
}
