import { describe, it, expect } from "vitest";
import { LLMError } from "../src/contracts.js";
import { createLLM, testKey, DEFAULT_MODELS } from "../src/lib/llm/index.js";
import { parseRetryAfter } from "../src/lib/llm/http.js";

/** Fake fetch returning queued responses and recording requests. */
function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses.length > 1 ? responses.shift() : responses[0];
    if (r instanceof Error) throw r;
    if (typeof r === "function") return r(url, init);
    const { status = 200, body = {}, headers = {} } = r;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  };
  fn.calls = calls;
  return fn;
}

const geminiOk = (text) => ({ body: { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] } });
const groqOk = (content) => ({ body: { choices: [{ message: { role: "assistant", content } }] } });

describe("defaults", () => {
  it("default models", () => {
    expect(DEFAULT_MODELS).toEqual({ gemini: "gemini-3.8-flash", groq: "openai/gpt-oss-120b" });
  });
  it("missing key / unknown provider -> auth LLMError", () => {
    expect(() => createLLM({ provider: "gemini", apiKey: " " })).toThrow(LLMError);
    expect(() => createLLM({ provider: "nope", apiKey: "k" })).toThrow(/Unknown provider/);
  });
});

describe("Gemini provider", () => {
  it("request shape: generateContent, header key, systemInstruction, JSON mime", async () => {
    const f = fakeFetch(geminiOk('{"a":1}'));
    const llm = createLLM({ provider: "gemini", apiKey: "KEY123" }, { fetch: f });
    expect(llm.name).toBe("gemini:gemini-3.8-flash");
    const out = await llm.complete({ system: "SYS", user: "USR", json: true, temperature: 0.2 });
    expect(out).toBe('{"a":1}');
    const { url, init, body } = f.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect(url).not.toContain("KEY123");
    expect(init.method).toBe("POST");
    expect(init.headers["x-goog-api-key"]).toBe("KEY123");
    expect(body).toEqual({
      contents: [{ role: "user", parts: [{ text: "USR" }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
      systemInstruction: { parts: [{ text: "SYS" }] },
    });
  });

  it("custom model, no JSON mode, skips thought parts", async () => {
    const f = fakeFetch({ body: { candidates: [{ content: { parts: [{ text: "thinking…", thought: true }, { text: "hi" }, { text: " there" }] } }] } });
    const llm = createLLM({ provider: "gemini", apiKey: "k", model: "gemini-3.5-flash-lite" }, { fetch: f });
    expect(await llm.complete({ system: "", user: "u" })).toBe("hi there");
    expect(f.calls[0].url).toContain("/models/gemini-3.5-flash-lite:generateContent");
    expect(f.calls[0].body.generationConfig).toEqual({});
    expect(f.calls[0].body.systemInstruction).toBeUndefined();
  });

  it("400 API_KEY_INVALID -> auth with readable message", async () => {
    const f = fakeFetch({
      status: 400,
      body: { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] } },
    });
    const llm = createLLM({ provider: "gemini", apiKey: "bad" }, { fetch: f });
    const err = await llm.complete({ system: "s", user: "u" }).catch((e) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err).toMatchObject({ kind: "auth", status: 400 });
    expect(err.message).toBe("Your Gemini key was rejected — check it in Skim settings.");
  });

  it("403 -> auth", async () => {
    const f = fakeFetch({ status: 403, body: { error: { code: 403, message: "Permission denied", status: "PERMISSION_DENIED" } } });
    const err = await createLLM({ provider: "gemini", apiKey: "k" }, { fetch: f }).complete({ system: "", user: "" }).catch((e) => e);
    expect(err.kind).toBe("auth");
  });

  it("429 -> quota with retryAfter from RetryInfo", async () => {
    const f = fakeFetch({
      status: 429,
      body: { error: { code: 429, message: "Resource has been exhausted", status: "RESOURCE_EXHAUSTED",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "32s" }] } },
    });
    const err = await createLLM({ provider: "gemini", apiKey: "k" }, { fetch: f }).complete({ system: "", user: "" }).catch((e) => e);
    expect(err).toMatchObject({ kind: "quota", status: 429, retryAfter: 32 });
    expect(err.message).toMatch(/rate limit/i);
  });

  it("network failure -> network; empty candidates / unparseable body -> bad_response; 503 -> retryable", async () => {
    const llmNet = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: fakeFetch(new TypeError("Failed to fetch")) });
    expect(await llmNet.complete({ system: "", user: "" }).catch((e) => e)).toMatchObject({ kind: "network" });

    const blocked = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: fakeFetch({ body: { promptFeedback: { blockReason: "SAFETY" } } }) });
    const e2 = await blocked.complete({ system: "", user: "" }).catch((e) => e);
    expect(e2).toMatchObject({ kind: "bad_response" });
    expect(e2.message).toContain("SAFETY");

    const garbled = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: fakeFetch({ body: "<html>oops" }) });
    expect(await garbled.complete({ system: "", user: "" }).catch((e) => e)).toMatchObject({ kind: "bad_response" });

    const down = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: fakeFetch({ status: 503, body: {} }) });
    expect(await down.complete({ system: "", user: "" }).catch((e) => e)).toMatchObject({ kind: "network", status: 503 });
  });

  it("passes an abort through as AbortError", async () => {
    const ctrl = new AbortController();
    const f = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
    const llm = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: f });
    const p = llm.complete({ system: "", user: "", signal: ctrl.signal });
    ctrl.abort();
    expect(await p.catch((e) => e)).toMatchObject({ name: "AbortError" });
  });

  it("timeout -> network", async () => {
    const f = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
    const llm = createLLM({ provider: "gemini", apiKey: "k" }, { fetch: f, timeoutMs: 10 });
    const err = await llm.complete({ system: "", user: "" }).catch((e) => e);
    expect(err).toMatchObject({ kind: "network" });
    expect(err.message).toMatch(/too long/);
  });
});

