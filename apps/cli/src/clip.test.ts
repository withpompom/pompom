// Clip this page's names in the terminal (docs/capture-step2-plan.md part F): `clip keep` and
// `clip let-go` act on clips in the capture queue only, `clip keep --public` says "It is public"
// for the clip as it is and keeps it, and the old table's clips come into the queue when a clip
// command opens it. Fetching itself is the core's tests' (the fetcher refuses this Mac's addresses).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openQueue } from "@pompom/core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { checkCapture } from "../../../packages/core/src/capture/check.ts";
import { clipFiles } from "../../../packages/core/src/capture/clip.ts";
import { MOVED_FROM } from "../../../packages/core/src/capture/clip-legacy.ts";
import { submitCapture } from "../../../packages/core/src/capture/submit.ts";
import { runCli } from "./cli.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-clip-cli-"));
let vault: string;
let vaultId: string;
beforeAll(() => {
  vault = join(work, "vault");
  cpSync(SAMPLE, vault, { recursive: true });
  vaultId = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    [...args, "--vault", vault, "--cache-dir", join(work, "cache")],
    { out: (t) => out.push(t), err: (t) => err.push(t) },
    { cwd: work },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** A clip staged and checked as `clip` stages it, from an address given. */
/** A clip as `pompom clip` makes it (the terminal's own), or as Pompom's own page does. */
async function staged(
  url: string,
  title: string,
  by: "terminal" | "page" = "terminal",
): Promise<string> {
  const { queue } = openQueue(vault, vaultId);
  try {
    const { files, contentBytes } = clipFiles({
      facts: {
        url,
        finalUrl: url,
        mark: "pompom-picture-00",
        pictures: [],
        read: "full",
        words: 9,
      },
      markdown: "Some words about hamsters at night.\n",
      words: `${title}\nSome words about hamsters at night.`,
      fields: "",
      addresses: [url],
      pictures: new Map(),
    });
    const id = queue.stage({
      kind: "clip",
      route: "clip",
      title,
      files,
      contentBytes,
      ...(by === "terminal" ? { clippedBy: "terminal" as const } : {}),
    });
    await checkCapture(queue, id);
    return id;
  } finally {
    queue.close();
  }
}

function row(id: string) {
  const { queue } = openQueue(vault, vaultId);
  try {
    return queue.get(id);
  } finally {
    queue.close();
  }
}

describe("Clip this page's names in the terminal", () => {
  test("clip keep --public keeps a clip that looked private outside Private, without its query", async () => {
    const id = await staged("https://site.test/a?id=7", "Query page");
    expect(row(id)?.privacy).toBe("private");
    const r = await cli("clip", "keep", id, "--public", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ path: "Inbox/Query page.md", private: false });
    const text = readFileSync(join(vault, "Inbox/Query page.md"), "utf8");
    expect(text).toContain('url: "https://site.test/a"\n');
    expect(row(id)?.state).toBe("kept");
  });

  test("clip keep without --public keeps a private-looking clip in Private/Inbox", async () => {
    const id = await staged("https://site.test/b?id=8", "Other page");
    const r = await cli("clip", "keep", id, "--json");
    expect(JSON.parse(r.out)).toEqual({ path: "Private/Inbox/Other page.md", private: true });
  });

  test("clip let-go lets a clip go for a day, and capture put-back brings it back", async () => {
    const id = await staged("https://site.test/c", "Let go page");
    expect((await cli("clip", "let-go", id, "--json")).code).toBe(0);
    expect(row(id)?.state).toBe("let-go");
    expect((await cli("capture", "put-back", id, "--json")).code).toBe(0);
    expect(row(id)?.state).not.toBe("let-go");
  });

  test("without the Private grant, a clip made in Pompom's page that looks private is no clip to the terminal (Hunt P)", async () => {
    const priv = await staged("https://site.test/p?id=9", "Page clip", "page");
    for (const args of [
      ["keep", priv],
      ["keep", priv, "--public"],
      ["let-go", priv],
    ]) {
      const r = await cli("clip", ...args, "--json");
      expect(r.code).not.toBe(0);
      expect(`${r.out}${r.err}`).toMatch(/not waiting/);
    }
    expect(row(priv)?.state).toBe("ready");
    expect(row(priv)?.privacy).not.toBe("clear");
    // A clear one from the page is the terminal's to let go, as any clear capture is.
    const clear = await staged("https://site.test/q", "Clear page clip", "page");
    expect((await cli("clip", "let-go", clear, "--json")).code).toBe(0);
    expect(row(clear)?.state).toBe("let-go");
  });

  test("the clip names act on clips only, never on a capture that came another way", async () => {
    const { queue } = openQueue(vault, vaultId);
    let other: string;
    try {
      other = submitCapture(
        queue,
        { kind: "text", text: "a note to self" },
        { route: "terminal" },
      ).id;
      await checkCapture(queue, other);
    } finally {
      queue.close();
    }
    const keep = await cli("clip", "keep", other, "--json");
    expect(keep.code).not.toBe(0);
    expect(`${keep.out}${keep.err}`).toMatch(/not waiting/);
    expect((await cli("clip", "let-go", other, "--json")).code).not.toBe(0);
    expect(row(other)?.state).toBe("ready");
  });

  test("a clip in the old table comes into the queue when a clip command opens it", async () => {
    const cache = join(work, "cache");
    mkdirSync(cache, { recursive: true });
    // better-sqlite3 is core's, not the CLI's: its class from a queue's open database.
    const opened = openQueue(vault, vaultId).queue;
    const Database = opened.db.constructor as new (file: string) => typeof opened.db;
    opened.close();
    const db = new Database(join(cache, "clips.db"));
    db.exec(`create table clips (id text primary key, revision integer not null, url text not null,
      final_url text not null, title text not null, markdown text not null, pictures text not null,
      private_default integer not null, reasons text not null, read text not null,
      words integer not null, created integer not null, state text not null, claim_pid integer,
      claim_until integer, claim_gen integer not null default 0, note_path text, attempt_at integer)`);
    db.prepare(
      `insert into clips (id, revision, url, final_url, title, markdown, pictures, private_default,
        reasons, read, words, created, state) values ('00000000000000aa', 1, 'https://site.test/o',
        'https://site.test/o', 'Old clip', 'Old words.', '{"mark":"m","list":[]}', 0, '[]', 'full',
        2, ?, 'ready')`,
    ).run(Date.now());
    db.close();
    writeFileSync(join(cache, "unrelated"), "");
    // Any clip command opens the queue; this one is refused, and the move has happened anyway.
    await cli("clip", "let-go", "zzzzzzzzzzzzzzzz", "--json");
    const { queue } = openQueue(vault, vaultId);
    try {
      const moved = queue.receipt(MOVED_FROM, "00000000000000aa");
      expect(moved).toBeDefined();
      const r = queue.get(moved?.capture as string);
      expect(r?.kind).toBe("clip");
      expect(r?.state).toBe("ready");
    } finally {
      queue.close();
    }
  });
});
