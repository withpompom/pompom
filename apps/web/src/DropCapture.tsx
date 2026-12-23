// Files dropped on Pompom outside a note's text and the Files panel become captures
// (docs/capture-step4-plan.md, part C.1): one file opens its card, several open the tray. A note's
// text keeps attaching and embedding, Files keeps taking files on a folder, and a Markdown file
// keeps Any Markdown file's way (openPanel.ts). While files from outside are dragged over a place
// that captures, a soft outline inside the window's edge says "Drop to capture", so where a file
// goes is never a guess (rule 12). With Captures off, nothing changes from before.
import { useEffect, useState } from "react";
import { CommandFailed, call, pieceKnown, pieceOn } from "./api.ts";
import { type Dropped, readDrop } from "./fileActions.ts";
import { choosePanel, isMarkdownName } from "./openPanel.ts";

/** What a capture takes (the queue's CONTENT_LIMIT), and what Files takes of one file. */
export const CAPTURE_MOST = 25 * 1024 * 1024;
const FILES_MOST = 50 * 1024 * 1024;

/** The quiet line at the foot of the window (ShowLine.tsx) a drop's outcome is said on. */
export const DROP_LINE_EVENT = "pompom-drop-line";

const say = (words: string) =>
  window.dispatchEvent(new CustomEvent<string>(DROP_LINE_EVENT, { detail: words }));

/** A drag that began on this page (an attachment, a row in Files) is never a capture. */
let fromInside = false;
/** Started once by the page (main.tsx), so this module also loads where there is no window. */
export function watchDrags(): void {
  window.addEventListener("dragstart", () => {
    fromInside = true;
  });
  // No mouse moves arrive during a drag: one that does means any drag from here is over, even one
  // whose dragend never came (its source taken off the page by a render).
  window.addEventListener("mousemove", () => {
    fromInside = false;
  });
  for (const end of ["dragend", "drop"] as const)
    window.addEventListener(end, () => {
      // After the drop's own handlers have looked.
      setTimeout(() => {
        fromInside = false;
      }, 0);
    });
}

/** Where a drop is somebody else's: a note's text (the editor's) or the Files panel. */
function takenThere(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : (target as Node | null)?.parentElement;
  return Boolean(el?.closest(".cm-content, .files-panel"));
}

const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") === true;

const megabytes = (n: number) => `${Math.max(1, Math.round(n / (1024 * 1024)))} MB`;

/**
 * A drop on the window: false when it is not one for capturing (Captures off, a drag from inside,
 * a place that takes files itself), so the caller does as before. Read in the event itself, since
 * a drop's files are only there then; sent after.
 */
export function captureDrop(e: DragEvent): boolean {
  if (e.defaultPrevented || fromInside || !carriesFiles(e) || takenThere(e.target)) return false;
  // Known once the page has asked; before that, the old way.
  if (pieceKnown("capture") !== true) return false;
  const dt = e.dataTransfer;
  if (!dt) return false;
  e.preventDefault();
  void captureFiles(readDrop(dt), { markdownOpens: true });
  return true;
}

/**
 * A paste in the command bar that is files (copied in Finder) or a picture alone, with no HTML
 * beside it: a capture (part C.2). A spreadsheet's or a document's copy carries text and HTML with
 * its picture, and stays text, as does any paste with Captures off.
 */
export function pastedFiles(data: DataTransfer): File[] | undefined {
  if (pieceKnown("capture") !== true) return undefined;
  if (data.types.includes("text/html")) return undefined;
  const files = [...data.files];
  return files.length > 0 ? files : undefined;
}

/**
 * Files from outside sent as captures, one after another: one opens its card, several the tray.
 * A card already open (a name being typed) is left as it is, and the new ones wait in the tray.
 * `markdownOpens`: a drop, where a Markdown file keeps Any Markdown file's way; a paste in the bar
 * is a capture whatever the file (part C.2).
 */
