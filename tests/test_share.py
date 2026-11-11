import os
import subprocess
from types import SimpleNamespace

import pytest

from src.export import share as sh


@pytest.fixture
def two_jobs(tmp_path, monkeypatch):
    """Two fake job dirs; job 'older' generated before job 'newer'."""
    monkeypatch.setattr(sh, "JOBS_DIR", str(tmp_path / "jobs"))
    jobs = tmp_path / "jobs"
    for vid, t in (("older", 1000), ("newer", 2000)):
        d = jobs / vid / "html"
        d.mkdir(parents=True)
        f = d / "notes.html"
        f.write_text(f"<html>{vid}</html>")
        os.utime(f, (t, t))
    return jobs


def test_find_latest_html_picks_newest(two_jobs):
    assert "newer" in sh.find_latest_html()


def test_find_latest_html_by_job_id(two_jobs):
    assert "older" in sh.find_latest_html(job_id="older")


def test_find_latest_html_unknown_job_raises(two_jobs):
    with pytest.raises(FileNotFoundError):
        sh.find_latest_html(job_id="nope")


def test_find_latest_html_no_jobs_raises(tmp_path, monkeypatch):
    monkeypatch.setattr(sh, "JOBS_DIR", str(tmp_path / "empty"))
    with pytest.raises(FileNotFoundError):
        sh.find_latest_html()


# ---------- pages url derivation ----------

def test_pages_base_from_https_remote():
    assert sh.pages_base_from_remote(
        "https://github.com/sohammm-23/skim.git") == \
        "https://sohammm-23.github.io/skim"


def test_pages_base_from_ssh_remote():
    assert sh.pages_base_from_remote("git@github.com:sohammm-23/skim.git") == \
        "https://sohammm-23.github.io/skim"


def test_pages_base_explicit_wins():
    assert sh.pages_base_from_remote(
        "https://github.com/a/b.git", pages_base="https://x.io/y/") == "https://x.io/y"


# ---------- publish: REAL git roundtrip against a local bare remote ----------

@pytest.fixture
def bare_remote(tmp_path, monkeypatch):
    bare = tmp_path / "origin.git"
    subprocess.run(["git", "init", "--bare", "-q", str(bare)], check=True)
    # seed a main branch so the clone in publish() has something to clone
    seed = tmp_path / "seed"
    subprocess.run(["git", "clone", "-q", str(bare), str(seed)], check=True)
    (seed / "README.md").write_text("# skim")
    subprocess.run(["git", "-C", str(seed), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(seed), "-c", "user.name=t",
                    "-c", "user.email=t@t.t", "commit", "-q", "-m", "seed"],
                   check=True,
                   env={**os.environ, "GIT_AUTHOR_NAME": "t",
                        "GIT_COMMITTER_NAME": "t",
                        "GIT_AUTHOR_EMAIL": "t@t.t",
                        "GIT_COMMITTER_EMAIL": "t@t.t"})
    subprocess.run(["git", "-C", str(seed), "push", "-q", str(bare), "main"],
                   check=True)
    monkeypatch.setattr(sh, "get_origin_url", lambda repo_root=None: str(bare))
    return str(bare)


def test_publish_creates_gh_page_branch_and_file(tmp_path, bare_remote):
    html = tmp_path / "notes.html"
    html.write_text("<html>real notes</html>")

    url = sh.publish(str(html), "mZ27vUoOEB0",
                     pages_base="https://sohammm-23.github.io/skim")

    assert url == "https://sohammm-23.github.io/skim/mZ27vUoOEB0.html"
    # verify on the bare remote directly
    work = tmp_path / "verify"
    subprocess.run(["git", "clone", "-q", "--branch", "gh-pages",
                    bare_remote, str(work)], check=True)
    f = work / "mZ27vUoOEB0.html"
    assert f.exists() and f.read_text() == "<html>real notes</html>"
    assert not (work / "README.md").exists(), "orphan branch must carry only the share"


def test_publish_is_idempotent(tmp_path, bare_remote):
    html = tmp_path / "notes.html"
    html.write_text("<html>v1</html>")
    sh.publish(str(html), "abc", pages_base="https://x.io/y")
    html.write_text("<html>v2</html>")
    sh.publish(str(html), "abc", pages_base="https://x.io/y")  # must not fail
    work = tmp_path / "verify2"
    subprocess.run(["git", "clone", "-q", "--branch", "gh-pages",
                    bare_remote, str(work)], check=True)
    assert (work / "abc.html").read_text() == "<html>v2</html>"


def test_is_live_false_for_dead_url():
    assert sh.is_live("https://localhost.invalid/nope.html", timeout=2) is False
