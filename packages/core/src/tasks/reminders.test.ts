// Reminders (step 19), with a fixed clock and a stand-in for the Mac: due on the minute and never
// twice, claimed before sent, nothing for a task that changed, private words never sent, missed
// reminders as one notification, and clock changes.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { todayCommand } from "../commands/task-commands.ts";
import { runForClient } from "../privacy/egress.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { Records } from "../write/records.ts";
import {
  type Approved,
  asRead,
  checkReminders,
  dueAt,
  plainBody,
  sendMorning,
  untimedOn,
} from "./reminders.ts";

const VAULT_ID = "r5kv4c1t0k2zzzzz";
// Thursday 8 October 2026; Dublin is an hour ahead of UTC.
const at = (hhmm: string, day = "2026-10-08") => dueAt(day, hhmm);
let dir: string;
let root: string;
let index: SearchIndex;
let records: Records;
let sent: Approved[];
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  process.env.TZ = "Europe/Dublin";
  dir = mkdtempSync(join(tmpdir(), "pompom-remind-"));
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [health]\n`);
  put(
    "Daily/2026-10-08.md",
    "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] 10:00 Send the draft\n- [ ] No time\n",
  );
  put("Private/Plan.md", "- [ ] 09:30 SECRET-PRIVATE plan [[Daily/2026-10-08]]\n");
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  records = new Records(join(dir, "cache"));
  sent = [];
});
afterEach(() => {
  index.close();
  records.close();
  rmSync(dir, { recursive: true, force: true });
});

const check = (now: number, o: { notify?: boolean; deliver?: (a: Approved) => void } = {}) =>
  checkReminders({
    vault: new Vault(root),
    index,
    records,
    vaultId: VAULT_ID,
    now,
    notify: o.notify ?? true,
    deliver: o.deliver ?? ((a) => void sent.push(a)),
  });

describe("a link in a task that reaches a private note never shows its words (security card S2)", () => {
  test("by path, name, other words, Markdown and embed; a note not written yet keeps its words", async () => {
    put("Private/Old Harbour.md", "# Old Harbour\n");
    put("Supplier.md", "# Supplier\n");
    rmSync(join(root, "Private/Plan.md"));
    put(
      "Daily/2026-10-08.md",
      "---\r\nid: day1\r\n---\r\nCafe\u0301 first.\r\n- [ ] 09:30 Call [[Supplier]] about [[Private/Old Harbour]], [[Old Harbour|the boat]], [a berth](../Private/Old%20Harbour.md), ![[Old Harbour]] and [[Not Written]] today\r\n",
    );
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    const out = "(a note left out)";
    expect(sent.map((s) => s.body)).toEqual([
      `Call Supplier about ${out}, ${out}, ${out}, ${out} and Not Written today`,
    ]);
  });

  test("one with no words of its own, and after a byte order mark", async () => {
    put("Private/Old Harbour.md", "# Old Harbour\n");
    rmSync(join(root, "Private/Plan.md"));
    const to = "../Private/Old%20Harbour.md";
    put(
      "Daily/2026-10-08.md",
      `\uFEFF- [ ] 09:30 Go [](${to}), [[Old Harbour| ]], [![Harbour pic](a.png)](${to}) and [x](${to}) now\n`,
    );
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    const out = "(a note left out)";
    expect(sent.map((s) => s.body)).toEqual([`Go ${out}, ${out}, ${out} and ${out} now`]);
  });

  test("a task with no link goes as written", async () => {
    put("Private/Old Harbour.md", "# Old Harbour\n");
    rmSync(join(root, "Private/Plan.md"));
    put("Daily/2026-10-08.md", "- [ ] 09:30 Cafe\u0301 at 5, run `[[Example]]`\n");
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Cafe\u0301 at 5, run [[Example]]"]);
  });

  test("a link's title is left out, in any quotes, as the note shows it", async () => {
    expect(asRead("See [timetable](x.md 'Sunday'), [b](y.md (Monday)) and [c](z.md \"Tue\")")).toBe(
      "See timetable, b and c",
    );
  });

  test("a link to a private note's old place, as another program left it", async () => {
    put("Private/Old Harbour.md", "# Old Harbour\n");
    rmSync(join(root, "Private/Plan.md"));
    put("Daily/2026-10-08.md", "- [ ] 09:30 Paint [[Projects/Old Harbour]] hull\n");
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Paint (a note left out) hull"]);
  });

  test.each(["at its time", "in the morning notice"])(
    "a linked note made private between the judging and the showing, %s",
    async (which) => {
      rmSync(join(root, "Private/Plan.md"));
      put("Mooring.md", "# Mooring\n");
      put(
        "Daily/2026-10-08.md",
        `- [ ] ${which === "at its time" ? "09:30 " : ""}Row to [[Mooring]]\n`,
      );
      index.sync();
      if (which === "at its time") await check(at("09:00"));
      const was = Vault.prototype.readExact;
      let changed = false;
      const reads = vi.spyOn(Vault.prototype, "readExact").mockImplementation(function (
        this: Vault,
        path: string,
      ) {
        const bytes = was.call(this, path);
        if (path === "Mooring.md" && !changed) {
          changed = true;
          put("Mooring.md", "# Mooring\n\nRopes. #health\n");
        }
        return bytes;
      });
      const got: string[] = [];
      try {
        if (which === "at its time") {
          await check(at("09:30") + 10_000);
          got.push(...sent.map((s) => s.body));
        } else {
          const vault = new Vault(root);
          const { tasks } = untimedOn(vault, index, "2026-10-08");
          await sendMorning(
            { vault, index, vaultId: VAULT_ID },
            tasks,
            (a) => void got.push(a.body),
          );
        }
      } finally {
        reads.mockRestore();
      }
      expect(changed).toBe(true);
      expect(got).toHaveLength(1);
      expect(got[0]).not.toContain("Mooring");
    },
  );

  test.each(["*", "**", "_", "`", "\\"])(
    "a file's key never shows, with %s around it in the note",
    async (mark) => {
      rmSync(join(root, "Private/Plan.md"));
      const key = `${"a".repeat(21)}-${"b".repeat(21)}`;
      const end = mark === "\\" ? "" : mark;
      const held = mark === "\\" ? key.replace("-", "\\-") : key;
      const address = `/file/River%20Atlas.pdf?k=${end}${held}${end}`;
      put("Daily/2026-10-08.md", `- [ ] 09:30 Read ${address} now\n- [ ] Post ${address} now\n`);
      index.sync();
      await check(at("09:00"));
      await check(at("09:30") + 10_000);
      const vault = new Vault(root);
      const { tasks } = untimedOn(vault, index, "2026-10-08");
      await sendMorning({ vault, index, vaultId: VAULT_ID }, tasks, (a) => void sent.push(a));
      expect(sent.length).toBeGreaterThanOrEqual(2);
      for (const s of sent) expect(s.body).not.toContain(key);
      expect(sent.filter((s) => s.body.includes(`?k=${"x".repeat(43)} now`)).length).toBe(2);
    },
  );

  test.each(["**", "__", "`", "~~"])(
    "a file's key never shows when %s before it is closed past where the words are cut",
    async (mark) => {
      rmSync(join(root, "Private/Plan.md"));
      const key = `${"a".repeat(21)}-${"b".repeat(21)}`;
      const words = `Read /file/Ferry.pdf?k=${mark}${key} ${"c".repeat(4100)}${mark}`;
      put("Daily/2026-10-08.md", `- [ ] 09:30 ${words}\n- [ ] ${words}\n`);
      index.sync();
      await check(at("09:00"));
      await check(at("09:30") + 10_000);
      const vault = new Vault(root);
      const { tasks } = untimedOn(vault, index, "2026-10-08");
      await sendMorning({ vault, index, vaultId: VAULT_ID }, tasks, (a) => void sent.push(a));
      expect(sent.filter((s) => s.body.includes("Read /file/Ferry.pdf?k=")).length).toBe(2);
      for (const s of sent) expect(s.body).not.toContain(key);
    },
  );

  test("a file's key never shows when the k before it is written %6b, as its address reads too", async () => {
    rmSync(join(root, "Private/Plan.md"));
    const key = "a".repeat(43);
    put("Daily/2026-10-08.md", `- [ ] 09:30 Read /file/Ferry.pdf?%6b=${key} now\n`);
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.filter((s) => s.body.includes("Read /file/Ferry.pdf"))).toHaveLength(1);
    for (const s of sent) expect(s.body).not.toContain(key);
  });

  test("in the morning notice too", async () => {
    put("Private/Old Harbour.md", "# Old Harbour\n");
    put("Daily/2026-10-08.md", "- [ ] Row to [[Old Harbour]]\n");
    index.sync();
    const vault = new Vault(root);
    const { tasks } = untimedOn(vault, index, "2026-10-08");
    const got: string[] = [];
    await sendMorning({ vault, index, vaultId: VAULT_ID }, tasks, (a) => void got.push(a.body));
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("Row to (a note left out)");
  });
});

