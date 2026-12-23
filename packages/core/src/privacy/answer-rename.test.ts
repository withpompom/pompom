// Pompom's rename follows a saved answer's cites by their exact paths (docs/answer-privacy-plan.md,
// section 2, "Pompom's rename"): a cite moves with the file at its written path, to the new full
// path, and is never re-pointed at a namesake.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { planMoves } from "../files/move.ts";
import { originPrivacy } from "../models/ask-chain.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";

let dir: string;
let root: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const read = (p: string) => readFileSync(join(root, p), "utf8");
const answer = (cite: string) =>
  put(
    "Answers/A.md",
    `---\nkind: answer\ncites_version: 2\ncites:\n  - "[[${cite}]]"\n---\n\nANSWER-WORDS.\n`,
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-answer-rename-"));
  root = join(dir, "vault");
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("Notes/Open.md", "# Open\n\nPublic words.\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (name: string, input: Record<string, unknown>) => {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache") });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no ${name} command`);
    return await command.run(ctx, command.input.parse(input));
  } finally {
    ctx.close();
  }
};
const privacy = () => {
  const vault = new Vault(root);
  const index = new SearchIndex(vault, join(dir, "cache"));
  try {
    index.sync();
    return originPrivacy(vault, index, "Answers/A.md");
  } finally {
    index.close();
  }
};

describe("Pompom's rename and a saved answer's cites", () => {
  test("renaming the cited note writes its new full path, and the answer stays public", async () => {
    answer("Notes/Open");
    expect(privacy()).toBe("public");
    await run("note rename", { note: "Notes/Open.md", name: "Opened" });
    expect(read("Answers/A.md")).toContain('"[[Notes/Opened]]"');
    expect(privacy()).toBe("public");
  });

  test("a rename is refused, naming the note, when one that links to it is not saved as UTF-8 (18 December 2026)", async () => {
    // "中文 [[Open]]" in GBK: rewritten as text, its letters would all be lost.
    const old = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, ...Buffer.from(" [[Open]]\n")]);
    writeFileSync(join(root, "Old.md"), old);
    await expect(run("note rename", { note: "Notes/Open.md", name: "Opened" })).rejects.toThrow(
      /nothing was moved: Old\.md, whose text is not saved as UTF-8/,
    );
    expect(readFileSync(join(root, "Old.md")).equals(old)).toBe(true);
    expect(existsSync(join(root, "Notes/Open.md"))).toBe(true);
  });

  test("renaming the cited note and back again in one session writes the path back, and the answer stays public", async () => {
    answer("Notes/Open");
    // In one session, as the server does: the server's settle brings the index up to date with
    // Pompom's own writes before each move is planned (Codex recheck 4: an answer the index has
    // not read as it is now keeps its cites as written).
    const ctx: Context = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      settle: async () => void ctx.index().sync(),
    });
    try {
      const rename = COMMANDS.find((c) => c.name === "note rename");
      if (!rename) throw new Error("no rename");
      await rename.run(ctx, rename.input.parse({ note: "Notes/Open.md", name: "Opened" }));
      await rename.run(ctx, rename.input.parse({ note: "Notes/Opened.md", name: "Open" }));
    } finally {
      ctx.close();
    }
    expect(read("Answers/A.md")).toContain('"[[Notes/Open]]"');
    expect(privacy()).toBe("public");
  });

  test("moving the cited note to another folder writes its new full path", async () => {
    answer("Notes/Open");
    mkdirSync(join(root, "Elsewhere"));
    await run("note move", { note: "Notes/Open.md", folder: "Elsewhere" });
    expect(read("Answers/A.md")).toContain('"[[Elsewhere/Open]]"');
    expect(privacy()).toBe("public");
  });

  test("a case-only rename writes the new spelling", async () => {
    answer("Notes/Open");
    await run("note rename", { note: "Notes/Open.md", name: "OPEN" });
    expect(read("Answers/A.md")).toContain('"[[Notes/OPEN]]"');
    expect(privacy()).toBe("public");
  });

  test("a case-only rename told as paths, the answer first, keeps the answer public", () => {
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      // What Pompom's rename writes, told to the index as the watcher tells it, the answer first:
      // the old path's removal, which marks cites under its key broken, must come before the
      // answer's new cite (the same key) is read.
      renameSync(join(root, "Notes/Open.md"), join(root, "Notes/OPEN.md"));
      answer("Notes/OPEN");
      index.syncPaths(["Answers/A.md", "Notes/Open.md", "Notes/OPEN.md"]);
      expect(originPrivacy(vault, index, "Answers/A.md")).toBe("public");
    } finally {
      index.close();
    }
  });

  test("a case-only rename whose answer was read before the move keeps the answer public", () => {
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      renameSync(join(root, "Notes/Open.md"), join(root, "Notes/OPEN.md"));
      answer("Notes/OPEN");
      // A privacy check brings only the answer up to date first; the watcher's batch comes after.
      index.syncPaths(["Answers/A.md"]);
      index.syncPaths(["Notes/Open.md", "Notes/OPEN.md"]);
      expect(originPrivacy(vault, index, "Answers/A.md")).toBe("public");
    } finally {
      index.close();
    }
  });

  test("a case-only rename that waits for its new path keeps the answer public once it is read", () => {
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      renameSync(join(root, "Notes/Open.md"), join(root, "Notes/OPEN.md"));
      answer("Notes/OPEN");
      const read = vault.readExact.bind(vault);
      const spy = vi.spyOn(vault, "readExact").mockImplementation((p: string) => {
        if (p === "Notes/OPEN.md") throw new Error("not now");
        return read(p);
      });
      index.sync();
      // Not public while the moved note cannot be read.
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
      spy.mockRestore();
      index.sync();
      expect(originPrivacy(vault, index, "Answers/A.md")).toBe("public");
    } finally {
      index.close();
    }
  });

  test("a source replaced under a new spelling of its path, not continued, still breaks the cite", () => {
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      unlinkSync(join(root, "Notes/Open.md"));
      put("Notes/OPEN.md", "# OPEN\n\nA different note with other words.\n");
      index.syncPaths(["Notes/Open.md", "Notes/OPEN.md"]);
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
    } finally {
      index.close();
    }
  });

  test("a private source swapped for a public note with its copied id under a new spelling keeps the cite broken (Claude review)", () => {
    put("Notes/Open.md", "---\nid: same-id\ntags: [health]\n---\n\nPrivate words.\n");
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
      unlinkSync(join(root, "Notes/Open.md"));
      put("Notes/OPEN.md", "---\nid: same-id\n---\n\nOther public words.\n");
      index.syncPaths(["Notes/Open.md", "Notes/OPEN.md"]);
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
    } finally {
      index.close();
    }
  });

  test("a private source swapped for a public note with its body under a new spelling keeps the cite broken (Codex)", () => {
    put("Notes/Open.md", "---\ntags: [health]\nsummary: Private words.\n---\n\nThe same body.\n");
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
      unlinkSync(join(root, "Notes/Open.md"));
      put("Notes/OPEN.md", "---\nsummary: Public words.\n---\n\nThe same body.\n");
      // Indexed, and the answer's cite broken: not merely unread.
      expect(index.syncPaths(["Notes/Open.md", "Notes/OPEN.md"]).failed).toEqual([]);
      expect(index.brokenCites("Answers/A.md").size).toBe(1);
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
    } finally {
      index.close();
    }
  });

  test("a case-only rename whose file is replaced after the move was found keeps the cite broken (Codex)", () => {
    put("Notes/Open.md", "---\ntags: [health]\n---\n\nPrivate words.\n");
    answer("Notes/Open");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    try {
      index.sync();
      renameSync(join(root, "Notes/Open.md"), join(root, "Notes/OPEN.md"));
      // The move is found from the renamed file's words; by the time it is indexed, another
      // writer has put a public note there.
      const read = vault.readExact.bind(vault);
      vi.spyOn(vault, "readExact").mockImplementation((p: string) =>
        p === "Notes/OPEN.md" ? Buffer.from("# OPEN\n\nOther public words.\n") : read(p),
      );
      expect(index.syncPaths(["Notes/Open.md", "Notes/OPEN.md"]).failed).toEqual([]);
      expect(index.brokenCites("Answers/A.md").size).toBe(1);
      expect(originPrivacy(vault, index, "Answers/A.md")).not.toBe("public");
    } finally {
      vi.restoreAllMocks();
      index.close();
    }
  });

  test("renaming a public namesake of a cite that names no file never re-points the answer", async () => {
    // A cite at the vault's top whose note is gone: the resolver would pick the namesake by name.
    put("Open.md", "# Open\n\nPublic words at the top.\n");
    answer("Open");
    unlinkSync(join(root, "Open.md"));
    expect(privacy()).not.toBe("public");
    await run("note rename", { note: "Notes/Open.md", name: "Shut" });
    expect(read("Answers/A.md")).toContain('"[[Open]]"');
    expect(privacy()).not.toBe("public");
  });

  test("renaming a public note that took a gone source's path keeps the cite broken (Codex recheck 3)", async () => {
    answer("Notes/Open");
    expect(privacy()).toBe("public");
    // The source goes to Private/ outside Pompom; the index sees it go.
    mkdirSync(join(root, "Private"));
    renameSync(join(root, "Notes/Open.md"), join(root, "Private/Open.md"));
    expect(privacy()).not.toBe("public");
    // A public replacement takes the old path, and Pompom renames it.
    put("Notes/Open.md", "# Open\n\nA different public note.\n");
    expect(privacy()).not.toBe("public");
    await run("note rename", { note: "Notes/Open.md", name: "Other" });
    expect(read("Answers/A.md")).toContain('"[[Notes/Open]]"');
    expect(privacy()).not.toBe("public");
  });

  test("a move that takes an answer Pompom has not read as it is now is refused, so its cites' marks are never lost (Codex rechecks 4 and 5)", () => {
    answer("Notes/Open");
    expect(privacy()).toBe("public");
    // The answer moves in Finder; before the index reads it, Pompom plans a move that takes it.
    renameSync(join(root, "Answers/A.md"), join(root, "Answers/B.md"));
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "cache"));
    const writer = new VaultWriter(vault, join(dir, "cache"));
    try {
      expect(() =>
        planMoves(index, writer, [
          { from: "Answers/B.md", to: "Moved/B.md" },
          { from: "Notes/Open.md", to: "Moved/Open.md" },
        ]),
      ).toThrow(/still reading/);
      expect(() => planMoves(index, writer, [{ from: "Answers/B.md", to: "Moved/B.md" }])).toThrow(
        /still reading/,
      );
      // Once the index has read it, the same move goes ahead and follows the cite.
      index.sync();
      const plan = planMoves(index, writer, [
        { from: "Answers/B.md", to: "Moved/B.md" },
        { from: "Notes/Open.md", to: "Moved/Open.md" },
      ]);
      const wrote = plan.ops.find((o) => o.op === "write" || o.op === "create");
      expect(wrote && "content" in wrote ? String(wrote.content) : "").toContain(
        '"[[Moved/Open]]"',
      );
    } finally {
      writer.close();
      index.close();
    }
  });
});
