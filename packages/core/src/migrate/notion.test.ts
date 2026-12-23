// Reading a Notion export: ids dropped, titles from headings, nested pages in their own folders,
// links to pages and files as wikilinks, databases as a table note with each row's page kept as a
// note only when it has words of its own,
// a split export merged, and what cannot be read listed.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "../commands/context.ts";
import { init } from "../commands/init.ts";
import { choiceFor, migrate, migrateApply } from "../commands/migrate-commands.ts";
import { render } from "../commands/render-command.ts";
import { csv } from "./csv.ts";
import { makeZip, type TestEntry } from "./make-zip.ts";
import { compileFormat } from "./moment.ts";
import { convertLines, readNotion } from "./notion.ts";
import { type Choices, planObsidian } from "./plan.ts";

const A = "1a2b3c4d5e6f708192a3b4c5d6e7f801";
const B = "2b3c4d5e6f708192a3b4c5d6e7f80112";
const C = "3c4d5e6f708192a3b4c5d6e7f8011223";
const DB = "4d5e6f708192a3b4c5d6e7f801122334";
const R1 = "5e6f708192a3b4c5d6e7f80112233445";
const R2 = "6f708192a3b4c5d6e7f8011223344556";
const U = "708192a3b4c5d6e7f801122334455667";

/** A small workspace as Notion exports it, inside its `Export-…/` folder. */
function workspace(): TestEntry[] {
  const top = "Export-9f8e7d6c";
  return [
    {
      name: `${top}/Projects ${A}.md`,
      data: `# Projects\n\nSee [Plan](Projects%20${A}/Plan%20${B}.md) and [Plan](Projects%20${A}/Plan%20${C}.md).\n\n<aside>\n💡 Keep it small.\n\n</aside>\n\nThe [tasks](https://www.notion.so/Tasks-${DB}?pvs=4) database, and a [web page](https://example.com/x).\n`,
    },
    {
      name: `${top}/Projects ${A}/Plan ${B}.md`,
      data: `# Plan\n\nThe first plan. ![](Plan%20${B}/Untitled.png)\n`,
    },
    { name: `${top}/Projects ${A}/Plan ${B}/Untitled.png`, data: "png one", stored: true },
    { name: `${top}/Projects ${A}/Plan ${C}.md`, data: "# Plan\n\nThe second plan, same title.\n" },
    { name: `${top}/Untitled ${U}.md`, data: "# Untitled\n\nGrocery list for the week\n" },
    {
      name: `${top}/Tasks ${DB}.csv`,
      data: 'Name,Status,Due\nCall the vet,Done,"October 15, 2026"\n',
    },
    {
      name: `${top}/Tasks ${DB}_all.csv`,
      data: '﻿Name,Status,Due\nCall the vet,Done,"October 15, 2026"\nBuy bread,Not started,\n',
    },
    {
      name: `${top}/Tasks ${DB}/Call the vet ${R1}.md`,
      data: "# Call the vet\n\nStatus: Done\nDue: October 15, 2026\n\nAsk about the cat.\n",
    },
    { name: `${top}/Tasks ${DB}/Buy bread ${R2}.md`, data: "# Buy bread\n\nStatus: Not started\n" },
  ];
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-notion-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function exportZip(entries: TestEntry[], name = "Export.zip") {
  const file = join(dir, name);
  writeFileSync(file, makeZip(entries));
  return file;
}

/** The export as a browser leaves it after unzipping the download: a plain folder (Safari does). */
function exportFolder(entries: TestEntry[], name = "Export") {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  for (const e of entries) {
    const file = join(root, ...e.name.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, e.data);
  }
  return root;
}

const text = (n: ReturnType<typeof readNotion>, path: string) =>
  n.read(n.listing.files.find((f) => f.path === path) as never).toString("utf8");

function plannedExport(entries: TestEntry[], choices: Choices = {}) {
  const n = readNotion(exportZip(entries));
  const p = planObsidian({
    ...n,
    from: "notion",
    settings: { dailyFolder: "", daily: compileFormat("[none]"), read: [] },
    vault: { files: [], notes: [], linkSources: () => [], read: () => null },
    choices,
    label: "Notion export",
  });
  return {
    n,
    p,
    close: () => {
      p.close?.();
      n.close();
    },
  };
}

describe("Notion table rows only", () => {
  const database = `Renewals ${DB}`;
  const rowPage = `${database}/Pet insurance ${R1}.md`;
  const icons =
    "Notion's export leaves out page icons: add an emoji at the start of a name to show it.";
  const rowExport = (body: string, extra: TestEntry[] = []): TestEntry[] => [
    { name: `${database}.csv`, data: "Name,Type,Nr.\nPet insurance,Insurance,TEST7\n" },
    { name: rowPage, data: `# Pet insurance\n\n${body}` },
    {
      name: `Links ${A}.md`,
      data: `# Links\n\n[my policy](${encodeURI(rowPage)}) and [policy](https://www.notion.so/${R1})\n`,
    },
    ...extra,
  ];

  it("takes a complete renewal view's rows and columns, with BOMs and invented cells unchanged", () => {
    const header = ["Name", "Renewal Date", "Type", "Nr."];
    const rows = [
      ["Bike cover", "2025.07.18", "Insurance", "DEMO1"],
      ["Library", "2025.08.09", "Membership", ""],
      ["Travel card", "2026.01.02", "ID", "DEMO2"],
      ["Garden fee", "2026.02.15", "Tax", ""],
      ["Club", "2026.06.20", "Membership", "DEMO3"],
      ["Pet insurance", "2026.09.14", "Insurance", "DEMO4"],
    ];
    const allOrder = [0, 3, 1, 2];
    const all = [
      header,
      ...([rows[3], rows[0], rows[5], rows[2], rows[1], rows[4]] as string[][]),
    ].map((row) => allOrder.map((i) => row[i] as string));
    const x = plannedExport([
      { name: `${database}.csv`, data: `\uFEFF${csv([header, ...rows])}` },
      { name: `${database}_all.csv`, data: `\uFEFF${csv(all)}` },
    ]);
    try {
      expect(text(x.n, "Renewals.md")).toBe(
        [header, header.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |\n`).join(""),
      );
      expect(x.p.report.notion).toEqual({ rowsOnly: 6, pages: 0, notice: icons });
    } finally {
      x.close();
    }
  });

  it("uses all rows in their original order when the view omits a row, with view columns first", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nSecond,B\n" },
      { name: `${database}_all.csv`, data: "Name,Nr.,Type\nFirst,TEST1,A\nSecond,TEST2,B\n" },
    ]);
    try {
      expect(text(x.n, "Renewals.md")).toBe(
        "| Name | Type | Nr. |\n| --- | --- | --- |\n| First | A | TEST1 |\n| Second | B | TEST2 |\n",
      );
    } finally {
      x.close();
    }
  });

  it.each<[string, string[][]]>([
    [
      "different cells",
      [
        ["Second", "B", "CHANGED"],
        ["First", "A", "TEST1"],
      ],
    ],
    [
      "a repeated row replacing another",
      [
        ["Second", "B", "TEST2"],
        ["Second", "B", "TEST2"],
      ],
    ],
  ])("compares all cells and row counts when the view has %s", (_kind, rows) => {
    const x = plannedExport([
      { name: `${database}.csv`, data: csv([["Name", "Type", "Nr."], ...rows]) },
      { name: `${database}_all.csv`, data: "Name,Nr.,Type\nFirst,TEST1,A\nSecond,TEST2,B\n" },
    ]);
    try {
      expect(text(x.n, "Renewals.md")).toBe(
        "| Name | Type | Nr. |\n| --- | --- | --- |\n| First | A | TEST1 |\n| Second | B | TEST2 |\n",
      );
    } finally {
      x.close();
    }
  });

  it("keeps the full view's order with identical repeated rows", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nSecond,B\nFirst,A\nFirst,A\n" },
      { name: `${database}_all.csv`, data: "Name,Type\nFirst,A\nSecond,B\nFirst,A\n" },
    ]);
    try {
      expect(text(x.n, "Renewals.md")).toBe(
        "| Name | Type |\n| --- | --- |\n| Second | B |\n| First | A |\n| First | A |\n",
      );
    } finally {
      x.close();
    }
  });

  it("keeps unheaded cells when CSV row widths are irregular", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nFirst,A\n" },
      { name: `${database}_all.csv`, data: "Name,Type\nFirst,A,Extra words\n" },
    ]);
    try {
      expect(text(x.n, "Renewals.md")).toContain("| First | A | Extra words |");
    } finally {
      x.close();
    }
  });

  it.each(["", "Type: Insurance\r\nNr.: TEST7\r\n"])(
    "accepts a title alone or matching CRLF properties: %j",
    (body) => {
      const x = plannedExport(rowExport(body));
      try {
        expect(x.p.files).toHaveLength(2);
        expect(x.p.report.notion).toMatchObject({ rowsOnly: 1, pages: 0 });
      } finally {
        x.close();
      }
    },
  );

  it("keeps only the row for matching properties and redirects links with their shown words", () => {
    const x = plannedExport(rowExport("Type: Insurance\nNr.: TEST7\n"));
    try {
      expect(x.p.files.map((f) => f.target)).toEqual(["Links.md", "Renewals/Renewals.md"]);
      expect(text(x.n, "Renewals/Renewals.md")).toContain("| Pet insurance | Insurance | TEST7 |");
      expect(text(x.n, "Links.md")).toContain(
        "[[Renewals/Renewals|my policy]] and [[Renewals/Renewals|policy]]",
      );
      expect(x.p.report.notion).toEqual({ rowsOnly: 1, pages: 0, notice: icons });
      // Every input page is still accounted for, including the one kept in the table.
      expect(x.p.files.length + x.n.tableRows.size).toBe(x.n.listing.files.length);
    } finally {
      x.close();
    }
  });

  it.each<[string, string, boolean]>([
    ["extra text", "Type: Insurance\nNr.: TEST7\n\nCall before renewing.\n", false],
    ["mismatching value", "Type: Insurance\nNr.: TEST8\n", false],
    ["extra property", "Type: Insurance\nNr.: TEST7\nOwner: Alex\n", false],
    ["extra space in a value", "Type: Insurance\nNr.:  TEST7\n", false],
    ["repeated property", "Type: Insurance\nNr.: TEST7\nNr.: TEST7\n", false],
    ["attachment", "Type: Insurance\nNr.: TEST7\n", true],
  ])("keeps a row note with %s and links it from the first cell", (_kind, body, attachment) => {
    const x = plannedExport(
      rowExport(
        body,
        attachment
          ? [{ name: `${database}/Pet insurance ${R1}/receipt.txt`, data: "Invented receipt" }]
          : [],
      ),
    );
    try {
      const page = attachment
        ? "Renewals/Pet insurance/Pet insurance.md"
        : "Renewals/Pet insurance.md";
      // A repeated property is invalid YAML: the existing privacy rule keeps that note private.
      expect(x.p.files.map((f) => f.source)).toContain(page);
      expect(text(x.n, "Renewals/Renewals.md")).toContain(
        `[[${page.slice(0, -3)}\\|Pet insurance]]`,
      );
      expect(x.p.report.notion).toMatchObject({ rowsOnly: 0, pages: 1 });
    } finally {
      x.close();
    }
  });

  it("marks the table private before omitting a matching row page", () => {
    const x = plannedExport(rowExport("Type: Insurance\nNr.: TEST7\n"), {
      privateFolders: ["Renewals/Pet insurance.md"],
    });
    try {
      expect(x.p.files.find((f) => f.source === "Renewals/Renewals.md")).toMatchObject({
        private: true,
        target: "Private/Renewals/Renewals.md",
      });
      expect(x.p.files.some((f) => f.source === "Renewals/Pet insurance.md")).toBe(false);
      expect(x.p.report.needs.missingLinks).toEqual([]);
    } finally {
      x.close();
    }
  });

  it("inherits an existing private tag from a row-only page", () => {
    const x = plannedExport(
      [
        { name: `${database}.csv`, data: "Name,tags\nPet insurance,diary\n" },
        { name: rowPage, data: "# Pet insurance\n\ntags: diary\n" },
      ],
      { privateTags: ["diary"] },
    );
    try {
      expect(x.p.files).toHaveLength(1);
      expect(x.p.files[0]).toMatchObject({ private: true, target: "Private/Renewals/Renewals.md" });
    } finally {
      x.close();
    }
  });

  it("keeps written dates, times, ranges and multi-select words when a page becomes a row", () => {
    const date = "October 15, 2026 10:30 AM → October 16, 2026 11:45 AM";
    const x = plannedExport([
      {
        name: `${database}.csv`,
        data: csv([
          ["Name", "Date", "Type"],
          ["Meeting", date, "Work, Friends"],
        ]),
      },
      {
        name: `${database}/Meeting ${R1}.md`,
        data: `# Meeting\n\nDate: ${date}\nType: Work, Friends\n`,
      },
    ]);
    try {
      expect(text(x.n, "Renewals/Renewals.md")).toContain(`| Meeting | ${date} | Work, Friends |`);
      expect(x.p.files).toHaveLength(1);
    } finally {
      x.close();
    }
  });
});

describe("what a page below a private page uses is private too", () => {
  const png = `data:image/png;base64,${Buffer.from("89504e470d0a1a0a0000", "hex").toString("base64")}`;
  const placed = (entries: TestEntry[]) => {
    const x = plannedExport(entries, { privateTags: ["private"] });
    try {
      return Object.fromEntries(x.p.files.map((f) => [f.source, f.target]));
    } finally {
      x.close();
    }
  };
  const child = (head: string, body: string): TestEntry[] => [
    {
      name: `Case ${A}.md`,
      data: `# Case\n\n${head}[Visit](${encodeURI(`Case ${A}/Visit ${B}.md`)})\n`,
    },
    { name: `Case ${A}/Visit ${B}.md`, data: `# Visit\n\n${body}\n` },
  ];

  it("a picture Notion wrote into its text, named after it (12 December 2026)", () => {
    const body = `[${png}](${png})`;
    const at = placed(child("#private\n\n", body));
    const pictures = Object.entries(at).filter(([from]) => from.endsWith(".png"));
    expect(pictures).toHaveLength(1);
    for (const [from, to] of Object.entries(at)) expect(to, from).toMatch(/^Private\//);
    // The same pages without the tag: nothing is made private.
    for (const [from, to] of Object.entries(placed(child("", body))))
      expect(to, from).not.toMatch(/^Private\//);
  });

  it("a file it links to that is kept elsewhere; one a public page alone uses stays public", () => {
    const at = placed([
      ...child("#private\n\n", "[transcript.txt](../transcript.txt)"),
      { name: "transcript.txt", data: "words\n" },
      { name: `Open ${C}.md`, data: "# Open\n\n[menu.txt](menu.txt)\n" },
      { name: "menu.txt", data: "soup\n" },
    ]);
    expect(at["transcript.txt"]).toBe("Private/transcript.txt");
    expect(at["menu.txt"]).toBe("menu.txt");
  });

  it("so does a public row's file that the database's own table links, and a private row's is private", () => {
    const at = placed(
      [
        {
          name: `Tasks ${A}_all.csv`,
          data: "Name,File\nSecret,scan.pdf\nOpen,menu.pdf\n",
        },
        {
          name: `Tasks ${A}/Secret ${B}.md`,
          data: "# Secret\n\n#private\n\n[scan](../scan.pdf)\n",
        },
        { name: `Tasks ${A}/Open ${C}.md`, data: "# Open\n\n[menu](../menu.pdf)\n" },
        { name: "scan.pdf", data: "pdf" },
        { name: "menu.pdf", data: "pdf" },
      ].map((e) => ({ ...e, data: e.data.replace(/,(\w+\.pdf)/g, ",[[$1]]") })),
    );
    expect(at["menu.pdf"]).toBe("menu.pdf");
    expect(at["scan.pdf"]).toBe("Private/scan.pdf");
  });

  it("a file only a private row's cell links is private, and a public row's is not (Codex)", () => {
    const at = placed([
      {
        name: `Tasks ${A}_all.csv`,
        data: "Name,File\nSecret,[[scan.pdf]]\nOpen,[[menu.pdf]]\nTwin,[[twin.pdf]]\nTwin,[[other.pdf]]\n",
      },
      { name: `Tasks ${A}/Secret ${B}.md`, data: "# Secret\n\n#private\n\nWords.\n" },
      { name: `Tasks ${A}/Open ${C}.md`, data: "# Open\n\nWords.\n" },
      // Two pages of one title: which row is the private one's cannot be told.
      { name: `Tasks ${A}/Twin ${"d".repeat(32)}.md`, data: "# Twin\n\n#private\n\nWords.\n" },
      { name: `Tasks ${A}/Twin ${"e".repeat(32)}.md`, data: "# Twin\n\nWords.\n" },
      { name: "scan.pdf", data: "pdf" },
      { name: "menu.pdf", data: "pdf" },
      { name: "twin.pdf", data: "pdf" },
      { name: "other.pdf", data: "pdf" },
    ]);
    expect(at["scan.pdf"]).toBe("Private/scan.pdf");
    expect(at["menu.pdf"]).toBe("menu.pdf");
    expect(at["twin.pdf"]).toBe("Private/twin.pdf");
  });

  it("a private row whose page was not found keeps its cell's file private (Claude's review)", () => {
    const row = (csv: string, page: string, words: string) =>
      placed([
        { name: `Tasks ${A}_all.csv`, data: csv },
        { name: `Tasks ${A}/${page} ${B}.md`, data: words },
        { name: "scan.pdf", data: "pdf" },
        { name: "menu.pdf", data: "pdf" },
      ]);
    const secret = (title: string, line = "") => `# ${title}\n\n${line}#private\n\nWords.\n`;
    // No title, a space at its end, and two rows of one title with one page in the export.
    for (const at of [
      row("Name,File\n,[[scan.pdf]]\n", "Untitled", secret("Untitled")),
      row('Name,File\n"Secret ",[[scan.pdf]]\n', "Secret", secret("Secret")),
      row(
        "Name,File,Kind\nTwin,[[menu.pdf]],x\nTwin,[[scan.pdf]],y\n",
        "Twin",
        secret("Twin", "Kind: y\n\n"),
      ),
    ])
      expect(at["scan.pdf"]).toBe("Private/scan.pdf");
    // Thousands of rows whose pages were not found: the lists of pages are shared, never one a row.
    const many = Array.from({ length: 400 }, (_, i) => i);
    const x = readNotion(
      exportZip([
        {
          name: `Tasks ${A}_all.csv`,
          data: `Name,File\n${many.map((i) => `"Row ${i} ",[[menu.pdf]]`).join("\n")}\n`,
        },
        ...many.map((i) => ({
          name: `Tasks ${A}/Row ${i} ${String(i).padStart(32, "0")}.md`,
          data: `# Row ${i}\n\nWords.\n`,
        })),
        { name: "menu.pdf", data: "pdf" },
      ]),
    );
    expect(x.cells).toHaveLength(400);
    expect(new Set(x.cells.flatMap((c) => c.pages)).size).toBe(1);
    x.close();
    // A link in a column's heading is not a private row's.
    const heads = row(
      "Name,File,[[menu.pdf]]\nSecret,[[scan.pdf]],x\n",
      "Secret",
      secret("Secret"),
    );
    expect(heads["menu.pdf"]).toBe("menu.pdf");
    expect(heads["scan.pdf"]).toBe("Private/scan.pdf");
  });

  it.each(["md", "MD"])(
    "a private database page's table, rows, their pictures and its files are private (.%s)",
    (ext) => {
      const entries = (head: string): TestEntry[] => [
        { name: `Tasks ${A}.${ext}`, data: `# Tasks\n\n${head}Ours.\n` },
        { name: `Tasks ${A}_all.csv`, data: "Name\nOpen\n" },
        { name: `Tasks ${A}/Open ${C}.md`, data: `# Open\n\n[${png}](${png})\n` },
        { name: `Tasks ${A}/plan.pdf`, data: "pdf" },
      ];
      const at = placed(entries("#private\n\n"));
      expect(Object.keys(at)).toHaveLength(5);
      for (const [from, to] of Object.entries(at)) expect(to, from).toMatch(/^Private\//);
      // Without the tag, nothing is.
      for (const [from, to] of Object.entries(placed(entries(""))))
        expect(to, from).not.toMatch(/^Private\//);
    },
  );

  it("a public row's picture stays public beside a private row of the same database", () => {
    const at = placed([
      { name: `Tasks ${A}_all.csv`, data: "Name\nSecret\nOpen\n" },
      { name: `Tasks ${A}/Secret ${B}.md`, data: "# Secret\n\n#private\n" },
      { name: `Tasks ${A}/Open ${C}.md`, data: "# Open\n\n![](Open/photo.png)\n" },
      { name: `Tasks ${A}/Open/photo.png`, data: "png" },
    ]);
    const photo = Object.entries(at).find(([from]) => from.endsWith("photo.png"));
    expect(photo?.[1]).toMatch(/photo\.png$/);
    expect(photo?.[1]).not.toMatch(/^Private\//);
    expect(at[`Tasks/Secret.md`] ?? Object.values(at).find((t) => t.endsWith("Secret.md"))).toMatch(
      /^Private\//,
    );
  });
});

describe("reading a Notion export", () => {
  it("names notes by their titles, nesting pages with anything under them in their own folders", () => {
    const n = readNotion(exportZip(workspace()));
    expect(n.listing.files.map((f) => f.path)).toEqual([
      "Grocery list for the week.md",
      "Projects/Plan.md",
      "Projects/Plan/Plan.md",
      "Projects/Plan/Untitled.png",
      "Projects/Projects.md",
      "Tasks/Buy bread.md",
      "Tasks/Call the vet.md",
      "Tasks/Tasks.md",
    ]);
    n.close();
  });

  it("turns links to pages, files and notion.so into wikilinks, and callouts into callouts", () => {
    const n = readNotion(exportZip(workspace()));
    const projects = text(n, "Projects/Projects.md");
    expect(projects).not.toMatch(/^# Projects/);
    expect(projects).toContain("[[Projects/Plan/Plan|Plan]] and [[Projects/Plan|Plan]]");
    expect(projects).toContain("> [!note]\n> 💡 Keep it small.");
    expect(projects).toContain("[[Tasks/Tasks|tasks]]");
    expect(projects).toContain("[web page](https://example.com/x)");
    expect(text(n, "Projects/Plan/Plan.md")).toContain("![[Projects/Plan/Untitled.png]]");
    n.close();
  });

  it("keeps row notes with their own words and makes a table of every row", () => {
    const n = readNotion(exportZip(workspace()));
    expect(text(n, "Tasks/Call the vet.md")).toBe(
      '---\n"Status": "Done"\n"Due": "October 15, 2026"\n---\n\nAsk about the cat.\n',
    );
    const table = text(n, "Tasks/Tasks.md");
    expect(table).toContain("| Name | Status | Due |");
    // Every row, from _all.csv, not only the saved view's.
    expect(table).toContain("| [[Tasks/Call the vet\\|Call the vet]] | Done | October 15, 2026 |");
    expect(table).toContain("| Buy bread | Not started |  |");
    expect(n.tableRows.get("Tasks/Buy bread.md")).toBe("Tasks/Tasks.md");
    n.close();
  });

  it("merges an export that came in parts, zips inside the download", () => {
    const parts = workspace();
    const one = makeZip(parts.slice(0, 4));
    const two = makeZip(parts.slice(4));
    const n = readNotion(
      exportZip([
        { name: "ExportBlock-abc-Part-1.zip", data: one, stored: true },
        { name: "ExportBlock-abc-Part-2.zip", data: two, stored: true },
      ]),
    );
    expect(n.listing.files).toHaveLength(8);
    expect(text(n, "Projects/Projects.md")).toContain("[[Projects/Plan|Plan]]");
    n.close();
  });

  // An unzipped export reads as its zip does (migration gate, 26 November 2026: Safari unzips
  // downloads by default, and the folder was refused). One test each: a zip (above), a folder, a
  // folder of a split export's parts, and zips inside the download (above).
  it("reads an export the browser already unzipped, as it reads the zip", () => {
    const zipped = readNotion(exportZip(workspace()));
    const n = readNotion(exportFolder(workspace()));
    expect(n.refused).toEqual([]);
    expect(n.listing.files.map((f) => f.path)).toEqual(zipped.listing.files.map((f) => f.path));
    for (const f of zipped.listing.files) expect(text(n, f.path)).toBe(text(zipped, f.path));
    expect(text(n, "Projects/Projects.md")).toContain("[[Projects/Plan/Plan|Plan]]");
    zipped.close();
    n.close();
  });

  it("reads the files of an unzipped export without its top folder, as Notion's zip holds them", () => {
    const loose = workspace().map((e) => ({
      ...e,
      name: e.name.replace(/^Export-9f8e7d6c\//, ""),
    }));
    const n = readNotion(exportFolder(loose));
    expect(n.listing.files).toHaveLength(8);
    expect(text(n, "Tasks/Tasks.md")).toContain("| Buy bread | Not started |  |");
    n.close();
  });

  it("reads a folder holding a split export's parts, as a browser unzips the download", () => {
    const parts = workspace();
    const root = join(dir, "Download");
    mkdirSync(root);
    writeFileSync(join(root, "ExportBlock-abc-Part-1.zip"), makeZip(parts.slice(0, 4)));
    writeFileSync(join(root, "ExportBlock-abc-Part-2.zip"), makeZip(parts.slice(4)));
    const n = readNotion(root);
    expect(n.listing.files).toHaveLength(8);
    expect(text(n, "Projects/Projects.md")).toContain("[[Projects/Plan|Plan]]");
    n.close();
  });

  it("in an unzipped export, refuses links, hidden folders and a file swapped for a link", () => {
    const root = exportFolder(workspace());
    const top = join(root, "Export-9f8e7d6c");
    writeFileSync(join(dir, "secret.md"), "# Secret\n");
    symlinkSync(join(dir, "secret.md"), join(top, "link.md"));
    mkdirSync(join(top, ".hidden"));
    writeFileSync(join(top, ".hidden", "x.md"), "# X\n");
    const n = readNotion(root);
    expect(n.refused).toEqual([
      { path: "Export-9f8e7d6c/link.md", why: "a link" },
      { path: "Export-9f8e7d6c/.hidden", why: "a hidden folder" },
    ]);
    expect(n.listing.files).toHaveLength(8);
    n.close();
    // A file swapped for a link after the folder was read is never read through the link.
    const picture = join(top, `Projects ${A}`, `Plan ${B}`, "Untitled.png");
    const m = readNotion(root);
    try {
      unlinkSync(picture);
      symlinkSync(join(dir, "secret.md"), picture);
      expect(() => text(m, "Projects/Plan/Untitled.png")).toThrow(/link|no longer/);
    } finally {
      m.close();
    }
  });

  it("lets the screen's dialog choose the folder a browser unzipped a Notion export into, and only that", () => {
    expect(choiceFor("notion")).toMatchObject({ kind: "zip" });
    expect(choiceFor("notion", true)).toMatchObject({ kind: "folder" });
    expect(() => choiceFor("keep", true)).toThrow(/only a Notion export/);
  });

  it.skipIf(process.platform === "win32")(
    "refuses an unzipped export with files still in iCloud, so no table's privacy is left unknown (Codex)",
    () => {
      const root = exportFolder(workspace());
      // A file with a size but no blocks on disk, as iCloud leaves one not downloaded.
      const row = join(root, "Export-9f8e7d6c", `Tasks ${DB}`, `Call the vet ${R1}.md`);
      unlinkSync(row);
      writeFileSync(row, "");
      truncateSync(row, 4096);
      expect(() => readNotion(root)).toThrow(/not downloaded from iCloud yet/);
    },
  );

  it("says plainly when a folder holds no export, or files Notion did not name", () => {
    mkdirSync(join(dir, "Empty"));
    expect(() => readNotion(join(dir, "Empty"))).toThrow(
      /choose the \.zip Notion gave you, or the folder it unzipped into/,
    );
    const documents = exportFolder(
      [{ name: "Letters/To Ann.md", data: "# To Ann\n" }],
      "Documents",
    );
    expect(() => readNotion(documents)).toThrow(/no Notion export/);
  });

  it("lists what it cannot read: links, encrypted entries, names that climb out", () => {
    const n = readNotion(
      exportZip([
        ...workspace(),
        { name: "Export-9f8e7d6c/../../escape.md", data: "x" },
        { name: "Export-9f8e7d6c/link.md", data: "/etc/passwd", link: true },
        { name: "Export-9f8e7d6c/locked.md", data: "x", encrypted: true },
      ]),
    );
    expect(n.refused.map((r) => r.why).sort()).toEqual([
      "a link",
      "a name that leaves its folder",
      "encrypted",
    ]);
    expect(n.listing.files).toHaveLength(8);
    n.close();
  });
});

// Notion's newer export, as the migration gate's real one showed it (26 November 2026, findings 2 to 7):
// folders without ids, databases with only `_all.csv`, a view's id shortened, an untitled page holding
// only a link. Invented words; only the shape is the real export's.
describe("Notion's newer export (migration gate)", () => {
  const DB2 = "8192a3b4c5d6e7f80112233445566778";
  const newer = (): TestEntry[] => [
    {
      name: `Reading List ${A}.md`,
      data: `# Reading List\n\n[Media](Reading%20List/Media%20${DB}_all.csv)\n`,
    },
    {
      name: `Reading List/Media ${DB}_all.csv`,
      data: "Name,Type\nA Tax Idea,Article\nA Film,Movie\n",
    },
    {
      name: `Reading List/Media/A Tax Idea ${R1}.md`,
      data: "# A Tax Idea\n\nType: Article\n\nMy own notes on it.\n",
    },
    { name: `Reading List/Media/A Film ${R2}.md`, data: "# A Film\n\nType: Movie\n" },
    { name: `AI ${B}.md`, data: `# AI\n\nSee [Agents](AI/Agents%20${C}.md).\n` },
    { name: `AI/Agents ${C}.md`, data: "# Agents\n\nNotes.\n" },
    { name: `Renewals/Renewal Table ${DB2}_all.csv`, data: "Name,Due\nCar,2027\n" },
    { name: "Untitled 8192-6778_all.csv", data: "Name,Due\nCar,2027\n" },
    {
      name: `Untitled ${U}.md`,
      data: "# Untitled\n\n[Renewal view](Untitled%208192-6778_all.csv)\n",
    },
  ];

  it("puts a page inside its folder when the folder has no id (F5)", () => {
    const n = readNotion(exportZip(newer()));
    expect(n.listing.files.map((f) => f.path)).toEqual([
      "AI/Agents.md",
      "AI/AI.md",
      // A row's page carried by its table alone is listed for the privacy checks, never written.
      "Reading List/Media/A Film.md",
      "Reading List/Media/A Tax Idea.md",
      "Reading List/Media/Media.md",
      "Reading List/Reading List.md",
      "Renewal view.md",
      "Renewals/Renewal Table.md",
    ]);
    expect(text(n, "AI/AI.md")).toContain("[[AI/Agents|Agents]]");
    n.close();
  });

  it("turns a link to a database's _all.csv into a link to its table note (F2)", () => {
    const n = readNotion(exportZip(newer()));
    expect(text(n, "Reading List/Reading List.md")).toContain("[[Reading List/Media/Media|Media]]");
    n.close();
  });

  it("names an untitled page from its first link's words, never its address (F3)", () => {
    const n = readNotion(exportZip(newer()));
    expect(n.listing.files.some((f) => /%20|\(/.test(f.path))).toBe(false);
    expect(text(n, "Renewal view.md")).toContain("[[Renewals/Renewal Table|Renewal view]]");
    n.close();
  });

  it("takes a view with a shortened id as the database it shows, never a raw CSV (F4)", () => {
    const n = readNotion(exportZip(newer()));
    expect(n.listing.files.some((f) => /\.csv$/i.test(f.path))).toBe(false);
    n.close();
  });

  it("counts the links it wrote again, for the report (F6)", () => {
    const x = plannedExport(newer());
    try {
      expect(x.p.report.counts.linksRewritten).toBe(3);
    } finally {
      x.close();
    }
  });

  it("links a table's row to its page when the rows' folder has no id (F7)", () => {
    const n = readNotion(exportZip(newer()));
    const table = text(n, "Reading List/Media/Media.md");
    expect(table).toContain("| [[Reading List/Media/A Tax Idea\\|A Tax Idea]] | Article |");
    expect(table).toContain("| A Film | Movie |");
    expect(n.tableRows.get("Reading List/Media/A Film.md")).toBe("Reading List/Media/Media.md");
    expect(text(n, "Reading List/Media/A Tax Idea.md")).toBe(
      '---\n"Type": "Article"\n---\n\nMy own notes on it.\n',
    );
    n.close();
  });

  it("finds a link's page by the id in its name when it is not where the link says", () => {
    const n = readNotion(
      exportZip([
        { name: `Library ${DB}.md`, data: "# Library\n\nBooks.\n" },
        { name: `Home/My Tasks ${R1}.md`, data: "# My Tasks\n\nToday.\n" },
        {
          name: `Start ${A}.md`,
          data: `# Start\n\n[Library](Library%20${DB}.csv) and [tasks](My%20Tasks%20${R1}.csv)\n`,
        },
      ]),
    );
    expect(text(n, "Start.md")).toContain("[[Library|Library]] and [[Home/My Tasks|tasks]]");
    n.close();
  });

  it("keeps a person's own CSV with digits in its name as their file, never a database (review)", () => {
    const n = readNotion(
      exportZip([
        {
          name: `Money ${A}.md`,
          data: "# Money\n\n[budget](Money/Budget%202023-2024_all.csv)\n",
        },
        { name: "Money/Budget 2023-2024_all.csv", data: "Year,Total\n2023,10\n" },
      ]),
    );
    expect(n.listing.files.map((f) => f.path)).toEqual([
      "Money/Budget 2023-2024_all.csv",
      "Money/Money.md",
    ]);
    expect(text(n, "Money/Budget 2023-2024_all.csv")).toBe("Year,Total\n2023,10\n");
    n.close();
  });

  it("gives a database its rows' folder when its page shares its name and id (review)", () => {
    const n = readNotion(
      exportZip([
        { name: `Tasks ${DB}.md`, data: "# Tasks\n\nThe tasks.\n" },
        { name: `Tasks ${DB}_all.csv`, data: "Name,Status\nSecret plan,Open\n" },
        {
          name: `Tasks/Secret plan ${R1}.md`,
          data: "# Secret plan\n\nStatus: Open\n\nMy own words.\n",
        },
      ]),
    );
    expect(text(n, "Tasks/Tasks.md")).toContain("[[Tasks/Secret plan\\|Secret plan]]");
    expect(n.derived.get("Tasks/Tasks.md")).toEqual(["Tasks.md", "Tasks/Secret plan.md"]);
    n.close();
  });

  it("never names an untitled page from a picture's data address (review)", () => {
    const uri = "data:image/png;base64,iVBORw0KGgo=";
    const n = readNotion(
      exportZip([{ name: `Untitled ${U}.md`, data: `# Untitled\n\n[${uri}](${uri})\n` }]),
    );
    expect(n.listing.files.map((f) => f.path).join(" ")).not.toMatch(/data|base64/);
    n.close();
  });

  it("reads a row page by its own database's columns when that database sits in another's folder (Codex)", () => {
    const DB2 = "8192a3b4c5d6e7f80112233445566778";
    const n = readNotion(
      exportZip([
        { name: `Outer ${DB}.csv`, data: "Name,Kind\nInner,Table\n" },
        { name: `Outer/Inner ${DB2}_all.csv`, data: "Name,tags\nRow,secret\n" },
        { name: `Outer/Inner ${DB2}/Row ${R1}.md`, data: "# Row\n\ntags: secret\n\nWords.\n" },
      ]),
    );
    const row = n.listing.files.find((f) => /Row\.md$/.test(f.path));
    expect(row && n.read(row).toString("utf8")).toMatch(/^---\n"tags": "secret"\n---/);
    n.close();
  });

  it("makes what sits in a page's folder derive from the page, so a private title never names a public folder (Codex)", () => {
    const n = readNotion(
      exportZip([
        { name: `Tasks/Project ${A}.md`, data: "# Confidential target\n\n#secret\n" },
        { name: `Tasks/Project/Agenda ${B}.md`, data: "# Agenda\n\nItems.\n" },
      ]),
    );
    // The export's one top folder (Tasks) is dropped, as Notion's `Export-…/` is.
    expect(n.derived.get("Confidential target/Agenda.md")).toEqual([
      "Confidential target/Confidential target.md",
    ]);
    n.close();
  });

  it("never merges two pages' folders when their pages show one title (Codex)", () => {
    const n = readNotion(
      exportZip([
        { name: `Plan ${B}.md`, data: "# Plan\n\nOne.\n" },
        { name: `Plan ${B}/One ${R1}.md`, data: "# One\n" },
        { name: `Plan 1 ${C}.md`, data: "# Plan\n\nTwo.\n" },
        { name: `Plan 1 ${C}/Two ${R2}.md`, data: "# Two\n" },
      ]),
    );
    expect(n.listing.files.map((f) => f.path)).toEqual([
      "Plan 2/One.md",
      "Plan 2/Plan 2.md",
      "Plan/Plan.md",
      "Plan/Two.md",
    ]);
    // Each page with its own children, named as its folder so it is the folder's note.
    expect(text(n, "Plan 2/Plan 2.md")).toContain("One.");
    expect(text(n, "Plan/Plan.md")).toContain("Two.");
    n.close();
  });

  it("keeps two pages of one name beside an id-less folder apart, guessing neither", () => {
    const n = readNotion(
      exportZip([
        { name: `Plan ${B}.md`, data: "# Plan\n\nOne.\n" },
        { name: `Plan ${C}.md`, data: "# Plan\n\nTwo.\n" },
        { name: "Plan/Child.png", data: "png", stored: true },
      ]),
    );
    expect(n.listing.files.map((f) => f.path)).toEqual(["Plan 2.md", "Plan.md", "Plan/Child.png"]);
    n.close();
  });
});

describe("Notion's harder cases", () => {
  it("never touches links in code, and keeps code inside a callout inside it", () => {
    const to = () => "[[X]]";
    const text = [
      "A [l](a.md) here, `[c](a.md)` not.",
      "   ```",
      "[f](a.md)",
      "   ```",
      "",
      "    [indented](a.md)",
      "<aside>",
      "```js",
      "[in code](a.md)",
      "```",
      "and [out](a.md)",
      "</aside>",
      "~~~",
      "[unclosed](a.md)",
    ].join("\n");
    expect(convertLines(text, to).split("\n")).toEqual([
      "A [[X]] here, `[c](a.md)` not.",
      "   ```",
      "[f](a.md)",
      "   ```",
      "",
      "    [indented](a.md)",
      "> [!note]",
      "> ```js",
      "> [in code](a.md)",
      "> ```",
      "> and [[X]]",
      "~~~",
      "[unclosed](a.md)",
    ]);
  });

  it("makes a picture written into the text a file beside its note, in the note's own folder, shown as a picture", () => {
    // One red pixel, as Notion writes a pasted picture: a link whose text and address are the picture.
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const uri = `data:image/png;base64,${png}`;
    const n = readNotion(
      exportZip([
        {
          name: `Export-9f8e7d6c/Shot ${A}.md`,
          data: `# Shot\n\n- A form\n\n    [${uri}](${uri})\n\nAfter.\n`,
        },
      ]),
    );
    // In a folder of its own with its picture, never crowding the vault's top (migration gate F5).
    const note = text(n, "Shot/Shot.md");
    expect(note).not.toMatch(/base64/);
    expect(note).toMatch(/!\[\[Shot\/Shot picture\.png\]\]/);
    const pic = n.listing.files.find((f) => f.path === "Shot/Shot picture.png");
    expect(pic && n.read(pic)).toEqual(Buffer.from(png, "base64"));
    n.close();
  });

  it("carries a zip a page holds as a file, never opening it", () => {
    const inner = makeZip([{ name: "evil.md", data: "# Evil\n" }]);
    const n = readNotion(
      exportZip([
        ...workspace(),
        { name: `Export-9f8e7d6c/Projects ${A}/Plan ${B}/backup.zip`, data: inner, stored: true },
      ]),
    );
    expect(n.listing.files.map((f) => f.path)).toContain("Projects/Plan/backup.zip");
    expect(n.listing.files.map((f) => f.path).join()).not.toMatch(/Evil/);
    n.close();
  });

  it("tells rows of one title apart by their values, and says when it cannot", () => {
    const top = "Export-9f8e7d6c";
    const n = readNotion(
      exportZip([
        {
          name: `${top}/Meetings ${DB}_all.csv`,
          data: "Name,Room\nMeet,A\nMeet,B\nTalk,C\nTalk,C\n",
        },
        { name: `${top}/Meetings ${DB}/Meet ${R1}.md`, data: "# Meet\n\nRoom: B\n\nBring tea.\n" },
        {
          name: `${top}/Meetings ${DB}/Meet ${R2}.md`,
          data: "# Meet\n\nRoom: A\n\nBring coffee.\n",
        },
        { name: `${top}/Meetings ${DB}/Talk ${U}.md`, data: "# Talk\n\nRoom: C\n" },
        { name: `${top}/Meetings ${DB}/Talk ${A}.md`, data: "# Talk\n\nRoom: C\n" },
      ]),
    );
    const table = text(n, "Meetings/Meetings.md");
    // Row A goes to the page whose Room is A, whatever order the pages come in.
    const a = /\| \[\[([^\\]+)\\\|Meet\]\] \| A \|/.exec(table)?.[1] as string;
    expect(text(n, `${a}.md`)).toContain('"Room": "A"');
    // Two Talks with the same values: listed, not guessed.
    expect(n.refused.filter((r) => /could not be told/.test(r.why))).toHaveLength(2);
    n.close();
  });

  it("makes a database's table private when a row is", () => {
    const top = "Export-9f8e7d6c";
    const n = readNotion(
      exportZip([
        { name: `${top}/Health ${DB}_all.csv`, data: "Name\nCheck-up\n" },
        { name: `${top}/Health ${DB}/Check-up ${R1}.md`, data: "# Check-up\n\n#diary\n" },
      ]),
    );
    expect(n.derived.get("Health/Health.md")).toEqual(["Health/Check-up.md"]);
    n.close();
  });
});

describe("Notion table rows only: review fixes", () => {
  const database = `Renewals ${DB}`;

  it("keeps a row page as a note when its attachment was refused in a split export", () => {
    const top = "Export-1";
    const part = makeZip([
      { name: `${top}/${database}.csv`, data: "Name,Type\nPet insurance,Insurance\n" },
      {
        name: `${top}/${database}/Pet insurance ${R1}.md`,
        data: "# Pet insurance\n\nType: Insurance\n",
      },
      {
        name: `${top}/${database}/Pet insurance ${R1}/receipt.pdf`,
        data: "Invented receipt",
        encrypted: true,
      },
      { name: `${top}/Links ${A}.md`, data: "# Links\n\nNothing here.\n" },
    ]);
    const x = plannedExport([{ name: "ExportBlock-abc-Part-1.zip", data: part, stored: true }]);
    try {
      expect(x.n.refused.map((r) => r.path)).toContain(
        `ExportBlock-abc-Part-1.zip/${top}/${database}/Pet insurance ${R1}/receipt.pdf`,
      );
      expect(text(x.n, "Renewals/Renewals.md")).toContain(
        "[[Renewals/Pet insurance\\|Pet insurance]]",
      );
      expect(x.p.report.notion).toMatchObject({ rowsOnly: 0, pages: 1 });
    } finally {
      x.close();
    }
  });

  it("keeps the title column first when the view moves it, so rows still pair with their pages", () => {
    const x = plannedExport([
      {
        name: `${database}.csv`,
        data: "Type,Name,Nr.\nInsurance,Pet insurance,TEST7\nID,Passport,TEST8\n",
      },
      {
        name: `${database}_all.csv`,
        data: "Name,Nr.,Type\nPassport,TEST8,ID\nPet insurance,TEST7,Insurance\n",
      },
      {
        name: `${database}/Pet insurance ${R1}.md`,
        data: "# Pet insurance\n\nCall before renewing.\n",
      },
      { name: `${database}/Passport ${R2}.md`, data: "# Passport\n\nType: ID\nNr.: TEST8\n" },
    ]);
    try {
      expect(text(x.n, "Renewals/Renewals.md")).toBe(
        "| Name | Type | Nr. |\n| --- | --- | --- |\n| [[Renewals/Pet insurance\\|Pet insurance]] | Insurance | TEST7 |\n| Passport | ID | TEST8 |\n",
      );
      expect(x.p.report.notion).toMatchObject({ rowsOnly: 1, pages: 1 });
    } finally {
      x.close();
    }
  });

  it("counts a tie's pages as notes, not as a row only", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nPet insurance,Insurance\n" },
      { name: `${database}/Pet insurance ${R1}.md`, data: "# Pet insurance\n\nFirst.\n" },
      { name: `${database}/Pet insurance ${R2}.md`, data: "# Pet insurance\n\nSecond.\n" },
    ]);
    try {
      expect(x.p.report.notion).toMatchObject({ rowsOnly: 0, pages: 2 });
    } finally {
      x.close();
    }
  });

  it("a link to a row-only page drops the page's heading, and shows the table's name, never the row's title, when it has no words", () => {
    const rowPage = `${database}/Pet insurance ${R1}.md`;
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nPet insurance,Insurance\n" },
      { name: rowPage, data: "# Pet insurance\n\nType: Insurance\n" },
      {
        name: `Links ${A}.md`,
        data: `# Links\n\n[policy](${encodeURI(rowPage)}#Notes) and [](${encodeURI(rowPage)})\n`,
      },
    ]);
    try {
      expect(text(x.n, "Links.md")).toContain(
        "[[Renewals/Renewals|policy]] and [[Renewals/Renewals|Renewals]]",
      );
    } finally {
      x.close();
    }
  });

  it("a row-only page of the table's own title never pushes the table's name aside", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nRenewals,List\nPet insurance,Insurance\n" },
      { name: `${database}/Renewals ${R1}.md`, data: "# Renewals\n\nType: List\n" },
      {
        name: `${database}/Pet insurance ${R2}.md`,
        data: "# Pet insurance\n\nWords of its own.\n",
      },
    ]);
    try {
      expect(x.p.files.map((f) => f.target).sort()).toEqual([
        "Renewals/Pet insurance.md",
        "Renewals/Renewals.md",
      ]);
      expect(text(x.n, "Renewals/Renewals.md")).toContain("| Renewals | List |");
    } finally {
      x.close();
    }
  });

  it("a wikilink in another page to a row-only page goes to the table, without the page's heading", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Type\nPet insurance,Insurance\n" },
      { name: `${database}/Pet insurance ${R1}.md`, data: "# Pet insurance\n\nType: Insurance\n" },
      { name: `Links ${A}.md`, data: "# Links\n\nSee [[Pet insurance#Notes|the policy]].\n" },
    ]);
    try {
      expect(x.p.report.needs.missingLinks).toEqual([]);
      expect(x.p.files.find((f) => f.target === "Links.md")?.text).toContain(
        "See [[Renewals/Renewals|the policy]].",
      );
      expect(x.p.report.counts.linksRewritten).toBe(1);
    } finally {
      x.close();
    }
  });

  it("a Chinese row title with an empty value becomes a row only", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: "Name,Nr.\n护照,\n" },
      { name: `${database}/护照 ${R1}.md`, data: "# 护照\n\nNr.: \n" },
    ]);
    try {
      expect(x.p.files.map((f) => f.target)).toEqual(["Renewals/Renewals.md"]);
      expect(text(x.n, "Renewals/Renewals.md")).toContain("| 护照 |  |");
      expect(x.p.report.notion).toMatchObject({ rowsOnly: 1, pages: 0 });
    } finally {
      x.close();
    }
  });

  it("a cell written over CRLF lines in the CSV leaves no stray carriage return in the table", () => {
    const x = plannedExport([
      { name: `${database}.csv`, data: 'Name,Notes\r\nPet insurance,"Line one\r\nLine two"\r\n' },
    ]);
    try {
      const t = text(x.n, "Renewals.md");
      expect(t).toContain("| Pet insurance | Line one Line two |");
      expect(t).not.toContain("\r");
    } finally {
      x.close();
    }
  });
});

