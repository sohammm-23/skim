// OWNER: viewer agent. In-browser "ask the lecture": keyword retrieval + cited LLM answer.
// Ports src/rag/chunker.py (windows) and src/rag/answer.py (prompt, [n] parsing, NOT_FOUND).
// Retrieval is BM25 over chunk text + slide captions + the section's title and tl;dr.
/** @typedef {import("../../contracts.js").Transcript} Transcript */
/** @typedef {import("../../contracts.js").Notes} Notes */
/** @typedef {import("../../contracts.js").LLM} LLM */
/** @typedef {import("../../contracts.js").Answer} Answer */

/**
 * @typedef {Object} Chunk
 * @property {string} id
 * @property {number} start
 * @property {number} end
 * @property {string} text      transcript text of the window
 * @property {string} section   title of the notes section it falls in ("" if none)
 * @property {string} extra     slide captions shown during the window, "\n"-joined
 *
 * @typedef {Object} AskIndex
 * @property {string} title
 * @property {Chunk[]} chunks
 * @property {Map<string, number>[]} tf      term frequencies per chunk
 * @property {number[]} len                  token count per chunk
 * @property {Map<string, number>} df
 * @property {number} avgLen
 *
 * @typedef {{chunk: Chunk, score: number}} Hit
 */

export const NOT_IN_LECTURE =
  "This lecture doesn't cover that — try rephrasing, or ask about something it explains.";

export const SYSTEM_PROMPT =
  "Answer the question using only the numbered sources below. " +
  "Cite every factual sentence with [n] markers referring to those sources " +
  "(use multiple markers for a single sentence where relevant, e.g. [1][3]). " +
  "If the sources do not contain the answer, reply with exactly NOT_FOUND and nothing else. " +
  "Be concise. Never invent timestamps.";

export const TOP_K = 5;
/** Below this best BM25 score the question shares nothing distinctive with the lecture. */
export const MIN_SCORE = 1.0;
const K1 = 1.2;
const B = 0.75;

// ---------------------------------------------------------------- chunking (chunker.py)

const clean = (/** @type {unknown} */ t) => String(t ?? "").replace(/\s+/g, " ").trim();
const isNum = (/** @type {unknown} */ v) => typeof v === "number" && Number.isFinite(v);

/**
 * Group segments into overlapping windows without ever splitting a segment.
 * Each window overlaps the previous one on its last segment.
 * @template {{start:number,end:number}} S
 * @param {S[]} segs @param {number} [targetSec] @param {number} [maxSec]
 * @returns {S[][]}
 */
export function buildWindows(segs, targetSec = 75, maxSec = 120) {
  /** @type {S[][]} */
  const windows = [];
  const n = segs.length;
  let i = 0;
  while (i < n) {
    const first = segs[i];
    if (first.end - first.start > maxSec) { windows.push([first]); i += 1; continue; }
    const win = [first];
    let last = i;
    let j = i + 1;
    while (j < n) {
      if (segs[j].end - first.start <= maxSec) {
        win.push(segs[j]); last = j; j += 1;
        if (win[win.length - 1].end - first.start >= targetSec) break;
      } else break;
    }
    windows.push(win);
    if (last === n - 1) break;
    i = last > i ? last : i + 1;
  }
  return windows;
}

/** @param {any[]} sections @param {number} t */
function sectionAt(sections, t) {
  let fallback = null;
  for (const s of sections) {
    if (isNum(s.ts_start) && s.ts_start <= t) {
      fallback = s;
      if (isNum(s.ts_end) && t < s.ts_end) return s;
    }
  }
  return fallback;
}

/** @param {any[]} sections @param {number} a @param {number} b */
function captionsIn(sections, a, b) {
  const seen = new Set();
  for (const s of sections)
    for (const img of Array.isArray(s.images) ? s.images : []) {
      if (!img || !isNum(img.ts_start) || img.ts_start < a || img.ts_start >= b) continue;
      const c = clean(img.caption);
      if (c) seen.add(c);
    }
  return [...seen].join("\n");
}

