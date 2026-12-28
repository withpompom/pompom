import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { llmsFiles } from "../scripts/site/llms.ts";

const pub = join(import.meta.dirname, "..", "site", "public");
const page = readFileSync(join(pub, "index.html"), "utf8");
const preview = readFileSync(join(pub, "..", "preview", "index.html"), "utf8");
const headline = "Memory, learning, and experience, in one notebook.";
const title = "Pompom - Memory, learning, and experience, in one notebook";
const socialDescription = `${headline} Local first, AI native, open source.`;
const notice =
  "Pompom never asks you to run a command from a comment. The only install lines are on withpompom.com and in the README of github.com/withpompom/pompom.";
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
const meta = (key: string) =>
  page.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];
const coreRequire = createRequire(join(pub, "../../packages/core/package.json"));
const { parseHTML } = coreRequire("linkedom") as {
  parseHTML(html: string): { document: Document };
};
const markup = () => parseHTML(page).document;

describe("the public install page", () => {
  const html = readFileSync(join(pub, "install.html"), "utf8");
  const doc = parseHTML(html).document;
  const words = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, " ").trim();
  const line = (id: string) => doc.getElementById(id)?.textContent;

  it("welcomes anyone and states the public system requirements", () => {
    expect(doc.title).toBe("Install Pompom");
    expect(words(doc.querySelector(".pill"))).toBe("For Mac, Linux and Windows");
    expect(words(doc.querySelector("h1"))).toBe("Welcome to Pompom");
    expect(words(doc.querySelector(".lede"))).toBe(
      "Choose your computer to install Pompom and open your first daily note.",
    );
    expect([...doc.querySelectorAll(".facts > span")].map(words)).toEqual([
      "macOS 14 or later on Apple silicon",
      "Ubuntu 22.04 or later and Fedora 40 or later",
      "Windows 11 64-bit (x64)",
    ]);
    expect(words(doc.querySelector("#panel-mac"))).toContain("Intel support is best effort.");
  });

  it("distinguishes daily checks from Homebrew updates", () => {
    const promises = words(doc.querySelector(".promises"));
    expect(promises).toContain(
      "Unless you installed it with Homebrew, Pompom checks for updates once a day.",
    );
    expect(promises).toContain("You can turn this off in Settings.");
    expect(promises).toContain("If you used the install script, Pompom keeps itself up to date.");
    expect(promises).toContain("With Homebrew, run brew upgrade pompom.");
  });

  it("opens Homebrew setup on Mac and keeps both ways to remove Pompom folded", () => {
    const mac = doc.querySelector("#panel-mac");
    const brew = mac?.querySelector("details.brew");
    const remove = mac?.querySelector("details.remove:not(.brew)");
    expect(doc.querySelectorAll("details.brew")).toHaveLength(1);
    expect(brew?.hasAttribute("open")).toBe(true);
    expect(words(brew?.querySelector("summary"))).toBe("Or install with Homebrew");
    expect(words(brew)).toContain("To update later, run brew upgrade pompom.");
    expect(remove?.hasAttribute("open")).toBe(false);
    expect(words(remove?.querySelector("summary"))).toBe("Removing Pompom");
    expect(words(remove)).toContain("If you installed with Homebrew, run these two lines instead.");
    const commands = (fold: Element | null | undefined) =>
      [...(fold?.querySelectorAll("pre code > span[id]") ?? [])].map((s) => [s.id, s.textContent]);
    expect(commands(brew)).toEqual([
      ["brew-line", "brew install withpompom/tap/pompom"],
      ["brew-init-line", "pompom init"],
    ]);
    expect(commands(remove)).toEqual([
      ["remove-line-mac", line("remove-line-mac")],
      ["brew-stop-line", "pompom stop"],
      ["brew-remove-line", "brew uninstall pompom"],
    ]);
    for (const os of ["linux", "win"]) {
      const panel = doc.querySelector(`#panel-${os}`);
      expect(words(panel)).not.toMatch(/brew|pompom stop/i);
      // Windows names `pompom init` once, for a missed question; Linux's installer says it itself.
      expect(words(panel).split("pompom init")).toHaveLength(os === "win" ? 2 : 1);
      expect(panel?.querySelector("details[open]")).toBeNull();
      expect(commands(panel?.querySelector("details.remove"))).toEqual([
        [`remove-line-${os}`, line(`remove-line-${os}`)],
      ]);
    }
  });

  it("describes the release setup choices and uses the names shown in Settings", () => {
    expect(words(doc.querySelector("#panel-mac"))).not.toContain("It asks only once.");
    expect(words(doc.querySelector(".after"))).toContain("when you sign in");
    expect(words(doc.querySelector("#start-h")?.parentElement)).toContain("Import your notes");
    const feedback = words(doc.querySelector(".ending"));
    expect(feedback).toContain("Copy report under Feedback");
    expect(feedback).toContain("GitHub issues are public");
    expect(feedback).not.toContain("Settings ends with");
  });

  it("says only what this release does: the notes folder, certutil and the certificate", () => {
    for (const os of ["mac", "linux", "win"])
      expect(words(doc.querySelector(`#panel-${os} .steps`))).toContain("It must be new or empty");
    expect(words(doc.querySelector("#panel-linux .steps"))).toContain(
      "If it says certutil is missing",
    );
    expect(html).not.toMatch(/password<\/b> to install/);
    expect(words(doc.querySelector("#panel-win .steps"))).toContain("choose Yes");
    // The certificate is for the browser; the app itself is unsigned.
    expect(words(doc.querySelector("#panel-win .steps"))).toContain(
      "It lets your browser trust Pompom, for your Windows account only. It is not a signature on the app.",
    );
    expect(words(doc.querySelector("#panel-win .steps"))).toContain("No is already chosen");
    expect(words(doc.querySelector("#panel-linux .steps"))).toContain(
      "sudo apt install libnss3-tools on Ubuntu or sudo dnf install nss-tools on Fedora, then run pompom doctor --fix",
    );
    const home = readFileSync(join(pub, "index.html"), "utf8");
    expect(home).not.toMatch(
      /Mark a folder|never sent to any model|learn from experience, and|still opens at once|links, spelling and topics/,
    );
    expect(home).toContain("Spelling checks the English words");
    expect(home).toContain("known-issues.md");
  });

  it("names the supported systems and explains unsigned Windows builds and longer history", () => {
    const text = words(doc.querySelector("main"));
    for (const detail of [
      "macOS 14",
      "Apple silicon",
      "Intel",
      "Ubuntu 22.04",
      "Fedora 40",
      "x64",
      "arm64",
      "Windows 11",
      "seven days",
    ])
      expect(text).toContain(detail);
    const win = words(doc.getElementById("panel-win"));
    expect(win).toContain("This version is unsigned.");
    expect(win).toContain("If Smart App Control is on, leave it on and wait for a signed build.");
    expect(win).toContain("Git for Windows 2.41 or later");
  });

  it("has the friends' page's look, sections, pictures and steps", () => {
    const friends = parseHTML(readFileSync(join(pub, "../preview/index.html"), "utf8")).document;
    const parts = (d: Document, q: string) =>
      [...d.querySelectorAll(q)].map((e) => e.getAttribute("src") ?? e.id ?? "");
    for (const q of ["main img", ".ostabs > input", ".ostabs > label", ".ostabs > .panel"])
      expect(parts(doc, q), q).toEqual(parts(friends, q));
    for (const q of [".steps > li", ".kicker", ".promise", ".after", ".ending .button"])
      expect(doc.querySelectorAll(q).length, q).toBe(friends.querySelectorAll(q).length);
    expect(words(doc.querySelector(".after h3"))).toBe("Open your notebook");
  });

  it("shows the public command for each platform and links to its script", () => {
    const readme = readFileSync(join(pub, "../../README.md"), "utf8");
    const fetch = "curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh";
    expect(readme.split("\n")).toContain(fetch);
    expect(readme.split("\n")).toContain("irm https://withpompom.com/install.ps1 | iex");
    for (const os of ["mac", "linux"]) {
      expect(line(`install-line-${os}`)).toBe(fetch);
      expect(line(`remove-line-${os}`)).toBe(`${fetch} -s -- --uninstall`);
      expect(
        doc.querySelector(`#panel-${os} .steps > li:first-child a`)?.getAttribute("href"),
      ).toBe("/install.sh");
    }
    // Without an option the installer asks before it sets up a notebook, so the page says so.
    for (const os of ["mac", "linux", "win"])
      expect(words(doc.querySelector(`#panel-${os} .steps`))).toContain(
        "When it asks Set up your notebook now?, press",
      );
    // On a first Windows install the command is found only in a new window.
    for (const text of [readme.replaceAll("`", ""), words(doc.querySelector("#panel-win .steps"))])
      expect(text).toMatch(
        /if you miss the question, open a new PowerShell window and run pompom init/i,
      );
    const ps = "& ([scriptblock]::Create((irm https://withpompom.com/install.ps1)))";
    expect(line("install-line-win")).toBe("irm https://withpompom.com/install.ps1 | iex");
    expect(line("remove-line-win")).toBe(`${ps} -Uninstall`);
    expect(doc.querySelector("#panel-win .steps > li:first-child a")?.getAttribute("href")).toBe(
      "/install.ps1",
    );
  });

  it("holds nothing of the friends' page: no link, code, form or notice to stay unlisted", () => {
    expect(html).not.toMatch(/preview|friends|noindex|\/feedback/i);
    const script = readFileSync(join(pub, "install-copy.js"), "utf8");
    for (const source of [html, script]) {
      expect(source).not.toMatch(
        /\/preview(?:\/|\b)|@LINK@|[a-f\d]{32}|(?:files|release)\.json|\.sig\b|\.sha256\b|docs\.google\.com\/forms/i,
      );
    }
    expect(doc.querySelector(".ending .button")?.getAttribute("href")).toBe(
      "https://github.com/withpompom/pompom/issues/new/choose",
    );
    expect(doc.querySelectorAll("script")).toHaveLength(1);
    expect(doc.querySelector("script")?.getAttribute("src")).toBe("/install-copy.js?v=2");
    expect(doc.querySelector('meta[name="viewport"]')?.getAttribute("content")).toContain(
      "width=device-width",
    );
    expect(html).toContain("(prefers-color-scheme: dark)");
    for (const [, asset] of html.matchAll(/(?:src="|url\()\/([^"?)]*)/g)) {
      expect(existsSync(join(pub, asset)), asset).toBe(true);
    }
  });
});

