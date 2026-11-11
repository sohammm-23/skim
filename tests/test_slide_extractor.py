import json
import os
import subprocess
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from src.components import slide_extractor as se

IMG_SIZE = (96, 64)


def _frame(draw_op):
    img = Image.new("RGB", IMG_SIZE, "white")
    d = ImageDraw.Draw(img)
    draw_op(d)
    return img


def _stripes(color, horizontal=False):
    def op(d):
        step = 8
        if horizontal:
            for y in range(0, IMG_SIZE[1], step):
                d.rectangle([0, y, IMG_SIZE[0], y + 3], fill=color)
        else:
            for x in range(0, IMG_SIZE[0], step):
                d.rectangle([x, 0, x + 3, IMG_SIZE[1]], fill=color)
    return op


def _circles(color):
    def op(d):
        for cx in range(8, IMG_SIZE[0], 24):
            for cy in range(8, IMG_SIZE[1], 24):
                d.ellipse([cx, cy, cx + 10, cy + 10], outline=color, width=2)
    return op


def test_group_slides_groups_then_drops_short(tmp_path):
    """Structure differs between groups (vertical vs horizontal stripes —
    pHash is luminance/structure-based; hue alone is invisible to it)."""
    frames = (
        [_stripes("red", horizontal=False)] * 5        # A: vertical, 0-40s
        + [_stripes("blue", horizontal=True)] * 12     # B: horizontal, 50-130s
        + [_stripes("red", horizontal=False)] * 3      # A again, 140-170s
    )
    samples = []
    for i, op in enumerate(frames):
        p = tmp_path / f"f{i:03d}.png"
        _frame(op).save(p)
        samples.append((i * 10.0, str(p)))

    groups = se.group_slides(samples, min_group_seconds=40.0, threshold=6,
                             interval=10.0)
    # actual group math (10s interval, ts_end is exclusive):
    #   A1: ts 0-40   => 5 frames  = 50s
    #   B : ts 50-160 => 12 frames = 120s
    #   A2: ts 170-190 => 3 frames = 30s
    groups = se.group_slides(samples, min_group_seconds=40.0, threshold=6,
                             interval=10.0)
    assert len(groups) == 2, groups  # A2 (30s) < 40s minimum -> dropped
    assert [g["ts_start"] for g in groups] == [0.0, 50.0]
    assert [g["seconds"] for g in groups] == [50.0, 120.0]

    real_groups = se.group_slides(samples, min_group_seconds=15.0, threshold=6,
                                  interval=10.0)
    assert len(real_groups) == 3, real_groups  # all three survive
    assert real_groups[2]["seconds"] == 30.0

    strict = se.group_slides(samples, min_group_seconds=110.0, threshold=6,
                             interval=10.0)
    assert len(strict) == 1, "only the 120s group survives a 110s minimum"
    assert strict[0]["seconds"] == 120.0


def test_single_short_sample_yields_nothing(tmp_path):
    p = tmp_path / "only.png"
    _frame(_circles("green")).save(p)
    groups = se.group_slides([(0.0, str(p))], min_group_seconds=15.0,
                             interval=10.0)
    assert groups == []


def test_no_hash_drift_chaining_between_different_slides(tmp_path):
    """Regression: comparing against the group's LATEST hash let one slide
    slowly morph into the next without splitting. Anchor to first frame."""
    def half_fill(color):
        def op(d):
            d.rectangle([0, 0, IMG_SIZE[0] // 2, IMG_SIZE[1]], fill=color)
        return op

    frames = (
        [_stripes("black", horizontal=False)] * 2
        + [half_fill("black")] * 2
    )
    samples = []
    for i, op in enumerate(frames):
        p = tmp_path / f"g{i}.png"
        _frame(op).save(p)
        samples.append((i * 10.0, str(p)))
    groups = se.group_slides(samples, min_group_seconds=20.0, threshold=6,
                             interval=10.0)
    assert len(groups) == 2, groups
    assert groups[0]["ts_start"] == 0 and groups[1]["ts_start"] == 20

def test_talking_head_filter_flags_busy_frames(tmp_path):
    """Modal-color dominance: slides = one flat background; busy frames = no
    dominant color."""
    busy = tmp_path / "busy.png"
    img = Image.new("RGB", IMG_SIZE)
    d = ImageDraw.Draw(img)
    for x in range(0, IMG_SIZE[0]):
        for y in range(0, IMG_SIZE[1], 2):
            d.point((x, y), fill=((x * 17) % 251, (y * 31) % 249, (x * y) % 253))
    img.save(busy)
    flat = tmp_path / "flat.png"
    Image.new("RGB", IMG_SIZE, "snow").save(flat)
    slidey = tmp_path / "slidey.png"
    sl = Image.new("RGB", IMG_SIZE, "white")
    sd = ImageDraw.Draw(sl)
    sd.line([(0, 30), (IMG_SIZE[0], 30)], fill="black", width=2)  # title + line
    sl.save(slidey)
    assert not se._looks_like_slide(str(busy)), "busy frame must be filtered"
    assert se._looks_like_slide(str(flat))
    assert se._looks_like_slide(str(slidey)), "text-on-flat-bg is a slide"


def test_ocr_reads_rendered_text(tmp_path):
    img = Image.new("RGB", (400, 80), "white")
    d = ImageDraw.Draw(img)
    d.text((10, 25), "NEURAL NETWORKS 101", fill="black")
    p = tmp_path / "ocr.png"
    img.save(p)
    assert "neural" in se.ocr_image(str(p)).lower()


def _make_test_video(path, seconds=8, pattern="testsrc"):
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i",
         f"{pattern}=duration={seconds}:size=320x240:rate=2",
         "-pix_fmt", "yuv420p", str(path)],
        check=True, capture_output=True,
    )


def test_extract_slides_end_to_end(tmp_path):
    """Integration: synthetic video -> thumbs -> groups -> full-res + OCR + json."""
    video = tmp_path / "in.mp4"
    _make_test_video(video)
    out_dir = tmp_path / "slides"

    slides = se.extract_slides(str(video), out_dir=str(out_dir),
                               interval=1.0, min_group_seconds=1.0)
    assert slides, "expected at least one slide group"
    for s in slides:
        img_path = os.path.join(se.BASE_DIR, s["image"]) if not os.path.isabs(s["image"]) else s["image"]
        assert os.path.exists(img_path), f"missing {s['image']}"
        assert s["seconds"] >= 1.0
        assert isinstance(s["ocr_text"], str)
        assert "complex" in s
    data = json.loads((out_dir / "slides.json").read_text())
    assert len(data) == len(slides)
    # thumbs cleaned up
    tmp_thumbs = str(Path(se.TMP_DIR_BASE) / "slides")
    assert not os.path.isdir(tmp_thumbs), "temp thumbs must be removed"


def test_sample_frames_timestamps_increase(tmp_path):
    video = tmp_path / "in.mp4"
    _make_test_video(video, seconds=6)
    samples = se.sample_frames(str(video), str(tmp_path / "t"), interval=2.0)
    ts = [s[0] for s in samples]
    assert ts == sorted(ts)
    assert all(os.path.exists(p) for _, p in samples)
    assert len(samples) >= 2
