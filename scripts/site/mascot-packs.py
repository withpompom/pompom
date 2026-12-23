"""Prepare the mascot downloads for a local preview or the deployment copy."""

import argparse
import hashlib
import io
import json
import os
import re
import zipfile
from pathlib import Path

SITE = Path(__file__).resolve().parents[2] / "site"
LOGOS = "pompom_logo_v1_2.zip"
KIT = "Pompom_print_kit_v1_0_1.zip"
PRINTS = ("Pompom_colour_v1_0.3mf", "Pompom_v1_0.stl", KIT)
LICENCE = """Pompom's {works} are licensed under CC BY 4.0.
https://creativecommons.org/licenses/by/4.0/

Credit: Pompom, withpompom.com

The name and the hamster identify Pompom. Please don't use them as your own project's logo.
"""
PACKS = [
    ("avatars", "1_0", "png", 1024, "Choose a profile picture with a colour background or a transparent one."),
    ("emoji", "1_0", "png", 128, "In Discord, go to Server Settings > Emoji > Upload Emoji."),
    ("stickers", "1_0", "png", 320, "In Discord, go to Server Settings > Stickers > Upload Sticker."),
    ("animations", "1_1", "gif", 320, "In Discord, go to Server Settings > Stickers > Upload Sticker. Or share a GIF in any chat."),
]


def add(archive, name, data):
    entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, data)


def licensed_kit(original):
    # Keep the original compressed streams so zlib versions cannot alter them.
    result = io.BytesIO(original.read_bytes())
    with zipfile.ZipFile(result, "a") as archive:
        if len(archive.namelist()) != 9 or archive.testzip() is not None:
            raise ValueError(f"{original}: expected the original nine-file print kit")
        terms = LICENCE.format(works="pictures and print files")
        add(archive, "Pompom_v1_0/LICENSE.txt", terms.encode())
    return result.getvalue()


def build_logos(root):
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        add(archive, "LOGO-USAGE.txt", (root / "logos/LOGO-USAGE.txt").read_bytes())
        for suffix in ("", "_transparent", "_horizontal"):
            for extension in ("png", "svg"):
                name = f"pompom_logo{suffix}_v1_1.{extension}"
                add(archive, name, (root / "logos" / name).read_bytes())
    return result.getvalue()


def build(root, folder, version, extension, size, tip):
    # The images are already compressed. Store them as-is, with fixed dates,
    # attributes and order, so the ZIP does not depend on the clock or zlib.
    page = (root / "index.html").read_text(encoding="utf-8")
    moods = re.findall(r'data-related="([^"]+)"[^>]*>\s*<img src="/mascot/emoji/(pompom_\w+)_v1_0.png"[^>]*alt="([^"]+)"', page)
    if len(moods) != 18 or len({name for _, name, _ in moods}) != 18:
        raise ValueError("Expected 18 different moods on the mascot page")
    backgrounds = "colour and transparent" if folder == "avatars" else "transparent"
    notes = [
        f"Pompom {folder} {version.replace('_', '.')}",
        f"18 moods of Pompom, the white hamster of the Pompom notebook (withpompom.com).",
        f"{extension.upper()}, {size} x {size}, {backgrounds}.",
        "", tip, "See LICENCE.txt for the credit and licence.", "",
    ]
    files = {}
    variants = ("", "_transparent") if folder == "avatars" else ("",)
    for emoji, name, alt in moods:
        for suffix in variants:
            image = root / folder / f"{name}{suffix}_v{version}.{extension}"
            files[f"{name}{suffix}.{extension}"] = image.read_bytes()
        label = f":{name}:" if folder == "emoji" else name.replace("_", " ").title()
        notes.append(f"{label}  {emoji}  {alt}")
    files["README.txt"] = ("\n".join(notes) + "\n").encode()
    files["LICENCE.txt"] = LICENCE.format(works="pictures").encode()
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        for name, data in files.items():
            add(archive, name, data)
    return result.getvalue()


def verify(path, data, expected):
    size = len(data)
    if size != expected["size"] or not 0 < size < 24_000_000:
        raise ValueError(f"{path}: size {size} bytes, expected {expected['size']} and under 24 MB")
    digest = hashlib.sha256(data).hexdigest()
    if digest != expected["sha256"]:
        raise ValueError(f"{path}: SHA-256 {digest}, expected {expected['sha256']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, default=SITE, help="site directory to prepare")
    parser.add_argument("--output", type=Path, help="override the destination directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--pictures-only", action="store_true", help="build the picture and logo packs")
    mode.add_argument("--kit", type=Path, help="add the licence to the original print ZIP only")
    mode.add_argument("--check", action="store_true", help="verify a filled preview without writing")
    args = parser.parse_args()
    root = args.site / "public/mascot"
    base = os.environ.get("POMPOM_SITE_FILES") or Path.home() / "dev/Pompom/site-files"
    source = Path(base) / "mascot"
    output = args.output or (source if args.kit else root)
    manifest = args.site / "mascot-files.json"
    files = json.loads(manifest.read_text(encoding="utf-8"))
    packs = {f"pompom_{p[0]}_v{p[1]}.zip": p for p in PACKS}
    pictures = [*packs, LOGOS]
    names = set(PRINTS) | set(pictures)
    if names != set(files):
        raise ValueError(f"{manifest}: missing or unexpected entries: {sorted(names ^ set(files))}")
    selected = [KIT] if args.kit else pictures if args.pictures_only else files
    if not args.check:
        output.mkdir(parents=True, exist_ok=True)
    for name in selected:
        path = output / name
        if not args.check:
            origin = path
            if args.kit:
                data = licensed_kit(args.kit)
            elif name == LOGOS:
                data = build_logos(root)
            elif name in packs:
                try:
                    data = build(root, *packs[name])
                except (OSError, ValueError) as error:
                    raise ValueError(f"cannot build {path}: {error}") from error
            else:
                origin = source / name
                if not origin.is_file():
                    raise ValueError(f"missing print file: {origin}")
                data = origin.read_bytes()
            verify(origin, data, files[name])
            path.write_bytes(data)
        # Check the bytes in the actual copy, including the files just written.
        data = path.read_bytes()
        verify(path, data, files[name])
        # deploy.sh uses these verified names and sizes for both live checks.
        print(name, len(data))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        raise SystemExit(f"mascot: {error}")
