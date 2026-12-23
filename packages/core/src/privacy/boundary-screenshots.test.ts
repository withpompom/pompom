// The screenshots setting (docs/capture-step5-plan.md, part B item 5, merge 2d): screenshot text
// (a note marked `screenshot` or `captured: screenshot`) goes to the cloud model only while
// `screenshots_to_cloud` is on, read failing closed; left out otherwise, and counted so Ask can say
// so; a request built with it on and handed off after it was turned off is built again without it;
// a handover never carries it; turning it on from the terminal needs the Private grant.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import type { Audience } from "./audience.ts";
import {
  captureInput,
  HISTORY_CHANGED,
  type HistoryItem,
  type SourcedReads,
  send,
  today,
} from "./boundary.ts";
import { readPolicy } from "./classify.ts";
import { setGrant } from "./grants.ts";
import { QuoteFingerprints } from "./quotes.ts";

const VAULT_ID = "sh0tsv4c1t0k2zzz";
const cloud: Audience = { kind: "cloud-model" };
let dir: string;
let root: string;
let vault: Vault;
let index: SearchIndex;
let writer: VaultWriter;
let fp: QuoteFingerprints;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const settings = (extra = "") =>
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n${extra}`);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-shots-"));
  root = join(dir, "vault");
  mkdirSync(root);
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  settings();
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved.\n");
  put("Shot.md", "---\ncaptured: screenshot\n---\n# Shot\n\nGripper words from a screen.\n");
  put("Shot2.md", "---\nscreenshot: true\n---\n# Shot 2\n\nGripper words read from a picture.\n");
  vault = new Vault(root);
  writer = new VaultWriter(vault, join(dir, "cache"));
  index = new SearchIndex(vault, join(dir, "cache"));
  index.sync();
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault,
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await fp.update({ vault, index, records: writer.records });
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Ask's passages for "gripper", as sent to the cloud model: the paths chosen and the count left out. */
async function askGripper(audience: Audience = cloud) {
  const out = { paths: [] as string[], marked: [] as string[], leftOut: 0, sent: "" };
  await send({
    audience,
    vault,
    index,
    request: "ask.answer",
    build: (r) => {
      const chosen = r.askPassages(["gripper"], { max: 12, perNote: 3, maxChars: 40_000 });
      out.paths = chosen.map((c) => c.path);
      out.marked = chosen.filter((c) => c.screenshot).map((c) => c.path);
      out.leftOut = r.screenshotsLeftOut;
      return {
        question: captureInput("question", "gripper?"),
        passages: chosen.map((c) => c.passage),
      };
    },
    sink: (b) => {
      out.sent = b.toString("utf8");
    },
  });
  return out;
}

describe("the setting read failing closed", () => {
  test("on only when the file says on and can be read", () => {
    expect(readPolicy(vault).screenshots).toBe(false);
    settings("screenshots_to_cloud: on\n");
    expect(readPolicy(vault).screenshots).toBe(true);
    settings("screenshots_to_cloud: off\n");
    expect(readPolicy(vault).screenshots).toBe(false);
    settings("screenshots_to_cloud: sometimes\n");
    expect(readPolicy(vault).screenshots).toBe(false);
    // A file that cannot be read as settings: off, whatever it seems to say.
    put("pompom.yaml", "version: 1\nscreenshots_to_cloud: on\n  : [\n");
    expect(readPolicy(vault).screenshots).toBe(false);
    rmSync(join(root, "pompom.yaml"));
    expect(readPolicy(vault).screenshots).toBe(false);
  });

  test("not part of the policy's revision: turning it on reclassifies no note", () => {
    const before = readPolicy(vault).revision;
    settings("screenshots_to_cloud: on\n");
    expect(readPolicy(vault).revision).toBe(before);
  });
});

describe("Ask's passages", () => {
  test("off: screenshot passages left out and counted; the plain note still chosen", async () => {
    const got = await askGripper();
    expect(got.paths).toContain("Gripper.md");
    expect(got.paths).not.toContain("Shot.md");
    expect(got.paths).not.toContain("Shot2.md");
    expect(got.leftOut).toBeGreaterThanOrEqual(2);
    expect(got.sent).not.toContain("words from a screen");
  });

  test("on: screenshot passages chosen, sent, and marked as screenshots", async () => {
    settings("screenshots_to_cloud: on\n");
    const got = await askGripper();
    expect(got.paths).toEqual(expect.arrayContaining(["Gripper.md", "Shot.md", "Shot2.md"]));
    expect(got.marked.sort()).toEqual(["Shot.md", "Shot2.md"]);
    expect(got.marked).not.toContain("Gripper.md");
    expect(got.leftOut).toBe(0);
    expect(got.sent).toContain("Gripper words from a screen.");
  });

  test("a screenshot in the Private folder stays out with the setting on", async () => {
    settings("screenshots_to_cloud: on\n");
    put("Private/Shot.md", "---\nscreenshot: true\n---\n# Inside\n\nGripper secret screen.\n");
    index.sync();
    const got = await askGripper();
    expect(got.paths).not.toContain("Private/Shot.md");
    expect(got.sent).not.toContain("secret screen");
  });

  test("a handover never carries a screenshot, with the setting on", async () => {
    settings("screenshots_to_cloud: on\n");
    const sent: string[] = [];
    await expect(
      send({
        audience: { kind: "handover" } as Audience,
        vault,
        index,
        request: "ask.answer",
        build: (r) => ({
          question: captureInput("question", "What?"),
          passages: [r.note("Shot.md")],
        }),
        sink: (b) => sent.push(b.toString("utf8")),
      }),
    ).rejects.toThrow();
    expect(sent).toEqual([]);
    // The same request with a plain note goes: the screenshot is what was refused.
    await send({
      audience: { kind: "handover" } as Audience,
      vault,
      index,
      request: "ask.answer",
      build: (r) => ({
        question: captureInput("question", "What?"),
        passages: [r.note("Gripper.md")],
      }),
      sink: (b) => sent.push(b.toString("utf8")),
    });
    expect(sent).toHaveLength(1);
  });
});

describe("a note read whole", () => {
  const whole = () => {
    const sent: string[] = [];
    return {
      sent,
      done: send({
        audience: cloud,
        vault,
        index,
        request: "ask.answer",
        build: (r) => ({
          question: captureInput("question", "What?"),
          passages: [r.note("Shot.md")],
        }),
        sink: (b) => sent.push(b.toString("utf8")),
      }),
    };
  };

  test("refused with the setting off, sent with it on", async () => {
    const off = whole();
    await expect(off.done).rejects.toThrow();
    expect(off.sent).toEqual([]);
    settings("screenshots_to_cloud: on\n");
    const on = whole();
    await on.done;
    expect(on.sent.join("")).toContain("Gripper words from a screen.");
  });
});

describe("turned off before the hand-off", () => {
  test("a request built with the setting on is built again without screenshots", async () => {
    settings("screenshots_to_cloud: on\n");
    let builds = 0;
    const sent: string[] = [];
    await send({
      audience: cloud,
      vault,
      index,
      request: "ask.answer",
      build: (r) => {
        builds += 1;
        const chosen = r.askPassages(["gripper"], { max: 12, perNote: 3, maxChars: 40_000 });
        // The user turns it off while the first request is being built.
        if (builds === 1) settings("screenshots_to_cloud: off\n");
        return {
          question: captureInput("question", "gripper?"),
          passages: chosen.map((c) => c.passage),
        };
      },
      sink: (b) => sent.push(b.toString("utf8")),
    });
    expect(builds).toBe(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("The gripper friction was halved.");
    expect(sent[0]).not.toContain("from a screen");
    expect(sent[0]).not.toContain("from a picture");
  });
});

describe("earlier turns that came from a screenshot", () => {
  const at = (path: string) => ({ path, hash: sha256(readFileSync(join(root, path))) });
  const follow = (items: HistoryItem[]) =>
    send({
      audience: cloud,
      vault,
      index,
      request: "ask.searches",
      build: (r: SourcedReads) => ({
        question: captureInput("question", "And then?"),
        today: today(Date.UTC(2026, 10, 7), "UTC"),
        history: r.history(items),
      }),
      sink: () => undefined,
    });
  const items = (): HistoryItem[] => [
    { turn: 1, part: "answer", text: "Words from a screen.", deps: [at("Shot.md")] },
  ];

  test("a turn marked as answered from screenshot text (a PDF page read from a picture): refused off, carried on", async () => {
    // Its notes are plain: only the turn's own mark says the answer restates screenshot text.
    const marked = (): HistoryItem[] => [
      {
        turn: 1,
        part: "answer",
        text: "The scan says 84 percent.",
        deps: [at("Gripper.md")],
        screenshot: true,
      },
    ];
    await expect(follow(marked())).rejects.toThrow(HISTORY_CHANGED);
    settings("screenshots_to_cloud: on\n");
    await expect(follow(marked())).resolves.toBeUndefined();
    // Never in a handover, whatever the setting.
    await expect(
      send({
        audience: { kind: "handover" } as Audience,
        vault,
        index,
        request: "ask.searches",
        build: (r: SourcedReads) => ({
          question: captureInput("question", "And then?"),
          today: today(Date.UTC(2026, 10, 7), "UTC"),
          history: r.history(marked()),
        }),
        sink: () => undefined,
      }),
    ).rejects.toThrow(HISTORY_CHANGED);
  });

  test("refused with the setting off, carried with it on", async () => {
    await expect(follow(items())).rejects.toThrow(HISTORY_CHANGED);
    settings("screenshots_to_cloud: on\n");
    await expect(follow(items())).resolves.toBeUndefined();
  });
});

describe("settings set screenshots_to_cloud", () => {
  async function run(input: Record<string, unknown>, client: "cli" | "browser" = "cli") {
    const ctx = new Context({ vault: root, cacheDir: join(dir, "cache2"), client });
    try {
      const command = COMMANDS.find((c) => c.name === "settings set");
      if (!command) throw new Error("no settings set");
      return await command.run(ctx, command.input.parse(input));
    } finally {
      ctx.close();
    }
  }
  const file = () => readFileSync(join(root, "pompom.yaml"), "utf8");

  test("from the terminal, turning it on needs the Private grant; turning it off never does", async () => {
    await expect(run({ name: "screenshots_to_cloud", value: "on" })).rejects.toThrow(
      /only with access to Private notes/,
    );
    expect(file()).not.toContain("screenshots_to_cloud");
    expect(readPolicy(vault).screenshots).toBe(false);
    setGrant(VAULT_ID, "cli", true);
    await run({ name: "screenshots_to_cloud", value: "on" });
    expect(readPolicy(vault).screenshots).toBe(true);
    setGrant(VAULT_ID, "cli", false);
    await run({ name: "screenshots_to_cloud", value: "off" });
    expect(readPolicy(vault).screenshots).toBe(false);
  });

  test("Pompom's own page turns it on without the terminal's grant", async () => {
    await run({ name: "screenshots_to_cloud", value: "on" }, "browser");
    expect(readPolicy(vault).screenshots).toBe(true);
  });
});
