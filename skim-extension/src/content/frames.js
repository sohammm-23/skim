// OWNER: frames agent. Runs in the YouTube tab (content script).
//
// Two passes, mirroring src/components/slide_extractor.py:
//  1. Find slides: hash small thumbnails every ~10s and group runs of near-identical ones.
//     Fast path: YouTube's storyboard sprite sheets (the seek-preview thumbnails, 160x90 every
//     10s on i.ytimg.com) — a 31-min lecture is ~8 image fetches, a few seconds, no seeking.
//     Fallback (no storyboard): seek the video every `interval` seconds (slow).
//  2. For each kept group, seek the player once and grab a full-res frame, verified against the
//     group's thumbnail hash so a stale/undecoded frame is never emitted.
//
// Driving the player (learned the hard way in a real Chrome):
//  - Seek through YouTube's player API (MAIN-world bridge), never only the raw <video>: YouTube
//    downloads media only for positions *it* was asked for.
//  - Seeking across a mid-roll cue starts an ad in the same <video> (src swaps, currentTime
//    restarts at 0), and only after the ad does the player continue to the requested time.
//    A paused player sits there. So during pass 2 the player keeps PLAYING (muted): ads play out
//    once per break, and we wait for the player to actually arrive near t (|time - t| < 2,
//    frame data present, not seeking, no ad) instead of trusting a single "seeked" event.
//  - Every wait is bounded (per-slide and overall budgets; ad time has its own cap), and the
//    user's player (time, playing/paused, rate, mute, volume) is restored in all cases.

import { callMainWorld } from "./bridge.js";
import { phash, hamming, backgroundDominance } from "../lib/slides/phash.js";
import { groupSlides, grabTime } from "../lib/slides/group.js";
import {
  parseStoryboardSpec, pickLevel, sheetCount, sheetUrl, tileOf, extractSpecFromHtml,
} from "../lib/slides/storyboard.js";
import { grabBudget } from "../lib/slides/budget.js";

/** @typedef {import("../contracts.js").RawSlide} RawSlide */

const MAX_WIDTH = 1400;
const THRESHOLD = 10;           // phash hamming, as in Python
const MIN_GROUP_SECONDS = 15;
const MIN_DOMINANCE = 0.55;     // talking-head filter
const DOMINANCE_QUANT_BITS = 4; // thumbs are JPEG: flat backgrounds aren't one exact colour
// Full-res frame vs storyboard thumb (different encoders/scalers). Live on the 31-min lecture the
// right frame scored 2-14; a stale previous slide scores > THRESHOLD by construction.
const VERIFY_MAX_DIST = 20;
/** Give up on slides after this many grabs in a row fail to verify (player stuck). */
const MAX_CONSECUTIVE_MISSES = 4;
const ARRIVE_TOLERANCE = 2;     // seconds; slides stay on screen >= 15s
const SEEK_BUDGET_MS = 12000;   // per seek, excluding ad playback
const AD_BUDGET_MS = 150000;    // per ad break (unskippable pods can be ~2 min)
const STALL_MS = 10000;         // at the target with no media this long => player stalled (normal far seeks: <4s)

/**
 * Find the distinct slides/diagrams in the video by sampling frames from the <video> element.
 * Must leave the player as the user had it (time, paused state, playback rate) when done or cancelled.
 * @param {HTMLVideoElement} video
 * @param {{signal?: AbortSignal, interval?: number, onProgress?: (done: number, total: number, note?: string) => void,
 *          onSlide?: (slide: RawSlide) => void, videoId?: string}} [opts]
 * @returns {Promise<RawSlide[]>}
 */
