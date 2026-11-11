"""Publish generated notes to GitHub Pages -> a real shareable URL.

`skim share` pushes the notes.html to the gh-pages branch of the origin
repo as <video-id>.html, then returns https://<owner>.github.io/<repo>/<video-id>.html
"""
import glob
import os
import shutil
import subprocess
import tempfile

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
JOBS_DIR = os.path.join(BASE_DIR, "data", "jobs")


def find_latest_html(job_id=None, jobs_dir=None):
    """Latest generated notes.html; or the one for a specific video id."""
    jobs_dir = jobs_dir or JOBS_DIR
    if job_id:
        cand = os.path.join(jobs_dir, job_id, "html", "notes.html")
        if not os.path.exists(cand):
            raise FileNotFoundError(f"no notes.html for job '{job_id}'")
        return cand
    matches = glob.glob(os.path.join(jobs_dir, "*", "html", "notes.html"))
    if not matches:
        raise FileNotFoundError("no generated notes yet — run skim on a video first")
    return max(matches, key=os.path.getmtime)


def get_origin_url(repo_root=BASE_DIR):
    r = subprocess.run(
        ["git", "-C", repo_root, "remote", "get-url", "origin"],
        capture_output=True, text=True, check=True)
    return r.stdout.strip()


def pages_base_from_remote(remote, pages_base=None):
    """https://github.com/<owner>/<repo>(.git) -> https://<owner>.github.io/<repo>"""
    if pages_base:
        return pages_base.rstrip("/")
    r = remote.replace("git@github.com:", "").replace("https://github.com/", "")
    r = r.replace("http://github.com/", "").rstrip("/")
    if r.endswith(".git"):
        r = r[:-4]
    owner, repo = r.split("/")
    return f"https://{owner}.github.io/{repo}"


def _git(args, cwd, check=True):
    r = subprocess.run(["git"] + args, cwd=cwd, capture_output=True, text=True)
    if check and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args[:3])}… failed: {r.stderr.strip()[-400:]}")
    return r


def publish(html_path, video_id, repo_root=BASE_DIR, remote=None,
            pages_base=None, branch="gh-pages", quiet=False):
    """Push the single notes.html to <branch> as <video_id>.html (orphan
    branch, force — repeat shares stay idempotent). Returns the page URL."""
    remote = remote or get_origin_url(repo_root)
    pages_base = pages_base_from_remote(remote, pages_base)
    url = f"{pages_base}/{video_id}.html"

    tmp = tempfile.mkdtemp(prefix="skim_share_")
    try:
        work = os.path.join(tmp, "ghp")
        _git(["clone", "--quiet", "--single-branch", "--branch", "main",
              remote, work], tmp)
        _git(["checkout", "--quiet", "--orphan", branch], work)
        # orphan checkout keeps the previous tree staged — clear index+disk
        _git(["rm", "-rf", "--ignore-unmatch", "."], work)
        shutil.copyfile(html_path, os.path.join(work, f"{video_id}.html"))
        _git(["add", f"{video_id}.html"], work)
        r = _git(["commit", "-q", "-m", f"share notes: {video_id}",
                  "--allow-empty"], work, check=False)
        if r.returncode != 0:  # nothing new to commit is fine
            if "nothing to commit" not in (r.stdout or "") + (r.stderr or ""):
                raise RuntimeError(r.stderr.strip()[-400:])
        _git(["push", "--quiet", "--force", "origin", branch], work)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if not quiet:
        print(f"  shared -> {url}")
    return url


def is_live(url, timeout=8):
    try:
        import urllib.request
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False
