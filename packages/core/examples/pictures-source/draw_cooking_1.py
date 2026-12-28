#!/usr/bin/env python3
"""cooking-1: a round sourdough loaf on a wooden board, one slice cut to show the open crumb.

Seen from above. Drawn for Pompom's example notes; no words, people or brands.
Writes cooking-1.svg beside this file.
"""
import math
import random
from pathlib import Path

W, H = 1600, 1000
rnd = random.Random(41)

o = []
o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">')
o.append(
    "<!-- A sourdough loaf on a board, one slice cut. Drawn for Pompom's example notes; "
    "no words, people or brands. Made by draw_cooking_1.py. -->"
)
o.append(
    """<defs>
  <radialGradient id="table" cx="0.42" cy="0.4" r="0.85">
    <stop offset="0" stop-color="#5f7378"/>
    <stop offset="1" stop-color="#47585f"/>
  </radialGradient>
  <linearGradient id="wood" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#c79d6f"/>
    <stop offset="0.5" stop-color="#cfa778"/>
    <stop offset="1" stop-color="#bf9465"/>
  </linearGradient>
  <radialGradient id="crust" cx="0.42" cy="0.4" r="0.62">
    <stop offset="0" stop-color="#cf9552"/>
    <stop offset="0.55" stop-color="#b9783d"/>
    <stop offset="1" stop-color="#8f552b"/>
  </radialGradient>
  <radialGradient id="flour" cx="0.45" cy="0.42" r="0.5">
    <stop offset="0" stop-color="#ecdcbd" stop-opacity="0.5"/>
    <stop offset="0.7" stop-color="#ecdcbd" stop-opacity="0.22"/>
    <stop offset="1" stop-color="#ecdcbd" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="blade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#c3c8cc"/>
    <stop offset="1" stop-color="#9aa2a8"/>
  </linearGradient>
  <clipPath id="loafclip"><path id="loafshape" d="M-232 0A232 226 0 0 1 150 -173L150 173A232 226 0 0 1 -232 0z"/></clipPath>
</defs>"""
)
o.append(f'<rect width="{W}" height="{H}" fill="url(#table)"/>')

# a linen cloth under the board's far corner, with two woven stripes
o.append('<g transform="translate(1210 250) rotate(14)">')
o.append('<rect x="-330" y="-300" width="700" height="560" rx="10" fill="#32434a" opacity="0.35" transform="translate(10 14)"/>')
o.append('<rect x="-330" y="-300" width="700" height="560" rx="10" fill="#c5bca8"/>')
o.append('<rect x="-330" y="150" width="700" height="16" fill="#7f97a3"/><rect x="-330" y="182" width="700" height="6" fill="#7f97a3"/>')
o.append('<path d="M-120 -300q30 280 -10 560M150 -300q-26 300 14 560" stroke="#afa590" stroke-width="5" fill="none" opacity="0.7"/>')
o.append("</g>")

# the board, with its grain, a handle and a hole to hang it by
o.append('<g transform="translate(760 520) rotate(-5)">')
board = "M-560 -250q0 -30 30 -30h880q30 0 30 30v140q0 22 22 26l120 20q26 6 26 34v20q0 28 -26 34l-120 20q-22 4 -22 26v140q0 30 -30 30h-880q-30 0 -30 -30z"
o.append(f'<path d="{board}" fill="#2f3f45" opacity="0.4" transform="translate(12 18)"/>')
o.append(f'<path d="{board}" fill="url(#wood)"/>')
grain = []
for k in range(24):
    y = -262 + k * 21 + rnd.uniform(-4, 4)
    a = rnd.uniform(-10, 10)
    grain.append(f"M-552 {y:.0f}q230 {a:.0f} 450 {a / 2:.0f}t446 {-a:.0f}")
o.append(f'<path d="{"".join(grain)}" stroke="#a97f52" stroke-width="2" fill="none" opacity="0.45"/>')
o.append('<path d="M-300 -90q60 -26 120 0q-60 26 -120 0zM60 150q70 -22 150 0q-80 22 -150 0z" stroke="#a97f52" stroke-width="2" fill="none" opacity="0.5"/>')
o.append('<circle cx="462" cy="-10" r="17" fill="#4d6066"/><circle cx="462" cy="-10" r="17" fill="none" stroke="#a97f52" stroke-width="3"/>')
o.append(f'<path d="{board}" fill="none" stroke="#b28a5e" stroke-width="3" opacity="0.7"/>')

