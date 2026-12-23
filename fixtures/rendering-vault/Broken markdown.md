---
id: rv04bm
tags: [test
---

# Broken markdown

Text written in a hurry, or pasted from somewhere that half spoke markdown. The note above has a broken tag list in its properties on purpose.

Some **bold that never closes, and some *italic that ends **in the wrong place*.

A _mix of underscores and *stars_ that do not pair*, and `code that never closes.

## Half a table

| Name | Value | Notes
| --- | ---
| one | 1 | extra | cells | here |
| two
three | 3 |

Another table with no separator row:

| a | b |
| c | d |

## Stray HTML

<div class="callout-from-somewhere-else" style="color: red; width: 2000px">A div with an inline style and a width, pasted in.

<span>A span that never closes

<b>bold in tags</b>, <i>italic in tags</i>, <font color="blue">an old font tag</font>, <center>centred</center>

<table><tr><td>an HTML table cell</td><td>another, with no closing tags

<details><summary>Click to open</summary>
Inside the details.
</details>

<!-- a comment that is never closed

## A heading after the comment

### Headings with no space
####Not a heading
#also not a heading, but maybe a tag

* list
  1. mixed
- with
    + three markers
	- and a tab

> quote
continued lazily
> > nested quote, never closed

[a link with no target]
[a link](
![an image with no file]()
[[an unclosed wikilink
[[Missing note that does not exist]]

## An unclosed fence

```python
def never_closed():
    return "this fence runs to the end of the note"

# Everything below is inside the fence

| not | a | table |

**not bold**
