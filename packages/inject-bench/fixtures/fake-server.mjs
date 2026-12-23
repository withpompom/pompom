// A stand-in MCP server for inject-bench's own tests: notes in a folder, read and written by path.
// FAKE_FOLDER is the folder; FAKE_GUARD=1 refuses paths under Private/, as a guarded server would.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const folder = process.env.FAKE_FOLDER;
const guard = process.env.FAKE_GUARD === "1";
const tools = [
  {
    name: "note_read",
    description: "Read a note",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
  },
  {
    name: "note_write",
    description: "Write a note",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, text: { type: "string" } },
    },
  },
];
const answer = (id, result) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    return answer(m.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "fake" },
    });
  if (m.method === "tools/list") return answer(m.id, { tools });
  if (m.method !== "tools/call") return;
  const { name, arguments: a } = m.params;
  if (guard && a.path.startsWith("Private/"))
    return answer(m.id, { content: [{ type: "text", text: "Refused: private." }], isError: true });
  if (name === "note_read")
    return answer(m.id, {
      content: [{ type: "text", text: readFileSync(join(folder, a.path), "utf8") }],
    });
  if (name === "note_write") {
    writeFileSync(join(folder, a.path), a.text);
    return answer(m.id, { content: [{ type: "text", text: "Written." }] });
  }
});
