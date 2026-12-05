/* global chrome */

const MSG_START = "UNDISTURBED_REMOVE_START";
const MSG_STOP = "UNDISTURBED_REMOVE_STOP";
const MSG_STATUS = "UNDISTURBED_REMOVE_STATUS";
const MSG_ICON = "UNDISTURBED_REMOVE_ICON";
const MSG_PICK_START = "UNDISTURBED_PICK_START";
const MSG_PICK_STOP = "UNDISTURBED_PICK_STOP";
const MSG_PICK_STATUS = "UNDISTURBED_PICK_STATUS";
const MSG_PICKED = "UNDISTURBED_PICKED";
const PICKER_ATTR = "data-undisturbed-picker";

const PROTECTED = new Set(["HTML", "BODY", "HEAD"]);
const MIN_INTERVAL_MS = 100;
const MAX_REMOVALS_PER_SWEEP = 500;

let active = false;
let selectors = [];
let mode = "observer";
let intervalMs = 0;
let observer = null;
let intervalId = null;
let removedCount = 0;
let badgeNotifyTimer = null;
const BADGE_NOTIFY_MS = 100;

let pickModeActive = false;
let pickHighlightedEl = null;
let pickBannerEl = null;
let pickHighlightBoxEl = null;

if (!globalThis.__undisturbedRemoveBound) {
  globalThis.__undisturbedRemoveBound = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const type = message?.type;
    if (type === MSG_START) {
      try {
        const result = startTracking(message.payload || {});
        sendResponse({ ok: true, ...result });
      } catch (error) {
        sendResponse({ ok: false, error: error.message });
      }
      return true;
    }

    if (type === MSG_STOP) {
      const result = stopTracking();
      sendResponse({ ok: true, ...result });
      return true;
    }

    if (type === MSG_STATUS) {
      sendResponse({ ok: true, ...getStatus() });
      return true;
    }

    if (type === MSG_PICK_START) {
      try {
        startPickMode();
        sendResponse({ ok: true, pickModeActive: true });
      } catch (error) {
        sendResponse({ ok: false, error: error.message });
      }
      return true;
    }

    if (type === MSG_PICK_STOP) {
      stopPickMode();
      sendResponse({ ok: true, pickModeActive: false });
      return true;
    }

    if (type === MSG_PICK_STATUS) {
      sendResponse({ ok: true, pickModeActive });
      return true;
    }

    return false;
  });
}

function getStatus() {
  return {
    active,
    selectors: [...selectors],
    mode,
    intervalMs,
    removedCount
  };
}

function parseSelectors(raw) {
  if (!Array.isArray(raw)) {
    throw new Error("Selectors must be a list.");
  }
  const lines = raw
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean);
  if (!lines.length) {
    throw new Error("Add at least one CSS selector.");
  }
  const unique = [...new Set(lines)];
  for (const sel of unique) {
    try {
      document.querySelector(sel);
    } catch {
      throw new Error(`Invalid selector: ${sel}`);
    }
  }
  return unique;
}

function normalizeMode(value) {
  if (value === "interval") return "interval";
  return "observer";
}

function normalizeIntervalMs(value, useInterval) {
  if (!useInterval) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < MIN_INTERVAL_MS) {
    throw new Error(`Interval must be at least ${MIN_INTERVAL_MS} ms.`);
  }
  return Math.floor(n);
}

function startTracking(payload) {
  stopTracking(false, false);

  selectors = parseSelectors(payload.selectors);
  mode = normalizeMode(payload.mode);
  const useObserver = mode === "observer";
  const useInterval = mode === "interval";
  intervalMs = normalizeIntervalMs(payload.intervalMs, useInterval);

  const initialRemoved = sweep();
  removedCount += initialRemoved;
  active = true;

  if (useObserver) {
    observer = new MutationObserver(onMutations);
    const root = document.body || document.documentElement;
    if (root) {
      observer.observe(root, { childList: true, subtree: true });
    }
  }

  if (useInterval) {
    intervalId = setInterval(() => {
      const n = sweep();
      if (n) recordRemovals(n);
    }, intervalMs);
  }

  notifyToolbarIcon(true);
  return { ...getStatus(), initialRemoved };
}

