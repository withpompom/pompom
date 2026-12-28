#!/usr/bin/env python3
"""trip-1: a steep, narrow street of tiled houses climbing a hill, in warm morning light.

Drawn for Pompom's example notes. Everything is worked out from a small scene in
metres seen through one fixed camera, so the lines of the houses and the steps agree.
No words, people or brands. Writes trip-1.svg beside this file.
"""
import random
from pathlib import Path

W, H = 1200, 900
CX, CY, F, EYE = 600, 735, 1000, 1.6
HW = 2.5  # half the street's width
TREAD, RISER, Z_FIRST = 0.8, 0.18, 2.0
Z_END = 58.0

rnd = random.Random(17)


def P(x, y, z):
    return (CX + F * x / z, CY - F * (y - EYE) / z)


def ground(z):
    k = int((z - Z_FIRST) / TREAD)
    return max(0, k) * RISER


def pts(points):
    return " ".join(f"{x:.1f},{y:.1f}" for x, y in points)


def poly(points, fill, extra=""):
    return f'<polygon points="{pts(points)}" fill="{fill}"{extra}/>'


def mix(a, b, t):
    a = a.lstrip("#")
    b = b.lstrip("#")
    ch = [round(int(a[i : i + 2], 16) * (1 - t) + int(b[i : i + 2], 16) * t) for i in (0, 2, 4)]
    return "#" + "".join(f"{c:02x}" for c in ch)


SHADE = "#474c6b"


def tone(colour, side):
    """The left wall takes the morning sun; the right wall is in shade."""
    return colour if side < 0 else mix(colour, SHADE, 0.5)


WALLS = ["#e2b970", "#d99c84", "#e3d0ab", "#8fb0bd", "#dba878", "#c9d0c0", "#e0c088", "#9fb6c4"]
TILED = {"#8fb0bd", "#9fb6c4"}
ROOF = "#c06a4b"
TRIM = "#ecdcc0"
GLASS = "#4c536e"
SHUTTERS = ["#5f8c78", "#4f7391", "#8b5a4c", "#5f8c78"]
DOORS = ["#6d4b40", "#496a62", "#3f5873"]

out = []
out.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">')
out.append(
    "<!-- A steep street of tiled houses in morning light. Drawn for Pompom's example notes; "
    "no words, people or brands. Made by draw_trip_1.py. -->"
)
out.append(
    """<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#93b3c4"/>
    <stop offset="0.55" stop-color="#c9cdbd"/>
    <stop offset="1" stop-color="#eed5ae"/>
  </linearGradient>
</defs>"""
)
out.append(f'<rect width="{W}" height="{H}" fill="url(#sky)"/>')

# The far end: a bell tower over the roofs, then the house that closes the street.
gz = ground(Z_END)
tz = 80.0
tb = ground(Z_END) + 6
tower = [P(-0.2, tb, tz), P(-0.2, tb + 21, tz), P(3.8, tb + 21, tz), P(3.8, tb, tz)]
out.append(poly(tower, "#d8c4a4"))
out.append(poly([P(-0.6, tb + 21, tz), P(1.8, tb + 26, tz), P(4.2, tb + 21, tz)], "#b5694f"))
out.append(poly([P(1.1, tb + 15.5, tz), P(1.1, tb + 19, tz), P(2.5, tb + 19, tz), P(2.5, tb + 15.5, tz)], "#7c7f95"))
out.append(poly([P(3.0, tb, tz), P(3.0, tb + 21, tz), P(3.8, tb + 21, tz), P(3.8, tb, tz)], "#bfa98e"))

