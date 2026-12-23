// Rule 17, pictures never glare in dark mode (Stream E's review of the 80ch width, 4 December 2026:
// in "Embeds of all kinds" at 1600 dark, a tall light-grey picture was a bright block on the dark
// card, dimmed only as every picture is). A mostly light picture is drawn dimmer in dark mode than a
// dark one, still full brightness when the pointer is on it, and unchanged in light mode.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, settled, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
/** A tall RGB picture: `ground` everywhere, with a thin line of `ink` every 20 rows. */
function png(w: number, hgt: number, ground: number, ink: number): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < hgt; y++) {
    const v = y % 20 === 0 ? ink : ground;
    rows.push(Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, v)]));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(hgt, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const brightness = (filter: string) => {
  const m = /brightness\(([\d.]+)\)/.exec(filter);
  return m ? Number(m[1]) : 1;
};

describe("a light picture never glares in dark mode", () => {
  test("dark: a light picture is dimmer than a dark one; on hover both are full; light mode leaves both as they are", async () => {
    writeFileSync(join(h.vault, "glare-light.png"), png(240, 900, 228, 120));
    writeFileSync(join(h.vault, "glare-dark.png"), png(240, 300, 40, 90));
    await h.server.host.syncFiles(["glare-light.png", "glare-dark.png"]);
    const { page, problems } = await watchedPage(h);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await openNote(
      h,
      page,
      "Glare.md",
      "A tall light picture:\n\n![[glare-light.png]]\n\nA dark one:\n\n![[glare-dark.png]]\n\nWords after.\n",
    );
    const pic = (name: string) => page.locator(`img.pic[src*="${name}"]`).first();
    await pic("glare-light").waitFor();
    await pic("glare-dark").waitFor();
    const filterOf = (name: string) => pic(name).evaluate((e) => getComputedStyle(e).filter);
    // Move the pointer off both pictures.
    await page.mouse.move(5, 5);
    // Before and after pictures for a review, when asked for (taken before the check, so the
    // picture without the fix is kept too).
    if (process.env.GLARE_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({
        path: join(process.env.GLARE_SHOTS, "glare-dark.png"),
        fullPage: true,
      });
    }
    await expect
      .poll(async () => brightness(await filterOf("glare-light")), { timeout: 5000 })
      .toBeLessThan(0.8);
    expect(brightness(await filterOf("glare-dark"))).toBeCloseTo(0.88, 2);
    // Looked at: full brightness.
    await pic("glare-light").hover();
    await expect
      .poll(async () => brightness(await filterOf("glare-light")), { timeout: 5000 })
      .toBe(1);
    await page.mouse.move(5, 5);
    // Light mode: no dimming at all.
    await page.emulateMedia({ colorScheme: "light" });
    await settled(page);
    await expect
      .poll(async () => brightness(await filterOf("glare-light")), { timeout: 5000 })
      .toBe(1);
    // Polled too: the filter eases over 0.2 s.
    await expect
      .poll(async () => brightness(await filterOf("glare-dark")), { timeout: 5000 })
      .toBe(1);
    expect(problems).toEqual([]);
    await page.close();
  });

  test("a picture drawn again is marked from its address's remembered tone, at its load, before the page is idle", async () => {
    writeFileSync(join(h.vault, "glare-again.png"), png(240, 900, 228, 120));
    await h.server.host.syncFiles(["glare-again.png"]);
    const { page, problems } = await watchedPage(h);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await openNote(
      h,
      page,
      "Again.md",
      "A light picture:\n\n![[glare-again.png]]\n\nWords after.\n",
    );
    const first = page.locator('img.pic[src*="glare-again"]').first();
    await first.waitFor();
    // The first load measures the address when the page is idle, and remembers it.
    await expect.poll(() => first.getAttribute("data-tone"), { timeout: 5000 }).toBe("light");
    // A second picture with the same address, as an editor widget is made again when it scrolls
    // back into view. Its tone is read in its own load listener, which runs straight after the
    // page's (a capturing listener on the document) and before any idle callback could: only a
    // remembered tone can be there by then.
    const atLoad = await first.evaluate(
      (e) =>
        new Promise<string>((resolve, reject) => {
          const again = document.createElement("img");
          again.className = "pic";
          again.addEventListener("load", () => resolve(again.dataset.tone ?? "none"));
          again.addEventListener("error", () => reject(new Error("the picture did not load")));
          again.src = (e as HTMLImageElement).currentSrc || (e as HTMLImageElement).src;
          document.body.append(again);
        }),
    );
    expect(atLoad).toBe("light");
    expect(problems).toEqual([]);
    await page.close();
  });
});
