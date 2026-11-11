import os
from datetime import datetime
from yt_dlp import YoutubeDL
from src.utils.exception import CustomException
import sys

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUTPUT_FOLDER = os.path.join(BASE_DIR, "data", "youtube")


def _fmt_progress(got, total):
    mb = lambda b: (b or 0) / (1024 * 1024)
    return f"{mb(got):.0f}/{mb(total):.0f}MB" if total else f"{mb(got):.0f}MB"


def _hook(progress_cb, tag):
    def hook(d):
        if not progress_cb:
            return
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            try:
                progress_cb(tag, _fmt_progress(d.get("downloaded_bytes"), total))
            except Exception:
                pass
        elif d.get("status") == "finished":
            try:
                progress_cb(tag, "converting…")
            except Exception:
                pass
    return hook


def resolution_ladder(duration):
    """Resolution caps by lecture length — long videos stay cheap to fetch."""
    if duration and duration > 5400:   # >1.5h
        return [720, 480]
    if duration and duration > 2700:   # >45min
        return [720, 480, 1080]
    return [1080, 720, 480]


class AudioFromYT:
    def __init__(self):
        pass

    def audio(self, link, progress=None, progress_tag="audio"):
        try:
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            os.makedirs(OUTPUT_FOLDER, exist_ok=True)
            temp_path = os.path.join(OUTPUT_FOLDER, f"{timestamp}.%(ext)s")

            ydl_opts = {
                "format": "bestaudio/best",
                "outtmpl": temp_path,
                # convert to real MP3 instead of just renaming the container
                "postprocessors": [{
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "192",
                }],
                "quiet": True,
                "no_warnings": True,
                "progress_hooks": [_hook(progress, progress_tag)],
            }

            with YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(link, download=True)
                downloaded_file = ydl.prepare_filename(info)

            base = os.path.splitext(downloaded_file)[0]
            final_mp3 = base + ".mp3"
            if not os.path.exists(final_mp3):
                raise RuntimeError(f"Audio extraction failed; no MP3 created for {downloaded_file}")

            logging_safe = f"Downloaded YouTube audio to {final_mp3}"
            print(logging_safe)
            return final_mp3

        except Exception as e:
            print("Download error:", e)
            raise CustomException(e, sys)

    def video(self, link, heights=None, progress=None, progress_tag="video"):
        """Download the best available video stream for frame extraction.
        Resolution ladder adapts to lecture length (clear diagrams on short
        videos; long ones stay bounded in download time). Files download once.
        """
        def ladder_for(duration):
            if duration and duration > 5400:   # >1.5h
                return [720, 480]
            if duration and duration > 2700:   # >45min
                return [720, 480, 1080]
            return [1080, 720, 480]
        try:
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            os.makedirs(OUTPUT_FOLDER, exist_ok=True)
            temp_path = os.path.join(OUTPUT_FOLDER, f"video_{timestamp}.%(ext)s")

            # cheap metadata probe -> resolution ladder by lecture length
            with YoutubeDL({"quiet": True, "no_warnings": True}) as pdl:
                pre = pdl.extract_info(link, download=False)
            duration = (pre or {}).get("duration")
            if progress:
                try:
                    progress(progress_tag, f"{(duration or 0) // 60:.0f} min film")
                except Exception:
                    pass
            heights = heights or resolution_ladder(duration)

            formats = [
                f"bestvideo[height<={h}][ext=mp4]/bestvideo[height<={h}]"
                for h in heights
            ] + ["best"]
            ydl_opts = {
                "format": "/".join(formats),
                "outtmpl": temp_path,
                "quiet": True,
                "no_warnings": True,
                "progress_hooks": [_hook(progress, progress_tag)],
            }
            with YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(link, download=True)
                downloaded_file = ydl.prepare_filename(info)

            print(f"Downloaded YouTube video ({info.get('height', '?')}p) to {downloaded_file}")
            return downloaded_file

        except Exception as e:
            print("Download error:", e)
            raise CustomException(e, sys)


if __name__ == "__main__":
    obj = AudioFromYT()
    res = obj.audio("https://www.youtube.com/watch?v=6M5VXKLf4D4")
    print(res)