end_wall = [P(-9, gz - 2, Z_END), P(-9, gz + 8.5, Z_END), P(9, gz + 8.5, Z_END), P(9, gz - 2, Z_END)]
out.append(poly(end_wall, "#e0b995"))
out.append(poly([P(-9.5, gz + 8.5, Z_END), P(-8, gz + 10.6, Z_END), P(8, gz + 10.6, Z_END), P(9.5, gz + 8.5, Z_END)], ROOF))
for wx in (-1.9, 0.0, 1.9):
    for wy in (1.2, 4.4):
        a = P(wx - 0.5, gz + wy, Z_END)
        b = P(wx + 0.5, gz + wy + 1.7, Z_END)
        out.append(f'<rect x="{a[0]:.1f}" y="{b[1]:.1f}" width="{b[0]-a[0]:.1f}" height="{a[1]-b[1]:.1f}" fill="#6b6f8a"/>')


def wall_quad(side, z0, z1, y0, y1):
    x = side * HW
    return [P(x, y1, z0), P(x, y1, z1), P(x, y0, z1), P(x, y0, z0)]


def house(side, z0, z1, floors, colour, idx):
    """One house: its wall, tiles, plinth, windows, a door and the eave seen from below."""
    base = ground(z1)
    top = base + 3.0 * floors + 0.6
    wall = tone(colour, side)
    g = []
    g.append(poly(wall_quad(side, z0, z1, -4, top), wall))

    if colour in TILED:
        line = mix(wall, "#ffffff", 0.4)
        zmid = (z0 + z1) / 2
        sw = max(0.5, 9 / zmid)
        lines = []
        y = base + 0.45
        while y < top:
            a, b = P(side * HW, y, z0), P(side * HW, y, z1)
            lines.append(f"M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}")
            y += 0.45
        z = z0 + 0.45
        while z < z1:
            a, b = P(side * HW, base - 2, z), P(side * HW, top, z)
            lines.append(f"M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}")
            z += 0.45
        g.append(f'<path d="{"".join(lines)}" stroke="{line}" stroke-width="{sw:.2f}" opacity="0.5" fill="none"/>')

    # a stone plinth along the foot of the wall
    g.append(poly(wall_quad(side, z0, z1, -4, base + 0.9), mix(wall, "#6f6a70", 0.42)))
    # the corner where this house meets the next, a thin darker line
    a, b = P(side * HW, -4, z1), P(side * HW, top, z1)
    g.append(f'<path d="M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}" stroke="{mix(wall, SHADE, 0.45)}" stroke-width="{max(0.8, 14 / z1):.2f}"/>')

    length = z1 - z0
    n = max(1, int(length / 2.3))
    gap = length / n
    trim = tone(TRIM, side)
    glass = tone(GLASS, side) if side < 0 else mix(GLASS, "#2c3148", 0.4)
    shutter = tone(SHUTTERS[idx % len(SHUTTERS)], side)
    door_at = idx % n
    for fl in range(floors):
        for i in range(n):
            zc = z0 + gap * (i + 0.5)
            is_door = fl == 0 and i == door_at
            tall = fl == 1 and (i + idx) % 2 == 0
            if is_door:
                ya, yb, half = base, base + 2.3, 0.6
            elif tall:
                ya, yb, half = base + 3.0 * fl + 0.15, base + 3.0 * fl + 2.45, 0.55
            else:
                ya, yb, half = base + 3.0 * fl + 0.95, base + 3.0 * fl + 2.45, 0.55
            za, zb = zc - half, zc + half
            if za < 4.5:
                continue
            if tall and za < 8.5:
                tall = False
                ya = base + 3.0 * fl + 0.95
            g.append(poly(wall_quad(side, za - 0.14, zb + 0.14, ya - (0 if is_door or tall else 0.14), yb + 0.14), trim))
            fill = tone(DOORS[idx % len(DOORS)], side) if is_door else glass
            g.append(poly(wall_quad(side, za, zb, ya, yb), fill))
            if not is_door:
                # the glazing bar
                a, b = P(side * HW, ya, zc), P(side * HW, yb, zc)
                g.append(f'<path d="M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}" stroke="{trim}" stroke-width="{max(0.6, 7 / zc):.2f}"/>')
            if not is_door and not tall and (i + fl + idx) % 3 != 0:
                g.append(poly(wall_quad(side, za - 0.52, za - 0.06, ya, yb), shutter))
                g.append(poly(wall_quad(side, zb + 0.06, zb + 0.52, ya, yb), shutter))
            if tall:
                # a small balcony: its slab from below, then the rail
                fy = base + 3.0 * fl + 0.1
                xo = side * (HW - 0.55)
                slab = [P(side * HW, fy, za - 0.3), P(side * HW, fy, zb + 0.3), P(xo, fy, zb + 0.3), P(xo, fy, za - 0.3)]
                g.append(poly(slab, mix(wall, SHADE, 0.55)))
                rail = tone("#3d4258", side)
                sw = max(0.7, 9 / zc)
                d = []
                steps = 7
                for s in range(steps + 1):
                    zz = za - 0.3 + (zb - za + 0.6) * s / steps
                    a, b = P(xo, fy, zz), P(xo, fy + 1.0, zz)
                    d.append(f"M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}")
                a, b = P(xo, fy + 1.0, za - 0.3), P(xo, fy + 1.0, zb + 0.3)
                d.append(f"M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}")
                a, b = P(xo, fy, za - 0.3), P(xo, fy, zb + 0.3)
                d.append(f"M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}")
                g.append(f'<path d="{"".join(d)}" stroke="{rail}" stroke-width="{sw:.2f}" fill="none" stroke-linecap="round"/>')

    # the eave: its underside, then the edge of the tiles
    xo = side * (HW - 0.45)
    under = [P(side * HW, top, z0), P(side * HW, top, z1), P(xo, top, z1), P(xo, top, z0)]
    g.append(poly(under, mix(tone(ROOF, side), "#3a3140", 0.45)))
    edge = [P(xo, top, z0), P(xo, top, z1), P(xo, top + 0.32, z1), P(xo, top + 0.32, z0)]
    g.append(poly(edge, tone(ROOF, side)))
    return "\n".join(g)


