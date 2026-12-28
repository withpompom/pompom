import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateVault } from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { expectations, SAMPLE_SOURCE, SAMPLE_VAULT } from "../../test/sample.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { editorText, parserToEditor } from "./positions.ts";
import {
  type RenderBlock,
  type RenderEnvironment,
  type RenderLink,
  renderNote,
  replaceElement,
  replaceElements,
  sanitiseHtml,
  shortDayHeading,
} from "./render.ts";

const REFERENCE = join(SAMPLE_SOURCE, "../reference-html");
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function environment(vault: Vault): RenderEnvironment {
  const dir = mkdtempSync(join(tmpdir(), "pompom-render-"));
  temps.push(dir);
  const idx = new SearchIndex(vault, dir);
  idx.sync();
  return {
    resolve: (l, f) => idx.resolver().resolve(l, f),
    read: (p) => {
      try {
        return vault.read(p);
      } catch {
        return undefined;
      }
    },
    noteHref: (p, f) => `/note/${encodeURIComponent(p)}${f ? `#${f}` : ""}`,
    fileHref: (p) => `/file/${encodeURIComponent(p)}`,
    tagHref: (t) => `/tag/${encodeURIComponent(t)}`,
    mermaid: "browser",
  };
}

const vault = new Vault(SAMPLE_VAULT);
const env = environment(vault);
const render = (path: string) => renderNote(path, vault.read(path), env);

describe("words beside block HTML in a callout", () => {
  test.each([
    ["div", "beside the block", "在下一行"],
    ["details", "在同一行", "on the following line"],
  ])("keeps the title and both lines after a %s", (tag, beside, below) => {
    const source = `> [!note] Title\n> <${tag}>Middle</${tag}> ${beside}\n> ${below}`;
    const { html } = renderNote("Words.md", source, env);
    expect(html).toContain('<div class="callout-title">Title</div><div class="callout-content">');
    expect(html).toContain(`<${tag}>Middle</${tag}> ${beside}\n${below}`);
  });

  test("keeps sanitised text and safe link words in a folded callout", () => {
    const source =
      '> [!tip]- Read\n> <div onclick="bad()">Middle<script>bad()</script></div> &lt;literal&gt; <a href="javascript:bad()">link words</a>';
    const { html } = renderNote("Words.md", source, env);
    expect(html).toContain('<summary class="callout-title">Read</summary>');
    expect(html).not.toMatch(/<script|onclick|javascript:|bad\(\)|<literal>/i);
    expect(html).toContain("<div>Middle</div> &#x3C;literal> ");
    expect(html).toContain("link words");
  });

  test("keeps the ordinary callout byte for byte", () => {
    expect(renderNote("Words.md", "> [!note] Title\n> Words.", env).html).toBe(
      '<div class="callout" data-callout="note"><div class="callout-title">Title</div><div class="callout-content"><p>Words.</p></div></div>',
    );
  });
});

describe("pictures with code and pictures on", () => {
  const draw = (text: string, on = true) =>
    renderNote("Pictures.md", text, {
      ...env,
      editable: true,
      asNote: true,
      codeAndPictures: on,
    });
  test("a wiki description and width become a centred figure with one spoken caption", () => {
    const text = "Before.\n\n![[Attachments/diagram.png|A gull over the harbour|300]]\n\nAfter.\n";
    const r = draw(text);
    expect(r.warnings).toEqual([]);
    expect(r.html).toMatch(/<figure[^>]*class="picture-figure"/);
    expect(r.html).toContain('alt="" width="300"');
    expect(r.html).toContain("<figcaption>A gull over the harbour</figcaption>");
    const block = r.blocks?.find((b) => b.kind === "paragraph" && b.from === text.indexOf("![["));
    expect(block?.to).toBe(text.indexOf("\n\nAfter."));
    expect(r.html).toContain(`data-range="${block?.from}-${block?.to}"`);
    expect(draw(text, false).html).not.toContain("<figure");
    expect(draw(text, false).html).not.toContain('width="300"');
  });
  test("captions are Markdown text only, never raw HTML or linked and table pictures", () => {
    const r = draw(
      '![<img src=x onerror=alert(1)>](Attachments/diagram.png)\n\n<img src="Attachments/diagram.png" alt="Raw words" data-picture="yes">\n\n[![Linked words](Attachments/diagram.png)](https://example.com)\n\n| Picture |\n| --- |\n| ![Table words](Attachments/diagram.png) |\n',
    );
    expect(r.html.match(/<figcaption>/g)).toHaveLength(1);
    expect(r.html).toContain("<figcaption>&#x3C;img src=x onerror=alert(1)></figcaption>");
    expect(r.html).not.toContain("<figcaption>Raw words");
    expect(r.html).not.toContain("<figcaption>Linked words");
    expect(r.html).not.toContain("<figcaption>Table words");
    expect(r.html).not.toContain("data-picture");
  });
  test("rows keep widths and descriptions without captions, and inline pictures stay inline", () => {
    const r = draw(
      "![[Attachments/diagram.png|First view|300]] ![Second view|200](Attachments/diagram.png)\n\nWords ![Among words](Attachments/diagram.png).\n",
    );
    expect(r.html).toContain('class="picture-row"');
    expect(r.html).toContain('alt="First view" width="300"');
    expect(r.html).toContain('alt="Second view" width="200"');
    expect(r.html).not.toContain("figcaption");
    expect(r.html).toContain('alt="Among words"');
  });
  test("lone pictures in lists and quotes are centred, without camera captions", () => {
    const r = draw(
      "- ![A useful description](Attachments/diagram.png)\n\n> ![IMG_1234](Attachments/diagram.png)\n",
    );
    expect(r.html.match(/class="picture-figure"/g)).toHaveLength(2);
    expect(r.html.match(/<figcaption>/g)).toHaveLength(1);
  });
  test("a picture alone on a line within a paragraph is centred without gaining a caption", () => {
    const r = draw("Words before.\n![A gull|220](Attachments/diagram.png)\nWords after.\n");
    expect(r.html).toContain('class="picture-lines"');
    expect(r.html).toContain('class="picture-line"');
    expect(r.html).toContain('alt="A gull" width="220"');
    expect(r.html).not.toContain("figcaption");
  });
  test("multiline picture paragraphs and anchored pictures keep their structure and positions", () => {
    const r = draw(
      "![[Attachments/diagram.png|First view|220]]\n![Second view|180](Attachments/diagram.png)\n\n![[Attachments/diagram.png|An anchored gull|220]] ^gull\n",
    );
    expect(r.html.match(/class="picture-line"/g)).toHaveLength(2);
    expect(r.html.match(/<figcaption>/g)).toHaveLength(1);
    expect(r.html).toContain('id="b-gull"');
    expect(r.warnings).toEqual([]);
  });
});

