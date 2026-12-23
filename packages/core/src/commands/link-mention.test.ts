// Unlinked mentions a person can read and act on (23 November 2026, by hand): a mention in a
// table is its row as label and value pairs, never the table's pipes; each passage says its line
// and the note's hash; `link mention` links it where it is written, as one change Undo takes back.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { linkSites, linkText } from "../links/link-mention.ts";
import { mentionPassages } from "../links/mention-passages.ts";
import { runForClient } from "../privacy/egress.ts";
import { setGrant } from "../privacy/grants.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import type { Command } from "./registry.ts";

const VAULT_ID = "b4c11e4b0005a002";
// Invented values of the shape the user met: a list of appointments naming a note.
const VISITS = [
  "# Elena",
  "",
  "## Visits",
  "",
  "| What | When | Where |",
  "| --- | --- | --- |",
  "| Dentist check | Tue 1 Dec | Old Town |",
  "| Haircut | Fri 4 Dec | High Street |",
  "",
  "Ask the dentist about `Dentist` and [[Other|Dentist]] notes.",
  "",
].join("\n");

let dir: string;
let root: string;
const opened: Context[] = [];
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const command = (name: string) => COMMANDS.find((c) => c.name === name) as Command;
const ctxOf = (client: "cli" | "browser" = "browser") => {
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client });
  opened.push(ctx);
  ctx.index().sync();
  return ctx;
};
type Unlinked = {
  from: string;
  text: string;
  line?: number;
  hash?: string;
  row?: { in: string; cells: { header: string; value: string }[] };
}[];
const unlinkedOf = async (ctx: Context, note: string) =>
  (
    (await runForClient(command("links"), ctx, command("links").input.parse({ note }))).output as {
      unlinked: Unlinked;
    }
  ).unlinked;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-link-mention-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put("Health/Dentist.md", "# Dentist\n");
  put("Elena.md", VISITS);
});
afterEach(() => {
  for (const c of opened.splice(0)) c.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a mention in a table's row is that row's pairs, with its line, never pipes", async () => {
  const out = await unlinkedOf(ctxOf(), "Health/Dentist.md");
  const row = out.find((u) => u.row);
  expect(row).toMatchObject({
    from: "Elena.md",
    line: 7,
    row: {
      in: "Visits",
      cells: [
        { header: "What", value: "Dentist check" },
        { header: "When", value: "Tue 1 Dec" },
        { header: "Where", value: "Old Town" },
      ],
    },
  });
  expect(row?.hash).toMatch(/^[0-9a-f]{64}$/);
  for (const u of out) expect(u.text).not.toContain("|");
  // The haircut row names nothing: it is not a mention.
  expect(JSON.stringify(out)).not.toContain("Haircut");
  const words = out.find((u) => !u.row);
  expect(words).toMatchObject({ from: "Elena.md", line: 10 });
});

test("the terminal says a row's mention is a row, with its line", async () => {
  const ctx = ctxOf("cli");
  const links = command("links");
  const out = (await runForClient(links, ctx, links.input.parse({ note: "Dentist" }))).output;
  // Without the grant (the terminal's default here): no place to act on, so no line.
  expect(links.format?.(out as never)).toContain("Elena.md: a row in Visits: What Dentist check");
});

test("link mention links the row's mention in place, with the bar escaped, and Undo takes it back", async () => {
  const ctx = ctxOf();
  const row = (await unlinkedOf(ctx, "Health/Dentist.md")).find((u) => u.row);
  const link = command("link mention");
  const r = (
    await runForClient(
      link,
      ctx,
      link.input.parse({
        note: "Health/Dentist.md",
        from: "Elena.md",
        at: row?.at,
        hash: row?.hash,
      }),
    )
  ).output as { link: string; change: number };
  expect(r.link).toBe("[[Dentist]]");
  const after = readFileSync(join(root, "Elena.md"), "utf8");
  expect(after.split("\n")[6]).toBe("| [[Dentist]] check | Tue 1 Dec | Old Town |");
  // Only that line changed.
  expect(after.split("\n").filter((l, i) => l !== VISITS.split("\n")[i])).toHaveLength(1);
  const undo = command("change undo");
  await runForClient(undo, ctx, undo.input.parse({ id: r.change }));
  expect(readFileSync(join(root, "Elena.md"), "utf8")).toBe(VISITS);
});