describe("reminders", () => {
  test("due on the minute, once; never again after a restart; private words never sent", async () => {
    await check(at("09:00"));
    expect(sent).toEqual([]);
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body).sort()).toEqual(["Call the supplier", "Reminder from Pompom"]);
    expect(JSON.stringify(sent)).not.toMatch(/SECRET/);
    await check(at("09:30") + 40_000);
    records.close();
    records = new Records(join(dir, "cache"));
    await check(at("09:30") + 70_000);
    expect(sent.length).toBe(2);
  });

  test("a time with a space after its colon rings, and is not in the words (19 December 2026)", async () => {
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 09: 30 Test the bell\n");
    put("Private/Plan.md", "- [ ] SECRET-PRIVATE plan, no time now\n");
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Test the bell"]);
  });

  test("a task edited, ticked or moved before its time does not fire", async () => {
    await check(at("09:00"));
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [x] 09:30 Call the supplier\n- [ ] 10:15 Send the draft\n",
    );
    put("Private/Plan.md", "- [ ] SECRET-PRIVATE plan, no time now\n");
    index.sync();
    await check(at("10:01"));
    expect(sent).toEqual([]);
    await check(at("10:15") + 5_000);
    expect(sent.map((s) => s.body)).toEqual(["Send the draft"]);
  });

  test("claimed before sent: a failed send stops no other, and is tried again once it can be", async () => {
    await check(at("09:00"));
    let tries = 0;
    const r = await check(at("09:30") + 1_000, {
      deliver: () => {
        tries++;
        throw new Error("the Mac said no");
      },
    });
    expect(r).toMatchObject({ shown: 2, failed: 2 });
    expect(tries).toBe(2);
    // The next check sends both, once; the one after sends nothing more.
    await check(at("09:30") + 31_000);
    await check(at("09:30") + 61_000);
    expect(sent.map((s) => s.body).sort()).toEqual(["Call the supplier", "Reminder from Pompom"]);
  });

  test("asleep for hours: one missed notification, and a Missed list in Today", async () => {
    await check(at("08:00"));
    await check(at("12:00"));
    expect(sent.map((s) => s.body)).toEqual([
      "Reminders were missed while the computer was asleep or off. They are in Today.",
    ]);
    const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
    const o = (
      await runForClient(todayCommand, ctx, todayCommand.input.parse({ date: "2026-10-08" }))
    ).output as { missed: { text: string }[]; timed: unknown[] };
    ctx.close();
    expect(o.missed.map((t) => t.text).sort()).toEqual([
      "09:30 Call the supplier",
      "09:30 SECRET-PRIVATE plan Daily/2026-10-08",
      "10:00 Send the draft",
    ]);
    expect(o.timed).toEqual([]);
  });

  test("notifications off: claimed, nothing sent", async () => {
    await check(at("09:00"));
    await check(at("09:30") + 1_000, { notify: false });
    await check(at("09:30") + 31_000);
    expect(sent).toEqual([]);
  });

  test("clock changes: a missing minute is due after the gap, a repeated one the first time", () => {
    // 28 March 2027: 01:00 GMT becomes 02:00 IST. 01:30 never happens.
    expect(new Date(dueAt("2027-03-28", "01:30")).toISOString()).toBe("2027-03-28T01:00:00.000Z");
    // 25 October 2026: 02:00 IST becomes 01:00 GMT. 01:30 happens twice.
    expect(new Date(dueAt("2026-10-25", "01:30")).toISOString()).toBe("2026-10-25T00:30:00.000Z");
    expect(new Date(dueAt("2026-10-08", "09:30")).toISOString()).toBe("2026-10-08T08:30:00.000Z");
  });

  test("what a notification shows: one line, no control characters, at most 200 characters", () => {
    expect(plainBody(`a\n"; do shell script "rm"\u0007‮ x${"y".repeat(300)}`)).toMatch(
      /^a "; do shell script "rm" xy+$/,
    );
    expect(plainBody("y".repeat(300)).length).toBe(200);
  });

  test("a task's words as they read: a link's text, no address, no marks (15 November 2026)", () => {
    expect(
      plainBody(
        "5 tasks today: Project review, [Services](https://console.example.com/organization/overview?x=(1)) project notes, and 3 more",
      ),
    ).toBe("5 tasks today: Project review, Services project notes, and 3 more");
    expect(asRead("**Call** the *bank* about __it__ and ~~that~~ ==now==")).toBe(
      "Call the bank about it and that now",
    );
    expect(
      asRead("See [[Projects/Shopping list|the list]], [[Shopping]] and [[Garden#Roses]]"),
    ).toBe("See the list, Shopping and Garden");
    expect(asRead("![a cat](cat.png) <b>bold</b> <https://example.com> `a*b*c`")).toBe(
      "a cat bold https://example.com a*b*c",
    );
    expect(asRead("2 \\* 3 \\[not a link\\](x) snake_case_name 买 **牛奶**")).toBe(
      "2 * 3 [not a link](x) snake_case_name 买 牛奶",
    );
    expect(asRead("[link text][ref] a * b * c")).toBe("link text a * b * c");
    expect(asRead("do <not> pay, 3 < 4 > 2")).toBe("do <not> pay, 3 < 4 > 2");
    const started = performance.now();
    expect(plainBody(`${"[".repeat(100_000)}${"**a ".repeat(20_000)}`).length).toBe(200);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("findings from review", () => {
  test("every minute around both clock changes", () => {
    for (let m = 0; m < 60; m++) {
      const mm = String(m).padStart(2, "0");
      expect(new Date(dueAt("2026-10-25", `01:${mm}`, "Europe/Dublin")).toISOString()).toBe(
        `2026-10-25T00:${mm}:00.000Z`,
      );
      expect(new Date(dueAt("2027-03-28", `01:${mm}`, "Europe/Dublin")).toISOString()).toBe(
        "2027-03-28T01:00:00.000Z",
      );
    }
  });

  test("an edit elsewhere in the note while one is sent loses no other reminder", async () => {
    await check(at("09:00"));
    let first = true;
    await check(at("09:30") + 1_000, {
      deliver: (a) => {
        sent.push(a);
        if (first) {
          first = false;
          put(
            "Daily/2026-10-08.md",
            `${readFileSync(join(root, "Daily/2026-10-08.md"), "utf8")}\nSome prose.\n`,
          );
        }
      },
    });
    expect(sent.length).toBe(2);
  });

  // chmod does not deny reads on Windows; this case requires POSIX permissions.
  test.skipIf(process.platform === "win32")(
    "a note that cannot be read is tried again, never skipped",
    async () => {
      await check(at("09:00"));
      chmodSync(join(root, "Daily/2026-10-08.md"), 0o000);
      await check(at("09:30") + 1_000);
      expect(sent.map((s) => s.body)).toEqual(["Reminder from Pompom"]);
      chmodSync(join(root, "Daily/2026-10-08.md"), 0o644);
      await check(at("09:30") + 31_000);
      expect(sent.map((s) => s.body)).toContain("Call the supplier");
    },
  );

  test("a time zone change never loses a reminder still to come", async () => {
    // 09:00 UTC; the 10:30 Dublin task is due 09:30 UTC. In Berlin it would be 08:30 UTC.
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 10:30 Zoned task\n");
    put("Private/Plan.md", "nothing\n");
    index.sync();
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: Date.UTC(2026, 9, 8, 9, 0),
      notify: true,
      deliver: (a) => void sent.push(a),
      zone: "Europe/Dublin",
    });
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: Date.UTC(2026, 9, 8, 9, 1),
      notify: true,
      deliver: (a) => void sent.push(a),
      zone: "Europe/Berlin",
    });
    expect(sent.map((s) => s.body)).toEqual(["Zoned task"]);
  });

  test("ticking an identical earlier task keeps the other's missed state", async () => {
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [x] 09:30 Same\n- [ ] 09:30 Same\n");
    put("Private/Plan.md", "nothing\n");
    index.sync();
    await check(at("08:00"));
    await check(at("12:00"));
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 09:30 Same\n");
    index.sync();
    const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "browser" });
    const o = (
      await runForClient(todayCommand, ctx, todayCommand.input.parse({ date: "2026-10-08" }))
    ).output as { missed: unknown[] };
    // An earlier day's view does not list this day's missed reminders.
    const before = (
      await runForClient(todayCommand, ctx, todayCommand.input.parse({ date: "2026-10-01" }))
    ).output as { missed: unknown[] };
    ctx.close();
    expect(o.missed.length).toBe(1);
    expect(before.missed).toEqual([]);
  });

  test("the claimed notes are told, even with notifications off", async () => {
    await check(at("09:00"));
    const told: string[][] = [];
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:30") + 1_000,
      notify: false,
      deliver: (a) => void sent.push(a),
      claimed: (p) => void told.push(p),
    });
    expect(sent).toEqual([]);
    expect(told.flat().sort()).toEqual(["Daily/2026-10-08.md", "Private/Plan.md"]);
  });
});

