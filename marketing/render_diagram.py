"""Render skim's architecture diagram in the GoodNotes theme (PIL, deterministic)."""
import math
from PIL import Image, ImageDraw, ImageFont

W, H = 1800, 1080
PAPER = "#fdf6df"
GRID = (122, 104, 49, 30)
INK = "#2a2418"
DIM = "#7a7047"
MARK = {"def": "#ffd97d", "imp": "#ffb3ab", "mis": "#b6e3b6", "exa": "#cfe3ff",
        "purple": "#efe9ff"}
MARKER = "/System/Library/Fonts/Supplemental/Marker Felt.ttf"
HAND = "/System/Library/Fonts/Supplemental/Chalkboard.ttf"


def font(size, kind=HAND):
    try:
        return ImageFont.truetype(kind, size)
    except OSError:
        return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size)


def box(d, x, y, w, h, title, lines, accent="#2a2418", fill="white",
        title_size=32, body_size=23, title_color=INK):
    d.rounded_rectangle((x, y, x + w, y + h), radius=20, fill=fill,
                        outline=accent, width=5)
    d.text((x + 20, y + 14), title, font=font(title_size, MARKER), fill=title_color)
    ty = y + 14 + title_size + 8
    for line in lines:
        d.text((x + 26, ty), line, font=font(body_size), fill="#4a4334")
        ty += body_size + 6


def arrow(d, pts, color=INK, width=5):
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        d.line((x1, y1, x2, y2), fill=color, width=width)
    (x1, y1), (x2, y2) = pts[-2], pts[-1]
    ang = math.atan2(y2 - y1, x2 - x1)
    for s in (-0.45, 0.45):
        d.line((x2, y2, x2 - 20 * math.cos(ang + s), y2 - 20 * math.sin(ang + s)),
               fill=color, width=width)


img = Image.new("RGB", (W, H), PAPER)
d = ImageDraw.Draw(img)
for gx in range(0, W, 30):
    d.line((gx, 0, gx, H), fill=GRID)
for gy in range(0, H, 30):
    d.line((0, gy, W, gy), fill=GRID)

d.text((60, 38), "skim", font=font(56, MARKER), fill="#b020a0")
d.text((195, 56), "video to notes    ·    architecture", font=font(30), fill=DIM)

# ---- row 1: input -> ffmpeg
box(d, 60, 170, 300, 140, "Input",
    ["YouTube link", "or local video"], accent="#e0a800", fill=MARK["def"])
box(d, 430, 150, 360, 180, "ffmpeg",
    ["compress to mono Opus", "auto-chunk: 10 minutes", "cuts snap to speech pauses"],
    accent="#e05a4e", fill=MARK["imp"])

# ---- parallel column (left, below) — fed by a left-margin spine
box(d, 60, 430, 380, 165, "Whisper  (parallel)",
    ["timestamped transcript", "per-segment start / end", "chunk offsets merged"],
    accent="#4a6fe0", fill=MARK["exa"])
box(d, 60, 660, 380, 195, "Diagrams  (parallel)",
    ["static-frame grouping", "pHash dedup: unique slides", "tesseract OCR",
     "frames the presenter parked on"], accent="#3f8f3f", fill=MARK["mis"])

# ---- engine (center)
box(d, 560, 450, 480, 290, "Notes engine  (map-reduce LLM)",
    ["pause-aware splits · zero LLM calls",
     "1 call per section — sees only",
     "its text + its slides (OCR)",
     "titles · terms · callouts · Q&A",
     "diagram captions in context",
     "master merge: summaries only"],
    accent="#7c5cff", fill=MARK["purple"], title_color="#5f3fd0")

# ---- notes.json (below engine)
box(d, 600, 810, 380, 110, "notes.json",
    ["one structured source of truth"], accent="#e0a800", fill=MARK["def"])

# ---- outputs (right column)
outs = [
    (300, "HTML", ["self-contained · editable", "+ public share link"],
     "#e05a4e", MARK["imp"]),
    (490, "PDF", ["paginated · print-ready"], "#e0a800", MARK["def"]),
    (680, "Obsidian", ["hub + concept notes", "graph builds itself"],
     "#3f8f3f", MARK["mis"]),
    (870, "Notion", ["callouts + colors via API"], "#4a6fe0", MARK["exa"]),
]
for y, name, lines, accent, fill in outs:
    box(d, 1180, y, 280, 150, name, lines, accent=accent, fill=fill)

# ---- arrows (clean routing, no box crossings)
arrow(d, [(360, 240), (425, 240)])                                  # input -> ffmpeg
# ffmpeg down the LEFT margin spine, feeding both parallel boxes
arrow(d, [(790, 240), (880, 240), (880, 330), (25, 330), (25, 512), (55, 512)])
arrow(d, [(25, 512), (25, 757), (55, 757)])
# parallel results into engine
arrow(d, [(440, 512), (555, 512)])
arrow(d, [(440, 757), (555, 700)])
# engine -> notes.json
arrow(d, [(790, 740), (790, 805)])
# notes.json -> right spine -> outputs
arrow(d, [(980, 865), (1100, 865), (1100, 375)])
for y in (375, 565, 755, 945):
    arrow(d, [(1100, y), (1175, y)])

img.save("marketing/architecture.png")
print("saved marketing/architecture.png")
