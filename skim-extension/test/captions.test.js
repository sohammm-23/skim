// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.youtube.com/watch?v=aircAruvnKk"}
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTimedtextUrl,
  clampToDuration,
  cleanCueText,
  decodeEntities,
  extractPlayerResponse,
  getTranscript,
  json3ToSegments,
  parseTimestamp,
  parseTranscriptPanel,
  pickTrack,
  tracksFromPlayerResponse,
  videoIdFromUrl,
} from "../src/content/captions.js";

// import.meta.url is unreliable under the jsdom environment; resolve from the package root.
const FIX = resolve(process.cwd(), "test/fixtures/captions");
const fx = (name) => readFileSync(resolve(FIX, name), "utf8");
const json = (name) => JSON.parse(fx(name));

describe("decodeEntities / cleanCueText", () => {
  it("decodes named, numeric and double-encoded entities", () => {
    expect(decodeEntities("we&#39;re &amp; &quot;x&quot; &lt;3 &#x2014;")).toBe(`we're & "x" <3 —`);
    expect(decodeEntities("it&amp;#39;s")).toBe("it's");
    expect(decodeEntities("no entities")).toBe("no entities");
    expect(decodeEntities("&bogus; stays")).toBe("&bogus; stays");
  });
  it("joins lines, strips sound tags, drops sound-only cues", () => {
    expect(cleanCueText("a scope\nand when")).toBe("a scope and when");
    expect(cleanCueText("[Music]")).toBe("");
    expect(cleanCueText("♪ ♪")).toBe("");
    expect(cleanCueText("[Applause] and queues")).toBe("and queues");
    expect(cleanCueText(" - ")).toBe("");
    expect(cleanCueText("<font color='#fff'>hi</font>")).toBe("hi");
  });
});

describe("json3ToSegments", () => {
  it("parses manual line cues (real capture, 3Blue1Brown)", () => {
    const segs = json3ToSegments(json("manual-en.json3.json"));
    expect(segs).toHaveLength(14);
    expect(segs[0]).toEqual({ start: 4.22, end: 5.4, text: "This is a 3." });
    expect(segs[1].text).toBe("It's sloppily written and rendered at an extremely low resolution of 28x28 pixels,");
    // end is start+duration when that's before the next cue
    expect(segs[3]).toEqual({ start: 14.34, end: 16.559, text: "And I want you to take a moment to appreciate how" });
  });

  it("parses line-based ASR and removes the rolling-window overlap", () => {
    const segs = json3ToSegments(json("asr-lines-en.json3.json"));
    expect(segs).toHaveLength(9); // the window-setup event without segs is skipped
    expect(segs[0].start).toBe(4.28);
    expect(segs[0].end).toBe(8.36); // clipped to next start, not 4.28+6.96
    expect(segs[0].text).toBe("This is a three. It's sloppily written and rendered at an extremely low");
    for (let i = 0; i + 1 < segs.length; i++) {
      expect(segs[i].end).toBeLessThanOrEqual(segs[i + 1].start);
      expect(segs[i].end).toBeGreaterThan(segs[i].start);
    }
  });

  it("parses word-level ASR (tOffsetMs segs, aAppend newlines, [Music] cues)", () => {
    const segs = json3ToSegments(json("asr-words.json3.json"));
    expect(segs.map((s) => s.text)).toEqual(["so today we're talking", "about caches", "and queues"]);
    expect(segs[0]).toMatchObject({ start: 6, end: 9 });
    expect(segs[2]).toMatchObject({ start: 13, end: 16 });
  });

  it("accepts a string body, empty body, and closes the last cue with duration when undated", () => {
    expect(json3ToSegments("")).toEqual([]);
    expect(json3ToSegments('{"events":[]}')).toEqual([]);
    const segs = json3ToSegments({ events: [{ tStartMs: 1000, segs: [{ utf8: "hi" }] }] }, 10);
    expect(segs).toEqual([{ start: 1, end: 10, text: "hi" }]);
  });

  it("collapses consecutive duplicate cues", () => {
    const segs = json3ToSegments({
      events: [
        { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "same" }] },
        { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: "same" }] },
        { tStartMs: 2000, dDurationMs: 1000, segs: [{ utf8: "next" }] },
      ],
    });
    expect(segs).toEqual([
      { start: 0, end: 2, text: "same" },
      { start: 2, end: 3, text: "next" },
    ]);
  });
});

