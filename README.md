# Skim — every lecture, skimmed in minutes

Paste any YouTube lecture (or local video file). Get **classroom-quality notes** —
structured sections, colored highlights, the **diagrams actually shown in the video**
bound to the exact speech around them, timestamp links back into the video, and a
chat that answers questions about the content.

Runs locally, free.

```
  fetch    …· audio 34/56MB · video 102MB
  listen   …· 373 lines · 31 min
  see      …· 33 diagrams
  notes    …· 7 sections

  import into an app?  o) obsidian  n) notion  enter) none
  > o

  obsidian opened in obsidian
```

## outputs

| file | what it is | how to share |
|------|-----------|--------------|
| `notes.html` | single self-contained file (diagrams embedded, **editable in-browser**) | WhatsApp / Telegram / email — opens in any browser |
| `notes.pdf`  | paginated PDF | print, archive, formal sending |
| `obsidian/`  | hub note + one wiki-linked note per concept | written into your vault — your graph builds itself lesson by lesson |
| Notion       | fully colored page via REST | one click (needs free integration token) |

## setup (mac / linux)

```bash
git clone <this-repo>
cd ai-video-summarizer
./setup.sh
```
that is everything — deps, ffmpeg, tesseract, venv, and it asks for your free
[Groq key](https://console.groq.com/keys) once.
(windows: use wsl2 and run the same.)

## use

```bash
.venv/bin/python skim.py                     # interactive — asks for link
.venv/bin/python skim.py "<yt link|file>"    # straight through, defaults
.venv/bin/python skim.py "<link>" --export html,pdf,obsidian
.venv/bin/python skim.py "<link>" --no-images  # skip diagrams (faster)
.venv/bin/python skim.py chat                # Q&A over your latest notes
.venv/bin/python skim.py share               # publish latest notes → public URL
```

re-running the same video is instant — transcript, diagrams, and notes are
cached per video id under `data/jobs/`.

## what you can tune

everything lives in `.env`:

```ini
GROK_API_KEY=...              ← required (free tier is enough)
OBSIDIAN_VAULT_PATH=~/path/to/vault   ← notes land directly in your vault
NOTION_TOKEN=...              ← https://notion.so/my-integrations (free)
NOTION_PARENT_ID=...          ← parent page id for the notes
```

## how it works (short)

`ffmpeg` compresses & chunks audio (handles hours-long lectures) →
whisper transcribes **with timestamps** →
ffmpeg samples thumbnails, pHash-dedups unique slides, tesseract OCRs them →
the LLM writes sections *from cleaned meaning*, choosing diagrams by time-overlap
and captioning them in context →
renderers emit html / obsidian / notion from one structured `notes.json`.

a 30-min lecture takes ~⅓ of its runtime end-to-end on a normal mac.

## develop

```bash
.venv/bin/python -m pytest tests/     # 97 tests
./summ.md                            # full build log, phases, and decisions
```

older single-shot pipeline (flask app, `app.py`) still exists but skim is the product.
