(() => {
  const DEFAULT_SETTINGS = {
    watchMutations: true,
    reloadIntervalSec: 0,
    dedupeSec: 300,
    maxResultsPerScan: 20,
    scanOnLoad: true,
    notificationSound: "custom"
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

  const SNOW_FIELD_TAGS = new Set([
    "now-input",
    "now-textarea",
    "now-select",
    "now-record-picker",
    "sn-record-picker"
  ]);

  const FIELD_SCAN_SELECTOR = [
    "input",
    "textarea",
    "select",
    "now-input",
    "now-textarea",
    "now-select",
    "now-record-picker",
    "sn-record-picker",
    "[role='textbox']",
    "[contenteditable='true']",
    "[contenteditable='plaintext-only']",
    "[contenteditable='']",
    "[aria-multiline='true']",
    ".ql-editor",
    ".tox-edit-area iframe",
    ".cke_editable"
  ].join(",");

  const SERVICE_NOW_CONTEXT_SELECTOR = [
    "tr",
    "[role='row']",
    "li",
    "[role='listitem']",
    "article",
    "section",
    "now-record-form",
    "now-form-section",
    "now-card",
    "now-template-card",
    "now-accordion",
    "[data-testid]",
    "[data-test]",
    "[data-card]",
    "[data-component-id]",
    "[data-form-field]",
    ".card",
    "[class*='card']",
    "[class*='Card']",
    "[class*='item']",
    "[class*='Item']",
    "[class*='row']",
    "[class*='Row']"
  ].join(",");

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
    if (composedClosest(element, "[hidden], [aria-hidden='true']", 12)) return false;
    let current = element;
    let depth = 0;
    while (current && current.nodeType === Node.ELEMENT_NODE && depth < 8) {
      const tag = current.tagName;
      if (SKIP_TAGS.has(tag)) return false;
      const style = window.getComputedStyle(current);
      if (!style || style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
      current = composedParent(current);
      depth += 1;
    }
    return true;
  }

  function nodeLocalName(node) {
    return String(node && node.localName ? node.localName : "").toLocaleLowerCase();
  }

  function isElementNode(node) {
    return !!node && node.nodeType === Node.ELEMENT_NODE;
  }

  function composedParent(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  function composedClosest(element, selector, maxDepth = 30) {
    let current = isElementNode(element) ? element : (element && element.parentElement ? element.parentElement : null);
    let depth = 0;
    while (current && depth < maxDepth) {
      try {
        if (current.matches && current.matches(selector)) return current;
      } catch (_error) {
        return null;
      }
      current = composedParent(current);
      depth += 1;
    }
    return null;
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(String(value));
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function rootQueryAll(root, selector) {
    if (!root || !root.querySelectorAll) return [];
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (_error) {
      return [];
    }
  }

  function deepQuerySelectorAll(selector, startRoot = document, maxRoots = 120) {
    const results = [];
    const roots = [startRoot];

    if (isElementNode(startRoot)) {
      try {
        if (startRoot.matches && startRoot.matches(selector)) results.push(startRoot);
      } catch (_error) {
        return results;
      }
      if (startRoot.shadowRoot) roots.push(startRoot.shadowRoot);
    }

    collectShadowRoots(startRoot, roots, maxRoots);

    for (const root of roots) {
      for (const item of rootQueryAll(root, selector)) {
        if (!results.includes(item)) results.push(item);
      }
    }

    return results;
  }

  function isServiceNowField(element) {
    return isElementNode(element) && SNOW_FIELD_TAGS.has(nodeLocalName(element));
  }

  function isFieldLike(element) {
    if (!isElementNode(element)) return false;
    const tag = nodeLocalName(element);
    if (["input", "textarea", "select"].includes(tag)) return true;
    if (isServiceNowField(element)) return true;
    if (element.isContentEditable) return true;
    if (element.getAttribute("role") === "textbox") return true;
    if (element.getAttribute("aria-multiline") === "true") return true;
    if (element.matches && element.matches(".ql-editor, .cke_editable")) return true;
    return false;
  }

  function readNativeControlValue(element) {
    if (!isElementNode(element)) return "";
    const tag = nodeLocalName(element);
    if (tag === "select") {
      const selected = Array.from(element.selectedOptions || [])
        .map((option) => cleanText(option.textContent || option.value, 160))
        .filter(Boolean);
      return selected.join(" | ") || cleanText(element.value || "", 160);
    }
    if (tag === "input" || tag === "textarea") {
      return cleanText(element.value || element.getAttribute("value") || "", 240);
    }
    return "";
  }

  function readCustomPropertyValue(element) {
    const props = ["displayValue", "selectedDisplayValue", "selectedLabel", "label", "value", "selectedValue"];
    for (const prop of props) {
      try {
        const raw = element[prop];
        if (typeof raw === "string" || typeof raw === "number") {
          const value = cleanText(raw, 240);
          if (value) return value;
        }
        if (raw && typeof raw === "object") {
          const nested = cleanText(raw.displayValue || raw.label || raw.name || raw.value || "", 240);
          if (nested) return nested;
        }
      } catch (_error) {
        // Ignore custom-element property access errors.
      }
    }
    return "";
  }

  function readAttributeValue(element) {
    const attrs = [
      "value",
      "display-value",
      "selected-display-value",
      "selected-label",
      "aria-valuetext",
      "aria-label",
      "placeholder",
      "title",
      "name"
    ];
    for (const attr of attrs) {
      const value = cleanText(element.getAttribute && element.getAttribute(attr), 240);
      if (value) return value;
    }
    return "";
  }

  function readRichTextValue(element) {
    if (!isElementNode(element)) return "";
    if (element.isContentEditable || element.getAttribute("role") === "textbox" || element.getAttribute("aria-multiline") === "true") {
      return cleanText(element.innerText || element.textContent || element.getAttribute("aria-label") || "", 500);
    }
    if (element.matches && element.matches(".ql-editor, .cke_editable")) {
      return cleanText(element.innerText || element.textContent || "", 500);
    }
    return "";
  }

  function readFieldValue(element, visited = new Set()) {
    if (!isElementNode(element) || visited.has(element)) return "";
    visited.add(element);

    const nativeValue = readNativeControlValue(element);
    if (nativeValue) return nativeValue;

    const richTextValue = readRichTextValue(element);
    if (richTextValue) return richTextValue;

    if (isServiceNowField(element)) {
      const propValue = readCustomPropertyValue(element);
      if (propValue) return propValue;

      const attrValue = readAttributeValue(element);
      if (attrValue) return attrValue;

      const innerControl = deepQuerySelectorAll(FIELD_SCAN_SELECTOR, element.shadowRoot || element, 20)
        .find((item) => item !== element && isProbablyVisible(item));
      const innerValue = innerControl ? readFieldValue(innerControl, visited) : "";
      if (innerValue) return innerValue;

      return cleanText(element.innerText || element.textContent || "", 500);
    }

    return "";
  }

  function safeInnerText(element) {
    if (!element) return "";

    const fieldValue = readFieldValue(element);
    if (fieldValue) return fieldValue;

    let text = "";
    if ("innerText" in element) {
      text = element.innerText || element.textContent || "";
    } else {
      text = element.textContent || "";
    }
    return text;
  }

  function getAccessibleLabel(control) {
    if (!isElementNode(control)) return "";

    if (control.labels && control.labels.length) {
      const text = cleanText(control.labels[0].innerText || control.labels[0].textContent, 80);
      if (text) return text;
    }

    const labelledBy = control.getAttribute("aria-labelledby");
    if (labelledBy) {
      const label = labelledBy.split(/\s+/)
        .map((id) => document.getElementById(id))
        .map((node) => cleanText(node && (node.innerText || node.textContent), 80))
        .filter(Boolean)
        .join(" ");
      if (label) return label;
    }

    const id = control.getAttribute("id");
    if (id) {
      const label = rootQueryAll(document, `label[for="${cssEscape(id)}"]`)
        .map((node) => cleanText(node.innerText || node.textContent, 80))
        .find(Boolean);
      if (label) return label;
    }

    const attrs = [
      "label",
      "aria-label",
      "placeholder",
      "name",
      "data-label",
      "data-field-label",
      "data-field",
      "data-name",
      "data-testid",
      "data-test",
      "id"
    ];
    for (const attr of attrs) {
      const value = cleanText(control.getAttribute(attr), 80);
      if (value) return value;
    }

    const parent = composedClosest(control, ".form-group, .form-field, [data-field], [data-form-field], now-form-field, now-record-form-field", 8);
    if (parent) {
      const labelNode = deepQuerySelectorAll("label, [slot='label'], .label, [class*='label'], [class*='Label']", parent, 12)
        .find((node) => node !== control && cleanText(node.innerText || node.textContent, 80));
      const label = cleanText(labelNode && (labelNode.innerText || labelNode.textContent), 80);
      if (label) return label;
    }

    return "";
  }

  function evaluateXPath(xpath, contextNode = document) {
    if (!xpath) return null;
    try {
      const doc = contextNode.ownerDocument || document;
      const result = doc.evaluate(xpath, contextNode, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      return result.singleNodeValue && isElementNode(result.singleNodeValue) ? result.singleNodeValue : null;
    } catch (_error) {
      return null;
    }
  }

  function findFieldByDescriptor(descriptor = {}) {
    const roots = getSearchRoots();

    if (descriptor.element && isElementNode(descriptor.element)) return descriptor.element;

    if (descriptor.selector) {
      for (const root of roots) {
        const found = deepQuerySelectorAll(descriptor.selector, root, 80).find(isFieldLike);
        if (found) return found;
      }
    }

    if (descriptor.xpath) {
      for (const root of roots) {
        const found = evaluateXPath(descriptor.xpath, root);
        if (found && isFieldLike(found)) return found;
      }
    }

    const labelNeedle = normalize(descriptor.label || descriptor.name || descriptor.dataField || descriptor.placeholder || "");
    if (!labelNeedle) return null;

    const candidates = [];
    for (const root of roots) {
      candidates.push(...deepQuerySelectorAll(FIELD_SCAN_SELECTOR, root, 80));
    }

    return candidates.find((candidate) => {
      const labelText = normalize(getAccessibleLabel(candidate));
      const dataText = normalize([
        candidate.getAttribute("data-field"),
        candidate.getAttribute("data-name"),
        candidate.getAttribute("data-testid"),
        candidate.getAttribute("data-test"),
        candidate.getAttribute("name"),
        candidate.getAttribute("id"),
        candidate.getAttribute("placeholder"),
        candidate.getAttribute("aria-label")
      ].filter(Boolean).join(" "));
      return labelText.includes(labelNeedle) || dataText.includes(labelNeedle);
    }) || null;
  }

  function setNativeControlValue(element, value) {
    const tag = nodeLocalName(element);
    if (tag === "select") {
      element.value = String(value || "");
      return true;
    }

    if (tag !== "input" && tag !== "textarea") return false;

    const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && typeof descriptor.set === "function") {
      descriptor.set.call(element, String(value || ""));
    } else {
      element.value = String(value || "");
    }
    return true;
  }

  function dispatchValueEvents(element, value) {
    const text = String(value || "");
    try {
      element.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    } catch (_error) {
      element.dispatchEvent(new Event("beforeinput", { bubbles: true, composed: true }));
    }
    try {
      element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    } catch (_error) {
      element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    element.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, composed: true, key: "Unidentified" }));
  }

  function setFieldValueSafely(descriptor, value) {
    try {
      const field = findFieldByDescriptor(descriptor);
      if (!field) return { ok: true, applied: false, value: "" };

      const tag = nodeLocalName(field);
      let applied = false;

      if (["input", "textarea", "select"].includes(tag)) {
        applied = setNativeControlValue(field, value);
        dispatchValueEvents(field, value);
      } else if (field.isContentEditable || field.getAttribute("role") === "textbox" || field.matches(".ql-editor, .cke_editable")) {
        field.textContent = String(value || "");
        dispatchValueEvents(field, value);
        applied = true;
      } else if (isServiceNowField(field)) {
        try { field.value = String(value || ""); applied = true; } catch (_error) {}
        try { field.setAttribute("value", String(value || "")); } catch (_error) {}

        const inner = deepQuerySelectorAll(FIELD_SCAN_SELECTOR, field.shadowRoot || field, 20)
          .find((item) => item !== field && isFieldLike(item));
        if (inner) {
          const innerResult = setFieldValueSafely({ element: inner }, value);
          applied = applied || !!innerResult.applied;
        }
        dispatchValueEvents(field, value);
      }

      return { ok: true, applied, value: applied ? String(value || "") : "" };
    } catch (error) {
      return { ok: true, applied: false, value: "", error: String(error && error.message ? error.message : error) };
    }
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
    return deepQuerySelectorAll("th, td", row, 20);
  }

  function extractTableHeaders(row) {
    const table = composedClosest(row, "table", 12);
    if (!table) return [];

    const headerRows = deepQuerySelectorAll("thead tr, tr", table, 20).slice(0, 3);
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
    const cells = deepQuerySelectorAll("[role='cell'], [role='gridcell'], [role='columnheader'], [role='rowheader']", row, 20);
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
    return getAccessibleLabel(control);
  }

  function extractFormValues(container) {
    if (!container) return [];
    return deepQuerySelectorAll(FIELD_SCAN_SELECTOR, container, 60)
      .map((control) => {
        const value = cleanText(readFieldValue(control) || safeInnerText(control), 160);
        if (!value) return "";
        const label = getControlLabel(control);
        return label ? `${label}: ${value}` : value;
      })
      .filter(Boolean)
      .filter((value, index, arr) => arr.findIndex((item) => normalize(item) === normalize(value)) === index)
      .slice(0, 10);
  }

  function extractLinks(container) {
    if (!container) return [];
    return deepQuerySelectorAll("a[href]", container, 40)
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
    const direct = composedClosest(element, SERVICE_NOW_CONTEXT_SELECTOR, 18);

    if (direct && !["HTML", "BODY"].includes(direct.tagName)) return direct;

    let current = element;
    let best = element;
    let depth = 0;
    while (current && depth < 8) {
      const textLength = cleanText(safeInnerText(current), 4000).length;
      if (textLength >= 30 && textLength <= 1800 && !["HTML", "BODY", "MAIN"].includes(current.tagName)) {
        best = current;
        break;
      }
      current = composedParent(current);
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

    const tableRow = composedClosest(element, "tr", 18);
    if (tableRow) return extractTableRow(tableRow);

    const roleRow = composedClosest(element, "[role='row']", 18);
    if (roleRow) return extractRoleRow(roleRow);

    const listItem = composedClosest(element, "li, [role='listitem']", 18);
    if (listItem) return extractGeneric(listItem, "lista elem");

    const snowField = composedClosest(element, FIELD_SCAN_SELECTOR, 8);
    if (snowField && isFieldLike(snowField)) return extractGeneric(snowField, "ServiceNow mezo");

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

  function collectShadowRoots(baseRoot, out, maxRoots = 160) {
    if (!baseRoot || out.length >= maxRoots) return;

    if (isElementNode(baseRoot) && baseRoot.shadowRoot && !out.includes(baseRoot.shadowRoot)) {
      out.push(baseRoot.shadowRoot);
    }

    let walker;
    try {
      walker = document.createTreeWalker(baseRoot, NodeFilter.SHOW_ELEMENT, {
        acceptNode(node) {
          if (SKIP_TAGS.has(node.tagName)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
    } catch (_error) {
      return;
    }

    let node = walker.currentNode;
    while (node && out.length < maxRoots) {
      if (node.shadowRoot && !out.includes(node.shadowRoot)) {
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
    const controls = deepQuerySelectorAll(FIELD_SCAN_SELECTOR, root, 120);
    for (const control of controls) {
      if (results.length >= remaining) return;
      if (!isProbablyVisible(control)) continue;
      const value = readFieldValue(control) || safeInnerText(control);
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

    const observedRoots = new Set();
    const observeRoot = (root) => {
      if (!root || observedRoots.has(root)) return;
      try {
        observer.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["value", "display-value", "selected-display-value", "aria-label", "aria-valuetext"]
        });
        observedRoots.add(root);
      } catch (_error) {
        // Some roots can become unavailable while ServiceNow rerenders workspaces.
      }
    };

    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "childList") {
          for (const node of mutation.addedNodes || []) {
            if (isElementNode(node)) {
              if (node.shadowRoot) observeRoot(node.shadowRoot);
              const nestedRoots = [];
              collectShadowRoots(node, nestedRoots, 60);
              nestedRoots.forEach(observeRoot);
            }
          }
        }

        if (mutation.type === "childList" || mutation.type === "characterData" || mutation.type === "attributes") {
          scheduleMutationScan();
          break;
        }
      }
    });

    for (const root of getSearchRoots()) observeRoot(root === document ? document.documentElement : root);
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
    if (!message) return undefined;

    if (message.type === "PAGE_WATCHER_SCAN_NOW") {
      runScan("kezi").then((count) => {
        sendResponse({ ok: true, count });
      }).catch((error) => {
        sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
      });
      return true;
    }

    if (message.type === "PAGE_WATCHER_SET_FIELD_VALUE") {
      const result = setFieldValueSafely(message.target || {}, message.value || "");
      sendResponse(result);
      return true;
    }

    return undefined;
  });

  loadConfig().then(() => {
    if (settings.scanOnLoad !== false) {
      setTimeout(() => runScan("oldalbetoltes"), 600);
      setTimeout(() => runScan("kesleltetett"), 2500);
    }
  }).catch(() => {});
})();
