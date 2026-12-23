// The Graph's map: topics found among the notes, and one place for each note. Pure data, no storage.

/** The most notes ever drawn or returned at once, at every level (the Graph plan, topics with names). */
export const NOTE_LIMIT = 3000;
/** Topics smaller than this are gathered into one group of loose notes. */
export const LOOSE = 5;
/** The most topics listed at one level; the smallest beyond it join the group. */
export const MAX_TOPICS = 200;
/** How deep a topic is split into sub-topics before its notes are paged instead. */
export const MAX_DEPTH = 3;
/** Topic colours are indexes into the screen's palette; the group of loose notes has none. */
export const COLOURS = 12;
export const GROUP_COLOUR = -1;

export interface GNode {
  path: string;
  title: string;
  icon?: string | null;
  folder: string;
  /** Notes linking in. */
  backlinks: number;
  tags: string[];
  /** Heading texts, for naming. */
  heads: string[];
  /** The note's own id, to follow it through a rename. */
  nid?: string | null;
}

export interface GInput {
  nodes: GNode[];
  /** Links between notes, once per pair, either direction. */
  edges: [string, string][];
}

export type NameSource = "tag" | "note" | "words" | "folder" | "group" | "you";

export interface TopicRec {
  id: number;
  /** The topic this one was split from, for a sub-topic. */
  parent: number | null;
  kind: "topic" | "group";
  name: string;
  nameSource: NameSource;
  colour: number;
  x: number;
  y: number;
  r: number;
  /** Notes in it and below it. */
  notes: number;
  /** Holds notes itself (no sub-topics). */
  leaf: boolean;
  /** A leaf of more than NOTE_LIMIT notes, read a page at a time, most linked first. */
  paged: boolean;
}

export interface PlaceRec {
  topic: number;
  /** The top-level topic it sits under. */
  top: number;
  x: number;
  y: number;
  backlinks: number;
}

/** What a map is, apart from where it is kept. */
export interface MapData {
  topics: TopicRec[];
  place: Map<string, PlaceRec>;
  /** Links between top-level topics, a < b. */
  links: { a: number; b: number; w: number }[];
  nextId: number;
}

/** The earlier map a new one keeps its topics from: ids, names, colours and places. */
export interface Prior {
  topics: TopicRec[];
  /** The top-level topic each note was in. */
  topOf: Map<string, number>;
  nextId: number;
}

/** A topic's size on the map, in the map's own units (a note is about one unit across). */
export const radiusFor = (notes: number) => 1.2 * Math.sqrt(notes) + 3;
