// Build unpacked extensions: dist/chrome (Chrome/Edge/Brave) and dist/firefox.
// Usage: npm run build            (both)   |   node scripts/build.mjs chrome
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "src");
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["chrome", "firefox"];

const ENTRIES = {
  "background.js": "src/background.js",
  "content.js": "src/content/index.js",
  "content-main.js": "src/content/main-world.js",   // YouTube page's MAIN world (caption token hook)
  "notes.js": "src/pages/notes/main.js",
  "options.js": "src/pages/options/main.js",
};

// Files copied as-is: [from (relative to ROOT), to (relative to dist/<target>)].
const COPIES = [
  ["src/pages/notes/notes.html", "notes.html"],
  ["src/pages/notes/notes.css", "notes.css"],
  ["src/pages/options/options.html", "options.html"],
  // Icon set: SKIM_ICONS=stone npm run build  (default: wordmark = "s" small, "skim" large)
  [`src/static/icon-sets/${process.env.SKIM_ICONS || "wordmark"}`, "icons"],
  // --- OCR assets (owned by the frames/OCR work) ---
  ...(await ocrCopies()),
];

async function ocrCopies() {
  const f = path.join(ROOT, "scripts", "ocr-assets.mjs");
  if (!fs.existsSync(f)) return [];
  const mod = await import(f);
  return mod.default ?? [];
}

// tesseract.js's browser defaults hard-code a jsdelivr URL for workerPath. Skim always passes
// local extension paths (src/lib/slides/ocr.js -> browserWorkerOptions),
// so swap that module out during bundling: no remote-code URL in dist/<target>/notes.js.
const localOcrDefaults = {
  name: "local-ocr-defaults",
  setup(build) {
    build.onLoad(
      { filter: /tesseract\.js[\\/]src[\\/]worker[\\/]browser[\\/]defaultOptions\.js$/ },
      () => ({
        contents: `"use strict";\nconst defaultOptions = require("../../constants/defaultOptions");\nmodule.exports = { ...defaultOptions };\n`,
        loader: "js",
      }),
    );
  },
};

// tesseract's copied worker script likewise carries CDN fallbacks for corePath/langPath. Skim
// always supplies local paths, so neutralize the URL prefixes in the copied file.
const OCR_COPY_REPLACEMENTS = [
  ["https://cdn.jsdelivr.net/npm/@tesseract.js-data/", "ocr/lang/"],
  ["https://cdn.jsdelivr.net/npm/tesseract.js-core@v", "ocr/"],
];
function scrubOcrCopy(to, buf) {
  if (to !== "ocr/worker.min.js") return buf;
  let s = buf.toString("utf8");
  for (const [from, to2] of OCR_COPY_REPLACEMENTS) s = s.split(from).join(to2);
  return Buffer.from(s, "utf8");
}

function manifestFor(target) {
  const m = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.base.json"), "utf8"));
  m.icons = { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" };
  m.action.default_icon = { 16: "icons/16.png", 32: "icons/32.png" };
  if (target === "firefox") {
    m.background = { scripts: ["background.js"], type: "module" };
    m.browser_specific_settings = {
      gecko: {
        id: "skim@sohammm-23.github.io",
        // 140 (not 128): Firefox's built-in data-collection consent needs 140+ on desktop, and AMO
        // policy requires a custom in-addon consent flow for installs on 139 and earlier.
        strict_min_version: "140.0",
        // Captions, OCR'd slide text and the user's question are sent to the AI provider the user
        // chose (Gemini or Groq) with the user's own key. Everything else stays local.
        data_collection_permissions: { required: ["websiteContent"] },
      },
      // data_collection_permissions is only understood by Firefox for Android 142+. Without this
      // key web-ext lint warns that the manifest key is unsupported by the minimum Android version.
      gecko_android: { strict_min_version: "142.0" },
    };
  } else {
    m.background = { service_worker: "background.js", type: "module" };
  }
  return m;
}

function copy(from, relTo, out) {
  if (!fs.existsSync(from)) return;
  const to = path.join(out, relTo);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.statSync(from).isFile() && relTo === "ocr/worker.min.js") {
    fs.writeFileSync(to, scrubOcrCopy(relTo, fs.readFileSync(from)));
    return;
  }
  fs.cpSync(from, to, { recursive: true });
}

for (const target of targets) {
  const out = path.join(ROOT, "dist", target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const existing = Object.entries(ENTRIES).filter(([, src]) => fs.existsSync(path.join(ROOT, src)));
  const common = { outdir: out, bundle: true, target: ["chrome120", "firefox128"],
                   sourcemap: "linked", logLevel: "warning", plugins: [localOcrDefaults] };
  const asEntries = (list) => Object.fromEntries(
    list.map(([name, src]) => [name.replace(/\.js$/, ""), path.join(ROOT, src)]));
  // content scripts are classic scripts -> iife; extension pages/background -> esm
  const isContent = ([n]) => n.startsWith("content");
  await esbuild.build({ ...common, format: "iife", entryPoints: asEntries(existing.filter(isContent)) });
  await esbuild.build({ ...common, format: "esm",
                        entryPoints: asEntries(existing.filter((e) => !isContent(e))) });
  for (const [from, to] of COPIES) copy(path.join(ROOT, from), to, out);
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifestFor(target), null, 2));
  console.log(`built dist/${target}`);
}
