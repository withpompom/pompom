#!/usr/bin/env python3
"""trip-2: a small old tram on a hilly street, seen from a distance.

Drawn for Pompom's example notes. The colour is on the tram itself; no lettering,
no people, no brands. Writes trip-2.svg beside this file.
"""
import math
import random
from pathlib import Path

W, H = 1200, 900
SLOPE = 0.15
ROAD_Y0 = 640.0  # the far kerb's height at the left edge

rnd = random.Random(23)


def road(x):
    return ROAD_Y0 - SLOPE * x


def mix(a, b, t):
    a = a.lstrip("#")
    b = b.lstrip("#")
    ch = [round(int(a[i : i + 2], 16) * (1 - t) + int(b[i : i + 2], 16) * t) for i in (0, 2, 4)]
    return "#" + "".join(f"{c:02x}" for c in ch)


WALLS = ["#dfb872", "#d79a84", "#e2d0ad", "#8fb0bd", "#c7d0c1", "#dba97c", "#e0c48e", "#cfa39a", "#9db5c2"]
TILED = {"#8fb0bd", "#9db5c2"}
ROOF = "#bd6a4c"
TRIM = "#eadcc2"
GLASS = "#525a76"
SHUTTERS = ["#5f8c78", "#4f7391", "#8b5a4c"]
DOORS = ["#6d4b40", "#496a62", "#3f5873"]

o = []
o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">')
o.append(
    "<!-- A small old tram on a hilly street. Drawn for Pompom's example notes; "
    "no words, people or brands. Made by draw_trip_2.py. -->"
)
o.append(
    """<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#88abc4"/>
    <stop offset="1" stop-color="#d3d6c8"/>
  </linearGradient>
  <pattern id="tiles" width="14" height="14" patternUnits="userSpaceOnUse">
    <path d="M0 0H14M0 0V14" stroke="#d6e4e6" stroke-width="1.2" opacity="0.55"/>
    <circle cx="7" cy="7" r="1.6" fill="#d6e4e6" opacity="0.5"/>
  </pattern>
</defs>"""
)
o.append(f'<rect width="{W}" height="{H}" fill="url(#sky)"/>')

# two thin clouds
o.append('<g fill="#e3e2d6" opacity="0.6">')
o.append('<path d="M120 120q90-22 200-8q70 8 150-2q-60 26-170 22q-100-2-180-12z"/>')
o.append('<path d="M760 70q80-16 170-6q60 6 130-4q-50 22-140 20q-90-2-160-10z"/>')
o.append("</g>")

# The far hill: small pale houses under a dome, softened by distance.
far = []
for i in range(46):
    x = rnd.uniform(-20, 1180)
    crest = 300 + 70 * math.sin(x / 260.0) - 0.07 * x
    y = crest + rnd.uniform(0, 150)
    w = rnd.uniform(34, 62)
    h = rnd.uniform(26, 46)
    far.append((y, x, w, h, rnd.choice(["#c9c6ba", "#cfc0ae", "#bcc6c6", "#d3cbb8"])))
o.append('<path d="M0 330 Q200 250 420 300 T820 250 T1200 210 V700 H0z" fill="#aab7b4"/>')
for y, x, w, h, c in sorted(far):
    o.append(f'<rect x="{x:.0f}" y="{y:.0f}" width="{w:.0f}" height="{h + 60:.0f}" fill="{c}"/>')
    o.append(f'<path d="M{x - 3:.0f} {y:.0f}l{w / 2 + 3:.0f} -{h * 0.34:.0f}l{w / 2 + 3:.0f} {h * 0.34:.0f}z" fill="#c59882"/>')
    if w > 44:
        o.append(f'<rect x="{x + 9:.0f}" y="{y + 9:.0f}" width="6" height="9" fill="#8f97a4"/>')
        o.append(f'<rect x="{x + w - 16:.0f}" y="{y + 9:.0f}" width="6" height="9" fill="#8f97a4"/>')
# the dome
o.append('<rect x="842" y="196" width="76" height="80" fill="#cfc4b0"/>')
o.append('<path d="M836 198a44 44 0 0 1 88 0z" fill="#b7a996"/>')
o.append('<rect x="876" y="140" width="8" height="18" fill="#b7a996"/>')

