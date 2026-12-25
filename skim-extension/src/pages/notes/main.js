// OWNER: integrator. The notes page: orchestrates collect -> OCR -> notes -> view.
// Opened by background.js as notes.html?tab=<youtube tab id>; reopened as ?v=<videoId> from cache.
import { PORT_NAME, SETTINGS_KEY, LLMError } from "../../contracts.js";
import { ocrSlides } from "../../lib/slides/ocr.js";
import { generateNotes } from "../../lib/notes/engine.js";
import { createLLM } from "../../lib/llm/index.js";
import { buildIndex, answerQuestion } from "../../lib/ask/index.js";
import { getLecture, putLecture } from "../../lib/store.js";
import * as R from "./render.js";
import { mountAsk } from "./ask-ui.js";

const api = globalThis.browser ?? globalThis.chrome;
const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);

// ------------------------------------------------------------------ small DOM helpers

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

const status = {
  root: $("#status"),
  show(title) {
    this.root.hidden = false;
    this.root.querySelector(".status-title").textContent = title;
    this.error(null);
    this.actions();
  },
  hide() { this.root.hidden = true; },
  error(message) {
    const p = this.root.querySelector(".status-error");
    p.hidden = !message;
    p.textContent = message ?? "";
  },
  note(text) {
    this.root.querySelector(".status-note")?.remove();
    if (text) this.root.querySelector(".status-steps").before(el("p", { class: "status-note" }, text));
  },
  actions(...buttons) {
    this.root.querySelector(".status-actions").replaceChildren(...buttons);
  },
};

class Steps {
  constructor(defs) {
    this.ol = status.root.querySelector(".status-steps");
    this.items = Object.fromEntries(defs.map(([key, label]) => {
      const li = el("li", { class: "step" },
        el("span", { class: "step-label" }, label), el("span", { class: "step-detail" }));
      li.dataset.state = "pending";
      return [key, li];
    }));
    this.ol.replaceChildren(...Object.values(this.items));
  }
  set(key, state, detail, progress) {
    const li = this.items[key];
    li.dataset.state = state;
    if (detail !== undefined) li.querySelector(".step-detail").textContent = detail;
    li.querySelector(".step-progress")?.remove();
    if (progress && state === "active" && progress.total > 0) {
      li.append(el("progress", { class: "step-progress", max: progress.total, value: progress.done }));
    }
  }
}

function button(label, onClick) {
  return el("button", { type: "button", on: { click: onClick } }, label);
}

function openSettings() { api.runtime.openOptionsPage(); }

/** This tab opens in the background (see background.js); bring it forward when it needs the user. */
async function focusSelf() {
  try {
    const me = await api.tabs.getCurrent();
    if (!me || me.active) return;
    await api.tabs.update(me.id, { active: true });
    if (me.windowId != null) await api.windows.update(me.windowId, { focused: true });
  } catch { /* best effort */ }
}

const fmtMin = (sec) => `${Math.max(1, Math.round(sec / 60))} min`;

// ------------------------------------------------------------------ settings

async function loadSettings() {
  const got = await api.storage.local.get(SETTINGS_KEY);
  return { provider: "gemini", apiKey: "", model: "", diagrams: true, ...(got?.[SETTINGS_KEY] ?? {}) };
}

function waitForKey() {
  return new Promise((resolve) => {
    const listener = (changes, area) => {
      const next = changes[SETTINGS_KEY]?.newValue;
      if (area === "local" && next?.apiKey) {
        api.storage.onChanged.removeListener(listener);
        resolve();
      }
    };
    api.storage.onChanged.addListener(listener);
  });
}

// ------------------------------------------------------------------ collect from the YouTube tab

function connect(tabId) {
  return new Promise((resolve, reject) => {
    const port = api.tabs.connect(tabId, { name: PORT_NAME });
    // A port to a tab with no listener disconnects immediately with lastError set.
    const early = () => reject(new Error(api.runtime.lastError?.message || "no content script"));
    port.onDisconnect.addListener(early);
    setTimeout(() => { port.onDisconnect.removeListener(early); resolve(port); }, 150);
  });
}

