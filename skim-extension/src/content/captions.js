// OWNER: captions agent. Runs in the YouTube tab (content script, isolated world).
import { callMainWorld } from "./bridge.js";
/** @typedef {import("../contracts.js").Transcript} Transcript */
/** @typedef {import("../contracts.js").Segment} Segment */
//
// How captions are obtained (verified live, Dec 2026):
//  - captionTracks[].baseUrl fetched as-is returns HTTP 200 with an EMPTY body (needs a `pot` token).
//  - youtubei/v1/get_transcript with the page's params returns 400 FAILED_PRECONDITION.
//  + PRIMARY: the player's own timedtext request carries `pot`; the token is bound to the video, so
//    baseUrl + fmt=json3 + c=WEB + pot (+ the player's client params) works for every track of it.
//    Capturing it needs src/content/main-world.js (MAIN world); we talk to it over DOM events.
//  + FALLBACK: open the "Show transcript" panel and read its DOM (works during ads, needs no token,
//    but only whole-second start times and only the panel's default track).

/**
 * @typedef {Object} TrackInfo
 * @property {string} baseUrl
 * @property {string} languageCode
 * @property {string} kind          "asr" for auto-generated, "" otherwise
 * @property {string} [vssId]
 * @property {string} [name]
 */

/** How long to wait for a playing ad before falling back to the transcript panel. */
const AD_WAIT_MS = 30_000;

// ---------------------------------------------------------------- pure helpers (unit-tested)

const NAMED = /** @type {Record<string,string>} */ ({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
});

/**
 * Decode HTML entities (named basics + numeric). Handles double-encoding like "&amp;#39;".
 * @param {string} s
 */
export function decodeEntities(s) {
  if (!s || !s.includes("&")) return s || "";
  let prev;
  let out = s;
  for (let i = 0; i < 3 && out !== prev && out.includes("&"); i++) {
    prev = out;
    out = out.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k[0] === "#") {
        const code = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return NAMED[k] ?? m;
    });
  }
  return out;
}

/** Sound tags like [Music], [Applause], (laughter), ♪ — not speech. */
const SOUND_TAG = /\[[^\]\n]{1,30}\]|\((?:music|applause|laughter|laughs|silence|inaudible|cheering)\)|[♪♫]+/gi;

/**
 * Normalise one cue's text: decode entities, join lines, strip sound-only tags, collapse spaces.
 * Returns "" when nothing speech-like is left.
 * @param {string} raw
 */
export function cleanCueText(raw) {
  let t = decodeEntities(String(raw || ""))
    .replace(/<[^>]+>/g, " ") // stray markup from srv/xml formats
    .replace(/[\r\n\u200b]+/g, " ");
  t = t.replace(SOUND_TAG, " ");
  t = t.replace(/\s+/g, " ").trim();
  // Lone punctuation left behind (e.g. "- ") isn't content.
  if (!/[\p{L}\p{N}]/u.test(t)) return "";
  return t;
}

/**
 * Convert a timedtext json3 body to ordered, non-overlapping segments (seconds).
 * Handles manual line cues, line-based ASR (rolling two-line windows) and word-level ASR
 * (segs with tOffsetMs, plus "aAppend" newline events).
 * @param {any} json          parsed json3 object (or its string)
 * @param {number} [duration] video length in seconds, used to close the last cue
 * @returns {Segment[]}
 */
