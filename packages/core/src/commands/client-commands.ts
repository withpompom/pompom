// Outside clients (step 14). A program asks to connect and gets a token that does nothing until
// you approve it in the browser; approving, denying, revoking and Private access are the browser's
// alone. An approved client reads through the strong boundary (`context`, `note read`) and, with the
// append scope, adds notes of its own in `Agents/<its name>/` (`note add`). Core's guest branch in
// runForClient decides what a client may run, from its record, never from what it says.
import { statSync } from "node:fs";
import { z } from "zod";
import { portableName } from "../files/names.ts";
import { BoundaryError, type Source, send, stillSendable } from "../privacy/boundary.ts";
import {
  approveClient,
  ClientError,
  type ClientView,
  clientById,
  clientRights,
  denyClient,
  listClients,
  requestClient,
  revokeClient,
  rightsUnchanged,
  setClientPrivate,
} from "../privacy/clients.ts";
import { withGrantLock } from "../privacy/grants.ts";
import { notPortable } from "../vault/paths.ts";
import { readSettings, withNoteId } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const READS = { vault: "read", cache: "read" } as const;

const clientView = z.object({
  id: z.string(),
  app: z.enum(["claude-desktop", "codex", "antigravity", "gemini-cli"]).optional(),
  name: z.string(),
  scope: z.enum(["read", "append"]),
  state: z.enum(["waiting", "approved", "denied", "revoked"]),
  private: z.boolean(),
  revision: z.number(),
  asked: z.number(),
  approved: z.number().optional(),
  lastUsed: z.number().optional(),
});

function vaultIdOf(ctx: Context): string {
  const id = readSettings(ctx.vault()).settings.id;
  if (!id) throw new CommandError("refused", "This vault has no id yet; open it in Pompom first.");
  return id;
}

/** Client errors name no note and no token: safe to show as they are. */
function plain<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ClientError)
      throw new PlainError(error.busy ? "conflict" : "refused", error.message);
    throw error;
  }
}

export const clientConnect = defineCommand({
  name: "client connect",
  summary: "Ask to connect a program to Pompom; prints its token once (approve it in the browser)",
  input: z.object({
    name: z.string().min(1).max(60).describe("The program's name, as you will see it"),
    scope: z.enum(["read", "append"]).default("read").describe("read, or append to add notes"),
  }),
  output: z.object({
    id: z.string(),
    name: z.string(),
    scope: z.string(),
    token: z.string(),
    /**
     * At the terminal: how to set the program up, as an MCP client's settings that run `pompom mcp`
     * with the token in its environment (never on a command line, which others can see).
     */
    mcp: z
      .object({
        command: z.string(),
        args: z.array(z.string()),
        env: z.record(z.string(), z.string()),
      })
      .optional(),
  }),
  effects: READS,
  forAgents: "ask",
  clients: ["cli"],
  guest: "connect",
  noNoteData: true,
  needsVault: true,
  // At the terminal it runs in the terminal's own process, which knows how to start `pompom mcp`.
  localWhen: () => true,
  run(ctx, { name, scope }) {
    const { client, token } = plain(() =>
      requestClient(vaultIdOf(ctx), { name, scope, ...(ctx.now ? { now: ctx.now } : {}) }),
    );
    const shell = ctx.options.shell;
    const self = shell?.externalCommand?.() ?? shell?.selfCommand();
    return {
      id: client.id,
      name: client.name,
      scope: client.scope,
      token,
      ...(self?.length
        ? {
            mcp: {
              command: self[0] as string,
              args: [...self.slice(1), "mcp", "--vault", ctx.vault().root],
              env: { POMPOM_TOKEN: token },
            },
          }
        : {}),
    };
  },
  format: (o) =>
    [
      `${o.name} asked to connect (${o.scope}). Its token, shown only now:\n${o.token}\nApprove it in Pompom's settings before it can be used.`,
      ...(o.mcp
        ? [
            "",
            "To use it from an MCP client, add Pompom to the client's MCP settings as a local server (it talks to Pompom through this computer's own socket, never the network):",
            JSON.stringify({ mcpServers: { pompom: o.mcp } }, null, 2),
          ]
        : []),
    ].join("\n"),
});

