// OWNER: viewer agent. The "ask the lecture" panel (port of notes_server.py ASK_PANEL).
// Everything the model says is built as DOM nodes (textContent), never innerHTML.
// Styles live in notes.css (.skim-ask*).
/** @typedef {import("../../contracts.js").Answer} Answer */

export const NOT_IN_LECTURE =
  "This lecture doesn't cover that — try rephrasing, or ask about something it explains.";

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** mm:ss, or h:mm:ss from an hour. @param {number} sec */
function at(sec) {
  const t = Math.max(0, Math.round(Number(sec) || 0));
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const p = (n) => String(n).padStart(2, "0");
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

/**
 * Mount the ask button + panel into `container`.
 * @param {HTMLElement} container
 * @param {{ask: (q: string) => Promise<Answer>, videoId?: string}} opts
 * @returns {{open: () => void, close: () => void, destroy: () => void, panel: HTMLElement}}
 */
export function mountAsk(container, { ask, videoId }) {
  const doc = container.ownerDocument;
  const vid = typeof videoId === "string" && VIDEO_ID_RE.test(videoId) ? videoId : null;
  const url = (/** @type {number} */ sec) =>
    vid ? `https://www.youtube.com/watch?v=${vid}&t=${Math.max(0, Math.floor(Number(sec) || 0))}s` : null;

  /** @param {string} tag @param {string|null} [cls] @param {string|null} [text] */
  const el = (tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const link = (/** @type {string|null} */ href, /** @type {string|null} */ cls, /** @type {string} */ text) => {
    const a = el(href ? "a" : "span", cls, text);
    if (href) { a.setAttribute("href", href); a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); }
    return a;
  };

  const btn = el("button", "skim-ask-btn", "ask the lecture");
  btn.type = "button";
  btn.setAttribute("aria-expanded", "false");
  const panel = el("section", "skim-ask");
  panel.hidden = true;
  panel.setAttribute("aria-label", "Ask about this lecture");
  const header = el("header", null, "Ask about this lecture ");
  header.appendChild(el("small", null, "· answers cite the moment it was said"));
  const close = el("button", "skim-ask-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "close");
  header.appendChild(close);
  const log = el("div", "log");
  log.setAttribute("aria-live", "polite");
  log.appendChild(el("p", "hint", "Ask anything this lecture explains — e.g. “what is a pre-flight request?”"));
  const form = el("form");
  const input = /** @type {HTMLInputElement} */ (el("input"));
  input.placeholder = "ask anything this lecture explains";
  input.autocomplete = "off";
  input.maxLength = 1000;
  input.setAttribute("aria-label", "your question");
  const send = /** @type {HTMLButtonElement} */ (el("button", null, "ask"));
  send.type = "submit";
  form.append(input, send);
  panel.append(header, log, form);
  container.append(btn, panel);

  const setOpen = (/** @type {boolean} */ open) => {
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
  };
  const onBtn = () => setOpen(panel.hidden);
  const onClose = () => { setOpen(false); btn.focus(); };
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === "Escape") onClose(); };
  btn.addEventListener("click", onBtn);
  close.addEventListener("click", onClose);
  panel.addEventListener("keydown", onKey);

  /** **bold** and `code` as nodes. @param {HTMLElement} box @param {string} s */
  const inline = (box, s) => {
    const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      box.appendChild(doc.createTextNode(s.slice(last, m.index)));
      box.appendChild(m[1] != null ? el("b", null, m[1]) : el("code", null, m[2]));
      last = re.lastIndex;
    }
    box.appendChild(doc.createTextNode(s.slice(last)));
  };

  /** @param {Answer} data */
  const renderAnswer = (data) => {
    if (!data || data.refused) return el("div", "a refused", NOT_IN_LECTURE);
    const box = el("div", "a");
    const cites = Array.isArray(data.citations) ? data.citations : [];
    /** @type {Map<number, Answer["citations"][number]>} */
    const byN = new Map(cites.map((c) => [c.n, c]));
    const text = String(data.text ?? "");
    const re = /\[(\d+)\]/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      inline(box, text.slice(last, m.index));
      const c = byN.get(Number(m[1]));
      const chip = link(c ? url(c.start) : null, "cite", c ? at(c.start) : m[1]);
      if (c) chip.title = c.section || at(c.start);
      box.appendChild(chip);
      last = re.lastIndex;
    }
    inline(box, text.slice(last));
    if (cites.length) {
      const srcs = el("div", "srcs");
      cites.forEach((c, i) => {
        if (i) srcs.appendChild(doc.createTextNode(" · "));
        srcs.appendChild(link(url(c.start), null, at(c.start) + (c.section ? ` ${c.section}` : "")));
      });
      box.appendChild(srcs);
    }
    return box;
  };

  const onSubmit = async (/** @type {Event} */ ev) => {
    ev.preventDefault();
    const q = input.value.trim();
    if (!q || send.disabled) return;
    log.querySelector(".hint")?.remove();
    log.appendChild(el("div", "q", q));
    const pending = el("div", "a pending", "thinking…");
    log.appendChild(pending);
    log.scrollTop = log.scrollHeight;
    input.value = "";
    send.disabled = true;
    input.disabled = true;
    panel.setAttribute("aria-busy", "true");
    try {
      const ans = await ask(q);
      pending.replaceWith(renderAnswer(ans));
    } catch (e) {
      const msg = e && typeof e === "object" && "message" in e && e.message ? String(e.message) : "";
      pending.replaceWith(el("div", "a err", msg ? `Couldn’t answer: ${msg}` : "Something went wrong — try again."));
    } finally {
      send.disabled = false;
      input.disabled = false;
      panel.removeAttribute("aria-busy");
      log.scrollTop = log.scrollHeight;
      if (!panel.hidden) input.focus();
    }
  };
  form.addEventListener("submit", onSubmit);

  return {
    panel,
    open: () => setOpen(true),
    close: () => setOpen(false),
    destroy() {
      btn.removeEventListener("click", onBtn);
      close.removeEventListener("click", onClose);
      panel.removeEventListener("keydown", onKey);
      form.removeEventListener("submit", onSubmit);
      btn.remove();
      panel.remove();
    },
  };
}
