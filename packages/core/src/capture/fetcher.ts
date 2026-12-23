// The guarded fetcher (docs/capture-plan.md, section 12; docs/preview-additions-plan.md, section 2
// and appendix A): the one way Pompom fetches a page or a picture you asked it to clip. Only `http`
// and `https`, on ports 80 and 443 or the address's own above 1023, with no user name or password;
// the name is looked up and every address checked (never this Mac, the local network or a special
// range), then the connection is made to the address checked, the name kept for the certificate;
// every redirect checked the same way, at most 5; no proxy, no reused connection, no cookies, no
// stored credentials, no referrer; within its time and size limits, decompressed sizes counted; at
// most 4 fetches at once across Pompom; one retry for a connection dropped before an answer.
//
// It carries only an address you chose, or a page's picture addresses: never text from your notes.
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { type OutboundKind, recordOutbound } from "../outbound/log.ts";
import { type Interfaces, normal, onOwnNetwork, ownAddresses, publicAddress } from "./address.ts";

/** Why a fetch did not give a page, in words for the card. */
export class FetchRefused extends Error {
  readonly reason:
    | "address"
    | "blocked"
    | "signin"
    | "too-large"
    | "slow"
    | "not-found"
    | "wait"
    | "network";
  constructor(reason: FetchRefused["reason"], message: string) {
    super(message);
    this.name = "FetchRefused";
    this.reason = reason;
  }
}

/** What came back: the address it ended at, its type and its bytes, decompressed. */
export interface Fetched {
  url: string;
  /** Every address on the way, the first included: each is judged for a secret it may carry. */
  chain: string[];
  status: number;
  type: string;
  body: Buffer;
}

/** The limits of section 12. */
/** Use page title: the start of a page, soon, and never a clip's whole budget. */
// 1 MB, not 512 KB: YouTube's head holds about 780 KB of script before its title (the gate, 10
// November 2026). A page still stops at the end of its head.
export const TITLE_LIMITS = { requests: 8, bytes: 1024 * 1024, ms: 8_000 } as const;

/** A site's icon, after the title has answered: its own small budget (section 4.2, step 5). */
export const ICON_LIMITS = { requests: 3, bytes: 256 * 1024, ms: 4_000 } as const;

export const LIMITS = {
  pageBytes: 10 * 1024 * 1024,
  pictureBytes: 5 * 1024 * 1024,
  requestMs: 15_000,
  clipRequests: 40,
  clipBytes: 30 * 1024 * 1024,
  clipMs: 60_000,
  redirects: 5,
  atOnce: 4,
} as const;

/** How a name is looked up; tests give their own, never the program's code. */
export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

/** What a fetcher may be built with: by default the system's lookup and the public-address rule. */
export interface FetcherOptions {
  /** Where this clip's calls are recorded, and as what (docs/outbound-log-plan.md). Required. */
  log: { dir: string; kind: OutboundKind };
  resolve?: Resolve;
  /** Whether an address may be connected to. Tests let their own local server through, nothing else. */
  allowed?: (address: string) => boolean;
  /** This Mac's own addresses, read when the clip starts. */
  own?: Set<string>;
  /** This computer's interfaces, read at every connection: every network on them is refused. */
  interfaces?: Interfaces;
  /** Use page title's or its icon's smaller budget, in place of a clip's. */
  budget?: "title" | "icon";
  /** Ties these requests to others in the log, as one press of a button. */
  group?: string;
  /** Asked before every request that leaves; throws to stop the fetch. */
  gate?: () => void;
}

let running = 0;
const waiting: (() => void)[] = [];
/**
 * Runs `work` once one of the four places is free, or refuses when the deadline comes first. A
 * place given up goes straight to the next in line, so no fifth fetch slips in between (Claude
 * review).
 */
