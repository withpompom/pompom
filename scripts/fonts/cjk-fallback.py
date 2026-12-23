# Makes Pompom CJK, the bundled Chinese fallback for a Linux machine with no CJK font of its own
# (docs/decisions.md, a-zh-system-font, 25 November 2026): Noto Sans SC (SIL Open Font License
# 1.1, Google and Adobe), cut to the GB2312 characters (levels 1 and 2) and CJK punctuation and
# full-width forms, one woff2 file a weight, regular (400) and bold (700). It writes the files to
# apps/web/src/fonts/cjk/ and their @font-face rules to apps/web/src/cjk-font.css. One file a
# weight, not parts: the server is this computer, so the whole cut loads in a moment, and the
# GB2312 characters scattered through the Han block would need a long unicode-range for each part.
#
#   python3 scripts/fonts/cjk-fallback.py <folder with NotoSansSC-Regular.otf and NotoSansSC-Bold.otf>
#
# Needs fontTools with brotli (pip install fonttools brotli). The .otf files come from
# https://github.com/notofonts/noto-cjk (Sans/SubsetOTF/SC). Run it again only when the cut changes.
import os, sys
from fontTools.ttLib import TTFont
from fontTools import subset

src = sys.argv[1]
root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
out = os.path.join(root, "apps/web/src/fonts/cjk")
os.makedirs(out, exist_ok=True)

def gb(lo, hi):
    s = []
    for a in range(lo, hi + 1):
        for b in range(0xA1, 0xFF):
            try:
                s.append(ord(bytes([a, b]).decode("gb2312")))
            except UnicodeDecodeError:
                pass
    return s

punct = list(range(0x3000, 0x3040)) + list(range(0xFF00, 0xFFF0))
level1, level2 = gb(0xB0, 0xD7), gb(0xD8, 0xF7)
groups = [punct + level1 + level2]
# Only what the cut holds: no half-width katakana or Hangul, no Han past GB2312's last (Claude review).
RANGE = "U+3000-303F, U+4E00-9FA5, U+FF01-FF5E, U+FFE0-FFE6"

css = [
    "/* Pompom CJK: the bundled Chinese fallback for a Linux machine with no CJK font of its own",
    "   (docs/decisions.md, a-zh-system-font). Noto Sans SC (SIL Open Font License 1.1, Google and",
    "   Adobe; fonts/cjk/OFL.txt), cut to GB2312 and CJK punctuation, limited to them by",
    "   unicode-range. Last of the Chinese fonts in each stack: a Mac, Windows or a Linux",
    "   machine with Noto Sans CJK SC draws every character before it, so never",
    "   loads it. Made by scripts/fonts/cjk-fallback.py; do not edit by hand. */",
]
total = 0
for weight, name in ((400, "NotoSansSC-Regular"), (700, "NotoSansSC-Bold")):
    path = os.path.join(src, f"{name}.otf")
    cmap = set(TTFont(path).getBestCmap().keys())
    for i, group in enumerate(groups):
        cps = [c for c in group if c in cmap]
        font = TTFont(path)
        opts = subset.Options()
        opts.flavor = "woff2"
        opts.layout_features = ["*"]
        opts.name_IDs = ["*"]
        opts.notdef_outline = True
        sub = subset.Subsetter(opts)
        sub.populate(unicodes=cps)
        sub.subset(font)
        file = f"pompom-cjk-{weight}.woff2"
        font.flavor = "woff2"
        font.save(os.path.join(out, file))
        total += os.path.getsize(os.path.join(out, file))
        css += [
            "",
            "@font-face {",
            '  font-family: "Pompom CJK";',
            "  font-style: normal;",
            "  font-display: swap;",
            f"  font-weight: {weight};",
            f'  src: url("./fonts/cjk/{file}") format("woff2");',
            f"  unicode-range: {RANGE};",
            "}",
        ]
open(os.path.join(root, "apps/web/src/cjk-font.css"), "w").write("\n".join(css) + "\n")
print(f"2 files, {total} bytes")
