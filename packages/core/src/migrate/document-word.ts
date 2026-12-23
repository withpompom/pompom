// Word's semantic content, read directly from OOXML. Nothing runs Word, macros, fields or an
// external relationship. Layout we cannot represent is named in the report, with the original kept.
import { markdownMark, markdownText } from "./document-html.ts";
import { children, elements, local, type Xml, xmlText } from "./document-xml.ts";
import { type DocumentArchive, documentPath } from "./documents.ts";
import { markdownTable } from "./html.ts";
import { ZipError } from "./zip.ts";

export function convertWord(book: DocumentArchive, picture: (href: string) => string | null) {
  if ([...book.entries.keys()].some((p) => /vbaProject\.bin$/i.test(p)))
    throw new ZipError("Macro-enabled Word documents cannot be imported.");
  const doc = book.xml("word/document.xml");
  if (["ins", "del", "moveFrom", "moveTo"].some((tag) => elements(doc, tag).length))
    throw new ZipError("Resolve tracked changes in Word before importing this document.");
  const dropped = new Set<string>();
  const properties: Record<string, string | string[]> = { tags: [] };
  let title = "";
  if (book.entries.has("docProps/core.xml")) {
    const core = book.xml("docProps/core.xml");
    title = elements(core, "title").map(xmlText)[0] ?? "";
    for (const key of ["created", "modified"]) {
      const value = elements(core, key).map(xmlText)[0];
      if (value) properties[key] = value;
    }
    properties.tags = [...elements(core, "subject"), ...elements(core, "keywords")]
      .map(xmlText)
      .flatMap((s) => s.split(/[,;]/).map((t) => t.trim()))
      .filter(Boolean);
  }
  for (const [tag, why] of [
    ["oMath", "Equations"],
    ["object", "Embedded objects"],
    ["altChunk", "Embedded documents"],
    ["txbxContent", "Text boxes"],
    ["smartTag", "Smart tags"],
    ["fldChar", "Calculated fields"],
    ["gridSpan", "Merged table cells"],
    ["vMerge", "Merged table cells"],
  ])
    if (elements(doc, tag as string).length)
      dropped.add(`${why}: layout or content may differ; see the original`);
  if ([...book.entries.keys()].some((p) => /^word\/(header|footer|comments)\d*\.xml$/.test(p)))
    dropped.add("Headers, footers and comments kept in the original only");
  const rels = new Map<string, { target: string; external: boolean; type: string }>();
  if (book.entries.has("word/_rels/document.xml.rels"))
    for (const rel of elements(book.xml("word/_rels/document.xml.rels"), "Relationship")) {
      const id = rel.attrs.Id ?? "";
      if (!id || rels.has(id))
        throw new ZipError("The Word document has duplicate or missing relationship ids.");
      const external = rel.attrs.TargetMode === "External";
      const target = rel.attrs.Target ?? "";
      if (!external) documentPath("word/document.xml", target);
      rels.set(id, { target, external, type: rel.attrs.Type ?? "" });
    }
  const headingStyles = new Map<string, number>();
  if (book.entries.has("word/styles.xml"))
    for (const style of elements(book.xml("word/styles.xml"), "style")) {
      const level = elements(style, "outlineLvl")[0]?.attrs["w:val"];
      const name = elements(style, "name")[0]?.attrs["w:val"];
      const inferred = /^heading\s*([1-6])$/i.exec(name ?? "")?.[1];
      if (level !== undefined || inferred)
        headingStyles.set(
          style.attrs["w:styleId"] ?? "",
          level !== undefined ? Number(level) + 1 : Number(inferred),
        );
    }
  const abstract = new Map<string, Map<number, { format: string; start: number }>>();
  const nums = new Map<string, Map<number, { format: string; start: number }>>();
  if (book.entries.has("word/numbering.xml")) {
    const numbering = book.xml("word/numbering.xml");
    for (const n of elements(numbering, "abstractNum")) {
      const levels = new Map<number, { format: string; start: number }>();
      for (const level of elements(n, "lvl"))
        levels.set(Number(level.attrs["w:ilvl"] ?? 0), {
          format: elements(level, "numFmt")[0]?.attrs["w:val"] ?? "bullet",
          start: Number(elements(level, "start")[0]?.attrs["w:val"] ?? 1),
        });
      abstract.set(n.attrs["w:abstractNumId"] ?? "", levels);
    }
    for (const n of elements(numbering, "num")) {
      const levels = new Map(abstract.get(elements(n, "abstractNumId")[0]?.attrs["w:val"] ?? ""));
      for (const override of elements(n, "lvlOverride")) {
        const level = Number(override.attrs["w:ilvl"] ?? 0);
        const start = Number(elements(override, "startOverride")[0]?.attrs["w:val"] ?? 1);
        levels.set(level, { format: levels.get(level)?.format ?? "decimal", start });
      }
      nums.set(n.attrs["w:numId"] ?? "", levels);
    }
  }
  const counters = new Map<string, number[]>();
  const referenced = new Set<string>();
  const inline = (node: Xml): string => {
    const body = () => children(node).map(inline).join("");
    switch (local(node)) {
      case "t":
        return markdownText(xmlText(node));
      case "tab":
        return "\t";
      case "br":
      case "cr":
        return "\n";
      case "footnoteReference":
      case "endnoteReference": {
        const id = node.attrs["w:id"] ?? "";
        if (!/^[0-9]+$/.test(id))
          throw new ZipError("The document has a broken footnote reference.");
        const key = `${local(node) === "endnoteReference" ? "end" : "foot"}-${id}`;
        referenced.add(key);
        return `[^${key}]`;
      }
      case "blip": {
        const rel = rels.get(node.attrs["r:embed"] ?? node.attrs["r:link"] ?? "");
        const path =
          rel && !rel.external && rel.type.endsWith("/image") ? picture(rel.target) : null;
        if (!path) {
          dropped.add("Missing or external Word pictures not copied");
          return "";
        }
        return `![](<${encodeURI(path)}>)`;
      }
      case "hyperlink": {
        const rel = rels.get(node.attrs["r:id"] ?? "");
        if (rel?.external && /^(https?:|mailto:)/i.test(rel.target))
          return `[${body()}](<${rel.target.replace(/[<>\p{Cc}]/gu, (c) => encodeURIComponent(c))}>)`;
        dropped.add("Internal or unsupported Word links kept as text");
        return body();
      }
      case "r": {
        let text = body();
        const props = children(node).find((n) => local(n) === "rPr");
        const on = (name: string) =>
          props &&
          elements(props, name).some(
            (n) => !["0", "false", "off"].includes(n.attrs["w:val"] ?? ""),
          );
        if (text.trim() && on("b")) text = markdownMark(text, "**");
        if (text.trim() && on("i")) text = markdownMark(text, "*");
        if (text.trim() && on("strike")) text = markdownMark(text, "~~");
        return text;
      }
      case "pPr":
      case "rPr":
      case "instrText":
      case "delText":
        return "";
      default:
        return body();
    }
  };
  const paragraph = (node: Xml) => {
    const text = inline(node).trim();
    if (!text) return "";
    const props = children(node).find((n) => local(n) === "pPr");
    const checkboxes = [...elements(node, "checkbox"), ...elements(node, "checkBox")];
    if (checkboxes.length === 1) {
      const control = checkboxes[0] as Xml;
      const checked = elements(control, "checked")[0] ?? elements(control, "default")[0];
      const value = checked && (checked.attrs["w14:val"] ?? checked.attrs["w:val"] ?? "1");
      const done = value === "1" || value === "true" || value === "on";
      return `- [${done ? "x" : " "}] ${text.replace(/^[☐☑☒]\s*/, "")}`;
    }
    if (checkboxes.length > 1)
      dropped.add(
        "Multiple Word checkbox controls in one paragraph: see the original for their states",
      );
    const style = props && elements(props, "pStyle")[0]?.attrs["w:val"];
    const level = style
      ? (headingStyles.get(style) ?? Number(/^Heading([1-6])$/i.exec(style)?.[1] ?? 0))
      : 0;
    if (level >= 1 && level <= 6) return `${"#".repeat(level)} ${text}`;
    const num = props && elements(props, "numId")[0]?.attrs["w:val"];
    if (num && num !== "0") {
      const depth = Math.min(8, Number(elements(props as Xml, "ilvl")[0]?.attrs["w:val"] ?? 0));
      if (!Number.isInteger(depth) || depth < 0)
        throw new ZipError("The Word list has an invalid level.");
      const format = nums.get(num)?.get(depth);
      const counts = counters.get(num) ?? [];
      counts.length = depth + 1;
      const n = counts[depth] ?? format?.start ?? 1;
      counts[depth] = n + 1;
      counters.set(num, counts);
      if (format && !["bullet", "decimal"].includes(format.format))
        dropped.add("Word list numbering converted to decimal numbers");
      return `${"    ".repeat(depth)}${format?.format === "bullet" || !format ? "-" : `${n}.`} ${text}`;
    }
    return text;
  };
  const blocks = (node: Xml): string =>
    children(node)
      .map((c) => {
        if (local(c) === "p") return paragraph(c);
        if (local(c) === "tbl") {
          const rows = children(c)
            .filter((n) => local(n) === "tr")
            .map((row) =>
              children(row)
                .filter((n) => local(n) === "tc")
                .map((cell) => blocks(cell).replace(/\n+/g, " ")),
            );
          return markdownTable(rows).trim();
        }
        if (["sectPr", "tcPr"].includes(local(c))) return "";
        return blocks(c);
      })
      .filter(Boolean)
      .join("\n\n");
  const body = elements(doc, "body")[0];
  if (!body) throw new ZipError("The Word document has no body.");
  let markdown = blocks(body);
  const footnotes = new Map<string, string>();
  for (const kind of ["foot", "end"]) {
    const part = `word/${kind}notes.xml`;
    if (!book.entries.has(part)) continue;
    for (const foot of elements(book.xml(part), `${kind}note`)) {
      const id = foot.attrs["w:id"] ?? "";
      if (/^[0-9]+$/.test(id)) footnotes.set(`${kind}-${id}`, blocks(foot));
    }
  }
  for (const id of referenced) {
    const text = footnotes.get(id);
    if (text === undefined) throw new ZipError("The Word document has a missing footnote.");
    markdown += `\n\n[^${id}]: ${text.replace(/\n/g, "\n    ")}`;
  }
  return { markdown: `${markdown}\n`, title, properties, dropped: [...dropped] };
}
