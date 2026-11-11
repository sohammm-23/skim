# Reddit posts (3 tailored versions — post separately, 2+ days apart)

---

## r/SideProject

**I built an open-source tool that turns video lectures into editable notes (with the slides from the video)**

Hey! I got tired of 2-hour lectures sitting unwatched, so over the last weeks I
built **Skim** — paste a YouTube link, get structured notes like a good student
would take: sections, definitions, Q&A — plus the *actual slides from the video*
extracted and explained in context, and clickable timestamps back into the video.

- Free + runs locally (only transcribed text touches the free Groq API)
- Exports: self-contained HTML (editable in the browser), PDF, Obsidian
  (wiki-linked concepts → your graph builds itself), Notion, or a public link

Demo notes from a real 31-min lecture:
https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html

GitHub (mac/linux, one setup script): https://github.com/sohammm-23/skim

Roast it — especially the diagram-extraction part, I rewrote it three times.

---

## r/ObsidianMD

**My lecture notes now write themselves into my vault (with the video's slides)**

I process YouTube lectures through my tool Skim and it writes into my vault as:
one hub note per lecture + one wiki-linked note per key concept — so my graph
literally builds itself as I study. Callouts become `> [!tip]` boxes, key terms
become definitions, and the slides shown in the video get OCR'd, embedded and
captioned in context.

It's free/local (transcription via Groq's free Whisper API). HTML/PDF exports too
if you're not a vault person.

Demo: https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html
Repo + setup script: https://github.com/sohammm-23/skim

The Obsidian export writes to a vault path you configure once in `.env`. Curious
how you'd want the graph structured differently — hub+concepts is my current shape.

---

## r/selfhosted

**Self-hosted alternative to video-summary SaaS: notes from YouTube lectures, locally**

Most "video to notes" services are subscriptions and send everything through their
cloud. I wanted the opposite, so I wrote Skim: ffmpeg + Whisper + slide extraction
(pHash dedup + OCR) + LLM notes, all local — the only external call is text-only
transcription to Groq's free tier (swappable for local whisper).

Outputs: self-contained editable HTML, PDF, Obsidian vault writes, Notion API page,
or a public share URL via GitHub Pages. One `setup.sh` installs everything
(ffmpeg, tesseract, venv) and asks for your free Groq key.

Demo (real output): https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html
Repo: https://github.com/sohammm-23/skim

Happy to answer infra questions — the fun part was making 1–3 hour lectures work
by compressing + auto-chunking the audio under the 25MB transcription limit.