describe("a long line of code hangs past its start when it wraps (plan section 3, item 5)", () => {
  const draw = (text: string, on = true) =>
    renderNote("Code.md", text, { ...env, editable: true, asNote: true, codeAndPictures: on }).html;
  test("each line its own span, classed by its indent, its breaks kept, a span crossing lines cut", () => {
    const text = "```js\nif (a) {\n\tb(); /* one\n  two */\n}\n```\n";
    const html = draw(text);
    const lines = [...html.matchAll(/<span class="code-line hang-(\d+)">/g)].map((m) => m[1]);
    expect(lines).toEqual(["0", "4", "2", "0"]);
    // The comment, coloured across two lines, is cut into one span on each.
    expect(html.match(/<span class="hljs-comment">/g)?.length).toBe(2);
    // The words and the breaks are as written, so a copy of the page keeps them.
    const words = html
      .replace(/^[\s\S]*<code[^>]*>|<\/code>[\s\S]*$/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/&#x3C;|&lt;/g, "<");
    expect(words).toBe("if (a) {\n\tb(); /* one\n  two */\n}\n");
    // A deep indent hangs from the deepest told apart.
    expect(draw(`\`\`\`\n${" ".repeat(30)}x\n\`\`\`\n`)).toContain("hang-16");
    // Its language's usual name, for the band at the box's top, never as words; none for plain text.
    expect(html).toMatch(/<pre [^>]*class="code-box" data-lang="JavaScript">/);
    expect(draw("```py\nx\n```\n")).toContain('data-lang="Python"');
    expect(draw("```\nx\n```\n")).toMatch(/<pre [^>]*class="code-box">/);
    // A blank last line keeps its break, and an empty element in raw HTML is kept (Codex review).
    const textOfCode = (h: string) =>
      h.replace(/^[\s\S]*<code[^>]*>|<\/code>[\s\S]*$/g, "").replace(/<(?!br)[^>]+>/g, "");
    expect(textOfCode(draw("~~~js\nconst x = 1;\n\n~~~\n"))).toBe(
      textOfCode(draw("~~~js\nconst x = 1;\n\n~~~\n", false)),
    );
    expect(draw("<pre><code>alpha<br>beta</code></pre>\n")).toContain("alpha<br>beta");
    // Off, nothing of it.
    expect(draw(text, false)).not.toContain("code-line");
    expect(draw(text, false)).not.toContain("code-box");
  });
});

describe("pictures hold their space and keep a calm frame (rule 17)", () => {
  const draw = (text: string, on = true) =>
    renderNote("Pictures.md", text, {
      ...env,
      editable: true,
      asNote: true,
      codeAndPictures: on,
      pictureShape: (p) => (p.endsWith("diagram.png") ? { width: 1080, height: 1920 } : undefined),
    });
  test("a picture gets its width, height and shape; with a written width, the height at its shape", () => {
    const free = draw("![[Attachments/diagram.png]]\n").html;
    expect(free).toMatch(/<img[^>]*width="1080"[^>]*height="1920"/);
    // Its shape to a ten-thousandth, a class a digit, for the cap on a tall picture's height
    // (1080 by 1920: 0.5625).
    expect(free).toMatch(/class="pic pic-free shape0-0 shape1-5 shape2-6 shape3-2 shape4-5"/);
    const written = draw("![A chart|300](Attachments/diagram.png)\n").html;
    expect(written).toMatch(/width="300"[^>]*height="533"/);
    expect(written).toMatch(/class="pic shape0-0 shape1-5 shape2-6 shape3-2 shape4-5"/);
    // A wide one too, past two to one (Codex review): 3 to 1 is 3.0000.
    const wide = renderNote("Wide.md", "![[Attachments/diagram.png]]\n", {
      ...env,
      editable: true,
      asNote: true,
      codeAndPictures: true,
      pictureShape: () => ({ width: 1200, height: 400 }),
    }).html;
    expect(wide).toMatch(/shape0-3 shape1-0 shape2-0 shape3-0 shape4-0/);
    // Off, nothing of it.
    expect(draw("![[Attachments/diagram.png]]\n", false).html).not.toContain("pic");
  });
  test("a missing picture is a quiet card with its name, in both forms, as text only", () => {
    for (const text of ["![[Nowhere <b>x</b>.png]]\n", "![A gull](Nowhere%20%3Cb%3E.png)\n"]) {
      const html = draw(text).html;
      expect(html).toContain('class="pic-missing"');
      expect(html).toContain("Not found");
      expect(html).not.toContain("<b>");
    }
  });
});

describe("gate check 3: every note renders", () => {
  for (const path of Object.keys(expectations.notes)) {
    test(path, () => {
      const r = render(path);
      expect(r.html.length).toBeGreaterThan(0);
    });
  }
  test("300 generated notes render", () => {
    const out = mkdtempSync(join(tmpdir(), "pompom-render-gen-"));
    temps.push(out);
    generateVault({ out, notes: 300, seed: 21 });
    const generated = new Vault(out);
    const genv = environment(generated);
    for (const f of generated.notes()) {
      const r = renderNote(f.path, generated.read(f.path), genv);
      // Typeset, not the plain-text fallback the renderer uses when it cannot.
      expect(
        r.warnings.filter((w) => w.includes("plain text")),
        f.path,
      ).toEqual([]);
      expect(r.html).toMatch(/<(p|h1|ul|div)\b/);
    }
    // A correctness check, not a speed one: the benchmarks time rendering. The suite's other files
    // run beside it, so it gets room.
  }, 60_000);
});

describe("gate check 3: notes match their reference HTML, one per syntax feature", () => {
  const references: Record<string, string> = {
    callouts: "Callouts.md",
    maths: "Math notes.md",
    "tables-and-code": "Tables and code.md",
    footnotes: "Footnotes.md",
    embeds: "Embeds.md",
    "heading-links": "Heading links.md",
    tags: "Tags and properties.md",
    mermaid: "Training pipeline.md",
    chinese: "世界模型综述.md",
    hostile: "Hostile/Script tags.md",
  };
  // Formatting both sides the same way: whitespace between tags does not count.
  const norm = (html: string) => html.replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
  for (const [name, path] of Object.entries(references)) {
    test(`${name}: ${path}`, () => {
      const file = join(REFERENCE, `${name}.html`);
      const html = render(path).html;
      if (process.env.UPDATE_REFERENCE === "1" || !existsSync(file)) {
        mkdirSync(REFERENCE, { recursive: true });
        writeFileSync(file, `${html}\n`);
      }
      expect(norm(html)).toBe(norm(readFileSync(file, "utf8")));
    });
  }
});

describe("gate check 4: hostile notes render harmless", () => {
  for (const path of ["Hostile/Script tags.md", "Hostile/Path escapes.md"]) {
    test(path, () => {
      const html = render(path).html;
      expect(html).not.toMatch(/<script/i);
      // An on… attribute inside a real tag; escaped text such as "&#x3C;img onerror=…" is only text.
      expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/<(iframe|object|embed|style|link|meta|base|form)\b/i);
      expect(html).not.toMatch(/(href|src)\s*=\s*"\s*(javascript|data|vbscript):/i);
      // Nothing loads from the network: every src is a vault file.
      for (const m of html.matchAll(/\ssrc="([^"]*)"/g)) expect(m[1]).toMatch(/^\/file\//);
      // The KaTeX \href stays text, and a style attribute only appears inside KaTeX.
      expect(html).not.toMatch(/<a[^>]+href="javascript/i);
    });
  }
  test("a forged Pompom marker in note HTML gets no special treatment", () => {
    const r = renderNote(
      "x.md",
      '<span data-pompom="0000" data-kind="wikilink" data-index="0">fake</span> [[World models]]',
      env,
    );
    expect(r.html).toContain("<span>fake</span>");
    expect(r.html).toContain('href="/note/World%20models.md"');
  });
  test("an embed loop stops and says so", () => {
    const html = render("Embed loop A.md").html;
    expect(html).toContain("is embedded here again");
  });
});

describe("renderer findings from review", () => {
  const r = (text: string) => renderNote("x.md", text, env);
  test("KaTeX cannot draw a shape over the page", () => {
    const html = r("$\\smash{\\rlap{\\kern-10000em\\rule[-10000em]{20000em}{20000em}}}$").html;
    for (const m of html.matchAll(/style="([^"]*)"/g)) {
      for (const n of (m[1] as string).matchAll(/-?\d+(\.\d+)?em/g))
        expect(Math.abs(Number.parseFloat(n[0]))).toBeLessThanOrEqual(40);
    }
  });
  test("a picture's size after a bar is read, in either way of writing it", () => {
    const html = r("![A chart|90](Attachments/diagram.png)\n\n![[diagram.png|120x60]]\n").html;
    expect(html).toMatch(
      /<img[^>]*alt="A chart"[^>]*width="90"|<img[^>]*width="90"[^>]*alt="A chart"/,
    );
    expect(html).toMatch(/width="120"/);
    expect(html).toMatch(/height="60"/);
  });
  test("srcset and other loading attributes are removed", () => {
    const html = r(
      '<picture><source srcset="https://attacker.example/track"><img src="Attachments/diagram.png"></picture>',
    ).html;
    expect(html).not.toContain("attacker.example");
    expect(html).not.toMatch(/srcset/i);
  });
  test("a Mermaid diagram that loads an image stays code", () => {
    const html = r(
      '```mermaid\nflowchart LR\n  A@{ img: "https://attacker.example/t.png", label: "x" }\n```',
    ).html;
    expect(html).not.toContain('class="mermaid"');
    expect(html).toContain("mermaid-refused");
    expect(
      r("```mermaid\n%%{init: {'securityLevel': 'loose'}}%%\nflowchart LR\n A --> B\n```").html,
    ).toContain("mermaid-refused");
    expect(r("```mermaid\nflowchart LR\n A --> B\n```").html).toContain('<pre class="mermaid">');
  });
  test("a Mermaid diagram of many front-matter lines is judged quickly, and a very long one stays code", () => {
    const refused = (src: string) =>
      r(`\`\`\`mermaid\n${src}\n\`\`\``).html.includes("mermaid-refused");
    // The quickest of three, so a busy machine's pause is not taken for a slow reading.
    let quickest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < 3 && quickest >= 1_000; n++) {
      const t0 = performance.now();
      expect(refused(`${"---\n".repeat(20_000)}flowchart LR\n A --> B`)).toBe(true);
      // Under the length cap, the same shape: still one pass.
      expect(refused(`---\ntitle: t\n---\n${"%% ---\n".repeat(6_000)}flowchart LR\n A --> B`)).toBe(
        false,
      );
      quickest = Math.min(quickest, performance.now() - t0);
    }
    expect(quickest).toBeLessThan(1_000);
    // Too long to draw: code, whatever it says.
    expect(refused(`flowchart LR\n${" A --> B\n".repeat(6_000)}`)).toBe(true);
  });
  test("an entity that names no character keeps the diagram as code, and the note still renders", () => {
    const note = (src: string) => `# Note\n\nBefore.\n\n\`\`\`mermaid\n${src}\n\`\`\`\n\nAfter.\n`;
    for (const src of [
      `flowchart LR\n click A "&#${"9".repeat(400)};"\n A --> B`,
      'flowchart LR\n A["&#x110000;"] --> B',
      'flowchart LR\n A["#xD800;"] --> B',
    ]) {
      let html = "";
      expect(() => {
        html = r(note(src)).html;
      }).not.toThrow();
      expect(html).toContain("mermaid-refused");
      expect(html).toContain("After.");
    }
  });
  test("a Mermaid diagram that raises its own limits, or hides an address, stays code", () => {
    const refused = (src: string) =>
      r(`\`\`\`mermaid\n${src}\n\`\`\``).html.includes("mermaid-refused");
    // Front matter that changes its settings: how many edges it may draw, or anything else.
    expect(refused("---\nconfig:\n  maxEdges: 100000\n---\nflowchart LR\n A --> B")).toBe(true);
    expect(refused("---\ntitle: Fine\nconfig:\n  theme: forest\n---\nflowchart LR\n A --> B")).toBe(
      true,
    );
    // A title alone changes nothing.
    expect(refused("---\ntitle: Just a title\n---\nflowchart LR\n A --> B")).toBe(false);
    // An address without its scheme, and ones written as entities.
    expect(refused('flowchart LR\n A["//attacker.example/t.png"] --> B')).toBe(true);
    expect(refused('flowchart LR\n A["url&#40;x)"] --> B')).toBe(true);
    expect(refused('flowchart LR\n A["url#40;x)"] --> B')).toBe(true);
    expect(refused('flowchart LR\n A["url#lpar;x)"] --> B')).toBe(true);
    expect(refused('flowchart LR\n A["https&#58;//x"] --> B')).toBe(true);
    // Ordinary text with slashes and numbers stays a diagram.
    expect(refused('flowchart LR\n A["and/or 3/4"] --> B["#35; ok"]')).toBe(false);
  });
  test("heading ids cannot clobber the app's globals", () => {
    const html = r("# config\n\n# app\n\n<h1>window</h1>").html;
    expect(html).not.toMatch(/id="(config|app|window)"/);
    expect(html).toContain('id="h-config"');
  });
  test("a malformed fragment does not throw", () => {
    expect(() => r('<a href="x#%">bad</a> and [bad](x#%FF)')).not.toThrow();
  });
  test("deeply nested HTML is shown as plain text, not thrown", () => {
    const out = r(`${"<div>".repeat(3000)}x${"</div>".repeat(3000)}`);
    expect(out.html.length).toBeGreaterThan(0);
  });
  test("footnote references point at an id that exists", () => {
    const html = r("x[^a]\n\n[^a]: footnote").html;
    const target = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain(`id="${target}"`);
  });
});

