// The strong boundary against fake sinks that record the exact bytes they receive. The marker
// SECRET-* appears only in private text: no sink for an audience without a grant may ever see one.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { parseNote, withParseCache } from "../markdown/parse.ts";
import { search } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import type { Audience } from "./audience.ts";
import {
  type AskPassage,
  aboutOf,
  BoundaryError,
  captureInput,
  comingUp,
  constant,
  type Fields,
  Input,
  join as joinValues,
  morningTasks,
  privacyNow,
  type Receipt,
  type RequestName,
  Sourced,
  SourcedReads,
  send,
  slice,
  sourcesOf,
  stillSendable,
  today,
  WarmSearches,
  warmAskSearches,
} from "./boundary.ts";
import { classifyNote, readPolicy } from "./classify.ts";
import { grantsDir, setGrant } from "./grants.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-boundary-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const VAULT_ID = "b0nd4ryv4c1t0k2z";
let root: string;
let vault: Vault;
let n = 0;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  root = join(dir, `v${n++}`);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in simulation.\n");
  put("Private/Plan.md", "# Plan\n\nSECRET-FOLDER the gripper plan.\n");
  put("Sleep.md", "# Sleep\n\nSECRET-TAG gripper dreams. #health\n");
  vault = new Vault(root);
});

const cloud: Audience = { kind: "cloud-model" };

function indexOf(v: Vault) {
  const index = new SearchIndex(v, join(dir, `cache-${n++}`));
  index.sync();
  return index;
}

/** Send to a fake sink; return every send's exact bytes. */
async function sent(
  build: (reads: SourcedReads, attempt: number) => Fields,
  o: { request?: RequestName; audience?: Audience; index?: SearchIndex; vaultId?: string } = {},
): Promise<string[]> {
  const got: string[] = [];
  await send({
    audience: o.audience ?? cloud,
    vault,
    request: o.request ?? "ask.answer",
    build,
    sink: (b) => got.push(b.toString("utf8")),
    ...(o.index ? { index: o.index } : {}),
    ...(o.vaultId ? { vaultId: o.vaultId } : {}),
  });
  return got;
}

/** A bundle of the notes that could be read, leaving out those that read as missing. */
const bundle = (...values: (Sourced | null)[]) => ({
  passages: values.filter((v): v is Sourced => v !== null),
});

describe("what a cloud model receives", () => {
  test("public passages only: private ones are left out before ranking", async () => {
    const index = indexOf(vault);
    const got = await sent(
      (reads) => bundle(...reads.passages("gripper", 10).map((p) => p.passage)),
      { index },
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("friction was halved");
    expect(got[0]).not.toMatch(/SECRET/);
  });

  test("a long paragraph, shortened by search, is sent whole as it is now", async () => {
    const long = `Start. ${"Filler words go here. ".repeat(20)}The gripper slipped. ${"More words. ".repeat(20)}End.`;
    put("Long.md", `# Long\n\n${long}\n`);
    const index = indexOf(vault);
    const got = await sent(
      (reads) => bundle(...reads.passages("slipped", 10).map((p) => p.passage)),
      { index },
    );
    expect(JSON.parse(got[0] as string).passages.map((p: { text: string }) => p.text)).toEqual([
      long,
    ]);
  });

  test("reads exist only inside send, for the audience it sends to", async () => {
    const { SourcedReads } = await import("./boundary.ts");
    expect(
      () =>
        new (SourcedReads as unknown as new (...a: unknown[]) => unknown)({}, vault, {
          kind: "browser",
        }),
    ).toThrow(BoundaryError);
    await expect(sent(() => ({}), { audience: { kind: "browser" } })).rejects.toMatchObject({
      reason: "refused",
    });
  });

  test("a passage from an older version the index still holds is not sent (finding 2)", async () => {
    put("Gripper.md", "# Gripper\n\nSECRET-OLD gripper plans, before the tag.\n");
    const index = indexOf(vault);
    // The file changes after indexing: the old passage is no longer in it.
    put("Gripper.md", "# Gripper\n\nNothing about it now.\n");
    const got = await sent(
      (reads) => bundle(...reads.passages("gripper", 10).map((p) => p.passage)),
      { index },
    );
    expect(got).toEqual([JSON.stringify({ passages: [] })]);
  });

  test("a private note reads as missing", async () => {
    const seen: (Sourced | null)[] = [];
    const got = await sent((reads) => {
      seen.push(reads.note("Private/Plan.md"), reads.note("Sleep.md"), reads.note("Nope.md"));
      return bundle(reads.note("Gripper.md"));
    });
    expect(seen).toEqual([null, null, null]);
    expect(got[0]).not.toMatch(/SECRET/);
  });

  test("with unreadable settings a tagged note is unknown, and unknown is not sent", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health\n");
    const got = await sent((reads) => bundle(reads.note("Sleep.md"), reads.note("Gripper.md")));
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("friction was halved");
    expect(got[0]).not.toMatch(/SECRET/);
  });
});

describe("a careless request is refused", () => {
  const careless = (fields: unknown, request: RequestName = "ask.answer") =>
    send({ audience: cloud, vault, request, build: () => fields as Fields, sink: () => "sent" });

  test("a plain string where note text belongs", async () => {
    await expect(careless({ passages: ["SECRET-FOLDER copied by hand"] })).rejects.toThrow(
      BoundaryError,
    );
  });
  test("a forged value, made without the module", async () => {
    const forged = Object.create(Sourced.prototype);
    await expect(careless({ passages: [forged] })).rejects.toThrow(/Pompom's own reads/);
    expect(() => new (Sourced as unknown as new (t: object) => Sourced)({})).toThrow(BoundaryError);
  });
  test("a cast, and a value mutated after it was made", async () => {
    const got = await sent((reads) => {
      const v = reads.note("Gripper.md") as Sourced;
      expect(() => Object.assign(v, { text: "SECRET-FOLDER" })).toThrow();
      return bundle(v);
    });
    expect(got[0]).not.toMatch(/SECRET/);
    await expect(
      careless({ passages: [{ text: "x", sources: [] } as unknown as Sourced] }),
    ).rejects.toThrow();
  });
  test("a list whose own map or iterator lies (finding 1)", async () => {
    const forged = { text: "SECRET-LIST", sources: [] };
    const lying = Object.assign([forged], {
      map: () => [],
      [Symbol.iterator]: function* () {},
    });
    expect(() => joinValues(lying as unknown as Sourced[], constant("join.line"))).toThrow(
      /Pompom's own reads/,
    );
    await expect(careless({ passages: lying })).rejects.toThrow(/Pompom's own reads/);
    const empty = Object.assign([], { map: () => [forged] });
    expect(sourcesOf(joinValues(empty as unknown as Sourced[], constant("join.line")))).toEqual([]);
  });
  test("a value's sources cannot be changed through what is handed out (finding 1)", async () => {
    const got = await sent((reads) => {
      const v = reads.note("Gripper.md") as Sourced;
      const out = sourcesOf(v);
      out[0] = { path: "Elsewhere.md", hash: "x" };
      (sourcesOf(v)[0] as { path: string }).path = "Elsewhere.md";
      expect(sourcesOf(v)[0]?.path).toBe("Gripper.md");
      return bundle(v);
    });
    expect(got[0]).toContain("friction");
  });
  test("a value cannot be serialised or printed by accident", () => {
    const v = constant("join.line");
    expect(() => JSON.stringify({ v })).toThrow(BoundaryError);
    expect(String(v)).toBe("[text held by the boundary]");
  });
  test("an unknown request or field, input or a constant in the wrong field (finding 4)", async () => {
    await expect(careless({ other: 1 })).rejects.toThrow(/no field/);
    await expect(careless({ "SECRET title as a key": [] })).rejects.toThrow(/no field/);
    await expect(careless({}, "made-up" as RequestName)).rejects.toThrow(/No request/);
    await expect(careless({ question: captureInput("text", "hi") }, "ask.answer")).rejects.toThrow(
      /what you typed/,
    );
    await expect(careless({ title: constant("join.line") }, "notification")).rejects.toThrow(
      /fixed text or a notice's day/,
    );
  });
});

describe("your input", () => {
  // Card 1 of docs/private-strictness-plan.md (24 and 28 November 2026): what the user types goes as
  // written, with no check of private passages open, even when it repeats a private note's words.
  test("goes as written with no check open, private words and all, in English and Chinese", async () => {
    const typed =
      "SECRET-FOLDER the gripper plan, as I wrote it last week, and what should change in it before Friday's demo? 抓手计划要改什么";
    const got = await sent(() => ({ question: captureInput("question", typed) }), {
      request: "ask.searches",
    });
    expect(got).toEqual([JSON.stringify({ question: typed })]);
    expect(captureInput("question", "x")).toBeInstanceOf(Input);
  });
});

describe("checked again at send", () => {
  test("a note made private after it was read is not sent: the request is built again", async () => {
    const got = await sent((reads, attempt) => {
      const v = reads.note("Gripper.md");
      if (attempt === 1) put("Gripper.md", "# Gripper\n\nSECRET-LATE now private. #health\n");
      return bundle(v);
    });
    expect(got).toEqual([JSON.stringify({ passages: [] })]);
  });

  test("a note edited after it was read is sent as it is now", async () => {
    const got = await sent((reads, attempt) => {
      const v = reads.note("Gripper.md");
      if (attempt === 1) put("Gripper.md", "# Gripper\n\nNewer words.\n");
      return bundle(v);
    });
    expect(got[0]).toContain("Newer words");
  });

  test("a new private tag in the settings after reading", async () => {
    const got = await sent((reads, attempt) => {
      put("Gripper.md", "# Gripper\n\nSECRET-NEWTAG gripper. #robots\n");
      const v = reads.note("Gripper.md");
      if (attempt === 1)
        put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, robots]\n`);
      return bundle(v);
    });
    expect(got).toEqual([JSON.stringify({ passages: [] })]);
  });

  test("something that keeps changing is held, not sent", async () => {
    await expect(
      sent((reads, attempt) => {
        const v = reads.note("Gripper.md");
        put("Gripper.md", `# Gripper\n\nVersion ${attempt}.\n`);
        return bundle(v);
      }),
    ).rejects.toMatchObject({ reason: "held" });
  });
});