# the loaf: round, one side cut straight, the cut face just in view
o.append('<g transform="translate(-200 -6)">')
o.append('<path d="M-232 0A232 226 0 0 1 150 -173q34 12 34 173t-34 173A232 226 0 0 1 -232 0z" fill="#5a4334" opacity="0.4" transform="translate(12 20)"/>')
# the cut face, seen at a slant: crumb inside a rim of crust
o.append('<path d="M150 -173q34 12 34 173t-34 173z" fill="#9a5d2f"/>')
o.append('<path d="M152 -158q22 14 22 158t-22 158z" fill="#e3cca2"/>')
for _ in range(16):
    yy = rnd.uniform(-135, 135)
    xx = 156 + rnd.uniform(0, 12) * (1 - abs(yy) / 170)
    o.append(f'<ellipse cx="{xx:.1f}" cy="{yy:.1f}" rx="{rnd.uniform(1.8, 4):.1f}" ry="{rnd.uniform(4, 11):.1f}" fill="#c4a274"/>')
o.append('<use href="#loafshape" fill="url(#crust)"/>')
o.append('<g clip-path="url(#loafclip)">')
o.append('<ellipse cx="-50" cy="-6" rx="212" ry="206" fill="url(#flour)"/>')
# rings of flour left by the proving basket
for r in range(48, 232, 23):
    o.append(f'<ellipse cx="-44" cy="-4" rx="{r}" ry="{r * 0.97:.0f}" fill="none" stroke="#eddfc2" stroke-width="7" opacity="{0.34 - r / 1100:.2f}"/>')
# the baker's cut: one long curved score that opened in the oven, with small leaf cuts beside it
o.append('<path d="M-150 96Q-70 -30 60 -128Q-20 -6 -118 118z" fill="#8a4f27"/>')
o.append('<path d="M-146 96Q-66 -26 56 -122Q-34 -22 -128 106z" fill="#d9a561"/>')
o.append('<path d="M-150 96Q-70 -30 60 -128" stroke="#6f3d1f" stroke-width="6" fill="none" stroke-linecap="round"/>')
for t in (0.2, 0.36, 0.52, 0.68, 0.84):
    x = -150 + 210 * t
    y = 96 - 224 * t - 26 * math.sin(math.pi * t)
    o.append(f'<path d="M{x + 30:.0f} {y + 26:.0f}q26 4 44 26" stroke="#7a4522" stroke-width="5" fill="none" stroke-linecap="round"/>')
    o.append(f'<path d="M{x - 28:.0f} {y - 22:.0f}q-28 -2 -46 -24" stroke="#7a4522" stroke-width="5" fill="none" stroke-linecap="round"/>')
# the darker edge where the crust caught the heat
o.append('<use href="#loafshape" fill="none" stroke="#7d4824" stroke-width="16" opacity="0.5"/>')
o.append("</g>")
o.append('<path d="M150 -173L150 173" stroke="#7d4824" stroke-width="5" stroke-linecap="round"/>')
o.append("</g>")

