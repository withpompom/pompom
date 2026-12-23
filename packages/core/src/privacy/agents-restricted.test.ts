// A picture or PDF that only outside apps' own notes in `Agents/` link is public while every one of
// them is (COUNTS_AS_REFERRER). The checks that a reader without the grant may still be given it
// read those notes against their bytes now, as they read a file's own public notes: an app's note
// made private on disk, the index not yet told, holds the file (Codex's review of a-folder-fast's
// merge, 6 December 2026, finding 3). Guest search, a PDF source handed on, Files, and
// `freshlyPublic` (pins, links in a page, Files' namesakes).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { freshlyPublic } from "../files/pin-writes.ts";
import { type FilesList, listFolder } from "../files/tree.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { answerStaleSources, type Source, stillSendable } from "./boundary.ts";
import { approveClient, requestClient } from "./clients.ts";
import { runForClient } from "./egress.ts";
import { Scope } from "./scope.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

const VAULT_ID = "p7kv4c1t0k2aaaaa";
const NOW = Date.UTC(2026, 11, 6, 18, 0);
let dir: string;
let root: string;
const put = (p: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};
const pdfOf = (lines: string[]) => Buffer.from(`%PDF-1.7\n${lines.join("\n")}\n`);

/** The reader stubbed: each line after the first is a page. */
async function read(file: string): Promise<PdfRead> {
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  return {
    pages: lines.length,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: lines.map((text, i) => ({
      n: i + 1,
      lines: [{ text, y: 700, size: 10 }],
      check: "",
      state: "read" as const,
    })),
    unreached: [],
  };
}

async function readPdfs(index: SearchIndex) {
  index.sync();
  const store = PdfStore.open(index.cacheDir);
  const skip = new Set<string>();
  const refused = new Map<string, string>();
  while (
    await pdfJobStep({ index, store, vaultRoot: root, tmp: join(dir, "tmp"), read, skip, refused })
  );
  store.close();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-agents-restricted-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  // Only an app's own note links the manual: public while that note is.
  put("Papers/Tool.pdf", pdfOf(["The quokka manual, page one."]));
  put("Agents/Linker/Uses.md", "# Uses\n\n![[Papers/Tool.pdf]]\n");
  // A file the user's own public note links, for the reads to be seen working.
  put("Papers/Open.pdf", pdfOf(["The wombat survey, page one."]));
  put("Reading.md", "# Reading\n\n![[Papers/Open.pdf]]\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.POMPOM_GRANTS_DIR;
});

/** The app's note made private on disk; the index not told. */
const appGoesPrivate = () =>
  put("Agents/Linker/Uses.md", "# Uses\n\nMine now. #secret\n\n![[Papers/Tool.pdf]]\n");