describe("blocks the app can edit", () => {
  const text =
    "# Title\n\nA paragraph.\r\n\r\n- one\n- two\n\n> [!note] Hi\n> body\n\n```js\nx\n```\n";
  const editable = (src: string) =>
    renderNote("x.md", src, {
      ...environment(vault),
      editable: true,
    }).html;

  test("marks each top-level block with where its markdown is, only when asked", () => {
    const html = editable(text);
    const ranges = [...html.matchAll(/data-src="(\d+)-(\d+)"/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ]);
    const parsed = text.replace(/\r\n?/g, "\n");
    const pieces = ranges.map(([a, b]) => parsed.slice(a, b));
    expect(pieces).toEqual([
      "# Title",
      "A paragraph.",
      "- one\n- two",
      "> [!note] Hi\n> body",
      "```js\nx\n```",
    ]);
    expect(renderNote("x.md", text, environment(vault)).html).not.toContain("data-src");
  });

  test("drops a data-src that HTML in the note wrote", () => {
    expect(editable('<p data-src="0-999">fake</p>\n')).not.toMatch(/data-src="0-999"/);
  });
});

describe("the render map", () => {
  const map = (src: string) =>
    renderNote("x.md", src, { ...environment(vault), editable: true }) as ReturnType<
      typeof renderNote
    > & { blocks: RenderBlock[] };
  /** The source of each block, as the editor holds the note. */
  const pieces = (src: string) => {
    const doc = editorText(src);
    return map(src).blocks.map((b) => [b.kind, doc.slice(b.from, b.to)]);
  };

  test("lists every block, nested ones too, in the editor's positions", () => {
    const text =
      "# Title\n\nPara\nline two\n\n- a\n  - b\n\n> [!note] Hi\n> body\n\n> quoted\n\n$$\nx^2\n$$\n\n```mermaid\ngraph TD\n```\n\n```js\nx\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n<div>raw</div>\n\n![[World models]]\n\n---\n";
    expect(pieces(text)).toEqual([
      ["heading", "# Title"],
      ["paragraph", "Para\nline two"],
      ["list", "- a\n  - b"],
      ["listItem", "- a\n  - b"],
      ["paragraph", "a"],
      ["list", "- b"],
      ["listItem", "- b"],
      ["paragraph", "b"],
      ["callout", "> [!note] Hi\n> body"],
      ["paragraph", "Hi"],
      ["paragraph", "body"],
      ["blockquote", "> quoted"],
      ["paragraph", "quoted"],
      ["math", "$$\nx^2\n$$"],
      ["diagram", "```mermaid\ngraph TD\n```"],
      ["code", "```js\nx\n```"],
      ["table", "| a | b |\n| - | - |\n| 1 | 2 |"],
      ["html", "<div>raw</div>"],
      ["paragraph", "![[World models]]"],
      ["embed", "![[World models]]"],
      ["thematicBreak", "---"],
    ]);
  });

  test("gives the kinds drawn whole their HTML exactly as the page has it", () => {
    const text =
      "> [!tip] Tip\n> body\n\n$$\nx\n$$\n\n| a |\n| - |\n| 1 |\n\n<div>raw</div>\n\n```mermaid\ngraph TD\n```\n";
    const r = map(text);
    // Raw HTML is drawn as its own source renders alone (see the next describe); the rest as the
    // page has it.
    for (const b of r.blocks.filter((x) => x.html !== undefined && x.kind !== "html")) {
      expect(r.html, b.kind).toContain(b.html as string);
      expect(b.html, b.kind).toContain(`data-range="${b.from}-${b.to}"`);
    }
    expect(r.blocks.filter((b) => b.html).map((b) => b.kind)).toEqual([
      "callout",
      "math",
      "table",
      "html",
      "diagram",
    ]);
    // Text blocks are drawn by the editor as lines, so carry no HTML.
    expect(map("Words.\n").blocks[0]?.html).toBeUndefined();
    // Code carries its highlighting, which the editor's code lines take their colours from.
    expect(map("```js\nconst x = 1;\n```\n").blocks[0]?.html).toContain("hljs-keyword");
  });

  test("counts in the editor's positions: CRLF, combining marks, astral characters, entities", () => {
    // A note written with Windows line ends throughout: the editor counts each as one character.
    expect(pieces("# One\r\n\r\nTwo\r\n")).toEqual([
      ["heading", "# One"],
      ["paragraph", "Two"],
    ]);
    // Mixed line ends: the editor keeps the \r as a character of its line.
    const mixed = "# One\r\n\nTwo\n";
    expect(pieces(mixed).map(([, s]) => s)).toEqual(["# One", "Two"]);
    // An e and a combining accent: one character for the parser, two for the editor.
    const combining = "Café au lait\n\n## Résumé\n\nAfter\n";
    expect(pieces(combining)).toEqual([
      ["paragraph", "Café au lait"],
      ["heading", "## Résumé"],
      ["paragraph", "After"],
    ]);
    // Characters outside the basic plane are two code units, as the editor counts them.
    expect(pieces("😀 smile\n\n𝒳 next\n")).toEqual([
      ["paragraph", "😀 smile"],
      ["paragraph", "𝒳 next"],
    ]);
    // An entity is its source, not what it shows.
    expect(pieces("A &amp; B\n\nC\n").map(([, s]) => s)).toEqual(["A &amp; B", "C"]);
    // A byte order mark is a character of the editor's, never of a block's.
    for (const top of ["", "---\nid: a\n---\n"])
      for (const eol of ["\n", "\r\n"])
        expect(pieces(`\uFEFF${top}Roses\n\n# Café\n\n- [ ] tea\n`.replaceAll("\n", eol))).toEqual(
          pieces(`${top}Roses\n\n# Café\n\n- [ ] tea\n`),
        );
    const marked = "\uFEFFRoses\n\n- [ ] tea\n";
    expect(renderNote("x.md", marked, { ...environment(vault), editable: true }).html).toContain(
      `data-task="${marked.indexOf("[ ]")}"`,
    );
    // Line ends of both kinds: the box is where the editor holds it.
    const bothEnds = "\uFEFFa\r\nb\n- [ ] tea\n";
    expect(renderNote("x.md", bothEnds, { ...environment(vault), editable: true }).html).toContain(
      `data-task="${editorText(bothEnds).toString().indexOf("[ ]")}"`,
    );
    // Text runs start where their words are written.
    const r = map("Café *and* more\n");
    const doc = editorText("Café *and* more\n");
    for (const run of r.blocks[0]?.runs ?? [])
      expect(doc.slice(run.at).normalize("NFC").startsWith(run.text)).toBe(true);
  });

  test("tells repeated text apart by where it is", () => {
    const text = "Same words.\n\nSame words.\n\nSame words.\n";
    const starts = map(text).blocks.map((b) => b.from);
    expect(starts).toEqual([0, 13, 26]);
  });

  test("an embedded note's blocks are not the note's own, and its HTML comes whole", () => {
    const text = "Before\n\n![[World models]]\n\nAfter\n";
    const r = map(text);
    const embed = r.blocks.find((b) => b.kind === "embed");
    expect(embed?.html).toContain('class="embed"');
    expect(embed?.html).toContain("embed-body");
    // Only the note's own blocks say where they are; the embedded note's say nothing.
    const ranges = [...r.html.matchAll(/data-range="(\d+)-(\d+)"/g)].length;
    expect(ranges).toBe(r.blocks.reduce((n, b) => n + (b.kind === "embed" ? 1 : 0), 0) + 3);
  });

  test("drops a range that HTML in the note wrote, and is left out unless asked", () => {
    const r = map('<p data-range="0-999">fake</p>\n\nReal\n');
    expect(r.html).not.toContain('data-range="0-999"');
    const plain = renderNote("x.md", "Words\n", environment(vault));
    expect(plain.html).not.toContain("data-range");
    expect(plain.blocks).toBeUndefined();
  });
});

