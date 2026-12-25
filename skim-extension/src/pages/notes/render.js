// OWNER: viewer agent. Notes -> page; notes -> standalone HTML file; notes -> Markdown.
// Port of src/export/html_renderer.py. Every string from the model is untrusted: the
// sheet is described once as a tiny element tree (h()) and then either built with
// createElement/textContent (renderNotes) or serialised with full escaping (exportHtml),
// so both outputs share one structure and neither ever parses model text as HTML.
import { SHEET_CSS, EXPORT_CSS } from "./styles.js";

/** @typedef {import("../../contracts.js").Notes} Notes */
/** @typedef {import("../../contracts.js").Section} Section */

/**
 * @typedef {{tag: string, attrs: Record<string, string|number|boolean|null|undefined>, children: Child[]}} VNode
 * @typedef {VNode|string} Child
 */

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VOID = new Set(["img", "br", "hr", "meta"]);
const CALLOUT_LABEL = {
  definition: "📘 Definition",
  important: "🔥 Important",
  misconception: "⚠️ Misconception",
  example: "✏️ Example",
};

// ---------------------------------------------------------------- tiny element tree

/** @param {string} tag @param {VNode["attrs"]|null} [attrs] @param {...any} children @returns {VNode} */
function h(tag, attrs, ...children) {
  return { tag, attrs: attrs || {}, children: flat(children) };
}

/** @param {any[]} list @returns {Child[]} */
function flat(list) {
  /** @type {Child[]} */
  const out = [];
  for (const c of list) {
    if (c == null || c === false || c === "") continue;
    if (Array.isArray(c)) out.push(...flat(c));
    else out.push(typeof c === "object" ? c : String(c));
  }
  return out;
}

/** @param {Child} node @param {Document} doc @returns {Node} */
function toDom(node, doc) {
  if (typeof node === "string") return doc.createTextNode(node);
  const el = doc.createElement(node.tag);
  for (const [k, v] of Object.entries(node.attrs)) {
    if (v == null || v === false) continue;
    el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of node.children) el.appendChild(toDom(c, doc));
  return el;
}

