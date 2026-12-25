# Skim — Microsoft Edge Add-ons listing kit

Use this file to fill in the "Publish to Microsoft Edge Add-ons" form (Partner Center).
Images for the listing are next to this file (see **Assets** at the bottom).

## Identity

- **Name:** Skim — lecture notes from YouTube
- **Short name (manifest):** Skim
- **Version:** 0.1.0 (from `src/manifest.base.json`)
- **Category:** Education
- **Support / contact:** [your-email@example.com] — replace before publishing
- **Privacy policy URL:** [https://example.com/skim/privacy] — publish `docs/privacy.md` at a public
  URL (e.g. GitHub Pages or the repo on GitHub) and paste that link here. Edge requires a
  privacy policy URL because Skim handles an API key and lecture content.

## Short description (≤ 150 characters)

> Turn any YouTube lecture into study notes with diagrams, timestamp links and an ask box. Bring
> your own free AI key.

(116 characters including spaces.)

## Full description

**Skim turns a YouTube lecture into tidy study notes — with the diagrams from the video, links
back to the exact moment, and an "ask the lecture" box that answers with timestamps.**

Open a lecture on YouTube, click the purple **✎ Skim** button under the video, and Skim does the
rest:

- **Reads the captions** — human-made or auto-generated.
- **Finds the slides and diagrams** in the video and puts them into your notes, with the text
  on each slide read locally in your browser.
- **Writes structured notes** — an intro, agenda, section-by-section notes with timestamps, a
  recap, common misconceptions, key terms, self-check questions and answers, a glossary and key
  concepts.
- **Lets you edit, save and copy** — type directly in the notes (changes autosave), save them as
  a standalone HTML file, or copy them as Markdown.
- **Answers your questions** — ask anything the lecture explains and Skim answers using the
  lecture, with clickable timestamp citations that jump to that moment in the video.

Notes are cached in your browser, so opening the same lecture again is instant.

### You bring your own free AI key

Skim doesn't have its own server or subscription. It uses a free API key that you create with
either **Google Gemini** (recommended for long lectures) or **Groq** (very fast, lower limits on
long videos). Creating a key takes about a minute:

- **Gemini:** go to <https://aistudio.google.com/apikey>, sign in with a Google account, click
  **Create API key**, copy it, then paste it into Skim's settings and click **Save** (use
  **Test key** to check it first).
- **Groq:** go to <https://console.groq.com/keys>, sign up for free, click **Create API Key**,
  copy the key (it's shown once), then paste it into Skim's settings and click **Save**.

Free keys have daily limits. If Skim says you've hit one, wait a little or switch to the other
provider in settings. Skim opens its settings page automatically the first time you install it.

### Privacy, in plain English

- **No Skim server, no account, no analytics, no ads.** The developer never receives your key,
  your lectures, or your notes.
- **Your key stays in your browser** (local extension storage) and is sent only to the AI
  provider you chose.
- **Lecture text goes straight from your browser to that provider** — captions, text read from
  slides, and your questions — over the provider's own API. Captions are read from YouTube; the
  video's slide frames are captured and OCR'd entirely in your browser.
- **Everything is bundled** — no remote code, no CDN. Removing the extension deletes your key,
  settings and cached notes.

Read the full privacy policy: [link to your hosted `docs/privacy.md`].

Works in Microsoft Edge and other Chromium browsers (Chrome, Brave, Arc, Opera) on desktop.

## Search terms (7 max)

1. YouTube lecture notes
2. lecture summary
3. study notes
4. AI note taker
5. YouTube transcript
6. college study
7. Gemini Groq notes

## Permissions (for the certification form, if asked)

- `storage` — saves provider, API key, model and diagrams setting locally.
- `tabs` — opens the notes tab for the lecture and finds the YouTube tab while collecting.
- `scripting` — adds the content scripts to a YouTube tab that was already open at install.
- `https://www.youtube.com/*`, `https://i.ytimg.com/*` — Skim button, captions, storyboard
  thumbnails, slide frames.
- `https://generativelanguage.googleapis.com/*`, `https://api.groq.com/*` — sends note/ask
  requests directly to the AI provider the user selected.

## Testing notes (for Edge certification)

Skim needs no test account from us: the reviewer uses their own free AI key. Steps:

1. Install the extension. The **Skim settings** page opens automatically. (If it doesn't, open
   the extension's options page from `edge://extensions` → Skim → **Extension options**.)
2. Choose **Groq**, paste a free API key created at <https://console.groq.com/keys> (free sign-up;
   click **Create API Key** and copy the `gsk_…` key), then click **Save**. **Test key** is
   optional. (A free Gemini key from <https://aistudio.google.com/apikey> works too — pick
   Google Gemini in settings.)
3. Open <https://www.youtube.com/watch?v=0Rwb4Xmlcwc> and wait for the page to finish loading.
4. Click the purple **✎ Skim** button next to the video's like/share row (or click the Skim
   toolbar icon while on the video tab).
5. A progress banner appears on the video ("Skim is reading this lecture"). Keep this YouTube
   tab in front for about **1 minute** while Skim reads the captions and gathers slide frames
   (the video may briefly jump around and play muted — it is restored afterwards). Do not
   close or reload the tab.
6. When capture finishes, the notes tab comes to the front and generates the notes with Groq.
   This usually takes under a minute; leave the notes tab open until "Writing notes" finishes.
   You should see the notes sheet, a section with a slide image if the video has one, and the
   **ask the lecture** button at bottom-left.
7. Clicking the same video again later shows the cached notes instantly (stored in the
   browser, no API call).

Notes:
- Free-tier keys are rate-limited; if Groq reports a rate limit, wait about a minute or try a
  Gemini key instead. An already-generated lecture can be reopened from the notes tab without
  using quota.
- No new note generation is triggered by simply opening the settings page.

## Assets

| File | Size | Use |
|---|---|---|
| `promo-tile-440x280.png` | 440 × 280 | Promo tile (store listing logo) |
| `screenshot-1-notes-1280x800.png` | 1280 × 800 | Screenshot 1 — full notes page (intro, agenda, recap) |
| `screenshot-2-diagram-1280x800.png` | 1280 × 800 | Screenshot 2 — captured slide/diagram with timestamp and OCR caption |
| `screenshot-3-ask-1280x800.png` | 1280 × 800 | Screenshot 3 — "ask the lecture" box open |
| `screenshot-4-settings-1280x800.png` | 1280 × 800 | Screenshot 4 — settings page (API key masked) |

The screenshots show Skim running on real Chrome with the lecture *But what is a neural
network? | Deep learning chapter 1* (3Blue1Brown) and the real notes generated from it. The
promo tile uses `design/logo/skim-wordmark.svg`.
