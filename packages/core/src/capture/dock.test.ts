// A file dropped on the Dock app becomes a capture (docs/dock-steps4-6-plan.md, 4.3): admitted when
// its bytes are a PDF, a picture or plain text, never Markdown; made by `capture submit` with the
// bytes attached inside the server, its route `dock` set by the attachment and never an input.
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { captureKeep, captureSubmit } from "../commands/capture-commands.ts";
import { Context } from "../commands/context.ts";
import { type Attachment, mayAttach } from "../commands/registry.ts";
import { featuresAtStart } from "../features.ts";
import { checkCapture } from "./check.ts";
import { DOCK_LINE_REASONS, dockAdmission, dockLineReason } from "./dock.ts";
import { openQueue } from "./place.ts";
import { submitInput } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-dock-capture-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const PDF = Buffer.from(
  "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n",
  "latin1",
);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const TEXT = Buffer.from("A list for Saturday\nbread, 茶\n");
const BINARY = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x00]);

describe("what the Dock admits", () => {
  test("PDFs, pictures and plain text, by their bytes", () => {
    expect(dockAdmission(PDF, "Report.pdf")).toBeUndefined();
    expect(dockAdmission(PNG, "Shot.png")).toBeUndefined();
    expect(dockAdmission(TEXT, "List.txt")).toBeUndefined();
    // By the bytes, not the name: a PDF named otherwise is still a PDF.
    expect(dockAdmission(PDF, "report")).toBeUndefined();
  });

  test("Markdown never, whatever its bytes; other files and bad names refused", () => {
    expect(dockAdmission(TEXT, "Note.md")).toBe("markdown");
    expect(dockAdmission(TEXT, "Note.MARKDOWN")).toBe("markdown");
    expect(dockAdmission(BINARY, "data.bin")).toBe("kind");
    expect(dockAdmission(PDF, "../a.pdf")).toBe("name");
    expect(dockAdmission(PDF, "")).toBe("name");
    expect(dockAdmission(PDF, "a\nb.pdf")).toBe("name");
  });
});

