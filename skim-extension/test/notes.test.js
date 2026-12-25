import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { LLMError } from "../src/contracts.js";
import {
  splitBlocks, slidesForBlock, extractJson, askLLMJson, completeWithRetry, generateNotes,
  excerptPoints, SECTION_SYSTEM, MASTER_SYSTEM, STRICT_SUFFIX, TARGET_CHARS, SCAN_WINDOW, MIN_BLOCK_CHARS,
} from "../src/lib/notes/engine.js";

const parity = JSON.parse(readFileSync(new URL("./fixtures/notes/split_parity.json", import.meta.url), "utf8"));

// Same helper as tests/test_notes_engine.py::_seg
function seg(i, { textLen = 100, start, end } = {}) {
  return {
    start: start ?? i * 10.0,
    end: end ?? i * 10.0 + 8.0,
    text: `word${i} `.repeat(Math.floor(textLen / 6) + 1),
  };
}
const SMALL = { targetChars: 300, scanWindow: 1200, minChars: 0 };
const noSleep = () => Promise.resolve();
const callOpts = (o = {}) => ({ sleep: noSleep, maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 60000, ...o });

/** Fake LLM: handler(req, callIndex) -> string | throws */
function fakeLLM(handler) {
  const calls = [];
  return {
    name: "fake",
    calls,
    async complete(req) {
      calls.push(req);
      return handler(req, calls.length - 1);
    },
  };
}

function sectionReply(title, extra = {}) {
  return JSON.stringify({
    title, tldr: `tldr ${title}`, points: ["p1", "p2"],
    key_terms: [{ term: "ACID", definition: "d" }],
    callouts: [{ type: "important", text: "x" }], qa: [], diagram_captions: [], ...extra,
  });
}
const masterReply = JSON.stringify({
  intro: "about lecture", agenda: [], recap: ["r1"], misconceptions: [], glossary: [],
  concepts: [{ name: "ACID", oneliner: "d" }],
});
const isMaster = (req) => req.system.startsWith(MASTER_SYSTEM);

// ---------------------------------------------------------------- block splitting

describe("splitBlocks (parity with notes_engine.split_blocks)", () => {
  it("uses the Python constants", () => {
    expect([TARGET_CHARS, SCAN_WINDOW, MIN_BLOCK_CHARS]).toEqual([7000, 2400, 500]);
  });

  it("continuity and bounds", () => {
    const segments = Array.from({ length: 12 }, (_, i) => seg(i));
    const blocks = splitBlocks(segments, SMALL);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks[0].i_start).toBe(0);
    expect(blocks.at(-1).i_end).toBe(12);
    for (let k = 1; k < blocks.length; k++) expect(blocks[k].i_start).toBe(blocks[k - 1].i_end);
  });

  it("snaps cut to the largest gap", () => {
    const segments = Array.from({ length: 12 }, (_, i) => seg(i));
    for (let s = 5; s < 12; s++) {
      segments[s] = seg(s, { start: (s - 5) * 10.0 + 8.0 + 60.0, end: (s - 5) * 10.0 + 66.0 });
    }
    const blocks = splitBlocks(segments, SMALL);
    expect(blocks[0].i_end).toBe(5);
    expect(blocks[0].ts_end).toBeLessThanOrEqual(segments[4].end + 0.01);
  });

  it("empty", () => {
    expect(splitBlocks([])).toEqual([]);
  });

  it("matches Python output on a real transcript (default constants)", () => {
    expect(splitBlocks(parity.real_default.segments)).toEqual(parity.real_default.blocks);
  });

  it("matches Python output with small targets", () => {
    expect(splitBlocks(parity.real_default.segments, parity.real_small.opts)).toEqual(parity.real_small.blocks);
  });

  it("matches Python small-block merge behaviour", () => {
    const segs = parity.real_default.segments.slice(0, parity.real_tiny_merge.n);
    expect(splitBlocks(segs, parity.real_tiny_merge.opts)).toEqual(parity.real_tiny_merge.blocks);
  });
});

