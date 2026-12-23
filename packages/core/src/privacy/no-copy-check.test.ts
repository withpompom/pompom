// The copy check is gone from every sending path (docs/private-strictness-plan.md, card 1): no
// production module reaches the quotation engine in privacy/quotes.ts, so no question, Keep, Ask
// about this or link title can be refused, held or kept waiting for the words it carries. The file
// stays for its own tests and the benches until it is removed; only a type may be named from it.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

const REPO = join(import.meta.dirname, "../../../..");

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("the copy check is off every sending path", () => {
  const files = ["packages", "apps"].flatMap((top) =>
    readdirSync(join(REPO, top), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        try {
          return sources(join(REPO, top, d.name, "src"));
        } catch {
          return [];
        }
      }),
  );

  test("no production module imports privacy/quotes.ts, beyond naming a type", () => {
    expect(files.length).toBeGreaterThan(100);
    const reaching: string[] = [];
    for (const f of files) {
      if (f.endsWith(join("privacy", "quotes.ts"))) continue;
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(
        /(?:^|\n)\s*(import|export)(\s+type)?\b[^;]*?from\s+["']([^"']*quotes(?:\.ts)?)["']/g,
      )) {
        if (!/privacy\/quotes(\.ts)?$|^\.\/quotes(\.ts)?$/.test(m[3] ?? "")) continue;
        if (m[2]) continue;
        reaching.push(`${relative(REPO, f)}: ${m[0].trim().slice(0, 120)}`);
      }
      if (/import\(\s*["'][^"']*privacy\/quotes/.test(text)) reaching.push(relative(REPO, f));
    }
    expect(reaching).toEqual([]);
  });

  test("none of the removed names is left in production code", () => {
    const gone =
      /\b(checkQuote|sendAnyway|offerSendAnyway|SEND_ANYWAY_NOT_HERE|sentAnyway|AskPrivateOrigin|ChainHeld|waitForQuoteCheck|ASK_CHECK_WAIT_MS)\b/;
    const left = files
      .filter((f) => !f.endsWith(join("privacy", "quotes.ts")))
      .filter((f) => gone.test(readFileSync(f, "utf8")))
      .map((f) => relative(REPO, f));
    expect(left).toEqual([]);
  });
});
