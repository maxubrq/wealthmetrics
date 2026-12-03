"""Subset the two brand fonts to the glyphs the app uses and write woff2 into app/fonts/.

Usage (needs fonttools + brotli):  python3 fonts/subset-fonts.py
Sources stay in fonts/source/ unchanged; output goes to app/fonts/ (used by next/font/local)
and fonts/web/ (the distributable copy). See DESIGN_STYLE.md v2 §2.2.

Licensing (SIL OFL 1.1): a subset is a "Modified Version". Cascadia declares the Reserved
Font Name "Cascadia Code", so the subset is renamed to "NW Mono". CDA Independence declares
no reserved name and keeps its own.
"""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
OUTS = [ROOT / 'app' / 'fonts', ROOT / 'fonts' / 'web']

UNICODES = (
    list(range(0x20, 0x7F))        # Basic Latin
    + list(range(0xA0, 0x100))     # Latin-1 (·, ×, nbsp)
    + list(range(0x100, 0x180))    # Latin Extended-A (ă, đ, ĩ, ũ)
    + [0x1A0, 0x1A1, 0x1AF, 0x1B0] # Ơ ơ Ư ư
    + list(range(0x300, 0x324))    # combining marks used by Vietnamese
    + list(range(0x1EA0, 0x1EFA))  # Vietnamese precomposed
    + [0x2009, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026,
       0x20AB, 0x2190, 0x2191, 0x2192, 0x2193, 0x2212]  # thin space, dashes, quotes, …, ₫, arrows, minus
)

# Axis limits: only what §2.2 uses (no slant; weights 400–700). Fewer deltas, smaller file.
FONTS = [
    ('fonts/source/CDA_Independence/Variable/CDAIndependenceVAR.ttf', 'cda-independence.woff2', None,
     {'slnt': 0, 'wght': (400, 700)}),
    ('fonts/source/Cascadia_Mono/CascadiaMono-VariableFont_wght.ttf', 'nw-mono.woff2', 'NW Mono',
     {'wght': (400, 700)}),
]

def rename(font, family):
    for rec in font['name'].names:
        if rec.nameID in (1, 16):
            rec.string = family
        elif rec.nameID in (4,):
            rec.string = f'{family} Regular'
        elif rec.nameID in (6,):
            rec.string = family.replace(' ', '') + '-Regular'

def main():
    for out in OUTS:
        out.mkdir(parents=True, exist_ok=True)
    for src, dst, family, limits in FONTS:
        opts = subset.Options()
        opts.flavor = 'woff2'
        opts.layout_features = ['tnum', 'pnum', 'kern', 'liga', 'ccmp', 'locl', 'mark', 'mkmk', 'case', 'zero']
        opts.name_IDs = ['*']
        opts.notdef_outline = True
        font = TTFont(ROOT / src)
        sub = subset.Subsetter(opts)
        sub.populate(unicodes=UNICODES)
        sub.subset(font)
        # Subset first, then limit axes: instancing a lazily-loaded gvar before subsetting fails.
        font = instancer.instantiateVariableFont(font, limits)
        if family:
            rename(font, family)
        font.flavor = 'woff2'
        for out in OUTS:
            font.save(out / dst)
        print(f'{dst}: {(OUTS[0] / dst).stat().st_size // 1024} KB')

if __name__ == '__main__':
    main()
