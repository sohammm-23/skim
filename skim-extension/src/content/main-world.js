// OWNER: captions agent. Runs in the YouTube page's MAIN world (manifest content script with
// "world": "MAIN", "run_at": "document_start", matches https://www.youtube.com/*).
//
// Why it exists: YouTube's timedtext endpoint now returns an empty body unless the request carries
// a proof-of-origin token (`pot`) that only the player knows how to mint. The token is bound to the
// video, not the track, so one captured player request unlocks every caption track of that video.
// This script (1) watches the player's own timedtext XHR/fetch to capture that token, (2) can
// switch captions on briefly to make the player issue one, and (3) answers questions about the
// current player response (page globals are invisible to the isolated-world content script).
//
// Bridge: the isolated world dispatches `document` CustomEvent "skim:mw-req" with a JSON string
// detail {id, op, args}; we answer with "skim:mw-res" {id, ok, result | error}. Strings only, so
// it works in Chrome and Firefox alike (Firefox won't pass page objects to content scripts).

(() => {
  const FLAG = "__skimMainWorld";
  if (/** @type {any} */ (window)[FLAG]) return;
  /** @type {any} */ (window)[FLAG] = true;

  const REQ = "skim:mw-req";
  const RES = "skim:mw-res";

  /** videoId -> latest timedtext URL carrying a pot token */
  const captured = new Map();

  /** @param {unknown} u */
  function record(u) {
    try {
      const s = typeof u === "string" ? u : u instanceof URL ? u.href : u instanceof Request ? u.url : "";
      if (!s || !s.includes("/api/timedtext")) return;
      const url = new URL(s, location.href);
      const v = url.searchParams.get("v");
      if (v && url.searchParams.get("pot")) captured.set(v, url.href);
    } catch {
      /* ignore */
    }
  }

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    record(url);
    // @ts-ignore
    return origOpen.call(this, method, url, ...rest);
  };
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    record(input);
    return origFetch.call(this, input, init);
  };

  function player() {
    return /** @type {any} */ (document.getElementById("movie_player"));
  }

  function playerResponse() {
    const p = player();
    let pr = null;
    try {
      pr = p && typeof p.getPlayerResponse === "function" ? p.getPlayerResponse() : null;
    } catch {
      /* ignore */
    }
    if (!pr) pr = /** @type {any} */ (window).ytInitialPlayerResponse || null;
    return pr;
  }

  function info() {
    const p = player();
    const pr = playerResponse();
    let videoId = pr?.videoDetails?.videoId || null;
    try {
      const vd = p?.getVideoData?.();
      if (vd?.video_id) videoId = vd.video_id;
    } catch {
      /* ignore */
    }
    // If the player is on a different video than the response we hold, the response is stale.
    const prId = pr?.videoDetails?.videoId || null;
    const fresh = prId && prId === videoId;
    const tracks = fresh ? pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [] : null;
    let duration = 0;
    try {
      // While an ad plays getDuration() is the ad's length.
      if (!p?.classList?.contains("ad-showing")) duration = Number(p?.getDuration?.()) || 0;
    } catch {
      /* ignore */
    }
    return {
      videoId,
      responseVideoId: prId,
      title: fresh ? pr?.videoDetails?.title || "" : "",
      lengthSeconds: fresh ? Number(pr?.videoDetails?.lengthSeconds) || 0 : 0,
      duration,
      adShowing: !!p?.classList?.contains("ad-showing"),
      tracks: tracks
        ? tracks.map((/** @type {any} */ t) => ({
            baseUrl: t.baseUrl,
            languageCode: t.languageCode,
            kind: t.kind || "",
            vssId: t.vssId || "",
            name: t.name?.simpleText || t.name?.runs?.map((/** @type {any} */ r) => r.text).join("") || "",
          }))
        : null,
    };
  }

  function captionsOn() {
    const b = document.querySelector(".ytp-subtitles-button");
    if (b) return b.getAttribute("aria-pressed") === "true";
    try {
      const t = player()?.getOption?.("captions", "track");
      return !!(t && t.languageCode);
    } catch {
      return false;
    }
  }

  function toggleCaptions() {
    const p = player();
    if (p && typeof p.toggleSubtitles === "function") {
      p.toggleSubtitles();
      return true;
    }
    const b = /** @type {HTMLElement|null} */ (document.querySelector(".ytp-subtitles-button"));
    if (b) {
      b.click();
      return true;
    }
    return false;
  }

  const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Return a pot-bearing timedtext URL for videoId, making the player request one if needed.
   * @param {{videoId: string, waitMs?: number, fresh?: boolean}} args
   */
  async function pot(args) {
    const { videoId, waitMs = 6000, fresh = false } = args;
    if (fresh) captured.delete(videoId);
    if (captured.has(videoId)) return { url: captured.get(videoId) };
    const p = player();
    if (!p) return { status: "no-player" };
    if (p.classList?.contains("ad-showing")) return { status: "ad" };
    const cur = info().videoId;
    if (cur !== videoId) return { status: "wrong-video", videoId: cur };

    const wasOn = captionsOn();
    // If captions are on but we never saw the request (we were injected late, or the token is
    // stale), cycle them off and on; otherwise switch on and restore afterwards.
    if (wasOn) {
      toggleCaptions();
      await sleep(250);
    }
    if (!toggleCaptions()) return { status: "no-toggle" };
    const deadline = Date.now() + waitMs;
    while (!captured.has(videoId) && Date.now() < deadline) await sleep(150);
    if (!wasOn && captionsOn()) toggleCaptions();
    return captured.has(videoId) ? { url: captured.get(videoId) } : { status: "timeout" };
  }

  /** @param {{url: string}} args */
  async function fetchText(args) {
    const url = new URL(args.url, location.href);
    if (url.origin !== location.origin || url.pathname !== "/api/timedtext") throw new Error("refused url");
    const r = await origFetch.call(window, url.href, { credentials: "include" });
    return { status: r.status, text: await r.text() };
  }

  /**
   * Seek through YouTube's player, not the raw <video>: the player only downloads media for
   * positions it was asked for, so a native currentTime jump to an unbuffered spot never finishes.
   * @param {{t: number}} args
   */
  function seek(args) {
    const p = player();
    if (!p || typeof p.seekTo !== "function") return { ok: false };
    p.seekTo(Number(args.t) || 0, true);
    return { ok: true };
  }

  // ---- player control for frame capture (frames agent) ----
  const PLAYER_METHODS = new Set([
    "playVideo", "pauseVideo", "mute", "unMute", "setVolume", "setPlaybackRate", "seekTo",
  ]);

  /** Reload the current video at t (recovers a player that stopped fetching media). @param {{t: number}} a */
  function reloadAt(a) {
    const p = player();
    const id = p?.getVideoData?.()?.video_id;
    if (!p || !id || typeof p.loadVideoById !== "function") return { ok: false };
    p.loadVideoById({ videoId: id, startSeconds: Math.max(0, Number(a.t) || 0) });
    return { ok: true };
  }

  /** Call one whitelisted YouTube player method. @param {{method: string, args?: any[]}} a */
  function playerCall(a) {
    const p = player();
    if (!p || !PLAYER_METHODS.has(a.method) || typeof p[a.method] !== "function") return { ok: false };
    p[a.method](...(Array.isArray(a.args) ? a.args : []));
    return { ok: true };
  }

  /** Snapshot of the YouTube player (state: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued). */
  function playerState() {
    const p = player();
    if (!p || typeof p.getPlayerState !== "function") return { ok: false };
    const ad = !!(p.classList?.contains("ad-showing") || p.classList?.contains("ad-interrupting"));
    const n = (/** @type {() => any} */ f) => { try { return f(); } catch { return null; } };
    return {
      ok: true,
      ad,
      state: n(() => p.getPlayerState()),
      time: n(() => p.getCurrentTime()),
      duration: ad ? 0 : n(() => p.getDuration()),
      muted: n(() => p.isMuted()),
      volume: n(() => p.getVolume()),
      rate: n(() => p.getPlaybackRate()),
      quality: n(() => p.getPlaybackQuality()),
    };
  }

  /** @type {Record<string, (args: any) => any>} */
  const ops = { info, pot, fetchText, seek, playerCall, playerState, reloadAt };

  document.addEventListener(REQ, (ev) => {
    const detail = /** @type {CustomEvent} */ (ev).detail;
    if (typeof detail !== "string") return;
    let msg;
    try {
      msg = JSON.parse(detail);
    } catch {
      return;
    }
    const { id, op, args } = msg || {};
    const reply = (/** @type {object} */ body) =>
      document.dispatchEvent(new CustomEvent(RES, { detail: JSON.stringify({ id, ...body }) }));
    const fn = ops[op];
    if (!fn) return reply({ ok: false, error: "unknown op" });
    Promise.resolve()
      .then(() => fn(args || {}))
      .then(
        (result) => reply({ ok: true, result }),
        (e) => reply({ ok: false, error: String(e?.message || e) }),
      );
  });
})();
