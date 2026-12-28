// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// Where the names the user gives topics go (22 November 2026, through Desk, after a friend's printout
// left them off). Pompom's own screens, its printout included, show them always. On every route the user
// does not see, a topic holding a private note keeps its given name private: a guest with the
// Private grant sees it, as it sees private notes; a guest without the grant sees no given name at
// all ("a": its topics are worked out afresh from what it may see). And a tripwire: outside the
// Graph, its commands and the file moves, no module of core, the server or the AI package imports
// the names' reader, so Pompom's cloud model calls, context bundles, notifications and Apple
// Reminders do not read them today (a new Graph command is reviewed for it by hand).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { approveClient, requestClient, setClientPrivate } from "../privacy/clients.ts";
import { runForClient } from "../privacy/egress.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT_ID = "h7nm3s0r0vt3zzzz";
const NOW = Date.UTC(2026, 10, 22, 9, 0);
let dir: string;
let agents = 0;
let vault: string;
const opened: Context[] = [];

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const note = (id: string, title: string, links: string[], tags: string[] = []) =>
  `---\nid: ${id}\n${tags.length ? `tags: [${tags.join(", ")}]\n` : ""}---\n\n# ${title}\n\n${links.map((l) => `[[${l}]]`).join(" ")}\n`;
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};
const ctxFor = (o: Partial<ConstructorParameters<typeof Context>[0]> = {}) => {
  const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, ...o });
  opened.push(c);
  return c;
};
/** As Pompom's own screen asks. */
const screen = async (name: string, input: Record<string, unknown> = {}): Promise<any> => {
  const c = command(name);
  return c.run(ctxFor({ client: "browser" }), c.input.parse(input));
};
/** As an approved guest agent asks, with or without the Private grant. */
const guest = async (
  name: string,
  withPrivate: boolean,
  input: Record<string, unknown> = {},
): Promise<any> => {
  const { client } = requestClient(VAULT_ID, { name: `Agent ${agents++}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (withPrivate) setClientPrivate(VAULT_ID, client.id, true);
  const c = command(name);
  const ctx = ctxFor({ client: "guest", guest: { id: client.id } });
  return (await runForClient(c as never, ctx, c.input.parse(input))).output;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-own-names-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\n`);
  const brew = Array.from({ length: 6 }, (_, i) => `Brew ${i + 1}`);
  for (const [i, t] of brew.entries())
    put(
      `Coffee/${t}.md`,
      note(
        `b${i}`,
        t,
        brew.filter((x) => x !== t),
        ["coffee"],
      ),
    );
  const film = Array.from({ length: 6 }, (_, i) => `Film ${i + 1}`);
  for (const [i, t] of film.entries())
    put(
      `Cameras/${t}.md`,
      note(
        `f${i}`,
        t,
        film.filter((x) => x !== t),
        ["film"],
      ),
    );
  put("Private/Plan.md", note("p", "Plan", ["Film 1", "Film 2", "Film 3"], ["film"]));
  const map = await screen("graph map");
  const holding = map.topics.find((t: any) => t.has_private && t.kind === "topic");
  const other = map.topics.find((t: any) => !t.has_private && t.kind === "topic");
  await screen("graph topic rename", { topic: holding.id, name: "Darkroom" });
  await screen("graph topic rename", { topic: other.id, name: "Morning cups" });
});
afterEach(() => {
  for (const c of opened.splice(0)) c.close();
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
  rmSync(dir, { recursive: true, force: true });
});

describe("the names the user gives topics, route by route", () => {
  it("Pompom's own screen and its printout show them always", async () => {
    const names = (await screen("graph topics")).topics.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["Darkroom", "Morning cups"]));
    const printed = await screen("graph print");
    expect(printed.html).toContain("DARKROOM");
    expect(printed.html).toContain("MORNING CUPS");
  });

  it("a guest with the Private grant sees them, as it sees private notes", async () => {
    const out = JSON.stringify(await guest("graph topics", true));
    expect(out).toContain("Darkroom");
    expect(out).toContain("Morning cups");
  });

  it("a guest's printout, laid out afresh, carries none, with or without private notes", async () => {
    for (const withPrivate of [false, true])
      for (const includePrivate of withPrivate ? [false, true] : [false]) {
        const r = await guest("graph print", withPrivate, { includePrivate });
        expect(r.html).toContain("<svg");
        expect(r.html).not.toContain("DARKROOM");
        expect(r.html).not.toContain("MORNING CUPS");
      }
  });

  it("a guest without the grant sees no given name at all ('a', 22 November 2026)", async () => {
    for (const name of ["graph topics", "graph map"]) {
      const got = await guest(name, false);
      expect(got.topics.length).toBeGreaterThan(0);
      const out = JSON.stringify(got);
      expect(out).not.toContain("Darkroom");
      expect(out).not.toContain("Morning cups");
    }
  });
});

describe("nothing else reads them", () => {
  // Modules that may import the names' reader (graph/owner.ts, graph/own-names.ts) or the owner's
  // facts: the Graph's own, its commands, and the file moves that carry a name's notes with them.
  const ALLOWED = [
    /^graph\//,
    /^commands\/graph-[a-z-]+\.ts$/,
    /^files\/(folder|group)\.ts$/,
    /^commands\/file-commands\.ts$/,
    // Remove the examples keeps an example a name holds; it reads which notes, never a name's words.
    /^examples\/remove\.ts$/,
  ];
  const NOTES_ONLY = /^examples\/remove\.ts$/;
  const READERS = /from "[./]+(graph\/)?(owner|own-names)\.ts"|\bownerFacts\b|\breadOwnNames\b/;
  const FOLLOW_ONLY = /^(files\/(folder|group)\.ts|commands\/file-commands\.ts)$/;

  it("no model call, bundle, notification or reminder imports them", () => {
    const src = join(import.meta.dirname, "..");
    const packages = join(src, "..", "..");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    walk(src);
    const core = files.length;
    // The server and the AI package reach core through its index: the names' reader is not there.
    walk(join(packages, "server", "src"));
    walk(join(packages, "ai", "src"));
    expect(files.length).toBeGreaterThan(core);
    const readers = files
      .map((f) => ({ rel: relative(src, f).split("\\").join("/"), text: readFileSync(f, "utf8") }))
      .filter((f) => READERS.test(f.text));
    expect(readers.length).toBeGreaterThan(0);
    for (const f of readers) {
      expect(
        ALLOWED.some((a) => a.test(f.rel)),
        f.rel,
      ).toBe(true);
      // The file moves take only followRename: they carry anchors, they never read a name out.
      if (FOLLOW_ONLY.test(f.rel))
        expect(
          f.text.match(/import \{([^}]*)\} from "\.\.\/graph\/own-names\.ts"/)?.[1].trim(),
        ).toBe("followRename");
      if (NOTES_ONLY.test(f.rel)) {
        expect(
          f.text.match(/import \{([^}]*)\} from "\.\.\/graph\/own-names\.ts"/)?.[1].trim(),
        ).toBe("namesOf, readNameFiles");
        // Of each name, only the notes it holds are read.
        expect(f.text.match(/\bname\.(\w+)/g) ?? []).toEqual(["name.notes"]);
      }
    }
  });
});