test("the terminal without its grant lists only public reminders", async () => {
  const { remindersCommand } = await import("../commands/reminder-commands.ts");
  const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), client: "cli" });
  const ran = await runForClient(
    remindersCommand,
    ctx,
    remindersCommand.input.parse({ date: "2026-10-08" }),
  );
  ctx.close();
  expect(JSON.stringify(ran.output)).not.toMatch(/SECRET/);
  expect(JSON.stringify(ran.output)).toMatch(/Call the supplier/);
  expect(ran.leftOut).toBe(true);
});

describe("second review", () => {
  const run = (now: number, zone = "Europe/Dublin", deliver?: (a: Approved) => void) =>
    checkReminders({
      vault: new Vault(root),
      index,
      records,
      now,
      notify: true,
      deliver: deliver ?? ((a) => void sent.push(a)),
      zone,
    });

  test("identical open tasks at one time are one reminder; ticking one keeps the other's", async () => {
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 09:30 Same\n- [ ] 09:30 Same\n");
    put("Private/Plan.md", "nothing\n");
    index.sync();
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    expect(sent.map((s) => s.body)).toEqual(["Same"]);
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [x] 09:30 Same\n- [ ] 09:30 Same\n");
    index.sync();
    await run(at("09:30") + 31_000);
    expect(sent.length).toBe(1);
  });

  test("an unreadable note across a zone change is still reminded once it can be read", async () => {
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 10:30 Zoned task\n");
    put("Private/Plan.md", "nothing\n");
    index.sync();
    await run(Date.UTC(2026, 9, 8, 9, 0), "Europe/Dublin");
    chmodSync(join(root, "Daily/2026-10-08.md"), 0o000);
    await run(Date.UTC(2026, 9, 8, 9, 1), "Europe/Berlin");
    chmodSync(join(root, "Daily/2026-10-08.md"), 0o644);
    await run(Date.UTC(2026, 9, 8, 9, 2), "Europe/Berlin");
    expect(sent.map((s) => s.body)).toEqual(["Zoned task"]);
  });

  test("a missed task ticked while another is sent is not counted missed", async () => {
    put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] 08:00 Early one\n- [ ] 09:59 Due now\n");
    put("Private/Plan.md", "nothing\n");
    index.sync();
    await run(at("07:00"));
    await run(at("10:00"), "Europe/Dublin", (a) => {
      sent.push(a);
      put(
        "Daily/2026-10-08.md",
        "---\nid: day1\n---\n- [x] 08:00 Early one\n- [ ] 09:59 Due now\n",
      );
    });
    expect(sent.map((s) => s.body)).toEqual(["Due now"]);
  });

  // chmod does not deny reads on Windows; this case requires POSIX permissions.
  test.skipIf(process.platform === "win32")(
    "a note that cannot be read holds only itself: a past task added elsewhere is not missed",
    async () => {
      await run(at("09:00"));
      chmodSync(join(root, "Private/Plan.md"), 0o000);
      await run(at("10:00"));
      put("Later.md", "---\nid: later\n---\n- [ ] 09:45 Added afterwards [[Daily/2026-10-08]]\n");
      index.sync();
      sent.length = 0;
      await run(at("10:01"));
      chmodSync(join(root, "Private/Plan.md"), 0o644);
      expect(sent.map((s) => s.body)).not.toContain(
        "Reminders were missed while the computer was asleep or off. They are in Today.",
      );
    },
  );
});

// chmod does not deny reads on Windows; this case requires POSIX permissions.
test.skipIf(process.platform === "win32")(
  "a recovered note keeps its waiting window until its reminders are claimed",
  async () => {
    const run = (now: number) =>
      checkReminders({
        vault: new Vault(root),
        index,
        records,
        now,
        notify: true,
        deliver: (a) => void sent.push(a),
      });
    await run(at("09:00"));
    chmodSync(join(root, "Daily/2026-10-08.md"), 0o000);
    await run(at("10:00"));
    chmodSync(join(root, "Daily/2026-10-08.md"), 0o644);
    // The check that reads it again fails before claiming, as a crash would.
    const claim = records.claimReminder.bind(records);
    records.claimReminder = () => {
      throw new Error("crash");
    };
    await run(at("10:01")).catch(() => {});
    records.claimReminder = claim;
    expect(records.pendingReminderNotes().map((p) => p.path)).toContain("Daily/2026-10-08.md");
    await run(at("10:02"));
    expect(records.pendingReminderNotes()).toEqual([]);
    expect(sent.map((s) => s.body)).toContain(
      "Reminders were missed while the computer was asleep or off. They are in Today.",
    );
  },
);

