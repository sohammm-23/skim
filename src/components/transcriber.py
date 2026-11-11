"""Timestamped transcription via Groq Whisper (Phase 3).

Uses the same compress/chunk audio pipeline as v1, but requests
verbose_json so every segment carries start/end timestamps. Chunk
boundaries are handled with per-chunk ffprobe durations so the merged
transcript has continuous absolute timestamps.

Output (data/transcripts/<ts>/transcript.json):
  {"duration": float, "segments": [{"start", "end", "text"}, ...],
   "text": str, "chunk_count": int}
Plus a plain .txt in the same folder.
"""
import json
import os
import sys
import time
from datetime import datetime

from dotenv import load_dotenv
from src.utils.exception import CustomException
from src.utils.logger import logging
from src.components.text_generater import prepare_audio, locate_ffmpeg, client

load_dotenv()

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TRANSCRIPT_DIR = os.path.join(BASE_DIR, "data", "transcripts")
WHISPER_MODEL = "whisper-large-v3"


def ffprobe_duration(path):
    import shutil
    import subprocess
    ffprobe = shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe"
    res = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", path],
        check=True, capture_output=True, text=True,
    )
    return float(res.stdout.strip())


def normalize_segment(raw, offset=0.0):
    """Accept dict-style or SDK-object style segments; add chunk offset."""
    if isinstance(raw, dict):
        s, e, t = raw.get("start", 0), raw.get("end", 0), raw.get("text", "")
    else:
        s, e, t = getattr(raw, "start", 0), getattr(raw, "end", 0), getattr(raw, "text", "")
    text = str(t).strip()
    if not text:
        return None
    return {
        "start": round(float(s) + offset, 2),
        "end": round(float(e) + offset, 2),
        "text": text,
    }


def merge_chunk_segments(chunk_results):
    """chunk_results: [(offset, raw_segments), ...] in time order."""
    merged = []
    for offset, raw_segments in sorted(chunk_results, key=lambda x: x[0]):
        for seg in raw_segments:
            norm = normalize_segment(seg, offset=offset)
            if norm:
                merged.append(norm)
    merged.sort(key=lambda s: s["start"])
    return merged


def transcript_text(segments):
    """Full text as one flowing block (segments keep the structure)."""
    return " ".join(s["text"] for s in segments).strip()


def call_with_retries(fn, attempts=4, base_wait=5, max_wait=60):
    """Groq 429 handling: honor retry-after, exponential backoff otherwise."""
    last = None
    for i in range(attempts):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001 - inspect, then re-raise
            last = e
            status = getattr(e, "status_code", None)
            retry_after = None
            resp = getattr(e, "response", None)
            headers = getattr(resp, "headers", None)
            if headers and headers.get("retry-after"):
                try:
                    retry_after = float(headers["retry-after"])
                except (TypeError, ValueError):
                    retry_after = None
            is_429 = status == 429 or "429" in str(e)
            if i == attempts - 1 or not is_429:
                raise
            wait = min(retry_after or base_wait * (2 ** i), max_wait)
            logging.info(f"Whisper 429; retry {i + 1} in {wait}s")
            time.sleep(wait)
    raise last  # pragma: no cover


def transcribe(audio_path, out_dir=TRANSCRIPT_DIR, model=WHISPER_MODEL):
    """Full transcription pass -> transcript.json + .txt. Returns paths dict."""
    try:
        chunks = prepare_audio(audio_path)
        logging.info(f"Transcribing {len(chunks)} chunk(s) from {audio_path}")

        results, total = [], 0.0
        for chunk in chunks:
            offset = total
            total += ffprobe_duration(chunk)
            with open(chunk, "rb") as f:
                resp = call_with_retries(
                    lambda f=f: client.audio.transcriptions.create(
                        file=f, model=model, response_format="verbose_json",
                    )
                )
            raw_segments = (
                resp.get("segments", []) if isinstance(resp, dict)
                else getattr(resp, "segments", None) or []
            )
            results.append((offset, raw_segments))
            logging.info(f"Chunk done: {chunk} @ offset {offset:.1f}s")

        segments = merge_chunk_segments(results)
        text = transcript_text(segments)

        timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        out_dir = os.path.join(out_dir, timestamp)
        os.makedirs(out_dir, exist_ok=True)
        json_path = os.path.join(out_dir, "transcript.json")
        txt_path = os.path.join(out_dir, "transcript.txt")

        with open(json_path, "w", encoding="utf-8") as f:
            json.dump({
                "duration": round(total, 2),
                "chunk_count": len(chunks),
                "segments": segments,
                "text": text,
            }, f, ensure_ascii=False, indent=2)
        with open(txt_path, "w", encoding="utf-8") as f:
            f.write(text + "\n")

        logging.info(f"Transcript: {json_path} ({len(segments)} segments)")
        return {"json": json_path, "txt": txt_path, "duration": round(total, 2),
                "segments": len(segments)}

    except Exception as e:
        raise CustomException(e, sys)


if __name__ == "__main__":
    audio = sys.argv[1] if len(sys.argv) > 1 else "test_audio.wav"
    print(transcribe(audio))
