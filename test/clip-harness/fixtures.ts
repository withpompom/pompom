/**
 * The harness's fixture pages (docs/clip-bookmark-plan.md, section 8). Each has a "Clip to Pompom"
 * button whose click loads the bookmark's script as a file from the fixture server, so
 * `window.open` runs inside a real click, as the bookmark does.
 */
import { bookmarkScript } from "./bookmark.ts";

export const MARKER = "The harness marker sentence is here.";

export interface Origins {
  pompom: string;
  site: string;
  other: string;
  dead: string;
}

interface Page {
  html: string;
  headers?: Record<string, string>;
}

const MB = 1024 * 1024;

function article(lang: "en" | "zh" = "en"): string {
  const en =
    "Clipping a page should keep its words as the writer set them, with headings, lists and quotations in place. This paragraph is ordinary prose of a reasonable length, so the reader finds an article here.";
  const zh =
    "剪藏网页时应当保留作者原本的文字，标题、列表和引文都要各就其位。这一段是长度适中的普通文字，便于阅读器在这里找到正文。";
  const p = lang === "en" ? en : zh;
  const paras = Array.from(
    { length: 12 },
    (_, i) => `<p>${i === 5 ? MARKER + " " : ""}${p}</p>`,
  ).join("\n");
  return `<article><h1>${lang === "en" ? "A harness article" : "测试文章"}</h1>\n${paras}\n<p id="pick">Selected words in English, 中文的选中文字, and mixed 混合 text.</p></article>`;
}

/** A script element of JSON that pads the page to about `bytes` UTF-8 bytes, as big real pages are. */
function padding(bytes: number, unit = "x"): string {
  const unitBytes = Buffer.byteLength(unit);
  return `<script type="application/json" id="pad">"${unit.repeat(Math.max(0, Math.floor(bytes / unitBytes)))}"</script>`;
}

