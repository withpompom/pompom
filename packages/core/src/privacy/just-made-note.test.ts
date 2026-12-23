// A note made this moment, which the index has not read, whose embed finds a private namesake: its
// words may show on Pompom's own screen, marked, and never leave it (Desk, 13 December 2026, from
// Codex's reading of a-save-exact). Each way out is asked while the index is behind: a saved and a
// printed page, the mark the copy is cut by, Copy for another AI, context bundles, Ask, the
// terminal without the grant, and an outside client (MCP and HTTP both run as one, in runForGuest).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { BUILD, type Piece } from "../features.ts";
import { ask } from "../models/ask.ts";
import { type ModelTransport, useTicket } from "../models/call.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { approveClient, requestClient } from "./clients.ts";
import { runForClient } from "./egress.ts";

const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;
const VAULT_ID = "j5kv4c1t0k2zzzzz";
const ON = Object.fromEntries(Object.keys(BUILD).map((p) => [p, true])) as Record<Piece, boolean>;
const SECRET = /SECRET/;
const EMBEDS =
  "# Meeting\n\nGripper plans. ![[Meeting#Minutes]]\n\n![[Meeting#Minutes]]\n\n![[Meeting]]\n\nSee [[Meeting#Minutes]].\n";
let dir: string;
let root: string;
let index: SearchIndex;
let readers = 0;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-just-made-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n");
});
afterEach(() => {
  index?.close();
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

/** The index as the server holds it: read once, and behind every file written after. */
const readNow = () => {
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
};

const asked = async (
  client: "browser" | "cli" | "guest",
  name: string,
  input: Record<string, unknown>,
) => {
  let guest: { id: string } | undefined;
  if (client === "guest") {
    const { client: c } = requestClient(VAULT_ID, { name: `Reader ${++readers}`, scope: "read" });
    approveClient(VAULT_ID, c.id);
    guest = { id: c.id };
  }
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client,
    index,
    features: ON,
    ...(guest ? { guest } : {}),
  });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    const ran = await runForClient(command, ctx, command.input.parse(input));
    return JSON.stringify(ran.output);
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  } finally {
    ctx.close();
  }
};

/** The page's words outside every embed marked private, as the copy made in the page cuts them. */
function withoutMarked(html: string): string {
  const words = (nodes: RootContent[]): string =>
    nodes
      .map((n) =>
        n.type === "text"
          ? n.value
          : n.type === "element" && n.properties.dataPrivate === undefined
            ? words(n.children)
            : "",
      )
      .join("");
  return words(fromHtml(html, { fragment: true }).children);
}

/** A private namesake, by its folder and by its tag, and where the new note is made. */
const CASES = [
  ["in a folder, the namesake in Private", "Work/Meeting.md", "Private/Meeting.md", ""],
  ["at the top, the namesake in Private", "Meeting.md", "Private/Meeting.md", ""],
  ["in a folder, the namesake private by its tag", "Work/Meeting.md", "Old/Meeting.md", "#health"],
  ["at the top, the namesake private by its tag", "Meeting.md", "Old/Meeting.md", "#health"],
] as const;

