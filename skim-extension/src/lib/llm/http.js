// OWNER: notes agent. Shared HTTP plumbing for providers: timeouts, abort, error mapping.
import { LLMError } from "../../contracts.js";

export const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Parse a Retry-After header (seconds or HTTP date) into seconds.
 * @param {string|null|undefined} value
 * @param {number} [nowMs]
 * @returns {number|undefined}
 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null || value === "") return undefined;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  // Groq sometimes uses "2m30.5s"/"7.66s" style in x-ratelimit-reset-* headers.
  const dur = s.match(/^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?$/);
  if (dur && (dur[1] || dur[2] || dur[3])) {
    return (Number(dur[1] || 0) * 3600) + (Number(dur[2] || 0) * 60) + Number(dur[3] || 0);
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return Math.max(0, (t - nowMs) / 1000);
  return undefined;
}

/**
 * Make an LLMError that also carries retryAfter (seconds) for 429s.
 * @param {string} message
 * @param {{status?: number, kind?: "auth"|"quota"|"network"|"bad_response", retryAfter?: number}} info
 */
export function llmError(message, info = {}) {
  const err = new LLMError(message, { status: info.status, kind: info.kind });
  if (info.retryAfter != null && Number.isFinite(info.retryAfter)) {
    /** @type {any} */ (err).retryAfter = info.retryAfter;
  }
  return err;
}

/**
 * fetch with a timeout and an optional caller AbortSignal. Network failures become
 * LLMError{kind:"network"}; caller aborts are re-thrown as AbortError untouched.
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {{signal?: AbortSignal, timeoutMs?: number, provider: string}} opts
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeout(fetchImpl, url, init, opts) {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS, provider } = opts;
  if (signal?.aborted) throw abortError(signal);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (signal?.aborted) throw abortError(signal);
    if (timedOut) {
      throw llmError(`${provider} took too long to answer. Check your connection and try again.`, { kind: "network" });
    }
    throw llmError(`Couldn't reach ${provider}. Check your internet connection and try again.`, { kind: "network" });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** @param {AbortSignal} [signal] */
export function abortError(signal) {
  if (signal?.reason instanceof Error && signal.reason.name === "AbortError") return signal.reason;
  const e = new Error("Cancelled");
  e.name = "AbortError";
  return e;
}

/**
 * Read a response body as JSON; never throws (returns undefined on failure).
 * @param {Response} res
 */
export async function safeJson(res) {
  try {
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Generic status -> LLMError mapping shared by providers. Provider-specific cases
 * (e.g. Gemini's 400 API_KEY_INVALID) are handled before calling this.
 * @param {{status: number, provider: string, detail?: string, retryAfter?: number, model?: string}} p
 */
export function errorForStatus({ status, provider, detail, retryAfter, model }) {
  const tail = detail ? ` (${truncate(detail, 160)})` : "";
  if (status === 401 || status === 403) {
    return llmError(`Your ${provider} key was rejected — check it in Skim settings.${tail}`, { status, kind: "auth" });
  }
  if (status === 429) {
    const wait = retryAfter != null ? ` Try again in about ${Math.ceil(retryAfter)}s.` : " Wait a minute and try again.";
    return llmError(`${provider} rate limit reached (free-tier quota).${wait}`, { status, kind: "quota", retryAfter });
  }
  if (status === 404) {
    return llmError(`${provider} doesn't recognise the model "${model}". Pick another model in Skim settings.${tail}`, { status, kind: "bad_response" });
  }
  if (status === 413) {
    return llmError(`${provider} said the request was too large for your plan.${tail}`, { status, kind: "bad_response" });
  }
  if (status >= 500) {
    return llmError(`${provider} is having trouble right now (HTTP ${status}). Try again shortly.`, { status, kind: "network", retryAfter });
  }
  return llmError(`${provider} rejected the request (HTTP ${status}).${tail}`, { status, kind: "bad_response" });
}

/** @param {string} s @param {number} n */
export function truncate(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
