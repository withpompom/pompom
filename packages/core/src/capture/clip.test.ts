// Clip this page on the capture queue (docs/capture-step2-plan.md part F): a page fetched, read and
// staged as a capture of kind `clip`, checked by the queue's checker, and kept as the same note as
// before. The old table's own tests of claims and settling are the queue's now (keep.test.ts,
// queue.test.ts); the clip's pass here as they were, but for the id's pattern and the queue's names.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { captureShow } from "../commands/capture-commands.ts";
import { parseNote } from "../markdown/parse.ts";
import { readOutbound } from "../outbound/log.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter, type WriterOptions } from "../write/writer.ts";
import { checkCapture } from "./check.ts";
import { checkInPieces } from "./check-worker.ts";
import { type ClipCard, clipCard, clipPage as stageClip } from "./clip.ts";
import type { FetcherOptions } from "./fetcher.ts";
import { keepCapture, unkeepCapture } from "./keep.ts";
import { letGo, showCapture } from "./lifecycle.ts";
import { safeName } from "./names.ts";
import { CaptureQueue, ID } from "./queue.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-clips-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A vault, its writer and a capture queue, fresh. */
function fresh(options: WriterOptions = {}) {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const cache = join(dir, "cache");
  const vault = new Vault(root);
  const store = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  return { root, vault, writer: new VaultWriter(vault, cache, options), store, cache };
}

/** `clip`: staged, checked, its card. */
async function clipPage(q: CaptureQueue, url: string, o: FetcherOptions): Promise<ClipCard> {
  const id = await stageClip(q, url, o);
  expect(id).toMatch(ID);
  await checkCapture(q, id);
  const row = q.get(id);
  if (!row) throw new Error("not staged");
  return clipCard(q, row);
}

/** `clip keep`, as the command runs it: `--public` is "It is public", then Keep. */
function keepClip(
  q: CaptureQueue,
  vault: Vault,
  writer: VaultWriter,
  id: string,
  o: { private?: boolean; fullAddress?: boolean; author: string },
) {
  const row = q.get(id);
  if (o.private === false && row && row.privacy !== "clear") q.makePublic(id, row.revision);
  return keepCapture(q, vault, writer, id, {
    to: o.private ? { to: "private" } : { to: "inbox" },
    author: o.author,
    ...(o.fullAddress ? { fullAddress: true } : {}),
  });
}

/** The clips waiting for an answer. */
const ready = (q: CaptureQueue) =>
  (
    q.db.prepare("select id from captures where kind = 'clip' and state = 'ready'").all() as {
      id: string;
    }[]
  ).map((r) => r.id);

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const picture = PNG.sync.write(new PNG({ width: 8, height: 6 }));

let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const html = (body: string, title = "Hamsters at night") =>
      `<!doctype html><html><head><title>${title}</title></head><body><article><h1>${title}</h1>${body}</article></body></html>`;
    if (u.pathname === "/article") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        html(
          `<p>${words(120)} <a href="https://web.archive.org/web/20220129013453/https://x.test/a">archived</a> <a href="https://gist.example/simonw/38246d2f230bd1d5cf8b4907e8871ed1">a gist</a></p><p><img src="/pic.png" alt="A hamster"></p><p><img src="/missing.png" alt="Gone"></p><p>- [ ] not a task #notatag [[not a link]]</p>`,
        ),
      );
    } else if (u.pathname === "/pic.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(picture);
    } else if (u.pathname === "/secret") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<p>${words(100)} Your verification code is 482913.</p>`, "A reset page"));
    } else if (u.pathname === "/bold-password") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<p>${words(100)}</p><p>Your <b>password</b>: hunter2!</p>`, "Welcome"));
    } else if (u.pathname === "/hidden-key") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        html(
          `<p>${words(100)}</p><form><input type="hidden" name="t" value="ghp_${"a1B2".repeat(9)}"><input type="hidden" name="csrf" value="${"Zx9Qw3Er7Ty1".repeat(4)}"></form>`,
          "A form",
        ),
      );
    } else if (u.pathname === "/csrf-only") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        html(
          `<p>${words(100)}</p><form><input type="hidden" name="csrf" value="${"Zx9Qw3Er7Ty1".repeat(4)}"></form>`,
          "A form",
        ),
      );
    } else if (u.pathname === "/tricky") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        html(
          `<p>${words(100)}</p><p><img src="/pic.png" alt="a [test]"></p><p><img src="/missing.png" alt="<b>HTML</b> **bold** [[x]]"></p>`,
          "Article ![[Private/Secret]] and [[Linked]]",
        ),
      );
    } else if (u.pathname === "/placeholder") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        html(
          `<p>${words(100)} pompom-picture:0 here</p><p><code>![a](&lt;pompom-picture:0&gt;)</code></p><pre>![b](&lt;pompom-picture:0&gt;)</pre><p><img src="/pic.png" alt="real"></p>`,
          "Places",
        ),
      );
    } else if (u.pathname === "/short") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>Only a few words here, then nothing.</p>", "Short"));
    } else if (u.pathname === "/json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const local = {
  log: { dir: join(work, "outbound"), kind: "clip" as const },
  resolve: async () => [{ address: "127.0.0.1", family: 4 }],
  allowed: (a: string) => a === "127.0.0.1",
  own: new Set<string>(),
};
const at = (path: string) => `http://site.test:${port}${path}`;

