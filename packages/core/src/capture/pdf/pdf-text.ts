// The PDF text reader: a process of its own, started by the checker for each PDF (pdf-reader.ts),
// never inside the server (docs/capture-step4-plan.md, part A). It runs with no native code, under
// Node's permission model, the guard (guard.ts) and, on macOS, the system's sandbox; it reads one
// PDF it was given by path, and writes frames (frames.ts) on its output, nothing anywhere else.
//
//   node <flags> pdf-text.js <pdf.js module URL> <pdf path> <first page> <last page>
//
// Frames, in order: one `doc` (only when the first page is 1), then one `page` per page read, then
// `end`. A page that fails says so in its own frame; a document that cannot be opened sends `fail`.
import { readFileSync } from "node:fs";
import { frame, resourceDir } from "./frames.ts";
import { type Item, linesOf } from "./lines.ts";

const [moduleUrl, path, fromArg, toArg] = process.argv.slice(2);

/** Write one frame, waiting while the pipe is full. */
function send(value: unknown): Promise<void> {
  return new Promise((resolve) => {
    if (process.stdout.write(frame(value))) resolve();
    else process.stdout.once("drain", () => resolve());
  });
}

/**
 * Whether anything was left out since the last frame: past a limit, text goes unread, and the frame
 * says so, so the PDF is never judged on part of its text as if it were all (the Private rule).
 */
let cut = false;
/** `cut` as it stands, and cleared for the next frame. */
const takeCut = () => {
  const c = cut;
  cut = false;
  return c;
};

/** Every string in a value, to the depth given: what the check reads of metadata and the like. */
function strings(value: unknown, depth = 6, out: string[] = []): string[] {
  if (value === null || value === undefined) return out;
  if (out.length >= 20_000 || depth < 0) {
    // Whatever is left here is not read: a string, or anything that may hold one.
    if (typeof value === "string" ? value.trim() !== "" : typeof value === "object") cut = true;
    return out;
  }
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) strings(v, depth - 1, out);
  } else if (value instanceof Map) {
    for (const [k, v] of value) {
      strings(k, depth - 1, out);
      strings(v, depth - 1, out);
    }
  } else if (typeof value === "object" && !ArrayBuffer.isView(value)) {
    for (const v of Object.values(value as Record<string, unknown>)) strings(v, depth - 1, out);
  }
  return out;
}

/** Up to 1 MB of text: a frame's limit is the checker's, so the reader keeps under it. */
const cap = (s: string) => {
  if (s.length <= 400_000) return s;
  cut = true;
  return s.slice(0, 400_000);
};

