import { parseHTML } from "linkedom";
import type { Nodes } from "mdast";
import { describe, expect, test } from "vitest";
import { parseNote, textOf } from "../markdown/parse.ts";
import { renderNote } from "../render/render.ts";
import { plainText, writeArticle } from "./article.ts";

const base = "https://example.com/articles/page";
const htmlText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const read = (html: string) => {
  const article = writeArticle(html, base);
  const note = parseNote("Article.md", article.markdown);
  expect(note.propertyError).toBeUndefined();
  expect(note.tagsComplete).toBe(true);
  expect(note.properties).toEqual({});
  expect(note.tasks).toEqual([]);
  expect(note.tags).toEqual([]);
  expect(note.blockIds).toEqual([]);
  for (const n of all(note.tree)) {
    expect([
      "html",
      "yaml",
      "wikiLink",
      "tag",
      "footnoteDefinition",
      "footnoteReference",
      "math",
      "inlineMath",
    ]).not.toContain(n.type);
    expect(n.data?.callout).toBeUndefined();
  }
  expect(article.markdown).toMatch(/\n$/);
  expect(article.markdown).not.toMatch(/\n\n$/);
  return { ...article, note };
};

function all(node: Nodes): Nodes[] {
  return [node, ...("children" in node ? node.children.flatMap((n) => all(n as Nodes)) : [])];
}

function rendered(markdown: string) {
  const result = renderNote("Article.md", markdown, {
    resolve: () => ({ status: "broken" }),
    read: () => undefined,
    noteHref: (path) => path,
    fileHref: (path) => path,
    tagHref: (tag) => tag,
    mermaid: "code",
  });
  return parseHTML(`<html><body>${result.html}</body></html>`).document.body;
}

