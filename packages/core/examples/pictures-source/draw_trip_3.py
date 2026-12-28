#!/usr/bin/env python3
"""trip-3: a wide river at dusk under a pale sky, with low hills and rooftops on the far bank.

Drawn for Pompom's example notes; no words, people or brands. Writes trip-3.svg beside this file.
"""
import math
import random
from pathlib import Path

W, H = 1200, 900
SHORE = 430  # where the far bank meets the water
rnd = random.Random(31)


def mix(a, b, t):
    a = a.lstrip("#")
    b = b.lstrip("#")
    ch = [round(int(a[i : i + 2], 16) * (1 - t) + int(b[i : i + 2], 16) * t) for i in (0, 2, 4)]
    return "#" + "".join(f"{c:02x}" for c in ch)


o = []
o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">')
o.append(
    "<!-- A wide river at dusk under a pale sky. Drawn for Pompom's example notes; "
    "no words, people or brands. Made by draw_trip_3.py. -->"
)
o.append(
    """<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#8d9bb8"/>
    <stop offset="0.5" stop-color="#b9aebd"/>
    <stop offset="0.85" stop-color="#e2bfa6"/>
    <stop offset="1" stop-color="#eccba4"/>
  </linearGradient>
  <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#cfae9f"/>
    <stop offset="0.16" stop-color="#a497a8"/>
    <stop offset="0.5" stop-color="#6c7896"/>
    <stop offset="1" stop-color="#3f4b68"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0" stop-color="#f3d3a8" stop-opacity="0.8"/>
    <stop offset="1" stop-color="#f3d3a8" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="mist" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#e6c3a6" stop-opacity="0"/>
    <stop offset="1" stop-color="#e6c3a6" stop-opacity="0.5"/>
  </linearGradient>
</defs>"""
)
o.append(f'<rect width="{W}" height="{SHORE + 4}" fill="url(#sky)"/>')

# the low sun, half behind the hills, and thin cloud
SUN_X = 800
o.append(f'<circle cx="{SUN_X}" cy="{SHORE - 150}" r="260" fill="url(#glow)"/>')
o.append(f'<circle cx="{SUN_X}" cy="{SHORE - 146}" r="40" fill="#f2d0a4"/>')
o.append('<g fill="#d3ab9c" opacity="0.55">')
o.append('<path d="M60 150q130-26 280-8q90 10 190-4q-70 30-200 26q-140-2-270-14z"/>')
o.append('<path d="M640 96q110-20 240-6q80 8 190-8q-60 30-200 28q-130-2-230-14z"/>')
o.append('<path d="M330 262q90-14 190-4q60 6 130-6q-50 22-140 20q-100-2-180-10z"/>')
o.append('<path d="M900 228q70-12 150-4q50 5 110-5q-40 20-120 18q-80-2-140-9z"/>')
o.append("</g>")

# three ranges of low hills, paler the farther they are
o.append(f'<path d="M0 {SHORE - 120}q150-50 330-26q160 22 300-10q170-40 330-6q130 26 240-14V{SHORE}H0z" fill="#a39bb0"/>')
o.append(f'<path d="M0 {SHORE - 70}q120-44 280-22q150 20 300 2q200-26 360 6q140 26 260-6V{SHORE}H0z" fill="#857f9b"/>')
o.append(f'<rect x="0" y="{SHORE - 120}" width="{W}" height="120" fill="url(#mist)"/>')
o.append(f'<path d="M0 {SHORE - 34}q100-26 230-12q120 12 250 0q160-16 300 2q170 22 420-8V{SHORE}H0z" fill="#666987"/>')


def bank(x):
    """The height of the nearest hill's line at x, so houses sit on it."""
    return SHORE - 30 - 10 * math.sin(x / 150.0) - 6 * math.sin(x / 47.0)


# rooftops along the far bank: three rows, small, with a few lamps lit
houses = []
for row in range(3):
    x = -10 - 13 * row
    while x < W + 10:
        w = rnd.choice([16, 20, 24, 28, 34])
        h = rnd.choice([12, 15, 18, 22]) + row * 3
        houses.append((row, x, w, h))
        x += w + rnd.choice([0, 1, 2, 6])