test("two notes of one title: the link names the path, and shows the words written", async () => {
  put("Dentist.md", "# Dentist\n\nThe other one.\n");
  const ctx = ctxOf();
  const words = (await unlinkedOf(ctx, "Health/Dentist.md")).find((u) => !u.row);
  const link = command("link mention");
  const r = (
    await runForClient(
      link,
      ctx,
      link.input.parse({
        note: "Health/Dentist.md",
        from: "Elena.md",
        at: words?.at,
        hash: words?.hash,
      }),
    )
  ).output as { link: string };
  // The first mention outside code and links: "dentist", lower case, keeps its words.
  expect(r.link).toBe("[[Health/Dentist|dentist]]");
  expect(readFileSync(join(root, "Elena.md"), "utf8")).toContain(
    "Ask the [[Health/Dentist|dentist]] about `Dentist` and [[Other|Dentist]] notes.",
  );
});

test("a note changed since it was listed is not written", async () => {
  const ctx = ctxOf();
  const row = (await unlinkedOf(ctx, "Health/Dentist.md")).find((u) => u.row);
  put("Elena.md", `${VISITS}More.\n`);
  const link = command("link mention");
  await expect(
    runForClient(
      link,
      ctx,
      link.input.parse({
        note: "Health/Dentist.md",
        from: "Elena.md",
        at: row?.at,
        hash: row?.hash,
      }),
    ),
  ).rejects.toThrow(/changed since/);
  expect(readFileSync(join(root, "Elena.md"), "utf8")).toBe(`${VISITS}More.\n`);
});

test("without the Private grant a private note's mention is not there at all", async () => {
  put("Private/Secret.md", "# Secret\n\n| Code | Who |\n| --- | --- |\n| Orion | Dentist |\n");
  setGrant(VAULT_ID, "cli", false);
  const out = await unlinkedOf(ctxOf("cli"), "Health/Dentist.md");
  expect(JSON.stringify(out)).not.toContain("Orion");
  expect(out.some((u) => u.from.startsWith("Private/"))).toBe(false);
  // The public note's row still shows as pairs on this route.
  expect(out.find((u) => u.row)?.row?.in).toBe("Visits");
});

/** The text with its first linkable mention linked, as `link mention` would write it. */
const linked = (text: string, names: string[], target: string) => {
  const s = linkSites(text, names)[0];
  const l = s && linkText(target, s.words, s.inTable);
  return s && l ? text.slice(0, s.at) + l + text.slice(s.end) : undefined;
};

test("link sites: whole words, Chinese anywhere, never inside code, links or addresses", () => {
  expect(linked("art and cartography\n", ["Art"], "Art")).toBe("[[Art|art]] and cartography\n");
  expect(linked("cartography\n", ["Art"], "Art")).toBeUndefined();
  expect(linked("去看牙医了\n", ["牙医"], "牙医")).toBe("去看[[牙医]]了\n");
  expect(linked("see https://example.com/Art and `Art` then Art\n", ["Art"], "Art")).toBe(
    "see https://example.com/Art and `Art` then [[Art]]\n",
  );
  expect(
    linked("| A |\n| - |\n| New York City trip |\n", ["New York", "New York City"], "NYC"),
  ).toBe("| A |\n| - |\n| [[NYC\\|New York City]] trip |\n");
});

test("link sites: never in a tag (bold or quoted too), a block id, maths, a reference link, a footnote, an embed mark or brackets (Claude and Codex review)", () => {
  const none = [
    "#Dentist and #health/Dentist",
    "**#Dentist**",
    '"#Dentist"',
    "Saw her ^dentist",
    "$Dentist$",
    "[Dentist][1]\n\n[1]: https://example.com",
    "Visit [Dentist].\n\n[Dentist]: https://example.com",
    "Visit [Dentist] alone.",
    "a [^Dentist] note\n\n[^Dentist]: x",
    "!Dentist",
    "`Dentist\nDentist`",
    "---\naliases: [Dentist]\n---\n",
    "```\nDentist()\n```",
  ];
  for (const text of none)
    expect(linked(`${text}\n`, ["Dentist"], "Dentist"), text).toBeUndefined();
  expect(linked("#tag then Dentist\n", ["Dentist"], "Dentist")).toBe("#tag then [[Dentist]]\n");
});

