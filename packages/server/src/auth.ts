import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Records } from "@pompom/core";

/** How long a sign-in link works, once. */
const CODE_LIFE_MS = 2 * 60 * 1000;
/** How long the Dock app's window code works, once, in a request body only (dock-step2-plan, 2.5). */
export const WINDOW_CODE_LIFE_MS = 10 * 1000;
/** How long the browser stays signed in without using Pompom. */
export const SESSION_LIFE_MS = 30 * 24 * 60 * 60 * 1000;

const token = () => randomBytes(32).toString("base64url");
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** What a browser holds once signed in. */
export interface Credentials {
  /** In an HttpOnly cookie, sent by the browser itself. */
  cookie: string;
  /**
   * Kept in the page's own storage, which a browser keeps apart for each port, and sent with every
   * request. Cookies are shared by every port on 127.0.0.1, so a listener another user of this Mac
   * runs there could receive the cookie; without this second part the cookie alone is useless.
   */
  header: string;
  /**
   * For attachments, which images load without headers. The page never puts it in an address:
   * each `/file/` address carries a key for that one file, made from this secret's hash, so a copied
   * image address opens that image only.
   */
  file: string;
}

/**
 * What a sign-in the server made itself carries with its code (docs/markdown-reader-step3-plan.md,
 * Showing it in the browser): the place the page lands on, built by the server, and the browser it
 * opened, by its name in the server's own list. Never anything a caller sent.
 */
export interface CodeFor {
  landing?: string;
  browser?: string;
  /**
   * The server's own name for one show, so the tab this link opens is known when it speaks, never
   * a tab the user opened meanwhile (docs/dock-steps4-6-plan.md, 4.4, Codex's second recheck).
   */
  mark?: string;
}

/** A show's mark as the server makes it and a page repeats it: nothing else is kept or believed. */
export const SHOW_MARK = /^[A-Za-z0-9_-]{16,64}$/;

/** A code waiting to be swapped: a browser's link, or the window copy's (`window`: its generation). */
type Kept = { expires: number; window?: number } & CodeFor;

/** A browser's name as the session's row may hold it: a short plain word, nothing else. */
const BROWSER_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Signing the browser in. `pompom serve` and `pompom open` make a one-time code and open the
 * browser with it; the browser swaps it for its credentials. Only hashes are kept, in Pompom's
 * records, so a session survives a restart without a secret ever being written down.
 */
export class Sessions {
  readonly #records: Records;
  readonly #codes = new Map<string, Kept>();
  /** The session each window code made, by code: the last few only. */
  readonly #madeFrom = new Map<string, string>();
  /** The window copy's generation now live, whose window code may still be redeemed. */
  #liveGeneration: number | undefined;
  readonly #now: () => number;

  constructor(records: Records, now: () => number = Date.now) {
    this.#records = records;
    this.#now = now;
    records.db.exec(`
      create table if not exists browser_sessions (
        cookie_hash text primary key,
        header_hash text not null,
        file_hash text not null,
        created integer not null,
        last_used integer not null
      );
    `);
    // The browser a session was opened in (step 3), added to rows made before it.
    const columns = records.db.prepare("pragma table_info(browser_sessions)").all() as {
      name: string;
    }[];
    if (!columns.some((c) => c.name === "browser"))
      records.db.exec("alter table browser_sessions add column browser text");
    // When a tab of this session last said it is Pompom installed as an app (11 November 2026),
    // so `pompom` can open that window again once it is closed, signed in already.
    if (!columns.some((c) => c.name === "app_seen"))
      records.db.exec("alter table browser_sessions add column app_seen integer");
    // A window session (the Dock app's window copy, dock-step2-plan 2.5) and the copy's generation.
    if (!columns.some((c) => c.name === "kind"))
      records.db.exec("alter table browser_sessions add column kind text");
    if (!columns.some((c) => c.name === "generation"))
      records.db.exec("alter table browser_sessions add column generation integer");
    // When a window session was known to be in the window (its sign-in answered, or the window
    // used it), kept in the row so a server that adopts the copy after a crash knows it too (2.8).
    if (!columns.some((c) => c.name === "confirmed"))
      records.db.exec("alter table browser_sessions add column confirmed integer");
  }