export async function captureSlides(video, opts = {}) {
  const { signal, onProgress = () => {}, onSlide = () => {} } = opts;
  const videoId = opts.videoId || currentVideoId();
  const ctl = new Player(video, signal);
  /** @type {RawSlide[]} */
  const slides = [];
  try {
    await ctl.waitForMetadata((n) => onProgress(0, 100, n));
    const duration = await ctl.duration();
    if (!(duration > 0) || !Number.isFinite(duration)) throw new Error("video has no duration (live stream?)");

    // ---- pass 1: samples -> groups
    onProgress(0, 100, "finding slides");
    let samples = null, interval = opts.interval || 10;
    const spec = videoId ? await getStoryboardSpec(videoId, signal).catch(() => null) : null;
    const level = pickLevel(parseStoryboardSpec(spec, duration));
    if (level) {
      interval = level.interval;
      samples = await sampleStoryboard(level, duration, signal,
        (d, t) => onProgress(Math.round((d / t) * 15), 100, "finding slides"));
    }
    const base = samples ? 15 : 60;
    if (!samples) {
      await ctl.takeOver();
      samples = await sampleBySeeking(ctl, duration, interval, signal,
        (d, t) => onProgress(Math.round((d / t) * 60), 100, "scanning video (no storyboard)"));
    }
    const groups = groupSlides(samples, { minGroupSeconds: MIN_GROUP_SECONDS, threshold: THRESHOLD, interval })
      .filter((g) => median(g.members.map((i) => samples[i].dominance)) >= MIN_DOMINANCE);
    if (!groups.length) { onProgress(100, 100, "no slides found"); return slides; }

    // ---- pass 2: one verified full-res frame per group
    await ctl.takeOver();
    const budget = grabBudget(groups.length);
    const t0 = performance.now();
    let prevHash = null;
    let misses = 0;
    let recovered = false, stalled = false;
    for (let gi = 0; gi < groups.length; gi++) {
      const pct = base + Math.round((gi / groups.length) * (100 - base));
      if (misses >= MAX_CONSECUTIVE_MISSES) {
        console.warn("[skim] stopping slide capture: the player isn't delivering frames");
        break;
      }
      if (performance.now() - t0 - ctl.adMs > budget.totalMs) {
        console.warn("[skim] stopping slide capture: time budget used up");
        break;
      }
      const note = (n) => onProgress(pct, 100, n);
      note(`grabbing slide ${gi + 1}/${groups.length}`);
      const g = groups[gi];
      const hashes = g.members.map((i) => samples[i].hash);
      let shot = await grabVerified(ctl, g, hashes, prevHash, duration, budget.perSlideMs, note);
      if (shot?.stalled) {
        // YouTube stopped serving media. One recovery: reload the video at this slide.
        if (recovered) { stalled = true; break; }
        recovered = true;
        note("the video stopped loading; reloading the player once");
        console.warn("[skim] player stalled at", grabTime(g, duration), "- reloading video once");
        if (!(await ctl.reloadAt(grabTime(g, duration)))) { stalled = true; break; }
        shot = await grabVerified(ctl, g, hashes, prevHash, duration, budget.perSlideMs, note);
        if (shot?.stalled) { stalled = true; break; }
      }
      console.debug("[skim] slide", g.ts_start, shot && { dist: shot.dist, verified: shot.verified });
      misses = shot?.verified ? 0 : misses + 1;
      if (!shot) continue;
      // a stale frame identical to the previous slide is worse than no slide
      if (!shot.verified && prevHash && hamming(shot.hash, prevHash) <= THRESHOLD) continue;
      prevHash = shot.hash;
      const slide = { index: slides.length, ts_start: g.ts_start, ts_end: g.ts_end, image: shot.image };
      slides.push(slide);
      onSlide(slide);
    }
    let extra = ctl.adsSeen ? ` (${ctl.adsSeen} ad break${ctl.adsSeen > 1 ? "s" : ""} played muted)` : "";
    if (stalled) extra += " — YouTube stopped loading the video; reload the page to get the rest";
    onProgress(100, 100, `${slides.length} of ${groups.length} slides${extra}`);
    console.info(`[skim] frames: ${slides.length}/${groups.length} slides, ${ctl.adsSeen} ads, ` +
      `${Math.round((performance.now() - t0) / 1000)}s grabbing`);
    return slides;
  } finally {
    await ctl.restore();
  }
}

// ---------------------------------------------------------------- video id / storyboard spec

function currentVideoId() {
  const u = new URL(location.href);
  const v = u.searchParams.get("v");
  if (v) return v;
  const m = /^\/(?:shorts|live|embed)\/([\w-]{11})/.exec(u.pathname);
  return m ? m[1] : "";
}

/**
 * The spec lives in ytInitialPlayerResponse (page global, invisible to the isolated world).
 * The inline <script> is stale after SPA navigation, so only trust it when it names this video;
 * otherwise fetch the watch page (same origin) and read it from there.
 */