describe("Groq provider", () => {
  it("request shape: chat completions, bearer key, json_object", async () => {
    const f = fakeFetch(groqOk('{"ok":true}'));
    const llm = createLLM({ provider: "groq", apiKey: "gsk_x" }, { fetch: f });
    expect(llm.name).toBe("groq:openai/gpt-oss-120b");
    expect(await llm.complete({ system: "SYS", user: "USR", json: true, temperature: 0.2 })).toBe('{"ok":true}');
    const { url, init, body } = f.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer gsk_x");
    expect(body).toEqual({
      model: "openai/gpt-oss-120b",
      messages: [{ role: "system", content: "SYS" }, { role: "user", content: "USR" }],
      temperature: 0.2,
      response_format: { type: "json_object" },
    });
  });

  it("no response_format when json is false", async () => {
    const f = fakeFetch(groqOk("hello"));
    await createLLM({ provider: "groq", apiKey: "k", model: "openai/gpt-oss-20b" }, { fetch: f }).complete({ system: "s", user: "u" });
    expect(f.calls[0].body.response_format).toBeUndefined();
    expect(f.calls[0].body.model).toBe("openai/gpt-oss-20b");
  });

  it("401 -> auth; 429 -> quota with Retry-After header; 400 json_validate_failed -> bad_response", async () => {
    const e401 = await createLLM({ provider: "groq", apiKey: "k" }, {
      fetch: fakeFetch({ status: 401, body: { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } } }),
    }).complete({ system: "", user: "" }).catch((e) => e);
    expect(e401).toMatchObject({ kind: "auth", status: 401 });
    expect(e401.message).toBe("Your Groq key was rejected — check it in Skim settings.");

    const e429 = await createLLM({ provider: "groq", apiKey: "k" }, {
      fetch: fakeFetch({ status: 429, headers: { "retry-after": "7" }, body: { error: { message: "Rate limit reached for model", code: "rate_limit_exceeded" } } }),
    }).complete({ system: "", user: "" }).catch((e) => e);
    expect(e429).toMatchObject({ kind: "quota", status: 429, retryAfter: 7 });

    const e400 = await createLLM({ provider: "groq", apiKey: "k" }, {
      fetch: fakeFetch({ status: 400, body: { error: { message: "Failed to generate JSON", code: "json_validate_failed" } } }),
    }).complete({ system: "", user: "", json: true }).catch((e) => e);
    expect(e400).toMatchObject({ kind: "bad_response", status: 400 });

    const empty = await createLLM({ provider: "groq", apiKey: "k" }, { fetch: fakeFetch({ body: { choices: [] } }) })
      .complete({ system: "", user: "" }).catch((e) => e);
    expect(empty).toMatchObject({ kind: "bad_response" });
  });
});

describe("testKey", () => {
  it("ok on 200 from the model metadata endpoint (no tokens spent)", async () => {
    const f = fakeFetch({ body: { name: "models/gemini-3.8-flash" } });
    expect(await testKey({ provider: "gemini", apiKey: "k" }, { fetch: f })).toEqual({ ok: true });
    expect(f.calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash");
    expect(f.calls[0].init.method).toBe("GET");

    const g = fakeFetch({ body: { id: "openai/gpt-oss-120b" } });
    expect(await testKey({ provider: "groq", apiKey: "k" }, { fetch: g })).toEqual({ ok: true });
    expect(g.calls[0].url).toBe("https://api.groq.com/openai/v1/models/openai/gpt-oss-120b");
  });

  it("returns readable messages on failure", async () => {
    const bad = await testKey({ provider: "groq", apiKey: "k" }, { fetch: fakeFetch({ status: 401, body: { error: { code: "invalid_api_key" } } }) });
    expect(bad).toEqual({ ok: false, message: "Your Groq key was rejected — check it in Skim settings." });
    const none = await testKey({ provider: "gemini", apiKey: "" });
    expect(none.ok).toBe(false);
    expect(none.message).toMatch(/Add your Gemini API key/);
    const nf = await testKey({ provider: "gemini", apiKey: "k", model: "gemini-nope" }, { fetch: fakeFetch({ status: 404, body: { error: { message: "not found" } } }) });
    expect(nf.ok).toBe(false);
    expect(nf.message).toMatch(/gemini-nope/);
    const net = await testKey({ provider: "gemini", apiKey: "k" }, { fetch: fakeFetch(new TypeError("Failed to fetch")) });
    expect(net).toMatchObject({ ok: false });
    expect(net.message).toMatch(/internet/);
  });

  it("429 still counts as a valid key", async () => {
    expect(await testKey({ provider: "groq", apiKey: "k" }, { fetch: fakeFetch({ status: 429, body: {} }) })).toEqual({ ok: true });
  });
});

describe("parseRetryAfter", () => {
  it("seconds, durations, dates", () => {
    expect(parseRetryAfter("12")).toBe(12);
    expect(parseRetryAfter("1.5")).toBe(1.5);
    expect(parseRetryAfter("32s")).toBe(32);
    expect(parseRetryAfter("2m30s")).toBe(150);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 0)).toBe(10);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});
