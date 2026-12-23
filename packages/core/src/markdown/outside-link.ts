// Whether a note's text holds a link to an outside address (docs/dock-step3-plan.md, 3.2, after
// Codex's security review of the Dock app's window): a note's links are resolved in the page, so
// when the page asks the window to open an outside address from a click in a note's text, the
// window asks the server, which reads the note and says whether that address is one of its links.
//
// The links are read as core reads them for the page (render.ts's link list, which the editor
// opens by): core's own Markdown parse, turned into HTML as the render turns it (`renderedHrefs`:
// footnotes in place, the note's own HTML through the same sanitiser), so a link's address is exactly the `href` the editor is given: never a
// piece of the text around it (Codex xhigh and Claude review, 19 November 2026: a regex took `)里说`
// into an address, or `/a!` for `/a`), never text in code, only the definition a reference uses,
// `[x](www.a.example)` a path as the render takes it, `[x](/a[b])` percent-encoded as the render
// encodes it (Codex recheck). Each `href` the render calls a web link (http, https, mailto; a
// picture's `//` as https) is compared by the parsed form the editor opens (apps/web/src/live/
// clicks.ts, `webAddress`). The address asked about must already be in that form, so the server
// never approves one reading of it while the window opens another (Codex xhigh, finding 1).
import { renderedHrefs } from "../render/render.ts";

/** The parsed form the editor opens, or null for anything it would not. */
export function outsideAddress(raw: string): string | null {
  if (!/^(?:https?:|mailto:|\/\/|www\.)/i.test(raw)) return null;
  const full = /^\/\//.test(raw) ? `https:${raw}` : /^www\./i.test(raw) ? `https://${raw}` : raw;
  try {
    const u = new URL(full);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

/** The longest note read for its links: past it, no address is approved (it fails closed). */
export const OUTSIDE_LINK_TEXT_MOST = 4 * 1024 * 1024;

/** Every outside address a note links to, by its parsed form: its links and its pictures. */
export function noteOutsideLinks(text: string): Set<string> {
  const found = new Set<string>();
  if (text.length > OUTSIDE_LINK_TEXT_MOST) return found;
  for (const { href, picture } of renderedHrefs(text)) {
    // As render.ts's rewriteAnchor and rewriteImage: a scheme of http, https or mailto is a web
    // link; a picture's `//` is https; anything else is a path in the vault or nothing to follow.
    const web = /^(?:https?:|mailto:)/i.test(href)
      ? href
      : picture && href.startsWith("//")
        ? `https:${href}`
        : null;
    const at = web === null ? null : outsideAddress(web);
    if (at !== null) found.add(at);
  }
  return found;
}

/** Whether `text` links to `url`, which must be given in the parsed form the editor opens. */
export function textHasOutsideLink(text: string, url: string): boolean {
  if (outsideAddress(url) !== url) return false;
  return noteOutsideLinks(text).has(url);
}