/** @param {unknown} s */
export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** @param {Child} node @returns {string} */
function toHtml(node) {
  if (typeof node === "string") return escapeHtml(node);
  let attrs = "";
  for (const [k, v] of Object.entries(node.attrs)) {
    if (v == null || v === false) continue;
    attrs += v === true ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`;
  }
  if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`;
  return `<${node.tag}${attrs}>${node.children.map(toHtml).join("")}</${node.tag}>`;
}

// ---------------------------------------------------------------- helpers

/** @param {unknown} v */
const str = (v) => (v == null ? "" : String(v)).trim();
/** @template T @param {unknown} v @returns {T[]} */
const arr = (v) => (Array.isArray(v) ? v : []);
/** @param {unknown} v */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Seconds -> "m:ss" or "h:mm:ss". */
export function formatTime(sec) {
  const t = Math.max(0, Math.floor(num(sec)));
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const p = (n) => String(n).padStart(2, "0");
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${mm}:${p(ss)}`;
}

/** @param {Notes} notes @returns {string|null} */
function videoIdOf(notes) {
  const id = notes && notes.source && notes.source.videoId;
  return typeof id === "string" && VIDEO_ID_RE.test(id) ? id : null;
}

/** https://www.youtube.com/watch?v=<id>&t=<sec>s, or null without a valid id. */
export function videoUrl(videoId, sec) {
  if (typeof videoId !== "string" || !VIDEO_ID_RE.test(videoId)) return null;
  return `https://www.youtube.com/watch?v=${videoId}&t=${Math.max(0, Math.floor(num(sec)))}s`;
}

/** Images must be inline pictures (data:image/...) or https; nothing else reaches src. */
function safeImageSrc(src) {
  if (typeof src !== "string") return null;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(src)) return src;
  if (/^https:\/\//i.test(src)) return src;
  return null;
}

function tsLink(videoId, sec) {
  const label = `▶ ${formatTime(sec)}`;
  const href = videoUrl(videoId, sec);
  return href
    ? h("a", { class: "ts", href, target: "_blank", rel: "noopener noreferrer",
               title: "watch this moment" }, label)
    : h("span", { class: "ts" }, label);
}

/** Wrap the first occurrence of each key term in a point with a highlighter mark. */
function highlight(text, terms) {
  const list = terms.filter((t) => t.length >= 3).sort((a, b) => b.length - a.length);
  if (!list.length) return [text];
  const esc = list.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${esc.join("|")})(?=$|[^\\p{L}\\p{N}])`, "giu");
  const used = new Set();
  /** @type {Child[]} */
  const out = [];
  let last = 0, m;
  while ((m = re.exec(text))) {
    const key = m[2].toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    const at = m.index + m[1].length;
    out.push(text.slice(last, at), h("mark", { class: "hl-def" }, m[2]));
    last = at + m[2].length;
  }
  out.push(text.slice(last));
  return out;
}

function glossTable(items) {
  const rows = arr(items)
    .map((k) => [str(k && k.term), str(k && k.definition)])
    .filter(([t, d]) => t || d)
    .map(([t, d]) => h("tr", null, h("td", { class: "term" }, t), h("td", { class: "termdef" }, d)));
  return rows.length ? h("table", { class: "gloss" }, h("tbody", null, rows)) : null;
}

function callout(c) {
  const type = Object.hasOwn(CALLOUT_LABEL, c && c.type) ? c.type : "important";
  const text = str(c && c.text);
  if (!text) return null;
  return h("div", { class: `callout c-${type}` }, h("b", { class: "label" }, CALLOUT_LABEL[type]), text);
}

function figure(img, videoId) {
  const src = safeImageSrc(img && img.image);
  if (!src) return null;
  const caption = str(img.caption);
  const ocr = str(img.ocr_text);
  const cap = caption || ocr;
  return h("figure", { class: "slide" },
    h("img", { src, alt: cap ? cap.slice(0, 200) : "slide from the video", loading: "lazy" }),
    h("figcaption", null,
      tsLink(videoId, img.ts_start), cap,
      ocr && ocr !== cap
        ? h("details", { class: "ocr" }, h("summary", null, "text on the slide"), h("p", null, ocr))
        : null));
}

/** @param {Section} s @param {number} i @param {string|null} videoId */
function section(s, i, videoId) {
  const terms = arr(s.key_terms).map((k) => str(k && k.term)).filter(Boolean);
  const points = arr(s.points).map(str).filter(Boolean);
  const qa = arr(s.qa).filter((q) => q && (str(q.q) || str(q.a)));
  return [
    h("h2", { class: "section", id: `s${i}` }, `${i + 1}. ${str(s.title) || "Untitled section"} `,
      tsLink(videoId, s.ts_start)),
    str(s.tldr) ? h("p", null, h("span", { class: "tldr" }, str(s.tldr))) : null,
    points.length ? h("ol", { class: "points" }, points.map((p) => h("li", null, highlight(p, terms)))) : null,
    glossTable(s.key_terms),
    arr(s.callouts).map(callout),
    arr(s.images).map((img) => figure(img, videoId)),
    qa.length ? [h("h3", { class: "sub" }, "Self-check"),
      qa.map((q) => h("details", { class: "qa" }, h("summary", null, str(q.q)), str(q.a)))] : null,
  ];
}

function displayTitle(notes) {
  return str(notes && notes.source && notes.source.title) || "Lecture Notes";
}

/** The whole sheet as an element tree (children of .sheet). @param {Notes} notes @returns {Child[]} */
function sheetTree(notes) {
  notes = notes && typeof notes === "object" ? notes : /** @type {any} */ ({});
  const master = notes.master && typeof notes.master === "object" ? notes.master : /** @type {any} */ ({});
  const sections = arr(notes.sections).filter((s) => s && typeof s === "object");
  const videoId = videoIdOf(notes);

  const meta = [];
  if (num(notes.duration)) meta.push(`${Math.max(1, Math.round(notes.duration / 60))} min`);
  const when = new Date(notes.generated_at || "");
  if (!Number.isNaN(when.getTime()))
    meta.push(when.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }));
  const watch = videoUrl(videoId, 0);

  const agenda = sections.length
    ? sections.map((s, i) => h("li", null,
        h("a", { href: `#s${i}` }, str(s.title) || `Section ${i + 1}`),
        h("span", { class: "ts" }, formatTime(s.ts_start))))
    : arr(master.agenda).map(str).filter(Boolean).map((a) => h("li", null, a));
  const recap = arr(master.recap).map(str).filter(Boolean);
  const mis = arr(master.misconceptions).map(str).filter(Boolean);
  const concepts = arr(master.concepts).filter((c) => c && (str(c.name) || str(c.oneliner)));
  const gloss = glossTable(master.glossary);

  return [
    h("h1", { class: "title" }, displayTitle(notes)),
    h("p", { class: "meta" }, meta.join(" · "),
      watch ? [meta.length ? " · " : "", h("a", { href: watch, target: "_blank", rel: "noopener noreferrer" },
        "watch on YouTube")] : null),
    str(master.intro) ? h("p", { class: "intro" }, h("b", null, "Intro: "), str(master.intro)) : null,
    agenda.length ? h("div", { class: "toc" }, h("b", null, "Agenda"), h("ol", null, agenda)) : null,
    recap.length ? h("div", { class: "recap" }, h("b", null, "🎯 Recap"),
      h("ul", null, recap.map((r) => h("li", null, r)))) : null,
    mis.length ? h("div", { class: "callout c-misconception" }, h("b", { class: "label" }, "⚠️ Misconceptions"),
      h("ul", null, mis.map((m) => h("li", null, m)))) : null,
    sections.map((s, i) => section(s, i, videoId)),
    gloss ? [h("h2", { class: "section", id: "glossary" }, "Glossary"), gloss] : null,
    concepts.length ? [h("h2", { class: "section", id: "concepts" }, "Key Concepts"),
      h("div", { class: "concepts" }, concepts.map((c) =>
        h("span", null, h("b", null, str(c.name)), str(c.oneliner) ? ` — ${str(c.oneliner)}` : "")))] : null,
    !sections.length && !recap.length && !str(master.intro)
      ? h("p", { class: "empty" }, "These notes are empty.") : null,
  ];
}

