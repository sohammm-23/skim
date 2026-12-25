import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { phash, hamming, toHex, backgroundDominance, looksLikeSlide } from "../src/lib/slides/phash.js";
import { groupSlides, grabTime } from "../src/lib/slides/group.js";
import {
  parseStoryboardSpec, pickLevel, sheetCount, sheetUrl, tileOf, extractSpecFromHtml,
} from "../src/lib/slides/storyboard.js";
import { ocrSlides, normalizeOcrText } from "../src/lib/slides/ocr.js";
import ocrAssets from "../scripts/ocr-assets.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "test/fixtures/slides");

// ---------------------------------------------------------------- tiny raster helpers
const W = 96, H = 64;
function canvas(bg = [255, 255, 255]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...bg, 255], i * 4);
  return { data, width: W, height: H };
}
function rect(img, x0, y0, x1, y1, c) {
  for (let y = Math.max(0, y0); y <= Math.min(img.height - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(img.width - 1, x1); x++) img.data.set([...c, 255], (y * img.width + x) * 4);
  return img;
}
function stripes(c, horizontal = false) {
  const img = canvas();
  for (let p = 0; p < (horizontal ? H : W); p += 8)
    horizontal ? rect(img, 0, p, W, p + 3, c) : rect(img, p, 0, p + 3, H, c);
  return img;
}
const RED = [255, 0, 0], BLUE = [0, 0, 255], BLACK = [0, 0, 0];
function loadRgb(name, w = 160, h = 90) {
  const rgb = fs.readFileSync(path.join(FIX, name));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) data.set([rgb[i], rgb[i + 1], rgb[i + 2], 255], j);
  return { data, width: w, height: h };
}
const samplesOf = (frames, interval = 10) => frames.map((f, i) => ({ ts: i * interval, hash: phash(f) }));

// ---------------------------------------------------------------- phash
describe("phash", () => {
  it("is bit-exact with Python imagehash.phash(hash_size=16) on real lecture thumbs", () => {
    // reference hashes computed with Pillow 11.3 + imagehash 4.3.2 on the same 160x90 RGB pixels
    expect(toHex(phash(loadRgb("slide00_160x90.rgb")))).toBe(
      "d52a2a55552a2bd05abd5dda2aa55d5576aa2a55556a2aad295554ab2a1555bd");
    expect(toHex(phash(loadRgb("slide03_160x90.rgb")))).toBe(
      "f56a2ad5540a18d70be95d3a2a9d573b2e435a3d6d505ea22ad551aa2b9575a2");
  });

  it("is stable: identical input -> identical hash; tiny noise -> tiny distance", () => {
    const a = loadRgb("slide03_160x90.rgb");
    expect(hamming(phash(a), phash(a))).toBe(0);
    const noisy = { ...a, data: a.data.map((v, i) => (i % 4 === 3 ? v : Math.max(0, Math.min(255, v + ((i * 7919) % 7) - 3)))) };
    expect(hamming(phash(a), phash(noisy))).toBeLessThanOrEqual(6);
    expect(phash(a).length).toBe(256);
  });

  it("separates structurally different frames", () => {
    expect(hamming(phash(stripes(RED)), phash(stripes(BLUE, true)))).toBeGreaterThan(10);
    expect(hamming(phash(loadRgb("slide00_160x90.rgb")), phash(loadRgb("slide03_160x90.rgb")))).toBeGreaterThan(10);
  });
});

