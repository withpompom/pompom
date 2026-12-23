// Pompom's own folders, in a module of their own that imports nothing: the Graph's print worker reads
// them, and reaching them through tree.ts loaded the whole search index into every worker.

/** Folders Pompom's features look in: renamed, moved or trashed by no one. */
export const POMPOM_FOLDERS = ["Daily", "Inbox", "Private", "Attachments", "Agents"] as const;
