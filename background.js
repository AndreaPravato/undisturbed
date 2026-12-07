import {
  MSG,
  STORAGE_KEYS,
  mergeFeatures
} from "./shared/defaults.js";
import {
  getFeatures,
  setFeatures,
  updateFeatures,
  storageGet,
  storageSet
} from "./shared/storage.js";
import {
  normalizeHostPatterns,
  hasRecoveryPermissions,
  urlMatchesHostPatterns,
  RECOVERY_LISTEN_URLS
} from "./shared/hosts.js";

const BADGE_COLOR = "#0d9488";
const ICON_DEFAULT = {
  16: "icons/icon-16.png",
  32: "icons/icon-32.png",
  48: "icons/icon-48.png",
  128: "icons/icon-128.png"
};
const ICON_ACTIVE = {
  16: "icons/icon-active-16.png",
  32: "icons/icon-active-32.png",
  48: "icons/icon-active-48.png",
  128: "icons/icon-active-128.png"
};

/** @type {Map<number, { count: number, until: number }>} */
const recoveryRetries = new Map();
/** @type {Map<number, { steps: object[], featuresSnapshot: object }>} */
const pendingRecoveryClicks = new Map();
/** @type {Map<number, number>} last recovery timestamp per tab */
const recoveryCooldownUntil = new Map();

let cachedFeatures = mergeFeatures(undefined);
let removeActiveTabs = new Set();
let webRequestListening = false;

async function refreshFeatureCache() {
  cachedFeatures = await getFeatures();
  return cachedFeatures;
}

/** @type {string[]} */
let listeningUrlFilters = [];

function onWebRequestCompleted(details) {
  maybeRecoverFromFailedRequest(details).catch((err) => {
    console.warn("[Undisturbed] recovery handler error", err);
  });
}

function detachWebRequestListenerSync() {
  if (!webRequestListening) return;
  try {
    chrome.webRequest.onCompleted.removeListener(onWebRequestCompleted);
  } catch {
    // ignore
  }
  webRequestListening = false;
  listeningUrlFilters = [];
}

/**
 * Attach with exact URL filters. Prefer granted host patterns over broad
 * http(s) wildcards so optional host grants actually deliver events.
 * @param {string[]} urls
 */
function attachWebRequestListenerSync(urls = RECOVERY_LISTEN_URLS) {
  if (!chrome.webRequest?.onCompleted) return false;
  const filters = (urls || []).filter(Boolean);
  if (!filters.length) return false;

  const same =
    webRequestListening &&
    filters.length === listeningUrlFilters.length &&
    filters.every((u, i) => u === listeningUrlFilters[i]);
  if (same) return true;

  detachWebRequestListenerSync();
  try {
    chrome.webRequest.onCompleted.addListener(onWebRequestCompleted, {
      urls: filters
    });
    webRequestListening = true;
    listeningUrlFilters = filters;
    return true;
  } catch (err) {
    console.warn("[Undisturbed] webRequest listener not attached", err);
    return false;
  }
}

/**
 * Ensure listener is attached for the user's host patterns when permitted.
 */
async function syncWebRequestListener() {
  const settings = (await refreshFeatureCache()).recovery403;
  const { patterns } = normalizeHostPatterns(settings.hostPatterns || []);

  if (!settings.enabled || !patterns.length) {
    detachWebRequestListenerSync();
    return { listening: false, patterns, active: false };
  }

  const allowed = await hasRecoveryPermissions(patterns).catch(() => false);
  if (!allowed) {
    detachWebRequestListenerSync();
    console.warn(
      "[Undisturbed] recovery enabled but host permission missing"
    );
    return { listening: false, patterns, missingPermissions: true, active: false };
  }

  // Use the user's patterns as the event filter (intersection with grants).
  const ok = attachWebRequestListenerSync(patterns);
  return {
    listening: ok,
    patterns,
    filters: listeningUrlFilters,
    missingPermissions: false,
    active: ok
  };
}

chrome.runtime.onInstalled.addListener(() => {
  syncWebRequestListener().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  syncWebRequestListener().catch(() => {});
});

chrome.permissions.onAdded.addListener((perms) => {
  const origins = perms?.origins || [];
  if (origins.length) {
    // Synchronously register for newly granted origins (MV3 wake-up).
    attachWebRequestListenerSync(origins);
  }
  syncWebRequestListener().catch(() => {});
});

chrome.permissions.onRemoved.addListener(() => {
  syncWebRequestListener().catch(() => {});
});

// Top-level: rehydrate listener from storage when SW starts (async, but also
 // permissions.onAdded / message handlers attach synchronously when needed).
