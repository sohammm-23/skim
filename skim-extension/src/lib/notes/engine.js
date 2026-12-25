// OWNER: notes agent. Pure logic + LLM calls; no chrome.* APIs.
// Port of src/components/notes_engine.py (keep constants/prompts in sync).
/** @typedef {import("../../contracts.js").Transcript} Transcript */
/** @typedef {import("../../contracts.js").Segment} Segment */
/** @typedef {import("../../contracts.js").Slide} Slide */
/** @typedef {import("../../contracts.js").Notes} Notes */
/** @typedef {import("../../contracts.js").Section} Section */
/** @typedef {import("../../contracts.js").Master} Master */
/** @typedef {import("../../contracts.js").LLM} LLM */
import { LLMError } from "../../contracts.js";

export const TARGET_CHARS = 7000; // ~1700 tokens of transcript per block
export const SCAN_WINDOW = 2400; // look for the best cut inside +/- this window
export const MIN_BLOCK_CHARS = 500;
export const TEMPERATURE = 0.2;
export const STRICT_SUFFIX = " Return ONLY valid JSON. No prose, no fences.";

export const SECTION_SYSTEM = `You write study notes from a lecture transcript chunk.
Return ONLY a JSON object, no markdown fences, with this shape:
{"title": "short section title", "tldr": "2 sentence overview",
 "points": ["substantive bullet points, 6-12, teaching voice not transcript voice"],
 "key_terms": [{"term": "...", "definition": "..."}],
 "callouts": [{"type": "definition|important|misconception|example", "text": "..."}],
 "qa": [{"q": "...", "a": "..."}],
 "diagram_captions": [{"slide": <int index>, "caption": "1-2 sentences explaining this diagram in the context of this section"}]}
Rules: clean up speech noise; fix obvious transcription misses; explain properly
instead of paraphrasing; omit filler; max 4 qa; only real content.
Shown slides are given as "SLIDES:" lines (index | text) — add a caption for
each so the reader understands what the visual shows.`;

export const MASTER_SYSTEM = `You merge lecture section summaries into a master notes
header. Return ONLY JSON:
{"intro": "2-3 sentences on what the lecture covers",
 "agenda": ["section titles"],
 "recap": ["5-8 key takeaways across the whole lecture"],
 "misconceptions": ["common misconceptions corrected by the lecture"],
 "glossary": [{"term": "...", "definition": "..."}],
 "concepts": [{"name": "concept name for a standalone wiki note", "oneliner": "one-line definition"}]}
Use glossary only for recurring/important terms (max 12).`;

const CALLOUT_TYPES = new Set(["definition", "important", "misconception", "example"]);

/**
 * @typedef {Object} Block
 * @property {number} i_start
 * @property {number} i_end
 * @property {number} ts_start
 * @property {number} ts_end
 * @property {string} text
 */

// ---------------------------------------------------------------- helpers (pure)

/**
 * Cut transcript into blocks near targetChars, snapping each cut to the largest
 * speech gap inside a +/- scan window (no LLM calls). Mirrors split_blocks().
 * @param {Segment[]} segments
 * @param {{targetChars?: number, scanWindow?: number, minChars?: number}} [o]
 * @returns {Block[]}
 */
