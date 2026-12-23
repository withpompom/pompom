// `link title`: from the browser the note, its version and the address's place are required, and
// nothing is requested when the note is not plainly public.
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { iconSites, readIcon } from "../links/site-icons.ts";
import { readOutbound } from "../outbound/log.ts";
import { NoTestKeychain } from "../secrets/keychain.ts";
import { sha256 } from "../write/records.ts";
import { Context } from "./context.ts";
import {
  linkIcon,
  linkIcons,
  linkTitle,
  linkTitleFor,
  startLinkTitle,
} from "./link-title-commands.ts";
import { allows } from "./registry.ts";

const SAMPLE = join(import.meta.dirname, "../../../../fixtures/sample-vault");
let server: Server;
let port = 0;
let served = 0;
let onRequest: ((url: string) => void) | undefined;
/** Held back until the test lets it go, for an icon that is slow to come. */
let holdIcon: Promise<void> | undefined;
let badDeclared = false;
const PNG = (() => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(32, 16);
  b.writeUInt32BE(32, 20);
  return b;
})();
let dir: string;
let vault: string;
let saved: { home?: string; cache?: string };

beforeAll(async () => {
  server = createServer(async (req, res) => {
    served++;
    onRequest?.(req.url ?? "");
    if (req.url === "/with-icon") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        '<html><head><title>Has an icon</title><link rel="icon" href="/i.png" sizes="32x32"></head></html>',
      );
    }
    if (req.url === "/i.png") {
      await holdIcon;
      if (badDeclared) {
        res.writeHead(200, { "content-type": "image/png" });
        return res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      }
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(PNG);
    }
    if (req.url === "/favicon.ico") {
      res.writeHead(404);
      return res.end();
    }
    if (req.url === "/busy" || req.url === "/down") {
      res.writeHead(req.url === "/busy" ? 429 : 503, { "retry-after": "60" });
      return res.end();
    }
    if (req.url === "/doc") {
      res.writeHead(302, { location: "/login?next=/doc" });
      return res.end();
    }
    if (req.url === "/login?next=/doc") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<html><head><title>Welcome back</title></head></html>");
    }
    if (req.url === "/away") {
      res.writeHead(302, { location: `http://elsewhere.test:${port}/with-icon` });
      return res.end();
    }
    if (req.url === "/hop") {
      res.writeHead(302, { location: "/page" });
      return res.end();
    }
    if (req.url === "/gbk" || req.url === "/gbk-meta") {
      const open = req.url === "/gbk-meta" ? '<meta charset="gbk">' : "";
      res.writeHead(200, {
        "content-type": req.url === "/gbk" ? "text/html; charset=gbk" : "text/html",
      });
      // "你好" in GBK, between ASCII that means the same in both.
      const hello = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
      return res.end(
        Buffer.concat([
          Buffer.from(`<html><head>${open}<title>`),
          hello,
          Buffer.from("</title></head><body></body></html>"),
        ]),
      );
    }
    if (req.url === "/report.pdf") {
      res.writeHead(200, { "content-type": "application/pdf" });
      return res.end("%PDF-1.7 <title>Not a page</title>");
    }
    if (req.url === "/soft404") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end("<html><head><title>404 Not Found</title></head><body></body></html>");
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><head><title>A real [page]</title></head><body></body></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-link-title-"));
  vault = join(dir, "vault");
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  saved = { home: process.env.POMPOM_HOME, cache: process.env.POMPOM_CACHE };
  process.env.POMPOM_HOME = join(dir, "home");
  process.env.POMPOM_CACHE = join(dir, "cache");
  served = 0;
  onRequest = undefined;
  holdIcon = undefined;
  badDeclared = false;
});
afterEach(() => {
  process.env.POMPOM_HOME = saved.home;
  process.env.POMPOM_CACHE = saved.cache;
  rmSync(dir, { recursive: true, force: true });
});

const local = {
  resolve: async () => [{ address: "127.0.0.1", family: 4 }],
  allowed: (a: string) => a === "127.0.0.1",
  own: new Set<string>(),
};
const ctx = (client: "browser" | "cli" = "browser") =>
  new Context({ vault, keychain: new NoTestKeychain(), client });
const PRIVATE_TAG = "version: 1\nid: s4mp1e5a7rt2z0k2\nprivate_tags: [secret]\n";
const addr = (p = "/page") => `http://site.test:${port}${p}`;

/** A note holding the address, and where. */
function note(path: string, body: (u: string) => string, url = addr()) {
  const text = body(url);
  writeFileSync(join(vault, path), text);
  return { note: path, hash: sha256(Buffer.from(text)), at: text.indexOf(url) };
}