export const clientList = defineCommand({
  name: "client list",
  summary: "Programs connected to Pompom, waiting or approved",
  input: z.object({}),
  output: z.object({ clients: z.array(clientView) }),
  effects: READS,
  forAgents: "use",
  clients: ["cli", "browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx) {
    return { clients: listClients(vaultIdOf(ctx)) };
  },
  format: (o) =>
    o.clients.length
      ? o.clients
          .map(
            (c) =>
              `${c.name} (${c.id}): ${c.state}, ${c.scope}${c.private ? ", sees Private notes" : ""}`,
          )
          .join("\n")
      : "No programs have asked to connect.",
});

const byId = z.object({ id: z.string().regex(/^[0-9a-f]{12}$/) });
const one = z.object({ client: clientView });
const changed = (verb: string) => (o: { client: ClientView }) => `${o.client.name} ${verb}.`;

export const clientApprove = defineCommand({
  name: "client approve",
  summary: "Approve a program that asked to connect (only from the browser)",
  input: byId.extend({ scope: z.enum(["read", "append"]).optional() }),
  output: one,
  effects: READS,
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { id, scope }) {
    return { client: plain(() => approveClient(vaultIdOf(ctx), id, scope, ctx.now)) };
  },
  format: changed("is approved"),
});

export const clientDeny = defineCommand({
  name: "client deny",
  summary: "Turn down a program that asked to connect (only from the browser)",
  input: byId,
  output: one,
  effects: READS,
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { id }) {
    return { client: plain(() => denyClient(vaultIdOf(ctx), id)) };
  },
  format: changed("was turned down"),
});

export const clientRevoke = defineCommand({
  name: "client revoke",
  summary: "Take a program's access away for good (only from the browser)",
  input: byId,
  output: one,
  effects: READS,
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { id }) {
    return { client: plain(() => revokeClient(vaultIdOf(ctx), id)) };
  },
  format: changed("can no longer use Pompom"),
});

export const clientPrivate = defineCommand({
  name: "client private",
  summary: "Let an approved program see Private notes, or stop it (only from the browser)",
  input: byId.extend({ on: z.boolean(), warningAccepted: z.boolean().default(false) }),
  output: one,
  effects: READS,
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { id, on, warningAccepted }) {
    const vaultId = vaultIdOf(ctx);
    if (on && clientById(vaultId, id)?.app && !warningAccepted)
      throw new PlainError(
        "refused",
        "First accept the warning: this app may send Private notes to its model provider and onward through its other connectors.",
      );
    return { client: plain(() => setClientPrivate(vaultId, id, on)) };
  },
  format: (o) =>
    o.client.private
      ? `${o.client.name} may now see Private notes.`
      : `${o.client.name} no longer sees Private notes.`,
});

export const clientCalls = defineCommand({
  name: "client calls",
  summary: "A program's latest calls: when, which command, and how each ended",
  input: byId.extend({ limit: z.number().int().min(1).max(100).default(20) }),
  output: z.object({
    calls: z.array(z.object({ at: z.number(), command: z.string(), outcome: z.string() })),
  }),
  effects: READS,
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { id, limit }) {
    return { calls: ctx.writer().records.guestCalls(id, limit) };
  },
  format: (o) =>
    o.calls.map((c) => `${new Date(c.at).toISOString()} ${c.command}: ${c.outcome}`).join("\n"),
});

/** The client this run is for: core set it from the token. */
function guestOf(ctx: Context): { id: string; vaultId: string } {
  const id = ctx.options.guest?.id;
  if (ctx.options.client !== "guest" || !id)
    throw new PlainError("refused", "Only an outside client runs this.");
  return { id, vaultId: vaultIdOf(ctx) };
}

