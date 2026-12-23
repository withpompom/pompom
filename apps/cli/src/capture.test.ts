// `pompom capture submit` from the terminal with no server running (docs/capture-step2-plan.md
// part B): staged and checked in the terminal's own process, `--from <path>` read here and never
// part of the command's own input, and the answer only the capture's id.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, openQueue } from "@pompom/core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { keepWhenChecked } from "../../../packages/core/src/capture/keep.ts";
import { submitCapture } from "../../../packages/core/src/capture/submit.ts";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { Vault } from "../../../packages/core/src/vault/vault.ts";
import { VaultWriter } from "../../../packages/core/src/write/writer.ts";
import { runCli } from "./cli.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-capture-cli-"));
let vault: string;
let vaultId: string;
beforeAll(() => {
  vault = join(work, "vault");
  cpSync(SAMPLE, vault, { recursive: true });
  vaultId = /^id: (\S+)$/m.exec(readFileSync(join(vault, "pompom.yaml"), "utf8"))?.[1] ?? "";
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    [...args, "--vault", vault, "--cache-dir", join(work, "cache")],
    { out: (t) => out.push(t), err: (t) => err.push(t) },
    { cwd: work },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function row(id: string) {
  const { queue } = openQueue(vault, vaultId);
  try {
    return queue.get(id);
  } finally {
    queue.close();
  }
}

describe("capture submit in the terminal", () => {
  test("text is staged and checked here, answered with its id only", async () => {
    const r = await cli("capture", "submit", "--kind", "text", "--text", "# Idea\nwords", "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(Object.keys(out).sort()).toEqual(["id", "received"]);
    const got = row(out.id);
    expect(got?.state).toBe("ready");
    expect(got?.privacy).toBe("clear");
    expect(got?.route).toBe("terminal");
    expect(got?.title).toBe("Idea");
  });

  test("--from reads a file on this computer into the file shape", async () => {
    writeFileSync(join(work, "paper.txt"), "Account number: 12345678\n");
    const r = await cli("capture", "submit", "--from", "paper.txt", "--json");
    expect(r.code).toBe(0);
    const got = row(JSON.parse(r.out).id);
    expect(got?.kind).toBe("file");
    expect(got?.privacy).toBe("private");
  });

  test("--from a file in the vault's Private folder is private, though its bytes look clear", async () => {
    mkdirSync(join(vault, "Private"), { recursive: true });
    writeFileSync(join(vault, "Private", "scan.txt"), "Nothing a checker would flag.\n");
    const r = await cli(
      "capture",
      "submit",
      "--from",
      join(vault, "Private", "scan.txt"),
      "--json",
    );
    expect(r.code).toBe(0);
    const got = row(JSON.parse(r.out).id);
    expect(got?.privacy).toBe("private");
    expect(JSON.parse(String(got?.reasons))).toContain("marked");
    // The same words from outside the vault are clear: only the place made it private.
    writeFileSync(join(work, "scan.txt"), "Nothing a checker would flag.\n");
    const out = await cli("capture", "submit", "--from", "scan.txt", "--json");
    expect(row(JSON.parse(out.out).id)?.privacy).toBe("clear");
  });

  test.skipIf(process.platform === "win32")(
    "--from a named pipe with no writer is refused at once, never waited on",
    async () => {
      const fifo = join(work, "pipe");
      execFileSync("mkfifo", [fifo]);
      const r = await cli("capture", "submit", "--from", fifo, "--json");
      expect(r.code).toBe(3);
    },
    10_000,
  );

  test("--private sends any capture as private, and a program's schema never offers it", async () => {
    const r = await cli(
      "capture",
      "submit",
      "--kind",
      "text",
      "--text",
      "plain",
      "--private",
      "--json",
    );
    expect(r.code).toBe(0);
    expect(row(JSON.parse(r.out).id)?.privacy).toBe("private");
    const submit = COMMANDS.find((c) => c.name === "capture submit");
    expect(submit?.ownerOnly).toContain("private");
  });

  test("--from with nothing there is refused, and with a text option too", async () => {
    expect((await cli("capture", "submit", "--from", "missing.txt", "--json")).code).toBe(3);
    writeFileSync(join(work, "a.txt"), "x");
    const both = await cli("capture", "submit", "--from", "a.txt", "--text", "y", "--json");
    expect(both.code).toBe(2);
    const data = await cli("capture", "submit", "--from", "a.txt", "--data", "QUJD", "--json");
    expect(data.code).toBe(2);
  });

  test("from is never part of the command's own input, the server's and MCP's schema", () => {
    const submit = COMMANDS.find((c) => c.name === "capture submit");
    expect(submit?.input.safeParse({ kind: "file", from: "/etc/hosts" }).success).toBe(false);
    expect(submit?.cliOnly?.shape).toHaveProperty("from");
  });

  test("public needs the terminal's Private grant, and the current checked revision", async () => {
    const sent = await cli(
      "capture",
      "submit",
      "--kind",
      "text",
      "--text",
      "pin code 4321",
      "--json",
    );
    const id = JSON.parse(sent.out).id;
    expect(row(id)?.privacy).toBe("private");
    setGrant(vaultId, "cli", false);
    const without = await cli("capture", "public", id, "--revision", "1", "--json");
    expect(without.code).toBe(4);
    expect(row(id)?.public_rev).toBeNull();
    setGrant(vaultId, "cli", true);
    expect((await cli("capture", "public", id, "--revision", "2", "--json")).code).toBe(5);
    const ok = await cli("capture", "public", id, "--revision", "1", "--json");
    expect(ok.code).toBe(0);
    expect(row(id)?.public_rev).toBe(1);
  });

  test("keep makes the note here; the terminal without the grant cannot keep a private one", async () => {
    const send = async (text: string) =>
      JSON.parse((await cli("capture", "submit", "--kind", "text", "--text", text, "--json")).out)
        .id as string;
    const clear = await send("# Shopping\n- [ ] bread");
    const secret = await send("pin code 9876");
    setGrant(vaultId, "cli", false);
    const refused = await cli("capture", "keep", secret, "--json");
    expect(refused.code).toBe(4);
    expect(refused.err).not.toContain("9876");
    expect(row(secret)?.state).toBe("ready");
    expect((await cli("capture", "keep", clear, "--private", "--json")).code).toBe(4);
    const kept = await cli("capture", "keep", clear, "--json");
    expect(kept.code).toBe(0);
    const out = JSON.parse(kept.out);
    expect(out).toMatchObject({ state: "kept", path: "Inbox/Shopping.md", private: false });
    expect(readFileSync(join(vault, out.path), "utf8")).toContain("- \\[ ] bread");
    expect(row(clear)?.state).toBe("kept");
    setGrant(vaultId, "cli", true);
    const both = await cli("capture", "keep", secret, "--private", "--today", "--json");
    expect(both.code).toBe(2);
    const priv = await cli("capture", "keep", secret, "--json");
    expect(JSON.parse(priv.out)).toMatchObject({ state: "kept", private: true });
  });

  test("keep --name --folder; a private folder refused to the terminal without the grant before anything, pending too; cancel", async () => {
    const send = async (text: string) =>
      JSON.parse((await cli("capture", "submit", "--kind", "text", "--text", text, "--json")).out)
        .id as string;
    const id = await send("# Named keep");
    setGrant(vaultId, "cli", false);
    try {
      for (const args of [[], ["--when-checked"]]) {
        const r = await cli("capture", "keep", id, "--folder", "Private/Hidden", ...args, "--json");
        expect(r.code).toBe(4);
        expect(JSON.parse(r.out).error.code).toBe("refused");
      }
      expect(readdirSync(join(vault, "Private")).includes("Hidden")).toBe(false);
      expect(row(id)).toMatchObject({ state: "ready", pending_answer: null });
      // Refused plainly: a folder outside the vault, and a name or folder with Add to a note
      // (today takes a name, its line's words, since Day-first D; never a folder).
      expect((await cli("capture", "keep", id, "--folder", "../out", "--json")).code).not.toBe(0);
      expect(
        (await cli("capture", "keep", id, "--note", "A.md", "--name", "x", "--json")).code,
      ).toBe(2);
      expect((await cli("capture", "keep", id, "--today", "--folder", "x/", "--json")).code).toBe(
        2,
      );
      const kept = JSON.parse(
        (await cli("capture", "keep", id, "--name", "Called this", "--folder", "Named/", "--json"))
          .out,
      );
      expect(kept).toMatchObject({ state: "kept", path: "Named/Called this.md", private: false });
      expect(kept.hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      setGrant(vaultId, "cli", true);
    }
    // Cancel: nothing to cancel on a waiting capture; a kept one is already being kept.
    const other = await send("# Waits");
    expect(JSON.parse((await cli("capture", "cancel", other, "--json")).out)).toEqual({
      id: other,
      cancelled: false,
    });
    expect((await cli("capture", "cancel", id, "--json")).code).not.toBe(0);
  });

  test("capture picture --out writes the picture here, never over a file; not for the terminal without the grant", async () => {
    const PNG1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const id = JSON.parse(
      (
        await cli(
          "capture",
          "submit",
          "--kind",
          "file",
          "--name",
          "dot.png",
          "--data",
          PNG1,
          "--json",
        )
      ).out,
    ).id as string;
    const rev = String(row(id)?.revision);
    const out = join(work, "dot-out.png");
    const r = await cli("capture", "picture", id, "--revision", rev, "--out", out, "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ type: "image/png", out });
    expect(readFileSync(out).toString("base64")).toBe(PNG1);
    const again = await cli("capture", "picture", id, "--revision", rev, "--out", out, "--json");
    expect(JSON.parse(again.out).error.code).toBe("refused");
    setGrant(vaultId, "cli", false);
    try {
      const hidden = await cli("capture", "picture", id, "--revision", rev, "--json");
      expect(JSON.parse(hidden.out).error.code).toBe("not_found");
    } finally {
      setGrant(vaultId, "cli", true);
    }
  });

  test("History's Undo of a kept capture's change goes through the queue; an older attempt's does not", async () => {
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", "History undo", "--json")).out,
    ).id as string;
    const first = JSON.parse((await cli("capture", "keep", id, "--json")).out);
    expect((await cli("change", "undo", String(first.changeId), "--json")).code).toBe(0);
    // The capture waits again at once, not at the next start.
    expect(row(id)).toMatchObject({ state: "ready", change_id: null });
    const second = JSON.parse((await cli("capture", "keep", id, "--json")).out);
    expect(second.changeId).not.toBe(first.changeId);
    expect(row(id)).toMatchObject({ state: "kept", attempt: 2 });
    // The first attempt's change is not the capture's now: an ordinary change, already undone.
    expect((await cli("change", "undo", String(first.changeId), "--json")).code).not.toBe(0);
    expect(row(id)?.state).toBe("kept");
  });

  test("let go, put back and empty Recently let go, from the terminal", async () => {
    const send = async (text: string) =>
      JSON.parse((await cli("capture", "submit", "--kind", "text", "--text", text, "--json")).out)
        .id as string;
    const a = await send("let me go");
    const b = await send("me too");
    expect(JSON.parse((await cli("capture", "let-go", a, "--json")).out)).toEqual({
      id: a,
      state: "let-go",
    });
    expect(row(a)?.state).toBe("let-go");
    expect(JSON.parse((await cli("capture", "put-back", a, "--json")).out)).toEqual({
      id: a,
      state: "ready",
    });
    await cli("capture", "let-go", a, "--json");
    await cli("capture", "let-go", b, "--json");
    // An id and --empty together, or neither, is a usage error.
    expect((await cli("capture", "let-go", a, "--empty", "--json")).code).toBe(2);
    expect((await cli("capture", "let-go", "--json")).code).toBe(2);
    const emptied = JSON.parse((await cli("capture", "let-go", "--empty", "--json")).out);
    expect(emptied.emptied).toBeGreaterThanOrEqual(2);
    expect(row(a)).toBeUndefined();
    expect(row(b)).toBeUndefined();
  });

  test("seen is for Pompom's page only", async () => {
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", "seen?", "--json")).out,
    ).id as string;
    expect((await cli("capture", "seen", "--ids", id, "--json")).code).not.toBe(0);
    expect(COMMANDS.find((c) => c.name === "capture seen")?.clients).toEqual(["browser"]);
  });

  test("list and show; without the grant only checked, clear captures, the rest counted", async () => {
    const send = async (text: string) =>
      JSON.parse((await cli("capture", "submit", "--kind", "text", "--text", text, "--json")).out)
        .id as string;
    const clear = await send("# Plain idea\nnothing secret");
    const secret = await send("pin code 5555");
    setGrant(vaultId, "cli", true);
    const all = JSON.parse((await cli("capture", "list", "--json")).out);
    const ids = all.captures.map((c: { id: string }) => c.id);
    expect(ids).toContain(clear);
    expect(ids).toContain(secret);
    expect(all.hidden).toBe(0);
    const shown = JSON.parse((await cli("capture", "show", secret, "--json")).out);
    expect(shown.text).toBe("pin code 5555");
    expect(shown.privacy).toBe("private");

    setGrant(vaultId, "cli", false);
    const scoped = await cli("capture", "list", "--json");
    expect(scoped.code).toBe(0);
    expect(scoped.out).not.toContain("pin code"); // the words, not the digits: a received time can hold 5555
    const listed = JSON.parse(scoped.out);
    const scopedIds = listed.captures.map((c: { id: string }) => c.id);
    expect(scopedIds).toContain(clear);
    expect(scopedIds).not.toContain(secret);
    expect(listed.hidden).toBeGreaterThanOrEqual(1);
    for (const c of listed.captures) expect(c.privacy).toBe("clear");
    const hidden = await cli("capture", "show", secret, "--json");
    expect(hidden.code).toBe(3);
    expect(hidden.err).not.toContain("pin code");
    expect(JSON.parse((await cli("capture", "show", clear, "--json")).out).title).toBe(
      "Plain idea",
    );
    setGrant(vaultId, "cli", true);
  });

  test("show --full gives all of a clear capture's words to the terminal without the grant too (Codex recheck of merge 1)", async () => {
    const long = `# Long idea\n${"plain words ".repeat(20_000)}end`;
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", long, "--json")).out,
    ).id as string;
    setGrant(vaultId, "cli", false);
    try {
      const short = JSON.parse((await cli("capture", "show", id, "--json")).out);
      expect(short.truncated).toBe(true);
      const whole = JSON.parse((await cli("capture", "show", id, "--full", "--json")).out);
      expect(whole.truncated).toBe(false);
      expect(whole.text).toBe(long);
    } finally {
      setGrant(vaultId, "cli", true);
    }
  });

  test("with no server, a Keep waiting on a check another terminal left is carried out by the next one", async () => {
    // As another terminal leaves it: submitted, a Keep once checked given, its check not run.
    const { queue } = openQueue(vault, vaultId);
    const id = submitCapture(
      queue,
      { kind: "text", text: "# Waiting keep" },
      { route: "terminal" },
    ).id;
    expect(keepWhenChecked(queue, id, { to: { to: "inbox" } })).toBe("pending");
    queue.close();
    // The next submit here checks what was left, and keeps what waited for it.
    expect((await cli("capture", "submit", "--kind", "text", "--text", "x", "--json")).code).toBe(
      0,
    );
    expect(row(id)).toMatchObject({ state: "kept", note_path: "Inbox/Waiting keep.md" });
  });

  test("History's Undo of a Keep whose capture has gone says so, and undoes the note", async () => {
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", "# Gone soon", "--json")).out,
    ).id as string;
    const kept = JSON.parse((await cli("capture", "keep", id, "--json")).out);
    const { queue } = openQueue(vault, vaultId);
    queue.purge(id);
    queue.close();
    const undone = await cli("change", "undo", String(kept.changeId), "--json");
    expect(undone.code).toBe(0);
    expect(JSON.parse(undone.out)).toEqual({ id: kept.changeId, captureGone: true });
    const said = await cli("change", "undo", String(kept.changeId));
    expect(said.code).not.toBe(0);
  });

  test("History waits while a capture is being kept, never undoing its change beside the queue", async () => {
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", "# Mid keep", "--json")).out,
    ).id as string;
    const kept = JSON.parse((await cli("capture", "keep", id, "--json")).out);
    const { queue } = openQueue(vault, vaultId);
    queue.db.prepare("update captures set state = 'keeping' where id = ?").run(id);
    queue.close();
    const undone = await cli("change", "undo", String(kept.changeId), "--json");
    expect(undone.code).toBe(5);
    expect(readFileSync(join(vault, kept.path), "utf8")).toContain("Mid keep");
  });

  test("History never undoes a Keep cut short beside the queue: it is finished or put back (Codex round 3)", async () => {
    const id = JSON.parse(
      (await cli("capture", "submit", "--kind", "text", "--text", "# Cut short", "--json")).out,
    ).id as string;
    const kept = JSON.parse((await cli("capture", "keep", id, "--json")).out);
    // A settler has finished the change and is about to call the capture kept.
    const { queue } = openQueue(vault, vaultId);
    queue.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
    queue.close();
    const undone = await cli("change", "undo", String(kept.changeId), "--json");
    expect(undone.code).toBe(5);
    expect(readFileSync(join(vault, kept.path), "utf8")).toContain("Cut short");
  });
});