let made = 0;
async function guest() {
  made += 1;
  const { client } = requestClient(VAULT_ID, { name: `Finder ${made}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  await readPdfs(ctx.index());
  return ctx;
}
const find = async (ctx: Context, query: string) => {
  ctx.beforeWrite.length = 0;
  return (await runForClient(noteSearch, ctx, noteSearch.input.parse({ query, limit: 10 })))
    .output as { results: { note: string }[] };
};

describe("A guest's search", () => {
  test("finds a PDF only an app's public note links", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "quokka")).results.map((r) => r.note)).toEqual(["Papers/Tool.pdf"]);
    } finally {
      ctx.close();
    }
  });

  test("an app's note made private on disk, not yet indexed, holds the search", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "quokka")).results).toHaveLength(1);
      appGoesPrivate();
      const held = await find(ctx, "quokka").catch((e) => e);
      expect(held).toMatchObject({ code: "conflict" });
    } finally {
      ctx.close();
    }
  });

  test("an app's note changing holds a file the user's own public note links until the index has read it", async () => {
    put("Agents/Linker/Also.md", "# Also\n\n![[Papers/Open.pdf]]\n");
    const ctx = await guest();
    try {
      put("Agents/Linker/Also.md", "# Also\n\nMine now. #secret\n\n![[Papers/Open.pdf]]\n");
      // Held, not judged on the older index, until the index has read the note...
      expect(await find(ctx, "wombat").catch((e) => e)).toMatchObject({ code: "conflict" });
      ctx.index().syncPaths(["Agents/Linker/Also.md"]);
      // ...then given, as the user's own public note links it.
      expect((await find(ctx, "wombat")).results.map((r) => r.note)).toEqual(["Papers/Open.pdf"]);
    } finally {
      ctx.close();
    }
  });
});

describe("A guest's scoped search (Scope)", () => {
  test("leaves out a PDF once the only app's note linking it is private on disk, the index not caught up", async () => {
    const ctx = await guest();
    try {
      const scope = new Scope(ctx.index(), ctx.vault());
      const paths = () => scope.search("quokka", { limit: 10, pdfs: true }).map((r) => r.path);
      expect(paths()).toContain("Papers/Tool.pdf");
      appGoesPrivate();
      vi.spyOn(ctx.index(), "syncPaths").mockReturnValue({ failed: [] });
      expect(paths()).not.toContain("Papers/Tool.pdf");
    } finally {
      ctx.close();
    }
  });
});

describe("A guest's scoped search, the index catching up mid-check", () => {
  test("an edit the index takes in while the PDF's referrers are being read still leaves it out", async () => {
    const ctx = await guest();
    try {
      const index = ctx.index();
      const vault = ctx.vault();
      const scope = new Scope(index, vault);
      const paths = () => scope.search("quokka", { limit: 10, pdfs: true }).map((r) => r.path);
      expect(paths()).toContain("Papers/Tool.pdf");
      // The app's note goes private on disk and the index takes it in between two reads of the
      // check (here, as the PDF itself is looked at): what was read before must not let it through.
      const stat = vault.stat.bind(vault);
      let once = false;
      vi.spyOn(vault, "stat").mockImplementation((p: string) => {
        if (p === "Papers/Tool.pdf" && !once) {
          once = true;
          appGoesPrivate();
          index.syncPaths(["Agents/Linker/Uses.md"]);
        }
        return stat(p);
      });
      expect(paths()).not.toContain("Papers/Tool.pdf");
      expect(once).toBe(true);
    } finally {
      ctx.close();
    }
  });
});

describe("A PDF source handed on", () => {
  test("is refused once the only app's note linking it is private on disk", async () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "source"));
    try {
      await readPdfs(index);
      const { hash } = index.db
        .prepare("select hash from files where path = ?")
        .get("Papers/Tool.pdf") as { hash: string };
      const source: Source = { path: "Papers/Tool.pdf", hash, kind: "pdf" };
      const cli = { kind: "cli", granted: false } as const;
      expect(stillSendable(vault, cli, [source], index)).toBe(true);
      appGoesPrivate();
      expect(stillSendable(vault, cli, [source], index)).toBe(false);
    } finally {
      index.close();
    }
  });
});

describe("A PDF source the user's own public note links", () => {
  test("is withheld while an app's note linking it too is not as indexed, then good", async () => {
    put("Agents/Linker/Also.md", "# Also\n\n![[Papers/Open.pdf]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "source-own"));
    try {
      await readPdfs(index);
      const { hash } = index.db
        .prepare("select hash from files where path = ?")
        .get("Papers/Open.pdf") as { hash: string };
      const source: Source = { path: "Papers/Open.pdf", hash, kind: "pdf" };
      const cli = { kind: "cli", granted: false } as const;
      put("Agents/Linker/Also.md", "# Also\n\nMine now. #secret\n\n![[Papers/Open.pdf]]\n");
      // Withheld until the index has read the changed note, then good.
      expect(stillSendable(vault, cli, [source], index)).toBe(false);
      index.syncPaths(["Agents/Linker/Also.md"]);
      expect(stillSendable(vault, cli, [source], index)).toBe(true);
    } finally {
      index.close();
    }
  });
});

describe("Files, for a reader without the grant", () => {
  const names = (l: FilesList) => l.rows.flatMap((r) => (r.kind === "file" ? [r.name] : []));
  const papers = (index: SearchIndex) =>
    names(
      listFolder(index, new Vault(root), "public", NOW, {
        folder: "Papers",
        sort: "name",
        limit: 100,
        files: true,
      }),
    ).sort();

  test("leaves out a file once the only app's note linking it is private on disk", () => {
    const index = new SearchIndex(new Vault(root), join(dir, "files"));
    try {
      index.sync();
      expect(papers(index)).toEqual(["Open.pdf", "Tool.pdf"]);
      appGoesPrivate();
      expect(papers(index)).toEqual(["Open.pdf"]);
    } finally {
      index.close();
    }
  });

  test("with two apps' notes, one gone private is enough to leave it out, the index not caught up", () => {
    put("Agents/Other/Uses.md", "# Uses\n\n![[Papers/Tool.pdf]]\n");
    const index = new SearchIndex(new Vault(root), join(dir, "files2"));
    try {
      index.sync();
      expect(papers(index)).toEqual(["Open.pdf", "Tool.pdf"]);
      appGoesPrivate();
      // The index not brought up to date (a sync that fails, or is beaten by another edit): the
      // page is judged by the notes as they are now, file by file.
      vi.spyOn(index, "syncPaths").mockReturnValue({ failed: [] });
      expect(papers(index)).toEqual(["Open.pdf"]);
    } finally {
      index.close();
    }
  });

  test("an app's note changing leaves a file the user's own public note links: read again, the index judges", () => {
    put("Agents/Linker/Also.md", "# Also\n\n![[Papers/Open.pdf]]\n");
    const index = new SearchIndex(new Vault(root), join(dir, "files3"));
    try {
      index.sync();
      put("Agents/Linker/Also.md", "# Also\n\nMine now. #secret\n\n![[Papers/Open.pdf]]\n");
      appGoesPrivate();
      expect(papers(index)).toEqual(["Open.pdf"]);
    } finally {
      index.close();
    }
  });

  test("the apps' folder in another case is read the same way", () => {
    rmSync(join(root, "Agents"), { recursive: true });
    put("agents/Linker/Uses.md", "# Uses\n\n![[Papers/Tool.pdf]]\n");
    const index = new SearchIndex(new Vault(root), join(dir, "files4"));
    try {
      index.sync();
      expect(papers(index)).toEqual(["Open.pdf", "Tool.pdf"]);
      put("agents/Linker/Uses.md", "# Uses\n\nMine now. #secret\n\n![[Papers/Tool.pdf]]\n");
      vi.spyOn(index, "syncPaths").mockReturnValue({ failed: [] });
      expect(papers(index)).toEqual(["Open.pdf"]);
    } finally {
      index.close();
    }
  });
});

describe("freshlyPublic", () => {
  test("a file only apps' notes link: public while each is, by its words now", () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "fresh"));
    try {
      index.sync();
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(true);
      appGoesPrivate();
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
    } finally {
      index.close();
    }
  });

  test("a public saved answer linking it vouches for nothing", () => {
    put(
      "Answers/Tool.md",
      "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe manual: ![[Papers/Tool.pdf]]\n",
    );
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "answer"));
    try {
      index.sync();
      // A public saved answer, as indexed: had its link counted, it alone would keep the file shown.
      expect(index.privacyOf("Answers/Tool.md")).toBe("public");
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(true);
      appGoesPrivate();
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
    } finally {
      index.close();
    }
  });

  test("as many apps' notes as it reads: all read, so shown while each is public", () => {
    for (let i = 0; i < 199; i++)
      put(`Agents/Bulk/N${String(i).padStart(3, "0")}.md`, "![[Papers/Tool.pdf]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "bulk200"));
    try {
      index.sync();
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(true);
    } finally {
      index.close();
    }
  });

  test("more notes link it than it reads: not shown, whatever they are", () => {
    for (let i = 0; i < 200; i++)
      put(`Agents/Bulk/N${String(i).padStart(3, "0")}.md`, "![[Papers/Tool.pdf]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "bulk"));
    try {
      index.sync();
      // 201 app notes link it, every one public as indexed.
      expect(index.attachmentPrivacy("Papers/Tool.pdf")).toBe("public");
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
      // The user's own public note linking it too changes nothing: past what is read, never shown.
      put("Manual.md", "# Manual\n\n![[Papers/Tool.pdf]]\n");
      index.sync();
      expect(index.attachmentPrivacy("Papers/Tool.pdf")).toBe("public");
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
    } finally {
      index.close();
    }
  });
});

describe("A saved answer edited into an ordinary private note, the index not told", () => {
  const answer =
    "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe manual: ![[Papers/Tool.pdf]]\n";
  const turned = "# Mine\n\nNot an answer now. #secret\n\n![[Papers/Tool.pdf]]\n";

  test("freshlyPublic: a file only apps' notes and that answer link is no longer shown", () => {
    put("Answers/Tool.md", answer);
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "answer-turned"));
    try {
      index.sync();
      expect(index.privacyOf("Answers/Tool.md")).toBe("public");
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(true);
      put("Answers/Tool.md", turned);
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
      // Once the index has read it, the file is private by the index too.
      index.sync();
      expect(index.attachmentPrivacy("Papers/Tool.pdf")).not.toBe("public");
    } finally {
      index.close();
    }
  });

  test("Files leaves the file out", () => {
    put("Answers/Tool.md", answer);
    const index = new SearchIndex(new Vault(root), join(dir, "answer-files"));
    try {
      index.sync();
      const list = () =>
        listFolder(index, new Vault(root), "public", NOW, {
          folder: "Papers",
          sort: "name",
          limit: 100,
          files: true,
        })
          .rows.flatMap((r) => (r.kind === "file" ? [r.name] : []))
          .sort();
      expect(list()).toEqual(["Open.pdf", "Tool.pdf"]);
      put("Answers/Tool.md", turned);
      vi.spyOn(index, "syncPaths").mockReturnValue({ failed: [] });
      expect(list()).toEqual(["Open.pdf"]);
    } finally {
      index.close();
    }
  });
});

describe("freshlyPublic reads no more referrers than it says", () => {
  test("a public note of the user's own past those read never vouches for the file", () => {
    for (let i = 0; i < 200; i++)
      put(
        `Mine/P${String(i).padStart(3, "0")}.md`,
        "Kept to myself. #secret\n\n![[Papers/Tool.pdf]]\n",
      );
    put("Z.md", "# Z\n\n![[Papers/Tool.pdf]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "past-read"));
    try {
      index.sync();
      // Public by the index: Z.md is a public note of the user's own linking it.
      expect(index.attachmentPrivacy("Papers/Tool.pdf")).toBe("public");
      // 201 notes link it: more than are read, so not shown, though Z.md is public, and its
      // privacy over every linking note is never worked out for that.
      const aggregate = vi.spyOn(index, "attachmentPrivacy");
      expect(freshlyPublic(index, vault, "Papers/Tool.pdf")).toBe(false);
      expect(aggregate).not.toHaveBeenCalled();
    } finally {
      index.close();
    }
  });
});

describe("Files' links, a namesake that more apps' notes link than are read", () => {
  test("still names the right file", () => {
    put("A/logo.png", Buffer.from("png a"));
    put("A/Uses.md", "# Uses\n\n![[A/logo.png]]\n");
    put("B/logo.png", Buffer.from("png b"));
    for (let i = 0; i < 201; i++)
      put(`Agents/Bulk/N${String(i).padStart(3, "0")}.md`, "![[B/logo.png]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "namesake"));
    try {
      index.sync();
      expect(index.attachmentPrivacy("B/logo.png")).toBe("public");
      const row = listFolder(index, vault, "public", NOW, {
        folder: "A",
        sort: "name",
        limit: 100,
        files: true,
      }).rows.find((r) => r.kind === "file" && r.name === "logo.png") as { link?: string };
      expect(row?.link).toBe("![[A/logo.png]]");
      // And the note's own files, as a scoped reader asks for them.
      const files = new Scope(index, vault).noteFiles("A/Uses.md");
      expect(files.map((f) => [f.path, f.link])).toEqual([["A/logo.png", "![[A/logo.png]]"]]);
    } finally {
      index.close();
    }
  });
});

describe("Files, an app's note with a byte that is not UTF-8", () => {
  test("still shows the file it alone links when another note on the page is found changed", () => {
    put(
      "Agents/Linker/Uses.md",
      Buffer.concat([
        Buffer.from("# Uses\n\nOdd byte: "),
        Buffer.from([0xff]),
        Buffer.from("\n\n![[Papers/Tool.pdf]]\n"),
      ]),
    );
    put("Papers/Notes.md", "# Notes\n\nAbout the papers.\n");
    // A file that is neither a PDF nor a picture, kept through the recount too.
    put("Papers/Talk.m4a", Buffer.from("audio"));
    put("Listening.md", "# Listening\n\n![[Papers/Talk.m4a]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "odd-byte"));
    try {
      index.sync();
      const list = () =>
        listFolder(index, vault, "public", NOW, {
          folder: "Papers",
          sort: "name",
          limit: 100,
          files: true,
        })
          .rows.flatMap((r) => (r.kind === "file" ? [r.name] : []))
          .sort();
      expect(list()).toEqual(["Open.pdf", "Talk.m4a", "Tool.pdf"]);
      // A note on the page changed, the index not caught up: the files are judged again by their
      // users as they are now, and the app's note, unchanged, still counts as current.
      put("Papers/Notes.md", "# Notes\n\nMine now. #secret\n");
      vi.spyOn(index, "syncPaths").mockReturnValue({ failed: [] });
      expect(list()).toEqual(["Open.pdf", "Talk.m4a", "Tool.pdf"]);
    } finally {
      index.close();
    }
  });
});

describe("Every note linking a file is read, of any privacy", () => {
  test("a private saved answer edited into an ordinary note keeps the file from a guest's search", async () => {
    put(
      "Answers/Tool.md",
      "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nKept to myself. #secret\n\n![[Papers/Tool.pdf]]\n",
    );
    const ctx = await guest();
    try {
      // A private answer's links count for nothing: the app's public note alone makes it public.
      expect((await find(ctx, "quokka")).results.map((r) => r.note)).toEqual(["Papers/Tool.pdf"]);
      put("Answers/Tool.md", "# Mine\n\nKept to myself. #secret\n\n![[Papers/Tool.pdf]]\n");
      // Held until the index has read it, never judged on the older index...
      expect(await find(ctx, "quokka").catch((e) => e)).toMatchObject({ code: "conflict" });
      // ...and once it has, a private note links it: not given.
      ctx.index().syncPaths(["Answers/Tool.md"]);
      expect((await find(ctx, "quokka")).results).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  test("a typo put right in a saved answer holds a guest's search only until the index has read it", async () => {
    put("Papers/Lone.pdf", pdfOf(["The numbat atlas, page one."]));
    put(
      "Answers/Lone.md",
      "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe atlsa: ![[Papers/Lone.pdf]]\n",
    );
    const ctx = await guest();
    try {
      expect((await find(ctx, "numbat")).results.map((r) => r.note)).toEqual(["Papers/Lone.pdf"]);
      put(
        "Answers/Lone.md",
        "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe atlas: ![[Papers/Lone.pdf]]\n",
      );
      // Held while the answer is not as indexed (its kind could have changed), then given again
      // once the index has read it.
      expect(await find(ctx, "numbat").catch((e) => e)).toMatchObject({ code: "conflict" });
      ctx.index().syncPaths(["Answers/Lone.md"]);
      expect((await find(ctx, "numbat")).results.map((r) => r.note)).toEqual(["Papers/Lone.pdf"]);
    } finally {
      ctx.close();
    }
  });

  test("a note many hits share is read once in a scoped search's check", async () => {
    put("Papers/Two.pdf", pdfOf(["The quokka sequel, page one."]));
    put("Agents/Linker/Uses.md", "# Uses\n\n![[Papers/Tool.pdf]] ![[Papers/Two.pdf]]\n");
    const ctx = await guest();
    try {
      const vault = ctx.vault();
      const scope = new Scope(ctx.index(), vault);
      const read = vi.spyOn(vault, "readExact");
      const paths = scope.search("quokka", { limit: 10, pdfs: true }).map((r) => r.path);
      expect(paths).toEqual(expect.arrayContaining(["Papers/Tool.pdf", "Papers/Two.pdf"]));
      expect(read.mock.calls.filter(([p]) => p === "Agents/Linker/Uses.md")).toHaveLength(1);
    } finally {
      ctx.close();
    }
  });
});

describe("A file more notes link than a check reads", () => {
  test("is left out of a guest's Files and searches before ranking, and the user's own Files still show it", async () => {
    for (let i = 0; i < 201; i++)
      put(`Days/D${String(i).padStart(3, "0")}.md`, "# Day\n\n![[Papers/Open.pdf]]\n");
    // Another PDF the same words find, which the guest may have.
    put("Papers/Runner.pdf", pdfOf(["The wombat survey, second edition."]));
    put("Runner.md", "# Runner\n\n![[Papers/Runner.pdf]]\n");
    // The one past the budget matches more and is newer, so it would rank first if it were only
    // dropped after ranking.
    put(
      "Papers/Open.pdf",
      pdfOf(["The wombat survey, page one.", "More wombat survey.", "Wombat survey ends."]),
    );
    const ctx = await guest();
    try {
      const index = ctx.index();
      const vault = ctx.vault();
      const names = (audience: "public" | "full") =>
        listFolder(index, vault, audience, NOW, {
          folder: "Papers",
          sort: "name",
          limit: 100,
          files: true,
        })
          .rows.flatMap((r) => (r.kind === "file" ? [r.name] : []))
          .sort();
      expect(names("full")).toEqual(["Open.pdf", "Runner.pdf", "Tool.pdf"]);
      expect(names("public")).toEqual(["Runner.pdf", "Tool.pdf"]);
      // Never ranked: with room for one hit, the one the guest may have is it, in scoped search and
      // in a guest's search alike, never a hold.
      const scope = new Scope(index, vault);
      expect(scope.search("wombat", { limit: 1, pdfs: true }).map((r) => r.path)).toEqual([
        "Papers/Runner.pdf",
      ]);
      ctx.beforeWrite.length = 0;
      const one = (
        await runForClient(noteSearch, ctx, noteSearch.input.parse({ query: "wombat", limit: 1 }))
      ).output as { results: { note: string }[] };
      expect(one.results.map((r) => r.note)).toEqual(["Papers/Runner.pdf"]);
      expect(freshlyPublic(index, vault, "Papers/Open.pdf")).toBe(false);
    } finally {
      ctx.close();
    }
  });
});

describe("A saved answer set aside (failed or held) linking a file", () => {
  test("keeps that file from a guest before ranking, never holding the search, until the index has read it", async () => {
    put("Papers/Kin.pdf", pdfOf(["The quokka atlas, page one."]));
    put("Kin.md", "# Kin\n\n![[Papers/Kin.pdf]]\n");
    // The user's own public note links the manual too, so it is public whatever else is set aside.
    put("Manual.md", "# Manual\n\n![[Papers/Tool.pdf]]\n");
    put(
      "Answers/Tool.md",
      "---\nkind: answer\ncites_version: 2\ncites: []\n---\n\nThe manual: ![[Papers/Tool.pdf]]\n",
    );
    const ctx = await guest();
    try {
      const index = ctx.index();
      const vault = ctx.vault();
      const papers = () =>
        listFolder(index, vault, "public", NOW, {
          folder: "Papers",
          sort: "name",
          limit: 100,
          files: true,
        })
          .rows.flatMap((r) => (r.kind === "file" ? [r.name] : []))
          .sort();
      const scoped = () =>
        new Scope(index, vault)
          .search("quokka", { limit: 10, pdfs: true })
          .map((r) => r.path)
          .sort();
      expect((await find(ctx, "quokka")).results.map((r) => r.note).sort()).toEqual([
        "Papers/Kin.pdf",
        "Papers/Tool.pdf",
      ]);
      // Set aside: it may be an ordinary note now, which the index has not read.
      index.db.prepare("insert into failed values (?)").run("Answers/Tool.md");
      expect((await find(ctx, "quokka")).results.map((r) => r.note)).toEqual(["Papers/Kin.pdf"]);
      expect(scoped()).toEqual(["Papers/Kin.pdf"]);
      expect(papers()).toEqual(["Kin.pdf", "Open.pdf"]);
      // Read again: given as before.
      index.db.prepare("delete from failed where path = ?").run("Answers/Tool.md");
      expect(scoped()).toEqual(["Papers/Kin.pdf", "Papers/Tool.pdf"]);
      expect(papers()).toEqual(["Kin.pdf", "Open.pdf", "Tool.pdf"]);
      // Held for the user (a change waiting on them; the records stubbed): the same, until let go.
      const held = vi.spyOn(index, "syncHeld").mockImplementation(() => {});
      index.db.prepare("insert into held values (?)").run("Answers/Tool.md");
      expect((await find(ctx, "quokka")).results.map((r) => r.note)).toEqual(["Papers/Kin.pdf"]);
      expect(scoped()).toEqual(["Papers/Kin.pdf"]);
      expect(papers()).toEqual(["Kin.pdf", "Open.pdf"]);
      index.db.prepare("delete from held where path = ?").run("Answers/Tool.md");
      held.mockRestore();
      expect(scoped()).toEqual(["Papers/Kin.pdf", "Papers/Tool.pdf"]);
    } finally {
      ctx.close();
    }
  });
});

describe("Pompom's own reading of pictures", () => {
  test("a public picture more notes link than a guest's check reads still waits as public", () => {
    put("Shots/Board.png", Buffer.from("not really a png"));
    for (let i = 0; i < 201; i++)
      put(`Days/D${String(i).padStart(3, "0")}.md`, "# Day\n\n![[Shots/Board.png]]\n");
    const index = new SearchIndex(new Vault(root), join(dir, "ocr-order"));
    try {
      index.sync();
      const row = index.picturesWanting(1, "epoch").find((r) => r.path === "Shots/Board.png");
      expect(row?.privacy).toBe("public");
    } finally {
      index.close();
    }
  });
});

describe("A saved answer's source with a byte that is not UTF-8", () => {
  test("is not stale while unchanged, as the index hashes it", () => {
    put(
      "Source.md",
      Buffer.concat([
        Buffer.from("# Source\n\nOdd byte: "),
        Buffer.from([0xff]),
        Buffer.from("\n"),
      ]),
    );
    put(
      "Answers/Odd.md",
      '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Source]]"\n---\n\nFrom the source.\n',
    );
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "odd-source"));
    try {
      index.sync();
      expect(answerStaleSources(vault, "Answers/Odd.md", index)).toEqual([]);
      put("Source.md", "# Source\n\nChanged.\n");
      expect(answerStaleSources(vault, "Answers/Odd.md", index)).toEqual(["Source.md"]);
    } finally {
      index.close();
    }
  });
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "A note linking a file that cannot be read (no permission)",
  () => {
    test("keeps the file from a reader without the grant: named to be read again, never judged current", () => {
      const vault = new Vault(root);
      const index = new SearchIndex(vault, join(dir, "unreadable"));
      const shut = join(root, "Agents", "Linker");
      try {
        index.sync();
        expect(index.referrersCurrent("Papers/Tool.pdf").state).toBe("current");
        chmodSync(shut, 0o000);
        // It may have gone private: withheld until it can be read. (That bringing the index up to
        // date then counts it as gone is main's own fault, left to c-agents-leaks.)
        expect(index.referrersCurrent("Papers/Tool.pdf")).toEqual({
          state: "stale",
          stale: ["Agents/Linker/Uses.md"],
        });
      } finally {
        chmodSync(shut, 0o755);
        index.close();
      }
    });
  },
);
