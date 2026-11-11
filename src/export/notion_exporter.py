"""Push notes.json to Notion via the REST API (free integration token).

Requires in .env: NOTION_TOKEN (internal integration token)
+, NOTION_PARENT_ID (page the notes get nested under).
Images are embedded through Notion's File Upload API; any upload failure
degrades gracefully — the text content is always delivered.
"""
import json
import os

import requests
from dotenv import load_dotenv

load_dotenv()

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
API = "https://api.notion.com/v1"
VERSION = "2022-06-28"


def configured():
    return bool(os.getenv("NOTION_TOKEN", "").strip()
                and os.getenv("NOTION_PARENT_ID", "").strip())


class NotionClient:
    def __init__(self, token=None, parent_id=None):
        self.token = token or os.getenv("NOTION_TOKEN", "").strip()
        self.parent = parent_id or os.getenv("NOTION_PARENT_ID", "").strip()

    def _headers(self, extra=None):
        h = {"Authorization": f"Bearer {self.token}",
             "Notion-Version": VERSION, "Content-Type": "application/json"}
        if extra:
            h.update(extra)
        return h

    def create_page(self, title, blocks):
        """Create a page under the configured parent with given blocks."""
        r = requests.post(f"{API}/pages", headers=self._headers(), timeout=60,
                          json={
                              "parent": {"page_id": self.parent},
                              "properties": {"title": {"title": [
                                  {"text": {"content": title}}]}},
                              "children": blocks[:100],  # API cap per call
                          })
        r.raise_for_status()
        page = r.json()
        # append the remaining blocks (<=100 each call)
        remaining = blocks[100:]
        while remaining:
            r2 = requests.post(f"{API}/blocks/{page['id']}/children",
                               headers=self._headers(), timeout=60,
                               json={"children": remaining[:100]})
            r2.raise_for_status()
            remaining = remaining[100:]
        return page

    def upload_image(self, image_path):
        """Two-step file upload -> attachment reference dict, or None."""
        url = f"{API}/file_uploads"
        r = requests.post(url, headers=self._headers(), timeout=60, json={
            "mode": "single_part",
            "filename": os.path.basename(image_path),
            "content_type": "image/jpeg",
        })
        if r.status_code != 200:
            return None
        upload = r.json()
        put = requests.put(upload.get("upload_url", ""), data=open(
            image_path, "rb").read(), timeout=120,
            headers={"Content-Type": "image/jpeg",
                     "Authorization": f"Bearer {self.token}"})
        if put.status_code not in (200, 201):
            return None
        return {"type": "file_upload", "file_upload": {"id": upload.get("id")}}


def _rich(text, color=None):
    ann = {"color": color} if color else {}
    return [{"type": "text", "text": {"content": text[:2000]}, "annotations": ann}]


def build_blocks(notes, notion=None, image_dir_base=None):
    """notes.json -> list of Notion block dicts (pure, testable)."""
    master = notes.get("master", {})
    blocks = [
        {"heading_1": {"rich_text": _rich("Lecture Notes")}},
        {"callout": {
            "rich_text": _rich(master.get("intro", ""), "purple_background"),
            "icon": {"emoji": "📖"}}},
    ]
    if master.get("recap"):
        blocks.append({"callout": {
            "rich_text": _rich(" ".join("• %s" % r for r in master["recap"]),
                               "yellow_background"),
            "icon": {"emoji": "🎯"}}})
    for i, s in enumerate(notes.get("sections", [])):
        blocks.append({"heading_2": {"rich_text": _rich(
            "%d. %s (%ds)" % (i + 1, s["title"], s["ts_start"]))}})
        if s.get("tldr"):
            blocks.append({"paragraph": {"rich_text": _rich(s["tldr"], "yellow")}})
        for p in s.get("points", []):
            blocks.append({"bulleted_list_item": {"rich_text": _rich(p)}})
        for k in s.get("key_terms", []):
            blocks.append({"bulleted_list_item": {"rich_text": [
                {"type": "text", "text": {"content": k.get("term", "")},
                 "annotations": {"bold": True}},
                {"type": "text", "text": {"content": " — " + k.get("definition", "")}},
            ]}})
        for c in s.get("callouts", []):
            emoji = {"definition": "📘", "important": "🔥",
                     "misconception": "⚠️", "example": "✏️"}.get(
                         c.get("type", ""), "💡")
            blocks.append({"callout": {
                "rich_text": _rich(c.get("text", ""), "blue_background"),
                "icon": {"emoji": emoji}}})
        for img in s.get("images", []):
            ref = None
            if notion is not None:
                src = img["image"] if os.path.isabs(img["image"]) else \
                    os.path.join(image_dir_base or "", img["image"])
                if os.path.exists(src):
                    ref = notion.upload_image(src)
            if ref:
                fid = (ref.get("file_upload", {}) or {}).get("id") or ref.get("id")
                if fid:
                    blocks.append({"image": {"type": "file_upload",
                                             "file_upload": {"id": fid}}})
            if img.get("caption"):
                blocks.append({"quote": {"rich_text": _rich(
                    "%s — %s" % (img.get("caption"), img.get("ocr_text", "")[:200]))}})
        for q in s.get("qa", []):
            blocks.append({"quote": {"rich_text": _rich(
                "Q: %s\nA: %s" % (q.get("q", ""), q.get("a", "")))}})
    return blocks


def export_notion(notes, title="Lecture Notes", notion=None,
                  image_dir_base=BASE_DIR):
    if not configured() and notion is None:
        return {"ok": False, "error": "NOTION_TOKEN / NOTION_PARENT_ID not set in .env"}
    notion = notion or NotionClient()
    blocks = build_blocks(notes, notion=notion, image_dir_base=image_dir_base)
    page = notion.create_page(title, blocks)
    return {"ok": True, "page_id": page.get("id"),
            "url": page.get("url", "")}
