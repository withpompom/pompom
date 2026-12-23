// `link title` (docs/link-titles-plan.md): what Use page title asks for. The press of a button on
// an address already in a note, private or not (docs/private-strictness-plan.md, card 4: the user's press
// fetches it, and the Call log keeps only the site's name), or an address chosen in the terminal. Writes nothing: the
// editor writes the link, as anything typed.

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { isPage, pageText } from "../capture/extract.ts";
import { Clip, type FetcherOptions, FetchRefused, withoutTracking } from "../capture/fetcher.ts";
import { sentToConsent, sentToSignIn } from "../capture/page-title.ts";
import { readTitle } from "../capture/title-read.ts";
import {
  ICON_BYTES,
  iconFresh,
  iconHost,
  iconSites,
  keepIcon,
  readIcon,
} from "../links/site-icons.ts";
import { titleLink, writableAddress } from "../links/title-link.ts";
import { readGrant } from "../privacy/grants.ts";
import { sha256 } from "../write/records.ts";
import { vaultFor } from "./capture-commands.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

const PIECE = "link-titles" as const;

/** One fixed sentence: nothing says whether a note exists, changed or could not be read. */
const NOT_FROM_THIS_NOTE = "Pompom doesn't fetch from this note";
const NOT_THIS_ADDRESS = "Pompom doesn't fetch this address";
const NO_TITLE = "This page has no title";
const NOT_REACHED = "Couldn't reach this page";
const CONSENT_FIRST = "This page asks you to accept its cookies first";

const WORDS: Record<FetchRefused["reason"], string> = {
  address: NOT_THIS_ADDRESS,
  blocked: "This site doesn't let Pompom read it",
  signin: "This page asks you to sign in",
  "not-found": "This page is not there",
  wait: "This site asked Pompom to wait. Try again in a minute.",
  // A refusal says what it was; only a network that failed is "couldn't reach" (16 November 2026).
  "too-large": "This page sends Pompom too much to find its title",
  slow: "This page took too long to answer",
  network: NOT_REACHED,
};

interface Where {
  note: string;
  hash: string;
  at: number;
}

/** The note's text, read at exactly its path, never through a link. */
function noteText(ctx: Context, path: string): Buffer {
  try {
    return ctx.vault().readExact(path);
  } catch {
    throw new CommandError("refused", NOT_FROM_THIS_NOTE);
  }
}

/** The address really is at that place in that saved version of the note. */
function checkPlace(ctx: Context, url: string, where: Where | undefined) {
  if (!where) throw new CommandError("refused", NOT_FROM_THIS_NOTE);
  const bytes = noteText(ctx, where.note);
  if (sha256(bytes) !== where.hash) throw new CommandError("refused", NOT_FROM_THIS_NOTE);
  const text = bytes.toString("utf8");
  if (text.slice(where.at, where.at + url.length) !== url)
    throw new CommandError("refused", NOT_FROM_THIS_NOTE);
}

const input = z.object({
  url: z.string().min(1).max(4096).describe("The page's address"),
  note: z.string().optional().describe("Pompom's own page: the note the address is in"),
  hash: z.string().optional().describe("Pompom's own page: the saved version's hash"),
  at: z.number().int().nonnegative().optional().describe("Pompom's own page: where it is"),
});

/**
 * The site's icon, after the title has answered, with its own small budget. Kept only if the page
 * ended on the host written in the link, so one shortener's address cannot give all of them its
 * target's icon. Whatever goes wrong here costs the link nothing.
 */
async function keepSiteIcon(
  ctx: Context,
  pasted: string,
  icons: string[],
  final: string,
  clipOptions: Omit<FetcherOptions, "budget">,
): Promise<boolean> {
  const host = iconHost(pasted);
  const cacheDir = ctx.cacheDir();
  if (iconHost(final) !== host || iconFresh(cacheDir, host)) return false;
  const clip = new Clip({ ...clipOptions, budget: "icon" });
  // An icon asked for before a Clear is not kept when it arrives (Codex review).
  const asked = Date.now();
  for (const address of icons) {
    try {
      const got = await clip.icon(address, ICON_BYTES);
      if (keepIcon(cacheDir, host, got.body, Date.now(), asked)) return true;
    } catch (e) {
      // Only a refused address goes on to the next.
      if (!(e instanceof FetchRefused)) throw e;
    }
  }
  return false;
}

/**
 * The title, and a promise of its icon that never fails. Separate from the command so tests can
 * give the fetcher their own server.
 */
