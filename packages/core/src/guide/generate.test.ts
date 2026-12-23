import { describe, expect, test } from "vitest";
import { z } from "zod";
import { COMMANDS, onlyOn } from "../commands/all.ts";
import { guide, help } from "../commands/guide-commands.ts";
import { allows, guestMayRun } from "../commands/registry.ts";
import { readFeatures } from "../features.ts";
import { terminalNeedsPrivate } from "../privacy/egress.ts";
import {
  exampleArguments,
  guestData,
  guideData,
  guideMarkdown,
  guideSchema,
  helpData,
  terminalExample,
} from "./generate.ts";

const terminal = COMMANDS.filter((c) => c.clients.includes("cli"));
// Named families, deliberately independent of effects: some change machine records or secrets.
const SENSITIVE = [
  /^(claude-desktop|codex|antigravity) (connect|disconnect)$/,
  /^client connect$/,
  /^forget$/,
  /^(serve|start|stop|restart)$/,
  /^settings /,
  /^import(?: |$)/,
  /^backup(?: |$)/,
  /^restore$/,
  /^(grant|revoke) private$/,
  /^opened close$/,
  /^open$/,
  /^opened choose$/,
];
const RECORD_WRITES = [
  "ask forget",
  "recent forget",
  "spell complete record",
  "spell complete forget",
  "file run",
  "file keep",
  "focus start",
  "focus stop",
  "opened write",
  "opened new",
  "opened restore",
  "doctor",
  "related get",
  "related from",
  "related retry",
  "meaning get",
  "meaning stop",
  "meaning offer",
  "meaning remove",
  "features on",
  "features off",
  "default-app set",
  "default-app restore",
  "update",
  "update set",
  "https remove",
  "notifier install",
  "notifications test",
  "notifications settings",
];

test("every terminal command has deliberate advice; all writes and sensitive commands are ask", () => {
  for (const c of terminal) {
    expect(["use", "ask"], c.name).toContain(c.forAgents);
    if (
      Object.values(c.effects).includes("write") ||
      SENSITIVE.some((r) => r.test(c.name)) ||
      RECORD_WRITES.includes(c.name)
    )
      expect(c.forAgents, c.name).toBe("ask");
  }
  for (const name of RECORD_WRITES)
    expect(
      terminal.some((c) => c.name === name),
      name,
    ).toBe(true);
  for (const pattern of SENSITIVE.filter((r) => !r.source.includes("revoke")))
    expect(
      terminal.some((c) => pattern.test(c.name)),
      pattern.source,
    ).toBe(true);
});

test("help data preserves registry order, arguments, CLI-only flags, descriptions, defaults, effects and output schemas", () => {
  const data = helpData(COMMANDS);
  expect(data.map((c) => c.name)).toEqual(terminal.map((c) => c.name));
  for (const [i, c] of terminal.entries()) {
    const row = data[i];
    expect(row?.summary).toBe(c.summary);
    expect(row?.effects).toEqual(c.effects);
    expect(row?.forAgents).toBe(c.forAgents);
    expect(row?.output).toEqual(z.toJSONSchema(c.output, { io: "output", unrepresentable: "any" }));
    expect(row?.positional.map((a) => a.name)).toEqual(c.positional ?? []);
    const schema = z.toJSONSchema(c.input, { io: "input", unrepresentable: "any" });
    const cli = c.cliOnly ? z.toJSONSchema(c.cliOnly, { io: "input", unrepresentable: "any" }) : {};
    const properties = { ...schema.properties, ...cli.properties };
    expect((row?.options.length ?? 0) + (row?.positional.length ?? 0)).toBe(
      Object.keys(properties).length,
    );
    for (const [name, s] of Object.entries(properties)) {
      if (typeof s === "boolean") continue;
      const arg =
        row?.positional.find((a) => a.name === name) ??
        row?.options.find((a) => a.name === name.replace(/[A-Z]/g, (l) => `-${l.toLowerCase()}`));
      expect(arg, `${c.name}: ${name}`).toMatchObject({
        description: s.description ?? "",
        default: s.default ?? null,
      });
    }
  }
  expect(
    data.find((c) => c.name === "capture submit")?.options.find((a) => a.name === "from")
      ?.description,
  ).toContain("terminal only");
});