walls = ["#6f7391", "#787a96", "#666b89", "#7e7a93"]
roofs = ["#8f6f78", "#84656f", "#96757a"]
for row, x, w, h in sorted(houses):
    by = SHORE + 2 - (2 - row) * 13 - (bank(x) - (SHORE - 30)) * -0.4
    wall = mix(walls[int(x) % 4], "#b9a7ad", 0.22 * (2 - row))
    roof = mix(roofs[int(x) % 3], "#b9a7ad", 0.2 * (2 - row))
    o.append(f'<rect x="{x:.0f}" y="{by - h:.0f}" width="{w}" height="{h + 14}" fill="{wall}"/>')
    o.append(f'<path d="M{x - 1.5:.1f} {by - h:.0f}l{w / 2 + 1.5:.1f} -{5 + w * 0.16:.1f}l{w / 2 + 1.5:.1f} {5 + w * 0.16:.1f}z" fill="{roof}"/>')
    if rnd.random() < 0.42 and h > 13:
        o.append(f'<rect x="{x + w * 0.3:.1f}" y="{by - h + 5:.0f}" width="3" height="4" fill="#f1cf9c"/>')
    if rnd.random() < 0.2 and w > 22:
        o.append(f'<rect x="{x + w * 0.66:.1f}" y="{by - h + 6:.0f}" width="3" height="4" fill="#f1cf9c"/>')
# a tower and a dome among them
o.append(f'<rect x="318" y="{SHORE - 86}" width="16" height="70" fill="#5f6381"/>')
o.append(f'<path d="M315 {SHORE - 86}l11 -18l11 18z" fill="#84656f"/>')
o.append(f'<rect x="1010" y="{SHORE - 62}" width="44" height="50" fill="#5f6381"/>')
o.append(f'<path d="M1006 {SHORE - 62}a26 26 0 0 1 52 0z" fill="#6f6680"/>')
o.append(f'<rect x="1030" y="{SHORE - 98}" width="4" height="12" fill="#6f6680"/>')
# the quay line of the far bank
o.append(f'<rect x="0" y="{SHORE - 3}" width="{W}" height="7" fill="#585c79"/>')

# the river
o.append(f'<rect y="{SHORE + 4}" width="{W}" height="{H - SHORE - 4}" fill="url(#water)"/>')
# the far bank mirrored for a little way, dimly
o.append(f'<rect y="{SHORE + 4}" width="{W}" height="26" fill="#5d6180" opacity="0.38"/>')
o.append(f'<rect y="{SHORE + 30}" width="{W}" height="14" fill="#5d6180" opacity="0.16"/>')

# the sun's path on the water: short bars that widen and fade toward us
y = SHORE + 12
i = 0
while y < 850:
    t = (y - SHORE) / (850 - SHORE)
    width = 70 + 190 * t + rnd.uniform(-30, 30)
    cx = SUN_X + rnd.uniform(-14, 14) * (1 + 2 * t)
    hgt = 4 + 6 * t
    op = 0.85 * (1 - t) ** 1.5 + 0.06
    o.append(f'<rect x="{cx - width / 2:.0f}" y="{y:.0f}" width="{width:.0f}" height="{hgt:.1f}" rx="{hgt / 2:.1f}" fill="#f0c9a0" opacity="{op:.2f}"/>')
    y += 13 + 22 * t
    i += 1

# quiet ripples
rip = []
for _ in range(34):
    yy = rnd.uniform(SHORE + 40, 800)
    t = (yy - SHORE) / (H - SHORE)
    xx = rnd.uniform(-40, W)
    ln = rnd.uniform(50, 110) * (0.6 + t)
    rip.append(f"M{xx:.0f} {yy:.0f}h{ln:.0f}")
o.append(f'<path d="{"".join(rip)}" stroke="#aeb3cb" stroke-width="2.5" stroke-linecap="round" opacity="0.22" fill="none"/>')

# a ferry crossing, small and far, with its wake and one lamp
fx, fy = 430, SHORE + 92
o.append(f'<path d="M{fx - 150} {fy + 9}q70 -5 130 -3" stroke="#c9c2cf" stroke-width="2.5" opacity="0.5" fill="none" stroke-linecap="round"/>')
o.append(f'<path d="M{fx - 110} {fy + 15}q50 -4 90 -5" stroke="#c9c2cf" stroke-width="2" opacity="0.35" fill="none" stroke-linecap="round"/>')
o.append(f'<path d="M{fx - 30} {fy}h92l-9 12h-74z" fill="#3c435c"/>')
o.append(f'<rect x="{fx - 18}" y="{fy - 13}" width="62" height="13" rx="2" fill="#d9cdbd"/>')
o.append(f'<rect x="{fx - 6}" y="{fy - 22}" width="30" height="9" rx="2" fill="#c7b9aa"/>')
for k in range(5):
    o.append(f'<rect x="{fx - 13 + k * 11}" y="{fy - 10}" width="6" height="5" fill="#4a5270"/>')
