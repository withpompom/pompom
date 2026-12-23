import { expect, test } from "vitest";
import { columnKinds } from "./kinds.ts";
import { columnValues, matchValues, valueMatches } from "./values.ts";

const read = (values: string[]) =>
  present(columnKinds({ header: ["Name", "Choice"], body: values.map((v) => ["x", v]) })[1]);
test("most used first, ties first seen, no case or edge spaces", () => {
  expect(columnValues(read(["Blue", " red ", "RED", "Green", "blue", "red", ""]))).toEqual([
    { value: "red", key: "red", count: 3 },
    { value: "Blue", key: "blue", count: 2 },
    { value: "Green", key: "green", count: 1 },
  ]);
});
test("multi-select counts cells once per value; names stay whole", () => {
  expect(
    columnValues(read(["Red, Blue, Red", "Blue, Green", "Green, Red"])).map((v) => [
      v.key,
      v.count,
    ]),
  ).toEqual([
    ["red", 2],
    ["blue", 2],
    ["green", 2],
  ]);
  expect(columnValues(read(["Smith, John", "Smith, John", "Jones, Sam"]))[0]?.value).toBe(
    "Smith, John",
  );
  expect(columnValues(read(["#one #two", "#two", "#one"])).map((v) => v.key)).toEqual([
    "#one",
    "#two",
  ]);
});

test("typed letters find the start of a value or of its words, without case; Pinyin by its start", () => {
  expect(valueMatches("In progress", "")).toBe(true);
  expect(valueMatches("In progress", "in")).toBe(true);
  expect(valueMatches("In progress", " PROG")).toBe(true);
  expect(valueMatches("In progress", "gress")).toBe(false);
  expect(valueMatches("Follow-up", "up")).toBe(true);
  expect(valueMatches("进行中", "jx", ["jinxingzhong", "jxz"])).toBe(true);
  expect(valueMatches("进行中", "jinx", ["jinxingzhong", "jxz"])).toBe(true);
  expect(valueMatches("进行中", "xing", ["jinxingzhong", "jxz"])).toBe(false);
  // Letters with other signs are never read as Pinyin.
  expect(valueMatches("进行中", "jx1", ["jinxingzhong", "jxz"])).toBe(false);
  const values = [
    { value: "Done", pinyin: [] },
    { value: "Doing", pinyin: [] },
    { value: "Blocked", pinyin: [] },
  ];
  expect(matchValues(values, "do").map((v) => v.value)).toEqual(["Done", "Doing"]);
});

function present<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value as NonNullable<T>;
}
