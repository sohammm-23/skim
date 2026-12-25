// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildIndex, answerQuestion, buildChunks, buildWindows, search, tokenize, stem,
  normaliseMarkers, parseCitations, buildUserPrompt, formatTimestamp, SYSTEM_PROMPT, NOT_IN_LECTURE,
} from "../src/lib/ask/index.js";
import { mountAsk, NOT_IN_LECTURE as UI_REFUSAL } from "../src/pages/notes/ask-ui.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "fixtures", "viewer");
const read = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
const notes = read("notes.json");
const transcript = { videoId: "0Rwb4Xmlcwc", title: "Backend from first principles", language: "en",
  kind: "auto", ...read("transcript.json") };
const pyChunks = read("chunks.python.json"); // src/rag/chunker.py on the same job

const seg = (start, end, text = `t${start}`) => ({ start, end, text });
const fakeLLM = (reply) => ({ name: "fake", complete: vi.fn(async () => reply) });

describe("chunk windows (parity with chunker.py)", () => {
  it("matches the Python chunks for the real lecture", () => {
    const js = buildChunks(transcript, notes);
    expect(js.map((c) => [c.id, c.start, c.end, c.section, c.extra, c.text]))
      .toEqual(pyChunks.map((c) => [c.id, c.start, c.end, c.section, c.extra, c.text]));
  });

  it("overlaps by one segment and respects target/max", () => {
    const segs = Array.from({ length: 30 }, (_, i) => seg(i * 10, i * 10 + 10));
    const w = buildWindows(segs);
    expect(w[0].map((s) => s.start)).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
    expect(w[1][0]).toBe(w[0][w[0].length - 1]);
    for (const win of w) expect(win[win.length - 1].end - win[0].start).toBeLessThanOrEqual(120);
    expect(w[w.length - 1][w[w.length - 1].length - 1]).toBe(segs[segs.length - 1]);
  });

  it("a segment longer than max is its own window; a window that can't grow advances", () => {
    const w = buildWindows([seg(0, 200), seg(200, 210), seg(210, 400), seg(400, 405)]);
    expect(w.map((x) => x.map((s) => s.start))).toEqual([[0], [200], [210], [400]]);
  });

  it("falls back to notes sections without a transcript", () => {
    const c = buildChunks(null, notes);
    expect(c).toHaveLength(notes.sections.length);
    expect(c[0].section).toBe(notes.sections[0].title);
  });
});

describe("BM25 retrieval", () => {
  const index = buildIndex(transcript, notes);

  it("tokenises with stop words and light stemming", () => {
    expect(tokenize("What are the Routes? Routing, routed!")).toEqual(["rout", "rout", "rout"]);
    expect(stem("queries")).toBe("query");
    expect(stem("caching")).toBe(stem("cache"));
    expect(tokenize("Café HTTP/2")).toEqual(["cafe", "http", "2"]);
  });

  it("ranks the chunk that explains the term first", () => {
    const hits = search(index, "what is a pre-flight request in CORS?");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].chunk.text.toLowerCase()).toMatch(/pre-?flight|cors/);
    const elastic = search(index, "elasticsearch");
    expect(elastic[0].chunk.text.toLowerCase()).toContain("elastic");
  });

  it("indexes section title + tldr", () => {
    const tiny = buildIndex({ segments: [seg(0, 10, "hello there"), seg(10, 20, "nothing here"), seg(200, 210, "other words")] },
      { sections: [{ title: "Zebra stripes", tldr: "about okapi", ts_start: 0, ts_end: 100, images: [] },
                   { title: "Else", tldr: "", ts_start: 100, ts_end: 300, images: [] }] });
    expect(search(tiny, "okapi")[0].chunk.section).toBe("Zebra stripes");
  });

  it("returns nothing for unrelated questions", () => {
    expect(search(index, "the of and")).toEqual([]);
    expect(search(index, "photosynthesis chlorophyll")).toEqual([]);
  });
});

describe("citations", () => {
  const hits = [0, 75, 150].map((s, i) => ({ score: 1, chunk: { id: `x${i}`, start: s, end: s + 75, text: "t", section: `S${i}`, extra: "" } }));

  it("normalises fullwidth and list markers", () => {
    expect(normaliseMarkers("a【1】 b【2†L3-L5】 c [1, 3]")).toBe("a[1] b[2] c [1][3]");
  });

  it("drops markers to missing sources and orders citations by first mention", () => {
    const { text, citations } = parseCitations("X [3][9]. Y [1, 3] and [0].", hits);
    expect(text).toBe("X [3]. Y [1][3] and.");
    expect(citations).toEqual([{ n: 3, start: 150, section: "S2" }, { n: 1, start: 0, section: "S0" }]);
  });

  it("builds the answer.py prompt", () => {
    const u = buildUserPrompt("Lec", "why?", [{ score: 1, chunk: { ...hits[0].chunk, extra: "slide cap" } }]);
    expect(u).toBe("[1] Lec — S0 @ 00:00\nt\nSlides: slide cap\n\nQuestion: why?");
    expect(formatTimestamp(3725)).toBe("1:02:05");
  });
});

