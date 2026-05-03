const DEFAULT_SETTINGS = {
  watchMutations: true,
  reloadIntervalSec: 0,
  dedupeSec: 300,
  maxResultsPerScan: 20,
  scanOnLoad: true,
  notificationSound: "system"
};

let rules = [];
let settings = Object.assign({}, DEFAULT_SETTINGS);
let logs = [];

const elements = {
  addRuleForm: document.getElementById("addRuleForm"),
  newRuleText: document.getElementById("newRuleText"),
  newRuleInterval: document.getElementById("newRuleInterval"),
  newRuleScope: document.getElementById("newRuleScope"),
  currentSiteHint: document.getElementById("currentSiteHint"),
  newRuleNotify: document.getElementById("newRuleNotify"),
  rulesTableBody: document.getElementById("rulesTableBody"),
  emptyRules: document.getElementById("emptyRules"),
  ruleRowTemplate: document.getElementById("ruleRowTemplate"),
  watchMutations: document.getElementById("watchMutations"),
  reloadInterval: document.getElementById("reloadInterval"),
  dedupeSec: document.getElementById("dedupeSec"),
  notificationSound: document.getElementById("notificationSound"),
  scanNow: document.getElementById("scanNow"),
  testSound: document.getElementById("testSound"),
  clearLogs: document.getElementById("clearLogs"),
  statusText: document.getElementById("statusText"),
  logsList: document.getElementById("logsList"),
  emptyLogs: document.getElementById("emptyLogs")
};

function storageGet(area, keys) {
  return new Promise((resolve) => chrome.storage[area].get(keys, resolve));
}

function storageSet(area, value) {
  return new Promise((resolve) => chrome.storage[area].set(value, resolve));
}

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response || { ok: true });
      }
    });
  });
}

function createId() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function pageKeyFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return "";
    return `${parsed.origin.toLocaleLowerCase()}${parsed.pathname}`;
  } catch (_error) {
    return "";
  }
}

function pageLabelFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return "";
    return `${parsed.hostname}${parsed.pathname}`.replace(/\/$/, "/");
  } catch (_error) {
    return "";
  }
}

function getActiveTabInfo() {
  return new Promise((resolve) => {
    if (!chrome.tabs || !chrome.tabs.query) {
      resolve({ url: "", hostname: "", pageKey: "", pageLabel: "" });
      return;
    }
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        resolve({ url: "", hostname: "", pageKey: "", pageLabel: "" });
        return;
      }
      const tab = tabs && tabs[0];
      const url = tab && tab.url ? tab.url : "";
      try {
        const parsed = new URL(url);
        const isSupported = /^https?:$/.test(parsed.protocol);
        resolve({
          url,
          hostname: isSupported ? parsed.hostname.toLocaleLowerCase() : "",
          pageKey: isSupported ? pageKeyFromUrl(url) : "",
          pageLabel: isSupported ? pageLabelFromUrl(url) : ""
        });
      } catch (_error) {
        resolve({ url, hostname: "", pageKey: "", pageLabel: "" });
      }
    });
  });
}

function formatScope(rule) {
  if (rule && rule.scopeType === "page" && rule.scopeLabel) {
    return rule.scopeLabel;
  }
  if (rule && rule.scopeType === "page" && rule.scopePageKey) {
    try {
      const parsed = new URL(rule.scopePageKey);
      return `${parsed.hostname}${parsed.pathname}`;
    } catch (_error) {
      return rule.scopePageKey;
    }
  }
  if (rule && rule.scopeType === "site" && rule.scopeHost) {
    return `${rule.scopeHost} (regi webhely szabaly)`;
  }
  return "Minden oldal";
}

function scopeTitle(rule) {
  if (rule && rule.scopeType === "page") {
    return `Csak ezen az oldalon: ${formatScope(rule)}. A ?parametereket es #reszeket nem veszi figyelembe.`;
  }
  if (rule && rule.scopeType === "site" && rule.scopeHost) {
    return `Regi szabaly: csak ezen a webhelyen: ${rule.scopeHost}`;
  }
  return "Minden oldalon keresi";
}

async function refreshCurrentSiteHint() {
  const tabInfo = await getActiveTabInfo();
  if (elements.currentSiteHint) {
    elements.currentSiteHint.textContent = tabInfo.pageLabel ? `${tabInfo.pageLabel} (? es # nelkul)` : "Nem tamogatott oldal";
  }
  if (elements.newRuleScope && !tabInfo.pageKey) {
    elements.newRuleScope.value = "all";
  }
  return tabInfo;
}


