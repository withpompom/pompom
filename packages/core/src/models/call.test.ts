// A model call end to end, with a fake transport and a stand-in Keychain: the log's states, the
// receipt, the key never kept, and the boundary's checks in between.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { constant } from "../privacy/boundary.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  callModel,
  KEY_ACCOUNT,
  type ModelTransport,
  ProviderError,
  removed,
  stopCalls,
  useTicket,
} from "./call.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-call-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in simulation.\n");
  put("Arm.md", "# Arm\n\nThe gripper arm needs new cables.\n");
  put("Private/Plan.md", "# Plan\n\nSECRET gripper plan.\n");
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
});

afterEach(() => {
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A Keychain stand-in, optionally slow, so things can happen while the key is read. */
const keys = (o: { key?: string | null; slow?: () => void } = {}) => ({
  get: async (account: string) => {
    o.slow?.();
    return account === KEY_ACCOUNT ? (o.key === undefined ? KEY : o.key) : null;
  },
});

/** A transport that records the exact bytes and answers with usage. */
function transport(
  reply: () => Promise<{ text: string; tokensIn?: number; tokensOut?: number }> = async () => ({
    text: "OK",
    tokensIn: 100,
    tokensOut: 20,
  }),
) {
  const seen: { bytes: string; key: string }[] = [];
  const t: ModelTransport = {
    async send({ bytes, key, ticket }) {
      // A real transport refuses a request without callModel's ticket; so does this one.
      if (!useTicket(ticket)) throw new ProviderError("failed");
      seen.push({ bytes: bytes.toString("utf8"), key });
      const r = await reply();
      return { stop: "finished", ...r };
    },
  };
  return { seen, t };
}

const ask = (t: ModelTransport, kc = keys()) =>
  callModel({
    purpose: "ask.answer",
    vault: new Vault(root),
    index,
    keychain: kc,
    transport: t,
    records: writer.records,
    build: (reads) => ({
      passages: reads.passages("gripper", 10).map((p) => p.passage),
    }),
  });

describe("a call", () => {
  test("logs its notes by path and hash, its tokens and its cost; never text or the key", async () => {
    const { seen, t } = transport();
    const r = await ask(t);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bytes).not.toMatch(/SECRET/);
    expect(r.costMicro).toBe(100 * 2 + 20 * 10);
    expect(r.receipt.items.map((i) => i.n)).toEqual([1, 2]);
    const [log] = writer.records.calls(5);
    expect(log).toMatchObject({
      purpose: "ask.answer",
      model: "claude-sonnet-5-5",
      state: "answered",
      tokensIn: 100,
      tokensOut: 20,
      costMicro: 200 + 200,
    });
    expect(log?.receipt?.items.flatMap((i) => i.notes.map((n) => n.path)).sort()).toEqual([
      "Arm.md",
      "Gripper.md",
    ]);
    // The records database holds no note text and no key.
    const raw = readFileSync(join(dir, "cache", "records.db"));
    for (const word of ["friction", "cables", "SECRET", KEY])
      expect(raw.includes(Buffer.from(word))).toBe(false);
  });

  test("the check call carries fixed text only", async () => {
    const { seen, t } = transport();
    await callModel({
      purpose: "check",
      vault: new Vault(root),
      keychain: keys(),
      transport: t,
      records: writer.records,
      build: () => ({ prompt: constant("check.prompt") }),
    });
    expect(seen[0]?.bytes).toBe(JSON.stringify({ prompt: "Reply with OK." }));
  });

  test("no key: nothing is sent, and the log says not sent", async () => {
    const { seen, t } = transport();
    await expect(ask(t, keys({ key: null }))).rejects.toMatchObject({ kind: "no_key" });
    expect(seen).toHaveLength(0);
  });

  test("a locked Keychain is a fixed message", async () => {
    const { t } = transport();
    const locked = {
      get: async () => {
        throw new Error(`security: SecKeychainSearch failed ${KEY}`);
      },
    };
    const e = (await ask(t, locked).catch((x) => x)) as ProviderError;
    expect(e.kind).toBe("keychain_locked");
    expect(e.message).not.toContain(KEY);
  });

  test("a note made private while the key is read is not sent", async () => {
    const { seen, t } = transport();
    await ask(
      t,
      keys({
        slow: () => put("Gripper.md", "# Gripper\n\nSECRET-LATE gripper now private. #health\n"),
      }),
    );
    expect(seen[0]?.bytes).not.toMatch(/SECRET/);
    expect(seen[0]?.bytes).toContain("cables");
  });

  test("the key removed after it was read: the call is not sent", async () => {
    const { seen, t } = transport();
    // A removal that starts while the key is read, and finishes before the call would go.
    await expect(
      ask(
        t,
        keys({
          slow: () => {
            stopCalls();
            removed();
          },
        }),
      ),
    ).rejects.toMatchObject({
      kind: "no_key",
    });
    expect(seen).toHaveLength(0);
    expect(writer.records.calls(1)[0]?.state).toBe("not sent");
  });

  test("an error after the request went: cost unknown; an error answer: failed, nothing charged", async () => {
    const lost = transport(async () => {
      throw new ProviderError("timeout", "unknown");
    });
    await expect(ask(lost.t)).rejects.toMatchObject({ kind: "timeout" });
    expect(writer.records.calls(1)[0]?.state).toBe("cost unknown");
    const refused = transport(async () => {
      throw new ProviderError("key_refused", "no");
    });
    await expect(ask(refused.t)).rejects.toMatchObject({ kind: "key_refused" });
    expect(writer.records.calls(1)[0]).toMatchObject({ state: "failed", costMicro: 0 });
    const spend = writer.records.spendSince(0);
    expect(spend.unknown).toBe(1);
  });

  test("anything else thrown becomes a fixed message", async () => {
    const odd = transport(async () => {
      throw new Error(`echo of SECRET text and ${KEY}`);
    });
    const e = (await ask(odd.t).catch((x) => x)) as Error;
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.message).not.toMatch(/SECRET|sk-ant/);
  });
});