def row(side, seed):
    r = random.Random(seed)
    z = 3.4
    houses = []
    i = 0
    while z < Z_END - 2:
        length = r.choice([4.6, 5.2, 5.8, 6.4])
        floors = r.choice([2, 3, 3, 2, 3])
        colour = WALLS[(i * 3 + seed) % len(WALLS)]
        houses.append((z, min(z + length, Z_END), floors, colour, i + seed))
        z += length
        i += 1
    return houses


left, right = row(-1, 2), row(1, 5)
for side, houses in ((-1, left), (1, right)):
    for z0, z1, floors, colour, idx in reversed(houses):
        out.append(house(side, z0, z1, floors, colour, idx))


# The steps, far to near. The right half lies in the shade of its houses.
SUN_EDGE = 0.7
k_last = int((Z_END - Z_FIRST) / TREAD)
steps = []
for k in range(k_last, -1, -1):
    z0 = Z_FIRST + k * TREAD
    z1 = z0 + TREAD
    gk = k * RISER
    zn = max(z0, 1.2)
    for xa, xb, tread, riser in (
        (-HW, SUN_EDGE, "#dcc7a4", "#bfa684"),
        (SUN_EDGE, HW, "#a79c9f", "#877e89"),
    ):
        if gk < EYE:
            steps.append(poly([P(xa, gk, z1), P(xb, gk, z1), P(xb, gk, zn), P(xa, gk, zn)], tread))
        if k > 0:
            steps.append(poly([P(xa, gk, zn), P(xb, gk, zn), P(xb, gk - RISER, zn), P(xa, gk - RISER, zn)], riser))
            a, b = P(xa, gk, zn), P(xb, gk, zn)
            steps.append(f'<path d="M{a[0]:.1f} {a[1]:.1f}L{b[0]:.1f} {b[1]:.1f}" stroke="{tread}" stroke-width="{min(3.0, max(0.7, 12 / zn)):.2f}"/>')
out.append("\n".join(steps))
# The ground in front of the first step.
out.append(poly([P(-HW, 0, 1.2), P(SUN_EDGE, 0, 1.2), P(SUN_EDGE, 0, Z_FIRST), P(-HW, 0, Z_FIRST)], "#dcc7a4"))
out.append(poly([P(SUN_EDGE, 0, 1.2), P(HW, 0, 1.2), P(HW, 0, Z_FIRST), P(SUN_EDGE, 0, Z_FIRST)], "#a79c9f"))