function cleanText(value, max = 1000) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function formatDateTime(iso) {
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("hu-HU", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatShortUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`.slice(0, 120);
  } catch (_error) {
    return cleanText(url, 120);
  }
}

function setStatus(message, isError = false) {
  elements.statusText.textContent = message || "";
  elements.statusText.style.color = isError ? "var(--danger)" : "var(--muted)";
  if (message) {
    setTimeout(() => {
      if (elements.statusText.textContent === message) elements.statusText.textContent = "";
    }, 4000);
  }
}

async function saveRules() {
  await storageSet("sync", { rules });
}

async function saveSettings() {
  await storageSet("sync", { settings });
}

function getRule(ruleId) {
  return rules.find((rule) => rule.id === ruleId);
}

function renderRules() {
  elements.rulesTableBody.textContent = "";
  elements.emptyRules.classList.toggle("hidden", rules.length > 0);

  const fragment = document.createDocumentFragment();
  for (const rule of rules) {
    const node = elements.ruleRowTemplate.content.firstElementChild.cloneNode(true);
    const enabled = node.querySelector(".rule-enabled");
    const text = node.querySelector(".rule-text");
    const interval = node.querySelector(".rule-interval");
    const scopeBadge = node.querySelector(".scope-badge");
    const notify = node.querySelector(".rule-notify");
    const lastFound = node.querySelector(".last-found");
    const deleteButton = node.querySelector(".delete-rule");

    enabled.checked = rule.enabled !== false;
    text.value = rule.text || "";
    interval.value = String(rule.scanIntervalSec ?? 10);
    scopeBadge.textContent = formatScope(rule);
    scopeBadge.title = scopeTitle(rule);
    notify.checked = rule.notify !== false;
    lastFound.textContent = formatDateTime(rule.lastFoundAt);

    enabled.addEventListener("change", async () => {
      const current = getRule(rule.id);
      if (!current) return;
      current.enabled = enabled.checked;
      await saveRules();
    });

    text.addEventListener("change", async () => {
      const current = getRule(rule.id);
      if (!current) return;
      const nextText = cleanText(text.value, 300);
      if (!nextText) {
        text.value = current.text || "";
        setStatus("A keresett szoveg nem lehet ures.", true);
        return;
      }
      current.text = nextText;
      await saveRules();
    });

    interval.addEventListener("change", async () => {
      const current = getRule(rule.id);
      if (!current) return;
      current.scanIntervalSec = Number(interval.value);
      await saveRules();
    });

    notify.addEventListener("change", async () => {
      const current = getRule(rule.id);
      if (!current) return;
      current.notify = notify.checked;
      await saveRules();
    });

    deleteButton.addEventListener("click", async () => {
      rules = rules.filter((item) => item.id !== rule.id);
      await saveRules();
      renderRules();
    });

    fragment.appendChild(node);
  }

  elements.rulesTableBody.appendChild(fragment);
}

function renderSettings() {
  elements.watchMutations.checked = settings.watchMutations !== false;
  elements.reloadInterval.value = String(settings.reloadIntervalSec || 0);
  elements.dedupeSec.value = String(settings.dedupeSec ?? 300);
  elements.notificationSound.value = String(settings.notificationSound || "system");
}

function createLogNode(log) {
  const item = document.createElement("div");
  item.className = "log-item";

  const top = document.createElement("div");
  top.className = "log-top";

  const rule = document.createElement("div");
  rule.className = "log-rule";
  rule.textContent = log.ruleText || "Talalat";

  const time = document.createElement("div");
  time.className = "log-time";
  time.textContent = formatDateTime(log.time);

  const summary = document.createElement("div");
  summary.className = "log-summary";
  summary.textContent = log.summary || log.details || "Talalat az oldalon.";

  const url = document.createElement("a");
  url.className = "log-url";
  url.textContent = formatShortUrl(log.url || log.frameUrl || "");
  url.href = "#";
  url.addEventListener("click", (event) => {
    event.preventDefault();
    const targetUrl = log.url || log.frameUrl;
    if (targetUrl) chrome.tabs.create({ url: targetUrl });
  });

  top.append(rule, time);
  item.append(top, summary);
  if (url.textContent) item.append(url);
  return item;
}

function renderLogs() {
  elements.logsList.textContent = "";
  elements.emptyLogs.classList.toggle("hidden", logs.length > 0);
  const fragment = document.createDocumentFragment();
  for (const log of logs.slice(0, 50)) {
    fragment.appendChild(createLogNode(log));
  }
  elements.logsList.appendChild(fragment);
}

async function loadState() {
  const syncData = await storageGet("sync", ["rules", "settings"]);
  const localData = await storageGet("local", ["logs"]);
  rules = Array.isArray(syncData.rules) ? syncData.rules : [];
  settings = Object.assign({}, DEFAULT_SETTINGS, syncData.settings || {});
  logs = Array.isArray(localData.logs) ? localData.logs : [];
  renderRules();
  renderSettings();
  renderLogs();
}

async function addRule(event) {
  event.preventDefault();
  const text = cleanText(elements.newRuleText.value, 300);
  if (!text) {
    setStatus("Add meg a keresett szoveget.", true);
    elements.newRuleText.focus();
    return;
  }

  const tabInfo = await getActiveTabInfo();
  const wantsPageScope = elements.newRuleScope.value === "page" && tabInfo.pageKey;

  rules.unshift({
    id: createId(),
    enabled: true,
    text,
    scanIntervalSec: Number(elements.newRuleInterval.value),
    scopeType: wantsPageScope ? "page" : "all",
    scopePageKey: wantsPageScope ? tabInfo.pageKey : "",
    scopeLabel: wantsPageScope ? tabInfo.pageLabel : "",
    scopeHost: wantsPageScope ? tabInfo.hostname : "",
    notify: elements.newRuleNotify.checked,
    createdAt: new Date().toISOString()
  });

  await saveRules();
  elements.newRuleText.value = "";
  elements.newRuleText.focus();
  renderRules();
  setStatus("Kereses hozzaadva.");
}

async function updateSettingFromControls() {
  settings = Object.assign({}, settings, {
    watchMutations: elements.watchMutations.checked,
    reloadIntervalSec: Number(elements.reloadInterval.value),
    dedupeSec: Number(elements.dedupeSec.value),
    notificationSound: elements.notificationSound.value || "system",
    maxResultsPerScan: 20,
    scanOnLoad: true
  });
  await saveSettings();
  setStatus("Beallitasok mentve.");
}

async function scanNow() {
  elements.scanNow.disabled = true;
  setStatus("Kereses inditasa...");
  const response = await sendMessage({ type: "PAGE_WATCHER_SCAN_ACTIVE_TAB" });
  elements.scanNow.disabled = false;

  if (!response.ok) {
    setStatus(`Nem sikerult inditani: ${response.error || "ismeretlen hiba"}`, true);
    return;
  }

  const count = Number(response.count || 0);
  setStatus(count ? `Kesz. Talalatok: ${count}` : "Kesz. Nincs uj talalat.");
}


async function testSound() {
  elements.testSound.disabled = true;
  const response = await sendMessage({ type: "PAGE_WATCHER_TEST_SOUND", sound: elements.notificationSound.value || "system" });
  elements.testSound.disabled = false;

  if (!response.ok) {
    setStatus(`Nem sikerult lejatszani: ${response.error || "ismeretlen hiba"}`, true);
    return;
  }

  setStatus(elements.notificationSound.value === "none" ? "Nema ertesites beallitva." : "Hangteszt elkuldve.");
}

async function clearLogs() {
  logs = [];
  await storageSet("local", { logs: [] });
  renderLogs();
  setStatus("Talalatok torolve.");
}

elements.addRuleForm.addEventListener("submit", addRule);
elements.watchMutations.addEventListener("change", updateSettingFromControls);
elements.reloadInterval.addEventListener("change", updateSettingFromControls);
elements.dedupeSec.addEventListener("change", updateSettingFromControls);
elements.notificationSound.addEventListener("change", updateSettingFromControls);
elements.scanNow.addEventListener("click", scanNow);
elements.testSound.addEventListener("click", testSound);
elements.clearLogs.addEventListener("click", clearLogs);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    if (changes.rules) rules = Array.isArray(changes.rules.newValue) ? changes.rules.newValue : [];
    if (changes.settings) settings = Object.assign({}, DEFAULT_SETTINGS, changes.settings.newValue || {});
    renderRules();
    renderSettings();
  }
  if (area === "local" && changes.logs) {
    logs = Array.isArray(changes.logs.newValue) ? changes.logs.newValue : [];
    renderLogs();
  }
});

loadState().then(refreshCurrentSiteHint).catch((error) => {
  setStatus(`Betoltesi hiba: ${error && error.message ? error.message : error}`, true);
});

chrome.tabs.onActivated && chrome.tabs.onActivated.addListener(() => {
  refreshCurrentSiteHint();
});
chrome.tabs.onUpdated && chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.status === "complete") refreshCurrentSiteHint();
});
