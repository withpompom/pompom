// A note made from a link (`note new --from`): core judges the note the link is written in, by its
// folder and its private tags, and makes the new note in Private when that note is private or its
// privacy cannot be told (rule 8; Codex's review of a-link-unwritten, 4 December 2026).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Vault } from "../vault/vault.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let cache: string;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const has = (path: string) => existsSync(join(vault, path));

async function make(input: Record<string, unknown>): Promise<Record<string, any>> {
  const ctx = new Context({
    vault,
    cacheDir: cache,
    now: Date.UTC(2026, 11, 4),
    client: "browser",
  });
  try {
    const c = COMMANDS.find((x) => x.name === "note new");
    if (!c) throw new Error("no command note new");
    return (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
  } finally {
    ctx.close();
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-link-private-"));
  vault = join(dir, "vault");
  cache = join(dir, "cache");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a note made from a link", { timeout: 30000 }, () => {
  it("from a note private by a private tag, outside Private, is made in Private", async () => {
    put("Notes/Health.md", "---\ntags: [health]\n---\nSee [[Secret plan]].\n");
    const r = await make({ name: "Secret plan", from: "Notes/Health.md" });
    expect(r.path).toBe("Private/Secret plan.md");
    expect(has("Secret plan.md")).toBe(false);
    expect(readdirSync(vault).filter((f) => f.endsWith(".md"))).toEqual([]);
  });

  it("from a note private by an inline private tag, keeps the link's folder under Private", async () => {
    put("Notes/Day.md", "Feeling better #health/sleep\n\nSee [[Projects/Plan]].\n");
    const r = await make({ name: "Plan", folder: "Projects", from: "Notes/Day.md" });
    expect(r.path).toBe("Private/Projects/Plan.md");
    expect(has("Projects/Plan.md")).toBe(false);
  });

  it("from a note in the Private folder, is made in Private, once", async () => {
    put("private/Work/b.md", "See [[Plan]].\n");
    expect((await make({ name: "Plan", from: "private/Work/b.md" })).path).toMatch(
      /^[Pp]rivate\/Plan\.md$/,
    );
    // Where capitals count (Linux), "private" is another folder, and two such side by side are refused.
    if (!has("Private")) rmSync(join(vault, "private"), { recursive: true });
    put("Private/a.md", "See [[Private/Ideas/Plan]].\n");
    const r = await make({ name: "Plan", folder: "Private/Ideas", from: "Private/a.md" });
    // The disk ignores case: Private is the folder already there, spelt as it is.
    expect(r.path).toMatch(/^[Pp]rivate\/Ideas\/Plan\.md$/);
  });

  it("from a note whose privacy cannot be told, is made in Private", async () => {
    // Its properties broken: its tags cannot be read.
    put("Notes/Broken.md", "---\ntags: [health\n---\nSee [[One]].\n");
    expect((await make({ name: "One", from: "Notes/Broken.md" })).path).toBe("Private/One.md");
    // The settings that say which tags are private cannot be read.
    put("pompom.yaml", "version: 1\nprivate_tags: [health\n");
    put("Notes/Tagged.md", "#work\n\nSee [[Two]].\n");
    expect((await make({ name: "Two", from: "Notes/Tagged.md" })).path).toBe("Private/Two.md");
  });

  it("from a public note, or one not written yet outside Private, is made where the link says", async () => {
    put("Notes/Public.md", "#work\n\nSee [[Plan]].\n");
    expect((await make({ name: "Plan", from: "Notes/Public.md" })).path).toBe("Plan.md");
    expect((await make({ name: "Idea", folder: "Ideas", from: "Notes/Public.md" })).path).toBe(
      "Ideas/Idea.md",
    );
    // Today's note before its first save: judged by its words on the page.
    expect(
      (await make({ name: "Later", from: "Daily/2026-12-04.md", fromText: "See [[Later]]\n" }))
        .path,
    ).toBe("Later.md");
    // A note with no path yet, or no source at all: as before.
    expect((await make({ name: "Blank", from: "" })).path).toBe("Blank.md");
    expect((await make({ name: "Plain" })).path).toBe("Plain.md");
  });

  it("refuses a source outside the vault", async () => {
    await expect(make({ name: "X", from: "../outside.md" })).rejects.toThrow();
    expect(has("X.md")).toBe(false);
  });
});

describe("a note made from a link: the ways round it (Codex and Stream E, 4 December 2026)", {
  timeout: 30000,
}, () => {
  async function refusal(p: Promise<unknown>): Promise<any> {
    try {
      await p;
    } catch (error) {
      return error;
    }
    throw new Error("it did not refuse");
  }
  async function trash(note: string) {
    const ctx = new Context({
      vault,
      cacheDir: cache,
      now: Date.UTC(2026, 11, 4),
      client: "browser",
    });
    try {
      const c = COMMANDS.find((x) => x.name === "note trash");
      if (!c) throw new Error("no command note trash");
      await c.run(ctx, c.input.parse({ note }));
    } finally {
      ctx.close();
    }
  }

  it("from a link to a private note inside the vault, is made in Private or refused, never public", async () => {
    put("Private/Secret.md", "Secret words.\n");
    symlinkSync("Private/Secret.md", join(vault, "Alias.md"));
    const made = await make({ name: "X", from: "Alias.md" }).then(
      (r) => r.path as string,
      () => undefined,
    );
    expect(made === undefined || made === "Private/X.md", String(made)).toBe(true);
    expect(has("X.md")).toBe(false);
  });

  it("from a note not written yet under a link to the Private folder, is made in Private or refused, never public", async () => {
    mkdirSync(join(vault, "Private"), { recursive: true });
    symlinkSync("Private", join(vault, "Alias"));
    const made = await make({ name: "X", from: "Alias/Draft.md", fromText: "[[X]]\n" }).then(
      (r) => r.path as string,
      () => undefined,
    );
    expect(made === undefined || made === "Private/X.md", String(made)).toBe(true);
    expect(has("X.md")).toBe(false);
  });

  it("from words not saved yet that carry a private tag, is made in Private", async () => {
    // Today's note before its first save, its words on the page only.
    const a = await make({
      name: "Secret plan",
      from: "Daily/2026-12-05.md",
      fromText: "#health [[Secret plan]]\n",
    });
    expect(a.path).toBe("Private/Secret plan.md");
    // A saved public note, the tag typed a moment ago.
    put("Notes/Open.md", "Open words.\n");
    const b = await make({
      name: "Dr Lee",
      from: "Notes/Open.md",
      fromText: "Open words. #health [[Dr Lee]]\n",
    });
    expect(b.path).toBe("Private/Dr Lee.md");
    // A saved private note whose page has lost the tag: the stricter of the two still counts.
    put("Notes/Tagged.md", "#health\n\nWords.\n");
    const c = await make({ name: "Kept", from: "Notes/Tagged.md", fromText: "Words.\n" });
    expect(c.path).toBe("Private/Kept.md");
    expect(has("Secret plan.md") || has("Dr Lee.md") || has("Kept.md")).toBe(false);
  });

  it("from a saved answer whose sources are private or gone, is made in Private", async () => {
    put("Private/Plan.md", "Plan.\n");
    const answer = (cites: string) =>
      `---\ncreated_by: pompom\nkind: answer\nevidence: inferred\ncites_version: 2\ncites:\n  - "${cites}"\n---\n\nWords.\n`;
    put("Answers/A.md", answer("[[Private/Plan]]"));
    put("Answers/B.md", answer("[[Nowhere]]"));
    expect((await make({ name: "From A", from: "Answers/A.md" })).path).toBe("Private/From A.md");
    expect((await make({ name: "From B", from: "Answers/B.md" })).path).toBe("Private/From B.md");
  });

  it("from a private note, a link to a private note in the trash still offers it back, by its name", async () => {
    put("Private/a.md", "See [[Plan]].\n");
    put("Private/Ideas/Plan.md", "Plan words.\n");
    await trash("Private/Ideas/Plan.md");
    const e = await refusal(make({ name: "Plan", from: "Private/a.md", unlessTrashed: true }));
    expect(e.code).toBe("in_trash");
    expect(JSON.parse(e.data.deletions)[0].path).toBe("Private/Ideas/Plan.md");
    // Private by a tag, in the trash, from a note private by a tag.
    put("Notes/Health.md", "#health\n\nSee [[Dr Lee]].\n");
    put("Notes/Dr Lee.md", "#health\n\nVisits.\n");
    await trash("Notes/Dr Lee.md");
    const t = await refusal(make({ name: "Dr Lee", from: "Notes/Health.md", unlessTrashed: true }));
    expect(t.code).toBe("in_trash");
  });

  it("from a private note asking for a folder in Private, a public note of a like path in the trash is not offered back", async () => {
    put("Private/Home.md", "See [[Private/X]].\n");
    put("Archive/Private/X.md", "Public words.\n");
    await trash("Archive/Private/X.md");
    const r = await make({
      name: "X",
      folder: "Private",
      from: "Private/Home.md",
      unlessTrashed: true,
    });
    expect(r.path).toBe("Private/X.md");
  });

  it("from a private note, a public note of the name in the trash is not offered back", async () => {
    put("Private/b.md", "See [[Open plan]].\n");
    put("Open plan.md", "Public words.\n");
    await trash("Open plan.md");
    const r = await make({ name: "Open plan", from: "Private/b.md", unlessTrashed: true });
    expect(r.path).toBe("Private/Open plan.md");
  });
});

describe("a note made from a link: a source not there (Codex's fourth review, 5 December 2026)", {
  timeout: 30000,
}, () => {
  const made = (input: Record<string, unknown>) =>
    make(input).then(
      (r) => r.path as string,
      () => undefined,
    );
  /** Whether this disk keeps `a` and `A` apart. */
  const caseKept = () => {
    const probe = mkdtempSync(join(tmpdir(), "pompom-case-"));
    try {
      writeFileSync(join(probe, "a"), "");
      return !existsSync(join(probe, "A"));
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  };

  it("beneath a folder link that leads nowhere: Private or refused, never public", async () => {
    symlinkSync("Nowhere", join(vault, "Gone"));
    const r = await made({ name: "X", from: "Gone/Draft.md", fromText: "[[X]]\n" });
    expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
    expect(has("X.md")).toBe(false);
  });

  it.skipIf(!caseKept())(
    "beneath a folder link to the same name in another case: Private or refused, never public",
    async () => {
      mkdirSync(join(vault, "Docs"));
      symlinkSync("Docs", join(vault, "docs"));
      const r = await made({ name: "X", from: "docs/Draft.md", fromText: "[[X]]\n" });
      expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
      expect(has("X.md")).toBe(false);
    },
  );

  it("with no path yet, its words decide: a private tag makes it Private", async () => {
    expect(await made({ name: "X", fromText: "#health [[X]]\n" })).toBe("Private/X.md");
    expect(await made({ name: "Y", from: "", fromText: "#health [[Y]]\n" })).toBe("Private/Y.md");
    expect(await made({ name: "Z", fromText: "Open [[Z]]\n" })).toBe("Z.md");
    // A saved answer's words, pasted with no path yet, citing a private note: not told, so Private.
    put("Private/Plan.md", "Plan.\n");
    const answer =
      '---\ncreated_by: pompom\nkind: answer\nevidence: inferred\ncites_version: 2\ncites:\n  - "[[Private/Plan]]"\n---\n\nWords [[W]].\n';
    expect(await made({ name: "W", fromText: answer })).toBe("Private/W.md");
    expect(has("X.md") || has("Y.md")).toBe(false);
  });
});

describe("a note made from a link: the final rule for a source not there (Codex's fifth review)", {
  timeout: 30000,
}, () => {
  const made = (input: Record<string, unknown>) =>
    make(input).then(
      (r) => r.path as string,
      () => undefined,
    );
  const caseKept = () => {
    const probe = mkdtempSync(join(tmpdir(), "pompom-case-"));
    try {
      writeFileSync(join(probe, "a"), "");
      return !existsSync(join(probe, "A"));
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  };

  it("not there and no words from the page: Private or refused, never public", async () => {
    const r = await made({ name: "X", from: "Notes/Draft.md" });
    expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
    expect(has("X.md")).toBe(false);
  });

  it("not there, in a folder named private in another case: Private", async () => {
    expect(await made({ name: "X", from: "PRIVATE/Draft.md", fromText: "[[X]]\n" })).toMatch(
      /^[Pp]rivate\/X\.md$/,
    );
    expect(has("X.md")).toBe(false);
  });

  it.skipIf(!caseKept())(
    "there, read through a folder link to the same name in another case: Private or refused",
    async () => {
      put("Docs/Plain.md", "Plain words.\n");
      symlinkSync("Docs", join(vault, "docs"));
      const r = await made({ name: "X", from: "docs/Plain.md", fromText: "Plain words.\n" });
      expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
      expect(has("X.md")).toBe(false);
    },
  );
});

describe("a note made from a link: Codex's sixth review (5 December 2026)", {
  timeout: 30000,
}, () => {
  const made = (input: Record<string, unknown>) =>
    make(input).then(
      (r) => r.path as string,
      () => undefined,
    );
  const caseKept = () => {
    const probe = mkdtempSync(join(tmpdir(), "pompom-case-"));
    try {
      writeFileSync(join(probe, "a"), "");
      return !existsSync(join(probe, "A"));
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  };

  it("not there, a folder on the way made a link while it is read: Private or refused", async () => {
    mkdirSync(join(vault, "Private"), { recursive: true });
    mkdirSync(join(vault, "Notes"), { recursive: true });
    const read = Vault.prototype.readExact;
    const spy = vi.spyOn(Vault.prototype, "readExact").mockImplementation(function (
      this: Vault,
      path: string,
    ) {
      if (path === "Notes/Draft.md") {
        rmSync(join(vault, "Notes"), { recursive: true, force: true });
        symlinkSync("Private", join(vault, "Notes"));
      }
      return read.call(this, path);
    });
    try {
      const r = await made({ name: "X", from: "Notes/Draft.md", fromText: "[[X]]\n" });
      expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
      expect(has("X.md")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it.skipIf(!caseKept())(
    "a link to a note of the same name in another case: Private or refused",
    async () => {
      put("Plain.md", "Plain words.\n");
      symlinkSync("Plain.md", join(vault, "plain.md"));
      const r = await made({ name: "X", from: "plain.md", fromText: "Plain words.\n" });
      expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
      expect(has("X.md")).toBe(false);
    },
  );

  it("a link that an exact read lets through, as one in another case does where case is kept: Private or refused", async () => {
    put("Plain.md", "Plain words.\n");
    symlinkSync("Plain.md", join(vault, "Alias.md"));
    const read = Vault.prototype.readExact;
    // Where case is kept, `readExact` passes a link to a note of the same name in another case:
    // here the read is made to pass so the look at the file itself is what is tested.
    const spy = vi.spyOn(Vault.prototype, "readExact").mockImplementation(function (
      this: Vault,
      path: string,
    ) {
      return read.call(this, path === "Alias.md" ? "Plain.md" : path);
    });
    try {
      const r = await made({ name: "X", from: "Alias.md", fromText: "Plain words.\n" });
      expect(r === undefined || r === "Private/X.md", String(r)).toBe(true);
      expect(has("X.md")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("a draft with a byte-order mark before a property block never closed: Private", async () => {
    expect(await made({ name: "X", fromText: "\uFEFF---\ntags: [health]\nSee [[X]]\n" })).toBe(
      "Private/X.md",
    );
  });

  it("a draft with no path is judged by its words alone, never by a note's verdict", async () => {
    put("Untitled.md", "#health\n\nPrivate words.\n");
    const ctx = new Context({
      vault,
      cacheDir: cache,
      now: Date.UTC(2026, 11, 5),
      client: "browser",
    });
    try {
      ctx.index().sync();
    } finally {
      ctx.close();
    }
    expect(await made({ name: "X", fromText: "Plain [[X]]\n" })).toBe("X.md");
  });
});

describe("a page's words past the cap (Claude's review, 5 December 2026)", {
  timeout: 30000,
}, () => {
  const long = `${"a".repeat(4_000_000)}b`;
  const made = (input: Record<string, unknown>) =>
    make(input).then(
      (r) => r.path as string,
      (e) => `refused: ${e}`,
    );

  it("a public saved note: the link is made, public", async () => {
    put("Plain.md", "Plain words.\n");
    expect(await made({ name: "X", from: "Plain.md", fromText: long })).toBe("X.md");
  });

  it("a private saved note: Private", async () => {
    put("Mine.md", "#health\n");
    expect(await made({ name: "X", from: "Mine.md", fromText: long })).toBe("Private/X.md");
  });

  it("a source not there, or with no path: Private", async () => {
    expect(await made({ name: "X", from: "Gone.md", fromText: long })).toBe("Private/X.md");
    expect(await made({ name: "Y", fromText: long })).toBe("Private/Y.md");
  });
});