// ---------------------------------------------------------------- public API

/**
 * Render notes into `root` (the .sheet element) using safe DOM APIs (model text is untrusted).
 * Also makes sure the sheet CSS is on the page (single source: styles.js).
 * @param {HTMLElement} root
 * @param {Notes} notes
 */
export function renderNotes(root, notes) {
  const doc = root.ownerDocument;
  if (doc.head && !doc.getElementById("skim-sheet-css")) {
    const style = doc.createElement("style");
    style.id = "skim-sheet-css";
    style.textContent = SHEET_CSS;
    doc.head.appendChild(style);
  }
  root.classList.add("sheet");
  const frag = doc.createDocumentFragment();
  for (const node of flat(sheetTree(notes))) frag.appendChild(toDom(node, doc));
  root.replaceChildren(frag);
}

/** localStorage key for edits of these notes (changes when notes are regenerated). @param {Notes} notes */
export function editKey(notes) {
  const id = videoIdOf(notes) || displayTitle(notes);
  return `skim:edits:${id}:${str(notes && notes.generated_at)}`;
}

/**
 * Make a rendered sheet editable with localStorage autosave (the live-page twin of the
 * exported file's script). Restored HTML is the user's own edits, still sanitised.
 * @param {HTMLElement} root  the .sheet
 * @param {string} storageKey e.g. editKey(notes)
 * @param {{onSaved?: () => void, storage?: Storage}} [opts]
 * @returns {{reset: () => void, destroy: () => void}}
 */
