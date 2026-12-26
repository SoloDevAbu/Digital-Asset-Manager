"""Build 10K original synthetic test fonts. Never install the generated files.

Requires Python fontTools. Thirty-two distinct stroke patterns and four weights
exercise native registration. Fixed-width name records keep generation quick.
"""
from io import BytesIO
from pathlib import Path
import sys
import struct

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.sfnt import calcChecksum


def template(weight, pattern):
    fb = FontBuilder(1000, isTTF=True)
    cmap = {c: f"g{c}" for c in range(32, 127)}
    glyphs = {}
    for code, name in [(0, ".notdef"), *cmap.items()]:
        pen = TTGlyphPen(None)
        if code != 32:
            for i in range(3):
                x = 40 + i * 190
                top = 720 - ((code + pattern) >> (i * 2) & 3) * 90
                span = 30 + weight // 10
                pen.moveTo((x, 0))
                pen.lineTo((x, top))
                pen.lineTo((x + span, top))
                pen.lineTo((x + span, 0))
                pen.closePath()
        glyphs[name] = pen.glyph()
    fb.setupGlyphOrder(list(glyphs))
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics({k: (620, 40) for k in glyphs})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    style = {300: "Light", 400: "Regular", 500: "Medium", 700: "Bold"}[weight]
    fb.setupNameTable(dict(familyName="Fixture 9999", styleName=style,
                           fullName="Fixture 9999 " + style, psName="Fixture9999-" + style))
    fb.setupOS2(usWeightClass=weight, sTypoAscender=800, sTypoDescender=-200,
                usWinAscent=800, usWinDescent=200)
    fb.setupPost(isFixedPitch=1)
    fb.setupMaxp()
    fb.font["head"].created = fb.font["head"].modified = 3800000000
    fb.font.recalcTimestamp = False
    stream = BytesIO()
    fb.save(stream)
    data = bytearray(stream.getvalue())
    tables = TTFont(BytesIO(data)).reader.tables
    head = tables["head"].offset
    start = tables["name"].offset
    end = start + tables["name"].length
    name = bytes(data[start:end])
    record = 12 + sorted(tables).index("name") * 16 + 4

    def generate(n):
        tag = f"{n:04d}"
        value = name.replace(b"9999", tag.encode()).replace(
            "9999".encode("utf-16be"), tag.encode("utf-16be"))
        data[start:end] = value
        struct.pack_into(">I", data, record, calcChecksum(value))
        struct.pack_into(">I", data, head + 8, 0)
        struct.pack_into(">I", data, head + 8, (0xB1B0AFBA - calcChecksum(data)) & 0xFFFFFFFF)
        return data

    return generate


root = Path(sys.argv[1])
root.mkdir()
(root / "first").mkdir()
for variant in range(32):
    for weight in (300, 400, 500, 700):
        make = template(weight, variant)
        for i in range(variant, 2500, 32):
            destination = root / "first" if i < 250 else root
            (destination / f"Fixture-{i:04d}-{weight}.ttf").write_bytes(make(i))
