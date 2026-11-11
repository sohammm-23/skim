"""GoodNotes-style HTML renderer for notes.json.

Produces a single self-contained .html file (CSS inlined) with:
 - grid-paper background, handwriting-feel fonts, semantic highlight colors
 - colored callout boxes, definition key-terms, collapsible Q&A
 - embedded slides with OCR-context captions and clickable timestamps
"""
import base64
import os
import shutil
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_OUT = os.path.join(BASE_DIR, "data", "notes_html")

CSS = """
:root{--ink:#1c1c1c;--paper:#fdf6df;--hl-def:#ffd97d;--hl-imp:#ffb3ab;
--hl-mis:#b6e3b6;--hl-exa:#cfe3ff;--accent:#7c5cff;--line:#e4d9b8}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);
font-family:'Segoe Print','Bradley Hand','Comic Sans MS',Georgia,serif;line-height:1.5}
.sheet{max-width:900px;margin:0 auto;padding:42px 38px 80px;
background-image:linear-gradient(rgba(122,104,49,.07) 1px,transparent 1px),
linear-gradient(90deg,rgba(122,104,49,.07) 1px,transparent 1px);
background-size:26px 26px;box-shadow:0 0 22px rgba(0,0,0,.09)}
h1.title{font-size:2.4em;text-align:center;color:#b020a0;margin:.2em 0 .1em}
.meta{text-align:center;color:#7a7047;font-size:.95em;margin-bottom:2em}
h2.section{color:#5f79ff;border-bottom:2px dashed #5f79ff55;padding-bottom:4px;
margin-top:2.2em;font-size:1.6em}
.tldr{background:var(--hl-def);border-radius:6px;padding:6px 12px;font-size:1.05em;
box-decoration-break:clone}
ol.points{padding-left:1.4em}ol.points li{margin:.45em 0}
.term{color:#8c2a00;font-weight:700}.termdef{color:#555;font-weight:400}
.callout{border-left:6px solid;border-radius:8px;padding:8px 14px;margin:.9em 0;
background:#fff9}
.c-definition{border-color:#e0a800;background:#fffbe808;}
.c-definition{background:#fff8d9}.c-important{background:#ffe4e1;border-color:#e05a4e}
.c-misconception{background:#e2f5e2;border-color:#3f8f3f}
.c-example{background:#e7efff;border-color:#4a6fe0}
figure.slide{margin:1.2em 0;text-align:center}
figure.slide img{max-width:100%;border:8px solid #fff;border-radius:6px;
box-shadow:0 3px 10px rgba(0,0,0,.25)}
figcaption{font-size:.95em;color:#444;margin-top:.5em;text-align:left}
.ts{display:inline-block;font-family:monospace;font-size:.85em;color:#fff;
background:var(--accent);border-radius:10px;padding:1px 9px;text-decoration:none}
details.qa{margin:.5em 0;padding:6px 12px;background:#fff9;border-radius:8px;
border:1px dashed var(--line)}
details.qa summary{cursor:pointer;font-weight:700}
/* editing affordances */
.sheet[contenteditable]{outline:none}
.sheet[contenteditable]:focus{box-shadow:0 0 0 2px rgba(124,92,255,.12)}
.editbar{position:fixed;right:18px;bottom:16px;display:flex;gap:10px;z-index:9;
font-family:Georgia,serif}
.editbar button{border:0;border-radius:14px;padding:6px 14px;font-size:.85em;
background:#fff;color:#5f4f2f;box-shadow:0 2px 8px rgba(0,0,0,.18);cursor:pointer}
.editbar .saved{color:#6c9b4c;font-size:.78em;align-self:center}
@media print{.editbar{display:none}}
.recap{background:#fff8d9;border:2px solid var(--line);border-radius:10px;
padding:10px 18px;margin:1em 0}
.gloss{width:100%;border-collapse:collapse}.gloss td{border-bottom:1px solid var(--line);
padding:5px 8px;vertical-align:top}.gloss td:first-child{font-weight:700;white-space:nowrap}
.concepts span{display:inline-block;background:#efe9ff;border-radius:14px;
padding:2px 12px;margin:3px;font-size:.95em}
mark.hl-def{background:var(--hl-def)}mark.hl-imp{background:var(--hl-imp)}
mark.hl-mis{background:var(--hl-mis)}mark.hl-exa{background:var(--hl-exa)}
.toc{background:#fff9;border:1px dashed var(--line);border-radius:10px;padding:12px 22px}
.toc a{color:var(--accent);text-decoration:none}
@media print{.sheet{box-shadow:none}}
"""


