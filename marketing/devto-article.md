# I built an open-source video-to-notes converter — here's the pipeline behind it

*Posted to dev.to (tags: python, opensource, ffmpeg, ai). This article doubles as
the Google-indexed backlink to the repo — keep the links in.*

---

Watching a 2-hour lecture and then trying to write notes is the worst kind of
double work. I wanted a tool where I paste a YouTube link and get the notes
**a good student would have taken** — not a paragraph-summary, but sections,
definitions, worked examples, self-check questions — *including the slides the
presenter showed, explained in context*.

That tool is [Skim](https://github.com/sohammm-23/skim), it's free and runs
locally. Here's how the pipeline actually works, including the parts that took
three rewrites.

## The 5-stage pipeline

### 1. Audio that survives Groq's limits

Whisper-class APIs accept ~25MB per call. A 2-hour lecture blows past that. So:
`ffmpeg` compresses everything to mono Opus at 32kbps first — a 28MB track became
7.5MB — and if that's still too big, the audio is stream-split into 10-minute
chunks. Chunk boundaries snap to the **longest speech pause** inside a scan window,
so cuts almost never land mid-sentence.

### 2. Timestamped transcription

Whisper runs with `verbose_json`, returning per-segment start/end times. Each
chunk's timestamps are offset-merged (probed with ffprobe) so a 3-hour video split
into 18 chunks yields one continuous timeline. These timestamps power everything
later: section boundaries, and the "what was being said while this slide was up"
linking.

### 3. The diagrams (the hard part)

The naive approach — screenshot every N seconds — produces hundreds of
near-duplicates. Instead:

- sample tiny (160px) thumbnails at a fixed interval — one ffmpeg pass
- group **consecutive** frames with identical perceptual hashes; a group that
  persists 30+ seconds means "the presenter parked on this diagram and explained it"
- compare against each group's **anchor** frame, never the previous frame —
  otherwise a slow camera pan chains slide A into slide B without ever splitting
  (regression-tested after it bit me)
- drop non-slides by modal-background dominance (presentations are one flat color
  + text; talking heads aren't)
- grab one full-resolution frame per unique slide, OCR it with tesseract

The result on a 31-minute lecture: 33 unique diagrams, each with an OCR text body
and a timestamp range.

### 4. Notes written like a student, not a summarizer

The transcript is split into blocks at pause points (deterministic, zero LLM
calls). Each block gets **one** LLM call that returns structured JSON: a title,
an overview, teaching-voice bullets, key terms, callouts tagged as
definition/important/misconception/example, self-check Q&A — and a caption for
each of *its* slides, written from the slide's OCR text plus what the presenter
was saying while it was on screen. That pairing — image + context — is the whole
product.

A final merge pass receives **only the section summaries** (a test enforces that
full section bodies never reach it) and produces the agenda, recap, glossary and
per-concept wiki stubs.

### 5. One JSON, many notes

Every export renders from the same `notes.json`: a self-contained editable HTML
file (grid-paper "GoodNotes" theme, images embedded as data-URIs, clickable
timestamps that jump into the video), a paginated PDF via headless Chrome, an
Obsidian vault write (hub note + wiki-linked concept notes → your graph builds
itself), a Notion page via the API, or a public URL via GitHub Pages.

## What I learned

- **Tests catch real bugs**: my segment-collector once used printf-style `%03d`
  templates with `glob`, which matches literally — every 3-hour video would have
  crashed. The test suite grew to 106 tests precisely because each regression
  became a test.
- **The single JSON intermediate is what makes multi-target export trivial.** The
  LLM runs once; HTML/Obsidian/Notion are cheap renderers.
- **Token budgeting matters on free tiers**: sections never see the full
  transcript, only their slice — about `#sections + 2` LLM calls per lecture.

Try it: [github.com/sohammm-23/skim](https://github.com/sohammm-23/skim) — one
setup script, free Groq key, `python skim.py "<youtube link>"`.

Real output from a 31-minute backend-engineering lecture:
[see the actual notes](https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html).