const notePassage = z.object({
  note: z.string(),
  title: z.string(),
  from: z.enum(["yours", "agent", "outside"]),
  agent: z.string().optional(),
  untrusted: z.boolean(),
  inferred: z.boolean(),
  link: z.string(),
  text: z.string(),
  /**
   * Words on a page of a PDF in the vault, not a note's, and that page; or words read from a
   * picture in it ("picture", no page).
   */
  kind: z.enum(["pdf", "picture"]).optional(),
  page: z.number().int().positive().optional(),
});

export const noteRead = defineCommand({
  name: "note read",
  summary: "One note's text, labelled with whose words it is (for outside clients)",
  input: z.object({ path: z.string().min(1).max(1000).describe("The note's path in the vault") }),
  output: notePassage,
  positional: ["path"],
  effects: READS,
  clients: [],
  guest: "read",
  needsVault: true,
  async run(ctx, { path }) {
    const { id, vaultId } = guestOf(ctx);
    const want = /\.md$/i.test(path) ? path : `${path}.md`;
    let sent: Source[] = [];
    const got = await send({
      audience: { kind: "client", id, granted: true },
      vault: ctx.vault(),
      index: ctx.index(),
      vaultId,
      request: "note",
      build: (reads) => {
        let n = null;
        try {
          ctx.vault().resolve(want);
          n = reads.labelledNote(want);
        } catch {
          n = null;
        }
        return { note: n ? [n] : [] };
      },
      sink: (bytes, receipt) => {
        sent = receipt.sources;
        return (JSON.parse(bytes.toString("utf8")) as { note: z.infer<typeof notePassage>[] }).note;
      },
    }).catch((error) => {
      if (error instanceof BoundaryError) throw new PlainError("refused", error.message);
      throw error;
    });
    const n = got[0];
    // Missing and may-not-see read alike.
    if (!n) throw new CommandError("not_found", `No note at "${path}".`);
    // At hand-over: the note still reads as it did, and this client may still see it.
    ctx.beforeWrite.push(() => {
      const may = clientRights(vaultId, id)?.private ?? false;
      if (!stillSendable(ctx.vault(), { kind: "client", id, granted: may }, sent, ctx.index()))
        throw new PlainError("conflict", "The note changed while this ran. Try again.");
    });
    return n;
  },
  format: (o) => o.text,
});

const found = notePassage.extend({ heading: z.string() });

/**
 * Search for outside clients (26 October 2026): what the command bar finds, as the best
 * paragraph of each note, from notes this client may receive. Ranking uses only those notes, so a
 * note it may not see never changes what it is shown; each paragraph is read again from its file.
 */
export const noteSearch = defineCommand({
  name: "note search",
  summary:
    "Find notes by words in their title or text: the best paragraph of each, with whose words it is",
  input: z.object({
    query: z.string().min(1).max(500).describe("The words to look for"),
    limit: z.number().int().min(1).max(20).default(10).describe("At most this many notes"),
  }),
  output: z.object({ results: z.array(found) }),
  positional: ["query"],
  effects: READS,
  clients: [],
  guest: "read",
  needsVault: true,
  async run(ctx, { query, limit }) {
    const { id, vaultId } = guestOf(ctx);
    let sent: Source[] = [];
    const results = await send({
      audience: { kind: "client", id, granted: true },
      vault: ctx.vault(),
      index: ctx.index(),
      vaultId,
      request: "search",
      build: (reads) => ({
        results: reads.passages(query, limit, { holdWhenBehind: true }).map((r) => r.passage),
      }),
      sink: (bytes, receipt) => {
        sent = receipt.sources;
        return (JSON.parse(bytes.toString("utf8")) as { results: z.infer<typeof found>[] }).results;
      },
    }).catch((error) => {
      if (error instanceof BoundaryError)
        throw new PlainError(error.reason === "held" ? "conflict" : "refused", error.message);
      throw error;
    });
    // At hand-over: every note still reads as it did, and this client may still see it.
    ctx.beforeWrite.push(() => {
      const may = clientRights(vaultId, id)?.private ?? false;
      if (!stillSendable(ctx.vault(), { kind: "client", id, granted: may }, sent, ctx.index()))
        throw new PlainError("conflict", "A note changed while this ran. Try again.");
    });
    return { results };
  },
  format: (o) =>
    o.results.length === 0
      ? "No notes match."
      : o.results
          .map(
            (r, i) =>
              `${i + 1}. ${r.kind === "pdf" || r.kind === "picture" ? `${r.title}, ${r.heading}` : r.title}\n   ${r.text.replace(/\s+/g, " ")}`,
          )
          .join("\n"),
});

