// What changed between two exports of the public repository, as one page for the person who says
// "publish" (docs/release-workflow.md, "What changed since the last export"). After the first
// export, only this is looked at by eye; `release:export` still scans the whole of the new one.
//
//   pnpm release:export-changes <previous export folder> <new export folder> <page.html>
//
// Each folder is first checked against the hashes its export recorded beside it, so the page is of
// exactly the snapshots it names, and both must have passed every check of their export. Every file
// that differs is on the page, or the page is not written; text is shown whole, and a file that is
// not text is named at the top, to be looked at itself. It writes only the page.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

const PICTURES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

/** Pictures and papers a browser may not draw: named at the top of the page. */
const PICTURE = /\.(png|jpe?g|gif|webp|svg|ico|icns|pdf|heic|tiff?|bmp|avif)$/i;
/** Files a tool writes, not a person. */
const MADE = /^(pnpm-lock\.yaml|THIRD_PARTY_NOTICES\.txt)$/;
/** What a visitor reads or is shown, rather than code. */
const READ = /(^[^/]+\.md$|^LICENSE$|^docs\/|^site\/|^\.github\/|^release\/|^design\/)/;

export interface Snapshot {
  dir: string;
  /** The one hash over every file's: what "publish" names. */
  hash: string;
  files: Map<string, string>;
  commit: string;
}

/** The commit of an export that passed its own checks, scans included; any other is refused. */
function passed(dir: string): string {
  const file = join(`${dir}.export-check`, "results.json");
  const r = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  if (r?.publishable !== true || typeof r.commit !== "string")
    throw new Error(`${dir} did not pass its export's own checks (${file}).`);
  return r.commit;
}

function under(dir: string, base = ""): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => {
    const p = base ? `${base}/${e.name}` : e.name;
    return e.isDirectory() ? under(dir, p) : [p];
  });
}

/** An export folder, refused unless it still holds exactly what its export recorded. */
export function readSnapshot(folder: string): Snapshot {
  const dir = realpathSync.native(resolve(folder));
  const list = `${dir}.sha256`;
  if (!existsSync(list)) throw new Error(`${list} is missing: ${dir} is not a finished export.`);
  const text = readFileSync(list, "utf8");
  const files = new Map<string, string>();
  for (const line of text.split("\n").filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error(`${list} has a line that is not a hash and a path.`);
    files.set(m[2], m[1]);
  }
  if (!files.size) throw new Error(`${list} is empty.`);
  const there = new Set(under(dir));
  const wrong = [
    ...[...there].filter((f) => !files.has(f)).map((f) => `${f} (added since)`),
    ...[...files].flatMap(([f, hash]) => {
      const p = join(dir, f);
      if (!there.has(f)) return [`${f} (gone)`];
      return sha256(readFileSync(p)) === hash ? [] : [`${f} (changed since)`];
    }),
  ];
  if (wrong.length)
    throw new Error(`${dir} is not as it was exported:\n${wrong.slice(0, 20).join("\n")}`);
  return { dir, hash: sha256(text), files, commit: passed(dir) };
}

export interface Change {
  path: string;
  kind: "added" | "removed" | "changed" | "moved";
  /** Where a moved file was. */
  from?: string;
}

/** What a file is beside its bytes: a link and where to, or whether it runs as a program. */
function nature(dir: string, path: string): string {
  const s = lstatSync(join(dir, path));
  if (s.isSymbolicLink()) return `a link to ${readlinkSync(join(dir, path))}`;
  return s.mode & 0o111 ? "a program" : "a plain file";
}

export function changesBetween(before: Snapshot, after: Snapshot): Change[] {
  const gone = [...before.files.keys()].filter((f) => !after.files.has(f));
  const out: Change[] = [];
  for (const [path, hash] of after.files) {
    if (before.files.has(path)) {
      if (before.files.get(path) !== hash || nature(before.dir, path) !== nature(after.dir, path))
        out.push({ path, kind: "changed" });
      continue;
    }
    const i = gone.findIndex(
      (f) => before.files.get(f) === hash && nature(before.dir, f) === nature(after.dir, path),
    );
    if (i >= 0) out.push({ path, kind: "moved", from: gone.splice(i, 1)[0] as string });
    else out.push({ path, kind: "added" });
  }
  for (const path of gone) out.push({ path, kind: "removed" });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Text as it can be read on the page. A character that cannot be seen, turns text round or passes
 * for a plain space is named; the wide Chinese space (U+3000) is ordinary text and stays.
 */
export function shown(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?![ \u3000])\p{Zs}/gu,
      (c) =>
        c === "\n" || c === "\t"
          ? c
          : `<b class="odd">U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}</b>`,
    );
}