describe("answerQuestion", () => {
  const index = buildIndex(transcript, notes);

  it("answers with cited sources", async () => {
    const llm = fakeLLM("A pre-flight is an OPTIONS request 【1】 sent by the browser [1, 2]. Made up [7].");
    const ans = await answerQuestion("What is a pre-flight request?", index, llm);
    expect(ans.refused).toBe(false);
    expect(ans.text).toBe("A pre-flight is an OPTIONS request [1] sent by the browser [1][2]. Made up.");
    expect(ans.citations.map((c) => c.n)).toEqual([1, 2]);
    expect(typeof ans.citations[0].start).toBe("number");
    const req = llm.complete.mock.calls[0][0];
    expect(req.system).toBe(SYSTEM_PROMPT);
    expect(req.user).toMatch(/^\[1\] Backend from first principles — /);
    expect(req.user.endsWith("Question: What is a pre-flight request?")).toBe(true);
    expect((req.user.match(/^\[\d\] /gm) || []).length).toBeLessThanOrEqual(5);
  });

  it("refuses on NOT_FOUND", async () => {
    for (const r of ["NOT_FOUND", " not_found. ", "**NOT_FOUND**"]) {
      const ans = await answerQuestion("What is a pre-flight request?", index, fakeLLM(r));
      expect(ans).toEqual({ text: NOT_IN_LECTURE, refused: true, citations: [] });
    }
  });

  it("refuses without calling the model when retrieval finds nothing", async () => {
    const llm = fakeLLM("should not be called");
    expect((await answerQuestion("photosynthesis in chloroplasts", index, llm)).refused).toBe(true);
    expect((await answerQuestion("   ", index, llm)).refused).toBe(true);
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("propagates model errors", async () => {
    const llm = { name: "x", complete: async () => { throw new Error("quota"); } };
    await expect(answerQuestion("what is routing?", index, llm)).rejects.toThrow("quota");
  });
});

describe("ask panel", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  function mount(ask) {
    document.body.innerHTML = '<div id="ask-root"></div>';
    const root = document.getElementById("ask-root");
    const ui = mountAsk(root, { ask, videoId: "0Rwb4Xmlcwc" });
    const panel = root.querySelector(".skim-ask");
    const submit = async (q) => {
      panel.querySelector("input").value = q;
      panel.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    };
    return { root, ui, panel, submit, btn: root.querySelector(".skim-ask-btn") };
  }

  it("toggles from the floating button", () => {
    const { panel, btn } = mount(async () => ({ text: "", refused: true, citations: [] }));
    expect(panel.hidden).toBe(true);
    btn.click();
    expect(panel.hidden).toBe(false);
    btn.click();
    expect(panel.hidden).toBe(true);
  });

  it("renders answers with chips, bold/code as nodes, and disables while thinking", async () => {
    /** @type {(v:any)=>void} */ let resolve;
    const ask = vi.fn(() => new Promise((r) => { resolve = r; }));
    const { panel, submit } = mount(ask);
    await submit("what is cors?");
    expect(ask).toHaveBeenCalledWith("what is cors?");
    expect(panel.querySelector("form button").disabled).toBe(true);
    expect(panel.querySelector(".a.pending").textContent).toBe("thinking…");
    resolve({ text: "**CORS** uses `OPTIONS` <img src=x onerror=alert(1)> [1][2]", refused: false,
      citations: [{ n: 1, start: 125.6, section: "HTTP" }, { n: 2, start: 3725, section: "" }] });
    await flush();
    const a = panel.querySelector(".a");
    expect(a.querySelector("b").textContent).toBe("CORS");
    expect(a.querySelector("code").textContent).toBe("OPTIONS");
    expect(a.querySelector("img")).toBeNull();
    expect(a.textContent).toContain("<img src=x onerror=alert(1)>");
    const chips = a.querySelectorAll("a.cite");
    expect(chips).toHaveLength(2);
    expect(chips[0].textContent).toBe("02:06");
    expect(chips[0].getAttribute("href")).toBe("https://www.youtube.com/watch?v=0Rwb4Xmlcwc&t=125s");
    expect(chips[0].getAttribute("target")).toBe("_blank");
    expect(chips[0].title).toBe("HTTP");
    expect(chips[1].textContent).toBe("1:02:05");
    expect(a.querySelector(".srcs").textContent).toBe("02:06 HTTP · 1:02:05");
    expect(panel.querySelector("form button").disabled).toBe(false);
  });

  it("uses single-lecture wording for refusals", async () => {
    const { panel, submit } = mount(async () => ({ text: "whatever", refused: true, citations: [] }));
    await submit("weather?");
    await flush();
    expect(panel.querySelector(".a.refused").textContent).toBe(UI_REFUSAL);
    expect(UI_REFUSAL).toBe("This lecture doesn't cover that — try rephrasing, or ask about something it explains.");
  });

  it("shows errors and recovers", async () => {
    const { panel, submit } = mount(async () => { throw new Error("Your Gemini key was rejected"); });
    await submit("q");
    await flush();
    expect(panel.querySelector(".a.err").textContent).toContain("Your Gemini key was rejected");
    expect(panel.querySelector("form button").disabled).toBe(false);
  });

  it("ignores empty questions and cleans up on destroy", async () => {
    const ask = vi.fn();
    const { root, ui, submit } = mount(ask);
    await submit("   ");
    expect(ask).not.toHaveBeenCalled();
    ui.destroy();
    expect(root.children).toHaveLength(0);
  });
});