# A line of washing across the street.
zl = 10.0
yl = ground(zl) + 5.7
a, b = P(-HW, yl, zl), P(HW, yl + 0.3, zl)
mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 44)
out.append(f'<path d="M{a[0]:.1f} {a[1]:.1f}Q{mid[0]:.1f} {mid[1]:.1f} {b[0]:.1f} {b[1]:.1f}" stroke="#4a4f66" stroke-width="1.6" fill="none"/>')
cloths = [(-2.0, 0.6, 0.8, "#ead9bb"), (-1.25, 0.45, 0.55, "#d58f7c"), (-0.7, 0.5, 0.9, "#6f93ad"), (0.75, 0.45, 0.6, "#ead9bb"), (1.35, 0.6, 0.75, "#dcae62")]
for x, w, h, c in cloths:
    t = (x + HW) / (2 * HW)
    sag = 4 * t * (1 - t) * 0.22
    y = yl + 0.3 * t - sag
    col = c if x < SUN_EDGE else mix(c, SHADE, 0.35)
    out.append(poly([P(x, y, zl), P(x + w, y, zl), P(x + w, y - h, zl), P(x, y - h, zl)], col))

# Pots of green by the sunny wall, and a cat on a step.
for zp, size in ((5.4, 1.0), (7.1, 0.8), (10.3, 0.9)):
    gy = ground(zp)
    x = -HW + 0.45
    c = P(x, gy, zp)
    s = F / zp
    out.append(poly([(c[0] - 0.22 * s, c[1] - 0.42 * s * size), (c[0] + 0.22 * s, c[1] - 0.42 * s * size), (c[0] + 0.16 * s, c[1]), (c[0] - 0.16 * s, c[1])], "#b8674c"))
    for dx, dy, r in ((-0.12, 0.62, 0.26), (0.14, 0.7, 0.24), (0.0, 0.92, 0.27)):
        out.append(f'<circle cx="{c[0] + dx * s:.1f}" cy="{c[1] - dy * s * size:.1f}" r="{r * s * size:.1f}" fill="{"#6f9a72" if dy < 0.9 else "#82ab7c"}"/>')

zc = 7.4
gy = ground(zc)
c = P(-0.9, gy, zc)
s = F / zc
cat = "#3b3d4e"
out.append(f'<ellipse cx="{c[0]:.1f}" cy="{c[1] - 0.17 * s:.1f}" rx="{0.13 * s:.1f}" ry="{0.18 * s:.1f}" fill="{cat}"/>')
out.append(f'<circle cx="{c[0] + 0.03 * s:.1f}" cy="{c[1] - 0.39 * s:.1f}" r="{0.085 * s:.1f}" fill="{cat}"/>')
hx, hy = c[0] + 0.03 * s, c[1] - 0.39 * s
out.append(poly([(hx - 0.08 * s, hy - 0.03 * s), (hx - 0.06 * s, hy - 0.13 * s), (hx - 0.01 * s, hy - 0.07 * s)], cat))
out.append(poly([(hx + 0.08 * s, hy - 0.03 * s), (hx + 0.06 * s, hy - 0.13 * s), (hx + 0.01 * s, hy - 0.07 * s)], cat))
out.append(f'<path d="M{c[0] - 0.1 * s:.1f} {c[1] - 0.04 * s:.1f}q{-0.16 * s:.1f} {0.02 * s:.1f} {-0.2 * s:.1f} {-0.1 * s:.1f}" stroke="{cat}" stroke-width="{0.045 * s:.1f}" fill="none" stroke-linecap="round"/>')

out.append("</svg>")
Path(__file__).with_name("trip-1.svg").write_text("\n".join(out) + "\n")
print("trip-1.svg", sum(len(s) for s in out) // 1024, "KB")
