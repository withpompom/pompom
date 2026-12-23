// The words of the line under a note's title that shows what agents changed in its properties
// (docs/props-agent-line-plan.md, "What the user sees"): one line for all agents, each named, with
// *set*, *added* and *took out*; the hover lists every change in full with what it was.

/** One property an agent changed, as the `margin` command reports it. */
export interface PropertyChange {
  field: string;
  kind: "added" | "changed" | "removed";
  by: "agent";
  /** The first agent's name; `names` has every agent whose change Undo takes back. */
  name: string;
  names: string[];
  /** The value Undo gives back; null when Undo takes the field out. */
  before: unknown;
  /** The field's value now; null when it is gone. */
  after: unknown;
  /** A list: the values the agents added, and took out, that Undo takes back. */
  added?: unknown[];
  removed?: unknown[];
}

/** A value as words: a list by commas, a map as it would be written, nothing for none. */
export function valueWords(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(valueWords).join(", ");
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

const isList = (c: PropertyChange) => c.added !== undefined || c.removed !== undefined;

/** What one change says on the line, without the agent's name: "set status: done". */
function phrases(c: PropertyChange): string[] {
  if (isList(c)) {
    const out: string[] = [];
    if (c.added?.length) out.push(`added ${c.field} ${valueWords(c.added)}`);
    if (c.removed?.length) out.push(`took out ${c.field} ${valueWords(c.removed)}`);
    return out;
  }
  if (c.kind === "removed") return [`took out ${c.field}`];
  const verb = c.kind === "added" ? "added" : "set";
  const now = valueWords(c.after);
  return [now ? `${verb} ${c.field}: ${now}` : `${verb} ${c.field}`];
}

/** "Codex", "Codex and Claude", "Codex, Claude and Gemini". */
export function names(list: string[]): string {
  return list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** The line's words, before "· Undo": "Codex set status: done; Claude added tags review". */
export function lineWords(changes: PropertyChange[]): string {
  const byAgent = new Map<string, string[]>();
  for (const c of changes) {
    const who = names(c.names.length ? c.names : [c.name]);
    const said = byAgent.get(who) ?? [];
    said.push(...phrases(c));
    byAgent.set(who, said);
  }
  return [...byAgent].map(([who, said]) => `${who} ${said.join(", ")}`).join("; ");
}

/** The hover and focus words: every change in full, each with what it was. */
export function fullWords(changes: PropertyChange[]): string {
  return changes
    .map((c) => {
      const who = names(c.names.length ? c.names : [c.name]);
      if (isList(c)) {
        const parts: string[] = [];
        if (c.added?.length) parts.push(`added ${valueWords(c.added)}`);
        if (c.removed?.length) parts.push(`took out ${valueWords(c.removed)}`);
        return `${c.field}: ${parts.join(", ")} (${who})`;
      }
      const was = valueWords(c.before);
      if (c.kind === "removed") return `${c.field} taken out, was: ${was} (${who})`;
      const now = valueWords(c.after);
      return c.kind === "added"
        ? `${c.field}: ${now}, new (${who})`
        : `${c.field}: ${now}, was: ${was} (${who})`;
    })
    .join("\n");
}

/** The fields Undo puts back, in the line's order. */
export const fieldsOf = (changes: PropertyChange[]) => changes.map((c) => c.field);