def _embed_data_uri(src_image, max_width=1400, quality=85):
    """Load slide image -> downscale -> JPEG bytes -> base64 data URI.
    Falls back to raw-byte base64 when PIL can't decode (bad bytes)."""
    import base64
    import io
    src = src_image if os.path.isabs(src_image) else os.path.join(BASE_DIR, src_image)
    if not os.path.exists(src):
        return None
    with open(src, "rb") as f:
        raw = f.read()
    try:
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as img:
            img = img.convert("RGB")
            if img.width > max_width:
                img = img.resize((max_width,
                                  int(img.height * max_width / img.width)))
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=quality)
            raw = buf.getvalue()
    except Exception:
        pass
    return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")


def _img_href(src_image, out_dir, embed=False):
    """Copy slide image next to the html (file mode) or inline it
    (embed mode) so the html alone is shareable."""
    if embed:
        return _embed_data_uri(src_image)
    src = src_image if os.path.isabs(src_image) else os.path.join(BASE_DIR, src_image)
    if not os.path.exists(src):
        return None
    imgs_dir = os.path.join(out_dir, "images")
    os.makedirs(imgs_dir, exist_ok=True)
    dest = os.path.join(imgs_dir, os.path.basename(src_image))
    shutil.copyfile(src, dest)
    return "images/" + os.path.basename(src_image)


