// Preview page: real notes + status panel mock + toolbar mock + ask panel with a fake LLM.
import { renderNotes, enableEditing, editKey } from "../../src/pages/notes/render.js";
import { mountAsk } from "../../src/pages/notes/ask-ui.js";
import { buildIndex, answerQuestion } from "../../src/lib/ask/index.js";
import { notes, transcript } from "./data.js";

const params = new URLSearchParams(location.search);

if (params.has("status")) {
  const st = document.getElementById("status");
  st.hidden = false;
  st.querySelector(".status-title").textContent = "Skimming: " + notes.source.title;
  const steps = [
    ["done", "Reading captions", "31 min · auto captions"],
    ["done", "Finding diagrams", "34 slides"],
    ["active", "Reading slide text", "12 of 34", [12, 34]],
    ["pending", "Writing notes", ""],
    ["skipped", "Something optional", "turned off"],
  ];
  if (params.get("status") === "error") { steps[2][0] = "failed"; steps[2][2] = "stopped"; }
  for (const [state, label, detail, prog] of steps) {
    const li = document.createElement("li");
    li.className = "step"; li.dataset.state = state;
    const a = document.createElement("span"); a.className = "step-label"; a.textContent = label;
    const b = document.createElement("span"); b.className = "step-detail"; b.textContent = detail;
    li.append(a, b);
    if (prog && state === "active") { const p = document.createElement("progress"); p.className = "step-progress"; p.max = prog[1]; p.value = prog[0]; li.append(p); }
    st.querySelector(".status-steps").append(li);
  }
  if (params.get("status") === "error") {
    const e = st.querySelector(".status-error"); e.hidden = false;
    e.textContent = "Your Gemini key was rejected (401). Check it in settings.";
    for (const t of ["Open settings", "Try again", "Make notes without diagrams"]) {
      const b = document.createElement("button"); b.textContent = t; st.querySelector(".status-actions").append(b);
    }
  }
} else {
  const sheet = document.getElementById("sheet");
  renderNotes(sheet, notes);
  if (params.has("edit")) enableEditing(sheet, editKey(notes));
  const tb = document.getElementById("toolbar");
  tb.hidden = false;
  for (const t of ["Save as HTML", "Copy Markdown", "Regenerate", "Settings"]) {
    const b = document.createElement("button"); b.className = "tb"; b.textContent = t; tb.append(b);
  }
  const index = buildIndex(transcript, notes);
  const llm = { name: "fake", complete: async ({ user }) => {
    await new Promise((r) => setTimeout(r, 400));
    if (/weather/i.test(user)) return "NOT_FOUND";
    return "A **pre-flight** request is an `OPTIONS` request the browser sends to check CORS permissions before the real request [1]. It matters for latency and security [2, 3].";
  } };
  const ui = mountAsk(document.getElementById("ask-root"), {
    ask: (q) => (/fail/.test(q) ? Promise.reject(new Error("Gemini quota exceeded — try again in a minute.")) : answerQuestion(q, index, llm)),
    videoId: notes.source.videoId,
  });
  if (params.has("ask")) {
    ui.open();
    const form = ui.panel.querySelector("form"), input = form.querySelector("input");
    const qs = ["what is a pre-flight request?", "what's the weather in paris?", "explain routing (fail)"];
    (async () => {
      for (const q of qs) {
        input.value = q; form.requestSubmit();
        await new Promise((r) => setTimeout(r, 700));
      }
    })();
  }
}
