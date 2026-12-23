import { describe, expect, it } from "vitest";
import { computeMap, discover } from "./compute.ts";
import { Namer } from "./names.ts";
import { type GInput, type GNode, LOOSE, MAX_TOPICS, NOTE_LIMIT, type Prior } from "./types.ts";

const node = (path: string, o: Partial<GNode> = {}): GNode => ({
  path,
  title: path.replace(/\.md$/, ""),
  folder: "",
  backlinks: 0,
  tags: [],
  heads: [],
  ...o,
});

/** `count` notes, each linked to the next few: one tight topic. */
function cluster(prefix: string, count: number, o: Partial<GNode> = {}) {
  const nodes = Array.from({ length: count }, (_, i) =>
    node(`${prefix}${String(i).padStart(4, "0")}.md`, o),
  );
  const edges: [string, string][] = [];
  const reach = count <= 40 ? count : 6;
  for (let i = 0; i < count; i++)
    for (let d = 1; d <= reach; d++)
      if (i + d < count) edges.push([(nodes[i] as GNode).path, (nodes[i + d] as GNode).path]);
  return { nodes, edges };
}

const join = (...parts: { nodes: GNode[]; edges: [string, string][] }[]): GInput => ({
  nodes: parts.flatMap((p) => p.nodes),
  edges: parts.flatMap((p) => p.edges),
});

const shuffled = <T>(xs: T[]): T[] => {
  const out = [...xs];
  let s = 12345;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
};

describe("the same notes give the same map", () => {
  it("whatever order the notes and links arrive in", () => {
    const input = join(cluster("a/", 30), cluster("b/", 24), cluster("c/", 18));
    input.edges.push(["a/0001.md", "b/0001.md"]);
    const one = computeMap(input);
    const two = computeMap({ nodes: shuffled(input.nodes), edges: shuffled(input.edges) });
    expect(JSON.stringify([...two.place].sort())).toBe(JSON.stringify([...one.place].sort()));
    expect(two.topics).toEqual(one.topics);
    expect(two.links).toEqual(one.links);
  });

  it("places every note, inside the area of its topic", () => {
    const input = join(cluster("a/", 40), cluster("b/", 25));
    const m = computeMap(input);
    expect(m.place.size).toBe(65);
    for (const [, at] of m.place) {
      const t = m.topics.find((x) => x.id === at.topic);
      expect(t).toBeDefined();
      expect(Math.hypot(at.x - (t?.x ?? 0), at.y - (t?.y ?? 0))).toBeLessThanOrEqual(
        (t?.r ?? 0) + 1e-6,
      );
    }
  });

  it("puts no two topics on top of each other", () => {
    const input = join(cluster("a/", 40), cluster("b/", 40), cluster("c/", 40), cluster("d/", 12));
    const m = computeMap(input);
    const top = m.topics.filter((t) => t.parent === null);
    for (let i = 0; i < top.length; i++)
      for (let j = i + 1; j < top.length; j++) {
        const a = top[i];
        const b = top[j];
        if (!a || !b) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r - 0.01);
      }
  });
});

