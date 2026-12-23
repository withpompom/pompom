// Context bundles (step 17): what the vault knows about a topic, for another AI tool. Passages are
// chosen as Ask chooses them, with no model call, and sent through the strong boundary as the
// request `bundle`: each passage's label, note, heading and link are made by the boundary's trusted
// builder and come back only from the bytes it checked and handed over.
import { randomBytes } from "node:crypto";
import { PlainError } from "../commands/registry.ts";
import type { Audience } from "../privacy/audience.ts";
import { BoundaryError, type Source, send, stillSendable } from "../privacy/boundary.ts";
import {
  bundleHeader,
  headerReserve,
  newMarker,
  type PassageAbout,
  passageBlock,
} from "../privacy/bundle-format.ts";
import { clientRights } from "../privacy/clients.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import { keywordsOf } from "./ask.ts";

export interface BundleRequest {
  topic: string;
  /** The bundle's whole size as printed, in characters. */
  maxChars: number;
  /** At most this many passages. */
  max: number;
}

export type BundlePassage = PassageAbout & { n: number; text: string };

export interface Bundle {
  topic: string;
  marker: string;
  passages: BundlePassage[];
  notes: number;
  chars: number;
}

/** The bundle as printed. */
export function bundleText(b: Pick<Bundle, "topic" | "marker" | "passages" | "notes">): string {
  return (
    bundleHeader(b.topic, b.passages.length, b.notes) +
    b.passages
      .map((p) => {
        const { n, text, ...about } = p;
        return passageBlock(b.marker, n, about, text);
      })
      .join("")
  ).trimEnd();
}

/**
 * Build a bundle for the terminal. `granted` is what the caller holds; the boundary reads the grant
 * itself and can only narrow it.
 */
export async function contextBundle(
  o: BundleRequest & {
    vault: Vault;
    index: SearchIndex;
    vaultId: string;
    granted: boolean;
    /** An outside client's id (step 14): the bundle is for it, with its own rights. */
    client?: string;
    /** Randomness for the marker: tests give their own. */
    random?: (n: number) => Uint8Array;
  },
): Promise<Bundle & { check: () => void }> {
  const topic = o.topic.trim();
  const queries = [...new Set([topic, ...keywordsOf(topic)])].filter(Boolean);
  const budget = o.maxChars - headerReserve(topic, o.max);
  if (budget < 0)
    throw new PlainError(
      "usage",
      "That topic is too long for this size of bundle. Use a shorter topic or a larger --max-chars.",
    );
  for (let tries = 0; tries < 5; tries++) {
    const marker = newMarker(o.random ?? randomBytes);
    let collided = false;
    let sent: Source[] = [];
    const passages = await send({
      audience: o.client
        ? { kind: "client", id: o.client, granted: o.granted }
        : { kind: "cli", granted: o.granted },
      vault: o.vault,
      index: o.index,
      vaultId: o.vaultId,
      request: "bundle",
      build: (reads) => {
        const chosen =
          budget > 0
            ? reads.contextPassages(queries, { max: o.max, perNote: 3, maxChars: budget, marker })
            : [];
        collided = chosen === null;
        return { passages: chosen ?? [] };
      },
      sink: (bytes, receipt) => {
        sent = receipt.sources;
        return (
          JSON.parse(bytes.toString("utf8")) as { passages: (PassageAbout & { text: string })[] }
        ).passages;
      },
    });
    if (collided) continue;
    const numbered = passages.map((p, i) => ({ n: i + 1, ...p }));
    const notes = new Set(numbered.map((p) => p.note)).size;
    const b = { topic, marker, passages: numbered, notes };
    const chars = bundleText(b).length;
    if (chars > o.maxChars)
      throw new BoundaryError("held", "The bundle came out too large. Try again.");
    const client = o.client;
    const audience = (): Audience =>
      client
        ? {
            kind: "client",
            id: client,
            granted: o.granted && (clientRights(o.vaultId, client)?.private ?? false),
          }
        : { kind: "cli", granted: o.granted };
    return {
      ...b,
      chars,
      // For the moment it is written: every note in it still reads as it did, and may be shown.
      check: () => {
        if (!stillSendable(o.vault, audience(), sent, o.index))
          throw new PlainError("conflict", "A note in this bundle changed. Run it again.");
      },
    };
  }
  throw new BoundaryError("held", "The bundle could not be marked safely. Try again.");
}