async function turn<T>(work: () => Promise<T>, deadline: number, stop?: AbortSignal): Promise<T> {
  if (running < LIMITS.atOnce) running++;
  else
    await new Promise<void>((resolve, reject) => {
      const leave = (why: FetchRefused) => {
        clearTimeout(timer);
        stop?.removeEventListener("abort", stopped);
        const i = waiting.indexOf(go);
        if (i >= 0) waiting.splice(i, 1);
        reject(why);
      };
      const go = () => {
        clearTimeout(timer);
        stop?.removeEventListener("abort", stopped);
        resolve();
      };
      // Stop leaves the line at once, as the deadline does (Codex recheck).
      const stopped = () => leave(new FetchRefused("network", "Stopped."));
      const timer = setTimeout(
        () => leave(new FetchRefused("slow", "This page took too long to fetch.")),
        Math.max(0, deadline - Date.now()),
      );
      stop?.addEventListener("abort", stopped, { once: true });
      waiting.push(go);
    });
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** Whether an address may be fetched at all, before its name is looked up. */
export function fetchable(url: URL): string | null {
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "Only web addresses are clipped.";
  if (url.username || url.password)
    return "An address with a name or password in it is not fetched.";
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (port !== 80 && port !== 443 && port <= 1023)
    return "That port is not one Pompom fetches from.";
  return null;
}

/**
 * One clip's fetching: its page and its pictures share one budget of requests, bytes and time
 * (40 requests, 30 MB and 60 seconds), and this Mac's own addresses as read when the clip began.
 */
export class Clip {
  readonly #resolve: Resolve;
  readonly #allowed: (address: string) => boolean;
  readonly #own: Set<string>;
  readonly #interfaces: Interfaces | undefined;
  readonly #log: FetcherOptions["log"];
  /** What ties this clip's requests together in the log: one row per clip and site. */
  readonly #group: string;
  readonly #gate: (() => void) | undefined;
  readonly #most: { requests: number; bytes: number; ms: number };
  #requests = 0;
  #bytes = 0;
  readonly #deadline: number;
  readonly #stop = new AbortController();

  constructor(o: FetcherOptions) {
    this.#log = o.log;
    this.#group = o.group ?? randomBytes(8).toString("hex");
    this.#gate = o.gate;
    this.#most =
      o.budget === "title"
        ? TITLE_LIMITS
        : o.budget === "icon"
          ? ICON_LIMITS
          : { requests: LIMITS.clipRequests, bytes: LIMITS.clipBytes, ms: LIMITS.clipMs };
    this.#resolve = o.resolve ?? ((host) => dnsLookup(host, { all: true, verbatim: true }));
    this.#allowed = o.allowed ?? publicAddress;
    this.#own = o.own ?? ownAddresses();
    this.#interfaces = o.interfaces;
    this.#deadline = Date.now() + this.#most.ms;
  }

  /** Stops every fetch of this clip now (Let go, or leaving the card). */
  stop() {
    this.#stop.abort();
  }

  /** The page at an address, HTML or not, within the page limit. */
  page(url: string): Promise<Fetched> {
    return this.#fetch(url, LIMITS.pageBytes, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1");
  }

  /** The start of a page, for its title: up to the end of its head, never more than the budget. */
  start(url: string): Promise<Fetched> {
    return this.#fetch(
      url,
      TITLE_LIMITS.bytes,
      "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      true,
    );
  }

  /** One of the page's pictures, within the picture limit. */
  picture(url: string): Promise<Fetched> {
    return this.#fetch(url, LIMITS.pictureBytes, "image/png,image/jpeg,image/gif,image/webp");
  }

  /** A site's icon, up to the most an icon may be. */
  icon(url: string, most: number): Promise<Fetched> {
    return this.#fetch(
      url,
      most,
      "image/png,image/x-icon,image/vnd.microsoft.icon,image/jpeg,image/gif,image/webp",
    );
  }

  async #fetch(first: string, most: number, accept: string, start = false): Promise<Fetched> {
    let at: URL;
    try {
      at = new URL(first);
    } catch {
      throw new FetchRefused("address", "That is not a web address.");
    }
    const chain: string[] = [];
    for (let hop = 0; hop <= LIMITS.redirects; hop++) {
      chain.push(at.toString());
      const why = fetchable(at);
      if (why) throw new FetchRefused("address", why);
      const got = await this.#once(at, most, accept, start);
      if (got.redirect) {
        if (hop === LIMITS.redirects)
          throw new FetchRefused("blocked", "This page sent Pompom on too many times.");
        at = got.redirect;
        continue;
      }
      return { url: at.toString(), chain, status: got.status, type: got.type, body: got.body };
    }
    throw new FetchRefused("blocked", "This page sent Pompom on too many times.");
  }

  /** Why an address may not be fetched, in words for the card. */
  #refused(name: string, address: string): FetchRefused {
    return new FetchRefused(
      "address",
      onOwnNetwork(address, this.#interfaces)
        ? `${name} is on this computer's own network.`
        : `${name} is not on the public internet.`,
    );
  }

  #mayConnect(address: string): boolean {
    return (
      this.#allowed(address) &&
      !this.#own.has(normal(address)) &&
      !onOwnNetwork(address, this.#interfaces)
    );
  }

  /** One request, retried once if the connection dropped before any answer. */
  async #once(
    at: URL,
    most: number,
    accept: string,
    start: boolean,
  ): Promise<{ redirect?: URL; status: number; type: string; body: Buffer }> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#request(at, most, accept, start);
      } catch (e) {
        if (attempt === 0 && (e as { dropped?: boolean }).dropped) continue;
        throw e;
      }
    }
  }

  async #request(
    at: URL,
    most: number,
    accept: string,
    start: boolean,
  ): Promise<{ redirect?: URL; status: number; type: string; body: Buffer }> {
    if (this.#stop.signal.aborted) throw new FetchRefused("network", "Stopped.");
    this.#gate?.();
    // A name in brackets is an IPv6 address written directly; it is checked like a looked-up one.
    const host = at.hostname.replace(/^\[|\]$/g, "");
    // A local number goes nowhere, not even to a resolver, so it is refused here and not recorded.
    if (isIP(host) && !this.#mayConnect(host)) throw this.#refused(at.hostname, host);
    if (++this.#requests > this.#most.requests)
      throw new FetchRefused("too-large", "This page asks for too much to clip.");
    // One time for this request, look-up, wait for a place and body together (Codex recheck).
    const deadline = Math.min(this.#deadline, Date.now() + LIMITS.requestMs);
    const left = deadline - Date.now();
    if (left <= 0) throw new FetchRefused("slow", "This page took too long to fetch.");
    // Before the look-up, each attempt: looking up a name already tells a resolver something.
    recordOutbound(this.#log.dir, {
      kind: this.#log.kind,
      site: at.hostname,
      group: this.#group,
    });
    // The look-up within the same time, and stopped with the clip (Codex review).
    const found = await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new FetchRefused("slow", `${at.hostname} took too long to find.`)),
        left,
      );
      const stopped = () => reject(new FetchRefused("network", "Stopped."));
      this.#stop.signal.addEventListener("abort", stopped, { once: true });
      this.#resolve(host)
        .catch(() => [])
        .then(resolve, () => resolve([]))
        .finally(() => {
          clearTimeout(timer);
          this.#stop.signal.removeEventListener("abort", stopped);
        });
    });
    if (!found.length) throw new FetchRefused("network", `${at.hostname} could not be found.`);
    // Every address the name has must be fetchable: a name with one private address among public
    // ones is refused whole, so no later lookup can pick the private one.
    for (const a of found)
      if (!this.#mayConnect(a.address)) throw this.#refused(at.hostname, a.address);
    const pinned = found[0] as { address: string; family: number };
    return turn(
      () =>
        new Promise((resolve, reject) => {
          // Asked again: the wait for a place can be long enough for a note to become private.
          try {
            this.#gate?.();
          } catch (e) {
            return reject(e);
          }
          // And the networks this computer is on: one joined during the wait counts (S3).
          if (!this.#mayConnect(pinned.address))
            return reject(this.#refused(at.hostname, pinned.address));
          // What is left now, after the look-up and any wait for a place.
          const left = deadline - Date.now();
          if (left <= 0)
            return reject(new FetchRefused("slow", "This page took too long to fetch."));
          const lookup: LookupFunction = (_h, opts, cb) =>
            (opts as { all?: boolean })?.all
              ? (cb as (e: null, a: { address: string; family: number }[]) => void)(null, [pinned])
              : cb(null, pinned.address, pinned.family);
          const send = at.protocol === "https:" ? httpsRequest : httpRequest;
          let answered = false;
          const req = send(
            at,
            {
              method: "GET",
              // A connection of its own, never one kept for another address.
              agent: false,
              lookup,
              servername: at.protocol === "https:" ? at.hostname : undefined,
              headers: {
                accept,
                "accept-encoding": "gzip, deflate, br",
                "accept-language": "en, zh;q=0.8, *;q=0.5",
                "user-agent": "Mozilla/5.0 (compatible; Pompom clipper)",
              },
              signal: this.#stop.signal,
              timeout: Math.min(LIMITS.requestMs, left),
            },
            (res) => {
              answered = true;
              this.#read(res, at, most, start)
                .then(resolve, reject)
                .finally(() => clearTimeout(timer));
            },
          );
          // The whole request within its time, body included, not only each silence in it.
          const timer = setTimeout(
            () => req.destroy(new FetchRefused("slow", "This page took too long to fetch.")),
            Math.min(LIMITS.requestMs, left),
          );
          req.on("timeout", () =>
            req.destroy(new FetchRefused("slow", "This page took too long.")),
          );
          req.on("error", (e) => {
            clearTimeout(timer);
            if (e instanceof FetchRefused) return reject(e);
            const err = new FetchRefused("network", `${at.hostname} could not be reached.`);
            if (!answered && /ECONNRESET|EPIPE|socket hang up/i.test(String(e)))
              (err as FetchRefused & { dropped?: boolean }).dropped = true;
            reject(err);
          });
          req.end();
        }),
      deadline,
      this.#stop.signal,
    );
  }

  async #read(
    res: IncomingMessage,
    at: URL,
    most: number,
    start: boolean,
  ): Promise<{ redirect?: URL; status: number; type: string; body: Buffer }> {
    const status = res.statusCode ?? 0;
    const type = String(res.headers["content-type"] ?? "").toLowerCase();
    if (status >= 300 && status < 400) {
      res.destroy();
      const to = res.headers.location;
      if (!to) throw new FetchRefused("blocked", "This page sent Pompom on to nowhere.");
      let next: URL;
      try {
        next = new URL(to, at);
      } catch {
        throw new FetchRefused("blocked", "This page sent Pompom on to an address it cannot read.");
      }
      return { redirect: next, status, type, body: Buffer.alloc(0) };
    }
    if (status !== 200) {
      res.destroy();
      if (status === 401 || status === 407)
        throw new FetchRefused("signin", "This page asks you to sign in.");
      if (status === 404 || status === 410)
        throw new FetchRefused("not-found", "This page is not there.");
      // Too many requests, or busy: the site has not refused Pompom, only asked it to wait, and Pompom
      // never changes its name to get past it (docs/link-titles-plan.md, "Asked to wait", 17 November 2026).
      if (status === 429 || status === 503)
        throw new FetchRefused("wait", "This site asked Pompom to wait. Try again in a minute.");
      throw new FetchRefused("blocked", "This site did not let Pompom read the page.");
    }
    const declared = Number(res.headers["content-length"] ?? "0");
    // The start of a page is read whatever the page's size.
    if (!start && declared > most) {
      res.destroy();
      throw new FetchRefused("too-large", "This page is too large to clip.");
    }
    // Decompressed as it comes, the bytes counted after, so a small bomb cannot grow past the limit.
    const coding = String(res.headers["content-encoding"] ?? "").toLowerCase();
    // `pipeline`, not `pipe`: a connection cut off before its end ends the decoder too, with an error the
    // read below meets. With `pipe` the read waited for ever and kept its place, and four such replies
    // stopped every clip and page title until Pompom started again.
    const ended = () => {};
    // What came over the line, the bytes after a compressed part among them: counted from the first one,
    // since those can come in the same piece as the part itself (Codex review, 12 December 2026).
    let came = 0;
    const arrived = (chunk: Buffer) => {
      came += chunk.length;
      // Stopped here too: a compressed part can go on for ever and open to nothing (Claude's review).
      if (came > most) res.destroy();
    };
    if (!start && /^(x-gzip|gzip|deflate|br)$/.test(coding)) res.on("data", arrived);
    const stream =
      coding === "gzip" || coding === "x-gzip"
        ? pipeline(res, createGunzip(), ended)
        : coding === "deflate"
          ? pipeline(res, createInflate(), ended)
          : coding === "br"
            ? pipeline(res, createBrotliDecompress(), ended)
            : res;
    const parts: Buffer[] = [];
    let size = 0;
    // Where the page's head really ends, read from its start as it comes.
    const head = new HeadWatch();
    // A head that ended with no title in it: some pages (YouTube's playlists) write their <title>
    // in the body, about 830 KB in, so reading goes on, within the limit (16 November 2026).
    let headDone = false;
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        if (start) {
          const piece = chunk.subarray(0, most - size);
          parts.push(piece);
          size += piece.length;
          if (size >= most) break;
          const lower = piece.toString("latin1").toLowerCase();
          // A head with its title ends the read as before; one without reads on to the limit, and
          // the parser finds the body's own title, not a picture's or a script's (Claude review).
          // The head's own <title>, as the page is read: never one inside a script or a comment, and
          // however the pieces split it (Codex review, 16 November 2026).
          if (!headDone && head.feed(lower)) {
            headDone = true;
            if (head.titled) break;
          }
          continue;
        }
        size += chunk.length;
        this.#bytes += chunk.length;
        if (size > most || came > most || this.#bytes > this.#most.bytes) {
          res.destroy();
          throw new FetchRefused("too-large", "This page is too large to clip.");
        }
        parts.push(chunk);
      }
      // A decoder can be done before the reply is: the compressed part ended and more was sent, or its
      // last bytes are still to come. Whole only once the reply is too, within the same time and size
      // (Codex review, 12 December 2026).
      if (!start && stream !== res) {
        // For the clip too: what came beyond the page's own bytes is charged to it below.
        const tooMuch = () =>
          came > most || this.#bytes + Math.max(0, came - size) > this.#most.bytes;
        res.off("data", arrived);
        if (!res.readableEnded && !res.destroyed) {
          res.unpipe();
          for await (const chunk of res as AsyncIterable<Buffer>) {
            came += chunk.length;
            if (tooMuch()) break;
          }
        }
        if (tooMuch()) throw new FetchRefused("too-large", "This page is too large to clip.");
        if (!res.complete) throw new Error("cut off");
      }
    } catch (e) {
      // The connection and its decoder both closed, so nothing outlives its place (Codex review).
      res.destroy();
      if (stream !== res) (stream as { destroy(): void }).destroy();
      if (e instanceof FetchRefused) throw e;
      if (came > most) throw new FetchRefused("too-large", "This page is too large to clip.");
      throw new FetchRefused("network", "This page stopped coming before its end.");
    } finally {
      // Charged to the clip whatever came of the page, so refused ones cannot go on for nothing.
      this.#bytes += Math.max(0, came - size);
    }
    // Enough was read: the rest of the page is not fetched, and nothing of a whole one stays open.
    if (start || stream !== res) {
      res.destroy();
      if (stream !== res) (stream as { destroy(): void }).destroy();
    }
    return { status, type, body: Buffer.concat(parts) };
  }
}

