#!/usr/bin/env python3
"""The agent avatars, drawn in the mascot's style (design/mascot/pompom.svg) but each with its own
animal's shape, so it is known by its outline alone: soft fur colours, an outline a shade darker
than the fur, big glossy eyes with two lights, pink cheeks and a faint shadow underfoot.

Folio is an owl (ear tufts, face disc, folded wings, talons, round glasses); Gloss a fox (pointed
ears, a narrow muzzle with white cheek ruffs, a sitting body and a big white-tipped tail); Leaf a
hare (long ears, a sitting body, long hind feet, a cotton tail, a leaf); the guest a wren, seen
from the side (a round body, a pointed beak, the tail cocked up).

Run: python3 design/avatars/make.py, which rewrites the SVGs beside it."""

from pathlib import Path

OUT = Path(__file__).parent
SHADOW = '<ellipse cx="80" cy="171" rx="48" ry="5" fill="#16181D" fill-opacity=".08"/>'


def svg(name: str, parts: list[str]) -> str:
    text = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-8 -16 176 196">\n' + "\n".join(parts) + "\n</svg>\n"
    # Clip ids of its own, so several avatars on one page never share one.
    return text.replace("CLIP", f"av-{name}")


def eye(x, y, c, rx=9, ry=10.5):
    return [
        f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}" fill="{c["eye"]}"/>',
        f'<circle cx="{x + rx * .35:.1f}" cy="{y - ry * .42:.1f}" r="{rx * .38:.1f}" fill="#FFFFFF"/>',
        f'<circle cx="{x - rx * .35:.1f}" cy="{y + ry * .45:.1f}" r="{rx * .18:.1f}" fill="#FFFFFF" fill-opacity=".85"/>',
    ]


def cheek(x, y, c, rx=9, ry=5.5):
    return [f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}" fill="{c["blush"]}" fill-opacity="{c["blushOp"]}"/>']


def shape(d, fill, line, width=2):
    return f'<path d="{d}" fill="{fill}" stroke="{line}" stroke-width="{width}" stroke-linejoin="round" stroke-linecap="round"/>'


def clipped(key, d, inside):
    return [f'<defs><clipPath id="CLIP-{key}"><path d="{d}"/></clipPath></defs>', f'<g clip-path="url(#CLIP-{key})">', *inside, "</g>"]


# ---- Folio, the owl --------------------------------------------------------------------------

def owl(c):
    body = ("M28 42Q80 26 132 42C146 68 150 104 142 132C134 158 110 170 80 170C50 170 26 158 18 132"
            "C10 104 14 68 28 42Z")
    parts = [SHADOW]
    # Ear tufts, behind the head.
    parts += [shape("M30 50L18 2Q46 16 60 34Z", c["fur"], c["line"]), shape("M130 50L142 2Q114 16 100 34Z", c["fur"], c["line"])]
    parts += [f'<path d="{body}" fill="{c["fur"]}"/>']
    parts += clipped("body", body, [
        # The breast, pale, with rows of small feathers.
        f'<ellipse cx="80" cy="140" rx="42" ry="40" fill="{c["belly"]}"/>',
        f'<path d="M62 124q4 5 8 0q4 5 8 0M82 124q4 5 8 0q4 5 8 0M54 138q4 5 8 0q4 5 8 0q4 5 8 0M86 138q4 5 8 0q4 5 8 0q4 5 8 0M64 152q4 5 8 0q4 5 8 0q4 5 8 0q4 5 8 0" fill="none" stroke="{c["mark"]}" stroke-width="1.5" stroke-linecap="round"/>',
    ])
    parts += [f'<path d="{body}" fill="none" stroke="{c["line"]}" stroke-width="2"/>']
    # The face disc: two rounds meeting at the beak.
    parts += [f'<path d="M80 98C70 108 34 110 30 80C27 56 46 46 62 48C70 49 76 52 80 58C84 52 90 49 98 48C114 46 133 56 130 80C126 110 90 108 80 98Z" fill="{c["face"]}" stroke="{c["faceLine"]}" stroke-width="1.6"/>']
    # Folded wings over the sides.
    parts += [shape("M24 86C8 106 10 146 40 162C34 136 34 110 42 92Z", c["wing"], c["line"]),
              shape("M136 86C152 106 150 146 120 162C126 136 126 110 118 92Z", c["wing"], c["line"]),
              f'<path d="M22 112q8 2 14-2M24 128q8 2 14-2M124 110q6 4 14 2M122 126q6 4 14 2" fill="none" stroke="{c["line"]}" stroke-width="1.3" stroke-linecap="round" stroke-opacity=".55"/>']
    parts += eye(58, 78, c, 10, 11) + eye(102, 78, c, 10, 11)
    parts += [f'<circle cx="58" cy="78" r="16.5" fill="none" stroke="{c["frame"]}" stroke-width="2.6"/>',
              f'<circle cx="102" cy="78" r="16.5" fill="none" stroke="{c["frame"]}" stroke-width="2.6"/>',
              f'<path d="M74.5 76Q80 72 85.5 76" fill="none" stroke="{c["frame"]}" stroke-width="2.6" stroke-linecap="round"/>']
    parts += cheek(36, 100, c, 7, 4.5) + cheek(124, 100, c, 7, 4.5)
    parts += [shape("M73 91L80 88L87 91L80 104Z", c["beak"], c["beakLine"], 1.3)]
    # Talons.
    for x in (64, 96):
        parts += [f'<path d="M{x - 8} 166q2-7 4 0M{x - 2} 167q2-8 4 0M{x + 4} 166q2-7 4 0" fill="{c["foot"]}" stroke="{c["footLine"]}" stroke-width="1.6" stroke-linejoin="round"/>']
    return parts


