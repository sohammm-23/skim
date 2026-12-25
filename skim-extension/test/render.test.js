// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderNotes, exportHtml, notesToMarkdown, enableEditing, editKey, formatTime } from "../src/pages/notes/render.js";
import { SHEET_CSS } from "../src/pages/notes/styles.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "fixtures", "viewer");
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Real notes.json with the extension-only source block and data-URL images. */
function realNotes() {
  const n = JSON.parse(fs.readFileSync(path.join(FIX, "notes.json"), "utf8"));
  n.source = { videoId: "0Rwb4Xmlcwc", title: "Backend from first principles", url: "https://www.youtube.com/watch?v=0Rwb4Xmlcwc" };
  for (const s of n.sections) for (const img of s.images) img.image = PNG;
  return n;
}

const EVIL = '<script>window.__pwned=1</script><img src=x onerror="window.__pwned=1">';
function evilNotes() {
  const n = realNotes();
  n.source.title = EVIL;
  n.master.intro = EVIL;
  n.master.recap = [EVIL];
  n.master.glossary = [{ term: EVIL, definition: EVIL }];
  n.master.concepts = [{ name: EVIL, oneliner: EVIL }];
  const s = n.sections[0];
  s.title = EVIL; s.tldr = EVIL; s.points = [EVIL, "uses CRUD " + EVIL];
  s.key_terms = [{ term: "CRUD", definition: EVIL }];
  s.callouts = [{ type: '"><script>x</script>', text: EVIL }];
  s.qa = [{ q: EVIL, a: EVIL }];
  s.images = [
    { image: "javascript:alert(1)", ts_start: 1, ts_end: 2, ocr_text: EVIL, caption: EVIL },
    { image: PNG, ts_start: 1, ts_end: 2, ocr_text: "ocr " + EVIL, caption: EVIL },
  ];
  for (const other of n.sections.slice(1)) other.images = [];
  return n;
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
           removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

describe("renderNotes", () => {
  beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = '<div id="sheet"></div>'; });

  it("renders the real notes with full structure", () => {
    const root = /** @type {HTMLElement} */ (document.getElementById("sheet"));
    const notes = realNotes();
    renderNotes(root, notes);
    expect(root.querySelector("h1.title").textContent).toBe("Backend from first principles");
    expect(root.querySelectorAll(".toc li")).toHaveLength(notes.sections.length);
    expect(root.querySelectorAll("h2.section[id^=s]")).toHaveLength(notes.sections.length);
    expect(root.querySelector(".recap li")).not.toBeNull();
    expect(root.querySelector(".callout.c-misconception")).not.toBeNull();
    expect(root.querySelectorAll(".tldr").length).toBe(notes.sections.length);
    expect(root.querySelectorAll("ol.points li").length).toBe(notes.sections.reduce((a, s) => a + s.points.length, 0));
    expect(root.querySelectorAll("details.qa").length).toBe(notes.sections.reduce((a, s) => a + s.qa.length, 0));
    expect(root.querySelectorAll("figure.slide img").length).toBe(notes.sections.reduce((a, s) => a + s.images.length, 0));
    expect(root.querySelector("figure.slide figcaption").textContent).toContain(notes.sections[0].images[0].caption);
    expect(root.querySelector("table.gloss td.term")).not.toBeNull();
    expect(root.querySelectorAll(".concepts span").length).toBe(notes.master.concepts.length);
    expect(root.querySelector("mark.hl-def")).not.toBeNull();
    // CSS injected once from the single source
    renderNotes(root, notes);
    expect(document.querySelectorAll("#skim-sheet-css")).toHaveLength(1);
    expect(document.getElementById("skim-sheet-css").textContent).toBe(SHEET_CSS);
  });

  it("links timestamps to the video moment in a new tab", () => {
    const root = document.getElementById("sheet");
    const notes = realNotes();
    renderNotes(root, notes);
    const a = root.querySelectorAll("h2.section a.ts")[1];
    const sec = Math.floor(notes.sections[1].ts_start);
    expect(a.getAttribute("href")).toBe(`https://www.youtube.com/watch?v=0Rwb4Xmlcwc&t=${sec}s`);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toContain("noopener");
    expect(a.textContent).toBe(`▶ ${formatTime(sec)}`);
  });

  it("without a valid video id, timestamps are plain labels", () => {
    const root = document.getElementById("sheet");
    const notes = realNotes();
    notes.source.videoId = 'x" onclick="1';
    renderNotes(root, notes);
    expect(root.querySelector("a.ts")).toBeNull();
    expect(root.querySelector("span.ts")).not.toBeNull();
  });

  it("never turns model text into markup", () => {
    const root = document.getElementById("sheet");
    renderNotes(root, evilNotes());
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector("[onerror]")).toBeNull();
    expect(root.querySelector('img[src^="javascript"]')).toBeNull();
    expect(root.querySelectorAll("img")).toHaveLength(1);
    expect(root.querySelector("h1.title").textContent).toBe(EVIL);
    const classes = [...root.querySelectorAll(".callout")].map((c) => c.className);
    expect(classes).toContain("callout c-important");
    expect(classes.every((c) => /^callout c-(definition|important|misconception|example)$/.test(c))).toBe(true);
    expect(/** @type {any} */ (window).__pwned).toBeUndefined();
  });

  it("copes with empty / partial notes", () => {
    const root = document.getElementById("sheet");
    renderNotes(root, /** @type {any} */ ({ sections: [{ title: "Only" }], master: {} }));
    expect(root.querySelector("h2.section").textContent).toContain("Only");
    renderNotes(root, /** @type {any} */ ({}));
    expect(root.querySelector(".empty")).not.toBeNull();
  });
});