export function json3ToSegments(json, duration = 0) {
  const data = typeof json === "string" ? (json.trim() ? JSON.parse(json) : {}) : json || {};
  const events = Array.isArray(data.events) ? data.events : [];
  /** @type {{start:number, dur:number, text:string}[]} */
  const cues = [];
  for (const ev of events) {
    if (!ev || !Array.isArray(ev.segs) || ev.aAppend) continue;
    const text = cleanCueText(ev.segs.map((/** @type {any} */ s) => s?.utf8 ?? "").join(""));
    if (!text) continue;
    const start = Math.max(0, Number(ev.tStartMs) || 0) / 1000;
    const dur = Math.max(0, Number(ev.dDurationMs) || 0) / 1000;
    cues.push({ start, dur, text });
  }
  cues.sort((a, b) => a.start - b.start);

  /** @type {Segment[]} */
  const out = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const prev = out[out.length - 1];
    // Collapse exact repeats (some ASR tracks repeat a line across windows).
    if (prev && prev.text === c.text) {
      prev.end = Math.max(prev.end, c.start + c.dur);
      continue;
    }
    const next = cues[i + 1];
    let end = c.dur > 0 ? c.start + c.dur : next ? next.start : duration > c.start ? duration : c.start + 2;
    if (next && next.start > c.start) end = Math.min(end, next.start);
    if (end <= c.start) end = c.start + (c.dur || 0.5);
    out.push({ start: round3(c.start), end: round3(end), text: c.text });
  }
  // Re-check overlaps after repeat-collapsing extended ends.
  for (let i = 0; i + 1 < out.length; i++) {
    if (out[i].end > out[i + 1].start) out[i].end = out[i + 1].start;
  }
  return out;
}

/** @param {number} x */
const round3 = (x) => Math.round(x * 1000) / 1000;

/** @param {string} code */
const isEnglish = (code) => /^en(\b|[-_])/i.test(code || "");

/**
 * Pick the best track: manual English → auto English → any manual → any.
 * @param {TrackInfo[]} tracks
 * @returns {TrackInfo|null}
 */
export function pickTrack(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  const usable = tracks.filter((t) => t && t.baseUrl);
  if (!usable.length) return null;
  const manual = (/** @type {TrackInfo} */ t) => t.kind !== "asr";
  const enExact = (/** @type {TrackInfo} */ t) => (t.languageCode || "").toLowerCase() === "en";
  return (
    usable.find((t) => manual(t) && enExact(t)) ||
    usable.find((t) => manual(t) && isEnglish(t.languageCode)) ||
    usable.find((t) => !manual(t) && isEnglish(t.languageCode)) ||
    usable.find(manual) ||
    usable[0]
  );
}

/** Params that identify a track; never copied from the captured player URL. */
const TRACK_PARAMS = new Set(["v", "lang", "kind", "name", "tlang", "variant", "fmt"]);

/**
 * Build a fetchable json3 URL for `track` using the pot (and client params) from a URL the player
 * itself requested for the same video.
 * @param {string} baseUrl
 * @param {string} capturedUrl
 */
export function buildTimedtextUrl(baseUrl, capturedUrl) {
  const url = new URL(baseUrl, "https://www.youtube.com");
  const cap = new URL(capturedUrl, "https://www.youtube.com");
  for (const [k, v] of cap.searchParams) {
    if (TRACK_PARAMS.has(k) || url.searchParams.has(k)) continue;
    url.searchParams.set(k, v);
  }
  if (!url.searchParams.has("c")) url.searchParams.set("c", "WEB");
  url.searchParams.set("fmt", "json3");
  return url.href;
}

/**
 * Extract ytInitialPlayerResponse from watch-page HTML (balanced-brace scan, string-aware).
 * @param {string} html
 * @returns {any|null}
 */
