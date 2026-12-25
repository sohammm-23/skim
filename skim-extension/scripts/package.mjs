// Package builds for distribution (run `npm run build` first, or use `npm run package`).
//   release/skim-chrome-<version>.zip    Chrome / Edge / Brave (store upload or "Load unpacked")
//   release/skim-firefox-<version>.zip   Firefox Add-ons upload (AMO signs it)
//   release/skim-source-<version>.zip    source for AMO review (bundled code needs reproducible source)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "release");
const version = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "manifest.base.json"), "utf8")).version;

fs.mkdirSync(OUT, { recursive: true });

function zipDir(dir, zipPath) {
  if (!fs.existsSync(path.join(dir, "manifest.json"))) throw new Error(`${dir} has no manifest.json — run npm run build`);
  fs.rmSync(zipPath, { force: true });
  // zip from inside the folder so manifest.json sits at the archive root; skip source maps
  execFileSync("zip", ["-r", "-q", "-X", zipPath, ".", "-x", "*.map", "-x", ".DS_Store"], { cwd: dir });
  return zipPath;
}

const made = [
  zipDir(path.join(ROOT, "dist", "chrome"), path.join(OUT, `skim-chrome-${version}.zip`)),
  zipDir(path.join(ROOT, "dist", "firefox"), path.join(OUT, `skim-firefox-${version}.zip`)),
];

// Source archive: tracked files only (git), so it matches what reviewers can rebuild.
const src = path.join(OUT, `skim-source-${version}.zip`);
fs.rmSync(src, { force: true });
execFileSync("git", ["archive", "--format=zip", "-o", src, "HEAD", "."], { cwd: ROOT });
made.push(src);

for (const f of made) console.log(`${path.relative(ROOT, f)}  ${(fs.statSync(f).size / 1e6).toFixed(1)} MB`);
