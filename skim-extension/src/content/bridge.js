// Bridge from the isolated-world content script to src/content/main-world.js (page MAIN world).
// Requests go out as `document` CustomEvent "skim:mw-req" {id, op, args} (JSON string) and come
// back as "skim:mw-res" {id, ok, result | error}. Strings only, so Chrome and Firefox behave alike.

const REQ = "skim:mw-req";
const RES = "skim:mw-res";

/** @param {AbortSignal} [signal] */
function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

let reqSeq = 0;

/**
 * Call an op in main-world.js. Rejects with Error("bridge timeout") if it isn't installed.
 * @param {string} op
 * @param {object} args
 * @param {{timeoutMs?: number, signal?: AbortSignal}} [o]
 */
export function callMainWorld(op, args, { timeoutMs = 3000, signal } = {}) {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const id = `skim-${Date.now().toString(36)}-${++reqSeq}`;
    const cleanup = () => {
      clearTimeout(timer);
      document.removeEventListener(RES, onRes);
      signal?.removeEventListener("abort", onAbort);
    };
    const onRes = (/** @type {Event} */ ev) => {
      const d = /** @type {CustomEvent} */ (ev).detail;
      if (typeof d !== "string") return;
      let msg;
      try {
        msg = JSON.parse(d);
      } catch {
        return;
      }
      if (!msg || msg.id !== id) return;
      cleanup();
      msg.ok ? resolve(msg.result) : reject(new Error(msg.error || "main-world error"));
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("bridge timeout"));
    }, timeoutMs);
    document.addEventListener(RES, onRes);
    signal?.addEventListener("abort", onAbort, { once: true });
    document.dispatchEvent(new CustomEvent(REQ, { detail: JSON.stringify({ id, op, args }) }));
  });
}
