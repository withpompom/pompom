import { describe, expect, test } from "vitest";
import {
  addressWords,
  cleanTitle,
  falseTitle,
  iconAddresses,
  MOST_DEPTH,
  MOST_MADE,
  pageTitle,
  parsePage,
  savedPageName,
  sentToConsent,
  sentToSignIn,
} from "./page-title.ts";

const A = "https://example.com/a";
const page = (head: string, body = "<p>x</p>") =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe("a page's title", () => {
  test("the page's <title>, entities decoded, spaces made one", () => {
    expect(pageTitle(page("<title>  Tom &amp;\n Jerry&#39;s  </title>"), A, A)).toBe(
      "Tom & Jerry's",
    );
  });

  test("the first <title> in the head, not one in a picture in the body", () => {
    const two = page(
      "<title>The one</title><title>Another</title>",
      "<svg><title>A dot</title></svg>",
    );
    expect(pageTitle(two, A, A)).toBe("The one");
    expect(pageTitle(page("", "<svg><title>A dot</title></svg>"), A, A)).toBeNull();
  });

  test("og:title only when <title> is missing, empty or the site's own name", () => {
    const og = `<meta property="og:title" content="An article"><meta property="og:site_name" content="The Paper">`;
    expect(pageTitle(page(`<title></title>${og}`), A, A)).toBe("An article");
    expect(pageTitle(page(`<title>The Paper</title>${og}`), A, A)).toBe("An article");
    expect(pageTitle(page(`<title>example.com</title>${og}`), A, A)).toBe("An article");
    expect(pageTitle(page(`<title>Mine</title>${og}`), A, A)).toBe("Mine");
    expect(pageTitle(page("<title>example.com</title>"), A, A)).toBeNull();
    // A closing "!" is set aside only for the refusal phrases, never against a site's name.
    const science = '<meta property="og:site_name" content="Science">';
    expect(pageTitle(page(`<title>Science!</title>${science}`), A, A)).toBe("Science!");
  });

  test("direction marks and control characters go; a joiner stays; at most 200 characters", () => {
    expect(cleanTitle("a‮b‏c\u0007d")).toBe("abc d");
    expect(cleanTitle("👩‍💻 work")).toBe("👩‍💻 work");
    const long = cleanTitle("仓".repeat(300));
    expect(Array.from(long)).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
  });

  test("a title with link syntax in it is only words here", () => {
    expect(pageTitle(page("<title>a](b) [[c]]</title>"), A, A)).toBe("a](b) [[c]]");
  });

  test("a challenge, error or sign-in page gives no title", () => {
    for (const t of [
      "Just a moment...",
      "Attention Required! | Cloudflare",
      "Access denied",
      "404",
      "404 Not Found",
      "Sign in",
      "Sign in - Example",
      "Example | Log in",
      "请稍候…",
      "登录",
      "页面不存在 - 某站",
      "Loading…",
      "Before you continue to YouTube",
      "Before you continue",
      "在您继续访问 YouTube 之前",
    ])
      expect(falseTitle(t), t).toBe(true);
  });

  test("a real title that only sounds like one stays", () => {
    for (const t of [
      "Sign in with Apple: a guide",
      "404 Media",
      "Not Found: A Memoir",
      "How to log in to a server - Example - Tutorials - More",
      "Error handling in Rust",
      "Before you continue reading: a note on footnotes",
      "Before You Continue to Invest, Read This",
    ])
      expect(falseTitle(t), t).toBe(false);
  });

  test("the icon nearest to 32 pixels, then the site's /favicon.ico; never an SVG", () => {
    const usual = "https://example.com/favicon.ico";
    expect(iconAddresses(page(""), A)).toEqual([usual]);
    expect(
      iconAddresses(
        page(
          '<link rel="icon" href="/big.png" sizes="192x192"><link rel="shortcut icon" href="/s.png" sizes="16x16 32x32">',
        ),
        A,
      ),
    ).toEqual(["https://example.com/s.png", usual]);
    expect(iconAddresses(page('<link rel="icon" href="/v.svg">'), A)).toEqual([usual]);
    expect(iconAddresses(page('<link rel="icon" type="image/svg+xml" href="/v">'), A)).toEqual([
      usual,
    ]);
    expect(iconAddresses(page('<link rel="mask-icon" href="/m.png">'), A)).toEqual([usual]);
    expect(iconAddresses(page('<link rel="icon" href="data:image/png,x">'), A)).toEqual([usual]);
  });

  test("an icon's address is read against the page's base, and after a redirect's end", () => {
    expect(
      iconAddresses(
        page('<base href="https://cdn.example/x/"><link rel="icon" href="i.png">'),
        A,
      )[0],
    ).toBe("https://cdn.example/x/i.png");
    expect(iconAddresses(page('<link rel="icon" href="i.png">'), "https://b.example/p/q")).toEqual([
      "https://b.example/p/i.png",
      "https://b.example/favicon.ico",
    ]);
  });

  test("a title written in the body, as YouTube's playlists do, is the page's; a picture's is not", () => {
    expect(
      pageTitle(
        "<html><head><script>x</script></head><body><svg><title>Close</title></svg><title>A Mortal&#39;s Journey - YouTube</title></body></html>",
        A,
        A,
      ),
    ).toBe("A Mortal's Journey - YouTube");
    expect(
      pageTitle("<html><head></head><body><svg><title>Close</title></svg></body></html>", A, A),
    ).toBeNull();
  });

  test("a body's title inside <noscript>, a formula or a template is not the page's; a page nested too deep is no title (Codex review, 16 November 2026)", () => {
    for (const wrap of ["noscript", "math", "template"])
      expect(
        pageTitle(
          `<html><head></head><body><${wrap}><title>Fake</title></${wrap}><title>Real</title></body></html>`,
          A,
          A,
        ),
        wrap,
      ).toBe("Real");
    const deep = `<html><head></head><body>${"<div>".repeat(6000)}<title>Real</title>${"</div>".repeat(6000)}</body></html>`;
    expect(() => pageTitle(deep, A, A)).not.toThrow();
    expect(() => iconAddresses(deep, A)).not.toThrow();
  });

  test('a page nested too deep is not parsed at all, so it cannot hold the server (16 November 2026: "cap it before the freeze")', () => {
    // Codex's page: 660 KB, 60,000 deep, held the parser about 15 s.
    const deep = `<html><head></head><body>${"<div>".repeat(60_000)}<title>Real</title>${"</div>".repeat(60_000)}</body></html>`;
    const unclosed = `<html><head></head><body>${"<b><i><span>".repeat(30_000)}<title>Real</title></body></html>`;
    for (const html of [deep, unclosed]) {
      const started = performance.now();
      expect(pageTitle(html, A, A)).toBeNull();
      expect(iconAddresses(html, A)).toEqual(["https://example.com/favicon.ico"]);
      // Both, once each, in well under a second on any of the runners.
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  test("the depth is the parser's own, however a hostile page is written (Claude review, 16 November 2026)", () => {
    const deep = 60_000;
    const hostile = {
      "stray end tags": "<div></span>".repeat(deep),
      "self-closing divs": "<div/>".repeat(deep),
      "a quoted <": '<div a="<">'.repeat(deep),
      "an empty comment": `<!-->${"<div>".repeat(deep)}`,
      "markup in a drawing's title": `<svg><title>${"<div>".repeat(deep)}`,
      "markup in a drawing's style": `<svg><style>${"<g>".repeat(deep)}`,
      "nested tables": "<table><td>".repeat(deep / 2),
      "ruby text": "<rt>".repeat(deep),
      templates: "<template><div>".repeat(deep / 2),
    };
    for (const [what, html] of Object.entries(hostile)) {
      const started = performance.now();
      expect(parsePage(`<title>T</title>${html}`), what).toBeNull();
      expect(performance.now() - started, what).toBeLessThan(1000);
    }
  });

  test("the tree's own depth is measured too: elements a parser closed can still hold what follows (Codex review, 17 November 2026)", () => {
    // Each </form> takes its form off the open elements but leaves it an ancestor: 300 of these keep
    // 303 open and nest the title 603 deep.
    const forms = (n: number) =>
      `<html><head></head><body>${"<form><div></form>".repeat(n)}<title>T</title></body></html>`;
    expect(parsePage(forms(300))).toBeNull();
    expect(parsePage(forms(100))).not.toBeNull();
  });

  test("untidy real pages still give their title and icon: unclosed cells, list items and bold; a drawing", () => {
    const bodies = [
      `<table>${"<tr><td><font>x</td>".repeat(3000)}</table>`,
      `<ul>${"<li><span>x".repeat(3000)}</ul>`,
      `${"<p>words <li>item <br><img src=x>".repeat(20_000)}`,
      `<svg>${'<path d="M0 0"/>'.repeat(5000)}</svg><p>after</p>`,
      `<object>${"<param name=a value=b>".repeat(2000)}</object>`,
      `<div>${"<p>A paragraph of ordinary words, 中文和 English 混排, and a <a href=/x>link</a>.</p>".repeat(2000)}</div>`,
    ];
    for (const body of bodies) {
      const html = `<html><head><title>Real</title><link rel=icon href=/i.png></head><body>${body}</body></html>`;
      expect(pageTitle(html, A, A)).toBe("Real");
      expect(iconAddresses(html, A)[0]).toBe("https://example.com/i.png");
    }
    expect(MOST_DEPTH).toBeGreaterThanOrEqual(256);
  });

  test("a page whose tags multiply is cut short, and keeps the title it gave (25 December 2026)", () => {
    // Every new paragraph opens the unclosed tags again: 100 KB made millions of elements.
    const many = Array.from({ length: 400 }, (_, i) => `<b a${i}>`).join("");
    // Or one tag, with thousands of classes each time.
    const long = `<b class="${"abc ".repeat(4_000)}">`;
    for (const open of [many, long]) check(open);
  });
  const check = (open: string) => {
    const html = `<html><head><title>Real</title></head><body><p>${open}${"<p>a".repeat(25_000)}</body></html>`;
    const tree = parsePage(html);
    let made = 0;
    const todo: { children?: unknown[] }[] = tree ? [tree] : [];
    while (todo.length) {
      made++;
      const node = todo.pop() as { children?: unknown[]; properties?: object };
      made += Object.values(node.properties ?? {}).flat().length;
      for (const c of node.children ?? []) todo.push(c as { children?: unknown[] });
    }
    expect(made).toBeGreaterThan(1_000);
    expect(made).toBeLessThan(2 * MOST_MADE);
    expect(pageTitle(html, A, A)).toBe("Real");
  };

  test("a redirect to a cookie-consent site is no title (16 November 2026: YouTube's)", () => {
    expect(
      sentToConsent(
        "https://www.youtube.com/watch?v=x",
        "https://consent.youtube.com/m?continue=x",
      ),
    ).toBe(true);
    expect(sentToConsent("https://consent.example/about", "https://consent.example/about")).toBe(
      false,
    );
    expect(sentToConsent("https://a.example/consent", "https://a.example/consent/form")).toBe(
      false,
    );
    expect(
      pageTitle(
        page("<title>Welcome to the video</title>"),
        "https://www.youtube.com/watch?v=x",
        "https://consent.youtube.com/m",
      ),
    ).toBeNull();
  });

  test("a redirect to a sign-in address is no title, by whole words only", () => {
    expect(sentToSignIn("https://a.example/doc", "https://a.example/login?next=/doc")).toBe(true);
    expect(sentToSignIn("https://a.example/doc", "https://accounts.example.com/x")).toBe(true);
    expect(sentToSignIn("https://a.example/lessons", "https://a.example/lessons/1")).toBe(false);
    expect(sentToSignIn("https://a.example/login", "https://a.example/login/help")).toBe(false);
    expect(pageTitle(page("<title>Welcome</title>"), A, "https://example.com/signin")).toBeNull();
  });

  describe("an app's name gets the address's words (17 November 2026: \"a for titles\")", () => {
    const CONSOLE = "https://console.example.com/billing/overview";
    test("an app's shell page: its name, then which page the address says", () => {
      expect(pageTitle(page("<title>Example Elements Console</title>"), CONSOLE, CONSOLE)).toBe(
        "Example Elements Console · Billing overview",
      );
    });

    test("a title that is the page's own name for itself, by any of the three, ignoring case and punctuation", () => {
      const at = "https://notes.example.org/team-space/weekly-review";
      for (const name of ["og:site_name", "application-name", "apple-mobile-web-app-title"]) {
        const head = `<title>Acme Notes!</title><meta name="${name}" content="acme  notes">`;
        expect(pageTitle(page(head), at, at)).toBe("Acme Notes! · Team space weekly review");
      }
      // A site's name alone, which before gave no title, now names the page when the address can.
      const og = '<title>The Paper</title><meta property="og:site_name" content="The Paper">';
      expect(
        pageTitle(
          page(og),
          "https://paper.example/world/elections",
          "https://paper.example/world/elections",
        ),
      ).toBe("The Paper · World elections");
    });

    test("a real title stays as it is: it shares a word with the path, is long, or does not hold the host's name", () => {
      const bbc = "https://www.bbc.co.uk/news";
      expect(pageTitle(page("<title>Home - BBC News</title>"), bbc, bbc)).toBe("Home - BBC News");
      const gh = "https://github.com/nodejs/node";
      expect(pageTitle(page("<title>GitHub - nodejs/node</title>"), gh, gh)).toBe(
        "GitHub - nodejs/node",
      );
      const long = "https://www.theguardian.com/world/2026/nov/17/some-story";
      const story = "Leaders meet in Paris as the talks go on into the night | The Guardian";
      expect(pageTitle(page(`<title>${story}</title>`), long, long)).toBe(story);
      expect(pageTitle(page("<title>Billing</title>"), CONSOLE, CONSOLE)).toBe("Billing");
      // A page's title with its site's name after it is never added to (Claude review: every short
      // video's title got " · Watch").
      const video = "https://www.youtube.com/watch?v=jfKfPfyJRdk";
      expect(pageTitle(page("<title>Lofi Girl - YouTube</title>"), video, video)).toBe(
        "Lofi Girl - YouTube",
      );
      for (const t of ["Lofi Girl-YouTube", "音乐｜YouTube"])
        expect(pageTitle(page(`<title>${t}</title>`), video, video)).toBe(t);
      // The host's name only inside a word, and a Chinese path's words inside the title (Codex).
      const ai = "https://ai.com/news/updates";
      expect(pageTitle(page("<title>Daily briefing</title>"), ai, ai)).toBe("Daily briefing");
      const zh = "https://example.com/%E4%B8%AD%E6%96%87/%E6%8C%87%E5%8D%97";
      expect(pageTitle(page("<title>Example中文指南</title>"), zh, zh)).toBe("Example中文指南");
      const artist = "https://open.spotify.com/artist/06HL4z0CvFAxyc27GXpf02";
      expect(pageTitle(page("<title>Taylor Swift | Spotify</title>"), artist, artist)).toBe(
        "Taylor Swift | Spotify",
      );
    });

    test("no readable words in the address: the title stays as before", () => {
      for (const at of [
        "https://console.example.com/",
        "https://docs.example.com/d/8f3a9c2e1b7d4f60",
        "https://app.example.com/123456",
        "https://app.example.com/en-gb/index.html",
      ]) {
        const name = at.includes("console.example") ? "Example Elements Console" : "Example Docs";
        expect(pageTitle(page(`<title>${name}</title>`), at, at)).toBe(name);
      }
      // The host as a title stays no title, as before.
      expect(pageTitle(page("<title>example.com</title>"), A, A)).toBeNull();
      // A false title is never added to.
      expect(
        pageTitle(page("<title>Example - Just a moment</title>"), CONSOLE, CONSOLE),
      ).toBeNull();
    });

    test("the address's words: decoded, a file ending dropped, split at - _ and .; codes, languages and filler skipped; the last two; never the query", () => {
      const w = (u: string) => addressWords(new URL(u));
      expect(w("https://x.example/billing/overview")).toBe("Billing overview");
      expect(w("https://x.example/zh-cn/docs/getting_started.html?tab=1#top")).toBe(
        "Docs getting started",
      );
      expect(w("https://x.example/a/b2c/v1/projects/my-big-plan")).toBe("Projects my big plan");
      expect(w("https://x.example/%E7%AC%94%E8%AE%B0/%E6%97%A5%E8%AE%B0")).toBe("笔记 日记");
      expect(w("https://x.example/deadbeefcafe/home/app")).toBe("");
      expect(w("https://x.example/blog/hello.world")).toBe("Blog hello world");
      expect(w("https://x.example/?q=secret+words")).toBe("");
      const cut = w(
        "https://x.example/lorem-ipsum-dolor-sit-amet-con/sectetur-adipiscing-elit-sed-d",
      );
      expect([...cut].length).toBe(60);
      expect(cut.endsWith("…")).toBe(true);
    });
  });
});

// 29 November 2026: a saved web page dropped on Pompom was proposed as "!doctype html", the
// first line of its source. A saved page is named by the page; its scripts are never run.
describe("a saved page's name (a dropped .html file)", () => {
  const page = (head: string, body = "") =>
    `<!doctype html>\n<html><head>${head}</head><body>${body}<script>var t="x"</script></body></html>`;
  test("its <title>, without the site's name", () => {
    expect(
      savedPageName(
        page(
          '<title>How tides work | Field Notes</title><meta property="og:site_name" content="Field Notes">',
        ),
        "How_tides_work_Field_Notes.html",
      ),
    ).toBe("How tides work");
  });
  test("og:title when the title is missing or only the site", () => {
    expect(
      savedPageName(
        page(
          '<title>Field Notes</title><meta property="og:site_name" content="Field Notes"><meta property="og:title" content="Tides, again">',
        ),
      ),
    ).toBe("Tides, again");
  });
  test("the first heading when the head names nothing", () => {
    expect(savedPageName(page("", "<h1>A <em>slow</em> river</h1>"))).toBe("A slow river");
  });
  test("else the file name: underscores as spaces, no extension, the site's name dropped", () => {
    expect(savedPageName(page(""), "A_slow_river.html")).toBe("A slow river");
    expect(
      savedPageName(
        page('<meta property="og:site_name" content="Field Notes">'),
        "A_slow_river_Field_Notes.htm",
      ),
    ).toBe("A slow river");
  });
  test("a site's name that is also a word of the title is dropped only as written (Claude review)", () => {
    const river = page('<meta property="og:site_name" content="River">');
    expect(savedPageName(river, "A_slow_river.html")).toBe("A slow river");
    expect(savedPageName(river, "A_slow_brook_River.html")).toBe("A slow brook");
  });
  test("a title of several parts keeps its own separators", () => {
    expect(
      savedPageName(
        page(
          '<title>Tides | Part two | Field Notes</title><meta property="og:site_name" content="Field Notes">',
        ),
      ),
    ).toBe("Tides | Part two");
  });
  test("no title, no heading and no name: nothing, so the checker's own name is used", () => {
    expect(savedPageName(page(""), "")).toBe("");
  });
  test("Chinese titles stay whole", () => {
    expect(savedPageName(page("<title>潮汐笔记 - 野外</title>"))).toBe("潮汐笔记 - 野外");
  });
});