describe("pickTrack", () => {
  const tracks = json("tracks-aircAruvnKk.json").map((t) => ({ ...t, kind: t.kind || "" }));
  const t = (languageCode, kind = "") => ({ baseUrl: `u-${languageCode}-${kind}`, languageCode, kind });

  it("manual English beats auto English and other languages (real tracklist)", () => {
    expect(pickTrack(tracks)).toMatchObject({ languageCode: "en", kind: "" });
  });
  it("auto English beats other-language manual", () => {
    expect(pickTrack([t("fr"), t("en", "asr")])).toMatchObject({ languageCode: "en", kind: "asr" });
  });
  it("regional English counts as English; exact en preferred", () => {
    expect(pickTrack([t("en-GB"), t("en", "asr")])).toMatchObject({ languageCode: "en-GB" });
    expect(pickTrack([t("en-GB"), t("en")])).toMatchObject({ languageCode: "en" });
  });
  it("any manual beats non-English auto, else first", () => {
    expect(pickTrack([t("hi", "asr"), t("de")])).toMatchObject({ languageCode: "de" });
    expect(pickTrack([t("hi", "asr")])).toMatchObject({ languageCode: "hi" });
  });
  it("returns null for no tracks", () => {
    expect(pickTrack([])).toBeNull();
    expect(pickTrack(undefined)).toBeNull();
  });
});

describe("buildTimedtextUrl", () => {
  it("adds pot and client params from the player's request but keeps the track's identity", () => {
    const base = "https://www.youtube.com/api/timedtext?v=abc&caps=asr&signature=S&lang=en";
    const captured =
      "https://www.youtube.com/api/timedtext?v=abc&caps=asr&signature=S&kind=asr&lang=fr&tlang=de&potc=1&pot=TOKEN%3D%3D&fmt=srv3&c=WEB&cver=2.2026";
    const u = new URL(buildTimedtextUrl(base, captured));
    expect(u.searchParams.get("lang")).toBe("en");
    expect(u.searchParams.has("kind")).toBe(false);
    expect(u.searchParams.has("tlang")).toBe(false);
    expect(u.searchParams.get("pot")).toBe("TOKEN==");
    expect(u.searchParams.get("c")).toBe("WEB");
    expect(u.searchParams.get("cver")).toBe("2.2026");
    expect(u.searchParams.get("fmt")).toBe("json3");
  });
  it("always sets c=WEB (required: without it the pot request is empty)", () => {
    const u = new URL(buildTimedtextUrl("https://www.youtube.com/api/timedtext?v=a&lang=en", "/api/timedtext?v=a&pot=P"));
    expect(u.searchParams.get("c")).toBe("WEB");
  });
});

describe("player response from HTML", () => {
  it("extracts ytInitialPlayerResponse despite braces/quotes inside strings", () => {
    const pr = extractPlayerResponse(fx("watch-page.html"));
    expect(pr.videoDetails.videoId).toBe("aircAruvnKk");
    expect(pr.videoDetails.shortDescription).toContain("} braces {");
    const tracks = tracksFromPlayerResponse(pr);
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({ languageCode: "en", kind: "asr", name: "English (auto-generated)" });
    expect(tracks[0].baseUrl).toContain("&kind=asr");
    expect(pickTrack(tracks).kind).toBe("");
  });
  it("returns null / [] when missing", () => {
    expect(extractPlayerResponse("<html></html>")).toBeNull();
    expect(tracksFromPlayerResponse({ videoDetails: {} })).toEqual([]);
  });
});

describe("transcript panel DOM", () => {
  it("reads new and legacy rows, skips sound-only rows and headers", () => {
    const doc = new DOMParser().parseFromString(fx("panel.html"), "text/html");
    const segs = parseTranscriptPanel(doc, 4000);
    expect(segs).toEqual([
      { start: 0, end: 7, text: "backend engineering is a very wide scope and when I say backend engineering it is" },
      { start: 7, end: 3665, text: "much more than building a set of crud apis" },
      { start: 3665, end: 4000, text: "tolerant & maintainable" },
    ]);
  });
  it("parses timestamps", () => {
    expect(parseTimestamp("0:07")).toBe(7);
    expect(parseTimestamp("1:01:05")).toBe(3665);
    expect(parseTimestamp("x")).toBeNaN();
  });
});

