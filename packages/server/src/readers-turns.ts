// Related notes' reader and search by meaning's model take turns (docs/search-by-meaning-plan.md,
// section 5): each holds a model for as long as its worker lives, so the two are never up together
// and their memory is never added together. One rule decides who goes: what each is doing
// has a rank, and a worker that wants the turn for something ranked above what the holder is
// doing ends the holder's worker first, waiting until it has gone. A person waiting on a search
// ranks first, then Related notes' reading, then reading by meaning; nothing to do ranks last, so
// a worker lingering idle gives way at once to one that has work. A worker that gives way keeps
// what it had left to do, and asks for its turn again.

export type TurnTaker = "related" | "meaning";

/** What a taker is doing, or waits to do: a person's search, Related's reading, meaning's. */
export const RANK = { idle: 0, meaningReading: 1, relatedReading: 2, search: 3 } as const;

export interface TurnParty {
  /** The rank of what it is doing while it holds the turn, or of what it waits to do. */
  rank(): number;
  /**
   * End its worker now, keeping what it had left to do; its worker's end lets the turn go. False
   * when it has no worker yet (granted, still starting one): it is asked again once it has.
   */
  giveWay(): boolean;
}

/** A hold on the turn, let go once with `release`. */
export interface Turn {
  readonly who: TurnTaker;
}

interface Waiter {
  who: TurnTaker;
  resolve: (t: Turn | null) => void;
}

export class ReadersTurns {
  #parties = new Map<TurnTaker, TurnParty>();
  #holder: TurnTaker | null = null;
  /** The holder's turns not yet let go: its worker may be ending while its next one starts. */
  #held = new Set<Turn>();
  /** Asked to give way and not yet gone: asked once, and its own new takes wait meanwhile. */
  #givingWay = false;
  #waiting: Waiter[] = [];

  join(who: TurnTaker, party: TurnParty) {
    this.#parties.set(who, party);
  }

  /** A taker closes: its waiting takes get nothing, and it is never asked again. */
  leave(who: TurnTaker) {
    this.#parties.delete(who);
    for (const w of this.#waiting.filter((w) => w.who === who)) w.resolve(null);
    this.#waiting = this.#waiting.filter((w) => w.who !== who);
    this.#decide();
  }

  /** The turn, once the other's worker has gone; null if the taker left meanwhile. */
  take(who: TurnTaker): Promise<Turn | null> {
    if (!this.#parties.has(who)) return Promise.resolve(null);
    if (this.#holder === who && !this.#givingWay) return Promise.resolve(this.#hold(who));
    return new Promise((resolve) => {
      this.#waiting.push({ who, resolve });
      this.#decide();
    });
  }

  /** Its worker has ended (however it ended): the turn goes on when it held none other. */
  release(turn: Turn | null) {
    if (!turn || !this.#held.delete(turn)) return;
    if (this.#held.size > 0) return;
    this.#holder = null;
    this.#givingWay = false;
    this.#decide();
  }

  /**
   * What a taker is doing may have changed (a search began or ended, reading started or ended), or
   * its worker has just started and can now give way.
   */
  poke() {
    this.#decide();
  }

  /** Who holds the turn, for tests. */
  get holder(): TurnTaker | null {
    return this.#holder;
  }

  #hold(who: TurnTaker): Turn {
    const t: Turn = { who };
    this.#holder = who;
    this.#held.add(t);
    return t;
  }

  #rank(who: TurnTaker) {
    return this.#parties.get(who)?.rank() ?? RANK.idle;
  }

  #decide() {
    if (this.#waiting.length === 0) return;
    // The waiter with the most pressing work; the first to ask among equals.
    let best = this.#waiting[0] as Waiter;
    for (const w of this.#waiting) if (this.#rank(w.who) > this.#rank(best.who)) best = w;
    if (this.#holder === null) {
      // Every waiting take of that taker goes together: one worker serves them all.
      const mine = this.#waiting.filter((w) => w.who === best.who);
      this.#waiting = this.#waiting.filter((w) => w.who !== best.who);
      for (const w of mine) w.resolve(this.#hold(best.who));
      return;
    }
    if (this.#givingWay || best.who === this.#holder) return;
    if (this.#rank(best.who) <= this.#rank(this.#holder)) return;
    this.#givingWay = this.#parties.get(this.#holder)?.giveWay() ?? false;
  }
}
