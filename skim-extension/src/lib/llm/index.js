// OWNER: notes agent. Model providers; only module that knows provider HTTP APIs.
/** @typedef {import("../../contracts.js").LLM} LLM */
/** @typedef {import("../../contracts.js").Settings} Settings */
import { LLMError } from "../../contracts.js";
import { createGemini, GEMINI_DEFAULT_MODEL } from "./gemini.js";
import { createGroq, GROQ_DEFAULT_MODEL } from "./groq.js";

export const DEFAULT_MODELS = Object.freeze({ gemini: GEMINI_DEFAULT_MODEL, groq: GROQ_DEFAULT_MODEL });

/**
 * Providers honour an optional extra `signal` field on the complete() request object.
 * @param {Settings} settings
 * @param {{fetch?: typeof fetch, timeoutMs?: number}} [deps]   injectable for tests
 * @returns {LLM}
 */
export function createLLM(settings, deps = {}) {
  return build(settings, deps);
}

/**
 * Cheap call to check a key works (used by the options page "test key" button).
 * Hits the provider's model-metadata endpoint, so no tokens/quota are spent.
 * @param {Settings} settings
 * @param {{fetch?: typeof fetch, timeoutMs?: number, signal?: AbortSignal}} [deps]
 * @returns {Promise<{ok: true} | {ok: false, message: string}>}
 */
export async function testKey(settings, deps = {}) {
  try {
    const llm = build(settings, deps);
    await llm.ping({ signal: deps.signal });
    return { ok: true };
  } catch (e) {
    if (e instanceof LLMError) {
      // A 429 on the metadata call still proves the key is valid.
      if (e.kind === "quota") return { ok: true };
      return { ok: false, message: e.message };
    }
    return { ok: false, message: e?.message || String(e) };
  }
}

/** @param {Settings} settings @param {{fetch?: typeof fetch, timeoutMs?: number}} deps */
function build(settings, deps) {
  const provider = settings?.provider;
  const apiKey = (settings?.apiKey || "").trim();
  const label = provider === "groq" ? "Groq" : "Gemini";
  if (provider !== "gemini" && provider !== "groq") {
    throw new LLMError(`Unknown provider "${provider}". Choose Gemini or Groq in Skim settings.`, { kind: "auth" });
  }
  if (!apiKey) {
    throw new LLMError(`Add your ${label} API key in Skim settings first.`, { kind: "auth" });
  }
  const cfg = { apiKey, model: (settings.model || "").trim() || undefined, fetch: deps.fetch, timeoutMs: deps.timeoutMs };
  return provider === "groq" ? createGroq(cfg) : createGemini(cfg);
}
