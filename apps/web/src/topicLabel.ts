// A Graph topic's label on the map: its name and how many notes it holds, the count named so it
// never reads as part of a name that ends in a number ("Robotics 2025 · 12 notes", not "· 12"; 28 November 2026: a count is named, never a bare number after a date or a word ending in a digit).
export function topicLabel(name: string, notes: number): string {
  return `${name} · ${notes.toLocaleString("en-GB")} ${notes === 1 ? "note" : "notes"}`;
}
