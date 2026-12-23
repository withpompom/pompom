# Film scan archive

## Current mess

About 400 negatives sitting in an Epsom folder with inconsistent names - some have dates, some camera type, most don't. Mixed Olympus OM-1 and Fuji X100V, various film stocks (Portra 400, HP5, some old Fujifilm I can't even identify now). Scans are 3600 x 2400 tiff, which is fine but the metadata is scattered across different hard drives and my brain. Can't easily find anything or remember shooting conditions. This is a #idea #idea/side-project that keeps nagging at me.

## Naming scheme

Standard format: `YYYY-MM-DD_CAMERA_FILM_ROLL-NUMBER_FRAME.tif`

Example: `2023-07-15_OM1_HP5_032_04.tif`

Fields:
- YYYY-MM-DD: shooting date (approximate if unsure)
- CAMERA: OM1 or X100V
- FILM: stock name (Portra400, HP5, Pro400H, etc.)
- ROLL-NUMBER: sequential 001-400
- FRAME: individual negative within roll

Store metadata in a companion JSON file per roll with exposure notes, location, and any processing notes.

- [x] Rename first 80 scans as test batch
- [ ] Write Python script to batch rename remaining files
- [ ] Build metadata template
- [ ] Sort by date and verify against contact sheets

## Contact sheets

Want a simple generator that reads the directory and creates PDF contact sheets - 20 thumbnails per page with filename and basic info. Should be scriptable enough to regenerate if I rename things. Could use PIL or ImageMagick.

Also planning to connect this with [[Photo captions]] - one-line notes per roll stored in markdown, just scene/mood/conditions. Nothing precious, just enough to jog memory.

- [ ] Write contact sheet generator (probably Python + PIL)
- [ ] Test on one full roll first
- [ ] Print a few sheets for the filing cabinet

Not urgent but keeping it here so I actually do it. The X100V has built-in metadata so those should be easier. The OM-1 negatives are the problem - no EXIF, just my notes from the time (or lack thereof).
