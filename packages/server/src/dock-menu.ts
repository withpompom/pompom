// The Dock menu's list (docs/dock-steps4-6-plan.md, 5.1, 5.3 and 5.4): New note and Today, then the
// places core allows (`dockMenuPlaces`: notes and outside Markdown files, most recent first, never a
// Private one), pushed to the window copy, never asked for. Pushed on attach and on each change that
// moves it, at most once a second; a change that takes a place away or changes its title (a privacy
// change among them), Forget and the switch turned off are pushed at once and waited for: the copy's
// answer means the old title cannot show any more. Not answered in time, the menu's part stays
// pending and the list is sent again until the copy answers or its channel closes; the channel is
// kept. Each list has its own number and its entries ids made for it alone, so a choice names an
// entry of a list this server sent, and is resolved against that list, never against what the copy
// names.

import { randomInt } from "node:crypto";
import {
  type DockPlace,
  MENU_CHOSEN_EVENT,
  MENU_ITEM,
  MENU_MOST,
  type WindowChannel,
} from "@pompom/core";

/** What the menu shows first, always: the words are the menu's own. */
export const MENU_FIXED = [
  { kind: "new-note", title: "New note" },
  { kind: "today", title: "Today" },
] as const;
/**
 * Capture the screen, after Today while Pompom Capture runs (docs/capture-step5-plan.md, C.2): the
 * crosshair in Capture's own process, waiting for the user, as rule 3 allows from the Dock menu.
 */
export const MENU_CAPTURE = { kind: "capture-screen", title: "Capture the screen" } as const;
/** At most one push a second for ordinary changes (an open, a rename that keeps every title). */
export const MENU_GAP_MS = 1000;
/** How long a change that takes a title away waits for the copy's answer (5.4), as titles do. */
export const MENU_ACK_MS = 2000;
/** While the copy has not answered such a change, the list is sent again this often. */
export const MENU_RETRY_MS = 5000;

/** What a choice resolves to: the entry, as this server sent it. */
export type MenuChoice =
  | { kind: "new-note" | "today" | "capture-screen"; title: string }
  | { kind: "note" | "outside"; title: string; target: string };
export type MenuEntry = MenuChoice & { id: string };

export interface DockMenuOptions {
  /** The places core allows now; a throw leaves them out (New note and Today only). */
  places: () => DockPlace[];
  /** Whether Capture the screen is offered: Pompom Capture runs for this server. */
  capture?: () => boolean;
  log: (line: string) => void;
  gapMs?: number;
  ackMs?: number;
  retryMs?: number;
}

const ID_LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const newId = () => Array.from({ length: 10 }, () => ID_LETTERS[randomInt(36)]).join("");
const sameEntry = (a: MenuChoice, b: MenuChoice) =>
  a.kind === b.kind &&
  a.title === b.title &&
  ("target" in a ? a.target : "") === ("target" in b ? b.target : "");

/**
 * How often the list is built again while a copy is attached, well inside the outside files'
 * watcher's idle time (30 minutes), so every outside file listed stays watched.
 */
export const DOCK_MENU_WATCH_KEEP_MS = 10 * 60 * 1000;

export class DockMenu {
  #o: DockMenuOptions;
  #channel: WindowChannel | undefined;
  #generation: number | undefined;
  /** The number of the latest list sent, and the list itself. */
  #list = 0;
  #sent: MenuEntry[] = [];
  /** The latest list the copy answered, by number, and its entries: what may be on screen. */
  #acked = 0;
  #ackedEntries: MenuEntry[] = [];
  /** Every list sent since the one answered last, by number: any of them may be on screen. */
  #unacked = new Map<number, MenuEntry[]>();
  #lastPush = 0;
  #held: ReturnType<typeof setTimeout> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #pending = false;

  constructor(o: DockMenuOptions) {
    this.#o = o;
  }

  /** Whether a change that took a title away is not yet confirmed by the copy (doctor, 6.3). */
  get pending(): boolean {
    return this.#pending;
  }

