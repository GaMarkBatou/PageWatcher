const DEFAULT_SETTINGS = {
  watchMutations: true,
  reloadIntervalSec: 0,
  dedupeSec: 300,
  maxResultsPerScan: 20,
  scanOnLoad: true,
  notificationSound: "custom"
};

const recentMatches = new Map();
const notificationTabs = new Map();

function storageGet(area, keys) {
  return new Promise((resolve) => chrome.storage[area].get(keys, resolve));
}

function storageSet(area, value) {
  return new Promise((resolve) => chrome.storage[area].set(value, resolve));
}

function normalizeSoundName(value) {
  return value === "system" ? "custom" : (value || "custom");
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, max = 220) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

async function ensureDefaults() {
  const syncData = await storageGet("sync", ["rules", "settings"]);
  const next = {};

  if (!Array.isArray(syncData.rules)) {
    next.rules = [];
  }

  const mergedSettings = Object.assign({}, DEFAULT_SETTINGS, syncData.settings || {});
  mergedSettings.notificationSound = normalizeSoundName(mergedSettings.notificationSound);
  next.settings = mergedSettings;
  await storageSet("sync", next);

  const localData = await storageGet("local", ["logs"]);
  if (!Array.isArray(localData.logs)) {
    await storageSet("local", { logs: [] });
  }
}

function isDuplicate(fingerprint, ttlSec) {
  const now = Date.now();
  const ttlMs = Math.max(0, Number(ttlSec || 0)) * 1000;

  for (const [key, value] of recentMatches.entries()) {
    if (now - value > Math.max(ttlMs, 10 * 60 * 1000)) {
      recentMatches.delete(key);
    }
  }

  if (ttlMs > 0 && recentMatches.has(fingerprint)) {
    const last = recentMatches.get(fingerprint);
    if (now - last < ttlMs) {
      return true;
    }
  }

  recentMatches.set(fingerprint, now);
  return false;
}

async function addLog(match) {
  const data = await storageGet("local", ["logs"]);
  const logs = Array.isArray(data.logs) ? data.logs : [];
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    time: nowIso(),
    ruleId: match.ruleId,
    ruleText: match.ruleText,
    url: match.url,
    title: match.pageTitle,
    frameUrl: match.frameUrl,
    frameLabel: match.frameLabel,
    contextType: match.contextType,
    summary: cleanText(match.summary, 400),
    details: cleanText(match.details, 1000)
  };

  logs.unshift(entry);
  await storageSet("local", { logs: logs.slice(0, 100) });
}

async function updateRuleLastFound(ruleId) {
  if (!ruleId) return;
  const data = await storageGet("sync", ["rules"]);
  const rules = Array.isArray(data.rules) ? data.rules : [];
  const updated = rules.map((rule) => {
    if (rule.id !== ruleId) return rule;
    return Object.assign({}, rule, { lastFoundAt: nowIso() });
  });
  await storageSet("sync", { rules: updated });
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || !chrome.offscreen.createDocument) return false;

  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  try {
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [offscreenUrl]
      });
      if (contexts && contexts.length > 0) return true;
    }

    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason ? chrome.offscreen.Reason.AUDIO_PLAYBACK : "AUDIO_PLAYBACK"],
      justification: "Talalati ertesiteshez valasztott hang lejatszasa."
    });
    return true;
  } catch (error) {
    if (String(error && error.message ? error.message : error).includes("Only a single offscreen document")) return true;
    return false;
  }
}

async function playCustomSound(sound) {
  const normalizedSound = normalizeSoundName(sound);
  if (!normalizedSound || normalizedSound === "none") return { ok: true };

  const ready = await ensureOffscreenDocument();
  if (!ready) return { ok: false, error: "Az offscreen audio nem erheto el ebben a Chrome-verzioban." };

  const message = { type: "PAGE_WATCHER_PLAY_SOUND", sound: normalizedSound };

  if (normalizedSound === "custom") {
    const localData = await storageGet("local", ["customSound"]);
    if (!localData.customSound || !localData.customSound.dataUrl) {
      return { ok: false, error: "Nincs feltoltott hang." };
    }
    message.customSound = {
      name: localData.customSound.name || "feltoltott hang",
      dataUrl: localData.customSound.dataUrl
    };
  }

  chrome.runtime.sendMessage(message, () => {
    void chrome.runtime.lastError;
  });
  return { ok: true };
}

function createNotification(match, sender, settings) {
  const notificationId = `page-watcher-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const title = cleanText(`Talalat: ${match.ruleText}`, 80);
  const frameNote = match.frameLabel ? ` (${match.frameLabel})` : "";
  const message = cleanText(`${match.summary || match.details || "Talalat az oldalon"}${frameNote}`, 220);

  notificationTabs.set(notificationId, {
    tabId: sender && sender.tab ? sender.tab.id : undefined,
    url: match.url
  });

  chrome.notifications.create(notificationId, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message,
    priority: 1,
    silent: true
  });

  playCustomSound(settings.notificationSound || "custom");
}

async function handleMatch(match, sender) {
  const syncData = await storageGet("sync", ["settings"]);
  const settings = Object.assign({}, DEFAULT_SETTINGS, syncData.settings || {});
  settings.notificationSound = normalizeSoundName(settings.notificationSound);

  const fingerprint = match.fingerprint || `${match.ruleId}|${match.url}|${match.summary}`;
  if (isDuplicate(fingerprint, settings.dedupeSec)) {
    return { ok: true, duplicate: true };
  }

  await addLog(match);
  await updateRuleLastFound(match.ruleId);

  if (match.notify !== false) {
    createNotification(match, sender, settings);
  }

  return { ok: true };
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureDefaults();
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  ensureDefaults();
});

chrome.action.onClicked.addListener((tab) => {
  if (chrome.sidePanel && chrome.sidePanel.open && tab && tab.id) {
    chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  const target = notificationTabs.get(notificationId);
  if (target && target.tabId !== undefined) {
    chrome.tabs.update(target.tabId, { active: true }).catch(() => {});
  } else if (target && target.url) {
    chrome.tabs.create({ url: target.url }).catch(() => {});
  }
  chrome.notifications.clear(notificationId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return undefined;

  if (message.type === "PAGE_WATCHER_MATCH") {
    handleMatch(message.match || {}, sender)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error && error.message ? error.message : error) }));
    return true;
  }

  if (message.type === "PAGE_WATCHER_TEST_SOUND") {
    const sound = normalizeSoundName(message.sound);
    playCustomSound(sound)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error && error.message ? error.message : error) }));
    return true;
  }

  if (message.type === "PAGE_WATCHER_SCAN_ACTIVE_TAB") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || tab.id === undefined) {
        sendResponse({ ok: false, error: "Nincs aktiv tab." });
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: "PAGE_WATCHER_SCAN_NOW" }, (response) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse(response || { ok: true });
        }
      });
    });
    return true;
  }

  return undefined;
});
