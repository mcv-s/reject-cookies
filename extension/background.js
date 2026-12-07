const VISIT_MS = 10_000;
const OFFSCREEN_URL = chrome.runtime.getURL("vision.html");
const tabWork = new Map();
let creatingOffscreen;
let captureEpoch = 0;
let lastCapture = -Infinity;
let historyWork = Promise.resolve();

function withHistory(work) {
  const pending = historyWork.then(work);
  historyWork = pending.catch(() => {});
  return pending;
}

function siteOf(url) {
  const parsed = new URL(url);
  return /^https?:$/.test(parsed.protocol) ? parsed.hostname.replace(/^www\./, "") : null;
}

function forTab(tabId, work) {
  const pending = (tabWork.get(tabId) ?? Promise.resolve()).catch(() => {}).then(work);
  tabWork.set(tabId, pending);
  const release = () => {
    if (tabWork.get(tabId) === pending) tabWork.delete(tabId);
  };
  pending.then(release, release);
  return pending;
}

async function getVisit(tabId) {
  const key = `tab:${tabId}`;
  return (await chrome.storage.session.get(key))[key];
}

async function recordVisit(visit, now) {
  if (visit && now - visit.openedAt > VISIT_MS) {
    await withHistory(async () => {
      const { clearedAt = 0 } = await chrome.storage.local.get("clearedAt");
      if (visit.openedAt >= clearedAt) {
        await chrome.storage.local.set({ [`visited:${visit.site}`]: true });
      }
    });
  }
}

chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url, documentId, timeStamp }) => {
  if (frameId !== 0) return;
  forTab(tabId, async () => {
    const site = siteOf(url);
    const previous = await getVisit(tabId);
    await recordVisit(previous, timeStamp);
    const key = `tab:${tabId}`;
    if (!site) {
      await chrome.storage.session.remove(key);
      return;
    }
    const { clearedAt = 0 } = await chrome.storage.local.get("clearedAt");
    const openedAt = previous?.site === site && previous.openedAt >= clearedAt
      ? previous.openedAt : timeStamp;
    await chrome.storage.session.set({ [key]: { site, documentId, openedAt } });
  }).catch(console.warn);
});

chrome.tabs.onRemoved.addListener(tabId => {
  const closedAt = Date.now();
  forTab(tabId, async () => {
    await recordVisit(await getVisit(tabId), closedAt);
    await chrome.storage.session.remove(`tab:${tabId}`);
  }).catch(console.warn);
});

chrome.tabs.onActivated.addListener(() => { captureEpoch++; });
chrome.windows.onFocusChanged.addListener(() => { captureEpoch++; });

async function ensureOffscreen() {
  if (!creatingOffscreen) {
    creatingOffscreen = (async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [OFFSCREEN_URL]
      });
      if (!contexts.length) {
        await chrome.offscreen.createDocument({
          url: OFFSCREEN_URL,
          reasons: ["WORKERS"],
          justification: "Run local Mirage inference in a dedicated worker."
        });
      }
    })().finally(() => { creatingOffscreen = undefined; });
  }
  await creatingOffscreen;
}

async function canCapture(tab) {
  const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  const window = await chrome.windows.get(tab.windowId);
  return active?.id === tab.id && window.focused;
}

async function inspect(message, sender) {
  const { tab, documentId } = sender;
  const visit = await forTab(tab.id, () => getVisit(tab.id));
  if (visit?.documentId !== documentId) return { status: "skip" };
  if (!message.manual && !visit.eligible) return { status: "skip" };
  const epoch = captureEpoch;
  if (!await canCapture(tab) || epoch !== captureEpoch) return { status: "retry" };
  if (performance.now() - lastCapture < 550) return { status: "retry" };

  lastCapture = performance.now();
  const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const current = await forTab(tab.id, () => getVisit(tab.id));
  if (current?.documentId !== documentId || !await canCapture(tab) || epoch !== captureEpoch) {
    return { status: "retry" };
  }
  chrome.tabs.sendMessage(tab.id, { type: "captured", scanId: message.scanId }, { documentId }).catch(() => {});

  try {
    await ensureOffscreen();
    const result = await chrome.runtime.sendMessage({ type: "mirage", image, crop: message.crop });
    if (result?.error) throw new Error(result.error);
    return { status: "ready", vision: result };
  } catch (error) {
    console.warn("Local Mirage inference failed", error);
    return { status: "ready" };
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === "clear-visits" && sender.url === chrome.runtime.getURL("popup.html")) {
    withHistory(async () => {
      const keys = Object.keys(await chrome.storage.local.get(null));
      await chrome.storage.local.set({ clearedAt: Date.now() });
      await chrome.storage.local.remove(keys.filter(key => key.startsWith("visited:")));
    }).then(() => respond(true), () => respond(false));
    return true;
  }
  if (sender.frameId !== 0 || !sender.tab || !sender.url || !siteOf(sender.url)) return;
  if (message.type === "eligible") {
    forTab(sender.tab.id, async () => {
      const visit = await getVisit(sender.tab.id);
      if (visit?.documentId !== sender.documentId) return "retry";
      if (visit.eligible) return "new";
      const key = `visited:${visit.site}`;
      if ((await chrome.storage.local.get(key))[key]) return "visited";
      await chrome.storage.session.set({ [`tab:${sender.tab.id}`]: { ...visit, eligible: true } });
      return "new";
    }).then(respond, () => respond("retry"));
    return true;
  }
  if (message.type === "inspect") {
    inspect(message, sender).then(respond, () => respond({ status: "retry" }));
    return true;
  }
  if (message.type === "allow-auto-click") {
    const { tab, documentId } = sender;
    const epoch = captureEpoch;
    Promise.all([forTab(tab.id, () => getVisit(tab.id)), chrome.storage.local.get("autoClick"), canCapture(tab)])
      .then(([visit, settings, active]) => respond(Boolean(
        visit?.documentId === documentId && (visit.eligible || message.manual) &&
        settings.autoClick === true && active && epoch === captureEpoch
      )), () => respond(false));
    return true;
  }
  if (message.type === "visit") {
    forTab(sender.tab.id, async () => {
      const visit = await getVisit(sender.tab.id);
      if (visit?.documentId !== sender.documentId) return;
      const now = Date.now();
      const remaining = VISIT_MS - (now - visit.openedAt);
      if (remaining >= 0) return remaining + 1;
      await recordVisit(visit, now);
    }).then(respond, () => respond());
    return true;
  }
});