# The row of houses along the far side of the street.
houses = []
x = -40.0
i = 0
while x < W + 20:
    w = rnd.choice([118, 132, 146, 160, 174])
    floors = rnd.choice([2, 3, 3, 4])
    houses.append((x, w, floors, WALLS[(i * 4 + 1) % len(WALLS)], i))
    x += w
    i += 1

for x, w, floors, colour, idx in houses:
    base = road(x + w / 2)
    h = 66 * floors + 34
    top = base - h
    o.append(f'<rect x="{x:.0f}" y="{top:.0f}" width="{w}" height="{h + 80:.0f}" fill="{colour}"/>')
    if colour in TILED:
        o.append(f'<rect x="{x:.0f}" y="{top:.0f}" width="{w}" height="{h + 80:.0f}" fill="url(#tiles)"/>')
    # the eave's shadow and the roof
    o.append(f'<rect x="{x:.0f}" y="{top:.0f}" width="{w}" height="9" fill="{mix(colour, "#4a4f6b", 0.35)}"/>')
    o.append(f'<path d="M{x - 5:.0f} {top + 2:.0f}l12 -24h{w - 14}l12 24z" fill="{ROOF}"/>')
    o.append(f'<path d="M{x - 5:.0f} {top + 2:.0f}h{w + 10}v-5h-{w + 10}z" fill="{mix(ROOF, "#40303a", 0.35)}"/>')
    if idx % 3 == 1:
        o.append(f'<rect x="{x + w * 0.62:.0f}" y="{top - 40:.0f}" width="16" height="24" fill="{mix(colour, "#6f6a70", 0.3)}"/>')
        o.append(f'<rect x="{x + w * 0.62 - 3:.0f}" y="{top - 44:.0f}" width="22" height="6" fill="{ROOF}"/>')
    # a darker foot to the wall
    o.append(f'<rect x="{x:.0f}" y="{base - 16:.0f}" width="{w}" height="100" fill="{mix(colour, "#6f6a70", 0.4)}"/>')
    o.append(f'<rect x="{x + w - 1:.0f}" y="{top:.0f}" width="1.5" height="{h:.0f}" fill="{mix(colour, "#4a4f6b", 0.3)}"/>')
    cols = max(2, int((w - 24) / 44))
    gap = w / cols
    door = idx % cols
    for fl in range(floors):
        fy = base - 66 * fl  # this floor's level
        for c in range(cols):
            cx = x + gap * (c + 0.5)
            if fl == 0 and c == door:
                o.append(f'<rect x="{cx - 15:.0f}" y="{fy - 60:.0f}" width="30" height="62" fill="{TRIM}"/>')
                o.append(f'<path d="M{cx - 11:.0f} {fy:.0f}v-46a11 11 0 0 1 22 0v46z" fill="{DOORS[idx % 3]}"/>')
                continue
            tall = fl == 1 and (c + idx) % 2 == 0
            wh = 44 if tall else 32
            wy = fy - 14 - wh if not tall else fy - 4 - wh
            o.append(f'<rect x="{cx - 14:.0f}" y="{wy - 4:.0f}" width="28" height="{wh + 8}" fill="{TRIM}"/>')
            o.append(f'<rect x="{cx - 10:.0f}" y="{wy:.0f}" width="20" height="{wh}" fill="{GLASS}"/>')
            o.append(f'<rect x="{cx - 0.8:.1f}" y="{wy:.0f}" width="1.6" height="{wh}" fill="{TRIM}"/>')
            if not tall and (c + fl + idx) % 3 != 0:
                sh = SHUTTERS[idx % 3]
                o.append(f'<rect x="{cx - 23:.0f}" y="{wy:.0f}" width="9" height="{wh}" fill="{sh}"/>')
                o.append(f'<rect x="{cx + 14:.0f}" y="{wy:.0f}" width="9" height="{wh}" fill="{sh}"/>')
            if tall:
                by = fy - 4
                o.append(f'<rect x="{cx - 20:.0f}" y="{by:.0f}" width="40" height="4" fill="{mix(colour, "#4a4f6b", 0.5)}"/>')
                bars = "".join(f"M{cx - 19 + 6.3 * k:.1f} {by:.0f}v-18" for k in range(7))
                o.append(f'<path d="{bars}M{cx - 20:.0f} {by - 18:.0f}h40" stroke="#444a60" stroke-width="1.6" fill="none"/>')