syncWebRequestListener().catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[STORAGE_KEYS.features]) return;
  cachedFeatures = mergeFeatures(changes[STORAGE_KEYS.features].newValue);
  syncGlobalIcon().catch(() => {});
});

function anyFeatureActive(features = cachedFeatures) {
  return Boolean(
    features.noMoreTabs.enabled ||
      features.recovery403.enabled ||
      removeActiveTabs.size > 0
  );
}

async function syncGlobalIcon() {
  const active = anyFeatureActive();
  await chrome.action.setIcon({ path: active ? ICON_ACTIVE : ICON_DEFAULT });
}

function setTabIcon(tabId, active) {
  chrome.action.setIcon({
    tabId,
    path: active ? ICON_ACTIVE : ICON_DEFAULT
  });
}

function formatBadgeText(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return "";
  if (n > 9999) return "9999+";
  return String(n);
}

function clearTabBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: "" });
}

async function updateRemoveBadge(tabId, { active, removedCount = 0 }) {
  setTabIcon(tabId, active || anyFeatureActive());
  if (!active) {
    clearTabBadge(tabId);
    removeActiveTabs.delete(tabId);
    await syncGlobalIcon();
    return;
  }

  removeActiveTabs.add(tabId);
  const features = await getFeatures();
  if (!features.autoRemove.showBadgeCount) {
    clearTabBadge(tabId);
    await syncGlobalIcon();
    return;
  }

  const text = formatBadgeText(removedCount);
  chrome.action.setBadgeText({ tabId, text });
  if (text) {
    chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR });
  }
  await syncGlobalIcon();
}

/* -------------------- No More Tabs -------------------- */

async function activateNoMoreTabs(focusedTabId) {
  const tabId =
    focusedTabId ??
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id ??
    null;

  const features = await updateFeatures((f) => {
    f.noMoreTabs.enabled = true;
    f.noMoreTabs.focusedTabId = tabId;
  });
  await syncGlobalIcon();
  return features.noMoreTabs;
}

async function idleNoMoreTabs() {
  const features = await updateFeatures((f) => {
    f.noMoreTabs.enabled = false;
    f.noMoreTabs.focusedTabId = null;
  });
  await syncGlobalIcon();
  return features.noMoreTabs;
}

async function setFocusedTab(tabId) {
  const features = await updateFeatures((f) => {
    f.noMoreTabs.enabled = true;
    f.noMoreTabs.focusedTabId = tabId;
  });
  await syncGlobalIcon();
  return features.noMoreTabs;
}

async function handleTabCreated(tab) {
  if (tab.id == null) return;
  const features = await refreshFeatureCache();
  const nmt = features.noMoreTabs;
  if (!nmt.enabled || nmt.focusedTabId == null) return;

  const focusId = nmt.focusedTabId;
  chrome.tabs.update(focusId, { active: true }).catch(() => {});
  chrome.tabs
    .update(tab.id, { muted: true, highlighted: false })
    .catch(() => {});

  const delay = Math.max(0, Number(nmt.closeDelayMs) || 2000);
  setTimeout(() => {
    chrome.tabs.remove(tab.id).catch(() => {});
  }, delay);
}

function handleTabRemoved(tabId) {
  const nmt = cachedFeatures.noMoreTabs;
  if (nmt.enabled && nmt.focusedTabId === tabId) {
    idleNoMoreTabs().catch(() => {});
  }
  removeActiveTabs.delete(tabId);
  recoveryRetries.delete(tabId);
  pendingRecoveryClicks.delete(tabId);
  recoveryCooldownUntil.delete(tabId);
}

chrome.tabs.onCreated.addListener((tab) => {
  handleTabCreated(tab).catch((err) => {
    console.warn("[Undisturbed] tab-created handler failed", err);
  });
});
chrome.tabs.onRemoved.addListener(handleTabRemoved);

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    if (removeActiveTabs.has(tabId)) {
      removeActiveTabs.delete(tabId);
      clearTabBadge(tabId);
    }
  }

  if (changeInfo.status === "complete" && pendingRecoveryClicks.has(tabId)) {
    const pending = pendingRecoveryClicks.get(tabId);
    pendingRecoveryClicks.delete(tabId);
    runRecoveryClicks(tabId, pending.steps).catch((err) => {
      console.warn("[Undisturbed] recovery clicks failed", err);
    });
  }
});

/* -------------------- 403 Recovery -------------------- */

/**
 * @param {string} urlPath
 * @param {string[]} patterns
 */
