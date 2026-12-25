// Grouping of consecutive near-identical frames — port of slide_extractor.group_slides.
import { hamming } from "./phash.js";

/**
 * @typedef {Object} Sample
 * @property {number} ts          seconds
 * @property {Uint8Array} hash    phash bits
 *
 * @typedef {Object} Group
 * @property {number} ts_start    first sample time (rounded to 0.1)
 * @property {number} ts_end      last sample time + interval (exclusive, rounded to 0.1)
 * @property {number} seconds     ts_end - ts_start
 * @property {number[]} members   indices into the samples array
 */

const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Group consecutive samples whose hash is within `threshold` of the group's FIRST frame
 * (anchor; comparing to the latest frame lets one slide drift into the next), then drop
 * groups shown for less than `minGroupSeconds`.
 * @param {Sample[]} samples   in time order
 * @param {{minGroupSeconds?: number, threshold?: number, interval?: number}} [opts]
 * @returns {Group[]}
 */
export function groupSlides(samples, { minGroupSeconds = 15, threshold = 10, interval = 10 } = {}) {
  if (!samples.length) return [];
  const groups = [];
  let cur = { start: samples[0].ts, end: samples[0].ts, members: [0] };
  let anchor = samples[0].hash;
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    if (hamming(s.hash, anchor) <= threshold) {
      cur.end = s.ts;
      cur.members.push(i);
    } else {
      groups.push(cur);
      cur = { start: s.ts, end: s.ts, members: [i] };
      anchor = s.hash;
    }
  }
  groups.push(cur);
  const out = [];
  for (const g of groups) {
    const seconds = g.end - g.start + interval;
    if (seconds < minGroupSeconds) continue;
    out.push({ ts_start: r1(g.start), ts_end: r1(g.end + interval), seconds: r1(seconds), members: g.members });
  }
  return out;
}

/** Time to grab the full-res frame for a group: its middle, like the Python pipeline. */
export function grabTime(group, duration = Infinity) {
  const t = group.ts_start + group.seconds / 2;
  return Math.max(0, Math.min(t, duration - 1));
}
