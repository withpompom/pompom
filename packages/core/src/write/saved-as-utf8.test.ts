import { describe, expect, it } from "vitest";
import { savedAsUtf8 } from "./saved-as-utf8.ts";

const be = (t: string) => Buffer.from(t, "utf16le").swap16();

describe("whether a note is saved as UTF-8", () => {
  it.each([
    ["nothing", Buffer.alloc(0)],
    ["English", Buffer.from("# Launch\n\nA day.\n")],
    ["Chinese", Buffer.from("# 发布\n\n今天。\n")],
    ["a mark at its start", Buffer.from("\uFEFF# Launch\n")],
    ["its mark, then words with empty bytes", Buffer.from("\uFEFFA\0B\0\n")],
    ["one empty byte in a note", Buffer.from("# Launch\n\nA\0 day.\n")],
    [
      "a run of empty bytes in a longer note",
      Buffer.from(`# Launch\n\n${"\0".repeat(20)}${"words ".repeat(20)}`),
    ],
    ["a note a crash left empty bytes after", Buffer.from(`# Launch\n${"\0".repeat(1000)}`)],
    ["nothing but empty bytes", Buffer.alloc(4096)],
    ["a list set in with tabs, and one empty byte", Buffer.from(`${"\t- one\n".repeat(9)}\0`)],
    [
      "cells set apart by tabs, and one empty byte",
      Buffer.from(`${"a\tb\tc\td\n".repeat(500)}\0x`),
    ],
    [
      "words with a hole a crash left in them",
      Buffer.from(`${"words ".repeat(700)}${"\0".repeat(4096)}${"words ".repeat(700)}\n`),
    ],
    ["words, a run of empty bytes and a line break", Buffer.from(`A day.${"\0".repeat(99)}\n`)],
  ])("yes: %s", (_, bytes) => expect(savedAsUtf8(bytes)).toBe(true));

  it.each([
    ["UTF-16 with its mark", Buffer.from("\uFEFF# Launch\n", "utf16le")],
    ["UTF-16 without one, English only", Buffer.from("# Launch\n\nA day.\n", "utf16le")],
    ["the other byte order", be("# Launch\r\n\r\nA day.\r\n")],
    ["one letter of it", Buffer.from("A", "utf16le")],
    [
      "mostly English, with a Chinese word whose bytes are all plain",
      Buffer.from("# Launch 一丁 day\n", "utf16le"),
    ],
    ["UTF-16 cut in the middle of a letter", Buffer.from("# Launch\n", "utf16le").subarray(0, -1)],
    ["UTF-32", Buffer.from([..."# Launch\n"].flatMap((c) => [c.charCodeAt(0), 0, 0, 0]))],
    [
      "UTF-16 with a hole in it",
      Buffer.concat([
        Buffer.from("# Launch\n", "utf16le"),
        Buffer.alloc(4096),
        Buffer.from("A day.\n", "utf16le"),
      ]),
    ],
    ...[
      ["Thai", "วันนี้เราคุยกันเรื่องแผนงาน"],
      ["Burmese", "မြန်မာစာသည်မြန်မာနိုင်ငံ"],
    ].flatMap(([name, words]): [string, Buffer][] => [
      [
        `${name} with no space in 200 letters, in UTF-16`,
        Buffer.from(`${(words as string).repeat(12)}\n`, "utf16le"),
      ],
      [`${name} so, in the other byte order`, be(`${(words as string).repeat(12)}\n`)],
    ]),
    [
      "a long Thai paragraph in UTF-16, with a space now and then",
      Buffer.from(`${"วันนี้เราคุยกันเรื่องแผนงานและวันที่ ".repeat(40)}\n`, "utf16le"),
    ],
    ["Latin-1", Buffer.from("caf\u00e9\n", "latin1")],
    ...[
      ["Russian", "# Заметка\n\nСегодня мы говорили о проекте и о планах.\n"],
      ["Greek", "# Σημείωση\n\nΣήμερα μιλήσαμε για τα σχέδια.\n"],
      ["Hebrew", "# פתק\n\nהיום דיברנו על התוכניות.\n"],
      ["Arabic", "# ملاحظة\n\nتحدثنا اليوم عن المشروع والخطط.\n"],
      ["Hindi", "# टिप्पणी\n\nआज हमने योजना पर बात की।\n"],
      ["Thai", "# บันทึก\n\nวันนี้เราคุยกันเรื่องแผนงาน\n"],
    ].flatMap(([name, words]): [string, Buffer][] => [
      [`${name} in UTF-16`, Buffer.from(words as string, "utf16le")],
      [`${name} in the other byte order`, be(words as string)],
    ]),
  ])("no: %s", (_, bytes) => expect(savedAsUtf8(bytes)).toBe(false));
});
