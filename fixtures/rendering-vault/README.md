---
id: rv00rd
tags: [reference]
---

# Rendering test set

Notes written for the repository to show how Pompom draws untidy, real-shaped writing. None of them is copied from anyone's own notes. They are kept apart from the sample vault, so its inventory, search ranking and Ask tests do not move. `pnpm screens` lays this folder over a copy of the sample vault: `Daily/`, `Private/` and `Attachments/` go to the same folders there, everything else into `Rendering/`.

| Note | What it tests |
| --- | --- |
| [[Long essay]] | A long read: headings from h1 to h6, footnotes, quotes, lists, a rule |
| [[Daily/2026-10-09]] | A scrappy daily note: tasks with times, a `!` mark, half sentences, a link to a heading |
| [[Pasted web page]] | A hasty paste from a site: stray blank lines, headings that jump, a very tall picture, no-break spaces, smart quotes, a picture from the web |
| [[Broken markdown]] | Unclosed fences, half tables, mismatched emphasis, stray HTML |
| [[Wide table]] | Twelve columns with long cells |
| [[Code in many languages]] | TypeScript, Python, Rust, shell, JSON, and a 200-character line |
| [[Maths]] | Inline and display maths, a long equation, an aligned block |
| [[Diagram]] | A Mermaid flowchart and a sequence diagram |
| [[Nested callouts]] | Callouts three deep, folded ones, callouts holding code and tables |
| [[Embeds of all kinds]] | A note, a heading, a private note, a missing picture, a small and a tall picture |
| [[中文笔记]] | Chinese only: paragraphs, a list, a table, heavy punctuation |
| [[Mixed 中英 with code]] | Chinese and English in one line, with digits and code spans |
| [[Long words and addresses]] | Very long words, hashes, file paths and URLs that cannot break at a space |
| [[Rendering secret]] | In `Private/`: the note embedded by the embeds note |
| [[Setext headings]] | Headings underlined with `===` or `-` on the next line, one under a sentence that ends with a colon (from the user's own note), then a list |
| [[Grasp success by chunk length]] | A PDF kept as a note by the real reader (`scripts/rendering-pdf-note.ts`): its first page's picture, the excerpt, the link with 24 pages, and the pages in folds, in Chinese, English and mixed lines |
| [[Look-alike blocks]] | Repeated paragraphs, identical beginnings, a changed ending, code of punctuation only, swapped link targets, empty labels |

The pictures in `Attachments/` (`rendering-small.png`, `rendering-tall.png`) were drawn by a script for this set; the PDF and its page picture were made by `scripts/rendering-pdf-note.ts`.