o.append(f'<rect x="{fx + 28}" y="{fy - 31}" width="5" height="10" fill="#b8635a"/>')
o.append(f'<circle cx="{fx + 58}" cy="{fy - 3}" r="2.6" fill="#f3d6a8"/>')
o.append(f'<rect x="{fx - 22}" y="{fy + 15}" width="78" height="3" rx="1.5" fill="#2f3650" opacity="0.4"/>')

# a small boat under sail, nearer
sx, sy = 1010, 640
o.append(f'<path d="M{sx - 46} {sy}h96l-14 20h-66z" fill="#39415a"/>')
o.append(f'<path d="M{sx + 2} {sy - 104}v98h-58z" fill="#e0d2bd"/>')
o.append(f'<path d="M{sx + 8} {sy - 86}v80h40z" fill="#cbbba8"/>')
o.append(f'<path d="M{sx + 4} {sy - 110}v110" stroke="#2d3550" stroke-width="3" stroke-linecap="round"/>')
o.append(f'<rect x="{sx - 40}" y="{sy + 26}" width="84" height="5" rx="2.5" fill="#262d44" opacity="0.4"/>')
o.append(f'<rect x="{sx - 26}" y="{sy + 38}" width="56" height="4" rx="2" fill="#e0d2bd" opacity="0.18"/>')

# the near bank: roofs in shadow at the left, a wall along the water, one lamp lit
o.append(f'<path d="M0 {H}V792h{W}v{H - 792}z" fill="#2c3246"/>')
o.append(f'<rect y="786" width="{W}" height="9" fill="#454c66"/>')
near = [(-30, 688, 190, 70), (150, 716, 150, 54), (290, 740, 120, 40)]
for x, y, w, d in near:
    o.append(f'<rect x="{x}" y="{y + d}" width="{w}" height="{H - y - d}" fill="#3a3f57"/>')
    o.append(f'<path d="M{x - 8} {y + d}l22 -{d}h{w - 44}l22 {d}z" fill="#7d5560"/>')
    o.append(f'<path d="M{x + 14} {y}h{w - 44}" stroke="#a9777a" stroke-width="3"/>')
    n = int(w / 13)
    lines = "".join(
        f"M{x - 8 + k / n * w:.1f} {y + d}L{x + 14 + k / n * (w - 44):.1f} {y + 2}" for k in range(1, n)
    )
    o.append(f'<path d="{lines}" stroke="#5f4150" stroke-width="1" opacity="0.7" fill="none"/>')
o.append('<rect x="78" y="664" width="16" height="30" fill="#4a4f68"/><rect x="74" y="660" width="24" height="6" fill="#7d5560"/>')
for wx, wy in ((40, 806), (96, 806), (214, 812), (318, 820)):
    o.append(f'<rect x="{wx}" y="{wy}" width="16" height="22" rx="1.5" fill="#f0c98f" opacity="0.9"/>')
    o.append(f'<rect x="{wx + 7}" y="{wy}" width="2" height="22" fill="#3a3f57"/>')
# bollards and a chain along the wall, and the lamp
for bx in (520, 760, 1000):
    o.append(f'<path d="M{bx} 788v-26q0 -11 13 -11q13 0 13 11v26z" fill="#1f2433"/>')
o.append('<path d="M546 766q110 44 214 0M786 766q110 44 214 0" stroke="#1f2433" stroke-width="4.5" fill="none" stroke-linecap="round"/>')
o.append('<path d="M640 790v-176" stroke="#1f2433" stroke-width="7" stroke-linecap="round"/>')
o.append('<path d="M640 616q0 -28 32 -28" stroke="#1f2433" stroke-width="7" fill="none" stroke-linecap="round"/>')
o.append('<path d="M662 588h30l-6 21h-18z" fill="#1f2433"/>')
o.append('<circle cx="677" cy="614" r="42" fill="url(#glow)"/><circle cx="677" cy="612" r="7.5" fill="#f3d6a8"/>')

o.append("</svg>")
Path(__file__).with_name("trip-3.svg").write_text("\n".join(o) + "\n")
print("trip-3.svg", sum(len(s) for s in o) // 1024, "KB")
