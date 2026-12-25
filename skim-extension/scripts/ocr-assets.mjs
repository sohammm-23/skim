// OCR assets copied into dist/<target>/ by scripts/build.mjs (MV3 forbids loading them from a CDN).
// [from (relative to skim-extension/), to (relative to dist/<target>/)]
// Paths must match src/lib/slides/ocr.js (OCR_DIR = "ocr").
export default [
  ["node_modules/tesseract.js/dist/worker.min.js", "ocr/worker.min.js"],
  // LSTM-only cores (oem 1). The SIMD build is used when WebAssembly SIMD is available.
  ["node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "ocr/tesseract-core-simd-lstm.wasm.js"],
  ["node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js", "ocr/tesseract-core-lstm.wasm.js"],
  // English LSTM model (the "best_int" model tesseract.js uses for oem 1)
  ["node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "ocr/lang/eng.traineddata.gz"],
];