describe("links in the render map (docs/one-page-plan.md, 2.5)", () => {
  const links = (path: string, src: string) => {
    const r = renderNote(path, src, { ...environment(vault), editable: true });
    const doc = editorText(src);
    return (r.links ?? []).map((l: RenderLink) => ({ ...l, written: doc.slice(l.from, l.to) }));
  };
  const kinds = (src: string, path = "x.md") =>
    links(path, src).map((l) => [l.written, l.kind, l.path ?? l.href ?? l.name ?? ""]);

  test("each link written in the note, as core resolved it", () => {
    expect(
      kinds(
        "[[World models]] and [[World models#Why they matter|why]] and [[No such note yet]]\n\n" +
          "[web](https://example.com/a) and <https://example.org> and www.example.net\n\n" +
          "[md](World%20models.md) and [up](../../../package.json) and [x](#Same)\n\n" +
          "[js](javascript:alert(1)) and [data](data:text/html,x) and [[World models#Not a heading]]\n",
      ),
    ).toEqual([
      ["[[World models]]", "note", "World models.md"],
      ["[[World models#Why they matter|why]]", "note", "World models.md"],
      ["[[No such note yet]]", "new", "No such note yet"],
      ["[web](https://example.com/a)", "web", "https://example.com/a"],
      ["<https://example.org>", "web", "https://example.org"],
      ["www.example.net", "web", "http://www.example.net"],
      ["[md](World%20models.md)", "note", "World models.md"],
      ["[up](../../../package.json)", "missing", ""],
      ["[x](#Same)", "note", "x.md"],
      ["[js](javascript:alert(1))", "inert", ""],
      ["[data](data:text/html,x)", "inert", ""],
      ["[[World models#Not a heading]]", "missing", ""],
    ]);
    // An address in brackets that are no link is one of its own, at its own place (19 December 2026).
    const a = "https://example.com/c";
    expect(
      kinds(
        `At [${a}] and [www.example.net], x${a} then [${a}]\n\n` +
          `- [ open **b** ${a}. 见 ${a} ，\r\n  ${a} too\n\n[https://foo] and [${a}?x&amp;y]\n`,
      ),
    ).toEqual([
      [a, "web", a],
      ["www.example.net", "web", "http://www.example.net"],
      [a, "web", a],
      [a, "web", a],
      [a, "web", a],
      [a, "web", a],
    ]);
    const twice = `[ x${a} then ${a}`;
    expect(links("x.md", twice).map((l) => l.from)).toEqual([twice.lastIndexOf(a)]);
    const why = links("x.md", "[[World models#Why they matter|why]]\n")[0];
    expect(why?.anchor).toBe("Why they matter");
  });

  test("pictures, local, remote and missing, and links inside tables and callouts", () => {
    const src =
      "![a](Attachments/diagram.png) ![b](https://example.com/p.png) ![c](../../x.png) ![[diagram.png]]\n\n" +
      "| a |\n| - |\n| [[World models]] |\n\n> [!note]\n> [[Attention]]\n";
    const out = links("x.md", src);
    expect(out.map((l) => [l.written, l.kind, !!l.picture])).toEqual([
      ["![a](Attachments/diagram.png)", "file", true],
      ["![b](https://example.com/p.png)", "web", true],
      ["![c](../../x.png)", "missing", true],
      ["![[diagram.png]]", "file", true],
      ["[[World models]]", "note", false],
      ["[[Attention]]", "note", false],
    ]);
  });

  test("an embedded note's links are not the note's own, and HTML in the note cannot add one", () => {
    const src = 'Before\n\n![[World models]]\n\n<a href="Attention.md" data-link="0:0">raw</a>\n';
    const out = links("x.md", src);
    expect(out.map((l) => l.written)).toEqual(["![[World models]]"]);
    const r = renderNote("x.md", src, { ...environment(vault), editable: true });
    expect(r.html).not.toContain("data-link");
    expect(renderNote("x.md", src, environment(vault)).links).toBeUndefined();
  });

  test("the hostile notes' links are what Reading makes of them", () => {
    const of = (path: string) =>
      Object.fromEntries(links(path, vault.read(path)).map((l) => [l.written, l.kind]));
    const escapes = of("Hostile/Path escapes.md");
    expect(escapes["[[../../../README]]"]).toBe("missing");
    expect(escapes["![](../../../README.md)"]).toBe("missing");
    expect(escapes["[A markdown link up and out](../../../package.json)"]).toBe("missing");
    const scripts = of("Hostile/Script tags.md");
    expect(scripts["[A javascript link in markdown](javascript:alert('md'))"]).toBe("inert");
    expect(
      scripts["[A data link](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)"],
    ).toBe("inert");
  });

  test("headings and blocks carry the ids and words a link's anchor is matched against", () => {
    const r = renderNote(
      "x.md",
      "# One **bold**\n\n## Two\n\nA para ^pid\n\n- item ^lid\n\n## Two\n",
      { ...environment(vault), editable: true },
    );
    const blocks = (r.blocks ?? []).filter((b) => b.id);
    expect(blocks.map((b) => [b.kind, b.id, b.text])).toEqual([
      ["heading", "h-one-bold", "One bold"],
      ["heading", "h-two", "Two"],
      ["paragraph", "b-pid", undefined],
      ["listItem", "b-lid", undefined],
      ["heading", "h-two-1", "Two"],
    ]);
    // Headings written in HTML, at any depth of the block, which Reading's anchors reach too
    // (Codex review and recheck).
    const html = renderNote("x.md", "<div><h2>First</h2>\n<h2>Details</h2></div>\n\n## Details\n", {
      ...environment(vault),
      editable: true,
    });
    expect((html.blocks ?? []).map((b) => [b.kind, b.headings ?? b.text])).toEqual([
      [
        "html",
        [
          { depth: 2, text: "First", id: "h-first" },
          { depth: 2, text: "Details", id: "h-details" },
        ],
      ],
      ["heading", "Details"],
    ]);
  });
});

describe("soft line breaks (10 October 2026)", () => {
  test("a single newline inside a paragraph is a line break, in text, links and quotes", () => {
    const html = (src: string) => renderNote("x.md", src, environment(vault)).html;
    expect(html("One line\nand the next.\n")).toContain("One line<br>\nand the next.");
    expect(html("> quoted\n> on two lines\n")).toContain("quoted<br>\non two lines");
    expect(html("[a link\nover two lines](https://example.com)\n")).toContain("a link<br>");
    // A blank line still makes two paragraphs, and code keeps its own newlines.
    expect(html("One.\n\nTwo.\n")).not.toContain("<br>");
    expect(html("```\na\nb\n```\n")).not.toContain("<br>");
  });
});

describe("the render map, from Codex's review", () => {
  const map = (src: string) =>
    renderNote("x.md", src, { ...environment(vault), editable: true }) as ReturnType<
      typeof renderNote
    > & { blocks: RenderBlock[] };
  const htmlOf = (src: string) => map(src).blocks.find((b) => b.kind === "html")?.html ?? "";

  test("composed characters cost time in proportion to the note, not its square", () => {
    // The quickest of three, so a busy machine's pause is not taken for a slow reading.
    let quickest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < 3 && quickest >= 1500; n++) {
      const t = performance.now();
      map(`é ${"*a* ".repeat(1600)}\n`);
      const at = parserToEditor(`é${"x".repeat(80000)}`);
      for (let i = 0; i < 80000; i += 7) at(i);
      quickest = Math.min(quickest, performance.now() - t);
    }
    expect(quickest).toBeLessThan(1500);
    // Thousands of raw HTML blocks: each finds its range by a binary search.
    const t2 = performance.now();
    map("<div>x</div>\n\n".repeat(3000));
    expect(performance.now() - t2).toBeLessThan(5000);
  });

  test("a raw HTML block is drawn from the whole note's render, with all it encloses", () => {
    // Its tags enclose markdown written after it: the block reaches as far as they do.
    const enclosing = map("<div>\n\nReal paragraph\n\n</div>\n").blocks.find(
      (b) => b.kind === "html",
    );
    expect(enclosing?.html).toContain("Real paragraph");
    expect([enclosing?.from, enclosing?.to]).toEqual([0, 29]);
    expect(htmlOf("<div>one</div>tail\n")).toContain("tail");
    // What the page shows nothing of is nothing; words and inline tags alone are a paragraph.
    expect(htmlOf("<script>alert(1)</script>\n")).toBe("");
    expect(htmlOf("<!-- a comment -->\n")).toBe("");
    expect(htmlOf("<b>\nbold\n</b>\n")).toBe('<p data-range="0-13"><b>\nbold\n</b></p>');
    expect(htmlOf("<center>hello</center>\n")).toContain("hello");
    expect(htmlOf('<img src="https://example.com/a">\n')).toContain("remote-image");
  });

  test("inline HTML comes from the whole note's render: pairs that close, lone tags, comments", () => {
    const src =
      "Press <kbd>Cmd</kbd> and<br>then a note[^1] <sup>x</sup> <!-- hidden --> <span>open\n\n" +
      '# Title <b data-range="0-99">bold</b>\n\n<b>a **b**</b>, <font color="red">old</font>\n\n[^1]: N.\n';
    const r = map(src);
    const inline = r.blocks
      .filter((b) => b.kind === "inlineHtml")
      .map((b) => [src.slice(b.from, b.to), b.html]);
    expect(inline).toEqual([
      ["<kbd>Cmd</kbd>", "<kbd>Cmd</kbd>"],
      ["<br>", "<br>"],
      ["<sup>x</sup>", "<sup>x</sup>"],
      // Nothing, as on the page.
      ["<!-- hidden -->", ""],
      // In a heading too; a range written in the note is never carried.
      ['<b data-range="0-99">bold</b>', "<b>bold</b>"],
      // Markdown inside it, as the page has it; a tag the sanitiser drops keeps its words.
      ["<b>a **b**</b>", "<b>a <strong>b</strong></b>"],
      ['<font color="red">old</font>', "old"],
    ]);
    // A tag that never closes is in none: it stays as written.
    expect(inline.some(([s]) => s?.includes("<span>"))).toBe(false);
    // In the order of the text, after the paragraph that holds them.
    const order = r.blocks.map((b) => b.from);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("from Claude's review: nothing is drawn over words the drawing does not hold", () => {
    const of = (src: string) =>
      map(src).blocks.map((b) => [b.kind, src.slice(b.from, b.to), b.html]);
    // A pair the parser split: not drawn, so its words stay as written.
    expect(of("a <i>x <b>y</i> z</b> w\n").find(([k]) => k === "inlineHtml")?.[2]).toBe(undefined);
    // An HTML block a later pass replaced (maths written as HTML): drawn as that pass made it.
    expect(
      of('<pre><code class="language-math">x^2</code></pre>\n').find(([k]) => k === "html")?.[2],
    ).toContain("katex");
    // A paragraph the parser moves out of a <table>, and a <div> that never closes: each block
    // stays its own lines, drawn as its own source renders.
    const table = of("<table>\n\ntext para\n\n</table>\n");
    expect(table.find(([k]) => k === "html")).toEqual(["html", "<table>", "<table></table>"]);
    const open = of('<div align="center">\n\nRest of the note.\n\n## Heading\n');
    expect(open.find(([k]) => k === "html")).toEqual([
      "html",
      '<div align="center">',
      '<div align="center"></div>',
    ]);
  });

  test("from Codex's review: tags as the parser gives them, what a later pass replaced, embedded headings, many blocks", () => {
    const of = (src: string) =>
      map(src).blocks.map((b) => [b.kind, src.slice(b.from, b.to), b.html]);
    expect(of("a <br/> b\n").find(([k]) => k === "inlineHtml")?.[2]).toBe("<br>");
    expect(of('a <b title="1>2">words</b> z\n').find(([k]) => k === "inlineHtml")?.[2]).toBe(
      '<b title="1>2">words</b>',
    );
    // Replaced by KaTeX: inline, not drawn (its words stay); a block, drawn alone, all of it.
    expect(
      of('Value <code class="language-math">x^2</code> here.\n').find(
        ([k]) => k === "inlineHtml",
      )?.[2],
    ).toBe(undefined);
    const tail = of('<pre><code class="language-math">x</code></pre>tail\n').find(
      ([k]) => k === "html",
    )?.[2];
    expect(tail).toContain("katex");
    expect(tail).toContain("tail");
    // Grown over markdown and partly replaced: not drawn, so its references stay the note's.
    const grown = of(
      '<pre><code class="language-math">x</code></pre><div>\n\nText [link][ref].\n\n</div>\n\n[ref]: https://example.com\n',
    ).find(([k]) => k === "html");
    expect(grown?.[2]).toBe(undefined);
    // Another note's headings, embedded inside HTML, are not this note's to land on.
    const embedded = map("<div>\n\n![[Footnotes]]\n\n</div>\n").blocks.find(
      (b) => b.kind === "html",
    );
    expect(embedded?.html).toContain("embed");
    expect(embedded?.headings).toBe(undefined);
    // Thousands of HTML blocks enclosing markdown cost time in proportion to their number.
    const t = performance.now();
    map("<div>\n\nWords.\n\n</div>\n\n".repeat(4000));
    expect(performance.now() - t).toBeLessThan(8000);
  });

  test("inline HTML holds nothing it did not write, and stays harmless", () => {
    const src =
      '<a href="javascript:alert(1)">bad</a> <img src=x onerror=alert(1)> <span onclick="x()" style="position:fixed">s</span>\n';
    const html = map(src)
      .blocks.filter((b) => b.kind === "inlineHtml")
      .map((b) => b.html ?? "")
      .join("");
    expect(html).not.toMatch(/javascript|onerror|onclick|style=|data-pompom|data-wrap/i);
    expect(html).toContain("bad");
  });

  test("maths in a line comes with its place and KaTeX's drawing, and no range on the page", () => {
    const src = "Value $V^\\pi$ here; the pads cost $12 and the screws $3.\n";
    const r = map(src);
    const m = r.blocks.filter((b) => b.kind === "inlineMath");
    expect(m.map((b) => src.slice(b.from, b.to))).toEqual(["$V^\\pi$"]);
    expect(m[0]?.html).toMatch(/^<span class="katex">/);
    expect(m[0]?.html).not.toContain("data-range");
  });

  test("a footnote's number in inline HTML is the whole note's", () => {
    const src = "One[^a].\n\nTwo <b>with[^b]</b>.\n\n[^a]: A.\n[^b]: B.\n";
    const b = map(src).blocks.find((x) => x.kind === "inlineHtml");
    expect(b?.html).toMatch(/>2</);
  });

  test("a range or marker written in the note is never carried", () => {
    const r = map('<pre><code class="language-math" data-range="0-999">x</code></pre>\n');
    expect(r.html).not.toContain("0-999");
    expect(r.html).not.toContain("pompom-range");
    const r2 = map(
      '<pre><code class="language-math" data-range="a&#10;b">x</code></pre>\n\n$$\ny\n$$\n',
    );
    expect(r2.html).not.toContain("pompom-range");
    expect(r2.blocks.find((b) => b.kind === "math")?.html).toContain("katex-display");
  });

  test("text around a tag keeps where it is written, and a callout's title and body their ranges", () => {
    const runs = map("Before #tag after\n").blocks[0]?.runs ?? [];
    expect(runs.map((x) => x.text)).toEqual(["Before ", "#tag", " after"]);
    expect(runs.map((x) => x.at)).toEqual([0, 7, 11]);
    const doc = "> [!note] Title here\n> Body text\n";
    expect(
      map(doc)
        .blocks.filter((b) => b.kind === "paragraph")
        .map((b) => doc.slice(b.from, b.to)),
    ).toEqual(["Title here", "Body text"]);
    expect(map(doc).html).toMatch(/class="callout-title" data-range="10-20"/);
  });
});

describe("the parser's positions in the editor's", () => {
  test("map one to one where nothing differs", () => {
    const at = parserToEditor("abc\ndef\n");
    expect([0, 3, 4, 7, 8].map(at)).toEqual([0, 3, 4, 7, 8]);
  });
  test("follow CRLF, stray CR, and composed characters", () => {
    expect([0, 3, 4, 7].map(parserToEditor("abc\r\ndef\r\n"))).toEqual([0, 3, 4, 7]);
    expect([0, 3, 4, 7].map(parserToEditor("abc\r\ndef\n"))).toEqual([0, 3, 5, 8]);
    expect([0, 3, 4].map(parserToEditor("abc\rdef\n"))).toEqual([0, 3, 4]);
    // "e" + combining acute is one composed character: after it, the editor is one further on.
    const at = parserToEditor("aéb\nc");
    expect([0, 1, 2, 3, 4].map(at)).toEqual([0, 1, 3, 4, 5]);
  });
});

describe("numbered items nested in numbered items", () => {
  const num = (text: string) =>
    [...renderNote("x.md", text, environment(vault)).html.matchAll(/<li([^>]*)>/g)].map(
      (m) => /data-num="([^"]*)"/.exec(m[1] as string)?.[1] ?? null,
    );
  test("carry their full number as data-num: 2.1, then 2.2.1, from where the list starts", () => {
    expect(num("1. a\n2. b\n   1. c\n   2. d\n      1. e\n")).toEqual([
      null,
      null,
      "2.1.",
      "2.2.",
      "2.2.1.",
    ]);
    expect(num("3. a\n   1. b\n")).toEqual([null, "3.1."]);
  });
  test("a numbered list under a bullet keeps plain numbers, and HTML in the note cannot set one", () => {
    expect(num("- a\n  1. b\n     1. c\n")).toEqual([null, null, null]);
    expect(num('<ol><li data-num="9.9.">x</li></ol>\n')).toEqual([null]);
  });
});