FOLIO = dict(fur="#5B77E6", line="#2F4FD0", wing="#4864DA", belly="#EEF2FE", mark="#8FA2EE", face="#EEF2FE",
             faceLine="#9FB0F0", eye="#16181D", frame="#1E2340", blush="#F7B8C8", blushOp=".75",
             beak="#F2A541", beakLine="#D98A2B", foot="#F6B85C", footLine="#D98A2B")
WOODCUT = dict(FOLIO, fur="#4B4D55", line="#1C1D22", wing="#3A3C44", belly="#F4F1EA", mark="#8C8E96", face="#F4F1EA",
               faceLine="#9C9A94", frame="#16181D", blush="#E8B9C2", blushOp=".5", beak="#C9C2B4",
               beakLine="#6F6A60", foot="#C9C2B4", footLine="#6F6A60")
GILDED = dict(FOLIO, fur="#2C3D86", line="#1A2558", wing="#24346F", belly="#FFF6DC", mark="#D9A92E", face="#FFF6DC",
              faceLine="#E2B33C", frame="#C9971F", blush="#F4B6C2", blushOp=".6", beak="#E2B33C",
              beakLine="#B8871A", foot="#E2B33C", footLine="#B8871A")


# ---- Gloss, the fox --------------------------------------------------------------------------