async function connectOrInject(tabId) {
  try {
    return await connect(tabId);
  } catch {
    // Tab was open before the extension was installed/updated: inject the content script.
    await api.scripting.executeScript({ target: { tabId }, files: ["content-main.js"], world: "MAIN" });
    await api.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return connect(tabId);
  }
}

/**
 * @returns {Promise<{transcript: import("../../contracts.js").Transcript,
 *   rawSlides: import("../../contracts.js").RawSlide[], framesError: string|null}>}
 */
async function collect(tabId, { diagrams, steps, signal }) {
  const port = await connectOrInject(tabId);
  return new Promise((resolve, reject) => {
    let transcript = null;
    const rawSlides = [];
    let framesError = null;
    let settled = false;
    const finish = (fn) => { if (!settled) { settled = true; fn(); } };

    signal?.addEventListener("abort", () => {
      try { port.postMessage({ type: "cancel" }); port.disconnect(); } catch { /* gone */ }
      finish(() => reject(new DOMException("cancelled", "AbortError")));
    });
    port.onDisconnect.addListener(() => finish(() => {
      if (transcript) resolve({ transcript, rawSlides, framesError: framesError ?? "the YouTube tab was closed or reloaded" });
      else reject(new Error("The YouTube tab was closed or reloaded. Open the video and try again."));
    }));
    port.onMessage.addListener((m) => {
      if (m.type === "progress") {
        const key = m.stage === "frames" ? "frames" : "captions";
        if (key === "frames") steps.set("frames", "active", m.note ?? `${rawSlides.length} found`, m);
        else steps.set("captions", "active", m.note ?? "");
      } else if (m.type === "transcript") {
        transcript = m.transcript;
        steps.set("captions", "done",
          `${fmtMin(transcript.duration)} · ${transcript.kind === "manual" ? "captions" : "auto captions"} (${transcript.language})`);
        if (diagrams) steps.set("frames", "active", "0 found");
      } else if (m.type === "slide") {
        rawSlides.push(m.slide);
        steps.set("frames", "active", `${rawSlides.length} found`);
      } else if (m.type === "done") {
        finish(() => resolve({ transcript, rawSlides, framesError }));
        port.disconnect();
      } else if (m.type === "error") {
        if (m.stage === "frames" && transcript) {
          framesError = m.message;
          finish(() => resolve({ transcript, rawSlides, framesError }));
        } else {
          finish(() => reject(new Error(m.message)));
        }
        port.disconnect();
      }
    });
    port.postMessage({ type: "collect", diagrams });
  });
}

// ------------------------------------------------------------------ show finished notes

function videoUrl(videoId) { return `https://www.youtube.com/watch?v=${videoId}`; }

function download(filename, text, type) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function safeFilename(title) {
  return (title || "lecture").replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 80) || "lecture";
}

