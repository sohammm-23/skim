# AI Video Summarizer v2 — Build Plan

Goal: turn any YouTube link / local video into **classroom-quality notes** — topic-based, color-highlighted, with *diagrams extracted from the video itself* and linked to the exact context where they appear. Free, runs locally. Export: styled HTML (always), Obsidian vault (direct write), Notion (API), PDF (print).

Reference quality bar: structured textbook-style notes with highlights, callouts, concept linkage (Obsidian graph), per-concept notes.

---

## Phase 1 — Foundations & deps ✅ DONE
- [x] Fix Windows paths, silent exceptions, missing deps (pypdf, moviepy, reportlab)
- [x] Retired Groq models → `openai/gpt-oss-120b` (notes + chatbot)
- [x] Audio pipeline: ffmpeg compress → 10-min chunks (handles >25MB Groq limit)
- [x] `requirments.txt` complete & correct (incl. imagehash, pillow, pytesseract, requests, pytest)
- [x] `.env` additions: `NOTION_TOKEN`, `NOTION_PARENT_ID`, `OBSIDIAN_VAULT_PATH`
- [x] `tesseract` confirmed (✅ /opt/homebrew/bin/tesseract)
- [x] **Test suite** `tests/` — 11 tests, all green (pytest):
  - exception handling (1-arg & 2-arg CustomException, catchability)
  - PDF converter (project-relative dirs, `<br>`/markdown sanitization, real %PDF header, empty input)
  - audio chunking (small→single opus, forced-big→multiple ordered chunks, glob `%03d` fix verified)
  - path layout regression (no `C:\` paths anywhere)
- [x] **Test-caught production bug fixed**: segment-collection used `%03d` printf template with `glob.glob` (literal char!) → returned no chunks; every 3h+ video would have crashed. Now globs `base_*.opus`

## Phase 2 — Diagram extraction from video ✅ DONE (`src/components/slide_extractor.py`)
Input: video file path. Runs **in parallel** with transcription (wired in Phase 6).
- [x] **Sampling**: one ffmpeg pass, tiny thumbs (160px) at fixed interval — fast
- [x] **Static-slide grouping**: consecutive pHash-identical thumbs grouped; anchor-hash comparison (anti drift-chaining); groups < min seconds dropped (faces/pans) + modal-background filter for talking heads
- [x] **pHash dedup** → one canonical image per unique slide
- [x] **Full-res frame grab** per group with end-of-video fallback seek (test-caught bug: mid-seek past duration → ffmpeg 234)
- [x] **OCR** via pytesseract → slides.json (ts_start, ts_end, image, ocr_text, complex flag)
- [x] `complex` flag = low OCR words + on-screen > 30s (future VLM pass input)
- [x] **YouTube video fetch**: `youtudedata.AudioFromYT.video()` — resolution ladder 1080→720→480→best (clear diagrams priority; download cost only, no processing penalty)
- [x] **Tests** `tests/test_slide_extractor.py` — 7 tests (grouping math, drift-chaining regression, short-group drops, talking-head filter, OCR, e2e synthetic video incl. slides.json + tmp cleanup, timestamp ordering) — all green
- [x] **Live smoke**: real YouTube 240p download + extract on slide-less video → 0 slides, no crash, 3.1s total

## Phase 3 — Timestamped transcription ✅ DONE (`src/components/transcriber.py`)
- [x] Groq Whisper `response_format="verbose_json"` → per-segment start/end texts
- [x] Reuses `prepare_audio()` (hoisted to module level in text_generater.py) — compress + ≥25MB chunking shared with v1
- [x] **Chunk-offset merging**: per-chunk ffprobe duration accumulates offsets → continuous absolute timestamps even for multi-chunk (3h+) audio
- [x] 429 handling: honors `retry-after` header, exponential backoff, 4 attempts
- [x] Output: `data/transcripts/<ts>/transcript.json` (duration, segments, text) + `.txt`
- [x] Structured for backend swap (local whisper.cpp later = config alternative)
- [x] **Tests** `tests/test_transcriber.py` — 7 tests (dict & object segment normalization, offset math, cross-chunk ordering, full-text build, ffprobe integration, LIVE zoo-clip transcription w/ sanity asserts) — all green
- [x] **Live artifact**: backend lecture → 1883.67s duration, 374 timestamped segments, 33,270 chars (`data/transcripts/2026-11-11_00-04-54/transcript.json`) — the exact input Phase 4 consumes

## Phase 4 — Notes engine ✅ DONE (`src/components/notes_engine.py`)
- [x] **Pass A — splitting (deterministic, 0 LLM calls)**: char-budgeted cut + snap-to-largest-pause within scan window (no mid-sentence cuts)
- [x] **Pass B — section notes (1 call/block)**: block text + that block's slide OCR only → JSON: title, tldr, teaching-voice points, key_terms, callouts (definition/important/misconception/example), qa, diagram_captions binding each slide in-context
- [x] **Pass C — master merge (1 call)**: receives ONLY section summaries (test-enforced invariant) → intro, agenda, recap, misconceptions, glossary, wiki-concept stubs
- [x] Slide↔section binding by maximal time overlap; diagram captions from the model land on `images[]` in notes.json
- [x] Robust JSON: fence/prose extraction + balanced-brace scan + one strict retry; deterministic defaults after
- [x] **Tests** `tests/test_notes_engine.py` — 10 tests: tiling/bounds, pause-snap regression, overlap math, span-bound, fence/prose JSON, strict-retry (mocked), two-fail raise, mocked-LLM full run (structure + caption attachment + master-gets-summaries-only invariant), slideless run; OPT-IN live test (RUN_LIVE=1)
- [x] **Live validate** on real lecture: 7 well-titled sections with clean ts ranges (0-216s Foundations … 1546-1884s DevOps), 8 recap bullets, 12 glossary terms, 10 wiki concepts (HTTP Status Codes, OAuth, RBAC, CSRF, Blue-Green Deployment…)

## Phase 5 — Renderers/exports ✅ done code+tests (`src/export/`)
- [x] **HTML (default, GoodNotes-style)**: `html_renderer.py` — single self-contained .html, grid-paper bg, handwriting-feel system fonts, semantic highlight colors, colored callout boxes, key-term tables, collapsible Q&A, Recap box, glossary, Key-Concept chips, slide figures with OCR text + caption + ▶timestamp links (`?t=` deep-link when video_url passed), print-to-PDF CSS. Real notes rendered + opened for user review
- [ ] **KaTeX/Mermaid** upgrade — deferred polish (optional)
- [x] **Obsidian**: `obsidian_exporter.py` — writes `<vault>/<title>/` hub note (frontmatter, ==TLDR highlights==, `> [!abstract] Recap`, agenda, per-section callouts mapped info/important/warning/example, `![[attachments/]]` images + captions, Q&A as [!question]), `concepts/*.md` wiki-nodes w/ backlinks (graph-ready), attachments copied; vault root = explicit arg > .env OBSIDIAN_VAULT_PATH > local fallback. Real run: hub + 10 concept notes written
- [x] **Notion**: `notion_exporter.py` — pure block-builder + REST client; nested page under NOTION_PARENT_ID, callouts w/ emojis + colored backgrounds, bulleted points, bold+definition key terms, images via File Upload API (2-step), >100 blocks chunked append, graceful "not configured" error when env empty; upload failure degrades to quotescaption
- [x] **PDF**: supported via HTML print stylesheet (Ctrl+P), no tool needed
- [x] **Tests** (16): html structure/assets/timestamps/missing-image & Obsidian hub/concepts/attachments/env-resolution & Notion block-shapes/config-guard/mocked-HTTP incl. file-upload unwrap bug caught

## Share & hand-off (Phase 5/6 extension) ✅
- [x] **App hand-off after HTML**: CLI asks `import into an app? o) obsidian  n) notion  enter) none` (interactive only; `--export obsidian,notion` pre-answers and auto-opens; piped/tty-guarded)
- [x] **Obsidian opens the note**: writes vault then launches `obsidian://open?vault=<vault>&file=<rel>` straight to the hub note — editable markdown ready
- [x] **Notion opens the page**: API push then opens the created page URL; unconfigured → quiet hint instead of an error
- [x] Lazy ensure: choosing an app that wasn't in `--export` builds that export on the fly and opens it (`handoff(ensure=)`)
- [x] **HTML notes are now editable in-browser**: whole sheet is `contenteditable`; edits auto-saved to localStorage per-file (reopen → still there); "save a copy" button downloads the edited self-contained html; edit bar hidden when printing; zero deps, still one shareable file
- [x] Tests +9 (prompt parsing incl. pre-chosen & non-tty guards, obsidian URI shape, notion ok/not-ok opens, lazy ensure flow, editability markers) → **75 tests green**

## Prompt robustness (post-user-bugreport) ✅
- [x] **User bug**: Enter appeared to do nothing when pasting a YT link — root cause: messy pastes (invisible chars/quotes/prose-wrapped URLs) broke URL parsing, so the pipeline silently started treating the link as a local file. Enter was "consumed" by an already-running job on garbage
- [x] `clean_source()`: strips zero-width/BOM/CR/TAB chars, wrapping quotes, prose prefixes and trailing punctuation; extracts the URL out of any surrounding text; local paths pass through
- [x] `read_line()`: EOFError/KeyboardInterrupt/OSError → graceful exit instead of raw tracebacks (reproduced crash fix)
- [x] Interactive: reprompts up to 3× on empty entry; diagram default = Y on bare Enter; pre-cleaned argv sources too
- [x] `video_id()` fixed for `youtu.be` & `/shorts/` (was colondown for `?si=` tracking links → garbage cache dirs)
- [x] Tests +13 (every paste-corruption shape, EOF/interrupt safety, reprompt flow, interactive defaults, subprocess pipe integration proving no-traceback clean exit) → **88 tests green**

## TTY self-heal (second user bugreport: literal ^M on Enter) ✅
- [x] Root cause: terminal line-discipline left raw-mode by a crashed process (screenshot shows `^M^M^M` appended per Enter + orphaned red KeyboardInterrupt) — Enter (`\r`) no longer translated to `\n`, so `input()` never received it
- [x] `restore_tty()` at CLI start: forces `ICRNL|ICANON|ISIG|ECHO` input flags; no-ops on non-tty stdin (pipe-safe); error-swallowing always
- [x] Also heals the `chat` entry route
- [x] Tests +4: no-op piped, ICRNL/lflags assert via fake termios, termios-error swallow, Ctrl-C at link prompt exits cleanly → **92 tests green**
- [x] User advice: for shells polluted by older crashed sessions, running `reset` (or menu Terminal → New Window) clears once — the CLI now self-heals from here on

## `skim share` — public URL publishing (user request: shareable links) ✅
- [x] `python skim.py share` — takes latest (or `share <video-id>`) notes.html → pushes to the **gh-pages** branch of the origin repo as `<video-id>.html` → returns `https://sohammm-23.github.io/skim/<video-id>.html` → verifies it's live → opens it in the browser
- [x] Uses the user's stored GitHub credentials via plain git (no tokens handled by code); orphan-branch publish is force-idempotent (re-sharing overwrites cleanly); nothing but the single html file lands on the branch
- [x] Privacy note surfaced in chat: a Pages URL is public-with-the-link; file-attach remains the 1-to-1 route
- [x] Tests +10: latest/newest/unknown/empty job selection, remote→pages-url derivation (https & ssh), REAL local-git roundtrip (bare remote fixture) incl. orphan-branch purity regression (index-clear bug caught: staged README survived the first impl) + idempotent re-share + dead-URL check → **106 tests green**
- [x] **User bug #2 fixed**: choosing `o` at the import prompt raised `video_url_of is not defined` (helper lost in the fetch-parallel rewrite; the handoff wrapper caught it gracefully but the vault write never happened). Restored the helper + regression test that drives the full 'o'-prompt → lazy obsidian export → open flow → **93 tests green**

## Obsidian pop-open actually opens (user bug #3) ✅
- [x] Symptom: "opened in obsidian" but no note visible — notes were written into `data/notes_obsidian/`, a folder that isn't a registered vault, so Obsidian launched without them
- [x] Default vault is now a real one: `~/Documents/AIVideoNotes/` (auto-created with `.obsidian/` marker so Obsidian accepts it OOTB)
- [x] `register_vault()` best-effort adds the folder into Obsidian's registered vault list (`obsidian.json`, idempotent, existing entries preserved, config-missing safe, error-swallowing); your precise path in .env overrides the default as before
- [x] Tests +3: registration writes config + idempotence + clean no-config; + vault-marker assert + autouse guard ensuring no suite ever touches the user's real obsidian.json → **96 tests green**
- [x] HTML notes are now **truly single-file** — slide images embedded as downscaled JPEG base64 data-URIs (defaults on); file-copy mode still available via `embed_images=False` → sendable via WhatsApp/Drive/Telegram/iMessage as one .html attachment
- [x] **`--export pdf`**: real PDF via headless Chrome (found on this Mac; Edge/Chromium fallbacks); renders pinned to Chrome args, degrades with clear "Cmd+P" instructions if engine missing; auto-renders HTML internally when only pdf requested (html surfaced only if explicitly requested)
- [x] CLI final `view:` line points at PDF when pdf requested
- [x] Tests (7 new): embed-mode data-URI + no image dir, file-mode still works, chrome locate (found/missing), chrome args (`file://` URL, `--print-to-pdf`), bad-render error, no-chrome raise → 57 tests green; LIVE: zoo CLI `--export pdf` produced real 4-page PDF (cached pipeline made it instant)✅ DONE (`skim.py`)
- [x] Entry: `python skim.py` (interactive prompts) or flags direct `python skim.py "<link|file>" --no-images --export html,obsidian --out <dir>`
- [x] **Minimalist UI**: lowercase dim text, single-dot spinners (inline \r rewriting), 2-space gutter, no boxes/banners; stages: fetch → listen → see → notes → export → done; final line prints only the html path
- [x] Parallel: transcription thread ⟷ slide-extraction thread with spinners on each; workers raise at join (errors surface as slugs, notes degrade gracefully if slide extraction fails)
- [x] Job cache: `data/jobs/<video-id>/` — transcript/slides/notes skip on re-run (spinners replaced by `cached` labels; test-enforced second-run invariants)
- [x] `python skim.py chat` — Q&A loop on the latest transcript (v1 ChatBot reused)
- [x] Legacy `app.py` untouched but no longer the main flow
- [x] **Tests** `tests/test_skim.py` — 6 tests (arg defaults/flags, source helpers, full orchestration order w/ mocked stages, cached second-run: zero refetch/refliden/reflides/re-notes asserted, --no-images skip, html-only exports)
- [x] **Test-caught bug**: UnboundLocalError `t_thread` on cached-path re-runs (variable never initialized) — fixed + regression covered
- [x] **Live run**: CLI processed the zoo youtube link end-to-end (fetch → 4-line transcript → notes → html at `data/jobs/jNQXAC9IVRw/html/notes.html`)
- [x] **Fetch rework (post-benchmark)**: parallel audio+video downloads, duration-based resolution ladder, live MB progress in the fetch spinner — see fetch rework bullet in Phase 7

## Phase 7 — E2E benchmark ✅ DONE (the real one)
- [x] Full fresh CLI run on the actual lecture the user was studying: **"Backend from first principles #1 — Roadmap" (Sriniously, 0Rwb4Xmlcwc, 31:53)** at 1080p
- [x] **Wall time: 10:25 for a 31:53 lecture (~⅓ of video length)** — stage split: audio+1080p video fetch ~45s, whisper → 373 timestamped segments, slide pass concurrent, notes engine 8 LLM calls
- [x] **33 unique diagrams extracted at source resolution, all embedded base64 in the HTML, 38 in-context captions written — the "clear diagrams + exact context" requirement delivered**
- [x] Deliverables: single-shareable HTML (5.2MB, zero external files) + real paginated PDF — both instantly sendable
- [x] Notes quality: 7 pause-snapped titled sections, 7 recap bullets, 12 glossary terms, 10 wiki concepts (consistent with the Phase-4 live validation)
- [ ] Optional polish later: KaTeX/Mermaid rich math, budget meter UI, local-whisper.cpp fallback
- [x] **Fetch-stage rework** (after user's 1hr-video fetch ran ~30min on sequential downloads):
  - audio + video now download **in parallel** (two threads inside `fetch`); video failure degrades to audio-only notes; audio failure still fatal
  - **resolution ladder by length**: ≤45min → 1080p cap, 45min–1.5h → 720p cap, >1.5h → 480p cap (cheap metadata probe first)
  - **live progress in `fetch` spinner**: `fetch ····· audio 34/56MB · video 102MB` via yt-dlp progress hooks (raise-proof callbacks)
  - Tests +9 (parallel orchestration incl. ordered-failure semantics, progress formatting incl. raise-tolerance, ladder thresholds — real function tested) → **66 tests green**

## Final state: 96 tests passing + opt-in live suite green; all 7 phases done; product renamed to **skim** (`skim.py`), repo history rewritten to a single clean commit authored by sohammm-23 (original upstream author removed from contributors per user request — code lineage preserved in this file)

## Token-efficiency rules (build + runtime)
Build:
- Small files, one module per concern — no giant re-writes; use surgical edits
- No full-file reads of already-known files; no redundant re-runs during testing (test one stage per command)
- Render templates from the JSON once; domain logic lives in Python, not duplicated per export target

Runtime (LLM calls — matters since Groq is free but rate-limited):
- **Never re-send the whole transcript** per section — Pass B sends only that section's cleaned text + its slide OCR; Pass C sends only section summaries (not full sections)
- One understanding pass per section, single retry on JSON parse failure — no temperature loops
- Compress transcript before LLMing: whisper output is pre-cleaned once (filler strip) then sectioning uses timestamps, not extra LLM calls
- Slide VLM pass only on slides flagged `complex` (OCR word count low vs visual density), max ~10 per video
- Cap: ≤ (sections + 2) LLM calls total for a 30–60 min lecture

## Non-goals / later
- Anki export, transcript editing UI, live recording input
- Fully-local LLM option (Ollama) as config alternative

## Current pipeline status (old v1, still working)
- /youtube-to-pdf ✅ working end-to-end (tested twice)
- Chatbot/app at :5000 ✅