/**
 * Chunks for one lecture: transcript windows (75s target, 120s max, one-segment overlap),
 * tagged with their section and the slide captions shown meanwhile.
 * Without a transcript, falls back to one chunk per notes section.
 * @param {Transcript|null|undefined} transcript @param {Notes|null|undefined} notes
 * @returns {Chunk[]}
 */
export function buildChunks(transcript, notes) {
  const sections = (notes && Array.isArray(notes.sections) ? notes.sections : [])
    .filter((s) => s && typeof s === "object");
  const segs = (transcript && Array.isArray(transcript.segments) ? transcript.segments : [])
    .filter((s) => s && isNum(s.start) && isNum(s.end))
    .map((s) => ({ start: s.start, end: s.end, text: clean(s.text) }))
    .filter((s) => s.text);
  const vid = (transcript && transcript.videoId) || (notes && notes.source && notes.source.videoId) || "video";

  if (!segs.length) {
    return sections.map((s, i) => ({
      id: `${vid}:s${i}`,
      start: isNum(s.ts_start) ? s.ts_start : 0,
      end: isNum(s.ts_end) ? s.ts_end : 0,
      text: [s.tldr, ...(Array.isArray(s.points) ? s.points : [])].map(clean).filter(Boolean).join(" "),
      section: clean(s.title),
      extra: captionsIn([s], -Infinity, Infinity),
    }));
  }

  /** @type {Map<string, number>} */
  const seenIds = new Map();
  return buildWindows(segs).map((win) => {
    const start = win[0].start;
    const end = win[win.length - 1].end;
    const base = `${vid}:${String(Math.trunc(start)).padStart(6, "0")}`;
    const k = (seenIds.get(base) || 0) + 1;
    seenIds.set(base, k);
    const sec = sectionAt(sections, start);
    return {
      id: k === 1 ? base : `${base}-${k - 1}`,
      start, end,
      text: win.map((s) => s.text).join(" "),
      section: sec ? clean(sec.title) : "",
      extra: captionsIn(sections, start, end),
    };
  });
}

// ---------------------------------------------------------------- tokenising + BM25

const STOP = new Set((
  "a an and are as at be been being but by can could did do does doing for from had has have " +
  "he her here him his how i if in into is it its itself just me more most my no nor not of off " +
  "on once only or other our out over own same she should so some such than that the their them " +
  "then there these they this those through to too under until up very was we were what when " +
  "where which while who whom why will with would you your yours lecture video explain explains " +
  "explained tell talk talks say says said about mean means please also like one get got"
).split(" "));

/** Light stemmer: enough to match plural/-ing/-ed forms without a dictionary. @param {string} w */
export function stem(w) {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (/(ches|shes|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 5) w = undouble(w.slice(0, -3));
  else if (w.endsWith("ed") && w.length > 4) w = undouble(w.slice(0, -2));
  else if (w.endsWith("ly") && w.length > 5) w = w.slice(0, -2);
  if (w.endsWith("e") && w.length > 4) w = w.slice(0, -1);
  return w;
}
const undouble = (/** @type {string} */ w) => (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w) ? w.slice(0, -1) : w);

/** @param {string} text @returns {string[]} */
export function tokenize(text) {
  const words = String(text || "")
    .normalize("NFKD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const w of words) {
    if (STOP.has(w)) continue;
    if (w.length === 1 && !/\d/.test(w)) continue;
    out.push(stem(w));
  }
  return out;
}

/**
 * @param {Transcript} transcript
 * @param {Notes} notes
 * @returns {AskIndex}
 */
export function buildIndex(transcript, notes) {
  const chunks = buildChunks(transcript, notes);
  const sections = (notes && Array.isArray(notes.sections) ? notes.sections : []).filter(Boolean);
  const tldrOf = new Map(sections.map((s) => [clean(s.title), clean(s.tldr)]));
  /** @type {Map<string, number>} */
  const df = new Map();
  const tf = [];
  const len = [];
  for (const c of chunks) {
    const toks = tokenize([c.text, c.extra, c.section, tldrOf.get(c.section) || ""].join(" "));
    /** @type {Map<string, number>} */
    const m = new Map();
    for (const t of toks) m.set(t, (m.get(t) || 0) + 1);
    for (const t of m.keys()) df.set(t, (df.get(t) || 0) + 1);
    tf.push(m);
    len.push(toks.length);
  }
  const avgLen = len.length ? len.reduce((a, b) => a + b, 0) / len.length : 0;
  const title = clean((transcript && transcript.title) || (notes && notes.source && notes.source.title)) || "This lecture";
  return { title, chunks, tf, len, df, avgLen };
}