// ---------------------------------------------------------------- grouping (ports of tests/test_slide_extractor.py)
describe("groupSlides", () => {
  const frames = [
    ...Array(5).fill(stripes(RED)),        // A: 0-40s
    ...Array(12).fill(stripes(BLUE, true)), // B: 50-160s
    ...Array(3).fill(stripes(RED)),        // A again: 170-190s
  ];
  const samples = samplesOf(frames);

  it("groups then drops short groups", () => {
    const g = groupSlides(samples, { minGroupSeconds: 40, threshold: 6, interval: 10 });
    expect(g.map((x) => x.ts_start)).toEqual([0, 50]);
    expect(g.map((x) => x.seconds)).toEqual([50, 120]);
    expect(g.map((x) => x.ts_end)).toEqual([50, 170]);
    expect(g[1].members).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

    const all = groupSlides(samples, { minGroupSeconds: 15, threshold: 6, interval: 10 });
    expect(all).toHaveLength(3);
    expect(all[2].seconds).toBe(30);

    const strict = groupSlides(samples, { minGroupSeconds: 110, threshold: 6, interval: 10 });
    expect(strict.map((x) => x.seconds)).toEqual([120]);
  });

  it("a single short sample yields nothing; empty input yields nothing", () => {
    expect(groupSlides(samplesOf([stripes(RED)]), { minGroupSeconds: 15 })).toEqual([]);
    expect(groupSlides([])).toEqual([]);
  });

  it("splits different slides (Python drift regression fixture)", () => {
    const half = rect(canvas(), 0, 0, W / 2, H, BLACK);
    const g = groupSlides(samplesOf([stripes(BLACK), stripes(BLACK), half, half]),
      { minGroupSeconds: 20, threshold: 6, interval: 10 });
    expect(g.map((x) => x.ts_start)).toEqual([0, 20]);
  });

  it("anchors to the group's first frame: slow drift cannot chain into one group", () => {
    // each frame flips 4 new bits: neighbours are 4 apart, but frame k is 4k from frame 0
    const hashes = [];
    let cur = new Uint8Array(256);
    for (let k = 0; k < 8; k++) {
      hashes.push(cur);
      cur = Uint8Array.from(cur);
      for (let b = 0; b < 4; b++) cur[k * 4 + b] ^= 1;
    }
    const samples = hashes.map((hash, i) => ({ ts: i * 10, hash }));
    const g = groupSlides(samples, { minGroupSeconds: 0, threshold: 10, interval: 10 });
    // 0..2 within 10 of frame0 (dist 0,4,8); frame3 is 12 away -> new anchor, etc.
    expect(g.map((x) => x.members)).toEqual([[0, 1, 2], [3, 4, 5], [6, 7]]);
    // a "compare with previous frame" implementation would have produced one group
    expect(g.length).toBeGreaterThan(1);
  });

  it("matches Python rounding and grab time (group middle)", () => {
    const s = [{ ts: 12.345, hash: new Uint8Array(256) }, { ts: 22.345, hash: new Uint8Array(256) }];
    const [g] = groupSlides(s, { interval: 10 });
    expect(g).toMatchObject({ ts_start: 12.3, ts_end: 32.3, seconds: 20 });
    expect(grabTime({ ts_start: 40, seconds: 40 }, 1000)).toBe(60);
    expect(grabTime({ ts_start: 1870, seconds: 20 }, 1883.7)).toBeCloseTo(1880, 5);
  });
});

// ---------------------------------------------------------------- talking-head filter
describe("talking-head filter", () => {
  it("exact-colour mode matches Python _looks_like_slide on the Python test images", () => {
    const busy = canvas([0, 0, 0]);
    for (let x = 0; x < W; x++)
      for (let y = 0; y < H; y += 2) busy.data.set([(x * 17) % 251, (y * 31) % 249, (x * y) % 253, 255], (y * W + x) * 4);
    const flat = canvas([255, 250, 250]); // "snow"
    const slidey = rect(canvas(), 0, 29, W, 31, BLACK);
    expect(looksLikeSlide(busy)).toBe(false);
    expect(looksLikeSlide(flat)).toBe(true);
    expect(looksLikeSlide(slidey)).toBe(true);
    // Python computed 0.4619 for this thumb (exact colours)
    expect(backgroundDominance(loadRgb("slide03_160x90.rgb"))).toBeCloseTo(0.4619140625, 6);
  });

  it("quantised mode (used on JPEG storyboard thumbs) keeps slides, drops a face", () => {
    for (const f of ["slide00_160x90.rgb", "slide03_160x90.rgb"])
      expect(looksLikeSlide(loadRgb(f), 0.55, 4)).toBe(true);
    expect(looksLikeSlide(loadRgb("face_160x90.rgb"), 0.55, 4)).toBe(false);
  });
});

// ---------------------------------------------------------------- storyboard spec
const SPEC = "https://i.ytimg.com/sb/0Rwb4Xmlcwc/storyboard3_L$L/$N.jpg?sqp=-oaymwENSDfyq4qpAwVwAcABBqLzl_8DBgjEj8a3Bg==|48#27#100#10#10#0#default#rs$AOn4CLBtPh-INJBG1tnevbHtJS5_FO-sKA|80#45#190#10#10#10000#M$M#rs$AOn4CLCBE3DGZnuNrEjy01JNayOp4NY1Cw|160#90#190#5#5#10000#M$M#rs$AOn4CLApr_KwWYNy0jXY_cVhlIsmStRuDg|320#180#190#3#3#10000#M$M#rs$AOn4CLD_8fnj_PecjG3raUecX42KZ8P1lA";