describe("other audiences", () => {
  test("a notification about a private task carries only the fixed text", async () => {
    const got = await sent(
      (reads) => ({
        title: constant("notification.title"),
        body: reads.note("Sleep.md") ?? constant("notification.private"),
      }),
      { request: "notification", audience: { kind: "notification" } },
    );
    expect(got).toEqual([JSON.stringify({ title: "Pompom", body: "Reminder from Pompom" })]);
  });

  test("a notification's title is a fixed text or a notice's day, never a note's words (part B)", async () => {
    await expect(
      sent(
        (reads) => ({
          title: reads.note("Gripper.md"),
          body: constant("notification.private"),
        }),
        { request: "notification", audience: { kind: "notification" } },
      ),
    ).rejects.toMatchObject({ reason: "refused" });
    const got = await sent(
      (reads) => {
        const note = reads.note("Gripper.md");
        return {
          title: note ? comingUp(note, "2026-10-21", "15:00") : constant("notification.title"),
          body: constant("notification.private"),
        };
      },
      { request: "notification", audience: { kind: "notification" } },
    );
    expect(got).toEqual([
      JSON.stringify({ title: "Coming up on Wed 21 Oct at 15:00", body: "Reminder from Pompom" }),
    ]);
  });

  test("a local model, and logs, receive nothing at all (finding 4)", async () => {
    for (const audience of [{ kind: "local-model" }, { kind: "log" }] as Audience[])
      await expect(sent(() => ({}), { audience })).rejects.toMatchObject({ reason: "refused" });
  });

  test("an outside client cannot claim a grant: closed until step 14 (finding 3)", async () => {
    await expect(
      sent((reads) => bundle(reads.note("Private/Plan.md")), {
        audience: { kind: "client", name: "unregistered", granted: true },
      }),
    ).rejects.toMatchObject({ reason: "refused" });
  });

  test("the terminal's grant comes from the records, and the caller can only narrow it; revoked mid-send, rebuilt", async () => {
    setGrant(VAULT_ID, "cli", false);
    // The caller says granted; the records say not.
    expect(
      await sent((reads) => bundle(reads.note("Private/Plan.md")), {
        audience: { kind: "cli", granted: true },
        vaultId: VAULT_ID,
      }),
    ).toEqual([JSON.stringify({ passages: [] })]);
    setGrant(VAULT_ID, "cli", true);
    expect(
      await sent(
        (reads, attempt) => {
          const v = reads.note("Private/Plan.md");
          if (attempt === 1) setGrant(VAULT_ID, "cli", false);
          return bundle(v);
        },
        { audience: { kind: "cli", granted: true }, vaultId: VAULT_ID },
      ),
    ).toEqual([JSON.stringify({ passages: [] })]);
    setGrant(VAULT_ID, "cli", true);
    const got = await sent((reads) => bundle(reads.note("Private/Plan.md")), {
      audience: { kind: "cli", granted: true },
      vaultId: VAULT_ID,
    });
    expect(got[0]).toContain("SECRET-FOLDER");
    // A caller asking without the grant gets nothing more, though the records hold one: the
    // caller's audience can only narrow.
    expect(
      await sent((reads) => bundle(reads.note("Private/Plan.md")), {
        audience: { kind: "cli", granted: false },
        vaultId: VAULT_ID,
      }),
    ).toEqual([JSON.stringify({ passages: [] })]);
  });
});

describe("slicing and joining keep their sources", () => {
  test("a slice of a join still names both notes", async () => {
    put("Other.md", "Second note.\n");
    const got = await sent(
      (reads) => {
        const a = reads.note("Gripper.md") as Sourced;
        const b = reads.note("Other.md") as Sourced;
        const joined = joinValues([a, b], constant("join.line"));
        expect(sourcesOf(joined).map((x) => x.path)).toEqual(["Gripper.md", "Other.md"]);
        const part = slice(joined, 0);
        expect(sourcesOf(part)).toHaveLength(2);
        // A joined text has no single label, so it goes where plain note text may: a notification.
        return { title: constant("notification.title"), body: part };
      },
      { request: "notification" },
    );
    expect(got[0]).toContain("Second note");
    expect(() => joinValues([], constant("notification.title"))).toThrow(/separator/);
  });
});