async function show(entry, settings) {
  const { notes, transcript, videoId } = entry;
  status.hide();
  focusSelf();
  document.title = `${notes.source?.title || transcript.title || "Lecture"} — Skim notes`;
  history.replaceState(null, "", `?v=${encodeURIComponent(videoId)}`);

  const sheet = $("#sheet");
  R.renderNotes(sheet, notes);
  R.enableEditing(sheet, R.editKey(notes));

  const toolbar = $("#toolbar");
  const name = safeFilename(notes.source?.title || transcript.title);
  toolbar.replaceChildren(
    el("button", { class: "tb", type: "button", on: { click: () =>
      download(`${name}.html`, R.exportHtml(notes), "text/html") } }, "Save as HTML"),
    typeof R.notesToMarkdown === "function"
      ? el("button", { class: "tb", type: "button", on: { click: async (ev) => {
          await navigator.clipboard.writeText(R.notesToMarkdown(notes));
          ev.target.textContent = "Copied ✓";
          setTimeout(() => { ev.target.textContent = "Copy Markdown"; }, 1500);
        } } }, "Copy Markdown")
      : null,
    el("button", { class: "tb", type: "button", on: { click: () => regenerate(videoId) } }, "Regenerate"),
    el("button", { class: "tb", type: "button", on: { click: openSettings } }, "Settings"),
  );
  toolbar.hidden = false;

  if (settings.apiKey) {
    const index = buildIndex(transcript, notes);
    let llm = createLLM(settings);
    api.storage.onChanged.addListener((changes, area) => {
      const next = changes[SETTINGS_KEY]?.newValue;
      if (area === "local" && next?.apiKey) llm = createLLM({ ...settings, ...next });
    });
    mountAsk($("#ask-root"), { ask: (q) => answerQuestion(q, index, llm), videoId });
  }
}

async function regenerate(videoId) {
  // Needs the YouTube tab: find one showing this video, else open it.
  const tabs = await api.tabs.query({ url: "https://www.youtube.com/watch*" });
  let tab = tabs.find((t) => new URL(t.url).searchParams.get("v") === videoId);
  if (!tab) {
    tab = await api.tabs.create({ url: videoUrl(videoId), active: false });
    await new Promise((r) => {
      const l = (id, info) => { if (id === tab.id && info.status === "complete") { api.tabs.onUpdated.removeListener(l); r(); } };
      api.tabs.onUpdated.addListener(l);
    });
  }
  location.search = `?tab=${tab.id}&regen=1`;
}

// ------------------------------------------------------------------ main flow