async function getStoryboardSpec(videoId, signal) {
  for (const s of document.querySelectorAll("script:not([src])")) {
    const t = s.textContent || "";
    if (t.includes("playerStoryboardSpecRenderer") && t.includes(`"videoId":"${videoId}"`)) {
      const spec = extractSpecFromHtml(t);
      if (spec && spec.includes(`/${videoId}/`)) return spec;
    }
  }
  const r = await fetch(`/watch?v=${encodeURIComponent(videoId)}`, { credentials: "include", signal });
  const spec = extractSpecFromHtml(await r.text());
  return spec && spec.includes(`/${videoId}/`) ? spec : null;
}

async function sampleStoryboard(level, duration, signal, progress) {
  const n = sheetCount(level);
  let done = 0;
  const sheets = await Promise.all(Array.from({ length: n }, async (_, m) => {
    const r = await fetch(sheetUrl(level, m), { signal, credentials: "omit" });
    if (!r.ok) throw new Error(`storyboard ${r.status}`);
    const bmp = await createImageBitmap(await r.blob());
    progress(++done, n * 2);
    return bmp;
  })).catch((e) => {
    if (signal?.aborted) throw abortError();
    console.warn("[skim] storyboard unavailable, falling back to seeking:", e);
    return null;
  });
  if (!sheets) return null;
  const ctx = canvas2d(level.width, level.height);
  const samples = [];
  for (let i = 0; i < level.count; i++) {
    const t = tileOf(level, i);
    if (t.ts > duration) break;
    const bmp = sheets[t.sheet];
    if (t.y + t.h > bmp.height || t.x + t.w > bmp.width) break; // last sheet is partial
    ctx.clearRect(0, 0, t.w, t.h);
    ctx.drawImage(bmp, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
    const img = ctx.getImageData(0, 0, t.w, t.h);
    samples.push({ ts: t.ts, hash: phash(img), dominance: backgroundDominance(img, DOMINANCE_QUANT_BITS) });
    if (i % 20 === 0) { progress(n + (i / level.count) * n, n * 2); await yieldToEventLoop(signal); }
  }
  sheets.forEach((b) => b.close?.());
  return samples.length ? samples : null;
}

async function sampleBySeeking(ctl, duration, interval, signal, progress) {
  const ctx = canvas2d(160, 90);
  const samples = [];
  const total = Math.floor(duration / interval) + 1;
  for (let i = 0; i < total; i++) {
    const ts = i * interval;
    const r = await ctl.goTo(Math.min(ts, duration - 1), SEEK_BUDGET_MS);
    if (r === "stalled") break;
    if (r === "ok") {
      const img = ctl.drawTo(ctx);
      if (img) samples.push({ ts, hash: phash(img), dominance: backgroundDominance(img, DOMINANCE_QUANT_BITS) });
    }
    progress(i + 1, total);
  }
  return samples;
}

// ---------------------------------------------------------------- full-res grab

/**
 * Go to the group's middle and grab a frame whose hash matches one of the group's thumbs.
 * Then tries 1/4 and 3/4 into the group. Returns the best attempt (verified=false) if none match,
 * or null if the player never got there within the slide's budget.
 */
async function grabVerified(ctl, group, hashes, prevHash, duration, budgetMs, note) {
  const times = [grabTime(group, duration)];
  for (const off of [0.25, 0.75]) times.push(Math.min(duration - 1, group.ts_start + group.seconds * off));
  const small = canvas2d(160, 90);
  const start = performance.now();
  const adMs0 = ctl.adMs;
  const left = () => budgetMs - (performance.now() - start - (ctl.adMs - adMs0));
  let best = null;
  for (const t of times) {
    if (left() <= 0) break;
    const r = await ctl.goTo(t, Math.min(SEEK_BUDGET_MS, left()), note);
    if (r === "stalled") return { stalled: true };
    if (r !== "ok") continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      const full = ctl.capture(MAX_WIDTH);
      if (full) {
        small.drawImage(full.canvas, 0, 0, 160, 90);
        const h = phash(small.getImageData(0, 0, 160, 90));
        let dist = Math.min(...hashes.map((x) => hamming(h, x)));
        // pixel-identical to the previous slide's grab => the decoder hasn't presented the new frame
        if (prevHash && hamming(h, prevHash) <= 4) dist = Math.max(dist, VERIFY_MAX_DIST + 1);
        if (!best || dist < best.dist) best = { dist, canvas: full.canvas, hash: h };
        if (dist <= VERIFY_MAX_DIST) break;
      }
      await ctl.freshFrame(600); // the player keeps playing: give it one more frame
    }
    if (best && best.dist <= VERIFY_MAX_DIST) break;
  }
  if (!best) return null;
  return { image: best.canvas.toDataURL("image/jpeg", 0.85), hash: best.hash, verified: best.dist <= VERIFY_MAX_DIST, dist: best.dist };
}

