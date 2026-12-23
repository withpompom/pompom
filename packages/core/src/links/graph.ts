import type { ParsedNote } from "../markdown/parse.ts";
import { LinkResolver, type ResolvedLink } from "./resolve.ts";

export interface Backlink {
  from: string;
  link: ResolvedLink;
}

/** Every note's resolved outgoing links, and the backlinks they make. */
export class LinkGraph {
  readonly resolver: LinkResolver;
  readonly outgoing = new Map<string, ResolvedLink[]>();
  readonly incoming = new Map<string, Backlink[]>();

  constructor(files: string[], notes: ParsedNote[]) {
    this.resolver = new LinkResolver(files, notes);
    for (const note of notes) {
      const links = note.links.map((l) => this.resolver.resolve(l, note.path));
      this.outgoing.set(note.path, links);
      for (const link of links) {
        if (!link.to || link.to === note.path) continue;
        const list = this.incoming.get(link.to) ?? [];
        list.push({ from: note.path, link });
        this.incoming.set(link.to, list);
      }
    }
  }

  backlinks(path: string): Backlink[] {
    return this.incoming.get(path) ?? [];
  }

  broken(): { from: string; link: ResolvedLink }[] {
    return [...this.outgoing].flatMap(([from, links]) =>
      links.filter((l) => l.status !== "ok").map((link) => ({ from, link })),
    );
  }
}
