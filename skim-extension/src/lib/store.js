// OWNER: integrator. Per-video cache in IndexedDB (extension origin): notes + transcript.
// IndexedDB instead of chrome.storage.local because notes carry slide images (MBs).

const DB = "skim";
const STORE = "lectures";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "videoId" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const request = fn(t.objectStore(STORE));
      // request.result is undefined for a missing key: never fall back to the request itself.
      t.oncomplete = () => resolve(request.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/**
 * @param {string} videoId
 * @returns {Promise<{videoId:string, notes:import("../contracts.js").Notes,
 *   transcript:import("../contracts.js").Transcript, savedAt:string} | undefined>}
 */
export function getLecture(videoId) {
  return tx("readonly", (s) => s.get(videoId));
}

/** @param {{videoId:string, notes:object, transcript:object}} entry */
export function putLecture(entry) {
  return tx("readwrite", (s) => s.put({ ...entry, savedAt: new Date().toISOString() }));
}

export function deleteLecture(videoId) {
  return tx("readwrite", (s) => s.delete(videoId));
}