async function run(tabId, { force = false } = {}) {
  const tab = await api.tabs.get(tabId).catch(() => null);
  const videoId = tab?.url ? new URL(tab.url).searchParams.get("v") : null;
  if (!videoId) {
    status.show("Skim");
    status.error("That tab isn't showing a YouTube video any more. Open a lecture and click Skim again.");
    focusSelf();
    return;
  }

  if (!force) {
    const cached = await getLecture(videoId).catch(() => undefined);
    if (cached) return show(cached, await loadSettings());
  }

  let settings = await loadSettings();
  status.show(`Skimming: ${tab.title?.replace(/ - YouTube$/, "") || videoId}`);
  if (!settings.apiKey) {
    new Steps([]);
    status.note("Skim writes notes with a free AI key from Google (Gemini) or Groq. It takes about a minute to get one, and it stays in this browser.");
    status.actions(button("Add a free key", openSettings));
    focusSelf();
    await waitForKey();
    settings = await loadSettings();
    status.show(`Skimming: ${tab.title?.replace(/ - YouTube$/, "") || videoId}`);
  }

  const diagrams = settings.diagrams !== false;
  const steps = new Steps([
    ["captions", "Reading captions"],
    ["frames", "Finding diagrams"],
    ["ocr", "Reading the slides"],
    ["notes", "Writing notes"],
  ]);
  if (!diagrams) { steps.set("frames", "skipped", "off in settings"); steps.set("ocr", "skipped", ""); }

  const abort = new AbortController();
  status.actions(button("Cancel", () => abort.abort()));
  addEventListener("pagehide", () => abort.abort());

  try {
    steps.set("captions", "active", "");
    const { transcript, rawSlides, framesError } = await collect(tabId, { diagrams, steps, signal: abort.signal });
    if (transcript.videoId !== videoId) {
      throw new Error("The YouTube tab moved to a different video. Go back to the lecture and click Skim again.");
    }
    focusSelf();   // capture is done; the rest (OCR, notes) doesn't need the YouTube tab visible

    let slides = [];
    if (diagrams) {
      if (framesError && !rawSlides.length) steps.set("frames", "failed", `skipped: ${framesError}`);
      else steps.set("frames", "done", `${rawSlides.length} found${framesError ? " (stopped early)" : ""}`);

      if (rawSlides.length) {
        steps.set("ocr", "active", "", { done: 0, total: rawSlides.length });
        try {
          slides = await ocrSlides(rawSlides, {
            signal: abort.signal,
            onProgress: (done, total) => steps.set("ocr", "active", `${done}/${total}`, { done, total }),
          });
          steps.set("ocr", "done", `${slides.length} slides`);
        } catch (e) {
          if (abort.signal.aborted) throw e;
          slides = rawSlides.map((s) => ({ ...s, ocr_text: "" }));
          steps.set("ocr", "failed", "couldn't read slide text — diagrams kept without it");
        }
      } else {
        steps.set("ocr", "skipped", "no diagrams");
      }
    }

    steps.set("notes", "active", "");
    const notes = await generateNotes(transcript, slides, createLLM(settings), {
      signal: abort.signal,
      // Groq's free tier has a low tokens-per-minute cap: two parallel sections trip it.
      concurrency: settings.provider === "groq" ? 1 : 2,
      onProgress: (done, total, label) => steps.set("notes", "active", label || `${done}/${total}`, { done, total }),
    });
    notes.source ??= { videoId, title: transcript.title, url: videoUrl(videoId) };
    steps.set("notes", "done", `${notes.sections.length} sections`);

    const entry = { videoId, notes, transcript };
    await putLecture(entry).catch(() => { /* cache is best-effort */ });
    await show(entry, settings);
  } catch (e) {
    console.error("[skim]", e);
    focusSelf();
    if (e?.name === "AbortError" || abort.signal.aborted) {
      status.error("Cancelled.");
      status.actions(button("Start again", () => location.reload()));
      return;
    }
    const isAuth = e instanceof LLMError && e.kind === "auth";
    status.error(e?.message || String(e));
    status.actions(
      isAuth ? button("Open settings", openSettings) : button("Try again", () => location.reload()),
      diagrams && !isAuth ? button("Make notes without diagrams", async () => {
        await api.storage.local.set({ [SETTINGS_KEY]: { ...settings, diagrams: false } });
        location.reload();
      }) : null,
    );
    for (const li of status.root.querySelectorAll('li.step[data-state="active"]')) li.dataset.state = "failed";
  }
}

function renderHelp() {
  status.hide();
  document.title = "Skim — how to use";
  $("#sheet").replaceChildren(
    el("h1", { class: "title" }, "Skim"),
    el("p", {}, "Turn a YouTube lecture into study notes, with the diagrams from the video."),
    el("ol", {},
      el("li", {}, "Open a lecture on YouTube."),
      el("li", {}, "Click the purple ✎ Skim button under the video (or the Skim icon in your toolbar)."),
      el("li", {}, "Keep the YouTube tab open while Skim reads the captions and finds the diagrams."),
      el("li", {}, "Read, edit, ask questions about the lecture, or save the notes as an HTML file.")),
    el("p", {}, "Skim needs a free AI key the first time. ",
      el("a", { href: "#", on: { click: (e) => { e.preventDefault(); openSettings(); } } }, "Open settings")),
  );
}

async function main() {
  if (!params.has("tab")) focusSelf();
  if (params.has("help")) return renderHelp();
  const v = params.get("v");
  const tab = Number(params.get("tab"));
  if (v && !params.has("tab")) {
    const cached = await getLecture(v).catch(() => undefined);
    if (cached) return show(cached, await loadSettings());
    status.show("Skim");
    status.error("These notes aren't saved in this browser any more.");
    status.actions(button("Open the video", () => { location.href = videoUrl(v); }));
    return;
  }
  if (!Number.isInteger(tab)) return renderHelp();
  return run(tab, { force: params.has("regen") });
}

main().catch((e) => {
  console.error("[skim]", e);
  focusSelf();
  status.show("Skim");
  status.error(e?.message || String(e));
});
