// Folders as a weak hint for topics (22 October 2026): only loose notes are helped, a topic
// made by links never changes, and Notion's page-with-subpages shape lands in one topic.
import { describe, expect, it } from "vitest";
import { discover } from "./compute.ts";
import { FOLDER_TOPIC, folderHints, folderOf, foldersOf } from "./folders.ts";
import { type GInput, type GNode, LOOSE } from "./types.ts";

const node = (path: string): GNode => ({
  path,
  title: path.replace(/\.md$/, ""),
  folder: "",
  backlinks: 0,
  tags: [],
  heads: [],
});

describe("the folder a note counts in", () => {
  const all = [
    "Top.md",
    "Daily/2026-10-01.md",
    "Inbox/a.md",
    "Private/p.md",
    "Private/Health/h.md",
    "CN (Notion)/CN.md",
    "CN (Notion)/CN/家谱.md",
    "Projects/Projects.md",
    "Projects/index.md",
    "Projects/Robot/a.md",
  ];
  const folders = foldersOf(all);
  it("gives none at the top level, in Daily, Inbox or Private itself; Private's subfolders count", () => {
    expect(folderOf("Top.md", folders)).toBeNull();
    expect(folderOf("Daily/2026-10-01.md", folders)).toBeNull();
    expect(folderOf("Inbox/a.md", folders)).toBeNull();
    expect(folderOf("Private/p.md", folders)).toBeNull();
    expect(folderOf("Private/Health/h.md", folders)).toBe("private/health");
  });
  it("counts a Notion page with its subpages' folder, and a folder note in its own folder", () => {
    expect(folderOf("CN (Notion)/CN.md", folders)).toBe("cn (notion)/cn");
    expect(folderOf("CN (Notion)/CN/家谱.md", folders)).toBe("cn (notion)/cn");
    expect(folderOf("Projects/Projects.md", folders)).toBe("projects");
    expect(folderOf("Projects/Robot/a.md", folders)).toBe("projects/robot");
  });
});

describe("what the folders say about loose notes", () => {
  const adj = (edges: [string, string][]) => {
    const m = new Map<string, string[]>();
    for (const [a, b] of edges) {
      (m.get(a) ?? m.set(a, []).get(a))?.push(b);
      (m.get(b) ?? m.set(b, []).get(b))?.push(a);
    }
    return m;
  };

  it("a group joins the topic its notes link into, a link counting twice a note of its folder", () => {
    const topicOf = (p: string) =>
      p.startsWith("Big/") ? 1 : p.startsWith("Other/") ? 2 : undefined;
    const loose = ["Books/Books.md", "Books/Books/A.md", "Books/Books/B.md"];
    const all = [...loose, "Big/x.md", "Other/Books 2.md", "Books/Old.md"];
    // One link into topic 1 (2) beats one note of the same folder in topic 2 (1).
    const on = (old: number) => (p: string) => (p === "Books/Old.md" ? old : topicOf(p));
    const r = folderHints(loose, all, on(2), adj([["Books/Books/A.md", "Big/x.md"]]));
    expect([...r.join.values()]).toEqual([1, 1, 1]);
    expect(r.fresh).toEqual([]);
  });

  it("joins the topic holding others of its folder when no link says otherwise", () => {
    const loose = ["Recipes/Soup.md"];
    const all = [...loose, "Recipes/Bread.md", "Recipes/Cake.md"];
    const r = folderHints(loose, all, (p) => (p === "Recipes/Soup.md" ? undefined : 4), adj([]));
    expect(r.join).toEqual(new Map([["Recipes/Soup.md", 4]]));
  });

  it(`with nothing to join, a group of ${FOLDER_TOPIC} or more becomes a topic; fewer stay loose`, () => {
    const three = ["Untitled/Card 1.md", "Untitled/Card 2.md", "Untitled/Card 3.md"];
    const two = ["Quick/One.md", "Quick/Two.md"];
    const r = folderHints(
      [...three, ...two, "Lone.md"],
      [...three, ...two, "Lone.md"],
      () => undefined,
      adj([]),
    );
    expect(r.join.size).toBe(0);
    expect(r.fresh).toEqual([three]);
  });

  it("a group too small to stand alone joins its parent folder's loose notes", () => {
    const notes = ["Trip/Plan.md", "Trip/Days/Mon.md", "Trip/Days/Tue.md"];
    const r = folderHints(notes, notes, () => undefined, adj([]));
    expect(r.fresh).toEqual([["Trip/Days/Mon.md", "Trip/Days/Tue.md", "Trip/Plan.md"]]);
  });
});

