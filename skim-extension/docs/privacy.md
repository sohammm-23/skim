# Skim privacy policy

**Last updated:** 25 December 2026

Skim is a browser extension that turns a YouTube lecture into study notes, using an AI key that
you provide. This policy explains, in plain English, what Skim saves in your browser, what it
sends over the internet, and how to remove your data.

**Short version:** Skim has no server, so there is nowhere for your data to be sent. Your
lectures and notes stay in your browser. The only data that leaves your device is the lecture
text (captions and text read from slides) sent straight from your browser to the AI provider you
chose — Google Gemini or Groq — using your own API key. There are no analytics, no tracking, and
no ads.

## What Skim stores in your browser

| What | Where | Details |
|---|---|---|
| Settings and API key | Browser extension storage (`chrome.storage.local` / `browser.storage.local`), entry `skim:settings` | The AI provider you chose (Gemini or Groq), your API key, an optional custom model name, and whether diagram capture is on or off. This storage is local to your browser profile and is **not** synced between devices. |
| Lecture notes cache | Local IndexedDB database `skim`, store `lectures` | For each lecture you've skimmed: the generated notes, the transcript (captions), the captured slide images and their OCR text, and the time it was saved. Kept so reopening the same lecture shows your notes immediately without using your AI quota again. |
| Your edits to notes | The notes page's local storage (`localStorage`), key `skim:edits:<videoId>:<generated_at>` | Autosaved changes you make by typing directly in the notes sheet. |
| Exports you ask for | Your own Downloads folder / clipboard | Only when you click **Save as HTML** (downloads an HTML file) or **Copy Markdown** (copies text to your clipboard). Skim does not upload these anywhere. |

Everything above stays on your device. Skim does not use cookies for its own purposes, and it
does not store anything on a server.

## What Skim sends, and where

### 1. To the AI provider you choose (only)

When you create notes, test your key, or use the "ask the lecture" box, your browser sends a
request **directly** to one of these two providers, whichever you selected in settings:

- **Google Gemini** — `https://generativelanguage.googleapis.com` (Google's AI Studio / Gemini API)
- **Groq** — `https://api.groq.com`

The request includes your API key (in an HTTP header), the model name, and the lecture content
needed for that step:

- **Writing notes:** the captions (transcript text with timestamps), the lecture title and
  duration, and the text OCR found on the captured slides. Slide images themselves are processed
  locally in your browser and are **not** sent to the provider.
- **Asking a question:** your question, plus the relevant passages of the transcript and slide
  captions that Skim found for it, and the lecture title.
- **Testing your key:** a small request to the provider's model list, which spends no tokens.

The provider processes that content under its own terms and privacy policy — for example
[Google's Privacy Policy](https://policies.google.com/privacy) and
[Groq's Privacy Policy](https://groq.com/privacy-policy/). Skim does not control what the
provider does with requests you send using your key.

### 2. To YouTube (the site you are already using)

Skim's content script runs on `https://www.youtube.com/*`. While you are skimming a lecture, it
reads the video's captions and player information, requests the video's watch page and caption
track, may fetch the video's thumbnail "storyboard" images from `https://i.ytimg.com`, and briefly
seeks the video player to capture frames of slides. These are requests to YouTube itself, using
the same kind of access the YouTube page already has; Skim does not send your YouTube data to
the developer or to anyone else. YouTube's own privacy policy applies to your use of YouTube.

### 3. To the developer: nothing

There is **no Skim server**. The developer does not receive, see, or store your API key, your
lectures, your notes, your questions, or any usage data.

### What Skim does not do

- No analytics, telemetry, crash reporting, advertising, or tracking pixels.
- No selling or sharing of data with anyone.
- No remote code: all extension code, OCR engine files (tesseract.js and its English language
  data), and models are bundled inside the extension. Nothing is loaded from a CDN.

## Permissions, and why Skim needs them

- **storage** — to save your settings and API key in your browser.
- **tabs** — to open the notes tab for the lecture you clicked, and to check the YouTube tab
  while collecting captions and slides.
- **scripting** — to add Skim's helper scripts to a YouTube tab that was already open before you
  installed the extension.
- **Host access to `www.youtube.com` and `i.ytimg.com`** — to add the Skim button on lecture
  pages, read captions, and grab slide frames.
- **Host access to `generativelanguage.googleapis.com` and `api.groq.com`** — to send your
  requests directly to the AI provider you chose. These permissions do not let Skim read any
  other websites.

## Your choices and deleting your data

- **Your AI key** stays in your browser and is only sent to the provider you selected. Saving a
  new key in Skim's settings replaces the old one. You can also revoke a key at any time in
  [Google AI Studio](https://aistudio.google.com/apikey) or the
  [Groq console](https://console.groq.com/keys).
- **Settings** has no one-click "delete everything" button yet. To remove your key and all local
  data, **remove/uninstall the extension** from your browser (in Edge: `edge://extensions` →
  **Remove**; in Chrome: `chrome://extensions` → **Remove**). Uninstalling deletes the
  extension's local storage, IndexedDB notes cache, and saved edits.
- **While the extension is installed**, you can clear the cached lecture notes and autosaved
  edits by opening the Skim notes page, opening the browser's Developer Tools → **Application**
  → **Storage**, and choosing **Clear site data** for the extension. (Your API key and settings
  live in the browser's extension storage, so removing the extension is the way to delete those
  together; the settings page has no separate "delete key" button yet.) You can clear the cached
  notes for one lecture by opening that lecture and clicking **Regenerate**, which overwrites the
  saved notes.
- **Exported files** (HTML downloads) are ordinary files on your computer; delete them like any
  other file.

## Children's privacy

Skim is intended for students and general audiences and is not directed at children under 13.
Skim does not knowingly collect personal information from anyone, because it does not collect
personal information at all.

## Changes to this policy

If this policy changes, the updated version will be posted at this page with a new "last
updated" date.

## Contact

Questions about this policy or Skim's privacy practices? Contact:
**[your-email@example.com]** — replace this placeholder with a real contact address before
publishing the store listing.
