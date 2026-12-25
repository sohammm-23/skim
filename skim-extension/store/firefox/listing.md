# Firefox Add-ons (AMO) listing — Skim

Prepared for submission of `release/skim-firefox-0.1.0.zip` (version 0.1.0).

## Name

Skim — lecture notes from YouTube

(31 characters; matches `name` in the manifest. If AMO asks for a Firefox-branded name, use "Skim — lecture notes for YouTube"; the add-on does not use Mozilla trademarks.)

## Summary (max 250 characters)

Turn a YouTube lecture into study notes, with diagrams and timestamp links back to the video. Skim runs in your browser with your own free Gemini or Groq key — no account, no Skim server, no tracking.

(200 characters.)

## Description

Skim turns a YouTube lecture into clean study notes you can actually revise from.

Open a lecture on YouTube, click the purple **✎ Skim** button under the video, and Skim:

- **Writes structured notes** from the lecture's captions: a short overview, the key points for each part, definitions and a glossary.
- **Pulls the slides and diagrams out of the video** and puts them next to the matching notes, with the text on each slide read locally in your browser (OCR).
- **Links every section back to the moment in the video**, so you can jump straight to the explanation you need.
- **Lets you ask the lecture questions** and answers with quotes and timestamps from the transcript.
- **Saves as you go**: notes are kept in your browser, you can edit them, and you can export them as a single HTML file to print or keep.

### You need a free AI key

Skim doesn't ship its own AI service. It uses your own free API key from one of these:

- **Google Gemini** (recommended) — get a free key at https://aistudio.google.com/apikey
- **Groq** (very fast; tighter limits on long videos) — get a free key at https://console.groq.com/keys

Getting a key takes about a minute. Paste it into Skim's settings page (it opens automatically after install), click **Test key**, then **Save**. Free keys have daily limits; if you hit one, wait a bit or switch to the other provider.

### Your privacy

- **No Skim server, no account, no analytics.** Nobody behind Skim sees your key, your lectures or your notes.
- **Your key stays in your browser** and is only sent to the provider you picked (Google or Groq).
- **Lectures are processed on your computer.** Captions and slides are read in your browser, and the slide text recognition (OCR) engine is bundled with the add-on — nothing is loaded from a CDN.
- **What leaves your browser:** when you click Skim, the lecture's transcript text, the text recognised on its slides, the video title and (for the ask box) your questions are sent directly from your browser to Google's Gemini API or Groq's API, using your key, to write the notes and answers. That's it. Your notes, the slide images and your edits stay on your device. Google's and Groq's own privacy terms apply to what you send them.

### Good to know

- Works on YouTube lectures that have captions (manual or auto-generated), in any language the AI provider handles well. The interface is in English.
- While Skim reads the captions and finds the diagrams, keep the YouTube tab open — it may briefly turn captions on and seek through the video to grab the slides, then puts the player back as it was.
- Turning off "Find diagrams in the video" in settings gives faster, text-only notes.
- Firefox 140 or later, on desktop. (Not tested on Firefox for Android.)

## Categories

- Primary: **Photos, Music & Videos** (`photos-music-videos`)
- Secondary: **Other** (`other`)

(AMO has no Education/Productivity category; comparable YouTube summary and transcript add-ons list under Photos, Music & Videos.)

## Tags

`youtube`, `study`, `notes`, `lecture`, `transcript`, `captions`, `summary`, `ai`, `ocr`, `slides`

(10 tags, comma-separated, lowercase.)

## Links

- **Homepage URL:** https://github.com/sohammm-23/skim  *(placeholder — confirm or replace)*
- **Support URL:** https://github.com/sohammm-23/skim/issues  *(placeholder — confirm or replace)*
- **Support email:** `<SUPPORT_EMAIL>`  *(placeholder — human to fill in with a real, monitored address; required by AMO)*
- **Privacy policy URL:** `<PRIVACY_POLICY_URL>`  *(placeholder — AMO asks for a privacy policy for add-ons that transmit data. Either host a short policy based on the "Your privacy" section above, or use the data-consent text in reviewer-notes.md.)*
- **License:** `<LICENSE>`  *(placeholder — pick one before submitting, e.g. MIT; the bundled third-party licences are Apache-2.0 / MIT.)*

## Data collection (AMO "Data collection" section)

- Does this add-on collect or transmit data? **Yes — website content** (lecture transcript text, OCR'd slide text, video title, and the user's questions are transmitted to the AI provider the user chose: Google Gemini or Groq, with the user's own API key).
- The manifest declares `browser_specific_settings.gecko.data_collection_permissions.required = ["websiteContent"]`.
- No analytics, telemetry, ads, or developer-operated servers.

## How to test (for reviewers)

1. Install the add-on (Firefox 140+ desktop). The settings page (Skim settings) opens in a new tab. If it doesn't, open it from the add-on's options (about:addons → Skim → Preferences).
2. Add a free AI key. The quickest is Groq: open https://console.groq.com/keys, sign up (free), click **Create API Key**, copy it. In Skim settings choose **Groq**, paste the key, click **Test key** (should say the key works), click **Save**. (Google Gemini works the same way with a key from https://aistudio.google.com/apikey; it is the default provider and handles long lectures better.)
3. Open https://www.youtube.com/watch?v=0Rwb4Xmlcwc (a ~31-minute backend-engineering lecture with slides) and accept cookies / dismiss any overlay if shown.
4. Click the purple **✎ Skim** button next to the like/share buttons under the video (or click the Skim toolbar icon while on the video).
5. Stay on the YouTube tab: a small banner at the bottom shows progress ("Skim is reading this lecture"). Skim reads the captions, samples storyboard thumbnails and captures the slides, then the notes tab comes to the front with the generated notes, slide images, and timestamp links.
   - With a free Groq key and diagrams on, this takes a minute or two. For a faster check, untick "Find diagrams in the video" in settings before clicking Skim (text-only notes, one AI request per transcript chunk).
6. In the notes tab, scroll through the notes, click a timestamp link such as "▶ 0:00" (opens the lecture at that moment in a new tab), click **ask the lecture** at the bottom and ask something the lecture covers (e.g. "What is a load balancer?"), edit a line (edits are saved in your browser), and use the toolbar: **Save as HTML**, **Copy Markdown**, **Regenerate**, **Settings**.
7. If anything fails, the notes tab shows the error plus a retry action (and "Open settings" for a rejected key); the add-on's background page and the notes page console contain `[skim]` log lines.

Notes for the reviewer:

- The add-on makes no network requests except: youtube.com pages/assets (reading the current lecture), i.ytimg.com storyboard thumbnails (finding slides), and the AI provider chosen in settings (generativelanguage.googleapis.com or api.groq.com).
- If you prefer not to create a key, you can still verify the UI: clicking the toolbar icon on a non-video page opens a help page, and the settings page's "Test key" button with an invalid key shows the provider's error message.
