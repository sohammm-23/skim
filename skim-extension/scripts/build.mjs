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

function manifestFor(target) {
  const m = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.base.json"), "utf8"));
  m.icons = { 16: "icons/16.png", 32: "icons/32.png", 48: "icons/48.png", 128: "icons/128.png" };
  m.action.default_icon = { 16: "icons/16.png", 32: "icons/32.png" };
  if (target === "firefox") {
    m.background = { scripts: ["background.js"], type: "module" };
    m.browser_specific_settings = {
      gecko: { id: "skim@sohammm-23.github.io", strict_min_version: "128.0" },
    };
  } else {
    m.background = { service_worker: "background.js", type: "module" };
  }
  return m;
}

function copy(from, to) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

for (const target of targets) {
  const out = path.join(ROOT, "dist", target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const existing = Object.entries(ENTRIES).filter(([, src]) => fs.existsSync(path.join(ROOT, src)));
  const common = { outdir: out, bundle: true, target: ["chrome120", "firefox128"],
                   sourcemap: "linked", logLevel: "warning" };
  const asEntries = (list) => Object.fromEntries(
    list.map(([name, src]) => [name.replace(/\.js$/, ""), path.join(ROOT, src)]));
  // content scripts are classic scripts -> iife; extension pages/background -> esm
  const isContent = ([n]) => n.startsWith("content");
  await esbuild.build({ ...common, format: "iife", entryPoints: asEntries(existing.filter(isContent)) });
  await esbuild.build({ ...common, format: "esm",
                        entryPoints: asEntries(existing.filter((e) => !isContent(e))) });
  for (const [from, to] of COPIES) copy(path.join(ROOT, from), path.join(out, to));
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifestFor(target), null, 2));
  console.log(`built dist/${target}`);
}
