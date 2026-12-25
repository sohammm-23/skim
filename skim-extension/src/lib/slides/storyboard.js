// YouTube storyboard (seek-preview sprite sheets) spec parsing. Pure.
//
// spec = "<baseUrl with $L and $N>|<level0>|<level1>|..."
// level = "width#height#count#cols#rows#intervalMs#name#sigh"
//   name may contain "$M" (sheet index); sigh is appended as &sigh=...
// e.g. https://i.ytimg.com/sb/ID/storyboard3_L$L/$N.jpg?sqp=...|48#27#100#10#10#0#default#rs$A..|160#90#190#5#5#10000#M$M#rs$A..

/**
 * @typedef {Object} StoryboardLevel
 * @property {number} level        index used for $L
 * @property {number} width        thumb width (px)
 * @property {number} height       thumb height (px)
 * @property {number} count        total thumbs
 * @property {number} cols
 * @property {number} rows
 * @property {number} interval     seconds between thumbs
 * @property {string} name
 * @property {string} sigh
 * @property {string} base
 */

/**
 * @param {string} spec
 * @param {number} [duration]  seconds; used when a level has interval 0
 * @returns {StoryboardLevel[]}
 */
export function parseStoryboardSpec(spec, duration = 0) {
  if (!spec || typeof spec !== "string") return [];
  const [base, ...parts] = spec.split("|");
  if (!base.startsWith("https://")) return [];
  const levels = [];
  parts.forEach((p, level) => {
    const f = p.split("#");
    if (f.length < 8) return;
    const [width, height, count, cols, rows, ms] = f.slice(0, 6).map(Number);
    if (![width, height, count, cols, rows].every((n) => n > 0)) return;
    let interval = ms / 1000;
    if (!(interval > 0)) interval = duration > 0 ? duration / count : 0;
    if (!(interval > 0)) return;
    levels.push({ level, width, height, count, cols, rows, interval, name: f[6], sigh: f.slice(7).join("#"), base });
  });
  return levels;
}

/**
 * Pick the level used for hashing: the smallest one at least `minWidth` wide (the Python pipeline
 * hashed 160px thumbs), falling back to the widest. Prefer the finest interval among equals.
 * @param {StoryboardLevel[]} levels
 */
export function pickLevel(levels, minWidth = 160) {
  if (!levels.length) return null;
  const ok = levels.filter((l) => l.width >= minWidth);
  if (ok.length) return ok.sort((a, b) => a.width - b.width || a.interval - b.interval)[0];
  return [...levels].sort((a, b) => b.width - a.width)[0];
}

/** Number of sprite sheets for a level. */
export const sheetCount = (lv) => Math.ceil(lv.count / (lv.cols * lv.rows));

/** URL of sheet `m` of a level. */
export function sheetUrl(lv, m) {
  const name = lv.name.replace("$M", String(m));
  let url = lv.base.replace("$L", String(lv.level)).replace("$N", name);
  if (lv.sigh) url += (url.includes("?") ? "&" : "?") + "sigh=" + encodeURIComponent(lv.sigh);
  return url;
}

/**
 * Where thumb `i` lives and when it was taken.
 * @returns {{sheet:number, x:number, y:number, w:number, h:number, ts:number}}
 */
export function tileOf(lv, i) {
  const per = lv.cols * lv.rows;
  const k = i % per;
  return {
    sheet: Math.floor(i / per),
    x: (k % lv.cols) * lv.width,
    y: Math.floor(k / lv.cols) * lv.height,
    w: lv.width,
    h: lv.height,
    ts: i * lv.interval,
  };
}

/**
 * Pull the storyboard spec out of a watch page's HTML (or an inline script's text).
 * @param {string} html
 * @returns {string|null}
 */
export function extractSpecFromHtml(html) {
  const m = /"playerStoryboardSpecRenderer"\s*:\s*\{\s*"spec"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(html || "");
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return null;
  }
}
