// The few sentences beside the Graph's picture, worked out from the map and never from a model: at
// most four, each said only when it is true and worth saying, each lighting what it names.
import type { Facts } from "./facts.ts";
import { alone, apartPairs, dayWords, GROWN_MS, grown, mostlyIn, plural } from "./ways.ts";

export interface Sentence {
  text: string;
  /** What a click on it lights. */
  notes: string[];
  topics: number[];
}

export function summary(f: Facts): Sentence[] {
  const out: Sentence[] = [];
  const topics = f.topics.filter((t) => t.kind === "topic");
  const total = f.notes.size;
  if (total === 0) return out;
  const largest = [...topics].sort((a, b) => b.notes - a.notes || a.id - b.id)[0];
  out.push({
    text:
      largest && topics.length > 1
        ? `${plural(total, "note")} in ${plural(topics.length, "topic")}. ${largest.name} is the largest, with ${largest.notes.toLocaleString("en-GB")}.`
        : largest
          ? `${plural(total, "note")}, all in one topic: ${largest.name}.`
          : `${plural(total, "note")}, not yet linked enough to form topics.`,
    notes: [],
    topics: largest ? [largest.id] : [],
  });
  const pair = apartPairs(f)[0];
  if (pair)
    out.push({
      text: `${pair.a.name} and ${pair.b.name} never meet: no link joins them.`,
      notes: [],
      topics: [pair.a.id, pair.b.id],
    });
  const lone = alone(f);
  if (lone.notes.length > 0)
    out.push({
      text: `${plural(lone.notes.length, "note stands", "notes stand")} alone.`,
      notes: lone.notes,
      topics: [],
    });
  const fresh = grown(f);
  if (fresh.notes.length > 0) {
    const where = mostlyIn(
      f,
      fresh.notes.map((p) => f.notes.get(p)).filter((n) => n !== undefined),
    );
    out.push({
      text: `Since ${dayWords(f.now - GROWN_MS, f.timeZone)}: ${plural(fresh.notes.length, "new note")}${where ? `, mostly in ${where}` : ""}.`,
      notes: fresh.notes,
      topics: [],
    });
  }
  return out.slice(0, 4);
}

/** The sentence for one selected note: how it is linked, and from how many topics. */
export function aboutNote(f: Facts, path: string): Sentence | undefined {
  const n = f.notes.get(path);
  if (!n) return undefined;
  const from = f.edges.filter(([, b]) => b === path).map(([a]) => a);
  const to = f.edges.filter(([a]) => a === path).map(([, b]) => b);
  const topics = new Set(
    from.map((p) => f.notes.get(p)?.top).filter((t) => t !== null && t !== undefined),
  );
  const links =
    from.length === 0
      ? "nothing links here"
      : `${plural(from.length, "note links", "notes link")} here${topics.size > 1 ? `, from ${plural(topics.size, "topic")}` : ""}`;
  return {
    text: `${n.title}: ${links}; it links to ${to.length === 0 ? "nothing" : plural(to.length, "note")}.`,
    notes: [...new Set([...from, ...to])],
    topics: [],
  };
}