export function splitBlocks(segments, o = {}) {
  const targetChars = o.targetChars ?? TARGET_CHARS;
  const scanWindow = o.scanWindow ?? SCAN_WINDOW;
  const minChars = o.minChars ?? MIN_BLOCK_CHARS;
  if (!segments || !segments.length) return [];
  const texts = segments.map((s) => String(s.text ?? "").trim());
  const n = segments.length;
  /** @type {Block[]} */
  const blocks = [];
  let start = 0;
  while (start < n) {
    let acc = 0;
    let i = start;
    while (i < n && acc < targetChars) {
      acc += texts[i].length + 1;
      i += 1;
    }
    let end;
    if (i >= n) {
      end = n;
    } else {
      const lo = Math.max(start + 1, acc > targetChars ? Math.floor((start + i) / 2) : i);
      const hi = Math.min(n, i + Math.max(0, Math.floor(scanWindow / 200)));
      let bestI = i;
      let bestGap = -1;
      for (let j = lo; j < hi; j++) {
        const gap = segments[j].start - segments[j - 1].end;
        if (gap > bestGap) {
          bestGap = gap;
          bestI = j;
        }
      }
      end = bestI;
    }
    const blockText = texts.slice(start, end).filter(Boolean).join(" ");
    if (blockText.length < minChars && blocks.length) {
      const previous = blocks[blocks.length - 1];
      previous.i_end = end;
      previous.ts_end = segments[end - 1].end;
      // Python joins the raw (unstripped) segment texts here; keep parity.
      previous.text = segments.slice(previous.i_start, end).map((k) => k.text ?? "").join(" ");
    } else {
      blocks.push({
        i_start: start,
        i_end: end,
        ts_start: segments[start].start,
        ts_end: segments[end - 1].end,
        text: blockText,
      });
    }
    start = end;
  }
  return blocks;
}

/**
 * Slides whose time range overlaps the block, sorted by ts_start. Mirrors slides_for_block().
 * @template {{ts_start:number, ts_end:number}} S
 * @param {S[]} slides
 * @param {{ts_start:number, ts_end:number}} block
 * @returns {S[]}
 */
export function slidesForBlock(slides, block) {
  if (!slides || !slides.length) return [];
  return slides
    .filter((s) => Math.min(s.ts_end, block.ts_end) - Math.max(s.ts_start, block.ts_start) > 0)
    .sort((a, b) => a.ts_start - b.ts_start);
}

/**
 * Strip markdown fences / find the outermost JSON object. Mirrors extract_json().
 * Throws SyntaxError-ish Error on failure.
 * @param {string} text
 * @returns {any}
 */
export function extractJson(text) {
  text = String(text ?? "").trim();
  if (text.includes("```")) {
    for (let part of text.split("```")) {
      part = part.trim();
      if (part.startsWith("json")) part = part.slice(4);
      if (part.startsWith("{")) {
        text = part;
        break;
      }
    }
  }
  const start = text.indexOf("{");
  if (start === -1) throw new Error("no JSON object found");
  let depth = 0;
  for (let idx = start; idx < text.length; idx++) {
    const ch = text[idx];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(text.slice(start, idx + 1));
    }
  }
  throw new Error("unbalanced JSON");
}

/** @param {number} x */
const round1 = (x) => Math.round(Number(x) * 10) / 10;

const str = (v) => (v == null ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));

/** @param {any} v @returns {any[]} */
const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);

/** @param {any} v */
const strList = (v) => arr(v).map(str).filter((s) => s.trim() !== "");

/** @param {any} v @returns {{term:string, definition:string}[]} */
function termList(v) {
  return arr(v)
    .filter((k) => k && typeof k === "object" && (k.term ?? "") !== "")
    .map((k) => ({ term: str(k.term), definition: str(k.definition) }));
}

/** @param {any} v */
function calloutList(v) {
  return arr(v)
    .filter((c) => c && typeof c === "object" && str(c.text).trim())
    .map((c) => {
      const t = str(c.type).toLowerCase().trim();
      return { type: /** @type {any} */ (CALLOUT_TYPES.has(t) ? t : "important"), text: str(c.text) };
    });
}

/** @param {any} v */
function qaList(v) {
  return arr(v)
    .filter((x) => x && typeof x === "object" && str(x.q).trim())
    .map((x) => ({ q: str(x.q), a: str(x.a) }));
}

/** @param {Block} block @param {Slide[]} slides @param {number} [slideOffset] */
export function sectionUserPrompt(block, slides, slideOffset = 0) {
  const slideLines =
    slides.map((s) => `${slideOffset + s.index} | ${String(s.ocr_text ?? "").slice(0, 300)}`).join("\n") ||
    "(no slides in this section)";
  return `TRANSCRIPT CHUNK:\n${block.text}\n\nSLIDES:\n${slideLines}`;
}

/** @param {Section[]} sections */
export function masterUserPrompt(sections) {
  const summaries = sections
    .map((s) => `### ${s.title}\nTL;DR: ${s.tldr}\nTerms: ` + (s.key_terms || []).map((k) => k.term).join(", "))
    .join("\n");
  return `SECTION SUMMARIES:\n${summaries}`;
}