describe("moving a Notion export in", { timeout: 30_000 }, () => {
  it("counts each converted link once when a vault name clash rewrites it again", async () => {
    const zip = exportZip([
      { name: `Plan ${A}.md`, data: "# Plan\n\nThe imported plan.\n" },
      { name: `Elsewhere ${B}.md`, data: "# Elsewhere\n\nOther words.\n" },
      {
        name: `Links ${C}.md`,
        data: `# Links\n\n[plan](Plan%20${A}.md), [plan](Plan%20${A}.md), [[Plan|plan]] and [elsewhere](Elsewhere%20${B}.md).\n`,
      },
    ]);
    const home = process.env.HOME;
    process.env.HOME = dir;
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    let c: Context | undefined;
    try {
      try {
        await init.run(ctx, init.input.parse({ path: vault, service: false }));
      } finally {
        ctx.close();
      }
      writeFileSync(join(vault, "Plan.md"), "# Plan\n\nThe existing plan.\n");
      c = new Context({ vault, cacheDir: join(dir, "cache") });
      const report = await migrate.run(c, { path: zip, from: "notion" });
      expect(report.renamed).toContainEqual({ from: "Plan.md", to: "Plan 2.md", why: "clash" });
      // Two converted links and the identical original wikilink need the planner's rewrite.
      // The fourth link was converted but needs no further change.
      expect(report.counts.linksRewritten).toBe(4);
    } finally {
      c?.close();
      if (home === undefined) delete process.env.HOME;
      else process.env.HOME = home;
    }
  });

  it("reports, applies and leaves the zip as it was", async () => {
    const zip = exportZip(workspace());
    const before = readFileSync(zip);
    const home = process.env.HOME;
    process.env.HOME = dir;
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const report = await migrate.run(c, { path: zip, from: "notion" });
      expect(report).toMatchObject({
        from: "notion",
        counts: { notes: 6, files: 1 },
        notion: { rowsOnly: 1, pages: 1 },
      });
      const formatted = migrate.format?.(report);
      expect(formatted).toContain("1 row would come in as table rows only.");
      expect(formatted).toContain("1 row with words of its own would keep its note.");
      expect(formatted).toContain(
        "Notion's export leaves out page icons: add an emoji at the start of a name to show it.",
      );
      const done = await migrateApply.run(c, { path: zip, from: "notion", token: report.token });
      expect(done.summary).toBe("Imported from Notion.md");
      expect(readFileSync(join(vault, "Tasks/Tasks.md"), "utf8")).toContain("Buy bread");
      expect(existsSync(join(vault, "Tasks/Buy bread.md"))).toBe(false);
      expect(readFileSync(join(vault, "Imported from Notion.md"), "utf8")).toContain(
        "from a Notion export",
      );
    } finally {
      c.close();
      process.env.HOME = home;
    }
    expect(readFileSync(zip)).toEqual(before);
    cpSync(zip, join(dir, "copy.zip"));
  });

  it("reports and applies an unzipped export, and leaves its folder as it was", async () => {
    const folder = exportFolder(workspace());
    const files = workspace().map((e) => join(folder, ...e.name.split("/")));
    const before = files.map((f) => readFileSync(f));
    const home = process.env.HOME;
    process.env.HOME = dir;
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const report = await migrate.run(c, { path: folder, from: "notion" });
      expect(report).toMatchObject({ counts: { notes: 6, files: 1 } });
      await migrateApply.run(c, { path: folder, from: "notion", token: report.token });
      expect(readFileSync(join(vault, "Tasks/Tasks.md"), "utf8")).toContain("Buy bread");
      expect(readFileSync(join(vault, "Projects/Plan/Untitled.png"), "utf8")).toBe("png one");
    } finally {
      c.close();
      process.env.HOME = home;
    }
    expect(files.map((f) => readFileSync(f))).toEqual(before);
  });
});