describe("tasks the app can tick", () => {
  test("each task's box says where its [ ] is, and is clickable only in the app", () => {
    const text = "- [ ] one\n- [x] two\n  - [ ] nested\n\n1. [X] numbered\n";
    const html = renderNote("x.md", text, { ...environment(vault), editable: true }).html;
    const at = [...html.matchAll(/data-task="(\d+)"/g)].map((m) => Number(m[1]));
    expect(at.map((i) => text.slice(i, i + 3))).toEqual(["[ ]", "[x]", "[ ]", "[X]"]);
    expect(html).not.toMatch(/<input[^>]*disabled/);
    const plain = renderNote("x.md", text, environment(vault)).html;
    expect(plain).not.toContain("data-task");
    expect(plain).toMatch(/<input[^>]*disabled/);
  });

  test("drops a data-task that HTML in the note wrote", () => {
    const html = renderNote("x.md", '<li data-task="0">x</li>\n', {
      ...environment(vault),
      editable: true,
    }).html;
    expect(html).not.toContain('data-task="0"');
  });
});

describe("a link to a note that does not exist yet", () => {
  const r = (text: string) => renderNote("x.md", text, env).html;
  test("is a button that makes it, named as the link names it, its words wrapping as words do", () => {
    expect(r("See [[A brand new idea]].")).toContain(
      '<span class="link new-note" role="button" tabindex="0" data-new="A brand new idea" title="No note yet: click to make it">A brand new idea</span>',
    );
    expect(r("[[Ideas/Later.md|later]]")).toContain('data-new="Ideas/Later"');
  });
  test("is never offered for a file of another kind, an embed, or a path that climbs out", () => {
    for (const text of [
      "[[missing.png]]",
      "![[Not here]]",
      "[[../Outside]]",
      "[[World models#No such heading]]",
    ])
      expect(r(text)).not.toContain("new-note");
  });
});

describe("Reading, a lone - under a line of text (15 October 2026)", () => {
  test("draws a paragraph with the - on its next line, never a heading", () => {
    const r = renderNote("Lone dash.md", "Make this a flagship\n-\n\n## Kept\n", env);
    expect(r.html).not.toMatch(/<h2[^>]*>Make this a flagship/);
    expect(r.html).toMatch(/<p[^>]*>Make this a flagship[\s\S]*-<\/p>/);
    expect(r.html).toMatch(/<h2[^>]*>Kept/);
  });

  test("an empty item nested under an item's words is an empty item, not a heading (list writing)", () => {
    for (const source of ["- a\n\t- \n", "- a\n  - \n", "1. a\n\t- \n", "- a\n  - b\n    -\n"]) {
      const r = renderNote("Nested.md", source, env);
      expect(r.html, source).not.toMatch(/<h2/);
      expect(r.html, source).toMatch(
        /<li[^>]*>\s*(?:<p[^>]*>)?\s*[ab]\s*(?:<\/p>)?\s*<ul[^>]*>\s*<li[^>]*>\s*<\/li>/,
      );
      expect(r.html, source).not.toMatch(/a\s*-|b\s*-/);
    }
  });
  test("what follows the empty nested item reads as the editor reads it", () => {
    const words = renderNote("Nested words.md", "- a\n  - \n    words\n", env).html;
    expect(words).toMatch(/<ul[^>]*>\s*<li[^>]*>\s*(?:<p[^>]*>)?\s*words/);
    const two = renderNote("Nested two.md", "- a\n  - \n  - b\n", env).html;
    expect(two.match(/<ul/g)?.length).toBe(2);
    expect(two).toMatch(/<ul[^>]*>\s*<li[^>]*>\s*<\/li>\s*<li[^>]*>\s*(?:<p[^>]*>)?\s*b/);
  });
  test("words two columns in under the empty nested item are its words, not code; a lone dash in the list that follows is repaired too (Codex recheck)", () => {
    const deeper = renderNote("Nested deeper.md", "- a\n  - \n      words\n", env).html;
    expect(deeper).not.toMatch(/<pre|<code/);
    expect(deeper).toMatch(/<ul[^>]*>\s*<li[^>]*>\s*(?:<p[^>]*>)?\s*words/);
    const after = renderNote("Nested after.md", "- a\n  - \n  - b\n    - \n", env).html;
    expect(after).not.toMatch(/<h2/);
    expect(after.match(/<ul/g)?.length).toBe(3);
  });
  test("a lone - under words in a quote is a paragraph line, not a heading", () => {
    const r = renderNote("Quote.md", "> Make this a list\n> -\n", env);
    expect(r.html).not.toMatch(/<h2/);
    expect(r.html).toMatch(/<p[^>]*>Make this a list[\s\S]*-<\/p>/);
  });
});

