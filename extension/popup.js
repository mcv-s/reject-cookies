const list = document.querySelector("#sites");
const status = document.querySelector("#status");
const trash = document.querySelector("#trash");
const clear = document.querySelector("#clear");
const confirmation = document.querySelector("#confirm-clear");
const scan = document.querySelector("#scan");
const scanStatus = document.querySelector("#scan-status");
const autoClick = document.querySelector("#auto-click");
const settingStatus = document.querySelector("#setting-status");

async function render() {
  const items = await chrome.storage.local.get(null);
  const sites = Object.keys(items).filter(key => key.startsWith("visited:") && items[key])
    .map(key => key.slice("visited:".length)).sort((a, b) => a.localeCompare(b));
  list.replaceChildren(...sites.map(site => {
    const item = document.createElement("li");
    item.textContent = site;
    return item;
  }));
  status.textContent = sites.length ? "" : "Sites appear after they’ve been open for more than 10 seconds.";
  trash.disabled = !sites.length;
  autoClick.checked = items.autoClick === true;
  autoClick.disabled = false;
}

function update() {
  render().catch(() => { status.textContent = "Couldn’t load visited sites."; });
}

update();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") update();
});

autoClick.addEventListener("change", async () => {
  const enabled = autoClick.checked;
  settingStatus.hidden = true;
  try {
    await chrome.storage.local.set({ autoClick: enabled });
  } catch {
    autoClick.checked = !enabled;
    settingStatus.textContent = "Couldn’t save auto-click.";
    settingStatus.hidden = false;
  }
});

trash.addEventListener("click", () => {
  confirmation.hidden = false;
  clear.focus();
});

document.querySelector("#cancel").addEventListener("click", () => {
  confirmation.hidden = true;
  trash.focus();
});

clear.addEventListener("click", async () => {
  clear.disabled = true;
  const cleared = await chrome.runtime.sendMessage({ type: "clear-visits" }).catch(() => false);
  clear.disabled = false;
  if (cleared) {
    confirmation.hidden = true;
    update();
  } else {
    status.textContent = "Couldn’t clear visited sites.";
  }
});

scan.addEventListener("click", async () => {
  scan.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tab.id, { type: "scan-tab" }, { frameId: 0 });
    window.close();
  } catch {
    scanStatus.hidden = false;
    scanStatus.textContent = "Open a website or reload the current page and try again.";
    scan.disabled = false;
  }
});