/** Tracking parameters taken off an address before it is fetched or kept. */
const TRACKING =
  /^(utm_[a-z_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|mkt_tok|ref_src|spm|share_source|share_medium)$/i;

/** The address with its known tracking parameters taken off, everything else as it was. */
export function withoutTracking(url: string): string {
  const u = new URL(url);
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  return u.toString();
}

/**
 * Why an address may carry a secret, so its clip defaults to Keep private (appendix A), as a
 * reason's code: a query string or a fragment left once tracking is gone, or a long random path
 * segment. Null if none.
 */
export function addressKey(
  url: string,
): "address-query" | "address-fragment" | "address-key" | null {
  const u = new URL(withoutTracking(url));
  if (u.search) return "address-query";
  if (u.hash && u.hash.length > 1) return "address-fragment";
  for (const raw of u.pathname.split("/")) {
    // Its words, not their percent codes: 仓鼠 is %E4%BB%93%E9%BC%A0, which looks random.
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      // Not valid percent codes: judged as written.
    }
    // A UUID, with or without its hyphens.
    if (/[0-9a-f]{32}/i.test(segment.replace(/-/g, "")) && /[0-9]/.test(segment))
      return "address-key";
    // A long run of letters and digits mixed, as a key is, not a slug's words.
    for (const piece of segment.split(/[-_.~]/)) {
      const digits = piece.replace(/[^0-9]/g, "").length;
      const letters = piece.replace(/[^a-zA-Z]/g, "").length;
      if (piece.length >= 16 && digits >= 2 && letters >= 2) return "address-key";
    }
  }
  return null;
}

