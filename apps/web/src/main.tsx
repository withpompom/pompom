import "@fontsource/newsreader/400.css";
import "@fontsource/newsreader/400-italic.css";
import "@fontsource/newsreader/500.css";
import "@fontsource/newsreader/600.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
// Emoji on Linux and Windows (docs/emoji-plan.md, card 2): loaded by the parts a page uses, never on a Mac.
import "./emoji-font.css";
// Chinese where no CJK font is installed (docs/decisions.md, a-zh-system-font); never loaded elsewhere.
import "./cjk-font.css";
import "katex/dist/katex.min.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { moveLoad, onSignedOut, pieces, reloadOnItsWay, tabName, unsavedCount } from "./api.ts";
import { captureDrop, watchDrags } from "./DropCapture.tsx";
import { watchInstallOffer } from "./installApp.ts";
import { followLaunches } from "./launches.ts";
import { draftsKept } from "./live/drafts.ts";
import { newRowsHeld, showNewRows } from "./live/newRowWatch.ts";
import { keepPrivateOutOfCopies } from "./live/privateCopy.ts";
import { dropOnWindow } from "./openPanel.ts";
import { watchPictureTone } from "./pictureTone.ts";
import { loadOnMove } from "./route.ts";
import { installSettled } from "./settle.ts";
import { applyThemeCopy } from "./ThemeToggle.tsx";
import { installTooltips } from "./tooltip.ts";
import { installWindowHook } from "./windowHook.ts";
import { reportSignedOut, routeOutsideLinks } from "./windowLinks.ts";

applyThemeCopy();

// A page behind its server loads afresh on its next move to another screen
// (docs/stale-page-plan.md): the router asks, the reload decides.
loadOnMove(moveLoad);

// The Dock app's window asks the page, before it quits or retires, whether words are unsaved
// (docs/dock-step2-plan.md, 2.6): the main frame answers, with a count only, and whether every such
// word is kept in this browser to be offered back (2.8).
installWindowHook(
  window,
  () => unsavedCount() + newRowsHeld(),
  () => draftsKept() && !newRowsHeld(),
  tabName,
);
// Words in + New row's fields are kept nowhere but here: closing the tab asks first, as the browser
// asks. Not a load of Pompom's own, which has asked by itself.
window.addEventListener("beforeunload", (e) => {
  if (!newRowsHeld() || reloadOnItsWay()) return;
  // In sight if the answer is to stay.
  showNewRows();
  e.preventDefault();
});
// In the Dock app's window, outside links go to the browser from their click (Dock step 3.2).
routeOutsideLinks();
// In the window, a page signed out under it (its cookie lost with WebKit's network process) tells
// the window, which signs it in again (Dock step 3.9).
reportSignedOut(onSignedOut);

// A copy made anywhere a note is drawn never takes a private embed's words with it.
keepPrivateOutOfCopies(window);

// The installed app's launches on Linux and Windows, and the browser's offer to install it
// (docs/dock-app-plan.md, step 7).
followLaunches();
watchInstallOffer();

// A file dragged anywhere the note's text does not take it never makes the browser leave Pompom to
// show it; dropped on a note's text, the editor embeds it. Dropped anywhere else but Files, it is
// a capture (DropCapture.tsx); a Markdown file there shows the open panel, asking for it by name
// (openPanel.ts). With Captures off, only the Markdown file's way.
watchDrags();
for (const kind of ["dragover", "drop"] as const)
  window.addEventListener(kind, (e) => {
    if (kind === "drop" && !captureDrop(e)) dropOnWindow(e);
    if (e.dataTransfer?.types.includes("Files") && !e.defaultPrevented) e.preventDefault();
  });

// A key event that names no key (Chrome's autofill sends one) is no key press: no handler of
// Pompom's sees it, as each reads the key it was given (found by random testing, 19 October 2026).
for (const kind of ["keydown", "keyup"] as const)
  window.addEventListener(
    kind,
    (e) => {
      if (typeof (e as Partial<KeyboardEvent>).key !== "string") e.stopImmediatePropagation();
    },
    true,
  );

// Backspace where nothing is written (the note at rest, a link or a button holding the focus) never
// takes the page back: WebKit goes back a page for it, which would leave the note mid-thought
// (Safari, and Pompom's own window on a Mac). Only a Backspace no handler before it took (one added
// later on the window hears it after this, already prevented: such a handler checks the key itself).
window.addEventListener("keydown", (e) => {
  if (e.key !== "Backspace" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  const typed =
    (t instanceof HTMLTextAreaElement && !t.readOnly) ||
    (t instanceof HTMLInputElement &&
      !t.readOnly &&
      !["checkbox", "radio", "button", "submit"].includes(t.type)) ||
    t?.isContentEditable === true;
  if (!typed) e.preventDefault();
});

// The settle signal Whiskers' checks wait on (settle.ts).
installSettled();
// Words under the buttons drawn as an icon alone (tooltip.ts).
installTooltips();
watchPictureTone();

const root = document.getElementById("root");
// The pieces this Pompom runs, asked as the page starts, so the parts that are on are drawn right
// from the first frame (a note's "Echoes from your daily notes" section among them).
void pieces();
// The first frame is drawn in Pompom's own fonts (27 November 2026: on opening, the note's
// text and the screens' words started bigger and shrank within a second). Drawn before they had
// loaded, the words were set in the next font of each stack, whose Latin is wider (PingFang SC for
// Newsreader), and the note's 80ch measure, counted in that font, wider too; then everything
// jumped as the fonts swapped in. The page waits for the faces most words use, at most FONTS_CAP
// ms, so a font that cannot load never keeps Pompom from opening (it swaps in later, as before; a
// font that fails ends the wait at once). The three most used are preloaded by the page's HTML
// (vite.config.ts, preloadFonts), so they have usually arrived before this script runs.
const FIRST_FACES = [
  '400 18px "Newsreader"',
  'italic 400 18px "Newsreader"',
  '500 18px "Newsreader"',
  '600 18px "Newsreader"',
  '400 14px "IBM Plex Sans"',
  '500 14px "IBM Plex Sans"',
  '600 14px "IBM Plex Sans"',
  '400 14px "IBM Plex Mono"',
];
const FONTS_CAP = 800;
function ownFonts(): Promise<void> {
  if (!document.fonts?.load) return Promise.resolve();
  // Latin text, so only each face's Latin file is fetched, never its other scripts'.
  const loaded = Promise.all(FIRST_FACES.map((face) => document.fonts.load(face, "Aa0"))).then(
    () => {},
    () => {},
  );
  return Promise.race([loaded, new Promise<void>((done) => setTimeout(done, FONTS_CAP))]);
}
void ownFonts().then(() => {
  if (root) createRoot(root).render(<App />);
});
