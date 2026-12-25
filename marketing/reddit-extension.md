# Reddit drafts: Skim browser extension

Image to attach: `marketing/extension/reddit-before-after.png`. For a gallery post, add
`notes-diagram.png` and `notes-ask.png`.

Before posting:
- Several subs remove posts that read as AI-written. Rewrite these in your own words.
  Treat them as notes on what to say, not text to paste.
- Always say you built it.
- One post per sub, a few days apart. Don't paste the same text everywhere.
- Install still means "Load unpacked" until Edge and Firefox approve it. Say so up
  front. People forgive a rough install, but not a surprise.

Links:
- Repo: https://github.com/sohammm-23/skim
- Release (zip): https://github.com/sohammm-23/skim/releases/latest
- Example notes: https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html

---

## Posts

### r/studytips (self-promo allowed if tasteful and on topic)

**Title:** I made a free extension that turns YouTube lectures into notes, slides included

I study mostly from YouTube, and pausing every 2 minutes to screenshot slides and
write things down was eating my evenings. So I built a small browser extension.

You click "Skim" under the video, and a few minutes later you get:
- notes split into sections, each with a timestamp that jumps back into the video
- the slides/whiteboard from the video, captured and explained where they come up
- a recap and a "common misconceptions" list
- a box where you can ask the lecture a question, and the answer links to the moment it was said

It's free. It uses your own free Gemini or Groq key, so there's no account or
subscription, and nothing goes to me. It only works on videos that have captions
(most lectures do, auto captions are fine).

Honest caveat: it isn't in the Chrome store yet, so for now you install the zip from
GitHub with "Load unpacked" (3 steps, in the README).

Example of the notes it made from a 31-min lecture: https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html
Code + download: https://github.com/sohammm-23/skim

Would love to hear what breaks, especially on long lectures or non-English ones.

### r/NoteTaking ("completely free and open source tools are welcome")

**Title:** Open-source extension: YouTube lecture → notes with the slides and timestamps

Built this for my own studying and it's free/open source, so sharing it here.

Click a button under a YouTube lecture and it writes sectioned notes, grabs the slides
shown in the video, and puts clickable timestamps on everything. There's an "ask the
lecture" box too. You can export as HTML or copy as Markdown (it pastes cleanly into
Obsidian/Notion).

Runs in your browser with your own free Gemini or Groq key. No account, no server.

Repo: https://github.com/sohammm-23/skim

Curious how people here structure notes from video. I went with agenda → sections →
recap → misconceptions, and I'm not sure that's the right shape for everyone.

### r/chrome_extensions

**Title:** [Open source] Skim: one-click notes + slide capture for YouTube lectures (MV3)

Some build details for people here:
- MV3. Captions come from the player's own timedtext request (a MAIN-world script
  hooks the `pot` token), with the transcript panel as a fallback.
- Slides: storyboard sprites → perceptual-hash grouping → full-res frames grabbed by
  seeking the player. It handles mid-roll ads and player stalls.
- OCR runs locally with tesseract.js (WASM). No remote code; the CDN fallbacks are stripped.
- LLM calls go straight from the extension to Gemini/Groq with the user's key. No backend.

Not on the Web Store yet (Edge and Firefox submissions are next). Zip on GitHub:
https://github.com/sohammm-23/skim

Feedback on the permission set is welcome: `storage`, `tabs`, `scripting`, plus youtube.com,
i.ytimg.com, and the two API hosts.

---

## Replies to existing threads

### r/JEENEETards: "Can someone pls build an app that takes a youtube lecture link, and gives lecture slide notes as one pdf"
https://www.reddit.com/r/JEENEETards/comments/1y01h3s/

> I built something close to this. It's a free browser extension: open the lecture on
> YouTube, click "Skim", and it captures the slides/board from the video and puts them
> in notes with timestamps. Then "Save as HTML" → print to PDF gives you one file.
> It isn't a slides-only PDF yet; you get the notes around them too. If slides-only would
> help, tell me and I'll add it. https://github.com/sohammm-23/skim (free, needs a free
> Gemini/Groq key, install is "load unpacked" for now)

### r/ProductivityApps: "Are there really no programs that can convert a YouTube lecture into a PPT?"
https://www.reddit.com/r/ProductivityApps/comments/1qg5nd3/

> Not PPT, but I made a free extension that pulls the slides out of a YouTube lecture
> (it detects when the slide changes and grabs a full-res frame), reads the text on them,
> and builds notes around them. Disclosure: I'm the dev. https://github.com/sohammm-23/skim
> A slides-only export is a good idea. Would PDF be enough, or do you really need editable PPT?

### r/indianstartups: "One click Youtube content into notes, is there a ..."
https://www.reddit.com/r/indianstartups/comments/1s9m2hq/

> Built exactly this as a side project. One click under the video → notes with sections,
> slides and timestamps. It's free and open source, and you bring your own free Gemini/Groq key,
> so there are no server costs and nothing to charge for. https://github.com/sohammm-23/skim

### r/SSCCGL: "how do you take notes while studying from YouTube?"
https://www.reddit.com/r/SSCCGL/comments/1x9l2kw/

> What helped me: watch without pausing, then make notes from the transcript afterwards.
> I got lazy and built a free extension that does that step: it makes notes with
> timestamps so you can jump back to the part you didn't get. https://github.com/sohammm-23/skim
> (I made it, it's free.) Still worth writing the key formulas by hand, though. That's
> what makes them stick.

### r/NPTEL: "Where to access ppt / notes for Problem Solving Through C"
https://www.reddit.com/r/NPTEL/comments/1senrjw/

> If you can't find the PPTs, the lectures are on NPTEL's YouTube channel, and I made a
> free extension that captures the slides from the video into notes (with timestamps).
> https://github.com/sohammm-23/skim. Disclosure: I'm the dev. Not as clean as the
> original PPT, but it beats screenshotting every slide.

### r/NoteTaking: "Do you use recorded video lectures to study? What's your process?"
https://www.reddit.com/r/NoteTaking/comments/1rk5sjn/

> My process: watch once at 1.5x without notes, then generate a first draft of notes
> and edit it while rewatching only the parts I didn't get. I built a free tool for the
> draft step (https://github.com/sohammm-23/skim, I'm the dev). It keeps timestamps on
> every section, which makes the "rewatch only what you missed" part fast.
