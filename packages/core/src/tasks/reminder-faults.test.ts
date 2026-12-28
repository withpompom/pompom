// Eight claimed faults in reminders (a static review, 19 December 2026), each written as the
// behaviour a person should get. A test that fails today means the claim is true. Real vault in a
// temporary folder, the real functions, a clock given, no sleeping, nothing mocked.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { Records } from "../write/records.ts";
import { VaultWriter } from "../write/writer.ts";
import {
  type AnswerAction,
  answerReminder,
  checkReminders,
  dueAt,
  type Notice,
} from "./reminders.ts";

const VAULT_ID = "r5kv4c1t0k2zzzzz";
const ZONE = "Europe/Dublin";
// Thursday 8 October 2026; Dublin is an hour ahead of UTC.
const at = (hhmm: string, day = "2026-10-08") => dueAt(day, hhmm);
const DAY = "[[Daily/2026-10-08]]";

let dir: string;
let root: string;
let index: SearchIndex;
let records: Records;
let sent: Notice[];
/** Makes a delivery fail when it returns true, for the notice about to be sent. */
let failing: (a: Notice) => boolean;
/** Runs inside a delivery, to change a note while a check is waiting on it. */
let during: (a: Notice) => void;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};

beforeEach(() => {
  process.env.TZ = ZONE;
  dir = mkdtempSync(join(tmpdir(), "pompom-faults-"));
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\n`);
  put("Daily/2026-10-08.md", "# Thursday\n");
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  records = new Records(join(dir, "cache"));
  sent = [];
  failing = () => false;
  during = () => {};
});
afterEach(() => {
  index.close();
  records.close();
  rmSync(dir, { recursive: true, force: true });
});

const sync = () => index.sync();
const check = (now: number) =>
  checkReminders({
    vault: new Vault(root),
    index,
    records,
    vaultId: VAULT_ID,
    now,
    notify: true,
    zone: ZONE,
    deliver: async (a) => {
      if (failing(a)) throw new Error("the notifier did not answer");
      sent.push(a);
      during(a);
    },
  });
const answer = (id: string, action: AnswerAction, now: number, until?: number) => {
  const writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  try {
    return answerReminder(
      { vault: new Vault(root), index, records, writer, now, zone: ZONE },
      id,
      action,
      10,
      until,
    );
  } finally {
    writer.close();
  }
};

describe("claimed faults in reminders", () => {
  test("1: a link whose label holds square brackets reads as its label, never its address or title", async () => {
    put(
      "Survey.md",
      `- [ ] 09:30 [Read [Hull] notes](https://harbour.example/survey?invite=sunfish-token "Boat survey") ${DAY}\n`,
    );
    sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Read [Hull] notes"]);
  });

  test("1b: a link inside another's label leaves no address either", async () => {
    put(
      "Survey.md",
      `- [ ] 09:30 [Read [Hull](https://harbour.example/a?t=kelp) notes](https://harbour.example/b) ${DAY}\n`,
    );
    sync();
    await check(at("09:00"));
    await check(at("09:30") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Read Hull notes"]);
  });

  test("2: a bracket written while the upgrade cannot finish still rings, notice and event", async () => {
    await check(at("08:00"));
    // Records from before brackets were read, and one indexed note that cannot be read now.
    records.setMeta("reminder_brackets", null);
    put("Broken.md", "- [ ] Water the plants\n");
    sync();
    rmSync(join(root, "Broken.md"));
    await check(at("08:05"));
    put("Invoice.md", `- [ ] 10:00 Pay the invoice ${DAY} (@2026-10-08 09:00)\n`);
    sync();
    await check(at("09:00") + 10_000);
    await check(at("10:00") + 10_000);
    expect({
      notice: sent.some((s) => s.title.startsWith("Coming up")),
      event: sent.some((s) => s.title === "Pompom" && s.body === "Pay the invoice"),
    }).toEqual({ notice: true, event: true });
  });

  test("3a: a note renamed outside Pompom after a failed send still gets its reminder", async () => {
    const body = (n: string) => `---\nid: sailnote\n---\n- [ ] 09:00 Order the sails ${DAY}\n${n}`;
    put("Old.md", body(""));
    sync();
    await check(at("08:55"));
    failing = () => true;
    await check(at("09:00") + 10_000);
    expect(sent).toEqual([]);
    failing = () => false;
    rmSync(join(root, "Old.md"));
    put("New.md", body(""));
    sync();
    await check(at("09:01"));
    expect(sent.map((s) => s.body)).toEqual(["Order the sails"]);
  });

  test("3b: Done from a notification still ticks the task after its note was renamed", async () => {
    const text = `---\nid: sailnote\n---\n- [ ] 09:00 Order the sails ${DAY}\n`;
    put("Old.md", text);
    sync();
    await check(at("08:55"));
    await check(at("09:00") + 10_000);
    const id = sent[0]?.actionId as string;
    rmSync(join(root, "Old.md"));
    put("New.md", text);
    sync();
    expect(answer(id, "done", at("09:00") + 30_000).outcome).toBe("done");
  });

  test("3c: a copy of the note, with the same id, never takes the reminder from the note it is in", async () => {
    const text = `---\nid: sailnote\n---\n- [ ] 09:00 Order the sails ${DAY}\n`;
    put("Sails.md", text);
    sync();
    await check(at("08:55"));
    await check(at("09:00") + 10_000);
    const first = sent[0] as Notice;
    put("A copy.md", text);
    sync();
    await check(at("09:01"));
    expect(records.reminderRow(first.key as string)?.path).toBe("Sails.md");
  });

  test("4: a notice is not sent after its event has begun", async () => {
    put("Standup.md", `- [ ] 09:03 Standup ${DAY} (@2026-10-08 09:00)\n`);
    sync();
    await check(at("08:59"));
    await check(at("09:03") + 10_000);
    expect(sent.map((s) => `${s.kind}: ${s.title} / ${s.body}`)).toEqual([
      "reminder: Pompom / Standup",
    ]);
  });

  test("5: the same In 1 hour answer, repeated, leaves the snooze that was accepted", async () => {
    put("Visit.md", `- [ ] 10:10 Visit the chandler ${DAY} (@2026-10-08 09:00)\n`);
    sync();
    await check(at("08:30"));
    await check(at("09:00") + 10_000);
    const first = sent[0] as Notice;
    expect(first.before).toBe(true);
    const id = first.actionId as string;
    expect(answer(id, "hour", at("09:00") + 30_000).outcome).toBe("snoozed");
    expect(answer(id, "hour", at("09:11")).outcome).toBe("already");
    expect(records.reminderRow(first.key as string)).toMatchObject({
      state: "snoozed",
      snoozeUntil: at("09:00") + 30_000 + 3_600_000,
    });
  });

  test("6: a task ticked in its note while another notification is being sent does not ring when its snooze ends", async () => {
    put("Oars.md", `- [ ] 09:00 Order oars ${DAY}\n`);
    put("Ferns.md", `- [ ] 08:30 Water the ferns ${DAY}\n`);
    sync();
    await check(at("08:00"));
    await check(at("08:30") + 10_000);
    const ferns = sent.find((s) => s.body === "Water the ferns") as Notice;
    expect(answer(ferns.actionId as string, "at", at("08:30") + 20_000, at("09:00")).outcome).toBe(
      "snoozed",
    );
    sent = [];
    // While the oars are being announced, the ferns are ticked in another editor.
    during = (a) => {
      if (a.body === "Order oars") put("Ferns.md", `- [x] 08:30 Water the ferns ${DAY}\n`);
    };
    await check(at("09:00") + 10_000);
    expect(sent.map((s) => s.body)).toEqual(["Order oars"]);
  });

  test("7: a reminder that went late after a failed send is not nudged seconds after it", async () => {
    put("Rope.md", `- [ ] 09:00 Buy rope ${DAY}\n`);
    sync();
    await check(at("08:55"));
    failing = () => true;
    await check(at("09:00") + 10_000);
    failing = () => false;
    await check(at("09:12"));
    await check(at("09:12") + 15_000);
    expect(sent.map((s) => s.kind)).toEqual(["reminder"]);
  });

  test("8: one check sends one missed summary, however many batches wait", async () => {
    put("Late.md", `- [ ] 08:00 Mend the sail ${DAY}\n- [ ] 08:10 Call the harbour ${DAY}\n`);
    sync();
    await check(at("07:50"));
    failing = (a) => a.kind === "missed";
    await check(at("08:07"));
    failing = () => false;
    expect(sent).toEqual([]);
    await check(at("08:17"));
    expect(sent.filter((s) => s.kind === "missed")).toHaveLength(1);
  });
});