describe("open until answered (notifications plan)", () => {
  type N = {
    kind: string;
    body: string;
    actionId?: string;
    key?: string;
    before?: true;
    later?: string[];
  };
  const got: N[] = [];
  const gone: string[] = [];
  const run = (now: number) =>
    checkReminders({
      vault: new Vault(root),
      index,
      records,
      now,
      notify: true,
      deliver: (a) => void got.push(a as N),
      retract: (k) => void gone.push(...k),
      zone: "Europe/Dublin",
    });
  const answer = async (
    id: string,
    action: "done" | "snooze" | "tomorrow" | "gotit" | "hour",
    now: number,
  ) => {
    const { answerReminder } = await import("./reminders.ts");
    const { VaultWriter } = await import("../write/writer.ts");
    const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
    const r = answerReminder(
      { vault: new Vault(root), index, records, writer, now, zone: "Europe/Dublin" },
      id,
      action,
    );
    writer.close();
    return r;
  };
  beforeEach(() => {
    got.length = 0;
    gone.length = 0;
    put("Private/Plan.md", "nothing\n");
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] !09:45 Call the bank\n",
    );
    index.sync();
  });

  test("sent once, nudged once after 10 minutes, then never; Done ticks the task and closes it", async () => {
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const first = got.find((g) => g.body === "Call the supplier");
    expect(first?.kind).toBe("reminder");
    expect(first?.actionId).toMatch(/^[A-Za-z0-9_-]{16}$/);
    await run(at("09:35"));
    expect(got.filter((g) => g.body === "Call the supplier").length).toBe(1);
    await run(at("09:41"));
    await run(at("09:52"));
    const all = got.filter((g) => g.body === "Call the supplier").map((g) => g.kind);
    expect(all).toEqual(["reminder", "nudge"]);
    const r = await answer(first?.actionId as string, "done", at("09:53"));
    expect(r.outcome).toBe("done");
    expect(readFileSync(join(root, "Daily/2026-10-08.md"), "utf8")).toMatch(
      /- \[x\] 09:30 Call the supplier/,
    );
    expect((await answer(first?.actionId as string, "done", at("09:54"))).outcome).toBe("already");
  });

  test("a snooze brings it back once, at its time; Tomorrow moves the task", async () => {
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
    expect((await answer(id, "snooze", at("09:31"))).outcome).toBe("snoozed");
    await run(at("09:38"));
    expect(got.filter((g) => g.body === "Call the supplier").length).toBe(1);
    await run(at("09:41") + 1_000);
    expect(got.filter((g) => g.body === "Call the supplier").map((g) => g.kind)).toEqual([
      "reminder",
      "reminder",
    ]);
    // Back from the snooze with a new id: the first notification's answers have lapsed.
    expect((await answer(id, "snooze", at("09:42"))).outcome).toBe("unknown");
    const again = got.filter((g) => g.body === "Call the supplier")[1]?.actionId as string;
    expect(again).not.toBe(id);
    // Snoozing twice from one notification does nothing the second time.
    expect((await answer(again, "snooze", at("09:42"))).outcome).toBe("snoozed");
    expect((await answer(again, "snooze", at("09:43"))).outcome).toBe("already");
    expect((await answer(again, "tomorrow", at("09:44"))).outcome).toBe("moved");
    expect(readFileSync(join(root, "Daily/2026-10-09.md"), "utf8")).toMatch(
      /09:30 Call the supplier/,
    );
  });

  test("a notice answers the notice only: Got it, In 1 hour and Tomorrow while they come before the task, the file unchanged (A4)", async () => {
    const note = "- [ ] 15:00 Vet visit [[Daily/2026-10-09]] (@2026-10-08 09:30)\n";
    put("Vet.md", note);
    put("Daily/2026-10-09.md", "");
    index.sync();
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const first = got.find((g) => g.body === "Vet visit");
    expect(first).toMatchObject({ before: true, later: ["hour", "tomorrow"] });
    const id = first?.actionId as string;
    // In 1 hour: back at 10:30 with a new id; the task is untouched.
    expect((await answer(id, "hour", at("09:31"))).outcome).toBe("snoozed");
    await run(at("10:29"));
    expect(got.filter((g) => g.body === "Vet visit").length).toBe(1);
    await run(at("10:31") + 1_000);
    const again = got.filter((g) => g.body === "Vet visit")[1];
    expect(again?.actionId).not.toBe(id);
    expect(again?.later).toEqual(["hour", "tomorrow"]);
    // Got it: the notice is answered, nothing written.
    expect((await answer(again?.actionId as string, "gotit", at("10:32"))).outcome).toBe("noted");
    expect(readFileSync(join(root, "Vet.md"), "utf8")).toBe(note);
    expect((await answer(again?.actionId as string, "gotit", at("10:33"))).outcome).toBe("already");
    await run(at("11:40"));
    expect(got.filter((g) => g.body === "Vet visit").length).toBe(2);
  });

  test("a notice's Tomorrow is a snooze to the same time tomorrow, and one that would land after the task answers it", async () => {
    const note = "- [ ] 09:00 Dentist [[Daily/2026-10-10]] (@2026-10-08 09:30)\n";
    put("Dentist.md", note);
    put("Daily/2026-10-10.md", "");
    index.sync();
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const id = got.find((g) => g.body === "Dentist")?.actionId as string;
    expect((await answer(id, "tomorrow", at("09:31"))).outcome).toBe("snoozed");
    await run(at("09:30", "2026-10-09"));
    expect(got.filter((g) => g.body === "Dentist").length).toBe(1);
    await run(at("09:32", "2026-10-09"));
    const back = got.filter((g) => g.body === "Dentist")[1];
    // Tomorrow at 09:32 would be after the 09:00 appointment: no longer offered.
    expect(back?.later).toEqual(["hour"]);
    // Asked anyway (an older notification): the same time tomorrow is past the event: answered, the event reminds at its time.
    expect(
      (await answer(back?.actionId as string, "tomorrow", at("09:33", "2026-10-09"))).outcome,
    ).toBe("noted");
    expect(readFileSync(join(root, "Dentist.md"), "utf8")).toBe(note);
  });

  test("Done on a notice never ticks the task, Got it on a task's own reminder never answers it, and In 1 hour past the task answers the notice", async () => {
    const note = "- [ ] 10:00 Renewal [[Daily/2026-10-08]] (@2026-10-08 09:30)\n";
    put("Renewal.md", note);
    const own = "- [ ] 09:30 Own one [[Daily/2026-10-08]]\n";
    put("Own.md", own);
    put("Daily/2026-10-08.md", "");
    index.sync();
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const notice = got.find((g) => g.body === "Renewal")?.actionId as string;
    const task = got.find((g) => g.body === "Own one")?.actionId as string;
    // An older helper's Done, or the command line's: Pompom opens instead.
    expect((await answer(notice, "done", at("09:31"))).outcome).toBe("open in Pompom");
    expect(readFileSync(join(root, "Renewal.md"), "utf8")).toBe(note);
    expect((await answer(task, "gotit", at("09:31"))).outcome).toBe("open in Pompom");
    expect(records.openReminders().some((r) => r.state !== "answered" && r.path === "Own.md")).toBe(
      true,
    );
    // In 1 hour would be 10:31, after the 10:00 task: the notice is answered, the file unchanged.
    expect((await answer(notice, "hour", at("09:31"))).outcome).toBe("noted");
    expect(readFileSync(join(root, "Renewal.md"), "utf8")).toBe(note);
    expect(readFileSync(join(root, "Own.md"), "utf8")).toBe(own);
  });

  test("an older helper's In 10 minutes on a notice that would land after the task answers it (Codex's review)", async () => {
    const note = "- [ ] 10:00 Train [[Daily/2026-10-08]] (@2026-10-08 09:50)\n";
    put("Train.md", note);
    put("Daily/2026-10-08.md", "");
    index.sync();
    await run(at("09:00"));
    await run(at("09:50") + 1_000);
    const id = got.find((g) => g.body === "Train")?.actionId as string;
    expect((await answer(id, "snooze", at("09:55"))).outcome).toBe("noted");
    expect(readFileSync(join(root, "Train.md"), "utf8")).toBe(note);
  });

  test("a Focus session holds all but ! reminders, and releases them in one notice", async () => {
    await run(at("09:00"));
    records.startFocus(at("09:10"), 60);
    await run(at("09:30") + 1_000);
    await run(at("09:45") + 1_000);
    // Only the one marked ! got through; the other waits, unsent.
    expect(got.map((g) => g.body)).toEqual(["Call the bank"]);
    records.stopFocus(at("09:50"));
    await run(at("09:50") + 1_000);
    expect(got.map((g) => g.kind)).toEqual(["reminder", "held"]);
    expect(
      records
        .openReminders()
        .map((r) => r.state)
        .sort(),
    ).toEqual(["open", "open"]);
  });

  test("a task ticked in the note closes its reminder and takes back its notification", async () => {
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [x] 09:30 Call the supplier\n- [ ] !09:45 Call the bank\n",
    );
    index.sync();
    await run(at("09:31"));
    expect(gone.length).toBe(1);
    await run(at("09:41"));
    expect(got.filter((g) => g.kind === "nudge")).toEqual([]);
  });

  test("review: a snooze set again during a check is not cut short by the check's older view", async () => {
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
    await answer(id, "snooze", at("09:31"));
    const row = records.openReminders().find((r) => r.state === "snoozed");
    // Snoozed again meanwhile (a later deadline), then the older deadline is acted on.
    records.moveReminder(row?.key as string, ["snoozed"], "snoozed", { snoozeUntil: at("10:30") });
    expect(
      records.moveReminder(row?.key as string, ["snoozed"], "open", {}, row?.snoozeUntil as number),
    ).toBe(false);
    await run(at("09:42"));
    expect(got.filter((g) => g.body === "Call the supplier").length).toBe(1);
  });

  test("review: a late reminder during a Focus is held, not sent as missed", async () => {
    await run(at("09:00"));
    records.startFocus(at("09:20"), 60);
    await run(at("09:40"));
    expect(got.map((g) => g.kind)).toEqual([]);
    expect(records.openReminders().map((r) => r.state)).toEqual(["held"]);
    records.stopFocus(at("09:50"));
    await run(at("09:50"));
    expect(got.map((g) => g.kind)).toEqual(["reminder", "held"]);
  });

  test("review: quiet hours hold all but ! reminders, and release them when they end", async () => {
    await run(at("09:00"));
    const o = (now: number) =>
      checkReminders({
        vault: new Vault(root),
        index,
        records,
        now,
        notify: true,
        deliver: (a) => void got.push(a as N),
        zone: "Europe/Dublin",
        quietHours: "09:00-09:40",
      });
    await o(at("09:30") + 1_000);
    expect(got).toEqual([]);
    await o(at("09:41"));
    expect(got.map((g) => g.kind)).toEqual(["held"]);
    await o(at("09:45") + 1_000);
    expect(got.map((g) => g.body).slice(1)).toEqual(["Call the bank"]);
  });

  test("review: records lost, the last day's reminders still waiting come back to the bell, silently", async () => {
    // The index also holds a read connection to records.db after its second sync.
    index.close();
    records.close();
    rmSync(join(dir, "cache", "records.db"), { force: true });
    rmSync(join(dir, "cache", "records.db-wal"), { force: true });
    records = new Records(join(dir, "cache"));
    index = new SearchIndex(new Vault(root), join(dir, "cache"));
    index.sync();
    const told: string[][] = [];
    const r = await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("10:00"),
      notify: true,
      deliver: (a) => void got.push(a as N),
      claimed: (p) => void told.push(p),
      zone: "Europe/Dublin",
    });
    expect(r.missed).toBe(2);
    expect(got).toEqual([]);
    expect(records.openReminders().every((x) => x.state === "missed" && x.actionId)).toBe(true);
    // Open tabs are told, so the bell lists them now and not at the vault's next change (the
    // logic suite's 7.3 waited on it).
    expect(told.flat().sort()).toEqual(
      [...new Set(records.openReminders().map((x) => x.path))].sort(),
    );
    expect(told.flat().length).toBeGreaterThan(0);
  });

  test("review: Tomorrow means the day after today, not after the task's own day", async () => {
    await run(at("09:00"));
    await run(at("09:30") + 1_000);
    const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
    const twoDaysOn = at("09:30") + 2 * 24 * 3600_000;
    expect((await answer(id, "tomorrow", twoDaysOn)).outcome).toBe("moved");
    expect(readFileSync(join(root, "Daily/2026-10-11.md"), "utf8")).toMatch(/Call the supplier/);
  });

  test("review: the records' reminder table is brought up to date even from a part-done change", async () => {
    records.close();
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(join(dir, "cache", "records.db"));
    db.exec(`drop table reminders;
      create table reminders (key text primary key, state text not null, at integer not null,
        path text not null, day text not null, time text not null, action_id text) without rowid;
      insert into reminders values ('k1', 'missed', 1, 'Daily/2026-10-08.md', '2026-10-08', '09:30', null);
      insert into reminders values ('k2', 'shown', 1, 'Daily/2026-10-08.md', '2026-10-08', '10:00', null);`);
    db.close();
    records = new Records(join(dir, "cache"));
    const open = records.openReminders();
    expect(open.map((r) => [r.key, r.state])).toEqual([["k1", "missed"]]);
    expect(open[0]?.actionId).toMatch(/^[0-9a-f]{24}$/);
  });

  test("review 2: a send cut short by a stop goes at the next check, under the same key", async () => {
    await run(at("09:00"));
    // The claim is written, then Pompom stops before sending: as if deliver never returned.
    void checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:30") + 1_000,
      notify: true,
      deliver: () => new Promise(() => {}) as never,
      zone: "Europe/Dublin",
    });
    await new Promise((r) => setTimeout(r, 50));
    const before = records.openReminders().find((r) => r.state === "open");
    expect(before?.unsent).toBe("reminder");
    await run(at("09:31"));
    const again = got.filter((g) => g.body === "Call the supplier");
    expect(again.map((g) => [g.kind, g.key])).toEqual([["reminder", before?.key]]);
    expect(records.reminderRow(before?.key as string)?.unsent).toBeUndefined();
  });

  test("review 2: a reminder snoozed while an earlier send is going is not sent", async () => {
    await run(at("09:00"));
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:30") + 1_000,
      notify: true,
      deliver: () => {
        throw new Error("no");
      },
      zone: "Europe/Dublin",
    });
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] 09:30 Call the printer\n- [ ] !09:45 Call the bank\n",
    );
    index.sync();
    await run(at("09:30") + 2_000);
    got.length = 0;
    // Both waiting to be sent again; the first send snoozes the other one meanwhile.
    for (const r of records.openReminders()) records.markSent(r.key, "x");
    const rows = records.openReminders();
    const [a, b] = rows;
    records.moveReminder(a?.key as string, ["open"], "open", { unsent: "reminder" });
    records.moveReminder(b?.key as string, ["open"], "open", { unsent: "reminder" });
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:32"),
      notify: true,
      deliver: (n) => {
        got.push(n as N);
        if (got.length === 1)
          records.moveReminder(b?.key as string, ["open"], "snoozed", {
            snoozeUntil: at("10:00"),
            unsent: null,
          });
      },
      zone: "Europe/Dublin",
    });
    expect(got.length).toBe(1);
  });

  test("review 2: a Focus started part way through a check holds what follows", async () => {
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] 09:30 Call the printer\n",
    );
    index.sync();
    await run(at("09:00"));
    let t = at("09:30") + 1_000;
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: t,
      clock: () => t,
      notify: true,
      deliver: (n) => {
        got.push(n as N);
        t += 1_000;
        records.startFocus(t, 30);
      },
      zone: "Europe/Dublin",
    });
    expect(got.length).toBe(1);
    expect(
      records
        .openReminders()
        .map((r) => r.state)
        .sort(),
    ).toEqual(["held", "open"]);
  });

  test("review 2: a failed missed notice waits while a Focus holds it", async () => {
    await run(at("08:00"));
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("10:00"),
      notify: true,
      deliver: () => {
        throw new Error("no");
      },
      zone: "Europe/Dublin",
    });
    records.startFocus(at("10:01"), 30);
    await run(at("10:02"));
    expect(got).toEqual([]);
    records.stopFocus(at("10:05"));
    await run(at("10:05"));
    expect(got.map((g) => [g.kind, g.key])).toEqual([["missed", "pompom-missed"]]);
  });

  test("review 3: a task ticked while an earlier send is going is not sent", async () => {
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] 09:30 Call the printer\n",
    );
    index.sync();
    await run(at("09:00"));
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:30") + 1_000,
      notify: true,
      deliver: () => {
        throw new Error("no");
      },
      zone: "Europe/Dublin",
    });
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: at("09:31"),
      notify: true,
      deliver: (n) => {
        got.push(n as N);
        // The other task is ticked in the note while this one goes.
        put(
          "Daily/2026-10-08.md",
          "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [x] 09:30 Call the printer\n",
        );
      },
      zone: "Europe/Dublin",
    });
    expect(got.length).toBe(1);
  });

  test("review 3: a summary waits for a Focus started during an earlier send, and says nothing once its reminders are answered", async () => {
    await run(at("08:00"));
    let t = at("10:00");
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Call the supplier\n- [ ] !09:45 Call the bank\n- [ ] 10:00 Now\n",
    );
    index.sync();
    await checkReminders({
      vault: new Vault(root),
      index,
      records,
      now: t,
      clock: () => t,
      notify: true,
      deliver: (n) => {
        got.push(n as N);
        t += 1_000;
        records.startFocus(t, 30);
      },
      zone: "Europe/Dublin",
    });
    // "Now" went; then a Focus began, so the missed summary waits.
    expect(got.map((g) => g.kind)).toEqual(["reminder"]);
    // Every missed reminder answered before the Focus ends: no summary for nothing.
    for (const r of records.openReminders())
      if (r.state === "missed") records.moveReminder(r.key, ["missed"], "answered", { at: t });
    records.stopFocus(at("10:10"));
    await run(at("10:10"));
    expect(got.filter((g) => g.kind === "missed")).toEqual([]);
  });

  test("review 3: a summary stays only while one of its own reminders waits", async () => {
    await run(at("08:00"));
    await run(at("10:00"));
    expect(records.liveSummaries()).toEqual(["missed"]);
    for (const r of records.openReminders())
      if (r.state === "missed")
        records.moveReminder(r.key, ["missed"], "answered", { at: at("10:01") });
    expect(records.liveSummaries()).toEqual([]);
  });

  // B2 (docs/reminders-review-plan.md): a task's own In 1 hour, This evening before 17:00, and a
  // time typed in the bell, each a snooze in Pompom's records that leaves the note as it is.
  describe("snooze like Apple (B2)", () => {
    const answerAt = async (
      id: string,
      action: "hour" | "evening" | "at",
      now: number,
      until?: number,
    ) => {
      const { answerReminder } = await import("./reminders.ts");
      const { VaultWriter } = await import("../write/writer.ts");
      const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
      const r = answerReminder(
        { vault: new Vault(root), index, records, writer, now, zone: "Europe/Dublin" },
        id,
        action,
        10,
        until,
      );
      writer.close();
      return r;
    };
    const supplier = () =>
      records.openReminders().find((r) => r.day === "2026-10-08" && r.time === "09:30");
    const note = () => readFileSync(join(root, "Daily/2026-10-08.md"), "utf8");

    test("the notification names In 1 hour and This evening before 17:00, In 1 hour alone after", async () => {
      const { taskLater } = await import("./reminders.ts");
      await run(at("09:00"));
      await run(at("09:30") + 1_000);
      expect(got.find((g) => g.body === "Call the supplier")?.later).toEqual(["hour", "evening"]);
      expect(taskLater(at("16:59"), "Europe/Dublin")).toEqual(["hour", "evening"]);
      expect(taskLater(at("17:00"), "Europe/Dublin")).toEqual(["hour"]);
    });

    test("In 1 hour and This evening snooze the task's reminder and leave its note as it was", async () => {
      await run(at("09:00"));
      await run(at("09:30") + 1_000);
      const before = note();
      const first = got.find((g) => g.body === "Call the supplier");
      expect((await answerAt(first?.actionId as string, "hour", at("09:31"))).outcome).toBe(
        "snoozed",
      );
      expect(supplier()?.snoozeUntil).toBe(at("10:31"));
      expect(note()).toBe(before);
      // Back an hour later with a new id; This evening then snoozes it to 18:00.
      await run(at("10:31") + 1_000);
      const back = got.filter((g) => g.body === "Call the supplier").at(-1);
      expect(back?.actionId).not.toBe(first?.actionId);
      expect((await answerAt(back?.actionId as string, "evening", at("10:32"))).outcome).toBe(
        "snoozed",
      );
      expect(supplier()?.snoozeUntil).toBe(at("18:00"));
      expect(note()).toBe(before);
    });

    test("This evening answered after 18:00, or a typed time gone by, opens Pompom and snoozes nothing", async () => {
      await run(at("09:00"));
      await run(at("09:30") + 1_000);
      const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
      expect((await answerAt(id, "evening", at("18:05"))).outcome).toBe("open in Pompom");
      expect((await answerAt(id, "at", at("10:00"), at("09:59"))).outcome).toBe("open in Pompom");
      expect(supplier()?.state).toBe("open");
    });

    test("a task gone since its notification: In 1 hour, This evening and a typed time open Pompom, never a snooze", async () => {
      await run(at("09:00"));
      await run(at("09:30") + 1_000);
      const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
      put("Daily/2026-10-08.md", "---\nid: day1\n---\n- [ ] !09:45 Call the bank\n");
      index.sync();
      expect((await answerAt(id, "hour", at("09:31"))).outcome).toBe("open in Pompom");
      expect((await answerAt(id, "evening", at("09:31"))).outcome).toBe("open in Pompom");
      expect((await answerAt(id, "at", at("09:31"), at("11:00"))).outcome).toBe("open in Pompom");
    });

    test("a typed time snoozes to it, and moves a reminder already snoozed", async () => {
      await run(at("09:00"));
      await run(at("09:30") + 1_000);
      const id = got.find((g) => g.body === "Call the supplier")?.actionId as string;
      expect((await answerAt(id, "hour", at("09:31"))).outcome).toBe("snoozed");
      const friday = dueAt("2026-10-09", "09:00");
      expect((await answerAt(id, "at", at("09:32"), friday)).outcome).toBe("snoozed");
      expect(supplier()?.state).toBe("snoozed");
      expect(supplier()?.snoozeUntil).toBe(friday);
    });
  });
});