describe("today's date", () => {
  test("is a weekday, a date and a time zone, and nothing else can take its place", async () => {
    const { today } = await import("./boundary.ts");
    const t = today(Date.UTC(2026, 9, 8, 9), "Europe/Dublin");
    const got: string[] = [];
    await send({
      audience: { kind: "cloud-model" },
      vault,
      request: "ask.searches",
      build: () => ({ question: captureInput("question", "q"), today: t }),
      sink: (b) => got.push(b.toString("utf8")),
    }).catch(() => {});
    // A made-up string in its place is refused.
    await expect(
      send({
        audience: { kind: "cloud-model" },
        vault,
        request: "ask.searches",
        build: () => ({ today: "Thursday, with SECRET words" }),
        sink: () => {},
      }),
    ).rejects.toThrow(/today's date/);
    // A time zone name that is not one is replaced by UTC.
    expect(String(today(0, "Europe/Dublin; rm -rf"))).toBe("[text held by the boundary]");
  });
});

describe("outside clients (step 14)", () => {
  test("a client's rights come from its record: unknown, waiting or forged ids get nothing", async () => {
    const { requestClient, approveClient, setClientPrivate, revokeClient } = await import(
      "./clients.ts"
    );
    const as = (id: string, granted = true) =>
      sent((reads) => bundle(reads.note("Private/Plan.md"), reads.note("Gripper.md")), {
        audience: { kind: "client", id, granted },
        vaultId: VAULT_ID,
      });
    await expect(as("000000000000")).rejects.toThrow(/not approved/);
    const { client } = requestClient(VAULT_ID, { name: "Tester", scope: "read" });
    await expect(as(client.id)).rejects.toThrow(/not approved/);
    approveClient(VAULT_ID, client.id);
    // Approved, no Private access: the caller saying granted changes nothing.
    const got = await as(client.id, true);
    expect(got[0]).not.toMatch(/SECRET/);
    expect(got[0]).toMatch(/gripper friction/);
    // The terminal's grant is the terminal's, never a client's.
    setGrant(VAULT_ID, "cli", true);
    expect((await as(client.id, true))[0]).not.toMatch(/SECRET/);
    setClientPrivate(VAULT_ID, client.id, true);
    expect((await as(client.id, true))[0]).toMatch(/SECRET-FOLDER/);
    // A narrower caller still narrows.
    expect((await as(client.id, false))[0]).not.toMatch(/SECRET/);
    revokeClient(VAULT_ID, client.id);
    await expect(as(client.id)).rejects.toThrow(/not approved/);
  });
});

describe("one file, two paths (step 14 review)", () => {
  test("a Private note asked for in other case, or through a linked folder, is never sent", async () => {
    const { symlinkSync } = await import("node:fs");
    symlinkSync(join(root, "Private"), join(root, "Linked"));
    const got = await sent((reads) =>
      bundle(
        reads.note("private/Plan.md"),
        reads.note("PRIVATE/Plan.md"),
        reads.note("Linked/Plan.md"),
        reads.note("Gripper.md"),
      ),
    );
    expect(got[0]).not.toMatch(/SECRET/);
    expect(got[0]).toMatch(/gripper friction/);
    expect(() => vault.readExact("Linked/Plan.md")).toThrow();
    expect(vault.readExact("Gripper.md").toString()).toMatch(/gripper friction/);
  });

  test("the folder rule ignores case and Unicode form, and only the folder counts", async () => {
    const { inPrivateFolder } = await import("../vault/private.ts");
    for (const p of ["Private/a.md", "private/a.md", "PRIVATE/x/y.md", "Private"])
      expect(inPrivateFolder(p)).toBe(true);
    for (const p of ["Privateer.md", "Notes/Private/a.md", "privacy/a.md"])
      expect(inPrivateFolder(p)).toBe(false);
  });
});

describe("gate review", () => {
  test("a note the index counts as unknown is never sent, whatever its file alone says", async () => {
    put("Clash.md", "# Clash\n\nUNKNOWN-MARKER public by its file.\n");
    const index = indexOf(vault);
    // As the index counts two notes whose names clash: unknown.
    index.db.prepare("update notes set private = 2 where path = ?").run("Clash.md");
    const got = await sent((reads) => bundle(reads.note("Clash.md"), reads.note("clash.md")), {
      index,
    });
    // Asked for in other case, it is the same file and the same verdict.
    expect(got[0]).not.toMatch(/UNKNOWN-MARKER/);
    index.close();
  });
});

test("Ask's passages must carry a label: a slice or a join, which has none, is refused", async () => {
  await expect(
    sent((reads) => {
      const a = reads.note("Gripper.md") as Sourced;
      return { passages: [slice(a, 0)] };
    }),
  ).rejects.toThrow(/labelled passages/);
});

test("a note the index failed to read is unknown whatever the spelling asked for", async () => {
  put("Failed.md", "# Failed\n\nFAILED-MARKER public by its file.\n");
  const index = indexOf(vault);
  index.db.prepare("insert into failed(path) values (?)").run("Failed.md");
  const got = await sent((reads) => bundle(reads.note("failed.md"), reads.note("Failed.md")), {
    index,
  });
  expect(got[0]).not.toMatch(/FAILED-MARKER/);
  index.close();
});

// Mutation testing (recorded in a private test report) found these rules unguarded.
describe("what mutation testing found unguarded", () => {
  /** One send: its bytes parsed, its receipt, and how many times it was built. */
  async function once(
    build: (reads: SourcedReads, attempt: number) => Fields,
    o: Partial<Pick<Parameters<typeof send>[0], "audience" | "request" | "index" | "vaultId">> & {
      attempts?: number;
      during?: () => void;
    } = {},
  ) {
    let builds = 0;
    let got: { json: Record<string, unknown>; receipt: Receipt } | undefined;
    await send({
      audience: o.audience ?? cloud,
      vault,
      request: o.request ?? "notification",
      build: (reads, attempt) => {
        builds++;
        return build(reads, attempt);
      },
      sink: (b, receipt) => {
        o.during?.();
        got = { json: JSON.parse(b.toString("utf8")), receipt };
      },
      ...(o.index ? { index: o.index } : {}),
      ...(o.vaultId ? { vaultId: o.vaultId } : {}),
      ...(o.attempts ? { attempts: o.attempts } : {}),
    });
    if (!got) throw new Error("nothing sent");
    return { ...got, builds };
  }
  const refusal = (f: () => unknown) => {
    try {
      f();
    } catch (error) {
      return error;
    }
    throw new Error("not refused");
  };
  const granted: Audience = { kind: "cli", granted: true };

  test("a boundary error says it is one, and why", () => {
    const e = refusal(() => constant("no.such.constant"));
    expect(e).toBeInstanceOf(BoundaryError);
    expect(e).toMatchObject({
      name: "BoundaryError",
      reason: "refused",
      message: 'No constant called "no.such.constant".',
    });
    expect(refusal(() => new (Sourced as unknown as new (t: object) => Sourced)({}))).toMatchObject(
      {
        reason: "refused",
        message: "Only Pompom's own reads make these.",
      },
    );
    expect(refusal(() => JSON.stringify(constant("join.line")))).toMatchObject({
      reason: "refused",
      message: "A sourced value can only be sent through the boundary.",
    });
    const Reads = SourcedReads as unknown as new (...a: unknown[]) => SourcedReads;
    expect(refusal(() => new Reads({}, vault, cloud, { tags: [], revision: "x" }))).toMatchObject({
      reason: "refused",
      message: "Only send makes these reads.",
    });
  });

  test("each fixed text says what it says, and goes only in its own fields", async () => {
    const body = async (id: string) =>
      (await once(() => ({ title: constant("notification.title"), body: constant(id) }))).json.body;
    expect(await body("notification.private")).toBe("Reminder from Pompom");
    expect(await body("notification.missed")).toBe(
      "Reminders were missed while the computer was asleep or off. They are in Today.",
    );
    expect(await body("notification.test")).toBe("Notifications from Pompom are working.");
    expect(await body("notification.held")).toBe(
      "Reminders came in while you focused. They are in Pompom.",
    );
    const asTitle = await once(() => ({ title: constant("notification.private") }));
    expect(asTitle.json).toEqual({ title: "Reminder from Pompom" });
    for (const wrong of ["notification.title", "join.line", "check.prompt"])
      await expect(body(wrong)).rejects.toMatchObject({ reason: "refused" });
    await expect(once(() => ({ title: constant("notification.missed") }))).rejects.toThrow(
      /fixed text or a notice's day/,
    );
    const check = await once(() => ({ prompt: constant("check.prompt") }), { request: "check" });
    expect(check.json).toEqual({ prompt: "Reply with OK." });
    await expect(
      once(() => ({ prompt: constant("notification.title") }), { request: "check" }),
    ).rejects.toThrow(/fixed text made for it/);
  });

  test("joins use their separator, the paragraph one by default; slices cut", async () => {
    put("Other.md", "Second.");
    put("Third.md", "Third.");
    const { json } = await once((reads) => {
      const a = reads.note("Other.md") as Sourced;
      const b = reads.note("Third.md") as Sourced;
      return {
        title: constant("notification.title"),
        body: joinValues(
          [joinValues([a, b]), joinValues([a, b], constant("join.line")), slice(a, 1, 4)],
          constant("join.line"),
        ),
      };
    });
    expect(json.body).toBe("Second.\n\nThird.\nSecond.\nThird.\neco");
  });

  test("a join refuses what is not a list or not a separator, and stops at 10,000 items", async () => {
    expect(refusal(() => joinValues({} as unknown as Sourced[]))).toMatchObject({
      reason: "refused",
      message: "Expected a list.",
    });
    // A list with a hole in it: the hole is not note text.
    expect(refusal(() => joinValues(new Array(1) as Sourced[]))).toBeInstanceOf(BoundaryError);
    for (const sep of ["\n", null, today(0, "UTC")])
      expect(
        refusal(() => joinValues([], sep as unknown as ReturnType<typeof constant>)),
      ).toMatchObject({
        reason: "refused",
      });
    put("Other.md", "x");
    const { json } = await once((r) => {
      const a = r.note("Other.md") as Sourced;
      return {
        title: constant("notification.title"),
        body: joinValues(new Array(10_001).fill(a), constant("join.line")),
      };
    });
    expect((json.body as string).split("\n")).toHaveLength(10_000);
  });

  test("today's date: the zone as given when it is a zone's name, a day of one or two digits", async () => {
    const date = async (at: number, zone: string) =>
      (await once(() => ({ today: today(at, zone) }), { request: "ask.searches" })).json.today;
    expect(await date(Date.UTC(2026, 9, 8, 9), "Europe/Dublin")).toBe(
      "Thursday, 8 October 2026 (Europe/Dublin)",
    );
    expect(await date(Date.UTC(2026, 9, 21, 12), "America/Argentina/Buenos_Aires")).toBe(
      "Wednesday, 21 October 2026 (America/Argentina/Buenos_Aires)",
    );
    expect(await date(Date.UTC(2026, 9, 21, 12), "Europe/Dublin; rm -rf")).toBe(
      "Wednesday, 21 October 2026 (UTC)",
    );
    expect(await date(Date.UTC(2026, 9, 21, 12), "Europe/Dub/lin/x")).toBe(
      "Wednesday, 21 October 2026 (UTC)",
    );
    expect(await date(Date.UTC(2026, 9, 21, 12), "Etc/GMT+5")).toBe(
      "Wednesday, 21 October 2026 (Etc/GMT+5)",
    );
    await expect(
      once(() => ({ today: constant("notification.title") }), { request: "ask.searches" }),
    ).rejects.toMatchObject({ reason: "refused", message: '"today" takes today\'s date.' });
  });

  test("a notice's day: every weekday and month, a time or none, and nothing that is not one", async () => {
    const title = async (day: string, time?: string) =>
      (
        await once((reads) => ({
          title: comingUp(reads.note("Gripper.md") as Sourced, day, time),
        }))
      ).json.title;
    const week = await Promise.all(
      ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-22", "2026-10-23", "2026-10-24"].map(
        (d) => title(d),
      ),
    );
    expect(week).toEqual([
      "Coming up on Sun 18 Oct",
      "Coming up on Mon 19 Oct",
      "Coming up on Tue 20 Oct",
      "Coming up on Thu 22 Oct",
      "Coming up on Fri 23 Oct",
      "Coming up on Sat 24 Oct",
    ]);
    const months = await Promise.all(
      ["01", "02", "03", "04", "05", "06", "07", "08", "09", "11", "12"].map((m) =>
        title(`2026-${m}-01`, "23:59"),
      ),
    );
    expect(months.map((t) => (t as string).split(" ")[5])).toEqual([
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Nov",
      "Dec",
    ]);
    expect(months[0]).toBe("Coming up on Thu 1 Jan at 23:59");
    for (const [day, time] of [
      ["x2026-10-21", "15:00"],
      ["2026-10-21x", "15:00"],
      ["2026-10-21", "x15:00"],
      ["2026-10-21", "15:00x"],
      ["2026-10-21", "24:00"],
      ["2026-10-21", "29:00"],
      ["21 October", "15:00"],
    ] as const)
      await expect(title(day, time)).rejects.toMatchObject({
        reason: "refused",
        message: "A notice's day could not be written.",
      });
    await expect(title("2026-02-30")).rejects.toMatchObject({
      reason: "refused",
      message: "Not a day.",
    });
    await expect(
      once(() => ({
        title: comingUp(constant("notification.title") as unknown as Sourced, "2026-10-21"),
      })),
    ).rejects.toMatchObject({ reason: "refused" });
  });

  test("a note whose text reads like a notice's day is still a note's words, not a title", async () => {
    put("Looks.md", "Coming up on Wed 21 Oct");
    await expect(once((reads) => ({ title: reads.note("Looks.md") as Sourced }))).rejects.toThrow(
      /fixed text or a notice's day/,
    );
    for (const plain of ["Pompom", "Coming up on Wed 21 Oct"])
      await expect(once(() => ({ title: plain }))).rejects.toBeInstanceOf(BoundaryError);
  });

  test("one word per idea (reminders Part C): a notice's title says Coming up, never Today's Later or another word for it", async () => {
    // Later is Today's fold for the days after; it never titles a notification.
    for (const words of [
      "Later on Mon 9 Nov",
      "Later · 2 tasks in the next 14 days",
      "Upcoming on Wed 21 Oct",
      "Coming up on Wed 21 Oct, later",
    ])
      await expect(once(() => ({ title: words }))).rejects.toBeInstanceOf(BoundaryError);
    const titled = await once((reads) => ({
      title: comingUp(reads.note("Gripper.md") as Sourced, "2026-11-09", "09:00"),
    }));
    expect(titled.json.title).toBe("Coming up on Mon 9 Nov at 09:00");
  });

  test("the morning notice (reminders B4): a count and at most two tasks' words, each bound to its note; a private one only counted", async () => {
    const audience = { kind: "notification" } as Audience;
    const words = (reads: SourcedReads, path: string, from: string, to: string) => {
      const note = reads.note(path) as Sourced;
      const at = vault.readBytes(path).toString("utf8");
      return slice(note, at.indexOf(from), at.indexOf(to, at.indexOf(from)) + to.length);
    };
    put("Shop.md", "- [ ] Buy milk\n- [ ] Call the bank\n");
    const got = await once(
      (reads) => ({
        title: constant("notification.title"),
        body: morningTasks(4, [
          words(reads, "Shop.md", "Buy", "milk"),
          words(reads, "Shop.md", "Call", "bank"),
        ]),
      }),
      { audience },
    );
    expect(got.json).toEqual({
      title: "Pompom",
      body: "4 tasks today: Buy milk, Call the bank, and 2 more",
    });
    const one = await once(
      (reads) => ({
        title: constant("notification.title"),
        body: morningTasks(1, [words(reads, "Shop.md", "Buy", "milk")]),
      }),
      { audience },
    );
    expect(one.json).toEqual({ title: "Pompom", body: "1 task today: Buy milk" });
    // Only private tasks: counted, no words.
    const counted = await once(
      () => ({ title: constant("notification.title"), body: morningTasks(2, []) }),
      {
        audience,
      },
    );
    expect(counted.json).toEqual({ title: "Pompom", body: "2 tasks today" });
    // Tasks with no time from earlier days (19 November 2026): only ever counted, after today's.
    const withEarlier = await once(
      (reads) => ({
        title: constant("notification.title"),
        body: morningTasks(3, [words(reads, "Shop.md", "Buy", "milk")], 2),
      }),
      { audience },
    );
    expect(withEarlier.json).toEqual({
      title: "Pompom",
      body: "3 tasks today: Buy milk, and 2 more · 2 overdue",
    });
    for (const [today, earlier, body] of [
      [0, 2, "2 overdue tasks"],
      [0, 1, "1 overdue task"],
      [1, 1, "1 task today · 1 overdue"],
    ] as const) {
      const only = await once(
        () => ({
          title: constant("notification.title"),
          body: morningTasks(today, [], earlier),
        }),
        { audience },
      );
      expect(only.json).toEqual({ title: "Pompom", body });
    }
    // Never nothing to say, never a name for a task of an earlier day, never a count past bounds.
    expect(() => morningTasks(0, [], 0)).toThrow(BoundaryError);
    expect(() => morningTasks(1, [], -1)).toThrow(BoundaryError);
    expect(() => morningTasks(1, [], 1.5)).toThrow(BoundaryError);
    // Past 9,999 earlier ones it says so, never a count that looks exact.
    const many = await once(
      () => ({ title: constant("notification.title"), body: morningTasks(0, [], 12_345) }),
      { audience },
    );
    expect(many.json).toEqual({ title: "Pompom", body: "9999+ overdue tasks" });
    expect(() => morningTasks(10_000, [], 0)).toThrow(BoundaryError);
    // Its words are a note's: a note made private as it is sent is checked again, and sends none.
    const late = await once(
      (reads, attempt) => {
        // Read first, then made private before it goes: checked again, rebuilt, and none sent.
        const note = reads.note("Shop.md");
        if (attempt === 1) put("Shop.md", "- [ ] SECRET-SHOP milk #health\n");
        return {
          title: constant("notification.title"),
          body: note ? morningTasks(1, [slice(note, 6, 14)]) : constant("notification.morning"),
        };
      },
      { audience },
    );
    expect(late.json).toEqual({ title: "Pompom", body: "Tasks for today are in Pompom." });
    expect(late.builds).toBe(2);
    // Never more names than two, nor than tasks, nor a count of none; never plain text.
    for (const [n, k] of [
      [0, 0],
      [1, 2],
      [5, 3],
    ] as const)
      await expect(
        once(
          (reads) => ({
            title: constant("notification.title"),
            body: morningTasks(
              n,
              Array.from({ length: k }, () => words(reads, "Gripper.md", "The", "gripper")),
            ),
          }),
          { audience },
        ),
      ).rejects.toMatchObject({ reason: "refused" });
    await expect(
      once(() => ({ body: morningTasks(1, ["Buy milk" as unknown as Sourced]) }), { audience }),
    ).rejects.toMatchObject({ reason: "refused" });
    // A list whose own map stands in other text is read as a plain list, and refused.
    const forged = Object.assign([] as Sourced[], {
      map: () => [{ text: "SECRET-FORGED", sources: [] }],
    });
    await expect(
      once(() => ({ body: morningTasks(1, forged) }), { audience }),
    ).resolves.toMatchObject({ json: { body: "1 task today" } });
  });

  test("a notice's title and body are checked again at send, with their note", async () => {
    // Made private after the title was built from it: rebuilt, and the note is left out.
    const t = await once((reads, attempt) => {
      const note = reads.note("Gripper.md");
      if (attempt === 1) put("Gripper.md", "# Gripper\n\nSECRET-LATE. #health\n");
      return {
        title: note ? comingUp(note, "2026-10-21") : constant("notification.title"),
        body: note ?? constant("notification.private"),
      };
    });
    expect(t.json).toEqual({ title: "Pompom", body: "Reminder from Pompom" });
    expect(t.builds).toBe(2);
    // The title alone, with a fixed body: its note is still checked again.
    put("Gripper.md", "# Gripper\n\nPublic once more.\n");
    const alone = await once((reads, attempt) => {
      const note = reads.note("Gripper.md");
      if (attempt === 1) put("Gripper.md", "# Gripper\n\nSECRET-LATE. #health\n");
      return {
        title: note ? comingUp(note, "2026-10-21") : constant("notification.title"),
        body: constant("notification.private"),
      };
    });
    expect(alone.json).toEqual({ title: "Pompom", body: "Reminder from Pompom" });
    put("Gripper.md", "# Gripper\n\nPublic again.\n");
    const b = await once((reads, attempt) => {
      const note = reads.note("Gripper.md");
      if (attempt === 1) put("Gripper.md", "# Gripper\n\nSECRET-LATE. #health\n");
      return {
        title: constant("notification.title"),
        body: note ?? constant("notification.private"),
      };
    });
    expect(b.json).toEqual({ title: "Pompom", body: "Reminder from Pompom" });
  });

  test("the receipt names each item and its notes, with a note's id, and constants with none", async () => {
    put("Ided.md", "---\nid: abc123\n---\n# Ided\n\nWords.\n");
    const { receipt, json } = await once((reads) => {
      const note = reads.note("Ided.md") as Sourced;
      return { title: comingUp(note, "2026-10-21"), body: note };
    });
    expect(json.title).toBe("Coming up on Wed 21 Oct");
    const src = { path: "Ided.md", hash: expect.stringMatching(/^[0-9a-f]{64}$/), id: "abc123" };
    expect(receipt.items).toEqual([
      { field: "title", n: 1, sources: [src] },
      { field: "body", n: 1, sources: [src] },
    ]);
    expect(receipt.sources).toEqual([src]);
    const fixed = await once(() => ({
      title: constant("notification.title"),
      body: constant("notification.private"),
    }));
    expect(fixed.receipt).toEqual({
      items: [
        { field: "title", n: 1, sources: [] },
        { field: "body", n: 1, sources: [] },
      ],
      sources: [],
    });
    const bundled = await once((reads) => ({ passages: [reads.note("Ided.md") as Sourced] }), {
      request: "bundle",
    });
    expect(bundled.receipt.items).toEqual([{ field: "passages", n: 1, sources: [src] }]);
    expect(bundled.json).toEqual({
      passages: [
        {
          from: "yours",
          untrusted: false,
          inferred: false,
          note: "Ided.md",
          title: "Ided",
          heading: "",
          link: "[[Ided]]",
          text: "---\nid: abc123\n---\n# Ided\n\nWords.\n",
        },
      ],
    });
    const asked = await once((reads) => ({ passages: [reads.note("Ided.md") as Sourced] }), {
      request: "ask.answer",
    });
    expect(asked.json).toEqual({
      passages: [{ text: "---\nid: abc123\n---\n# Ided\n\nWords.\n", from: "yours" }],
    });
    expect(asked.receipt.items).toEqual([{ field: "passages", n: 1, sources: [src] }]);
  });

  test("only a note is labelled and carries an id: a file that is not one, read with the grant, is not", async () => {
    setGrant(VAULT_ID, "cli", true);
    put("Attachments/a.md.png", "---\nid: abc123\n---\nx");
    const opts = { audience: granted, vaultId: VAULT_ID };
    await expect(
      once((reads) => ({ passages: [reads.note("Attachments/a.md.png") as Sourced] }), {
        ...opts,
        request: "bundle",
      }),
    ).rejects.toThrow(/passages from Pompom's own reads/);
    const { receipt } = await once(
      (reads) => ({
        title: constant("notification.title"),
        body: reads.note("Attachments/a.md.png") as Sourced,
      }),
      opts,
    );
    expect(receipt.items[1]?.sources[0]).not.toHaveProperty("id");
    setGrant(VAULT_ID, "cli", false);
  });

  test("a request is a set of named fields of the right kinds, or refused with a reason", async () => {
    const refused = (fields: unknown, request: RequestName = "notification") =>
      once(() => fields as Fields, { request });
    await expect(refused(null)).rejects.toMatchObject({
      reason: "refused",
      message: "A request is a set of fields.",
    });
    await expect(refused("ab")).rejects.toMatchObject({ message: "A request is a set of fields." });
    await expect(refused({ x: 1 })).rejects.toMatchObject({ reason: "refused" });
    await expect(refused({ body: "plain words" })).rejects.toMatchObject({
      reason: "refused",
      message: '"body" takes note text from Pompom\'s own reads, not a plain value.',
    });
    await expect(refused({ body: constant("join.line") })).rejects.toMatchObject({
      reason: "refused",
    });
    await expect(refused({ passages: ["plain"] }, "bundle")).rejects.toBeInstanceOf(BoundaryError);
    await expect(refused({ passages: [constant("join.line")] }, "bundle")).rejects.toMatchObject({
      reason: "refused",
    });
    await expect(refused({ passages: ["plain"] }, "ask.answer")).rejects.toMatchObject({
      reason: "refused",
    });
    await expect(refused({ question: "plain" }, "ask.searches")).rejects.toMatchObject({
      reason: "refused",
      message: '"question" takes what you typed for it.',
    });
    await expect(
      once((reads) => ({ passages: [slice(reads.note("Gripper.md") as Sourced, 0)] }), {
        request: "bundle",
      }),
    ).rejects.toMatchObject({ reason: "refused" });
  });

  test("your input goes from the terminal as from the screen, with or without the grant (card 2)", async () => {
    const q = { question: captureInput("question", "what is in the gripper plan for next week") };
    for (const on of [true, false]) {
      setGrant(VAULT_ID, "cli", on);
      const { json } = await once(() => q, {
        request: "ask.searches",
        audience: { kind: "cli", granted: on },
        vaultId: VAULT_ID,
      });
      expect(json).toEqual({ question: "what is in the gripper plan for next week" });
    }
  });

  test("audiences that may not send through it are told so", async () => {
    await expect(once(() => ({}), { audience: { kind: "log" } })).rejects.toMatchObject({
      reason: "refused",
      message: "Nothing may be sent there.",
    });
    for (const audience of [{ kind: "backup", encrypted: true }, { kind: "browser" }] as Audience[])
      await expect(once(() => ({}), { audience })).rejects.toMatchObject({
        reason: "refused",
        message: "That audience does not send through the boundary.",
      });
    await expect(once(() => ({}), { request: "nope" as RequestName })).rejects.toMatchObject({
      reason: "refused",
    });
  });

  test("it tries as many times as it is told before it holds", async () => {
    const changing = (until: number) => (reads: SourcedReads, attempt: number) => {
      const v = reads.note("Gripper.md");
      if (attempt < until) put("Gripper.md", `# Gripper\n\nVersion ${n++}.\n`);
      return { title: constant("notification.title"), body: v ?? constant("notification.private") };
    };
    expect((await once(changing(3))).builds).toBe(3);
    expect((await once(changing(2), { attempts: 2 })).builds).toBe(2);
    await expect(once(changing(3), { attempts: 2 })).rejects.toMatchObject({
      reason: "held",
      message: "Notes kept changing while this was prepared. Try again.",
    });
  });

  test("a note the index comes to count as unknown while a request is built is not sent", async () => {
    const index = indexOf(vault);
    const { json, builds } = await once(
      (reads, attempt) => {
        const v = reads.note("Gripper.md");
        if (attempt === 1)
          index.db.prepare("update notes set private = 2 where path = ?").run("Gripper.md");
        return {
          title: constant("notification.title"),
          body: v ?? constant("notification.private"),
        };
      },
      { index },
    );
    expect(builds).toBe(2);
    expect(json.body).toBe("Reminder from Pompom");
    index.close();
  });

  test("a grant given again while a request is built makes it build again", async () => {
    setGrant(VAULT_ID, "cli", true);
    const { builds, json } = await once(
      (reads, attempt) => {
        if (attempt === 1) setGrant(VAULT_ID, "cli", true);
        return {
          title: constant("notification.title"),
          body: reads.note("Private/Plan.md") as Sourced,
        };
      },
      { audience: granted, vaultId: VAULT_ID },
    );
    expect(builds).toBe(2);
    expect(json.body).toMatch(/SECRET-FOLDER/);
    setGrant(VAULT_ID, "cli", false);
  });

  test("an outside client whose access changes while a request is built is refused", async () => {
    const { requestClient, approveClient, setClientPrivate } = await import("./clients.ts");
    const { client } = requestClient(VAULT_ID, { name: "Changer", scope: "read" });
    approveClient(VAULT_ID, client.id);
    await expect(
      once(
        (reads, attempt) => {
          if (attempt === 1) setClientPrivate(VAULT_ID, client.id, true);
          return {
            title: constant("notification.title"),
            body: reads.note("Gripper.md") as Sourced,
          };
        },
        { audience: { kind: "client", id: client.id, granted: false }, vaultId: VAULT_ID },
      ),
    ).rejects.toMatchObject({
      reason: "refused",
      message: "This client's access changed. Try again.",
    });
  });

  test("the bytes are handed over under the grant lock for an audience with a grant, and only then", async () => {
    const lock = join(grantsDir(), `${VAULT_ID}.json.lock`);
    const held: boolean[] = [];
    const fixed = () => ({ title: constant("notification.title") });
    await once(fixed, {
      audience: granted,
      vaultId: VAULT_ID,
      during: () => held.push(existsSync(lock)),
    });
    await once(fixed, { vaultId: VAULT_ID, during: () => held.push(existsSync(lock)) });
    expect(held).toEqual([true, false]);
  });

  test("still sendable: a note as it was read, and no longer once it changes", () => {
    const bytes = vault.readExact("Gripper.md");
    const hash = createHash("sha256").update(bytes).digest("hex");
    expect(stillSendable(vault, cloud, [{ path: "Gripper.md", hash }])).toBe(true);
    expect(stillSendable(vault, cloud, [{ path: "Gripper.md", hash: "0" }])).toBe(false);
    expect(stillSendable(vault, cloud, [{ path: "Gone.md", hash }])).toBe(false);
  });

  test("whose words: outside, a saved answer, an agent's, the Guidelines note, or yours", () => {
    const about = (
      path: string,
      properties: Record<string, unknown> = {},
      heading: string[] = [],
    ) => aboutOf(path, "T", heading, properties);
    expect(about("A.md")).toEqual({
      from: "yours",
      untrusted: false,
      inferred: false,
      note: "A.md",
      title: "T",
      heading: "",
      link: "[[A]]",
    });
    for (const props of [{ source: "" }, { url: null }, { source: 1, url: 2 }])
      expect(about("A.md", props)).toMatchObject({
        from: "outside",
        untrusted: true,
        inferred: false,
      });
    expect(about("Inbox/A.md")).toMatchObject({ from: "outside", untrusted: true });
    expect(about("Notes/Inbox/A.md")).toMatchObject({ from: "yours", untrusted: false });
    expect(about("A.md", { kind: "answer" })).toEqual(
      expect.objectContaining({ from: "agent", agent: "pompom", inferred: true }),
    );
    expect(about("A.md", { kind: "answer", source: "x" })).toMatchObject({
      from: "outside",
      inferred: false,
    });
    expect(about("A.md", { kind: "note" })).toMatchObject({ from: "yours", inferred: false });
    expect(about("A.md", { created_by: "  Scout  " })).toMatchObject({
      from: "agent",
      agent: "Scout",
    });
    expect(about("A.md", { created_by: "x".repeat(70) }).agent).toBe("x".repeat(60));
    // A file's address holds its key, however the parameter is written.
    for (const k of [
      "?k=",
      "?%6b=",
      "?%6B=",
      "%3fk=",
      "&k%3d",
      "%26%6b%3D",
      "%3F%256b%3D",
      "%253f%25256B%253d",
    ])
      expect(about("A.md", { created_by: `/f${k}${"a".repeat(43)}` }).agent, k).toBe("an agent");
    expect(about("A.md", { created_by: 7 })).not.toHaveProperty("agent");
    expect(about("A.md", { created_by: 7 }).from).toBe("yours");
    expect(about("AGENTS.md", { created_by: "Pompom" })).toMatchObject({ from: "yours" });
    expect(about("AGENTS.md", { created_by: "Pompom" })).not.toHaveProperty("agent");
    expect(about("Notes/AGENTS.md", { created_by: "Pompom" })).toMatchObject({ from: "agent" });
  });

  test("a link back: the note and its last heading, unless that is the title or cannot be written", () => {
    const link = (path: string, heading: string[]) => aboutOf(path, "T", heading, {}).link;
    expect(link("Notes/A.md", [])).toBe("[[Notes/A]]");
    expect(link("A.MD", [])).toBe("[[A]]");
    expect(link("A.md.txt", [])).toBe("[[A.md.txt]]");
    expect(link("A.md", ["T", "Part", "Bit"])).toBe("[[A#Bit]]");
    expect(link("A.md", ["Part", "T"])).toBe("[[A]]");
    expect(link("A.md", ["Part", "x|y"])).toBe("[[A]]");
    for (const bad of [
      "a[b.md",
      "a]b.md",
      "a|b.md",
      "a#b.md",
      "a^b.md",
      "a\nb.md",
      "a\rb.md",
      ".md",
    ])
      expect(link(bad, [])).toBe("");
  });

  test("the heading path leaves out a first heading that is the title, joined by ›", () => {
    const heading = (h: string[]) => aboutOf("A.md", "T", h, {}).heading;
    expect(heading(["T", "Part", "Bit"])).toBe("Part › Bit");
    expect(heading(["Part", "Bit"])).toBe("Part › Bit");
    expect(heading(["T"])).toBe("");
  });
});

describe("what mutation testing found unguarded: choosing passages", () => {
  /** What a build saw, and the request it made. */
  async function chosen<T>(pick: (reads: SourcedReads) => T, index?: SearchIndex): Promise<T> {
    let out: T | undefined;
    await send({
      audience: cloud,
      vault,
      request: "check",
      build: (reads) => {
        out = pick(reads);
        return { prompt: constant("check.prompt") };
      },
      sink: () => {},
      ...(index ? { index } : {}),
    });
    return out as T;
  }
  const texts = (ps: Sourced[]) =>
    ps.map((p) => {
      let text = "";
      send({
        audience: cloud,
        vault,
        request: "notification",
        build: () => ({ title: constant("notification.title"), body: p }),
        sink: (b) => {
          text = JSON.parse(b.toString("utf8")).body;
        },
      });
      return text;
    });

  test("passages need the index, and say so", async () => {
    for (const pick of [
      (r: SourcedReads) => r.passages("gripper", 3),
      (r: SourcedReads) => r.askPassages(["gripper"], { max: 3, perNote: 1, maxChars: 9999 }),
    ])
      await expect(chosen(pick)).rejects.toMatchObject({
        reason: "refused",
        message: "Passages need the search index.",
      });
  });

  test("a hidden note cannot take a public one's place in a short list", async () => {
    put(
      "Private/Gripper friction.md",
      "# Gripper friction\n\nThe gripper friction was halved in simulation.\n",
    );
    const index = indexOf(vault);
    // Ranked among every note, the private one comes first.
    expect(search(index, "gripper friction", { limit: 1 })[0]?.path).toBe(
      "Private/Gripper friction.md",
    );
    const got = await chosen((r) => r.passages("gripper friction", 1), index);
    expect(got.map((g) => g.path)).toEqual(["Gripper.md"]);
    index.close();
  });

  test("a labelled note is a note: anything else, or a note that cannot be read, is none", async () => {
    put("Data.md.txt", "Plain words.\n");
    const got = await chosen((r) => [
      r.labelledNote("Data.md.txt"),
      r.labelledNote("Gone.md"),
      r.labelledNote("Private/Plan.md"),
    ]);
    expect(got).toEqual([null, null, null]);
    // Not a note, though the terminal with the grant may read it.
    setGrant(VAULT_ID, "cli", true);
    let granted: unknown;
    await send({
      audience: { kind: "cli", granted: true },
      vault,
      vaultId: VAULT_ID,
      request: "check",
      build: (r) => {
        granted = [r.labelledNote("Data.md.txt"), r.note("Data.md.txt") === null];
        return { prompt: constant("check.prompt") };
      },
      sink: () => {},
    });
    setGrant(VAULT_ID, "cli", false);
    expect(granted).toEqual([null, false]);
    const { json } = await (async () => {
      let j: Record<string, unknown> = {};
      await send({
        audience: cloud,
        vault,
        request: "note",
        build: (r) => ({ note: [r.labelledNote("Gripper.md") as Sourced] }),
        sink: (b) => {
          j = JSON.parse(b.toString("utf8"));
        },
      });
      return { json: j };
    })();
    expect(json).toEqual({
      note: [
        {
          from: "yours",
          untrusted: false,
          inferred: false,
          note: "Gripper.md",
          title: "Gripper",
          heading: "",
          link: "[[Gripper]]",
          text: "# Gripper\n\nThe gripper friction was halved in simulation.\n",
        },
      ],
    });
  });

  test("Ask's passages: at most max, at most perNote from a note, within maxChars, each titled with its headings", async () => {
    put(
      "Arm.md",
      "# Arm\n\n## Wrist\n\nThe gripper wrist turns the gripper slowly.\n\nThe gripper wrist was oiled.\n\n### Joint\n\nThe gripper joint holds the gripper wrist.\n",
    );
    put("Hand.md", "# Hand\n\nThe gripper hand and the gripper wrist.\n");
    const index = indexOf(vault);
    const ask = (o: { max: number; perNote: number; maxChars: number }) =>
      chosen((r) => r.askPassages(["gripper wrist"], o), index);
    const all = await ask({ max: 10, perNote: 10, maxChars: 99_999 });
    const arm = all.filter((p) => p.path === "Arm.md");
    expect(arm.length).toBeGreaterThan(1);
    expect(new Set(all.map((p) => `${p.path}:${p.pos}`)).size).toBe(all.length);
    const joint = all.find((p) => p.headingPath.includes("Joint"));
    expect(joint?.headingPath).toEqual(["Arm", "Wrist", "Joint"]);
    expect(texts([joint?.passage as Sourced])[0]).toBe(
      "Arm › Arm › Wrist › Joint\n\nThe gripper joint holds the gripper wrist.",
    );
    expect(texts(all.filter((p) => p.path === "Hand.md").map((p) => p.passage))[0]).toBe(
      "Hand › Hand\n\nThe gripper hand and the gripper wrist.",
    );
    expect(await ask({ max: 2, perNote: 10, maxChars: 99_999 })).toHaveLength(2);
    const one = await ask({ max: 10, perNote: 1, maxChars: 99_999 });
    expect(one.filter((p) => p.path === "Arm.md")).toHaveLength(1);
    // Each passage counts as sent: its JSON and 16 characters.
    const first = all[0] as (typeof all)[number];
    const size = JSON.stringify(texts([first.passage])[0]).length + 16;
    expect(await ask({ max: 10, perNote: 10, maxChars: size - 1 })).not.toContainEqual(
      expect.objectContaining({ path: first.path, pos: first.pos }),
    );
    const exact = await ask({ max: 10, perNote: 10, maxChars: size });
    expect(exact[0]).toMatchObject({ path: first.path, pos: first.pos });
    expect(exact).toHaveLength(1);
    index.close();
  });
});

describe("Ask's searches warmed ahead of a request (docs/ask-plan.md, section 8)", () => {
  const PICK = { max: 12, perNote: 3, maxChars: 40_000 };
  /** The passages a cloud request's build chooses, with or without warmed searches. */
  async function picked(index: SearchIndex, warm?: WarmSearches) {
    let out: AskPassage[] = [];
    const sent: string[] = [];
    await send({
      audience: cloud,
      vault,
      index,
      request: "check",
      ...(warm ? { warm } : {}),
      build: (reads) => {
        out = reads.askPassages(["gripper friction", "gripper"], PICK);
        return { prompt: constant("check.prompt") };
      },
      sink: (b) => void sent.push(b.toString("utf8")),
    });
    return { paths: out.map((p) => `${p.path}#${p.pos}`), sent };
  }

  test("a warmed and an unwarmed build choose the same passages", async () => {
    put("Grip notes.md", "# Grip notes\n\nGripper friction matters for the hand.\n");
    const index = indexOf(vault);
    const warm = await warmAskSearches(index, ["gripper friction", "gripper"], cloud);
    const plain = await picked(index);
    expect(plain.paths.length).toBeGreaterThan(1);
    expect((await picked(index, warm)).paths).toEqual(plain.paths);
    index.close();
  });

  test("searches warmed before the index changed are not used", async () => {
    const index = indexOf(vault);
    const warm = await warmAskSearches(index, ["gripper friction", "gripper"], cloud);
    put("Grip later.md", "# Grip later\n\nGripper friction, written after the warming.\n");
    index.sync();
    expect((await picked(index, warm)).paths.some((p) => p.startsWith("Grip later.md"))).toBe(true);
    index.close();
  });

  test("a note made private after the warming is never sent", async () => {
    const index = indexOf(vault);
    const warm = await warmAskSearches(index, ["gripper friction", "gripper"], cloud);
    // Private now, before the index has seen it: the warmed list still names it.
    put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in simulation. #health\n");
    const sent: string[] = [];
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        request: "check",
        warm,
        build: (reads) => {
          reads.askPassages(["gripper friction", "gripper"], PICK);
          return { prompt: constant("check.prompt") };
        },
        sink: (b) => void sent.push(b.toString("utf8")),
      }),
    ).rejects.toMatchObject({ reason: "held" });
    expect(sent).toEqual([]);
    index.close();
  });

  test("only the boundary makes warmed searches, and a look-alike gives none", async () => {
    const index = indexOf(vault);
    const forged = {
      index,
      revision: index.changeCounter(),
      names: index.namesGeneration(),
      now: Date.now(),
      publicOnly: true,
      lists: new Map(),
    };
    expect(() => new WarmSearches({}, forged)).toThrow("Only the boundary warms searches.");
    // A look-alike that claims every search found nothing: the request searches for itself.
    const lookAlike = Object.create(WarmSearches.prototype) as WarmSearches;
    expect((await picked(index, lookAlike)).paths).toEqual((await picked(index)).paths);
    expect((await picked(index)).paths.length).toBeGreaterThan(0);
    index.close();
  });

  test("warmed searches serve one request only, and the same passages each time", async () => {
    const index = indexOf(vault);
    const warm = await warmAskSearches(index, ["gripper friction", "gripper"], cloud);
    const first = await picked(index, warm);
    expect((await picked(index, warm)).paths).toEqual(first.paths);
    expect(first.paths).toEqual((await picked(index)).paths);
    index.close();
  });
});

