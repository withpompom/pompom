// Calling a model (step 15). The one way Pompom's own cloud calls are made: the key is read first,
// then the boundary builds and checks the request for Pompom's cloud model and hands the exact bytes
// to the transport in the same step as its last check. Each call is in the call log from before it
// goes to how it ended, with the notes it included by path and hash, never their text.

import { platform } from "../platform/platform.ts";
import {
  BoundaryError,
  type Fields,
  type Receipt,
  type SourcedReads,
  send,
  type WarmSearches,
} from "../privacy/boundary.ts";
import type { SearchIndex } from "../search/store.ts";
import { readSettings } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { CallReceipt, Records } from "../write/records.ts";

/** The models Pompom may use, with Anthropic's list prices per million tokens (12 October 2026). */
export const MODELS = {
  "claude-sonnet-5-5": { name: "Claude Sonnet 5.5", input: 2, output: 10 },
  "claude-opus-5-5": { name: "Claude Opus 5.5", input: 4, output: 20 },
  "claude-haiku-5-5": { name: "Claude Haiku 5.5", input: 0.1, output: 0.5 },
  // Kept so a vault that chose it still works; Haiku 5.5 is newer and a tenth of the price.
  "claude-haiku-4-5-20251001": { name: "Claude Haiku 4.5", input: 1, output: 5 },
} as const;
export type ModelId = keyof typeof MODELS;

/** What each call is for, its model (Phase 1 decision 9) and how long its reply may be. */
export const PURPOSES = {
  check: { model: "claude-haiku-5-5", maxTokens: 10 },
  "ask.searches": { model: "claude-haiku-5-5", maxTokens: 300 },
  "ask.answer": { model: "claude-sonnet-5-5", maxTokens: 2000 },
  /** Ask with "Also what the model knows" on: the same model as an answer. */
  "ask.open": { model: "claude-sonnet-5-5", maxTokens: 2000 },
} as const satisfies Record<string, { model: ModelId; maxTokens: number }>;
export type Purpose = keyof typeof PURPOSES;

/** The model for a purpose: Ask's answers follow the vault's `ask_model` setting. */
export function modelFor(purpose: Purpose, vault: Vault): ModelId {
  if (purpose === "ask.answer" || purpose === "ask.open")
    return readSettings(vault).settings.ask_model;
  return PURPOSES[purpose].model;
}

/** Where the key is kept in the Keychain. */
export const KEY_ACCOUNT = "provider.anthropic";

/** A model's reply, as Pompom needs it. */
export interface ModelReply {
  text: string;
  tokensIn?: number;
  tokensOut?: number;
  stop: "finished" | "cut short" | "refused";
}

export type ProviderErrorKind =
  | "no_key"
  | "key_refused"
  | "out_of_credit"
  | "rate_limited"
  | "unavailable"
  | "unreachable"
  | "keychain_locked"
  | "timeout"
  | "failed";

const MESSAGES: Record<ProviderErrorKind, string> = {
  no_key: "No model key is set. Add one in Settings.",
  key_refused: "The model key was refused. Check it in Settings.",
  out_of_credit: "The model account is out of credit.",
  rate_limited: "Too many requests to the model just now. Try again in a minute.",
  unavailable: "The model service is unavailable just now. Try again later.",
  unreachable: "The model service could not be reached just now.",
  // Named for the system's store when made (ProviderError's constructor).
  keychain_locked: "The secrets store is locked, so the model key cannot be read.",
  timeout: "The model took too long to answer.",
  failed: "The call to the model did not work.",
};

/** The store holding the key is locked or did not answer, named as this system names it. */
function lockedMessage(): string {
  const name = platform().secretsName;
  const store = name.charAt(0).toUpperCase() + name.slice(1);
  return platform().system === "darwin"
    ? `${store} is locked, so the model key cannot be read.`
    : `${store} is locked or did not answer, so the model key cannot be read.`;
}

/** A failed call, with a fixed message only: never a subprocess's, the network's or the reply's own. */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  /** Whether the request may have been charged: "no" when the service answered with an error. */
  readonly charged: "no" | "unknown";
  constructor(kind: ProviderErrorKind, charged: "no" | "unknown" = "no") {
    super(kind === "keychain_locked" ? lockedMessage() : MESSAGES[kind]);
    this.name = "ProviderError";
    this.kind = kind;
    this.charged = charged;
  }
}