const isText = (b: Buffer) => !b.includes(0) && Buffer.from(b.toString("utf8")).equals(b);

/** A file's own bytes: a link's are where it leads, never what is there. */
function own(dir: string, path: string): Buffer {
  const p = join(dir, path);
  return lstatSync(p).isSymbolicLink() ? Buffer.from(`${readlinkSync(p)}\n`) : readFileSync(p);
}

/** Two texts' difference, by git, over copies in a folder of their own: no repository's settings. */
function diff(a: Buffer, b: Buffer): string {
  const work = mkdtempSync(join(tmpdir(), "pompom-changes-"));
  try {
    writeFileSync(join(work, "a"), a);
    writeFileSync(join(work, "b"), b);
    const r = spawnSync(
      "git",
      [
        ...["-c", "core.autocrlf=false", "-c", "core.attributesFile=", "diff", "--no-index"],
        ...["--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U3", "--", "a", "b"],
      ],
      {
        cwd: work,
        encoding: "utf8",
        maxBuffer: 1024 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CEILING_DIRECTORIES: dirname(work),
          GIT_CONFIG_GLOBAL: devNull,
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    );
    if (r.error) throw r.error;
    const at = r.stdout.indexOf("\n@@");
    if (r.status !== 1 || at < 0) throw new Error(`git showed no difference: ${r.stderr}`);
    return r.stdout.slice(at + 1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function lines(text: string): string {
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((l) => {
      const kind = l.startsWith("@@") ? "at" : l[0] === "+" ? "new" : l[0] === "-" ? "old" : "";
      return `<span class="${kind}">${shown(l)}</span>`;
    })
    .join("\n");
}

interface Shown {
  html: string;
  /** The page cannot show it, or the words would not say it: named at the top. */
  look: boolean;
}

function body(c: Change, before: Snapshot, after: Snapshot): Shown {
  const out: string[] = [];
  let look = false;
  const note = (words: string) => {
    look = true;
    out.push(`<p class="note">${words}</p>`);
  };
  const was = c.kind === "added" ? null : nature(before.dir, c.from ?? c.path);
  const is = c.kind === "removed" ? null : nature(after.dir, c.path);
  if (c.from) out.push(`<p>Was ${shown(c.from)}; its content is the same.</p>`);
  if (was && is && was !== is) note(`It was ${shown(was)} and is now ${shown(is)}.`);
  else if (is && is !== "a plain file") {
    if (c.kind === "added") note(`It is ${shown(is)}.`);
    else out.push(`<p>It is ${shown(is)}.</p>`);
  }
  if (was && !is && was !== "a plain file") out.push(`<p>It was ${shown(was)}.</p>`);
  if (c.kind === "moved") return { html: out.join(""), look };
  const a = was ? own(before.dir, c.from ?? c.path) : null;
  const b = is ? own(after.dir, c.path) : null;
  if (a && b && a.equals(b)) {
    // Only what it is changed (said above), or a link leads to a file that did.
    if (was === is) {
      const to = posix.join(posix.dirname(c.path), readlinkSync(join(after.dir, c.path)));
      if (!after.files.has(to) || before.files.get(to) === after.files.get(to))
        throw new Error(`No difference could be shown for ${c.path}.`);
      out.push(
        `<p>The link is the same; ${shown(to)}, where it leads, changed and is here too.</p>`,
      );
    }
    return { html: out.join(""), look };
  }
  const size = (x: Buffer | null) =>
    x
      ? `${x.length.toLocaleString("en-GB")} bytes, <code>${sha256(x).slice(0, 12)}</code>`
      : "none";
  const sizes = `Before: ${size(a)}. Now: ${size(b)}.`;
  const type = PICTURES[extname(c.path).toLowerCase()];
  if (type) {
    const img = (bytes: Buffer | null, words: string) =>
      bytes
        ? `<figure><img alt="This picture cannot be drawn here: look at the file itself." src="data:${type};base64,${bytes.toString("base64")}"><figcaption>${words}</figcaption></figure>`
        : "";
    out.push(`<div class="two">${img(a, "Before")}${img(b, "Now")}</div><p>${sizes}</p>`);
  }
  if ((a && !isText(a)) || (b && !isText(b))) {
    if (!type) note(`Not text, so it cannot be shown here: look at the file itself. ${sizes}`);
  } else if (a?.length || b?.length) {
    out.push(`<pre>${lines(diff(a ?? Buffer.alloc(0), b ?? Buffer.alloc(0)))}</pre>`);
  } else out.push("<p>An empty file.</p>");
  return { html: out.join(""), look };
}

const GROUPS: { title: string; open: boolean; has: (c: Change) => boolean }[] = [
  {
    title: "Pictures",
    open: true,
    has: (c) => PICTURE.test(c.path),
  },
  { title: "Words and pages people see", open: true, has: (c) => READ.test(c.path) },
  { title: "Code and tests", open: false, has: (c) => !MADE.test(c.path) },
  { title: "Written by tools", open: false, has: () => true },
];

const count = (changes: Change[], after: Snapshot) =>
  `${changes.length} ${changes.length === 1 ? "file differs" : "files differ"}; the new export has ${after.files.size}.`;

export function changesPage(before: Snapshot, after: Snapshot, changes: Change[]): string {
  const left = new Set(changes);
  const look: string[] = [];
  const parts = GROUPS.map((g) => {
    const mine = [...left].filter(g.has);
    for (const c of mine) left.delete(c);
    const items = mine
      .map((c) => {
        const b = body(c, before, after);
        if (b.look) look.push(c.path);
        return `<details${g.open || b.look ? " open" : ""}><summary><b>${c.kind}</b> ${shown(c.path)}</summary>${b.html}</details>`;
      })
      .join("\n");
    return `<h2>${g.title} (${mine.length})</h2>\n${items || "<p>None.</p>"}`;
  });
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>What changed since the last export</title>
<style>
:root{color-scheme:dark}body{background:#17181a;color:#e6e4df;font:16px/1.5 system-ui,sans-serif;max-width:1100px;margin:40px auto;padding:0 24px}
h2{margin-top:40px}code{font-size:13px;overflow-wrap:anywhere}summary{cursor:pointer;padding:6px 0;overflow-wrap:anywhere}summary b{display:inline-block;min-width:76px;color:#9db7d9}
pre{background:#101113;padding:12px;border-radius:8px;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}.new{color:#9fd6a8}.old{color:#eaa39b}.at{color:#8b8f97}
.note,.odd{color:#f0c674}.two{display:flex;gap:16px;flex-wrap:wrap}figure{margin:0;max-width:48%}img{max-width:100%;background:#fff}
</style>
<h1>What changed since the last export</h1>
<p>${count(changes, after)} Everything else is as it was in the export before, which must be the one that was published.</p>
<p>Before: ${shown(basename(before.dir))}, commit <code>${shown(before.commit)}</code>, snapshot <code>${before.hash}</code><br>Now: ${shown(basename(after.dir))}, commit <code>${shown(after.commit)}</code>, snapshot <code>${after.hash}</code></p>
${look.length ? `<p class="note">To look at with care, marked in yellow below (a file that cannot be shown here, a link or a program):</p><ul>${look.map((p) => `<li>${shown(p)}</li>`).join("")}</ul>` : ""}
${parts.join("\n")}
</html>
`;
}

export function main(args = process.argv.slice(2)): number {
  const [previous, next, page] = args;
  if (!previous || !next || !page || args.length !== 3) {
    console.error("pnpm release:export-changes <previous export> <new export> <page.html>");
    return 2;
  }
  try {
    const before = readSnapshot(previous);
    const after = readSnapshot(next);
    // Inside an export it would be one more file than was scanned.
    const at = join(realpathSync.native(dirname(resolve(page))), basename(page));
    const inside = (d: string) => {
      const way = relative(d, at);
      return !isAbsolute(way) && way.split(sep)[0] !== "..";
    };
    if ([before.dir, after.dir].some(inside)) throw new Error("Put the page outside both exports.");
    const changes = changesBetween(before, after);
    writeFileSync(at, changesPage(before, after, changes), { flag: "wx" });
    console.log(`${count(changes, after)} The page: ${at}`);
    console.log(`Before: ${before.hash}\nNow:    ${after.hash}`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  process.exitCode = main();
