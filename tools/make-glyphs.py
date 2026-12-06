"""Генерирует glyphs.js: контуры цифр, точки и пробела шрифта ABeeZee для вставки на этикетку.

Запуск: python3 tools/make-glyphs.py ABeeZee-Regular.ttf glyphs.js
Ось Y перевёрнута (как в SVG), чтобы pdf-lib drawSvgPath рисовал от базовой линии.
"""
import json
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

CHARS = "0123456789. "

font = TTFont(sys.argv[1])
glyph_set = font.getGlyphSet()
cmap = font.getBestCmap()
chars = {}
for ch in CHARS:
    name = cmap[ord(ch)]
    pen = SVGPathPen(glyph_set)
    glyph_set[name].draw(TransformPen(pen, (1, 0, 0, -1, 0, 0)))
    glyph = font["glyf"][name]
    has_ink = glyph.numberOfContours != 0
    chars[ch] = {
        "advance": font["hmtx"][name][0],
        "xMin": glyph.xMin if has_ink else 0,
        "xMax": glyph.xMax if has_ink else 0,
        "path": pen.getCommands(),
    }

data = {"unitsPerEm": font["head"].unitsPerEm, "chars": chars}
with open(sys.argv[2], "w", encoding="utf-8") as out:
    out.write("// Сгенерировано tools/make-glyphs.py из ABeeZee-Regular.ttf (SIL Open Font License, fonts/OFL.txt).\n")
    out.write("export const GLYPHS = " + json.dumps(data, ensure_ascii=False) + ";\n")