// A reminder before the event (docs/task-reminder-offer-plan.md, part B).
describe("a notice before the event, and an undated task's reminder", () => {
  const sync = () => index.sync();
  test("a notice comes at its moment, worded as what is coming, once; the event still at its own time", async () => {
    put("Vet.md", "- [ ] 15:00 Vet appointment [[Daily/2026-10-09]] (@2026-10-08 09:00)\n");
    put("Daily/2026-10-09.md", "");
    sync();
    await check(at("08:00"));
    await check(at("09:00") + 10_000);
    expect(sent.map(({ title, body }) => ({ title, body }))).toContainEqual({
      title: "Coming up on Fri 9 Oct at 15:00",
      body: "Vet appointment",
    });
    const n = sent.length;
    await check(at("09:00") + 70_000);
    await check(at("09:20"));
    // Never nudged after ten minutes.
    expect(sent.length).toBe(n);
    // The event at its own time, with the words only.
    await check(at("15:00", "2026-10-09") - 60_000);
    await check(at("15:00", "2026-10-09") + 10_000);
    expect(sent.at(-1)).toMatchObject({ title: "Pompom", body: "Vet appointment" });
  });

  test("a repeat's notice in its suffix comes at its moment, worded as a bracket's is (A4)", async () => {
    put(
      "Vet.md",
      "- [ ] 15:00 Vet appointment [[Daily/2026-10-09]] 🔁 every year on 9 Oct, 1 day before · k3f9q2 · 2026-10-09\n",
    );
    put("Daily/2026-10-09.md", "");
    sync();
    await check(at("14:00"));
    expect(sent).toEqual([]);
    await check(at("15:00") + 10_000);
    expect(sent.map(({ title, body }) => ({ title, body }))).toContainEqual({
      title: "Coming up on Fri 9 Oct at 15:00",
      body: "Vet appointment",
    });
  });

  test("a private task's notice says nothing of it, its day included", async () => {
    put("Private/Vet.md", "- [ ] 15:00 SECRET vet [[Daily/2026-10-09]] (@2026-10-08 09:00)\n");
    put("Daily/2026-10-09.md", "");
    sync();
    await check(at("08:00"));
    await check(at("09:00") + 10_000);
    const mine = sent.filter((s) => !/supplier/.test(s.body));
    expect(mine.map(({ title, body }) => ({ title, body }))).toContainEqual({
      title: "Pompom",
      body: "Reminder from Pompom",
    });
    expect(JSON.stringify(sent)).not.toMatch(/SECRET|Coming up/);
  });

  // An outside check, 16 December 2026: the edit was tested, the notification after it was not.
  describe("edited before it rings, it rings once at its new moment and never at the old one", () => {
    const was = "- [ ] Feed the cat (@2026-10-08 09:00)\n";
    test.each([
      ["its time, later", was, was.replace("09:00", "11:00"), "11:00", "2026-10-08"],
      ["its time, sooner", was, was.replace("09:00", "08:30"), "08:30", "2026-10-08"],
      ["its date", was, was.replace("10-08", "10-09"), "09:00", "2026-10-09"],
      [
        "the date of a notice before an event",
        "- [ ] 15:00 Feed the cat [[Daily/2026-10-10]] (@2026-10-08 09:00)\n",
        "- [ ] 15:00 Feed the cat [[Daily/2026-10-10]] (@2026-10-09 09:00)\n",
        "09:00",
        "2026-10-09",
      ],
      [
        "a task's own time",
        "- [ ] 09:00 Feed the cat [[Daily/2026-10-08]]\n",
        "- [ ] 11:00 Feed the cat [[Daily/2026-10-08]]\n",
        "11:00",
        "2026-10-08",
      ],
      [
        "a task's own date",
        "- [ ] 09:00 Feed the cat [[Daily/2026-10-08]]\n",
        "- [ ] 09:00 Feed the cat [[Daily/2026-10-09]]\n",
        "09:00",
        "2026-10-09",
      ],
    ])("%s", async (_, before, after, time, day) => {
      const cats = () => sent.filter((s) => s.body === "Feed the cat").length;
      put("Cat.md", before);
      sync();
      await check(at("08:00"));
      put("Cat.md", after);
      sync();
      const due = at(time, day);
      // Looked at on the old moment and up to a minute before the new one: nothing.
      for (const t of [at("09:00") + 10_000, due - 60_000].filter((t) => t < due).sort())
        await check(t);
      expect(cats()).toBe(0);
      await check(due + 10_000);
      expect(cats()).toBe(1);
      // Looked at again, the old moment passing too where it was the later one: no second one.
      await check(due + 40_000);
      if (at("09:00") > due) {
        for (const r of records.openReminders())
          records.moveReminder(r.key, [r.state], "answered", { at: due + 60_000 });
        await check(at("09:00") + 10_000);
      }
      expect(cats()).toBe(1);
    });

    test("edited after it rang, it rings again at the new time", async () => {
      put("Cat.md", was);
      sync();
      await check(at("08:00"));
      await check(at("09:00") + 10_000);
      put("Cat.md", was.replace("09:00", "09:30"));
      sync();
      await check(at("09:15"));
      expect(sent.filter((s) => s.body === "Feed the cat").length).toBe(1);
      await check(at("09:30") + 10_000);
      expect(sent.filter((s) => s.body === "Feed the cat").length).toBe(2);
    });
  });

  test("a bracket after the event, on a ticked task, or a second one does nothing; an undated task's bracket is its reminder", async () => {
    put(
      "Brackets.md",
      [
        "- [ ] 08:00 too late [[Daily/2026-10-08]] (@2026-10-08 09:00)",
        "- [x] ticked (@2026-10-08 09:00)",
        "- [ ] two (@2026-10-08 09:00) (@2026-10-08 09:00)",
        "- [ ] Call mum (@2026-10-08 09:00)",
      ].join("\n"),
    );
    sync();
    await check(at("08:30"));
    sent = [];
    await check(at("09:00") + 10_000);
    const bodies = sent.map((s) => s.body);
    expect(bodies).toContain("Call mum");
    expect(bodies.join("|")).not.toMatch(/too late|ticked|two/);
  });

  test("on the upgrade that first reads brackets, those already due never ring late", async () => {
    await check(at("08:00"));
    // Records from before brackets were read.
    records.setMeta("reminder_brackets", null);
    put("Old.md", "- [ ] Call mum (@2026-10-08 09:00)\n");
    sync();
    sent = [];
    await check(at("09:00") + 10_000);
    expect(sent.map((s) => s.body)).not.toContain("Call mum");
    // A bracket for later still rings.
    put("Old.md", "- [ ] Call mum (@2026-10-08 09:00)\n- [ ] Call dad (@2026-10-08 10:00)\n");
    sync();
    await check(at("10:00") + 10_000);
    expect(sent.map((s) => s.body)).toContain("Call dad");
  });

  test("a bracket is never read as the task's day or time", async () => {
    const { readTasks } = await import("./tasks.ts");
    const t = readTasks(
      "Vet.md",
      "- [ ] vet at 3pm [[Daily/2026-10-09]] (@2026-10-08 09:00)\n",
      (l) => (l.target === "Daily/2026-10-09" ? "Daily/2026-10-09.md" : undefined),
    )[0];
    expect(t).toMatchObject({
      day: "2026-10-09",
      time: "15:00",
      remind: { day: "2026-10-08", time: "09:00" },
    });
    expect(t?.text).not.toMatch(/@/);
  });
});

