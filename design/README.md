# Design

How Pompom looks and speaks, with its mockups, its mascot and its agent characters.

<img alt="Pompom's moods: the same white hamster keeping you company, writing, reading, studying, curious, celebrating and more" src="mascot/moods.png">

## Ink and blue

One rule runs through every screen: **the user's words are in ink with solid lines; anything an agent wrote or suggests is in blue with dashed lines.** You can always tell which words are yours.

## Colours

| Name | Light | Dark | Used for |
| --- | --- | --- | --- |
| Ground | `#F2F3F5` | `#101216` | The page behind everything |
| Card | `#FFFFFF`, border `#D9DCE3` | `#181B21`, border `#2D323C` | Panels and cards |
| Ink | `#16181D` | `#E8E6E1` | The user's text, main buttons |
| Muted ink | `#3A4050`, `#4A5060` | `#B6BAC4`, `#9CA2AE` | Secondary text, labels |
| Agent blue | `#2F4FD0` | `#8FA4FF` | Agents' text, suggestions, dashed lines |
| Highlight | `#FFF1C2` | `#4D4018` | Search matches, highlights |

Dark is the same idea at night, not an inversion: a warm off-white ink on a deep blue-grey ground, with the blue lifted so it still reads.

## Type

| Typeface | Used for |
| --- | --- |
| Newsreader | Titles and notes |
| IBM Plex Sans | The interface |
| IBM Plex Mono | Small labels and keys |
| Songti SC | Chinese in a note on a Mac; Noto Serif CJK SC on Linux |
| The system's Chinese sans | Chinese in the interface and in tables |

A note's text is 18 px with room between the lines, in a column about 80 characters wide. Chinese is set at the same size as English, and emphasised Chinese stays upright, with dots under its characters.

## Controls

- Anything you press is at least 44 px tall.
- Pompom puts no emoji of its own in the interface. Files and folders have small line drawings, in a quiet ink.
- An underline means a link.
- Diagrams are drawn in Pompom's own colours and follow light and dark.

## Words on screen

A control says what it does in everyday words. Before any wording reaches a screen, ask: **would someone who has never read our docs know what this does?**

The words on the left are ones we use among ourselves. `test/plain-words.test.ts` reads this table and fails when one of them appears on a screen.

| Not on screen | Say instead |
| --- | --- |
| way in, ways in | show on the graph |
| put-back | the restored text |
| let go | discard |
| matches in this note | show the places in this note |
| keep private | save privately |
| keep when checked | save when checked |
| keep in the day | leave it here only |
| file my days | suggest where it belongs |
| filing | showing today's writing in the notes it belongs to |
| checkpoint | say when (since 5 Nov, 14:02), or a saved version |
| burst | a group of saves made close together |
| grant | access |
| token | access |
| opened files | files outside the vault |
| peek | preview |
| at rest | reading |
| tidy the map, tidied | rearrange the graph, rearranged |
| the map, a map, today's map | the graph, a graph |
| the box | the filter |
| Pompom reaches | Pompom can open |
| optional piece | optional feature |
| public, public note | name only the exception: "not private", "no longer private", or just "notes" |
| upcoming | Coming up, for later today; Later, for the days after |

## Mockups

Drawn before the app, with sample content, to settle layout, type and tone. The app has moved on in places.

| Picture | Shows |
| --- | --- |
| [`1-today.png`](mockups/1-today.png) | Today: the day's note, with what needs you beside it |
| [`2-note.png`](mockups/2-note.png) | A note, with its links and related notes beside it |
| [`3-graph.png`](mockups/3-graph.png) | The graph: notes grouped by topic |
| [`4-ask.png`](mockups/4-ask.png) | Ask: an answer that names the notes it came from |
| [`5-search.png`](mockups/5-search.png) | Search: results as you type |
| [`6-agents.png`](mockups/6-agents.png), [`7-character-sheet.png`](mockups/7-character-sheet.png) | Agents with characters of their own: an idea for later, not in the app |
| [`8-mascot.png`](mockups/8-mascot.png) | The mascot at several sizes |

The other pictures in `mockups/` each show one feature in detail, and `mockups/source/` holds the pages they were made from. To take pictures of the app itself, see [`screens/`](screens/README.md).

## Pompom and friends

Pompom is a white hamster with a sunflower seed, beside the name in the top bar. Its mood follows what you are doing: writing as you type, studying when a note holds maths or code, celebrating when every task is done. Only the eyes, the mouth, the paws and a small mark beside the head change. Plain rules in your browser choose the mood; no model is asked and nothing is sent.

The app draws eighteen moods, three more than the sheet at the top, in [`Mascot.tsx`](../apps/web/src/mascot/Mascot.tsx). You can meet them all, and download them, at [withpompom.com/mascot](https://withpompom.com/mascot).

<img alt="Pompom beside the agent characters: a blue owl, an orange fox, a green hare, a purple wren, and two more looks for the owl" src="avatars/avatars.png">

The characters in `avatars/` are for agents: Folio the owl, a librarian; Gloss the fox, a researcher; Leaf the hare, a gardener; and a wren for a guest. They are not in the app yet.

## Licence

The hamster, the avatars and the mockups are under [CC BY 4.0](LICENSE); credit them as "Pompom's hamster (or avatars, or mockups), © 2026 Robonaissance, CC BY 4.0". The rest of this folder is under [MIT](../LICENSE) with the code. The name Pompom and the hamster identify this project, so a fork uses its own.
