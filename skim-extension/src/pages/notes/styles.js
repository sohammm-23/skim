// OWNER: viewer agent. The notes-sheet look (GoodNotes-style), single source of truth.
// Used twice: render.js injects it into the notes page, exportHtml inlines it into the
// standalone file. notes.css only holds the page chrome (status, toolbar, ask panel).
// Ported from src/export/html_renderer.py CSS.

export const SHEET_CSS = `
:root{--ink:#1c1c1c;--paper:#fdf6df;--hl-def:#ffd97d;--hl-imp:#ffb3ab;--hl-mis:#b6e3b6;
--hl-exa:#cfe3ff;--accent:#7c5cff;--line:#e4d9b8;--muted:#7a7047;
--hand:'Segoe Print','Bradley Hand','Comic Sans MS','Chalkboard SE',Georgia,serif}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--hand);line-height:1.5}
.sheet{max-width:900px;margin:0 auto;padding:42px 38px 90px;font-family:var(--hand);
color:var(--ink);line-height:1.55;background-color:#fffbea;
background-image:linear-gradient(rgba(122,104,49,.07) 1px,transparent 1px),
linear-gradient(90deg,rgba(122,104,49,.07) 1px,transparent 1px);
background-size:26px 26px;box-shadow:0 0 22px rgba(0,0,0,.09);overflow-wrap:break-word}
.sheet h1.title{font-size:2.3em;text-align:center;color:#b020a0;margin:.2em 0 .15em;line-height:1.2}
.sheet .meta{text-align:center;color:var(--muted);font-size:.95em;margin:0 0 2em}
.sheet .meta a{color:var(--accent)}
.sheet .intro{font-size:1.05em}
.sheet h2.section{color:#5f79ff;border-bottom:2px dashed #5f79ff55;padding-bottom:4px;
margin-top:2.2em;font-size:1.55em;line-height:1.3}
.sheet h2.section .ts{vertical-align:middle;margin-left:.3em;font-size:.5em;padding:2px 9px}
.sheet h3.sub{font-size:1.08em;color:#5f4f2f;margin:1.3em 0 .4em}
.sheet .tldr{background:var(--hl-def);border-radius:6px;padding:4px 10px;font-size:1.04em;
-webkit-box-decoration-break:clone;box-decoration-break:clone;line-height:1.75}
.sheet ol.points{padding-left:1.4em}
.sheet ol.points li{margin:.45em 0}
.sheet ol.points li::marker{color:#5f79ff;font-weight:700}
.sheet mark{color:inherit;padding:0 .1em;border-radius:3px;
background:linear-gradient(transparent 45%,var(--hl-def) 45%)}
.sheet mark.hl-def{--hl:var(--hl-def)}.sheet mark.hl-imp{--hl:var(--hl-imp)}
.sheet mark.hl-mis{--hl:var(--hl-mis)}.sheet mark.hl-exa{--hl:var(--hl-exa)}
.sheet mark[class^=hl-]{background:linear-gradient(transparent 45%,var(--hl) 45%)}
.sheet .callout{border-left:6px solid;border-radius:8px;padding:8px 14px;margin:.9em 0;background:#fff9}
.sheet .callout b.label{display:block}
.sheet .callout ul{margin:.3em 0;padding-left:1.3em}
.sheet .c-definition{background:#fff8d9;border-color:#e0a800}
.sheet .c-important{background:#ffe4e1;border-color:#e05a4e}
.sheet .c-misconception{background:#e2f5e2;border-color:#3f8f3f}
.sheet .c-example{background:#e7efff;border-color:#4a6fe0}
.sheet figure.slide{margin:1.4em 0;text-align:center}
.sheet figure.slide img{max-width:100%;height:auto;border:8px solid #fff;border-radius:6px;
box-shadow:0 3px 10px rgba(0,0,0,.25);transform:rotate(-.4deg)}
.sheet figure.slide:nth-of-type(even) img{transform:rotate(.4deg)}
.sheet figcaption{font-size:.95em;color:#444;margin-top:.6em;text-align:left}
.sheet figcaption .ts{margin-right:.4em}
.sheet details.ocr{margin-top:.3em;font-size:.85em;color:#6b6142}
.sheet details.ocr summary{cursor:pointer;color:var(--muted)}
.sheet details.ocr p{margin:.3em 0 0;font-family:ui-monospace,Menlo,monospace;white-space:pre-wrap}
.sheet .ts{display:inline-block;font-family:ui-monospace,Menlo,monospace;font-size:.78em;color:#fff;
background:var(--accent);border-radius:10px;padding:1px 9px;text-decoration:none;
line-height:1.5;white-space:nowrap;font-weight:400}
.sheet a.ts:hover{background:#5b3df0}
.sheet details.qa{margin:.5em 0;padding:6px 12px;background:#fff9;border-radius:8px;border:1px dashed var(--line)}
.sheet details.qa summary{cursor:pointer;font-weight:700}
.sheet details.qa[open] summary{margin-bottom:.3em}
.sheet .recap{background:#fff8d9;border:2px solid var(--line);border-radius:10px;padding:10px 18px;margin:1em 0}
.sheet .recap ul{margin:.3em 0;padding-left:1.3em}
.sheet .gloss{width:100%;border-collapse:collapse;margin:.6em 0}
.sheet .gloss td{border-bottom:1px solid var(--line);padding:5px 8px;vertical-align:top}
.sheet .gloss td.term{color:#8c2a00;font-weight:700;width:30%}
.sheet .gloss td.termdef{color:#555}
.sheet .concepts span{display:inline-block;background:#efe9ff;border-radius:14px;padding:3px 12px;
margin:4px 3px;font-size:.95em}
.sheet .toc{background:#fff9;border:1px dashed var(--line);border-radius:10px;padding:12px 22px;margin:1em 0}
.sheet .toc ol{margin:.3em 0;padding-left:1.4em}
.sheet .toc a{color:var(--accent);text-decoration:none}
.sheet .toc a:hover{text-decoration:underline}
.sheet .toc .ts{font-size:.7em;margin-left:.4em;opacity:.85}
.sheet .empty{text-align:center;color:var(--muted)}
@media (max-width:640px){.sheet{padding:26px 16px 80px}.sheet h1.title{font-size:1.8em}
.sheet .gloss td.term{width:auto;white-space:normal}}
@media print{body{background:#fff}.sheet{box-shadow:none;max-width:none;padding:0}
.sheet details.qa{break-inside:avoid}.sheet figure.slide{break-inside:avoid}
.sheet figure.slide img{transform:none}}
`;

/** Extra rules only the exported (standalone, editable) file needs. */
export const EXPORT_CSS = `
main{padding:24px 12px}
.sheet[contenteditable]{outline:none}
.sheet[contenteditable]:focus{box-shadow:0 0 22px rgba(0,0,0,.09),0 0 0 2px rgba(124,92,255,.15)}
.editbar{position:fixed;right:18px;bottom:16px;display:flex;gap:10px;z-index:9;font-family:Georgia,serif}
.editbar button{border:0;border-radius:14px;padding:6px 14px;font-size:.85em;background:#fff;
color:#5f4f2f;box-shadow:0 2px 8px rgba(0,0,0,.18);cursor:pointer;font-family:inherit}
.editbar .saved{color:#6c9b4c;font-size:.78em;align-self:center}
@media print{.editbar{display:none}main{padding:0}}
`;
