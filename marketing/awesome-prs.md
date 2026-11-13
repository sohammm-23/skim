# Awesome-list PRs — ready to submit

Rule of PRs: one list per PR, follow each list's CONTRIBUTING.md, add the entry
exactly where it belongs, never mass-spam. These two are verified real & fitting.

---

## PR 1 — awesome-obsidian (kmaasrud/awesome-obsidian, 9.5k⭐)

**Where:** `External Tools` section of README.md
**How:** fork → edit README.md in External Tools → PR titled "Add Skim"

Entry (alphabetical position: under S):

```markdown
- [Skim](https://github.com/sohammm-23/skim) - Convert YouTube lectures or local
  videos into structured, editable notes — including the diagrams shown in the
  video, captioned in context — written directly into your vault as wiki-linked
  notes.
```

PR body:

```markdown
Adds Skim under External Tools.

Skim converts YouTube lectures / local videos into structured notes and writes
them into the vault: one hub note per lecture plus wiki-linked notes per key
concept, so the graph grows with each processed lecture. Diagrams shown in the
video are extracted, OCR'd and captioned in context.

- Repo: https://github.com/sohammm-23/skim
- Example output: https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html
- Free/local: ffmpeg + tesseract + Whisper (Groq free tier); MIT-style licensing
  compatible with the list.

Let me know if the description should be trimmed to match house style.
```

---

## PR 2 — awesome-llm-apps (Shubhamsaboo/awesome-llm-apps) — verify section fit first

**Where:** their "AI Agents"/automation collection (check current README layout
before opening; entries there link repos with one-liners)

Entry draft:

```markdown
## 📝 Video → Notes Agent
**[Skim](https://github.com/sohammm-23/skim)** — Turns YouTube lectures / local
videos into structured study notes with timestamped Whisper transcription,
in-context diagram extraction (pHash + OCR), and multi-format export
(Obsidian/Notion/PDF). Runs locally on free-tier LLM APIs.
```

**Skip these (deliberately):** awesome-selfhosted (CLI ≠ self-hosted server app),
awesome-chatgpt-prompts (wrong category). One rejection pollutes the trail.

---

## Submission mechanics (either list)

1. Open the list repo → **Fork**
2. Edit README.md in the fork (GitHub web editor is fine)
3. Open PR with the body above
4. If no response in ~2 weeks, one polite ping comment on the PR