/**
 * Map model JSON -> Section (defaults for missing fields; captions mapped back to slides).
 * @param {any} data
 * @param {Block} block
 * @param {Slide[]} slides
 * @returns {Section}
 */
export function buildSection(data, block, slides) {
  data = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  /** @type {Map<number, string>} */
  const captions = new Map();
  for (const c of arr(data.diagram_captions)) {
    if (c && typeof c === "object" && c.slide != null && Number.isFinite(Number(c.slide))) {
      captions.set(Number(c.slide), str(c.caption));
    }
  }
  return {
    title: str(data.title ?? `Part ${block.i_start + 1}`) || `Part ${block.i_start + 1}`,
    tldr: str(data.tldr ?? ""),
    ts_start: round1(block.ts_start),
    ts_end: round1(block.ts_end),
    points: strList(data.points),
    key_terms: termList(data.key_terms),
    callouts: calloutList(data.callouts),
    qa: qaList(data.qa),
    images: imagesFor(slides, captions),
  };
}

/** @param {Slide[]} slides @param {Map<number,string>} [captions] */
function imagesFor(slides, captions = new Map()) {
  return slides.map((s) => ({
    image: s.image,
    ts_start: s.ts_start,
    ts_end: s.ts_end,
    ocr_text: s.ocr_text ?? "",
    caption: captions.get(Number(s.index)) ?? "",
  }));
}

/**
 * Deterministic section used when the model call fails for a block (non-auth).
 * @param {Block} block
 * @param {Slide[]} slides
 * @param {number} n 1-based block number
 * @returns {Section}
 */
export function fallbackSection(block, slides, n) {
  return {
    title: `Part ${n}`,
    tldr: "Skim couldn't summarise this part, so here are excerpts from the transcript.",
    ts_start: round1(block.ts_start),
    ts_end: round1(block.ts_end),
    points: excerptPoints(block.text),
    key_terms: [],
    callouts: [],
    qa: [],
    images: imagesFor(slides),
  };
}

/**
 * Split text into ≤ maxPoints readable excerpts covering the whole block.
 * Uses sentence boundaries when present, else ~35-word chunks (auto captions lack punctuation).
 * @param {string} text
 * @param {number} [maxPoints]
 * @param {number} [maxLen]
 */
export function excerptPoints(text, maxPoints = 8, maxLen = 320) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  let units = clean.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) || [];
  if (units.length < 3) {
    const words = clean.split(" ");
    units = [];
    for (let i = 0; i < words.length; i += 35) units.push(words.slice(i, i + 35).join(" "));
  }
  const per = Math.ceil(units.length / maxPoints);
  const out = [];
  for (let i = 0; i < units.length; i += per) {
    let p = units.slice(i, i + per).join(" ");
    if (p.length > maxLen) p = p.slice(0, maxLen).replace(/\s+\S*$/, "") + "…";
    out.push(p);
  }
  return out;
}

/**
 * @param {any} data
 * @param {Section[]} sections
 * @returns {Master}
 */
export function buildMaster(data, sections) {
  data = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  return {
    intro: str(data.intro ?? ""),
    agenda: data.agenda == null ? sections.map((s) => s.title) : strList(data.agenda),
    recap: strList(data.recap),
    misconceptions: strList(data.misconceptions),
    glossary: termList(data.glossary),
    concepts: arr(data.concepts)
      .filter((c) => c && typeof c === "object" && str(c.name).trim())
      .map((c) => ({ name: str(c.name), oneliner: str(c.oneliner) })),
  };
}

// ---------------------------------------------------------------- LLM plumbing

/** @param {AbortSignal} [signal] */
function abortError(signal) {
  if (signal?.reason instanceof Error && signal.reason.name === "AbortError") return signal.reason;
  const e = new Error("Cancelled");
  e.name = "AbortError";
  return e;
}

/** @param {AbortSignal} [signal] */
function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

/**
 * Abortable sleep.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(undefined);
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** @param {any} e */
const isAbort = (e) => e?.name === "AbortError";