describe("a parse shared with other code never changes what privacy decides (Codex, Ask step 7)", () => {
  test("tags emptied on a shared parse, inside an outer parse cache, still keep a note back", async () => {
    const text = "# Checkup\n\nBlood test results, kept to myself. #health\n";
    put("Checkup.md", text);
    const got: (Sourced | null)[] = [];
    await withParseCache(() =>
      send({
        audience: cloud,
        vault,
        request: "check",
        build: (reads) => {
          // Code holding the shared parse changes it before the boundary reads the note.
          const shared = parseNote("Checkup.md", text);
          shared.tags.length = 0;
          got.push(reads.labelledNote("Checkup.md"));
          return { prompt: constant("check.prompt") };
        },
        sink: () => {},
      }),
    );
    expect(got).toEqual([null]);
    // Nothing wrong was kept for later either.
    expect(classifyNote("Checkup.md", text, readPolicy(vault))).toBe("private");
  });
});

describe("a passage brings its neighbours (docs/ask-signature-plan.md, part B0)", () => {
  async function chosen<T>(pick: (reads: SourcedReads) => T, index: SearchIndex): Promise<T> {
    let out: T | undefined;
    await send({
      audience: cloud,
      vault,
      request: "check",
      build: (reads) => {
        out = pick(reads);
        return { prompt: constant("check.prompt") };
      },
      sink: () => {},
      index,
    });
    return out as T;
  }
  const filler = (word: string, n: number) =>
    Array.from(
      { length: n },
      (_, i) => `${word} filler paragraph ${i} ${"lorem ipsum ".repeat(40)}`,
    );
  // Long enough (over 2,000 characters) that it is never sent whole.
  const water = [
    "# Water",
    "",
    "## Before",
    "",
    ...filler("before", 3).flatMap((p) => [p, ""]),
    "## Measurements",
    "",
    "We measured three ways this spring.",
    "",
    "The Brita jug is what I already have.",
    "",
    "Got about 180 ppm, so it cuts the hardness roughly in half.",
    "",
    "Bottled tested at about 60 ppm.",
    "",
    "A fourth paragraph, too far away to come along.",
    "",
    "## After",
    "",
    ...filler("after", 3).flatMap((p) => [p, ""]),
  ].join("\n");
  const O = { max: 12, perNote: 3, maxChars: 40_000 };
  /** The words of each passage sent, read back from its note by its place. */
  const said = (got: AskPassage[]) =>
    got.map((g) => {
      const text = readFileSync(join(root, g.path), "utf8");
      return parseNote(g.path, text).paragraphs[g.pos]?.text ?? "";
    });

  test("one before and two after, within the section, in the note's order", async () => {
    put("Water.md", water);
    const index = indexOf(vault);
    const got = await chosen((r) => r.askPassages(["brita jug"], { ...O, neighbours: 12 }), index);
    expect(said(got.filter((g) => g.path === "Water.md"))).toEqual([
      "We measured three ways this spring.",
      "The Brita jug is what I already have.",
      "Got about 180 ppm, so it cuts the hardness roughly in half.",
      "Bottled tested at about 60 ppm.",
    ]);
    // Each neighbour carries the note's own source, from the same read as the hit (Codex).
    const mine = got.filter((g) => g.path === "Water.md");
    const srcs = mine.map((g) => JSON.stringify(sourcesOf(g.passage)));
    expect(new Set(srcs).size).toBe(1);
    expect(sourcesOf((mine[0] as AskPassage).passage)).toEqual([
      { path: "Water.md", hash: expect.any(String) },
    ]);
    // What leaves is those very words, each as its note's own passage.
    const bytes = await sent(
      (r) =>
        bundle(...r.askPassages(["brita jug"], { ...O, neighbours: 12 }).map((p) => p.passage)),
      { index },
    );
    const out = JSON.parse(bytes[0] as string).passages.map((p: { text: string }) => p.text);
    expect(out).toHaveLength(4);
    for (const words of [
      "We measured three ways this spring.",
      "The Brita jug is what I already have.",
      "Got about 180 ppm, so it cuts the hardness roughly in half.",
      "Bottled tested at about 60 ppm.",
    ])
      expect(out.some((t: string) => t.endsWith(`Measurements\n\n${words}`))).toBe(true);
    // Without neighbours (as before part B0), only the hit.
    const alone = await chosen((r) => r.askPassages(["brita jug"], O), index);
    expect(alone.filter((g) => g.path === "Water.md")).toHaveLength(1);
  });

  test("never past the section's edge", async () => {
    put(
      "Edge.md",
      [
        "# Edge",
        "",
        "## One",
        "",
        ...filler("one", 3).flatMap((p) => [p, ""]),
        "The kettle descaling note ends this section.",
        "",
        "## Two",
        "",
        "Not in the kettle section.",
        "",
        ...filler("two", 2).flatMap((p) => [p, ""]),
      ].join("\n"),
    );
    const index = indexOf(vault);
    const got = await chosen((r) => r.askPassages(["descaling"], { ...O, neighbours: 12 }), index);
    const texts = said(got);
    expect(texts.some((t) => t.includes("Not in the kettle section."))).toBe(false);
    expect(texts.some((t) => t.includes("one filler paragraph 2"))).toBe(true);
  });

  test("two sections with one name stay apart (Codex)", async () => {
    put(
      "Runs.md",
      [
        "# Runs",
        "",
        "## Results",
        "",
        ...filler("first", 3).flatMap((p) => [p, ""]),
        "The baseline run ended the first results.",
        "",
        "## Results",
        "",
        "SECOND-EXPERIMENT 42 per cent.",
        "",
        ...filler("second", 2).flatMap((p) => [p, ""]),
      ].join("\n"),
    );
    const index = indexOf(vault);
    const got = await chosen(
      (r) => r.askPassages(["baseline run"], { ...O, neighbours: 12 }),
      index,
    );
    const texts = said(got);
    expect(texts).toContain("The baseline run ended the first results.");
    expect(texts.some((t) => t.includes("SECOND-EXPERIMENT"))).toBe(false);
  });

  test("a short note goes whole; a long neighbour is left out, never cut", async () => {
    put(
      "Chords.md",
      "# Chords\n\n## Method\n\nCount clean changes in a minute.\n\n## Results\n\n| Date | C-Am |\n|---|---|\n| 24 Mar | 19 |\n",
    );
    put(
      "Long.md",
      [
        "# Long",
        "",
        ...filler("long", 3).flatMap((p) => [p, ""]),
        "The metronome rule sits here.",
        "",
        `A very long neighbour ${"word ".repeat(300)}`,
        "",
        "The short one after it still comes.",
      ].join("\n"),
    );
    const index = indexOf(vault);
    const got = await chosen(
      (r) => r.askPassages(["clean changes", "metronome rule"], { ...O, neighbours: 12 }),
      index,
    );
    const texts = said(got);
    expect(texts.some((t) => t.includes("24 Mar"))).toBe(true);
    expect(texts.some((t) => t.includes("A very long neighbour"))).toBe(false);
    expect(texts.some((t) => t.includes("The short one after it still comes."))).toBe(true);
  });

  test("at most the neighbours asked for, nearest first, inside the budget, hits first", async () => {
    put("Water.md", water);
    const index = indexOf(vault);
    const one = await chosen((r) => r.askPassages(["brita jug"], { ...O, neighbours: 1 }), index);
    expect(said(one.filter((g) => g.path === "Water.md"))).toEqual([
      "The Brita jug is what I already have.",
      "Got about 180 ppm, so it cuts the hardness roughly in half.",
    ]);
    const all = await chosen((r) => r.askPassages(["brita jug"], { ...O, neighbours: 12 }), index);
    const hits = await chosen((r) => r.askPassages(["brita jug"], O), index);
    const hitChars = hits.reduce((sum, g) => sum + g.size, 0);
    // Room for the hits and nothing more: the hits are all kept, the neighbours give way.
    const less = await chosen(
      (r) => r.askPassages(["brita jug"], { ...O, maxChars: hitChars, neighbours: 12 }),
      index,
    );
    const at = (gs: AskPassage[]) => gs.map((g) => `${g.path}#${g.pos}`).sort();
    expect(at(less)).toEqual(at(hits));
    expect(all.length).toBeGreaterThan(less.length);
  });

  test("a private note's words never come along, even beside a public hit's words", async () => {
    // Sleep.md (tagged private) and Private/ share the hit's words; neither is chosen, so neither
    // can bring or be brought.
    put("Kettle.md", "# Kettle\n\nThe gripper kettle descaling.\n\nCitric acid monthly.\n");
    put("Private/Kettle log.md", "# Kettle log\n\nSECRET-FOLDER gripper kettle.\n\nSECRET-NEXT.\n");
    const index = indexOf(vault);
    const got = await chosen(
      (r) => r.askPassages(["gripper kettle"], { ...O, neighbours: 12 }),
      index,
    );
    const texts = said(got);
    expect(texts).toContain("Citric acid monthly.");
    expect(texts.join("\n")).not.toMatch(/SECRET/);
    const bytes = await sent(
      (r) =>
        bundle(
          ...r.askPassages(["gripper kettle"], { ...O, neighbours: 12 }).map((p) => p.passage),
        ),
      { index },
    );
    expect(bytes[0]).toContain("Citric acid monthly.");
    expect(bytes[0]).not.toMatch(/SECRET/);
  });

  test("each hit takes at most four, so one short note cannot take every place", async () => {
    const lines = Array.from({ length: 14 }, (_, i) => `- item ${i}`);
    put("Lines.md", ["# Lines", "", "The zebra line.", "", ...lines].join("\n"));
    put("Water.md", water);
    const index = indexOf(vault);
    const got = await chosen(
      (r) => r.askPassages(["zebra line", "brita jug"], { ...O, neighbours: 6 }),
      index,
    );
    // The short note comes first and could fill all six; the long note's hit still gets its share.
    expect(got.filter((g) => g.path === "Water.md").length).toBeGreaterThan(1);
    expect(got.filter((g) => g.path === "Lines.md").length).toBeGreaterThan(1);
  });
});

