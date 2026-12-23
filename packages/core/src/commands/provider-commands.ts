// The model provider and the call log (step 15). Anyone may ask whether a key is set and read the
// call log; only the signed-in browser may set or remove the key, or make the check call, so no
// program on the Mac can configure the provider for itself (Phase 1 decision 9). The key is never
// shown, logged or returned, and every Keychain or provider error is a fixed message.
import { z } from "zod";
import { clearIcons } from "../links/site-icons.ts";
import {
  callModel,
  KEY_ACCOUNT,
  MODELS,
  modelFor,
  ProviderError,
  type ProviderErrorKind,
  PURPOSES,
  removed,
  stopCalls,
} from "../models/call.ts";
import { OUTBOUND_LABELS } from "../outbound/kinds.ts";
import {
  clearOutbound,
  OUTBOUND_KINDS,
  type OutboundCallRows,
  outboundCallRows,
} from "../outbound/log.ts";
import { platform } from "../platform/platform.ts";
import { BoundaryError, constant } from "../privacy/boundary.ts";
import { readGrant } from "../privacy/grants.ts";
import { KeyringError, NoSecretsStore } from "../secrets/secret-service.ts";
import { readSettings } from "../vault/settings.ts";
import type { CallRecord } from "../write/records.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** What a key looks like: never echoed back, only checked. */
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;

const REFUSED: ProviderErrorKind[] = ["no_key", "key_refused", "out_of_credit"];

/** A provider or boundary error as a command error with its fixed message. */
export function asCommandError(error: unknown): unknown {
  if (error instanceof ProviderError)
    // The kind goes with it, so a screen can say plainly that the service was not reached.
    return new CommandError(REFUSED.includes(error.kind) ? "refused" : "failed", error.message, {
      provider: error.kind,
    });
  if (error instanceof BoundaryError)
    // Held is not a failure: it can be tried again in a moment.
    return new CommandError(error.reason === "held" ? "conflict" : "refused", error.message);
  return error;
}

/** Whether a key is set, without ever holding it longer than this. */
async function keySet(ctx: Context): Promise<boolean> {
  try {
    return (await ctx.keychain().get(KEY_ACCOUNT)) !== null;
  } catch {
    throw asCommandError(new ProviderError("keychain_locked"));
  }
}

/** The start of this month, in this Mac's time. */
function monthStart(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

const dollars = (micro: number) =>
  micro === 0 ? "$0" : micro < 10_000 ? "under $0.01" : `$${(micro / 1_000_000).toFixed(2)}`;

const status = z.object({
  keySet: z.boolean(),
  models: z.object({ answer: z.string(), searches: z.string() }),
  /** This month's estimated spend, in millionths of a dollar, and calls whose cost is unknown. */
  month: z.object({ costMicro: z.number(), unknown: z.number() }),
  /**
   * Who would receive a question asked now, by the provider's name and not a model's: Ask says so
   * before it sends (docs/ask-check-plan.md, part 1). Anthropic's Claude is the only one in 0.1.
   */
  asks: z.object({ name: z.string(), cloud: z.boolean() }),
});

/** Who answers Ask: the one provider Ask has today. A local model (Phase 2) says itself here. */
const ASKS = { name: "Claude", cloud: true } as const;

export const providerStatus = defineCommand({
  name: "provider status",
  noNoteData: true,
  summary: "Whether a model key is set, the models used, and this month's estimated spend",
  input: z.object({}),
  output: status,
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx) {
    return {
      keySet: await keySet(ctx),
      models: {
        answer: MODELS[modelFor("ask.answer", ctx.vault())].name,
        searches: MODELS[PURPOSES["ask.searches"].model].name,
      },
      month: ctx.writer().records.spendSince(monthStart(ctx.now)),
      asks: ASKS,
    };
  },
  format: (o) =>
    [
      o.keySet ? "A model key is set." : "No model key is set. Add one in Pompom's settings.",
      `Ask Pompom answers with ${o.models.answer} and writes its searches with ${o.models.searches}.`,
      `This month: about ${dollars(o.month.costMicro)}${o.month.unknown ? `, and ${o.month.unknown} calls whose cost is unknown` : ""}.`,
    ].join("\n"),
});

