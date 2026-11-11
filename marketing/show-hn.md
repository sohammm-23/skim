# Show HN: Skim — open-source video-to-notes converter (YouTube lectures → editable notes)

**Link:** https://github.com/sohammm-23/skim
**Live demo output:** https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html

---

Hi HN! I kept losing lectures and tutorials to the "I'll watch it later" pile, so I
built **Skim**: paste a YouTube link (or a local video), and it produces
classroom-quality notes — with the **diagrams actually shown in the video** bound to
the exact speech around them, timestamp links back into the video, and exports to
Obsidian / Notion / PDF / a public URL.

What makes it different from summary SaaS:

- It doesn't summarize a transcript — it *takes notes like a student*: sections,
  definitions, key terms, misconceptions, self-check Q&A
- It watches the video: detects slides/diagrams via static-frame grouping +
  perceptual-hash dedup, OCRs them, and captions each one *in the context of what
  the presenter was saying while it was on screen*
- Every export target (HTML/Obsidian/Notion/PDF) renders from one structured
  `notes.json`, so quality never diverges between formats
- Local-first: only the transcribed text touches an API (free Groq tier); audio,
  frames and notes never leave your machine

The pipeline: ffmpeg compresses/chunks audio → Whisper (timestamped) → static-frame
slide detection + pHash dedup + OCR → map-reduce LLM pass → renderers. A 30-minute
lecture processes in about a third of its runtime.

Stack: Python, ffmpeg, faster-whisper-style chunking via Groq, LangChain-lite, reportlab.

It runs from one script: `./setup.sh`, then `python skim.py "<yt link>"`.

Demo notes from a real 31-min lecture:
https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html

Repo: https://github.com/sohammm-23/skim

Known limitations I'll be honest about: audio quality makes or breaks transcription
accuracy; slide detection assumes presenter-style videos (talking-head podcasts get
0 diagrams by design); the 97 tests cover the pipeline, not transcription quality.

Ask me anything — especially about the diagram-extraction heuristics, that part
took the longest to get right.
