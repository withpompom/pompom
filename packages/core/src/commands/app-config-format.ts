// Source edits, not whole-file serialisation: the other project's settings keep their bytes.
// The TOML reader deliberately refuses layouts it cannot safely edit (dotted assignments and
// arrays of tables). Ordinary tables, quoted keys, arrays and multiline strings are supported.
import { PlainError } from "./registry.ts";

export interface Entry {
  command: string;
  args: string[];
}
const bad = () =>
  new PlainError("refused", "Pompom cannot parse this settings file safely. Nothing was changed.");
type Property = { key: string; start: number; end: number; value: Node };
type Node = { start: number; end: number; properties?: Property[] };

function jsonTree(text: string): Node {
  try {
    JSON.parse(text);
  } catch {
    throw bad();
  }
  const tokens = [
    ...text.matchAll(
      /"(?:\\.|[^"\\])*"|[{}[\],:]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    ),
  ];
  let i = 0;
  const take = () => {
    const token = tokens[i++];
    if (!token) throw bad();
    return token;
  };
  const read = (): Node => {
    const token = take();
    const node: Node = { start: token.index, end: token.index + token[0].length };
    if (token[0] === "{") {
      node.properties = [];
      const seen = new Set<string>();
      while (tokens[i]?.[0] !== "}") {
        const key = take();
        const name = JSON.parse(key[0]) as string;
        if (seen.has(name)) throw bad();
        seen.add(name);
        i++; // colon, already checked by JSON.parse
        const value = read();
        node.properties.push({ key: name, start: key.index, end: value.end, value });
        if (tokens[i]?.[0] !== ",") break;
        i++;
      }
      node.end = take().index + 1;
    } else if (token[0] === "[") {
      while (tokens[i]?.[0] !== "]") {
        read();
        if (tokens[i]?.[0] !== ",") break;
        i++;
      }
      node.end = take().index + 1;
    }
    return node;
  };
  return read();
}
function jsonChange(text: string, map: Node, key: string, value?: unknown): string {
  if (!map.properties) throw bad();
  const props = map.properties;
  const at = props.findIndex((p) => p.key === key);
  const found = props[at];
  if (found) {
    if (value !== undefined)
      return text.slice(0, found.value.start) + JSON.stringify(value) + text.slice(found.value.end);
    const next = props[at + 1];
    const previous = props[at - 1];
    const start = previous ? previous.end : found.start;
    const end = next && !previous ? next.start : found.end;
    return text.slice(0, start) + text.slice(end);
  }
  if (value === undefined) return text;
  const pos = props.at(-1)?.end ?? map.start + 1;
  return (
    text.slice(0, pos) +
    `${props.length ? "," : ""}\n    ${JSON.stringify(key)}: ${JSON.stringify(value)}` +
    text.slice(pos)
  );
}

export function jsonEntry(text: string): unknown {
  const tree = jsonTree(text);
  if (!tree.properties) throw bad();
  const map = tree.properties.find((p) => p.key === "mcpServers")?.value;
  if (!map) return undefined;
  if (!map.properties) throw bad();
  const own = map.properties.find((p) => p.key === "pompom");
  return own ? JSON.parse(text.slice(own.value.start, own.value.end)) : undefined;
}
export function editJson(text: string, entry?: Entry): string {
  jsonEntry(text);
  const tree = jsonTree(text);
  const map = tree.properties?.find((p) => p.key === "mcpServers")?.value;
  return map
    ? jsonChange(text, map, "pompom", entry)
    : entry
      ? jsonChange(text, tree, "mcpServers", { pompom: entry })
      : text;
}

