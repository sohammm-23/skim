# Reviewer notes — Skim (Firefox Add-ons submission)

Add-on: **Skim — lecture notes from YouTube**, version 0.1.0
Package: `release/skim-firefox-0.1.0.zip`
Source archive: `release/skim-source-0.1.0.zip`
Add-on ID: `skim@sohammm-23.github.io`
Minimum Firefox: **140.0** desktop (`gecko_android.strict_min_version` 142.0)
Repository: https://github.com/sohammm-23/skim (extension lives in `skim-extension/`)

---

## 1. What the add-on does

On a YouTube watch page Skim adds a **✎ Skim** button. Clicking it opens a notes tab (a normal
extension page, `notes.html`) that asks the YouTube tab's content script for the lecture's captions
and for slide images, runs OCR on the slides locally, asks the AI provider selected by the user
(Google Gemini or Groq) to write structured notes, and shows them with slide images, timestamp
links and an "ask the lecture" box.

There is **no Skim server**. The developer operates no backend and receives nothing. There is no
analytics, telemetry, advertising or remote code. All requests go directly from the user's browser
to YouTube (to read the lecture the user is watching) or to the AI provider the user configured,
using the user's own API key.

High-level flow:

1. `background.js` (Firefox event page, ES module) only opens pages: `notes.html?tab=<id>` when the
   toolbar action or the injected button is used, and `options.html?welcome=1` once on install.
2. `content.js` (isolated world, YouTube pages) draws the Skim button and the progress banner, reads
   captions, samples frames/storyboards, and streams transcript + images to the notes page over a
   `runtime.connect` port.
3. `content-main.js` (MAIN world, YouTube pages) is a small bridge into YouTube's own player
   object. See section 4.
4. `notes.js` (`notes.html`) drives the pipeline: OCR (`ocr/*`), notes generation, rendering,
   editing, HTML/Markdown export, ask box, and caching of notes + transcript in IndexedDB on the
   extension origin.
5. `options.js` (`options.html`) stores provider, API key, optional model override, and the
   "find diagrams" toggle in `storage.local` under `skim:settings`.

---

## 2. Data collection and transmission (manifest declaration)

Manifest (`dist/firefox/manifest.json`, generated for the `firefox` target by `scripts/build.mjs`):

```json
"browser_specific_settings": {
  "gecko": {
    "id": "skim@sohammm-23.github.io",
    "strict_min_version": "140.0",
    "data_collection_permissions": { "required": ["websiteContent"] }
  },
  "gecko_android": { "strict_min_version": "142.0" }
}
```

### What is transmitted, to whom, and when

Only when the user clicks **Skim** (or asks a question in the ask box):

- **To the AI provider chosen by the user** — either
  `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (Gemini) or
  `https://api.groq.com/openai/v1/chat/completions` (Groq), authenticated with the user's own key
  (`x-goog-api-key` / `Authorization: Bearer …`):
  - the lecture **title** and the **transcript text** (captions, split into chunks; `notes/engine.js`),
  - up to 300 characters of **OCR text per slide** plus the slide's index within the lecture
    (`lib/notes/engine.js`),
  - for the ask box: the user's **question**, the lecture title, and the few transcript / slide /
    notes excerpts retrieved locally as the most relevant sources (`lib/ask/index.js`).
  - No images are sent; slides stay in the browser. The watch URL / video id is not part of any
    prompt (it is used locally to name and cache notes in IndexedDB).
- **To YouTube** (`www.youtube.com`, `i.ytimg.com`) — reading the lecture the user is watching:
  the watch page, caption tracks, and storyboard thumbnail images. Cookies for youtube.com are
  included only on same-origin requests the page itself would make (watch page / timedtext);
  storyboards use `credentials: "omit"`.

Nothing is sent to the add-on's developer or any fourth party.

### Why `websiteContent`