/** An address's reasons in words, as the card says them. */
export const ADDRESS_WORDS = {
  "address-query": "Its address has a query, which can hold a private link's key",
  "address-fragment": "Its address has a part after #, which can hold a key",
  "address-key": "Its address has a long random part, which can be a private link's key",
} as const;

/** Why an address may carry a private link's key, in words; null when it seems not to. */
export function secretInAddress(url: string): string | null {
  const key = addressKey(url);
  return key ? ADDRESS_WORDS[key] : null;
}

/** Elements whose text is not markup: a `</head>` inside one is words, until its own end tag. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "noscript", "xmp"]);
/** The longest end tag waited for across two pieces: "</textarea" and the character after. */
const CLOSER_TAIL = 12;
/** Where a tag's scan stopped at a piece's end, so the next piece goes on from there. */
interface TagScan {
  at: number;
  quote: string;
  last: string;
}

/**
 * Scans a tag from `scan.at` for its `>` outside quoted attribute values: the index, or -1 with
 * `scan` left where it stopped, so a long tag cut into many pieces is still read once (Codex).
 */
function tagEnd(html: string, scan: TagScan): number {
  for (let i = scan.at; i < html.length; i++) {
    const c = html[i] as string;
    if (scan.quote) {
      if (c === scan.quote) scan.quote = "";
      continue;
    }
    if (c === ">") return i;
    if ((c === '"' || c === "'") && scan.last === "=") scan.quote = c;
    if (!/\s/.test(c)) scan.last = c;
  }
  scan.at = html.length;
  return -1;
}