describe("link title", () => {
  it("is for the browser and the terminal, never a guest", () => {
    expect(allows(linkTitle, "browser")).toBe(true);
    expect(allows(linkTitle, "guest")).toBe(false);
  });

  it("returns the title and the link it would write, and writes no note", async () => {
    const where = note("Public link.md", (u) => `See ${u} here\n`);
    const r = await linkTitleFor(ctx(), { url: addr(), ...where }, local);
    expect(r.title).toBe("A real [page]");
    expect(r.markdown).toBe(`[A real (page)](${addr()})`);
  });

  it("reads a GBK page's Chinese title, whether its type or its own meta names the charset", async () => {
    for (const path of ["/gbk", "/gbk-meta"]) {
      const url = addr(path);
      const where = note("Public link.md", (u) => `See ${u}\n`, url);
      const r = await linkTitleFor(ctx(), { url, ...where }, local);
      expect(r.title, path).toBe("你好");
    }
  });

  it("a PDF and a 200 answer titled 404 give no title, and nothing false is written", async () => {
    for (const path of ["/report.pdf", "/soft404"]) {
      const url = addr(path);
      const where = note("Public link.md", (u) => `See ${u}\n`, url);
      await expect(linkTitleFor(ctx(), { url, ...where }, local), path).rejects.toThrow(
        "This page has no title",
      );
    }
  });

  describe("the site's icon", () => {
    const withIcon = (path = "/with-icon") => {
      const url = addr(path);
      return { url, ...note("Public link.md", (u) => `See ${u}\n`, url) };
    };

    it("is kept under the link's host, and told to open tabs once", async () => {
      let told = 0;
      const c = new Context({
        vault,
        keychain: new NoTestKeychain(),
        client: "browser",
        iconsChanged: () => told++,
      });
      await linkTitleFor(c, withIcon(), local);
      expect(readIcon(c.cacheDir(), "site.test")?.type).toBe("image/png");
      expect(told).toBe(1);
    });

    it("never holds up the title: the answer comes while the icon is still on its way", async () => {
      let letGo = () => {};
      holdIcon = new Promise((r) => {
        letGo = r;
      });
      const c = ctx();
      const { answer, icon } = await startLinkTitle(c, withIcon(), local);
      expect(answer.title).toBe("Has an icon");
      expect(iconSites(c.cacheDir())).toEqual([]);
      letGo();
      await icon;
      expect(iconSites(c.cacheDir()).map((s) => s.host)).toEqual(["site.test"]);
    });

    it("the title and its icon are one row in the list", async () => {
      const c = ctx();
      await linkTitleFor(c, withIcon(), local);
      expect(readOutbound(c.cacheDir()).rows).toHaveLength(1);
      expect(readOutbound(c.cacheDir()).rows[0]?.requests).toBe(2);
    });

    it("a shortener keeps its target's title and gives its own name no icon", async () => {
      const c = ctx();
      const r = await linkTitleFor(c, withIcon("/away"), local);
      expect(r.title).toBe("Has an icon");
      expect(iconSites(c.cacheDir())).toEqual([]);
    });

    it("a picture that is not one is not kept, and the link still comes", async () => {
      badDeclared = true;
      const c = ctx();
      expect((await linkTitleFor(c, withIcon(), local)).title).toBe("Has an icon");
      expect(iconSites(c.cacheDir())).toEqual([]);
    });

    it("a site asked within 30 days is not asked again", async () => {
      const c = ctx();
      await linkTitleFor(c, withIcon(), local);
      const urls: string[] = [];
      onRequest = (u) => urls.push(u);
      await linkTitleFor(c, withIcon(), local);
      expect(urls).toEqual(["/with-icon"]);
    });

    it("a note gone private after the title still gets its icon (private-strictness card 4)", async () => {
      const c = ctx();
      const where = withIcon();
      const urls: string[] = [];
      onRequest = (u) => {
        urls.push(u);
        if (u === "/with-icon")
          writeFileSync(join(vault, where.note), "---\ntags: [secret]\n---\nnow private\n");
      };
      writeFileSync(join(vault, "pompom.yaml"), PRIVATE_TAG);
      await linkTitleFor(c, where, local);
      expect(urls).toEqual(["/with-icon", "/i.png"]);
      expect(iconSites(c.cacheDir()).length).toBe(1);
    });
  });

  it("a page that sent Pompom to sign in says so, and gives no title", async () => {
    const url = addr("/doc");
    const where = note("Public link.md", (u) => `See ${u}\n`, url);
    await expect(linkTitleFor(ctx(), { url, ...where }, local)).rejects.toThrow(
      "This page asks you to sign in",
    );
  });

  it("a site that asks Pompom to wait (429 or 503) says so in its own words, not as a refusal", async () => {
    for (const path of ["/busy", "/down"]) {
      const url = addr(path);
      const where = note(`Wait ${path.slice(1)}.md`, (u) => `See ${u}\n`, url);
      await expect(linkTitleFor(ctx(), { url, ...where }, local)).rejects.toThrow(
        "This site asked Pompom to wait. Try again in a minute.",
      );
    }
  });

  it("the sites with icons are not named to a terminal without access to private notes", async () => {
    await expect(Promise.resolve().then(() => linkIcons.run(ctx("cli"), {}))).rejects.toThrow(
      "doesn't say which sites",
    );
    await expect(
      Promise.resolve().then(() => linkIcon.run(ctx("cli"), { host: "site.test" })),
    ).rejects.toThrow("doesn't say which sites");
    expect(await linkIcons.run(ctx("browser"), {})).toEqual({ sites: [] });
  });

  it("is recorded as Use page title, by site", async () => {
    const where = note("Public link.md", (u) => `See ${u}\n`);
    const c = ctx();
    await linkTitleFor(c, { url: addr(), ...where }, local);
    expect(readOutbound(c.cacheDir()).rows.map((r) => [r.kind, r.site])).toEqual([
      ["link-title", "site.test"],
    ]);
  });

  it("from a terminal takes an address and reads no note", async () => {
    const r = await linkTitleFor(ctx("cli"), { url: addr() }, local);
    expect(r.title).toBe("A real [page]");
    await expect(
      linkTitleFor(ctx("cli"), { url: addr(), note: "x.md", hash: "h", at: 0 }, local),
    ).rejects.toThrow(/only the address/);
  });

  const REFUSED = /Pompom doesn't fetch from this note/;

  it("from the browser, with no note, is refused and nothing is requested", async () => {
    await expect(linkTitleFor(ctx(), { url: addr() }, local)).rejects.toThrow(REFUSED);
    expect(served).toBe(0);
  });

  it("fetches from a note in the Private folder or with a private tag (private-strictness card 4)", async () => {
    // The address is the user's own; only its place in the saved note is checked.
    const inFolder = note("Private/Secret link.md", (u) => `See ${u}\n`);
    const r = await linkTitleFor(ctx(), { url: addr(), ...inFolder }, local);
    expect(r.title).toBe("A real [page]");
    writeFileSync(join(vault, "pompom.yaml"), PRIVATE_TAG);
    const tagged = note("Tagged link.md", (u) => `#secret See ${u}\n`);
    expect((await linkTitleFor(ctx(), { url: addr(), ...tagged }, local)).title).toBe(
      "A real [page]",
    );
    expect(served).toBeGreaterThanOrEqual(2);
  });

  it("refuses a note that is a link to another file, and sends nothing", async () => {
    const inFolder = note("Private/Secret link.md", (u) => `See ${u}\n`);
    symlinkSync(join(vault, "Private/Secret link.md"), join(vault, "Alias.md"));
    await expect(
      linkTitleFor(ctx(), { url: addr(), ...inFolder, note: "Alias.md" }, local),
    ).rejects.toThrow(REFUSED);
    expect(served).toBe(0);
  });

  it("refuses a file that cannot be read, and an address not at that place", async () => {
    await expect(
      linkTitleFor(ctx(), { url: addr(), note: "No such.md", hash: "h", at: 0 }, local),
    ).rejects.toThrow(REFUSED);
    const where = note("Public link.md", (u) => `See ${u}\n`);
    await expect(linkTitleFor(ctx(), { url: addr("/other"), ...where }, local)).rejects.toThrow(
      REFUSED,
    );
    await expect(
      linkTitleFor(ctx(), { url: addr(), ...where, hash: "0".repeat(64) }, local),
    ).rejects.toThrow(REFUSED);
    expect(served).toBe(0);
  });

  it("goes on through a redirect when the note becomes private during the fetch (card 4)", async () => {
    const where = note("Public link.md", (u) => `See ${u}\n`, addr("/hop"));
    writeFileSync(join(vault, "pompom.yaml"), PRIVATE_TAG);
    onRequest = () => writeFileSync(join(vault, where.note), "#secret now\n");
    const r = await linkTitleFor(ctx(), { url: addr("/hop"), ...where }, local);
    expect(r.title).toBe("A real [page]");
    expect(served).toBeGreaterThanOrEqual(2);
  });

  it("an address with a backslash, or a local number, is refused in the same plain words", async () => {
    await expect(linkTitleFor(ctx("cli"), { url: "http://a.example/a\\b" }, local)).rejects.toThrow(
      /doesn't fetch this address/,
    );
    await expect(linkTitleFor(ctx("cli"), { url: "http://10.0.0.1/x" }, local)).rejects.toThrow(
      /doesn't fetch this address/,
    );
  });
});
