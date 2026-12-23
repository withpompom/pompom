/**
 * The harness's servers for the by-hand half (docs/clip-bookmark-plan.md, section 8): starts them,
 * prints the fixture addresses and the bookmark to drag to the bookmarks bar, and keeps running.
 *
 *   pnpm exec tsx --conditions source test/clip-harness/serve.ts [addresses.txt]
 *
 * Sign in first at the printed /login address, in the browser being checked.
 */
import { writeFileSync } from "node:fs";
import { bookmarkScript } from "./bookmark.ts";
import { INSTALLATION, startHarness } from "./server.ts";

const h = await startHarness();
// The addresses for the by-hand brief, if a file is named.
const out = process.argv[2];
if (out)
  writeFileSync(
    out,
    `Written ${new Date().toISOString()}\nSIGN-IN ${h.pompom}/login\nBOOKMARK PAGE ${h.pompom}/fx/bookmark\nSTRICT 1 ${h.site}/fx/csp-none\nSTRICT 2 ${h.site}/fx/trusted-types\n`,
  );
const bookmark = `javascript:${encodeURIComponent(bookmarkScript(h.pompom, INSTALLATION))}`;
console.log(`Sign in:   ${h.pompom}/login`);
console.log(`Bookmark (drag page): ${h.pompom}/fx/bookmark`);
for (const f of ["plain", "csp-none", "trusted-types", "coop", "spa", "base"])
  console.log(`Fixture:   ${h.site}/fx/${f}`);
console.log(`\n${bookmark}\n`);
setInterval(() => {
  for (const c of h.received.splice(0))
    console.log(
      `received: ${c.url} part=${c.part} article=${c.article.ok ? c.article.chars : c.article.message} selection=${JSON.stringify(c.selection.slice(0, 40))}`,
    );
}, 1000);
