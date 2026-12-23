// A page's title and icon addresses, read in a worker of its own (docs/link-titles-plan.md, 4.3): the
// page is parsed once here, never on the server's main thread, so no page, however it is written, can
// hold the server or its memory; the caller ends the worker after each page (title-read.ts).
import { parentPort, workerData } from "node:worker_threads";
import { iconsOf, parsePage, titleOf } from "./page-title.ts";

/** What the worker is asked: the page's text, the address written and the one it ended at. */
export interface TitleRequest {
  html: string;
  first: string;
  final: string;
}

/** What it answers: the page's title, if one can be trusted, and where its icon may be, best first. */
export interface TitleAnswer {
  title: string | null;
  icons: string[];
}

const { html, first, final } = workerData as TitleRequest;
const tree = parsePage(html);
parentPort?.postMessage({ title: titleOf(tree, first, final), icons: iconsOf(tree, final) });