test("linkText: no wikilink where a name would be read as another target (Codex review: C#)", () => {
  expect(linkText("C#", "C#", false)).toBeUndefined();
  expect(linkText("A|B", "A", false)).toBeUndefined();
  expect(linkText("Dentist", "dentist", true)).toBe("[[Dentist\\|dentist]]");
});

test("mentionPassages: no Link in code, in maths, in a table's header, or where the first naming is guarded (Claude review)", () => {
  const text = [
    "# Notes",
    "",
    "```",
    "call Dentist()",
    "```",
    "",
    "$$",
    "Dentist",
    "$$",
    "",
    "| Dentist | When |",
    "| --- | --- |",
    "| x | y |",
    "",
    "Call the `Dentist` API",
    "and the Dentist said so.",
    "",
  ].join("\n");
  const paras = [
    { text: "call Dentist()", line: 3 },
    { text: "Dentist", line: 7 },
    { text: "Dentist | When\nx | y", line: 11 },
    { text: "Call the Dentist API\nand the Dentist said so.", line: 15 },
  ];
  const out = mentionPassages("N.md", "Notes", paras, ["Dentist"], { text, hash: "h" }, "Dentist");
  expect(out.map((p) => [p.text, p.line ?? null])).toEqual([
    ["call Dentist()", null],
    ["Dentist", null],
    ["Dentist · When", null],
    ["Call the Dentist API\nand the Dentist said so.", 16],
  ]);
});

test("a CRLF note with a byte order mark: Link offered, and only that line changes, endings kept", async () => {
  const crlf = "\uFEFF# Plans\r\n\r\nFirst line.\r\nThen the Dentist.\r\nLast.\n";
  put("Plans.md", crlf);
  const ctx = ctxOf();
  const words = (await unlinkedOf(ctx, "Health/Dentist.md")).find((u) => u.from === "Plans.md");
  expect(words?.line).toBe(4);
  const link = command("link mention");
  await runForClient(
    link,
    ctx,
    link.input.parse({
      note: "Health/Dentist.md",
      from: "Plans.md",
      at: words?.at,
      hash: words?.hash,
    }),
  );
  expect(readFileSync(join(root, "Plans.md"), "utf8")).toBe(
    "\uFEFF# Plans\r\n\r\nFirst line.\r\nThen the [[Dentist]].\r\nLast.\n",
  );
});

test("a note gone private since the index read it: no passage of it without the grant (Claude review)", async () => {
  const ctx = ctxOf("cli");
  put("Elena.md", `---\ntags: [secret]\n---\n${VISITS}`);
  setGrant(VAULT_ID, "cli", false);
  const out = await unlinkedOf(ctx, "Health/Dentist.md");
  expect(out.some((u) => u.from === "Elena.md")).toBe(false);
  expect(JSON.stringify(out)).not.toContain("Old Town");
});

test("adjacent list items: each passage acts only within its own item (Codex review)", () => {
  const text = "- `Dentist` example\n- Dentist appointment\n";
  const paras = [
    { text: "Dentist example", line: 1 },
    { text: "Dentist appointment", line: 2 },
  ];
  const out = mentionPassages("N.md", "N", paras, ["Dentist"], { text, hash: "h" }, "Dentist");
  expect(out.map((p) => p.line ?? null)).toEqual([null, 2]);
});

test("a lone CR between lines: the place listed is the place linked (Codex review)", async () => {
  const text = "# Plans\r\n\r\nIntro\rDentist first\nDentist second\n";
  put("Plans.md", text);
  const ctx = ctxOf();
  const first = (await unlinkedOf(ctx, "Health/Dentist.md")).find((u) => u.from === "Plans.md");
  const link = command("link mention");
  await runForClient(
    link,
    ctx,
    link.input.parse({
      note: "Health/Dentist.md",
      from: "Plans.md",
      at: first?.at,
      hash: first?.hash,
    }),
  );
  const after = readFileSync(join(root, "Plans.md"), "utf8");
  expect(after.indexOf("[[Dentist]]")).toBe(first?.at);
  expect(after.split("[[Dentist]]")).toHaveLength(2);
});