export async function startLinkTitle(
  ctx: Context,
  { url, note, hash, at }: z.infer<typeof input>,
  fetcher: Pick<FetcherOptions, "resolve" | "allowed" | "own"> = {},
): Promise<{ answer: { title: string; markdown: string }; icon: Promise<void> }> {
  const browser = ctx.options.client === "browser";
  const where =
    note !== undefined && hash !== undefined && at !== undefined ? { note, hash, at } : undefined;
  if (browser) checkPlace(ctx, url, where);
  else if (note !== undefined || hash !== undefined || at !== undefined)
    throw new CommandError("usage", "Give only the address here.");
  if (!writableAddress(url)) throw new CommandError("refused", NOT_THIS_ADDRESS);
  let request: string;
  try {
    request = withoutTracking(url);
  } catch {
    throw new CommandError("refused", NOT_THIS_ADDRESS);
  }
  const clipOptions = {
    log: { dir: ctx.cacheDir(), kind: "link-title" as const },
    ...fetcher,
    // The title and its icon are one press: one row a site in the list.
    group: randomBytes(8).toString("hex"),
  };
  const clip = new Clip({ ...clipOptions, budget: "title" });
  let got: Awaited<ReturnType<Clip["start"]>>;
  try {
    got = await clip.start(request);
  } catch (e) {
    if (e instanceof FetchRefused) throw new CommandError("refused", WORDS[e.reason]);
    throw e;
  }
  if (!isPage(got.type, got.body)) throw new CommandError("refused", NO_TITLE);
  if (sentToSignIn(url, got.url)) throw new CommandError("refused", WORDS.signin);
  if (sentToConsent(url, got.url)) throw new CommandError("refused", CONSENT_FIRST);
  const html = pageText(got.type, got.body);
  // Read in a worker with a time and memory limit, never on the server's own thread.
  const { title, icons } = await readTitle({ html, first: url, final: got.url });
  if (!title) throw new CommandError("refused", NO_TITLE);
  const icon = keepSiteIcon(ctx, url, icons, got.url, clipOptions).then(
    (kept) => {
      if (kept) ctx.options.iconsChanged?.();
    },
    () => {},
  );
  return { answer: { title, markdown: titleLink(title, url) }, icon };
}

/** The title once its icon is settled too. */
export async function linkTitleFor(
  ...args: Parameters<typeof startLinkTitle>
): Promise<{ title: string; markdown: string }> {
  const { answer, icon } = await startLinkTitle(...args);
  await icon;
  return answer;
}

export const linkTitle = defineCommand({
  name: "link title",
  feature: PIECE,
  summary: "Fetch a page's title and the Markdown link it would make; writes to no note",
  input,
  output: z.object({ title: z.string(), markdown: z.string() }),
  positional: ["url"],
  effects: { vault: "read", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // An address chosen here is no note's words, as with `clip`; from the browser, core checks the note.
  noNoteData: true,
  needsVault: true,
  run: async (ctx, i) => {
    // The browser has its title at once and hears of the icon; a terminal waits for it.
    const { answer, icon } = await startLinkTitle(ctx, i);
    if (ctx.options.client !== "browser") await icon;
    return answer;
  },
  format: (o) => o.markdown,
});

/**
 * The terminal without the Private grant sees "a web page" for these sites in the Call log, so it is
 * not told them here either (Claude review).
 */
function seesSites(ctx: Context) {
  if ((ctx.options.client ?? "cli") !== "cli" || readGrant(vaultFor(ctx), "cli").granted) return;
  throw new CommandError(
    "refused",
    "Without access to private notes, Pompom doesn't say which sites it has icons for.",
  );
}

export const linkIcons = defineCommand({
  name: "link icons",
  feature: PIECE,
  summary: "The sites whose icon Pompom has kept",
  input: z.object({}),
  output: z.object({ sites: z.array(z.object({ host: z.string(), name: z.string() })) }),
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  run: (ctx) => {
    seesSites(ctx);
    return { sites: iconSites(ctx.cacheDir()) };
  },
  format: (o) => o.sites.map((s) => s.host).join("\n") || "No site icons yet.",
});

export const linkIcon = defineCommand({
  name: "link icon",
  feature: PIECE,
  summary:
    "One site's kept icon, for the terminal; Pompom's page reaches it by its picture address",
  input: z.object({ host: z.string().min(1).max(300).describe("The site, as example.com") }),
  output: z.object({ type: z.string(), data: z.string().describe("Its bytes, base64") }),
  positional: ["host"],
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["cli"],
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  run: (ctx, { host }) => {
    seesSites(ctx);
    const got = readIcon(ctx.cacheDir(), host);
    if (!got) throw new CommandError("not_found", "Pompom has no icon for this site.");
    return { type: got.type, data: got.bytes.toString("base64") };
  },
  format: (o) => `${o.type}, ${Buffer.from(o.data, "base64").length} bytes`,
});

export const LINK_TITLE_COMMANDS = [linkTitle, linkIcons, linkIcon];
