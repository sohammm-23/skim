// Background (service worker on Chrome/Edge, event page on Firefox).
// Only job: when the user asks to skim a YouTube tab, open the notes page for it.
// All heavy work happens in the notes page (a normal tab: no 30 s service-worker idle limit).

const api = globalThis.browser ?? globalThis.chrome;

function isWatchUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname === "www.youtube.com" && u.pathname === "/watch" && u.searchParams.get("v");
  } catch {
    return false;
  }
}

async function openNotesFor(tab) {
  const params = new URLSearchParams({ tab: String(tab.id) });
  // Opened in the BACKGROUND: frame capture seeks the YouTube player, and browsers throttle or
  // freeze hidden tabs, so the user stays on the video (with a progress banner) until capture is
  // done. The notes page brings itself to the front when it's ready or needs the user.
  await api.tabs.create({
    url: api.runtime.getURL(`notes.html?${params}`),
    index: tab.index + 1,
    openerTabId: tab.id,
    active: false,
  });
}

api.action.onClicked.addListener(async (tab) => {
  if (tab?.id != null && isWatchUrl(tab.url)) {
    await openNotesFor(tab);
  } else {
    // Not on a video: show how to use it.
    await api.tabs.create({ url: api.runtime.getURL("notes.html?help=1") });
  }
});

// The "Skim" button injected next to the YouTube player.
api.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "skim:open" && sender.tab?.id != null) {
    openNotesFor(sender.tab);
  }
});

api.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "install") return;
  await api.tabs.create({ url: api.runtime.getURL("options.html?welcome=1") });
});
