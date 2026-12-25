/**
 * Shared contracts for the Skim extension. Every module codes against these.
 * Change them only by asking the integrator (they are the seams between agents).
 *
 * Data flow
 * ---------
 *  YouTube tab (content script, src/content/)
 *    captions.getTranscript()            -> Transcript
 *    frames.captureSlides(video, opts)   -> RawSlide[]      (pHash-grouped, JPEG data URLs)
 *        │  sent over a runtime Port to the notes page
 *        ▼
 *  Notes page (extension tab, src/pages/notes/) — the orchestrator
 *    ocr.ocrSlides(rawSlides)            -> Slide[]         (adds ocr_text)
 *    generateNotes(transcript, slides, llm, onProgress) -> Notes
 *    render(notes, ctx)                  -> DOM; exportHtml(notes, ctx) -> self-contained HTML string
 *    ask box: buildIndex(transcript, notes) + answerQuestion(q, index, llm) -> Answer
 *
 * Shapes mirror the Python pipeline (data/jobs/<id>/{transcript.json, slides/slides.json,
 * notes/notes.json}) so notes made by the extension and by the CLI are interchangeable.
 */

/**
 * @typedef {Object} Segment
 * @property {number} start   seconds
 * @property {number} end     seconds
 * @property {string} text
 */

/**
 * @typedef {Object} Transcript
 * @property {string} videoId          11-char YouTube id
 * @property {string} title            video title
 * @property {string} language         BCP-47 code of the track used, e.g. "en"
 * @property {"manual"|"auto"} kind    human captions or auto-generated (ASR)
 * @property {number} duration         seconds
 * @property {Segment[]} segments      ordered, non-overlapping as far as YouTube allows
 */

/**
 * A distinct still (slide/diagram) found in the video, before OCR.
 * @typedef {Object} RawSlide
 * @property {number} index        0-based, in time order
 * @property {number} ts_start     seconds the slide first appears
 * @property {number} ts_end       seconds it was last seen
 * @property {string} image        JPEG data URL, max 1400px wide
 */

/**
 * @typedef {RawSlide & { ocr_text: string }} Slide
 */

/**
 * notes.json — identical to src/components/notes_engine.py output.
 * @typedef {Object} Notes
 * @property {string} generated_at   ISO timestamp
 * @property {number} duration
 * @property {Section[]} sections
 * @property {Master} master
 * @property {{videoId:string,title:string,url:string}} [source]   extension-only addition
 *
 * @typedef {Object} Section
 * @property {string} title
 * @property {string} tldr
 * @property {number} ts_start
 * @property {number} ts_end
 * @property {string[]} points
 * @property {{term:string,definition:string}[]} key_terms
 * @property {{type:"definition"|"important"|"misconception"|"example",text:string}[]} callouts
 * @property {{q:string,a:string}[]} qa
 * @property {{image:string,ts_start:number,ts_end:number,ocr_text:string,caption:string}[]} images
 *
 * @typedef {Object} Master
 * @property {string} intro
 * @property {string[]} agenda
 * @property {string[]} recap
 * @property {string[]} misconceptions
 * @property {{term:string,definition:string}[]} glossary
 * @property {{name:string,oneliner:string}[]} concepts
 */

/**
 * The only way any module talks to a model. Providers live in src/lib/llm/.
 * @typedef {Object} LLM
 * @property {string} name   e.g. "gemini:gemini-2.5-flash"
 * @property {(req: {system: string, user: string, json?: boolean, temperature?: number, signal?: AbortSignal}) => Promise<string>} complete
 *   Resolves to the raw text reply. Throws LLMError on HTTP/auth/quota failures.
 */

export class LLMError extends Error {
  /**
   * @param {string} message  human-readable, shown in the UI
   * @param {{status?: number, kind?: "auth"|"quota"|"network"|"server"|"bad_response", retryAfter?: number}} [info]
   *   retryAfter: seconds the provider asked us to wait (429)
   */
  constructor(message, info = {}) {
    super(message);
    this.name = "LLMError";
    this.status = info.status;
    this.kind = info.kind;
    this.retryAfter = info.retryAfter;
  }
}

/**
 * Answer from the ask box.
 * @typedef {Object} Answer
 * @property {string} text          may contain [n] markers
 * @property {boolean} refused      true when the lecture doesn't cover it
 * @property {{n:number, start:number, section:string}[]} citations
 */

/**
 * Settings in chrome.storage.local under key "skim:settings".
 * @typedef {Object} Settings
 * @property {"gemini"|"groq"} provider
 * @property {string} apiKey
 * @property {string} [model]          provider default when empty
 * @property {boolean} [diagrams]      default true
 */
export const SETTINGS_KEY = "skim:settings";

/**
 * Port protocol between notes page and content script.
 * Notes page: chrome.tabs.connect(tabId, {name: PORT_NAME}) then posts {type:"collect", diagrams:boolean}.
 * Content script replies on the same port with, in order:
 *   {type:"progress", stage:"captions"|"frames", done:number, total:number, note?:string}  (any number)
 *   {type:"transcript", transcript: Transcript}
 *   {type:"slide", slide: RawSlide}                                                     (zero or more, streamed)
 *   {type:"done"}
 *   {type:"error", stage:string, message:string}                                        (terminal)
 * Notes page may post {type:"cancel"} at any time.
 */
export const PORT_NAME = "skim:collect";
