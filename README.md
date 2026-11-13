# Skim — open-source video to notes converter (YouTube lectures → editable notes)

**Skim** is a free, local-first **video to notes converter**: paste a YouTube lecture
link (or drop a local video file), and get **structured, editable classroom notes** —
with the **diagrams actually shown in the video**, highlighted key terms, timestamp
links back into the video, and one-click export to **Obsidian, Notion, PDF, or a
shareable web page**.

![skim architecture](marketing/architecture.png)

▶ **[See a real output — notes generated from a 31-minute backend-engineering lecture](https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html)**

No cloud processing of your content, no subscription. Speech-to-text runs on
[Groq's free Whisper API](https://console.groq.com) (or local whisper), summarization
on free-tier LLMs, and every other step (audio extraction, slide extraction, OCR,
PDF rendering) is plain open-source tooling on your machine.

```
  fetch    …· audio 34/56MB · video 102MB
  listen   …· 373 lines · 31 min
  see      …· 33 diagrams
  notes    …· 7 sections
```

## What you get

| Output | What it is | How you share it |
|--------|-----------|------------------|
| `notes.html` | single self-contained file, diagrams embedded, **editable in-browser** | WhatsApp / Telegram / email — or publish a public link with `skim share` |
| `notes.pdf` | paginated PDF | print, archive, formal sending |
| Obsidian | hub note + one wiki-linked note per concept | lands directly in your vault — your knowledge graph builds itself lecture by lecture |
| Notion | fully colored page (callouts, toggles, images) | one click via the free Notion API |

## Quick start (mac / linux)

```bash
git clone https://github.com/sohammm-23/skim
cd skim
./setup.sh        # installs ffmpeg, tesseract, venv; asks for your free Groq key once
```

## Use

```bash
python skim.py                        # interactive
python skim.py "<youtube link>"       # straight to notes
python skim.py "<link>" --export html,pdf,obsidian
python skim.py "<link>" --no-images   # skip diagrams (faster)
python skim.py chat                   # ask questions about your notes
python skim.py share                  # publish latest notes -> public URL
```

## Why not just use a SaaS summarizer?

| | **Skim** | Typical YouTube-summary SaaS |
|---|---|---|
| Price | free forever | $5–20/mo |
| Notes quality | structured sections, definitions, Q&A, misconceptions — not a paragraph summary | short summaries |
| Video diagrams | ✅ extracted from the video, captioned in context | ❌ |
| Timestamp links | ✅ jump into the exact moment | some |
| Obsidian / Notion export | ✅ direct, wiki-linked | rarely |
| Privacy | video never leaves your machine except text-only transcription API | whole pipeline in the cloud |
| Editable output | ✅ in-browser or in your notes app | locked to their editor |

## How it works

1. `ffmpeg` compresses & chunks the audio (handles multi-hour lectures)
2. Whisper transcribes **with timestamps**
3. Slides/diagrams are detected (static-frame grouping + perceptual-hash dedup) and OCR'd
4. An LLM writes notes **section by section** — each section sees only its own
   transcript slice and its own slides, then captions every diagram in context
5. One structured `notes.json` renders to HTML / Obsidian / Notion / PDF

A 30-minute lecture processes in about a third of its runtime on a normal Mac.

## FAQ

**Is Skim really free?** Yes — it runs on Groq's free tier and open-source tools.
A typical 1-hour lecture uses a fraction of the free daily quota.

**Does my video get uploaded anywhere?** No. Only the *transcribed text* goes to the
Groq API for transcription/summarization. Frames, audio, and notes never leave your machine.

**Can I edit the notes?** The HTML notes are editable in-browser (edits auto-save),
and Obsidian/Notion exports are native, fully editable documents.

**How good is it for long lectures?** Built for them: audio is compressed and
auto-chunked, so 1–3 hour lectures work end-to-end.

**Windows support?** Via WSL2 with the same setup script.

## Develop

```bash
.venv/bin/python -m pytest tests/     # 106 tests
./summ.md                             # full engineering build log
```

---

*Skim was built on top of [kumar-kiran-24's ai-video-summarizer](https://github.com/kumar-kiran-24/ai-video-summarizer)
starter — the pipeline since rewritten. ✏️ Attribution preserved deliberately.*
