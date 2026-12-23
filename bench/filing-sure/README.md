# The sure-suggestions bench

When you write in today's note, Pompom can suggest the notes a passage belongs in. Some suggestions are marked sure. This bench measures how often a sure suggestion is right. It calls no model, and it uses only made-up notes.

## Run it

```sh
# 20 examples, to see that it works
pnpm bench:filing-sure --cases bench/filing-sure/examples.json --small

# The full set
pnpm bench:filing-sure
```

Add `--json <new file>` to keep the report, with each suggestion and the reason for it. An existing file is never overwritten.

The command exits with 0 even when a kind misses its bar, so read the table. A line starting `No measurement:` means nothing was measured.

## What it measures

Suggestions fall into nine groups: what the suggestion rests on (a link, a tag or a name) in each kind of passage (English, Chinese or mixed).

| Rests on | At least this share must be right | Fewest suggestions that can show it |
| --- | --- | --- |
| A link | 95% | 52 |
| A tag or a name | 90% | 25 |

The bar is held against the low end of the likely range (a 90% Wilson interval), not the share seen, so a lucky small sample does not pass. A group with too few suggestions counts as missed.

The report also counts passages that belong nowhere and still got a sure suggestion.

## The test sets

There are two sets of 1,500 passages, written to read like daily notes, in English, Chinese and a mix of both. Some belong in no note at all. AI agents wrote them and labelled them.

| File | What it holds |
| --- | --- |
| `cases.json` | The finished first set: each passage and the notes it belongs in |
| `to-label*.json` | The passages as the labellers saw them |
| `labels-1*.json`, `labels-2*.json` | Two sets of labels, made separately |
| `agreed.json`, `to-settle.json`, `settled.json` | Where the two agreed, where they did not, and how each difference was settled |
| `examples.json` | The 20 examples, never part of a result |
| `set2/` | The second set, in the same files |

A passage belongs in a note when it adds a fact, an observation, a question or a next step about that note's own subject, where the writer would look for it later. A shared word, link or tag is not enough.

## If you change how suggestions work

Both sets have now been used, so a good result on them does not prove a change works on new notes. That needs a fresh set, labelled before it is measured.

Run the bench's own tests with `pnpm exec vitest run test/filing-sure.test.ts`.
