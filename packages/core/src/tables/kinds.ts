import { ADDRESS_ENDS } from "../markdown/address-end.ts";
import { tagWord } from "../markdown/tag-word.ts";
import { cellValue } from "./cells.ts";
import { cellDate } from "./dates.ts";
import type { Align, Table } from "./reader.ts";
import { type Definition, definitionsFor, definitionsOf, words } from "./transform.ts";
import { columnValues } from "./values.ts";

/** Cell sources, not rendered HTML. Short rows are padded; overflow cells are ignored. */
export interface TableCells {
  header: readonly string[];
  body: readonly (readonly string[])[];
  align?: readonly Align[];
  definitions?: string;
  /**
   * The note's reference definitions, each cell given only those it names (Claude review: the
   * whole table's definitions on every cell made a 400-row table parse millions of lines).
   */
  definitionList?: readonly Definition[];
}

/** The definitions one cell needs, and no others. */
export const cellDefinitions = (table: TableCells, source: string): string =>
  table.definitionList
    ? definitionsFor(source, table.definitionList)
    : source.includes("[")
      ? (table.definitions ?? "")
      : "";

/**
 * How many empty cells a text's short rows are filled up with, all its tables together. A wide
 * header with a cell a line under it, 100 KB, has hundreds of millions, and ended the whole
 * process (25 December 2026). Past it a row has the cells it holds, every one written.
 */
export const MOST_EMPTY_CELLS = 200_000;

/** What is left of that allowance, shared by a text's tables. */
export interface EmptyCells {
  left: number;
}

/** Whether `empty` more may be filled in, and so are spent. */
export function mayFill(allowance: EmptyCells, empty: number): boolean {
  if (empty > allowance.left) return false;
  allowance.left -= Math.max(0, empty);
  return true;
}

/**
 * Whether a table is far too wide for the few cells its rows hold: `columnKinds` looks at each
 * empty one. Asked first where nobody asked for this very table.
 */
export function tooSparse(
  table: Table,
  allowance: EmptyCells = { left: MOST_EMPTY_CELLS },
): boolean {
  let empty = 0;
  for (const row of table.body) empty += Math.max(0, table.columns - row.cells.length);
  return !mayFill(allowance, empty);
}

/** Adapt the range reader without changing its offsets or retaining the note. */
export function tableCells(text: string, table: Table): TableCells {
  const definitions = definitionsOf(text);
  const header = words(text, table.header);
  const body = table.body.map((row) => words(text, row).slice(0, table.columns));
  return {
    header,
    body,
    align: table.align,
    definitions: definitionsFor([...header, ...body.flat()].join("\n"), definitions),
    definitionList: definitions,
  };
}

export type Kind =
  | "date"
  | "percent"
  | "money"
  | "number"
  | "tick"
  | "identifier"
  | "note"
  | "web"
  | "tags"
  | "choice"
  | "text";
export interface NumberStyle {
  decimal: "." | ",";
  group: "." | "," | " ";
}
export interface KindCell {
  source: string;
  value: string;
  empty: boolean;
  fits: boolean;
  /** Choice parts or tags; a non-fitting cell stays one value. */
  parts: string[];
}
export interface ColumnKind {
  /** Zero-based, matching the table editor. */
  column: number;
  header: string;
  kind: Kind;
  why: string;
  align: Align;
  cells: KindCell[];
  numberStyle?: NumberStyle;
  tickStyle?: "brackets" | "symbols";
  multiSelect: boolean;
  mixedCurrencies: boolean;
  currencies: string[];
  /** Only values admitted by the choice rule, compared without case or edge spaces. */
  choices: string[];
}

