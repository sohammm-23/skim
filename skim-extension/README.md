# Skim for your browser

Turn a YouTube lecture into study notes, with the diagrams from the video, timestamp links back
into the lecture, and an "ask the lecture" box. Everything runs in your browser with your own
free AI key (Google Gemini or Groq). There's no Skim server.

## Install

Until Skim is in the browser stores, install it from a release zip.

**Chrome, Brave, Arc, Edge (from the zip)**
1. Download `skim-chrome.zip` from the latest release and unzip it.
2. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder.
4. Keep Developer mode on; Chrome turns developer-mode extensions off when it's switched off.

**Firefox (temporary, for testing)**
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and pick `manifest.json` inside the unzipped `skim-firefox` folder.
   Firefox removes temporary add-ons when it restarts; the signed release won't have that limit.

## Use

1. Open a lecture on YouTube.
2. Click the purple **✎ Skim** button under the video (or the Skim icon in the toolbar).
3. The first time, add a free key: [Gemini](https://aistudio.google.com/apikey) or
   [Groq](https://console.groq.com/keys).
4. Keep the YouTube tab open while Skim reads the captions and finds the diagrams.

## Develop

```bash
npm install
npm run build    # dist/chrome and dist/firefox (load either unpacked)
npm test
```

| Path | What it does |
|---|---|
| `src/contracts.js` | Shared data shapes and the message protocol between the parts |
| `src/background.js` | Opens the notes page when you click Skim |
| `src/content/` | Runs on YouTube: the Skim button, captions, diagram capture |
| `src/pages/notes/` | The notes page: runs the pipeline, shows the notes, ask box |
| `src/lib/slides/` | Perceptual hashing, slide grouping, OCR (tesseract.js, bundled) |
| `src/lib/notes/` | Notes engine (port of the CLI's `notes_engine.py`) |
| `src/lib/llm/` | Gemini and Groq clients |
| `src/lib/ask/` | Retrieval and cited answers for the ask box |
| `src/pages/options/` | Settings: provider, key, diagrams on/off |

Notes use the same `notes.json` shape as the Python CLI, so the two stay interchangeable.
