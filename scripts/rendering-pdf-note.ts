// The rendering set's kept PDF (fixtures/rendering-vault/Grasp success by chunk length.md): the
// testkit's 24-page paper in Chinese, English and mixed lines, captured, checked by the real PDF
// reader and kept to a note in a scratch vault, then its note, its PDF and its first page's
// picture copied into the set. Run again when the note's shape changes:
//   pnpm exec tsx --conditions source scripts/rendering-pdf-note.ts
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paperPdf } from "@pompom/testkit";
import { checkCapture } from "../packages/core/src/capture/check.ts";
import { keepCapture } from "../packages/core/src/capture/keep.ts";
import { CaptureQueue } from "../packages/core/src/capture/queue.ts";
import { submitCapture } from "../packages/core/src/capture/submit.ts";
import { Vault } from "../packages/core/src/vault/vault.ts";
import { VaultWriter } from "../packages/core/src/write/writer.ts";
import { RENDERING_VAULT } from "./rendering-vault.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-rendering-pdf-"));
try {
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const vault = new Vault(root);
  const writer = new VaultWriter(vault, join(dir, "cache"));
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  const data = paperPdf().toString("base64");
  const { id } = submitCapture(q, { kind: "file", name: "paper.pdf", data }, { route: "terminal" });
  await checkCapture(q, id);
  const row = q.get(id);
  if (row?.privacy !== "clear") throw new Error(`The paper was not read in full: ${row?.privacy}`);
  const out = keepCapture(q, vault, writer, id, { to: { to: "inbox" }, author: "you" });
  const note = readFileSync(join(root, out.path), "utf8");
  // Copied as the set's own notes are: at its top, its attachments in Attachments/.
  const name = out.path.replace(/^Inbox\//, "");
  writeFileSync(join(RENDERING_VAULT, name), note);
  for (const m of note.matchAll(/\[\[(Attachments\/[^\]|]+)/g)) {
    const file = m[1] as string;
    copyFileSync(join(root, file), join(RENDERING_VAULT, file));
    console.log(`kept ${file}`);
  }
  console.log(`kept ${name} (${Buffer.byteLength(note)} bytes)`);
  q.close();
  writer.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
