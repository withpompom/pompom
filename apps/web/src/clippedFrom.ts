// A clipped page's source, shown under its title while its properties stay hidden.

/**
 * Where a clipped page came from, from its `url` property: the address, and the site's name to
 * show ("From example.com"), or none when it is not a web address.
 */
export function clippedFrom(text: string | undefined): { url: string; site: string } | undefined {
  const fm = text ? /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text) : null;
  const raw = /^url:[ \t]*(.+?)[ \t]*$/m.exec(fm?.[1] ?? "")?.[1];
  const url = raw?.replace(/^(["'])(.*)\1$/, "$2").replace(/^<(.*)>$/, "$1");
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return { url: u.href, site: u.hostname.replace(/^www\./, "") };
  } catch {
    return undefined;
  }
}
