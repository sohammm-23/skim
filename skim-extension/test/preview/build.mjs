// Throwaway preview harness for the viewer. Usage (from skim-extension/):
//   node test/preview/build.mjs   then serve test/preview/ and open preview.html / status.html / options.html
// Loads the real notes.json + transcript, inlines the slide JPEGs as data URLs.
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, "../..");
const REPO = path.resolve(EXT, "..");
const JOB = path.join(REPO, "data/jobs/0Rwb4Xmlcwc");

const notes = JSON.parse(fs.readFileSync(path.join(JOB, "notes/notes.json"), "utf8"));
notes.source = { videoId: "0Rwb4Xmlcwc", title: "Backend from First Principles — full course",
                 url: "https://www.youtube.com/watch?v=0Rwb4Xmlcwc" };
for (const s of notes.sections)
  for (const img of s.images) {
    const f = path.join(REPO, img.image);
    img.image = fs.existsSync(f) ? "data:image/jpeg;base64," + fs.readFileSync(f).toString("base64") : "";
  }
const transcript = { videoId: "0Rwb4Xmlcwc", title: notes.source.title, language: "en", kind: "auto",
  ...JSON.parse(fs.readFileSync(path.join(JOB, "transcript.json"), "utf8")) };

fs.writeFileSync(path.join(HERE, "data.js"),
  `export const notes = ${JSON.stringify(notes)};\nexport const transcript = ${JSON.stringify(transcript)};\n`);
fs.copyFileSync(path.join(EXT, "src/pages/notes/notes.css"), path.join(HERE, "notes.css"));

await esbuild.build({
  entryPoints: { "preview.bundle": path.join(HERE, "preview.js"), "options.bundle": path.join(HERE, "options-shim.js") },
  outdir: HERE, bundle: true, format: "esm", logLevel: "warning",
});

const { exportHtml } = await import(path.join(EXT, "src/pages/notes/render.js"));
fs.writeFileSync(path.join(HERE, "export.html"), exportHtml(notes));
const opt = fs.readFileSync(path.join(EXT, "src/pages/options/options.html"), "utf8")
  .replace('src="options.js"', 'src="options.bundle.js"');
fs.writeFileSync(path.join(HERE, "options.html"), opt);
console.log("preview built in", HERE);
