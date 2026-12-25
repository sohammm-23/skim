// Throwaway live smoke test (burns a little Groq quota). Never prints the key.
// Usage: node scripts/smoke-notes.mjs [seconds=180]
import { readFileSync } from "node:fs";
import { createLLM, testKey } from "../src/lib/llm/index.js";
import { generateNotes } from "../src/lib/notes/engine.js";

const root = new URL("../../", import.meta.url);
const env = Object.fromEntries(
  readFileSync(new URL(".env", root), "utf8").split("\n")
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]),
);
const apiKey = env.GROQ_API_KEY || env.GROK_API_KEY;
if (!apiKey) throw new Error("no GROK_API_KEY/GROQ_API_KEY in .env");
const settings = { provider: "groq", apiKey };

const secs = Number(process.argv[2] || 180);
const t = JSON.parse(readFileSync(new URL("data/jobs/0Rwb4Xmlcwc/transcript.json", root), "utf8"));
const segments = t.segments.filter((s) => s.end <= secs);
const transcript = { videoId: "0Rwb4Xmlcwc", title: "smoke", language: "en", kind: "auto", duration: secs, segments };

console.log("testKey:", await testKey(settings));
const llm = createLLM(settings);
let t0 = Date.now();
const raw = await llm.complete({ system: "Reply with JSON {\"ok\": true}", user: "ping", json: true, temperature: 0 });
console.log(`single call: ${Date.now() - t0}ms ->`, raw.slice(0, 80));

t0 = Date.now();
const notes = await generateNotes(transcript, [], llm, {
  onProgress: (d, n, l) => console.log(`  [${d}/${n}] ${l}`),
  onRetry: (i) => console.log(`  retry ${i.label} attempt ${i.attempt} wait ${i.delayMs}ms: ${i.error.message}`),
});
console.log(`generateNotes: ${((Date.now() - t0) / 1000).toFixed(1)}s, ${segments.length} segments, ${notes.sections.length} section(s)`);
for (const s of notes.sections) console.log(`  - ${s.title} [${s.ts_start}-${s.ts_end}] points=${s.points.length} terms=${s.key_terms.length} qa=${s.qa.length}`);
console.log("master:", JSON.stringify({ intro: notes.master.intro, agenda: notes.master.agenda, recap: notes.master.recap.length, concepts: notes.master.concepts.length }));
