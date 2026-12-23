// Item 2 of docs/test-patterns-plan.md: Put back over generated, messy properties. The blocks are made
// from the edge catalogue's YAML entries (packages/testkit, dimension "yaml": `#` inside `|`, `|+`,
// `>-`, comments between keys, flow lists and maps, every quoting style, `:` in a value, YAML 1.1's
// booleans, dates, anchors, number and boolean keys), with Windows line ends, a byte order mark and
// Chinese keys. The rule (5): either Put back refuses and writes nothing, or every byte outside the
// claimed field is the same, the claimed field reads back as given, and every other field reads as before.
import { edgesOf } from "@pompom/testkit";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import type { ClaimedProperty } from "../history/property-claims.ts";
import { frontMatterAt, propertiesBack } from "./property-put-back.ts";
import { CommandError } from "./registry.ts";

type Entry = { id: string; text: string; keys: string[] };

const keysOf = (yaml: string): string[] => {
  const js = parseDocument(yaml).toJS();
  return js && typeof js === "object" ? Object.keys(js) : [];
};

// Entries that only make sense as the whole block: an indented block, one with its own line ends,
// an empty one, and two keys of one name.
const ALONE = new Set(["yaml.indented", "yaml.crlf", "yaml.empty", "yaml.duplicate-keys"]);
const ALL: Entry[] = edgesOf("yaml").map((e) => ({
  id: e.id,
  text: e.value as string,
  keys: keysOf(e.value as string),
}));
const JOINABLE = ALL.filter((e) => !ALONE.has(e.id));
// Chinese keys and a value of mixed text, beside the catalogue's.
const CHINESE: Entry[] = [
  { id: "zh.key", text: "标题: 读书笔记\n", keys: ["标题"] },
  { id: "zh.list", text: "标签:\n  - 中文\n  - mixed 词\n", keys: ["标签"] },
];

const claim = (field: string, back?: unknown): ClaimedProperty =>
  back === undefined
    ? { field, agents: ["Codex"], kind: "added" }
    : { field, agents: ["Codex"], kind: "changed", back };

const yamlOf = (text: string): string => {
  const at = frontMatterAt(text);
  return at ? text.slice(at.from, at.to) : "";
};
const readJs = (yaml: string): Record<string, unknown> => {
  const js = parseDocument(yaml).toJS();
  return js && typeof js === "object" ? (js as Record<string, unknown>) : {};
};

/** Runs Put back; null when it refused (a command error, nothing written). */
function putBack(text: string, was: string, c: ClaimedProperty): string | null {
  try {
    return propertiesBack(text, was, [c]);
  } catch (e) {
    if (e instanceof CommandError && e.code === "refused") return null;
    throw e;
  }
}

const BACKS = fc.oneof(
  fc.constantFrom<unknown>(
    "put back",
    "中文 words",
    "# not a comment",
    "Q: why?",
    "no",
    "2026-12-01",
    "",
    42,
    true,
    null,
    ["a", "b, c"],
    { city: "Leeds" },
  ),
  fc.string({ maxLength: 12 }),
);

