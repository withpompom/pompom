// How long the trash bin takes through the server, on generated vaults: a note history already
// holds, one another app wrote just before, and one Pompom saved just before (its editing session
// still open), the first trash during history's first checkpoint, and a 10 MB attachment. Writes
// only to the system temp folder.
// Usage: pnpm bench:trash-bin [1000,10000]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, sha256, Vault } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";

// A machine folder of its own, so the bench never reads or writes this Mac's Pompom settings, grants
// or HTTPS state (a user who has moved to HTTPS would leave the server waiting for its key).
process.env.POMPOM_HOME = mkdtempSync(join(tmpdir(), "pompom-trash-bin-home-"));
const sizes = (process.argv[2] ?? "1000,10000").split(",").map(Number);
const ROUNDS = 6;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
const max = (xs: number[]) => Math.max(...xs);

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-trash-bin-${n}-`));
  const root = join(work, "vault");
  generateVault({ out: root, notes: n, seed: 1 });
  const notes = new Vault(root)
    .notes()
    .map((f) => f.path)
    .filter((p) => !p.startsWith("Private/"));
  // The index built first, as the other server benches do.
  const ctx = new Context({ vault: root, cacheDir: join(work, "cache") });
  ctx.index();
  ctx.close();
  console.error(`[bench] ${n}: vault and index ready`);
  const server = await startServer({
    // biome-ignore lint/suspicious/noExplicitAny: a test keychain
    keychain: memoryKeychain() as any,
    vault: root,
    cacheDir: join(work, "cache"),
    port: 0,
    log: (m: string) => console.error(`[server] ${m}`),
  });
  // Signed in as the browser is: the bin is the browser's, and the terminal without the Private
  // grant may not trash.
  const link = new URL(server.signInUrl());
  const page = await new Promise<{ cookie: string; body: string }>((resolve) => {
    request(
      { host: "127.0.0.1", port: server.port, path: link.pathname + link.search, headers: { host: `127.0.0.1:${server.port}` } },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] as string, body }));
      },
    ).end();
  });
  const auth = {
    cookie: page.cookie,
    "x-pompom-session": /<meta name="pompom-header" content="([^"]+)">/.exec(page.body)?.[1] ?? "",
  };
  const call = (command: string, input: unknown) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: `/api/${command.split(" ").join("/")}`,
          method: "POST",
          headers: { host: `127.0.0.1:${server.port}`, "content-type": "application/json", ...auth },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(input));
    });
  const timed = async (path: string) => {
    const t = performance.now();
    const r = await call("note trash", { note: path });
    const ms = performance.now() - t;
    if (r.status !== 200) throw new Error(`${path}: ${r.status} ${r.body}`);
    return ms;
  };
  try {
    const until = Date.now() + 60_000;
    while (!server.host.status.lastSync && Date.now() < until) await sleep(50);
    console.error(`[bench] ${n}: server ready (${server.host.status.lastSync ? "synced" : "not synced after 60 s"})`);
    let next = 0;
    const pick = () => notes[(next++ * 7919) % notes.length] as string;
    const rows: Record<string, number[]> = {
      first: [],
      held: [],
      other05: [],
      other3: [],
      pompom05: [],
      attach10: [],
    };
    // During history's first checkpoint of the vault, which starts with the server.
    rows.first?.push(await timed(pick()));
    // History's first checkpoint, and the start's other work, out of the way.
    await sleep(8000);
    for (let r = 0; r < ROUNDS; r++) {
      if (process.env.TRASH_TIMING) console.error(`-- round ${r}: held`);
      rows.held?.push(await timed(pick()));
      await sleep(1500);
      for (const [row, wait] of [
        ["other05", 500],
        ["other3", 3000],
      ] as const) {
        const path = pick();
        const file = join(root, path);
        writeFileSync(file, `${readFileSync(file, "utf8")}\nFrom another app ${r}.\n`);
        await sleep(wait);
        if (process.env.TRASH_TIMING) console.error(`-- round ${r}: ${row}`);
        rows[row]?.push(await timed(path));
        await sleep(1500);
      }
      const path = pick();
      const before = readFileSync(join(root, path), "utf8");
      const w = await call("note write", {
        note: path,
        text: `${before}\nTyped in Pompom ${r}.\n`,
        expected: sha256(Buffer.from(before)),
      });
      if (w.status !== 200) throw new Error(`write ${path}: ${w.status} ${w.body}`);
      await sleep(500);
      if (process.env.TRASH_TIMING) console.error(`-- round ${r}: pompom05`);
      rows.pompom05?.push(await timed(path));
      await sleep(1500);
      // A 10 MB attachment: its version is stored, as any write of it is.
      const big = `bench-attachment-${r}.bin`;
      writeFileSync(join(root, big), Buffer.alloc(10 * 1024 * 1024, r + 1));
      await sleep(1500);
      rows.attach10?.push(await timed(big));
      await sleep(1500);
    }
    console.log(`${n} notes`);
    for (const [row, xs] of Object.entries(rows))
      console.log(
        `  ${row.padEnd(10)} p50 ${p50(xs).toFixed(0)} ms  max ${max(xs).toFixed(0)} ms  (${xs.map((x) => x.toFixed(0)).join(", ")})`,
      );
  } finally {
    await server.close();
    rmSync(work, { recursive: true, force: true });
  }
}
rmSync(process.env.POMPOM_HOME, { recursive: true, force: true });
