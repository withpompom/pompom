// Which sites have an icon (docs/link-titles-plan.md, section 4.5): loaded with the app's first data
// and when the server says a new one was kept, so a note's opening never waits for it. Only the
// note's own screens draw them: print and export name other classes, so they keep ↗.

/** Host to keyed picture address. */
let known = new Map<string, string>();

export function setSiteIcons(list: { host: string; address: string }[]): void {
  known = new Map(list.map((s) => [s.host, s.address]));
}

/** The inline style that gives a link its site's icon; undefined when Pompom has none. */
export function siteIconStyle(address: string): string | undefined {
  if (known.size === 0) return undefined;
  let host: string;
  try {
    host = new URL(address).hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^www\./, "");
  } catch {
    return undefined;
  }
  const picture = known.get(host) ?? known.get(siteOf(host));
  return picture ? `--link-icon:url(${picture})` : undefined;
}

/** A site's own short addresses, which are always that site (unlike a shortener anyone uses). */
const SHORT = new Map([["youtu.be", "youtube.com"]]);

/**
 * Names under which anyone's site is kept: a host below one is someone's own, never the
 * name's. Country names like `co.uk` are found by their shape below. Added to as they turn up.
 */
const SHARED = new Set([
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "web.app",
  "firebaseapp.com",
  "netlify.app",
  "vercel.app",
  "herokuapp.com",
  "onrender.com",
  "appspot.com",
  "blogspot.com",
  "glitch.me",
]);

/**
 * The site a host belongs to, for a link whose own host has no icon: `m.youtube.com` and
 * `music.youtube.com` are YouTube's (19 November 2026). The last two labels, or three under
 * a country's shared name such as `co.uk` or `com.cn`; a host under a name anyone may use, or an
 * address by number, has none.
 */
function siteOf(host: string): string {
  const short = SHORT.get(host);
  if (short) return short;
  if (/^[\d.]+$/.test(host) || host.includes(":")) return "";
  const labels = host.split(".");
  const tld = labels[labels.length - 1] ?? "";
  const second = labels[labels.length - 2] ?? "";
  const country =
    tld.length === 2 && /^(?:co|com|org|net|ac|gov|edu|ne|or|go|sch|ltd|plc)$/.test(second);
  const need = country ? 3 : 2;
  if (labels.length < need || SHARED.has(labels.slice(-2).join("."))) return "";
  return labels.slice(-need).join(".");
}

/**
 * A rendered note's web links, each with its site's icon where Pompom has one. Set on the parsed
 * page and written out by the browser, never by editing the HTML's text, where an attribute's own
 * `>` could end a tag early (Claude review). A template runs nothing and loads nothing.
 */
export function withSiteIcons(html: string): string {
  if (known.size === 0 || !html.includes("external")) return html;
  const t = document.createElement("template");
  t.innerHTML = html;
  let changed = false;
  for (const a of t.content.querySelectorAll<HTMLAnchorElement>("a.external[href]")) {
    const style = siteIconStyle(a.getAttribute("href") ?? "");
    if (!style || a.hasAttribute("style")) continue;
    a.style.setProperty("--link-icon", style.slice("--link-icon:".length));
    changed = true;
  }
  return changed ? t.innerHTML : html;
}