test("a valid hash with a place the list never offered is refused: properties, code (Codex review)", async () => {
  const text = "---\naliases: [Dentist]\n---\n# Code\n\n```\nDentist()\n```\n\nSee Dentist.\n";
  put("Code.md", text);
  const ctx = ctxOf();
  const listed = (await unlinkedOf(ctx, "Health/Dentist.md")).filter((u) => u.from === "Code.md");
  const hash = listed.find((u) => u.hash)?.hash;
  const link = command("link mention");
  for (const word of ["aliases: [Dentist", "\nDentist()"]) {
    const at = text.indexOf(word) + word.indexOf("Dentist");
    await expect(
      runForClient(
        link,
        ctx,
        link.input.parse({ note: "Health/Dentist.md", from: "Code.md", at, hash }),
      ),
    ).rejects.toThrow(/no longer mentions/);
  }
  expect(readFileSync(join(root, "Code.md"), "utf8")).toBe(text);
});

test("no Link where the path form would reach another note, nor for a client without the grant (Codex review)", async () => {
  put("B/Dentist.md", "# Dentist\n");
  put("A/B/Dentist.md", "# Dentist\n");
  put("A/B/Plans.md", "# Plans\n\nThe Dentist again.\n");
  const ctx = ctxOf();
  const out = (await unlinkedOf(ctx, "B/Dentist.md")).find((u) => u.from === "A/B/Plans.md");
  expect(out?.text).toBe("The Dentist again.");
  expect(out?.at).toBeUndefined();
  setGrant(VAULT_ID, "cli", false);
  const cli = ctxOf("cli");
  const row = (await unlinkedOf(cli, "Health/Dentist.md")).find((u) => u.row);
  expect(row?.at).toBeUndefined();
  const link = command("link mention");
  await expect(
    runForClient(
      link,
      cli,
      link.input.parse({
        note: "Health/Dentist.md",
        from: "Elena.md",
        at: 0,
        hash: "0".repeat(64),
      }),
    ),
  ).rejects.toThrow();
});

test("a passage never acts on a heading after it (Codex review r3)", () => {
  const text = "`Dentist` example\n\n# Dentist appointment\n";
  const paras = [{ text: "Dentist example", line: 1 }];
  const out = mentionPassages("N.md", "N", paras, ["Dentist"], { text, hash: "h" }, "Dentist");
  expect(out.map((p) => p.line ?? null)).toEqual([null]);
  expect(linkSites(text, ["Dentist"])).toEqual([]);
});

test("link sites: never inside an address the parse left as words (Codex review r3)", () => {
  for (const t of [
    "ftp://example.com/Dentist\n",
    "see www.Dentist.com today\n",
    "mail dentist@example.com\n",
    "go to Dentist.com\n",
    "sftp:Dentist\n",
  ])
    expect(linked(t, ["Dentist"], "Dentist")).toBeUndefined();
  // A sentence's full stop is not an address, nor is Chinese writing around an address.
  expect(linked("I saw the Dentist.\n", ["Dentist"], "Dentist")).toBe("I saw the [[Dentist]].\n");
  expect(linked("下周/去看牙医\n", ["牙医"], "牙医")).toBe("下周/去看[[牙医]]\n");
});

test("link sites: a mention before a quote's or a list's next line, or an entity, keeps Link (Codex review r3)", () => {
  expect(linked("> Dentist first\n> next line\n", ["Dentist"], "Dentist")).toBe(
    "> [[Dentist]] first\n> next line\n",
  );
  expect(linked("- Dentist first\n  next line\n", ["Dentist"], "Dentist")).toBe(
    "- [[Dentist]] first\n  next line\n",
  );
  expect(linked("Dentist &amp; friend\n", ["Dentist"], "Dentist")).toBe(
    "[[Dentist]] &amp; friend\n",
  );
  // After the quote's mark the words and the text differ: no Link there, never a wrong place.
  expect(linked("> first\n> then Dentist\n", ["Dentist"], "Dentist")).toBeUndefined();
});