describe("misc", () => {
  it("videoIdFromUrl", () => {
    expect(videoIdFromUrl("https://www.youtube.com/watch?v=0Rwb4Xmlcwc&t=10")).toBe("0Rwb4Xmlcwc");
    expect(videoIdFromUrl("https://www.youtube.com/shorts/0Rwb4Xmlcwc")).toBe("0Rwb4Xmlcwc");
    expect(videoIdFromUrl("https://www.youtube.com/feed/subscriptions")).toBeNull();
  });
  it("clampToDuration trims overhanging cues and extends unknown duration", () => {
    const segs = [
      { start: 0, end: 5, text: "a" },
      { start: 5, end: 12, text: "b" },
    ];
    expect(clampToDuration(segs, 10)).toEqual({
      duration: 10,
      segments: [segs[0], { start: 5, end: 10, text: "b" }],
    });
    expect(clampToDuration(segs, 0).duration).toBe(12);
  });
});

// ------------------------------------------------------------ getTranscript with a fake main world

/** Install a fake main-world bridge; returns a teardown. */
function fakeMainWorld(handlers) {
  const listener = async (ev) => {
    const { id, op, args } = JSON.parse(ev.detail);
    let body;
    try {
      body = { ok: true, result: await handlers[op](args) };
    } catch (e) {
      body = { ok: false, error: String(e.message) };
    }
    document.dispatchEvent(new CustomEvent("skim:mw-res", { detail: JSON.stringify({ id, ...body }) }));
  };
  document.addEventListener("skim:mw-req", listener);
  return () => document.removeEventListener("skim:mw-req", listener);
}

describe("getTranscript (bridge)", () => {
  let teardown = () => {};
  afterEach(() => teardown());

  const tracks = json("tracks-aircAruvnKk.json").map((t) => ({ ...t, kind: t.kind || "" }));
  const info = { videoId: "aircAruvnKk", title: "NN", lengthSeconds: 1120, duration: 1120, adShowing: false, tracks };

  it("uses the pot from the player request to fetch the manual English track", async () => {
    const fetched = [];
    teardown = fakeMainWorld({
      info: () => info,
      pot: ({ videoId }) => ({ url: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&pot=P&c=WEB` }),
      fetchText: ({ url }) => {
        fetched.push(new URL(url));
        return { status: 200, text: fx("manual-en.json3.json") };
      },
    });
    const notes = [];
    const t = await getTranscript({ onProgress: (n) => notes.push(n) });
    expect(t).toMatchObject({ videoId: "aircAruvnKk", title: "NN", language: "en", kind: "manual", duration: 1120 });
    expect(t.segments).toHaveLength(14);
    expect(fetched[0].searchParams.get("pot")).toBe("P");
    expect(fetched[0].searchParams.has("kind")).toBe(false);
    expect(notes.length).toBeGreaterThan(0);
  });

  it("waits out ads, retries with a fresh token when the body is empty", async () => {
    let potCalls = 0;
    let fetches = 0;
    const freshFlags = [];
    teardown = fakeMainWorld({
      info: () => info,
      pot: ({ fresh }) => {
        freshFlags.push(!!fresh);
        return ++potCalls === 1 ? { status: "ad" } : { url: "/api/timedtext?v=aircAruvnKk&pot=P" };
      },
      fetchText: () => (++fetches === 1 ? { status: 200, text: "" } : { status: 200, text: fx("asr-lines-en.json3.json") }),
    });
    const notes = [];
    const t = await getTranscript({ onProgress: (n) => notes.push(n) });
    expect(t.segments).toHaveLength(9);
    expect(notes).toContain("waiting for the ad to finish");
    expect(freshFlags).toEqual([false, false, true]);
  });

  it('rejects with "no captions" when the video has none', async () => {
    teardown = fakeMainWorld({ info: () => ({ ...info, tracks: [] }) });
    await expect(getTranscript()).rejects.toThrow("no captions");
  });

  it("honours an AbortSignal", async () => {
    teardown = fakeMainWorld({ info: () => info, pot: () => ({ status: "ad" }) });
    const ac = new AbortController();
    const p = getTranscript({ signal: ac.signal });
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toThrow(/abort/i);
    const ac2 = new AbortController();
    ac2.abort();
    await expect(getTranscript({ signal: ac2.signal })).rejects.toThrow(/abort/i);
  });
});