  /** A copy attached: it is sent the list at once. */
  attach(channel: WindowChannel, generation: number): void {
    this.#stopTimers();
    this.#channel = channel;
    this.#generation = generation;
    this.#sent = [];
    this.#acked = 0;
    this.#ackedEntries = [];
    this.#unacked.clear();
    this.#pending = false;
    void channel.closed.then(() => {
      if (this.#channel !== channel) return;
      this.#channel = undefined;
      this.#generation = undefined;
      this.#sent = [];
      this.#ackedEntries = [];
      this.#unacked.clear();
      this.#pending = false;
      this.#stopTimers();
    });
    void this.#pushAndWait(this.#build());
  }

  /** Something that may move the list changed (an open, a grant closed): pushed within a second. */
  changed(): void {
    if (!this.#channel || this.#held) return;
    const wait = Math.max(0, this.#lastPush + (this.#o.gapMs ?? MENU_GAP_MS) - Date.now());
    this.#held = setTimeout(() => {
      this.#held = undefined;
      const entries = this.#build();
      // Not answered: kept pending and sent again, as a recheck's list is.
      if (!this.#same(entries)) void this.#pushAndWait(entries);
    }, wait);
    this.#held.unref?.();
  }

  /**
   * The list judged again, as each indexing job does before a change is told (5.4): a list that
   * only gained or reordered places waits for the second's limit; one that lost a place or changed
   * a title is pushed at once, and this waits up to two seconds for the copy's answer. False when
   * it did not answer: the change goes on, and the menu's part stays pending. Judged against what
   * the copy may show (the last list it answered, and every one sent since), never the last list sent
   * alone (Claude's review: a held push that already dropped a title is not yet answered). While
   * the menu is already pending, the new list is sent at once and nothing waits again: each save
   * is not held two seconds more for a copy that is not answering (rule 15).
   */
  async recheck(): Promise<boolean> {
    if (!this.#channel) return true;
    const entries = this.#build();
    if (this.#pending) {
      void this.#pushAndWait(entries);
      return false;
    }
    if (this.#same(entries) && this.#acked === this.#list) return true;
    const kept = (shown: MenuEntry[]) => shown.every((s) => entries.some((e) => sameEntry(e, s)));
    if (kept(this.#ackedEntries) && [...this.#unacked.values()].every(kept)) {
      this.changed();
      return true;
    }
    return this.#pushAndWait(entries);
  }

  /**
   * A `menu-chosen` from the copy of `generation`: the entry of the latest list sent to it, or
   * undefined for anything else (another generation, a list not sent, an id it does not hold).
   */
  chosen(fields: Record<string, unknown>, generation: number): MenuChoice | undefined {
    const f = MENU_CHOSEN_EVENT.safeParse(fields);
    // An id from an earlier list counts only while the latest list still holds it (an entry kept
    // keeps its id): a choice made just before a resend is not lost, and a place gone stays gone.
    if (!f.success || generation !== this.#generation || f.data.list > this.#list) return undefined;
    const entry = this.#sent.find((e) => e.id === f.data.id);
    if (!entry) return undefined;
    const { id: _, ...choice } = entry;
    return choice;
  }

  /**
   * The list now. An entry the copy already holds keeps its id, so a choice made just before a
   * resend still resolves (Claude's review); a place the copy would refuse (a title too long, a
   * control character) is left out here, never sent to have the whole list refused and the older
   * one, perhaps with a Private title, kept on screen.
   */
  #build(): MenuEntry[] {
    let places: DockPlace[] = [];
    try {
      places = this.#o.places();
    } catch {
      this.#o.log("The Dock menu's places could not be read; it shows New note and Today.");
    }
    const idOf = (c: MenuChoice) => this.#sent.find((s) => sameEntry(s, c))?.id ?? newId();
    const fixed: MenuChoice[] = [
      ...MENU_FIXED.map((f) => ({ ...f })),
      ...(this.#o.capture?.() ? [{ ...MENU_CAPTURE }] : []),
    ];
    // The places that fit beside the fixed entries: the copy refuses a longer list whole.
    const choices: MenuChoice[] = [
      ...fixed,
      ...places
        .slice(0, MENU_MOST - fixed.length)
        .map((p) => ({ kind: p.kind, title: p.title, target: p.target })),
    ];
    return choices
      .map((c) => ({ id: idOf(c), ...c }))
      .filter(({ id, kind, title }) => MENU_ITEM.safeParse({ id, kind, title }).success);
  }

  #same(entries: MenuEntry[]): boolean {
    return (
      entries.length === this.#sent.length &&
      entries.every((e, i) => sameEntry(e, this.#sent[i] as MenuEntry))
    );
  }

  /** Sends the list under the next number: whether the copy answered it. */
  #push(entries: MenuEntry[]): Promise<boolean> {
    const channel = this.#channel;
    if (!channel) return Promise.resolve(true);
    const list = ++this.#list;
    this.#sent = entries;
    this.#unacked.set(list, entries);
    this.#lastPush = Date.now();
    const items = entries.map(({ id, kind, title }) => ({ id, kind, title }));
    return channel
      .request("menu-list", { list, items }, { timeoutMs: this.#o.ackMs ?? MENU_ACK_MS })
      .then(
        () => {
          if (list > this.#acked) {
            this.#acked = list;
            this.#ackedEntries = entries;
            for (const n of this.#unacked.keys()) if (n <= list) this.#unacked.delete(n);
          }
          if (list === this.#list) this.#pending = false;
          return true;
        },
        () => false,
      );
  }

  async #pushAndWait(entries: MenuEntry[]): Promise<boolean> {
    const channel = this.#channel;
    if (this.#held) clearTimeout(this.#held);
    this.#held = undefined;
    const told = await this.#push(entries);
    if (told || this.#channel !== channel) return true;
    if (!this.#pending)
      this.#o.log("The Dock app's window did not acknowledge the Dock menu in time.");
    this.#pending = true;
    this.#retryLater();
    return false;
  }

  /** Sent again while the copy has not answered, the latest list each time, every 5 seconds. */
  #retryLater(): void {
    if (this.#retry) return;
    const every = this.#o.retryMs ?? MENU_RETRY_MS;
    const ack = this.#o.ackMs ?? MENU_ACK_MS;
    this.#retry = setTimeout(
      () => {
        this.#retry = undefined;
        if (!this.#pending || !this.#channel) return;
        void this.#pushAndWait(this.#build());
      },
      Math.max(0, every - ack),
    );
    this.#retry.unref?.();
  }

  #stopTimers(): void {
    if (this.#held) clearTimeout(this.#held);
    if (this.#retry) clearTimeout(this.#retry);
    this.#held = undefined;
    this.#retry = undefined;
  }
}
