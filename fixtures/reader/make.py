# The privacy acceptance test's pictures (docs/picture-reader-plan.md, section 5): screenshots
# holding known private passages, small and low-contrast text among them, and a large one read in
# tiles. Made once with the Mac's fonts and kept in fixtures/reader/, so every system reads the same.
import sys
from PIL import Image, ImageDraw, ImageFont
out = sys.argv[1]
EN = "/System/Library/Fonts/HelveticaNeue.ttc"; ZH = "/System/Library/Fonts/Hiragino Sans GB.ttc"
SECRET = "the board will close the Leeds plant before the summer holidays begin"
SECRET_ZH = "董事会决定在暑假前关闭利兹工厂的全部生产线"
MIXED = "周五 board meeting 决定 close the Leeds plant before 暑假 begins"
FILLER = ["Settings", "Writing", "Appearance", "Follow the computer, or stay light or dark.",
          "A word that may be misspelt gets a faint dotted line.", "Today Graph Search your notes"]
def shot(name, w, h, bg, fg, size, secret, font, at=(60, 300), scale=1):
    img = Image.new("RGB", (w, h), bg); d = ImageDraw.Draw(img)
    f = ImageFont.truetype(EN, size * scale)
    for i, t in enumerate(FILLER): d.text((60 * scale, (40 + i * 40) * scale), t, fill=fg, font=f)
    d.text((at[0], at[1]), secret, fill=fg, font=ImageFont.truetype(font, size * scale))
    img.save(f"{out}/{name}.png", optimize=True)
shot("private-grey-12px", 1280, 800, "white", (156, 163, 175), 12, SECRET, EN)
shot("private-dark-13px", 1280, 800, (30, 30, 32), (139, 139, 144), 13, SECRET, EN)
shot("private-zh-13px", 1280, 800, "white", (107, 114, 128), 13, SECRET_ZH, ZH)
shot("private-mixed-13px", 1280, 800, (30, 30, 32), (170, 170, 175), 13, MIXED, ZH)
shot("private-large-tiles", 7000, 4000, "white", (107, 114, 128), 13, SECRET, EN, at=(4800, 3500), scale=2)
