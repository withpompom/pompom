// For tests: notes as Pompom's older writers left them, the private tag `health` among the words
// (rule 8; runs of main's own writers, 4 and 12 December 2026). Every one must read as private.
const M = "\uFEFF";
const ALIAS = '---\naliases:\n  - "Other"\n---\n\n';
const ID = "---\nid: X\n---\n\n";
const OWN = "---\ntags: [health]\ntitle: Hi\n---\n\nBody text.\n";
const ODD = "---\ntags: [health]\n--- \n\nBody text.\n";
const crlf = (t: string) => t.replace(/\n/g, "\r\n");

export const DAMAGED: Record<string, string> = {
  "an alias before a mark": `${ALIAS}${M}${OWN}`,
  "an id before a mark": `${ID}${M}${OWN}`,
  "an alias before a mark, Windows line ends": crlf(`${ALIAS}${M}${OWN}`),
  "an id with plain line ends before a Windows note": `${ID}${crlf(`${M}${OWN}`)}`,
  "no blank line before the mark": `---\nid: X\n---\n${M}${OWN}`,
  "a block moved to the top on the page": `Second words.\n\n${M}${OWN}`,
  "an alias added, then taken away": `\n${M}${OWN}`,
  "tasks put on top": `- [ ] Call\n\n${M}${OWN}`,
  "tasks put on top of a note damaged already": `${ID}- [ ] Call\n\n${M}${OWN}`,
  "an id before an alias before a mark": `${ID}${ALIAS}${M}${OWN}`,
  "a block moved above a mark whose lines have spaces": `Second words.\n\n${M}${ODD}`,
  "a fence opened above the mark and never closed": `\`\`\`\nTyped.\n\n${M}${OWN}`,
  "an alias before a closing line with a space": `${ALIAS}${ODD}`,
  "an id before an opening line with a tab": `${ID}---\t\ntags: health\n---\n\nBody.\n`,
  "a block moved above a closing line with a space": `Second words.\n\n${ODD}`,
  "an alias before a map in braces": `${ALIAS}--- \n{tags: [health]}\n---\n\nBody.\n`,
  "an alias before properties indented whole": `${ALIAS}---\n  title: x\n  tags: health\n--- \n\nBody.\n`,
  "an id before a lone carriage return and the closing line": `${ID}---\ntags: [health]\r---\nBody.\n`,
  "an alias before a note with lone carriage returns": `${ALIAS}${ODD.replace("--- ", "---").replace(/\n/g, "\r")}`,
};
