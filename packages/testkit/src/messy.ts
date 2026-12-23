// A messy vault, shaped like real ones (15 October 2026: two bugs in one day reproduced only on
// the user's own Obsidian export). Folders of folders, a folder of pictures only, thousands of notes in one
// folder, deep nesting, names in both Unicode forms, Chinese, spaces and symbols, the same name in
// several folders, empty and hidden folders, private notes, and untidy files (CRLF, a BOM, no final
// newline, tabs, HTML, a very long note). Deterministic for a seed; written only under the temp folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PNG as PngImage } from "pngjs";
import { checkOut } from "./generate.ts";
import { Random } from "./random.ts";
import { EN_WORDS, ZH_WORDS } from "./words.ts";

export interface MessyOptions {
  /** Where to write: an empty or missing folder inside the system temp folder. */
  out: string;
  /** 1 is about 4,000 notes; tests use 0.1. */
  scale?: number;
  seed?: number;
}

export interface MessyVault {
  out: string;
  notes: number;
  files: number;
  folders: string[];
}

/** A 1×1 PNG, so pictures are real pictures. */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

/** Names that break naive code: the two Unicode forms of é, Chinese, symbols, length. */
export const MESSY_NAMES = [
  "Café.md", // composed é
  "Café notes.md", // decomposed é, a different note
  "世界模型 笔记.md",
  "Q&A #1.md",
  "100% done.md",
  "[draft] (old) plan.md",
  "emoji 🌱 garden.md",
  "a, b; c = d.md",
  "Mixed 中英 notes v2.0.md",
  `${"Long name ".repeat(18).trim()}.md`,
];

