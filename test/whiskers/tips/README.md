# Tips

Whiskers' checks that a control says what it does.

- `icons.test.ts`: every button drawn as an icon alone in the note (a block's handle and +, a list's fold arrow, a table's handles, sort arrows and magnifier, a picture's resize handle) and in the find bar carries the page's own tip (`apps/web/src/tooltip.ts`), and the tip is drawn after the pointer rests; the browser's `title` is not drawn for buttons in the editor (a bug found by the user, 22 November 2026: "the tooltip of the icons do not show when hover cursor on it").