describe("the article writer", () => {
  test("keeps adjacent and repeated emphasis without introducing stars", () => {
    const { markdown, note } = read(
      "<p><em>one</em><i>two</i> <strong>a</strong><b>b</b> <em><em>nested</em></em></p>",
    );
    expect(textOf(note.tree)).toBe("onetwo ab nested");
    expect(rendered(markdown).querySelectorAll("em")).toHaveLength(2);
    expect(rendered(markdown).querySelectorAll("strong")).toHaveLength(1);
  });

  test("keeps emphasis on punctuation between words", () => {
    const { markdown, note } = read("<p>a<em>!</em>b and 中<strong>！</strong>文</p>");
    expect(textOf(note.tree)).toBe("a!b and 中！文");
    expect(rendered(markdown).querySelector("em")?.textContent).toBe("!");
    expect(rendered(markdown).querySelector("strong")?.textContent).toBe("！");
  });

  test("keeps formatting boundaries through plain inline wrappers", () => {
    const { markdown, note } = read(
      "<p><em>a</em><span>x<em>b</em></span><em>c</em> <span><strong>d</strong> y <strong>e</strong></span><b>f</b></p>",
    );
    expect(textOf(note.tree)).toBe("axbc d y ef");
    expect([...rendered(markdown).querySelectorAll("em")].map((n) => n.textContent)).toEqual([
      "a",
      "bc",
    ]);
    expect([...rendered(markdown).querySelectorAll("strong")].map((n) => n.textContent)).toEqual([
      "d",
      "ef",
    ]);
  });

  test("keeps address entities literal and never writes an unescaped wikilink in a destination", () => {
    const { markdown, note } = read(
      '<p><a href="/x?q=&amp;amp;&amp;copy;">Entities</a> <a href="/[[Private/x]]">Brackets</a></p>',
    );
    expect(
      all(note.tree)
        .filter((n) => n.type === "link")
        .map((n) => n.url),
    ).toEqual(["https://example.com/x?q=&amp;&copy;", "https://example.com/%5B%5BPrivate/x]]"]);
    expect(markdown).not.toContain("[[");
  });

  test("escapes each hard-broken line, including front matter and setext headings", () => {
    const { note } = read(
      "<p>---<br>title: outside<br>---</p><p>text<br>===<br>- [ ] task<br>&gt; [!note] text<br>    code</p>",
    );
    expect(note.tree.children.map((n) => n.type)).toEqual(["paragraph", "paragraph"]);
    expect(note.tree.children.map(textOf)).toEqual([
      "---\ntitle: outside\n---",
      "text\n===\n- [ ] task\n> [!note] text\ncode",
    ]);
  });

  test("keeps code spacing beside collapsed prose and safely escapes a pipe in a link address", () => {
    const { note } = read(
      '<p>A <span>  B </span> <code>  spaced  </code> C</p><table><tr><th>Link</th></tr><tr><td><a href="/a|b">A | B</a></td></tr></table>',
    );
    expect(textOf(note.tree.children[0] as Nodes)).toBe("A B  spaced  C");
    const link = all(note.tree).find((n) => n.type === "link");
    expect(link).toMatchObject({ type: "link", url: "https://example.com/a%7Cb" });
  });
  test.each([
    "---",
    "---\ntitle: outside\n---",
    "- [ ] item",
    "+ item",
    "* item",
    "1. item",
    "2) item",
    "> text",
    "> [!note] a callout",
    "# Heading",
    "| a | b |",
    "===",
    "***",
    "___",
    "[[link]] and ![[Private/x.md]]",
    "#tag and （#中文）",
    "words ^block-id",
    "^alone",
    "[^footnote] and [^footnote]: outside",
    "<b>raw HTML</b>",
    "$x$ and $$y$$",
    "%%comment%% and ==highlight== and ~~deleted~~",
    "\\ * _ ` [ ] < > # | ~ = $ % ^ ! &copy;",
    "中文，完整的标点。English mixed：[[链接]]！",
    "[label](https://outside.example) and ![image](file.png)",
    "https://outside.example/path and www.example.com and mail@example.com",
  ])("keeps text literal: %s", (text) => {
    const { markdown, note } = read(`<p>${htmlText(text)}</p>`);
    expect(note.tree.children.map((n) => n.type)).toEqual(["paragraph"]);
    expect(
      all(note.tree)
        .filter((n) => n.type !== "root" && n.type !== "paragraph")
        .every((n) => n.type === "text"),
    ).toBe(true);
    expect(textOf(note.tree.children[0] as Nodes)).toBe(text.replaceAll("\n", " "));
    expect(note.links).toEqual([]);
    const body = rendered(markdown);
    expect(body.querySelector("input, a, mark, del, script, iframe, .callout, .katex")).toBeNull();
    expect(body.textContent).toBe(text.replaceAll("\n", " "));
  });

  test("leaves ordinary punctuation as it is, so the note reads as plain words", () => {
    const { markdown } = read(
      "<p>It's a dog, he said (quietly); then: “run!” 1.5 kg - well-known. 中文，标点。</p><p>3. Third</p>",
    );
    expect(markdown).toBe(
      "It's a dog, he said (quietly); then: “run\\!” 1.5 kg - well-known. 中文，标点。\n\n3\\. Third\n",
    );
  });

  test("keeps headings, inline formatting and hard breaks", () => {
    const { note } = read(
      "<h1>Page heading</h1><h2>Second</h2><h3>Third</h3><h4>Fourth</h4><h5>Fifth</h5><h6>Sixth</h6><p>Hello <em>gentle <strong>world</strong></em>, <i>中文</i> <b>bold</b>.<br>Next line.</p><hr>",
    );
    expect(note.headings.map((h) => h.level)).toEqual([2, 2, 3, 4, 5, 6]);
    const p = note.tree.children[6];
    expect(p?.type).toBe("paragraph");
    expect(textOf(p as Nodes)).toBe("Hello gentle world, 中文 bold.\nNext line.");
    expect(all(p as Nodes).map((n) => n.type)).toEqual([
      "paragraph",
      "text",
      "emphasis",
      "text",
      "strong",
      "text",
      "text",
      "emphasis",
      "text",
      "text",
      "strong",
      "text",
      "text",
      "break",
      "text",
    ]);
    expect(note.tree.children.at(-1)?.type).toBe("thematicBreak");
  });

  test("collapses browser whitespace across inline nodes, trims indent and writes unknown blocks as paragraphs", () => {
    const { markdown, note } = read(
      "<article>  Intro <span>  words\n 中文。</span><div>    - literal<br>   1. literal</div><section><p>Next</p></section><p>A&nbsp;B</p></article>",
    );
    expect(note.tree.children.map((n) => n.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
    ]);
    expect(note.tree.children.map((n) => textOf(n))).toEqual([
      "Intro words 中文。",
      "- literal\n1. literal",
      "Next",
      "A\u00a0B",
    ]);
    expect(markdown).not.toMatch(/[ \t]+$/m);
  });

  test("a page nested far deeper than any real one keeps its words, not every level's marks (25 December 2026)", () => {
    for (const [open, close] of [
      ["<ul><li>aaa bbb", "</li></ul>"],
      ["<ol><li>aaa bbb", "</li></ol>"],
      ["<blockquote><p>aaa bbb</p>", "</blockquote>"],
    ] as const) {
      const html = `${open.repeat(1000)}${close.repeat(1000)}`;
      const { markdown } = writeArticle(html, "https://example.com/", "m");
      expect(markdown.match(/aaa bbb/g)).toHaveLength(1000);
      expect(markdown.length).toBeLessThan(10 * html.length);
    }
    // Twenty deep is still written as it is.
    const twenty = `${"<ul><li>a".repeat(20)}${"</li></ul>".repeat(20)}`;
    expect(writeArticle(twenty, "https://example.com/", "m").markdown).toContain(
      `${"  ".repeat(19)}- a`,
    );
  });

  test("a table that would come to millions of cells is written as its words (25 December 2026)", () => {
    const html = `<table><tr>${"<td>w".repeat(2000)}</tr>${"<tr><td>n".repeat(2000)}</table>`;
    const { markdown } = writeArticle(html, "https://example.com/", "m");
    expect(markdown.length).toBeLessThan(2 * html.length);
    expect(markdown.match(/w/g)).toHaveLength(2000);
    expect(markdown.match(/n/g)).toHaveLength(2000);
  });

  test("keeps nested lists, their numbers, paragraphs and real quotes without tasks or callouts", () => {
    const { markdown, note } = read(
      '<ol start="4"><li>First<ul><li>[ ] literal</li><li>中文<ol start="9"><li>Deep</li></ol></li></ul><p>More</p></li><li value="7">Last</li></ol><blockquote><p>[!note] ordinary quotation</p><blockquote><p>Nested</p></blockquote></blockquote>',
    );
    expect(note.tree.children.map((n) => n.type)).toEqual(["list", "blockquote"]);
    const lists = all(note.tree).filter((n) => n.type === "list");
    expect(lists.map((n) => [n.ordered, n.start, n.children.length])).toEqual([
      [true, 4, 2],
      [false, null, 2],
      [true, 9, 1],
    ]);
    expect(markdown).toContain("7. Last");
    expect(all(note.tree).filter((n) => n.type === "blockquote")).toHaveLength(2);
    expect(rendered(markdown).querySelectorAll("input, .callout")).toHaveLength(0);
  });

  test("fences code around backticks and accepts only short language names", () => {
    const code = "  const x = `value`;\n```\n[[Private/x]] #tag $x$ <script>\n";
    const { markdown, note } = read(
      `<pre><code class="other language-ts">${htmlText(code)}</code></pre><pre class="language-c++">ok</pre><pre><code class="language-evil!">plain</code></pre><pre class="language-abcdefghijklmnopqrstu">long</pre><p><code>\`a\`\`b\`</code> and <code> padded </code></p>`,
    );
    expect(markdown).toContain("````ts\n");
    expect(
      note.tree.children.slice(0, 4).map((n) => (n.type === "code" ? [n.lang, n.value] : n.type)),
    ).toEqual([
      ["ts", code.slice(0, -1)],
      ["c++", "ok"],
      [null, "plain"],
      [null, "long"],
    ]);
    expect(
      all(note.tree)
        .filter((n) => n.type === "inlineCode")
        .map((n) => n.value),
    ).toEqual(["`a``b`", " padded "]);
  });

  test("writes simple tables with literal pipes and inline formatting", () => {
    const { markdown, note } = read(
      "<table><thead><tr><th>Name</th><th>A | B</th></tr></thead><tbody><tr><td><strong>中文</strong></td><td><code>a|b</code><br>[[link]]</td></tr></tbody></table>",
    );
    expect(note.tree.children.map((n) => n.type)).toEqual(["table"]);
    const table = note.tree.children[0];
    expect(table?.type === "table" && table.children.map((r) => r.children.map(textOf))).toEqual([
      ["Name", "A | B"],
      ["中文", "a|b [[link]]"],
    ]);
    expect(rendered(markdown).querySelectorAll("th, td")).toHaveLength(4);
  });

  test("keeps only resolved http and https links, with safe destinations", () => {
    const { note } = read(
      '<p><a href="../other">Relative</a> <a href="http://example.org/">HTTP</a> <a href="/a b&gt;c&lt;d?q=&quot;x&quot;">Odd</a> <a href="javascript:alert(1)">Bad</a> <a href="data:text/html,bad">Data</a> <a href="file:///tmp/x">File</a> <a>No address</a></p>',
    );
    expect(
      all(note.tree)
        .filter((n) => n.type === "link")
        .map((n) => n.url),
    ).toEqual([
      "https://example.com/other",
      "http://example.org/",
      "https://example.com/a%20b%3Ec%3Cd?q=%22x%22",
    ]);
    expect(textOf(note.tree)).toBe("Relative HTTP Odd Bad Data File No address");
  });

  test("puts pictures on their own lines with escaped alt text and keeps captions", () => {
    const { pictures, markdown, note } = read(
      '<p>Before<img src="/one.png" alt="[[x]] #tag | ^id">After</p><figure><img src="two.jpg" alt="中文 &amp; words"><figcaption>A <em>caption</em></figcaption></figure><img src="data:image/png;base64,bad"><img src="javascript:bad"><img>',
    );
    expect(pictures).toEqual([
      { src: "https://example.com/one.png", alt: "[[x]] #tag | ^id" },
      { src: "https://example.com/articles/two.jpg", alt: "中文 & words" },
    ]);
    expect(
      all(note.tree)
        .filter((n) => n.type === "image")
        .map((n) => [n.url, n.alt]),
    ).toEqual([
      ["pompom-picture:0", "[[x]] #tag | ^id"],
      ["pompom-picture:1", "中文 & words"],
    ]);
    expect(markdown.split("\n").filter((line) => line.startsWith("!["))).toHaveLength(2);
    expect(note.tree.children.map(textOf)).toEqual(["Before", "", "After", "", "A caption"]);
  });

  test("keeps table pictures as separate placeholders and empty items without trailing spaces", () => {
    const { markdown, note, pictures } = read(
      '<table><tr><th>Picture</th></tr><tr><td><img src="/cell.png" alt="A | B"></td></tr></table><ul><li></li><li>Words</li></ul>',
    );
    expect(pictures).toEqual([{ src: "https://example.com/cell.png", alt: "A | B" }]);
    expect(note.tree.children.map((n) => n.type)).toEqual(["table", "paragraph", "list"]);
    expect(markdown.split("\n").filter((line) => line.startsWith("!["))).toHaveLength(1);
    expect(markdown).not.toMatch(/[ \t]+$/m);
  });

  test("leaves no hostile HTML, attributes or element contents behind", () => {
    const { markdown, pictures, note } = read(
      '<html><head><title>HIDDEN_TITLE</title><base href="https://wrong.example/"></head><body><p onclick="HIDDEN_HANDLER">Safe<script>HIDDEN_SCRIPT</script><style>HIDDEN_STYLE</style><iframe src="https://wrong.example/">HIDDEN_FRAME</iframe><form>HIDDEN_FORM<input value="HIDDEN_INPUT"></form><svg><text>HIDDEN_SVG</text></svg><object>HIDDEN_OBJECT</object><template>HIDDEN_TEMPLATE</template><!-- HIDDEN_COMMENT --></p><a href="/ok" onmouseover="HIDDEN_EVENT">Link</a></body></html>',
    );
    expect(markdown).not.toContain("HIDDEN");
    expect(markdown).not.toContain("wrong.example");
    expect(pictures).toEqual([]);
    expect(note.tree.children.map(textOf)).toEqual(["Safe", "Link"]);
    expect(
      rendered(markdown).querySelector(
        "script, style, iframe, form, svg, object, [onclick], [onmouseover]",
      ),
    ).toBeNull();
  });

  test("returns one newline for an empty or wholly discarded body", () => {
    expect(read("").markdown).toBe("\n");
    expect(read("<script>bad</script>").markdown).toBe("\n");
  });

  test("the plain text holds a picture's alt words, on a line of their own", () => {
    // The words after an address that Chinese punctuation ends are the article's.
    for (const end of "，。（")
      expect(plainText(`<p>登录 https://example.com/c${end}密码：hunter2abc</p>`)).toBe(
        `登录  ${end}密码：hunter2abc\n`,
      );
    const text = plainText('<p>Hello</p><img src="a.png" alt="password: hunter2!"><p>End</p>');
    expect(text).toContain("password: hunter2!\n");
    expect(text).not.toContain("a.png");
  });

  test("a picture's widest fitting copy is chosen over its small src (Substack's shape)", () => {
    const u = (w: number) =>
      `https://cdn.example/image/fetch/w_${w},c_limit,f_webp,q_auto/https%3A%2F%2Fx%2Fp.jpg`;
    const html = `<picture><source type="image/avif" srcset="${u(9000)} 9000w"><source type="image/webp" srcset="${u(424)} 424w, ${u(848)} 848w, ${u(1456)} 1456w, ${u(5000)} 5000w"><img src="${u(424)}" alt="A"></picture>`;
    expect(read(html).pictures).toEqual([{ src: u(1456), alt: "A" }]);
    // Its own srcset, a density list, a lazy-loading attribute, and a plain src when nothing else.
    expect(
      read('<img src="/s.jpg" srcset="/m.jpg 600w, /l.jpg 1200w" alt="">').pictures[0]?.src,
    ).toBe("https://example.com/l.jpg");
    expect(read('<img src="/s.jpg" srcset="/a.jpg, /b.jpg 2x" alt="">').pictures[0]?.src).toBe(
      "https://example.com/b.jpg",
    );
    expect(read('<img src="/blur.jpg" data-src="/full.jpg" alt="">').pictures[0]?.src).toBe(
      "https://example.com/full.jpg",
    );
    expect(read('<img src="/only.jpg" alt="">').pictures[0]?.src).toBe(
      "https://example.com/only.jpg",
    );
    // Every candidate past the width limit: the narrowest of them.
    expect(
      read('<img src="/s.jpg" srcset="/a.jpg 4000w, /b.jpg 3000w" alt="">').pictures[0]?.src,
    ).toBe("https://example.com/b.jpg");
  });
});

test("a page's repeat marker is kept as words, without a series id (rule 9)", () => {
  const { markdown } = writeArticle(
    "<ul><li>[ ] Pay me [[Daily/2026-11-02]] 🔁 every Monday · k7q2xd · 2026-11-02</li></ul><p>🔁 每月1日 · p8w4tc · 2026-12-01</p>",
    base,
  );
  expect(markdown).toContain("every Monday");
  expect(markdown).toContain("每月1日");
  expect(markdown).not.toMatch(/k7q2xd|p8w4tc/);
});