describe("finding topics with folders as a hint", () => {
  /** A tight topic of linked notes under `folder`. */
  const topic = (folder: string, n: number) => {
    const nodes = Array.from({ length: n }, (_, i) => node(`${folder}/${i}.md`));
    const edges: [string, string][] = [];
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) edges.push([`${folder}/${i}.md`, `${folder}/${j}.md`]);
    return { nodes, edges };
  };
  const linked = [topic("Film", 8), topic("Garden", 8)];
  // A Notion import: a page with subpages linked among themselves (fewer than LOOSE), one of them
  // linking to a Film note; another page whose subpages link only among themselves; cards; days.
  const notion = {
    nodes: [
      "CN (Notion)/CN.md",
      "CN (Notion)/CN/家谱.md",
      "CN (Notion)/CN/生日.md",
      "CN (Notion)/CN/邮寄地址.md",
      "Books/Books.md",
      "Books/Books/One.md",
      "Books/Books/Two.md",
      "Books/Books/Three.md",
      "Untitled/Card 1.md",
      "Untitled/Card 2.md",
      "Daily/2026-10-01.md",
      "Daily/2026-10-02.md",
      "Daily/2026-10-03.md",
      "Lone.md",
    ].map(node),
    edges: [
      ["CN (Notion)/CN.md", "CN (Notion)/CN/家谱.md"],
      ["CN (Notion)/CN.md", "CN (Notion)/CN/生日.md"],
      ["CN (Notion)/CN/生日.md", "Film/0.md"],
      ["Books/Books.md", "Books/Books/One.md"],
      ["Books/Books.md", "Books/Books/Two.md"],
      ["Books/Books.md", "Books/Books/Three.md"],
    ] as [string, string][],
  };
  const input: GInput = {
    nodes: [...linked.flatMap((p) => p.nodes), ...notion.nodes],
    edges: [...linked.flatMap((p) => p.edges), ...notion.edges],
  };
  const s = discover(input);
  const leafTop = (p: string) => s.topOf.get(p);

  it("keeps the topics links made exactly as they were", () => {
    const linkedOnly = discover({
      nodes: linked.flatMap((p) => p.nodes),
      edges: linked.flatMap((p) => p.edges),
    });
    const groupsOf = (st: typeof s, paths: string[]) =>
      new Set(paths.map((p) => paths.filter((q) => st.topOf.get(q) === st.topOf.get(p)).join("|")));
    const paths = linked.flatMap((p) => p.nodes.map((n) => n.path));
    expect(groupsOf(s, paths)).toEqual(groupsOf(linkedOnly, paths));
  });

  it("puts a Notion page and its subpages in the topic they link into", () => {
    const film = leafTop("Film/0.md");
    for (const p of ["CN (Notion)/CN.md", "CN (Notion)/CN/家谱.md", "CN (Notion)/CN/邮寄地址.md"])
      expect(leafTop(p)).toBe(film);
  });

  it(`makes a topic of a page with ${FOLDER_TOPIC} or more subpages linked to nothing else, below ${LOOSE}`, () => {
    const books = leafTop("Books/Books.md");
    expect(books).toBeDefined();
    expect(s.topics.find((t) => t.id === books)?.kind).toBe("topic");
    for (const p of ["Books/Books/One.md", "Books/Books/Two.md", "Books/Books/Three.md"])
      expect(leafTop(p)).toBe(books);
  });

  it("leaves two cards, the daily notes and a top-level note loose", () => {
    const group = s.topics.find((t) => t.kind === "group")?.id;
    for (const p of ["Untitled/Card 1.md", "Daily/2026-10-01.md", "Lone.md"])
      expect(leafTop(p)).toBe(group);
  });
});
