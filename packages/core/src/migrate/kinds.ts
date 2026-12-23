/** Source ids are the same in commands, settings and generated source properties. */
export const SOURCE_KINDS = [
  "obsidian",
  "notion",
  "markdown",
  "evernote",
  "keep",
  "apple-notes",
  "document",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const BROWSER_SOURCE_KINDS = SOURCE_KINDS;
export const SOURCE_NAME: Record<SourceKind, string> = {
  obsidian: "Obsidian",
  notion: "Notion",
  markdown: "Markdown",
  evernote: "Evernote",
  keep: "Google Keep",
  "apple-notes": "Apple Notes",
  document: "Document",
};
export const SOURCE_DESCRIPTION: Record<SourceKind, string> = {
  obsidian: "an Obsidian vault",
  notion: "a Notion export",
  markdown: "a Markdown folder",
  evernote: "an Evernote export",
  keep: "a Google Keep export",
  "apple-notes": "an Apple Notes export",
  document: "a document",
};
export const SOURCE_LABEL: Record<SourceKind, string> = {
  obsidian: "Obsidian vault",
  notion: "Notion export",
  markdown: "Markdown folder",
  evernote: "Evernote export",
  keep: "Google Keep export",
  "apple-notes": "Apple Notes export",
  document: "Document",
};