describe("Put back over the edge catalogue's properties", () => {
  it("generated blocks: refused, or every untouched byte kept and every field read back", () => {
    let wrote = 0;
    let refused = 0;
    let skipped = 0;
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...JOINABLE, ...CHINESE], { minLength: 1, maxLength: 6 }),
        fc.nat(),
        fc.constantFrom("changed", "fresh", "removed", "added"),
        BACKS,
        fc.boolean(),
        fc.boolean(),
        (picked, n, kind, back, crlf, bom) => {
          // Keep the entries whose keys no earlier entry has, so the block has one key per field.
          const seen = new Set<string>();
          const entries = picked.filter((e) => {
            if (e.keys.some((k) => seen.has(k))) return false;
            for (const k of e.keys) seen.add(k);
            return true;
          });
          const eol = (s: string) => (crlf ? s.replace(/\n/g, "\r\n") : s);
          const block = entries.map((e) => e.text).join("");
          const note = (yaml: string) =>
            `${bom ? "\uFEFF" : ""}${eol(`---\n${yaml}---\n# Body\n中文 line [[link]]\n`)}`;
          const body = eol("---\n# Body\n中文 line [[link]]\n");
          let text: string;
          let was: string;
          let c: ClaimedProperty;
          let target: Entry | undefined;
          if (kind === "added") {
            was = note(block);
            text = note(`${block}agentfield: 1\n`);
            c = claim("agentfield");
          } else if (kind === "changed" || kind === "fresh") {
            target = entries[n % entries.length] as Entry;
            const field = target.keys[n % Math.max(1, target.keys.length)];
            if (field === undefined) {
              skipped++;
              return;
            }
            if (kind === "changed") {
              // An agent's change, made as core makes one; Undo gives the checkpoint's own value back.
              was = note(block);
              const changed = putBack(was, was, claim(field, "set by agent"));
              if (changed === null) {
                skipped++;
                return;
              }
              text = changed;
              c = claim(field, readJs(yamlOf(was))[field]);
            } else {
              // A value of yours or the agents', not the checkpoint's: written fresh in its place.
              text = note(block);
              was = text;
              c = claim(field, back);
            }
          } else {
            // Taken out by an agent: only an entry holding one field, so its lines are all of it.
            const single = entries.filter((e) => e.keys.length === 1);
            if (single.length === 0) {
              skipped++;
              return;
            }
            target = single[n % single.length] as Entry;
            was = note(block);
            text = note(block.replace(target.text, ""));
            c = claim(target.keys[0] as string, readJs(eol(block))[target.keys[0] as string]);
          }
          const out = putBack(text, was, c);
          if (out === null) {
            refused++;
            return;
          }
          wrote++;
          // A change or an added field undone: the note exactly as the checkpoint had it.
          if (kind === "changed" || kind === "added") expect(out).toBe(was);
          // The body and the byte order mark, byte for byte.
          expect(out.startsWith("\uFEFF")).toBe(bom);
          expect(out.endsWith(body)).toBe(true);
          // Every entry that does not hold the claimed field keeps its bytes.
          for (const e of entries)
            if (e !== target && !e.keys.includes(c.field)) expect(out).toContain(eol(e.text));
          // The claimed field reads back as given, every other field as before.
          const before = readJs(yamlOf(text));
          const after = readJs(yamlOf(out));
          if (kind === "added") expect(after).not.toHaveProperty("agentfield");
          else expect(after[c.field]).toEqual(c.back);
          for (const k of Object.keys(before))
            if (k !== c.field)
              expect(after[k], `${k} in ${JSON.stringify(out)}`).toEqual(before[k]);
          for (const k of Object.keys(after))
            if (k !== c.field) expect(Object.hasOwn(before, k)).toBe(true);
        },
      ),
      { numRuns: 400, seed: 20261129 },
    );
    // Refusing or skipping everything would pass the checks above: most blocks must be written.
    expect(wrote, `refused ${refused}, skipped ${skipped}`).toBeGreaterThanOrEqual(300);
  });

  it("each entry alone: refused, or the note byte for byte as the checkpoint had it", () => {
    for (const e of ALL) {
      for (const crlf of [false, true]) {
        const eol = (s: string) => (crlf ? s.replace(/(?<!\r)\n/g, "\r\n") : s);
        const was = eol(`---\n${e.text}---\nBody\n`);
        const field = e.keys[0];
        // The agent's line at the block's own indent, so the block still reads.
        const indent = /^[ ]*/.exec(e.text)?.[0] ?? "";
        const cases: [string, ClaimedProperty][] = [
          [eol(`---\n${e.text}${indent}agentfield: x\n---\nBody\n`), claim("agentfield")],
        ];
        if (field !== undefined) {
          // An agent's change made as core makes one, undone with the checkpoint's own value.
          const changed = putBack(was, was, claim(field, "set by agent"));
          if (changed === null)
            expect(["yaml.duplicate-keys", "yaml.anchors"], `${e.id} refused`).toContain(e.id);
          else cases.push([changed, claim(field, readJs(yamlOf(was))[field])]);
        }
        for (const [text, c] of cases) {
          const out = putBack(text, was, c);
          if (out === null) {
            // Only two keys of one name, or an alias that would lose its anchor, are refused.
            expect(["yaml.duplicate-keys", "yaml.anchors"], `${e.id} refused`).toContain(e.id);
            continue;
          }
          const after = readJs(yamlOf(out));
          if (c.kind === "added") expect(after, e.id).not.toHaveProperty("agentfield");
          else expect(after[c.field], e.id).toEqual(c.back);
          for (const [k, v] of Object.entries(readJs(yamlOf(was))))
            expect(after[k], `${e.id}: ${k}`).toEqual(v);
          // Byte for byte as the checkpoint had it; an indented block alone is written whole so that
          // it still reads ("writes an indented block whole", property-put-back.test.ts).
          if (e.id !== "yaml.indented") expect(out, `${e.id} ${c.kind}`).toBe(was);
        }
      }
    }
  });
});