// ---------------------------------------------------------------- player control

const AD_CLASSES = ["ad-showing", "ad-interrupting"];

class Player {
  /** @param {HTMLVideoElement} video @param {AbortSignal} [signal] */
  constructor(video, signal) {
    this.initialVideo = video;
    this.signal = signal;
    this.saved = null;
    this.bridge = undefined; // undefined = untested, true/false after first call
    this.adsSeen = 0;
    this.adMs = 0;           // total time spent waiting for ads
  }
  get playerEl() {
    return this.initialVideo.closest("#movie_player") || document.querySelector("#movie_player");
  }
  /** YouTube may swap the element; always use the live one. */
  get video() {
    const v = this.playerEl?.querySelector("video");
    return v instanceof HTMLVideoElement ? v : this.initialVideo;
  }
  isAd() {
    const p = this.playerEl;
    return !!p && AD_CLASSES.some((c) => p.classList.contains(c));
  }
  check() { if (this.signal?.aborted) throw abortError(); }

  // -- bridge helpers (fall back to the raw element when main-world.js isn't there)
  async call(method, ...args) {
    if (this.bridge !== false) {
      try {
        const r = await callMainWorld("playerCall", { method, args }, { timeoutMs: 1500 });
        if (r?.ok) { this.bridge = true; return true; }
      } catch { /* fall through */ }
      if (this.bridge === undefined) this.bridge = false;
    }
    const v = this.video;
    switch (method) {
      case "playVideo": v.play().catch(() => {}); return true;
      case "pauseVideo": v.pause(); return true;
      case "mute": v.muted = true; return true;
      case "unMute": v.muted = false; return true;
      case "setVolume": v.volume = Math.max(0, Math.min(1, args[0] / 100)); return true;
      case "setPlaybackRate": v.playbackRate = args[0]; return true;
      case "seekTo": v.currentTime = args[0]; return true;
    }
    return false;
  }
  /** @returns {Promise<{ad:boolean,state:number|null,time:number,duration:number|null,muted:boolean,volume:number,rate:number}>} */
  async state() {
    if (this.bridge !== false) {
      try {
        const r = await callMainWorld("playerState", {}, { timeoutMs: 1500 });
        if (r?.ok) { this.bridge = true; return r; }
      } catch { /* fall through */ }
      if (this.bridge === undefined) this.bridge = false;
    }
    const v = this.video;
    return {
      ad: this.isAd(), state: v.paused ? 2 : 1, time: v.currentTime, duration: this.isAd() ? 0 : v.duration,
      muted: v.muted, volume: Math.round(v.volume * 100), rate: v.playbackRate,
    };
  }

  async duration() {
    const s = await this.state();
    const d = Number(s.duration) || 0;
    return d > 0 ? d : this.video.duration;
  }

  /** Wait until no ad is showing (an ad playing at click time) and metadata exists. */
  async waitForMetadata(note) {
    await this.waitForNoAd(note);
    if (this.video.readyState < 1) await this.event("loadedmetadata", 15000).catch((e) => { if (e.name === "AbortError") throw e; });
  }

  /** Remember the user's player, then mute and keep it playing (see header). Idempotent. */
  async takeOver() {
    this.check();
    if (this.saved) return;
    await this.waitForNoAd();
    const s = await this.state();
    const v = this.video;
    this.saved = {
      time: Number.isFinite(s.time) ? s.time : v.currentTime,
      // 3 (buffering) happens both while playing and paused: the element knows which
      paused: s.state === 1 ? false : s.state === 2 ? true : v.paused,
      rate: s.rate || v.playbackRate || 1,
      muted: s.muted ?? v.muted,
      volume: s.volume ?? Math.round(v.volume * 100),
      elMuted: v.muted,
    };
    await this.call("mute");
    v.muted = true;
    await this.call("playVideo");
  }