function pathMatches(urlPath, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  const nonempty = patterns.map((p) => String(p || "").trim()).filter(Boolean);
  if (nonempty.length === 0) return true;

  return nonempty.some((pattern) => {
    if (pattern.includes("*")) {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*");
      try {
        return new RegExp(`^${escaped}$`, "i").test(urlPath);
      } catch {
        return urlPath.toLowerCase().includes(pattern.toLowerCase());
      }
    }
    return urlPath.toLowerCase().includes(pattern.toLowerCase());
  });
}

/**
 * @param {chrome.webRequest.WebResponseCacheDetails} details
 */
async function maybeRecoverFromFailedRequest(details) {
  const settings = (await refreshFeatureCache()).recovery403;
  if (!settings.enabled) return;
  if (details.tabId < 0) return;

  const { patterns: hostPatterns } = normalizeHostPatterns(
    settings.hostPatterns || []
  );
  if (!hostPatterns.length) return;
  if (!urlMatchesHostPatterns(details.url, hostPatterns)) return;

  const method = String(details.method || "GET").toUpperCase();
  const allowedMethods = (settings.methods || ["GET"]).map((m) =>
    String(m).toUpperCase()
  );
  if (!allowedMethods.includes(method)) return;

  const status = Number(details.statusCode);
  if (!(settings.statusCodes || [403]).includes(status)) return;

  let urlPath = details.url;
  try {
    const u = new URL(details.url);
    urlPath = `${u.pathname}${u.search}`;
  } catch {
    // keep full url
  }

  if (!pathMatches(urlPath, settings.pathPatterns)) return;

  if (settings.onlyActiveTab) {
    const [active] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true
    });
    if (!active || active.id !== details.tabId) return;
  }

  const now = Date.now();
  const coolUntil = recoveryCooldownUntil.get(details.tabId) || 0;
  if (now < coolUntil) return;

  const retry = recoveryRetries.get(details.tabId) || { count: 0, until: 0 };
  if (now > retry.until) {
    retry.count = 0;
  }
  if (retry.count >= (settings.maxRetriesPerTab || 3)) return;

  retry.count += 1;
  retry.until = now + Math.max(settings.cooldownMs || 15000, 5000) * 3;
  recoveryRetries.set(details.tabId, retry);
  recoveryCooldownUntil.set(
    details.tabId,
    now + Math.max(0, Number(settings.cooldownMs) || 15000)
  );

  const steps = (settings.clickSequence || [])
    .map((s) => ({
      selector: String(s.selector || "").trim(),
      delayMs: Math.max(0, Math.floor(Number(s.delayMs) || 0)),
      waitForMs: Math.max(0, Math.floor(Number(s.waitForMs) || 0))
    }))
    .filter((s) => s.selector);

  console.info(
    `[Undisturbed] recovery trigger tab=${details.tabId} status=${status} ${method} ${urlPath}`
  );

  await appendRecoveryLog({
    tabId: details.tabId,
    status,
    method,
    url: details.url,
    at: now
  });

  if (settings.refresh) {
    if (steps.length) {
      pendingRecoveryClicks.set(details.tabId, { steps });
    }
    try {
      await chrome.tabs.reload(details.tabId);
    } catch (err) {
      pendingRecoveryClicks.delete(details.tabId);
      console.warn("[Undisturbed] reload failed", err);
    }
    return;
  }

  if (steps.length) {
    await runRecoveryClicks(details.tabId, steps);
  }
}

async function appendRecoveryLog(entry) {
  const data = await storageGet([STORAGE_KEYS.recoveryLog]);
  const log = Array.isArray(data[STORAGE_KEYS.recoveryLog])
    ? data[STORAGE_KEYS.recoveryLog]
    : [];
  log.unshift(entry);
  await storageSet({ [STORAGE_KEYS.recoveryLog]: log.slice(0, 20) });
}

async function runRecoveryClicks(tabId, steps) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/recovery-actions.js"]
    });
  } catch (err) {
    console.warn("[Undisturbed] could not inject recovery script", err);
    return;
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: MSG.RECOVERY_RUN_CLICKS,
      steps
    });
  } catch (err) {
    console.warn("[Undisturbed] recovery message failed", err);
  }
}

/* -------------------- Messaging -------------------- */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) =>
      sendResponse({ ok: false, error: error?.message || String(error) })
    );
  return true;
});

