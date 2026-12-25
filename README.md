# Skim — open-source video to notes converter (YouTube lectures → editable notes)

**Skim** is a free, local-first **video to notes converter**: paste a YouTube lecture
link (or drop a local video file), and get **structured, editable classroom notes** —
with the **diagrams actually shown in the video**, highlighted key terms, timestamp
links back into the video, and one-click export to **Obsidian, Notion, PDF, or a
shareable web page**.

## New: Skim as a browser extension

Don't want to install anything on the command line? Open any YouTube lecture, click
**Skim** under the video, and notes open in a new tab: sections, the slides shown in
the video, timestamps you can click, and a box to ask the lecture questions.

![Skim button under a YouTube lecture](marketing/extension/youtube-button.png)

| Notes, with an agenda you can click | Slides from the video, explained |
|---|---|
| ![notes page](marketing/extension/notes-top.png) | ![slide captured from the video](marketing/extension/notes-diagram.png) |

**Ask the lecture.** Answers cite the moment it was said, and each timestamp jumps there.

![ask box answering with timestamps](marketing/extension/notes-ask.png)

- **Free.** It uses your own free [Gemini](https://aistudio.google.com/apikey) or
  [Groq](https://console.groq.com/keys) key. No account, no server, no subscription.
- **Private.** Everything runs in your browser. Only the caption text and slide text go
  to the AI provider you pick. Nothing goes to me. See the [privacy policy](skim-extension/docs/privacy.md).
- **Works with** Chrome, Edge, Brave and Arc. A Firefox 140+ build is included but not tested yet.

**Install (Chrome / Edge / Brave):**
1. Download `skim-chrome-0.1.0.zip` from the [latest release](https://github.com/sohammm-23/skim/releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the unzipped folder.
3. Open any YouTube lecture and click **Skim**. The first time, it asks for your free key.

Edge Add-ons and Firefox Add-ons listings are on the way. Extension docs and source:
[`skim-extension/`](skim-extension/README.md).

## The command-line tool

The CLI does more: it handles local video files and lectures without captions (Whisper),
and exports to Obsidian, Notion and PDF.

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
python skim.py open                   # latest notes in your browser, with an "ask the lecture" box
python skim.py open <video-id>        # a specific lecture's notes
python skim.py chat                   # ask questions about your notes
python skim.py share                  # publish latest notes -> public URL
python skim.py index                  # build search over every lecture you've processed
python skim.py ask "<question>"       # answer from all lectures, cited to lecture @ timestamp
python skim.py ask "<q>" --sources    # just the matching moments, no LLM call
```

## Search across lectures

`skim ask` answers from every lecture you've processed, and each claim links to the
moment in the video where it was said. If your lectures don't cover the question, it
says so instead of guessing.

- **chunks:** about 75 s windows of transcript that never split a sentence and
  overlap by one segment. Each carries its section title and the captions of slides
  shown during it.
- **retrieval:** keyword search (SQLite FTS5) plus local embeddings
  (`bge-small-en-v1.5` via fastembed), merged with reciprocal rank fusion. A local
  cross-encoder (`ms-marco-MiniLM-L-6`) rescores the top 8.
- **refusal:** if the best rerank score is below −6, Skim answers "not found" without
  calling the LLM.
- **storage:** one SQLite file (`data/rag/index.sqlite`), updated incrementally so only
  changed chunks are re-embedded. No server and no API key beyond Groq.

Measured on 40 hand-checked questions over 6 lectures (`python -m evals.run_eval`,
full report in [`evals/results.md`](evals/results.md)):

| retrieval | R@1 | R@3 | MRR@10 | ms/query |
|---|---|---|---|---|
| vector only | 0.900 | 1.000 | 0.942 | 10 |
| keyword only | 0.850 | 0.950 | 0.902 | 2 |
| hybrid | 0.950 | 1.000 | 0.975 | 12 |
| hybrid + rerank | 0.950 | 1.000 | 0.971 | 1,200 |

The rerank step doesn't improve ranking here. It's kept because its scores separate the
two groups cleanly: the lowest-scoring answerable question got −3.1, and the
highest-scoring off-topic question got −8.3.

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