describe("exportHtml", () => {
  it("is one self-contained document", () => {
    const html = exportHtml(realNotes());
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain(SHEET_CSS);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script[^>]*\bsrc=/i);
    expect(html).not.toMatch(/chrome-extension:|moz-extension:|chrome\.runtime/);
    expect(html).not.toContain("skim-ask");
    expect(html).toContain('id="saveCopy"');
    expect(html).toContain("localStorage");
    expect(html).toContain(`src="${PNG}"`);
    expect(html).toContain("https://www.youtube.com/watch?v=0Rwb4Xmlcwc&amp;t=0s");
  });

  it("escapes every piece of model text", () => {
    const html = exportHtml(evilNotes());
    expect(html.match(/<script>/g)).toHaveLength(1); // only our own edit script
    expect(html).not.toContain("onerror=\"");
    expect(html).not.toContain("javascript:alert");
    expect(html).toContain("&lt;script&gt;window.__pwned=1&lt;/script&gt;");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll(".sheet script, .sheet [onerror]")).toHaveLength(0);
    expect(doc.querySelector("h1.title").textContent).toBe(EVIL);
    expect(doc.title).toContain(EVIL);
  });

  it("matches the live page structure", () => {
    const notes = realNotes();
    const root = document.createElement("div");
    renderNotes(root, notes);
    const doc = new DOMParser().parseFromString(exportHtml(notes), "text/html");
    expect(doc.querySelector(".sheet").textContent.replace(/\s+/g, ""))
      .toBe(root.textContent.replace(/\s+/g, ""));
    expect(doc.querySelector(".sheet").innerHTML.replace(/>\s+</g, "><").trim()).toBe(root.innerHTML);
  });

  it("the edit script runs: editable, autosaves, restores sanitised", async () => {
    const notes = realNotes();
    const html = exportHtml(notes);
    const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    const doc = new DOMParser().parseFromString(html, "text/html");
    document.body.replaceChildren(...doc.body.childNodes);
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    storage.setItem(editKey(notes), '<p id="mine">my edit</p><img src=x onerror="window.__pwned=2"><script>window.__pwned=3</script>');
    new Function(script)();
    const sheet = document.querySelector(".sheet");
    expect(sheet.getAttribute("contenteditable")).toBe("true");
    expect(sheet.querySelector("#mine").textContent).toBe("my edit");
    expect(sheet.querySelector("[onerror], script")).toBeNull();
    sheet.querySelector("#mine").textContent = "changed";
    sheet.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 800));
    expect(storage.getItem(editKey(notes))).toContain("changed");
    expect(document.getElementById("savedFlag").textContent).toBe("saved ✓");
    vi.unstubAllGlobals();
  });
});

describe("enableEditing", () => {
  it("makes the sheet editable and persists input", async () => {
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    renderNotes(root, realNotes());
    const store = new Map();
    const storage = /** @type {any} */ ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
    let saved = 0;
    const ed = enableEditing(root, "k", { storage, onSaved: () => saved++ });
    expect(root.getAttribute("contenteditable")).toBe("true");
    root.querySelector("h1").textContent = "Edited";
    root.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 800));
    expect(saved).toBe(1);
    expect(store.get("k")).toContain("Edited");
    ed.destroy();
    const again = document.createElement("div");
    enableEditing(again, "k", { storage });
    expect(again.querySelector("h1").textContent).toBe("Edited");
  });
});

describe("notesToMarkdown", () => {
  it("produces readable markdown with timestamp links and escaped model text", () => {
    const n = realNotes();
    n.sections[0].points[0] = "a *star* and <b>tag</b>";
    const md = notesToMarkdown(n);
    expect(md).toMatch(/^# Backend from first principles/);
    expect(md).toContain("## 1. Foundations of Backend Engineering [▶ 0:00](https://www.youtube.com/watch?v=0Rwb4Xmlcwc&t=0s)");
    expect(md).toContain("a \\*star\\* and \\<b\\>tag\\</b\\>");
    expect(md).toContain("## Glossary");
    expect(md).not.toContain("data:image");
  });
});
