# LinkedIn post — Skim launch story (≤ LinkedIn 3000-char limit)

---

Two weeks ago, I cloned an open-source "video summarizer" project — and hit a wall
so funny I had to laugh: hardcoded Windows paths on my Mac, a requirements file
missing half its libraries, and an AI model that doesn't even exist anymore.

So I looked around for something better. The SaaS options were subscription walls
with paragraph-length summaries. The other open-source ones were demos wearing a
README.

The deeper problem wasn't the bugs anyway — it was the design. A transcript dumped
into one "summarize this" prompt, a PDF with the same five bullets every time.
That's not note-taking. That's compression.

So I rebuilt it from scratch. I call it Skim.

🎬 Paste a YouTube lecture → get notes a good student would actually take.

The architecture, because the boring decisions are where it got interesting:

1️⃣ Audio that survives reality — Whisper APIs cap uploads at ~25MB; a 2-hour
lecture blows through it. So ffmpeg compresses to mono Opus and stream-splits into
10-minute chunks, cut at the longest speech pause so it never breaks mid-sentence.

2️⃣ Timestamped transcription — every segment carries start/end times, merged into
one continuous timeline even across chunks. These timestamps power everything
downstream.

3️⃣ The diagrams (three rewrites!) — screenshotting every N seconds gives 300
near-identical frames. Instead: tiny thumbnails → group consecutive frames by
perceptual hash → a group that survives 30+ seconds means "the presenter parked on
this diagram and explained it" → dedupe, OCR, grab one full-res frame. My favorite
bug: comparing each frame to the PREVIOUS one let a slow camera pan morph slide A
into slide B without ever splitting. Anchoring to each group's first frame fixed it.

4️⃣ Notes written like a student — deterministic pause-aware splits (zero LLM
calls), then exactly one LLM call per section that sees only its own text and its
own slides: sections, definitions, misconceptions, self-check Q&A — plus a caption
for every diagram, written from what the presenter said while that slide was up.

5️⃣ One structured JSON → every format — editable HTML (diagrams embedded,
clickable timestamps back into the video), paginated PDF, Notion page, and direct
writes into your Obsidian vault: one wiki-linked note per key concept, so your
knowledge graph builds itself lecture by lecture.

Everything runs locally and free — only transcribed text touches an API, never
the video. 97 tests guard the pipeline; nearly every one exists because it caught
a real bug the day I wrote it.

A 31-minute lecture → 7 sections, 33 diagrams with in-context captions, ~10
minutes of processing. (Architecture diagram in the image 👆)

If you study from videos — or know someone who does — what would make generated
notes trustworthy enough to actually study from?

Repo in the first comment. 🙏

#Python #OpenSource #MachineLearning #EdTech #SoftwareEngineering #SideProject

---

*First comment (post yourself right after publishing):*

I open-sourced the whole thing — one setup script and you're running:
https://github.com/sohammm-23/skim

Real output from a 31-min backend engineering lecture (7 sections, 33 diagrams
with captions):
https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html