const paragraph =
  "My friend wants to go back to the little bakery with the yellow door in Lisbon for custard tarts.";

describe("one paragraph in Pompom", () => {
  const intro = readFileSync(join(pub, "../intro/intro.html"), "utf8");
  const source = parseHTML(intro).document;

  it("uses the same drawing, type and two unnamed layouts on the home page", () => {
    const doc = markup();
    const hero = doc.querySelector(".hero-shot");
    expect(hero?.querySelector(".peek")?.getAttribute("alt")).toBe("");
    expect(hero?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      source.querySelector("#description")?.textContent,
    );
    expect(hero?.querySelectorAll('[role="img"]')).toHaveLength(1);
    expect(hero?.querySelector("svg:not([aria-hidden=true]), image, .name, .window")).toBeNull();
    // The page nests its SVG further in. Ignore the extra indentation only.
    const svg = (el: Element | null) => el?.outerHTML.replace(/\n +/g, "\n");
    for (const id of ["story-defs", "wide-story", "tall-story"]) {
      const drawing = source.getElementById(id);
      expect(drawing, id).toBeTruthy();
      expect(svg(doc.getElementById(id))).toBe(svg(drawing));
    }
    const styles = intro.match(/\/\* Story drawing \*\/([\s\S]*?)\/\* End drawing \*\//)?.[1];
    expect(styles).toBeTruthy();
    expect(page).toContain(styles);
    expect(page).toContain('viewBox="0 0 1920 1080"');
    expect(page).toContain('viewBox="0 0 1080 1920"');
    expect(page).not.toMatch(/slides\.js|slide-tabs|\/shots\/hero-/);
    expect(globSync("shots/hero-*", { cwd: pub })).toEqual([]);
    expect(doc.querySelector("script:not([src])")).toBeNull();
    expect(doc.querySelector(".cb-sketch use")?.getAttribute("href")).toBe("#bakery");
    expect(doc.querySelector(".cb-sketch")?.getAttribute("aria-label")).toContain("yellow door");
  });

  it("centres the tall frame with its mascot through 900 px, then shows the wide picture", () => {
    const doc = markup();
    expect(doc.querySelector(".hero-shot > .peek + .story-frame")).toBeTruthy();
    expect(page).toMatch(/\.hero-shot \{[^}]*position: relative/);
    expect(page).toMatch(/\.hero-shot \.peek \{[^}]*position: absolute;[^}]*right: 0;/);
    expect(page).toContain(".story-wide { display: block; }");
    expect(page).toContain(".story-tall { display: none; }");
    const rules = [...(doc.querySelector("style")?.sheet?.cssRules ?? [])];
    const narrow = rules.find(
      (rule) => "media" in rule && rule.cssText.includes(".story-tall"),
    )?.cssText;
    expect(narrow).toContain("@media (max-width: 900px)");
    expect(narrow).toContain(".hero-shot { max-width: 620px; margin-inline: auto; }");
    expect(narrow).toContain(".story-wide { display: none; }");
    expect(narrow).toContain(".story-tall { display: block; }");
  });

  it("names the bakery and tomorrow’s task in the shared spoken description", () => {
    expect(source.querySelector("#description")?.textContent).toContain(
      "Ask identifies Casa Rosa from two notes.",
    );
  });

  it("styles the SVG parts even when <use> copies them without their ancestors", () => {
    const rules = [...(source.querySelector("style")?.sheet?.cssRules ?? [])].filter(
      (rule): rule is CSSStyleRule => "selectorText" in rule,
    );
    function styles(id: string, child?: string) {
      const copy = source.getElementById(id)?.cloneNode(true) as Element;
      const part = child ? copy.querySelector(child) : copy;
      return rules.filter((rule) => part?.matches(rule.selectorText)).map((rule) => rule.style);
    }
    expect(styles("highlight", "rect")).toContainEqual(
      expect.objectContaining({ fill: "var(--yellow)" }),
    );
    expect(styles("highlight", "use")).toContainEqual(
      expect.objectContaining({ fill: "var(--mark-ink)" }),
    );
    expect(styles("read")).toContainEqual(
      expect.objectContaining({ "font-family": "var(--mono)", fill: "var(--soft)" }),
    );
    expect(styles("reply")).toContainEqual(expect.objectContaining({ fill: "var(--blue)" }));
  });

  it("keeps all five labels, the named header and the same bakery at every size", () => {
    const labels = [
      "WRITE IT ONCE",
      "ECHOES WHERE IT BELONGS",
      "SEARCH BY MEANING, ACROSS LANGUAGES",
      "ASK YOUR OWN NOTES",
      "SEE THE GRAPH",
    ];
    expect([...source.querySelectorAll(".story-label")].map((el) => words(el.innerHTML))).toEqual(
      labels,
    );
    expect(source.querySelector("#find tspan")?.textContent).toBe("ACROSS LANGUAGES");
    expect(source.querySelector("#query")?.textContent).toBe("my friend’s favourite pastry shop");
    expect(source.querySelector("#trip")?.textContent).toBe("Lisbon");
    expect(source.querySelector("#journal")?.textContent).toBe("里斯本 2023");
    // Read through the SVG references in order, as the same words also form excerpts.
    function read(el: Element): string {
      if (el.localName === "text") return el.textContent ?? "";
      if (el.localName === "use") {
        const part = source.querySelector(el.getAttribute("href") ?? "");
        if (!part) throw new Error("Missing part of the drawing");
        return read(part);
      }
      return [...el.children].map(read).filter(Boolean).join(" ");
    }
    const textOf = (id: string) => {
      const part = source.getElementById(id);
      if (!part) throw new Error(`Missing ${id}`);
      return read(part);
    };
    expect(textOf("paragraph")).toBe(paragraph);
    expect(textOf("result")).toBe(`…${paragraph.slice(paragraph.indexOf("the little bakery"))}`);
    expect(textOf("chinese").replace("。 ", "。")).toBe(
      markup().querySelector("#cb-find .cb-hit p[lang=zh]")?.textContent,
    );
    expect(textOf("reminder")).toContain("09:00 Text my friend the name");
    expect(textOf("question")).toBe(markup().getElementById("cb-ask")?.getAttribute("aria-label"));
    expect(textOf("reply")).toBe("Casa Rosa. [2] The one with the yellow door. [1]");
    expect(source.querySelector("#brand image")?.getAttribute("href")).toBe(
      "../public/favicon.svg",
    );
    expect(source.querySelectorAll("image")).toHaveLength(1);
    for (const size of ["wide", "square", "tall"]) {
      const layout = source.getElementById(size);
      expect(layout?.querySelector('.name use[href="#brand"]')).toBeTruthy();
      for (const id of ["bakery", "paragraph", "write", "read", "find", "ask", "see"]) {
        expect(layout?.querySelector(`use[href="#${id}"]`), `${size} ${id}`).toBeTruthy();
      }
      expect(layout?.querySelectorAll('use[href="#trip"]')).toHaveLength(2);
      const label = (name: string) => layout?.querySelector(`use[href="#${name}"]`);
      expect(label("read")?.getAttribute("y")).toBe(label("find")?.getAttribute("y"));
      expect(label("read")?.getAttribute("font-size")).toBe(
        label("find")?.getAttribute("font-size"),
      );
    }
    expect(intro + markup().querySelector("#cb-trip")?.textContent).not.toMatch(
      /robot hand|dexterous hand|glass marble|灵巧手|妈妈/i,
    );
  });
});