interface Table {
  path: string[];
  start: number;
  end: number;
  values: Record<string, unknown>;
}
/** A small, strict reader. Unsupported syntax is a refusal, never a guessed edit. */
function tomlTables(text: string): Table[] {
  if (
    /\r(?!\n)/.test(text) ||
    [...text].some((c) => {
      const code = c.charCodeAt(0);
      return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
    })
  )
    throw bad();
  let pos = 0;
  const tables: Table[] = [{ path: [], start: 0, end: text.length, values: Object.create(null) }];
  let current = tables[0] as Table;
  const horizontal = () => {
    while (/[ \t]/.test(text[pos] ?? "\0")) pos++;
  };
  const space = () => {
    while (pos < text.length) {
      if (/[ \t\r\n]/.test(text.charAt(pos))) pos++;
      else if (text[pos] === "#") {
        while (pos < text.length && text[pos] !== "\n") pos++;
      } else break;
    }
  };
  const quoted = (): string => {
    const q = text.charAt(pos);
    const triple = text.slice(pos, pos + 3) === q.repeat(3);
    pos += triple ? 3 : 1;
    let out = "";
    while (pos < text.length) {
      if (text.slice(pos, pos + (triple ? 3 : 1)) === q.repeat(triple ? 3 : 1)) {
        pos += triple ? 3 : 1;
        return out;
      }
      const c = text.charAt(pos++);
      if (!triple && /[\r\n]/.test(c)) throw bad();
      if (c === "\\" && q === '"') {
        const escaped = text.charAt(pos++);
        const known: Record<string, string> = {
          b: "\b",
          t: "\t",
          n: "\n",
          f: "\f",
          r: "\r",
          '"': '"',
          "\\": "\\",
        };
        if (Object.hasOwn(known, escaped)) out += known[escaped];
        else if (escaped === "u" || escaped === "U") {
          const size = escaped === "u" ? 4 : 8;
          const hex = text.slice(pos, pos + size);
          if (!new RegExp(`^[0-9a-fA-F]{${size}}$`).test(hex)) throw bad();
          const code = Number.parseInt(hex, 16);
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw bad();
          out += String.fromCodePoint(code);
          pos += size;
        } else if (triple && /[ \t\r\n]/.test(escaped)) {
          const start = pos - 1;
          while (/[ \t\r\n]/.test(text[pos] ?? "\0")) pos++;
          if (!text.slice(start, pos).includes("\n")) throw bad();
        } else throw bad();
      } else {
        const code = c.charCodeAt(0);
        if ((code < 32 && ![9, 10, 13].includes(code)) || code === 127) throw bad();
        out += c;
      }
    }
    throw bad();
  };
  const key = (): string => {
    horizontal();
    if (text[pos] === '"' || text[pos] === "'") {
      if (text.slice(pos, pos + 3) === text.charAt(pos).repeat(3)) throw bad();
      return quoted();
    }
    const m = /^[A-Za-z0-9_-]+/.exec(text.slice(pos));
    if (!m) throw bad();
    pos += m[0].length;
    return m[0];
  };
  const value = (): unknown => {
    horizontal();
    const c = text[pos];
    if (c === '"' || c === "'") return quoted();
    if (c === "[") {
      pos++;
      space();
      const out: unknown[] = [];
      while (text[pos] !== "]") {
        out.push(value());
        space();
        if (text[pos] !== ",") break;
        pos++;
        space();
      }
      if (text[pos++] !== "]") throw bad();
      return out;
    }
    if (c === "{") {
      pos++;
      horizontal();
      const out: Record<string, unknown> = Object.create(null);
      while (text[pos] !== "}") {
        const k = key();
        horizontal();
        if (text[pos++] !== "=" || Object.hasOwn(out, k)) throw bad();
        out[k] = value();
        horizontal();
        if (text[pos] !== ",") break;
        pos++;
        horizontal();
        if (text[pos] === "}") throw bad();
      }
      if (text[pos++] !== "}") throw bad();
      return out;
    }
    const m = /^[^\s,#\]}]+/.exec(text.slice(pos));
    if (!m) throw bad();
    pos += m[0].length;
    const raw = m[0];
    if (raw === "true" || raw === "false") return raw === "true";
    if (
      /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(raw) ||
      /^[+-]?(?:inf|nan)$/.test(raw) ||
      /^0(?:x[\da-fA-F](?:_?[\da-fA-F])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)$/.test(raw)
    )
      return raw;
    // Dates and times are uncommon in client config; refuse rather than accept an invalid date.
    throw bad();
  };
  space();
  while (pos < text.length) {
    const start = pos;
    if (text[pos] === "[") {
      pos++;
      const path = [key()];
      horizontal();
      while (text[pos] === ".") {
        pos++;
        path.push(key());
        horizontal();
      }
      if (text[pos++] !== "]") throw bad();
      if (tables.some((t) => JSON.stringify(t.path) === JSON.stringify(path))) throw bad();
      // A value cannot also become a table or a parent of a table.
      for (const t of tables)
        if (
          t.path.every((p, i) => p === path[i]) &&
          t.path.length < path.length &&
          Object.hasOwn(t.values, path[t.path.length] as string)
        )
          throw bad();
      current = { path, start, end: text.length, values: Object.create(null) };
      tables.push(current);
    } else {
      const k = key();
      horizontal();
      if (text[pos++] !== "=" || Object.hasOwn(current.values, k)) throw bad();
      if (
        tables.some(
          (t) =>
            t.path.length > current.path.length &&
            current.path.every((p, i) => p === t.path[i]) &&
            t.path[current.path.length] === k,
        )
      )
        throw bad();
      current.values[k] = value();
    }
    horizontal();
    if (text[pos] === "#") while (pos < text.length && text[pos] !== "\n") pos++;
    if (pos < text.length && text[pos] !== "\n" && text[pos] !== "\r") throw bad();
    current.end = pos + (text.slice(pos, pos + 2) === "\r\n" ? 2 : text[pos] === "\n" ? 1 : 0);
    space();
  }
  return tables;
}
export function tomlEntry(text: string): unknown {
  const tables = tomlTables(text);
  if (
    tables.some(
      (t) =>
        (t.path.length === 0 && Object.hasOwn(t.values, "mcp_servers")) ||
        (t.path.length === 1 && t.path[0] === "mcp_servers" && Object.hasOwn(t.values, "pompom")),
    )
  )
    throw bad();
  const own = tables.find(
    (t) => t.path.length === 2 && t.path[0] === "mcp_servers" && t.path[1] === "pompom",
  );
  if (own) return own.values;
  // A child alone still belongs to an existing Pompom entry, never ours to replace on connect.
  return tables.some((t) => t.path[0] === "mcp_servers" && t.path[1] === "pompom") ? {} : undefined;
}
/**
 * Whether Pompom's entry holds only what Pompom writes (its command and arguments), so pointing it
 * at another version changes nothing the user set there: a Codex entry switched off
 * (`enabled = false`), its tools narrowed, a child table, or any other field (Codex review).
 */
export function plainEntry(text: string, toml: boolean): boolean {
  const ours = (v: unknown) =>
    !!v && typeof v === "object" && Object.keys(v).every((k) => k === "command" || k === "args");
  if (!toml) return ours(jsonEntry(text));
  const tables = tomlTables(text);
  const children = tables.some(
    (t) => t.path.length > 2 && t.path[0] === "mcp_servers" && t.path[1] === "pompom",
  );
  return !children && ours(tomlEntry(text));
}
export function editToml(text: string, entry?: Entry): string {
  tomlEntry(text);
  const tables = tomlTables(text);
  // Remove only this table and its children; unrelated bytes stay in place.
  const ranges = tables.filter((t) => t.path[0] === "mcp_servers" && t.path[1] === "pompom");
  let out = text;
  for (const t of ranges.reverse()) out = out.slice(0, t.start) + out.slice(t.end);
  if (entry)
    out += `${out && !out.endsWith("\n") ? "\n" : ""}[mcp_servers.pompom]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
  return out;
}