export async function captureFiles(
  drop: Dropped,
  { markdownOpens = false }: { markdownOpens?: boolean } = {},
): Promise<void> {
  const lines: string[] = [];
  if (drop.folders > 0) lines.push("Folders cannot be captured. Drop the files in it instead.");
  let files = drop.files;
  // A Markdown file dropped keeps Any Markdown file's way: the open panel asks for the first by
  // name, and the line says when others were left.
  const markdown = files.filter((f) => isMarkdownName(f.name));
  if (markdownOpens && markdown[0] && (await pieceOn("opened-files"))) {
    files = files.filter((f) => !isMarkdownName(f.name));
    void choosePanel({ dropped: markdown[0].name });
    if (markdown.length > 1)
      lines.push(`Only ${markdown[0].name} opens; one Markdown file opens at a time.`);
  }
  let full = false;
  const ids: string[] = [];
  for (const file of files) {
    if (file.size > CAPTURE_MOST) {
      // Named only when there were several, so the line says which.
      const why = `large to capture (${megabytes(file.size)}; captures take up to 25 MB).`;
      const inFiles =
        file.size <= FILES_MOST ? " Drop it on a folder in Files to keep it as an attachment." : "";
      lines.push(`${files.length > 1 ? `${file.name}: too` : "Too"} ${why}${inFiles}`);
      continue;
    }
    try {
      // One at a time, each read from disk only when its turn comes.
      const input = isMarkdownName(file.name)
        ? { kind: "text", text: await file.text() }
        : { kind: "file", name: file.name, data: await base64(file) };
      const r = await call<{ id: string }>("capture submit", input);
      ids.push(r.id);
    } catch (err) {
      // A full queue: the rest are not sent, and the tray says so.
      if (err instanceof CommandFailed && /^Captures are full/.test(err.message)) {
        full = true;
        break;
      }
      lines.push(`${file.name}: ${err instanceof Error ? err.message : "not captured"}`);
    }
  }
  window.dispatchEvent(new CustomEvent("pompom-captures"));
  // Looked at once the files are sent, so a card opened while they were (from the tray) counts too.
  const busyCard = document.querySelector(".cap-card") !== null;
  // One file and one capture: its card. Several, or a full queue: the tray, which says so. A card
  // already open stays, the new ones waiting in the tray's count.
  if (busyCard) {
    if (full) window.dispatchEvent(new CustomEvent("pompom-captures-show"));
  } else if (full || ids.length > 1 || (ids.length === 1 && files.length > 1))
    window.dispatchEvent(new CustomEvent("pompom-captures-show"));
  else if (ids.length === 1)
    window.dispatchEvent(new CustomEvent("pompom-capture-open", { detail: ids[0] }));
  if (lines.length) say(lines.join(" "));
}

async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The outline and its line while files from outside are over a place that captures. */
export function DropOutline() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let left: ReturnType<typeof setTimeout> | undefined;
    const move = (e: DragEvent) => {
      const here =
        !fromInside && carriesFiles(e) && !takenThere(e.target) && pieceKnown("capture") === true;
      if (left) clearTimeout(left);
      setOver(here);
      // A dragover comes every few hundred ms while over the page; none for a moment: it left.
      if (here) left = setTimeout(() => setOver(false), 400);
    };
    const gone = () => {
      if (left) clearTimeout(left);
      setOver(false);
    };
    window.addEventListener("dragover", move);
    window.addEventListener("drop", gone);
    window.addEventListener("dragend", gone);
    return () => {
      window.removeEventListener("dragover", move);
      window.removeEventListener("drop", gone);
      window.removeEventListener("dragend", gone);
      if (left) clearTimeout(left);
    };
  }, []);
  if (!over) return null;
  return (
    <div className="drop-capture" aria-hidden="true">
      <span className="drop-capture-line">Drop to capture</span>
    </div>
  );
}
