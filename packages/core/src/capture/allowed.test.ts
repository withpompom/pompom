// The privacy states' gate (docs/capture-step2-plan.md part C): every state against every use, and
// "It is public" accepted only for the current, finished, fully read revision.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { allowed, NOTIFY_WORDS, type Use } from "./allowed.ts";
import { checkCapture } from "./check.ts";
import { CaptureQueue, type Privacy } from "./queue.ts";
import { submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-allowed-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const row = (privacy: Privacy, reasons: string[] = [], publicRev: number | null = null) => ({
  privacy,
  reasons: JSON.stringify(reasons),
  revision: 1,
  public_rev: publicRev,
});

describe("what each state allows", () => {
  const cases: [string, ReturnType<typeof row>, Record<Use, boolean>][] = [
    [
      "checking",
      row("checking"),
      {
        show: true,
        notify: true,
        "local-model": false,
        "cloud-model": false,
        "keep-public": false,
      },
    ],
    [
      "clear",
      row("clear"),
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": true },
    ],
    [
      "private",
      row("private", ["card"]),
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": false },
    ],
    [
      "private, said public for this revision",
      row("private", ["card"], 1),
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": true },
    ],
    [
      "private, said public for an older revision",
      { ...row("private", ["card"], 1), revision: 2 },
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": false },
    ],
    [
      "not fully read",
      row("unread", ["unread:file"]),
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": false },
    ],
    [
      "not fully read, even if said public",
      row("unread", ["unread:file"], 1),
      { show: true, notify: true, "local-model": true, "cloud-model": false, "keep-public": false },
    ],
  ];
  test.each(cases)("%s", (_name, r, want) => {
    for (const use of Object.keys(want) as Use[])
      expect([use, allowed(r, use)]).toEqual([use, want[use]]);
  });

  test("damaged reasons count as unread", () => {
    expect(allowed({ ...row("clear"), reasons: "not json" }, "keep-public")).toBe(false);
  });

  test("a notification's words are fixed", () => {
    expect(NOTIFY_WORDS).toBe("Capture ready");
  });
});

describe("It is public", () => {
  function queue() {
    const dir = mkdtempSync(join(work, "q-"));
    return CaptureQueue.open({
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: join(dir, "vault"),
      vaultIdAt: () => undefined,
    });
  }

  test("for a private capture's current revision, once checked", async () => {
    const q = queue();
    const { id } = submitCapture(q, { kind: "text", text: "pin code 1234" }, { route: "terminal" });
    expect(() => q.makePublic(id, 1)).toThrow(/still being checked/);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    expect(() => q.makePublic(id, 2)).toThrow(/changed since/);
    q.makePublic(id, 1);
    expect(allowed(q.get(id) as NonNullable<ReturnType<typeof q.get>>, "keep-public")).toBe(true);
    // A new revision is checked again: the answer does not carry over.
    q.db.prepare("update captures set revision = 2 where id = ?").run(id);
    expect(allowed(q.get(id) as NonNullable<ReturnType<typeof q.get>>, "keep-public")).toBe(false);
    q.close();
  });

  test("refused while anything is unread, and for a capture not waiting", async () => {
    const q = queue();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString("base64");
    const { id } = submitCapture(
      q,
      { kind: "file", name: "a.png", data: png },
      { route: "terminal" },
    );
    await checkCapture(q, id);
    expect(() => q.makePublic(id, 1)).toThrow(/could not be read/);
    q.db.prepare("update captures set state = 'kept' where id = ?").run(id);
    expect(() => q.makePublic(id, 1)).toThrow(/waiting/);
    expect(() => q.makePublic("zzzzzzzzzzzzzzzz", 1)).toThrow(/No such capture/);
    q.close();
  });
});
