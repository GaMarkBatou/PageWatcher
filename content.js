(() => {
  const DEFAULT_SETTINGS = {
    watchMutations: true,
    reloadIntervalSec: 0,
    dedupeSec: 300,
    maxResultsPerScan: 20,
    scanOnLoad: true,
    notificationSound: "system"
  };

  const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "HEAD",
    "META",
    "LINK",
    "TITLE",
    "IFRAME",
    "OBJECT",
    "EMBED",
    "CANVAS"
  ]);

  let rules = [];
  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let ruleIntervals = new Map();
  let reloadInterval = null;
  let observer = null;
  let mutationTimer = null;
  let lastMutationScan = 0;
  const sentFingerprints = new Map();

  function storageGet(area, keys) {
    return new Promise((resolve) => chrome.storage[area].get(keys, resolve));
  }

  function cleanText(value, max = 1000) {
    return String(value || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  function cleanLines(value, maxLines = 8) {
    const seen = new Set();
    return String(value || "")
      .split(/\n+/)
      .map((line) => cleanText(line, 240))
      .filter(Boolean)
      .filter((line) => {
        const key = line.toLocaleLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, maxLines);
  }

  function normalize(value) {
    return String(value || "").toLocaleLowerCase();
  }

  function textMatches(haystack, needle) {
    const h = normalize(haystack);
    const n = normalize(needle);
    return n.length > 0 && h.includes(n);
  }

  function parseUrl(url) {
    try {
      return new URL(url);
    } catch (_error) {
      return null;
    }
  }

  function hostnameFromUrl(url) {
    const parsed = parseUrl(url);
    return parsed ? parsed.hostname.toLocaleLowerCase() : "";
  }

  function pageKeyFromUrl(url) {
    const parsed = parseUrl(url);
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return "";
    return `${parsed.origin.toLocaleLowerCase()}${parsed.pathname}`;
  }

  function currentPageKey() {
    return pageKeyFromUrl(location.href);
  }

  function getCandidatePageKeys() {
    const keys = new Set();
    const current = currentPageKey();
    if (current) keys.add(current);

    const referrerKey = pageKeyFromUrl(document.referrer);
    if (referrerKey) keys.add(referrerKey);

    return keys;
  }

  function getCandidateHosts() {
    const hosts = new Set();
    const current = hostnameFromUrl(location.href);
    if (current) hosts.add(current);
    const referrer = hostnameFromUrl(document.referrer);
    if (referrer) hosts.add(referrer);
    try {
      if (location.ancestorOrigins) {
        for (let index = 0; index < location.ancestorOrigins.length; index += 1) {
          const host = hostnameFromUrl(location.ancestorOrigins[index]);
          if (host) hosts.add(host);
        }
      }
    } catch (_error) {
      // Ignore restricted ancestor access.
    }
    return hosts;
  }

  function ruleMatchesCurrentPage(rule) {
    if (!rule || rule.scopeType === "all" || !rule.scopeType) return true;

    if (rule.scopeType === "page") {
      const scopePageKey = String(rule.scopePageKey || "");
      if (!scopePageKey) return false;
      return getCandidatePageKeys().has(scopePageKey);
    }

    // Backward compatibility for rules created by older versions.
    if (rule.scopeType === "site") {
      const scopeHost = String(rule.scopeHost || "").toLocaleLowerCase();
      if (!scopeHost) return false;
      return getCandidateHosts().has(scopeHost);
    }

    return true;
  }

  function isTopFrame() {
    try {
      return window.top === window.self;
    } catch (_error) {
      return false;
    }
  }

  function isProbablyVisible(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return true;
    if (element.closest("[hidden], [aria-hidden='true']")) return false;
    let current = element;
    let depth = 0;
    while (current && current.nodeType === Node.ELEMENT_NODE && depth < 6) {
      const tag = current.tagName;
      if (SKIP_TAGS.has(tag)) return false;
      const style = window.getComputedStyle(current);
      if (!style || style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      current = current.parentElement;
      depth += 1;
    }
    return true;
  }

  function safeInnerText(element) {
    if (!element) return "";
    let text = "";
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      text = element.value || element.textContent || element.getAttribute("aria-label") || element.placeholder || "";
    } else if ("innerText" in element) {
      text = element.innerText || element.textContent || "";
    } else {
      text = element.textContent || "";
    }
    return text;
  }

  function hashText(input) {
    let hash = 5381;
    const text = String(input || "");
    for (let i = 0; i < text.length; i += 1) {
      hash = ((hash << 5) + hash) + text.charCodeAt(i);
      hash &= 0xffffffff;
    }
    return (hash >>> 0).toString(36);
  }

  function pruneSentFingerprints(ttlSec) {
    const ttlMs = Math.max(0, Number(ttlSec || 0)) * 1000;
    const now = Date.now();
    const keepMs = Math.max(ttlMs, 10 * 60 * 1000);
    for (const [key, value] of sentFingerprints.entries()) {
      if (now - value > keepMs) sentFingerprints.delete(key);
    }
  }

  function wasRecentlySent(fingerprint) {
    pruneSentFingerprints(settings.dedupeSec);
    const ttlMs = Math.max(0, Number(settings.dedupeSec || 0)) * 1000;
    const now = Date.now();
    if (ttlMs > 0 && sentFingerprints.has(fingerprint) && now - sentFingerprints.get(fingerprint) < ttlMs) {
      return true;
    }
    sentFingerprints.set(fingerprint, now);
    return false;
  }

  function getDirectCells(row) {
    const children = Array.from(row.children || []);
    const direct = children.filter((child) => ["TD", "TH"].includes(child.tagName));
    if (direct.length) return direct;
    return Array.from(row.querySelectorAll("th, td"));
  }

  function extractTableHeaders(row) {
    const table = row.closest("table");
    if (!table) return [];

    const headerRows = Array.from(table.querySelectorAll("thead tr, tr")).slice(0, 3);
    for (const headerRow of headerRows) {
      if (headerRow === row) continue;
      const cells = getDirectCells(headerRow);
      if (cells.length && cells.some((cell) => cell.tagName === "TH")) {
        return cells.map((cell) => cleanText(safeInnerText(cell), 80));
      }
    }
    return [];
  }

  function formatLabelValues(labels, values) {
    const pairs = [];
    values.forEach((value, index) => {
      if (!value) return;
      const label = labels[index] || "";
      pairs.push(label ? `${label}: ${value}` : value);
    });
    return pairs;
  }

  function extractTableRow(row) {
    const values = getDirectCells(row).map((cell) => cleanText(safeInnerText(cell), 160)).filter(Boolean);
    const headers = extractTableHeaders(row);
    const pairs = formatLabelValues(headers, values);
    const summary = cleanText(pairs.slice(0, 5).join(" | "), 260) || cleanText(values.join(" | "), 260);
    const details = cleanText(pairs.length ? pairs.join("\n") : values.join("\n"), 1000);
    return {
      contextType: "tablazat sor",
      summary,
      details
    };
  }

  function extractRoleRow(row) {
    const cells = Array.from(row.querySelectorAll("[role='cell'], [role='gridcell'], [role='columnheader'], [role='rowheader']"));
    const values = (cells.length ? cells : Array.from(row.children || []))
      .map((cell) => cleanText(safeInnerText(cell), 160))
      .filter(Boolean);
    return {
      contextType: "grid sor",
      summary: cleanText(values.slice(0, 5).join(" | "), 260),
      details: cleanText(values.join("\n"), 1000)
    };
  }

  function getControlLabel(control) {
    if (!control) return "";
    if (control.labels && control.labels.length) {
      return cleanText(control.labels[0].innerText, 80);
    }
    return cleanText(
      control.getAttribute("aria-label") ||
      control.getAttribute("name") ||
      control.getAttribute("id") ||
      control.getAttribute("placeholder") ||
      "",
      80
    );
  }

  function extractFormValues(container) {
    if (!container || !container.querySelectorAll) return [];
    return Array.from(container.querySelectorAll("input, textarea, select"))
      .map((control) => {
        const value = cleanText(control.value || control.textContent || "", 160);
        if (!value) return "";
        const label = getControlLabel(control);
        return label ? `${label}: ${value}` : value;
      })
      .filter(Boolean)
      .slice(0, 8);
  }

  function extractLinks(container) {
    if (!container || !container.querySelectorAll) return [];
    return Array.from(container.querySelectorAll("a[href]"))
      .map((link) => {
        const label = cleanText(link.innerText || link.getAttribute("aria-label") || link.href, 80);
        return label ? `Link: ${label}` : "";
      })
      .filter(Boolean)
      .slice(0, 4);
  }

  function extractGeneric(container, typeName) {
    const lines = cleanLines(safeInnerText(container), 10);
    const formValues = extractFormValues(container);
    const links = extractLinks(container);
    const combined = [...lines, ...formValues, ...links]
      .filter(Boolean)
      .filter((value, index, arr) => arr.findIndex((item) => normalize(item) === normalize(value)) === index);

    return {
      contextType: typeName,
      summary: cleanText(combined.slice(0, 5).join(" | "), 260),
      details: cleanText(combined.join("\n"), 1000)
    };
  }

  function closestMeaningfulContainer(element) {
    const direct = element.closest([
      "li",
      "article",
      "section",
      "[role='listitem']",
      "[data-testid]",
      "[data-test]",
      "[data-card]",
      ".card",
      "[class*='card']",
      "[class*='Card']",
      "[class*='item']",
      "[class*='Item']",
      "[class*='row']",
      "[class*='Row']"
    ].join(","));

    if (direct && !["HTML", "BODY"].includes(direct.tagName)) return direct;

    let current = element;
    let best = element;
    let depth = 0;
    while (current && current.parentElement && depth < 6) {
      const textLength = cleanText(safeInnerText(current), 4000).length;
      if (textLength >= 30 && textLength <= 1500 && !["HTML", "BODY", "MAIN"].includes(current.tagName)) {
        best = current;
        break;
      }
      current = current.parentElement;
      depth += 1;
    }
    return best;
  }

  function extractContext(element) {
    if (!element) {
      return {
        contextType: "szovegkornyezet",
        summary: "Talalat az oldalon",
        details: ""
      };
    }

    const tableRow = element.closest("tr");
    if (tableRow) return extractTableRow(tableRow);

    const roleRow = element.closest("[role='row']");
    if (roleRow) return extractRoleRow(roleRow);

    const listItem = element.closest("li, [role='listitem']");
    if (listItem) return extractGeneric(listItem, "lista elem");

    const container = closestMeaningfulContainer(element);
    return extractGeneric(container || element, "kornyezet");
  }

  function buildMatch(rule, element, matchedText, reason) {
    const context = extractContext(element);
    const contextSeed = `${context.contextType}|${context.summary}|${context.details}`;
    const fingerprint = `${rule.id}|${currentPageKey() || location.href.split("#")[0]}|${hashText(contextSeed)}`;

    return {
      ruleId: rule.id,
      ruleText: rule.text,
      notify: rule.notify !== false,
      matchedText: cleanText(matchedText, 160),
      reason,
      url: location.href,
      frameUrl: location.href,
      frameLabel: isTopFrame() ? "fo oldal" : "iframe",
      pageTitle: document.title || "",
      contextType: context.contextType,
      summary: context.summary || cleanText(matchedText, 240),
      details: context.details || cleanText(matchedText, 1000),
      fingerprint
    };
  }

  function collectShadowRoots(baseRoot, out, maxRoots = 80) {
    const walker = document.createTreeWalker(baseRoot, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (SKIP_TAGS.has(node.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let node = walker.currentNode;
    while (node && out.length < maxRoots) {
      if (node.shadowRoot) {
        out.push(node.shadowRoot);
        collectShadowRoots(node.shadowRoot, out, maxRoots);
      }
      node = walker.nextNode();
    }
  }

  function getSearchRoots() {
    const roots = [document];
    if (document.documentElement) {
      collectShadowRoots(document.documentElement, roots);
    }
    return roots;
  }

  function scanTextNodes(root, rule, results, seenContextFingerprints, reason, remaining) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (!isProbablyVisible(parent)) return NodeFilter.FILTER_REJECT;
        const value = cleanText(node.nodeValue, 1000);
        if (!value) return NodeFilter.FILTER_REJECT;
        return textMatches(value, rule.text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    let node = walker.nextNode();
    while (node && results.length < remaining) {
      const element = node.parentElement;
      const match = buildMatch(rule, element, node.nodeValue, reason);
      if (!seenContextFingerprints.has(match.fingerprint)) {
        seenContextFingerprints.add(match.fingerprint);
        results.push(match);
      }
      node = walker.nextNode();
    }
  }

  function scanFormControls(root, rule, results, seenContextFingerprints, reason, remaining) {
    if (!root.querySelectorAll) return;
    const controls = Array.from(root.querySelectorAll("input, textarea, select, [contenteditable='true']"));
    for (const control of controls) {
      if (results.length >= remaining) return;
      if (!isProbablyVisible(control)) continue;
      const value = control.isContentEditable ? safeInnerText(control) : (control.value || control.textContent || "");
      if (!value || !textMatches(value, rule.text)) continue;
      const match = buildMatch(rule, control, value, reason);
      if (!seenContextFingerprints.has(match.fingerprint)) {
        seenContextFingerprints.add(match.fingerprint);
        results.push(match);
      }
    }
  }

  function scanRule(rule, reason) {
    if (!rule || rule.enabled === false || !cleanText(rule.text) || !ruleMatchesCurrentPage(rule)) return [];

    const roots = getSearchRoots();
    const results = [];
    const seen = new Set();
    const maxResults = Math.max(1, Number(settings.maxResultsPerScan || 20));

    for (const root of roots) {
      if (results.length >= maxResults) break;
      scanTextNodes(root, rule, results, seen, reason, maxResults);
      if (results.length >= maxResults) break;
      scanFormControls(root, rule, results, seen, reason, maxResults);
    }

    return results;
  }

  async function sendMatch(match) {
    if (wasRecentlySent(match.fingerprint)) return;
    try {
      chrome.runtime.sendMessage({ type: "PAGE_WATCHER_MATCH", match }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_error) {
      // The extension context can disappear during reload or extension updates.
    }
  }

  async function runScan(reason = "manual", onlyRuleId = null) {
    const enabledRules = rules.filter((rule) => rule && rule.enabled !== false && cleanText(rule.text));
    let count = 0;

    for (const rule of enabledRules) {
      if (onlyRuleId && rule.id !== onlyRuleId) continue;
      const matches = scanRule(rule, reason);
      count += matches.length;
      for (const match of matches) {
        sendMatch(match);
      }
    }

    return count;
  }

  function stopRuleIntervals() {
    for (const handle of ruleIntervals.values()) {
      clearInterval(handle);
    }
    ruleIntervals = new Map();
  }

  function startRuleIntervals() {
    stopRuleIntervals();
    for (const rule of rules) {
      if (!rule || rule.enabled === false || !cleanText(rule.text) || !ruleMatchesCurrentPage(rule)) continue;
      const seconds = Number(rule.scanIntervalSec || 0);
      if (seconds <= 0) continue;
      const handle = setInterval(() => runScan("idozitett", rule.id), Math.max(5, seconds) * 1000);
      ruleIntervals.set(rule.id, handle);
    }
  }

  function stopReloadInterval() {
    if (reloadInterval) {
      clearInterval(reloadInterval);
      reloadInterval = null;
    }
  }

  function hasMatchingEnabledRuleForPage() {
    return rules.some((rule) => rule && rule.enabled !== false && cleanText(rule.text) && ruleMatchesCurrentPage(rule));
  }

  function startReloadInterval() {
    stopReloadInterval();
    if (!isTopFrame()) return;
    if (!hasMatchingEnabledRuleForPage()) return;
    const seconds = Number(settings.reloadIntervalSec || 0);
    if (seconds <= 0) return;
    reloadInterval = setInterval(() => {
      try {
        window.location.reload();
      } catch (_error) {
        // Ignore reload failures on restricted pages.
      }
    }, Math.max(30, seconds) * 1000);
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (mutationTimer) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
  }

  function scheduleMutationScan() {
    if (!settings.watchMutations) return;
    const now = Date.now();
    const minGap = 1500;
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => {
      if (Date.now() - lastMutationScan < minGap) return;
      lastMutationScan = Date.now();
      runScan("valtozas");
    }, 600);
  }

  function startObserver() {
    stopObserver();
    if (!settings.watchMutations || !document.documentElement) return;
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "childList" || mutation.type === "characterData") {
          scheduleMutationScan();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function applyRuntimeConfig() {
    startRuleIntervals();
    startReloadInterval();
    startObserver();
  }

  async function loadConfig() {
    const data = await storageGet("sync", ["rules", "settings"]);
    rules = Array.isArray(data.rules) ? data.rules : [];
    settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
    applyRuntimeConfig();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.rules) {
      rules = Array.isArray(changes.rules.newValue) ? changes.rules.newValue : [];
    }
    if (changes.settings) {
      settings = Object.assign({}, DEFAULT_SETTINGS, changes.settings.newValue || {});
    }
    applyRuntimeConfig();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "PAGE_WATCHER_SCAN_NOW") return undefined;
    runScan("kezi").then((count) => {
      sendResponse({ ok: true, count });
    }).catch((error) => {
      sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
    });
    return true;
  });

  loadConfig().then(() => {
    if (settings.scanOnLoad !== false) {
      setTimeout(() => runScan("oldalbetoltes"), 600);
      setTimeout(() => runScan("kesleltetett"), 2500);
    }
  }).catch(() => {});
})();