describe("topics kept through a tidy", () => {
  const prior = (m: ReturnType<typeof computeMap>): Prior => ({
    topics: m.topics,
    topOf: new Map([...m.place].map(([p, r]) => [p, r.top])),
    nextId: m.nextId,
  });

  it("each new topic takes the id, name, colour and place of the old one sharing most notes", () => {
    const input = join(cluster("a/", 30, { tags: ["film"] }), cluster("b/", 24, { tags: ["tea"] }));
    const first = computeMap(input);
    expect(first.topics.filter((t) => t.kind === "topic")).toHaveLength(2);
    // The vault changes: new notes in each topic and a new link between them.
    const more = join(
      input,
      cluster("a2/", 6, { tags: ["film"] }),
      cluster("b2/", 6, { tags: ["tea"] }),
    );
    more.edges.push(
      ["a2/0000.md", "a/0000.md"],
      ["a2/0001.md", "a/0001.md"],
      ["b2/0000.md", "b/0000.md"],
      ["b2/0001.md", "b/0001.md"],
    );
    const second = computeMap(more, prior(first));
    for (const old of first.topics) {
      const again = second.topics.find((t) => t.id === old.id);
      expect(again, `topic ${old.name} kept`).toBeDefined();
      expect(again?.name).toBe(old.name);
      expect(again?.colour).toBe(old.colour);
      expect(again?.x).toBe(old.x);
      expect(again?.y).toBe(old.y);
    }
    expect(second.nextId).toBeGreaterThanOrEqual(first.nextId);
  });

  it("a topic with nothing in common with the old ones is new, with a colour of its own", () => {
    const input = join(cluster("a/", 30), cluster("b/", 24));
    const first = computeMap(input);
    const more = join(input, cluster("z/", 20));
    const second = computeMap(more, prior(first));
    const fresh = second.topics.filter((t) => !first.topics.some((o) => o.id === t.id));
    expect(fresh).toHaveLength(1);
    expect(first.topics.map((t) => t.colour)).not.toContain(fresh[0]?.colour);
  });

  it("counts the notes that changed topic", () => {
    const input = join(cluster("a/", 30), cluster("b/", 24));
    const first = computeMap(input);
    expect(computeMap(input, prior(first)).moved).toBe(0);
  });
});

describe("hard limits at every level", () => {
  it("gathers hundreds of small topics and lone notes into one group", () => {
    const parts = [];
    // At the top level: a folder would be a hint (folders.ts), and these are about the limits.
    for (let i = 0; i < 300; i++) parts.push(cluster(`s${i}-`, 3));
    const lone = Array.from({ length: 500 }, (_, i) => node(`lone-${i}.md`));
    const input = join(...parts, { nodes: lone, edges: [] });
    const s = discover(input);
    const top = s.topics.filter((t) => t.parent === null);
    expect(top).toHaveLength(1);
    expect(top[0]?.kind).toBe("group");
    expect(top[0]?.notes).toBe(900 + 500);
    expect(top.length).toBeLessThanOrEqual(MAX_TOPICS + 1);
  });

  it("lists no more than MAX_TOPICS topics at the top; the smallest join the group", () => {
    const parts = [];
    for (let i = 0; i < MAX_TOPICS + 40; i++)
      parts.push(cluster(`t${String(i).padStart(3, "0")}/`, LOOSE + 2));
    const s = discover(join(...parts));
    const top = s.topics.filter((t) => t.parent === null);
    expect(top.filter((t) => t.kind === "topic")).toHaveLength(MAX_TOPICS);
    expect(top.find((t) => t.kind === "group")?.notes).toBe(40 * (LOOSE + 2));
  });

  it("splits a topic of more than 3,000 notes into sub-topics, none over the limit unless paged", () => {
    // Three blocks joined by a few links: one topic at first sight is not guaranteed, so make them dense inside and sparse between.
    const input = join(cluster("x/", 1400), cluster("y/", 1400), cluster("z/", 1400));
    for (let i = 0; i < 400; i++)
      input.edges.push(
        [`x/${String(i).padStart(4, "0")}.md`, `y/${String(i).padStart(4, "0")}.md`],
        [`y/${String(i).padStart(4, "0")}.md`, `z/${String(i).padStart(4, "0")}.md`],
        [`x/${String(i + 400).padStart(4, "0")}.md`, `z/${String(i + 400).padStart(4, "0")}.md`],
      );
    const s = discover(input);
    for (const [, list] of s.members)
      expect(list.length <= NOTE_LIMIT || s.topics.find((t) => t.paged)).toBeTruthy();
    for (const t of s.topics)
      if (t.leaf && !t.paged) expect(t.notes).toBeLessThanOrEqual(NOTE_LIMIT);
    for (const t of s.topics.filter((x) => x.parent !== null)) {
      const up = s.topics.find((x) => x.id === t.parent);
      expect(up?.leaf).toBe(false);
      expect(Math.hypot(t.x - (up?.x ?? 0), t.y - (up?.y ?? 0)) + t.r).toBeLessThanOrEqual(
        (up?.r ?? 0) + 1e-6,
      );
    }
  });

  it("pages a great hub that joins everything, most linked first, when splitting stops helping", () => {
    const n = NOTE_LIMIT + 400;
    const nodes = [node("hub.md", { backlinks: n })];
    const edges: [string, string][] = [];
    for (let i = 0; i < n; i++) {
      nodes.push(node(`spoke/${String(i).padStart(5, "0")}.md`, { backlinks: 1 }));
      edges.push(["hub.md", `spoke/${String(i).padStart(5, "0")}.md`]);
    }
    const m = computeMap({ nodes, edges });
    const big = m.topics.filter((t) => t.leaf).sort((a, b) => b.notes - a.notes)[0];
    expect(big?.paged).toBe(true);
    expect(big?.notes).toBe(n + 1);
    // The hub is the first of its first page.
    const first = [...m.place]
      .filter(([, r]) => r.topic === big?.id)
      .sort((a, b) => b[1].backlinks - a[1].backlinks || (a[0] < b[0] ? -1 : 1))[0];
    expect(first?.[0]).toBe("hub.md");
  });
});