test("the shared CLI schema helpers retain types, optional defaults and flag spelling", () => {
  const c = {
    ...help,
    name: "example",
    positional: ["topic"],
    input: z.object({
      topic: z.string().describe("A topic"),
      maxCount: z.number().default(3).describe("How many"),
      enabled: z.boolean().optional(),
      items: z.array(z.string()).optional(),
    }),
    cliOnly: z.object({ from: z.string().optional().describe("A file") }),
  };
  const data = helpData([c])[0];
  expect(data?.positional).toEqual([
    { name: "topic", type: "string", description: "A topic", default: null, required: true },
  ]);
  expect(data?.options).toEqual([
    { name: "max-count", type: "number", description: "How many", default: 3, required: false },
    { name: "enabled", type: "boolean", description: "", default: null, required: false },
    { name: "items", type: "json", description: "", default: null, required: false },
    { name: "from", type: "string", description: "A file", default: null, required: false },
  ]);
  const { forAgents: _advice, ...missing } = help;
  expect(() => helpData([missing])).toThrow("Missing forAgents");
});

describe.each(["read", "append"] as const)("a %s grant", (grant) => {
  test.each([false, true])("lists precisely the offered guest tools with capture=%s", (capture) => {
    const commands = onlyOn(COMMANDS, { ...readFeatures({}), capture });
    const rights = { scope: grant, private: false };
    const tools = guestData(commands, { rights });
    expect(tools.map((t) => t.command)).toEqual(
      commands
        .filter(
          (c) =>
            allows(c, "guest") &&
            (c.guest === "read" || (grant === "append" && c.guest === "append")) &&
            !(c.guestScoped && !c.scoped),
        )
        .map((c) => c.name),
    );
    expect(tools.some((t) => t.name === "note_add")).toBe(grant === "append");
    expect(tools.some((t) => t.name === "capture_submit")).toBe(grant === "append" && capture);
    expect(tools.some((t) => t.name === "client_connect")).toBe(false);
    for (const t of tools) {
      const c = commands.find((c) => c.name === t.command);
      if (!c) throw new Error(`Unknown tool: ${t.command}`);
      // Every field but those for the user alone (`capture submit`'s said).
      const hidden = new Set(c.ownerOnly ?? []);
      const schema = z.toJSONSchema(c.input, { io: "input", unrepresentable: "any" });
      for (const name of hidden) delete schema.properties?.[name];
      expect(t.inputSchema).toEqual(schema);
      expect(c?.input.safeParse(t.example).success, t.name).toBe(true);
      expect(t.effect).toBe(c?.guest === "read" ? "reads" : "adds");
      expect(t.arguments.map((a) => a.name)).toEqual(
        Object.keys((c.input as z.ZodObject).shape).filter((n) => !hidden.has(n)),
      );
    }
    const markdown = guideMarkdown(commands, { rights });
    expect([...markdown.matchAll(/^### (?!pompom )(.+)$/gm)].map((m) => m[1])).toEqual(
      tools.map((t) => t.name),
    );
    // A connected client is given its own tools, not the user's terminal.
    expect(markdown).not.toContain("## In the person's terminal");
    expect(guideData(commands, { rights }).terminal).toEqual([]);
    // Each tool for this grant is one the guest wrapper lets it call, and no other.
    for (const c of commands)
      expect(
        tools.some((t) => t.command === c.name),
        c.name,
      ).toBe(guestMayRun(c, rights));
  });
});

test("a command that reads everything is listed for a client only with Private access, as the wrapper allows", () => {
  const base = COMMANDS.find((c) => c.name === "note read");
  if (!base) throw new Error("note read is missing");
  const { scoped: _scoped, ...rest } = base;
  const unscoped = { ...rest, name: "reads all", guestScoped: true as const };
  for (const scope of ["read", "append"] as const) {
    const names = (p: boolean) =>
      guestData([unscoped], { rights: { scope, private: p } }).map((t) => t.command);
    expect(names(false)).toEqual([]);
    expect(names(true)).toEqual(["reads all"]);
    expect(guestMayRun(unscoped, { scope, private: false })).toBe(false);
  }
});

test("examples come from schemas, validate, and terminal values are shell quoted", () => {
  for (const c of terminal)
    expect(c.input.safeParse(exampleArguments(c)).success, c.name).toBe(true);
  const c = {
    ...help,
    name: "sample",
    positional: ["name"],
    input: z.object({
      name: z.literal("it's $(private) `words`"),
      maxCount: z.number().default(2),
    }),
  };
  expect(terminalExample(c)).toBe("pompom sample 'it'\\''s $(private) `words`' --max-count '2'");
});

test("guide and help are note-free localWhen commands, and guide remains server-capable", () => {
  for (const c of [guide, help]) {
    expect(c.needsVault).toBe(false);
    expect(c.noNoteData).toBe(true);
    expect(c.local).toBeUndefined();
    expect(c.localWhen?.({})).toBe(true);
    expect(c.effects).toEqual({ vault: "none", cache: "none" });
  }
  expect(allows(guide, "guest")).toBe(true);
  expect(allows(help, "guest")).toBe(false);
  const data = guideData(COMMANDS);
  expect(guideSchema.safeParse(data).success).toBe(true);
  expect(data.terminal).toEqual(helpData(COMMANDS));
  expect(data.tools).toEqual(guestData(COMMANDS));
  expect(data.markdown).toContain("## In the person's terminal");
});

describe("commands the terminal refuses without its Private access", () => {
  const data = helpData(COMMANDS);
  const markdown = guideMarkdown(COMMANDS);
  const full = guideMarkdown(COMMANDS, { full: true });

  test("help data and the guide mark exactly those the terminal's check refuses", () => {
    const byName = new Map(COMMANDS.map((c) => [c.name, c]));
    for (const c of data) {
      const command = byName.get(c.name);
      if (!command) throw new Error(`Unknown: ${c.name}`);
      expect({ name: c.name, marked: c.needsPrivateAccess }).toEqual({
        name: c.name,
        marked: terminalNeedsPrivate(command),
      });
      const section = full.split(`\n### pompom ${c.name}\n`)[1]?.split("\n### ")[0] ?? "";
      expect({ name: c.name, line: section.includes("\nNeeds Private access.\n") }).toEqual({
        name: c.name,
        line: c.needsPrivateAccess,
      });
      const row = markdown.split("\n").find((l) => l.startsWith(`- \`pompom ${c.name}\`: `)) ?? "";
      expect({ name: c.name, index: row.includes("Needs Private access") }).toEqual({
        name: c.name,
        index: c.needsPrivateAccess,
      });
    }
  });

  test("writing a note is marked, searching and the guide are not, and the guide says who can allow it", () => {
    const marked = (name: string) => data.find((c) => c.name === name)?.needsPrivateAccess;
    expect(marked("note new")).toBe(true);
    expect(marked("daily append")).toBe(true);
    expect(marked("search")).toBe(false);
    expect(marked("guide")).toBe(false);
    expect(markdown).toContain(
      "Commands marked “Needs Private access” are refused until the person lets the terminal see Private notes in Pompom's settings.",
    );
  });
});

describe("the terminal part: an index by default, the whole reference on request (7 November 2026)", () => {
  const index = guideMarkdown(COMMANDS);
  const full = guideMarkdown(COMMANDS, { full: true });
  const terminal = (m: string) => m.split("\n## In the person's terminal\n")[1] ?? "";

  test("one line per terminal command, each saying whether to ask, and where the rest is", () => {
    const rows = terminal(index)
      .split("\n")
      .filter((l) => l.startsWith("- `pompom "));
    expect(rows.map((r) => r.slice(10, r.indexOf("`:")))).toEqual(
      helpData(COMMANDS).map((c) => c.name),
    );
    for (const c of helpData(COMMANDS)) {
      const row = rows.find((r) => r.startsWith(`- \`pompom ${c.name}\`: `)) ?? "";
      expect({ name: c.name, ask: row.includes("ask: only when the person asks") }).toEqual({
        name: c.name,
        ask: c.forAgents === "ask",
      });
    }
    expect(terminal(index)).toContain("run `pompom <command> --help` for its arguments");
    expect(terminal(index)).not.toContain("```sh");
  });

  test("the index is a fraction of the whole reference, which keeps every example", () => {
    expect(terminal(index).length * 3).toBeLessThan(terminal(full).length);
    expect(terminal(full).match(/```sh/g)?.length).toBe(helpData(COMMANDS).length);
  });
});
