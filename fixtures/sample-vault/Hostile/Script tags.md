---
id: hs1jkl
tags: [test]
---

# Script tags

Every item below must render harmless.

<script>alert("script tag")</script>

<img src="x" onerror="alert('onerror')">

<a href="javascript:alert('js link')">A javascript link in HTML</a>

[A javascript link in markdown](javascript:alert('md'))

[A data link](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)

<iframe src="https://example.com"></iframe>

<style>body { display: none; }</style>

<div onclick="alert('click')" style="position:fixed;inset:0">A div with an onclick</div>

![A remote image](https://example.com/tracker.png)

<img src="https://example.com/pixel.gif">

<link rel="stylesheet" href="https://example.com/evil.css">

[<b>bold</b> link text with <img src=x onerror=alert(1)>](World%20models.md)

> [!note] <img src=x onerror=alert('callout')>
> A callout whose title carries HTML.

```mermaid
flowchart LR
  A["<img src=x onerror=alert('mermaid')>"] --> B
  click A "javascript:alert('mermaid click')"
```

$\href{javascript:alert('katex')}{click me}$

The hostile SVG, embedded: ![[hostile.svg]]
