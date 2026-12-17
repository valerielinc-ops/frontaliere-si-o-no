#!/usr/bin/env python3
"""Genera lib/font-metrics.json dalle larghezze di avanzamento dei woff2 inclusi.

Serve a compose.mjs per l'auto-fit dei testi senza un browser (stima in Node,
con margine di sicurezza). Si rilancia solo se cambiano i font:

    python3 -m venv /tmp/fv && /tmp/fv/bin/pip install fonttools brotli
    /tmp/fv/bin/python scripts/social-video/tools/gen-font-metrics.py

Niente kerning: il margine lo copre (vedi FIT_SAFETY in lib/compose-text.mjs).
"""
import json, os, sys
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, "..", "assets", "fonts")
OUT = os.path.join(HERE, "..", "lib", "font-metrics.json")
FILES = {
    "display-700": "SpaceGrotesk-700.woff2",
    "display-500": "SpaceGrotesk-500.woff2",
    "text-700": "Inter-700.woff2",
    "text-500": "Inter-500.woff2",
}
RANGES = [(0x20, 0x17F), (0x2010, 0x2027), (0x2030, 0x203A), (0x20AC, 0x20AC), (0x2190, 0x2193)]
out = {}
for key, name in FILES.items():
    f = TTFont(os.path.join(FONTS, name))
    upm = f["head"].unitsPerEm
    cmap = f.getBestCmap()
    hmtx = f["hmtx"]
    widths = {}
    for lo, hi in RANGES:
        for cp in range(lo, hi + 1):
            g = cmap.get(cp)
            if g is not None:
                widths[chr(cp)] = round(hmtx[g][0] * 1000 / upm)
    out[key] = {"upm": 1000, "widths": widths, "fallback": round(sum(widths.values()) / len(widths))}
    print(key, upm, len(widths), file=sys.stderr)
with open(OUT, "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