/**
 * A folder name from a client's name, portable (D7). A client whose folder was named before names
 * had to be portable keeps it, so its notes stay in one place.
 */
function folderFor(ctx: Context, name: string): string {
  const made = portableName(name) || "Client";
  const before =
    name
      .replace(/[/\\:*?"<>|#^[\]]/g, "-")
      .replace(/^\.+/, "")
      .trim() || "Client";
  if (before === made) return made;
  try {
    if (statSync(ctx.vault().resolve(`Agents/${before}`)).isDirectory()) return before;
  } catch {
    // Not there, or not a name this system can open: the portable one.
  }
  return made;
}

export const noteAdd = defineCommand({
  name: "note add",
  summary: "Add a note of the client's own, in Agents/<its name>/ (append scope)",
  input: z.object({
    name: z.string().min(1).max(200).describe("The note's name"),
    text: z.string().max(1_000_000).default("").describe("What it says"),
  }),
  output: z.object({ path: z.string(), change: z.number() }),
  positional: ["name"],
  effects: { vault: "write", cache: "read" },
  clients: [],
  guest: "append",
  needsVault: true,
  run(ctx, { name, text }) {
    const { id, vaultId } = guestOf(ctx);
    const rights = clientRights(vaultId, id);
    const client = listClients(vaultId).find((c) => c.id === id);
    if (rights?.scope !== "append" || !client)
      throw new PlainError("refused", "This client may not add notes.");
    const base = name.replace(/\.md$/i, "").normalize("NFC").trim();
    // Names other AI tools read as instructions are never a client's to write.
    if (/^(agents|claude|gemini|readme|guidelines)$/i.test(base.normalize("NFC")))
      throw new CommandError("usage", "That name is kept for instructions. Choose another.");
    if (
      !base ||
      /[/\\:*?"<>|#^[\]]/.test(base) ||
      base.startsWith(".") ||
      base.length > 200 ||
      notPortable(base) !== null
    )
      throw new CommandError(
        "usage",
        "A note's name is one name, without / \\ : * ? \" < > | # ^ [ ], and not one Windows keeps for itself.",
      );
    const path = `Agents/${folderFor(ctx, client.name)}/${base}.md`;
    // The client's own properties first, so nothing in its text can set them.
    const head = `---\ncreated_by: ${JSON.stringify(client.name)}\n---\n\n`;
    const { text: content } = withNoteId(`${head}${text}`);
    // Checked again under the lock, in the same step as the write: a revocation cannot fall between.
    const change = withGrantLock(vaultId, () => {
      if (!rightsUnchanged(vaultId, id, rights))
        throw new PlainError("refused", "This client's access changed while this ran. Try again.");
      if (ctx.writer().hashOf(path) !== null)
        throw new PlainError("conflict", "This client already has a note with that name.");
      return ctx.writer().change({
        kind: "app note",
        author: client.name,
        reason: `New note from ${client.name}`,
        ops: [{ op: "create", path, content }],
      }).id;
    });
    return { path, change };
  },
  format: (o) => `Added ${o.path}.`,
});

export const CLIENT_COMMANDS = [
  clientConnect,
  clientList,
  clientApprove,
  clientDeny,
  clientRevoke,
  clientPrivate,
  clientCalls,
  noteRead,
  noteSearch,
  noteAdd,
];
