import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { nextDay } from "../../../packages/core/src/tasks/clock.ts";
import { dayOn } from "../../../packages/core/src/tasks/task-writes.ts";
import { startHarness, watchedPage } from "../shared/harness.ts";

test("To do shows a plain time once in Schedule and Coming up", async () => {
  const h = await startHarness();
  try {
    // Add the tasks after the first reminder check so the notice has already come.
    const day = dayOn(Date.now());
    const path = `Daily/${day}.md`;
    const later = `Daily/${nextDay(day)}.md`;
    const note = "- [ ] Re-entry visa appointments at 14:00\n- [ ] Leave by 15:00\n";
    writeFileSync(join(h.vault, path), note);
    writeFileSync(join(h.vault, later), `- [ ] 晚上8:00开会 (@${day} 00:00)\n`);
    await h.server.host.syncFiles([path, later]);
    const { page, problems } = await watchedPage(h);
    const schedule = page.locator(".do-zone .do-schedule");
    const row = schedule.locator("li", { hasText: "Re-entry visa" });
    await row.waitFor();
    expect(await row.locator(".do-text").textContent()).toBe("Re-entry visa appointments");
    expect(await row.locator(".do-time").textContent()).toBe("14:00");
    expect(await row.getByRole("checkbox").getAttribute("aria-label")).toBe(
      "Done: Re-entry visa appointments 14:00",
    );
    expect((await row.ariaSnapshot()).match(/14:00/g)).toHaveLength(1);
    expect(await schedule.locator(".do-text", { hasText: "Leave by 15:00" }).count()).toBe(1);
    const ahead = page.locator(".do-zone .do-ahead-task", { hasText: "开会" });
    expect(await ahead.locator(".do-text").textContent()).toBe("开会");
    expect(await ahead.locator(".do-meta").textContent()).toContain("20:00");
    expect((await ahead.ariaSnapshot()).match(/20:00/g)).toHaveLength(1);
    expect(readFileSync(join(h.vault, path), "utf8")).toBe(note);
    expect(problems).toEqual([]);
  } finally {
    await h.close();
  }
}, 120_000);