export const providerSetKey = defineCommand({
  name: "provider set-key",
  noNoteData: true,
  summary: "Keep a model key in the system's secrets store (from Pompom's settings page only)",
  input: z.object({ key: z.string() }),
  output: z.object({ keySet: z.boolean(), keptIn: z.string() }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: false,
  async run(ctx, { key }) {
    const k = key.trim();
    if (!KEY_SHAPE.test(k))
      throw new CommandError("usage", "That does not look like an Anthropic API key.");
    try {
      await ctx.keychain().set(KEY_ACCOUNT, k);
    } catch (error) {
      // No store at all (Linux without a keyring, D16), or the keyring's own trouble in Pompom's
      // fixed words, is said as it is, with what to do.
      if (error instanceof NoSecretsStore || error instanceof KeyringError) throw error;
      throw asCommandError(new ProviderError("keychain_locked"));
    }
    return { keySet: true, keptIn: platform().secretsName };
  },
  format: (o) => `The model key is kept in ${o.keptIn}.`,
});

export const providerRemoveKey = defineCommand({
  name: "provider remove-key",
  noNoteData: true,
  summary: "Take the model key away; calls not yet sent stop (from Pompom's settings page only)",
  input: z.object({}),
  output: z.object({ keySet: z.boolean() }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: false,
  async run(ctx) {
    // From this moment no call starts or is sent, and those under way are aborted.
    stopCalls();
    try {
      await ctx.keychain().delete(KEY_ACCOUNT);
    } catch (error) {
      if (error instanceof KeyringError) throw error;
      throw asCommandError(new ProviderError("keychain_locked"));
    } finally {
      removed();
    }
    return { keySet: false };
  },
  format: () => "The model key is removed. Text already sent cannot be recalled.",
});

export const providerCheck = defineCommand({
  name: "provider check",
  noNoteData: true,
  summary: "One small call with fixed text, to show the model key works",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), model: z.string(), costMicro: z.number().optional() }),
  // The call log is in Pompom's records, written as recent undo is; the index is not touched.
  effects: { vault: "read", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  async run(ctx) {
    try {
      const r = await callModel({
        purpose: "check",
        vault: ctx.vault(),
        keychain: ctx.keychain(),
        transport: ctx.transport(),
        records: ctx.writer().records,
        build: () => ({ prompt: constant("check.prompt") }),
        now: ctx.now,
      });
      return {
        ok: r.reply.text.trim().length > 0,
        model: MODELS[r.model].name,
        ...(r.costMicro !== undefined ? { costMicro: r.costMicro } : {}),
      };
    } catch (error) {
      throw asCommandError(error);
    }
  },
  format: (o) => (o.ok ? `The key works: ${o.model} answered.` : "The model gave no answer."),
});

