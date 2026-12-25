// OWNER: notes agent. Groq provider (OpenAI-compatible chat completions).
/** @typedef {import("../../contracts.js").LLM} LLM */
import { fetchWithTimeout, safeJson, errorForStatus, llmError, parseRetryAfter, truncate } from "./http.js";

// Same model as the Python app; listed as a Production model at console.groq.com/docs/models (Dec 2026).
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";
export const GROQ_BASE = "https://api.groq.com/openai/v1";
const P = "Groq";

/**
 * @param {{apiKey: string, model?: string, fetch?: typeof fetch, timeoutMs?: number}} cfg
 * @returns {LLM & {ping: (opts?: {signal?: AbortSignal}) => Promise<void>}}
 */
export function createGroq(cfg) {
  const model = cfg.model || GROQ_DEFAULT_MODEL;
  const fetchImpl = cfg.fetch || globalThis.fetch.bind(globalThis);
  const auth = { Authorization: `Bearer ${cfg.apiKey}` };

  return {
    name: `groq:${model}`,

    async complete(req) {
      const messages = [];
      if (req.system) messages.push({ role: "system", content: req.system });
      messages.push({ role: "user", content: req.user });
      const body = { model, messages };
      if (req.temperature != null) body.temperature = req.temperature;
      if (req.json) body.response_format = { type: "json_object" };

      const res = await fetchWithTimeout(
        fetchImpl,
        `${GROQ_BASE}/chat/completions`,
        { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) },
        { signal: /** @type {any} */ (req).signal, timeoutMs: cfg.timeoutMs, provider: P },
      );
      if (!res.ok) throw await groqError(res, model);
      const data = await safeJson(res);
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content) {
        throw llmError("Groq sent back a reply Skim couldn't read.", { status: res.status, kind: "bad_response" });
      }
      return content;
    },

    /** Cheap key check: GET the model resource (no tokens spent). */
    async ping(opts = {}) {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${GROQ_BASE}/models/${model.split("/").map(encodeURIComponent).join("/")}`,
        { method: "GET", headers: auth },
        { signal: opts.signal, timeoutMs: cfg.timeoutMs ?? 20_000, provider: P },
      );
      if (!res.ok) throw await groqError(res, model);
    },
  };
}

/**
 * Groq error body: {error:{message,type,code}}; 429s carry a retry-after header (seconds).
 * @param {Response} res
 * @param {string} model
 */
export async function groqError(res, model) {
  const body = await safeJson(res);
  const message = typeof body?.error?.message === "string" ? body.error.message : "";
  const code = body?.error?.code;
  const status = res.status;
  if (code === "invalid_api_key" || status === 401) {
    return llmError("Your Groq key was rejected — check it in Skim settings.", { status, kind: "auth" });
  }
  // json_object mode: Groq returns 400 json_validate_failed when the model emits invalid JSON.
  if (status === 400 && code === "json_validate_failed") {
    return llmError("Groq's model produced invalid JSON.", { status, kind: "bad_response" });
  }
  const retryAfter = parseRetryAfter(res.headers?.get?.("retry-after"));
  return errorForStatus({ status, provider: P, detail: message ? truncate(message, 160) : undefined, retryAfter, model });
}
