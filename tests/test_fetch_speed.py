from types import SimpleNamespace

import pytest

import skim
from src.datatransporter import youtudedata as ytd


# ---------- progress formatting (pure) ----------

def test_fmt_progress_with_total():
    got = 30 * 1024 * 1024
    total = 56 * 1024 * 1024
    assert ytd._fmt_progress(got, total) == "30/56MB"


def test_fmt_progress_no_total():
    assert ytd._fmt_progress(1024 * 1024, None) == "1MB"


def test_progress_hook_reports_and_swallows():
    out = {}
    ytd._hook(lambda t, s: out.__setitem__(t, s), "video")({
        "status": "downloading", "downloaded_bytes": 10 * 1024 * 1024,
        "total_bytes": 20 * 1024 * 1024})
    assert out["video"] == "10/20MB"
    ytd._hook(lambda t, s: out.__setitem__(t, s), "video")({
        "status": "finished"})
    assert out["video"] == "converting…"
    # callback that raises must never take down a download
    ytd._hook(lambda t, s: 1 / 0, "x")({
        "status": "downloading", "downloaded_bytes": 1, "total_bytes": 2})


# ---------- resolution ladder (pure) ----------

def test_ladder_short_lecture_stays_1080():
    # no duration known -> safe default ladder
    assert ytd.resolution_ladder(None) == [1080, 720, 480]


def test_ladder_long_lecture_cheap():
    assert ytd.resolution_ladder(3600 * 2) == [720, 480]   # 2h
    assert ytd.resolution_ladder(3000) == [720, 480, 1080]  # 50min
    assert ytd.resolution_ladder(1800) == [1080, 720, 480]  # 30min


# ---------- parallel fetch (mocked yt) ----------

class FakeYT:
    delays = {"audio": 0.15, "video": 0.25}
    fail_audio = False
    fail_video = False
    progress_seen = {}

    def audio(self, link, progress=None, progress_tag="audio"):
        import time
        time.sleep(self.delays["audio"])
        if self.fail_audio:
            raise RuntimeError("audio boom")
        if progress:
            progress(progress_tag, "7MB")
        return "audio.mp3"

    def video(self, link, heights=None, progress=None, progress_tag="video"):
        import time
        time.sleep(self.delays["video"])
        if self.fail_video:
            raise RuntimeError("video boom")
        if progress:
            progress(progress_tag, "74MB")
        return "video.mp4"


@pytest.fixture
def fake_yt(monkeypatch):
    FakeYT.progress_seen = {}
    monkeypatch.setattr(skim, "AudioFromYT", FakeYT)
    return FakeYT


def test_fetch_runs_both_in_parallel(fake_yt):
    state = {}
    audio, video = skim.fetch("https://x/y", need_audio=True, need_video=True,
                             progress=lambda t, s: state.__setitem__(t, s))
    assert audio == "audio.mp3" and video == "video.mp4"
    assert state["audio"] == "7MB" and state["video"] == "74MB"


def test_fetch_video_failure_is_tolerated(fake_yt):
    FakeYT.fail_video = True
    audio, video = skim.fetch("https://x/y", need_video=True)
    assert audio == "audio.mp3" and video is None


def test_fetch_audio_failure_raises(fake_yt):
    FakeYT.fail_audio = True
    with pytest.raises(RuntimeError, match="audio boom"):
        skim.fetch("https://x/y", need_audio=True, need_video=True)


def test_fetch_local_source_skips_yt(fake_yt):
    audio, video = skim.fetch("/path/movie.mp4", need_video=True)
    assert audio == "/path/movie.mp4"
    assert video == "/path/movie.mp4"