describe("after Codex's review of step 15", () => {
  test("while the key is being removed, no call starts (finding 2)", async () => {
    const { seen, t } = transport();
    stopCalls();
    try {
      await expect(ask(t)).rejects.toMatchObject({ kind: "no_key" });
    } finally {
      removed();
    }
    expect(seen).toHaveLength(0);
    // Once the removal is over, calls start again (with whatever key there is).
    await ask(t);
    expect(seen).toHaveLength(1);
  });

  test("more than 30 passages: not sent, and logged as not sent (finding 5)", async () => {
    for (let i = 0; i < 35; i++)
      put(`Many/Note ${i}.md`, `# Note ${i}\n\nThe gripper, part ${i}.\n`);
    index.sync();
    const { seen, t } = transport();
    await expect(
      callModel({
        purpose: "ask.answer",
        vault: new Vault(root),
        index,
        keychain: keys(),
        transport: t,
        records: writer.records,
        build: (reads) => ({ passages: reads.passages("gripper", 40).map((p) => p.passage) }),
      }),
    ).rejects.toMatchObject({ kind: "failed" });
    expect(seen).toHaveLength(0);
    expect(writer.records.calls(1)[0]?.state).toBe("not sent");
  });

  test("the receipt and the log keep each note's id (finding 6)", async () => {
    put("Gripper.md", "---\nid: grip123456\n---\n# Gripper\n\nThe gripper friction was halved.\n");
    index.sync();
    const { t } = transport();
    const r = await ask(t);
    const ids = r.receipt.items.flatMap((i) => i.sources.map((x) => x.id)).filter(Boolean);
    expect(ids).toEqual(["grip123456"]);
    const logged = writer.records.calls(1)[0]?.receipt?.items.flatMap((i) => i.notes);
    expect(logged?.find((n) => n.path === "Gripper.md")?.id).toBe("grip123456");
  });

  test("Ask's answers use the model the vault's settings name (finding 4)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\nask_model: claude-opus-5-5\n");
    const { t } = transport();
    const r = await ask(t);
    expect(r.model).toBe("claude-opus-5-5");
    expect(r.costMicro).toBe(100 * 4 + 20 * 20);
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\nask_model: gpt-unknown\n");
    // A model not on Pompom's list is never used: the usual one is.
    expect((await ask(t)).model).toBe("claude-sonnet-5-5");
  });
});
