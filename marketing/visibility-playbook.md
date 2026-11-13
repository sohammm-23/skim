# Phase 2 publish playbook — exact steps, in order

Everything below is copy-paste ready. Do them in this order over ~2 weeks.

## Day 0 — housekeeping (30 min, prerequisite for everything)

1. `git push origin main` (ships SEO README, diagram, marketing folder)
2. Activate the public demo:
   ```bash
   .venv/bin/python skim.py share 0Rwb4Xmlcwc
   ```
   → verify https://sohammm-23.github.io/skim/0Rwb4Xmlcwc.html opens. If 404:
   repo Settings → Pages → Source: gh-pages.
3. Repo About (⚙️ next to About):
   - Description: `Open-source video to notes converter — YouTube lectures →
     editable notes with diagrams, timestamps, Obsidian/Notion export. Local & free.`
   - Website: the demo URL above
   - Topics: `video-to-notes` `youtube-notes` `lecture-notes` `whisper` `obsidian`
     `notion` `study-notes` `ffmpeg` `python` `open-source`

## Day 1 — LinkedIn (already drafted: linkedin.md)

- Attach `~/Downloads/skim-architecture.png`, repo link in FIRST comment
- Reply to every comment within the first hour

## Day 2–3 — Reddit (drafted: reddit.md, one per day)

- r/SideProject first (friendliest to launches)
- Then r/ObsidianMD, then r/selfhosted
- Rules of survival: never post the same text twice, reply to comments
  genuinely, no link shorteners, don't mention the tool in other people's threads

## Day 4–5 — Show HN (drafted: show-hn.md)

- Post at ~7–9am US Eastern, Tue–Thu (never Fri/weekend)
- Title exactly: `Show HN: Skim – open-source video-to-notes converter (runs locally)`
- Answer every technical comment honestly; criticism upvotes honesty
- If it dies quietly: let it sit 2 weeks, you get one more shot via a
  second-chance pool (news.ycombinator.com/secondChancePool)

## Day 5–7 — dev.to article (drafted: devto-article.md)

- Paste, set canonical to none (original), tags: python, opensource, ffmpeg, ai
- Cover image: crop the architecture diagram
- This is your Google-indexed backlink — share it on X/LinkedIn after

## Week 2 — awesome-list PRs (drafted: awesome-prs.md)

- awesome-obsidian PR first (verified fit, 9.5k stars)
- awesome-llm-apps second (verify section layout first)
- Expect 1–2 weeks of review latency; ping once, politely

## Measurement (what "working" looks like)

| Signal | Where | Good at 2 weeks |
|--------|-------|-----------------|
| Stars | repo page | 15–40 (HN/Reddit dependent) |
| Visitors | Insights → Traffic | 300–1,500 unique |
| Clones | Insights → Traffic | 30–150 |
| Referrers | Insights → Traffic | github.io demo + reddit + linkedin present |
| Google | search your 3 long-tails in incognito | repo on page 1–2 for at least one |
| LLMs | ask Gemini/ChatGPT/Perplexity "open source tool that turns video lectures into obsidian notes" | not yet — needs the dev.to article + PRs merged (weeks 4–8) |

If signals lag: the bottleneck is almost always the demo GIF. Record
`skim.py` running end-to-end (screen + the notes rendering) as a 20s GIF and
top the README with it.