def fox(c):
    head = ("M80 22C102 22 120 34 128 50L150 66L130 74C120 92 100 106 80 108C60 106 40 92 30 74L10 66L32 50"
            "C40 34 58 22 80 22Z")
    body = "M56 98C40 116 38 150 46 168L114 168C122 150 120 116 104 98Z"
    parts = [SHADOW]
    # The tail, curled round at the right side.
    parts += [shape("M108 168C150 172 170 134 154 98C148 120 134 134 112 140Z", c["fur"], c["line"]),
              f'<path d="M154 98C152 112 146 124 138 132C152 130 162 120 163 110C162 105 158 101 154 98Z" fill="{c["white"]}"/>']
    parts += [f'<path d="{body}" fill="{c["fur"]}"/>']
    parts += clipped("body", body, [f'<path d="M66 98C60 122 66 146 80 160C94 146 100 122 94 98Z" fill="{c["white"]}"/>',
                                    f'<path d="M40 148L66 148L66 170L40 170ZM94 148L120 148L120 170L94 170Z" fill="{c["sock"]}"/>'])
    parts += [f'<path d="{body}" fill="none" stroke="{c["line"]}" stroke-width="2"/>',
              f'<path d="M66 150V166M94 150V166" stroke="{c["line"]}" stroke-width="1.6" stroke-linecap="round"/>']
    # Ears, behind the head.
    parts += [shape("M34 54L28 -8Q56 8 70 28Z", c["fur"], c["line"]), shape("M126 54L132 -8Q104 8 90 28Z", c["fur"], c["line"]),
              f'<path d="M37 40L34 6Q52 16 60 28Z" fill="{c["inner"]}"/>', f'<path d="M123 40L126 6Q108 16 100 28Z" fill="{c["inner"]}"/>']
    parts += [f'<path d="{head}" fill="{c["fur"]}"/>']
    parts += clipped("head", head, [
        # White cheek ruffs meeting under a narrow muzzle.
        f'<path d="M6 66C24 62 46 64 60 72C70 78 76 86 80 92C84 86 90 78 100 72C114 64 136 62 154 66L154 112L6 112Z" fill="{c["white"]}"/>',
    ])
    parts += [f'<path d="{head}" fill="none" stroke="{c["line"]}" stroke-width="2"/>']
    parts += eye(62, 60, c, 8, 9.5) + eye(98, 60, c, 8, 9.5)
    parts += cheek(44, 78, c, 7, 4.5) + cheek(116, 78, c, 7, 4.5)
    parts += [f'<path d="M74.5 90Q80 88 85.5 90Q84.5 95 80 96.5Q75.5 95 74.5 90Z" fill="{c["nose"]}"/>',
              f'<path d="M80 96.5v2m0 0q-3.5 3.5-7 1M80 98.5q3.5 3.5 7 1" fill="none" stroke="{c["mouth"]}" stroke-width="1.5" stroke-linecap="round"/>']
    return parts


GLOSS = dict(fur="#EE9150", line="#B85F22", inner="#5C3A2C", white="#FFF7EF", sock="#6B4A3A", eye="#16181D",
             blush="#F6A7A0", blushOp=".6", nose="#2A2324", mouth="#8A4A3A")


# ---- Leaf, the hare --------------------------------------------------------------------------

def hare(c):
    body = "M52 92C28 108 24 150 40 168L120 168C136 150 132 108 108 92Z"
    parts = [SHADOW]
    # Long ears, behind the head.
    parts += [f'<ellipse cx="62" cy="14" rx="11" ry="28" fill="{c["fur"]}" stroke="{c["line"]}" stroke-width="2" transform="rotate(-10 62 30)"/>',
              f'<ellipse cx="98" cy="14" rx="11" ry="28" fill="{c["fur"]}" stroke="{c["line"]}" stroke-width="2" transform="rotate(10 98 30)"/>',
              f'<ellipse cx="62" cy="14" rx="5.5" ry="20" fill="{c["inner"]}" transform="rotate(-10 62 30)"/>',
              f'<ellipse cx="98" cy="14" rx="5.5" ry="20" fill="{c["inner"]}" transform="rotate(10 98 30)"/>']
    # A cotton tail peeping out at the side.
    parts += [shape("M122 150a11 11 0 1 1 14 -6a9 9 0 0 1 -14 6Z", c["tail"], c["line"], 1.8)]
    parts += [f'<path d="{body}" fill="{c["fur"]}"/>']
    parts += clipped("body", body, [f'<ellipse cx="80" cy="140" rx="30" ry="34" fill="{c["belly"]}"/>'])
    parts += [f'<path d="{body}" fill="none" stroke="{c["line"]}" stroke-width="2"/>']
    # Long hind feet.
    parts += [f'<ellipse cx="46" cy="166" rx="22" ry="6.5" fill="{c["foot"]}" stroke="{c["line"]}" stroke-width="1.8"/>',
              f'<ellipse cx="114" cy="166" rx="22" ry="6.5" fill="{c["foot"]}" stroke="{c["line"]}" stroke-width="1.8"/>']
    head = "M80 30C104 30 118 46 118 66C118 88 102 102 80 102C58 102 42 88 42 66C42 46 56 30 80 30Z"
    parts += [shape(head, c["fur"], c["line"])]
    parts += eye(65, 64, c, 7.5, 9) + eye(95, 64, c, 7.5, 9)
    parts += cheek(54, 82, c, 6.5, 4) + cheek(106, 82, c, 6.5, 4)
    parts += [f'<path d="M76 77Q80 75.5 84 77Q83.5 80.5 80 82Q76.5 80.5 76 77Z" fill="{c["nose"]}"/>',
              f'<path d="M80 82v2.5m0 0q-3.5 4-7.5 1.2m7.5-1.2q3.5 4 7.5 1.2" fill="none" stroke="{c["mouth"]}" stroke-width="1.6" stroke-linecap="round"/>',
              f'<path d="M77.5 86.5h5v4q-2.5 1-5 0z" fill="#FFFFFF" stroke="{c["line"]}" stroke-width=".9" stroke-opacity=".5"/>']
    # Front paws holding a leaf.
    parts += [shape("M80 140C68 138 62 126 66 112C78 116 84 128 80 140Z", c["leaf"], c["stem"], 1.5),
              f'<path d="M80 140L69 117" stroke="{c["stem"]}" stroke-width="1.1" stroke-linecap="round" stroke-opacity=".7"/>',
              f'<ellipse cx="71" cy="138" rx="6" ry="5" fill="{c["foot"]}" stroke="{c["line"]}" stroke-width="1.5"/>',
              f'<ellipse cx="89" cy="138" rx="6" ry="5" fill="{c["foot"]}" stroke="{c["line"]}" stroke-width="1.5"/>']
    return parts