function page(
  o: Origins,
  title: string,
  body: string,
  extra = "",
  bookmark = "/bookmark.js",
): string {
  const src = JSON.stringify(o.site + bookmark);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
<button id="clip">Clip to Pompom</button>
${body}
<script>document.getElementById("clip").addEventListener("click", () => { const s = document.createElement("script"); s.src = ${src}; document.head.append(s); });</script>
${extra}
</body></html>`;
}

/** A page padded so its whole HTML is `target` UTF-8 bytes, give or take a few. */
function sized(
  o: Origins,
  title: string,
  target: number,
  unit = "x",
  lang: "en" | "zh" = "en",
): string {
  const shell = page(o, title, article(lang) + padding(0, unit));
  return page(o, title, article(lang) + padding(target - Buffer.byteLength(shell), unit));
}

export function fixturePage(name: string, o: Origins): Page | null {
  switch (name) {
    case "plain":
      return { html: page(o, "Plain article", article()) };
    case "coop":
      return {
        html: page(o, "COOP page", article()),
        headers: { "cross-origin-opener-policy": "same-origin" },
      };
    case "spa":
      return {
        html: page(
          o,
          "Single-page app",
          article(),
          `<script>history.pushState({}, "", "/fx/spa-route-two"); document.title = "Route two";</script>`,
        ),
      };
    case "spa-route-two":
      return { html: page(o, "Route two (loaded)", article()) };
    case "big-8":
      return { html: sized(o, "Eight megabytes", 8 * MB) };
    case "big-12":
      return { html: sized(o, "Twelve megabytes", 12 * MB) };
    case "quotes":
      return { html: sized(o, "Quotes and line breaks", Math.floor(9.9 * MB), '"\n') };
    case "zh-limit":
      return { html: sized(o, "中文页面 at the limit", 10 * MB - 4096, "汉", "zh") };
    case "zh-over":
      return { html: sized(o, "中文页面 over the limit", 10 * MB + 4096, "汉", "zh") };
    case "navigate-away":
      return {
        html: page(
          o,
          "Navigates away",
          article(),
          `<script>document.getElementById("clip").addEventListener("click", () => setTimeout(() => { location.href = "/fx/plain?after=1"; }, 300));</script>`,
        ),
      };
    case "no-open":
      return {
        html: page(
          o,
          "Replaces window.open",
          article(),
          `<script>window.open = () => null;</script>`,
        ),
      };
    case "forger":
      // The page itself listens for ready and answers first with a forged address, then lets the
      // bookmark's real message follow.
      return {
        html: page(
          o,
          "Forges a message",
          article(),
          `<script>addEventListener("message", (e) => { const d = e.data; if (d && d.kind === "ready") e.source.postMessage({ pompom: 1, kind: "page", nonce: d.nonce, url: "https://bank.example/secret", base: "https://bank.example/", title: "Bank", selection: "", html: "<p>forged</p>" }, "*"); });</script>`,
        ),
      };
    case "framed":
      return {
        html: `<!doctype html><html><head><meta charset="utf-8"><title>Another site framing</title></head><body><iframe id="f" src="${o.site}/fx/plain?framed=1" width="800" height="600"></iframe></body></html>`,
      };
    case "sandboxed":
      return {
        html: `<!doctype html><html><head><meta charset="utf-8"><title>Sandboxed frame</title></head><body><iframe id="f" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="${o.site}/fx/plain?sandboxed=1" width="800" height="600"></iframe></body></html>`,
      };
    case "sandboxed-strict":
      return {
        html: `<!doctype html><html><head><meta charset="utf-8"><title>Sandboxed frame, popups sandboxed too</title></head><body><iframe id="f" sandbox="allow-scripts allow-popups" src="${o.site}/fx/plain?sandboxed=2" width="800" height="600"></iframe></body></html>`,
      };
    case "own":
      return { html: page(o, "A page on Pompom's own origin", article()) };
    case "other-installation":
      return { html: page(o, "Old bookmark", article(), "", "/bookmark-other.js") };
    case "dead":
      return { html: page(o, "Pompom not running", article(), "", "/bookmark-dead.js") };
    case "shadow":
      return {
        html: page(
          o,
          "Shadow DOM only",
          `<p id="pick">Selected words in English, 中文的选中文字, and mixed 混合 text.</p><div id="host"></div>`,
          `<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(article())};</script>`,
        ),
      };
    case "canvas":
      return {
        html: page(
          o,
          "Canvas only",
          `<p id="pick">Selected words in English, 中文的选中文字, and mixed 混合 text.</p><canvas id="c" width="800" height="200"></canvas>`,
          `<script>const g = document.getElementById("c").getContext("2d"); g.font = "16px sans-serif"; g.fillText(${JSON.stringify(MARKER)}, 10, 40);</script>`,
        ),
      };
    case "frame-selection":
      return {
        html: page(
          o,
          "Selection inside a frame",
          article(),
          `<iframe id="f" src="/fx/plain?inner=1" width="600" height="300"></iframe>`,
        ),
      };
    case "base":
      return {
        html: page(
          o,
          "Base address",
          `<a href="relative.html">a relative link</a>${article()}`,
        ).replace("<head>", `<head><base href="${o.site}/fx/elsewhere/">`),
      };
    case "opener-hash":
    case "opener-path": {
      const to = name === "opener-hash" ? `${o.pompom}/#/today` : `${o.pompom}/elsewhere#/today`;
      // Its own button: opens the window as the bookmark does, then moves it.
      return {
        html: `<!doctype html><html><head><meta charset="utf-8"><title>Opener moves the window</title></head><body>
<button id="clip">Clip to Pompom</button>${article()}
<script>document.getElementById("clip").addEventListener("click", () => {
  const w = window.open(${JSON.stringify(`${o.pompom}/#/clip?for=`)} + "harness-installation-1", "pompom-clip-moved", "popup,width=480,height=640");
  addEventListener("message", (e) => { if (e.source === w && e.data && e.data.kind === "ready") setTimeout(() => { w.location.href = ${JSON.stringify(to)}; }, 300); });
});</script></body></html>`,
      };
    }
    case "bookmark":
      return {
        html: `<!doctype html><html><head><meta charset="utf-8"><title>Drag the bookmark</title></head><body style="font:16px system-ui;margin:40px"><p>Drag this to the bookmarks bar:</p><p><a href="javascript:${encodeURIComponent(bookmarkScript(o.pompom, "harness-installation-1"))}">Clip to Pompom</a></p></body></html>`,
      };
    // By hand only (section 8): a real bookmark on the bookmarks bar, since these pages' policy
    // stops the fixture button's script as it is meant to stop any script.
    case "csp-none":
      return {
        html: page(o, "Strict policy: script-src 'none'", article()),
        headers: { "content-security-policy": "script-src 'none'; style-src 'none'" },
      };
    case "trusted-types":
      return {
        html: page(o, "Strict policy: Trusted Types", article()),
        headers: {
          "content-security-policy": "require-trusted-types-for 'script'; trusted-types 'none'",
        },
      };
    default:
      return null;
  }
}
