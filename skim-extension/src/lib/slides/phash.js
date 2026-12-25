// Perceptual hash — a faithful port of imagehash.phash (hash_size=16, highfreq_factor=4) and of
// the Pillow operations it relies on (RGB->L conversion, LANCZOS/BICUBIC resampling with 8-bit
// rounding between passes), so hamming thresholds tuned on the Python pipeline carry over.
// Pure: works on raw RGBA pixel arrays (ImageData.data), no DOM.

/**
 * @typedef {Object} Pixels
 * @property {Uint8ClampedArray|Uint8Array} data   RGBA, row-major
 * @property {number} width
 * @property {number} height
 */

/** Pillow's ITU-R 601-2 luma ("L" mode), fixed-point exactly as libImaging/Convert.c. */
export function toGray({ data, width, height }) {
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    out[j] = (data[i] * 19595 + data[i + 1] * 38470 + data[i + 2] * 7471 + 0x8000) >>> 16;
  }
  return out;
}

const sinc = (x) => {
  if (x === 0) return 1;
  x *= Math.PI;
  return Math.sin(x) / x;
};
const FILTERS = {
  lanczos: { support: 3, fn: (x) => (x > -3 && x < 3 ? sinc(x) * sinc(x / 3) : 0) },
  bicubic: {
    support: 2,
    fn: (x) => {
      const a = -0.5;
      x = Math.abs(x);
      if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1;
      if (x < 2) return (((x - 5) * x + 8) * x - 4) * a;
      return 0;
    },
  },
};

/** Precompute Pillow-style resampling coefficients for one axis. */
function coeffs(inSize, outSize, filter) {
  const scale = inSize / outSize;
  const fscale = Math.max(scale, 1);
  const support = filter.support * fscale;
  const ss = 1 / fscale;
  const bounds = [];
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    const k = new Float64Array(xmax);
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const w = filter.fn((x + xmin - center + 0.5) * ss);
      k[x] = w;
      ww += w;
    }
    if (ww !== 0) for (let x = 0; x < xmax; x++) k[x] /= ww;
    bounds.push({ xmin, k });
  }
  return bounds;
}

const clip8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/**
 * Resize a single 8-bit channel like Pillow (horizontal pass, round to uint8, vertical pass).
 * @param {Uint8Array} src
 * @param {number} w @param {number} h @param {number} nw @param {number} nh
 * @param {"lanczos"|"bicubic"} [kind]
 */
export function resizeChannel(src, w, h, nw, nh, kind = "lanczos") {
  const filter = FILTERS[kind];
  let cur = src;
  let cw = w;
  if (nw !== w) {
    const cx = coeffs(w, nw, filter);
    const tmp = new Uint8Array(nw * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < nw; x++) {
        const { xmin, k } = cx[x];
        let s = 0;
        for (let i = 0; i < k.length; i++) s += cur[row + xmin + i] * k[i];
        tmp[y * nw + x] = clip8(s);
      }
    }
    cur = tmp;
    cw = nw;
  }
  if (nh !== h) {
    const cy = coeffs(h, nh, filter);
    const tmp = new Uint8Array(cw * nh);
    for (let y = 0; y < nh; y++) {
      const { xmin, k } = cy[y];
      for (let x = 0; x < cw; x++) {
        let s = 0;
        for (let i = 0; i < k.length; i++) s += cur[(xmin + i) * cw + x] * k[i];
        tmp[y * cw + x] = clip8(s);
      }
    }
    cur = tmp;
  }
  return cur === src ? Uint8Array.from(src) : cur;
}

const cosCache = new Map();
/** cos table for the first `k` DCT-II coefficients of an `n`-point signal (scipy, unnormalised). */
function cosTable(n, k) {
  const key = `${n}:${k}`;
  let t = cosCache.get(key);
  if (!t) {
    t = new Float64Array(k * n);
    for (let u = 0; u < k; u++)
      for (let x = 0; x < n; x++) t[u * n + x] = 2 * Math.cos((Math.PI * u * (2 * x + 1)) / (2 * n));
    cosCache.set(key, t);
  }
  return t;
}

/**
 * imagehash.phash equivalent. Returns hashSize*hashSize bits (0/1), row-major like
 * numpy's `dct[:hs,:hs] > median`.
 * @param {Pixels} img
 * @param {number} [hashSize]
 * @returns {Uint8Array}
 */
export function phash(img, hashSize = 16) {
  const n = hashSize * 4;
  const g = resizeChannel(toGray(img), img.width, img.height, n, n, "lanczos");
  const t = cosTable(n, hashSize);
  // DCT along axis 0 (columns): A[u][x] = sum_y t[u][y] * g[y][x]
  const a = new Float64Array(hashSize * n);
  for (let u = 0; u < hashSize; u++)
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let y = 0; y < n; y++) s += t[u * n + y] * g[y * n + x];
      a[u * n + x] = s;
    }
  // then along axis 1 (rows): D[u][v] = sum_x t[v][x] * A[u][x]
  const d = new Float64Array(hashSize * hashSize);
  for (let u = 0; u < hashSize; u++)
    for (let v = 0; v < hashSize; v++) {
      let s = 0;
      for (let x = 0; x < n; x++) s += t[v * n + x] * a[u * n + x];
      d[u * hashSize + v] = s;
    }
  const sorted = Float64Array.from(d).sort();
  const m = sorted.length;
  const med = m % 2 ? sorted[(m - 1) / 2] : (sorted[m / 2 - 1] + sorted[m / 2]) / 2;
  const bits = new Uint8Array(m);
  for (let i = 0; i < m; i++) bits[i] = d[i] > med ? 1 : 0;
  return bits;
}

/** Hamming distance between two hashes (imagehash's `h1 - h2`). */
export function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

/** Hex string of a hash (same bit order as imagehash's str(hash)). */
export function toHex(bits) {
  let s = "";
  for (let i = 0; i < bits.length; i += 4)
    s += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
  return s;
}

/**
 * Talking-head filter (port of _looks_like_slide): presentation slides are dominated by one flat
 * background colour; faces/rooms/busy frames are not. Resizes to 64x64 (Pillow BICUBIC, the
 * default for Image.resize) and returns the modal-colour pixel fraction.
 * @param {Pixels} img
 * @param {number} [quantBits]  bits dropped per channel before counting (0 = exact, like Python).
 *   Storyboard thumbs are heavily JPEG-compressed, so a flat background is not one exact colour.
 */
export function backgroundDominance(img, quantBits = 0) {
  const { data, width, height } = img;
  const S = 64;
  const ch = [0, 1, 2].map((c) => {
    const p = new Uint8Array(width * height);
    for (let i = 0, j = c; i < p.length; i++, j += 4) p[i] = data[j];
    return resizeChannel(p, width, height, S, S, "bicubic");
  });
  const counts = new Map();
  let top = 0;
  for (let i = 0; i < S * S; i++) {
    const key =
      ((ch[0][i] >> quantBits) << 16) | ((ch[1][i] >> quantBits) << 8) | (ch[2][i] >> quantBits);
    const c = (counts.get(key) || 0) + 1;
    counts.set(key, c);
    if (c > top) top = c;
  }
  return top / (S * S);
}

/** @param {Pixels} img */
export function looksLikeSlide(img, minBackgroundDominance = 0.55, quantBits = 0) {
  return backgroundDominance(img, quantBits) >= minBackgroundDominance;
}