// ---------------------------------------------------------------- slides

describe("slidesForBlock", () => {
  it("overlap math", () => {
    const block = { ts_start: 100.0, ts_end: 200.0 };
    const slides = [
      { index: 2, ts_start: 180.0, ts_end: 190.0 },
      { index: 0, ts_start: 20.0, ts_end: 40.0 },
      { index: 1, ts_start: 150.0, ts_end: 250.0 },
    ];
    const got = slidesForBlock(slides, block);
    expect(got.map((s) => s.index)).toEqual([1, 2]);
    expect(got[0].ts_start).toBe(150.0);
  });

  it("a slide spanning both blocks binds to each; touching edges do not", () => {
    const slide = { index: 0, ts_start: 80.0, ts_end: 120.0 };
    expect(slidesForBlock([slide], { ts_start: 0, ts_end: 100 })).toHaveLength(1);
    expect(slidesForBlock([slide], { ts_start: 100, ts_end: 200 })).toHaveLength(1);
    expect(slidesForBlock([slide], { ts_start: 120, ts_end: 200 })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- JSON extraction

describe("extractJson", () => {
  it("plain, fenced, prose-wrapped", () => {
    expect(extractJson('{"a": 1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a": [1,2]}\n```')).toEqual({ a: [1, 2] });
    expect(extractJson('Sure! here is: {"a": {"b": 2}} hope that helps')).toEqual({ a: { b: 2 } });
  });
  it("fence without language tag, and prose before fence", () => {
    expect(extractJson('Here you go:\n```\n{"x": "y"}\n```\nbye')).toEqual({ x: "y" });
  });
  it("takes the first outermost object", () => {
    expect(extractJson('{"a": 1} and {"b": 2}')).toEqual({ a: 1 });
  });
  it("throws on no json / unbalanced / invalid", () => {
    expect(() => extractJson("no json here")).toThrow();
    expect(() => extractJson('{"unbalanced": 1')).toThrow();
    expect(() => extractJson("{not: json}")).toThrow();
    expect(() => extractJson("")).toThrow();
  });
});

// ---------------------------------------------------------------- strict retry

describe("askLLMJson", () => {
  it("retries once with the strict suffix", async () => {
    const llm = fakeLLM((req, i) => (i === 0 ? "I think the answer is {...oops" : '{"title": "ok"}'));
    const out = await askLLMJson(llm, "SYS", "USR", callOpts());
    expect(out).toEqual({ title: "ok" });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[0].system).toBe("SYS");
    expect(llm.calls[1].system).toBe("SYS" + STRICT_SUFFIX);
    expect(llm.calls[1].system).toContain("valid JSON");
    expect(llm.calls[0]).toMatchObject({ user: "USR", json: true, temperature: 0.2 });
  });

  it("fails with bad_response after two parse failures", async () => {
    const llm = fakeLLM(() => "garbage");
    await expect(askLLMJson(llm, "SYS", "USR", callOpts())).rejects.toMatchObject({ kind: "bad_response" });
    expect(llm.calls).toHaveLength(2);
  });

  it("treats a provider 400 bad_response (Groq json_validate_failed) like a parse failure", async () => {
    const llm = fakeLLM((req, i) => {
      if (i === 0) throw new LLMError("invalid JSON", { status: 400, kind: "bad_response" });
      return '{"ok": true}';
    });
    expect(await askLLMJson(llm, "S", "U", callOpts())).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------- backoff

describe("completeWithRetry", () => {
  const quota = (retryAfter) => {
    const e = new LLMError("rate limited", { status: 429, kind: "quota" });
    if (retryAfter != null) e.retryAfter = retryAfter;
    return e;
  };

  it("honours Retry-After on 429", async () => {
    const sleeps = [];
    const llm = fakeLLM((req, i) => { if (i < 2) throw quota(7); return "ok"; });
    const out = await completeWithRetry(llm, { system: "s", user: "u" }, callOpts({ sleep: async (ms) => sleeps.push(ms) }));
    expect(out).toBe("ok");
    expect(sleeps).toEqual([7250, 7250]);
  });

  it("exponential backoff on 5xx without Retry-After, max 4 tries", async () => {
    const sleeps = [];
    const llm = fakeLLM(() => { throw new LLMError("boom", { status: 503, kind: "network" }); });
    await expect(
      completeWithRetry(llm, { system: "s", user: "u" }, callOpts({ sleep: async (ms) => sleeps.push(ms) })),
    ).rejects.toMatchObject({ status: 503 });
    expect(llm.calls).toHaveLength(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
  });

  it("does not retry auth errors", async () => {
    const llm = fakeLLM(() => { throw new LLMError("bad key", { status: 401, kind: "auth" }); });
    await expect(completeWithRetry(llm, { system: "s", user: "u" }, callOpts())).rejects.toMatchObject({ kind: "auth" });
    expect(llm.calls).toHaveLength(1);
  });

  it("gives up immediately when Retry-After is far beyond the cap (daily quota)", async () => {
    const llm = fakeLLM(() => { throw quota(3600); });
    await expect(completeWithRetry(llm, { system: "s", user: "u" }, callOpts())).rejects.toMatchObject({ kind: "quota" });
    expect(llm.calls).toHaveLength(1);
  });

  it("works with real timers via vi fake timers (default sleep)", async () => {
    vi.useFakeTimers();
    try {
      const llm = fakeLLM((req, i) => { if (i === 0) throw quota(2); return "done"; });
      const { defaultSleep } = await import("../src/lib/notes/engine.js");
      const p = completeWithRetry(llm, { system: "s", user: "u" }, callOpts({ sleep: defaultSleep }));
      await vi.advanceTimersByTimeAsync(2249);
      expect(llm.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2);
      await expect(p).resolves.toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------- generateNotes

function transcriptOf(segments, extra = {}) {
  return { videoId: "abcdefghijk", title: "T", language: "en", kind: "auto", duration: 100, segments, ...extra };
}

describe("generateNotes", () => {
  it("full run: shape, captions mapped back, master sees summaries only", async () => {
    const segments = Array.from({ length: 10 }, (_, i) => seg(i, { textLen: 120 }));
    const slides = [{ index: 0, image: "data:image/jpeg;base64,AAA", ts_start: 0.0, ts_end: 8.0, ocr_text: "HTTP methods" }];
    let n = 0;
    let masterSeen;
    const llm = fakeLLM((req) => {
      if (isMaster(req)) { masterSeen = req.user; return masterReply; }
      const after = req.user.split("SLIDES:\n")[1];
      const caps = after.includes(" | ") ? [{ slide: Number(after.split(" | ")[0]), caption: "explains the flow" }] : [];
      return sectionReply(`Section ${n++}`, { diagram_captions: caps });
    });
    const progress = [];
    const notes = await generateNotes(transcriptOf(segments), slides, llm, {
      split: SMALL, onProgress: (d, t, l) => progress.push([d, t, l]), now: () => new Date("2026-12-25T10:00:00.123Z"),
    });
    const nBlocks = splitBlocks(segments, SMALL).length;
    expect(notes.sections).toHaveLength(nBlocks);
    expect(Object.keys(notes).sort()).toEqual(["duration", "generated_at", "master", "sections", "source"]);
    expect(notes.generated_at).toBe("2026-12-25T10:00:00Z");
    expect(notes.duration).toBe(100);
    expect(notes.source).toEqual({ videoId: "abcdefghijk", title: "T", url: "https://www.youtube.com/watch?v=abcdefghijk" });
    const s0 = notes.sections[0];
    expect(Object.keys(s0).sort()).toEqual(
      ["callouts", "images", "key_terms", "points", "qa", "title", "tldr", "ts_end", "ts_start"],
    );
    expect(s0.images).toEqual([{
      image: "data:image/jpeg;base64,AAA", ts_start: 0, ts_end: 8, ocr_text: "HTTP methods", caption: "explains the flow",
    }]);
    expect(s0.ts_start).toBe(0);
    expect(notes.master).toEqual({
      intro: "about lecture", agenda: [], recap: ["r1"], misconceptions: [], glossary: [],
      concepts: [{ name: "ACID", oneliner: "d" }],
    });
    expect(masterSeen.startsWith("SECTION SUMMARIES:\n### ")).toBe(true);
    expect(masterSeen).not.toContain("word0");
    expect(masterSeen).not.toContain("p1");
    // section prompts: exact Python format, OCR text only, never image data
    const secCalls = llm.calls.filter((r) => !isMaster(r));
    expect(secCalls[0].system).toBe(SECTION_SYSTEM);
    expect(secCalls[0].user).toMatch(/^TRANSCRIPT CHUNK:\n.*\n\nSLIDES:\n0 \| HTTP methods$/s);
    for (const r of llm.calls) expect(JSON.stringify(r)).not.toContain("base64");
    expect(secCalls[1].user.endsWith("SLIDES:\n(no slides in this section)")).toBe(true);
    // progress: monotonic, ends at total
    expect(progress.at(-1)).toEqual([nBlocks + 1, nBlocks + 1, "Done"]);
  });

  it("slideless run and defaults for missing fields", async () => {
    const segments = Array.from({ length: 6 }, (_, i) => seg(i));
    const llm = fakeLLM((req) => (isMaster(req) ? "{}" : '{"points": "single string point", "callouts": [{"type": "weird", "text": "t"}]}'));
    const notes = await generateNotes(transcriptOf(segments), [], llm, { split: SMALL });
    expect(notes.sections.length).toBeGreaterThan(0);
    const s = notes.sections[0];
    expect(s.title).toBe(`Part ${1}`);
    expect(s.tldr).toBe("");
    expect(s.points).toEqual(["single string point"]);
    expect(s.callouts).toEqual([{ type: "important", text: "t" }]);
    expect(s.key_terms).toEqual([]);
    expect(s.qa).toEqual([]);
    expect(notes.sections.every((x) => x.images.length === 0)).toBe(true);
    expect(notes.master.agenda).toEqual(notes.sections.map((x) => x.title));
    expect(notes.master).toMatchObject({ intro: "", recap: [], misconceptions: [], glossary: [], concepts: [] });
  });

  it("limits concurrency (default 2) and keeps section order", async () => {
    const segments = Array.from({ length: 30 }, (_, i) => seg(i));
    let inFlight = 0;
    let peak = 0;
    let n = 0;
    const llm = {
      name: "slow",
      async complete(req) {
        if (isMaster(req)) return masterReply;
        inFlight++; peak = Math.max(peak, inFlight);
        const me = n++;
        await new Promise((r) => setTimeout(r, (7 - (me % 5)) * 2));
        inFlight--;
        const chunk = req.user.match(/word(\d+)/)[1];
        return sectionReply(`starts at ${chunk}`);
      },
    };
    const notes = await generateNotes(transcriptOf(segments), [], llm, { split: SMALL });
    expect(peak).toBe(2);
    const starts = notes.sections.map((s) => Number(s.title.split(" ").at(-1)));
    expect(starts).toEqual(splitBlocks(segments, SMALL).map((b) => b.i_start));

    peak = 0;
    await generateNotes(transcriptOf(segments), [], llm, { split: SMALL, concurrency: 3 });
    expect(peak).toBe(3);
  });

  it("falls back to a deterministic section when a call keeps failing", async () => {
    const segments = Array.from({ length: 12 }, (_, i) => seg(i));
    const llm = fakeLLM((req) => {
      if (isMaster(req)) return masterReply;
      if (req.user.includes("word0 ")) throw new LLMError("down", { status: 503, kind: "network" });
      return sectionReply("ok");
    });
    const notes = await generateNotes(transcriptOf(segments), [], llm, { split: SMALL, sleep: noSleep });
    const s0 = notes.sections[0];
    expect(s0.title).toBe("Part 1");
    expect(s0.points.length).toBeGreaterThan(0);
    expect(s0.points.join(" ")).toContain("word0");
    expect(s0).toMatchObject({ key_terms: [], callouts: [], qa: [] });
    expect(notes.sections[1].title).toBe("ok");
    expect(llm.calls.filter((r) => r.user.includes("word0 "))).toHaveLength(4); // 4 HTTP attempts, no strict retry
  });

  it("falls back for the master pass too (non-auth)", async () => {
    const segments = Array.from({ length: 6 }, (_, i) => seg(i));
    const llm = fakeLLM((req) => (isMaster(req) ? "not json" : sectionReply("A")));
    const notes = await generateNotes(transcriptOf(segments), [], llm, { split: SMALL });
    expect(notes.master.agenda).toEqual(notes.sections.map((s) => s.title));
  });

  it("aborts the whole run on an auth error and stops other workers", async () => {
    const segments = Array.from({ length: 30 }, (_, i) => seg(i));
    const llm = fakeLLM(() => { throw new LLMError("Your Groq key was rejected — check it in Skim settings.", { status: 401, kind: "auth" }); });
    await expect(generateNotes(transcriptOf(segments), [], llm, { split: SMALL })).rejects.toMatchObject({ kind: "auth" });
    expect(llm.calls.length).toBeLessThanOrEqual(2);
  });

  it("honours an AbortSignal", async () => {
    const segments = Array.from({ length: 30 }, (_, i) => seg(i));
    const ctrl = new AbortController();
    const llm = fakeLLM(async (req, i) => {
      if (i === 2) ctrl.abort();
      return sectionReply("x");
    });
    await expect(generateNotes(transcriptOf(segments), [], llm, { split: SMALL, signal: ctrl.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(llm.calls.length).toBeLessThan(6);

    const pre = new AbortController(); pre.abort();
    await expect(generateNotes(transcriptOf(segments), [], llm, { signal: pre.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("abort during a backoff sleep rejects promptly", async () => {
    const segments = Array.from({ length: 6 }, (_, i) => seg(i));
    const ctrl = new AbortController();
    const llm = fakeLLM(() => {
      const e = new LLMError("slow down", { status: 429, kind: "quota" }); e.retryAfter = 30; throw e;
    });
    const p = generateNotes(transcriptOf(segments), [], llm, { split: SMALL, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 20);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });

  it("accepts a bare onProgress function (contracts.js call style) and empty transcripts", async () => {
    const seen = [];
    const llm = fakeLLM(() => masterReply);
    const notes = await generateNotes(transcriptOf([]), [], llm, (d, t) => seen.push([d, t]));
    expect(notes.sections).toEqual([]);
    expect(llm.calls).toHaveLength(0);
    expect(seen.at(-1)).toEqual([1, 1]);
  });
});

describe("excerptPoints", () => {
  it("covers punctuated text in ≤8 points", () => {
    const text = Array.from({ length: 40 }, (_, i) => `Sentence ${i}.`).join(" ");
    const pts = excerptPoints(text);
    expect(pts.length).toBeLessThanOrEqual(8);
    expect(pts[0].startsWith("Sentence 0.")).toBe(true);
    expect(pts.at(-1)).toContain("Sentence 39.");
  });
  it("chunks unpunctuated ASR text and truncates long points", () => {
    const text = Array.from({ length: 1000 }, (_, i) => `w${i}`).join(" ");
    const pts = excerptPoints(text);
    expect(pts.length).toBeLessThanOrEqual(8);
    for (const p of pts) expect(p.length).toBeLessThanOrEqual(321);
  });
  it("empty", () => expect(excerptPoints("  ")).toEqual([]));
});