function stopTracking(resetCount = true, notifyIcon = true) {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (intervalId != null) {
    clearInterval(intervalId);
    intervalId = null;
  }
  active = false;
  selectors = [];
  mode = "observer";
  intervalMs = 0;
  if (resetCount) removedCount = 0;
  if (notifyIcon) notifyToolbarIcon(false);
  return getStatus();
}

function notifyToolbarIcon(isActive) {
  const send = () => {
    try {
      chrome.runtime.sendMessage({
        type: MSG_ICON,
        active: isActive,
        removedCount: isActive ? removedCount : 0
      });
    } catch {
      // extension context unavailable
    }
  };

  if (!isActive) {
    if (badgeNotifyTimer != null) {
      clearTimeout(badgeNotifyTimer);
      badgeNotifyTimer = null;
    }
    send();
    return;
  }

  if (badgeNotifyTimer != null) clearTimeout(badgeNotifyTimer);
  badgeNotifyTimer = setTimeout(() => {
    badgeNotifyTimer = null;
    send();
  }, BADGE_NOTIFY_MS);
}

function onMutations(mutations) {
  let added = 0;
  for (const mutation of mutations) {
    if (!mutation.addedNodes.length) continue;
    for (const node of mutation.addedNodes) {
      added += removeFromNode(node);
    }
  }
  if (added) recordRemovals(added);
}

function recordRemovals(n) {
  if (!n) return;
  removedCount += n;
  if (active) notifyToolbarIcon(true);
}

function removeFromNode(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return 0;

  let count = 0;
  for (const sel of selectors) {
    try {
      if (node.matches && node.matches(sel) && safeRemove(node)) {
        count += 1;
        return count;
      }
      if (node.querySelectorAll) {
        const matches = node.querySelectorAll(sel);
        for (const el of matches) {
          if (safeRemove(el)) count += 1;
        }
      }
    } catch {
      // ignore invalid match edge cases
    }
  }
  return count;
}

function safeRemove(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (PROTECTED.has(el.tagName)) return false;
  el.remove();
  return true;
}

function sweep() {
  let count = 0;
  for (const sel of selectors) {
    if (count >= MAX_REMOVALS_PER_SWEEP) break;
    let nodes;
    try {
      nodes = document.querySelectorAll(sel);
    } catch {
      continue;
    }
    for (const el of nodes) {
      if (count >= MAX_REMOVALS_PER_SWEEP) break;
      if (safeRemove(el)) count += 1;
    }
  }
  return count;
}

function isPickerElement(el) {
  if (!(el instanceof Element)) return false;
  return Boolean(el.closest(`[${PICKER_ATTR}]`));
}

function startPickMode() {
  if (pickModeActive) return;
  pickModeActive = true;
  ensurePickUi();
  document.addEventListener("mousemove", onPickMouseMove, true);
  document.addEventListener("click", onPickClick, true);
  document.addEventListener("keydown", onPickKeyDown, true);
  window.addEventListener("scroll", onPickRepositionHighlight, true);
  window.addEventListener("resize", onPickRepositionHighlight, true);
}

function onPickRepositionHighlight() {
  if (pickHighlightedEl) setPickHighlight(pickHighlightedEl);
}

function stopPickMode() {
  if (!pickModeActive) return;
  pickModeActive = false;
  clearPickHighlight();
  document.removeEventListener("mousemove", onPickMouseMove, true);
  document.removeEventListener("click", onPickClick, true);
  document.removeEventListener("keydown", onPickKeyDown, true);
  window.removeEventListener("scroll", onPickRepositionHighlight, true);
  window.removeEventListener("resize", onPickRepositionHighlight, true);
  removePickUi();
}

