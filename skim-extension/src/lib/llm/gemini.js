// OWNER: notes agent. Google AI Studio (Gemini API) provider via generateContent REST.
/** @typedef {import("../../contracts.js").LLM} LLM */
import { fetchWithTimeout, safeJson, errorForStatus, llmError, parseRetryAfter, truncate } from "./http.js";

// Stable Flash model with a free tier (ai.google.dev/gemini-api/docs/pricing, Dec 2026:
// "Gemini 3.8 Flash ... Free Tier: Free of charge"). 2.5 Flash is deprecated.
export const GEMINI_DEFAULT_MODEL = "gemini-3.8-flash";
export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const P = "Gemini";

/**
 * @param {{apiKey: string, model?: string, fetch?: typeof fetch, timeoutMs?: number}} cfg
 * @returns {LLM & {ping: (opts?: {signal?: AbortSignal}) => Promise<void>}}
 */
export function createGemini(cfg) {
  const model = cfg.model || GEMINI_DEFAULT_MODEL;
  const fetchImpl = cfg.fetch || globalThis.fetch.bind(globalThis);
  const headers = { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey };

  return {
    name: `gemini:${model}`,

    async complete(req) {
      const generationConfig = {};
      if (req.temperature != null) generationConfig.temperature = req.temperature;
      if (req.json) generationConfig.responseMimeType = "application/json";
      const body = {
        contents: [{ role: "user", parts: [{ text: req.user }] }],
        generationConfig,
      };
      if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };

      const res = await fetchWithTimeout(
        fetchImpl,
        `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
        { method: "POST", headers, body: JSON.stringify(body) },
        { signal: /** @type {any} */ (req).signal, timeoutMs: cfg.timeoutMs, provider: P },
      );
      if (!res.ok) throw await geminiError(res, model);
      const data = await safeJson(res);
      if (!data) throw llmError("Gemini sent back a reply Skim couldn't read.", { status: res.status, kind: "bad_response" });
      return extractText(data);
    },

    /** Cheap key check: GET the model resource (no tokens spent). */
    async ping(opts = {}) {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${GEMINI_BASE}/models/${encodeURIComponent(model)}`,
        { method: "GET", headers: { "x-goog-api-key": cfg.apiKey } },
        { signal: opts.signal, timeoutMs: cfg.timeoutMs ?? 20_000, provider: P },
      );
      if (!res.ok) throw await geminiError(res, model);
    },
  };
}

/** @param {any} data */
function extractText(data) {
  const cand = data?.candidates?.[0];
  if (!cand) {
    const why = data?.promptFeedback?.blockReason;
    throw llmError(
      why ? `Gemini refused this request (${why}).` : "Gemini returned an empty reply.",
      { kind: "bad_response" },
    );
  }
  const parts = cand.content?.parts || [];
  const text = parts.filter((p) => typeof p?.text === "string" && !p.thought).map((p) => p.text).join("");
  if (!text) {
    const why = cand.finishReason && cand.finishReason !== "STOP" ? ` (${cand.finishReason})` : "";
    throw llmError(`Gemini returned an empty reply${why}.`, { kind: "bad_response" });
  }
  return text;
}

/**
 * Gemini error body: {error:{code,message,status,details:[{@type:...ErrorInfo,reason},{@type:...RetryInfo,retryDelay:"32s"}]}}
 * Bad keys come back as 400 INVALID_ARGUMENT with reason API_KEY_INVALID.
 * @param {Response} res
 * @param {string} model
 */
export async function geminiError(res, model) {
  const body = await safeJson(res);
  const err = body?.error || {};
  const details = Array.isArray(err.details) ? err.details : [];
  const reasons = details.map((d) => d?.reason).filter(Boolean);
  const message = typeof err.message === "string" ? err.message : "";
  const status = res.status;

  if (reasons.includes("API_KEY_INVALID") || /api key (not valid|expired|invalid)/i.test(message)) {
    return llmError("Your Gemini key was rejected — check it in Skim settings.", { status, kind: "auth" });
  }
  let retryAfter = parseRetryAfter(res.headers?.get?.("retry-after"));
  if (retryAfter == null) {
    const ri = details.find((d) => typeof d?.retryDelay === "string");
    if (ri) retryAfter = parseRetryAfter(ri.retryDelay);
  }
  if (status === 403 && /not been used|is disabled|SERVICE_DISABLED/i.test(message + reasons.join(" "))) {
    return llmError(
      "Your Gemini key works but the Generative Language API isn't enabled for its project — create the key in Google AI Studio instead.",
      { status, kind: "auth" },
    );
  }
  return errorForStatus({ status, provider: P, detail: message ? truncate(message, 160) : undefined, retryAfter, model });
}