# The street: far pavement, the roadway with its rails, near pavement.
def band(dy0, dy1, fill):
    return (
        f'<polygon points="0,{road(0) + dy0:.1f} {W},{road(W) + dy0:.1f} '
        f'{W},{road(W) + dy1:.1f} 0,{road(0) + dy1:.1f}" fill="{fill}"/>'
    )


o.append(band(-2, 12, "#cfc3ad"))
o.append(band(12, 74, "#99939a"))
o.append(band(74, 90, "#c4b8a3"))
for dy in (34, 54):
    o.append(
        f'<path d="M0 {road(0) + dy:.1f}L{W} {road(W) + dy:.1f}" stroke="#6c6873" stroke-width="3"/>'
        f'<path d="M0 {road(0) + dy - 1.6:.1f}L{W} {road(W) + dy - 1.6:.1f}" stroke="#b9b4b8" stroke-width="1"/>'
    )

ANGLE = -math.degrees(math.atan(SLOPE))

# The wire above the rails, on two posts with their arms.
WIRE = 196
o.append(f'<path d="M0 {road(0) + 44 - WIRE:.1f}L{W} {road(W) + 44 - WIRE:.1f}" stroke="#4a4f63" stroke-width="1.6"/>')
for px in (236, 1004):
    py = road(px) + 6
    top = road(px) + 44 - WIRE - 16
    o.append(f'<rect x="{px - 3}" y="{top:.0f}" width="6" height="{py - top:.0f}" fill="#4a4f63"/>')
    o.append(f'<path d="M{px} {top + 8:.0f}l44 {-44 * SLOPE + 6:.1f}" stroke="#4a4f63" stroke-width="3" fill="none"/>')
    o.append(f'<circle cx="{px}" cy="{top:.0f}" r="5" fill="#4a4f63"/>')

# The tram, drawn level and then set on the slope. Its wheels stand on the rails.
tx = 560
ty = road(tx) + 46
tram = f"""<g transform="translate({tx} {ty:.1f}) rotate({ANGLE:.2f}) scale(0.88)">
  <ellipse cx="0" cy="2" rx="112" ry="5" fill="#5c5964" opacity="0.45"/>
  <path d="M26 -138L-58 -{WIRE / 0.88 + 2:.1f}" stroke="#4a4f63" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="-58" cy="-{WIRE / 0.88 + 2:.1f}" r="3.4" fill="#4a4f63"/>
  <rect x="-96" y="-22" width="192" height="16" rx="3" fill="#3d4155"/>
  <circle cx="-60" cy="-9" r="11" fill="#2f3345"/><circle cx="60" cy="-9" r="11" fill="#2f3345"/>
  <circle cx="-60" cy="-9" r="4" fill="#6d7186"/><circle cx="60" cy="-9" r="4" fill="#6d7186"/>
  <rect x="-116" y="-30" width="10" height="9" rx="2" fill="#3d4155"/><rect x="106" y="-30" width="10" height="9" rx="2" fill="#3d4155"/>
  <path d="M-108 -24v-46q0 -6 6 -6h204q6 0 6 6v46q0 4 -4 4h-208q-4 0 -4 -4z" fill="#e0af3a"/>
  <rect x="-108" y="-50" width="216" height="5" fill="#c9972e"/>
  <rect x="-108" y="-26" width="216" height="6" rx="2" fill="#c9972e"/>
  <rect x="-106" y="-120" width="212" height="46" fill="#eadfc4"/>
  <g fill="#4d5672">
    <rect x="-100" y="-114" width="20" height="36" rx="2"/>
    <rect x="-72" y="-114" width="24" height="32" rx="2"/><rect x="-42" y="-114" width="24" height="32" rx="2"/>
    <rect x="-12" y="-114" width="24" height="32" rx="2"/><rect x="18" y="-114" width="24" height="32" rx="2"/>
    <rect x="48" y="-114" width="24" height="32" rx="2"/>
    <rect x="80" y="-114" width="20" height="36" rx="2"/>
  </g>
  <g fill="#7f8aa3" opacity="0.55">
    <path d="M-72 -114h10l-10 14z"/><path d="M-42 -114h10l-10 14z"/><path d="M-12 -114h10l-10 14z"/>
    <path d="M18 -114h10l-10 14z"/><path d="M48 -114h10l-10 14z"/>
  </g>
  <rect x="-110" y="-76" width="220" height="4" fill="#b7892a"/>
  <path d="M-112 -120q2 -12 14 -12h196q12 0 14 12z" fill="#878c9a"/>
  <rect x="-78" y="-140" width="156" height="9" rx="3" fill="#9a9fab"/>
  <rect x="-70" y="-137" width="140" height="3" fill="#6f7483"/>
  <circle cx="104" cy="-40" r="5.5" fill="#f1e2bd"/><circle cx="104" cy="-40" r="2.6" fill="#fff3d2" opacity="0.8"/>
  <circle cx="-104" cy="-40" r="4.5" fill="#b9553f"/>
  <path d="M-78 -74v52M78 -74v52" stroke="#c9972e" stroke-width="2"/>
</g>"""
o.append(tram)

