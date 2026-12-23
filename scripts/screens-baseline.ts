/**
 * The committed baselines in design/screens/, kept few: each screen once per theme, wide, and the
 * hardest notes in Reading at both widths, light. Changing this list is a deliberate choice, like
 * refreshing them.
 */
export const BASELINE = [
  ...[
    "today",
    "day",
    "note",
    "graph",
    "settings",
    "settings-feedback",
    "settings-movein",
    "settings-movein-progress",
  ].flatMap((n) => ["light", "dark"].map((t) => `${n}-screen-${t}-1280.png`)),
  ...["command-bar", "bell", "ask", "files"].flatMap((n) =>
    ["light", "dark"].map((t) => `${n}-panel-${t}-1280.png`),
  ),
  ...["pasted", "wide-table", "maths", "diagram", "chinese"].flatMap((n) =>
    [1280, 390].map((w) => `${n}-reading-light-${w}.png`),
  ),
];
