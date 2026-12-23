// Change only the icon's YAML entry. Source ranges keep other properties and the body byte for byte.
import { iconOf } from "@pompom/emoji";
import { CommandError } from "../commands/registry.ts";
import { propertiesAt, topEnding, withoutBlock, yamlIn } from "../markdown/properties-at.ts";
import { isMap, isNode, isScalar, parseDocument, visit } from "../yaml-quiet.ts";

export function editIcon(
  written: string,
  change: { set: string } | { clear: true },
): { text: string; icon?: string } {
  // The properties are found where the parser finds them, after a byte order mark (Codex review: a
  // second block above them would have turned a private tag into words).
  const text = written;
  const icon = "set" in change ? iconOf(change.set) : undefined;
  if ("set" in change && icon === undefined)
    throw new CommandError("usage", "An icon is one emoji.");
  const result = (text: string) => ({ text, ...(icon ? { icon } : {}) });
  const eol = topEnding(text);
  const at = propertiesAt(text);
  const refuse = () => {
    throw new CommandError("refused", "The note's properties need editing by hand first.");
  };
  if (at.kind === "none") {
    if (!icon) return { text };
    if (at.rule) return refuse();
    // As the editor writes it (live/noteIcon.ts): no blank line added, so clearing gives it back.
    const block = `---${eol}icon: ${JSON.stringify(icon)}${eol}---${eol}`;
    return result(text.slice(0, at.start) + block + text.slice(at.start));
  }
  if (at.kind === "open") return refuse();
  const offset = at.from;
  const yaml = yamlIn(text, at);
  const doc = parseDocument(yaml);
  if (doc.errors.length || (doc.contents !== null && !isMap(doc.contents))) return refuse();
  let shared = false;
  visit(doc, {
    Alias() {
      shared = true;
      return visit.BREAK;
    },
  });
  if (shared) return refuse();
  const map = isMap(doc.contents) ? doc.contents : undefined;
  const pair = map?.items.find((p) => isScalar(p.key) && p.key.value === "icon");
  if (!pair && !icon) return { text };
  // Flow maps have no separate property lines to edit without rewriting their neighbours.
  if (map?.flow) return refuse();
  if (!pair) {
    const indent = map?.range
      ? (/^ */.exec(yaml.slice(yaml.lastIndexOf("\n", map.range[0] - 1) + 1))?.[0] ?? "")
      : "";
    return result(
      `${text.slice(0, at.to)}${indent}icon: ${JSON.stringify(icon)}${eol}${text.slice(at.to)}`,
    );
  }
  if (!isScalar(pair.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range)
    return refuse();
  if (icon && isScalar(pair.value) && iconOf(pair.value.value) === icon) return result(text);
  const [keyStart, keyEnd] = pair.key.range;
  const [valueStart, valueEnd] = pair.value.range;
  const lineStart = yaml.lastIndexOf("\n", keyStart - 1) + 1;
  // Explicit keys and anchors need more than a line edit. Never leave a dangling anchor or tag.
  if (!/^ *$/.test(yaml.slice(lineStart, keyStart))) return refuse();
  const between = yaml.slice(keyEnd, valueStart);
  if (!/^:[ \t]*$/.test(between) || yaml.slice(valueStart, valueEnd).includes("\n")) {
    // A list, null or block value may span lines. Replace its whole entry, preserving later comments.
    if (/[&*!]/.test(between)) return refuse();
  }
  if (icon && /^:[ \t]*$/.test(between) && !yaml.slice(valueStart, valueEnd).includes("\n")) {
    const space = valueStart === valueEnd && !between.endsWith(" ") ? " " : "";
    return result(
      text.slice(0, offset + valueStart) +
        space +
        JSON.stringify(icon) +
        text.slice(offset + valueEnd),
    );
  }
  let end = Math.max(valueEnd, keyEnd);
  if (yaml[end - 1] !== "\n") {
    const newline = yaml.indexOf("\n", end);
    end = newline < 0 ? yaml.length : newline + 1;
  }
  // The icon the block's only entry: clearing it takes the block too, as setting it made it, so
  // set then clear leaves the note as it was (as the editor does, live/noteIcon.ts).
  if (
    !icon &&
    map?.items.length === 1 &&
    !yaml.slice(0, lineStart).trim() &&
    !yaml.slice(end).trim()
  )
    // Words that start with a fence line would become the properties (a private tag in them read
    // as a comment): the block is kept, empty, then (Codex recheck).
    return result(withoutBlock(text, at));
  const replacement = icon
    ? `${yaml.slice(lineStart, keyStart)}icon: ${JSON.stringify(icon)}${eol}`
    : "";
  return result(text.slice(0, offset + lineStart) + replacement + text.slice(offset + end));
}
