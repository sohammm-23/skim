"""notes.json/html -> real PDF via headless Chrome (no extra deps).

Falls back with instructions when Chrome isn't installed.
"""
import os
import shutil
import subprocess

CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
]


def locate_chrome():
    for p in CHROME_PATHS:
        if os.path.exists(p):
            return p
    return shutil.which("google-chrome")


def export_pdf(html_path, out_pdf):
    """Render the (self-contained) HTML notes into a paginated PDF."""
    chrome = locate_chrome()
    if not chrome:
        raise RuntimeError(
            "PDF export needs Chrome/Chromium/Edge (print engine). "
            "Open the .html file in a browser and Cmd+P otherwise.")
    out_pdf = os.path.abspath(out_pdf)
    r = subprocess.run(
        [chrome, "--headless=new", "--disable-gpu", "--no-sandbox",
         "--no-pdf-header-footer", "--print-to-pdf=" + out_pdf,
         "file://" + os.path.abspath(html_path)],
        capture_output=True, timeout=180,
    )
    if r.returncode != 0 or not os.path.exists(out_pdf) \
            or os.path.getsize(out_pdf) < 1000:
        raise RuntimeError(f"PDF render failed: {r.stderr[-300:] if r.stderr else ''}")
    return out_pdf