export function generateMessyVault(options: MessyOptions): MessyVault {
  const out = checkOut(options.out);
  const rng = new Random(options.seed ?? 7);
  const scale = options.scale ?? 1;
  let notes = 0;
  let files = 0;
  const folders = new Set<string>();
  const words = (n: number, zh = false) =>
    Array.from({ length: n }, () => rng.pick(zh ? ZH_WORDS : EN_WORDS)).join(zh ? "" : " ");
  const put = (path: string, body: string | Buffer) => {
    const full = join(out, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
    folders.add(dirname(path));
    if (path.endsWith(".md")) notes++;
    else files++;
  };
  const note = (title: string, extra = "") =>
    `# ${title}\n\n${words(rng.int(8, 40))}.\n\n${words(rng.int(4, 12), rng.chance(0.3))}\n${extra}`;

  // The shape: a folder that holds only folders.
  const days = Math.max(20, Math.round(1200 * scale));
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.UTC(2023, 0, 1 + i)).toISOString().slice(0, 10);
    put(`Obsidian_Export/Daily Notes/${d}.md`, `${note(d)}\n- [ ] ${words(4)}\n`);
  }
  for (let i = 0; i < Math.max(5, Math.round(60 * scale)); i++)
    put(
      `Obsidian_Export/Clippings/${words(3)} ${i}.md`,
      `---\nsource: https://example.com/${i}\n---\n${note(`Clip ${i}`, '\n<div class="callout">kept <b>HTML</b></div>\n')}`,
    );
  for (let i = 0; i < Math.max(10, Math.round(130 * scale)); i++) {
    const kind = i % 10 === 0 ? "pdf" : i % 3 === 0 ? "jpg" : "png";
    put(`Obsidian_Export/attachments/Pasted image ${i}.${kind}`, kind === "pdf" ? PDF : PNG);
  }
  put("Obsidian_Export/.obsidian/app.json", "{}\n");

  // Thousands of notes in one folder.
  for (let i = 0; i < Math.max(50, Math.round(2500 * scale)); i++)
    put(`Big Folder/${words(2)} ${String(i).padStart(4, "0")}.md`, note(`Big ${i}`));

  // Deep nesting, a folder of pictures only, an empty folder.
  put("Deep/One/Two/Three/Four/Five/Six/Leaf.md", note("Leaf"));
  for (let i = 0; i < 12; i++) put(`Pictures Only/photo ${i}.png`, PNG);
  mkdirSync(join(out, "Empty Folder"), { recursive: true });
  folders.add("Empty Folder");

  // Awkward names, and the same name in several folders.
  for (const name of MESSY_NAMES) put(`Names/${name}`, note(name.replace(/\.md$/, "")));
  for (const f of ["Projects/Alpha", "Projects/Beta", "Archive/2021"]) {
    put(`${f}/README.md`, note(`README of ${f}`));
    put(`${f}/notes.md`, note(`notes in ${f}`));
  }

  // Links that point at the awkward names, embeds of pictures, and one missing target.
  put(
    "Links.md",
    `# Links\n\n${MESSY_NAMES.map((n) => `[[${n.replace(/\.md$/, "")}]]`).join(" ")}\n\n` +
      "![[Pasted image 1.png]] ![[photo 3.png]] [[Not there at all]]\n",
  );

  // Private notes, by folder and by tag.
  for (let i = 0; i < 5; i++) put(`Private/Diary ${i}.md`, note(`Diary ${i}`));
  put("Health log.md", `---\ntags: [health]\n---\n${note("Health log")}`);

  // Untidy files.
  put("Untidy/Windows endings.md", "# Windows endings\r\n\r\nWritten on Windows.\r\n");
  put("Untidy/Mixed endings.md", "# Mixed endings\r\n\nOne line\r\nAnother\n");
  put("Untidy/Byte order mark.md", "﻿# Byte order mark\n\nStarts with a BOM.\n");
  put("Untidy/No final newline.md", "# No final newline\n\nThe end");
  put("Untidy/Tabs.md", "# Tabs\n\n-\tone\n\t-\ttwo\n");
  put("Untidy/Very long note.md", `# Very long note\n\n${`${words(60)}.\n\n`.repeat(900)}`);

  // Emoji in titles, bodies, Chinese lines and flags (docs/emoji-plan.md, section 9).
  put("Emoji/🚀 Launch.md", "# 🚀 Launch\n\nLift-off 🚀 at dawn, thumbs 👍🏽 all round.\n");
  put("Emoji/旗帜.md", "# 旗帜\n\n我们去了 🇬🇧 和 🇨🇳，很开心 😄。\n");
  put("Emoji/Keycaps.md", "# Keycaps\n\n1️⃣ first, #️⃣ then, a family 👨‍👩‍👧 and ❤️.\n");

  // The shape, from the read-only count of 30 November 2026 (private run notes, numbers only):
  // notes mostly short (median about 250 bytes) with a long tail (p99 about 37 KB, the largest 190 KB);
  // two in three with no final newline; three in ten with properties (up to 8 keys); one in six with
  // pictures (up to 10), the pictures large (median 1440 by 1080, about 0.4 MB; p90 about 3800 by 3000);
  // one in 25 with tables (median 6 rows, up to 40, 2 to 5 columns); long lists and many headings in
  // a few; callouts, code, HTML and quotes in a few; lines up to 2,600 characters; one note of 13,000
  // lines with thousands of blank lines in a row; notes at depths 0 to 4.
  const sized = [
    { name: "Photo wide.png", w: 1440, h: 1080 },
    { name: "Photo large.png", w: 3840, h: 2880 },
    { name: "Screenshot tall.png", w: 1170, h: 2532 },
  ];
  for (const p of sized) put(`Shaped/attachments/${p.name}`, picture(p.w, p.h));
  const shaped = Math.max(30, Math.round(700 * scale));
  for (let i = 0; i < shaped; i++) {
    const depth = rng.pick([0, 0, 0, 1, 1, 1, 2, 3, 4]);
    const folder = ["Shaped", "Topic", "Sub", "Deeper", "Deepest"].slice(0, depth + 1).join("/");
    const zh = rng.chance(0.3);
    const parts: string[] = [];
    if (rng.chance(0.3)) {
      const keys = rng.int(1, 8);
      parts.push(
        `---\n${Array.from({ length: keys }, (_, k) => `key${k}: ${words(rng.int(1, 3))}`).join("\n")}\n---`,
      );
    }
    parts.push(`# Shaped ${i}`);
    const paragraphs = rng.logNormal(2, 1.4, 400);
    for (let k = 0; k < paragraphs; k++) {
      const roll = rng.next();
      if (roll < 0.15) parts.push(`## ${words(rng.int(1, 5))}`);
      if (roll < 0.25)
        parts.push(
          Array.from(
            { length: rng.logNormal(4, 1, 300) },
            () => `- ${words(rng.int(2, 12), zh)}`,
          ).join("\n"),
        );
      else if (roll < 0.27) parts.push(`> [!note] ${words(4)}\n> ${words(rng.int(5, 30))}`);
      else if (roll < 0.3) parts.push(`> ${words(rng.int(5, 40), zh)}`);
      else if (roll < 0.31) parts.push(`\`\`\`js\n${"let x = 1;\n".repeat(rng.int(2, 40))}\`\`\``);
      else if (roll < 0.32) parts.push(`<div class="clip">${words(8)} <b>${words(2)}</b></div>`);
      else
        parts.push(
          `${words(rng.logNormal(30, 1, 420), zh && rng.chance(0.5))} [${words(2)}](https://example.com/${i}/${k}).`,
        );
    }
    if (rng.chance(0.04)) {
      const cols = rng.int(2, 5);
      const row = () =>
        `| ${Array.from({ length: cols }, () => words(rng.int(1, 3))).join(" | ")} |`;
      parts.push(
        [
          row(),
          `|${" --- |".repeat(cols)}`,
          ...Array.from({ length: rng.logNormal(6, 0.8, 40) }, row),
        ].join("\n"),
      );
    }
    if (rng.chance(0.18)) {
      const n = rng.logNormal(1, 0.9, 10);
      parts.push(
        Array.from({ length: n }, () => `![[${rng.pick(sized).name}]]`).join(n > 2 ? " " : "\n\n"),
      );
    }
    if (rng.chance(0.07)) parts.push(`- [ ] ${words(4)}\n- [x] ${words(3)}`);
    const body = parts.join("\n\n");
    put(`${folder}/Shaped ${i}.md`, rng.chance(0.67) ? body : `${body}\n`);
  }
  put("Shaped/A line of 2600 characters.md", `# A long line\n\n${"word ".repeat(521).trim()}\n`);
  put(
    "Shaped/Thirteen thousand lines.md",
    `# Thirteen thousand lines\n\n${words(20)}\n${"\n".repeat(3200)}${`${words(6)}\n`.repeat(9800)}`,
  );

  return { out, notes, files, folders: [...folders].sort() };
}

/** A real picture of the given size: soft bands with a little noise, so it is large on disk too. Made
 * once per size in a process (the same bytes every time: the noise is a hash of the place). */
const pictures = new Map<string, Buffer>();
function picture(width: number, height: number): Buffer {
  const key = `${width}x${height}`;
  const made = pictures.get(key);
  if (made) return made;
  const image = new PngImage({ width, height });
  const d = image.data;
  for (let y = 0; y < height; y++) {
    const band = Math.floor((y / height) * 6);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const n = (Math.imul((x * 73856093) ^ (y * 19349663), 0x9e3779b1) >>> 27) & 31;
      d[i] = 60 + band * 25 + n;
      d[i + 1] = 110 + Math.floor((x * 80) / width) + n;
      d[i + 2] = 170 - band * 10 + n;
      d[i + 3] = 255;
    }
  }
  const bytes = PngImage.sync.write(image, { deflateLevel: 1 });
  pictures.set(key, bytes);
  return bytes;
}
