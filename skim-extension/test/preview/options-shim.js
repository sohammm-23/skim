// Fake chrome.storage for previewing the options page outside the extension.
const mem = {};
globalThis.chrome = { storage: { local: {
  get: async (k) => ({ [k]: mem[k] }),
  set: async (o) => { Object.assign(mem, o); },
} } };
await import("../../src/pages/options/main.js");