describe("local names", () => {
  const members = (xs: Partial<GNode>[]) => xs.map((x, i) => node(`n${i}.md`, x));

  it("the tag most of the notes share", () => {
    const n = new Namer([]).name(
      members([{ tags: ["#Robotics"] }, { tags: ["robotics", "x"] }, { tags: ["y"] }]),
    );
    expect(n).toEqual({ name: "Robotics", source: "tag" });
  });

  it("else the title of the most linked note", () => {
    const n = new Namer([]).name(
      members([
        { title: "Small", backlinks: 1 },
        { title: "World models", backlinks: 7 },
        { title: "Other" },
      ]),
    );
    expect(n).toEqual({ name: "World models", source: "note" });
  });

  it("else the two words that its titles and headings use more than the rest of the vault", () => {
    const topic = members([
      { title: "Developing film at home", heads: ["Chemistry"] },
      { title: "Film developing times", heads: ["Chemistry notes"] },
      { title: "Developing tank", heads: ["Film"] },
      { title: "Fixer and film", heads: [] },
    ]);
    const rest = Array.from({ length: 40 }, (_, i) =>
      node(`r${i}.md`, { title: `Meeting ${i} about budget`, heads: ["Budget"] }),
    );
    const named = new Namer([...topic, ...rest]).name(topic);
    expect(named.source).toBe("words");
    expect(named.name.toLowerCase()).toContain("film");
    expect(named.name.toLowerCase()).toContain("developing");
  });

  it("Chinese words through jieba, and mixed text", () => {
    const topic = members([
      { title: "摄影笔记", heads: ["摄影"] },
      { title: "胶卷摄影", heads: ["摄影"] },
      { title: "摄影 and light", heads: [] },
      { title: "街头摄影", heads: ["摄影"] },
    ]);
    const rest = Array.from({ length: 30 }, (_, i) =>
      node(`r${i}.md`, { title: `会议记录 ${i}`, heads: ["预算"] }),
    );
    const named = new Namer([...topic, ...rest]).name(topic);
    expect(named.source).toBe("words");
    expect(named.name).toContain("摄影");
  });

  it("else the folder, when nothing is telling", () => {
    const named = new Namer([]).name(
      members([
        { title: "a", folder: "Projects/Arm" },
        { title: "b", folder: "Projects/Arm" },
      ]),
    );
    expect(named).toEqual({ name: "Arm", source: "folder" });
  });
});
