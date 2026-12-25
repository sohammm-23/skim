// OWNER: frames agent. Runs in the notes page (extension origin), never in the YouTube tab.
// tesseract.js loaded entirely from files bundled in the extension (MV3: no remote code):
//   ocr/worker.min.js, ocr/tesseract-core-{simd-,}lstm.wasm.js, ocr/lang/eng.traineddata.gz
// (copied by scripts/ocr-assets.mjs).
import { createWorker } from "tesseract.js";

/** @typedef {import("../../contracts.js").RawSlide} RawSlide */
/** @typedef {import("../../contracts.js").Slide} Slide */

/** Where the bundled assets live inside dist/<target>. Keep in sync with scripts/ocr-assets.mjs. */
export const OCR_DIR = "ocr";

/** Python parity: pytesseract text with all whitespace runs collapsed to single spaces. */
export function normalizeOcrText(text) {
  return String(text || "").split(/\s+/).filter(Boolean).join(" ");
}

// WebAssembly SIMD probe (same bytes as wasm-feature-detect's simd()).
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
function hasSimd() {
  try { return WebAssembly.validate(SIMD_PROBE); } catch { return false; }
}

function extUrl(path) {
  const rt = globalThis.chrome?.runtime ?? globalThis.browser?.runtime;
  return rt?.getURL ? rt.getURL(path) : new URL(path, globalThis.location?.href).href;
}

/** Browser (extension page) worker options: every path points inside the extension. */
export function browserWorkerOptions() {
  return {
    workerPath: extUrl(`${OCR_DIR}/worker.min.js`),
    workerBlobURL: false, // blob: workers would need a CSP exception
    corePath: extUrl(`${OCR_DIR}/${hasSimd() ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"}`),
    langPath: extUrl(`${OCR_DIR}/lang`),
    gzip: true,
    cacheMethod: "none", // assets are local already; don't duplicate 3MB into IndexedDB
  };
}

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";

/**
 * OCR each slide with tesseract.js, loaded from files bundled in the extension (no CDN).
 * Never throws for a single bad slide (its ocr_text is ""), only for cancel or when the
 * engine itself can't start.
 * @param {RawSlide[]} slides
 * @param {{onProgress?: (done: number, total: number) => void, signal?: AbortSignal,
 *          workers?: number, workerOptions?: object}} [opts]
 * @returns {Promise<Slide[]>}
 */
export async function ocrSlides(slides, opts = {}) {
  const { onProgress = () => {}, signal } = opts;
  const total = slides.length;
  onProgress(0, total);
  if (!total) return [];
  if (signal?.aborted) throw abortError();

  const options = opts.workerOptions ?? (isNode ? { cacheMethod: "none" } : browserWorkerOptions());
  const cores = globalThis.navigator?.hardwareConcurrency || 2;
  const n = Math.max(1, Math.min(opts.workers ?? (cores >= 4 ? 2 : 1), total));

  const workers = [];
  const onAbort = () => workers.forEach((w) => w.terminate().catch(() => {}));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (let i = 0; i < n; i++) workers.push(await createWorker("eng", 1, options));
    if (signal?.aborted) throw abortError();

    /** @type {Slide[]} */
    const out = new Array(total);
    let next = 0, done = 0;
    await Promise.all(workers.map(async (w) => {
      while (next < total) {
        const i = next++;
        if (signal?.aborted) throw abortError();
        let text = "";
        try {
          const { data } = await w.recognize(slides[i].image);
          text = normalizeOcrText(data?.text);
        } catch (e) {
          if (signal?.aborted) throw abortError();
          console.warn(`[skim] OCR failed for slide ${i}:`, e);
        }
        out[i] = { ...slides[i], ocr_text: text };
        onProgress(++done, total);
      }
    }));
    return out;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await Promise.all(workers.map((w) => w.terminate().catch(() => {})));
  }
}

function abortError() {
  return new DOMException("cancelled", "AbortError");
}