// The sanitiser's interface between migration and the renderer (streams A and C, docs/migrate-plan.md,
// section 3a): migration writes HTML it does not turn into markdown as the text it was, unchanged, and
// never renders or cleans it itself; every way a note's HTML is shown goes through core's renderer,
// whose sanitiser is the one place that decides what is safe (rule 9).
describe("HTML Notion leaves, moved in and shown", { timeout: 30_000 }, () => {
  const HOSTILE = [
    "<script>alert(1)</script>",
    '<img src="x" onerror="alert(2)">',
    '<iframe src="https://example.com"></iframe>',
    '<a href="javascript:alert(3)">click</a>',
    '<svg><g onload="alert(4)"></g></svg>',
    "<style>body{display:none}</style>",
    '<form action="https://example.com"><input name="q"></form>',
    '<div style="position:fixed;inset:0">cover</div>',
    '<object data="x.swf"></object>',
  ];
  const page = `# Hostile\n\nBefore.\n\n${HOSTILE.join("\n\n")}\n\n<aside>\n💡 <img src="y" onerror="alert(5)"> in a callout\n\n</aside>\n\n[a link](javascript:alert(6))\n`;

  it("keeps the words as they were and shows nothing that runs, loads or covers the page", async () => {
    const zip = exportZip([{ name: `Export-1/Hostile ${A}.md`, data: page }]);
    const home = process.env.HOME;
    process.env.HOME = dir;
    const vault = join(dir, "Notes");
    const ctx = new Context({ cacheDir: join(dir, "cache") });
    await init.run(ctx, init.input.parse({ path: vault, service: false }));
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const report = await migrate.run(c, { path: zip, from: "notion" });
      await migrateApply.run(c, { path: zip, from: "notion", token: report.token });
      // Moved in as written: migration cleans nothing, so nothing of the note is lost.
      const written = readFileSync(join(vault, "Hostile.md"), "utf8");
      for (const h of HOSTILE) expect(written).toContain(h);
      expect(written).toContain("> [!note]");
      // A fresh context, as the next command or the server would be, sees the note moved in.
      const shown = new Context({ vault, cacheDir: join(dir, "cache") });
      for (const target of ["app", "export", "print"] as const) {
        const { html } = await render.run(shown, render.input.parse({ note: "Hostile", target }));
        expect(html).toContain("Before.");
        expect(html).toContain("in a callout");
        expect(html).not.toMatch(/<script|<iframe|<object|<embed|<style|<form/i);
        // A form's field is left only as the sanitiser forces any input to be: a ticked-off box.
        for (const input of html.match(/<input[^>]*>/gi) ?? [])
          expect(input).toMatch(/^(?=.*\bdisabled\b)(?=.*type="checkbox").*$/);
        expect(html).not.toMatch(/\son[a-z]+\s*=/i);
        expect(html).not.toMatch(/javascript:/i);
        expect(html).not.toMatch(/position:\s*fixed/i);
      }
      shown.close();
    } finally {
      c.close();
      process.env.HOME = home;
    }
  });
});

