// `pompom mcp`: an MCP server on standard input and output for an AI agent, as a bridge that runs as
// this user and reaches Pompom through its Unix socket, never the network port (docs/https-plan.md,
// section 3, decision H2). A connected app names a client id and its token stays in the system's
// secret store; a manually configured client may use POMPOM_TOKEN. Tokens never go on the command
// line, which other users of this computer can see. Only the outside clients' routes (`/guest/...`) are
// ever asked for, so an agent never gets the terminal's powers; the server checks the token, the
// grants and the audit record exactly as it does over TCP.
import { createInterface } from "node:readline";
import { z } from "zod";
import { AGENT_INSTRUCTIONS } from "../guide/agents.ts";
import { pompomVersion } from "../platform/shipped.ts";
import { clientById, clientByToken, clientTokenAccount } from "../privacy/clients.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { MCP_ICON } from "./mcp-icon.ts";
import { type Command, CommandError, defineCommand } from "./registry.ts";
import { askServer, recordedServer } from "./server-file.ts";

/** The commands an outside client may run with a token, as MCP tools: `note read` is `note_read`. */
async function tools(): Promise<Map<string, Command>> {
  // The registry, taken when asked for: it lists this command too.
  const { commandsOn } = await import("./all.ts");
  const COMMANDS = commandsOn();
  const out = new Map<string, Command>();
  for (const c of COMMANDS)
    if (c.guest === "read" || c.guest === "append") out.set(c.name.split(" ").join("_"), c);
  return out;
}

/** One tool as the server's `guide` lists it for this client. */
const listedTool = z.object({
  name: z.string(),
  command: z.string(),
  description: z.string(),
  effect: z.enum(["reads", "adds"]),
  inputSchema: z.record(z.string(), z.unknown()),
});

/**
 * The tools this client may call, as the server's `guide` says for its token, its rights now and
 * the server's own registry and switches, kept to those this program can also send (a switch may
 * differ between the two): so the list is exactly what a call would be allowed. A missing, waiting
 * or revoked client, or a server that does not answer, gets an empty list.
 */
async function allowedTools(
  call: (path: string, input: unknown) => Promise<{ status: number; json: unknown }>,
): Promise<{ tool: z.infer<typeof listedTool>; command: Command }[]> {
  let answer: { status: number; json: unknown };
  try {
    answer = await call("/guest/guide", {});
  } catch {
    return [];
  }
  if (answer.status !== 200) return [];
  const listed = z.object({ tools: z.array(listedTool) }).safeParse(answer.json);
  if (!listed.success) return [];
  const here = await tools();
  const out: { tool: z.infer<typeof listedTool>; command: Command }[] = [];
  for (const tool of listed.data.tools) {
    const command = here.get(tool.name);
    if (command?.name === tool.command) out.push({ tool, command });
  }
  return out;
}

/** Read a connected app's secret only for this vault and its still-approved client. */
export async function connectedToken(ctx: Context, id: string): Promise<string> {
  const vaultId = readSettings(ctx.vault()).settings.id;
  const client = vaultId ? clientById(vaultId, id) : null;
  if (!vaultId || !client?.app || client.state !== "approved")
    throw new CommandError("refused", "This app is disconnected. Connect it in Pompom's Settings.");
  let token: string | null;
  try {
    token = await ctx.keychain().get(clientTokenAccount(vaultId, id));
  } catch {
    throw new CommandError(
      "refused",
      "Pompom could not read this app's token from the secret store.",
    );
  }
  const current = token ? clientByToken(vaultId, token) : null;
  if (!token || current?.id !== id || current.state !== "approved")
    throw new CommandError(
      "refused",
      "This app's token is unavailable. Disconnect it and connect again.",
    );
  return token;
}

const TOKEN = /^pp_[A-Za-z0-9_-]{43}$/;

type Json = Record<string, unknown>;

/**
 * Answer one JSON-RPC message from the agent. `call` sends one outside client's request to the
 * server's `/guest/` route and gives back its status and answer.
 */
