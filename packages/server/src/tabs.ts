// Pompom's tabs as the server knows them (docs/markdown-reader-step3-plan.md, "Showing"): each tab
// says on its change feed when it gains or loses focus and whether it is hidden, so a file opened
// from Finder or the terminal is shown in the tab the user used last, and only there.

/** What the server keeps of one tab. */
interface Tab {
  /** The session the tab signed in with. */
  session: string;
  /** When the tab last said it had the focus, by the server's clock; 0 if it never has. */
  focus: number;
  /** When it last said anything, for tabs that never had the focus. */
  spoke: number;
  /** The tab is out of sight: a background tab or a minimised window. */
  hidden: boolean;
  /** The tab is Pompom installed as an app (its own window), not a tab in a browser window. */
  app: boolean;
  /** The tab's open connections (a tab opens several). */
  sockets: Set<object>;
}

/** What a tab says about itself, as the page sends it: anything else is ignored. */
export interface TabSays {
  focused?: unknown;
  hidden?: unknown;
  app?: unknown;
}

export class Tabs<S extends object> {
  readonly #tabs = new Map<string, Tab>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A tab spoke on `socket`: kept, with its focus and whether it is hidden if it said them. */
  said(socket: S, session: string, tab: string, says: TabSays) {
    const key = `${session}:${tab}`;
    let t = this.#tabs.get(key);
    if (!t) {
      t = { session, focus: 0, spoke: 0, hidden: false, app: false, sockets: new Set() };
      this.#tabs.set(key, t);
    }
    t.sockets.add(socket);
    t.spoke = this.#now();
    if (says.focused === true) t.focus = this.#now();
    if (typeof says.hidden === "boolean") t.hidden = says.hidden;
    if (typeof says.app === "boolean") t.app = says.app;
  }

  /** The tabs open now, as `<session>:<tab>`. */
  keys(): ReadonlySet<string> {
    return new Set(this.#tabs.keys());
  }

  /** A connection closed: a tab with none left is forgotten. */
  closed(socket: S) {
    for (const [key, t] of this.#tabs) {
      if (!t.sockets.delete(socket)) continue;
      if (t.sockets.size === 0) this.#tabs.delete(key);
    }
  }

  /**
   * The tab the user used last, among those whose session is still signed in: the most recently
   * focused, and of tabs that never had the focus, the one that spoke last. Undefined if no tab is
   * open.
   */
  last(
    signedIn: (session: string) => boolean,
    open: (socket: S) => boolean,
  ): { session: string; hidden: boolean; app: boolean; socket: S } | undefined {
    let best: { tab: Tab; socket: S } | undefined;
    for (const t of this.#tabs.values()) {
      if (!signedIn(t.session)) continue;
      const socket = [...t.sockets].find((s) => open(s as S)) as S | undefined;
      if (!socket) continue;
      if (
        !best ||
        t.focus > best.tab.focus ||
        (t.focus === best.tab.focus && t.spoke >= best.tab.spoke)
      )
        best = { tab: t, socket };
    }
    return (
      best && {
        session: best.tab.session,
        hidden: best.tab.hidden,
        app: best.tab.app,
        socket: best.socket,
      }
    );
  }

  /**
   * An open connection of the tab whose own id is `tab`, in a session `ok` accepts: the tab a
   * window copy named in its answer to `show` (docs/dock-step3-plan.md, 3.1). Undefined if none.
   */
  named(
    tab: string,
    ok: (session: string) => boolean,
    open: (socket: S) => boolean,
  ): S | undefined {
    for (const [key, t] of this.#tabs) {
      if (key !== `${t.session}:${tab}` || !ok(t.session)) continue;
      const socket = [...t.sockets].find((s) => open(s as S)) as S | undefined;
      if (socket) return socket;
    }
    return undefined;
  }
}
