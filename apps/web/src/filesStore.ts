// What the Files panel has read: the folders opened, a page at a time through `files list`, the
// pins, the filter's matches. Kept outside React so a refresh never re-renders the editor's page,
// and read through one snapshot that changes only when something did. Which folders are open stays
// in this browser (the plan: "Which folders are open, and the scroll, stay in the browser").
import { call } from "./api.ts";
import {
  ancestors,
  type FileT,
  folderOf,
  type ListingT,
  type NoteT,
  type PinT,
  ROOT,
  type RowT,
  stableMerge,
} from "./filesModel.ts";

const PAGE = 100;
/** Daily is read whole, so its years and months are complete; no vault has more days than this. */
const DAILY_CAP = 4000;

interface ListOut {
  folder: string;
  rows: RowT[];
  next?: string;
  noteCount: number;
  otherFiles: ListingT["otherFiles"];
  own: string[];
  trash?: { count: number; newest: number | null };
}

export interface Snapshot {
  listings: ReadonlyMap<string, ListingT>;
  open: ReadonlySet<string>;
  toggled: ReadonlySet<string>;
  pins: readonly PinT[];
  sort: "name" | "recent";
  filter: string;
  matches: readonly NoteT[];
  matchesNext: string | undefined;
  matchesLoading: boolean;
  matchesDone: boolean;
  /** Counts up with every change: the tree's rows are worked out again only when it moves. */
  v: number;
}

const OPEN_KEY = "pompom.files.open";
const SORT_KEY = "pompom.files.sort";

function readOpen(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as unknown;
    if (Array.isArray(list))
      return new Set(list.filter((p): p is string => typeof p === "string").slice(0, 200));
  } catch {
    // Nothing kept.
  }
  return new Set();
}