describe("Ahead on Today, and the lists of reminders (part B)", () => {
  test("a task whose notice has come shows Ahead until its day; never on its day; never to the terminal without the grant if private", async () => {
    put("Vet.md", "- [ ] 15:00 Vet appointment [[Daily/2026-10-10]] (@2026-10-08 09:00)\n");
    put(
      "Private/Dentist.md",
      "- [ ] 11:00 SECRET dentist [[Daily/2026-10-10]] (@2026-10-08 09:00)\n",
    );
    put("Daily/2026-10-10.md", "");
    index.sync();
    const today = async (now: number, client: "browser" | "cli" = "browser") => {
      const ctx = new Context({ vault: root, cacheDir: join(dir, "cache"), now, client });
      try {
        return (await runForClient(todayCommand, ctx, todayCommand.input.parse({}))).output as {
          ahead: { text: string; private?: boolean }[];
        };
      } finally {
        ctx.close();
      }
    };
    expect((await today(at("08:00"))).ahead).toEqual([]);
    const after = await today(at("09:30"));
    expect(after.ahead.map((t) => t.text)).toEqual([
      "11:00 SECRET dentist Daily/2026-10-10",
      "15:00 Vet appointment Daily/2026-10-10",
    ]);
    expect(after.ahead.find((t) => /dentist/.test(t.text))?.private).toBe(true);
    // The event's own day: none.
    expect((await today(at("08:00", "2026-10-10"))).ahead).toEqual([]);
    // The terminal without its grant sees the public one only.
    const scoped = await today(at("09:30"), "cli");
    expect(JSON.stringify(scoped)).not.toMatch(/SECRET/);
    expect(scoped.ahead.map((t) => t.text)).toEqual(["15:00 Vet appointment Daily/2026-10-10"]);
  });
});

