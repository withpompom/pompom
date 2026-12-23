// Outside clients (step 14): programs such as Claude Code, each with its own token and scope,
// approved in the browser. Kept beside the terminal's grant, on this Mac only and outside the vault,
// so a sync or an agent writing files cannot widen access. Pompom keeps only each token's hash,
// never the token. Every change is made under the grant lock and raises the client's revision, so a
// call that began before a revocation can tell, at the moment it hands over, that it no longer may.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, rmSync } from "node:fs";
import { TestIsolationError } from "../platform/test-guard.ts";
import type { ClientApp, ConnectedApp } from "../platform/types.ts";
import { grantsFile, isVaultId, withGrantLock, writeGrantsFile } from "./grants.ts";

export type ClientScope = "read" | "append";
export type ClientState = "waiting" | "approved" | "denied" | "revoked";
/**
 * Why Pompom itself cancelled a client, for Settings' words: its token was used at the browser's
 * address (a connected app's token is only ever sent over the terminal's way in), or the move to
 * HTTPS cancelled it.
 */
export type ClientCancelled = "browser" | "move";

export interface ClientRecord {
  id: string;
  name: string;
  scope: ClientScope;
  /** Set only by the owner's named app connection command. */
  app?: ClientApp;
  /** SHA-256 of the token, hex. */
  hash: string;
  state: ClientState;
  /** Set when Pompom cancelled it by itself; never when the user revoked it. */
  cancelled?: ClientCancelled;
  /** May see Private notes. Only ever true while approved. */
  private: boolean;
  /** Goes up with every change to this client. */
  revision: number;
  asked: number;
  approved?: number;
  lastUsed?: number;
}

/** What may be shown of a client: never its token's hash. */
export type ClientView = Omit<ClientRecord, "hash">;

interface ClientsFile {
  v: 1;
  top: number;
  clients: Record<string, ClientRecord>;
  /**
   * When this vault's server first served HTTPS after the move made at `movedAt`: anything asked
   * before it was asked over plain HTTP.
   */
  https?: { movedAt: number; from: number };
}

/** At most this many requests wait at once. */
export const MAX_WAITING = 5;

const hashOf = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
/** A token's hash as kept: never the token. */
export const tokenHash = hashOf;

/**
 * The clients as the file says, for a decision that must not take a file it cannot read for none:
 * no file is no clients, anything else that goes wrong throws.
 */
