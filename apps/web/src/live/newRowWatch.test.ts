import { expect, test } from "vitest";
import { newRowsGone, newRowsHeld, watchRows } from "./newRowWatch.ts";

// What closing the tab asks by (main.tsx): the words in + New row's fields are kept nowhere else.
test("counted while an editor is open on a note with words in a row not added, and not once that note is in the trash", () => {
  let typed = false;
  const end = watchRows({ typed: () => typed, show() {} });
  expect(newRowsHeld()).toBe(0);
  typed = true;
  expect(newRowsHeld()).toBe(1);
  const other = watchRows({ typed: () => true, show() {} });
  expect(newRowsHeld()).toBe(2);
  other();
  newRowsGone();
  expect(newRowsHeld()).toBe(0);
  end();
  // Another note opened since: its rows count again.
  const next = watchRows({ typed: () => true, show() {} });
  expect(newRowsHeld()).toBe(1);
  next();
  expect(newRowsHeld()).toBe(0);
});