export const valueKey = (value: string): string => value.trim().toLowerCase();
// Nothing Markdown reads inline: the cell's words are its value, with no parse (speed: a table
// of 400 rows holds thousands of plain cells).
// `%%` comments, `==` highlights and `^[` notes are Markdown here too (Codex review).
const PLAIN = /^[^\\`*_[\]<>&~$%=^]*$/;
/**
 * Whether a cell's words are plain text with no parse. Beyond PLAIN: a single `%`, `$` or `~`
 * (`45%`, `$12`, `~3`) marks nothing, and a tick (`[x]`, `[ ]`) is words unless the note defines
 * it as a reference. Ticks and percents parsed one by one were most of a 400-row table's reading.
 */
export function plainCell(source: string, definitions = ""): boolean {
  if (PLAIN.test(source)) return true;
  let t = source;
  for (const mark of ["%", "$", "~"])
    if (t.indexOf(mark) === t.lastIndexOf(mark)) t = t.replace(mark, "");
  const tick = /^\s*\[[ xX]\]\s*$/.exec(t);
  if (tick && !/^ {0,3}\[[ xX]\]:/im.test(definitions)) t = "";
  return PLAIN.test(t);
}
export const shownValue = (source: string, definitions = ""): string =>
  (plainCell(source, definitions) ? source : cellValue(source, definitions))
    .replace(/[\r\n]/g, " ")
    .trim();

// A tie takes dot decimals with comma grouping, then comma decimals with dot grouping.
// Plain integers fit either style; they do not force punctuation on another cell.
const styles: NumberStyle[] = [
  { decimal: ".", group: "," },
  { decimal: ",", group: "." },
  { decimal: ".", group: " " },
  { decimal: ",", group: " " },
];

/** Exact, canonical decimal text, never a floating-point number. */
export function readNumber(value: string, style: NumberStyle): string | null {
  const text = value.trim();
  // A plain whole number reads the same in every style (speed: most figures in a table are these).
  if (/^-?(?:0|[1-9]\d*)$/.test(text)) return text === "-0" ? "0" : text;
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  if (!unsigned || /^[+]/.test(unsigned) || /^0\d/.test(unsigned)) return null;
  const parts = unsigned.split(style.decimal);
  if (parts.length > 2) return null;
  const whole = parts[0] ?? "";
  const fraction = parts[1];
  if (fraction !== undefined && !/^\d+$/.test(fraction)) return null;
  const groups = whole.split(style.group);
  if (groups.length > 1) {
    if (!/^[1-9]\d{0,2}$/.test(groups[0] ?? "") || groups.slice(1).some((g) => !/^\d{3}$/.test(g)))
      return null;
  } else if (!/^(?:0|[1-9]\d*)$/.test(whole)) return null;
  const integer = groups.join("");
  // Trailing zeroes dropped by a scan, not a pattern: a long run of zeroes stays linear (Codex review).
  let end = (fraction ?? "").length;
  while (end > 0 && fraction?.[end - 1] === "0") end--;
  const decimal = (fraction ?? "").slice(0, end);
  const zero = integer === "0" && !decimal;
  return `${negative && !zero ? "-" : ""}${integer}${decimal ? `.${decimal}` : ""}`;
}

// Codes are explicit: an arbitrary three-letter word is not a currency.
const currencyCodes = new Set(
  "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWG".split(
    " ",
  ),
);
const signs: Record<string, string> = {
  "€": "EUR",
  "£": "GBP",
  "₹": "INR",
  "₩": "KRW",
  "₽": "RUB",
  "₺": "TRY",
  "₫": "VND",
  $: "$",
  "¥": "¥",
  "￥": "¥",
};
export function moneyParts(value: string): { number: string; currency: string } | null {
  // No amount is this long; the cap keeps the pattern from slow backtracking on long cells.
  if (value.length > 48) return null;
  const m = /^(?:([\p{Sc}]|[A-Za-z]{3})\s*(.+)|(.+?)\s*([\p{Sc}]|[A-Za-z]{3}))$/u.exec(
    value.trim(),
  );
  if (!m) return null;
  const token = (m[1] ?? m[4] ?? "").toUpperCase();
  const currency =
    signs[token] ?? (currencyCodes.has(token) ? token : /^\p{Sc}$/u.test(token) ? token : null);
  return currency ? { number: (m[2] ?? m[3] ?? "").trim(), currency } : null;
}

/** Notion's date-time and range forms, retaining only the first calendar day. */
export function kindDate(value: string): string | null {
  // A date with a time and a range is never this long; the cap keeps the pattern linear.
  if (value.length > 80) return null;
  const parts = value.split("→").map((v) => v.trim());
  if (parts.length > 2) return null;
  const dateTime = (text: string): string | null => {
    const plain = cellDate(text);
    if (plain) return plain;
    const m =
      /^(.*?)(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?(?:Z|([+-])(\d{2}):(\d{2}))?$/i.exec(
        text,
      );
    if (!m) return null;
    const hour = Number(m[2]);
    if (
      Number(m[3]) > 59 ||
      Number(m[4] ?? 0) > 59 ||
      Number(m[7] ?? 0) > 23 ||
      Number(m[8] ?? 0) > 59 ||
      (m[5] ? hour < 1 || hour > 12 : hour > 23)
    )
      return null;
    return cellDate((m[1] ?? "").trim());
  };
  const first = dateTime(parts[0] ?? "");
  return first && (parts.length === 1 || dateTime(parts[1] ?? "")) ? first : null;
}

const identifierHeader = /^(?:nr\.|no\.|#|id|number|编号|号码|证号)$/i;
// A grouped integer still has no decimal point. A comma followed by a non-group is a decimal.
const noDecimal = (value: string) =>
  !/[.,]/.test(value) || /^-?[1-9]\d{0,2}(?:,\d{3})+$/.test(value);
// The figure first: most words hold none, and it is the cheapest look (speed).
const alphaNumeric = (v: string) => /\d/.test(v) && /^[\p{L}\d_-]+$/u.test(v) && /\p{L}/u.test(v);
const note = (v: string) => /^\[\[[^[\]\n]+\]\]$/.test(v.trim());
const BARE_ADDRESS = new RegExp(`^(?:https?://|www\\.)[^\\s<>${ADDRESS_ENDS}]+$`, "i");
const web = (v: string) =>
  BARE_ADDRESS.test(v) ||
  /^<https?:\/\/[^\s<>]+>$/i.test(v) ||
  /^\[[^\]\n]*\]\(<?https?:\/\/[^\s]+>?(?:\s+"[^"]*")?\)$/i.test(v);
// Tags as the parser reads them (tag-word.ts): a column of colours (#ff0000) or of rooms (#3B) is
// not a column of tags.
const tags = (v: string) =>
  /^#[\p{L}\p{M}\p{N}_/-]+(?:\s+#[\p{L}\p{M}\p{N}_/-]+)*$/u.test(v) &&
  v.split(/\s+/).every((w) => tagWord(w.slice(1)) !== null);
const tick = (v: string, style: ColumnKind["tickStyle"]) =>
  style === "symbols" ? /^[✓✗]$/.test(v) : /^\[(?:x| )\]$/i.test(v);
const anyNumber = (v: string) => styles.some((s) => readNumber(v, s) !== null);
function shortChoice(value: string): boolean {
  // The cheap tests first (speed: every cell of a column is asked); a date and a number hold figures.
  if (!value) return false;
  const letters = value.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0 || letters > 24 || value.split(/\s+/).length > 3) return false;
  if ((value.match(/\p{Script=Han}/gu)?.length ?? 0) > 8) return false;
  return !/\d/.test(value) || !(kindDate(value) || anyNumber(value));
}

/** Read a new cell by a column already inferred. No value is forced into its kind. */
export function cellFits(column: ColumnKind, source: string, value = shownValue(source)): boolean {
  if (!value) return false;
  switch (column.kind) {
    case "date":
      return kindDate(value) !== null;
    case "number":
      return !!column.numberStyle && readNumber(value, column.numberStyle) !== null;
    case "percent":
      return (
        !!column.numberStyle &&
        value.endsWith("%") &&
        readNumber(value.slice(0, -1), column.numberStyle) !== null
      );
    case "money": {
      const money = moneyParts(value);
      return (
        !!money && !!column.numberStyle && readNumber(money.number, column.numberStyle) !== null
      );
    }
    case "tick":
      return tick(value, column.tickStyle);
    case "identifier":
      return (
        alphaNumeric(value) ||
        /^\d+$/.test(value) ||
        (identifierHeader.test(column.header) && noDecimal(value))
      );
    case "note":
      return note(source);
    case "web":
      return web(source.trim());
    case "tags":
      return tags(value);
    case "choice":
      // A cell kept whole ("Smith, John") is one choice; a split one, each of its parts (Codex review).
      return (
        column.choices.includes(valueKey(value)) ||
        (column.multiSelect && value.split(",").every((v) => column.choices.includes(valueKey(v))))
      );
    case "text":
      return true;
  }
}

const names: Record<Kind, string> = {
  date: "dates",
  percent: "percentages",
  money: "money amounts",
  number: "numbers",
  tick: "ticks",
  identifier: "identifiers",
  note: "note links",
  web: "web links",
  tags: "tags",
  choice: "short choices",
  text: "text",
};

/**
 * Each column's kind. `minimum`: the filled cells a column needs to be more than text, 3 as the
 * plan says for drawing; sorting asks with 1, so two numbers still sort as numbers (Claude review).
 */
export function columnKinds(table: TableCells, o: { minimum?: number } = {}): ColumnKind[] {
  const minimum = o.minimum ?? 3;
  return table.header.map((header, index) => {
    const cells: KindCell[] = table.body.map((row) => {
      const source = row[index] ?? "";
      const value = shownValue(source, cellDefinitions(table, source));
      return { source, value, empty: !value, fits: false, parts: value ? [value] : [] };
    });
    const filled = cells.filter((c) => !c.empty);
    const base: ColumnKind = {
      column: index,
      header: shownValue(header, cellDefinitions(table, header)),
      kind: "text",
      why: "",
      align: table.align?.[index] ?? null,
      cells,
      multiSelect: false,
      mixedCurrencies: false,
      currencies: [],
      choices: [],
    };
    const enough = (count: number) => filled.length >= minimum && count * 5 >= filled.length * 4;
    // A kind is given up once more than a fifth of the filled cells miss it: a text column of 400
    // rows tries each kind on about 80 cells, not 400 (speed, the 5 ms gate at 400 rows).
    const misses = filled.length - Math.ceil((filled.length * 4) / 5);
    // The cells that fit the kind last found enough, kept so they are not read a second time.
    let fitted: { kind: ColumnKind; cells: Set<KindCell> } | null = null;
    /** The cells that fit `c`, or null once more than `misses` do not. */
    const fitting = (c: ColumnKind): Set<KindCell> | null => {
      let missed = 0;
      const fit = new Set<KindCell>();
      for (const v of filled)
        if (cellFits(c, v.source, v.value)) fit.add(v);
        else if (++missed > misses) return null;
      return fit;
    };
    const fitsEnough = (c: ColumnKind, known?: Set<KindCell> | null) => {
      if (filled.length < minimum) return false;
      const fit = known === undefined ? fitting(c) : known;
      if (!fit) return false;
      fitted = { kind: c, cells: fit };
      return true;
    };
    // A kind whose cells all hold a mark (figures, a bracket, a hash) is not tried where too few
    // cells hold it: one look at each cell instead of each kind's full reading. Each mark is
    // counted only when its kind is reached.
    const held = new Map<string, number>();
    const holding = (test: RegExp, of: "source" | "value" = "source") => {
      const key = `${of} ${test.source}`;
      let n = held.get(key);
      if (n === undefined) {
        n = 0;
        for (const v of filled) if (test.test(v[of])) n++;
        held.set(key, n);
      }
      return n;
    };
    const markOf = (kind: Kind): number | undefined => {
      const digits = () => holding(/\d/);
      // Figures, amounts and percents all hold a figure: too few figures, and their own marks are
      // not looked for.
      if (
        (kind === "number" || kind === "percent" || kind === "money") &&
        digits() < filled.length - misses
      )
        return digits();
      switch (kind) {
        // Every date read holds a year of four figures (cellDate, with or without a time).
        case "date":
          return digits() < filled.length - misses ? digits() : holding(/\d{4}/, "value");
        // A number's words are figures, marks and spaces alone, a percent's the same before its %
        // (readNumber reads no other): "r-12" and "v3" are not tried in four styles. Written so a long
        // cell is read in one pass (the figure looked for ahead), never backtracking over its digits.
        case "number":
          return holding(/^(?=\D*\d)\s*-?[\d., ]*$/, "value");
        case "percent":
          return holding(/^(?=\D*\d)\s*-?[\d., ]*%\s*$/, "value");
        case "money":
          // An amount's figures sit right beside its sign or code, at one end (moneyParts, then
          // readNumber): "latent-small-v1" is not tried in four styles.
          return holding(/^(?:\p{Sc}|[A-Za-z]{3})\s*-?\d|\d\s*(?:\p{Sc}|[A-Za-z]{3})$/u, "value");
        case "tick":
          return holding(/[[✓✗]/);
        case "note":
          return holding(/\[\[/);
        case "tags":
          return holding(/#/);
        default:
          return undefined;
      }
    };
    const possible = (c: ColumnKind) => {
      const n = markOf(c.kind);
      return n === undefined || n >= filled.length - misses;
    };
    // The kinds in their order, each tried only when every kind before it failed: the first that
    // fits enough is the column's (speed: a column of figures is not also read as ticks and links).
    const firstFit = (): ColumnKind | undefined => {
      const date: ColumnKind = { ...base, kind: "date" };
      if (possible(date) && fitsEnough(date)) return date;
      for (const kind of ["percent", "money", "number"] as const) {
        if (!possible({ ...base, kind })) continue;
        // Named identifier columns and digit strings with a leading zero are not quantities.
        if (
          kind === "number" &&
          ((identifierHeader.test(base.header) && filled.every((c) => noDecimal(c.value))) ||
            (filled.some((c) => /^0\d+$/.test(c.value)) &&
              enough(filled.filter((c) => /^\d+$/.test(c.value)).length)))
        )
          continue;
        // Each style's fitting cells counted once and kept, not read again when it is chosen. A
        // style every filled cell fits ends the count: the styles after it could only tie, and a
        // tie keeps the earlier style.
        const byStyle: { c: ColumnKind; fit: Set<KindCell> | null }[] = [];
        for (const numberStyle of styles) {
          const c: ColumnKind = { ...base, kind, numberStyle };
          const fit = fitting(c);
          byStyle.push({ c, fit });
          if (fit && fit.size === filled.length) break;
        }
        const size = (b: { fit: Set<KindCell> | null }) => (b.fit ? b.fit.size : -1);
        byStyle.sort((a, b) => size(b) - size(a));
        for (const b of byStyle) if (fitsEnough(b.c, b.fit)) return b.c;
      }
      for (const tickStyle of ["brackets", "symbols"] as const) {
        const c: ColumnKind = { ...base, kind: "tick", tickStyle };
        if (possible(c) && fitsEnough(c)) return c;
      }
      // Digits alone are identifiers only in the presence of a leading zero or a named header.
      if (
        (identifierHeader.test(base.header) && filled.every((c) => noDecimal(c.value))) ||
        filled.some((c) => /^0\d+$/.test(c.value)) ||
        filled.some((c) => alphaNumeric(c.value))
      ) {
        const c: ColumnKind = { ...base, kind: "identifier" };
        if (fitsEnough(c)) return c;
      }
      for (const kind of ["note", "web", "tags"] as const) {
        const c: ColumnKind = { ...base, kind };
        if (possible(c) && fitsEnough(c)) return c;
      }
      return undefined;
    };
    /**
     * Whether a choice could fit enough cells at all: with no comma in any cell, a cell fits only
     * when its own words are one of at most 12 choices, so the 12 commonest words must cover the
     * cells the kind needs (speed: a column of names is not split and counted part by part).
     */
    const choiceCould = () => {
      if (filled.length < minimum) return false;
      if (filled.some((c) => c.value.includes(","))) return true;
      const counts = new Map<string, number>();
      for (const c of filled)
        counts.set(valueKey(c.value), (counts.get(valueKey(c.value)) ?? 0) + 1);
      const top = [...counts.values()].sort((a, b) => b - a).slice(0, 12);
      return top.reduce((a, b) => a + b, 0) >= filled.length - misses;
    };
    const splitOf = new Map<KindCell, string[]>();
    let choice: ColumnKind | undefined;
    // Read only when no kind before it fits: the choice reading looks at every part of every cell.
    const early = firstFit();
    if (!early && index > 0 && choiceCould()) {
      const parts = filled.map((c) => c.value.split(",").map((v) => v.trim()));
      const counts = new Map<string, number>();
      for (const row of parts)
        for (const key of new Set(row.map(valueKey))) counts.set(key, (counts.get(key) ?? 0) + 1);
      // A cell is several chips only when every part of that cell is used in two cells or more
      // (plan, section 1); a rare part keeps its own cell whole, not the column's (Claude review).
      // ...and each part is also used apart from this very cell's words: "Smith, John" twice is
      // one name written twice, not two choices.
      const wholes = new Map<string, Set<string>>();
      for (const row of parts) {
        const whole = valueKey(row.join(","));
        for (const v of row) {
          const set = wholes.get(valueKey(v)) ?? new Set<string>();
          set.add(whole);
          wholes.set(valueKey(v), set);
        }
      }
      // The cell's own key is worked out once, not per part (Codex review: a long cell was quadratic).
      // Each distinct word asked once (speed: a column of a few choices repeats them hundreds of times).
      const short = new Map<string, boolean>();
      const isShort = (v: string) => {
        const known = short.get(v);
        if (known !== undefined) return known;
        const s = shortChoice(v);
        short.set(v, s);
        return s;
      };
      const split = (p: string[]) => {
        if (p.length < 2) return false;
        const own = valueKey(p.join(","));
        return p.every(
          (v) =>
            isShort(v) &&
            (counts.get(valueKey(v)) ?? 0) >= 2 &&
            [...(wholes.get(valueKey(v)) ?? [])].some((w) => w !== own),
        );
      };
      parts.forEach((p, i) => {
        const cell = filled[i];
        if (cell && split(p)) splitOf.set(cell, p);
      });
      const multiSelect = splitOf.size > 0;
      const choices = filled.map((c) => splitOf.get(c) ?? [c.value]);
      const valid = choices.filter((row) => row.every(isShort));
      const occurrences = new Map<string, number>();
      for (const row of valid)
        for (const key of new Set(row.map(valueKey)))
          occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
      if (occurrences.size <= 12 && [...occurrences.values()].some((n) => n >= 2))
        choice = { ...base, kind: "choice", multiSelect, choices: [...occurrences.keys()] };
    }
    const chosen = early ?? (choice && fitsEnough(choice) ? choice : undefined) ?? base;
    const known =
      (fitted as { kind: ColumnKind; cells: Set<KindCell> } | null)?.kind === chosen
        ? (fitted as unknown as { cells: Set<KindCell> }).cells
        : null;
    for (const cell of cells) {
      cell.fits = known ? known.has(cell) : cellFits(chosen, cell.source, cell.value);
      const p = splitOf.get(cell);
      if (cell.fits && chosen.multiSelect && p) cell.parts = p;
      if (cell.fits && chosen.kind === "tags") cell.parts = cell.value.split(/\s+/);
    }
    if (chosen.kind === "money") {
      chosen.currencies = [
        ...new Set(
          cells.flatMap((c) => {
            const money = moneyParts(c.value);
            // A fitting cell's figure is read already (speed: not every style again).
            return money && (c.fits || anyNumber(money.number)) ? [money.currency] : [];
          }),
        ),
      ];
      chosen.mixedCurrencies = chosen.currencies.length > 1;
    }
    const count = cells.filter((c) => c.fits).length;
    chosen.why =
      chosen.kind === "text"
        ? filled.length < 3
          ? "Fewer than 3 filled cells"
          : "No other kind fits 80% of filled cells"
        : `${count} of ${filled.length} cells are ${names[chosen.kind]}`;
    return chosen;
  });
}

/** Twelve palette slots. Sorted words take the next free slot, wrapping after slot 11. */
export function choiceTones(column: ColumnKind): { key: string; tone: number }[] {
  if (column.kind !== "choice") return [];
  const keys = columnValues(column)
    .filter((v) => column.choices.includes(v.key))
    .map((v) => v.key)
    .sort();
  const used = new Set<number>();
  return keys.map((key) => {
    let hash = 2166136261;
    for (const letter of key)
      if (/\p{L}/u.test(letter))
        hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16777619) >>> 0;
    let tone = hash % 12;
    while (used.has(tone)) tone = (tone + 1) % 12;
    used.add(tone);
    return { key, tone };
  });
}
