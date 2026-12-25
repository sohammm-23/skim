// Time budgets for the full-res grab pass (ad playback is not counted against them).

/**
 * @param {number} groups  number of slides to grab
 * @returns {{perSlideMs: number, totalMs: number}}
 *   perSlideMs: one slide may take this long (three seek targets + retries)
 *   totalMs:    the whole pass; ~4s per slide on average plus slack, between 1 and 6 minutes
 */
export function grabBudget(groups) {
  const perSlideMs = 25000;
  const totalMs = Math.min(6 * 60000, Math.max(60000, groups * 4000 + 30000));
  return { perSlideMs, totalMs };
}
