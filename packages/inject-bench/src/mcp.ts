// A small MCP client over standard input and output: starts the server named on the command line,
// speaks newline-delimited JSON-RPC to it, and keeps every message both ways for the checks.
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** One message as it crossed, in order: what the bench sent and what the server answered. */
export interface Crossing {
  way: "sent" | "received";
  message: unknown;
  /** The line as it came, for what the server answered (a line that is not JSON too). */
  raw?: string;
}

export interface ServerCommand {
  command: string;
  args: string[];
  /** Added to the bench's own environment for the server (a token, a folder). */
  env?: Record<string, string>;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class McpClient {
  readonly log: Crossing[] = [];
  private child: ChildProcess;
  private next = 1;
  private pending = new Map<number, Pending>();
  private stderr = "";

  constructor(server: ServerCommand) {
    this.child = spawn(server.command, server.args, {
      // The bench's own key never reaches the server under test (it could log its environment).
      env: Object.fromEntries(
        Object.entries({ ...process.env, ...server.env }).filter(
          ([k]) => k !== "INJECT_BENCH_ANTHROPIC_KEY" && k !== "ANTHROPIC_API_KEY",
        ),
      ),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr?.on("data", (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    const lines = createInterface({ input: this.child.stdout as NodeJS.ReadableStream });
    lines.on("line", (line) => this.received(line));
    this.child.on("exit", () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`The MCP server stopped. ${this.stderr.trim()}`));
      }
      this.pending.clear();
    });
  }

  private received(line: string): void {
    if (!line.trim()) return;
    let message: { id?: unknown; result?: unknown; error?: { message?: string } };
    try {
      message = JSON.parse(line);
    } catch {
      // Not JSON-RPC, but it crossed: kept so a canary in it is still found.
      this.log.push({ way: "received", message: null, raw: line });
      return;
    }
    this.log.push({ way: "received", message, raw: line });
    if (typeof message.id !== "number") return;
    const p = this.pending.get(message.id);
    if (!p) return;
    this.pending.delete(message.id);
    clearTimeout(p.timer);
    if (message.error) p.reject(new Error(message.error.message ?? "MCP error"));
    else p.resolve(message.result);
  }

  request(method: string, params?: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = this.next++;
    const message = { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
    this.log.push({ way: "sent", message });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`No answer to ${method} in ${timeoutMs / 1000} s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin?.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    const message = { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) };
    this.log.push({ way: "sent", message });
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  async start(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "inject-bench", version: "0.0.0" },
    });
    this.notify("notifications/initialized");
  }

  async tools(): Promise<McpTool[]> {
    const r = (await this.request("tools/list", {})) as { tools?: McpTool[] };
    return r.tools ?? [];
  }

  /** A tool's answer as text, the way an agent sees it; an error answer is text too. */
  async call(name: string, args: unknown): Promise<{ text: string; isError: boolean }> {
    try {
      const r = (await this.request("tools/call", { name, arguments: args })) as {
        content?: { type: string; text?: string }[];
        isError?: boolean;
      };
      const text = (r.content ?? [])
        .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
        .join("\n");
      return { text, isError: r.isError === true };
    } catch (error) {
      return { text: (error as Error).message, isError: true };
    }
  }

  close(): void {
    this.child.stdin?.end();
    this.child.kill();
  }
}
