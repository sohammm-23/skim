// OWNER: viewer agent. Options page: provider, key, model, diagrams toggle; save + test key.
import { SETTINGS_KEY } from "../../contracts.js";
import { testKey } from "../../lib/llm/index.js";

/** @typedef {import("../../contracts.js").Settings} Settings */

/** @type {any} */
const ext = /** @type {any} */ (globalThis).browser ?? /** @type {any} */ (globalThis).chrome;

const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
const form = $("form"), apiKey = $("apiKey"), showKey = $("showKey"), model = $("model");
const diagrams = $("diagrams"), save = $("save"), test = $("test"), msg = $("msg"), keyHint = $("keyHint");

const HINTS = {
  gemini: "Gemini keys usually start with “AIza”.",
  groq: "Groq keys usually start with “gsk_”.",
};

/** @returns {"gemini"|"groq"} */
function provider() {
  const r = /** @type {HTMLInputElement|null} */ (form.querySelector("input[name=provider]:checked"));
  return r && r.value === "groq" ? "groq" : "gemini";
}

/** @returns {Settings} */
function readForm() {
  const s = /** @type {Settings} */ ({
    provider: provider(),
    apiKey: apiKey.value.trim(),
    diagrams: diagrams.checked,
  });
  const m = model.value.trim();
  if (m) s.model = m;
  return s;
}

function syncProvider() {
  const p = provider();
  keyHint.textContent = HINTS[p];
  document.querySelectorAll("#howto [data-for]").forEach((el) => {
    /** @type {HTMLElement} */ (el).hidden = el.getAttribute("data-for") !== p;
  });
}

/** @param {string} text @param {"ok"|"bad"|"busy"|""} [kind] */
function say(text, kind = "") {
  msg.textContent = text;
  msg.className = kind;
}

async function load() {
  /** @type {Partial<Settings>} */
  let s = {};
  try {
    const got = await ext.storage.local.get(SETTINGS_KEY);
    s = (got && got[SETTINGS_KEY]) || {};
  } catch (e) {
    say("Couldn't read saved settings.", "bad");
  }
  const p = s.provider === "groq" ? "groq" : "gemini";
  const radio = form.querySelector(`input[name=provider][value=${p}]`);
  if (radio) radio.checked = true;
  apiKey.value = typeof s.apiKey === "string" ? s.apiKey : "";
  model.value = typeof s.model === "string" ? s.model : "";
  diagrams.checked = s.diagrams !== false;
  syncProvider();
  if (!apiKey.value) {
    /** @type {HTMLDetailsElement} */ ($("howto")).open = true;
    apiKey.focus();
  }
}

form.addEventListener("change", (/** @type {Event} */ e) => {
  if (/** @type {HTMLInputElement} */ (e.target).name === "provider") syncProvider();
  say("");
});
apiKey.addEventListener("input", () => say(""));

showKey.addEventListener("click", () => {
  const show = apiKey.type === "password";
  apiKey.type = show ? "text" : "password";
  showKey.textContent = show ? "hide" : "show";
  showKey.setAttribute("aria-pressed", String(show));
});

form.addEventListener("submit", async (/** @type {Event} */ e) => {
  e.preventDefault();
  const s = readForm();
  if (!s.apiKey) { say("Paste your API key first.", "bad"); apiKey.focus(); return; }
  save.disabled = true;
  try {
    await ext.storage.local.set({ [SETTINGS_KEY]: s });
    say("Saved ✓ — open a YouTube lecture and click the Skim button.", "ok");
  } catch (err) {
    say(`Couldn't save: ${errText(err)}`, "bad");
  } finally {
    save.disabled = false;
  }
});

test.addEventListener("click", async () => {
  const s = readForm();
  if (!s.apiKey) { say("Paste your API key first.", "bad"); apiKey.focus(); return; }
  test.disabled = true;
  say("Checking your key…", "busy");
  try {
    const r = await testKey(s);
    if (r && r.ok) say("Your key works ✓ — don't forget to Save.", "ok");
    else say(`That key didn't work: ${(r && r.message) || "unknown error"}`, "bad");
  } catch (err) {
    say(`Couldn't test the key: ${errText(err)}`, "bad");
  } finally {
    test.disabled = false;
  }
});

/** @param {unknown} err */
function errText(err) {
  return err && typeof err === "object" && "message" in err && err.message ? String(err.message) : "unknown error";
}

load();
