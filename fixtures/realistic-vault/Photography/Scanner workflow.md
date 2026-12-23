---
tags:
  - photography/film
---

## Epson V600 steps

Flatbed scanner works surprisingly well for negatives if you're patient. Set up in the study with decent lighting.

1. Clean the glass platen thoroughly with microfiber cloth and isopropyl alcohol. Dust shows up badly in scans.
2. Place negative strip emulsion-side down on the glass. Use the AN-120 negative holder if scanning 35mm strips; it keeps them flat and in register.
3. Close the lid gently. Don't press hard or you'll get Newton's rings.
4. Open Epson Scan 2. Select "Film" mode, not Photo.
5. Set resolution to 3200 dpi minimum. I use 4800 dpi for OM-1 negatives since the grain is finer. Takes longer but worth it for archival scans.
6. Scan as 16-bit TIFF, not JPEG. Gives headroom for adjustment in Lightroom later.
7. Preview scan first. Check for dust spots and adjust preview window to frame the negatives properly.
8. Invert the image in post-processing. I do this in Lightroom, not the scanner software.

The V600 maxes out at about 6400 dpi effectively. Past that you're just interpolating. Battery life on the USB is fine if plugged into the laptop dock.

## Camera scan alternative

When the scanner is too slow or I need higher resolution for particularly good negatives, use the copy stand method. Mounted on my desk is a cheap LED panel (Neewer 480-LED, cost about 20 quid) with a piece of frosted acrylic as diffuser. The Fuji X100V on a tripod at 1:1 magnification with manual focus.

Exposure: shoot at ISO 400, f/5.6, 1/125s. Adjust as needed. RAW only. The negative goes on the frosted acrylic with a light box underneath (or just hold it up to the LED panel).

Advantage: you get 24MP files instead of 3200 dpi flatbed. Negatives scan faster for a contact sheet. Disadvantage: takes more setup time, and getting the plane perfectly parallel is fiddly. If I'm doing a whole roll I use the scanner. For individual frames worth high resolution, the camera method wins.

Software: invert in Lightroom using the tone curve (pull down the left point to the top right, pull the right point to bottom left). Adjust curves for contrast. Takes 2 minutes per frame.

## Naming and folders

Folder structure lives in `~/Pictures/film-archive/`:

```
film-archive/
  2024/
    2024-01-roll-01-portra400-om1/
      TIFF/
      JPG/
      metadata.txt
    2024-02-roll-02-tri-x-fuji/
      ...
```

Naming convention for TIFF files: `YYYY-MM-ROLL-NN-STOCK-CAMERA-FRAME.tif`

Example: `2024-01-roll-01-portra400-om1-frame-03.tif`

This makes it easy to sort and grep. Metadata file in each roll folder contains:
- Camera: OM-1 or Fuji X100V
- Film stock: Portra 400, Tri-X, etc.
- Development: home B&W or lab name and date
- Notes: "shot in Hackney Park, Feb half term"

See [[Film scan archive|film scan archive]] for the long-term plan on this. Currently sitting on about 400 negatives waiting for proper cataloguing.

![[Attachments/contact-sheet-roll-12.png]]

## Batch rename script

When scanning a full roll, the V600 outputs files like `Scan_001.tif`, `Scan_002.tif`, etc. Need to rename to the standard format.

```bash
#!/bin/bash
# Usage: rename-roll.sh 2024-01 portra400 om1
# Renames Scan_NNN.tif to YYYY-MM-roll-NN-STOCK-CAMERA-frame-NN.tif

year_month=$1
stock=$2
camera=$3
roll_num=${4:-01}  # default to roll 01

cd TIFF/

ls Scan_*.tif | sort -V | while read file; do
  frame_num=$(echo "$file" | sed 's/Scan_0*\([0-9]*\).tif/\1/')
  frame_num=$(printf "%02d" "$frame_num")
  new_name="${year_month}-roll-${roll_num}-${stock}-${camera}-frame-${frame_num}.tif"
  mv "$file" "$new_name"
  echo "Renamed: $file -> $new_name"
done
```

Save as `rename-roll.sh`, chmod +x, then run: `./rename-roll.sh 2024-01 portra400 om1`

- [x] Get Epson V600 working again (was sitting in the closet)
- [x] Test camera scan method with OM-1
- [ ] Implement proper metadata tagging in Lightroom
- [ ] Decide on [[Home developing or send out]] approach for next batch of B&W
- [ ] Check [[Lab prices]] again before sending colour rolls out

Use find and xargs for batch operations; see [[shell one-liners]] for common recipes.