/**
 * Carries the bytes to the model. It must start the request at once, when called, and use the key
 * only for this request. Only `packages/ai` makes one.
 */
export interface ModelTransport {
  send(o: {
    purpose: Purpose;
    model: ModelId;
    maxTokens: number;
    bytes: Buffer;
    key: string;
    signal: AbortSignal;
    /** Made by `callModel` for this one call: a transport refuses a request without one. */
    ticket: object;
    /**
     * Given: the reply is read as it streams, each piece of its text handed here as it comes
     * (Ask's part L). The whole reply is still returned at the end.
     */
    onText?: (delta: string) => void;
  }): Promise<ModelReply>;
}

/** Tickets `callModel` made, each good for one request: only it can make them. */
const TICKETS = new WeakSet<object>();

/**
 * Whether a transport may send: true once for a ticket `callModel` made for the call it is
 * dispatching. Anything else, a forged object or a ticket used before, is refused.
 */
export function useTicket(ticket: unknown): boolean {
  if (typeof ticket !== "object" || ticket === null || !TICKETS.has(ticket)) return false;
  TICKETS.delete(ticket);
  return true;
}

/**
 * Thrown by a request's builder when there is nothing to send, such as Ask finding no passages: the
 * call is logged as not sent and this reaches the caller as it is.
 */
export class NothingToSend extends Error {
  constructor() {
    super("Nothing to send.");
    this.name = "NothingToSend";
  }
}

/** What reads the key: the Keychain, or a stand-in in tests. */
export interface KeyReader {
  get(account: string): Promise<string | null>;
}

/** Calls not yet sent stop when the key is removed; calls under way are aborted. */
let removals = 0;
/** While the key is being removed, no call starts or is sent. */
let removing = 0;
const active = new Set<AbortController>();

/**
 * The key is being removed: from this moment no call starts or is sent, and those under way are
 * aborted. Call `removed()` when the Keychain has answered, whether or not it worked.
 */
export function stopCalls(): void {
  removing++;
  removals++;
  for (const c of active) c.abort();
}

/** The removal begun by `stopCalls` is over. */
export function removed(): void {
  removing = Math.max(0, removing - 1);
}

/** The most passages, and the most characters of request, a call may carry. */
export const LIMITS = { passages: 30, requestChars: 60_000 };

/**
 * The cost of a call in whole millionths of a dollar: tokens × price per million tokens, rounded
 * up, so a cheap model's fraction of a millionth is never recorded as nothing.
 */
export function costMicro(model: ModelId, tokensIn: number, tokensOut: number): number {
  const p = MODELS[model];
  return Math.ceil(tokensIn * p.input + tokensOut * p.output - 1e-9);
}

const toCallReceipt = (r: Receipt): CallReceipt => ({
  items: r.items.map((i) => ({
    field: i.field,
    n: i.n,
    notes: [
      ...i.sources.map((s) => ({ path: s.path, hash: s.hash, ...(s.id ? { id: s.id } : {}) })),
      // History's notes too: its text came from them, so the log names them and forget finds them.
      ...(i.deps ?? []).map((d) => ({
        path: d.path,
        hash: d.hash ?? "",
        ...(d.id ? { id: d.id } : {}),
      })),
    ],
  })),
});

export interface CallResult {
  reply: ModelReply;
  receipt: Receipt;
  model: ModelId;
  costMicro?: number;
}

/** The user left while Ask was on its way: nothing was sent. */
export class AskCancelled extends Error {
  constructor() {
    super("Ask Pompom was stopped.");
    this.name = "AskCancelled";
  }
}

/**
 * Make one call. Errors come back as `ProviderError` (fixed messages) or `BoundaryError` (the
 * request was refused or held before anything was sent).
 */
