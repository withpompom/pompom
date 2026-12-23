import { expect, test } from "vitest";
import { columnKinds } from "./kinds.ts";
import { styledFigure, sumCells } from "./sum.ts";

const read = (values: string[], header = "Value") => {
  const column = present(columnKinds({ header: [header], body: values.map((v) => [v]) })[0]);
  return values.map((source) => ({ source, column }));
};
test("exact decimals with display rounding only", () => {
  const result = sumCells(read(["0.1", "0.2", "0"]));
  expect(result.sum).toBe("0.3");
  expect(result.average).toEqual({ numerator: "0.3", denominator: 3 });
  expect(result.display).toEqual({ sum: "0.30", average: "0.10" });
  expect(sumCells(read(["9007199254740993", "1", "-1"])).sum).toBe("9007199254740993");
  expect(sumCells(read(["1", "0", "0"])).display?.average).toBe("0.33");
  expect(sumCells(read(["-0.005", "-0.005", "-0.005"])).display?.sum).toBe("-0.02");
});
test("groups, decimal commas and non-fitting or empty cells", () => {
  expect(sumCells(read(["1 234,5", "2 345,6", "0,25"])).sum).toBe("3580.35");
  expect(sumCells(read(["1.234,5", "2.345,6", "0,25"])).sum).toBe("3580.35");
  const r = sumCells(read(["1,234.5", "2,345.6", "0.25", "1", "2", "bad"]));
  expect(r).toMatchObject({
    sum: "3583.35",
    count: 5,
    total: 6,
    excluded: 1,
    why: "Sum of 5 of 6 cells",
  });
});
test("mixed money gives count only, identifiers and percentages never summed", () => {
  const r = sumCells(read(["€1", "$2", "€3"]));
  expect(r).toMatchObject({ sum: null, average: null, count: 3, mixedCurrencies: true });
  expect(sumCells(read(["123", "234", "345"], "ID")).sum).toBeNull();
  expect(sumCells(read(["10%", "20%", "30%"])).sum).toBeNull();
  expect(sumCells(read(["€0.1", "EUR 0.2", "€0"])).sum).toBe("0.3");
  expect(sumCells([...read(["€1", "€2", "€3"]), ...read(["£1", "£2", "£3"])])).toMatchObject({
    sum: null,
    mixedCurrencies: true,
  });
  expect(sumCells([])).toMatchObject({ sum: null, count: 0, total: 0 });
});

test("only the inferred style is summed, even when another style is a valid number", () => {
  const r = sumCells(read(["1,234.5", "2,345.6", "0.25", "1", "2", "1.234,56"]));
  expect(r).toMatchObject({ sum: "3583.35", count: 5, excluded: 1 });
  const money = read(["€1", "$2", "€3"]);
  expect(sumCells(money.slice(0, 1))).toMatchObject({ sum: null, mixedCurrencies: true, count: 1 });
  expect(sumCells(read(["0.0000000000000000001", "0.0000000000000000002", "0"])).sum).toBe(
    "0.0000000000000000003",
  );
});

test("the first counted cell and the most decimals, for writing a sum exactly", () => {
  const cells = read(["", "€0.004", "€0.004", "€1", "€2"]);
  const r = sumCells(cells);
  expect(r).toMatchObject({ first: 1, scale: 3, sum: "3.008", count: 4 });
  expect(sumCells(read(["1", "2", "4"]))).toMatchObject({ scale: 0, sum: "7" });
  expect(sumCells([])).toMatchObject({ first: -1, scale: 0 });
  // Decimals as written: "12.50" keeps its two.
  expect(sumCells(read(["€12.50", "€3.00", "€1"]))).toMatchObject({ scale: 2, sum: "16.5" });
  expect(sumCells(read(["1.234,50", "2,00", "3"]))).toMatchObject({ scale: 2 });
});

test("a sum written in the column's own style", () => {
  expect(styledFigure("1234567.50", { decimal: ".", group: "," })).toBe("1,234,567.50");
  expect(styledFigure("-1234.5", { decimal: ",", group: "." })).toBe("-1.234,5");
  expect(styledFigure("999", { decimal: ".", group: " " })).toBe("999");
  expect(styledFigure("1000", { decimal: ",", group: " " })).toBe("1 000");
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}