  /** A tab of this session said it is Pompom's app window. */
  sawApp(id: string): void {
    this.#records.db
      .prepare("update browser_sessions set app_seen = ? where cookie_hash = ?")
      .run(this.#now(), id);
  }

  /** Pompom's app window no longer to be trusted as signed in (it connected signed out). */
  forgetApp(): void {
    this.#records.db.prepare("update browser_sessions set app_seen = null").run();
  }

  /**
   * Whether Pompom's app window was signed in, in a session still current: the app keeps its
   * browser's cookies, so opening it again arrives signed in. Any such session (Codex: the newest
   * one run out must not hide another still current); a wrong guess costs one wait, then the app
   * is forgotten (`forgetApp`).
   */
  appSignedIn(): boolean {
    return (
      this.#records.db
        .prepare(
          "select 1 from browser_sessions where app_seen is not null and last_used > ? limit 1",
        )
        .get(this.#now() - SESSION_LIFE_MS) !== undefined
    );
  }

  /**
   * The browser of the newest current session whose tab said it is Pompom's app window, by name,
   * when the server opened it (`browserOf`): the installed app to try first (Codex). As with
   * `browserOf`, the caller looks the name up among this computer's own browsers.
   */
  appBrowser(): string | undefined {
    const row = this.#records.db
      .prepare(
        "select browser from browser_sessions where app_seen is not null and last_used > ? and browser is not null order by app_seen desc limit 1",
      )
      .get(this.#now() - SESSION_LIFE_MS) as { browser: string | null } | undefined;
    const name = row?.browser;
    return typeof name === "string" && BROWSER_NAME.test(name) ? name : undefined;
  }

  /**
   * A code that signs one browser in, once, within two minutes, carrying where the page lands and
   * which browser it was opened in, when the server says so.
   */
  newCode(o: CodeFor = {}): string {
    const now = this.#now();
    this.#dropExpired(now);
    const code = token();
    this.#codes.set(code, {
      expires: now + CODE_LIFE_MS,
      ...(o.landing !== undefined ? { landing: o.landing } : {}),
      ...(o.browser !== undefined && BROWSER_NAME.test(o.browser) ? { browser: o.browser } : {}),
      ...(o.mark !== undefined && SHOW_MARK.test(o.mark) ? { mark: o.mark } : {}),
    });
    return code;
  }

  #dropExpired(now: number): void {
    for (const [code, kept] of this.#codes) if (kept.expires <= now) this.#codes.delete(code);
  }

  /**
   * The window copy of `generation` is the one live now (attached and found genuine): its window
   * codes may be redeemed. Any other generation's are not.
   */
  setLiveGeneration(generation: number): void {
    this.#liveGeneration = generation;
  }

  /**
   * A code for the window copy of `generation`'s first window: once, within 10 seconds, only in a
   * request body. It cancels the previous unused window code, never a browser's link in flight.
   */
  newWindowCode(generation: number): string {
    const now = this.#now();
    this.#dropExpired(now);
    for (const [code, kept] of this.#codes) if (kept.window !== undefined) this.#codes.delete(code);
    const code = token();
    this.#codes.set(code, { expires: now + WINDOW_CODE_LIFE_MS, window: generation });
    return code;
  }

  /**
   * A copy's generation ended (Quit, a lost channel, replacement, retirement): its pending codes go
   * at once and its window sessions end. The ended sessions' ids, so their feeds can be closed.
   */
  endGeneration(generation: number): string[] {
    for (const [code, kept] of this.#codes)
      if (kept.window === generation) this.#codes.delete(code);
    if (this.#liveGeneration === generation) this.#liveGeneration = undefined;
    return this.#endWhere("kind = 'window' and generation = ?", generation);
  }

  /**
   * The session a window code made, if it made one and it is current: so a sign-in is judged by
   * its own code, never by another attempt's session (2.5, Codex).
   */
  windowSessionFrom(code: string): string | undefined {
    const id = this.#madeFrom.get(code);
    return id !== undefined && this.current(id) ? id : undefined;
  }

  /**
   * The session a window code made ended, and no other: a sign-in that redeemed its code but did not
   * finish in the window (2.5, Codex). Its id, so its feeds can be closed.
   */
  endWindowSessionFrom(code: string): string[] {
    const id = this.#madeFrom.get(code);
    this.#madeFrom.delete(code);
    return id !== undefined && this.end(id) ? [id] : [];
  }

  /**
   * The window sessions of `generation` ended, and its codes not yet redeemed (Codex recheck: a
   * sign-in under way must not make a session after the loss), while that copy stays live: its
   * page was signed out under it (its cookie went with WebKit's network process), and it is signed
   * in again over its pipe with a new code (docs/dock-step3-plan.md, 3.9). The ended ids.
   */
  endWindowSessionsOf(generation: number): string[] {
    for (const [code, kept] of this.#codes)
      if (kept.window === generation) this.#codes.delete(code);
    return this.#endWhere("kind = 'window' and generation = ?", generation);
  }

  /**
   * Every window session ended (at a start, when no copy can come back for them), or every one but
   * the generation of the copy that came back (2.6).
   */
  endWindowSessions(except?: number): string[] {
    return except === undefined
      ? this.#endWhere("kind = 'window'")
      : this.#endWhere("kind = 'window' and generation is not ?", except);
  }

  /**
   * Whether a window session of `generation` is current and known to be in the window. A session
   * whose sign-in was never answered (the server ended between the code's exchange and the
   * window's answer, so the window may never have had the cookie) is not, until the window uses it:
   * the next show signs in afresh rather than showing a window signed out (Fable, 2.8).
   */
  hasWindowSession(generation: number): boolean {
    return (
      this.#records.db
        .prepare(
          "select 1 from browser_sessions where kind = 'window' and generation = ? and last_used > ? and confirmed is not null limit 1",
        )
        .get(generation, this.#now() - SESSION_LIFE_MS) !== undefined
    );
  }

  /** The window said it signed in with the session code `code` made: it is in the window (2.8). */
  confirmWindowSessionFrom(code: string): void {
    const id = this.#madeFrom.get(code);
    if (id !== undefined) this.#confirm(id);
  }

  #confirm(id: string): void {
    this.#records.db
      .prepare(
        "update browser_sessions set confirmed = ? where cookie_hash = ? and kind = 'window' and confirmed is null",
      )
      .run(this.#now(), id);
  }

  /** Whether session `id` is a window copy's (2.5). */
  isWindow(id: string): boolean {
    return (
      this.#records.db
        .prepare("select 1 from browser_sessions where cookie_hash = ? and kind = 'window'")
        .get(id) !== undefined
    );
  }

  /** Ends one session at once; whether it was there. The caller closes its feeds. */
  end(id: string): boolean {
    return (
      this.#records.db.prepare("delete from browser_sessions where cookie_hash = ?").run(id)
        .changes > 0
    );
  }

  #endWhere(where: string, ...args: unknown[]): string[] {
    const ids = (
      this.#records.db
        .prepare(`select cookie_hash from browser_sessions where ${where}`)
        .all(...args) as { cookie_hash: string }[]
    ).map((r) => r.cookie_hash);
    this.#records.db.prepare(`delete from browser_sessions where ${where}`).run(...args);
    return ids;
  }

  /**
   * Swap a code for a session's credentials, and the place to land if the code carried one; or
   * undefined if it is unknown, used or expired. A window code only from a request body (`body`),
   * and only while its generation is live; tried in an address, it is used up and refused.
   */
  exchange(
    code: string,
    o: { body?: boolean } = {},
  ): (Credentials & { landing?: string; mark?: string; window?: true }) | undefined {
    const now = this.#now();
    let found: string | undefined;
    for (const known of this.#codes.keys()) if (sameText(known, code)) found = known;
    if (!found) return undefined;
    const kept = this.#codes.get(found) as Kept;
    this.#codes.delete(found);
    if (kept.expires <= now) return undefined;
    if (kept.window !== undefined && (!o.body || kept.window !== this.#liveGeneration))
      return undefined;
    const c: Credentials = { cookie: token(), header: token(), file: token() };
    this.#records.db
      .prepare(
        "insert into browser_sessions (cookie_hash, header_hash, file_hash, created, last_used, browser, kind, generation) values (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        hashOf(c.cookie),
        hashOf(c.header),
        hashOf(c.file),
        now,
        now,
        kept.browser ?? null,
        kept.window !== undefined ? "window" : null,
        kept.window ?? null,
      );
    if (kept.window !== undefined) {
      this.#madeFrom.set(found, hashOf(c.cookie));
      // Window codes come one at a time, so a handful is plenty.
      for (const old of this.#madeFrom.keys()) {
        if (this.#madeFrom.size <= 8) break;
        this.#madeFrom.delete(old);
      }
    }
    return {
      ...c,
      ...(kept.landing !== undefined ? { landing: kept.landing } : {}),
      ...(kept.mark !== undefined ? { mark: kept.mark } : {}),
      ...(kept.window !== undefined ? { window: true as const } : {}),
    };
  }

  /**
   * The browser a session was opened in, by name, if the server opened it. Any program running as
   * this user can write the cache, so the caller still looks the name up in its own list before
   * starting anything (docs/markdown-reader-step3-plan.md); a value that is not a plain name is
   * never returned.
   */
  browserOf(id: string): string | undefined {
    const row = this.#records.db
      .prepare("select browser from browser_sessions where cookie_hash = ?")
      .get(id) as { browser: string | null } | undefined;
    const name = row?.browser;
    return typeof name === "string" && BROWSER_NAME.test(name) ? name : undefined;
  }

  /**
   * The session these parts belong to, or undefined. Both parts must match one session: the cookie,
   * and either the header (for requests and the change feed) or, for an attachment, that file's key.
   */
  check(
    cookie: string | undefined,
    second: string | undefined,
    kind: "header" | "file",
    path = "",
  ): string | undefined {
    if (!cookie || !second || cookie.length > 100 || second.length > 100) return undefined;
    const now = this.#now();
    const id = hashOf(cookie);
    const row = this.#records.db
      .prepare(
        "select header_hash, file_hash, last_used, kind, confirmed from browser_sessions where cookie_hash = ?",
      )
      .get(id) as
      | {
          header_hash: string;
          file_hash: string;
          last_used: number;
          kind: string | null;
          confirmed: number | null;
        }
      | undefined;
    if (!row) return undefined;
    if (row.last_used + SESSION_LIFE_MS <= now) {
      this.#records.db.prepare("delete from browser_sessions where cookie_hash = ?").run(id);
      return undefined;
    }
    const expected = kind === "header" ? row.header_hash : fileKey(row.file_hash, path);
    if (!sameText(expected, kind === "header" ? hashOf(second) : second)) return undefined;
    // A window session used is one the window holds (2.8).
    if (row.kind === "window" && row.confirmed === null) this.#confirm(id);
    // Written at most once an hour, so reading notes does not keep writing the records.
    if (now - row.last_used > 60 * 60 * 1000)
      this.#records.db
        .prepare("update browser_sessions set last_used = ? where cookie_hash = ?")
        .run(now, id);
    return id;
  }

  /** Whether a session found by `check` is still current, without counting as use. */
  current(id: string): boolean {
    const row = this.#records.db
      .prepare("select last_used from browser_sessions where cookie_hash = ?")
      .get(id) as { last_used: number } | undefined;
    return !!row && row.last_used + SESSION_LIFE_MS > this.#now();
  }

  /** Sign out every browser that signed in before a moment (the move to HTTPS). Returns how many. */
  cancelBefore(before: number): number {
    for (const code of this.#codes.keys()) this.#codes.delete(code);
    return this.#records.db.prepare("delete from browser_sessions where created < ?").run(before)
      .changes;
  }

  /** Sign every browser out. */
  clear(): void {
    this.#records.db.exec("delete from browser_sessions");
    this.#codes.clear();
  }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The value of one cookie in a Cookie header. */
export function cookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * One file's key: an HMAC of its vault path, keyed with the hash of the session's file secret.
 * The page makes the same key with Web Crypto from the secret it holds.
 */
export function fileKey(fileSecretHash: string, path: string): string {
  return createHmac("sha256", fileSecretHash).update(path).digest("base64url");
}

export const sha256Hex = hashOf;
