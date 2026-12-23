import { useEffect, useRef, useState } from "react";
import { call, capturePictureHref } from "./api.ts";
import { type Listed, pictureFrame, textCopyable } from "./captureData.ts";
import { copyPicture } from "./copyPicture.ts";
import { announce } from "./live/assist.ts";

/** Card and row use the same full text, including words beyond the card's excerpt. */
export async function copyCaptureText(id: string): Promise<void> {
  const shown = call<{ text: string }>("capture show", { id, full: true });
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const blob = shown.then(({ text }) => new Blob([text], { type: "text/plain" }));
    // The clipboard may refuse immediately, before it observes the item's rejection.
    blob.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  } else {
    const { text } = await shown;
    await navigator.clipboard.writeText(text);
  }
}

/**
 * Copy is the user's own act. It never keeps or discards the capture, and it is open before the
 * check ends (docs/capture-fixes-plan.md, C): a picture as the picture route serves it while
 * checking, a text or a link as it was sent.
 */
export function CaptureCopy({
  c,
  disabled = false,
  asPicture,
  onProblem,
}: {
  c: Listed;
  disabled?: boolean;
  /** The card's own judgement that it is a picture (its part's name or type); else the row's. */
  asPicture?: boolean;
  onProblem: (words: string | undefined) => void;
}) {
  const [source, setSource] = useState<{ key: string; href: string }>();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const picture = asPicture ?? pictureFrame(c);
  // Its size unknown while checked: asked for whole, which the route serves as it is.
  const width = c.picture?.width ?? (picture ? 10_000 : undefined);
  const key = `${c.id}/${c.revision}/${width}`;
  // The tick belongs to this capture's revision: its picture's size becoming known as the check
  // ends (asked for whole until then) keeps it, so a copy made while checking still says Copied.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset for each capture revision
  useEffect(() => {
    setCopied(false);
    return () => window.clearTimeout(timer.current);
  }, [c.id, c.revision]);
  useEffect(() => {
    let live = true;
    if (width)
      void capturePictureHref(c.id, c.revision, Math.min(Math.max(Math.round(width), 1), 10_000))
        .then((href) => live && setSource({ key, href }))
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [c.id, c.revision, width, key]);
  // The picture asked for while checking stays usable while its sized one is asked for, so the
  // button never turns off under the focus as the check ends.
  const href = source?.key.startsWith(`${c.id}/${c.revision}/`) ? source.href : undefined;
  return (
    <button
      type="button"
      className="rem-button cap-copy"
      disabled={disabled || (picture ? !href : !textCopyable(c))}
      aria-label={picture ? "Copy the picture" : "Copy its text"}
      onClick={() => {
        onProblem(undefined);
        // Start the clipboard write in the click itself, as Safari requires for pictures.
        const copying = picture && href ? copyPicture(href) : copyCaptureText(c.id);
        copying.then(
          () => {
            setCopied(true);
            announce(picture ? "Copied the picture" : "Copied its text");
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 2000);
          },
          () =>
            onProblem(
              picture
                ? "The picture could not be copied just now."
                : "It could not be copied just now.",
            ),
        );
      }}
    >
      {copied ? (
        <>
          <span aria-hidden="true">✓</span> Copied
        </>
      ) : (
        "Copy"
      )}
    </button>
  );
}
