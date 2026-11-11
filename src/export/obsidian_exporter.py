"""Write notes.json into an Obsidian vault as wiki-linked markdown.

Structure (under <vault>/<lecture title>/):
  <title>.md            hub note: frontmatter, agenda, sections w/ callouts
  concepts/<slug>.md    one wiki-linked note per key concept (graph nodes)
  attachments/          slide images referenced via ![[...]]

Vault root resolution: explicit arg > .env OBSIDIAN_VAULT_PATH >
data/notes_obsidian (works without any config; user can point the env at a
real vault for true 1-click import).
"""
import json
import os
import re
import shutil
from datetime import datetime

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_VAULT = os.path.join(os.path.expanduser("~"), "Documents", "AIVideoNotes")
OBSIDIAN_CONFIG = os.path.join(os.path.expanduser("~"), "Library",
                               "Application Support", "obsidian", "obsidian.json")

CALLOUTS = {"definition": "info", "important": "important",
            "misconception": "warning", "example": "example"}


def resolve_vault(explicit=None):
    if explicit:
        return os.path.expanduser(explicit)
    env = os.getenv("OBSIDIAN_VAULT_PATH", "").strip()
    return os.path.expanduser(env) if env else DEFAULT_VAULT


def ensure_vault(vault):
    """Make the folder a real Obsidian vault (marker dir)."""
    os.makedirs(vault, exist_ok=True)
    os.makedirs(os.path.join(vault, ".obsidian"), exist_ok=True)


def register_vault(vault):
    """Add the vault to Obsidian's registered vaults (best effort, mac only).
    Unregistered folders are why 'obsidian open' flashes without the note."""
    try:
        if not os.path.exists(OBSIDIAN_CONFIG):
            return False
        with open(OBSIDIAN_CONFIG, encoding="utf-8") as f:
            cfg = json.load(f)
        vaults = cfg.get("vaults", {})
        vault_abs = os.path.normpath(vault)
        if any(os.path.normpath(v.get("path", "")) == vault_abs
               for v in vaults.values()):
            return True
        import random
        import time
        new_id = "".join(random.choice("0123456789abcdef") for _ in range(16))
        vaults[new_id] = {"path": vault_abs, "ts": int(time.time() * 1000),
                          "open": False}
        cfg["vaults"] = vaults
        with open(OBSIDIAN_CONFIG, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
        return True
    except Exception:
        return False


def slugify(text, max_len=48):
    slug = re.sub(r"[^\w\s-]", "", text).strip().lower().replace(" ", "-")
    return slug[:max_len] or "note"


def wiki(term):
    return f"[[{term}]]"


def _frontmatter(title):
    return ("---\ntitle: %s\ncreated: %s\ntags: [lecture-notes]\n---\n"
            % (title, datetime.now().strftime("%Y-%m-%d")))


def _md_callout(callout):
    kind = CALLOUTS.get(callout.get("type", "important"), "note")
    return "> [!%s] %s\n> %s" % (kind, callout.get("type", "note").title(),
                                 callout.get("text", ""))


def _copy_image(src_image, attachments_dir):
    src = src_image if os.path.isabs(src_image) else os.path.join(BASE_DIR, src_image)
    if not os.path.exists(src):
        return None
    name = os.path.basename(src_image)
    os.makedirs(attachments_dir, exist_ok=True)
    dest = os.path.join(attachments_dir, name)
    shutil.copyfile(src, dest)
    return name


def concept_notes(master, out_dir):
    """One note per key concept -> Obsidian graph nodes. Returns {(slug, path)}."""
    conc_dir = os.path.join(out_dir, "concepts")
    os.makedirs(conc_dir, exist_ok=True)
    written = {}
    items = master.get("concepts", [])
    for i, c in enumerate(items):
        name = c.get("name", f"concept{i}")
        slug = slugify(name)
        path = os.path.join(conc_dir, f"{slug}.md")
        gloss = next((g["definition"] for g in master.get("glossary", [])
                      if g.get("term") == name), c.get("oneliner", ""))
        with open(path, "w", encoding="utf-8") as f:
            f.write("---\ntags: [concept]\n---\n")
            f.write(f"# {name}\n\n{gloss}\n\n")
            f.write("Mentioned in: %s\n" % wiki("Lecture Notes"))
        written[name] = path
    return written


def export_obsidian(notes, vault_path=None, lecture_dir_name=None):
    vault = resolve_vault(vault_path)
    ensure_vault(vault)
    register_vault(vault)
    title = lecture_dir_name or "Lecture Notes"
    out_dir = os.path.join(vault, slugify(title))
    os.makedirs(out_dir, exist_ok=True)
    attachments = os.path.join(out_dir, "attachments")
    master = notes.get("master", {})

    concept_notes(master, out_dir)

    lines = [_frontmatter(title), f"# {title}\n"]
    if master.get("intro"):
        lines += [master["intro"], ""]
    if master.get("recap"):
        lines += ["> [!abstract] Recap", *["> - %s" % r for r in master["recap"]], ""]
    lines += ["## Agenda", *[f"{i+1}. {s['title']}"
                              for i, s in enumerate(notes.get("sections", []))], ""]

    for i, s in enumerate(notes.get("sections", [])):
        mins = int(s["ts_start"] // 60)
        secs = int(s["ts_start"] % 60)
        lines.append(f"## {i + 1}. {s['title']} ({mins}:{secs:02d})\n")
        if s.get("tldr"):
            lines.append(f"=={s['tldr']}==\n")
        lines += [f"- {p}" for p in s.get("points", [])]
        if s.get("key_terms"):
            lines.append("")
            lines.append("> [!info] Key terms")
            for k in s["key_terms"]:
                term = k.get("term", "")
                if term in master.get("concepts", [{}]) or any(
                        c.get("name") == term for c in master.get("concepts", [])):
                    term = f"[[{term}]]"
                lines.append("> - **%s** — %s" % (term, k.get("definition", "")))
        lines.append("")
        for c in s.get("callouts", []):
            lines += [_md_callout(c), ""]
        for img in s.get("images", []):
            name = _copy_image(img["image"], attachments)
            if not name:
                continue
            cap = img.get("caption") or img.get("ocr_text", "")
            lines += [f"![[attachments/{name}]]", f"*{cap}*", ""]
        for q in s.get("qa", []):
            lines += ["> [!question] %s" % q.get("q", ""),
                      "> %s" % q.get("a", ""), ""]

    if master.get("glossary"):
        lines += ["## Glossary"]
        lines += ["- **%s** — %s" % (k.get("term", ""), k.get("definition", ""))
                  for k in master["glossary"]]
        lines.append("")

    hub = os.path.join(out_dir, f"{slugify(title)}.md")
    with open(hub, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return {"hub": hub, "concepts_dir": os.path.join(out_dir, "concepts"),
            "vault_root": vault,
            "rel_path": os.path.relpath(hub, vault)}
