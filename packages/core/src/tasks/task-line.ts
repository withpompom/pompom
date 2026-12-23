// Browser-safe task formatting, shared by task writes and table reminders.
/** A new task line: `- [ ] HH:MM words`, with a link back to where it was asked for. */
export function taskLine(
  words: string,
  o: { time?: string; from?: string; day?: string; remind?: { day: string; time: string } },
): string {
  const clean = words.replace(/\s+/g, " ").trim();
  const back = o.from ? ` ([[${o.from.replace(/\.md$/i, "")}]])` : "";
  const dated = o.day ? ` [[Daily/${o.day}]]` : "";
  const remind = o.remind ? ` (@${o.remind.day} ${o.remind.time})` : "";
  return `- [ ] ${o.time ? `${o.time} ` : ""}${clean}${back}${dated}${remind}`;
}
