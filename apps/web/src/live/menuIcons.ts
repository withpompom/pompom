// The icons of the / menu, the @ menu and [[ suggestions: one small line drawing per kind, drawn in
// the row as SVG in the text's colour (the page's policy allows no data: images, so not CSS).
import type { Completion } from "@codemirror/autocomplete";
import { rowEmoji } from "./emoji.ts";

const S =
  'stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"';
const T = 'font-family="Georgia, serif" font-weight="700" fill="currentColor"';
const heading = (n: number) =>
  `<text x="2" y="15" font-size="12" ${T}>H</text><text x="12.5" y="16" font-size="8" ${T}>${n}</text>`;

const DRAWINGS: Record<string, string> = {
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  h5: heading(5),
  h6: heading(6),
  bullet: `<g ${S}><path d="M8 5.5h9M8 10h9M8 14.5h9"/></g><g fill="currentColor"><circle cx="4" cy="5.5" r="1.3"/><circle cx="4" cy="10" r="1.3"/><circle cx="4" cy="14.5" r="1.3"/></g>`,
  numbered: `<g ${S}><path d="M8 5.5h9M8 10h9M8 14.5h9"/></g><text x="1.5" y="7.5" font-size="5.5" ${T}>1</text><text x="1.5" y="12" font-size="5.5" ${T}>2</text><text x="1.5" y="16.5" font-size="5.5" ${T}>3</text>`,
  task: `<g ${S}><rect x="3" y="3" width="14" height="14" rx="3"/><path d="M6.5 10.2l2.4 2.4 4.6-5"/></g>`,
  quote: `<g ${S}><path d="M4 4v12M8 6h8M8 10h8M8 14h5"/></g>`,
  callout: `<g ${S}><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M6 8h1M9 8h5M6 12h8"/></g>`,
  code: `<g ${S}><path d="M7 6l-4 4 4 4M13 6l4 4-4 4"/></g>`,
  formula: `<g ${S}><path d="M2.5 11.5l2.2-1 2.6 6L11 3.5h6.5"/><path d="M11.5 9.5l4 4.5M15.5 9.5l-4 4.5"/></g>`,
  table: `<g ${S}><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M2.5 8h15M2.5 12.3h15M8 8v8.5"/></g>`,
  rule: `<g ${S}><path d="M3 10h14"/><path d="M6 5.5h8M6 14.5h8" opacity=".35"/></g>`,
  link: `<g ${S}><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1"/><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1"/></g>`,
  note: `<g ${S}><path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15M7.5 10h5M7.5 13h5"/></g>`,
  "note-new": `<g ${S}><path d="M11 17.5H5v-15h6.5L15 6v5"/><path d="M11.5 2.5V6H15M15 13.5v4M13 15.5h4"/></g>`,
  day: `<g ${S}><rect x="3" y="4" width="14" height="13" rx="2"/><path d="M3 8h14M7 2.5v3M13 2.5v3"/></g><circle cx="10" cy="12.5" r="1.4" fill="currentColor"/>`,
  text: `<g ${S}><path d="M4 6h12M4 10h12M4 14h8"/></g>`,
  tag: `<g ${S}><path d="M8.2 3.5L6.6 16.5M13.6 3.5L12 16.5M4 7.5h12.5M3.5 12.5h12.5"/></g>`,
  "tag-private": `<g ${S}><rect x="4.5" y="9" width="11" height="8" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/></g>`,
  smiley: `<g ${S}><circle cx="10" cy="10" r="7"/><path d="M7 11.8c.7 1 1.8 1.6 3 1.6s2.3-.6 3-1.6"/></g><g fill="currentColor"><circle cx="7.8" cy="8.3" r=".9"/><circle cx="12.2" cy="8.3" r=".9"/></g>`,
  key: `<g ${S}><path d="M3 5.5h8.5l5 4.5-5 4.5H3z"/></g><circle cx="7" cy="10" r="1.2" fill="currentColor"/>`,
};

/** The row's icon, from its type (`pp-<kind>`); fixed drawings only, never a note's own text. */
export function menuIcon(c: Completion): Node {
  const span = document.createElement("span");
  span.className = "pp-icon";
  span.setAttribute("aria-hidden", "true");
  // An emoji row's icon is the emoji itself, as text, never as markup.
  const emoji = rowEmoji(c);
  if (emoji !== undefined) {
    const e = document.createElement("span");
    e.className = "pp-emoji";
    e.textContent = emoji;
    span.classList.add("pp-icon-emoji");
    span.append(e);
    return span;
  }
  const kind = c.type?.startsWith("pp-") ? c.type.slice(3) : "text";
  span.innerHTML = `<svg viewBox="0 0 20 20">${DRAWINGS[kind] ?? DRAWINGS.text}</svg>`;
  return span;
}