describe("Clip this page", () => {
  test("a clip and its pictures are one row in the log of what Pompom sends out", async () => {
    const { store } = fresh();
    const dir = mkdtempSync(join(work, "log-"));
    await stageClip(store, at("/article"), { ...local, log: { dir, kind: "clip" } });
    const { rows } = readOutbound(dir);
    expect(rows.map((r) => [r.kind, r.site])).toEqual([["clip", "site.test"]]);
    expect(rows[0]?.requests).toBeGreaterThanOrEqual(2);
  });

  test("a clip the terminal made says so; one from Pompom's own page does not (Hunt P)", async () => {
    const { store } = fresh();
    const mine = await stageClip(store, at("/article"), { ...local, clippedBy: "terminal" });
    const page = await stageClip(store, at("/article"), local);
    expect(store.get(mine)?.clipped_by).toBe("terminal");
    expect(store.get(page)?.clipped_by).toBeNull();
  });

  test("a page is staged, never written to the vault, then kept as one note with its picture", async () => {
    const { vault, writer, store, root } = fresh();
    const card = await clipPage(store, `${at("/article")}?utm_source=x`, local);
    expect(card.title).toBe("Hamsters at night");
    expect(card.url).toBe(at("/article"));
    // A public page's links, a gist's long path and an archive's timestamp among them, are public.
    expect(card.privateDefault).toBe(false);
    expect(card.read).toBe("full");
    expect(card.pictures).toBe(1);
    expect(card.picturesNotFetched).toBe(1);
    // Nothing in the vault yet.
    expect(vault.files().length).toBe(0);
    const kept = keepClip(store, vault, writer, card.id, { author: "you" });
    expect(kept.path).toBe("Inbox/Hamsters at night.md");
    const text = readFileSync(join(root, kept.path), "utf8");
    expect(text).toMatch(
      /^---\ntitle: "Hamsters at night"\nsource: "web"\nurl: "http:\/\/site\.test:\d+\/article"\nclipped: "\d{4}-\d{2}-\d{2}"\n---\n/,
    );
    // The whole path, so a private clip's picture never resolves to a public one of that name.
    expect(text).toContain("![[Attachments/Hamsters at night 1.png|A hamster]]");
    expect(text).toContain("[Gone](<");
    expect(readFileSync(join(root, "Attachments/Hamsters at night 1.png")).length).toBeGreaterThan(
      0,
    );
    // Read back by core's own parser: nothing of the page became Pompom's syntax.
    const parsed = parseNote(kept.path, text);
    expect(parsed.tags).toEqual([]);
    expect(parsed.tasks ?? []).toEqual([]);
    expect(parsed.links.filter((l) => !l.embed)).toEqual([]);
    // Kept once: a second Keep is refused.
    expect(() => keepClip(store, vault, writer, card.id, { author: "you" })).toThrow(
      /already saved/,
    );
  }, 30_000);

  test("a page that looks private is kept private by default, in Private/Inbox, with the reason", async () => {
    const { vault, writer, store } = fresh();
    const card = await clipPage(store, at("/secret"), local);
    expect(card.privateDefault).toBe(true);
    expect(card.reasons.join(" ")).toMatch(/verification code/);
    const kept = keepClip(store, vault, writer, card.id, { author: "you" });
    expect(kept.path).toBe("Private/Inbox/A reset page.md");
    expect(kept.private).toBe(true);
  }, 30_000);

  test("an address with a query defaults to private; the kept address loses it unless asked", async () => {
    const { vault, writer, store, root } = fresh();
    const card = await clipPage(store, `${at("/article")}?id=7`, local);
    expect(card.privateDefault).toBe(true);
    expect(card.reasons.join(" ")).toMatch(/query/);
    const kept = keepClip(store, vault, writer, card.id, { author: "you", private: false });
    expect(kept.path).toBe("Inbox/Hamsters at night.md");
    expect(readFileSync(join(root, kept.path), "utf8")).toMatch(
      /url: "http:\/\/site\.test:\d+\/article"\n/,
    );
    const again = await clipPage(store, `${at("/article")}?id=7`, local);
    const full = keepClip(store, vault, writer, again.id, {
      author: "you",
      private: false,
      fullAddress: true,
    });
    // A name taken moves on to " 2", never overwriting.
    expect(full.path).toBe("Inbox/Hamsters at night 2.md");
    expect(readFileSync(join(root, full.path), "utf8")).toContain("/article?id=7");
  }, 30_000);

  test("capture show tells a clip's page as its card does: addresses, how much was read, reasons in words", async () => {
    const { store } = fresh();
    const card = await clipPage(store, `${at("/article")}?id=7`, local);
    const shown = showCapture(store, card.id);
    const { id: _id, title: _t, privateDefault: _p, ...page } = card;
    expect(shown.page).toEqual(page);
    expect(shown.page?.reasons.join(" ")).toMatch(/query/);
    expect(captureShow.output.parse(shown).page?.finalUrl).toBe(card.finalUrl);
  }, 30_000);

  test("a short page is read in part; a page that is not one, and a missing page, keep nothing", async () => {
    const { store } = fresh();
    const short = await clipPage(store, at("/short"), local);
    expect(short.read).toBe("part");
    // Read in part is not "not fully read": the page was read, it found little article.
    expect(short.privateDefault).toBe(false);
    expect(store.get(short.id)?.privacy).toBe("clear");
    await expect(clipPage(store, at("/json"), local)).rejects.toThrow(/not a web page/);
    await expect(clipPage(store, at("/none"), local)).rejects.toThrow(/not there/);
    expect(ready(store).length).toBe(1);
  }, 30_000);

  test("Let go keeps nothing; a clip being kept by another holder cannot be kept or let go too", async () => {
    const { vault, writer, store } = fresh();
    const card = await clipPage(store, at("/article"), local);
    // Another process holds the claim: its holder, not this one, decides.
    store.db
      .prepare("update captures set claim_pid = ?, claim_until = ? where id = ?")
      .run(process.pid, Date.now() + 60_000, card.id);
    expect(() => keepClip(store, vault, writer, card.id, { author: "you" })).toThrow(/already/);
    expect(() => letGo(store, card.id)).toThrow(/already|being/);
    store.db
      .prepare("update captures set claim_pid = null, claim_until = null where id = ?")
      .run(card.id);
    letGo(store, card.id);
    expect(ready(store)).toEqual([]);
    expect(vault.files()).toEqual([]);
  }, 30_000);

  test("two decisions on one clip never both go ahead: the claim is taken only in its state", async () => {
    const { vault, writer, store } = fresh();
    const card = await clipPage(store, at("/article"), local);
    // B read the clip as ready; A kept it meanwhile. B's claim is refused, so no second note.
    const seen = store.get(card.id);
    keepClip(store, vault, writer, card.id, { author: "you" });
    expect(seen?.state).toBe("ready");
    expect(store.claim(card.id, ["ready"])).toBeNull();
    expect(() => keepClip(store, vault, writer, card.id, { author: "you" })).toThrow(
      /already saved/,
    );
    expect(vault.files().filter((f) => f.path.endsWith(".md")).length).toBe(1);
  }, 30_000);

  test("a page's own text can never pass for a picture's place", async () => {
    const { vault, writer, store, root } = fresh();
    const card = await clipPage(store, at("/placeholder"), local);
    const kept = keepClip(store, vault, writer, card.id, { author: "you" });
    const text = readFileSync(join(root, kept.path), "utf8");
    expect(text).toContain("pompom-picture:0");
    expect(text.match(/!\[\[Attachments\//g)?.length).toBe(1);
    expect(vault.files().filter((f) => f.path.startsWith("Attachments/")).length).toBe(1);
  }, 30_000);

  test("a Keep that fails part way lands nothing, and Let go after it can never be undone by recovery", async () => {
    let fail = true;
    const { vault, writer, store } = fresh({
      at: (step) => {
        if (fail && step === "op-0-done") throw new Error("stopped");
      },
    });
    const card = await clipPage(store, at("/article"), local);
    expect(() => keepClip(store, vault, writer, card.id, { author: "you" })).toThrow(/stopped/);
    fail = false;
    expect(store.get(card.id)?.state).toBe("ready");
    expect(vault.files().length).toBe(0);
    letGo(store, card.id);
    writer.finishLeftovers();
    expect(vault.files().length).toBe(0);
  }, 30_000);

  test("a file appearing at the chosen name underneath lands nothing; the next free name is used", async () => {
    let once = true;
    let root = "";
    const made = fresh({
      at: (step) => {
        if (once && step === "journal-recorded") {
          once = false;
          writeFileSync(join(root, "Inbox/Hamsters at night.md"), "someone else's");
        }
      },
    });
    root = made.root;
    mkdirSync(join(root, "Inbox"), { recursive: true });
    const card = await clipPage(made.store, at("/article"), local);
    const kept = keepClip(made.store, made.vault, made.writer, card.id, { author: "you" });
    expect(kept.path).toBe("Inbox/Hamsters at night 2.md");
    expect(readFileSync(join(root, "Inbox/Hamsters at night.md"), "utf8")).toBe("someone else's");
    expect(made.store.get(card.id)?.state).toBe("kept");
  }, 30_000);

  test("the private check reads the page's words, not their Markdown, and its hidden fields' known keys", async () => {
    const { store } = fresh();
    const bold = await clipPage(store, at("/bold-password"), local);
    expect(bold.privateDefault).toBe(true);
    expect(bold.reasons.join(" ")).toMatch(/password/);
    const hidden = await clipPage(store, at("/hidden-key"), local);
    expect(hidden.privateDefault).toBe(true);
    expect(hidden.reasons.join(" ")).toMatch(/key or token/);
    // A form's anti-forgery token alone is no reason: every page with a form has one.
    expect((await clipPage(store, at("/csrf-only"), local)).privateDefault).toBe(false);
  }, 30_000);

  test("nothing of the page becomes Pompom's syntax: not the title in the properties, nor a picture's words", async () => {
    const { vault, writer, store, root } = fresh();
    const card = await clipPage(store, at("/tricky"), local);
    const kept = keepClip(store, vault, writer, card.id, { author: "you", private: false });
    const text = readFileSync(join(root, kept.path), "utf8");
    expect(text).not.toContain("pompom-picture:");
    expect(text).toContain("![[Attachments/");
    const parsed = parseNote(kept.path, text);
    // The one embed is the clip's own picture; no link from the title, no HTML, no emphasis.
    expect(parsed.links.map((l) => l.target)).toEqual([expect.stringMatching(/^Attachments\//)]);
    const kinds = new Set<string>();
    const walk = (n: { type: string; children?: unknown[] }) => {
      kinds.add(n.type);
      for (const c of n.children ?? []) walk(c as { type: string; children?: unknown[] });
    };
    walk(parsed.tree as never);
    expect(kinds.has("html")).toBe(false);
    expect(kinds.has("strong")).toBe(false);
  }, 30_000);

  test("a clip added to a note keeps its pictures in place and says where it came from", async () => {
    const { vault, writer, store, root } = fresh();
    mkdirSync(join(root, "Notes"), { recursive: true });
    writeFileSync(join(root, "Notes/Reading.md"), "# Reading\n");
    const card = await clipPage(store, at("/article"), local);
    const kept = keepCapture(store, vault, writer, card.id, {
      to: { to: "note", path: "Notes/Reading.md" },
      author: "you",
    });
    expect(kept.path).toBe("Notes/Reading.md");
    const text = readFileSync(join(root, kept.path), "utf8");
    expect(text).toMatch(
      /^# Reading\n\n## Hamsters at night\n\n<http:\/\/site\.test:\d+\/article>\n\n/,
    );
    expect(text).toContain("![[Attachments/Hamsters at night 1.png|A hamster]]");
    expect(text).toContain("[Gone](<");
    expect(text).not.toContain("\u0000");
  }, 30_000);

  test("a clip added to today's note is kept as its own note, the day gaining one line with its time, link and address; one Undo takes both (Day-first D)", async () => {
    const { vault, writer, store, root } = fresh();
    const now = new Date(2026, 11, 2, 9, 42).getTime();
    const card = await clipPage(store, at("/article"), local);
    const kept = keepCapture(store, vault, writer, card.id, {
      to: { to: "today", privateToInbox: true },
      author: "you",
      now,
    });
    expect(kept.path).toBe(dailyPathOf(dayOn(now)));
    const day = readFileSync(join(root, kept.path), "utf8");
    expect(day).toMatch(
      /\n09:42 · \[\[Inbox\/Hamsters at night\]\] <http:\/\/site\.test:\d+\/article>\n$/,
    );
    // The page itself, with its pictures, in its own note; none of its words in the day.
    const own = readFileSync(join(root, "Inbox/Hamsters at night.md"), "utf8");
    expect(own).toContain("![[Attachments/Hamsters at night 1.png|A hamster]]");
    expect(day).not.toContain("hamster]]");
    const undone = unkeepCapture(store, writer, card.id, { author: "you" });
    expect(undone.state).toBe("ready");
    expect(existsSync(join(root, "Inbox/Hamsters at night.md"))).toBe(false);
    expect(existsSync(join(root, kept.path))).toBe(false);
  }, 30_000);

  test("a page's title added to a note is words only: no link, tag or task from it", async () => {
    const { vault, writer, store, root } = fresh();
    mkdirSync(join(root, "Notes"), { recursive: true });
    writeFileSync(join(root, "Notes/Reading.md"), "# Reading\n");
    const card = await clipPage(store, at("/tricky"), local);
    // The page's own title, raw, with a task and a tag in it too.
    store.db
      .prepare("update captures set title = ?, privacy = 'clear', reasons = '[]' where id = ?")
      .run("Page #finance\n\n- [ ] Follow up [[Linked]]", card.id);
    keepCapture(store, vault, writer, card.id, {
      to: { to: "note", path: "Notes/Reading.md" },
      author: "you",
    });
    const text = readFileSync(join(root, "Notes/Reading.md"), "utf8");
    const parsed = parseNote("Notes/Reading.md", text);
    expect(parsed.tags).toEqual([]);
    expect(parsed.tasks ?? []).toEqual([]);
    expect(parsed.links.filter((l) => !l.embed)).toEqual([]);
  }, 30_000);

  test("a national insurance number far from the words naming it is still found", () => {
    const text = `National insurance\n${"word ".repeat(30_000)}\nAB 12 34 56 C\n`;
    expect(checkInPieces(text)).toContain("identity");
  });

  test("a page's title becomes a note's name by the vault's rules", () => {
    expect(safeName('What is "AI"? A #1 guide: [part 2]')).toBe("What is AI A 1 guide part 2");
    expect(safeName("   ")).toBe("Clipped page");
    expect(safeName(".hidden.")).toBe("hidden");
    expect(safeName("CON")).toBe("CON (page)");
    // Nor a name an AI tool reads as its instructions (18 December 2026).
    for (const n of [
      "CLAUDE",
      "Agents",
      "gemini",
      "CLAUDE.local",
      "AGENTS.override",
      "AGENTſ",
      "AGENTS\u200d",
    ])
      expect(safeName(n)).toBe(`${n} (page)`);
    expect(safeName("Claude and the sea")).toBe("Claude and the sea");
    expect(safeName("仓鼠：夜里的小动物")).toBe("仓鼠：夜里的小动物");
  });
});