export async function answerMcp(
  message: Json,
  call: (path: string, input: unknown) => Promise<{ status: number; json: unknown }>,
): Promise<Json | undefined> {
  const id = message.id;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, text: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message: text },
  });
  const method = message.method;
  // A notification has no id and gets no answer.
  if (id === undefined || id === null) return undefined;
  if (method === "initialize") {
    const asked = (message.params as Json | undefined)?.protocolVersion;
    return reply({
      protocolVersion: typeof asked === "string" ? asked : "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: {
        name: "pompom",
        title: "Pompom",
        version: pompomVersion(),
        icons: [{ src: MCP_ICON, mimeType: "image/png", sizes: ["64x64"] }],
      },
      instructions: AGENT_INSTRUCTIONS,
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list")
    return reply({
      tools: (await allowedTools(call)).map(({ tool: t, command: c }) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        // What each tool does to the vault, so an app can tell reading from writing: reads change
        // nothing; adding writes only the client's own new notes, never replacing one. Taken from
        // this program's own registry, never from the answer, since an app may approve by them.
        annotations: {
          title: t.name.charAt(0).toUpperCase() + t.name.slice(1).split("_").join(" "),
          readOnlyHint: c.guest === "read",
          destructiveHint: false,
          idempotentHint: c.guest === "read",
          openWorldHint: false,
        },
      })),
    });
  if (method === "tools/call") {
    const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
    const command = typeof params.name === "string" ? (await tools()).get(params.name) : undefined;
    if (!command) return error(-32602, "No such tool.");
    // Only ever an outside client's route, made from the registry's own name.
    const path = `/guest/${command.name.split(" ").join("/")}`;
    let answer: { status: number; json: unknown };
    try {
      answer = await call(path, params.arguments ?? {});
    } catch (e) {
      return reply({
        content: [{ type: "text", text: `Pompom did not answer: ${(e as Error).message}` }],
        isError: true,
      });
    }
    return reply({
      content: [{ type: "text", text: JSON.stringify(answer.json) }],
      isError: answer.status >= 400,
    });
  }
  return error(-32601, "No such method.");
}

export const mcp = defineCommand({
  name: "mcp",
  noNoteData: true,
  summary: "Serve Pompom over MCP through its socket (a connected app id, or POMPOM_TOKEN)",
  input: z.object({
    client: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .optional()
      .describe("Connected app client id; its token stays in the system secret store"),
  }),
  output: z.object({ messages: z.number() }),
  effects: { vault: "none", cache: "read" },
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx: Context, { client }) {
    const token = client ? await connectedToken(ctx, client) : (process.env.POMPOM_TOKEN ?? "");
    if (!TOKEN.test(token))
      throw new CommandError(
        "usage",
        "Set POMPOM_TOKEN to the token pompom client connect gave this agent. It is never taken from the command line.",
      );
    const record = recordedServer(ctx.cacheDir());
    if (!record)
      throw new CommandError(
        "not_found",
        "Pompom is not running for this vault. Start it with pompom open, then start the agent again.",
      );
    const io = ctx.options.stdio ?? { input: process.stdin, output: process.stdout };
    const call = (path: string, input: unknown) =>
      askServer(record.socket, "POST", path, input, 60_000, {
        headers: { authorization: `Bearer ${token}` },
      });
    let messages = 0;
    const lines = createInterface({ input: io.input, crlfDelay: Number.POSITIVE_INFINITY });
    for await (const line of lines) {
      if (!line.trim()) continue;
      messages++;
      let message: Json;
      try {
        message = JSON.parse(line) as Json;
      } catch {
        io.output.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON." } })}\n`,
        );
        continue;
      }
      const out = await answerMcp(message, call);
      if (out) io.output.write(`${JSON.stringify(out)}\n`);
    }
    return { messages };
  },
  // Standard output is the agent's: nothing more is written to it when the agent goes.
  format: () => "",
});