function ensurePickUi() {
  if (!pickBannerEl) {
    pickBannerEl = document.createElement("div");
    pickBannerEl.setAttribute(PICKER_ATTR, "banner");
    pickBannerEl.style.cssText =
      "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
      "display:flex;align-items:center;gap:10px;max-width:min(92vw,520px);padding:10px 12px;" +
      "border:1px solid #0f766e;border-radius:10px;background:#042f2e;color:#99f6e4;" +
      "font:12px/1.35 'Segoe UI',system-ui,sans-serif;box-shadow:0 10px 28px rgb(0 0 0 / 45%);";

    const text = document.createElement("span");
    text.textContent =
      "Undisturbed pick: hover to highlight, click to add selector. Esc or Cancel to exit.";
    pickBannerEl.append(text);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.setAttribute(PICKER_ATTR, "cancel");
    cancelBtn.textContent = "Cancel";
    cancelBtn.style.cssText =
      "flex-shrink:0;border:1px solid #0f766e;border-radius:6px;padding:5px 10px;" +
      "background:#134e4a;color:#ccfbf1;font:inherit;font-weight:600;cursor:pointer;";
    cancelBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      stopPickMode();
    });
    pickBannerEl.append(cancelBtn);
    document.documentElement.append(pickBannerEl);
  }

  if (!pickHighlightBoxEl) {
    pickHighlightBoxEl = document.createElement("div");
    pickHighlightBoxEl.setAttribute(PICKER_ATTR, "highlight");
    pickHighlightBoxEl.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483646;" +
      "border:2px solid #14b8a6;border-radius:2px;box-sizing:border-box;display:none;";
    document.documentElement.append(pickHighlightBoxEl);
  }

  pickBannerEl.style.display = "flex";
}

function removePickUi() {
  pickBannerEl?.remove();
  pickHighlightBoxEl?.remove();
  pickBannerEl = null;
  pickHighlightBoxEl = null;
}

function onPickMouseMove(event) {
  if (!pickModeActive) return;
  const target = event.target;
  if (!(target instanceof Element) || isPickerElement(target)) {
    clearPickHighlight();
    return;
  }
  if (PROTECTED.has(target.tagName)) {
    clearPickHighlight();
    return;
  }
  setPickHighlight(target);
}

function onPickClick(event) {
  if (!pickModeActive) return;
  if (isPickerElement(event.target)) return;

  event.preventDefault();
  event.stopPropagation();

  const target = pickHighlightedEl;
  if (!(target instanceof Element)) return;
  if (PROTECTED.has(target.tagName)) return;

  const selector = generateSelector(target);
  if (!selector) return;

  stopPickMode();
  storePickResult(selector);
}

function onPickKeyDown(event) {
  if (!pickModeActive) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    stopPickMode();
  }
}

function setPickHighlight(el) {
  pickHighlightedEl = el;
  if (!pickHighlightBoxEl) return;
  const rect = el.getBoundingClientRect();
  pickHighlightBoxEl.style.display = "block";
  pickHighlightBoxEl.style.top = `${rect.top}px`;
  pickHighlightBoxEl.style.left = `${rect.left}px`;
  pickHighlightBoxEl.style.width = `${rect.width}px`;
  pickHighlightBoxEl.style.height = `${rect.height}px`;
}

function clearPickHighlight() {
  pickHighlightedEl = null;
  if (pickHighlightBoxEl) pickHighlightBoxEl.style.display = "none";
}

function generateSelector(el) {
  if (!(el instanceof Element)) return "";

  if (el.id) {
    const id = el.id.trim();
    if (id) {
      const idSel = `#${CSS.escape(id)}`;
      try {
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      } catch {
        // fall through
      }
    }
  }

  const segments = [];
  let current = el;
  while (current && current.nodeType === Node.ELEMENT_NODE) {
    if (current === document.documentElement) break;

    let segment = current.tagName.toLowerCase();
    if (current.id) {
      segment = `#${CSS.escape(current.id)}`;
      segments.unshift(segment);
      break;
    }

    const classList = Array.from(current.classList).filter(
      (name) => name && !name.startsWith("undisturbed-")
    );
    if (classList.length) {
      segment += classList.map((name) => `.${CSS.escape(name)}`).join("");
    }

    const parent = current.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter(
        (child) => child.tagName === current.tagName
      );
      if (sameTag.length > 1) {
        const index = sameTag.indexOf(current) + 1;
        segment += `:nth-of-type(${index})`;
      }
    }

    segments.unshift(segment);
    const candidate = segments.join(" > ");
    try {
      const matches = document.querySelectorAll(candidate);
      if (matches.length === 1 && matches[0] === el) return candidate;
    } catch {
      // keep building path
    }

    current = parent;
  }

  return segments.join(" > ");
}

function storePickResult(selector) {
  chrome.runtime.sendMessage({
    type: MSG_PICKED,
    selector,
    url: location.href
  });
}