describe("Notion: what a private page's words reach (Codex, 13 December 2026)", () => {
  const privateOf = (entries: TestEntry[]) => {
    const x = plannedExport(entries, { privateTags: ["secret"] });
    const out = new Map(x.p.files.map((f) => [f.source, f.private]));
    x.close();
    return out;
  };

  it("makes a picture from a child page's text private when a page above it is", () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    const uri = `data:image/png;base64,${png}`;
    const child = { name: `Plans ${A}/Agenda ${B}.md`, data: `# Agenda\n\n[${uri}](${uri})\n` };
    const is = privateOf([
      { name: `Plans ${A}.md`, data: "# Confidential target\n\n#secret\n" },
      child,
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    const picture = [...is.keys()].find((k) => k.endsWith(".png"));
    expect(picture).toMatch(/^Confidential target\//);
    expect(is.get(picture as string)).toBe(true);
    expect(is.get("Open.md")).toBe(false);
    // With nothing private above it, the same picture stays public.
    const open = privateOf([{ name: `Plans ${A}.md`, data: "# Plans\n\nWords.\n" }, child]);
    expect([...open.values()]).toEqual([false, false, false]);
  });

  it.each([
    ["too large", { data: `# Secret row\n\n${"x".repeat(16 * 1024 ** 2)}\n` }],
    ["encrypted", { data: "# Secret row\n\n#secret\n", encrypted: true }],
  ])("makes a table private when one of its row pages was refused unread: %s", (_what, page) => {
    const is = privateOf([
      { name: `Health ${DB}.csv`, data: "Name\nSecret row\n" },
      { name: `Health ${DB}/Secret row ${R1}.md`, ...page },
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    const table = [...is.keys()].find((k) => k.endsWith("Health.md")) as string;
    expect(is.get(table)).toBe(true);
    expect(is.get("Open.md")).toBe(false);
  });

  it("makes what sits in a refused page's folder private, its title being in the folder's name", () => {
    const is = privateOf([
      { name: `Secret plan ${A}.md`, data: "# Secret plan\n", encrypted: true },
      { name: `Secret plan ${A}/Agenda ${B}.md`, data: "# Agenda\n\nItems.\n" },
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    const child = [...is.keys()].find((k) => k.endsWith("Agenda.md")) as string;
    expect(is.get(child)).toBe(true);
    expect(is.get("Open.md")).toBe(false);
  });

  it("makes a database's table private when its own page of the same name was refused", () => {
    const is = privateOf([
      { name: `Secret project ${DB}.md`, data: "# Secret project\n", encrypted: true },
      { name: `Secret project ${DB}_all.csv`, data: "Name\nA row\n" },
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    expect(is.get("Secret project.md")).toBe(true);
    expect(is.get("Open.md")).toBe(false);
  });

  it("reaches a refused page whose folder holds all that was read", () => {
    const is = privateOf([
      { name: `Merger ${A}.md`, data: "# Merger\n", encrypted: true },
      { name: `Merger/Budget ${B}.md`, data: "# Budget\n\nWords.\n" },
    ]);
    expect([...is.values()]).toEqual([true]);
  });

  it("leaves a table public when the refused row page is another table's of the same name", () => {
    const is = privateOf([
      { name: `Tasks ${A}.csv`, data: "Name\nOpen row\n" },
      { name: `Tasks ${A}/Open row ${R1}.md`, data: "# Open row\n\nWords.\n" },
      { name: `Tasks ${DB}.csv`, data: "Name\nSecret row\n" },
      { name: `Tasks/Secret row ${R2}.md`, data: "# Secret row\n", encrypted: true },
    ]);
    const tables = [...is].filter(([k]) => /Tasks( 2)?\.md$/.test(k)).map(([, v]) => v);
    expect(tables.sort()).toEqual([false, true]);
  });

  it.each([
    ["not a zip", { data: "not a zip" }],
    ["encrypted", { data: makeZip([]), encrypted: true }],
  ])("imports nothing when a part of the export does not read: %s", (_what, part) => {
    const read = () =>
      readNotion(
        exportZip([
          { name: "Part-1.zip", data: makeZip(workspace()), stored: true },
          { name: "Part-2.zip", stored: true, ...part },
        ]),
      );
    expect(read).toThrow(/^Part-2\.zip, a part of the export, could not be read\. Download/);
  });

  it("makes a table, and what its rows hold, private when the database's own page is", () => {
    const is = privateOf([
      { name: `Acquisition ${DB}.md`, data: "# Acquisition\n\n#secret\n" },
      { name: `Acquisition ${DB}_all.csv`, data: "Name\nOffice\n" },
      { name: `Acquisition ${DB}/Office ${R1}.md`, data: "# Office\n\nWords.\n" },
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    for (const [source, isPrivate] of is)
      expect([source, isPrivate]).toEqual([source, !/Open/.test(source)]);
  });

  it("imports nothing when a part in the chosen folder is a link, not a zip", () => {
    const root = join(dir, "parts");
    mkdirSync(root);
    writeFileSync(join(root, "Part-1.zip"), makeZip(workspace()));
    symlinkSync(join(dir, "elsewhere.zip"), join(root, "Part-2.zip"));
    expect(() => readNotion(root)).toThrow(/^Part-2\.zip, a part of the export/);
  });

  it("finds a refused row page in a folder no other file shows, and one whose name ends in .zip", () => {
    for (const at of ["", "Archive.zip/"]) {
      const is = privateOf([
        { name: `${at}Tasks ${DB}.csv`, data: "Name\nSecret row\n" },
        { name: `${at}Tasks ${DB}/Secret row ${R1}.md`, data: "x", encrypted: true },
        { name: `${at}Tasks/Other ${B}.md`, data: "# Other\n\nWords.\n" },
        { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
      ]);
      const table = [...is.keys()].find((k) => k.endsWith("Tasks.md")) as string;
      expect(is.get(table)).toBe(true);
      expect(is.get("Open.md")).toBe(false);
    }
  });

  it("refuses a page named by an absolute path without looking for its folders for ever", () => {
    const is = privateOf([
      { name: "/etc/Page.md", data: "x" },
      { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
    ]);
    expect(is.get("Open.md")).toBe(false);
  });

  it("makes a table private when its rows' folder is a link in an unzipped export", () => {
    const root = join(dir, "unzipped");
    const away = join(dir, "away");
    mkdirSync(root);
    mkdirSync(away);
    writeFileSync(join(root, `Tasks ${DB}.csv`), "Name\nSecret row\n");
    writeFileSync(join(root, `Open ${C}.md`), "# Open\n\nWords.\n");
    symlinkSync(away, join(root, `Tasks ${DB}`));
    const n = readNotion(root);
    expect(n.derived.get("Tasks.md")).toEqual(["//unread"]);
    expect(n.derived.get("Open.md")).toBeUndefined();
    n.close();
  });

  it("counts a row page as unread when one part's copy reads and another's is refused", () => {
    const row = `Tasks ${DB}/Row ${R1}`;
    const is = privateOf([
      {
        name: "Part-1.zip",
        stored: true,
        data: makeZip([
          { name: `Tasks ${DB}.csv`, data: "Name\nRow\n" },
          { name: `${row}.md`, data: "# Row\n\nWords.\n" },
          { name: `${row}/Below ${B}.md`, data: "# Below\n\nWords.\n" },
          { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" },
        ]),
      },
      {
        name: "Part-2.zip",
        stored: true,
        data: makeZip([{ name: `${row}.md`, data: "# Row\n\n#secret\n", encrypted: true }]),
      },
    ]);
    const of = (end: string) => is.get([...is.keys()].find((k) => k.endsWith(end)) as string);
    expect([of("Tasks.md"), of("Below.md"), of("Open.md")]).toEqual([true, true, false]);
  });

  it("plans quickly past refused names as deep as a zip can say", () => {
    const deep = Array.from({ length: 20 }, (_, i) => ({
      name: `${i}/${"a/".repeat(32_000)}Page.md`,
      data: "x",
    }));
    const started = performance.now();
    const is = privateOf([...deep, { name: `Open ${C}.md`, data: "# Open\n\nWords.\n" }]);
    expect(is.get("Open.md")).toBe(false);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 120_000);
});
