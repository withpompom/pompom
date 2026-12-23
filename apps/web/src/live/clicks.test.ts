import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { type Hit, kindOfAddress, pictureSource, rewrite, webAddress } from "./clicks.ts";

const link = (url: string, title = ""): Hit => ({
  kind: "link",
  from: 0,
  to: 0,
  text: "t",
  url,
  title,
});
const wiki: Hit = { kind: "wikilink", from: 0, to: 0, embed: false, target: "a", shown: "" };

describe("the kinds of address", () => {
  it("opens web, mail and note links, and never any other kind", () => {
    expect(kindOfAddress("https://example.com/x")).toBe("web");
    expect(kindOfAddress("HTTP://example.com")).toBe("web");
    expect(kindOfAddress("mailto:a@b.c")).toBe("web");
    expect(kindOfAddress("www.example.com")).toBe("web");
    expect(kindOfAddress("Other%20note.md")).toBe("note");
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:x",
      "data:text/html,hi",
      "file:///etc",
      "vbscript:x",
    ])
      expect(kindOfAddress(bad), bad).toBe("inert");
  });
});

describe("rewriting a link from the form", () => {
  it("keeps a markdown link whole: a ] or | in the words, a ) or space in the address, and its title", () => {
    expect(rewrite(link("u", '"t"'), "a]b|c", "https://e.org/a)b c")).toBe(
      '[a\\]b\\|c](https://e.org/a%29b%20c "t")',
    );
    expect(rewrite(link("b", '"t"'), "a", "b")).toBe('[a](b "t")');
  });
  it("keeps a wikilink whole: nothing that would end it early", () => {
    expect(rewrite(wiki, "x]]y|z", "a]]b|c")).toBe("[[abc|xyz]]");
    expect(rewrite({ ...wiki, embed: true }, "", "a")).toBe("![[a]]");
  });
});

describe("webAddress (Codex review)", () => {
  it("a www. or // address that is really another scheme never opens", () => {
    for (const u of ["www.attacker:payload", "WWW.attacker:payload", "//evil:x", "www.a:b/c"])
      expect([u, webAddress(u), kindOfAddress(u)]).toEqual([u, null, "inert"]);
  });
  it("what opens is the parsed address", () => {
    expect(webAddress("www.example.com/a b")).toBe("https://www.example.com/a%20b");
    expect(webAddress("//example.com")).toBe("https://example.com/");
    expect(webAddress("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(webAddress("javascript:alert(1)")).toBeNull();
    expect(webAddress("https://example.com:8080/x")).toBe("https://example.com:8080/x");
  });
});

describe("a picture's source has no link card (17 November 2026)", () => {
  const at = (doc: string, hit: Hit) => pictureSource(EditorState.create({ doc }), hit);
  it("a picture embed, with a size or a heading, and a web picture's address", () => {
    const e = (target: string): Hit => ({
      kind: "wikilink",
      from: 0,
      to: 4,
      embed: true,
      target,
      shown: "",
    });
    expect(at("![[a.png]]", e("a.png"))).toBe(true);
    expect(at("![[Image 20261117-1051.PNG|300]]", e("Image 20261117-1051.PNG"))).toBe(true);
    const doc = "see ![a cat](https://example.com/cat.jpg) here";
    const from = doc.indexOf("https");
    expect(at(doc, { kind: "url", from, to: from + 27, url: "https://example.com/cat.jpg" })).toBe(
      true,
    );
  });
  it("a link, a note's embed and a bare address keep their card", () => {
    expect(at("[[a.png]]", { ...wiki, target: "a.png" })).toBe(false);
    expect(
      at("![[A note]]", {
        kind: "wikilink",
        from: 0,
        to: 11,
        embed: true,
        target: "A note",
        shown: "",
      }),
    ).toBe(false);
    const doc = "see https://example.com/cat.jpg here";
    expect(at(doc, { kind: "url", from: 4, to: 31, url: "https://example.com/cat.jpg" })).toBe(
      false,
    );
    expect(at("[a](https://x.com)", { ...link("https://x.com"), from: 0 })).toBe(false);
  });
});