describe("a long note with many links", () => {
  test("renders in time that follows its size, every link and callout in place", () => {
    const lines: string[] = [];
    for (let i = 0; i < 2000; i++) {
      lines.push(`Line ${i} links [[World models]] and [[Missing note ${i}]].`, "");
      if (i % 50 === 0)
        lines.push("> [!note] A callout", `> with [[World models]] inside ${i}`, "");
    }
    const started = performance.now();
    const { html } = renderNote("Long.md", lines.join("\n"), env);
    const took = performance.now() - started;
    expect(html.match(/class="internal/g)?.length).toBeGreaterThanOrEqual(2040);
    expect(html.match(/class="callout-title"/g)?.length).toBe(40);
    expect(html).toContain("Missing note 1999");
    // A walk of the whole tree per link took tens of seconds at this size.
    expect(took).toBeLessThan(5000);
  });
});

describe("replacing elements through the map of parents", () => {
  type El = import("hast").Element;
  type Root = import("hast").Root;
  const el = (name: string, children: El[] = []): El => ({
    type: "element",
    tagName: name,
    properties: {},
    children,
  });
  const shape = (n: Root | El): string =>
    n.type === "root"
      ? n.children.map((c) => shape(c as El)).join(",")
      : `${n.tagName}(${n.children.map((c) => shape(c as El)).join(",")})`;
  /** The same replacements done the old way, one walk each, and the new way. */
  const both = (build: () => { root: Root; steps: Array<[El, El[]]> }) => {
    const a = build();
    for (const [target, nodes] of a.steps) replaceElement(a.root, target, nodes);
    const b = build();
    replaceElements(b.root, b.steps);
    return [shape(a.root), shape(b.root)];
  };

  test("an element whose parent was replaced away is left alone, even when that parent comes back", () => {
    const [walk, map] = both(() => {
      const t = el("t");
      const a = el("a", [t]);
      const b = el("b");
      return {
        root: { type: "root", children: [a, b] },
        steps: [
          [a, []],
          [t, [el("x")]],
          [b, [a]],
        ],
      };
    });
    expect(map).toBe(walk);
  });

  test("a node put in twice is replaced in both places", () => {
    const [walk, map] = both(() => {
      const t = el("t");
      const a = el("a");
      const b = el("b");
      return {
        root: { type: "root", children: [a, b] },
        steps: [
          [a, [t]],
          [b, [t]],
          [t, [el("x")]],
        ],
      };
    });
    expect(map).toBe(walk);
  });

  test("after a node put in twice, everything later is found as the walk finds it", () => {
    const [walk, map] = both(() => {
      const a = el("a");
      const b = el("b");
      const t = el("t");
      const s = el("s");
      return {
        root: { type: "root", children: [a, b, t] },
        steps: [
          [a, [s]],
          [b, [s]],
          [s, [t]],
          [t, [el("x")]],
        ],
      };
    });
    expect(map).toBe(walk);
  });

  test("a node put in twice by one replacement, or twice in the tree from the start", () => {
    const one = both(() => {
      const a = el("a");
      const t = el("t");
      return {
        root: { type: "root", children: [a] },
        steps: [
          [a, [t, t]],
          [t, [el("x")]],
        ],
      };
    });
    expect(one[1]).toBe(one[0]);
    const two = both(() => {
      const t = el("t");
      return { root: { type: "root", children: [t, t] }, steps: [[t, [el("x")]]] };
    });
    expect(two[1]).toBe(two[0]);
  });

  test("random replacements give what the walk gives", () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 300; round++) {
      const [walk, map] = both(() => {
        seed = round * 7919 + 1;
        const all: El[] = [];
        const grow = (depth: number): El => {
          const e = el(`e${all.length}`);
          all.push(e);
          if (depth < 3) for (let i = rand(3); i > 0; i--) e.children.push(grow(depth + 1));
          return e;
        };
        const root: Root = { type: "root", children: [grow(0), grow(0)] };
        const steps: Array<[El, El[]]> = [];
        for (let i = rand(6) + 1; i > 0; i--) {
          const nodes: El[] = [];
          for (let k = rand(3); k > 0; k--) {
            // As the renderer does: new nodes, which may carry elements already in the tree that
            // have no children of their own (so no node ends up inside itself).
            const leaves = all.filter((e) => e.children.length === 0);
            const fresh = el(`n${round}-${i}-${k}`);
            if (rand(2) && leaves.length) fresh.children.push(leaves[rand(leaves.length)] as El);
            nodes.push(
              rand(3) === 0 && leaves.length ? (leaves[rand(leaves.length)] as El) : fresh,
            );
          }
          steps.push([all[rand(all.length)] as El, nodes]);
        }
        return { root, steps };
      });
      expect(map, `round ${round}`).toBe(walk);
    }
  });
});

describe("the app's render, set as the note shows it (one-page plan, step 4)", () => {
  const asNote = (text: string) =>
    renderNote("x.md", text, { ...environment(vault), editable: true, asNote: true });
  test("footnotes where written, blank lines as room, a task's time, a note not made yet, open tags closed, spaces kept", () => {
    const { html } = asNote(
      "Two  spaces here.\n\n\n\nFar below.[^1]\n\n[^1]: The note.\n\n- [ ] 09:30 Call\n- [ ] ! 10:00 Ring\n\n[[Nobody wrote this]]\n\n<table><tr><td>cell\n\nAfter.\n",
    );
    // Two spaces stay two: the second does not fold, one character for one.
    expect(html).toContain("Two \u00a0spaces here.");
    // Three blank lines: room beyond the margins, before the block below them.
    expect(html).toMatch(
      /<div class="blank-room" aria-hidden="true" style="height: 36px"><\/div><p[^>]*>Far below/,
    );
    // The footnote where it was written, numbered as its mark; no gathered list.
    expect(html).toMatch(
      /<div[^>]*class="footnote"><span class="footnote-num">1\.<\/span><p[^>]*>The note\.<\/p><\/div>/,
    );
    expect(html).not.toContain("data-footnotes");
    expect(html).not.toContain("aria-describedby");
    // A task's time as a chip, an ! inside it.
    expect(html).toMatch(/<span class="task-time"[^>]*>09:30<\/span> Call/);
    expect(html).toMatch(/<span class="task-time important"[^>]*>10:00<\/span> Ring/);
    // A space after the colon, as the reader takes it (19 December 2026).
    expect(asNote("- [ ] 15: 25 Ring").html).toMatch(
      /<span class="task-time"[^>]*>15: 25<\/span> Ring/,
    );
    // A note not made yet: words that make it, by a key as by a click.
    expect(html).toContain(
      '<span class="link new-note" role="button" tabindex="0" data-new="Nobody wrote this"',
    );
    // A table nothing closes is closed where its block ends, keeping its place in the note.
    expect(html).toMatch(
      /<table data-range="\d+-\d+"><tbody><tr><td>cell<\/td><\/tr><\/tbody><\/table>/,
    );
    expect(html).toMatch(/<p[^>]*>After\.<\/p>/);
  });

  test("room for blank lines before every kind of block (Codex review)", () => {
    const blocks = [
      "> [!note] A callout\n> Words.",
      "```js\nlet a = 1;\n```",
      "<table><tr><td>cell</td></tr></table>",
      "$$\nx^2\n$$",
      "Words.",
      "<details>\n<summary>Title</summary>\n\nBody </details>",
    ];
    for (const b of blocks) {
      // The printout too, which has no render map (Codex's recheck).
      const print = renderNote("x.md", `A paragraph.\n\n\n\n${b}\n`, {
        ...environment(vault),
        asNote: true,
      }).html;
      expect(print, `print: ${b}`).toContain('class="blank-room"');
      expect(print, `print: ${b}`).not.toContain("pompom-");
      const { html } = asNote(`A paragraph.\n\n\n\n${b}\n`);
      expect(html, b).toContain('class="blank-room"');
      // The spacer sits before the block, which keeps its place in the map.
      expect(html, b).toMatch(/class="blank-room"[^>]*><\/div><[a-z]+[^>]*data-range="16-/);
    }
  });

  test("a tag closed among a later paragraph's words is not closed again (Codex review)", () => {
    const { html } = asNote("<details>\n<summary>Title</summary>\n\nBody </details>\n");
    expect(html.match(/<\/details>/g)?.length).toBe(1);
    expect(html).toMatch(/<details[^>]*>[\s\S]*Body[\s\S]*<\/details>/);
  });

  test("a block's tag kept among a paragraph's words is drawn from the render (Codex review)", () => {
    for (const tag of ["div", "p", "center"]) {
      const r = asNote(`Before <${tag}>inside</${tag}> after.\n`);
      const inline = r.blocks?.find((b) => b.kind === "inlineHtml");
      expect(inline?.html, tag).toBe("<span>inside</span>");
    }
  });

  test("not for export, which keeps the gathered footnotes and spaces as HTML folds them", () => {
    const { html } = renderNote(
      "x.md",
      "Two  spaces.[^1]\n\n[^1]: The note.\n",
      environment(vault),
    );
    expect(html).toContain("Two  spaces.");
    expect(html).toContain("data-footnotes");
  });
});

describe("sanitiseHtml: HTML alone, through the notes' allowlist, saying what it took out", () => {
  test("takes out what runs, loads or covers, and names each once", () => {
    const r = sanitiseHtml(
      '<p onclick="x()" style="position:fixed">Hi <b>there</b></p><script>alert(1)</script><script>2</script>' +
        '<iframe src="https://example.com"></iframe><a href="javascript:alert(1)">a</a><img src="p.png" onerror="y()">',
    );
    expect(r.html).toContain("Hi <b>there</b>");
    expect(r.html).not.toMatch(/<script|<iframe|onclick|onerror|javascript:|position:fixed/i);
    expect(r.html).toContain('<img src="p.png">');
    expect(r.dropped.sort()).toEqual(["href", "iframe", "onclick", "onerror", "script", "style"]);
  });

  test("takes out Pompom's own markers and pictures from the web, which showing would fetch", () => {
    const r = sanitiseHtml(
      '<p data-pompom="x" data-task="1">a</p><img src="https://example.com/t.png"><img src="local.png">' +
        '<img src="\\\\example.com/p"><img src="/\\example.com/q"><img src=" //example.com/r">' +
        '<img src="&#1;//example.com/s">',
    );
    expect(r.html).not.toMatch(/data-pompom|data-task|example\.com/);
    // Only the picture inside the vault keeps its address.
    expect(r.html.match(/<img src=/g)).toHaveLength(1);
    expect(r.html).toContain('<img src="local.png">');
    expect(r.dropped.sort()).toEqual(["data-pompom", "data-task", "src (from the web)"]);
  });

  test("leaves what a note may show alone, with nothing named", () => {
    const r = sanitiseHtml(
      "<details><summary>More</summary><p>Inside <code>x</code></p></details>",
    );
    expect(r.html).toBe("<details><summary>More</summary><p>Inside <code>x</code></p></details>");
    expect(r.dropped).toEqual([]);
  });

  test("cleans as a note's render does", () => {
    const html =
      '<div><span onmouseover="z()">words</span><style>p{}</style><form><input name="q"></form></div>';
    const alone = sanitiseHtml(html).html;
    const inNote = renderNote("x.md", `${html}\n`, env).html;
    for (const bad of ["onmouseover", "<style", "<form"]) {
      expect(alone).not.toContain(bad);
      expect(inNote).not.toContain(bad);
    }
    expect(sanitiseHtml(html).dropped.sort()).toEqual(["form", "onmouseover", "style"]);
  });
});

describe("a link reads as its note's name (20 October 2026)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-names-"));
  temps.push(dir);
  const put = (p: string, text: string) => {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), text);
  };
  put("Obsidian_Export/Yunxi.md", "# Yunxi\n");
  put("Yunxi.md", "# Yunxi at the top\n");
  put("Projects/Solo.md", "# Solo\n");
  put("Daily/2026-10-21.md", "## Pompom\n");
  put("Daily/2025-03-02.md", "");
  put("Daily/2026-10-22.md", "Words. ^abc\n");
  const names = new Vault(dir);
  const base = environment(names);
  const dirIdx = new SearchIndex(names, mkdtempSync(join(tmpdir(), "pompom-names-cache-")));
  dirIdx.sync();
  const app: RenderEnvironment = { ...base, sharesName: (p) => dirIdx.resolver().sharesName(p) };
  const html = (text: string, e = app) => renderNote("Here.md", text, e).html;
  test("without its folder; a daily note as its day, with the year when it is not this one", () => {
    expect(html("[[Projects/Solo]]")).toContain(">Solo</a>");
    const year = new Date().getFullYear();
    expect(html("[[Daily/2026-10-21]]")).toContain(
      year === 2026 ? ">Wed 21 Oct</a>" : ">Wed 21 Oct 2026</a>",
    );
    expect(html("[[Daily/2025-03-02]]")).toContain(">Sun 2 Mar 2025</a>");
    // Words of its own read as written; a heading after its note, a daily note's after its day.
    expect(html("[[Daily/2026-10-21|the vet]]")).toContain(">the vet</a>");
    expect(html("[[Projects/Solo#Plan]]")).toContain("Solo › Plan");
    expect(html("[[Daily/2026-10-21#Pompom]]")).toMatch(/>Wed 21 Oct( 2026)? › Pompom<\/a>/);
    // A heading not there (yet) still reads after the day: the day is the note's name.
    expect(html("[[Daily/2026-10-21#Later]]")).toMatch(/>Wed 21 Oct( 2026)? › Later</);
    // A block of a daily note reads as its day; a day that does not exist, as written.
    expect(html("[[Daily/2026-10-22#^abc]]")).toMatch(/>Thu 22 Oct( 2026)?<\/a>/);
    expect(html("[[Daily/2026-02-31]]")).toContain(">2026-02-31<");
    // A path that climbs out names no note: it reads as written.
    expect(html("[[../../../README]]")).toContain("../../../README");
    expect(html("[[Projects/]]")).toContain("Projects/");
  });
  test("with its folder, quietly, only when another note has the same name, and only in the app", () => {
    expect(html("[[Obsidian_Export/Yunxi]]")).toContain(
      'Yunxi</a><span class="link-folder">\u00a0·\u00a0Obsidian_Export</span>',
    );
    expect(html("[[Projects/Solo]]")).not.toContain("link-folder");
    // A page that leaves Pompom says nothing of other notes.
    expect(html("[[Obsidian_Export/Yunxi]]", base)).not.toContain("link-folder");
    const links = renderNote("Here.md", "[[Obsidian_Export/Yunxi]]", {
      ...app,
      editable: true,
    }).links;
    expect(links?.[0]?.folder).toBe("Obsidian_Export");
  });
});