async function main() {
  if (!moduleUrl || !path) throw new Error("usage: pdf-text <module> <pdf> <from> <to>");
  const pdfjs = (await import(moduleUrl)) as typeof import("pdfjs-dist/legacy/build/pdf.mjs");
  // A file path, not the address's own: spaces, other letters and Windows drives as they are.
  const base = resourceDir(moduleUrl);
  const data = new Uint8Array(readFileSync(path));
  type Doc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  /**
   * The PDF opened twice (Codex, merge 1a). Read leniently, its words come as a viewer shows them,
   * a font missing from the page's resources read with a stand-in. Read strictly, any part pdf.js
   * would leave out (a broken picture or form) is an error instead. The words are the lenient
   * reading's; a page the strict reading refuses is not read, so the PDF goes to Private. Neither
   * alone is enough: strictly, words in a missing font vanish without an error.
   */
  const open = (bytes: Uint8Array, strict: boolean) =>
    pdfjs.getDocument({
      data: bytes,
      enableXfa: false,
      stopAtErrors: strict,
      disableFontFace: true,
      useSystemFonts: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      maxImageSize: 40_000_000,
      canvasMaxAreaInBytes: 160_000_000,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}standard_fonts/`,
      wasmUrl: `${base}wasm/`,
      iccUrl: `${base}iccs/`,
      verbosity: 0,
    }).promise;
  let doc: Doc;
  try {
    // A copy: pdf.js takes the bytes' buffer for its worker and leaves it empty, and the strict
    // reading below needs them too.
    doc = await open(new Uint8Array(data), false);
  } catch (e) {
    const locked = (e as { name?: string }).name === "PasswordException";
    await send({ k: "fail", reason: locked ? "locked" : "unreadable" });
    return;
  }
  const pages = doc.numPages;
  const from = Math.max(1, Number(fromArg) || 1);
  const to = Math.min(pages, Number(toArg) || pages, 500);
  // The strict reading, for its errors only; one that cannot open fails every page.
  const strict = await open(data, true).catch(() => null);
  /** A part beside the text (its facts, fields, comments) that could not be read. */
  let partFailed = false;
  const orNull = <T>(p: Promise<T>): Promise<T | null> =>
    p.catch(() => {
      partFailed = true;
      return null;
    });
  /** The document's own parts failed: its first page says so, so the PDF is not read in full. */
  let docFailed = false;
  if (from === 1) {
    const check: string[] = [];
    const meta = await orNull(doc.getMetadata());
    strings(meta?.info, 3, check);
    const xmp = meta?.metadata as { getAll?: () => unknown } | null | undefined;
    if (xmp?.getAll) strings(xmp.getAll(), 4, check);
    strings(await orNull(doc.getOutline()), 12, check);
    strings(await orNull(doc.getPageLabels()), 2, check);
    strings(await orNull(doc.getFieldObjects()), 5, check);
    strings(await orNull(doc.getJSActions()), 4, check);
    const attachments = await orNull(doc.getAttachments());
    const embedded = !!attachments && attachments.size > 0;
    if (attachments)
      for (const [name, a] of attachments) {
        check.push(name);
        strings((a as { description?: string; filename?: string }).description, 1, check);
        strings((a as { filename?: string }).filename, 1, check);
      }
    docFailed = partFailed;
    const info = (meta?.info ?? {}) as { Title?: unknown };
    await send({
      k: "doc",
      pages,
      title: typeof info.Title === "string" ? info.Title.slice(0, 500) : "",
      check: cap(check.join("\n")),
      embedded,
      xfa: doc.isPureXfa || !!(meta?.info as { IsXFAPresent?: boolean } | undefined)?.IsXFAPresent,
      cut: takeCut(),
    });
  }
  const paints = new Set(
    [
      "paintImageXObject",
      "paintInlineImageXObject",
      "paintImageMaskXObject",
      "paintImageXObjectRepeat",
      "paintImageMaskXObjectRepeat",
      "paintSolidColorImageMask",
      "paintInlineImageXObjectGroup",
      "paintImageMaskXObjectGroup",
      "fill",
      "eoFill",
      "fillStroke",
      "eoFillStroke",
      "stroke",
      "shadingFill",
      "constructPath",
    ]
      .map((n) => (pdfjs.OPS as Record<string, number>)[n])
      .filter((n): n is number => typeof n === "number"),
  );
  for (let n = from; n <= to; n++) {
    try {
      cut = false;
      partFailed = (n === 1 && docFailed) || strict === null;
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items = content.items.filter((i) => "str" in i) as unknown as Item[];
      const lines = linesOf(items);
      // A page without words: whether it draws anything (a scan), from the lenient reading.
      const ops = lines.length === 0 ? await page.getOperatorList() : null;
      if (strict) {
        // What the lenient reading uses is asked of the strict one too: the words, and for a page
        // without words its drawing. A picture past the size limit is dropped quietly when read
        // leniently, and read strictly the drawing stops there without an error, so a shorter
        // drawing is the sign (a scan at 600 dpi would otherwise be an empty page read in full).
        let strictPage: Awaited<ReturnType<Doc["getPage"]>> | null = null;
        try {
          strictPage = await strict.getPage(n);
          await strictPage.getTextContent();
          if (ops && (await strictPage.getOperatorList()).fnArray.length < ops.fnArray.length)
            partFailed = true;
        } catch {
          partFailed = true;
        } finally {
          strictPage?.cleanup();
        }
      }
      const check: string[] = [];
      const annotations = (await orNull(page.getAnnotations())) ?? [];
      // A file attached to a comment is a file Pompom does not read, as one attached to the PDF.
      let attached = false;
      const urls: string[] = [];
      for (const a of annotations) {
        for (const u of [a.url, a.unsafeUrl])
          if (typeof u === "string" && u && !urls.includes(u)) {
            // More links, or a longer one, than the checker takes: the page is not read whole.
            if (urls.length >= 200 || u.length > 2_000) partFailed = true;
            else urls.push(u);
          }
        strings(
          [
            a.contentsObj?.str,
            a.titleObj?.str,
            a.richText?.str,
            a.url,
            a.unsafeUrl,
            a.fieldValue,
            a.defaultFieldValue,
            a.fieldName,
            a.alternativeText,
            a.textContent,
            a.options,
            a.buttonValue,
            a.exportValue,
            a.overlaidText,
            a.dest,
            a.actions,
            a.file?.filename,
            a.file?.description,
          ],
          4,
          check,
        );
        if (a.file || a.annotationType === pdfjs.AnnotationType.FILEATTACHMENT) attached = true;
      }
      strings(await orNull(page.getJSActions()), 4, check);
      strings(await orNull(page.getStructTree()), 40, check);
      const painted = ops ? ops.fnArray.some((f) => paints.has(f)) : false;
      await send({
        k: "page",
        n,
        lines: lines.slice(0, 5_000).map((l) => ({ text: cap(l.text), y: l.y, size: l.size })),
        check: cap(check.join("\n")),
        painted,
        // Past 5,000 lines, or a line or the check past its size: the page is not read whole.
        cut: takeCut() || lines.length > 5_000,
        ...(attached ? { embedded: true } : {}),
        ...(urls.length > 0 ? { urls } : {}),
        // A part of the page, or of the document for its first page, could not be read.
        ...(partFailed ? { failed: true } : {}),
      });
      page.cleanup();
    } catch {
      await send({ k: "page", n, failed: true });
    }
  }
  await send({ k: "end" });
  // Everything is sent: a failure in tidying up must not follow "end" with a "fail".
  await doc.loadingTask.destroy().catch(() => {});
  await strict?.loadingTask.destroy().catch(() => {});
}

/** End once every frame has left: a pipe on macOS writes later than `write` returns. */
const finish = () => process.stdout.end(() => process.exit(0));
main().then(finish, async () => {
  await send({ k: "fail", reason: "unreadable" });
  finish();
});