const call = z.object({
  id: z.number(),
  at: z.number(),
  purpose: z.string(),
  model: z.string(),
  state: z.string(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  costMicro: z.number().optional(),
  /** The notes each numbered item came from, by path and hash. Left out for the terminal without the grant. */
  notes: z.array(z.object({ n: z.number(), path: z.string(), hash: z.string() })).optional(),
});

const shown = (c: CallRecord) => ({
  id: c.id,
  at: c.at,
  purpose: c.purpose,
  // Its name, for people: "Claude Haiku 4.5", not its id.
  model: (MODELS as Record<string, { name: string }>)[c.model]?.name ?? c.model,
  state: c.state,
  ...(c.tokensIn !== undefined ? { tokensIn: c.tokensIn } : {}),
  ...(c.tokensOut !== undefined ? { tokensOut: c.tokensOut } : {}),
  ...(c.costMicro !== undefined ? { costMicro: c.costMicro } : {}),
  ...(c.receipt
    ? {
        notes: c.receipt.items.flatMap((i) =>
          i.notes.map((n) => ({ n: i.n, path: n.path, hash: n.hash })),
        ),
      }
    : {}),
});

/** A web page's or an update's entry: the kind, the time, the site and how many requests. */
const outboundRow = z.object({
  id: z.string(),
  kind: z.literal("outbound"),
  at: z.number(),
  what: z.enum(OUTBOUND_KINDS),
  site: z.string(),
  requests: z.number(),
});

const WHAT = OUTBOUND_LABELS;

/** Model calls and the two logs' rows as one list, newest first, then limited. */
function merged<T extends { at: number }>(calls: T[], out: OutboundCallRows, limit: number) {
  return {
    calls: [...calls, ...out.rows].sort((a, b) => b.at - a.at).slice(0, limit),
    // Whether there is anything for Clear to remove, even if it fell outside this list.
    ...(out.clearable ? { clearable: true } : {}),
    ...(out.incomplete ? { incomplete: true } : {}),
  };
}

export const callsClear = defineCommand({
  name: "calls clear",
  noNoteData: true,
  summary:
    "Remove the list of web pages and updates from the Call log, and the sites' icons; model calls stay",
  input: z.object({}),
  output: z.object({ cleared: z.boolean() }),
  // "write" would mean the index, which only the server's worker writes, and keep this off the
  // server. It touches only the log's own files and the sites' icons in the cache.
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    // The sites' icons name the same sites, so they go too (ultrareview), and first: if a removal
    // fails, the log is still there and Clear is still offered (Fable review).
    try {
      clearIcons(ctx.cacheDir());
    } finally {
      ctx.options.iconsChanged?.();
    }
    clearOutbound(ctx.cacheDir());
    clearOutbound(machineDir());
    return { cleared: true };
  },
  format: () =>
    "Cleared, with the sites' icons for links. Model calls stay, since they say where money went.",
});

export const callsList = defineCommand({
  name: "calls list",
  summary: "Recent calls Pompom made or tried: model calls, web pages and updates, newest first",
  input: z.object({
    limit: z.number().int().positive().max(500).default(50).describe("How many calls to list"),
  }),
  output: z.object({
    calls: z.array(z.union([call, outboundRow])),
    /** Some calls may be missing: a record could not be written, or a month's file filled. */
    incomplete: z.boolean().optional(),
    /** Web pages or updates are listed somewhere, so Clear has something to remove. */
    clearable: z.boolean().optional(),
  }),
  effects: { vault: "none", cache: "read" },
  // An agent holding the Private grant must not be told it may read every clipped site.
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { limit }) {
    // The browser, or a terminal with the Private grant; a terminal without it gets `scoped`.
    return merged(
      ctx.writer().records.calls(limit).map(shown),
      outboundCallRows(ctx.cacheDir(), machineDir(), false),
      limit,
    );
  },
  scoped({ calls, outbound }, { limit }) {
    return merged(
      (calls?.(limit) ?? []).map(shown),
      outbound?.() ?? { rows: [], incomplete: false, clearable: false },
      limit,
    );
  },
  format: (o) =>
    o.calls.length === 0
      ? `No calls recorded.${o.incomplete ? " Some calls may be missing from this list." : ""}`
      : [
          ...o.calls.map((c) => {
            const at = new Date(c.at).toISOString().slice(0, 16).replace("T", " ");
            return "kind" in c
              ? `${at}  ${WHAT[c.what]}  ${c.site}  ${c.requests} ${c.requests === 1 ? "request" : "requests"}`
              : `${at}  ${c.purpose}  ${c.model}  ${c.state}${c.costMicro !== undefined ? `  ${dollars(c.costMicro)}` : ""}`;
          }),
          ...(o.incomplete ? ["Some calls may be missing from this list."] : []),
        ].join("\n"),
});

export const PROVIDER_COMMANDS = [
  providerStatus,
  providerSetKey,
  providerRemoveKey,
  providerCheck,
  callsList,
  callsClear,
];
