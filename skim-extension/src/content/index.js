// Content script for www.youtube.com (isolated world).
// 1. Adds a "Skim" button on watch pages (YouTube is a single-page app, so re-check on navigation).
// 2. Answers the notes page's "collect" request: transcript, then slides, streamed over a Port.
import { PORT_NAME } from "../contracts.js";
import { getTranscript } from "./captions.js";
import { captureSlides } from "./frames.js";

const api = globalThis.browser ?? globalThis.chrome;
const BUTTON_ID = "skim-ext-button";

// ------------------------------------------------------------------ button

function isWatchPage() {
  return location.pathname === "/watch" && new URLSearchParams(location.search).has("v");
}

function makeButton() {
  const host = document.createElement("span");
  host.id = BUTTON_ID;
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      button{display:inline-flex;align-items:center;gap:6px;height:36px;margin-right:8px;
        padding:0 14px;border:0;border-radius:18px;background:#7c5cff;color:#fff;cursor:pointer;
        font:500 14px/1 Roboto,Arial,sans-serif}
      button:hover{background:#6a49f0}
      :host(.floating) button{position:fixed;right:20px;bottom:20px;z-index:2147483647;
        box-shadow:0 4px 14px rgba(0,0,0,.3)}
    </style>
    <button type="button" title="Turn this lecture into notes">✎ Skim</button>`;
  root.querySelector("button").addEventListener("click", () => {
    api.runtime.sendMessage({ type: "skim:open" });
  });
  return host;
}

function placeButton() {
  const existing = document.getElementById(BUTTON_ID);
  if (!isWatchPage()) {
    existing?.remove();
    return;
  }
  // Sit BESIDE YouTube's action row, not inside it: YouTube re-renders that row and drops
  // children it didn't create. The observer below re-adds the button if it's removed anyway.
  const actions = document.querySelector("ytd-watch-metadata #actions");
  const row = actions?.parentElement;
  if (existing) {
    const inline = !existing.classList.contains("floating");
    if (inline ? existing.parentElement === row : !row) return;
    existing.remove();
  }
  const btn = makeButton();
  if (row) {
    btn.style.cssText = "display:flex;align-items:center;flex:none";
    row.insertBefore(btn, actions);
  } else {
    btn.classList.add("floating");
    document.body.append(btn);
  }
}

let placing = false;
function schedulePlace() {
  if (placing) return;
  placing = true;
  setTimeout(() => { placing = false; placeButton(); }, 60);   // not rAF: it never fires in unpainted tabs
}
document.addEventListener("yt-navigate-finish", schedulePlace);
new MutationObserver(() => {
  const btn = document.getElementById(BUTTON_ID);
  const wantInline = !!document.querySelector("ytd-watch-metadata #actions");
  if (isWatchPage() ? (!btn || (wantInline && btn.classList.contains("floating"))) : !!btn) schedulePlace();
}).observe(document.documentElement, { childList: true, subtree: true });
schedulePlace();

// ------------------------------------------------------------------ progress banner
// The notes tab opens in the background while we work on this video (hidden tabs get throttled),
// so show progress here.

function makeBanner() {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      .b{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;
        display:flex;align-items:center;gap:12px;max-width:min(560px,calc(100vw - 32px));
        padding:12px 16px;border-radius:14px;background:#1f1a33;color:#fff;
        box-shadow:0 8px 28px rgba(0,0,0,.35);font:14px/1.35 Roboto,Arial,sans-serif}
      .dot{width:10px;height:10px;border-radius:50%;background:#ffd97d;flex:none;
        animation:p 1s ease-in-out infinite alternate}
      @keyframes p{from{opacity:.35}to{opacity:1}}
      .t{flex:1}.t b{display:block;font-weight:600}.t span{color:#cfc8ef;font-size:13px}
      progress{width:90px;accent-color:#7c5cff}
      button{border:0;border-radius:10px;padding:6px 10px;background:#3a3354;color:#fff;cursor:pointer;font:inherit}
    </style>
    <div class="b" role="status"><div class="dot"></div>
      <div class="t"><b>Skim is reading this lecture</b><span>Keep this tab open, notes open next.</span></div>
      <progress hidden></progress><button type="button">Cancel</button></div>`;
  document.documentElement.append(host);
  const detail = root.querySelector(".t span");
  const bar = root.querySelector("progress");
  return {
    button: root.querySelector("button"),
    update(text, done, total) {
      if (text) detail.textContent = text;
      bar.hidden = !(total > 0);
      if (total > 0) { bar.max = total; bar.value = done; }
    },
    remove() { host.remove(); },
  };
}

// ------------------------------------------------------------------ collect

function mainVideo() {
  return document.querySelector("#movie_player video.html5-main-video") ?? document.querySelector("video");
}

api.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  const abort = new AbortController();
  let finished = false;
  const send = (m) => {
    if (!finished && !abort.signal.aborted) {
      try { port.postMessage(m); } catch { abort.abort(); }
    }
  };

  let banner = null;
  const closeBanner = () => { banner?.remove(); banner = null; };
  port.onDisconnect.addListener(() => { abort.abort(); closeBanner(); });
  port.onMessage.addListener(async (msg) => {
    if (msg?.type === "cancel") { abort.abort(); return; }
    if (msg?.type !== "collect") return;

    let stage = "captions";
    banner = makeBanner();
    banner.button.addEventListener("click", () => {
      try { port.postMessage({ type: "error", stage: "captions", message: "Cancelled on the YouTube page." }); } catch { /* gone */ }
      abort.abort();
      closeBanner();
      try { port.disconnect(); } catch { /* gone */ }
    });
    try {
      banner.update("Reading captions…");
      send({ type: "progress", stage, done: 0, total: 1 });
      const transcript = await getTranscript({
        signal: abort.signal,
        onProgress: (note) => { banner?.update(note); send({ type: "progress", stage: "captions", done: 0, total: 1, note }); },
      });
      send({ type: "progress", stage, done: 1, total: 1 });
      send({ type: "transcript", transcript });

      if (msg.diagrams !== false) {
        stage = "frames";
        const video = mainVideo();
        if (!video) throw new Error("couldn't find the video player on this page");
        banner.update("Finding diagrams (the video will jump around for a moment)…");
        await captureSlides(video, {
          signal: abort.signal,
          videoId: transcript.videoId,
          onProgress: (done, total, note) => {
            banner?.update(note || `Finding diagrams… ${done}/${total}`, done, total);
            send({ type: "progress", stage, done, total, note });
          },
          onSlide: (slide) => send({ type: "slide", slide }),
        });
      }
      send({ type: "done" });
    } catch (e) {
      if (!abort.signal.aborted) send({ type: "error", stage, message: String(e?.message ?? e) });
    } finally {
      finished = true;
      closeBanner();
    }
  });
});
