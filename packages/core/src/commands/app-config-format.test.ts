import { expect, test } from "vitest";
import { editJson, editToml, jsonEntry, tomlEntry } from "./app-config-format.ts";

const entry = { command: "/install/current/bin/pompom", args: ["mcp", "--client", "aabbccddeeff"] };
for (const position of ["first", "middle", "last", "only"]) {
  test(`JSON removes the ${position} entry without changing other property bytes`, () => {
    const other = '"other": { "command": "other", "args": ["中文"] }';
    const third = '"third": {"command":"third"}';
    const own = `"pompom": ${JSON.stringify(entry)}`;
    const items =
      position === "first"
        ? [own, other]
        : position === "middle"
          ? [other, own, third]
          : position === "last"
            ? [other, own]
            : [own];
    const text = `{ "mcpServers": { ${items.join(",\n")} }, "theme": "dark" }\n`;
    const changed = editJson(text);
    expect(JSON.parse(changed).mcpServers.pompom).toBeUndefined();
    if (position !== "only") expect(changed).toContain(other);
    expect(changed).toContain('"theme": "dark"');
    expect(jsonEntry(editJson(changed, entry))).toEqual(entry);
  });
}
test("JSON rejects duplicates and non-object server maps, and creates a missing map", () => {
  for (const text of [
    '{"mcpServers":null}',
    '{"mcpServers":[]}',
    '{"mcpServers":{},"mcpServers":{}}',
    '{"mcpServers":{"other":{},"other":{}}}',
  ])
    expect(() => editJson(text, entry)).toThrow(/parse/);
  expect(jsonEntry(editJson('{"theme": "dark"}\n', entry))).toEqual(entry);
});
test("TOML preserves quoted project and other server tables, multiline values and CRLF", () => {
  const before =
    '# project settings\r\n[projects."/Users/a/another project"]\r\ntrust_level = "trusted"\r\n[mcp_servers.other]\r\ncommand = "other"\r\nargs = [\r\n "中文", # a comment\r\n]\r\nnotes = """\r\n[mcp_servers.pompom]\r\nThis is a string, not a table.\r\n"""\r\n';
  const changed = editToml(before, entry);
  expect(changed.startsWith(before)).toBe(true);
  expect(tomlEntry(changed)).toEqual(entry);
  expect(editToml(changed)).toBe(before);
});
test("TOML edits only the named table and its children, including quoted table names", () => {
  const other = '[mcp_servers.other]\ncommand = "other"\n';
  const text =
    '["mcp_servers".\'pompom\']\ncommand = "old"\n[mcp_servers.pompom.env]\nVAR = "value"\n' +
    other;
  expect(editToml(text)).toBe(other);
  expect(tomlEntry(editToml(text, entry))).toEqual(entry);
});
test("TOML refuses malformed, duplicate or unsupported layouts before editing", () => {
  for (const text of [
    'model = "unterminated',
    '[mcp_servers.other\ncommand = "x"',
    "key = true\nkey = false\n",
    "[other]\n[other]\n",
    "key = nope\n",
    'key = ["x"\n',
    "key = { a = 1, }\n",
    "key = 01\n",
    'mcp_servers = { other = { command = "x" } }\n',
    'mcp_servers.other.command = "x"\n',
    '[[skills.config]]\npath="x"\n',
    "key = 2026-10-23\n",
    "[x]\nkey = 1\n[x.key]\nb = 2\n",
  ])
    expect(() => editToml(text, entry), text).toThrow(/parse/);
});

test("TOML keeps comments before unrelated tables and recognises a Pompom child on its own", () => {
  const other =
    '\n# This server belongs to the other project.\n[mcp_servers.other]\ncommand = "other"\n';
  const text = `[mcp_servers.pompom]\ncommand = "old"\n${other}`;
  expect(editToml(text)).toBe(other);
  expect(tomlEntry('[mcp_servers.pompom.env]\nNAME = "old"\n')).toEqual({});
});
