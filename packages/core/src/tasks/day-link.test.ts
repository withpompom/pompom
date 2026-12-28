// A link to a day dates a task before that day's note is made, by the day's path or the bare date, and
// Pompom's own page and the terminal read the same day (19 December 2026).

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { runForClient } from "../privacy/egress.ts";
import { reachIn } from "./day-link.ts";
import { dayOfUnmade, readTasks } from "./tasks.ts";

const DAY = "2026-12-23";
const NOW = new Date(2026, 11, 23, 8).getTime();
let dir: string;
let home: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-day-link-"));
  home = process.env.POMPOM_HOME;
  process.env.POMPOM_HOME = join(dir, "home");
  mkdirSync(join(dir, "v"));
});
afterEach(() => {
  if (home === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = home;
  rmSync(dir, { recursive: true, force: true });
});

function put(files: Record<string, string>) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, "v", p)), { recursive: true });
    writeFileSync(join(dir, "v", p), text);
  }
}

const read = (p: string) => readFileSync(join(dir, "v", p), "utf8");

async function run(client: "cli" | "browser", name: string, input: unknown = {}) {
  const ctx = new Context({ vault: join(dir, "v"), cacheDir: join(dir, "c"), now: NOW, client });
  try {
    const command = COMMANDS.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name}`);
    return (await runForClient(command, ctx, command.input.parse(input))).output as never;
  } finally {
    ctx.close();
  }
}

/** What Today's timed list and the reminders say of the task in Renew.md, to each of the two readers. */
async function seen(path = "Renew.md") {
  const out: Record<string, unknown> = {};
  for (const client of ["cli", "browser"] as const) {
    const { timed } = (await run(client, "today")) as {
      timed: { path: string; day?: string; time?: string }[];
    };
    const { reminders } = (await run(client, "reminders")) as { reminders: { path: string }[] };
    out[client] = [
      timed.filter((t) => t.path === path).map((t) => `${t.day} ${t.time}`),
      reminders.filter((r) => r.path === path).length,
    ];
    // On no day at all, not on a wrong one: the task's own day, beside the lists of this one.
    const ctx = new Context({ vault: join(dir, "v"), cacheDir: join(dir, "c"), now: NOW, client });
    const [task] = readTasks(path, read(path), reachIn(ctx.index(), path));
    ctx.close();
    if (client === "browser" || !path.startsWith("Private/"))
      expect([client, task?.day]).toEqual([
        client,
        timed.some((t) => t.path === path) ? DAY : undefined,
      ]);
  }
  return out;
}

const DATED = [[`${DAY} 09:00`], 1];
const NONE = [[], 0];
const note = "Words.\n";

describe("a link to a day gives a task its day", () => {
  // The notes there are, then what `[[Daily/<day>]]` and `[[<day>]]` give.
  const cases: [string, Record<string, string>, unknown, unknown][] = [
    ["no note yet", {}, DATED, DATED],
    ["the day's note", { [`Daily/${DAY}.md`]: note }, DATED, DATED],
    ["another note of that name", { [`${DAY}.md`]: note }, DATED, NONE],
    ["one of that name deeper", { [`Archive/Daily/${DAY}.md`]: note }, NONE, NONE],
    ["a private note of that name", { [`Private/${DAY}.md`]: note }, DATED, DATED],
    ["a private one on the day's path", { [`Private/Daily/${DAY}.md`]: note }, DATED, DATED],
    ["the day's note, private by its tag", { [`Daily/${DAY}.md`]: "#secret\n" }, DATED, DATED],
    [
      "the day's note, private by its tag, and another that may be seen",
      { [`Daily/${DAY}.md`]: "#secret\n", [`Work/${DAY}.md`]: note },
      DATED,
      NONE,
    ],
    ["a file of that name", { [DAY]: "words" }, DATED, NONE],
    [
      "the day's note and a private one",
      { [`Daily/${DAY}.md`]: note, [`Private/Daily/${DAY}.md`]: note },
      DATED,
      DATED,
    ],
    [
      "a private one and another that may be seen",
      { [`Private/${DAY}.md`]: note, [`Archive/Old/${DAY}.md`]: note },
      DATED,
      NONE,
    ],
    [
      "a note with the date as an alias",
      { "Trip.md": `---\naliases: ["${DAY}"]\n---\n` },
      DATED,
      NONE,
    ],
    [
      "a private note with the date as an alias",
      { "Private/Trip.md": `---\naliases: ["${DAY}"]\n---\n` },
      DATED,
      DATED,
    ],
  ];
  test.each(cases)("%s: the page and the terminal agree", async (_, files, byPath, bare) => {
    put({ "pompom.yaml": "version: 1\nprivate_tags: [secret]\n", ...files });
    put({ "Renew.md": `- [ ] 09:00 Renew [[Daily/${DAY}]]\n` });
    expect(await seen()).toEqual({ cli: byPath, browser: byPath });
    put({ "Renew.md": `- [ ] 09:00 Renew it [[${DAY}]]\n` });
    expect(await seen()).toEqual({ cli: bare, browser: bare });
  });

  test("a task in a private note, on Pompom's page alone", async () => {
    put({ "Private/Renew.md": `- [ ] 09:00 Renew [[${DAY}]]\n`, [`Private/${DAY}.md`]: note });
    expect(await seen("Private/Renew.md")).toEqual({ cli: NONE, browser: DATED });
  });

  test("the words keep their time, and a heading, a label or a Markdown link name the day too", async () => {
    for (const line of [
      `- [ ] Renew at 9am [[${DAY}]]`,
      `- [ ] 09:00 Renew [[${DAY}#Morning]]`,
      `- [ ] 09:00 Renew [[${DAY}|that day]]`,
      `- [ ] 09:00 Renew [that day](${DAY}.md)`,
    ]) {
      put({ "Renew.md": `${line}\n` });
      expect([line, await seen()]).toEqual([line, { cli: DATED, browser: DATED }]);
    }
  });

  // Two changes of 19 December 2026 met: a space after the time's colon, and a bare date.
  test("a time written with a space beside a bare date: read, moved and ticked as without the space", async () => {
    const closed = (text: string) => text.replaceAll("09: 00", "09:00");
    const after: Record<string, string[]> = {};
    for (const time of ["09: 00", "09:00"]) {
      put({ "Renew.md": `- [ ] ${time} Renew [[${DAY}]]\n` });
      expect([time, await seen()]).toEqual([time, { cli: DATED, browser: DATED }]);
      const hash = () => createHash("sha256").update(read("Renew.md")).digest("hex");
      await run("browser", "task move", {
        path: "Renew.md",
        line: 1,
        hash: hash(),
        to: "2026-12-28",
      });
      const moved = closed(read("Renew.md"));
      put({ "Renew.md": `- [ ] ${time} Bins [[${DAY}]] 🔁 every day · k7q2xd · ${DAY}\n` });
      await run("browser", "task tick", { path: "Renew.md", line: 1, hash: hash() });
      after[time] = [moved, closed(read("Renew.md"))];
    }
    expect(after["09: 00"]).toEqual(after["09:00"]);
    expect(after["09:00"]?.[0]).toBe("- [ ] 09:00 Renew [[Daily/2026-12-28]]\n");
    expect(after["09:00"]?.[1]).toContain("- [ ] 09:00 Bins [[Daily/2026-12-24]] 🔁");
  });

  test("an embed, a link back and a day that does not exist give none", async () => {
    for (const line of [
      `- [ ] 09:00 Renew ![[${DAY}]]`,
      `- [ ] 09:00 Renew ([[${DAY}]])`,
      "- [ ] 09:00 Renew [[2026-02-30]]",
      `- [ ] 09:00 Renew [[${DAY} plan]]`,
    ]) {
      put({ "Renew.md": `${line}\n` });
      expect([line, await seen()]).toEqual([line, { cli: NONE, browser: NONE }]);
    }
  });

  // The notes a writer met: none, one that may be seen, a private one, and the day's own, private.
  const met: [string, Record<string, string>][] = [
    ["no note", {}],
    ["another note of that name", { [`Work/${DAY}.md`]: note }],
    ["a private note of that name", { [`Private/${DAY}.md`]: note }],
    [
      "the day's note, private, and another",
      { [`Daily/${DAY}.md`]: "#secret\n", [`Work/${DAY}.md`]: note },
    ],
  ];
  const settings = { "pompom.yaml": "version: 1\nprivate_tags: [secret]\n" };
  const hashOf = (p: string) => createHash("sha256").update(read(p)).digest("hex");
  // What each gives as read: with another note that may be seen, the link is no day.
  const isDay = (files: Record<string, string>) => !files[`Work/${DAY}.md`];

  describe.each(["browser", "cli"] as const)("a task moved to another day, by %s", (client) => {
    test.each(met)("its bare date goes, with %s", async (_, files) => {
      put({ ...settings, ...files, "Renew.md": `- [ ] 09:00 Renew [[${DAY}]]\n` });
      const move = { path: "Renew.md", line: 1, hash: hashOf("Renew.md"), to: "2026-12-28" };
      await run(client, "task move", move);
      expect(read("Renew.md")).toBe(
        isDay(files)
          ? "- [ ] 09:00 Renew [[Daily/2026-12-28]]\n"
          : `- [ ] 09:00 Renew [[${DAY}]] [[Daily/2026-12-28]]\n`,
      );
    });

    test.each(met)("carried out of a daily note, a reference stays, with %s", async (_, files) => {
      const from = "Daily/2026-12-24.md";
      put({ ...settings, ...files, [from]: `- [ ] 09:00 Pack for [[${DAY}]]\n` });
      await run(client, "task move", { path: from, line: 1, hash: hashOf(from), to: "2026-12-28" });
      expect(read("Daily/2026-12-28.md")).toContain(`- [ ] 09:00 Pack for [[${DAY}]]\n`);
    });

    test.each(met)("a repeat's next one takes the next day, with %s", async (_, files) => {
      const line = `- [ ] 09:00 Bins [[${DAY}]] 🔁 every day · k7q2xd · ${DAY}\n`;
      put({ ...settings, ...files, "Renew.md": line });
      await run(client, "task tick", { path: "Renew.md", line: 1, hash: hashOf("Renew.md") });
      expect(read("Renew.md").includes(`- [ ] 09:00 Bins [[${DAY}]] [[Daily/2026-12-24]]`)).toBe(
        !isDay(files),
      );
      expect(read("Renew.md")).toContain("[[Daily/2026-12-24]] 🔁");
    });
  });

  test.each(met)("a block moved out of a daily note keeps both days, with %s", async (_, files) => {
    const from = "Daily/2026-12-24.md";
    put({ ...settings, ...files, [from]: `- [ ] 09:00 Pack for [[${DAY}]]\n`, "Plan.md": "# P\n" });
    await run("browser", "block move", { note: from, line: 1, to: "Plan.md" });
    expect(read("Plan.md")).toContain(
      isDay(files)
        ? `- [ ] 09:00 Pack for [[Daily/2026-12-24]] [[${DAY}]]`
        : `- [ ] 09:00 Pack for [[${DAY}]] [[Daily/2026-12-24]]`,
    );
  });

  // Codex's reading of this branch, 19 December 2026.
  const move = async (path: string, text: string, to: string, files = {}, client = "browser") => {
    put({ ...settings, ...files, [path]: text });
    const line = text.split("\n").findIndex((l) => l.includes(DAY)) + 1;
    const o = { path, line, hash: hashOf(path), to };
    const error = await run(client as "browser", "task move", o).then(
      () => undefined,
      (e: Error) => e.message,
    );
    return { text: read(path), error };
  };
  const BY_HAND = "This task's day is written in a way I cannot change. Change it by hand.";

  test("no private day note gives a task its day by an alias or a path, to any reader", async () => {
    const hidden = { [`Daily/${DAY}.md`]: "---\naliases: [Renewal]\n---\n#secret words\n" };
    for (const link of ["[[Renewal]]", `[the day](../Daily/${DAY}.md)`]) {
      put({ ...settings, ...hidden, "Work/Renew.md": `- [ ] 09:00 Renew ${link}\n` });
      expect([link, await seen("Work/Renew.md")]).toEqual([link, { cli: NONE, browser: NONE }]);
    }
    // The same links to a day's note that may be seen.
    put({ [`Daily/${DAY}.md`]: "---\naliases: [Renewal]\n---\nWords.\n" });
    for (const link of ["[[Renewal]]", `[the day](../Daily/${DAY}.md)`]) {
      put({ "Work/Renew.md": `- [ ] 09:00 Renew ${link}\n` });
      expect([link, await seen("Work/Renew.md")]).toEqual([link, { cli: DATED, browser: DATED }]);
    }
  });

  test("a move keeps the words its link shows, or refuses", async () => {
    const to = "2026-12-28";
    expect(await move("Renew.md", `- [ ] Renew [[${DAY}|licence deadline]]\n`, to)).toEqual({
      text: `- [ ] Renew [[Daily/${to}|licence deadline]]\n`,
      error: undefined,
    });
    for (const link of [`[[${DAY}|Wed 23 Dec]]`, `[[${DAY}#Morning]]`]) {
      const text = `- [ ] Renew ${link}\n`;
      expect(await move("Renew.md", text, to)).toEqual({ text, error: BY_HAND });
    }
    // Back to its own note's day the link would go, and its words with it.
    const text = `- [ ] Renew [[${DAY}|licence deadline]]\n`;
    expect(await move("Daily/2026-12-20.md", text, "2026-12-20")).toEqual({ text, error: BY_HAND });
  });

  test("a move back to its own day takes the link and one space, and no other", async () => {
    const own = "Daily/2026-12-20.md";
    for (const [line, after] of [
      [`  - [ ] keep  these  spaces [[${DAY}]]`, "  - [ ] keep  these  spaces"],
      [`  - [ ] keep  these [[${DAY}]] spaces ^pads`, "  - [ ] keep  these spaces ^pads"],
      [`  - [ ] [[${DAY}]] keep  these`, "  - [ ] keep  these"],
      [`  - [ ] Call[[${DAY}]] Bob`, "  - [ ] Call Bob"],
      [`  - [ ] Call[[${DAY}]]Bob`, "  - [ ] Call Bob"],
      [`  - [ ] Звонок[[${DAY}]]Иван`, "  - [ ] Звонок Иван"],
      [`  - [ ] 给[[${DAY}]]打电话`, "  - [ ] 给打电话"],
      [`  - [ ] Call [[${DAY}]], then Bob`, "  - [ ] Call, then Bob"],
    ])
      expect((await move(own, `- [ ] Parent\n${line}\n`, "2026-12-20")).text).toBe(
        `- [ ] Parent\n${after}\n`,
      );
  });

  test("a move that would leave it due another day is refused, with nothing written", async () => {
    const text = `- [ ] Trip [[${DAY}]] and [[2026-12-26]]\n`;
    const r = await move("Daily/2026-12-20.md", text, "2026-12-20");
    expect(r).toEqual({ text, error: BY_HAND });
  });

  test("a move that would let a task through a Focus is refused", async () => {
    const text = `- [ ] [[${DAY}]] !09:00 Call\n`;
    const r = await move("Daily/2026-12-20.md", text, "2026-12-20");
    expect(r).toEqual({ text, error: BY_HAND });
  });

  test("a move whose new link would fall inside code is refused, with nothing written", async () => {
    const text = "- [ ] Log `example\n  of code`\n";
    put({ ...settings, "Plan.md": text });
    const o = { path: "Plan.md", line: 1, hash: hashOf("Plan.md"), to: DAY };
    await expect(run("browser", "task move", o)).rejects.toThrow(BY_HAND);
    expect(read("Plan.md")).toBe(text);
  });

  test("a move changes the link that dates the task, never the one back", async () => {
    const r = await move("Renew.md", `- [ ] Pack ([[${DAY}]]) [[Daily/${DAY}]]\n`, "2026-12-28");
    expect(r.text).toBe(`- [ ] Pack ([[${DAY}]]) [[Daily/2026-12-28]]\n`);
  });

  test("a block moved out of a daily note keeps a link back, and its reminder or its place", async () => {
    const from = "Daily/2026-12-24.md";
    const out = async (line: string) => {
      put({ ...settings, [from]: `${line}\n`, "Plan.md": "# P\n" });
      const error = await run("browser", "block move", { note: from, line: 1, to: "Plan.md" }).then(
        () => undefined,
        (e: Error) => e.message,
      );
      return { plan: read("Plan.md"), error };
    };
    for (const back of [DAY, "2026-12-24"])
      expect((await out(`- [ ] Pack ([[${back}]])`)).plan).toContain(
        `- [ ] Pack ([[${back}]]) [[Daily/2026-12-24]]\n`,
      );
    const held = await out(`- [ ] [[${DAY}|!09:00]] Pack`);
    expect(held.plan).toBe("# P\n");
    expect(held.error).toContain("names its day in a way I cannot change");
    // Words that name the other day, with a time: it still moves.
    const named = await out(`- [ ] Pack at 9am for [[2026-12-23]]`);
    expect(named.plan).toContain("- [ ] Pack at 9am for [[Daily/2026-12-24]] [[2026-12-23]]");
    // Into a daily note: the link before a `!` would go, and let it through a Focus.
    const line = `- [ ] [[${DAY}]] !09:00 Call\n`;
    put({ "Plan.md": line, [from]: "Words.\n" });
    const into = run("browser", "block move", { note: "Plan.md", line: 1, to: from });
    await expect(into).rejects.toThrow("names its day in a way I cannot change");
    expect(read("Plan.md")).toBe(line);
  });

  test("the editor is told the day core reads for a task's link", async () => {
    const days = async (text: string, files: Record<string, string>) => {
      put({ ...settings, ...files, "Renew.md": text });
      const r = (await run("browser", "render", { note: "Renew.md", target: "app" })) as {
        links: { day?: string | null }[];
      };
      return r.links.map((l) => l.day);
    };
    const text = `- [ ] Renew at 9am [[${DAY}]] ([x](https://a.example/${DAY}))\n\nOf [[${DAY}]]\n`;
    expect(await days(text, {})).toEqual([DAY, undefined, undefined]);
    expect(await days(text, { [`Private/${DAY}.md`]: note })).toEqual([DAY, undefined, undefined]);
    expect(await days(text, { [`Work/${DAY}.md`]: note })).toEqual([null, undefined, undefined]);
    rmSync(join(dir, "v", "Work"), { recursive: true });
    // An alias beside a private note of that name, and a reference link, which dates nothing.
    const alias = {
      [`Daily/${DAY}.md`]: "---\naliases: [Renewal]\n---\n",
      "Private/Renewal.md": note,
    };
    expect(await days("- [ ] Renew at 9am [[Renewal]]\n", alias)).toEqual([DAY]);
    const by = `- [ ] Call at 9am [the day][due]\n\n[due]: Daily/${DAY}.md\n`;
    expect((await days(by, {}))[0]).toBeNull();
    // A link back, once or beside the same link; brackets round a Markdown link are only brackets.
    expect(await days(`- [ ] Call [[${DAY}]] ([[${DAY}]])\n`, {})).toEqual([null, null]);
    expect(await days(`- [ ] Call ([the day](Daily/${DAY}.md))\n`, {})).toEqual([DAY]);
    // Places are the editor's, after letters written in two parts and Windows line endings.
    expect(await days(`Cafe\u0301\r\n\r\n- [ ] e\u0301 [[${DAY}]]\r\n`, {})).toEqual([DAY]);
  });
});

test("the day a link names while nothing answers to it", () => {
  expect(dayOfUnmade(`Daily/${DAY}`)).toBe(DAY);
  expect(dayOfUnmade(`${DAY}.md`)).toBe(DAY);
  for (const target of [`/${DAY}`, `Notes/${DAY}`, `${DAY}-plan`, "2026-13-01", ""])
    expect(dayOfUnmade(target)).toBeUndefined();
});
