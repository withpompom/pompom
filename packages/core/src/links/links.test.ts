import { describe, expect, test } from "vitest";
import { expectations, SAMPLE_VAULT } from "../../test/sample.ts";
import { parseNote } from "../markdown/parse.ts";
import { Vault } from "../vault/vault.ts";
import { LinkGraph } from "./graph.ts";
import { mentions, unlinkedMentions } from "./mentions.ts";
import { LinkResolver, type PublicNames } from "./resolve.ts";

const vault = new Vault(SAMPLE_VAULT);
const notes = vault.notes().map((f) => parseNote(f.path, vault.read(f.path)));
const graph = new LinkGraph(
  vault.files().map((f) => f.path),
  notes,
);
const key = (raw: string, embed?: boolean) => `${embed ? "!" : ""}${raw}`;

describe("every link resolves as the sample vault expects (gate check 2)", () => {
  for (const [path, expected] of Object.entries(expectations.notes)) {
    test(path, () => {
      const got = (graph.outgoing.get(path) ?? []).map((l) => [
        key(l.raw, l.embed),
        l.status,
        l.status === "ok" ? l.to : null,
      ]);
      const want = expected.links.map((l) => [
        key(l.raw, l.embed),
        l.status,
        l.status === "ok" ? l.target : null,
      ]);
      const order = (xs: unknown[][]) => [...xs].sort((a, b) => String(a).localeCompare(String(b)));
      expect(order(got)).toEqual(order(want));
    });
  }
});

test("broken and blocked links say why", () => {
  const reasons = graph.broken().map((b) => `${b.link.raw}: ${b.link.reason}`);
  expect(reasons).toContain('World models#No such heading: no heading "No such heading"');
  expect(reasons).toContain("Sim-to-real transfer#^no-such-block: no block ^no-such-block");
  expect(reasons).toContain("../../../README: leaves the vault");
});

test("backlinks", () => {
  const from = graph.backlinks("World models.md").map((b) => b.from);
  for (const p of [
    "Reading list.md",
    "Daily/2026-09-28.md",
    "世界模型综述.md",
    "模型预测控制.md",
    "Heading links.md",
  ])
    expect(from).toContain(p);
  expect(graph.backlinks("Projects/Ideas.md").map((b) => b.from)).toEqual([
    "Projects/Robot arm build.md",
  ]);
});

test("shared names: the folder in the link decides, then the shortest path", () => {
  const r = graph.resolver;
  expect(r.resolveTarget("Ideas", "Daily/2026-10-05.md", false).to).toBe("Projects/Ideas.md");
  expect(r.resolveTarget("2025/Ideas", "x.md", false).to).toBe("Archive/2025/Ideas.md");
  expect(r.resolveTarget("ideas", "x.md", false).to).toBe("Projects/Ideas.md");
});

describe("unlinked mentions", () => {
  for (const { note, mentionedIn } of (
    expectations as unknown as { unlinkedMentions: { note: string; mentionedIn: string[] }[] }
  ).unlinkedMentions) {
    test(note, () => {
      const target = notes.find((n) => n.path === note);
      if (!target) throw new Error(`missing ${note}`);
      const linked = new Set(graph.backlinks(note).map((b) => b.from));
      const found = new Set(unlinkedMentions(target, notes, linked).map((m) => m.from));
      for (const p of mentionedIn) expect(found).toContain(p);
      for (const p of linked) expect(found).not.toContain(p);
    });
  }
  test("English names match whole words; Chinese names match anywhere", () => {
    expect(mentions("A note on cartography", "art")).toBe(false);
    expect(mentions("Art and craft", "art")).toBe(true);
    expect(mentions("家用机器人要先学会", "机器人")).toBe(true);
    expect(mentions("用PyTorch训练world model", "World model")).toBe(true);
  });
});