describe("the share card", () => {
  it("has a share card: the page's title, a short line, and a 1200 by 630 picture served from the site", () => {
    expect(meta("og:type")).toBe("website");
    expect(meta("og:url")).toBe("https://withpompom.com/");
    expect(meta("twitter:card")).toBe("summary_large_image");
    const jpg = readFileSync(join(pub, "share.jpg"));
    const version = createHash("sha256").update(jpg).digest("hex").slice(0, 8);
    expect(meta("og:image")).toBe(`https://withpompom.com/share.jpg?v=${version}`);
    expect(meta("twitter:image")).toBe(meta("og:image"));
    expect(meta("twitter:image:alt")).toBe(meta("og:image:alt"));
    expect([meta("og:image:width"), meta("og:image:height")]).toEqual(["1200", "630"]);
    // A JPEG's size sits in its SOF marker.
    const sof = jpg.indexOf(Buffer.from([0xff, 0xc0]));
    expect([jpg.readUInt16BE(sof + 7), jpg.readUInt16BE(sof + 5)]).toEqual([1200, 630]);
  });
});

describe("the front page headline", () => {
  const hero = page.slice(
    page.indexOf('<div class="hero">'),
    page.indexOf('aria-labelledby="helps-h"'),
  );

  it("puts the three promises straight under the headline, with no second line", () => {
    expect(hero).toMatch(/<\/h1>\s*<ul class="vows">/);
    expect(page).not.toMatch(/class="second"|Models come and go\.<\/span>|\.hero p\.second/);
  });
});