describe("a Keep cut short, settled from the terminal", () => {
  /** The vault's own writer over the cache the terminal used, to set a change aside. */
  function writerOf() {
    const cache = join(work, "cache");
    const found = (readdirSync(cache, { recursive: true }) as string[]).find((p) =>
      p.endsWith("records.db"),
    );
    if (!found) throw new Error("no records.db");
    return new VaultWriter(new Vault(vault), join(cache, found, ".."));
  }

  for (const how of ["finish", "put-back"] as const)
    test(`change settle --how ${how} settles the capture with its change`, async () => {
      const id = JSON.parse(
        (await cli("capture", "submit", "--kind", "text", "--text", `# Settle ${how}`, "--json"))
          .out,
      ).id as string;
      const kept = JSON.parse((await cli("capture", "keep", id, "--json")).out);
      const w = writerOf();
      w.records.db
        .prepare("update changes set state = 'needs-you' where id = ?")
        .run(kept.changeId);
      w.close();
      const { queue } = openQueue(vault, vaultId);
      queue.db.prepare("update captures set state = 'partly-kept' where id = ?").run(id);
      queue.close();
      const r = await cli("change", "settle", String(kept.changeId), "--how", how, "--json");
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).settled).toBe(true);
      if (how === "finish") {
        expect(row(id)?.state).toBe("kept");
        expect(readFileSync(join(vault, kept.path), "utf8")).toContain(`Settle ${how}`);
      } else {
        expect(row(id)?.state).toBe("ready");
        expect(() => readFileSync(join(vault, kept.path), "utf8")).toThrow();
      }
    });
});
