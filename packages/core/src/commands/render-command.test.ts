import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFeatures } from "../features.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
const put = (p: string, text: string) => {
  mkdirSync(dirname(join(vault, p)), { recursive: true });
  writeFileSync(join(vault, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-render-command-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const render = async (note: string, target: "app" | "export" | "print", pictures = false) => {
  const ctx = new Context({
    vault,
    cacheDir: join(dir, "cache"),
    features: readFeatures({ "code-and-pictures": pictures }),
  });
  try {
    const command = COMMANDS.find((c) => c.name === "render");
    if (!command) throw new Error("no render command");
    return (await command.run(ctx, command.input.parse({ note, target }))) as { html: string };
  } finally {
    ctx.close();
  }
};

describe("the render command's picture piece", () => {
  it("passes the start's switch to the app, print and export, with embeds too", async () => {
    put("pompom.yaml", "version: 1\n");
    put("gull.png", "a file whose bytes the renderer need not read");
    put("Inside.md", "![A gull over the harbour|220](gull.png)\n");
    put("Here.md", "![[Inside]]\n");
    for (const target of ["app", "print", "export"] as const) {
      const on = (await render("Here", target, true)).html;
      expect(on).toContain("<figcaption>A gull over the harbour</figcaption>");
      expect(on).toContain('width="220"');
      expect((await render("Here", target, false)).html).not.toContain("figcaption");
    }
  });
});

describe("a link's folder, when another note has its name (20 October 2026)", () => {
  it("shows on Pompom's own screens, never on a page that leaves", async () => {
    put("Public/Shared.md", "Words.\n");
    put("Other/Shared.md", "Words.\n");
    put("Here.md", "See [[Public/Shared]].\n");
    expect((await render("Here", "app")).html).toContain("link-folder");
    expect((await render("Here", "export")).html).not.toContain("link-folder");
  });

  it("a private namesake never makes a public note's link show its folder (Codex review)", async () => {
    put("Public/Shared.md", "Words.\n");
    put("Private/Shared.md", "Secret words.\n");
    put("Tagged/Shared.md", "---\ntags: [private]\n---\nSecret words.\n");
    put("Here.md", "See [[Public/Shared]].\n");
    const html = (await render("Here", "app")).html;
    expect(html).toContain(">Shared</a>");
    expect(html).not.toContain("link-folder");
  });
});

describe("a saved page's link to a heading (completion plan 15.4)", () => {
  it("goes to the id that note's page gives the heading the link finds", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Arm.md", "# Arm\n\n## Notes\n\n## Results | Discussion\n\n## Notes\n");
    put("Pills.md", "---\ntags: [health]\n---\n## Results | Discussion\n");
    put("Here.md", "[[Arm#Results Discussion]] [[Arm#Arm#Notes]] [[Pills#Results Discussion]]\n");
    const html = (await render("Here", "export")).html;
    // The heading's own id on Arm's page, not one made from the link's words.
    expect(html).toContain('href="Arm.html#h-results--discussion"');
    expect(html).toContain('href="Arm.html#h-notes"');
    // A private note's headings are not read for it: the link keeps its own words.
    expect(html).not.toContain("Pills.html#h-results--discussion");
  });
});

describe("a note's privacy when the settings cannot be read (Stream D, 13 November 2026)", () => {
  const meta = async (note: string, unsaved?: string) => {
    const ctx = new Context({ vault, cacheDir: join(dir, "cache") });
    try {
      const command = COMMANDS.find((c) => c.name === "render");
      if (!command) throw new Error("no render command");
      const out = (await command.run(
        ctx,
        command.input.parse({
          note,
          target: "app",
          ...(unsaved === undefined ? {} : { text: unsaved }),
        }),
      )) as {
        meta: { private: boolean };
      };
      return out.meta.private;
    } finally {
      ctx.close();
    }
  };

  it("counts a tagged note as private, failing closed, and an untagged one as public", async () => {
    // A key twice is enough to make pompom.yaml unreadable; its private tags are then unknown.
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\nprivate_tags: [health]\n");
    put("Clinic.md", "---\ntags: [health]\n---\nThe clinic called.\n");
    put("Plain.md", "Nothing tagged here.\n");
    expect(await meta("Clinic")).toBe(true);
    expect(await meta("Plain")).toBe(false);
    // Text not saved yet that adds the tag counts too, as does a saved tag the text has dropped.
    expect(await meta("Plain", "---\ntags: [health]\n---\nNothing tagged here.\n")).toBe(true);
    expect(await meta("Clinic", "The clinic called.\n")).toBe(true);
    // Read again, the same note under readable settings is private by its tag, as before.
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    expect(await meta("Clinic")).toBe(true);
    put("pompom.yaml", "version: 1\nprivate_tags: []\n");
    expect(await meta("Clinic")).toBe(false);
  });
});

it("a note with a link and very many blank lines is drawn at once (24 December 2026)", async () => {
  put("pompom.yaml", "version: 1\n");
  put("Blank.md", `[[a]]${"\n".repeat(100_000)}end\n`);
  const began = performance.now();
  await render("Blank", "app");
  expect(performance.now() - began).toBeLessThan(3000);
}, 60_000);

describe("a link to a daily note, on Pompom's own screens (21 November 2026)", () => {
  it("is its day's address, a place in it kept: the echo's two footer links, a heading, a block, a plain link", async () => {
    put("pompom.yaml", "version: 1\n");
    put("Daily/2026-03-04.md", "## Morning\n\nBooked the campus tour at three. ^f-tour01\n");
    put(
      "Topic.md",
      [
        "Plain: [[2026-03-04]].",
        "",
        "Heading: [[2026-03-04#Morning]].",
        "",
        "Block: [[2026-03-04#^f-tour01]].",
        "",
        "![[Daily/2026-03-04#^f-tour01]]",
        "",
        "A note: [[Topic]].",
        "",
      ].join("\n"),
    );
    for (const target of ["app", "print"] as const) {
      const html = (await render("Topic", target)).html;
      const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
      expect(hrefs.filter((h) => h?.includes("Daily"))).toEqual([]);
      expect(hrefs).toContain("#/day/2026-03-04");
      expect(hrefs).toContain("#/day/2026-03-04?at=Morning");
      // The block link and the echo's Edit in: the day at the passage. The day is said once, in
      // the section's heading, so the caption holds only Edit in (9b item 2).
      expect(hrefs.filter((h) => h === "#/day/2026-03-04?at=%5Ef-tour01").length).toBe(2);
      expect(html).toContain(">Edit in that day</a>");
      // Any other note keeps the Note screen's address.
      expect(hrefs).toContain("#/note/Topic.md");
    }
    // A page that leaves Pompom keeps its relative files.
    expect((await render("Topic", "export")).html).toContain('href="Daily/2026-03-04.html"');
  });
});