describe.each(CASES)("a note just made %s", (_what, made, hidden, tag) => {
  const secret = `# Meeting\n\nSECRET opening. ${tag}\n\n## Minutes\n\nSECRET gripper minutes.\n`;
  beforeEach(() => {
    put(hidden, secret);
    readNow();
    put(made, EMBEDS);
  });

  it("shows the namesake on Pompom's own screen only marked, so a copy leaves its words out", async () => {
    const html = JSON.parse(await asked("browser", "render", { note: made, target: "app" }))
      .html as string;
    // The fixture is in the window at all: the words are there, each inside a marked embed.
    expect(html).toMatch(SECRET);
    expect(withoutMarked(html)).toContain("Gripper plans");
    expect(withoutMarked(html)).not.toMatch(SECRET);
  });

  it.each(["export", "print"])("a page for %s leaves its words out", async (target) => {
    for (const client of ["browser", "cli"] as const) {
      const out = await asked(client, "render", { note: made, target });
      expect(out).not.toMatch(SECRET);
    }
    const unsaved = await asked("browser", "render", { note: made, target, text: EMBEDS });
    expect(unsaved).not.toMatch(SECRET);
    expect(JSON.parse(unsaved).path).toBe(made);
  });

  it("Copy for another AI never takes the namesake, for the note or its embeds", async () => {
    const out = JSON.parse(await asked("browser", "handover", { note: made }));
    expect(out.text).toContain("Gripper plans");
    expect([out.private, out.text]).toEqual([false, expect.not.stringMatching(SECRET)]);
    expect(await asked("cli", "handover", { note: made })).not.toMatch(SECRET);
  });

  it("Copy for another AI of a note gone from under its page is refused, never the namesake", async () => {
    rmSync(join(root, made));
    const out = await asked("browser", "handover", { note: made });
    expect(out).toMatch(/^refused: No note called/);
  });

  it("context bundles and what the terminal reads without the grant leave it out", async () => {
    expect(await asked("cli", "context", { topic: "gripper" })).toContain("friction was halved");
    for (const [name, input] of [
      ["context", { topic: "gripper" }],
      ["context", { topic: "meeting minutes" }],
      ["search", { query: "gripper" }],
      ["render", { note: made }],
      ["links", { note: made }],
    ] as const)
      expect.soft(await asked("cli", name, input), name).not.toMatch(SECRET);
  });

  it("an outside client reads none of it", async () => {
    expect(await asked("guest", "note read", { path: "Gripper" })).toContain("friction was halved");
    for (const [name, input] of [
      ["note read", { path: made }],
      ["note read", { path: "Meeting" }],
      ["note read", { path: hidden }],
      ["note search", { query: "gripper" }],
      ["context", { topic: "meeting minutes" }],
    ] as const)
      expect.soft(await asked("guest", name, input), name).not.toMatch(SECRET);
  });

  it("Ask sends none of it", async () => {
    const sent: string[] = [];
    const transport: ModelTransport = {
      async send({ purpose, bytes, ticket }) {
        if (!useTicket(ticket)) throw new Error("no ticket");
        sent.push(bytes.toString("utf8"));
        const text = purpose === "ask.searches" ? "gripper\nmeeting minutes" : "Halved [1].";
        return { text, tokensIn: 1, tokensOut: 1, stop: "finished" };
      },
    };
    const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
    try {
      await ask({
        question: "What of the gripper in the meeting?",
        from: made,
        vault: new Vault(root),
        index,
        keychain: { get: async () => ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") },
        transport,
        records: writer.records,
      });
    } finally {
      writer.close();
    }
    expect(sent.length).toBe(2);
    expect(sent[1]).toContain("friction was halved");
    expect(sent.join("\n")).not.toMatch(SECRET);
  });
});

describe("a note the index holds as public, private on the disk this moment", () => {
  it("leaves by no page, bundle, copy or client through a new note's embed", async () => {
    put("Old/Meeting.md", "# Meeting\n\n## Minutes\n\nPlain.\n");
    readNow();
    put("Old/Meeting.md", "# Meeting\n\n#health\n\n## Minutes\n\nSECRET gripper minutes.\n");
    put("Work/Meeting.md", EMBEDS);
    const ways = [
      ["browser", "render", { note: "Work/Meeting.md", target: "export" }],
      ["browser", "render", { note: "Work/Meeting.md", target: "print" }],
      ["browser", "handover", { note: "Work/Meeting.md" }],
      ["cli", "handover", { note: "Work/Meeting.md" }],
      ["cli", "context", { topic: "meeting minutes" }],
      ["guest", "note read", { path: "Meeting" }],
      ["guest", "context", { topic: "meeting minutes" }],
    ] as const;
    for (const [client, name, input] of ways)
      expect.soft(await asked(client, name, input), `${client} ${name}`).not.toMatch(SECRET);
  });
});

describe("a private note whose name has one more .md", () => {
  it.each(["made", "gone"])("is never copied for a page's note just %s (Codex)", async (when) => {
    put("Memo.md.md", "# Memo\n\nSECRET memo. #health\n");
    readNow();
    if (when === "made") put("Memo.md", "Plain memo.\n");
    const out = await asked("browser", "handover", { note: "Memo.md" });
    expect(out).not.toMatch(SECRET);
    expect(out).toMatch(when === "made" ? /Plain memo/ : /^refused: No note called/);
  });
});
