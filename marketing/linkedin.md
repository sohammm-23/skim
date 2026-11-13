# LinkedIn post — Skim launch story

*(paste as ONE post. Put the GitHub link in the FIRST COMMENT, not the body —
LinkedIn down-ranks posts with external links in the body. Post Tue–Thu, 9–11am
your timezone. Reply to every comment in the first hour — that's what actually
distributes it.)*

---

Two weeks ago, I cloned an open-source "video summarizer" project — and hit a wall
so funny I had to laugh.

Hardcoded Windows paths (on my Mac). A requirements file missing half the libraries.
An AI model that no longer exists on the provider's servers. And when it crashed, the
error handler swallowed the real error and gave me nothing.

It "worked on someone's machine." It just wasn't mine.

I could have forked and patched. But the deeper problem wasn't the bugs — it was
the design. A transcript dumped into one "summarize this" prompt, a PDF with the
same five bullets every time. That's not note-taking. That's compression.

So I rebuilt it from scratch. I call it Skim.

🎬 Paste a YouTube lecture → get notes a good student would actually take.

Here's the architecture, because the boring decisions are where it got interesting:

𝟭. 𝗔𝘂𝗱𝗶𝗼 𝘁𝗵𝗮𝘁 𝘀𝘂𝗿𝘃𝗶𝘃𝗲𝘀 𝗿𝗲𝗮𝗹𝗶𝘁𝘆
Whisper-class APIs cap uploads at ~25MB. A 2-hour lecture blows through that.
So: ffmpeg compresses to mono Opus, and if it's still too big, the audio is
stream-split into 10-minute chunks — cut at the LONGEST speech pause near the
target point, so it almost never breaks mid-sentence.

𝟮. 𝗧𝗶𝗺𝗲𝘀𝘁𝗮𝗺𝗽𝗲𝗱 𝘁𝗿𝗮𝗻𝘀𝗰𝗿𝗶𝗽𝘁𝗶𝗼𝗻
Whisper runs with per-segment start/end times. Chunk offsets are merged via ffprobe,
so a 3-hour lecture in 18 chunks becomes one continuous timeline. These timestamps
power everything downstream.

𝟯. 𝗧𝗵𝗲 𝗱𝗶𝗮𝗴𝗿𝗮𝗺𝘀 (𝘁𝗵𝗲 𝗽𝗮𝗿𝘁 𝘁𝗵𝗮𝘁 𝘁𝗼𝗼𝗸 𝘁𝗵𝗿𝗲𝗲 𝗿𝗲𝘄𝗿𝗶𝘁𝗲𝘀)
Screenshotting every N seconds gives you 300 near-identical frames. Instead:
sample tiny thumbnails → group consecutive frames by perceptual hash → a group
that survives 30+ seconds means "the presenter parked on this diagram and
explained it" → dedupe, OCR, grab one full-res frame. One subtle bug taught me a
lot: comparing each frame to the PREVIOUS frame lets a slow camera pan morph slide
A into slide B without ever splitting. Anchoring to the group's first frame fixed
it — and became a regression test.

𝟰. 𝗡𝗼𝘁𝗲𝘀 𝘄𝗿𝗶𝘁𝘁𝗲𝗻 𝗹𝗶𝗸𝗲 𝗮 𝘀𝘁𝘂𝗱𝗲𝗻𝘁, 𝗻𝗼𝘁 𝗮 𝘀𝘂𝗺𝗺𝗮𝗿𝗶𝘇𝗲𝗿
The transcript is split at pause points (deterministic — zero LLM calls). Each
section gets exactly one LLM call that sees ONLY its own text and its own slides,
and returns structured JSON: sections, definitions, misconceptions, self-check
questions — plus a caption for every diagram, written from what the presenter was
saying while that slide was on screen.
Then a final merge pass that receives only section summaries (a unit test
enforces that full sections never reach it — token budgets are a design
constraint, not an afterthought).

𝟱. 𝗢𝗻𝗲 𝗝𝗦𝗢𝗡, 𝗺𝗮𝗻𝘆 𝗳𝗼𝗿𝗺𝗮𝘁𝘀
Every export renders from the same structured notes.json: an editable
self-contained HTML file (diagrams embedded, highlights, clickable timestamps
that jump back into the video), a paginated PDF, a Notion page, or direct writes
into your Obsidian vault — one wiki-linked note per key concept, so your
knowledge graph builds itself lecture by lecture.

The part I'm proudest of isn't the AI. It's that 97 tests guard the pipeline —
nearly every one exists because it caught a real bug the day I wrote it, like the
printf-template glob that would have crashed every 3-hour video.

Everything runs locally and free (transcription via a free API tier — only the
text leaves the machine, never the video).

A 31-minute lecture → 7 sections, 33 diagrams with in-context captions, ~10
minutes of processing.

If you study from videos — or know someone who does — I'd genuinely love your
take: what would make generated notes actually trustworthy enough to study from?

Repo in the first comment. 🙏

#Python #OpenSource #MachineLearning #EdTech #SoftwareEngineering #SideProject

---

*First comment (post it yourself right after publishing):*

I open-sourced the whole thing — one setup script and you're running:
https://github.com/sohammm-23/skim

Real output from a 31-min backend engineering lecture (7 sections, 33 diagrams
with captions):
https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html

Star it if you want the local-whisper + flashcards updates I'm working on next.