function readStrict(vaultId: string): ClientsFile {
  let text: string;
  try {
    text = readFileSync(grantsFile(vaultId, "clients"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { v: 1, top: 0, clients: {} };
    throw error;
  }
  const raw = JSON.parse(text) as ClientsFile;
  if (
    raw?.v !== 1 ||
    typeof raw.clients !== "object" ||
    raw.clients === null ||
    Array.isArray(raw.clients) ||
    Object.values(raw.clients).some((c) => typeof c?.id !== "string" || typeof c.hash !== "string")
  )
    throw new Error("The clients' file cannot be read.");
  return raw;
}

function read(vaultId: string): ClientsFile {
  try {
    return readStrict(vaultId);
  } catch (e) {
    // A test that reached the real grants folder is told so, never handed "none" (test-guard.ts).
    if (e instanceof TestIsolationError) throw e;
    return { v: 1, top: 0, clients: {} };
  }
}

/** Change the clients under the lock; `fn` returns what to give back. */
function change<T>(vaultId: string, fn: (file: ClientsFile) => T): T {
  if (!isVaultId(vaultId)) throw new ClientError("This vault has no id yet.");
  return withGrantLock(vaultId, () => {
    // Never from "none" when the file is there and cannot be read: writing that back would lose
    // every connected app for one failed read.
    const file = readToChange(vaultId);
    const out = fn(file);
    writeGrantsFile(grantsFile(vaultId, "clients"), file);
    return out;
  });
}

/**
 * At the server's start: a clients file that cannot be read, tried again for a moment, is set aside
 * beside its place, never deleted, so Pompom starts and apps can be connected again. Its tokens
 * stay refused: the file under that name is never read. Returns where it went, or null when there
 * was nothing to do; throws when it could not be moved.
 */
export function setAsideUnreadableClients(
  vaultId: string,
  o: { tries?: number; waitMs?: number; now?: number } = {},
): string | null {
  if (!isVaultId(vaultId)) return null;
  const { tries = 10, waitMs = 100 } = o;
  for (let i = 1; i < tries; i++) {
    if (clientsReadable(vaultId)) return null;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  }
  return withGrantLock(vaultId, () => {
    if (clientsReadable(vaultId)) return null;
    const file = grantsFile(vaultId, "clients");
    const aside = `${file}.unreadable-${o.now ?? Date.now()}`;
    renameSync(file, aside);
    return aside;
  });
}

function clientsReadable(vaultId: string): boolean {
  try {
    readStrict(vaultId);
    return true;
  } catch (e) {
    if (e instanceof TestIsolationError) throw e;
    return false;
  }
}

/** The list for a change to be based on: refused in plain words when it cannot be read. */
function readToChange(vaultId: string): ClientsFile {
  try {
    return readStrict(vaultId);
  } catch (e) {
    if (e instanceof TestIsolationError) throw e;
    throw new ClientError(
      "Pompom's list of connected apps cannot be read just now, so nothing was changed. Try again. If it goes on, restart Pompom.",
      true,
    );
  }
}

/** Every client, for a change: `listClients` reads a list it cannot read as none. */
export const clientsToChange = (vaultId: string): ClientView[] =>
  Object.values(readToChange(vaultId).clients).map(view);

const view = ({ hash: _hash, ...rest }: ClientRecord): ClientView => rest;

/** A refusal whose message names no note and no token: safe to show any caller. */
export class ClientError extends Error {
  /** Busy: the name is taken, or too many wait. Otherwise refused. */
  readonly busy: boolean;
  constructor(message: string, busy = false) {
    super(message);
    this.name = "ClientError";
    this.busy = busy;
  }
}

/** A name a person will recognise: one line, printable, not too long. */
export function checkName(name: string): string {
  const n = name.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!n || n.length > 60 || /[\p{Cc}\p{Cf}<>"`\\]/u.test(n))
    throw new ClientError(
      "A client's name is one line of up to 60 characters, without < > \" ` or \\.",
    );
  return n;
}

/** The apps Pompom's own Connect sets up, by the name each is shown under. */
export const CONNECT_APP_NAMES: Record<ConnectedApp, string> = {
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  antigravity: "Antigravity",
};

/**
 * Why a name is not a program's to ask under, or null: Pompom's own name, and each Connect app's,
 * belong to Pompom's own Connect alone, so no request can pass as one (security card S1, 27 November 2026). Compared as the list compares names, ignoring case.
 */
export function reservedName(name: string): string | null {
  const n = name.toLowerCase();
  if (n === "pompom") return "That name is Pompom's own. Choose another.";
  for (const app of Object.values(CONNECT_APP_NAMES))
    if (n === app.toLowerCase())
      return `That name is ${app}'s, which connects from Pompom's settings (Connect). Choose another.`;
  return null;
}

/** A program asks to connect. Returns its new token, shown only now. */
export function requestClient(
  vaultId: string,
  o: { name: string; scope: ClientScope; now?: number; app?: ConnectedApp },
): { client: ClientView; token: string } {
  const name = checkName(o.name);
  if (!o.app) {
    const why = reservedName(name);
    if (why) throw new ClientError(why);
  }
  const token = `pp_${randomBytes(32).toString("base64url")}`;
  return change(vaultId, (file) => {
    // Pompom's own Connect turns away a request still waiting under its app's name that it did not
    // make: one asked before names were kept for Connect, never approved (security card S1).
    if (o.app)
      for (const c of Object.values(file.clients))
        if (!c.app && c.state === "waiting" && c.name.toLowerCase() === name.toLowerCase()) {
          file.top += 1;
          c.state = "denied";
          c.private = false;
          c.revision = file.top;
        }
    const all = Object.values(file.clients);
    // One the user approved by hand under the app's name stays theirs to remove (review, 27 Nov).
    if (
      o.app &&
      all.some(
        (c) => !c.app && c.state === "approved" && c.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new ClientError(
        `Another program is connected as ${name}. Revoke it in Settings, then connect again.`,
        true,
      );
    if (
      all.some(
        (c) =>
          (c.state === "waiting" || c.state === "approved") &&
          c.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new ClientError("A client with that name is already approved or waiting.", true);
    if (all.filter((c) => c.state === "waiting").length >= MAX_WAITING)
      throw new ClientError(
        "Too many requests are waiting. Approve or deny them in Pompom's settings first.",
        true,
      );
    file.top += 1;
    const c: ClientRecord = {
      id: randomBytes(6).toString("hex"),
      name,
      ...(o.app ? { app: o.app } : {}),
      scope: o.scope,
      hash: hashOf(token),
      state: "waiting",
      private: false,
      revision: file.top,
      asked: o.now ?? Date.now(),
    };
    file.clients[c.id] = c;
    return { client: view(c), token };
  });
}

/** The client a token belongs to, in whatever state; null for a token no client holds. */
export function clientByToken(vaultId: string, token: string): ClientRecord | null {
  if (!isVaultId(vaultId)) return null;
  return byToken(read(vaultId), token);
}

function byToken(file: ClientsFile, token: string): ClientRecord | null {
  if (!/^pp_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const want = Buffer.from(hashOf(token), "hex");
  for (const c of Object.values(file.clients)) {
    const have = Buffer.from(c.hash, "hex");
    if (have.length === want.length && timingSafeEqual(have, want)) return c;
  }
  return null;
}

/** One client as it is now, or null. */
export function clientById(vaultId: string, id: string): ClientRecord | null {
  if (!isVaultId(vaultId)) return null;
  const all = read(vaultId).clients;
  return Object.hasOwn(all, id) ? (all[id] ?? null) : null;
}

export function listClients(vaultId: string): ClientView[] {
  if (!isVaultId(vaultId)) return [];
  return Object.values(read(vaultId).clients)
    .map(view)
    .sort((a, b) => b.asked - a.asked);
}

function update(vaultId: string, id: string, fn: (c: ClientRecord) => void): ClientView {
  return change(vaultId, (file) => {
    const c = Object.hasOwn(file.clients, id) ? file.clients[id] : undefined;
    if (!c) throw new ClientError("No such client.");
    fn(c);
    file.top += 1;
    c.revision = file.top;
    return view(c);
  });
}

/** Approve a waiting client, at its asked scope or lower. */
export function approveClient(vaultId: string, id: string, scope?: ClientScope, now = Date.now()) {
  return update(vaultId, id, (c) => {
    if (c.state !== "waiting") throw new ClientError("Only a waiting client can be approved.");
    // One that asked under an app's name before that name was kept for Connect (Codex review,
    // 13 December 2026): approved, it would pass as the app.
    if (!c.app && reservedName(c.name))
      throw new ClientError(
        `${c.name} connects from its own row in Settings. Deny this request, then connect it there.`,
      );
    if (scope === "append" && c.scope === "read")
      throw new ClientError("A client can be approved only at the scope it asked for, or lower.");
    c.state = "approved";
    c.scope = scope ?? c.scope;
    c.approved = now;
  });
}

export function denyClient(vaultId: string, id: string) {
  return update(vaultId, id, (c) => {
    if (c.state !== "waiting") throw new ClientError("Only a waiting client can be denied.");
    c.state = "denied";
    c.private = false;
  });
}

/** Take a client's access away for good: its token never works again. */
export function revokeClient(vaultId: string, id: string) {
  return update(vaultId, id, (c) => {
    c.state = "revoked";
    c.private = false;
  });
}

/**
 * At every start serving HTTPS: when this vault's server first did since the move (kept here, set
 * now the first time), and every client that asked before it, or before the move, cancelled. A server still on
 * plain HTTP after the move was written may have issued a token since; it is cancelled too.
 * Returns the moment, for the browser sessions, and how many were cancelled.
 */
export function cancelClientsBeforeHttps(
  vaultId: string,
  movedAt: number,
  now = Date.now(),
  o: {
    /**
     * Connected apps keep their tokens (Windows HTTPS plan, section 7, decision W3): set only when
     * the move found every running server cancelling a connected app's token at the browser's
     * address, so none can ever have been accepted there.
     */
    keepApps?: boolean;
  } = {},
): { since: number; cancelled: number } {
  return change(vaultId, (file) => {
    // Kept for this move only: a move made again (after Pompom's HTTPS was removed) starts afresh.
    if (file.https?.movedAt !== movedAt) file.https = { movedAt, from: Math.max(now, movedAt) };
    const since = file.https.from;
    let cancelled = 0;
    for (const c of Object.values(file.clients)) {
      if (c.asked >= since || (c.state !== "waiting" && c.state !== "approved")) continue;
      if (o.keepApps && c.app) continue;
      file.top += 1;
      c.state = "revoked";
      c.cancelled = "move";
      c.private = false;
      c.revision = file.top;
      cancelled++;
    }
    return { since, cancelled };
  });
}

/**
 * A token seen at the browser's address (the HTTPS port, or plain HTTP): whether it is a connected
 * app's, and if so the app cancelled, since it may have reached an impostor holding that port too.
 * A connected app's token is only ever sent by `pompom mcp` over the terminal's way in, so this
 * never happens to an app working as made (Windows HTTPS plan, section 7). Any other client's token
 * is left as it is here, for the route to check as always.
 */
export function refuseAppAtBrowser(vaultId: string, token: string): boolean {
  // A file that cannot be read throws, so the caller refuses and tries the cancelling again,
  // rather than taking it for no client at all (Codex, step 6).
  if (!isVaultId(vaultId)) return false;
  const c = byToken(readStrict(vaultId), token);
  if (!c?.app) return false;
  if (c.state === "waiting" || c.state === "approved")
    update(vaultId, c.id, (r) => {
      // Looked at again under the lock: one revoked meanwhile keeps its own reason.
      if (r.state !== "waiting" && r.state !== "approved") return;
      r.state = "revoked";
      r.cancelled = "browser";
      r.private = false;
    });
  return true;
}

/**
 * A token seen at the browser's address whose cancelling could not be written (the clients' file
 * locked or unreadable): its hash kept in a file of its own beside the clients, so a restart
 * still refuses it and cancels its app once it can (Codex's recheck). Never the token itself.
 */
export function holdCancelling(vaultId: string, token: string): void {
  const file = grantsFile(vaultId, "cancelling");
  const held = cancellingHeld(vaultId);
  held.add(hashOf(token));
  writeGrantsFile(file, { v: 1, hashes: [...held] });
}

/** The hashes held for cancelling; none when there is no file. */
export function cancellingHeld(vaultId: string): Set<string> {
  return (isVaultId(vaultId) && heldInFile(vaultId)) || new Set();
}

/** The same, but null when there is a file and it cannot be read: it may hold some. */
function heldInFile(vaultId: string): Set<string> | null {
  try {
    const raw = JSON.parse(readFileSync(grantsFile(vaultId, "cancelling"), "utf8")) as {
      hashes: unknown[];
    };
    return new Set(
      raw.hashes.filter((h): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)),
    );
  } catch (e) {
    if (e instanceof TestIsolationError) throw e;
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? new Set() : null;
  }
}

/** Whether a token is held for cancelling. */
export const isCancelling = (held: Set<string>, token: string) => held.has(hashOf(token));

/**
 * Every held cancelling written: each connected app whose token was held is cancelled, then the
 * file goes. `also`: hashes the caller holds that may never have reached the file (a full disk, a
 * locked folder). Throws while the clients cannot be changed, for the caller to try again.
 * A file that cannot be read is left as it is: it may hold others, which a start that can read it
 * cancels.
 */
export function applyCancelling(vaultId: string, also: ReadonlySet<string> = new Set()): void {
  const kept = heldInFile(vaultId);
  const held = new Set([...(kept ?? []), ...also]);
  if (!held.size) return;
  // The clients may stay locked after this file can be written again: kept for a restart meanwhile.
  if (kept && held.size > kept.size)
    try {
      writeGrantsFile(grantsFile(vaultId, "cancelling"), { v: 1, hashes: [...held] });
    } catch {
      // Still held by the caller.
    }
  change(vaultId, (file) => {
    for (const c of Object.values(file.clients)) {
      if (!c.app || !held.has(c.hash)) continue;
      if (c.state !== "waiting" && c.state !== "approved") continue;
      file.top += 1;
      c.state = "revoked";
      c.cancelled = "browser";
      c.private = false;
      c.revision = file.top;
    }
  });
  if (kept) rmSync(grantsFile(vaultId, "cancelling"), { force: true });
}

/** Let an approved client see Private notes, or stop it. */
export function setClientPrivate(vaultId: string, id: string, on: boolean) {
  return update(vaultId, id, (c) => {
    if (on && c.state !== "approved")
      throw new ClientError("Only an approved client can be given Private access.");
    c.private = on;
  });
}

/** Note that a client was used. Changes no right, so its revision stays. */
export function touchClient(vaultId: string, id: string, now = Date.now()): void {
  try {
    change(vaultId, (file) => {
      const c = Object.hasOwn(file.clients, id) ? file.clients[id] : undefined;
      if (c) c.lastUsed = now;
    });
  } catch {
    // Only a convenience: never fails a call.
  }
}

/** What a client may do now, read from its record: nothing unless approved. */
export function clientRights(
  vaultId: string,
  id: string,
): { scope: ClientScope; private: boolean; revision: number } | null {
  const c = clientById(vaultId, id);
  if (c?.state !== "approved") return null;
  return { scope: c.scope, private: c.private, revision: c.revision };
}

/** Whether a client's rights are exactly as they were: call holding the grant lock. */
export function rightsUnchanged(vaultId: string, id: string, at: { revision: number }): boolean {
  const c = clientById(vaultId, id);
  return !!c && c.state === "approved" && c.revision === at.revision;
}

/** A token in the system secret store, never in the app's settings or environment. */
export function clientTokenAccount(vaultId: string, clientId: string): string {
  return `mcp-client:${vaultId}:${clientId}`;
}