describe("the three promises under the lede", () => {
  it("keeps the paper illustrations decorative, local and out of the notebook demos", () => {
    const doc = markup();
    const art = doc.querySelectorAll(".vows > li > svg, #echoes svg.paper");
    expect(doc.querySelectorAll(".vows > li > svg")).toHaveLength(3);
    expect(art).toHaveLength(4);
    for (const piece of art) {
      expect(piece.getAttribute("aria-hidden")).toBe("true");
      expect(piece.querySelector("script, image, a, foreignObject, [tabindex]")).toBeNull();
      for (const [, id] of piece.outerHTML.matchAll(/url\(#([-\w]+)\)/g)) {
        expect(piece.querySelector(`pattern#${id}`)).toBeTruthy();
        expect(doc.querySelectorAll(`#${id}`)).toHaveLength(1);
      }
    }
  });

  it("are Local first, AI native, and Open source (27 November 2026), each with two lines (28 November 2026)", () => {
    const vows = page.match(/<ul class="vows">[\s\S]*?<\/ul>/)?.[0] ?? "";
    const titles = [...vows.matchAll(/<b>([^<]+)<\/b>/g)].map((m) => m[1]);
    expect(titles).toEqual(["Local first", "AI native", "Open source"]);
    expect(vows).toContain(
      "<span>Zero data collection.<br>Plain Markdown, on your machine.</span>",
    );
    expect(vows).toContain("<span>Built-in search models.<br>Ask needs a Claude API key.</span>");
    expect(vows).toContain("<span>Free to use.<br>Everything to verify.</span>");
    // The words sit close under each title (29 November 2026: "slightly closer together").
    expect(page).toMatch(/\.vows span \{ display: block; margin-top: 4px;/);
  });
});

describe("Pompom elsewhere (27 November 2026): prominent, in the hero, the bar, the phone's menu and the footer", () => {
  const block = (cls: string) =>
    page.match(new RegExp(`<div class="${cls}"[\\s\\S]*?</div>`))?.[0] ?? "";
  const places = ["follow", "marks nav-marks", "marks sheet-marks", "marks foot-marks"];
  it.each(places)("%s links to X, Discord and the public GitHub repository", (cls) => {
    const b = block(cls);
    expect(b).toContain('href="https://x.com/withpompom_com"');
    expect(b).toContain('href="https://discord.gg/GYVYFKv8v"');
    expect(b).not.toContain("youtube.com");
    const doc = parseHTML(b).document;
    const link = doc.querySelector('a[href="https://github.com/withpompom/pompom"]');
    expect(link?.querySelector('use[href="#s-gh"]')).toBeTruthy();
    expect(link?.getAttribute("aria-label") ?? link?.textContent).toContain("GitHub");
    expect(b).not.toMatch(/coming this Christmas/i);
  });
  it("offers Install in the bar, phone menu, hero and closing section", () => {
    const doc = markup();
    for (const selector of [".nav .go", ".sheet-soon", ".hero .soon a", ".ending a"]) {
      const link = doc.querySelector(selector);
      expect(link?.getAttribute("href"), selector).toBe("/install");
      expect(link?.textContent, selector).toContain("Install");
    }
    expect(doc.querySelectorAll('a[href="/install"]')).toHaveLength(4);
    expect(doc.querySelector('a[href^="/preview"]')).toBeNull();
    expect(doc.querySelector(".ending h2")?.textContent).toBe("Install Pompom");
    expect(existsSync(join(pub, "..", "functions", "preview", "[[path]].js"))).toBe(true);
  });
  it("states the licence and the name and mark in the footer", () => {
    expect(markup().querySelector("footer")?.textContent).toContain(
      "Pompom's code is MIT; the hamster and its design pictures are CC BY 4.0. Pompom and the hamster are this project's name and mark.",
    );
  });
  it("puts the labelled buttons straight under the hero's Install line", () => {
    const hero = page.slice(
      page.indexOf('<div class="hero">'),
      page.indexOf('<div class="hero-shot">'),
    );
    expect(hero.indexOf('class="soon"')).toBeGreaterThan(-1);
    expect(hero.indexOf('class="follow"')).toBeGreaterThan(hero.indexOf('class="soon"'));
  });
});

describe("Pompom's headline", () => {
  it("heads the home page", () => {
    expect(words(page.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "")).toBe(headline);
  });

  it("titles the home page", () => {
    expect(page.match(/<title>([^<]*)<\/title>/)?.[1]).toBe(title);
  });

  it.each([
    ["og:title", title],
    ["twitter:title", title],
    ["og:description", socialDescription],
    ["twitter:description", socialDescription],
    [
      "description",
      `${headline} Pompom remembers what matters, turns knowledge into insight, and helps you think clearly and make better decisions. Available for Mac, Linux and Windows.`,
    ],
    [
      "og:image:alt",
      `A white hamster holds a pencil beside the Pompom wordmark. Below it, “${headline}”`,
    ],
  ])("appears in %s", (key, expected) => {
    expect(meta(key)).toBe(expected);
  });

  it.each([
    ["home", page],
    ["preview", preview],
  ])("appears in the %s footer", (_name, html) => {
    const footer = html.match(/<footer\b[^>]*>[\s\S]*?<\/footer>/)?.[0] ?? "";
    expect(words(footer)).toContain("Pompom™. Memory, learning, and experience, in one notebook.");
  });

  it("names the maker, Robonaissance, in the footer of the home and Mascot pages", () => {
    const mascot = readFileSync(join(pub, "mascot", "index.html"), "utf8");
    for (const html of [page, mascot]) {
      const footer = html.match(/<footer\b[^>]*>[\s\S]*?<\/footer>/)?.[0] ?? "";
      expect(words(footer)).toContain("© 2026 Robonaissance, the makers of Pompom.");
      expect(footer).toMatch(/<a href="https:\/\/www\.robonaissance\.com\/"[^>]*rel="noopener"/);
    }
  });

  it("opens the llms summary with the line and describes the local vault", () => {
    expect(llmsFiles()["llms.txt"]).toContain(
      `> ${headline} Pompom is a local web app with its own vault of plain Markdown files`,
    );
  });

  it("keeps the lower notebook heading and the learning section's LEAP link", () => {
    expect(page).toContain('<h2 id="helps-h">A notebook that grows with you</h2>');
    const learning = page.match(/<section id="learn"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(learning).toContain("Learning you can inspect");
    expect(learning).toMatch(/<a href="https:\/\/leap\.robonaissance\.com\/"[^>]*>LEAP<\/a>/);
  });
});

describe("the site's headline and install notice across files", () => {
  const site = join(pub, "..");
  const files = globSync("**/*", {
    cwd: site,
    exclude: ["**/*.{jpg,png,webp,gif,woff2,mp4,webm,stl,3mf,zip}"],
  })
    .filter((name) => statSync(join(site, name)).isFile())
    .map((name) => [name, readFileSync(join(site, name), "utf8")] as const);
  const texts = [...files, ...Object.entries(llmsFiles())];

  it("retires the old headline throughout the site and both llms files", () => {
    const old = /a (?:LEAP-powered )?Markdown notebook that learns and grows with you/i;
    const stale = texts.filter(([, text]) => old.test(text) || old.test(words(text)));
    expect(stale.map(([name]) => name)).toEqual([]);
  });

  it("keeps the notice off the home page and every file but the two install pages", () => {
    const copies = texts.filter(
      ([name, text]) =>
        name !== join("preview", "index.html") &&
        name !== join("public", "install.html") &&
        (text.includes(notice) || words(text).includes(notice)),
    );
    expect(copies.map(([name]) => name)).toEqual([]);
  });

  it("shows the exact notice once on each install page", () => {
    expect(words(preview).split(notice)).toHaveLength(2);
    const install = readFileSync(join(pub, "install.html"), "utf8");
    expect(words(install).split(notice)).toHaveLength(2);
  });

  it("places the notice beside the install tabs, outside the command panels", () => {
    const install =
      preview.match(/<section[^>]*aria-labelledby="install-h"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    const note = install.match(/<p class="install-note">([^<]+)<\/p>\s*<div class="ostabs"/)?.[1];
    expect(note).toBe(notice);
  });
});

describe("links that leave the site (27 November 2026)", () => {
  it("open in a new window, without handing it this page", () => {
    const outside = [...page.matchAll(/<a [^>]*href="(?:https?:)?\/\/[^"]*"[^>]*>/g)].map(
      (m) => m[0],
    );
    expect(outside.length).toBeGreaterThanOrEqual(8);
    for (const a of outside) {
      expect(a).toContain('target="_blank"');
      expect(a.match(/\brel="([^"]*)"/)?.[1]?.split(/\s+/)).toContain("noopener");
    }
    expect(outside.filter((a) => a.includes("leap.robonaissance.com"))).toHaveLength(1);
  });

  it("does the same on every page of the site, the friends' page included (a standing rule)", () => {
    const pages = [
      join(pub, "index.html"),
      join(pub, "privacy", "index.html"),
      join(pub, "install.html"),
      join(pub, "404.html"),
      join(pub, "..", "preview", "index.html"),
    ];
    for (const file of pages) {
      const html = readFileSync(file, "utf8");
      const away = [...html.matchAll(/<a [^>]*href="https?:\/\/[^"]*"[^>]*>/g)]
        .map((m) => m[0])
        .filter((a) => !/href="https:\/\/withpompom\.com\/"/.test(a));
      for (const a of away) {
        expect(a, file).toContain('target="_blank"');
        expect(a, file).toMatch(/rel="[^"]*noopener/);
      }
    }
  });
});

describe("the privacy page", () => {
  const html = () => readFileSync(join(pub, "privacy/index.html"), "utf8");
  const privacy = () => parseHTML(html()).document;

  it("links from the home footer and back from the page", () => {
    expect(markup().querySelector('footer a[href="/privacy/"]')?.textContent).toBe("Privacy");
    const doc = privacy();
    expect(doc.querySelector("main h1")?.textContent).toBe("Privacy");
    expect(doc.querySelector('header a[href="/"]')).toBeTruthy();
  });

  it("appears in the guide index", () => {
    expect(llmsFiles()["llms.txt"]).toContain("[Privacy](https://withpompom.com/privacy/)");
  });

  it("explains downloads, provider messages and the limits of private notes", () => {
    const doc = privacy();
    const text = doc.querySelector("main")?.textContent;
    expect(text).toContain("no one who makes Pompom can see your notes or how you use it.");
    expect(text).toContain("Only the request for a one-time download of the models' files.");
    expect(text).toContain("That website, and the sites its pictures or icon are on");
    expect(text).toContain("earlier questions and answers in the same conversation, today's date");
    expect(text).toContain("Check key in Settings sends one short fixed message");
    expect(text).not.toContain("A question you type is sent as you wrote it.");
    expect(doc.querySelector('a[href$="known-issues.md#private-notes"]')?.textContent).toBe(
      "a few known gaps",
    );
  });

  it("links to known gaps, file locations and the reporting policy on GitHub", () => {
    const links = privacy().querySelectorAll('a[href^="https:"]');
    expect([...links].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      [
        "a few known gaps",
        "https://github.com/withpompom/pompom/blob/main/docs/known-issues.md#private-notes",
      ],
      ["The README", "https://github.com/withpompom/pompom#where-pompom-keeps-things"],
      ["SECURITY.md", "https://github.com/withpompom/pompom/blob/main/SECURITY.md"],
    ]);
  });

  it("gives only the security address, as a mail link", () => {
    const address = "security@withpompom.com";
    const doc = privacy();
    const mail = doc.querySelectorAll('a[href^="mailto:"]');
    expect([...mail].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      [address, `mailto:${address}`],
    ]);
    expect(doc.body.textContent?.match(/[\w.+-]+@[\w.-]+\.[a-z]+/gi)).toEqual([address]);
  });

  it("keeps all five rows and their column headings available without script", () => {
    const table = privacy().querySelector('table[role="table"]');
    if (!table) throw new Error("Missing privacy table");
    const headings = [...table.querySelectorAll('thead th[scope="col"]')].map(
      (th) => th.textContent,
    );
    expect(headings).toEqual(["When", "What is sent", "To"]);
    const rows = table.querySelectorAll('tbody tr[role="row"]');
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      const cells = row.querySelectorAll('td[role="cell"]');
      expect([...cells].map((td) => td.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(
        headings,
      );
    }
  });

  it("uses only local assets and an external script under the site's policy", () => {
    const source = html();
    expect(source).toContain("prefers-color-scheme: dark");
    expect(source).not.toMatch(
      /\son\w+=|javascript:|<script(?! src="\/privacy\/copy\.js\?v=\w+" defer><\/script>)|(?:src="|url\(|<link [^>]*href=")(?!\/(?!\/))/i,
    );
    for (const [, asset] of source.matchAll(/(?:src="|url\(|<link [^>]*href=")(\/[^"?)]+)/g)) {
      expect(statSync(join(pub, asset)).isFile(), asset).toBe(true);
    }
  });

  it("copies exactly the adjacent uninstall line and refuses a changed line", () => {
    const doc = privacy();
    const script = readFileSync(join(pub, "privacy/copy.js"), "utf8");
    expect(doc.querySelector('script[src^="/privacy/copy.js?v="]')).toBeTruthy();
    expect(script).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|localStorage|document\.cookie/);
    const lines = [...doc.querySelectorAll("pre")];
    expect(lines.map((line) => line.textContent)).toEqual([
      "curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh -s -- --uninstall",
      "brew uninstall pompom",
      "& ([scriptblock]::Create((irm https://withpompom.com/install.ps1))) -Uninstall",
    ]);
    const buttons = [...doc.querySelectorAll("button[data-copy]")];
    expect(buttons).toHaveLength(lines.length);
    expect(buttons.every((button) => button.hidden)).toBe(true);
    const writeText = vi.fn();
    runInNewContext(script, {
      document: doc,
      navigator: { clipboard: { writeText } },
      setTimeout: () => 0,
      clearTimeout,
    });
    for (const [i, button] of buttons.entries()) {
      const line = button.parentElement?.querySelector("pre");
      expect(line).toBe(lines[i]);
      const code = line?.querySelector("code");
      expect(code?.textContent).toBe(line?.textContent);
      expect(button.hidden).toBe(false);
      button.click();
      expect(writeText).toHaveBeenNthCalledWith(i + 1, line?.textContent);
      if (code) code.textContent = "changed";
      button.click();
      expect(writeText).toHaveBeenCalledTimes(i + 1);
    }
  });
});

describe("the front page sections", () => {
  it.each([
    {
      name: "map",
      selector: "#connect .map",
      width: 2596,
      height: 2000,
      sizes: "(min-width: 1272px) 1238px, calc(100vw - 34px)",
      limits: { dark: [495_000, 164_000] },
    },
    {
      name: "today",
      selector: "#memory .shot-wide picture",
      width: 2880,
      height: 3306,
      sizes: "(min-width: 1032px) 998px, calc(100vw - 34px)",
      limits: { light: [284_000, 170_000], dark: [283_000, 174_000] },
    },
    {
      name: "graph-meet",
      selector: '[aria-labelledby="graph-h"] picture',
      width: 2880,
      height: 1800,
      sizes:
        "(max-width: 860px) calc(100vw - 34px), calc((min(1160px, 100vw - 32px) - min(4vw, 56px)) * 7 / 12 - 2px)",
      limits: { light: [396_000, 139_000], dark: [365_000, 133_000] },
    },
  ])(
    "reserves space and limits both widths of $name",
    async ({ name, selector, width, height, sizes, limits }) => {
      const sharp = coreRequire("sharp");
      const frame = markup().querySelector(selector);
      const img = frame?.querySelector("img");
      expect(img?.getAttribute("width")).toBe(String(width));
      expect(img?.getAttribute("height")).toBe(String(height));
      expect(img?.getAttribute("loading")).toBe("lazy");
      expect(img?.getAttribute("src")).toBe(
        `/shots/${name}-${name === "map" ? "dark" : "light"}.webp`,
      );

      for (const [theme, caps] of Object.entries(limits)) {
        const stem = `/shots/${name}-${theme}`;
        const large = `${stem}.webp`;
        const small = `${stem}-${width / 2}.webp`;
        const source = theme === "dark" && name !== "map" ? frame?.querySelector("source") : img;
        if (source !== img)
          expect(source?.getAttribute("media")).toBe("(prefers-color-scheme: dark)");
        expect(source?.getAttribute("srcset")).toBe(`${small} ${width / 2}w, ${large} ${width}w`);
        expect(source?.getAttribute("sizes")).toBe(sizes);
        for (const [file, scale, limit] of [
          [large, 1, caps[0]],
          [small, 2, caps[1]],
        ] as const) {
          const path = join(pub, file);
          expect(statSync(path).size, file).toBeLessThanOrEqual(limit);
          expect(await sharp(path).metadata(), file).toMatchObject({
            format: "webp",
            width: width / scale,
            height: height / scale,
          });
        }
      }
    },
  );

  it("omits the preview roadmap and its heading", () => {
    expect(page.match(/\bid=["']next["']|What comes after the preview/gi)).toBeNull();
  });

  it("has no link to the removed roadmap", () => {
    expect(page.match(/\bhref=["'][^"']*#next["']/gi)).toBeNull();
  });

  it("shows Command Bar, Echoes and History in order within the memory chapter", () => {
    const memory = page.match(/<section id="memory"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
    const ids = [...memory.matchAll(/\bid="(command-bar|echoes|history)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["command-bar", "echoes", "history"]);
  });
});

describe("the Command Bar example", () => {
  const start = page.indexOf('id="command-bar"');
  const end = page.indexOf('<div class="feature"', start);
  const example = page.slice(start, end);
  const script = readFileSync(join(pub, "command-bar.js"), "utf8");

  // Run the page's own controls with playback paused and no browser layout.
  function demo(doc: Document, hash = "") {
    const location = { hash };
    let onChange = () => {};
    runInNewContext(script, {
      document: doc,
      window: {
        location,
        addEventListener(event: string, handler: () => void) {
          if (event === "hashchange") onChange = handler;
        },
      },
      matchMedia: () => ({ matches: true, addEventListener() {} }),
      IntersectionObserver: class {
        observe() {}
      },
      clearTimeout,
    });
    const click = (selector: string) => {
      const button = doc.querySelector<HTMLButtonElement>(selector);
      if (!button) throw new Error(`Missing ${selector}`);
      button.click();
    };
    return Object.assign(click, {
      navigate(hash: string) {
        location.hash = hash;
        onChange();
      },
    });
  }

  it("follows a friend’s memory of a Lisbon bakery through search, an answer and a task", () => {
    expect(example).toContain("Command Bar");
    expect(example).toContain("⌘ K");
    expect(example).toContain("Ctrl K");
    const story = page.slice(page.indexOf('id="memory"'), page.indexOf('id="learn"'));
    expect(story).not.toMatch(/robot arm|gripp?er|hard pads|cracked the egg/i);
    expect(story).not.toContain("Lisbon 2027");
    expect(markup().querySelector("#echoes .note-h")?.textContent).toBe("Lisbon");
    expect(markup().querySelector("#cb-trip h4")?.textContent).toBe("Today");
    expect(story).toContain("Breakfast at the bakery with the yellow door.");
    // One search, by meaning: the linked paragraph first, then the Chinese diary.
    expect(example).toContain("No note has all these words.");
    const close = example.slice(
      example.indexOf("Close in meaning"),
      example.indexOf('id="cb-ask"'),
    );
    expect(close).toContain("里斯本 2023");
    expect(close).toContain("黄门那家叫 Casa Rosa。朋友最爱的蛋挞店。");
    expect(close).toContain(paragraph);
    expect(example).toContain("Works across languages.");
    const doc = markup();
    expect(doc.querySelector("#echoes .lit")?.firstChild?.textContent).toBe(paragraph);
    expect(doc.querySelector("#echoes .hover .t")?.textContent).toBe(paragraph);
    expect(doc.querySelector("#cb-find")?.getAttribute("aria-label")).toBe(
      "Search for my friend’s favourite pastry shop",
    );
    expect(doc.querySelector(".cb-paper p")?.textContent).toBe(paragraph);
    expect(doc.querySelector("#paragraph tspan")?.textContent).toBe("Lisbon");
    expect(doc.querySelector("#echoes .lit u")?.textContent).toBe("Lisbon");
    expect(doc.querySelector("#echoes .echo-card u")?.textContent).toBe("Travel tips");
    expect(doc.querySelector("#echoes .note-body")?.textContent).toContain(
      "Places I’ve loved since our first trip in 2023.",
    );
    expect(doc.querySelector(".cb-answer")?.textContent?.trim()).toBe(
      "It was Casa Rosa, where your friend loved the custard tarts. [2] You remembered the yellow door. [1]",
    );
    expect(doc.querySelector('.cb-sources [data-source="0"]')?.textContent).toBe("[1] Sun 29 Nov");
    expect(doc.querySelector('.cb-sources [data-source="1"]')?.textContent).toBe("[2] 里斯本 2023");
    const query = example.match(/class="cb-query"[^>]*>([^<]+)</)?.[1] ?? "";
    expect(query).toBe("my friend’s favourite pastry shop");
    expect(close.indexOf(paragraph)).toBeLessThan(close.indexOf("里斯本 2023"));
    expect(close).not.toContain("pastry shop");
    expect(example).toContain("What was that bakery called?");
    expect(example).toContain("[2] 里斯本 2023");
    expect(example).toContain("Text my friend the name tomorrow at 9am");
    expect(example.indexOf("Add task")).toBeGreaterThan(0);
    expect(example).not.toContain("cb-backlink");
  });

  it("defaults to Lisbon and keeps the hero, both layouts and the Command Bar in sync", () => {
    const doc = markup();
    const click = demo(doc);
    const hero = doc.getElementById("hero-illustration");
    const inspect = (research: boolean) => {
      const label = research ? "Research" : "Daily life";
      for (const group of [".hero-stories", ".cb-stories"]) {
        expect(doc.querySelector(group)?.hasAttribute("hidden")).toBe(false);
        expect(doc.querySelector(`${group} [aria-pressed=true]`)?.textContent).toBe(label);
      }
      expect(hero?.getAttribute("aria-label")).toContain(research ? "glass marble" : "Casa Rosa");
      for (const size of ["wide", "tall"]) {
        const layout = doc.getElementById(`${size}-story`);
        for (const id of research
          ? ["hand", "trial", "trial-reply", "project"]
          : ["bakery", "paragraph", "reply", "trip"]) {
          expect(layout?.querySelector(`use[href="#${id}"]`)).toBeTruthy();
        }
      }
      expect(
        hero?.querySelector(
          research ? '#reminder use[href="#trial-task"]' : '#reminder use[href="#task"]',
        ),
      ).toBeTruthy();
      expect(doc.getElementById("cb-lab")?.hidden).toBe(!research);
    };
    inspect(false);
    click(".hero-stories button:last-child");
    inspect(true);
    click('[aria-controls="cb-trip"]');
    inspect(false);
    click('[aria-controls="cb-lab"]');
    inspect(true);
    click(".hero-stories button:first-child");
    inspect(false);
  });

  it("switches the same action between the trip and the lab with independent sources and tasks", () => {
    const doc = markup();
    const click = demo(doc);
    const lab = doc.getElementById("cb-lab");
    const trip = doc.getElementById("cb-trip");
    expect(lab?.hidden).toBe(true);
    click('[aria-controls="cb-ask"]');
    click('[aria-controls="cb-lab"]');
    expect(lab?.hidden).toBe(false);
    expect(trip?.hidden).toBe(true);
    expect(lab?.querySelector(".cb-query")?.textContent).toBe("What made the grasp better?");
    expect(lab?.querySelector(".cb-answer")?.textContent).toContain("8 times in 10");
    expect(lab?.querySelector(".cb-answer")?.textContent).toContain("3 in 10");
    expect(doc.querySelector("#research-defs #hand #marble")).toBeTruthy();
    expect(lab?.querySelector(".cb-sketch use")?.getAttribute("href")).toBe("#hand");
    const project = doc.getElementById("lab-project");
    const focus = vi.fn();
    Object.assign(project ?? {}, { focus });
    click('#cb-lab .cb-sources [data-source="project"]');
    expect(focus).toHaveBeenCalledOnce();
    expect(project?.hidden).toBe(false);
    expect(project?.textContent).toContain(
      "Before fine-tuning, it lifted the glass marble 3 times in 10.",
    );
    click('#cb-lab .cb-sources [data-source="0"]');
    expect(project?.hidden).toBe(true);
    expect(lab?.querySelector(".cb-selected")?.textContent).toContain("50 demos");
    click('[aria-controls="lab-act"]');
    click("#cb-lab .cb-proposal button");
    expect(lab?.querySelector(".cb-saved")?.textContent).toContain("Try a smaller marble");
    click('[aria-controls="cb-trip"]');
    expect(trip?.querySelector(".cb-query")?.textContent).toBe(
      "Text my friend the name tomorrow at 9am",
    );
    expect(trip?.querySelector<HTMLElement>(".cb-saved")?.hidden).toBe(true);
    click("#cb-trip .cb-proposal button");
    expect(trip?.querySelector(".cb-saved")?.textContent).toContain("Text my friend the name");
    for (const story of [trip, lab]) {
      expect(story?.querySelector("h4")?.textContent).toBe("Today");
      expect(story?.querySelector(".cb-saved")?.textContent).toContain("Added to Mon 30 Nov");
      expect(story?.querySelector(".cb-saved time")?.textContent).toBe("09:00");
      expect(story?.querySelector(".cb-saved [data-source]")).toBeNull();
    }
  });

  it("keeps the search download and Ask key together in the caption", () => {
    const caption = markup().querySelector(".cb-caption .design-note")?.textContent;
    expect(caption).toContain("one-time 585 MB download");
    expect(caption).toContain("Ask needs your own Claude API key.");
  });

  it("leaves meaning hits unselected until a citation is followed and clears it on replay", () => {
    const doc = markup();
    const hits = [...doc.querySelectorAll("#cb-trip .cb-hit")];
    const selected = () => hits.map((hit) => hit.classList.contains("cb-selected"));
    expect.soft(selected()).toEqual([false, false]);
    const click = demo(doc);
    expect.soft(selected()).toEqual([false, false]);
    click('[aria-controls="cb-ask"]');
    click('.cb-sources [data-source="0"]');
    expect(selected()).toEqual([true, false]);
    click('[aria-controls="cb-ask"]');
    click('.cb-sources [data-source="1"]');
    expect(selected()).toEqual([false, true]);
    click(".cb-play");
    expect(selected()).toEqual([false, false]);
  });

  it("opens Research by address and keeps both illustrations in step on navigation", () => {
    const doc = markup();
    const { navigate } = demo(doc, "#research");
    const selected = () =>
      [
        ...doc.querySelectorAll(
          '.hero-stories [aria-pressed="true"], .cb-stories [aria-pressed="true"]',
        ),
      ].map((b) => b.textContent);
    expect(selected()).toEqual(["Research", "Research"]);
    expect(doc.getElementById("cb-lab")?.hidden).toBe(false);
    navigate("#command-bar");
    expect(selected()).toEqual(["Daily life", "Daily life"]);
    expect(doc.getElementById("cb-trip")?.hidden).toBe(false);
    navigate("#research");
    expect(selected()).toEqual(["Research", "Research"]);
    expect(doc.getElementById("cb-trip")?.hidden).toBe(true);
  });

  it("shows the two research results in order and cites both trials", () => {
    const doc = markup();
    demo(doc, "#research");
    const query = "dexterity after more practice";
    const result =
      "Fine-tuned the foundation model on 50 demos. The hand now lifts the glass marble 8 times in 10, up from 3.";
    const lab = doc.getElementById("cb-lab");
    expect(lab?.querySelector(".cb-query")?.textContent).toBe(query);
    expect(doc.getElementById("trial-query")?.textContent).toBe(query);
    expect(lab?.querySelector(".cb-paper p")?.textContent).toBe(result);
    expect(lab?.querySelector(".cb-paper u")?.textContent).toBe("The hand");
    expect(lab?.querySelector(".cb-sketch")?.getAttribute("aria-label")).toContain(
      "thumb and index finger",
    );
    expect(lab?.querySelector("#lab-project")?.textContent).toContain("humanoid robot");
    const hits = [...doc.querySelectorAll("#lab-find .cb-hit p")].map((p) => p.textContent);
    expect(hits).toEqual([
      result,
      "用 50 次示范微调了基础模型。现在灵巧手每 10 次能拿起玻璃弹珠 8 次，之前是 3 次。",
    ]);
    for (const word of query.split(" ")) expect(hits.join(" ")).not.toContain(word);
    expect(lab?.querySelector(".cb-answer p")?.textContent).toBe(
      "After fine-tuning on 50 demos, the hand lifted the marble 8 times in 10. [1] Before that, it managed 3 in 10. [2]",
    );
    expect(
      [...doc.querySelectorAll("#lab-ask .cb-sources button")].map((b) => b.textContent),
    ).toEqual(["[1] Sun 29 Nov", "[2] Dexterous hand"]);
  });

  it("works as a local illustration with three choices and a motion control", () => {
    expect(page).toMatch(/<script src="\/command-bar\.js\?v=\w+" defer><\/script>/);
    for (const id of ["cb-trip", "cb-lab"]) {
      expect(markup().getElementById(id)?.querySelectorAll("[data-scene]")).toHaveLength(3);
    }
    expect(example).toContain("Pause");
    expect(example).not.toMatch(/<form|<input|contenteditable/);
    expect(script).toContain("prefers-reduced-motion");
    expect(script).toContain("IntersectionObserver");
    expect(script).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|localStorage/);
  });
});

describe("feedback links", () => {
  const form =
    "https://docs.google.com/forms/d/e/1FAIpQLSc0kZ6nCJyHIcIKiJcSN4UW0VyKC3GdhFBQqVJkT9o53Muibw/viewform";
  const rules = readFileSync(join(pub, "_redirects"), "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/));

  it.each([
    ["/feedback", form],
    ["/preview-feedback", form],
  ])("sends both spellings of %s to the right destination", (path, target) => {
    for (const from of [path, `${path}/`]) {
      expect(rules.filter(([name]) => name === from)).toEqual([[from, target, "302"]]);
    }
  });
});

describe("the public install addresses and the missing page", () => {
  it("redirects each installer to the same file on the latest release with a 302", () => {
    const redirects = readFileSync(join(pub, "_redirects"), "utf8")
      .split("\n")
      .map((line) => line.trim().split(/\s+/));
    for (const f of ["install.sh", "install.ps1"]) {
      expect(redirects.filter(([from]) => from === `/${f}`)).toEqual([
        [`/${f}`, `https://github.com/withpompom/pompom/releases/latest/download/${f}`, "302"],
      ]);
    }
  });

  it("offers a way home and uses the site's assets in light and dark", () => {
    const missing = readFileSync(join(pub, "404.html"), "utf8");
    expect(missing).toContain('<a href="/">');
    expect(missing).toContain("prefers-color-scheme: dark");
    for (const [, asset] of missing.matchAll(/(?:src="|href="|url\()(\/[^")]+)(?:[" )])/g)) {
      if (!asset) throw new Error("Missing asset path");
      expect(statSync(join(pub, asset)).isFile(), asset).toBe(true);
    }
  });
});

describe("the README's links into the front page", () => {
  it("each lead to a place the page has (the README of 12 December 2026)", () => {
    const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");
    const places = [...readme.matchAll(/https:\/\/withpompom\.com\/?#([\w-]+)/g)].map((m) => m[1]);
    const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    expect(places.filter((p) => !ids.has(p))).toEqual([]);
  });
});

describe("the pictures' licence (D6, applied 3 December 2026)", () => {
  // The test machines are sent the code without design/; wherever design/ is there, its licence
  // must be too (the first run there, 4 December 2026).
  it.skipIf(!existsSync(join(import.meta.dirname, "..", "design", "README.md")))(
    "design/ carries the CC BY 4.0 licence its README names",
    () => {
      const licence = readFileSync(join(import.meta.dirname, "..", "design", "LICENSE"), "utf8");
      expect(licence.startsWith("Attribution 4.0 International")).toBe(true);
    },
  );
});

describe("the homepage Playground", () => {
  function open(hash = "", state: unknown = null, narrow = false) {
    const doc = markup();
    const location = new URL(`https://withpompom.com/${hash}`);
    const entries: { hash: string; state: unknown }[] = [];
    const win = doc.defaultView;
    if (!win) throw new Error("Missing browser window");
    const history = {
      state,
      replaceState(next: unknown, _: string, href?: string) {
        this.state = structuredClone(next);
        if (href) location.href = new URL(href, location).href;
      },
      pushState(next: unknown, title: string, href: string) {
        entries.push({ hash: location.hash, state: this.state });
        this.replaceState(next, title, href);
      },
      back() {
        const previous = entries.pop();
        if (!previous) throw new Error("No earlier page");
        this.state = previous.state;
        location.hash = previous.hash;
        win.dispatchEvent(Object.assign(new win.Event("popstate"), { state: this.state }));
        win.dispatchEvent(new win.Event("hashchange"));
      },
    };
    const compact = Object.assign(new win.EventTarget(), { matches: narrow });
    const resize = (matches: boolean) => {
      compact.matches = matches;
      compact.dispatchEvent(new win.Event("change"));
    };
    const env = {
      window: { location, history, addEventListener: win.addEventListener.bind(win) },
      document: doc,
      location,
      history,
      CustomEvent: win.CustomEvent,
      matchMedia: (query: string) =>
        query === "(max-width:860px)"
          ? compact
          : { matches: query.includes("reduced-motion"), addEventListener() {} },
      IntersectionObserver: class {
        observe() {}
      },
      clearTimeout,
      innerHeight: 900,
    };
    const panel = doc.getElementById("playground");
    expect(panel).toBeTruthy();
    for (const el of doc.querySelectorAll<HTMLElement>("#playground, .pg-body"))
      el.scrollIntoView = () => {};
    for (const name of ["command-bar.js", "playground.js"]) {
      runInNewContext(readFileSync(join(pub, name), "utf8"), env);
    }
    const click = (selector: string) => {
      const button = doc.querySelector<HTMLButtonElement>(selector);
      if (!button) throw new Error(`Missing ${selector}`);
      button.dispatchEvent(
        Object.assign(new win.Event("click", { bubbles: true, cancelable: true }), { button: 0 }),
      );
    };
    const selected = (label: string, note: string) => {
      for (const group of [".hero-stories", ".cb-stories", ".pg-stories"]) {
        const chosen = doc.querySelectorAll(`${group} [aria-pressed=true]`);
        expect([...chosen].map((b) => b.textContent)).toEqual([label]);
      }
      expect(doc.getElementById("cb-lab")?.hidden).toBe(label === "Daily life");
      expect(doc.getElementById("pg-note")?.textContent).toBe(note);
    };
    return { doc, click, selected, history, location, resize };
  }

  function expectView(doc: Document, view: string) {
    expect(doc.querySelector(".pg-body")?.getAttribute("data-view")).toBe(view);
    const buttons = [...doc.querySelectorAll(".pg-views button")];
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(
      buttons.map((b) => String(b.getAttribute("data-view") === view)),
    );
  }

  it("puts Map first in reading and keyboard order before the script runs", () => {
    const buttons = [...markup().querySelectorAll(".pg-views button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Map", "List", "Note"]);
    expect(buttons.every((b) => !b.hasAttribute("tabindex"))).toBe(true);
  });

  it("selects Map in the initial markup", () => {
    expectView(markup(), "map");
  });

  it("opens on the Lisbon map on narrow screens", () => {
    const { doc } = open("", null, true);
    expectView(doc, "map");
    expect(doc.querySelectorAll(".pg-pin")).toHaveLength(10);
  });

  it("opens a direct note link on a phone and returns to its notebook map on Start over", () => {
    const { doc, click, selected } = open("#pg-guitar-lesson-p13", null, true);
    expectView(doc, "note");
    selected("Research", "Ruth says to slow down");
    expect(doc.querySelector(".pg-mark")?.textContent).toContain("Slow down");
    click("#playground [data-reset]");
    selected("Research", "Marathons and patience");
    expectView(doc, "map");
  });

  it.each([".hero-stories", ".cb-stories", ".pg-stories"])(
    "opens each notebook on Map when switching through %s on a phone",
    (group) => {
      const { doc, click } = open("#pg-dads-cafe-p3", null, true);
      click(`${group} button:last-child`);
      expectView(doc, "map");
      click(".pg-views [data-view=list]");
      click(`${group} button:first-child`);
      expectView(doc, "map");
      expect(doc.getElementById("pg-note")?.textContent).toBe("Dad’s café");
    },
  );

  it("goes Back to Map even when the first question opens the already selected passage", () => {
    const { doc, click } = open("", null, true);
    click(".pg-actions button:first-child");
    expectView(doc, "note");
    click("#playground [data-back]");
    expectView(doc, "map");
  });

  it("restores Map, List and Note on Back and keeps an opened note across width changes", () => {
    const { doc, click, resize, history } = open("", null, true);
    click(".pg-views [data-view=map]");
    click(".pg-pin");
    expectView(doc, "note");
    history.back();
    expectView(doc, "map");
    click(".pg-views [data-view=list]");
    click(".pg-dots .pg-item");
    expectView(doc, "note");
    resize(false);
    expectView(doc, "list");
    resize(true);
    expectView(doc, "note");
    click("#playground [data-back]");
    expectView(doc, "list");
    click(".pg-actions button:first-child");
    click(".pg-copy a");
    expectView(doc, "note");
    expect(doc.getElementById("pg-note")?.textContent).toBe("The train to Sintra");
    history.back();
    expectView(doc, "note");
    expect(doc.getElementById("pg-note")?.textContent).toBe("The weekend plan");
    history.back();
    expectView(doc, "list");
  });

  it("uses the Lisbon notebook first and shares each choice across all three controls", () => {
    const { doc, click, selected } = open();
    selected("Daily life", "The weekend plan");
    expect(doc.getElementById("pg-title")?.textContent).toBe("A weekend in Lisbon");
    expect(
      doc.querySelector("#playground input, #playground details, #playground dialog"),
    ).toBeNull();
    expect(doc.querySelector(".pg-copy")?.textContent).toContain("Sophie");
    expect(doc.querySelectorAll(".pg-pin")).toHaveLength(10);
    expect(doc.querySelectorAll(".pg-hit")).toHaveLength(11);
    for (const group of [".hero-stories", ".cb-stories", ".pg-stories"]) {
      click(`${group} button:last-child`);
      selected("Research", "Marathons and patience");
      expect(doc.querySelectorAll(".pg-hit")).toHaveLength(10);
      click(`${group} button:first-child`);
      selected("Daily life", "The weekend plan");
    }
    click(".pg-actions button:nth-child(3)");
    selected("Daily life", "Dad’s café");
    expect(doc.querySelector(".pg-mark")?.textContent).toContain("chipped tail");
    click(".cb-stories button:last-child");
    click(".pg-stories button:first-child");
    selected("Daily life", "Dad’s café");
  });

  it.each([".hero-stories", ".cb-stories", ".pg-stories"])(
    "writes a link to the selected notebook when switching through %s",
    (group) => {
      const daily = "#pg-weekend-plan-p3";
      const research = "#pg-marathon-and-patience-p10";
      const page = open(daily);
      page.click(`${group} button:last-child`);
      expect(page.location.hash).toBe(research);
      open(page.location.hash, page.history.state).selected("Research", "Marathons and patience");
      const shared = open(page.location.hash);
      shared.selected("Research", "Marathons and patience");
      shared.click(`${group} button:first-child`);
      expect(shared.location.hash).toBe(daily);
      open(shared.location.hash).selected("Daily life", "The weekend plan");
    },
  );

  it.each(["#research", "#command-bar"])(
    "keeps the chosen notebook after Back and reload from %s",
    (hash) => {
      const { click, selected, history, location } = open(hash);
      const daily = hash === "#research";
      const original = () =>
        selected(
          daily ? "Research" : "Daily life",
          daily ? "Marathons and patience" : "The weekend plan",
        );
      original();
      click(daily ? ".hero-stories button:first-child" : ".cb-stories button:last-child");
      click(".pg-actions button:nth-child(2)");
      click("#playground [data-back]");
      selected(
        daily ? "Daily life" : "Research",
        daily ? "The weekend plan" : "Marathons and patience",
      );
      click(daily ? ".hero-stories button:last-child" : ".cb-stories button:first-child");
      original();
      open(location.hash, history.state).selected(
        daily ? "Research" : "Daily life",
        daily ? "Marathons and patience" : "The weekend plan",
      );
    },
  );
});

describe("the Day 0 website copy", () => {
  it("explains the official local address on the install page", () => {
    const doc = parseHTML(readFileSync(join(pub, "install.html"), "utf8")).document;
    const copy = doc.querySelector(".after")?.textContent?.replace(/\s+/g, " ");
    expect(copy).toContain(
      "If you choose to start Pompom automatically, your browser opens https://pompom.localhost:4747 after setup. This is Pompom's official address. localhost means your own computer, so the page comes from there and not from the internet. The number at the end may differ if someone else on the computer uses Pompom too.",
    );
    expect(doc.querySelector("main")?.textContent).not.toMatch(/safe to use/i);
  });

  it("explains how to connect the three apps in Settings", () => {
    const row = [...markup().querySelectorAll(".feature-list li")].find(
      (li) => li.querySelector("b")?.textContent === "Bring your own AI",
    );
    expect(row?.querySelector(".tag.now")?.textContent).toBe("Now");
    expect(row?.querySelector("p")?.textContent).toBe(
      "Connect Claude Desktop, Codex or Antigravity in Pompom’s Settings, or any tool that speaks MCP. They can read your notes and add their own, but never change yours. Private notes stay out unless you say so.",
    );
  });

  it("marks find and replace with patterns as available now", () => {
    const row = [...markup().querySelectorAll(".point h3")].find((h) =>
      h.textContent?.startsWith("Find and replace, with patterns"),
    );
    expect(row?.querySelector(".tag.now")?.textContent).toBe("Now");
  });

  it("keeps the Topics description but marks it Coming", () => {
    const heading = [...markup().querySelectorAll(".point h3")].find((h) =>
      h.textContent?.startsWith("Topics, named for you"),
    );
    expect(heading?.querySelector(".tag.coming")?.textContent).toBe("Coming");
    expect(heading?.nextElementSibling?.textContent).toBe(
      "Notes grouped by what they are about, each group named in whichever language you wrote it.",
    );
  });

  it("leads with Pompom's versions and gives the requirements for older ones separately", () => {
    const history = markup().querySelector("#history");
    expect(history?.querySelector("h3")?.textContent).toBe("Go back, in plain words.");
    expect(history?.querySelector(".intro")?.textContent).toBe(
      "Pompom keeps a version each time you finish writing in a note. It says what changed, so you can find the one you want and bring it back. For the past week, it keeps every save too.",
    );
    expect(history?.querySelector("small")?.textContent).toBe(
      "Versions older than a week need Git 2.41 or later and, on a Mac, macOS 15.6 or later.",
    );
    expect(history?.querySelector(".feature-list")?.textContent).toContain(
      "Pompom keeps the current version too.",
    );
    expect(history?.textContent).not.toMatch(/every version of every note/i);
  });
});