export function extractPlayerResponse(html) {
  if (!html) return null;
  const m = /ytInitialPlayerResponse\s*=\s*\{/.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Map raw captionTracks from a player response to TrackInfo.
 * @param {any} pr
 * @returns {TrackInfo[]}
 */
export function tracksFromPlayerResponse(pr) {
  const raw = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  return raw.map((/** @type {any} */ t) => ({
    baseUrl: t.baseUrl,
    languageCode: t.languageCode,
    kind: t.kind || "",
    vssId: t.vssId || "",
    name: t.name?.simpleText || t.name?.runs?.map((/** @type {any} */ r) => r.text).join("") || "",
  }));
}

/**
 * "1:02:03" → 3723
 * @param {string} s
 */
export function parseTimestamp(s) {
  const parts = String(s || "")
    .trim()
    .split(":")
    .map((p) => Number(p));
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return NaN;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/**
 * Read segments out of an opened transcript panel (new view-model UI and legacy renderer).
 * @param {ParentNode} root
 * @param {number} [duration]
 * @returns {Segment[]}
 */
export function parseTranscriptPanel(root, duration = 0) {
  /** @type {{start:number,text:string}[]} */
  const rows = [];
  for (const el of root.querySelectorAll("transcript-segment-view-model, ytd-transcript-segment-renderer")) {
    const tsEl =
      el.querySelector(".ytwTranscriptSegmentViewModelTimestamp") || el.querySelector(".segment-timestamp");
    const txtEl =
      el.querySelector(".ytAttributedStringHost") ||
      el.querySelector(".segment-text") ||
      el.querySelector("[role=text]");
    const start = parseTimestamp(tsEl?.textContent || "");
    const text = cleanCueText(txtEl?.textContent || "");
    if (Number.isFinite(start) && text) rows.push({ start, text });
  }
  rows.sort((a, b) => a.start - b.start);
  return rows.map((r, i) => {
    const next = rows[i + 1];
    let end = next ? next.start : duration > r.start ? duration : r.start + 5;
    if (end <= r.start) end = r.start + 1;
    return { start: r.start, end, text: r.text };
  });
}

/**
 * Video id of the page as the URL says (watch, shorts, live, embed).
 * @param {string} href
 */
export function videoIdFromUrl(href) {
  try {
    const u = new URL(href);
    const v = u.searchParams.get("v");
    if (v && /^[\w-]{11}$/.test(v)) return v;
    const m = /^\/(?:shorts|live|embed)\/([\w-]{11})/.exec(u.pathname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- runtime (needs the page)

/** @param {AbortSignal|undefined} signal */
function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const t = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener("abort", onAbort);
      resolve(undefined);
    }
    function onAbort() {
      clearTimeout(t);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}


function currentVideoId() {
  return videoIdFromUrl(location.href);
}

function pageTitle() {
  const h = document.querySelector("ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1");
  const t = h?.textContent?.trim();
  return t || document.title.replace(/\s*-\s*YouTube\s*$/, "").replace(/^\(\d+\)\s*/, "");
}

/** @param {string} videoId */
function videoDuration(videoId) {
  const v = /** @type {HTMLVideoElement|null} */ (document.querySelector("#movie_player video, video"));
  const player = document.getElementById("movie_player");
  // During an ad the <video> plays the ad, so its duration isn't the lecture's.
  if (v && Number.isFinite(v.duration) && v.duration > 0 && !player?.classList.contains("ad-showing")) {
    if (currentVideoId() === videoId) return v.duration;
  }
  return 0;
}

/**
 * Metadata for the current video: via the main-world bridge (fresh after SPA navigation), else by
 * fetching the watch page HTML (no page globals needed).
 * @param {string} videoId
 * @param {AbortSignal} [signal]
 */
async function getVideoInfo(videoId, signal) {
  /** @type {any} */
  let info = null;
  let bridge = true;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      info = await callMainWorld("info", {}, { signal, timeoutMs: 2000 });
    } catch (e) {
      if (/** @type {any} */ (e)?.name === "AbortError" || signal?.aborted) throw e;
      bridge = false;
      break;
    }
    // Right after in-app navigation the player may still hold the previous video.
    if (info?.videoId === videoId && info.tracks) break;
    info = null;
    await sleep(500, signal);
  }
  if (info) return { ...info, bridge: true };

  const r = await fetch(`${location.origin}/watch?v=${encodeURIComponent(videoId)}`, {
    credentials: "include",
    signal,
  });
  const pr = extractPlayerResponse(await r.text());
  if (!pr || pr.videoDetails?.videoId !== videoId) throw new Error("could not read video details");
  return {
    videoId,
    title: pr.videoDetails?.title || "",
    lengthSeconds: Number(pr.videoDetails?.lengthSeconds) || 0,
    duration: 0,
    tracks: tracksFromPlayerResponse(pr),
    bridge,
  };
}

/**
 * PRIMARY: get a pot-bearing URL from the main world, then fetch json3 for the chosen track.
 * @param {string} videoId
 * @param {TrackInfo} track
 * @param {number} duration
 * @param {(n: string) => void} note
 * @param {AbortSignal} [signal]
 * @returns {Promise<Segment[]>}
 */
async function viaPlayerToken(videoId, track, duration, note, signal) {
  const deadline = Date.now() + 90_000;
  let adSince = 0;
  let fresh = false;
  let toggles = 0;
  let saidAd = false;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    if (currentVideoId() !== videoId) throw new Error("video changed");
    /** @type {any} */
    const res = await callMainWorld("pot", { videoId, fresh, waitMs: 6000 }, { signal, timeoutMs: 10_000 });
    fresh = false;
    if (res?.url) {
      const url = buildTimedtextUrl(track.baseUrl, res.url);
      /** @type {any} */
      const body = await callMainWorld("fetchText", { url }, { signal, timeoutMs: 30_000 });
      if (body?.status === 200 && body.text?.trim()) {
        const segs = json3ToSegments(body.text, duration);
        if (segs.length) return segs;
        throw new Error("empty caption track");
      }
      // Token probably expired: ask for a new one once.
      if (toggles++ >= 2) throw new Error(`timedtext returned ${body?.status} with empty body`);
      fresh = true;
      continue;
    }
    if (res?.status === "ad") {
      // The panel fallback works during ads, so don't keep the user waiting on a long one.
      if (!adSince) adSince = Date.now();
      else if (Date.now() - adSince > AD_WAIT_MS) throw new Error("ad still playing");
      if (!saidAd) note("waiting for the ad to finish");
      saidAd = true;
      await sleep(1000, signal);
      continue;
    }
    if (res?.status === "wrong-video") {
      await sleep(500, signal);
      continue;
    }
    if (res?.status === "timeout" && toggles++ < 2) continue;
    throw new Error(`no caption token (${res?.status || "unknown"})`);
  }
  throw new Error("timed out waiting for captions");
}

/**
 * FALLBACK: open the transcript panel, read its rows, close it again.
 * @param {number} duration
 * @param {AbortSignal} [signal]
 * @returns {Promise<Segment[]>}
 */
async function viaTranscriptPanel(duration, signal) {
  const findRows = () => document.querySelectorAll("transcript-segment-view-model, ytd-transcript-segment-renderer");
  const panelOf = (/** @type {Element|null} */ el) => el?.closest("ytd-engagement-panel-section-list-renderer") || null;
  const visible = (/** @type {Element} */ el) => !!(/** @type {HTMLElement} */ (el).offsetParent);

  let opened = false;
  if (!findRows().length) {
    // The button lives in the (collapsed) description; expanding it makes it clickable.
    /** @type {HTMLElement|null} */ (
      document.querySelector("#description-inline-expander #expand, ytd-text-inline-expander #expand")
    )?.click();
    await sleep(300, signal);
    const buttons = /** @type {HTMLElement[]} */ ([
      ...document.querySelectorAll(
        "ytd-video-description-transcript-section-renderer button, button[aria-label], yt-button-shape button",
      ),
    ]).filter((b) => {
      const label = (b.getAttribute("aria-label") || b.textContent || "").trim();
      return /transcript/i.test(label) && !/close|hide/i.test(label);
    });
    const btn = buttons.find(visible) || buttons[0];
    if (!btn) throw new Error("no transcript button");
    btn.click();
    opened = true;
  }

  // Wait for rows, then scroll the panel so lazily rendered rows appear, until the count is stable.
  let last = -1;
  let stable = 0;
  const until = Date.now() + 20_000;
  while (Date.now() < until && stable < 3) {
    await sleep(400, signal);
    const rows = findRows();
    if (rows.length) {
      const scroller = /** @type {HTMLElement|null} */ (
        panelOf(rows[rows.length - 1])?.querySelector("#content, #contents, [id=body]") || null
      );
      rows[rows.length - 1].scrollIntoView?.({ block: "end" });
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    }
    stable = rows.length && rows.length === last ? stable + 1 : 0;
    last = rows.length;
  }
  const rows = findRows();
  const panel = panelOf(rows[0] || null);
  const segs = parseTranscriptPanel(panel || document, duration);

  if (opened && panel) {
    /** @type {HTMLElement|null} */ (
      panel.querySelector(
        'button[aria-label*="Close" i], #visibility-button button, ytd-button-renderer#visibility-button button',
      )
    )?.click();
  }
  return segs;
}

/**
 * Fetch the transcript of the video currently open in this tab.
 * Prefer a manual English track, then auto-generated English, then any manual track, then any.
 * @param {{signal?: AbortSignal, onProgress?: (note: string) => void}} [opts]
 * @returns {Promise<Transcript>}  rejects with Error("no captions") when the video has none
 */
export async function getTranscript(opts = {}) {
  const { signal, onProgress } = opts;
  const note = (/** @type {string} */ s) => {
    try {
      onProgress?.(s);
    } catch {
      /* ignore */
    }
  };
  throwIfAborted(signal);
  const videoId = currentVideoId();
  if (!videoId) throw new Error("not a video page");

  note("reading caption tracks");
  const info = await getVideoInfo(videoId, signal);
  const tracks = /** @type {TrackInfo[]} */ (info.tracks || []);
  if (!tracks.length) throw new Error("no captions");
  const track = pickTrack(tracks);
  if (!track) throw new Error("no captions");

  // Player getDuration() reports the ad's length while one plays, so it is the last resort.
  const duration = videoDuration(videoId) || info.lengthSeconds || (info.adShowing ? 0 : info.duration) || 0;
  const title = info.title || pageTitle();
  /** @type {Transcript} */
  const base = {
    videoId,
    title,
    language: track.languageCode || "und",
    kind: track.kind === "asr" ? "auto" : "manual",
    duration,
    segments: [],
  };

  /** @type {unknown} */
  let primaryErr = null;
  if (info.bridge) {
    try {
      note(`fetching ${track.name || track.languageCode} captions`);
      const segments = await viaPlayerToken(videoId, track, duration, note, signal);
      return finish({ ...base, duration: videoDuration(videoId) || duration, segments });
    } catch (e) {
      if (signal?.aborted) throw e;
      if (/** @type {any} */ (e)?.message === "video changed") throw e;
      primaryErr = e;
    }
  }

  note("reading the transcript panel");
  try {
    const segments = await viaTranscriptPanel(duration, signal);
    if (currentVideoId() !== videoId) throw new Error("video changed");
    if (segments.length) {
      // The panel shows its own default track; we can't tell manual vs auto reliably from the DOM.
      return finish({ ...base, duration: videoDuration(videoId) || duration, segments });
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (!primaryErr) primaryErr = e;
  }
  const why = /** @type {any} */ (primaryErr)?.message;
  throw new Error(`could not load captions${why ? `: ${why}` : ""}`);
}

/** @param {Transcript} t */
function finish(t) {
  return { ...t, ...clampToDuration(t.segments, t.duration) };
}

/**
 * Last cues often run past the end of the video; trim them, or extend an unknown/short duration.
 * @param {Segment[]} segments
 * @param {number} duration
 * @returns {{segments: Segment[], duration: number}}
 */
export function clampToDuration(segments, duration) {
  const lastStart = segments.length ? segments[segments.length - 1].start : 0;
  if (!(duration > lastStart)) {
    const lastEnd = segments.length ? segments[segments.length - 1].end : 0;
    return { segments, duration: Math.max(duration || 0, lastEnd) };
  }
  return {
    duration,
    segments: segments.map((s) => (s.end > duration ? { ...s, end: Math.max(s.start, round3(duration)) } : s)),
  };
}