/** @param {any} e */
function isRetryable(e) {
  if (!(e instanceof LLMError)) return false;
  if (e.kind === "quota" || e.kind === "network") return true;
  return typeof e.status === "number" && e.status >= 500;
}

/**
 * @typedef {Object} CallOpts
 * @property {AbortSignal} [signal]
 * @property {(ms:number, signal?:AbortSignal)=>Promise<void>} sleep
 * @property {number} maxAttempts
 * @property {number} baseDelayMs
 * @property {number} maxDelayMs
 * @property {(info:{attempt:number, delayMs:number, error:any})=>void} [onRetry]
 */

/**
 * llm.complete with HTTP-level retries: 429/5xx/network, honouring Retry-After, else exponential backoff.
 * @param {LLM} llm
 * @param {{system:string, user:string, json?:boolean, temperature?:number}} req
 * @param {CallOpts} o
 */
export async function completeWithRetry(llm, req, o) {
  for (let attempt = 1; ; attempt++) {
    throwIfAborted(o.signal);
    try {
      return await raceAbort(llm.complete({ ...req, signal: o.signal }), o.signal);
    } catch (e) {
      if (isAbort(e) || o.signal?.aborted) throw abortError(o.signal);
      if (!isRetryable(e) || attempt >= o.maxAttempts) throw e;
      const ra = /** @type {any} */ (e).retryAfter;
      let delayMs = typeof ra === "number" && ra >= 0 ? Math.ceil(ra * 1000) + 250 : o.baseDelayMs * 2 ** (attempt - 1);
      // A retry-after far beyond our cap usually means a daily quota: don't stall the run.
      if (delayMs > o.maxDelayMs * 2) throw e;
      delayMs = Math.min(delayMs, o.maxDelayMs);
      o.onRetry?.({ attempt, delayMs, error: e });
      await o.sleep(delayMs, o.signal);
    }
  }
}

/**
 * @template T
 * @param {Promise<T>} p
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
function raceAbort(p, signal) {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

/**
 * LLM call -> parsed JSON, one strict retry on parse failure. Mirrors ask_llm_json().
 * @param {LLM} llm
 * @param {string} system
 * @param {string} user
 * @param {CallOpts} o
 */