describe("storyboard", () => {
  const levels = parseStoryboardSpec(SPEC, 1883.68);
  it("parses every level", () => {
    expect(levels.map((l) => [l.level, l.width, l.height, l.count, l.cols, l.rows, l.interval])).toEqual([
      [0, 48, 27, 100, 10, 10, 1883.68 / 100],
      [1, 80, 45, 190, 10, 10, 10],
      [2, 160, 90, 190, 5, 5, 10],
      [3, 320, 180, 190, 3, 3, 10],
    ]);
  });
  it("picks the 160px level (what Python hashed) and builds sheet URLs", () => {
    const lv = pickLevel(levels);
    expect(lv.level).toBe(2);
    expect(sheetCount(lv)).toBe(8);
    expect(sheetUrl(lv, 3)).toBe(
      "https://i.ytimg.com/sb/0Rwb4Xmlcwc/storyboard3_L2/M3.jpg?sqp=-oaymwENSDfyq4qpAwVwAcABBqLzl_8DBgjEj8a3Bg==&sigh=rs%24AOn4CLApr_KwWYNy0jXY_cVhlIsmStRuDg");
    expect(tileOf(lv, 0)).toEqual({ sheet: 0, x: 0, y: 0, w: 160, h: 90, ts: 0 });
    expect(tileOf(lv, 31)).toEqual({ sheet: 1, x: 160, y: 90, w: 160, h: 90, ts: 310 });
  });
  it("falls back to the widest level when none is >=160px; rejects junk", () => {
    expect(pickLevel(levels.slice(0, 2)).level).toBe(1);
    expect(pickLevel([])).toBe(null);
    expect(parseStoryboardSpec("")).toEqual([]);
    expect(parseStoryboardSpec("javascript:alert(1)|1#1#1#1#1#1#a#b")).toEqual([]);
  });
  it("extracts the spec from watch-page HTML (JSON-escaped)", () => {
    const html = `<script>var ytInitialPlayerResponse = {"storyboards":{"playerStoryboardSpecRenderer":{"spec":${JSON.stringify(SPEC)},"recommendedLevel":3}}};</script>`;
    expect(extractSpecFromHtml(html)).toBe(SPEC);
    expect(extractSpecFromHtml(`{"playerStoryboardSpecRenderer":{"spec":"https://x\\u0026y"}}`)).toBe("https://x&y");
    expect(extractSpecFromHtml("<html></html>")).toBe(null);
  });
});

// ---------------------------------------------------------------- OCR
describe("ocr", () => {
  it("normalises whitespace like the Python pipeline", () => {
    expect(normalizeOcrText("  a\n\nb \t c ")).toBe("a b c");
    expect(normalizeOcrText(undefined)).toBe("");
  });

  it("every bundled OCR asset exists in node_modules", () => {
    for (const [from, to] of ocrAssets) {
      expect(fs.existsSync(path.join(ROOT, from)), from).toBe(true);
      expect(to.startsWith("ocr/")).toBe(true);
    }
  });

  it("reads a real lecture slide (tesseract.js, local English model, no network)", async () => {
    const jpg = fs.readFileSync(path.join(FIX, "slide00.jpg"));
    const slide = { index: 0, ts_start: 40, ts_end: 80, image: `data:image/jpeg;base64,${jpg.toString("base64")}` };
    const progress = [];
    const [out] = await ocrSlides([slide], {
      workers: 1,
      onProgress: (d, t) => progress.push([d, t]),
      workerOptions: { langPath: path.join(ROOT, "node_modules/@tesseract.js-data/eng/4.0.0_best_int"), gzip: true, cacheMethod: "none" },
    });
    expect(out).toMatchObject({ index: 0, ts_start: 40, ts_end: 80, image: slide.image });
    const text = out.ocr_text.toLowerCase();
    // Python/tesseract on this slide: "... Backend from first on Principles ..."
    expect(text).toContain("backend from first");
    expect(progress.at(-1)).toEqual([1, 1]);
  }, 120_000);

  it("returns [] for no slides and honours an aborted signal", async () => {
    expect(await ocrSlides([])).toEqual([]);
    const ac = new AbortController();
    ac.abort();
    await expect(ocrSlides([{ index: 0, ts_start: 0, ts_end: 1, image: "data:," }], { signal: ac.signal }))
      .rejects.toThrow(/cancel/);
  });
});

// ---------------------------------------------------------------- grab budgets
import { grabBudget } from "../src/lib/slides/budget.js";
describe("grabBudget", () => {
  it("scales with slide count, clamped to 1..6 minutes", () => {
    expect(grabBudget(1).totalMs).toBe(60000);
    expect(grabBudget(34).totalMs).toBe(34 * 4000 + 30000);
    expect(grabBudget(500).totalMs).toBe(6 * 60000);
    expect(grabBudget(34).perSlideMs).toBeGreaterThanOrEqual(12000);
  });
});
