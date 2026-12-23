/**
 * `capture keep --carry-out` (Day-first D): a Save Pompom's own page gave while checking is carried
 * out by that page, never by the terminal without the Private grant, which would borrow the page's
 * sight of private captures (Codex recheck, 29 Nov 2026).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkCapture } from "../capture/check.ts";
import { openQueue } from "../capture/place.ts";
import { captureKeep, captureSubmit } from "./capture-commands.ts";
import { Context } from "./context.ts";

const ID = "g5kv4c1t0k2zzzcy";
let dir: string;
let root: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-carry-cmd-"));
  root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), `version: 1\nid: ${ID}\nprivate_tags: [health]\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** What Keep could have written: today's note and Private/Inbox. */
const written = () =>
  ["Daily", "Private/Inbox"].flatMap((d) =>
    existsSync(join(root, d)) ? readdirSync(join(root, d)).map((f) => `${d}/${f}`) : [],
  );

test("the terminal without the grant cannot carry out a Save the page gave while checking", async () => {
  // A server's page: the server checks captures itself (left checking here until the test does).
  const browser = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "browser",
    checkCapture: () => {},
  });
  let id: string;
  try {
    ({ id } = await captureSubmit.run(browser, { kind: "text", text: "Sleep notes #health" }));
    // Given while checking from a page with today open: held by the server for that page.
    const given = await captureKeep.run(
      browser,
      captureKeep.input.parse({
        id,
        today: true,
        privateToInbox: true,
        whenChecked: true,
        byTab: true,
      }),
    );
    expect(given.state).toBe("pending");
    // The day it goes to, as the server has it, so the page holds that day's note even past
    // midnight (Codex recheck 3).
    expect(given.path).toBe(`Daily/${new Date().toLocaleDateString("sv")}.md`);
  } finally {
    browser.close();
  }
  // The check ends: left for the page that gave it.
  const { queue } = openQueue(root, ID);
  try {
    expect((await checkCapture(queue, id)).checked).toBe(true);
  } finally {
    queue.close();
  }
  const cli = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
  try {
    await expect(
      captureKeep.run(cli, captureKeep.input.parse({ id, carryOut: true })),
    ).rejects.toThrow(/Only Pompom's own page/);
  } finally {
    cli.close();
  }
  expect(written()).toEqual([]);
  // The page itself carries it out.
  const page = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
  try {
    const done = await captureKeep.run(page, captureKeep.input.parse({ id, carryOut: true }));
    expect(done).toMatchObject({ state: "kept" });
  } finally {
    page.close();
  }
  expect(written()).toHaveLength(1);
});