export async function callModel(o: {
  purpose: Purpose;
  vault: Vault;
  index?: SearchIndex;
  keychain: KeyReader;
  transport: ModelTransport;
  records: Records;
  build: (reads: SourcedReads, attempt: number) => Fields;
  /**
   * A check of the caller's own, run in the same step as the boundary's last check, just before
   * the bytes are handed over: it throws to stop the call (Ask's quoted origin, which is in no
   * field's sources).
   */
  lastCheck?: () => void;
  /** Ask's searches, run ahead of the request (warmAskSearches). */
  warm?: WarmSearches;
  now?: number;
  /** The user left: nothing more goes, right up to the moment it would have. */
  signal?: AbortSignal | undefined;
  /** The reply's text as it streams, for Ask's answer that starts at once (part L). */
  onText?: (delta: string) => void;
}): Promise<CallResult> {
  const { maxTokens } = PURPOSES[o.purpose];
  const model = modelFor(o.purpose, o.vault);
  // A removal of the key from this moment on stops the call, even while the key is being read.
  if (removing) throw new ProviderError("no_key");
  const generation = removals;
  // Everything slow happens before the boundary's last check: the Keychain may ask to be unlocked.
  let key: string | null;
  try {
    key = await o.keychain.get(KEY_ACCOUNT);
  } catch {
    throw new ProviderError("keychain_locked");
  }
  if (!key) throw new ProviderError("no_key");
  const controller = new AbortController();
  // Written before the last check; if it cannot be written, nothing is sent.
  const id = o.records.callPreparing({ at: o.now ?? Date.now(), purpose: o.purpose, model });
  active.add(controller);
  let sent = false;
  let receipt: Receipt | undefined;
  try {
    const reply = await send({
      audience: { kind: "cloud-model" },
      vault: o.vault,
      ...(o.index ? { index: o.index } : {}),
      request: o.purpose,
      ...(o.warm ? { warm: o.warm } : {}),
      build: o.build,
      sink: (bytes, r) => {
        // The key was removed, or is being removed, since it was read: this call is not sent.
        if (generation !== removals || removing) throw new ProviderError("no_key");
        if (o.signal?.aborted) throw new AskCancelled();
        o.lastCheck?.();
        // Within the limits, before it counts as sent.
        if (r.items.filter((i) => i.field === "passages").length > LIMITS.passages)
          throw new ProviderError("failed");
        if (bytes.length > LIMITS.requestChars * 4) throw new ProviderError("failed");
        o.records.callSent(id, toCallReceipt(r));
        sent = true;
        receipt = r;
        const ticket = {};
        TICKETS.add(ticket);
        return o.transport.send({
          purpose: o.purpose,
          model,
          maxTokens,
          bytes,
          key: key as string,
          // The user's Stop ends a call already sent, as it ends one being prepared (Claude
          // review, part L: a streamed answer otherwise ran on, charged and unseen).
          signal: o.signal ? AbortSignal.any([controller.signal, o.signal]) : controller.signal,
          ticket,
          ...(o.onText ? { onText: o.onText } : {}),
        });
      },
    });
    const cost =
      reply.tokensIn !== undefined && reply.tokensOut !== undefined
        ? costMicro(model, reply.tokensIn, reply.tokensOut)
        : undefined;
    o.records.callFinished(id, {
      state:
        cost === undefined ? "cost unknown" : reply.stop === "refused" ? "refused" : "answered",
      ...(reply.tokensIn !== undefined ? { tokensIn: reply.tokensIn } : {}),
      ...(reply.tokensOut !== undefined ? { tokensOut: reply.tokensOut } : {}),
      ...(cost !== undefined ? { costMicro: cost } : {}),
    });
    return {
      reply,
      receipt: receipt as Receipt,
      model,
      ...(cost !== undefined ? { costMicro: cost } : {}),
    };
  } catch (error) {
    if (!sent) o.records.callFinished(id, { state: "not sent" });
    else if (error instanceof ProviderError && error.charged === "no")
      o.records.callFinished(id, { state: "failed", costMicro: 0 });
    else o.records.callFinished(id, { state: "cost unknown" });
    if (
      error instanceof ProviderError ||
      error instanceof BoundaryError ||
      error instanceof NothingToSend ||
      error instanceof AskCancelled
    )
      throw error;
    // Anything else becomes a fixed message: its own text may echo what was sent.
    throw new ProviderError("failed", sent ? "unknown" : "no");
  } finally {
    active.delete(controller);
  }
}
