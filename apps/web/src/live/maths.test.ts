import { afterEach, describe, expect, it, vi } from "vitest";
import { Maths } from "./livePreview.ts";

// The widget needs only a span and its style attributes. KaTeX itself runs unchanged; no browser
// or editor is needed to exercise the local fallback used when core cannot render a note.
function draw(tex: string) {
  let html = "";
  let styles: Array<{ getAttribute: () => string | null; removeAttribute: () => void }> = [];
  const span = {
    className: "",
    textContent: "",
    get innerHTML() {
      return html;
    },
    set innerHTML(value: string) {
      html = value;
      styles = [...value.matchAll(/style="([^"]*)"/g)].map((m) => {
        let value: string | null = m[1] ?? "";
        return {
          getAttribute: () => value,
          removeAttribute: () => {
            value = null;
          },
        };
      });
    },
    querySelectorAll: () => styles,
  };
  vi.stubGlobal("document", { createElement: () => span });
  new Maths(tex).toDOM();
  return span;
}
afterEach(() => vi.unstubAllGlobals());

describe("the editor's local maths renderer", () => {
  it("caps requested box sizes before producing HTML", () => {
    const span = draw(String.raw`\rule{20000em}{20000em}`);
    expect(span.className).toBe("cm-lp-math");
    expect(span.innerHTML).toContain('class="katex"');
    expect(span.innerHTML).not.toContain("20000em");
    expect(span.innerHTML).toContain("20em");
  });

  it("removes excessive offsets left by KaTeX, including the audit's overlay payload", () => {
    const span = draw(String.raw`\smash{\rlap{\kern-10000em\rule[-10000em]{20000em}{20000em}}}`);
    expect(span.innerHTML).toContain('class="katex"');
    const styles = span.querySelectorAll().map((el) => el.getAttribute());
    expect(styles).toContain(null); // The final style guard actually removed an attribute.
    for (const style of styles) expect(style ?? "").not.toMatch(/-?10000em|20000em/);
  });

  it("stops after 500 macro expansions and leaves an error instead of expanding further", () => {
    const span = draw(String.raw`\def\a{x}` + String.raw`\a`.repeat(501));
    expect(span.innerHTML).toContain("katex-error");
    expect(span.innerHTML).toContain("Too many expansions");
  });

  it("does not let a formula create a trusted link", () => {
    const span = draw(String.raw`\href{https://untrusted.example/}{click}`);
    expect(span.innerHTML).not.toContain("<a ");
  });
});