describe("a restricted reader's resolution", () => {
  test("asks about hidden namesakes only when they rank above the answer, so the work does not grow with them (Codex, 7 November 2026)", () => {
    const hidden = Array.from({ length: 500 }, (_, n) => `Private/F${n}/Plan.md`);
    const files = ["Plan.md", "Daily/2026-11-07.md", ...hidden];
    const resolver = new LinkResolver(
      files,
      files.map((path) => ({ path, aliases: [], headings: [], blockIds: [] })),
    );
    let asked = 0;
    const visible = (p: string) => {
      asked++;
      return !p.startsWith("Private/");
    };
    const r = resolver.resolveTarget("Plan", "Daily/2026-11-07.md", false, visible);
    expect(r.to).toBe("Plan.md");
    expect(asked).toBe(1);
    // A hidden one ranked first (in the linking note's folder) is passed over, never taken.
    const near = new LinkResolver(
      [...files, "Daily/Plan.md"],
      [...files, "Daily/Plan.md"].map((path) => ({
        path,
        aliases: [],
        headings: [],
        blockIds: [],
      })),
    );
    const onlyPublic = (p: string) => !p.startsWith("Private/") && p !== "Daily/Plan.md";
    expect(near.resolveTarget("Plan", "Daily/2026-11-07.md", false, onlyPublic).to).toBe("Plan.md");
  });

  // docs/scoped-names-plan.md: with the index's public names, hidden namesakes ranked above the
  // answer cost nothing either.
  const noteRows = (paths: string[], aliases: Record<string, string[]> = {}) =>
    paths.map((path) => ({ path, aliases: aliases[path] ?? [], headings: [], blockIds: [] }));
  const publicOf = (
    paths: string[],
    aliases: Record<string, string[]> = {},
    seen = (p: string) => !p.startsWith("Private/"),
  ): PublicNames => ({
    notes: (k) =>
      paths.filter(
        (p) =>
          seen(p) &&
          p.endsWith(".md") &&
          p
            .slice(p.lastIndexOf("/") + 1)
            .replace(/\.md$/i, "")
            .normalize("NFC")
            .toLowerCase() === k,
      ),
    aliases: (k) =>
      paths.filter(
        (p) => seen(p) && (aliases[p] ?? []).some((a) => a.normalize("NFC").toLowerCase() === k),
      ),
  });

  test("with the public names, 500 shallower private namesakes are never asked about (scoped-names-plan)", () => {
    const hidden = Array.from({ length: 500 }, (_, n) => `Private/P${n}/Plan.md`);
    const files = ["Projects/Work/Notes/Plan.md", "Notes/Today.md", ...hidden];
    const resolver = new LinkResolver(files, noteRows(files));
    let asked = 0;
    const visible = (p: string) => {
      asked++;
      return !p.startsWith("Private/");
    };
    // Without them, every shallower hidden namesake costs a question.
    expect(resolver.resolveTarget("Plan", "Notes/Today.md", false, visible).to).toBe(
      "Projects/Work/Notes/Plan.md",
    );
    expect(asked).toBe(501);
    asked = 0;
    const names = publicOf(files);
    expect(resolver.resolveTarget("Plan", "Notes/Today.md", false, visible, names).to).toBe(
      "Projects/Work/Notes/Plan.md",
    );
    expect(asked).toBe(0);
    // A suffix path, with private copies under the same folder name.
    const deep = Array.from({ length: 50 }, (_, n) => `Private/X${n}/Notes/Plan.md`);
    const r2 = new LinkResolver([...files, ...deep], noteRows([...files, ...deep]));
    asked = 0;
    expect(
      r2.resolveTarget(
        "Notes/Plan",
        "Notes/Today.md",
        false,
        visible,
        publicOf([...files, ...deep]),
      ).to,
    ).toBe("Projects/Work/Notes/Plan.md");
    expect(asked).toBe(0);
    // Private namesakes in the linking note's own folder are passed over the same way.
    const near = ["Notes/Plan.md", "Projects/Plan.md", "Notes/Today.md"];
    const r3 = new LinkResolver(near, noteRows(near));
    asked = 0;
    const notNear = (p: string) => p !== "Notes/Plan.md";
    expect(
      r3.resolveTarget("Plan", "Notes/Today.md", false, visible, publicOf(near, {}, notNear)).to,
    ).toBe("Projects/Plan.md");
    expect(asked).toBe(0);
  });

  test("with the public names, aliases follow the public ones alone, and only when no name matched", () => {
    const hidden = Array.from({ length: 500 }, (_, n) => `Private/A${n}.md`);
    const files = ["Topics/Roadmap.md", "Notes/Today.md", ...hidden];
    const aliases: Record<string, string[]> = { "Topics/Roadmap.md": ["Plan"] };
    for (const h of hidden) aliases[h] = ["Plan"];
    const resolver = new LinkResolver(files, noteRows(files, aliases));
    let asked = 0;
    const visible = (p: string) => {
      asked++;
      return !p.startsWith("Private/");
    };
    expect(
      resolver.resolveTarget("Plan", "Notes/Today.md", false, visible, publicOf(files, aliases)).to,
    ).toBe("Topics/Roadmap.md");
    expect(asked).toBe(0);
    // A name match wins over an alias, as for everyone.
    const both = [...files, "Elsewhere/Plan.md"];
    const r2 = new LinkResolver(both, noteRows(both, aliases));
    expect(
      r2.resolveTarget("Plan", "Notes/Today.md", false, visible, publicOf(both, aliases)).to,
    ).toBe("Elsewhere/Plan.md");
  });

  test("with the public names, nothing the resolver does not know yet is an answer", () => {
    const files = ["Notes/Today.md"];
    const resolver = new LinkResolver(files, noteRows(files));
    // The index already holds a note, and an alias of a known note, written by another connection.
    const names: PublicNames = {
      notes: (k) => (k === "plan" ? ["New/Plan.md"] : []),
      aliases: (k) => (k === "today again" ? ["Notes/Today.md"] : []),
    };
    const visible = () => true;
    expect(resolver.resolveTarget("Plan", "Notes/Today.md", false, visible, names).to).toBe(null);
    expect(resolver.resolveTarget("Today again", "Notes/Today.md", false, visible, names).to).toBe(
      null,
    );
    // Once the resolver knows them, both are answers.
    resolver.addNote({ path: "New/Plan.md", aliases: [], headings: [], blockIds: [] });
    resolver.addNote({
      path: "Notes/Today.md",
      aliases: ["Today again"],
      headings: [],
      blockIds: [],
    });
    expect(resolver.resolveTarget("Plan", "Notes/Today.md", false, visible, names).to).toBe(
      "New/Plan.md",
    );
    expect(resolver.resolveTarget("Today again", "Notes/Today.md", false, visible, names).to).toBe(
      "Notes/Today.md",
    );
  });

  test("with the public names, a file and a note sharing a key rank together, the file asked of the caller", () => {
    const files = ["photo.png", "Topics/photo.png.md", "Notes/Today.md"];
    const resolver = new LinkResolver(files, noteRows(files.filter((f) => f.endsWith(".md"))));
    const names = publicOf(files);
    // Scope's predicate admits the file: shallower, it wins, as without the names.
    const both = (p: string) => !p.startsWith("Private/");
    expect(resolver.resolveTarget("photo.png", "Notes/Today.md", false, both).to).toBe("photo.png");
    expect(resolver.resolveTarget("photo.png", "Notes/Today.md", false, both, names).to).toBe(
      "photo.png",
    );
    // noteNamed's predicate admits notes only: the note, as without the names.
    const notesOnly = (p: string) => p.endsWith(".md");
    expect(resolver.resolveTarget("photo.png", "Notes/Today.md", false, notesOnly).to).toBe(
      "Topics/photo.png.md",
    );
    expect(resolver.resolveTarget("photo.png", "Notes/Today.md", false, notesOnly, names).to).toBe(
      "Topics/photo.png.md",
    );
  });
});