async function handleMessage(message, sender) {
  const type = message?.type;

  if (type === MSG.PICKED && message.selector) {
    const tabId = sender.tab?.id;
    if (!tabId) return { ok: false, error: "No tab for pick result." };
    await storageSet({
      [STORAGE_KEYS.pickResult]: {
        selector: message.selector,
        tabId,
        url: message.url || sender.tab?.url || "",
        timestamp: Date.now()
      }
    });
    return { ok: true };
  }

  if (type === MSG.REMOVE_ICON) {
    const tabId = sender.tab?.id ?? message.tabId;
    if (!tabId) return { ok: false };
    await updateRemoveBadge(tabId, {
      active: Boolean(message.active),
      removedCount: message.removedCount
    });
    return { ok: true };
  }

  if (type === MSG.FEATURES_GET) {
    const features = await refreshFeatureCache();
    return { ok: true, features };
  }

  if (type === MSG.FEATURES_SET) {
    const incoming = message.features || {};
    if (incoming.recovery403?.enabled) {
      const { patterns, invalid } = normalizeHostPatterns(
        incoming.recovery403.hostPatterns || []
      );
      if (invalid.length) {
        return {
          ok: false,
          error: `Invalid domain pattern: ${invalid[0]}`
        };
      }
      if (!patterns.length) {
        return {
          ok: false,
          error:
            "Add at least one domain pattern to watch before enabling Fix failed media."
        };
      }
      incoming.recovery403 = {
        ...incoming.recovery403,
        hostPatterns: patterns
      };
    }
    const features = await setFeatures(incoming);
    cachedFeatures = features;
    const listen = await syncWebRequestListener();
    await syncGlobalIcon();
    return {
      ok: true,
      features,
      listening: listen.listening,
      missingPermissions: Boolean(listen.missingPermissions)
    };
  }

  if (type === MSG.NMT_GET) {
    const features = await refreshFeatureCache();
    return { ok: true, noMoreTabs: features.noMoreTabs };
  }

  if (type === MSG.NMT_ACTIVATE) {
    const noMoreTabs = await activateNoMoreTabs(message.focusedTabId);
    return { ok: true, noMoreTabs };
  }

  if (type === MSG.NMT_IDLE) {
    const noMoreTabs = await idleNoMoreTabs();
    return { ok: true, noMoreTabs };
  }

  if (type === MSG.NMT_SET) {
    if (message.focusedTabId != null) {
      const noMoreTabs = await setFocusedTab(message.focusedTabId);
      return { ok: true, noMoreTabs };
    }
    if (typeof message.closeDelayMs === "number") {
      const features = await updateFeatures((f) => {
        f.noMoreTabs.closeDelayMs = Math.max(
          0,
          Math.floor(message.closeDelayMs)
        );
      });
      return { ok: true, noMoreTabs: features.noMoreTabs };
    }
    if (typeof message.enabled === "boolean") {
      return message.enabled
        ? { ok: true, noMoreTabs: await activateNoMoreTabs() }
        : { ok: true, noMoreTabs: await idleNoMoreTabs() };
    }
    return { ok: false, error: "Nothing to update." };
  }

  if (type === MSG.RECOVERY_GET) {
    const features = await refreshFeatureCache();
    const data = await storageGet([STORAGE_KEYS.recoveryLog]);
    return {
      ok: true,
      recovery403: features.recovery403,
      log: data[STORAGE_KEYS.recoveryLog] || []
    };
  }

  if (type === MSG.RECOVERY_SET) {
    const features = await updateFeatures((f) => {
      if (message.recovery403 && typeof message.recovery403 === "object") {
        const next = mergeFeatures({
          ...f,
          recovery403: { ...f.recovery403, ...message.recovery403 }
        }).recovery403;
        const { patterns, invalid } = normalizeHostPatterns(
          next.hostPatterns || []
        );
        if (invalid.length) {
          throw new Error(
            `Invalid domain pattern: ${invalid[0]}. Use e.g. cdn.example.com or https://api.example.com/*`
          );
        }
        if (next.enabled && !patterns.length) {
          throw new Error(
            "Add at least one domain pattern to watch before enabling Fix failed media."
          );
        }
        next.hostPatterns = patterns;
        f.recovery403 = next;
      }
    });
    cachedFeatures = features;
    const listen = await syncWebRequestListener();
    await syncGlobalIcon();
    return {
      ok: true,
      recovery403: features.recovery403,
      listening: listen.listening,
      missingPermissions: Boolean(listen.missingPermissions)
    };
  }

  if (type === MSG.RECOVERY_STATUS) {
    const { patterns } = normalizeHostPatterns(
      cachedFeatures.recovery403.hostPatterns || []
    );
    const permitted =
      patterns.length > 0
        ? await hasRecoveryPermissions(patterns).catch(() => false)
        : false;
    return {
      ok: true,
      pendingTabs: [...pendingRecoveryClicks.keys()],
      cooldown: Object.fromEntries(recoveryCooldownUntil),
      retries: Object.fromEntries(recoveryRetries),
      listening: webRequestListening,
      permitted
    };
  }

  return { ok: false, error: `Unknown message: ${type}` };
}