  /**
   * Ads play in the same <video>: let them run (muted) until the player is back, at most
   * AD_BUDGET_MS. Returns false on timeout.
   */
  async waitForNoAd(note) {
    if (!this.isAd()) return true;
    this.adsSeen++;
    note?.("an ad is playing (muted); Skim continues after it");
    const t0 = performance.now();
    try {
      while (this.isAd()) {
        this.check();
        if (performance.now() - t0 > AD_BUDGET_MS) return false;
        const v = this.video;
        v.muted = true;
        if (v.paused) await this.call("playVideo");
        await this.tick(500);
      }
      return true;
    } finally {
      this.adMs += performance.now() - t0;
    }
  }

  /**
   * Seek to t and wait until the player has really arrived: no ad, |time - t| < ARRIVE_TOLERANCE,
   * frame data present, not seeking. Ads triggered by the seek are played out (not counted in
   * budgetMs); after an ad, or if nothing happens for a while, the seek is re-issued.
   * "stalled" = the player sits at t with no media for STALL_MS (seen in real Chrome after
   * some ad breaks: YouTube's videoplayback polls return no data, playback can't continue).
   * @returns {Promise<"ok"|"stalled"|"timeout">}
   */
  async goTo(t, budgetMs = SEEK_BUDGET_MS, note) {
    this.check();
    const start = performance.now();
    const adMs0 = this.adMs;
    const spent = () => performance.now() - start - (this.adMs - adMs0);
    let lastSeek = -Infinity;
    let starvedSince = 0;
    while (spent() < budgetMs) {
      this.check();
      if (this.isAd()) {
        if (!(await this.waitForNoAd(note))) return false;
        lastSeek = -Infinity; // the player may or may not resume at t; ask again
        continue;
      }
      const v = this.video;
      const here = Math.abs(v.currentTime - t) < ARRIVE_TOLERANCE;
      if (here && v.readyState >= 2 && !v.seeking && v.videoWidth) {
        await this.freshFrame(400);
        if (!this.isAd() && Math.abs(this.video.currentTime - t) < ARRIVE_TOLERANCE + 1) return "ok";
        continue;
      }
      // at t but no frame data: starving
      if (here && v.readyState < 2 && !isBuffered(v, t)) {
        starvedSince ||= performance.now();
        if (performance.now() - starvedSince > STALL_MS) return "stalled";
      } else starvedSince = 0;
      // (re)issue the seek: first time, after an ad, or when still not at t 4s after asking
      if (lastSeek === -Infinity || performance.now() - lastSeek > 4000) {
        await this.call("seekTo", t, true);
        lastSeek = performance.now();
      }
      if (v.paused && !this.isAd()) await this.call("playVideo"); // a paused player never arrives
      await this.tick(150);
    }
    return "timeout";
  }

  /** Ask YouTube to reload this video at t (one-shot recovery for a stalled player). */
  async reloadAt(t) {
    try {
      const r = await callMainWorld("reloadAt", { t }, { timeoutMs: 1500 });
      if (!r?.ok) return false;
    } catch { return false; }
    await this.tick(1000).catch(() => {});
    return true;
  }