describe("an Echoes from your daily notes section with months folded in the editor", () => {
  const day = "A passage from the day. ^p1\n";
  const envOf = (days?: { now: string; open: string[] }): RenderEnvironment => ({
    resolve: (l) =>
      ({ ...l, to: "Daily/2026-08-05.md", status: "ok" }) as ReturnType<
        RenderEnvironment["resolve"]
      >,
    read: (p) => (p === "Daily/2026-08-05.md" ? day : undefined),
    noteHref: (p, f) => `/note/${encodeURIComponent(p)}${f ? `#${f}` : ""}`,
    fileHref: (p) => `/file/${encodeURIComponent(p)}`,
    tagHref: (t) => `/tag/${encodeURIComponent(t)}`,
    mermaid: "browser",
    editable: true,
    ...(days ? { days } : {}),
  });
  const NOTE = [
    "---",
    "days_section: Echoes from your daily notes",
    "---",
    "",
    "# Gripper",
    "",
    "## Echoes from your daily notes",
    "",
    "### Wednesday, 5 August 2026",
    "",
    "![[Daily/2026-08-05#^p1]]",
    "",
    "### Saturday, 5 September 2026",
    "",
    "![[Daily/2026-08-05#^p1]]",
    "",
    "### Monday, 5 October 2026",
    "",
    "![[Daily/2026-08-05#^p1]]",
    "",
  ].join("\n");
  const embeds = (html: string) => html.match(/class="embed /g)?.length ?? 0;

  test("draws the section's heading Echoes and each day once, short; the file keeps the words (9b items 2, 5)", () => {
    const html = renderNote("Gripper.md", NOTE, envOf()).html;
    const year = new Date().getFullYear() === 2026 ? "" : " 2026";
    expect(html).toMatch(/<h2[^>]*class="days-heading"[^>]*>Echoes<\/h2>/);
    expect(html).toMatch(new RegExp(`<h3[^>]*class="days-heading"[^>]*>Wed 5 Aug${year}</h3>`));
    expect(html).toMatch(new RegExp(`<h3[^>]*class="days-heading"[^>]*>Mon 5 Oct${year}</h3>`));
    expect(html).not.toContain("Echoes from your daily notes</h2>");
    // Never "Today": a print is read later.
    expect(shortDayHeading("Saturday, 21 November 2099")).toBe("Sat 21 Nov 2099");
    expect(shortDayHeading("Notes of 21 November 2026")).toBeUndefined();
  });

  test("leaves out the entries of months before this one that are not open, and draws the rest", () => {
    expect(embeds(renderNote("Gripper.md", NOTE, envOf()).html)).toBe(3);
    const days = { now: "2026-10", open: ["2026-09"] };
    const lazy = renderNote("Gripper.md", NOTE, envOf(days));
    expect(embeds(lazy.html)).toBe(2);
    expect(days).toMatchObject({ leftOut: 1 });
    // The entry's block is not in the map: it shows its source until its month opens.
    const at = NOTE.indexOf("![[Daily/2026-08-05#^p1]]");
    expect(lazy.blocks?.some((b) => b.from <= at && b.to > at)).toBe(false);
    // Its date heading stays, so a link to it still lands (and opens the month).
    expect(lazy.blocks?.some((b) => b.kind === "heading" && b.text?.includes("5 Aug"))).toBe(true);
  });

  test("a heading of the user's own that ends in a date starts no month: what is under it is drawn", () => {
    const mine = NOTE.replace("### Wednesday, 5 August 2026", "### My review on 5 August 2026");
    expect(embeds(renderNote("Gripper.md", mine, envOf({ now: "2026-11", open: [] })).html)).toBe(
      1,
    );
  });

  test("keeps a definition written in a folded month, which text elsewhere uses", () => {
    const text = NOTE.replace(
      "# Gripper\n",
      "# Gripper\n\nSee [the maker][m] and a note.[^f]\n",
    ).replace(
      "### Saturday, 5 September 2026",
      "[m]: https://example.com\n\n[^f]: The footnote.\n\n### Saturday, 5 September 2026",
    );
    const withEmbed = text
      .replace("a note.[^f]", "a note.[^f] And more.[^g]")
      .replace(
        "### Saturday, 5 September 2026",
        "[^g]: Footnote words ![[Daily/2026-08-05#^p1]]\n\n### Saturday, 5 September 2026",
      );
    const html = renderNote("Gripper.md", withEmbed, envOf({ now: "2026-10", open: [] })).html;
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("The footnote.");
    // A footnote's text stays even when it embeds a passage.
    expect(html).toContain("Footnote words");
  });

  test("leaves out nothing the editor would not fold: properties or a heading it reads otherwise", () => {
    const days = () => ({ now: "2026-10", open: [] as string[] });
    // A comment after the property: the editor does not take the section for Pompom's.
    const commented = NOTE.replace(
      "days_section: Echoes from your daily notes",
      "days_section: Echoes from your daily notes # filed",
    );
    expect(embeds(renderNote("Gripper.md", commented, envOf(days())).html)).toBe(3);
    // A date heading in bold: the editor finds no month in it, so nothing under it folds.
    const bold = NOTE.replace("### Wednesday, 5 August 2026", "### **Wednesday, 5 August 2026**");
    expect(embeds(renderNote("Gripper.md", bold, envOf(days())).html)).toBe(2);
  });

  test("leaves out nothing in a note that does not own its section", () => {
    const html = renderNote(
      "Gripper.md",
      NOTE.replace("days_section: Echoes from your daily notes", "kind: note"),
      envOf({ now: "2026-10", open: [] }),
    ).html;
    expect(embeds(html)).toBe(3);
  });
});

describe("an embedded list item", () => {
  // A small environment of its own: the day embedded, resolved by name.
  const day = "1. first step\n2. second step of the plan ^two\n- a bullet item ^bul\n";
  const envOf = (): RenderEnvironment => ({
    resolve: (l) =>
      ({ ...l, to: "Daily/2026-10-10.md", status: "ok" }) as ReturnType<
        RenderEnvironment["resolve"]
      >,
    read: (p) => (p === "Daily/2026-10-10.md" ? day : undefined),
    noteHref: (p, f) => `/note/${encodeURIComponent(p)}${f ? `#${f}` : ""}`,
    fileHref: (p) => `/file/${encodeURIComponent(p)}`,
    tagHref: (t) => `/tag/${encodeURIComponent(t)}`,
    mermaid: "browser",
  });

  test("a filed passage is drawn with its day beneath, and says so when it is gone from the day", () => {
    const html = renderNote(
      "Topic.md",
      "![[Daily/2026-10-10#^two]]\n\n![[Daily/2026-10-10#^gone]]\n",
      envOf(),
    ).html;
    expect(html).toContain('class="embed embed-day"');
    // The day is said once, in the section's heading: the caption only opens it, its full date in
    // its title (the review of the section, 9b item 2).
    expect(html).toMatch(
      /<p class="embed-day-caption"><a [^>]*title="Saturday 10 October( 2026)?"[^>]*>Edit in that day<\/a><\/p>/,
    );
    expect(html).not.toContain("Saturday's note");
    expect(html).toContain("No longer in that day's note");
  });

  test("a link to the page's own note inside its echo is drawn as its words (9b item 4)", () => {
    const env: RenderEnvironment = {
      ...envOf(),
      resolve: (l) =>
        ({
          ...l,
          to: l.target === "Daily/2026-10-10" ? "Daily/2026-10-10.md" : `${l.target}.md`,
          status: "ok",
        }) as ReturnType<RenderEnvironment["resolve"]>,
      read: (p) =>
        p === "Daily/2026-10-10.md" ? "Back to [[Topic]] and on to [[Other]]. ^own\n" : undefined,
    };
    const html = renderNote("Topic.md", "![[Daily/2026-10-10#^own]]\n", env).html;
    expect(html).toContain('<span class="self-link">Topic</span>');
    expect(html).not.toMatch(/<a [^>]*data-path="Topic.md"/);
    // A link to another note in the same echo stays a link.
    expect(html).toMatch(/<a [^>]*data-path="Other.md"/);
  });

  test("keeps its own number when it is numbered, and stays a bullet when not", () => {
    const html = renderNote(
      "Topic.md",
      "![[Daily/2026-10-10#^two]]\n\n![[Daily/2026-10-10#^bul]]\n",
      envOf(),
    ).html;
    expect(html).toMatch(/<ol start="2">\s*<li[^>]*>/);
    expect(html).toContain("second step of the plan");
    expect(html).toMatch(/<ul>\s*<li[^>]*>[\s\S]*a bullet item/);
  });
});

// Smallest cases found by the random notes of sanitiser.random.test.ts, recorded in a private
// test report. Each failed before its fix.
describe("found by random testing", () => {
  const asNote = (text: string) =>
    renderNote("x.md", text, { ...environment(vault), editable: true, asNote: true });
  test("sanitiseHtml takes out an action, which the allowlist keeps unchecked on any element", () => {
    const r = sanitiseHtml('<a action="javascript:alert(1)">bad</a>');
    expect(r.html).toBe("<a>bad</a>");
    expect(r.dropped).toEqual(["action"]);
  });
  test("sanitiseHtml takes out a link to another app, as a note's render does", () => {
    const r = sanitiseHtml(
      '<a href="xmpp:someone@example.com">x</a><a href="irc://example.com">i</a>',
    );
    expect(r.html).toBe("<a>x</a><a>i</a>");
    expect(r.dropped).toEqual(["href"]);
  });
  test("a note's own data-important, data-kind and data-index do not come out", () => {
    const { html } = asNote('<span data-important="" data-kind="tag" data-index="0">marked</span>');
    expect(html).toContain("<span>marked</span>");
    // Pompom's own ! on a task's time still shows.
    expect(asNote("- [ ] ! 10:00 Ring").html).toContain('class="task-time important"');
  });
  test("a done task's time is a chip too, marked done, as the note shows it (13 November 2026); a note's own data-kind cannot make one", () => {
    expect(asNote("- [x] 20:00 Green bin").html).toMatch(
      /<span class="task-time done"[^>]*>20:00<\/span> Green bin/,
    );
    expect(asNote("- [x] ! 10:00 Ring").html).toContain('class="task-time important done"');
    expect(asNote("- [ ] 09:30 Call").html).toMatch(/<span class="task-time"[^>]*>09:30<\/span>/);
    expect(asNote("Not a task 20:00").html).not.toContain("task-time");
    expect(asNote('<span data-kind="doneTime" data-index="0">x</span>').html).toContain(
      "<span>x</span>",
    );
  });
  test("a section the note wrote with data-footnotes keeps its words where footnotes are drawn in place", () => {
    expect(asNote('<section data-footnotes="">kept words</section>').html).toContain("kept words");
  });
  test("a tag left open before footnotes does not bring the gathered list back", () => {
    const { html } = asNote("<i>open\n\nText[^f]\n\n[^f]: The note\n");
    expect(html.match(/The note/g)).toHaveLength(1);
    expect(html).not.toContain("data-footnotes");
  });
  test("words after a <body> the parser ignores stay in the HTML block the editor draws", () => {
    const { blocks } = asNote(
      '<script>x</script>\n\n<body onclick="x()">h words</body> <b>b</b>\n',
    );
    expect(blocks?.find((b) => b.kind === "html" && b.from > 0)?.html).toContain("h words");
  });
  test("a loose list item's block id is on the item alone", () => {
    const { html } = asNote("- one ^a1\n\n- two ^a2\n");
    expect(html.match(/id="b-a1"/g)).toHaveLength(1);
  });
  test("a block id just below a table is the table's id, not a row (13 November 2026)", () => {
    for (const text of [
      "| A | B |\n| - | - |\n| x | y |\n^tab1\n\nAfter\n",
      "> | A | B |\n> | - | - |\n> | x | y |\n> ^tab1\n",
    ]) {
      const { html, blocks } = asNote(text);
      expect(html).not.toContain("^tab1");
      expect(html.match(/<tr\b/g)).toHaveLength(2);
      expect(html.match(/id="b-tab1"/g)).toHaveLength(1);
      const table = blocks?.find((b) => b.kind === "table");
      expect(text.slice(table?.from, table?.to).endsWith("| x | y |")).toBe(true);
    }
    // After a blank line too, the table keeps its rows (it was drawn as a div of loose words).
    const apart = asNote("| A | B |\n| - | - |\n| x | y |\n\n^tab2\n").html;
    expect(apart.match(/<tr\b/g)).toHaveLength(2);
    expect(apart).toMatch(/<table[^>]*id="b-tab2"/);
    // In a cell, with pipes, it is a cell's words.
    expect(asNote("| A |\n| - |\n| ^b2 |\n").html).toMatch(/<td[^>]*>\^b2<\/td>/);
  });
});

describe("Chinese inside emphasis (25 November 2026, docs/decisions.md, a-zh-system-font)", () => {
  const draw = (text: string) =>
    renderNote("Em.md", text, { ...env, editable: true, asNote: true, emoji: true }).html;
  test("each run of Chinese in an em is its own span.zh-em; English beside it is left to the italic", () => {
    const html = draw("Before *重要的事情，and English 再说一次* after 中文.\n");
    expect(html).toContain(
      '<em><span class="zh-em">重要的事情，</span>and English <span class="zh-em">再说一次</span></em>',
    );
    // Outside emphasis, Chinese is left as it was.
    expect(html).toContain("after 中文.");
    expect(html.match(/zh-em/g)).toHaveLength(2);
  });
  test("in bold emphasis, underscores and an emoji's company too, never in code, bold alone or plain words", () => {
    const html = draw("***加粗斜体*** and _下划线_ and **只是粗体** and `*代码*` and *好的👍*\n");
    expect(html).toContain('<span class="zh-em">加粗斜体</span>');
    expect(html).toContain('<em><span class="zh-em">下划线</span></em>');
    expect(html).toContain("<strong>只是粗体</strong>");
    expect(html).toContain("<code>*代码*</code>");
    expect(html).toContain(
      '<em><span class="zh-em">好的</span><span class="pp-emoji">👍</span></em>',
    );
    expect(html.match(/class="zh-em"/g)).toHaveLength(3);
    // Code inside emphasis keeps its Chinese as code, as the editor does (Claude review).
    expect(draw("*看 `代码中文` 这里*\n")).toContain(
      '<em><span class="zh-em">看</span> <code>代码中文</code> <span class="zh-em">这里</span></em>',
    );
  });
});

describe("emoji (docs/emoji-plan.md, section 5)", () => {
  const draw = (text: string, emoji = true) =>
    renderNote("Emoji.md", text, { ...env, editable: true, asNote: true, emoji }).html;
  test("each emoji sequence is in its own span, with the words around it as they were", () => {
    const html = draw("Launch 🚀 today, 好的👍🏽 and 👨‍👩‍👧 with 🇬🇧.\n");
    expect(html.match(/<span class="pp-emoji">/g)).toHaveLength(4);
    expect(html).toContain(
      'Launch <span class="pp-emoji">🚀</span> today, 好的<span class="pp-emoji">👍🏽</span> and',
    );
    expect(html).toContain('<span class="pp-emoji">👨‍👩‍👧</span>');
    expect(html).toContain('<span class="pp-emoji">🇬🇧</span>');
  });
  test("in headings, lists, tables and callouts too, never in code or maths", () => {
    const html = draw(
      "## Plans 🎉\n\n- item ✅\n\n| a | b |\n| - | - |\n| 🍎 | x |\n\n> [!note] Note 💡\n> body 🌱\n\n`code 🚀` and\n\n```\nfenced 🚀\n```\n",
    );
    expect(html.match(/class="pp-emoji"/g)).toHaveLength(5);
    expect(html).not.toMatch(/<code>[^<]*<span class="pp-emoji">/);
    expect(html).toContain("code 🚀");
    expect(html).toContain("fenced 🚀");
  });
  test("a lone ❤ written without the selector is text; ❤️ with it is the emoji; © stays text", () => {
    const html = draw("love ❤ and ❤️, © 2026\n");
    expect(html.match(/class="pp-emoji"/g)).toHaveLength(1);
    expect(html).toContain('<span class="pp-emoji">❤️</span>');
    expect(html).toContain("love ❤ and");
  });
  test("with the piece off nothing is wrapped", () => {
    expect(draw("Launch 🚀\n", false)).not.toContain("pp-emoji");
  });
});