/**
 * Top-k chunks by BM25 (score > 0 only).
 * @param {AskIndex} index @param {string} query @param {number} [k] @returns {Hit[]}
 */
export function search(index, query, k = TOP_K) {
  const q = [...new Set(tokenize(query))];
  const N = index.chunks.length;
  if (!q.length || !N) return [];
  /** @type {Hit[]} */
  const hits = [];
  index.chunks.forEach((chunk, i) => {
    let score = 0;
    const m = index.tf[i];
    for (const t of q) {
      const f = m.get(t);
      if (!f) continue;
      const n = index.df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * (index.len[i] / (index.avgLen || 1))));
    }
    if (score > 0) hits.push({ chunk, score });
  });
  hits.sort((a, b) => b.score - a.score || a.chunk.start - b.chunk.start);
  return hits.slice(0, k);
}

// ---------------------------------------------------------------- answering (answer.py)

/** Seconds -> mm:ss, or h:mm:ss from an hour (answer.py format_timestamp). */
export function formatTimestamp(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = total % 60;
  const p = (n) => String(n).padStart(2, "0");
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

/** 【1】, 【1†L3-L5】 -> [1]; [1, 3] -> [1][3]. @param {string} text */
export function normaliseMarkers(text) {
  return text
    .replace(/【\s*(\d+)[^】]*】/g, (_, n) => `[${n}]`)
    .replace(/\[(\d+(?:\s*,\s*\d+)+)\]/g, (_, list) =>
      list.split(",").map((n) => `[${n.trim()}]`).join(""));
}

/**
 * Normalise markers, drop the ones pointing at non-existent sources, and list the cited
 * sources in order of first mention.
 * @param {string} raw @param {Hit[]} hits
 * @returns {{text: string, citations: Answer["citations"]}}
 */
export function parseCitations(raw, hits) {
  const text = normaliseMarkers(raw);
  const order = [];
  const seen = new Set();
  for (const m of text.matchAll(/\[(\d+)\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= hits.length && !seen.has(n)) { seen.add(n); order.push(n); }
  }
  const cleaned = text
    .replace(/\[(\d+)\]/g, (m, n) => (Number(n) >= 1 && Number(n) <= hits.length ? m : ""))
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .trim();
  const citations = order.map((n) => ({
    n, start: hits[n - 1].chunk.start, section: hits[n - 1].chunk.section,
  }));
  return { text: cleaned, citations };
}

/** @param {string} title @param {string} question @param {Hit[]} hits */
export function buildUserPrompt(title, question, hits) {
  const blocks = hits.map(({ chunk }, i) => {
    const head = title + (chunk.section ? ` — ${chunk.section}` : "");
    const lines = [`[${i + 1}] ${head} @ ${formatTimestamp(chunk.start)}`, chunk.text];
    if (chunk.extra) lines.push(`Slides: ${chunk.extra}`);
    return lines.join("\n");
  });
  return `${blocks.join("\n\n")}\n\nQuestion: ${question}`;
}

/** @returns {Answer} */
const refused = () => ({ text: NOT_IN_LECTURE, refused: true, citations: [] });

/**
 * @param {string} question
 * @param {AskIndex} index
 * @param {LLM} llm
 * @returns {Promise<Answer>}
 */
export async function answerQuestion(question, index, llm) {
  const q = clean(question).slice(0, 1000);
  if (!q) return refused();
  const hits = search(index, q, TOP_K);
  if (!hits.length || hits[0].score < MIN_SCORE) return refused();
  const raw = await llm.complete({
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(index.title, q, hits),
    temperature: 0.2,
  });
  const reply = String(raw ?? "").trim();
  if (!reply || /^[\s*_`"'.]*NOT_FOUND[\s*_`"'.]*$/i.test(reply)) return refused();
  const { text, citations } = parseCitations(reply, hits);
  if (!text) return refused();
  return { text, refused: false, citations };
}