# Below the street: the roofs of the houses lower down, and trees between them.
o.append(band(90, 640, "#8d7f7c"))
roofs = []
for r in range(4):
    yrow = 96 + r * 62
    x = -60 - 37 * r
    while x < W + 40:
        w = rnd.choice([120, 150, 176, 204])
        roofs.append((yrow, x, w, r))
        x += w + rnd.choice([0, 0, 14, 40])
tiles = ["#b9654a", "#c47457", "#ad5d47", "#c98063"]
for yrow, x, w, r in sorted(roofs):
    y = road(x + w / 2) + yrow
    depth = 46 + r * 8
    c = tiles[int(x * 7 + r) % 4]
    c = mix(c, "#4b3f52", 0.08 * r)
    o.append(f'<path d="M{x:.0f} {y + depth:.0f}l16 -{depth}h{w - 32}l16 {depth}z" fill="{c}"/>')
    o.append(f'<path d="M{x + 16:.0f} {y:.0f}h{w - 32}" stroke="{mix(c, "#f0d9b8", 0.35)}" stroke-width="3"/>')
    lines = "".join(f"M{x + 10 + k * 14:.0f} {y + depth:.0f}l{8 - 16 * (k * 14 + 10) / w:.1f} -{depth - 2}" for k in range(int((w - 14) / 14)))
    o.append(f'<path d="{lines}" stroke="{mix(c, "#4b3f52", 0.25)}" stroke-width="1" opacity="0.6" fill="none"/>')
    o.append(f'<rect x="{x:.0f}" y="{y + depth:.0f}" width="{w}" height="26" fill="{mix("#e0cda8", "#4b3f52", 0.12 + 0.07 * r)}"/>')
    if int(x) % 3 == 0:
        o.append(f'<rect x="{x + w * 0.3:.0f}" y="{y - 12:.0f}" width="14" height="26" fill="#cdbb9c"/>')
        o.append(f'<rect x="{x + w * 0.3 - 3:.0f}" y="{y - 16:.0f}" width="20" height="5" fill="{c}"/>')

# trees between the lower roofs, and one near tree to frame the view
for tx2, ty2, s in ((150, 742, 1.0), (470, 800, 1.2), (905, 690, 0.9), (1090, 760, 1.1)):
    for dx, dy, rr, col in ((-26, 6, 34, "#587a63"), (22, 10, 32, "#587a63"), (0, -16, 38, "#6b9070"), (-8, -30, 22, "#7da07c")):
        o.append(f'<circle cx="{tx2 + dx * s:.0f}" cy="{ty2 + dy * s:.0f}" r="{rr * s:.0f}" fill="{col}"/>')

o.append('<path d="M52 900q8 -110 -10 -200" stroke="#33443f" stroke-width="13" fill="none" stroke-linecap="round"/>')
for cx, cy, r, col in (
    (-10, 760, 96, "#3f5a52"), (96, 700, 84, "#3f5a52"), (150, 790, 70, "#3f5a52"), (20, 640, 78, "#3f5a52"),
    (60, 720, 74, "#4c6b5c"), (-6, 690, 60, "#4c6b5c"), (128, 748, 52, "#4c6b5c"),
    (40, 668, 44, "#5c7e68"), (104, 690, 34, "#5c7e68"), (4, 742, 30, "#5c7e68"),
):
    o.append(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{col}"/>')

o.append("</svg>")
Path(__file__).with_name("trip-2.svg").write_text("\n".join(o) + "\n")
print("trip-2.svg", sum(len(s) for s in o) // 1024, "KB")
