// The kinds of call the outbound log records, and their names for people: one list for the core,
// the terminal and the browser, which imports this file directly (it has no Node imports).
export const OUTBOUND_KINDS = [
  "clip",
  "link-title",
  "update-check",
  "update-download",
  "model-download",
] as const;
export type OutboundKind = (typeof OUTBOUND_KINDS)[number];

export const OUTBOUND_LABELS: Record<OutboundKind, string> = {
  clip: "Clip this page",
  "link-title": "Use page title",
  "update-check": "Update check",
  "update-download": "Update download",
  "model-download": "Model download",
};
