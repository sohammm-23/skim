from src.utils.exception import CustomException
from src.utils.logger import logging

from groq import Groq
import os
import sys
import glob
import shutil
import subprocess
from dotenv import load_dotenv
from datetime import datetime

load_dotenv()

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TRANSCRIPT_DIR = os.path.join(BASE_DIR, "data", "transcripts")
CHUNKS_DIR = os.path.join(BASE_DIR, "data", "audio", "chunks")

# Groq accepts files up to ~25MB; keep chunks comfortably below
MAX_UPLOAD_BYTES = 23 * 1024 * 1024
SEGMENT_SECONDS = 600  # 10 minutes per chunk

groq_api = os.getenv("GROK_API_KEY")
client = Groq(api_key=groq_api)


def locate_ffmpeg():
    return shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"


def prepare_audio(audio_path):
    """Compress audio to mono Opus (32 kbps); split into chunks if too big."""
    os.makedirs(CHUNKS_DIR, exist_ok=True)
    ffmpeg = locate_ffmpeg()
    base = os.path.splitext(os.path.basename(audio_path))[0]
    compressed = os.path.join(CHUNKS_DIR, f"{base}_compressed.opus")

    subprocess.run(
        [ffmpeg, "-y", "-i", audio_path, "-vn", "-ac", "1", "-ar", "48000",
         "-b:a", "32k", compressed],
        check=True, capture_output=True,
    )

    if os.path.getsize(compressed) <= MAX_UPLOAD_BYTES:
        return [compressed]

    # too large -> split into 10-minute segments (stream copy).
    # -reset_timestamps makes each chunk start at 0; without it Ogg chunks keep
    # the source timestamps and ffprobe reports their end time as duration,
    # which corrupts the per-chunk offsets in transcriber.transcribe().
    out_pattern = os.path.join(CHUNKS_DIR, f"{base}_%03d.opus")
    subprocess.run(
        [ffmpeg, "-y", "-i", compressed, "-f", "segment",
         "-segment_time", str(SEGMENT_SECONDS), "-reset_timestamps", "1",
         "-c", "copy", out_pattern],
        check=True, capture_output=True,
    )
    # glob needs wildcards, not printf-style %03d templates
    chunks = sorted(
        p for p in glob.glob(os.path.join(CHUNKS_DIR, f"{base}_*.opus"))
        if p != compressed
    )
    if not chunks:
        raise RuntimeError("Audio segmentation produced no chunks")
    return chunks


class TextGenerator:
    def __init__(self):
        pass

    def _prepare_audio(self, audio_path):
        return prepare_audio(audio_path)

    def intiatetextgenerator(self, audio_path):
        """Backward-compatible plain-text transcription (v1 pipeline)."""
        try:
            chunks = prepare_audio(audio_path)
            logging.info(f"Prepared {len(chunks)} audio chunk(s) for transcription")

            transcript_text = ""
            for chunk in chunks:
                with open(chunk, "rb") as file:
                    response = client.audio.transcriptions.create(
                        file=file,
                        model="whisper-large-v3",
                        response_format="text",
                    )
                transcript_text += response.strip() + "\n"
                logging.info(f"Transcribed chunk {chunk}")

            timestamp = datetime.now().strftime("%Y-%m-%d_%I-%M-%S_%p")
            os.makedirs(TRANSCRIPT_DIR, exist_ok=True)
            output_path = os.path.join(TRANSCRIPT_DIR, f"{timestamp}.txt")
            with open(output_path, "w", encoding="utf-8") as f:
                f.write(transcript_text)
            return output_path

        except Exception as e:
            raise CustomException(e, sys)


if __name__ == "__main__":
    obj = TextGenerator()
    a = obj.intiatetextgenerator(audio_path=sys.argv[1] if len(sys.argv) > 1 else "test_audio.wav")
    print("Transcript saved at:", a)
