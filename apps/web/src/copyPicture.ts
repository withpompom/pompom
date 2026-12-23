// A picture copied to the clipboard as a picture, for pasting into Mail, Messages or another app:
// from the full-size view and from a picture's toolbar in a note (20 November 2026: "a").

/**
 * Copy the picture at `src`, one Pompom serves. The clipboard takes PNG: anything else is drawn
 * into one first, from the picture's own address. A blob: address for it was refused by the page's
 * own rules (img-src 'self'), so a JPEG, such as every phone photo, never copied (15 November
 * 2026). An <img> turns a phone photo upright as the viewer shows it, and draws an SVG too. The
 * write is asked for at once, inside the click, with the picture to come: a browser that wants the
 * click still going when the clipboard is written (Safari, Pompom's own window on a Mac) would
 * refuse it after the wait for a large photo. So call this from the click itself, before any wait.
 */
export function copyPicture(src: string): Promise<void> {
  const png = (async () => {
    const blob = await (await fetch(src)).blob();
    if (blob.type === "image/png") return blob;
    const img = new Image();
    img.src = src;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("no size");
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d");
    if (!g) throw new Error("no canvas");
    g.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/png"),
    );
  })();
  // Its failure is the write's: never a second, unheard one.
  png.catch(() => undefined);
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