/**
 * Where a page's head really ends, fed the page's start piece by piece in lower case: a `</head>`
 * end tag, not `</header` or `</heading`, and not one inside a script, a style, the title, a
 * comment or an attribute's quoted value (ultrareview, Codex review). Read as a browser's
 * tokeniser would, tag by tag; what is settled is dropped, so each piece is scanned about once
 * (Fable review).
 */
export class HeadWatch {
  /** Whether a <title> tag of the page's own, outside comments and scripts, came before the head's end. */
  titled = false;
  /** The part not yet settled. */
  #rest = "";
  /** Inside raw text or a comment: what ends it. */
  #closer: RegExp | null = null;
  /** A tag begun at the start of `#rest` and not yet ended. */
  #tag: TagScan | null = null;

  feed(piece: string): boolean {
    let html = this.#rest + piece;
    this.#rest = "";
    for (;;) {
      if (this.#closer) {
        this.#closer.lastIndex = 0;
        const m = this.#closer.exec(html);
        if (!m) {
          this.#rest = html.slice(Math.max(0, html.length - CLOSER_TAIL));
          return false;
        }
        html = html.slice(m.index + m[0].length);
        this.#closer = null;
        continue;
      }
      // A tag waiting for its end goes on where it stopped.
      const lt = this.#tag ? 0 : html.indexOf("<");
      if (lt < 0) return false;
      html = html.slice(lt);
      if (html.length < 4 && "<!--".startsWith(html)) {
        this.#rest = html;
        return false;
      }
      if (html.startsWith("<!--")) {
        const after = html.slice(4, 6);
        if (after === "" || after === "-") {
          this.#rest = html;
          return false;
        }
        // "<!-->" and "<!--->" end where they start, as browsers read them.
        if (after.startsWith(">")) html = html.slice(5);
        else if (after === "->") html = html.slice(6);
        else {
          html = html.slice(4);
          this.#closer = /--!?>/g;
        }
        continue;
      }
      // A tag's name runs to a space, a slash or its end, as a browser reads it (Codex recheck).
      const tag = /^<(\/?)([a-z][^\s/>]*)/.exec(html);
      if (!tag) {
        if (html === "<" || html === "</") {
          this.#rest = html;
          return false;
        }
        html = html.slice(1);
        continue;
      }
      this.#tag ??= { at: tag[0].length, quote: "", last: "" };
      const end = tagEnd(html, this.#tag);
      if (end < 0) {
        // The tag's name or attributes go on in the next piece; the page's size limit bounds it.
        this.#rest = html;
        return false;
      }
      this.#tag = null;
      const name = tag[2] as string;
      if (tag[1] === "/") {
        if (name === "head") return true;
      } else if (RAW_TEXT.has(name)) {
        if (name === "title") this.titled = true;
        this.#closer = new RegExp(`</${name}[\\s/>]`, "g");
      }
      html = html.slice(end + 1);
    }
  }
}

/** Whether a page's start, in lower case, holds the real end of its head (see `HeadWatch`). */
export function headEnded(html: string): boolean {
  return new HeadWatch().feed(html);
}