# the slice, lying flat: crust around an open crumb
o.append('<g transform="translate(238 60) rotate(17)">')
slice_path = "M-150 96L-150 -6C-150 -96 -84 -124 0 -124C84 -124 150 -96 150 -6L150 96Q150 108 138 108L-138 108Q-150 108 -150 96z"
o.append(f'<path d="{slice_path}" fill="#5a4334" opacity="0.4" transform="translate(10 16)"/>')
o.append(f'<path d="{slice_path}" fill="#9a5d2f"/>')
o.append('<path d="M-137 94L-137 -6C-137 -84 -78 -111 0 -111C78 -111 137 -84 137 -6L137 94Q137 97 134 97L-134 97Q-137 97 -137 94z" fill="#e5cfa6"/>')
o.append('<path d="M-137 94L-137 -6C-137 -84 -78 -111 0 -111C78 -111 137 -84 137 -6L137 94" fill="none" stroke="#d2b384" stroke-width="7" opacity="0.6"/>')
holes = []
tries = 0
while len(holes) < 46 and tries < 4000:
    tries += 1
    x = rnd.uniform(-122, 122)
    y = rnd.uniform(-98, 86)
    big = rnd.random() < 0.3
    rx = rnd.uniform(9, 19) if big else rnd.uniform(3, 8)
    ry = rx * rnd.uniform(0.55, 0.9)
    # stay inside the dome
    top = -111 + 105 * (abs(x) / 137) ** 2.6
    if y - ry < top + 8 or abs(x) + rx > 126 or y + ry > 90:
        continue
    if any((x - hx) ** 2 + (y - hy) ** 2 < (rx + hr + 4) ** 2 for hx, hy, hr in holes):
        continue
    holes.append((x, y, rx))
    rot = rnd.uniform(-40, 40)
    o.append(f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{rx:.1f}" ry="{ry:.1f}" transform="rotate({rot:.0f} {x:.1f} {y:.1f})" fill="#c9a877"/>')
    if rx > 8:
        o.append(f'<ellipse cx="{x + 1.5:.1f}" cy="{y + 2:.1f}" rx="{rx * 0.62:.1f}" ry="{ry * 0.55:.1f}" transform="rotate({rot:.0f} {x:.1f} {y:.1f})" fill="#b38f5f"/>')
o.append("</g>")

# crumbs on the board
for _ in range(34):
    x = rnd.uniform(40, 400)
    y = rnd.uniform(-170, 230)
    if 90 < x < 390 and -70 < y < 190:
        continue
    r = rnd.uniform(1.6, 4.2)
    o.append(f'<circle cx="{x:.0f}" cy="{y:.0f}" r="{r:.1f}" fill="{rnd.choice(["#e3cca2", "#b9783d", "#d9bb8a"])}"/>')
o.append("</g>")

# the bread knife on the table in front of the board
o.append('<g transform="translate(820 900) rotate(-3)">')
knife_blade = "M-330 -22H180q40 2 60 22q-24 16 -60 18H-330z"
o.append(f'<path d="{knife_blade}" fill="#2f3f45" opacity="0.4" transform="translate(8 12)"/>')
o.append(f'<path d="{knife_blade}" fill="url(#blade)"/>')
teeth = "".join(f"M{-326 + k * 14} 18q7 9 14 0" for k in range(36))
o.append(f'<path d="{teeth}" stroke="#7f878d" stroke-width="2" fill="none"/>')
o.append('<path d="M-330 -14H170" stroke="#d6dadd" stroke-width="2" opacity="0.5"/>')
o.append('<path d="M-570 -24q-22 0 -22 21t22 21h240v-42z" fill="#2f3f45" opacity="0.4" transform="translate(8 12)"/>')
o.append('<path d="M-570 -24q-22 0 -22 21t22 21h240v-42z" fill="#6b4630"/>')
o.append('<path d="M-560 -14h216" stroke="#8a6044" stroke-width="4" stroke-linecap="round" opacity="0.7"/>')
o.append('<circle cx="-520" cy="-3" r="5" fill="#b9a27c"/><circle cx="-440" cy="-3" r="5" fill="#b9a27c"/><circle cx="-362" cy="-3" r="5" fill="#b9a27c"/>')
o.append("</g>")

# a little flour spilt on the table
for _ in range(60):
    a = rnd.uniform(0, 6.283)
    d = abs(rnd.gauss(0, 46))
    o.append(f'<circle cx="{190 + d * math.cos(a) * 1.5:.0f}" cy="{880 + d * math.sin(a) * 0.7:.0f}" r="{rnd.uniform(1, 3.2):.1f}" fill="#e6d9bf" opacity="{rnd.uniform(0.25, 0.7):.2f}"/>')

o.append("</svg>")
Path(__file__).with_name("cooking-1.svg").write_text("\n".join(o) + "\n")
print("cooking-1.svg", sum(len(s) for s in o) // 1024, "KB")