def _ts_link(ts, video_url):
    if not video_url:
        return f'<span class="ts">▶ {int(ts // 60)}:{int(ts % 60):02d}</span>'
    return ('<a class="ts" href="%s?t=%d" target="_blank">▶ %d:%02d</a>'
            % (video_url, int(ts), ts // 60, ts % 60))


def _callout(c):
    t = c.get("type", "important")
    label = {"definition": "📘 Definition", "important": "🔥 Important",
             "misconception": "⚠️ Misconception", "example": "✏️ Example"}.get(t, t.title())
    return ('<div class="callout c-%s"><b>%s</b><br>%s</div>'
            % (t, label, c.get("text", "")))


EDIT_SCRIPT = """
<div class='editbar'><span class='saved' id='savedFlag'></span>
<button onclick='downloadEdits()'>save a copy</button></div>
<script>
(function(){
  var sheet = document.querySelector('.sheet');
  sheet.setAttribute('contenteditable','true');
  var key = 'vidnotes:' + (document.title||'x') + ':' + __KEY__;
  var flag = document.getElementById('savedFlag');
  try {
    var prev = localStorage.getItem(key);
    if (prev) sheet.innerHTML = prev;
  } catch(e) {}
  var t = null;
  function downloadEdits(){
    var doc = '<!DOCTYPE html>\\n' + document.documentElement.outerHTML;
    var b = new Blob([doc], {type:'text/html'});
    var a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = 'notes-edited.html';
    document.body.appendChild(a); a.click(); a.remove();
  }
  window.downloadEdits = downloadEdits;
  sheet.addEventListener('input', function(){
    if (flag) flag.textContent = '';
    clearTimeout(t);
    t = setTimeout(function(){
      try { localStorage.setItem(key, sheet.innerHTML); } catch(e) {}
      if (flag) flag.textContent = 'saved ✓';
    }, 700);
  });
})();
</script>
"""


def render_html(notes, out_dir=DEFAULT_OUT, video_url=None,
                file_name="notes.html", embed_images=True):
    os.makedirs(out_dir, exist_ok=True)
    master = notes.get("master", {})
    parts = [
        "<!DOCTYPE html><html><head><meta charset='utf-8'>",
        "<title>", master.get("intro", "")[:40] or "Lecture Notes", "</title>",
        "<style>", CSS, "</style></head><body><div class='sheet'>",
        "<h1 class='title'>Lecture Notes</h1>",
        "<p class='meta'>",
        (notes.get("duration") and f"{notes['duration'] / 60:.0f} min &middot; ")
        or "", datetime.now().strftime("%d %b %Y"),
        "</p>",
        f"<p><b>Intro:</b> {master.get('intro', '')}</p>",
        "<div class='toc'><b>Agenda</b><ol>",
        "<li>".join([""]),
    ]
    for i, s in enumerate(notes.get("sections", [])):
        parts.append(f'<li><a href="#s{i}">{s["title"]}</a></li>')
    parts.append("</ol></div>")

    parts.append("<div class='recap'><b>🎯 Recap</b><ul>")
    parts += [f"<li>{r}</li>" for r in master.get("recap", [])]
    parts.append("</ul></div>")

    if master.get("misconceptions"):
        parts.append("<div class='callout c-misconception'><b>⚠️ Misconceptions</b><ul>")
        parts += [f"<li>{m}</li>" for m in master["misconceptions"]]
        parts.append("</ul></div>")

    for i, s in enumerate(notes.get("sections", [])):
        parts.append(f"<h2 class='section' id='s{i}'>{i + 1}. {s['title']} "
                     f"{_ts_link(s['ts_start'], video_url)}</h2>")
        if s.get("tldr"):
            parts.append(f"<p><span class='tldr'>{s['tldr']}</span></p>")
        parts.append("<ol class='points'>")
        parts += [f"<li>{p}</li>" for p in s.get("points", [])]
        parts.append("</ol>")
        if s.get("key_terms"):
            parts.append("<table class='gloss'>")
            parts += ["<tr><td class='term'>%s</td><td class='termdef'>%s</td></tr>"
                      % (k.get("term", ""), k.get("definition", ""))
                      for k in s["key_terms"]]
            parts.append("</table>")
        parts += [_callout(c) for c in s.get("callouts", [])]
        for img in s.get("images", []):
            href = _img_href(img["image"], out_dir, embed=embed_images)
            if not href:
                continue
            cap = img.get("caption") or img.get("ocr_text", "")
            ocr = img.get("ocr_text", "")
            ocr_html = ("<div class='ocr'><b>Slide text:</b> %s</div>" % ocr
                        if ocr and ocr != cap else "")
            parts.append(
                "<figure class='slide'><img src='%s'>"
                "<figcaption>%s %s%s</figcaption></figure>"
                % (href, _ts_link(img["ts_start"], video_url), cap, ocr_html))
        if s.get("qa"):
            parts.append("<b>Self-check</b>")
            for q in s["qa"]:
                parts.append("<details class='qa'><summary>%s</summary>%s</details>"
                             % (q.get("q", ""), q.get("a", "")))

    if master.get("glossary"):
        parts.append("<h2 class='section'>Glossary</h2><table class='gloss'>")
        parts += ["<tr><td class='term'>%s</td><td class='termdef'>%s</td></tr>"
                  % (k.get("term", ""), k.get("definition", ""))
                  for k in master["glossary"]]
        parts.append("</table>")
    if master.get("concepts"):
        parts.append("<h2 class='section'>Key Concepts</h2><div class='concepts'>")
        parts += ["<span><b>%s</b> — %s</span>" % (c.get("name", ""), c.get("oneliner", ""))
                  for c in master["concepts"]]
        parts.append("</div>")

    parts.append("</div></body></html>")
    parts.append(EDIT_SCRIPT.replace("__KEY__", str(abs(hash(file_name)) % 10**10)))
    html = "\n".join(p for p in parts if p is not None)
    out_path = os.path.join(out_dir, file_name)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    return out_path