- Mozilla's taxonomy defines **website content** as "anything visible on a website — such as text,
  images, videos, and links — and anything embedded…"
  (https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/#taxonomy).
  The transcript, slide text and lecture title are text from a website (YouTube), and the
  question is typed by the user about that content.
- The Add-on Policies define data transmission as "any data that is collected, used, transferred,
  shared, or handled outside of the add-on or the local browser"
  (https://extensionworkshop.com/documentation/publish/add-on-policies/#6-data-collection-and-transmission-disclosure-and-control).
  Sending the transcript to Gemini/Groq is handled outside the browser, so it is transmitted data
  even though the user chose the provider and the request comes from the user's own key.
- It is **required**, not optional: Skim cannot write notes without sending the lecture text to the
  provider. Declaring `"none"` would be inaccurate.
- Not declared:
  - `technicalAndInteraction` — no usage data, crash reports, device or browser info is sent
    anywhere.
  - `browsingActivity` — the extension only operates on youtube.com; no browsing history or URLs
    are sent to the developer or to the AI provider (requests to the provider carry only the
    lecture text/title/question above).
  - `personallyIdentifyingInfo`, `locationInfo`, `searchTerms`, etc. — not collected or
    transmitted.
  - `authenticationInfo` — **judgement call, see below**: the API key is stored locally
    (`storage.local`) and sent only to the provider that issued it, as its own authentication
    header. It is not sent to the developer or any other party, and it is not an account with
    Skim (Skim has no accounts). If reviewers read the key in the provider's request header as
    `authenticationInfo`, add `"authenticationInfo"` to `required` in `scripts/build.mjs`
    (`firefox` branch) and rebuild.

### Why `strict_min_version` is 140.0 (not 128.0)

The MAIN-world content script needs Firefox 128+, but Firefox's built-in data-collection consent
(`data_collection_permissions`) is only supported on **Firefox for desktop 140+** (Android 142+).
For new extensions that transmit data, Mozilla's guidance is to either set `strict_min_version` to
140 (142 on Android) or ship a custom consent experience for older versions
(https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/#data-collection-experience-on-older-firefox-versions,
policy §6.2.2). Skim has no custom consent dialog, so it targets 140+ desktop / 142+ Android, where
Firefox's own install-time disclosure covers it.

`gecko_android.strict_min_version: "142.0"` is present because `web-ext lint` warns
(`KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION`) when the Android minimum (which otherwise
inherits `gecko.strict_min_version`) is below the version that understands
`data_collection_permissions`. Skim was built and tested for desktop YouTube; Android is declared
only at that minimum and has **not** been tested. If Android distribution is not wanted, uncheck
Android in AMO's compatibility settings for the add-on.

---

## 3. Permissions

### API permissions

| Permission | Why it is needed | Where it is used |
| --- | --- | --- |
| `storage` | Saves the user's settings (AI provider, API key, optional model override, "find diagrams" toggle) in `storage.local` under `skim:settings`, and lets the notes page react when settings change or the key is entered. | `src/pages/options/main.js`, `src/pages/notes/main.js` |
| `tabs` | The notes page is a separate tab that has to find and talk to the YouTube tab the user started from: `tabs.create` (background opens notes/help/options; notes page may open the video tab for "Regenerate"), `tabs.getCurrent` / `tabs.update` (bring notes to front when ready), `tabs.connect` (port to the content script), `tabs.query({url: "https://www.youtube.com/watch*"})`, `tabs.get`, `tabs.onUpdated`. The background also reads the clicked tab's URL to decide between notes and help. | `src/background.js`, `src/pages/notes/main.js` |
| `scripting` | If the user clicks Skim on a YouTube tab that was already open before the add-on was installed/reloaded (so the declared content scripts are not present), the notes page injects `content-main.js` (MAIN world) and `content.js` with `scripting.executeScript` and then connects. Nothing is injected into any other site. | `src/pages/notes/main.js` (`connectOrInject`) |

No `activeTab`, `<all_urls>`, `webRequest`, `cookies`, `history`, `bookmarks`, `downloads` or
`management` permission is requested. Downloads (HTML export) use an anchor with a `blob:` URL, no
permission needed.

### Host permissions

| Host | Why it is needed | Requests made |
| --- | --- | --- |
| `https://www.youtube.com/*` | The add-on's only job is to read a YouTube lecture the user is watching. Declared content scripts run on youtube.com (the whole site, because YouTube is a single-page app: navigating to a watch page does not reload the document, so the scripts must already be present on whatever youtube.com page the user starts from, then watch for navigation). The content scripts fetch the same youtube.com watch page / assets to find the caption tracks and storyboard spec when the in-page data is stale after SPA navigation, and fetch caption tracks (`/api/timedtext`). The notes page queries/scripts YouTube tabs only. | `GET` of youtube.com pages and caption URLs, with the user's YouTube cookies, same as the page itself. No writes, no uploads. |
| `https://i.ytimg.com/*` | YouTube's storyboard sprite sheets (the 160×90 seek-preview thumbnails, ~5 sheets per lecture) are used to find the distinct slides cheaply before grabbing full-resolution frames from the playing video. Fetched by the content script (`src/content/frames.js`). | `GET https://i.ytimg.com/sb/…jpg`, `credentials: "omit"`, read-only. |
| `https://generativelanguage.googleapis.com/*` | Google Gemini REST API — the default and recommended AI provider. Called from the notes page with the user's own API key: `POST /v1beta/models/<model>:generateContent` for notes/answers and `GET /v1beta/models/<model>` for the "Test key" button. | `POST`/`GET` JSON, `x-goog-api-key` header. |
| `https://api.groq.com/*` | Groq API (OpenAI-compatible) — alternative provider. Same calls from the notes page with the user's key: `POST /openai/v1/chat/completions`, `GET /openai/v1/models/<model>`. | `POST`/`GET` JSON, `Authorization: Bearer` header. |

All four host permissions are HTTPS-only and the extension makes no request to any other origin.
`fetch` calls to these hosts happen in the notes page (an extension page with host permissions) and
in the YouTube content scripts.

### Content scripts

| File | World | When | What |
| --- | --- | --- | --- |
| `content-main.js` (`src/content/main-world.js`) | `MAIN` | `document_start`, youtube.com, top frame only | Bridge to YouTube's player (section 4). |
| `content.js` (`src/content/index.js` + `captions.js`, `frames.js`, `bridge.js`, `lib/slides/*`) | isolated (default) | `document_idle`, youtube.com | Skim button + progress banner in a closed shadow root; caption reading; slide capture; messaging. |

---

## 4. Why there is a MAIN-world script

`content-main.js` exists solely to access YouTube's own player state and requests, which an
isolated-world content script cannot see:

- **Captions token.** YouTube's timedtext endpoint now returns an empty body unless the request
  carries a proof-of-origin token (`pot`) that only the player can mint. The token is bound to the
  video, so one captured player request unlocks every caption track of that video. The script
  wraps `XMLHttpRequest.prototype.open` and `window.fetch` as a **pass-through** (it always calls
  the original and never changes arguments or responses) and records only URLs whose path is
  `/api/timedtext` and that carry a `v` and a `pot` query parameter. It also calls the page's own
  `fetch` for that captured timedtext URL to retrieve the caption text (refusing any URL that is
  not same-origin `/api/timedtext`).
- **Player info.** Reads `#movie_player` (`getPlayerResponse()`, `getVideoData()`,
  `getDuration()`) for the current video's title, duration and the list of caption track URLs.
- **Driving the player.** Toggles YouTube's own captions button when the player has not requested
  captions yet (so a token-bearing request occurs) and restores the previous state; uses
  `player.seekTo()` to visit the times where slides were detected (only when the user asked for
  diagrams) so the real video frame can be captured, then restores the user's position, play state,
  rate, mute and volume. Seeking through the player API is required because YouTube only loads media
  for positions its player requested.
- **Fallback.** If the bridge is unavailable, `content.js` falls back to reading YouTube's "Show
  transcript" panel in the DOM and to `fetch`ing the same-origin watch page.

The isolated script (`bridge.js`) talks to it only through `document` `CustomEvent`s
(`skim:mw-req` / `skim:mw-res`) carrying JSON strings — no page objects cross the world boundary.
The script sends nothing off the device; its only network access is the same-origin timedtext
fetch described above. The same file is also declared as a content script and re-injected via
`scripting.executeScript({ world: "MAIN" })` when needed; `world: "MAIN"` in both places requires
Firefox 128+, which is why the minimum version cannot go below 128 (it is 140 for the data-consent
reason above).

---

## 5. Bundled third-party code and the remaining lint warnings

`web-ext lint` on `dist/firefox` and on the packaged zip reports **0 errors, 0 notices and 3
warnings**, all `DANGEROUS_EVAL` ("The Function constructor is eval") in third-party library code.
Everything else in the extension is first-party code written for Skim.

### Third-party files / modules

Versions are those pinned in `package-lock.json` (lockfile v3); files are copied or bundled
unmodified from the released npm packages.

| Package | Version | License | Upstream | Where it ends up in `dist/firefox` |
| --- | --- | --- | --- | --- |
| `tesseract.js` | 7.0.0 | Apache-2.0 | https://github.com/naptha/tesseract.js | Main-thread API bundled into `notes.js` by esbuild; prebuilt worker copied to `ocr/worker.min.js` (two hard-coded CDN URL prefixes rewritten — see "Build-time URL scrub" below) |
| `tesseract.js-core` | 7.0.0 | Apache-2.0 | https://github.com/naptha/tesseract.js-core | `ocr/tesseract-core-simd-lstm.wasm.js` and `ocr/tesseract-core-lstm.wasm.js` copied verbatim (JS wrappers with embedded WebAssembly, LSTM-only builds; SIMD one is used when `WebAssembly` SIMD is available) |
| `@tesseract.js-data/eng` | 1.0.0 | MIT (package); traineddata from `tessdata_best`, Apache-2.0 | https://github.com/naptha/tessdata , https://github.com/tesseract-ocr/tessdata_best | `ocr/lang/eng.traineddata.gz` copied verbatim (English LSTM model, `4.0.0_best_int`, ~2.95 MB) |
| `regenerator-runtime` (transitive dependency of `tesseract.js`) | 0.13.11 | MIT | https://github.com/facebook/regenerator | Bundled into `notes.js` by esbuild (compiled `async` helpers used by tesseract.js) |

Copied files are listed in `scripts/ocr-assets.mjs`; npm integrity hashes for them are in
`package-lock.json`:

- `tesseract.js@7.0.0` — sha512-exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==
- `tesseract.js-core@7.0.0` — sha512-WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==
- `@tesseract.js-data/eng@1.0.0` — sha512-mbTumm6KQPUHyzTPQaF3ObXYnx0SqqfV2nabqFVQBwD6Kl7PhGSLSzOlfFTWy0P3BjghaSKA2W9GB19Jk+ZcTg==
- `regenerator-runtime@0.13.11` — sha512-kY1AZVr2Ra+t+piVaJ4gxaFaReZVH40AKNo7UCX6W+dEwBo/2oZJzqfuN1qLq1oL45o56cPaTXELwrTh8Fpggg==

### Build-time URL scrub (both targets; in `scripts/build.mjs`, outside the Firefox-only branch)

tesseract.js ships hard-coded jsdelivr CDN fallbacks in its browser defaults
(`tesseract.js/src/worker/browser/defaultOptions.js`: `workerPath: https://cdn.jsdelivr.net/npm/tesseract.js@v…/dist/worker.min.js`,
and similar defaults inside `dist/worker.min.js` for `corePath` / `langPath`). Skim never uses
those defaults — `src/lib/slides/ocr.js` passes explicit local `workerPath`, `corePath` and
`langPath` under `ocr/` — but the strings would otherwise sit in the shipped files and look like
remote-code loads. The build therefore does two narrow things (in `scripts/build.mjs`, added while
packaging the Chrome/Edge builds and shared by both targets):

1. `localOcrDefaults` (an esbuild `onLoad` plugin) substitutes
   `tesseract.js/src/worker/browser/defaultOptions.js` at bundle time with a tiny re-export of
   `constants/defaultOptions.js` (the same object minus the jsdelivr `workerPath`). This is the
   only module esbuild replaces, and the output `notes.js` contains no CDN URL.
2. `scrubOcrCopy` rewrites two literal URL prefixes in the copied `ocr/worker.min.js`:
   `https://cdn.jsdelivr.net/npm/@tesseract.js-data/` → `ocr/lang/` and
   `https://cdn.jsdelivr.net/npm/tesseract.js-core@v` → `ocr/`. No other bytes change.

`ocr/tesseract-core-simd-lstm.wasm.js`, `ocr/tesseract-core-lstm.wasm.js` and
`ocr/lang/eng.traineddata.gz` are byte-for-byte copies of the npm packages. `grep -c jsdelivr` is 0
across `dist/firefox` (`notes.js`, `ocr/worker.min.js`, both `.wasm.js` files).

**Note for Mozilla review:** the scrub is a minimal, URL-only change to a third-party file
(policy §4.8 prefers unmodified release libraries). It only removes unused remote-URL defaults in
favour of the copies already bundled in the package; no OCR logic is altered. If reviewers prefer
the unmodified worker, drop the `scrubOcrCopy` call and the plugin for `ocr/worker.min.js` in
`scripts/build.mjs`; runtime behaviour is identical because Skim passes local paths explicitly.

### The three lint warnings (all `DANGEROUS_EVAL`)

1. `ocr/worker.min.js` line 2, column 6916 — in the minified Tesseract worker bundle (built from
   tesseract.js 7.0.0 sources with webpack), the bundled `regenerator-runtime` has its standard
   fallback `Function("r", "regeneratorRuntime = r")(runtime)`. It only runs if assigning
   `globalThis.regeneratorRuntime` throws; it evaluates a constant literal, never external input.
2. `ocr/worker.min.js` line 2, column 109318 — webpack's runtime global-object probe
   `r.g = function(){ if ("object" == typeof globalThis) return globalThis; try { return this || new Function("return this")(); } … }()`.
   On Firefox `typeof globalThis === "object"`, so the `Function` branch is never reached.
3. `notes.js` line 548 — the same `regenerator-runtime` fallback bundled into the notes page
   (from tesseract.js's dependency). Same explanation: the `Function(...)` call is in the `else`
   branch of `typeof globalThis === "object"`; Firefox always takes the `globalThis` branch.

None of these evaluates user input, page data or network data. Both sites are upstream
`regenerator-runtime` / webpack runtime code that ships inside tesseract.js 7.0.0 and its worker;
patching them out would mean modifying third-party library logic, which Mozilla's policy
discourages (Add-on Policies §4.8). Line/column numbers are for the current build; they shift by a
few bytes whenever the worker copy is regenerated. The reviewer-visible first-party code that used
to assign `innerHTML` (`src/pages/notes/render.js`, restoring locally saved edits) was changed to
`DOMParser` + `sanitizeTree` before this submission, so no first-party lint warnings remain.

### Other lint-relevant observations

- No remote code is loaded or executed. All scripts are inside the package.
- Only two first-party `innerHTML` assignments remain, both with constant template strings inside
  closed shadow roots in `src/content/index.js` (the button and the progress banner); they do not
  interpolate any data and `web-ext lint` does not flag them.
- The notes page renders AI output and notes as DOM nodes (`textContent`), not HTML; edited notes
  restored from local storage are parsed with `DOMParser` into an inert document and sanitised
  (scripts, event-handler attributes, `javascript:` URLs and embedded frames/objects are stripped)
  before being inserted.

---

## 6. WebAssembly and Content Security Policy

Manifest:

```json
"content_security_policy": {
  "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
}
```

- `'wasm-unsafe-eval'` is required so the Tesseract OCR engine can compile its bundled WebAssembly
  inside the extension page and its extension-origin Web Worker. It is the narrow WASM-only source
  (not `'unsafe-eval'`). Firefox supports `'wasm-unsafe-eval'` in MV3 `extension_pages` CSP.
- `script-src` has no remote origins; `object-src 'self'`. Default-src is not relaxed.
- **No CDN and no network fetch for OCR assets.** `tesseract.js` is configured with local
  `workerPath`, `corePath`, `langPath` and `workerBlobURL: false` pointing at `ocr/` inside the
  extension (`src/lib/slides/ocr.js`): `ocr/worker.min.js`,
  `ocr/tesseract-core{,-simd}-lstm.wasm.js`, `ocr/lang/eng.traineddata.gz`. The language file is
  gzipped and Tesseract inflates it locally; nothing is downloaded at runtime. The library's own
  jsdelivr fallback defaults are also stripped at build time (see "Build-time URL scrub" above),
  so no `cdn.jsdelivr.net` string remains in the package.
- Swapping the old `innerHTML` assignment for `DOMParser` (see above) also keeps the notes page
  clear of the only first-party unsafe-assignment warning.

---

## 7. Building `dist/firefox` from the source zip

The packaged build is produced by esbuild 0.28.2 (bundling only, no minification) and by copying
static assets and the third-party OCR files. The source archive contains everything needed
(`package.json`, `package-lock.json`, `scripts/`, `src/`), and all dependencies come from the
public npm registry via `npm ci` (integrity hashes in the lockfile).

Environment used for the submitted build:

- macOS (darwin arm64), Node.js **v25.6.0**, npm **11.8.0**, `zip` CLI for `scripts/package.mjs`
- Node requirement: esbuild needs Node >= 18; the dev/test tooling (vitest 4.1.12, jsdom 29.1.1)
  declares `^20.19.0 || ^22.13.0 || >=24.0.0`. Node 22.13+ LTS, 24 or 25 all work for the build.

Steps (from the directory where the source zip was extracted — its root contains `package.json`):

```bash
unzip skim-source-0.1.0.zip -d skim-source
cd skim-source
node -v                 # v25.6.0 used for the submitted build
npm ci                  # installs esbuild, tesseract.js, tesseract.js-core, @tesseract.js-data/eng,
                        # regenerator-runtime (and jsdom/vitest, used only by `npm test`)
npm run build           # builds dist/chrome AND dist/firefox
# or, to build only the Firefox target:
node scripts/build.mjs firefox
```

Build output `dist/firefox/` is produced as follows:

| Output in `dist/firefox/` | Source |
| --- | --- |
| `background.js` | `src/background.js` bundled by esbuild, ESM (no third-party modules) |
| `content.js` | `src/content/index.js` + `captions.js`, `frames.js`, `bridge.js`, `lib/slides/*`, `contracts.js`; esbuild IIFE (no third-party modules) |
| `content-main.js` | `src/content/main-world.js`; esbuild IIFE (no third-party modules) |
| `notes.js` | `src/pages/notes/main.js` + `render.js`, `ask-ui.js`, `styles.js`, `lib/*`, `contracts.js`, `tesseract.js` 7.0.0, `regenerator-runtime` 0.13.11; esbuild ESM, with `tesseract.js/src/worker/browser/defaultOptions.js` replaced by the `localOcrDefaults` plugin in `scripts/build.mjs` |
| `options.js` | `src/pages/options/main.js` + `lib/llm/*`, `contracts.js`; esbuild ESM |
| `notes.html`, `notes.css`, `options.html` | copied verbatim from `src/pages/…` |
| `icons/{16,32,48,128}.png` | copied from `src/static/icon-sets/wordmark/` |
| `ocr/worker.min.js` | copied from `node_modules/tesseract.js/dist/worker.min.js` per `scripts/ocr-assets.mjs`, with the two CDN URL prefixes rewritten to local `ocr/` paths by `scrubOcrCopy` in `scripts/build.mjs` |
| `ocr/tesseract-core-lstm.wasm.js`, `ocr/tesseract-core-simd-lstm.wasm.js`, `ocr/lang/eng.traineddata.gz` | copied verbatim from `node_modules/` per `scripts/ocr-assets.mjs` |
| `manifest.json` | generated from `src/manifest.base.json` by `manifestFor("firefox")` in `scripts/build.mjs` (adds the Firefox `background.scripts` + `type: "module"`, `browser_specific_settings`, icons, CSP from base) |

esbuild reads `SKIM_ICONS` (default `wordmark`) to choose the icon set; the release build uses the
default, so no environment variable is needed.

Dev-only files (`test/`, `vitest.config.js`, `design/`) are in the source archive but are not part
of the add-on package. esbuild writes `*.js.map` source maps next to the bundles; the
repository's `scripts/package.mjs` zips `dist/firefox` while excluding `*.map`, so the uploaded zip
contains no source maps and no test files.

To reproduce the exact upload zip:

```bash
npm run package         # builds both targets, writes release/skim-firefox-0.1.0.zip (+ chrome, source)
npx --yes web-ext lint --source-dir dist/firefox
npx vitest run          # 124 tests, optional sanity check
```

---

## 8. What was verified, and what still needs a human in Firefox

Automated checks run on this machine (macOS, no Firefox installed):

- `npm run build` (both targets), `npm run package`
- `npx --yes web-ext lint --source-dir dist/firefox` → **0 errors, 0 notices, 3 warnings**
  (the three third-party `DANGEROUS_EVAL` warnings above)
- `web-ext lint` on the unzipped `release/skim-firefox-0.1.0.zip` → identical: **0 errors, 0 notices,
  3 warnings**; zip contains no source maps or extra files
- `npx vitest run` → 124 tests passing

Not verified (no Firefox available; not installed on purpose):

- Loading the add-on in real Firefox 140+ via `about:debugging#/runtime/this-firefox` → **Load
  Temporary Add-on** and running the full flow on the test lecture (Groq key → Skim → notes,
  slides/OCR in the extension worker, ask box, Seek/timestamp links, HTML export, Regenerate).
  In particular the Tesseract Web Worker + WASM under the extension CSP, MAIN-world content script
  at `document_start`, and `scripting.executeScript({ world: "MAIN" })` should be exercised once in
  a real Firefox.
- Data-consent prompt text shown by Firefox 140+ on install (should list "Website content").
- Firefox for Android (declared min 142.0) — untested.
- Release signing on AMO.

---

## 9. Maintainer checklist before uploading (do not paste this section into AMO)

- [ ] **Commit the source changes, then regenerate `release/skim-source-0.1.0.zip`.** The source zip
  is made with `git archive HEAD`, so anything uncommitted is missing from it. At the time these
  notes were written `release/skim-source-0.1.0.zip` still contained the previous `scripts/build.mjs`
  (minimum Firefox 128, no `data_collection_permissions`), the previous `src/pages/notes/render.js`,
  no `scripts/package.mjs`, and no `store/` — it does not match the new `dist/firefox` and cannot
  reproduce it. After committing, run `npm run package` again and check that the source zip contains
  the updated `scripts/build.mjs`, `scripts/package.mjs`, `src/pages/notes/render.js`, `package.json`
  (with the `package` script) and `package-lock.json`.
- [ ] Fill in the placeholders in `store/firefox/listing.md` (support email, privacy policy URL,
  license, homepage/support URLs). AMO requires a support email and a privacy policy for add-ons
  that transmit data.
- [ ] Decide the Android question: the manifest declares Firefox for Android 142+ (needed to clear
  the `web-ext lint` warning). If Android is not wanted, uncheck it in AMO's compatibility settings
  or test it and keep it.
- [ ] Confirm with the first AMO review whether `authenticationInfo` should be added alongside
  `websiteContent` for the user's API key (section 2).
- [ ] The "Build-time URL scrub" in `scripts/build.mjs` (added with the Chrome/Edge packaging, not
  in the Firefox branch) rewrites tesseract.js's `defaultOptions.js` at bundle time and two CDN URL
  strings in `ocr/worker.min.js`. It is disclosed in section 5; decide whether to keep it or ship
  the worker unmodified, and make sure section 5 still matches whatever `scripts/build.mjs` does at
  submission time.
- [ ] Load `dist/firefox` temporarily in real Firefox 140+ and run the test flow in section 8.
