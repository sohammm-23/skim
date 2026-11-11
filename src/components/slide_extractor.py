"""Extract unique slide/diagram frames from a video.

Pipeline (fast, local, free):
 1. Sample tiny thumbnails at a fixed interval (ffmpeg, one pass).
 2. Group consecutive perceptually-similar thumbs (pHash).
    -> each long group = a slide the presenter left on screen
 3. Grab one full-res frame per group.
 4. OCR each slide (tesseract).
Output: list of slide records + slides.json
"""
import json
import os
import shutil
import subprocess

from PIL import Image
import imagehash
import pytesseract

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_OUT = os.path.join(BASE_DIR, "data", "slides")
TMP_DIR_BASE = os.path.join(BASE_DIR, "data", "tmp")


def locate_ffmpeg():
    return shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"


def _probe_duration(video_path):
    r = subprocess.run(
        [locate_ffmpeg().replace("ffmpeg", "ffprobe"), "-v", "error",
         "-show_entries", "format=duration", "-of", "csv=p=0", video_path],
        capture_output=True, text=True, check=True,
    )
    return float(r.stdout.strip())


def sample_frames(video_path, thumbs_dir, interval=10.0, width=160):
    """Decode video once at tiny size, saving ~duration/interval thumbs.

    Returns sorted list of (timestamp, path). Timestamps are approximate
    (index * interval) — good enough to link speech, not frame-exact.
    """
    os.makedirs(thumbs_dir, exist_ok=True)
    pattern = os.path.join(thumbs_dir, "thumb_%04d.jpg")
    subprocess.run(
        [locate_ffmpeg(), "-y", "-i", video_path,
         "-vf", f"fps=fps=1/{interval},scale={width}:-2",
         "-q:v", "5", pattern],
        check=True, capture_output=True,
    )
    samples = []
    for name in sorted(os.listdir(thumbs_dir)):
        if name.startswith("thumb_") and name.endswith(".jpg"):
            idx = int(name.split("_")[1].split(".")[0])
            samples.append((idx * interval, os.path.join(thumbs_dir, name)))
    samples.sort()
    return samples


def _hash_image(path, hasher=imagehash.phash, hash_size=16):
    with Image.open(path) as img:
        return hasher(img.convert("RGB"), hash_size=hash_size)


def group_slides(samples, min_group_seconds=15.0, threshold=10, interval=10.0):
    """Group consecutive thumbs with hamming(pHash) <= threshold.

    A group = "the same slide was on screen for this period".
    Groups shorter than min_group_seconds are dropped (face shots,
    camera pans, quick transitions).
    Returns [{ts_start, ts_end, seconds, thumb}]
    """
    if not samples:
        return []
    groups, cur = [], {"ts_start": samples[0][0], "ts_end": samples[0][0],
                       "thumbs": [samples[0][1]], "hash": _hash_image(samples[0][1])}
    anchor_hash = cur["hash"]  # compare against the group's first frame,
    # never against the previous frame — prevents hash-drift chaining
    for ts, path in samples[1:]:
        h = _hash_image(path)
        if (h - anchor_hash) <= threshold:
            cur["ts_end"] = ts
            cur["thumbs"].append(path)
        else:
            groups.append(cur)
            cur = {"ts_start": ts, "ts_end": ts, "thumbs": [path], "hash": h}
            anchor_hash = h
    groups.append(cur)

    result = []
    for g in groups:
        seconds = g["ts_end"] - g["ts_start"] + interval
        if seconds < min_group_seconds:
            continue
        result.append({
            "ts_start": round(g["ts_start"], 1),
            "ts_end": round(g["ts_end"] + interval, 1),
            "seconds": round(seconds, 1),
            "thumb": g["thumbs"][0],  # representative mid-group frame
        })
    return result


def _looks_like_slide(image_path, min_background_dominance=0.55):
    """Cheap talking-head filter: presentation slides are dominated by one
    flat background color; faces/rooms/busy frames are not. Returns True
    when the modal-color pixel fraction is high enough."""
    from collections import Counter
    with Image.open(image_path) as img:
        px = list(img.convert("RGB").resize((64, 64)).getdata())
    top = Counter(px).most_common(1)[0][1]
    return (top / len(px)) >= min_background_dominance


def grab_full_res(video_path, ts, out_path, quality=2):
    """Grab one full-res frame near ts, backing off earlier if the seek
    lands past the video's end (exit 234)."""
    candidates = [ts, ts - 1.0, ts - 2.0, max(0.0, ts - 5.0)]
    last_err = None
    for cand in candidates:
        if cand < 0:
            continue
        r = subprocess.run(
            [locate_ffmpeg(), "-y", "-ss", str(cand), "-i", video_path,
             "-frames:v", "1", "-q:v", str(quality), out_path],
            capture_output=True,
        )
        if r.returncode == 0 and os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            return out_path
        last_err = r
    raise RuntimeError(f"Could not grab frame at {ts}: {last_err.stderr[-300:] if last_err else '?'}")


def ocr_image(image_path):
    try:
        text = pytesseract.image_to_string(Image.open(image_path))
        return " ".join(text.split())
    except Exception:
        return ""


def extract_slides(video_path, out_dir=DEFAULT_OUT, interval=10.0,
                   min_group_seconds=15.0, keep_raw=False):
    """Full slide-extraction pass. Returns list of slide dicts and writes
    slides.json + slide images into out_dir."""
    os.makedirs(out_dir, exist_ok=True)
    tmp_thumbs = os.path.join(TMP_DIR_BASE, os.path.basename(out_dir) or "thumbs")
    samples = sample_frames(video_path, tmp_thumbs, interval=interval)
    groups = group_slides(samples, min_group_seconds=min_group_seconds,
                          threshold=10, interval=interval)

    slides = []
    for i, g in enumerate(groups):
        img_path = os.path.join(out_dir, f"slide_{i:02d}_t{int(g['ts_start'])}s.jpg")
        grab_full_res(video_path, g["ts_start"] + g["seconds"] / 2, img_path)
        ocr = ocr_image(img_path)
        slides.append({
            "index": i,
            "image": os.path.relpath(img_path, BASE_DIR),
            "ts_start": g["ts_start"],
            "ts_end": g["ts_end"],
            "seconds": g["seconds"],
            # low OCR text + long on-screen = candidate for the VLM pass later
            "complex": len(ocr.split()) < 5 and g["seconds"] > 30,
            "ocr_text": ocr,
        })

    with open(os.path.join(out_dir, "slides.json"), "w", encoding="utf-8") as f:
        json.dump(slides, f, indent=2, ensure_ascii=False)

    if not keep_raw:
        shutil.rmtree(tmp_thumbs, ignore_errors=True)
    return slides


if __name__ == "__main__":
    import sys
    result = extract_slides(sys.argv[1])
    print(json.dumps(result, indent=2, ensure_ascii=False)[:2000])