LEAF = dict(fur="#74BF98", line="#2E8B62", inner="#F6C9D2", belly="#EEF8F2", tail="#FFFFFF", foot="#EEF8F2",
            eye="#16181D", blush="#F7B8C8", blushOp=".75", nose="#EE9BAB", mouth="#C9647C",
            stem="#2E7A56", leaf="#A8DD9A")


# ---- The guest, a wren -----------------------------------------------------------------------

def wren(c):
    parts = [SHADOW]
    # Legs, then the tail cocked up behind.
    parts += [f'<path d="M72 146L68 166M68 166l-7 2M68 166l5 2M94 146L96 166M96 166l-6 2M96 166l6 2" fill="none" stroke="{c["legs"]}" stroke-width="2.4" stroke-linecap="round"/>']
    parts += [shape("M114 98L128 30Q146 14 162 30L134 104Z", c["wing"], c["line"]),
              f'<path d="M132 44l20 2M130 58l15 3M128 72l12 3M126 86l9 3" stroke="{c["line"]}" stroke-width="1.4" stroke-linecap="round" stroke-opacity=".55"/>']
    body = "M82 52C116 52 140 76 140 106C140 136 116 156 84 156C52 156 28 136 28 104C28 74 50 52 82 52Z"
    parts += [f'<path d="{body}" fill="{c["fur"]}"/>']
    parts += clipped("body", body, [f'<ellipse cx="66" cy="138" rx="44" ry="30" fill="{c["belly"]}"/>'])
    parts += [f'<path d="{body}" fill="none" stroke="{c["line"]}" stroke-width="2"/>']
    # The wing, barred, and the pale stripe over the eye.
    parts += [shape("M92 92C122 90 140 112 132 136C114 140 96 128 90 110Z", c["wing"], c["line"], 1.8),
              f'<path d="M104 104l12 6M100 114l14 7M102 125l12 5" stroke="{c["belly"]}" stroke-width="1.6" stroke-linecap="round" stroke-opacity=".8"/>',
              f'<path d="M40 76Q64 62 98 72" fill="none" stroke="{c["belly"]}" stroke-width="4.5" stroke-linecap="round"/>']
    parts += eye(60, 90, c, 9, 10.5)
    parts += cheek(66, 112, c, 8, 5)
    parts += [shape("M33 92L6 99L33 104Z", c["beak"], c["beakLine"], 1.4)]
    return parts


GUEST = dict(fur="#9A80E2", line="#6B4BC4", wing="#7D5FD3", belly="#F2EEFD", eye="#16181D", blush="#F7B8C8",
             blushOp=".7", beak="#F2A541", beakLine="#D98A2B", legs="#D98A2B")


if __name__ == "__main__":
    for name, parts in {
        "folio": owl(FOLIO),
        "folio-woodcut": owl(WOODCUT),
        "folio-gilded": owl(GILDED),
        "gloss": fox(GLOSS),
        "leaf": hare(LEAF),
        "guest": wren(GUEST),
    }.items():
        (OUT / f"{name}.svg").write_text(svg(name, parts))
        print(f"{name}.svg")