export async function askLLMJson(llm, system, user, o) {
  let lastErr;
  for (const strictness of ["", STRICT_SUFFIX]) {
    let content;
    try {
      content = await completeWithRetry(
        llm,
        { system: system + strictness, user, json: true, temperature: TEMPERATURE },
        o,
      );
    } catch (e) {
      // Groq json_object mode reports model-side invalid JSON as HTTP 400 bad_response:
      // treat it like a parse failure (strict retry once), everything else propagates.
      if (e instanceof LLMError && e.kind === "bad_response" && e.status === 400 && strictness === "") {
        lastErr = e;
        continue;
      }
      throw e;
    }
    try {
      const parsed = extractJson(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      lastErr = new Error("JSON was not an object");
    } catch (e) {
      lastErr = e;
    }
  }
  throw new LLMError(`The model did not return JSON: ${lastErr?.message ?? lastErr}`, { kind: "bad_response" });
}

// ---------------------------------------------------------------- main

/**
 * @typedef {Object} GenerateOpts
 * @property {(done: number, total: number, label: string) => void} [onProgress]
 * @property {AbortSignal} [signal]
 * @property {number} [concurrency]   parallel section calls (default 2)
 * @property {number} [maxAttempts]   HTTP attempts per call incl. the first (default 4)
 * @property {number} [baseDelayMs]   backoff base when no Retry-After (default 2000)
 * @property {number} [maxDelayMs]    cap on a single wait (default 60000)
 * @property {(ms:number, signal?:AbortSignal)=>Promise<void>} [sleep]  injectable for tests
 * @property {() => Date} [now]
 * @property {{targetChars?: number, scanWindow?: number, minChars?: number}} [split]  test hook
 * @property {(info:{label:string, attempt:number, delayMs:number, error:any})=>void} [onRetry]
 */

/**
 * Port of src/components/notes_engine.py: split blocks -> one call per block -> master merge.
 * Only auth failures (LLMError kind "auth") and cancellation reject; other per-section
 * failures yield a deterministic fallback section.
 * @param {Transcript} transcript
 * @param {Slide[]} slides
 * @param {LLM} llm
 * @param {GenerateOpts | ((done:number,total:number,label:string)=>void)} [opts]
 * @returns {Promise<Notes>}
 */
export async function generateNotes(transcript, slides, llm, opts = {}) {
  if (typeof opts === "function") opts = { onProgress: opts };
  const outer = opts.signal;
  throwIfAborted(outer);

  // Internal controller so an auth failure in one worker stops the others.
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort(outer?.reason);
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  const signal = ctrl.signal;

  /** @type {CallOpts} */
  const base = {
    signal,
    sleep: opts.sleep ?? defaultSleep,
    maxAttempts: opts.maxAttempts ?? 4,
    baseDelayMs: opts.baseDelayMs ?? 2000,
    maxDelayMs: opts.maxDelayMs ?? 60_000,
  };
  const progress = (done, total, label) => {
    try { opts.onProgress?.(done, total, label); } catch { /* UI errors never break the run */ }
  };

  try {
    const segments = transcript?.segments || [];
    const blocks = splitBlocks(segments, opts.split);
    const allSlides = slides || [];
    const total = blocks.length + 1;
    let done = 0;
    progress(0, total, blocks.length ? `Writing notes for ${blocks.length} section(s)` : "Nothing to summarise");

    /** @type {Section[]} */
    const sections = new Array(blocks.length);
    /** @type {any} */
    let fatal = null;
    let next = 0;
    const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 2));

    const worker = async () => {
      while (!fatal && !signal.aborted && next < blocks.length) {
        const k = next++;
        const block = blocks[k];
        const blockSlides = slidesForBlock(allSlides, block);
        const label = `Section ${k + 1}/${blocks.length}`;
        let section;
        try {
          const data = await askLLMJson(llm, SECTION_SYSTEM, sectionUserPrompt(block, blockSlides, 0), {
            ...base,
            onRetry: (i) => {
              opts.onRetry?.({ label, ...i });
              progress(done, total, `${label}: rate-limited, retrying in ${Math.ceil(i.delayMs / 1000)}s`);
            },
          });
          section = buildSection(data, block, blockSlides);
        } catch (e) {
          if (isAbort(e) || signal.aborted) return;
          if (e instanceof LLMError && e.kind === "auth") {
            fatal = e;
            ctrl.abort();
            return;
          }
          section = fallbackSection(block, blockSlides, k + 1);
        }
        sections[k] = section;
        done += 1;
        progress(done, total, `${label}: ${section.title}`);
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, blocks.length || 1) }, worker));
    if (fatal) throw fatal;
    throwIfAborted(outer);
    throwIfAborted(signal);

    progress(done, total, "Merging into master notes");
    /** @type {Master} */
    let master;
    if (!sections.length) {
      master = buildMaster({}, sections);
    } else {
      try {
        const data = await askLLMJson(llm, MASTER_SYSTEM, masterUserPrompt(sections), {
          ...base,
          onRetry: (i) => {
            opts.onRetry?.({ label: "master", ...i });
            progress(done, total, `Merging: rate-limited, retrying in ${Math.ceil(i.delayMs / 1000)}s`);
          },
        });
        master = buildMaster(data, sections);
      } catch (e) {
        if (isAbort(e) || signal.aborted) throw abortError(outer);
        if (e instanceof LLMError && e.kind === "auth") throw e;
        master = buildMaster({}, sections);
      }
    }
    done += 1;
    progress(done, total, "Done");

    const videoId = transcript?.videoId ?? "";
    return {
      generated_at: (opts.now ? opts.now() : new Date()).toISOString().replace(/\.\d{3}Z$/, "Z"),
      duration: transcript?.duration,
      sections,
      master,
      source: { videoId, title: transcript?.title ?? "", url: `https://www.youtube.com/watch?v=${videoId}` },
    };
  } finally {
    outer?.removeEventListener("abort", onOuterAbort);
  }
}
