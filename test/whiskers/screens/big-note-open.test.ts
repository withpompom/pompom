// A long note opens within the budget (Stream A, 3 December 2026, after the Windows blocker
// diagnosis): a note of a 400-row table (about 18,000 words) took 1.5-2 s to show its words on the
// Mac and 9-12 s on a Windows PC, even with Pompom running: Pompom answers one thing at a time, and
// the note's backlinks and whole render were answered before the editor's own read of the text. Now
// a long note's words are asked first and the rest once they show. Checked warm (the note opened
// once before, the server running), from the moment the link is followed to the editor holding the
// note's whole text, on the page's own clock: under 200 ms on the Mac (CLAUDE.md, Speed budgets:
// open a note), with a looser ceiling on the slower Linux and Windows lanes, whose numbers are
// printed. Also: a change made outside as the note opens is taken in, never written over (rule 6).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fetched, fulfilled, passedOn } from "../../shared/route-guard.ts";
import {
  editorText,
  type Harness,
  openNote,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

// The budget is held where the check runs alone (Whiskers, nightly: POMPOM_WHISKERS_ALONE), on a
// quiet machine: 200 ms on the Mac (CLAUDE.md, Speed budgets), 1 s on the slower Linux and Windows
// lanes. In a suite's loaded unit stage (six workers beside it) a number that size is the load's,
// not the note's, so there only a loose ceiling is held: it catches the words waiting on whole
// renders again (1.5-2 s alone on the Mac before the fix, far more under load) without flaking
// (Desk, 3 December 2026; 991 ms under load on the cloud Mac with the fix).
const ALONE = process.env.POMPOM_WHISKERS_ALONE === "1";
const BUDGET = ALONE
  ? process.platform === "darwin"
    ? 200
    : 1000
  : process.platform === "win32"
    ? 8000
    : 4000;

// As the table cell editor's tests make it (test/table-cells.ts): 400 rows of 12 cells, then prose
// to about 98 KB.
const tableText = [
  `| ${Array.from({ length: 12 }, (_, c) => `Col ${c + 1}`).join(" | ")} |`,
  `| ${Array.from({ length: 12 }, () => "---").join(" | ")} |`,
  ...Array.from(
    { length: 400 },
    (_, r) => `| ${Array.from({ length: 12 }, (_, c) => `r${r}c${c}`).join(" | ")} |`,
  ),
].join("\n");
let table = `# Table 400\n\nWords before the table.\n\n${tableText}\n\nWords after the table.\n`;
for (let i = 0; Buffer.byteLength(table) < 98 * 1024 - 200; i++)
  table += `\nWorld models let a robot plan inside a learned simulator. 世界模型让机器人在学到的模拟器里规划。 ${i}\n`;

const prose = `# Long prose\n\n${Array.from(
  { length: 900 },
  (_, i) =>
    `${i % 30 === 0 ? `## Part ${i / 30}\n\n` : ""}Paragraph ${i}: world models plan inside a learned simulator, 世界模型在学到的模拟器里规划, so small mistakes compound unless they are corrected early.`,
).join("\n\n")}\n`;

/** Milliseconds from following the link to the editor holding `text`, on the page's clock. */
async function warmOpen(page: Parameters<typeof editorText>[0], path: string, text: string) {
  return page.evaluate(
    ({ hash, length, head }) =>
      new Promise<number>((done, fail) => {
        const t0 = performance.now();
        location.hash = hash;
        const tick = () => {
          const doc = (
            document.querySelector(".live-editor") as
              | (HTMLElement & {
                  liveView?: {
                    state: { doc: { length: number; sliceString(a: number, b: number): string } };
                  };
                })
              | null
          )?.liveView?.state.doc;
          if (doc && doc.length === length && doc.sliceString(0, head.length) === head)
            return done(performance.now() - t0);
          if (performance.now() - t0 > 20_000) return fail(new Error("not open after 20 s"));
          requestAnimationFrame(tick);
        };
        tick();
      }),
    { hash: hashOf(path), length: text.length, head: text.slice(0, 200) },
  );
}

describe("a long note opens within the budget, warm", () => {
  for (const [path, text, what] of [
    ["Table 400.md", table, "a 400-row table"],
    ["Long prose.md", prose, "100 KB of prose"],
  ] as const)
    test(`${what}: the words are in the editor within ${BUDGET} ms`, async () => {
      expect(Buffer.byteLength(text)).toBeGreaterThan(90_000);
      const { page, problems } = await watchedPage(h);
      await openNote(h, page, "Start.md", "Where the reader began.\n");
      // Opened once, so the server and the page have met it (the warm case a person meets).
      await openNote(h, page, path, text);
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        await openNote(h, page, "Start.md", "Where the reader began.\n");
        times.push(await warmOpen(page, path, text));
        await settled(page);
      }
      times.sort((a, b) => a - b);
      console.log(
        `big-note-open ${path} on ${process.platform} (${ALONE ? "alone" : "in a suite"}): ${times.map((t) => Math.round(t)).join(", ")} ms`,
      );
      expect(
        times[1],
        `${what}: median warm open ${Math.round(times[1] as number)} ms`,
      ).toBeLessThan(BUDGET);
      expect(problems).toEqual([]);
      await page.close();
    }, 120_000);

  test("every kind of picture is drawn as a note opens, cold and warm (rule 17): a wikilink picture, a Markdown picture, a phone-sized photo, an embedded note", async () => {
    const { page, problems } = await watchedPage(h);
    // Tall enough that the whole note is in the editor's drawn range, the embed at its end too.
    await page.setViewportSize({ width: 1280, height: 2600 });
    await openNote(h, page, "Start.md", "Where the reader began.\n");
    // Pictures made in the page: a small PNG and a phone photo's size as a JPEG.
    const made = await page.evaluate(async () => {
      const make = async (w: number, hgt: number, type: string) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = hgt;
        const g = c.getContext("2d") as CanvasRenderingContext2D;
        g.fillStyle = "#7a9";
        g.fillRect(0, 0, w, hgt);
        g.fillStyle = "#345";
        g.fillRect(w / 4, hgt / 4, w / 2, hgt / 2);
        const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b as Blob), type, 0.9));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let out = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(out);
      };
      return {
        png: await make(640, 400, "image/png"),
        jpeg: await make(4032, 3024, "image/jpeg"),
      };
    });
    writeFileSync(join(h.vault, "Kinds shot.png"), Buffer.from(made.png, "base64"));
    writeFileSync(join(h.vault, "Kinds second.png"), Buffer.from(made.png, "base64"));
    writeFileSync(join(h.vault, "IMG_4410.jpeg"), Buffer.from(made.jpeg, "base64"));
    writeFileSync(join(h.vault, "Kinds embedded.md"), "# Kinds embedded\n\nZQXEMBEDWORDS here.\n");
    await h.server.host.syncFiles([
      "Kinds shot.png",
      "Kinds second.png",
      "IMG_4410.jpeg",
      "Kinds embedded.md",
    ]);
    const path = "Picture kinds.md";
    const text =
      "# Picture kinds\n\nA wikilink picture:\n\n![[Kinds shot.png]]\n\nA Markdown picture:\n\n![The second](Kinds%20second.png)\n\nA phone photo:\n\n![[IMG_4410.jpeg]]\n\nAn embedded note:\n\n![[Kinds embedded]]\n\nEnd.\n";
    const drawn = async (when: string) => {
      await expect
        .poll(() => page.locator(".live-editor .cm-lp-picture img").count(), {
          timeout: 20_000,
          message: `${when}: the three pictures drawn`,
        })
        .toBe(3);
      await expect
        .poll(
          () => page.locator(".live-editor .embed").filter({ hasText: "ZQXEMBEDWORDS" }).count(),
          { timeout: 20_000, message: `${when}: the embedded note drawn` },
        )
        .toBe(1);
    };
    // Cold: the first time the page meets the note.
    await openNote(h, page, path, text);
    await drawn("cold");
    // Warm: away and back.
    for (let i = 0; i < 2; i++) {
      await openNote(h, page, "Start.md", "Where the reader began.\n");
      expect(await warmOpen(page, path, text)).toBeGreaterThan(0);
      await drawn(`warm ${i + 1}`);
      await settled(page);
    }
    expect(problems).toEqual([]);
    await page.close();
  }, 120_000);

  test("a change made outside between the page's read and the first key is read again, not written over", async () => {
    const path = "Outside meanwhile.md";
    const first = `# Outside meanwhile\n\n${"Some words of the note. ".repeat(40)}\n`;
    const outside = `${first}A line another app added.\n`;
    // The page hears nothing of this note's changes from the server, so only the editor's own read
    // can bring the other app's line in.
    const { page, problems } = await watchedPage(h, (p) =>
      p.routeWebSocket("**/ws", (ws) => {
        const server = ws.connectToServer();
        server.onMessage((m) => {
          if (typeof m === "string" && m.includes("Outside meanwhile")) return;
          ws.send(m);
        });
      }),
    );
    await openNote(h, page, "Start.md", "Where the reader began.\n");
    writeFileSync(join(h.vault, path), first);
    await h.server.host.syncFiles([path]);
    // The page's read of the note is held back until another app has changed the file, so the
    // page opens from a read that is already out of date.
    let held = false;
    await page.route("**/api/render", async (route) => {
      const body = route.request().postData() ?? "";
      if (held || !body.includes("Outside meanwhile")) return route.continue();
      held = true;
      const response = await fetched(route);
      if (!response) return;
      writeFileSync(join(h.vault, path), outside);
      await h.server.host.syncFiles([path]);
      await fulfilled(route, { response });
    });
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hashOf(path));
    // The editor takes the other app's version in before anything is typed.
    await expect
      .poll(() => editorText(page), { timeout: 10_000 })
      .toContain("A line another app added.");
    // The first key, at the end of the note.
    await page.locator(".live-editor .cm-content").click();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await page.keyboard.type("Typed here.");
    await settled(page);
    await expect
      .poll(() => readFileSync(join(h.vault, path), "utf8"), { timeout: 10_000 })
      .toContain("Typed here.");
    // Both are kept: the other app's line was not written over, and no conflict was shown.
    expect(readFileSync(join(h.vault, path), "utf8")).toContain("A line another app added.");
    expect(await page.locator(".edit-notice").count()).toBe(0);
    expect(held).toBe(true);
    await page.unroute("**/api/render");
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);

  test("a long note's backlinks and whole render are asked only once its words show", async () => {
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "Start.md", "Where the reader began.\n");
    const asked: string[] = [];
    await page.route(/\/api\/(render|links)$/, async (route) => {
      const body = route.request().postData() ?? "";
      // A page closed meanwhile has no note shown; before the end that reads as "before", a failure.
      const at = await page.evaluate(() => document.body.dataset.noteShown ?? "").catch(() => "");
      if (body.includes("Asked in turn"))
        asked.push(
          `${/"parts":"text"/.test(body) ? "text" : route.request().url().split("/").pop()} ${at.startsWith("Asked in turn") ? "after" : "before"}`,
        );
      return passedOn(route);
    });
    const inTurn = (when: string) => {
      expect(
        asked.filter((a) => /^(render|links) before$/.test(a)),
        when,
      ).toEqual([]);
      expect(asked, when).toContain("links after");
      expect(asked, when).toContain("render after");
      asked.length = 0;
    };
    await openNote(h, page, "Asked in turn.md", prose);
    inTurn("first opened");
    // Away to a screen with no note, and back: the same again (the page forgets what it showed).
    await page.evaluate(() => {
      location.hash = "#/graph";
    });
    // Leaving a long note takes over a second on a busy Windows PC; how long is not checked here.
    await expect.poll(() => page.locator(".live-editor").count(), { timeout: 10_000 }).toBe(0);
    await openNote(h, page, "Asked in turn.md", prose);
    inTurn("back from the Graph");
    // The route stays until the page closes: taking it away with a request still being looked at
    // hung until the time limit on a busy Linux VM (three runs, 18 December 2026).
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);

  test("a failed first links answer is asked again: the backlink shows within a few seconds, not after the next change", async () => {
    const path = "Links asked again.md";
    writeFileSync(
      join(h.vault, "Points at it.md"),
      "# Points at it\n\nSee [[Links asked again]].\n",
    );
    await h.server.host.syncFiles(["Points at it.md"]);
    const { page, problems } = await watchedPage(h);
    await openNote(h, page, "Start.md", "Where the reader began.\n");
    // The first links answer for the note fails in passing (Pompom restarting); none after it.
    let failed = 0;
    await page.route("**/api/links", async (route) => {
      const body = route.request().postData() ?? "";
      if (failed > 0 || !body.includes("Links asked again") || body.includes('"mentions":true'))
        return route.continue();
      failed++;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unavailable", message: "restarting" } }),
      });
    });
    await openNote(h, page, path, "# Links asked again\n\nA note others point at.\n");
    expect(failed).toBe(1);
    // Asked again after 2 s: the backlink and its count show, with no change in the vault.
    await expect
      .poll(() => page.locator(".backlink").filter({ hasText: "Points at it" }).count(), {
        timeout: 6000,
        message: "the backlink shows once the links are asked again",
      })
      .toBe(1);
    await expect
      .poll(() => page.getByText("1 backlink", { exact: true }).count())
      .toBeGreaterThan(0);
    await page.unroute("**/api/links");
    const expected =
      /^(status 503: \S+\/api\/links|console: Failed to load resource: the server responded with a status of 503 \(Service Unavailable\))$/;
    expect(problems.filter((p) => !expected.test(p))).toEqual([]);
    await page.close();
  }, 60_000);
});