describe("a repeating task's words (docs/recurring-tasks-plan.md, section 7)", () => {
  test("its notification and the Do card's words never show the suffix; the Do card has its rule and Skip date", async () => {
    put(
      "Daily/2026-10-08.md",
      "---\nid: day1\n---\n- [ ] 09:30 Weekly review [[Daily/2026-10-08]] 🔁 every Thursday · k7q2xd · 2026-10-08 ^wr\n",
    );
    index.sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toContain("Weekly review");
    expect(JSON.stringify(sent)).not.toMatch(/k7q2xd|🔁/);
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: at("09:31"),
    });
    const o = (
      await runForClient(todayCommand, ctx, todayCommand.input.parse({ date: "2026-10-08" }))
    ).output as { timed: { text: string; repeat?: unknown }[] };
    ctx.close();
    const review = o.timed.find((t) => t.text.includes("Weekly review"));
    expect(review?.text).toBe("09:30 Weekly review Daily/2026-10-08");
    expect(review?.repeat).toEqual({
      says: "Every Thursday",
      long: "every Thursday",
      skip: "2026-10-15",
    });
  });

  test("no Skip date where task skip would refuse: the next one already in the note; a notice bracket skips with it (A4)", async () => {
    put(
      "Repeat refusals.md",
      [
        "- [ ] Bin out [[Daily/2026-10-08]] 🔁 every Thursday · b1nb1n · 2026-10-08 (@2026-10-07 20:00)",
        "- [ ] Plants [[Daily/2026-10-08]] 🔁 every Thursday · p1ant5 · 2026-10-08",
        "- [ ] Plants [[Daily/2026-10-15]] 🔁 every Thursday · p1ant5 · 2026-10-15",
        "- [ ] Rent [[Daily/2026-10-08]] 🔁 every Thursday · r3ntr3 · 2026-10-08",
        "",
      ].join("\n"),
    );
    index.sync();
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "browser",
      now: at("09:31"),
    });
    const o = (
      await runForClient(todayCommand, ctx, todayCommand.input.parse({ date: "2026-10-08" }))
    ).output as { today: { text: string; repeat?: { skip?: string } }[] };
    ctx.close();
    const skipOf = (words: string) => o.today.find((t) => t.text.startsWith(words))?.repeat;
    expect(skipOf("Bin out")).toEqual({
      says: "Every Thursday",
      long: "every Thursday",
      skip: "2026-10-15",
    });
    expect(skipOf("Plants")?.skip).toBeUndefined();
    expect(skipOf("Rent")?.skip).toBe("2026-10-15");
  });
});