describe("a saved answer goes only where its sources may go now (rule 8, second-hand text)", () => {
  // docs/answer-privacy-plan.md: the index works out an answer's privacy from its sources; the
  // boundary holds an answer back while the index is not current for what decided it.
  const answer = (path: string, cites: string[], words: string) =>
    put(
      path,
      `---\ncreated_by: pompom\nkind: answer\nevidence: inferred\ncites_version: 2\ncites:${
        cites.length ? `\n${cites.map((c) => `  - "${c}"`).join("\n")}` : " []"
      }\n---\n\n${words}\n`,
    );
  const texts = async (index = indexOf(vault)) => {
    const got = await sent(
      (reads) => bundle(...reads.passages("gripper", 10).map((p) => p.passage)),
      { index },
    );
    return got.join("\n");
  };

  test("sent while its source is public; kept back once the source is moved into Private", async () => {
    answer("Answers/Friction.md", ["[[Gripper]]"], "ANSWER-WORDS the gripper friction was halved.");
    expect(await texts()).toContain("ANSWER-WORDS");
    rmSync(join(root, "Gripper.md"));
    put("Private/Gripper.md", "# Gripper\n\nThe gripper friction was halved in simulation.\n");
    expect(await texts()).not.toContain("ANSWER-WORDS");
  });

  test("kept back when a source is tagged private, gone, or not named at all", async () => {
    answer("Answers/A.md", ["[[Sleep]]"], "TAGGED-SOURCE gripper words.");
    answer("Answers/B.md", ["[[Nowhere]]"], "GONE-SOURCE gripper words.");
    put("Answers/C.md", "---\nkind: answer\ncites_version: 2\n---\n\nNO-CITES gripper words.\n");
    answer("Answers/D.md", [], "CITES-NONE gripper words.");
    const got = await texts();
    expect(got).not.toMatch(/TAGGED-SOURCE|GONE-SOURCE|NO-CITES/);
    // An answer that drew on no note holds nothing of one.
    expect(got).toContain("CITES-NONE");
  });

  test("through an answer it cites, in turn", async () => {
    answer("Answers/First.md", ["[[Private/Plan]]"], "FIRST gripper words.");
    answer("Answers/Second.md", ["[[Answers/First]]"], "SECOND gripper words.");
    expect(await texts()).not.toMatch(/FIRST|SECOND/);
  });

  test("a dotted name and a cycle, all public, are sent; a plain path is not", async () => {
    put("Node.js notes v1.2.md", "# Node\n\nPublic words.\n");
    put("C# notes.md", "# C\n\nPublic words.\n");
    answer("Answers/Dot.md", ["[[Node.js notes v1.2]]"], "DOTTED gripper words.");
    answer("Answers/Hash.md", ["C# notes"], "HASHED gripper words.");
    answer("Answers/P.md", ["[[Answers/Q]]", "[[Gripper]]"], "CYCLE-P gripper words.");
    answer("Answers/Q.md", ["[[Answers/P]]"], "CYCLE-Q gripper words.");
    const got = await texts();
    for (const w of ["DOTTED", "CYCLE-P", "CYCLE-Q"]) expect(got).toContain(w);
    expect(got).not.toContain("HASHED");
  });

  test("a change committed while the answer is judged leaves it unknown; a plain note is not affected", () => {
    answer("Answers/A.md", ["[[Gripper]]"], "RACED gripper words.");
    const index = indexOf(vault);
    const text = (p: string) => vault.readExact(p).toString("utf8");
    expect(privacyNow(vault, "Answers/A.md", text("Answers/A.md"), index)).toBe("public");
    // Another connection commits between reading the verdict and checking what decided it.
    let count = 0;
    index.changeCounter = () => count++;
    expect(privacyNow(vault, "Answers/A.md", text("Answers/A.md"), index)).toBe("unknown");
    expect(privacyNow(vault, "Gripper.md", text("Gripper.md"), index)).toBe("public");
    // The answer moved or removed by that change: its facts are gone by the last look, and its
    // words as checked still say it is an answer (Codex recheck #6).
    const real = index.answerFacts.bind(index);
    let calls = 0;
    index.changeCounter = () => calls++;
    index.answerFacts = (p: string) => (calls >= 2 ? undefined : real(p));
    expect(privacyNow(vault, "Answers/A.md", text("Answers/A.md"), index)).toBe("unknown");
    index.close();
  });

  test("before the index catches up: a source tagged, the answer's cites changed, the private tags changed", async () => {
    answer("Answers/A.md", ["[[Gripper]]"], "SOURCE-TAGGED gripper words.");
    answer("Answers/B.md", ["[[Gripper]]"], "CITES-CHANGED gripper words.");
    const index = indexOf(vault);
    expect(await texts(index)).toMatch(/SOURCE-TAGGED[\s\S]*|CITES-CHANGED/);
    // None of these is synced: the index still has the answers public.
    answer("Answers/B.md", ["[[Private/Plan]]"], "CITES-CHANGED gripper words.");
    put("Gripper.md", "# Gripper\n\nThe gripper friction was halved in simulation. #health\n");
    const got = await texts(index);
    expect(got).not.toMatch(/SOURCE-TAGGED|CITES-CHANGED/);
    index.close();
  });

  test("the private tags changed and not yet taken in by the index", async () => {
    put("Dreams.md", "# Dreams\n\nThe gripper dreams. #dreams\n");
    answer("Answers/A.md", ["[[Dreams]]"], "POLICY-CHANGED gripper words.");
    const index = indexOf(vault);
    expect(await texts(index)).toContain("POLICY-CHANGED");
    put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health, dreams]\n`);
    expect(await texts(index)).not.toContain("POLICY-CHANGED");
    index.close();
  });

  test("the kind read however the properties write it", async () => {
    put(
      "Answers/Quoted.md",
      '---\n"kind": \'answer\'\ncites_version: 2\ncites:\n  - "[[Private/Plan]]"\n---\n\nQUOTED-KEY gripper words.\n',
    );
    put(
      "Answers/Space.md",
      '--- \nkind: "\\u0061nswer"\ncites_version: 2\ncites:\n  - "[[Private/Plan]]"\n---\n\nSPACED gripper words.\n',
    );
    expect(await texts()).not.toMatch(/QUOTED-KEY|SPACED/);
  });

  test("the handover's own check of a chosen note sees it too, with and without the index", () => {
    answer("Answers/Hand.md", ["[[Private/Plan]]"], "HAND gripper words.");
    answer("Answers/Open.md", ["[[Gripper]]"], "OPEN gripper words.");
    const index = indexOf(vault);
    const read = (p: string) => readFileSync(join(root, p), "utf8");
    expect(privacyNow(vault, "Answers/Hand.md", read("Answers/Hand.md"), index)).toBe("private");
    expect(privacyNow(vault, "Answers/Open.md", read("Answers/Open.md"), index)).toBe("public");
    // With no index to vouch for its sources, an answer is not sent.
    expect(privacyNow(vault, "Answers/Open.md", read("Answers/Open.md"))).toBe("unknown");
    index.close();
  });

  test("a note that only calls itself an answer in its words is a plain note", async () => {
    put("Talk.md", "# Talk\n\nkind: answer, said the gripper PLAIN-NOTE.\n");
    expect(await texts()).toContain("PLAIN-NOTE");
  });
});