export function enableEditing(root, storageKey, opts = {}) {
  const storage = opts.storage ?? safeLocalStorage();
  const doc = root.ownerDocument;
  try {
    const prev = storage && storage.getItem(storageKey);
    if (prev) {
      // parseFromString builds an inert document (no scripts run, no resources load); sanitize before use.
      const win = doc.defaultView ?? globalThis;
      const parsed = new win.DOMParser().parseFromString(prev, "text/html");
      sanitizeTree(parsed.body);
      root.replaceChildren(...parsed.body.childNodes);
    }
  } catch { /* storage blocked: edit without persistence */ }
  root.setAttribute("contenteditable", "true");
  root.setAttribute("spellcheck", "true");
  /** @type {any} */
  let timer = null;
  const onInput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { storage && storage.setItem(storageKey, root.innerHTML); } catch { /* full/blocked */ }
      opts.onSaved && opts.onSaved();
    }, 700);
  };
  const onPaste = (/** @type {ClipboardEvent} */ e) => {
    const text = e.clipboardData && e.clipboardData.getData("text/plain");
    if (text == null) return;
    e.preventDefault();
    doc.execCommand && doc.execCommand("insertText", false, text);
  };
  const onClick = (/** @type {MouseEvent} */ e) => {
    const a = /** @type {HTMLElement} */ (e.target).closest && /** @type {any} */ (e.target).closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (/^https:\/\//.test(href)) { e.preventDefault(); doc.defaultView?.open(href, "_blank", "noopener"); }
    else if (href.startsWith("#")) {
      e.preventDefault(); doc.getElementById(href.slice(1))?.scrollIntoView({ behavior: "smooth" });
    }
  };
  root.addEventListener("input", onInput);
  root.addEventListener("paste", onPaste);
  root.addEventListener("click", onClick);
  return {
    reset() { try { storage && storage.removeItem(storageKey); } catch { /* ignore */ } },
    destroy() {
      clearTimeout(timer);
      root.removeEventListener("input", onInput);
      root.removeEventListener("paste", onPaste);
      root.removeEventListener("click", onClick);
      root.removeAttribute("contenteditable");
    },
  };
}

function safeLocalStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** Strip anything executable from a fragment (scripts, handlers, javascript: urls, embeds). */
function sanitizeTree(rootNode) {
  rootNode.querySelectorAll("script,iframe,object,embed,link,meta,style,base,form").forEach((n) => n.remove());
  rootNode.querySelectorAll("*").forEach((el) => {
    for (const { name, value } of [...el.attributes]) {
      const n = name.toLowerCase();
      if (n.startsWith("on") || n === "srcdoc" || n === "style" ||
          ((n === "href" || n === "src" || n === "xlink:href" || n === "action" || n === "formaction") &&
            !/^(https:|#|data:image\/)/i.test(value.trim()))) el.removeAttribute(name);
    }
  });
}

// The exported file's script: contenteditable + autosave + "save a copy" (EDIT_SCRIPT port).
// Constant code; the only interpolation is a JSON-encoded key with "<" escaped.
const EDIT_SCRIPT = `
(function(){
  var sheet = document.querySelector('.sheet');
  var key = __KEY__;
  var flag = document.getElementById('savedFlag');
  function clean(root){
    root.querySelectorAll('script,iframe,object,embed,link,meta,style,base,form').forEach(function(n){ n.remove(); });
    root.querySelectorAll('*').forEach(function(el){
      Array.prototype.slice.call(el.attributes).forEach(function(a){
        var n = a.name.toLowerCase();
        if (n.indexOf('on') === 0 || n === 'srcdoc' || n === 'style' ||
            ((n === 'href' || n === 'src' || n === 'action' || n === 'formaction') &&
             !/^(https:|#|data:image\\/)/i.test(a.value.trim()))) el.removeAttribute(a.name);
      });
    });
  }
  try {
    var prev = localStorage.getItem(key);
    if (prev) { var t = document.createElement('template'); t.innerHTML = prev; clean(t.content);
                sheet.replaceChildren(t.content); }
  } catch(e) {}
  sheet.setAttribute('contenteditable', 'true');
  var timer = null;
  sheet.addEventListener('input', function(){
    if (flag) flag.textContent = '';
    clearTimeout(timer);
    timer = setTimeout(function(){
      try { localStorage.setItem(key, sheet.innerHTML); } catch(e) {}
      if (flag) flag.textContent = 'saved \\u2713';
    }, 700);
  });
  sheet.addEventListener('paste', function(e){
    var text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (text == null) return;
    e.preventDefault(); document.execCommand('insertText', false, text);
  });
  sheet.addEventListener('click', function(e){
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/^https:\\/\\//.test(href)) { e.preventDefault(); window.open(href, '_blank', 'noopener'); }
    else if (href.charAt(0) === '#') { e.preventDefault();
      var t = document.getElementById(href.slice(1)); if (t) t.scrollIntoView({behavior: 'smooth'}); }
  });
  document.getElementById('saveCopy').addEventListener('click', function(){
    var clone = document.documentElement.cloneNode(true);
    var s = clone.querySelector('.sheet'); if (s) s.removeAttribute('contenteditable');
    var b = new Blob(['<!DOCTYPE html>\\n' + clone.outerHTML], {type: 'text/html'});
    var a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = 'notes-edited.html';
    document.body.appendChild(a); a.click(); a.remove();
  });
})();
`;

/**
 * A single self-contained HTML document (CSS + images inline) that looks like the page,
 * editable like the CLI's notes.html, with no ask box and no extension dependencies.
 * @param {Notes} notes
 * @returns {string}
 */
export function exportHtml(notes) {
  const body = flat(sheetTree(notes)).map(toHtml).join("\n");
  const key = JSON.stringify(editKey(notes)).replace(/</g, "\\u003c");
  return [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="generator" content="Skim">',
    `<title>${escapeHtml(displayTitle(notes))} — notes</title>`,
    `<style>${SHEET_CSS}${EXPORT_CSS}</style>`,
    "</head><body><main>",
    `<div class="sheet">\n${body}\n</div>`,
    "</main>",
    '<div class="editbar"><span class="saved" id="savedFlag"></span>' +
      '<button type="button" id="saveCopy">save a copy</button></div>',
    `<script>${EDIT_SCRIPT.replace("__KEY__", key)}</script>`,
    "</body></html>",
  ].join("\n");
}

/**
 * Notes as Markdown (for "Copy Markdown"). Images are left out (data URLs are huge);
 * each figure becomes its caption with a timestamp link.
 * @param {Notes} notes
 * @returns {string}
 */
export function notesToMarkdown(notes) {
  notes = notes && typeof notes === "object" ? notes : /** @type {any} */ ({});
  const master = notes.master || /** @type {any} */ ({});
  const vid = videoIdOf(notes);
  const md = (s) => str(s).replace(/([\\`*_[\]<>#|])/g, "\\$1").replace(/\s*\n\s*/g, " ");
  const ts = (sec) => {
    const u = videoUrl(vid, sec);
    return u ? `[▶ ${formatTime(sec)}](${u})` : `(${formatTime(sec)})`;
  };
  const out = [`# ${md(displayTitle(notes))}`, ""];
  if (vid) out.push(`Video: ${videoUrl(vid, 0)}`, "");
  if (str(master.intro)) out.push(`**Intro:** ${md(master.intro)}`, "");
  const recap = arr(master.recap).map(str).filter(Boolean);
  if (recap.length) out.push("## Recap", "", ...recap.map((r) => `- ${md(r)}`), "");
  const mis = arr(master.misconceptions).map(str).filter(Boolean);
  if (mis.length) out.push("## Misconceptions", "", ...mis.map((r) => `- ${md(r)}`), "");
  arr(notes.sections).forEach((s, i) => {
    if (!s || typeof s !== "object") return;
    out.push(`## ${i + 1}. ${md(s.title)} ${ts(s.ts_start)}`, "");
    if (str(s.tldr)) out.push(`> ${md(s.tldr)}`, "");
    const pts = arr(s.points).map(str).filter(Boolean);
    if (pts.length) out.push(...pts.map((p, j) => `${j + 1}. ${md(p)}`), "");
    const kt = arr(s.key_terms).filter((k) => k && str(k.term));
    if (kt.length) out.push(...kt.map((k) => `- **${md(k.term)}** — ${md(k.definition)}`), "");
    for (const c of arr(s.callouts)) {
      if (!c || !str(c.text)) continue;
      const label = CALLOUT_LABEL[c.type] || CALLOUT_LABEL.important;
      out.push(`> **${label}:** ${md(c.text)}`, "");
    }
    for (const img of arr(s.images)) {
      const cap = str(img && (img.caption || img.ocr_text));
      if (cap) out.push(`*Slide ${ts(img.ts_start)}: ${md(cap)}*`, "");
    }
    const qa = arr(s.qa).filter((q) => q && str(q.q));
    if (qa.length) out.push("**Self-check**", "", ...qa.map((q) => `- **Q:** ${md(q.q)}  \n  **A:** ${md(q.a)}`), "");
  });
  const gl = arr(master.glossary).filter((k) => k && str(k.term));
  if (gl.length) out.push("## Glossary", "", ...gl.map((k) => `- **${md(k.term)}** — ${md(k.definition)}`), "");
  const cs = arr(master.concepts).filter((c) => c && str(c.name));
  if (cs.length) out.push("## Key Concepts", "", ...cs.map((c) => `- **${md(c.name)}** — ${md(c.oneliner)}`), "");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