// B4 (docs/reminders-review-plan.md): one morning notice of the day's tasks with no time.
describe("the morning notice (B4)", () => {
  type N = { kind: string; title: string; body: string; key?: string };
  const got: N[] = [];
  const taken: string[] = [];
  /** The Mac's alert fails after the card has reached Pompom's tabs. */
  let macFails = false;
  const run = (now: number, o: { morning?: string; quiet?: string; notify?: boolean } = {}) =>
    checkReminders({
      vault: new Vault(root),
      index,
      records,
      now,
      notify: o.notify ?? true,
      deliver: (a) => {
        got.push(a as N);
        if (macFails) throw new Error("no alert");
      },
      retract: (keys) => void taken.push(...keys),
      zone: "Europe/Dublin",
      morningNotice: o.morning ?? "09:00",
      ...(o.quiet ? { quietHours: o.quiet } : {}),
    });
  const mornings = () => got.filter((g) => g.kind === "morning");
  beforeEach(() => {
    got.length = 0;
    taken.length = 0;
    macFails = false;
    put(
      "Shop.md",
      "- [ ] Buy milk [[Daily/2026-10-08]]\n- [ ] 11:00 Timed one [[Daily/2026-10-08]]\n",
    );
    put("Private/Later.md", "- [ ] SECRET-MORNING plan [[Daily/2026-10-08]]\n");
    put("Next.md", "- [ ] Not today [[Daily/2026-10-09]]\n");
    index.sync();
  });

  test("once at its time, the first two public tasks named, a private one counted, never named", async () => {
    await run(at("08:00"));
    await run(at("08:59"));
    expect(mornings()).toEqual([]);
    await run(at("09:00") + 5_000);
    await run(at("09:30"));
    expect(mornings().map((m) => [m.title, m.body])).toEqual([
      ["Pompom", "3 tasks today: No time, Buy milk, and 1 more"],
    ]);
    expect(JSON.stringify(got)).not.toMatch(/SECRET/);
  });

  test("taken back once what it says is no longer so: a task moved to today, one ticked, the day over; one added changes nothing (23 December 2026)", async () => {
    const THE_NOTICE = "pompom-morning-2026-10-08";
    const old = "- [ ] Ring the plumber [[Daily/2026-10-07]]\n";
    put("Old.md", old);
    index.sync();
    await run(at("08:00"));
    await run(at("09:01"));
    expect(mornings().length).toBe(1);
    put("New.md", "- [ ] Added since [[Daily/2026-10-08]]\n");
    index.sync();
    await run(at("09:02"));
    expect(taken).toEqual([]);
    // Moved to today: as many tasks as before, one of them no longer overdue.
    put("Old.md", old.replace("10-07", "10-08"));
    index.sync();
    await run(at("09:03"));
    expect(taken).toEqual([THE_NOTICE]);
    await run(at("09:04"));
    expect(taken).toEqual([THE_NOTICE]);
    expect(mornings().length).toBe(1);
    // Ticked, on another morning's notice.
    records.setMeta("morning_notice", "");
    await run(at("09:05"));
    expect(mornings().length).toBe(2);
    put("Old.md", old.replace("10-07", "10-08").replace("[ ]", "[x]"));
    put("New.md", "- [x] Added since [[Daily/2026-10-08]]\n");
    index.sync();
    await run(at("09:06"));
    expect(taken).toEqual([THE_NOTICE, THE_NOTICE]);
    // Left up all day: gone at the next day's first look.
    records.setMeta("morning_notice", "");
    await run(at("09:07"));
    await run(at("18:30"));
    expect(taken.length).toBe(2);
    await run(at("08:00") + 24 * 3_600_000);
    expect(taken).toEqual([THE_NOTICE, THE_NOTICE, THE_NOTICE]);
  });

  test("one whose alert failed on the Mac is taken back too: its card was shown", async () => {
    put("Mine.md", "- [ ] Ring the plumber [[Daily/2026-10-08]]\n");
    index.sync();
    await run(at("08:00"));
    macFails = true;
    await run(at("09:01"));
    expect(mornings().length).toBe(1);
    put("Mine.md", "- [x] Ring the plumber [[Daily/2026-10-08]]\n");
    index.sync();
    await run(at("09:02"));
    expect(taken).toEqual(["pompom-morning-2026-10-08"]);
  });

  test("a day's note whose lines end in a lone \\r is named, and one with a stray \\r names its own task", async () => {
    const day = (text: string) => {
      put("Daily/2026-10-08.md", text);
      index.sync();
    };
    day("Morning.\r\r- [ ] Buy tea\r");
    await run(at("08:00"));
    await run(at("09:01"));
    expect(mornings().map((m) => m.body)).toEqual([expect.stringContaining("Buy tea")]);
    got.length = 0;
    day("Intro\rmore\n- [ ] 12:00 Call Ann\n- [ ] 13:00 Pay rent\n");
    await run(at("11:59"));
    await run(at("12:00") + 5_000);
    expect(got.map((g) => g.body)).toContain("Call Ann");
    expect(JSON.stringify(got)).not.toContain("Pay rent");
  });

  test("a task in the day's own daily note, with no link, and a repeat with no time are counted", async () => {
    put("Daily/2026-10-08.md", "- [ ] Water the plants\n- [ ] 15:00 Timed in the daily note\n");
    put("Bins.md", "- [ ] Bin day [[Daily/2026-10-08]] 🔁 every Thursday · b1n5d4 · 2026-10-08\n");
    index.sync();
    await run(at("08:00"));
    await run(at("09:01"));
    expect(mornings().map((m) => m.body)).toEqual([
      "4 tasks today: Bin day, Water the plants, and 2 more",
    ]);
    expect(JSON.stringify(got)).not.toMatch(/b1n5d4|🔁/);
  });

  test("nothing at all, today or before: no notice, and the day is done", async () => {
    await run(dueAt("2026-10-05", "08:00"));
    await run(dueAt("2026-10-05", "09:01"));
    expect(mornings()).toEqual([]);
    expect(records.meta("morning_notice")).toBe("2026-10-05");
  });

  test("a long name is shortened, so the earlier days' count always fits", async () => {
    put(
      "Long.md",
      `- [ ] ${"Very long words ".repeat(20)}[[Daily/2026-10-08]]\n- [ ] Old [[Daily/2026-10-01]]\n`,
    );
    index.sync();
    await run(at("08:00"));
    await run(at("09:01"));
    const [body] = mornings().map((m) => m.body);
    expect(body).toMatch(/…, and 2 more · 1 overdue$/);
    expect(body?.length).toBeLessThanOrEqual(200);
  });

  test("a long name is shortened as it reads, never inside a link's words or a character", async () => {
    put(
      "Link.md",
      `- [ ] [Services](https://example.com/${"x".repeat(300)}) ${"y".repeat(141)}😀z [[Daily/2026-10-08]]\n- [ ] Old [[Daily/2026-10-01]]\n`,
    );
    index.sync();
    await run(at("08:00"));
    await run(at("09:01"));
    const [body = ""] = mornings().map((m) => m.body);
    expect(body).toMatch(/^4 tasks today: No time, Services y+…/);
    expect(body).not.toMatch(/\]\(|https/);
    expect(body).toMatch(/· 1 overdue$/);
    expect(body.length).toBeLessThanOrEqual(200);
    expect(body).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  test("held by a Focus, sent once it ends", async () => {
    await run(at("08:00"));
    records.startFocus(at("08:50"), 60);
    await run(at("09:01"));
    expect(mornings()).toEqual([]);
    await run(at("09:51"));
    expect(mornings().length).toBe(1);
  });

  test("open tasks with no time from earlier days are counted after today's, never named; a private one too (19 November 2026)", async () => {
    const earlier = (body = "") => Number(/ (\d+) overdue$/.exec(body)?.[1] ?? 0);
    await run(at("08:00"));
    await run(at("09:01"));
    const before = earlier(mornings()[0]?.body);
    // Again the same morning, with an open one, a done one, a timed one and a private one before it.
    records.setMeta("morning_notice", "");
    got.length = 0;
    put(
      "Old.md",
      "- [ ] OLD-ONE water [[Daily/2026-10-01]]\n- [x] OLD-DONE [[Daily/2026-10-02]]\n- [ ] 08:00 OLD-TIMED [[Daily/2026-10-03]]\n",
    );
    put("Private/Old.md", "- [ ] SECRET-OLD [[Daily/2026-10-04]]\n");
    index.sync();
    await run(at("09:02"));
    const [body] = mornings().map((m) => m.body);
    expect(body).toMatch(/^3 tasks today: No time, Buy milk, and 1 more · \d+ overdue$/);
    expect(earlier(body)).toBe(before + 2);
    // The card is told how many, never which: "Show it" or "Show them" (22 November 2026).
    expect((mornings()[0] as { count?: number }).count).toBe(3 + earlier(body));
    expect(JSON.stringify(got)).not.toMatch(/OLD|SECRET/);
  });

  test("held by quiet hours, sent once they end; never after 18:00; a day with none due of its own says only the earlier days' count", async () => {
    await run(at("08:00"), { quiet: "08:30-10:00" });
    await run(at("09:00") + 5_000, { quiet: "08:30-10:00" });
    expect(mornings()).toEqual([]);
    await run(at("10:01"), { quiet: "08:30-10:00" });
    expect(mornings().length).toBe(1);
    // The next day: Pompom first looks at 18:30, too late for a morning notice.
    await run(dueAt("2026-10-09", "18:30"));
    expect(mornings().length).toBe(1);
    // A day with nothing due of its own: only the earlier days' open tasks, counted.
    await run(dueAt("2026-10-10", "09:01"));
    expect(mornings().map((m) => m.body)[1]).toMatch(/^\d+ overdue tasks?$/);
  });

  test("off, or notifications off: nothing", async () => {
    await run(at("08:00"), { morning: "off" });
    await run(at("09:01"), { morning: "off" });
    await run(at("09:02"), { notify: false });
    await run(at("09:03"));
    expect(mornings()).toEqual([]);
  });

  test("one that cannot be sent is tried again after 10 minutes, three times in all, then left for the day", async () => {
    let tries = 0;
    const failing = (now: number) =>
      checkReminders({
        vault: new Vault(root),
        index,
        records,
        now,
        notify: true,
        deliver: (a) => {
          if ((a as N).kind === "morning") {
            tries++;
            throw new Error("not shown");
          }
        },
        zone: "Europe/Dublin",
        morningNotice: "09:00",
      });
    await failing(at("08:00"));
    await failing(at("09:00") + 5_000);
    await failing(at("09:05"));
    expect(tries).toBe(1);
    await failing(at("09:11"));
    await failing(at("09:22"));
    await failing(at("09:33"));
    await failing(at("09:44"));
    expect(tries).toBe(3);
    // Left for the day: a working notifier later sends nothing more today.
    await run(at("10:00"));
    expect(mornings()).toEqual([]);
  });

  test("more public tasks than two: the first two named, the rest counted", async () => {
    put("Shop.md", "- [ ] Buy milk [[Daily/2026-10-08]]\n- [ ] Buy bread [[Daily/2026-10-08]]\n");
    index.sync();
    await run(at("08:00"));
    await run(at("09:01"));
    expect(mornings().map((m) => m.body)).toEqual(["4 tasks today: No time, Buy milk, and 2 more"]);
  });

  test("its time is before 18:00, This evening", async () => {
    const { checkSetting } = await import("../vault/settings.ts");
    expect(checkSetting("morning_notice", "17:59")).toBe("17:59");
    expect(checkSetting("morning_notice", "off")).toBe("off");
    for (const bad of ["18:00", "23:30", "9:00", "morning"])
      expect(() => checkSetting("morning_notice", bad)).toThrow();
  });

  test("a day already done is not done again when the clock goes back to it", async () => {
    await run(at("08:00"));
    await run(at("09:01"));
    await run(dueAt("2026-10-09", "09:01"));
    expect(mornings().length).toBe(2);
    // The clock set back a day: the records start again from it, and 8 October is done already.
    await run(at("09:30"));
    await run(at("09:31"));
    expect(mornings().length).toBe(2);
  });

  test("a day done by a clock set ahead by mistake holds only that day (Codex's recheck)", async () => {
    await run(dueAt("2026-10-20", "08:00"));
    await run(dueAt("2026-10-20", "09:01"));
    // Nothing due on 20 October itself, only earlier days' tasks counted, and the day is done.
    expect(mornings().map((m) => m.body)).toEqual([expect.stringMatching(/^\d+ overdue tasks?$/)]);
    // The clock put right: the records start again from it, and 8 October was never done.
    await run(at("09:30"));
    await run(at("09:31"));
    expect(mornings().length).toBe(2);
    await run(at("09:45"));
    expect(mornings().length).toBe(2);
  });

  // chmod does not deny reads on Windows; this case requires POSIX permissions.
  test.skipIf(process.platform === "win32")(
    "a note that cannot be read is waited for even when another note has a task, then left out after two looks (Codex's recheck)",
    async () => {
      put("Later.md", "- [ ] Water plants [[Daily/2026-10-08]]\n");
      index.sync();
      chmodSync(join(root, "Later.md"), 0o000);
      try {
        await run(at("09:01"));
        expect(mornings()).toEqual([]);
        // Readable again within 10 minutes: its task is in the notice.
        chmodSync(join(root, "Later.md"), 0o644);
        await run(at("09:12"));
        expect(mornings().map((m) => m.body)).toEqual([
          "4 tasks today: No time, Water plants, and 2 more",
        ]);
        // Another day, the note unreadable throughout: two looks 10 minutes apart, then what could be read.
        put("Later.md", "- [ ] Water plants [[Daily/2026-10-09]]\n");
        put("Shop.md", "- [ ] Buy milk [[Daily/2026-10-09]]\n");
        index.sync();
        chmodSync(join(root, "Later.md"), 0o000);
        const day = (hhmm: string) => dueAt("2026-10-09", hhmm);
        await run(day("09:01"));
        await run(day("09:05"));
        await run(day("09:12"));
        expect(mornings().length).toBe(1);
        await run(day("09:23"));
        expect(mornings().length).toBe(2);
        expect(mornings()[1]?.body).toMatch(/Buy milk/);
        expect(mornings()[1]?.body).not.toMatch(/Water plants/);
      } finally {
        chmodSync(join(root, "Later.md"), 0o644);
      }
    },
  );

  test("another time: 07:30", async () => {
    await run(at("07:00"), { morning: "07:30" });
    await run(at("07:31"), { morning: "07:30" });
    expect(mornings().length).toBe(1);
  });
});