  /** Resolve on the next presented frame / timeupdate, or after ms (rVFC isn't reliable when occluded). */
  freshFrame(ms) {
    const v = this.video;
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (done) return; done = true; clearTimeout(to); v.removeEventListener("timeupdate", fin); resolve(); };
      const to = setTimeout(fin, ms);
      v.addEventListener("timeupdate", fin, { once: true });
      try { v.requestVideoFrameCallback?.(() => fin()); } catch { /* ignore */ }
    });
  }

  /** Sleep up to ms, waking early on player/video activity. */
  tick(ms) {
    const v = this.video;
    const p = this.playerEl;
    const EVENTS = ["seeked", "playing", "canplay", "loadeddata", "emptied"];
    return new Promise((resolve, reject) => {
      let mo = null;
      const fin = () => {
        clearTimeout(to);
        EVENTS.forEach((e) => v.removeEventListener(e, fin));
        mo?.disconnect();
        this.signal?.removeEventListener("abort", ab);
        resolve();
      };
      const ab = () => { fin(); reject(abortError()); };
      const to = setTimeout(fin, ms);
      EVENTS.forEach((e) => v.addEventListener(e, fin, { once: true }));
      if (p) { mo = new MutationObserver(fin); mo.observe(p, { attributes: true, attributeFilter: ["class"] }); }
      if (this.signal?.aborted) return ab();
      this.signal?.addEventListener("abort", ab, { once: true });
    });
  }

  /** Draw the current frame at most maxW wide; null when an ad is on screen or no frame yet. */
  capture(maxW) {
    const v = this.video;
    if (this.isAd() || v.readyState < 2 || !v.videoWidth) return null;
    const w = Math.min(maxW, v.videoWidth);
    const h = Math.round((v.videoHeight * w) / v.videoWidth);
    const ctx = canvas2d(w, h, true);
    ctx.drawImage(v, 0, 0, w, h);
    if (this.isAd()) return null; // ad started while drawing
    return ctx;
  }

  /** Small capture for the fallback sampler. */
  drawTo(ctx) {
    const v = this.video;
    if (this.isAd() || v.readyState < 2 || !v.videoWidth) return null;
    ctx.drawImage(v, 0, 0, ctx.canvas.width, ctx.canvas.height);
    return this.isAd() ? null : ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  event(name, timeoutMs) {
    return new Promise((resolve, reject) => {
      const v = this.video;
      const cleanup = () => { clearTimeout(to); v.removeEventListener(name, ok); this.signal?.removeEventListener("abort", ab); };
      const ok = () => { cleanup(); resolve(); };
      const ab = () => { cleanup(); reject(abortError()); };
      const to = setTimeout(() => { cleanup(); reject(new Error(`timeout waiting for ${name}`)); }, timeoutMs);
      v.addEventListener(name, ok, { once: true });
      if (this.signal?.aborted) return ab();
      this.signal?.addEventListener("abort", ab, { once: true });
    });
  }

  /**
   * Put the player back exactly as the user had it. Runs on success, failure and cancel; never
   * throws. If an ad is on screen, waits (bounded) for it to end first, since seeking/pausing
   * an ad doesn't stick.
   */
  async restore() {
    const s = this.saved;
    if (!s) return;
    this.saved = null;
    this.signal = undefined; // restoring must not be cut short by the abort that triggered it
    try {
      const t0 = performance.now();
      while (this.isAd() && performance.now() - t0 < 60000) {
        if (this.video.paused) await this.call("playVideo");
        await this.tick(500);
      }
      await this.call("setPlaybackRate", s.rate);
      // seek back and make sure it lands (a native-only seek could be ignored by the player)
      for (let i = 0; i < 3; i++) {
        await this.call("seekTo", s.time, true);
        const t1 = performance.now();
        while (Math.abs(this.video.currentTime - s.time) > 1.5 && performance.now() - t1 < 3000) {
          if (this.isAd()) break;
          await this.tick(150);
        }
        if (Math.abs(this.video.currentTime - s.time) <= 1.5) break;
        // seeking back crossed an ad break: let it play out (bounded), then seek again
        const t2 = performance.now();
        while (this.isAd() && performance.now() - t2 < 60000) {
          if (this.video.paused) await this.call("playVideo");
          await this.tick(500);
        }
      }
      if (s.paused) await this.call("pauseVideo");
      else await this.call("playVideo");
      await this.call("setVolume", s.volume);
      await this.call(s.muted ? "mute" : "unMute");
      const v = this.video;
      v.muted = s.elMuted;
      v.playbackRate = s.rate;
      if (s.paused && !v.paused) v.pause();
      else if (!s.paused && v.paused) await v.play().catch(() => {});
      const now = await this.state();
      console.debug("[skim] player restored", JSON.stringify({ saved: s, now }));
    } catch (e) {
      console.warn("[skim] could not fully restore the player:", e);
    }
  }
}

// ---------------------------------------------------------------- helpers

/** Is t inside the element's buffered ranges? */
function isBuffered(v, t) {
  const b = v.buffered;
  for (let i = 0; i < b.length; i++) if (t >= b.start(i) && t <= b.end(i) - 0.2) return true;
  return false;
}

function canvas2d(w, h, fresh = false) {
  const c = typeof OffscreenCanvas !== "undefined" && !fresh
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function yieldToEventLoop(signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((r) => setTimeout(r, 0));
}

function abortError() {
  return new DOMException("cancelled", "AbortError");
}
