// `pdf status` and `pdf read-again` with no server (docs/capture-step4-1b-plan.md, section 3): the
// count of PDFs still to be read, private ones left out for the terminal without the grant, and
// Read again refusing a private PDF to it exactly as a missing one; `search` giving the terminal
// that sees every note PDF hits, printed by file name and page, and the scoped form none.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-cmd-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
function setup(client: "cli" | "browser") {
  const dir = join(work, String(n++));
  const vault = join(dir, "vault");
  mkdirSync(join(vault, "Private"), { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), "");
  writeFileSync(join(vault, "open.pdf"), "%PDF-1.7\nopen words\n");
  writeFileSync(join(vault, "Private", "secret.pdf"), "%PDF-1.7\nsecret words\n");
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client });
  ctx.index().sync();
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) throw new Error(`no command ${name}`);
    return (await c.run(ctx, c.input.parse(input))) as Record<string, unknown>;
  };
  return { ctx, run };
}

describe("PDF commands with no server", () => {
  test("pdf status counts every PDF for Pompom's own screens, the public ones for the terminal", async () => {
    const own = setup("browser");
    expect(await own.run("pdf status")).toEqual({ left: 2, reading: false });
    own.ctx.close();
    const cli = setup("cli");
    expect(await cli.run("pdf status")).toEqual({ left: 1, reading: false });
    cli.ctx.close();
  });

  test("pdf status for the terminal without the grant counts the PDFs public now, never the job's last split", async () => {
    const dir = join(work, String(n++));
    const vault = join(dir, "vault");
    mkdirSync(join(vault, "Private"), { recursive: true });
    writeFileSync(join(vault, "pompom.yaml"), "");
    writeFileSync(join(vault, "open.pdf"), "%PDF-1.7\nopen words\n");
    writeFileSync(join(vault, "Private", "secret.pdf"), "%PDF-1.7\nsecret words\n");
    // The job's last step said both were public; one is private now (Codex review of merge 1b,
    // finding 3).
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      client: "cli",
      pdfJob: { progress: () => ({ left: 2, privateLeft: 0 }), readAgain: async () => true },
    });
    ctx.index().sync();
    const c = COMMANDS.find((x) => x.name === "pdf status");
    if (!c) throw new Error("pdf status");
    expect(await c.run(ctx, c.input.parse({}))).toEqual({ left: 1, reading: true });
    ctx.close();
  });

  test("every PDF command whose answer depends on the terminal's grant says so", () => {
    // Revoked while it ran, such a command's answer is not sent (Codex review of merge 1b, finding 4).
    for (const name of ["pdf status", "pdf read-again"])
      expect(COMMANDS.find((x) => x.name === name)?.byGrant, name).toBe(true);
    // The copy check's PDF commands went with it (docs/private-strictness-plan.md, card 1).
    for (const name of ["pdf leave-out", "pdf check-again", "pdf left-out", "pdf held"])
      expect(
        COMMANDS.find((x) => x.name === name),
        name,
      ).toBeUndefined();
  });

  test("pdf read-again refuses a private PDF to the terminal without the grant as a missing one", async () => {
    const cli = setup("cli");
    const missing = await cli.run("pdf read-again", { path: "none.pdf" }).catch((e: Error) => e);
    const priv = await cli
      .run("pdf read-again", { path: "Private/secret.pdf" })
      .catch((e: Error) => e);
    expect(missing).toBeInstanceOf(Error);
    expect(priv).toBeInstanceOf(Error);
    expect((priv as Error).message).toBe((missing as Error).message);
    // With no path: nothing failed, nothing to do, and no error.
    expect(await cli.run("pdf read-again")).toEqual({ done: true });
    cli.ctx.close();
  });
});

/** Every PDF of the vault read into the store and the index, by a reader stubbed on its bytes. */
async function readAll(ctx: Context) {
  const store = PdfStore.open(ctx.cacheDir());
  const read = async (file: string): Promise<PdfRead> => ({
    pages: 1,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: [
      {
        n: 1,
        lines: [{ text: readFileSync(file, "utf8").split("\n")[1] ?? "", y: 700, size: 10 }],
        check: "",
        state: "read",
      },
    ],
    unreached: [],
  });
  const skip = new Set<string>();
  // Kept between steps: a PDF refused (too large) is not taken again.
  const refused = new Map<string, string>();
  while (
    await pdfJobStep({
      index: ctx.index(),
      store,
      vaultRoot: ctx.vault().root,
      tmp: join(ctx.cacheDir(), "tmp"),
      read,
      skip,
      refused,
    })
  );
  store.close();
}

describe("search with PDF pages", () => {
  test("the terminal gets PDF hits by file name and page; without the grant, the public ones only", async () => {
    const { ctx, run } = setup("cli");
    await readAll(ctx);
    const c = COMMANDS.find((x) => x.name === "search");
    if (!c?.scoped || !c.format) throw new Error("search");
    const out = (await run("search", { query: "words" })) as {
      results: { kind?: string; path: string; page?: number; private: boolean }[];
    };
    expect(out.results.map((r) => [r.kind, r.path, r.page, r.private]).sort()).toEqual([
      ["pdf", "Private/secret.pdf", 1, true],
      ["pdf", "open.pdf", 1, false],
    ]);
    // The output schema takes a PDF hit as it is.
    expect(c.output.parse(out)).toEqual(out);
    expect(c.format(out as never)).toContain("open.pdf, page 1");
    // The scoped form (the terminal without the grant): the public PDF only, after settling.
    let settled = 0;
    const scoped = (await c.scoped(
      {
        scope: new Scope(ctx.index(), ctx.vault()),
        settle: async () => {
          settled++;
        },
      },
      c.input.parse({ query: "words" }),
    )) as { results: { kind?: string; path: string; private: boolean }[] };
    expect(scoped.results.map((r) => [r.kind, r.path, r.private])).toEqual([
      ["pdf", "open.pdf", false],
    ]);
    expect(settled).toBe(1);
    ctx.close();
  });

  test("Pompom's screens get no PDF hit until they can show one", async () => {
    const { ctx, run } = setup("browser");
    await readAll(ctx);
    const out = (await run("search", { query: "words" })) as { results: unknown[] };
    expect(out.results).toEqual([]);
    ctx.close();
  });
});