describe("capture submit with a Dock file attached", () => {
  const ID = "d0ckcap7rezzzzzy";
  const root = join(work, "vault");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\n`);
  const run = async (attachment: Attachment | undefined, input: unknown) => {
    const ctx = new Context({
      vault: root,
      cacheDir: join(work, "cache"),
      client: "control",
      features: featuresAtStart(),
      ...(attachment ? { attachment } : {}),
    });
    try {
      return await captureSubmit.run(ctx, input as never);
    } finally {
      ctx.close();
    }
  };
  const routeOf = (id: string) => {
    const { queue } = openQueue(root, ID);
    try {
      return queue.db.prepare("select route, kind, bytes from captures where id = ?").get(id) as {
        route: string;
        kind: string;
        bytes: number;
      };
    } finally {
      queue.close();
    }
  };

  test("only capture submit takes the Dock's attachment", () => {
    expect(mayAttach(captureSubmit, { route: "dock" })).toBe(true);
    expect(mayAttach(captureKeep, { route: "dock" })).toBe(false);
  });

  test("the bytes and name are the attachment's, the route is dock, whatever the input said", async () => {
    for (const [bytes, name] of [
      [PDF, "Report.pdf"],
      [TEXT, "List.txt"],
    ] as const) {
      const out = await run(
        { route: "dock", bytes, name },
        { kind: "text", text: "not what is captured" },
      );
      expect(out).toMatchObject({ received: true });
      // A file, though the input said text: the attachment's bytes, all of them, are what was kept.
      const row = routeOf(out.id);
      expect(row).toMatchObject({ route: "dock", kind: "file" });
      expect(row.bytes).toBeGreaterThanOrEqual(bytes.length);
    }
  });

  test("a Markdown file or another kind attached is refused, and nothing is captured", async () => {
    await expect(run({ route: "dock", bytes: TEXT, name: "Note.md" }, {})).rejects.toThrow(
      /cannot capture that file/,
    );
    await expect(run({ route: "dock", bytes: BINARY, name: "x.bin" }, {})).rejects.toThrow(
      /cannot capture that file/,
    );
  });

  test("a text file from the Dock goes through the same private check as any capture (rule 8)", async () => {
    const out = await run(
      { route: "dock", bytes: Buffer.from("Card 4111 1111 1111 1111\n"), name: "Plans.txt" },
      {},
    );
    const { queue } = openQueue(root, ID);
    try {
      await checkCapture(queue, out.id);
      expect(queue.get(out.id)?.privacy).toBe("private");
    } finally {
      queue.close();
    }
  });

  // Where the dropped file lies is judged in core, as the terminal's --from is (rule 8): a file from
  // a private place in the vault is private whatever its bytes; the place is judged only while the
  // path still leads to the file the copy read; no place told, or any doubt, counts private.
  test("a file dropped from a private place in the vault is captured as private", async () => {
    const privacyOf = async (attachment: Attachment) => {
      const out = await run(attachment, {});
      const { queue } = openQueue(root, ID);
      try {
        await checkCapture(queue, out.id);
        return queue.get(out.id)?.privacy;
      } finally {
        queue.close();
      }
    };
    // Dropped by the file's own path (no link on the way: the temporary folder's /var resolved).
    const at = (dropped: string) => {
      writeFileSync(dropped, TEXT);
      const path = realpathSync(dropped);
      const st = statSync(path);
      return { path, held: path, dev: st.dev, ino: st.ino };
    };
    mkdirSync(join(root, "Private"), { recursive: true });
    const inPrivate = at(join(root, "Private", "List.txt"));
    const outsideDir = join(work, "outside");
    mkdirSync(outsideDir, { recursive: true });
    const outside = at(join(outsideDir, "List.txt"));
    const other = at(join(outsideDir, "Other.txt"));
    const dock = (source?: {
      path: string;
      held: string;
      dev: number;
      ino: number;
    }): Attachment => ({
      route: "dock",
      bytes: TEXT,
      name: "List.txt",
      ...(source ? { source } : {}),
    });
    // The same ordinary words: clear from outside the vault, private from its Private folder.
    expect(await privacyOf(dock(outside))).toBe("clear");
    expect(await privacyOf(dock(inPrivate))).toBe("private");
    // A path that no longer leads to the file read (another file's inode), or no place told.
    expect(await privacyOf(dock({ ...outside, ino: other.ino }))).toBe("private");
    expect(await privacyOf(dock())).toBe("private");
    // Dropped through a link in the Private folder to a file outside the vault: the descriptor's
    // own path is outside, but the path as dropped passed through Private, so private (Codex);
    // so is any drop by a path with a link on the way, as the link may have changed since.
    symlinkSync(outsideDir, join(root, "Private", "export"));
    const viaPrivate = join(root, "Private", "export", "List.txt");
    const outsideStat = statSync(viaPrivate);
    expect(
      await privacyOf(
        dock({
          path: viaPrivate,
          held: realpathSync(viaPrivate),
          dev: outsideStat.dev,
          ino: outsideStat.ino,
        }),
      ),
    ).toBe("private");
    // And the other way: dropped by an outside spelling, held inside Private: private.
    expect(await privacyOf(dock({ ...outside, held: inPrivate.held, ino: inPrivate.ino }))).toBe(
      "private",
    );
    // An outside file dropped through an outside link: still private, by the link alone.
    symlinkSync(outsideDir, join(work, "outside-link"));
    expect(
      await privacyOf(dock({ ...outside, path: join(work, "outside-link", "List.txt") })),
    ).toBe("private");
  });

  test("route is never an input, and data stays required for every other caller", async () => {
    expect(
      submitInput.safeParse({ kind: "file", name: "a.pdf", data: "", route: "dock" }).success,
    ).toBe(false);
    expect(submitInput.safeParse({ kind: "file", name: "a.pdf" }).success).toBe(false);
    // Without an attachment the route is the client's, never dock.
    const out = await run(undefined, { kind: "text", text: "typed" });
    expect(routeOf(out.id).route).toBe("terminal");
  });
});

test("every refusal word from the copy or the server comes down to one of the window's reasons", () => {
  const words = [
    // The copy's (apps/open/main.swift Stager), the server's staging, its admission and capture.
    ["busy", "busy"],
    ["too-large", "too-large"],
    ["in-icloud", "in-icloud"],
    ["not-a-file", "unreadable"],
    ["unreadable", "unreadable"],
    ["grew", "unreadable"],
    ["changed", "unreadable"],
    ["markdown", "kind"],
    ["kind", "kind"],
    ["name", "name"],
    ["switched-off", "switched-off"],
    ["no-server", "failed"],
    ["no-answer", "failed"],
    ["write-failed", "failed"],
    ["staging-folder", "failed"],
    ["no-folder", "failed"],
    ["no-reservation", "failed"],
    ["slow", "failed"],
    ["failed", "failed"],
    ["refused", "failed"],
    ["anything-else", "failed"],
  ] as const;
  for (const [word, reason] of words) expect(dockLineReason(word)).toBe(reason);
  for (const [, reason] of words) expect(DOCK_LINE_REASONS).toContain(reason);
});