export class FilesStore {
  private listings = new Map<string, ListingT>();
  private open = readOpen();
  private toggled = new Set<string>();
  private pins: PinT[] = [];
  private sort: "name" | "recent" = (() => {
    try {
      return localStorage.getItem(SORT_KEY) === "recent" ? "recent" : "name";
    } catch {
      return "name";
    }
  })();
  private filter = "";
  private matches: NoteT[] = [];
  private matchesNext: string | undefined;
  private matchesLoading = false;
  private matchesDone = false;
  private gen = new Map<string, number>();
  /** The latest reveal: an earlier one's paging stops when another starts. */
  private revealTicket = 0;
  private filterTicket = 0;
  private v = 0;
  private snap: Snapshot;
  private listeners = new Set<() => void>();
  private dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.snap = this.take();
  }

  private take(): Snapshot {
    return {
      listings: this.listings,
      open: this.open,
      toggled: this.toggled,
      pins: this.pins,
      sort: this.sort,
      filter: this.filter,
      matches: this.matches,
      matchesNext: this.matchesNext,
      matchesLoading: this.matchesLoading,
      matchesDone: this.matchesDone,
      v: ++this.v,
    };
  }
  private emit() {
    this.snap = this.take();
    for (const l of this.listeners) l();
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  get = () => this.snap;

  private persist() {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open].slice(0, 200)));
    } catch {
      // No storage: it lasts until the page is closed.
    }
  }

  private async page(folder: string, after?: string): Promise<ListOut> {
    return call<ListOut>("files list", {
      folder,
      sort: this.sort,
      limit: folder.toLowerCase() === "daily" ? 500 : PAGE,
      ...(after ? { after } : {}),
    });
  }

  private put(folder: string, patch: Partial<ListingT>) {
    const old = this.listings.get(folder);
    this.listings = new Map(this.listings).set(folder, {
      rows: [],
      noteCount: 0,
      otherFiles: { count: 0, groups: [], summary: "" },
      own: [],
      loading: false,
      ...old,
      ...patch,
    });
  }

  /** Read a folder's first page, and for Daily every page. */
  async load(folder: string): Promise<void> {
    const gen = (this.gen.get(folder) ?? 0) + 1;
    this.gen.set(folder, gen);
    this.put(folder, { loading: true });
    this.emit();
    try {
      let out = await this.page(folder);
      let rows = out.rows;
      if (folder.toLowerCase() === "daily")
        while (out.next && rows.length < DAILY_CAP) {
          out = await this.page(folder, out.next);
          rows = [...rows, ...out.rows];
        }
      if (this.gen.get(folder) !== gen) return;
      const { rows: _r, next, ...rest } = out;
      this.put(folder, {
        ...rest,
        rows,
        ...(next ? { next } : { next: undefined }),
        loading: false,
        error: undefined,
      });
    } catch (e) {
      if (this.gen.get(folder) !== gen) return;
      this.put(folder, { loading: false, error: (e as Error).message });
    }
    this.emit();
  }

  async more(folder: string): Promise<void> {
    const l = this.listings.get(folder);
    if (!l?.next || l.loading) return;
    // A read of the whole folder started meanwhile (a new sort, say) wins: this page belongs to the
    // old listing (Claude review: reveal now pages by itself, many times in a row).
    const gen = this.gen.get(folder);
    this.put(folder, { loading: true });
    this.emit();
    try {
      const out = await this.page(folder, l.next);
      if (this.gen.get(folder) !== gen) return;
      const now = this.listings.get(folder) as ListingT;
      const have = new Set(now.rows.map((r) => r.path));
      this.put(folder, {
        rows: [...now.rows, ...out.rows.filter((r) => !have.has(r.path))],
        next: out.next,
        loading: false,
      });
    } catch (e) {
      if (this.gen.get(folder) !== gen) return;
      this.put(folder, { loading: false, error: (e as Error).message });
    }
    this.emit();
  }

  /** Start: the top, and every folder that was open last time. */
  async start(): Promise<void> {
    await Promise.all([this.load(ROOT), this.loadPins()]);
    const opened = [...this.open];
    await Promise.all(opened.map((f) => this.load(f)));
    // A folder that is no longer there is not open any more.
    for (const f of opened) {
      const parent = this.listings.get(folderOf(f));
      if (parent && !parent.next && !parent.rows.some((r) => r.kind === "folder" && r.path === f)) {
        this.open.delete(f);
      }
    }
    this.persist();
    this.emit();
  }

  async loadPins(): Promise<void> {
    try {
      const { pins } = await call<{ pins: PinT[] }>("pins", {});
      this.pins = pins;
    } catch {
      // Pins are an extra: the tree still shows.
    }
    this.emit();
  }

  isOpen(path: string) {
    return this.open.has(path);
  }

  setOpen(path: string, open: boolean) {
    if (open === this.open.has(path)) return;
    this.open = new Set(this.open);
    if (open) this.open.add(path);
    else this.open.delete(path);
    this.persist();
    if (open && !this.listings.has(path)) void this.load(path);
    this.emit();
  }

  /** Fold every open folder (Collapse all): opening one again shows the note still marked. */
  collapseAll() {
    if (this.open.size === 0) return;
    this.open = new Set();
    this.persist();
    this.emit();
  }

  /** Open every folder above a path, so the path's row is in the tree. */
  reveal(path: string) {
    const next = new Set(this.open);
    let changed = false;
    for (const a of ancestors(path)) {
      if (!next.has(a)) {
        next.add(a);
        changed = true;
      }
      if (!this.listings.has(a)) void this.load(a);
    }
    // Its row may be past the folder's first page, and so may each folder's row above it: read on
    // until each is there (the open note had no row in a top folder of more than a page, found on
    // Linux, 24 November 2026; every level, Claude review). A later reveal stops this one.
    const ticket = ++this.revealTicket;
    for (const p of [...ancestors(path), path]) void this.pageTo(p, ticket);
    if (!changed) return;
    this.open = next;
    this.persist();
    this.emit();
  }

  /**
   * Read a folder's pages until a path's row is among them, or the folder ends, or another reveal
   * starts. Paths compare in one Unicode form, so a Chinese or accented name written either way is found.
   */
  private async pageTo(path: string, ticket: number) {
    const folder = folderOf(path);
    const want = path.normalize("NFC");
    // Bounded: at most 200 waits or pages, and a read never waited on for long.
    for (let tries = 0; tries < 200; tries++) {
      if (ticket !== this.revealTicket) return;
      const l = this.listings.get(folder);
      if (!l || l.loading) {
        await new Promise((r) => setTimeout(r, 25));
        continue;
      }
      if (l.error || !l.next || l.rows.some((r) => r.path.normalize("NFC") === want)) return;
      await this.more(folder);
    }
  }

  toggle(id: string) {
    this.toggled = new Set(this.toggled);
    if (this.toggled.has(id)) this.toggled.delete(id);
    else this.toggled.add(id);
    this.emit();
  }

  setSort(sort: "name" | "recent") {
    if (sort === this.sort) return;
    this.sort = sort;
    try {
      localStorage.setItem(SORT_KEY, sort);
    } catch {
      // Kept for this page only.
    }
    const loaded = [...this.listings.keys()];
    this.listings = new Map();
    this.emit();
    for (const f of loaded) void this.load(f);
    if (this.filter) void this.find(this.filter);
  }

  /** The filter's matches, from the first page. */
  async find(text: string): Promise<void> {
    const ticket = ++this.filterTicket;
    this.filter = text;
    if (!text.trim()) {
      this.matches = [];
      this.matchesNext = undefined;
      this.matchesLoading = false;
      this.matchesDone = false;
      return this.emit();
    }
    this.matchesLoading = true;
    this.emit();
    try {
      const out = await call<ListOut>("files list", { filter: text, limit: 60, sort: this.sort });
      if (ticket !== this.filterTicket) return;
      this.matches = out.rows.filter((r): r is NoteT => r.kind === "note");
      this.matchesNext = out.next;
    } catch {
      if (ticket !== this.filterTicket) return;
      this.matches = [];
      this.matchesNext = undefined;
    }
    this.matchesLoading = false;
    this.matchesDone = true;
    this.emit();
  }

  async findMore(): Promise<void> {
    const ticket = this.filterTicket;
    if (!this.matchesNext || this.matchesLoading) return;
    this.matchesLoading = true;
    this.emit();
    try {
      const out = await call<ListOut>("files list", {
        filter: this.filter,
        limit: 60,
        sort: this.sort,
        after: this.matchesNext,
      });
      if (ticket !== this.filterTicket) return;
      const have = new Set(this.matches.map((m) => m.path));
      this.matches = [
        ...this.matches,
        ...out.rows.filter((r): r is NoteT => r.kind === "note" && !have.has(r.path)),
      ];
      this.matchesNext = out.next;
    } catch {
      // The page stays as it is.
    }
    this.matchesLoading = false;
    this.emit();
  }

  /** Changes from outside or from here: batched, and only for folders that were read. */
  changed(paths: readonly string[] | undefined, all = false) {
    if (all || !paths) this.dirty.add("*");
    else
      for (const p of paths) {
        this.dirty.add(folderOf(p));
        for (const a of ancestors(p)) this.dirty.add(a);
        this.dirty.add(ROOT);
      }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 700);
  }

  /** Refresh at once: after an action of the panel's own. */
  async refresh(folders: readonly string[]): Promise<void> {
    for (const f of folders) this.dirty.add(f);
    this.dirty.add(ROOT);
    clearTimeout(this.timer);
    await this.flush();
  }

  private async flush() {
    const all = this.dirty.has("*");
    const want = [...this.listings.keys()].filter((f) => all || this.dirty.has(f));
    this.dirty.clear();
    await Promise.all([...want.map((f) => this.reload(f)), this.loadPins()]);
    if (this.filter) {
      // Matches change in place too, without a new order for those still there.
      const ticket = this.filterTicket;
      try {
        const out = await call<ListOut>("files list", {
          filter: this.filter,
          limit: Math.max(60, this.matches.length),
          sort: this.sort,
        });
        if (ticket === this.filterTicket) {
          this.matches = stableMerge(
            this.matches,
            out.rows.filter((r): r is NoteT => r.kind === "note"),
          );
          this.matchesNext = out.next;
          this.emit();
        }
      } catch {
        // Kept as it was.
      }
    }
  }

  /** Read a folder again, as many rows as were shown, and lay the new rows among the old without moving them. */
  private async reload(folder: string) {
    const old = this.listings.get(folder);
    if (!old) return;
    if (old.loading) {
      // Being read a page further: read again after, or a change made meanwhile is lost until the
      // next one (Claude review).
      this.dirty.add(folder);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.flush(), 700);
      return;
    }
    // Only the latest read lands: one started earlier (before an Undo, say) that answers later
    // would put back rows that are gone, a moved note showing twice.
    const gen = (this.gen.get(folder) ?? 0) + 1;
    this.gen.set(folder, gen);
    try {
      let out = await this.page(folder);
      let rows = out.rows;
      while (out.next && rows.length < old.rows.length) {
        out = await this.page(folder, out.next);
        rows = [...rows, ...out.rows];
      }
      if ((this.gen.get(folder) ?? 0) !== gen) return;
      const now = this.listings.get(folder) as ListingT;
      const merged = stableMerge(now.rows, rows);
      // Files always matches the disk: a folder that went, however it went, goes from the tree at
      // once (29 November 2026, through Desk: the keep-in-tab rule dropped entirely).
      const { rows: _r, next, ...rest } = out;
      this.put(folder, { ...rest, rows: merged, next, error: undefined });
    } catch {
      // The tree stays as it was; the next change tries again.
    }
    this.emit();
  }

  /** Everything read is forgotten and read again: after a sort or a lost connection. */
  reset() {
    const loaded = [...this.listings.keys()];
    for (const f of loaded) void this.load(f);
    void this.loadPins();
  }
}
