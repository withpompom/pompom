import { type ColumnKind, moneyParts, readNumber, shownValue } from "./kinds.ts";

export interface SumCell {
  source: string;
  column: ColumnKind;
  /** Optional already-read cellValue, for reference links with note-local definitions. */
  value?: string;
}
export interface CellSum {
  total: number;
  count: number;
  excluded: number;
  mixedCurrencies: boolean;
  /** Exact decimal, with no rounding or grouping. Null when no sum is meaningful. */
  sum: string | null;
  /** Exact rational average: numerator is a decimal, denominator is a cell count. */
  average: { numerator: string; denominator: number } | null;
  /** Rounded only here; decimal point, no grouping. Halfway values round away from zero. */
  display: { sum: string; average: string } | null;
  why: string;
  /** The most decimals any counted cell has, so a sum can be shown exactly (0 when none counted). */
  scale: number;
  /** The first cell counted, by its place in `cells` (-1 when none): whose style a sum is written in. */
  first: number;
}
const power = (n: number) => 10n ** BigInt(n);
function decimal(units: bigint, scale: number, fixed = false): string {
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, "0");
  if (!scale) return sign + digits;
  const whole = digits.slice(0, -scale);
  const fraction = fixed ? digits.slice(-scale) : digits.slice(-scale).replace(/0+$/, "");
  return sign + whole + (fraction ? `.${fraction}` : "");
}
function rounded(units: bigint, scale: number, divisor: number, places: number): string {
  const numerator = (units < 0n ? -units : units) * power(places);
  const denominator = power(scale) * BigInt(divisor);
  let result = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) result++;
  return decimal(units < 0n ? -result : result, places, true);
}

/** Selected cells may span columns; each is read only in its column's number style. */
export function sumCells(cells: readonly SumCell[], places = 2): CellSum {
  if (!Number.isInteger(places) || places < 0 || places > 100)
    throw new RangeError("Display places must be between 0 and 100");
  const numbers: string[] = [];
  const currencies = new Set<string>();
  let plain = false;
  let mixedCurrencies = false;
  let first = -1;
  /** The decimals as written ("12.50" has two, though it reads as 12.5). */
  let written = 0;
  for (const [i, cell] of cells.entries()) {
    const { column } = cell;
    if (!column.numberStyle || (column.kind !== "number" && column.kind !== "money")) continue;
    const value = cell.value ?? shownValue(cell.source);
    const money = column.kind === "money" ? moneyParts(value) : null;
    if (column.kind === "money" && !money) continue;
    const number = readNumber(money?.number ?? value, column.numberStyle);
    if (number === null) continue;
    numbers.push(number);
    if (first < 0) first = i;
    const text = (money?.number ?? value).trim();
    const mark = text.lastIndexOf(column.numberStyle.decimal);
    if (mark >= 0 && column.numberStyle.decimal !== column.numberStyle.group)
      written = Math.max(written, text.length - mark - 1);
    if (money) currencies.add(money.currency);
    else plain = true;
    mixedCurrencies ||= column.mixedCurrencies;
  }
  // Euros and plain numbers together are not one sum either (Claude review: €5 and 3 gave 8).
  mixedCurrencies ||= currencies.size > 1 || (currencies.size > 0 && plain);
  const count = numbers.length;
  const result: CellSum = {
    total: cells.length,
    count,
    excluded: cells.length - count,
    mixedCurrencies,
    sum: null,
    average: null,
    display: null,
    why: mixedCurrencies ? "Different currencies" : `Sum of ${count} of ${cells.length} cells`,
    scale: Math.max(written, ...numbers.map((n) => n.split(".")[1]?.length ?? 0)),
    first,
  };
  if (!count || mixedCurrencies) return result;
  const scale = Math.max(...numbers.map((n) => n.split(".")[1]?.length ?? 0));
  const units = numbers.reduce((total, n) => {
    const fraction = n.split(".")[1]?.length ?? 0;
    return total + BigInt(n.replace(".", "")) * power(scale - fraction);
  }, 0n);
  result.sum = decimal(units, scale);
  result.average = { numerator: result.sum, denominator: count };
  result.display = {
    sum: rounded(units, scale, 1, places),
    average: rounded(units, scale, count, places),
  };
  return result;
}

/**
 * A plain decimal ("-1234.5", from `CellSum.display`) written in a column's own style: its decimal
 * mark, and its thousands grouped by its group mark, as the table's line shows a sum.
 */
export function styledFigure(decimal: string, style: { decimal: string; group: string }): string {
  const negative = decimal.startsWith("-");
  const [whole = "", fraction] = (negative ? decimal.slice(1) : decimal).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, style.group);
  return `${negative ? "-" : ""}${grouped}${fraction !== undefined ? style.decimal + fraction : ""}`;
}
