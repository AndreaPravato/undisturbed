import {
  MSG,
  STORAGE_KEYS,
  DEFAULT_FEATURES,
  normalizeClickStep
} from "../shared/defaults.js";
import {
  getFeatures,
  setFeatures,
  storageGet,
  storageSet,
  storageRemove
} from "../shared/storage.js";
import {
  normalizeHostPatterns,
  originPatternFromUrl,
  requestRecoveryPermissions,
  revokeRecoveryPermissions
} from "../shared/hosts.js";

const RESTRICTED_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "edge://",
  "about:",
  "devtools://",
  "view-source:"
];

const MAX_RECENT = 12;
const SAVE_DEBOUNCE_MS = 400;
const RECOVERY_SAVE_MS = 500;
const CONTENT_REMOVE = "content/remove-elements.js";

/* -------------------- DOM -------------------- */

const panels = {
  home: document.getElementById("panel-home"),
  nmt: document.getElementById("panel-nmt"),
  remove: document.getElementById("panel-remove"),
  recovery: document.getElementById("panel-recovery")
};

const activityStripEl = document.getElementById("activityStrip");
const activityTextEl = document.getElementById("activityText");
const nmtPillEl = document.getElementById("nmtPill");
const removePillEl = document.getElementById("removePill");
const recoveryPillEl = document.getElementById("recoveryPill");

const nmtEnabledEl = document.getElementById("nmtEnabled");
const nmtEnabledDetailEl = document.getElementById("nmtEnabledDetail");
const nmtControlsEl = document.getElementById("nmtControls");
const nmtCloseDelayEl = document.getElementById("nmtCloseDelay");
const nmtTabListEl = document.getElementById("nmtTabList");
const nmtStatusEl = document.getElementById("nmtStatus");

const removeEnabledEl = document.getElementById("removeEnabled");
const removeEnabledDetailEl = document.getElementById("removeEnabledDetail");
const selectorsEl = document.getElementById("selectors");
const modeEl = document.getElementById("mode");
const intervalGroupEl = document.getElementById("intervalGroup");
const intervalMsEl = document.getElementById("intervalMs");
const recentGroupEl = document.getElementById("recentGroup");
const recentEl = document.getElementById("recent");
const clearSavedBtn = document.getElementById("clearSavedBtn");
const removeStatusEl = document.getElementById("removeStatus");
const pickElementBtn = document.getElementById("pickElement");
const pickHintEl = document.getElementById("pickHint");
const showBadgeCountEl = document.getElementById("showBadgeCount");
const clearConfirmOverlayEl = document.getElementById("clearConfirmOverlay");
const clearConfirmDialogEl = document.getElementById("clearConfirmDialog");
const clearConfirmCancelEl = document.getElementById("clearConfirmCancel");
const clearConfirmDeleteEl = document.getElementById("clearConfirmDelete");

const recoveryEnabledEl = document.getElementById("recoveryEnabled");
const recoveryEnabledDetailEl = document.getElementById("recoveryEnabledDetail");
const recoveryControlsEl = document.getElementById("recoveryControls");
const recoveryHostsEl = document.getElementById("recoveryHosts");
const recoveryApplyHostsBtn = document.getElementById("recoveryApplyHosts");
const recoveryMethodsEl = document.getElementById("recoveryMethods");
const recoveryStatusesEl = document.getElementById("recoveryStatuses");
const recoveryPathsEl = document.getElementById("recoveryPaths");
const recoveryRefreshEl = document.getElementById("recoveryRefresh");
const recoveryOnlyActiveEl = document.getElementById("recoveryOnlyActive");
const recoveryCooldownEl = document.getElementById("recoveryCooldown");
const recoveryMaxRetriesEl = document.getElementById("recoveryMaxRetries");
const clickSequenceEl = document.getElementById("clickSequence");
const addClickStepBtn = document.getElementById("addClickStep");
const recoveryStatusEl = document.getElementById("recoveryStatus");
const recoveryLogEl = document.getElementById("recoveryLog");
const recoverySaveHintEl = document.getElementById("recoverySaveHint");

/** @type {string[]} origins last granted for recovery (for revoke on disable) */
let recoveryGrantedOrigins = [];

let features = structuredClone(DEFAULT_FEATURES);
let trackingActive = false;
let pickModeActive = false;
let removePageAllowed = true;
let currentHostname = "";
let currentTabId = null;
let saveDraftTimer = null;
let recoverySaveTimer = null;
let recentEntries = [];
let clearConfirmResolve = null;
let currentPanel = "home";

/* -------------------- Navigation -------------------- */

function showPanel(name) {
  currentPanel = name;
  Object.entries(panels).forEach(([key, panel]) => {
    if (!panel) return;
    const on = key === name;
    panel.classList.toggle("active", on);
    panel.hidden = !on;
  });
}

function openFeatureFromCard(card) {
  const name = card.getAttribute("data-open");
  if (name) showPanel(name);
}

document.querySelectorAll(".feature-card[data-open]").forEach((card) => {
  card.addEventListener("click", (event) => {
    if (event.target.closest("[data-stop-open]")) return;
    openFeatureFromCard(card);
  });
  card.addEventListener("keydown", (event) => {
    if (event.target.closest("[data-stop-open]")) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openFeatureFromCard(card);
  });
});

document.querySelectorAll("[data-back]").forEach((btn) => {
  btn.addEventListener("click", () => showPanel("home"));
});

/* -------------------- Helpers -------------------- */

function setStatus(el, text, kind) {
  if (!el) return;
  el.textContent = text;
  el.classList.remove("error", "active");
  if (kind) el.classList.add(kind);
}

function setPill(el, text, state) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("on", state === "on");
  el.classList.toggle("warn", state === "warn");
}

function hostnameFromUrl(url) {
  try {
    return new URL(url).hostname || "";
  } catch {
    return "";
  }
}

function isRestrictedUrl(url) {
  if (!url) return true;
  return RESTRICTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function getActiveTab() {
  return chrome.tabs
    .query({ active: true, currentWindow: true })
    .then((tabs) => tabs?.[0] || null);
}

function getWindowTabs() {
  return chrome.tabs.query({ currentWindow: true });
}

function parseSelectorLines(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseCsvList(text) {
  return String(text || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

async function sendToTabWithAutoInject(tabId, message) {
  try {
    return await sendToTab(tabId, message);
  } catch (error) {
    const msg = String(error?.message || "");
    if (!msg.includes("Receiving end does not exist")) throw error;
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [CONTENT_REMOVE]
    });
    return sendToTab(tabId, message);
  }
}

function updateOverview() {
  const nmtOn = Boolean(features.noMoreTabs.enabled);
  const recoveryOn = Boolean(features.recovery403.enabled);

  setPill(nmtPillEl, nmtOn ? "On" : "Off", nmtOn ? "on" : undefined);
  setPill(
    removePillEl,
    trackingActive ? "On" : "Off",
    trackingActive ? "on" : undefined
  );
  setPill(recoveryPillEl, recoveryOn ? "On" : "Off", recoveryOn ? "on" : undefined);

  document.querySelector('[data-feature="nmt"]')?.classList.toggle("is-on", nmtOn);
  document
    .querySelector('[data-feature="remove"]')
    ?.classList.toggle("is-on", trackingActive);
  document
    .querySelector('[data-feature="recovery"]')
    ?.classList.toggle("is-on", recoveryOn);

  const parts = [];
  if (nmtOn) parts.push("Focus tab");
  if (trackingActive) parts.push("Hide elements");
  if (recoveryOn) parts.push("Fix failed media");

  const active = parts.length > 0;
  activityStripEl.classList.toggle("is-active", active);
  activityTextEl.textContent = active ? `Active: ${parts.join(" · ")}` : "All features off";
}

/* -------------------- No More Tabs -------------------- */

function renderNmtUi() {
  const nmt = features.noMoreTabs;
  nmtEnabledEl.checked = Boolean(nmt.enabled);
  nmtEnabledDetailEl.checked = Boolean(nmt.enabled);
  nmtControlsEl.hidden = !nmt.enabled;
  nmtCloseDelayEl.value = String(nmt.closeDelayMs ?? 2000);
  setStatus(
    nmtStatusEl,
    nmt.enabled
      ? `Keeping focus — new tabs close after ${nmt.closeDelayMs}ms.`
      : "Off. Flip the switch to protect one tab.",
    nmt.enabled ? "active" : undefined
  );
  updateOverview();
}

async function refreshNmtTabList() {
  const tabs = await getWindowTabs();
  const focusedId = features.noMoreTabs.focusedTabId;
  nmtTabListEl.replaceChildren();

  for (const tab of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab-choice" + (tab.id === focusedId ? " selected" : "");

    const input = document.createElement("input");
    input.type = "radio";
    input.name = "nmtFocus";
    input.checked = tab.id === focusedId;

    const label = document.createElement("span");
    const title = tab.title || tab.url || String(tab.id);
    label.textContent = title.length > 48 ? `${title.slice(0, 48)}…` : title;

    btn.append(input, label);
    btn.addEventListener("click", async () => {
      // Do not chrome.tabs.update({ active: true }) here — switching the
      // active tab closes the extension popup immediately.
      const response = await chrome.runtime.sendMessage({
        type: MSG.NMT_SET,
        focusedTabId: tab.id
      });
      if (response?.ok) {
        features.noMoreTabs = response.noMoreTabs;
        renderNmtUi();
        await refreshNmtTabList();
      }
    });
    nmtTabListEl.append(btn);
  }
}

async function setNmtEnabled(enabled) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: enabled ? MSG.NMT_ACTIVATE : MSG.NMT_IDLE
    });
    if (!response?.ok) throw new Error(response?.error || "Could not update Focus tab.");
    features.noMoreTabs = response.noMoreTabs;
    renderNmtUi();
    await refreshNmtTabList();
    if (enabled && currentPanel === "home") showPanel("nmt");
    else if (!enabled && currentPanel === "nmt") showPanel("home");
  } catch (error) {
    nmtEnabledEl.checked = features.noMoreTabs.enabled;
    nmtEnabledDetailEl.checked = features.noMoreTabs.enabled;
    setStatus(nmtStatusEl, error.message, "error");
  }
}

nmtEnabledEl.addEventListener("change", () => setNmtEnabled(nmtEnabledEl.checked));
nmtEnabledDetailEl.addEventListener("change", () =>
  setNmtEnabled(nmtEnabledDetailEl.checked)
);

nmtCloseDelayEl.addEventListener("change", async () => {
  const closeDelayMs = Math.max(0, Math.floor(Number(nmtCloseDelayEl.value) || 0));
  const response = await chrome.runtime.sendMessage({
    type: MSG.NMT_SET,
    closeDelayMs
  });
  if (response?.ok) {
    features.noMoreTabs = response.noMoreTabs;
    renderNmtUi();
  }
});

/* -------------------- Auto Remove -------------------- */

function updateIntervalFieldState() {
  const needsInterval = modeEl.value === "interval";
  intervalGroupEl.hidden = !needsInterval;
  intervalMsEl.disabled = trackingActive || !needsInterval;
}

function draftFromUi() {
  return {
    selectors: selectorsEl.value,
    mode: modeEl.value === "interval" ? "interval" : "observer",
    intervalMs: Number(intervalMsEl.value) || 1000
  };
}

function applyDraft(draft) {
  if (!draft) return;
  if (draft.selectors != null) {
    selectorsEl.value = Array.isArray(draft.selectors)
      ? draft.selectors.join("\n")
      : String(draft.selectors);
  }
  if (draft.mode) modeEl.value = draft.mode === "interval" ? "interval" : "observer";
  if (draft.intervalMs) intervalMsEl.value = String(draft.intervalMs);
  updateIntervalFieldState();
  updateRemoveToggleAvailability();
}

async function loadDraft(hostname) {
  if (!hostname) return null;
  const data = await storageGet([STORAGE_KEYS.drafts]);
  return data[STORAGE_KEYS.drafts]?.[hostname] || null;
}

async function saveDraft(hostname, draft) {
  if (!hostname) return;
  const data = await storageGet([STORAGE_KEYS.drafts]);
  const drafts = { ...(data[STORAGE_KEYS.drafts] || {}) };
  drafts[hostname] = { ...draft, updatedAt: Date.now() };
  await storageSet({ [STORAGE_KEYS.drafts]: drafts });
  await updateClearSavedButtonState();
}

function scheduleSaveDraft() {
  if (!currentHostname || trackingActive) return;
  clearTimeout(saveDraftTimer);
  saveDraftTimer = setTimeout(() => {
    saveDraft(currentHostname, draftFromUi()).catch(() => {});
  }, SAVE_DEBOUNCE_MS);
}

function recentEntryKey(entry) {
  return JSON.stringify({
    selectors: entry.selectors,
    mode: entry.mode,
    intervalMs: entry.intervalMs
  });
}

function recentLabel(entry) {
  const host = entry.hostname || "any site";
  const preview = entry.selectors.slice(0, 2).join(", ");
  const extra = entry.selectors.length > 2 ? ` (+${entry.selectors.length - 2})` : "";
  return `${host}: ${preview}${extra}`;
}

async function hasSavedConfigurations() {
  const data = await storageGet([STORAGE_KEYS.drafts, STORAGE_KEYS.recent]);
  const drafts = data[STORAGE_KEYS.drafts] || {};
  const recent = data[STORAGE_KEYS.recent];
  return Object.keys(drafts).length > 0 || (Array.isArray(recent) && recent.length > 0);
}

async function updateClearSavedButtonState() {
  clearSavedBtn.disabled = !(await hasSavedConfigurations());
}

async function refreshRecentList() {
  const data = await storageGet([STORAGE_KEYS.recent]);
  recentEntries = Array.isArray(data[STORAGE_KEYS.recent]) ? data[STORAGE_KEYS.recent] : [];
  recentEl.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Load a saved configuration…";
  recentEl.append(placeholder);
  recentEntries.forEach((entry, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = recentLabel(entry);
    recentEl.append(option);
  });
  recentGroupEl.hidden = recentEntries.length === 0;
  await updateClearSavedButtonState();
}

async function addToRecent(hostname, draft) {
  const selectors = parseSelectorLines(
    Array.isArray(draft.selectors) ? draft.selectors.join("\n") : draft.selectors
  );
  if (!selectors.length) return;

  const entry = {
    selectors,
    mode: draft.mode === "interval" ? "interval" : "observer",
    intervalMs: draft.intervalMs || 1000,
    hostname: hostname || "",
    updatedAt: Date.now()
  };

  const data = await storageGet([STORAGE_KEYS.recent]);
  let recent = Array.isArray(data[STORAGE_KEYS.recent]) ? data[STORAGE_KEYS.recent] : [];
  const key = recentEntryKey(entry);
  recent = recent.filter((item) => recentEntryKey(item) !== key);
  recent.unshift(entry);
  if (recent.length > MAX_RECENT) recent = recent.slice(0, MAX_RECENT);
  await storageSet({ [STORAGE_KEYS.recent]: recent });
  await refreshRecentList();
}

function closeClearConfirm(confirmed) {
  if (!clearConfirmOverlayEl || clearConfirmOverlayEl.hidden) return;
  clearConfirmOverlayEl.hidden = true;
  document.removeEventListener("keydown", onClearConfirmKeydown);
  if (clearConfirmResolve) {
    clearConfirmResolve(confirmed);
    clearConfirmResolve = null;
  }
  clearSavedBtn.focus();
}

function onClearConfirmKeydown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    closeClearConfirm(false);
  }
}

function showClearConfirm() {
  if (!clearConfirmOverlayEl) return Promise.resolve(false);
  return new Promise((resolve) => {
    clearConfirmResolve = resolve;
    clearConfirmOverlayEl.hidden = false;
    document.addEventListener("keydown", onClearConfirmKeydown);
    clearConfirmCancelEl.focus();
  });
}

async function clearAllSavedConfigurations() {
  if (!(await hasSavedConfigurations())) {
    setStatus(removeStatusEl, "No saved configurations to clear.");
    return;
  }
  if (!(await showClearConfirm())) return;

  await storageSet({ [STORAGE_KEYS.drafts]: {}, [STORAGE_KEYS.recent]: [] });
  await refreshRecentList();

  if (!trackingActive) {
    selectorsEl.value = "";
    modeEl.value = "observer";
    intervalMsEl.value = "1000";
    updateIntervalFieldState();
    updateRemoveToggleAvailability();
  }

  setStatus(removeStatusEl, "All saved configurations cleared.");
}

function updatePickUi() {
  pickElementBtn.setAttribute("aria-pressed", pickModeActive ? "true" : "false");
  pickHintEl.hidden = !pickModeActive;
}

function syncRemoveToggles(active) {
  if (removeEnabledEl) removeEnabledEl.checked = active;
  if (removeEnabledDetailEl) removeEnabledDetailEl.checked = active;
  updateRemoveToggleAvailability();
}

function removeToggleDisableReason() {
  if (trackingActive) return "";
  if (!removePageAllowed) return "Open a normal web page to start hiding.";
  if (!parseSelectorLines(selectorsEl.value).length) {
    return "Add at least one CSS selector to start hiding.";
  }
  return "";
}

function updateRemoveToggleAvailability() {
  const reason = removeToggleDisableReason();
  const disabled = Boolean(reason);
  const label = trackingActive ? "Stop hiding" : "Start hiding";
  const tooltip = reason || label;

  for (const el of [removeEnabledEl, removeEnabledDetailEl]) {
    if (!el) continue;
    el.disabled = disabled;
    const host = el.closest(".toggle");
    if (!host) continue;
    host.classList.toggle("is-disabled", disabled);
    host.setAttribute("data-tooltip", tooltip);
    host.setAttribute("aria-label", tooltip);
  }
}

function setUiActive(active, tabId, removedCount = 0) {
  trackingActive = active;
  currentTabId = tabId ?? currentTabId;
  syncRemoveToggles(active);
  selectorsEl.disabled = active;
  modeEl.disabled = active;
  pickElementBtn.disabled = active;
  updateIntervalFieldState();
  updatePickUi();
  updateOverview();
  if (tabId) {
    chrome.runtime.sendMessage({
      type: MSG.REMOVE_ICON,
      active,
      tabId,
      removedCount: active ? removedCount : 0
    });
  }
}

async function setRemoveEnabled(enabled) {
  if (enabled && removeToggleDisableReason()) {
    syncRemoveToggles(false);
    if (currentPanel === "home") showPanel("remove");
    setStatus(removeStatusEl, removeToggleDisableReason(), "error");
    return;
  }

  syncRemoveToggles(enabled);
  try {
    if (enabled) {
      await startTracking();
      if (currentPanel === "home") showPanel("remove");
      updateOverview();
      return;
    }
    await stopTracking();
    if (currentPanel === "remove") showPanel("home");
    updateOverview();
  } catch (error) {
    syncRemoveToggles(trackingActive);
    setStatus(removeStatusEl, error.message, "error");
    if (enabled && currentPanel === "home") showPanel("remove");
  }
}

function formatRemoveStatus(data) {
  if (!data?.active) return "Not hiding yet.";
  const selCount = data.selectors?.length ?? 0;
  const removed = data.removedCount ?? 0;
  const interval = data.mode === "interval" ? `, every ${data.intervalMs}ms` : "";
  const modeLabel = data.mode === "interval" ? "polling" : "instant";
  return `Hiding ${selCount} selector(s) (${modeLabel}${interval}) — removed ${removed}.`;
}

function appendSelectorLine(selector) {
  const trimmed = String(selector || "").trim();
  if (!trimmed) return false;
  const existing = parseSelectorLines(selectorsEl.value);
  if (existing.includes(trimmed)) return false;
  const prefix = selectorsEl.value.trim() ? "\n" : "";
  selectorsEl.value = `${selectorsEl.value}${prefix}${trimmed}`;
  scheduleSaveDraft();
  updateRemoveToggleAvailability();
  return true;
}

function pickResultMatchesTab(result, tab) {
  if (!result?.selector || !tab?.id) return false;
  if (result.tabId != null) return result.tabId === tab.id;
  if (!result.url || !tab.url) return false;
  try {
    return new URL(result.url).origin === new URL(tab.url).origin;
  } catch {
    return false;
  }
}

async function applyPendingPickResult(tab) {
  const data = await storageGet([STORAGE_KEYS.pickResult]);
  const result = data[STORAGE_KEYS.pickResult];
  if (!pickResultMatchesTab(result, tab)) return false;

  const added = appendSelectorLine(result.selector);
  await storageRemove(STORAGE_KEYS.pickResult);
  pickModeActive = false;
  updatePickUi();
  setStatus(
    removeStatusEl,
    added ? `Added selector: ${result.selector}` : "Selector already in the list."
  );
  return true;
}

async function refreshPickModeStatus(tabId) {
  if (!tabId) {
    pickModeActive = false;
    updatePickUi();
    return;
  }
  try {
    const response = await sendToTabWithAutoInject(tabId, { type: MSG.PICK_STATUS });
    pickModeActive = Boolean(response?.pickModeActive);
  } catch {
    pickModeActive = false;
  }
  updatePickUi();
}

async function togglePickMode() {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error("No active tab found.");
  if (isRestrictedUrl(tab.url)) {
    throw new Error("Cannot pick on browser internal pages.");
  }
  if (trackingActive) throw new Error("Stop hiding before picking elements.");

  currentTabId = tab.id;
  if (pickModeActive) {
    await sendToTabWithAutoInject(tab.id, { type: MSG.PICK_STOP });
    pickModeActive = false;
    updatePickUi();
    setStatus(removeStatusEl, "Pick mode cancelled.");
    return;
  }

  const response = await sendToTabWithAutoInject(tab.id, { type: MSG.PICK_START });
  if (!response?.ok) throw new Error(response?.error || "Could not start pick mode.");
  pickModeActive = true;
  updatePickUi();
  setStatus(removeStatusEl, "Pick mode on — click an element on the page.");
}

async function stopPickModeIfActive() {
  if (!pickModeActive || !currentTabId) return;
  try {
    await sendToTab(currentTabId, { type: MSG.PICK_STOP });
  } catch {
    // ignore
  }
  pickModeActive = false;
  updatePickUi();
}

async function refreshRemoveStatus() {
  const tab = await getActiveTab();
  currentHostname = hostnameFromUrl(tab?.url);
  currentTabId = tab?.id ?? null;

  if (!tab?.id || isRestrictedUrl(tab.url)) {
    currentHostname = "";
    removePageAllowed = false;
    pickModeActive = false;
    updatePickUi();
    setUiActive(false);
    setStatus(removeStatusEl, "Open a normal web page, then choose what to hide.");
    updateOverview();
    return;
  }

  removePageAllowed = true;
  const response = await sendToTabWithAutoInject(tab.id, { type: MSG.REMOVE_STATUS });
  if (!response?.ok) {
    setUiActive(false);
    setStatus(removeStatusEl, response?.error || "Could not read status.");
    return;
  }

  if (response.active) {
    applyDraft({
      selectors: (response.selectors || []).join("\n"),
      mode: response.mode === "interval" ? "interval" : "observer",
      intervalMs: response.intervalMs || Number(intervalMsEl.value) || 1000
    });
    setUiActive(true, tab.id, response.removedCount ?? 0);
    setStatus(removeStatusEl, formatRemoveStatus(response), "active");
  } else {
    setUiActive(false, tab.id);
    const saved = await loadDraft(currentHostname);
    if (saved) {
      applyDraft(saved);
      setStatus(removeStatusEl, "Restored saved setup for this site. Flip the switch to start.");
    } else {
      setStatus(removeStatusEl, "Add selectors, then flip the switch to start hiding.");
    }
  }

  const picked = await applyPendingPickResult(tab);
  if (picked) {
    await saveDraft(currentHostname, draftFromUi());
  } else {
    await refreshPickModeStatus(tab.id);
  }
  updateOverview();
}

async function startTracking() {
  const lines = parseSelectorLines(selectorsEl.value);
  if (!lines.length) throw new Error("Add at least one CSS selector.");

  const tab = await getActiveTab();
  if (!tab?.id) throw new Error("No active tab found.");
  if (isRestrictedUrl(tab.url)) {
    throw new Error("Cannot run on browser internal pages.");
  }

  await stopPickModeIfActive();
  setStatus(removeStatusEl, "Starting...");

  const response = await sendToTabWithAutoInject(tab.id, {
    type: MSG.REMOVE_START,
    payload: {
      selectors: lines,
      mode: modeEl.value,
      intervalMs: Number(intervalMsEl.value)
    }
  });

  if (!response?.ok) throw new Error(response?.error || "Failed to start.");

  const savedDraft = draftFromUi();
  saveDraft(currentHostname, savedDraft).catch(() => {});
  addToRecent(currentHostname, savedDraft).catch(() => {});

  setUiActive(true, tab.id, response.removedCount ?? 0);
  const extra =
    response.initialRemoved > 0
      ? ` Removed ${response.initialRemoved} existing element(s).`
      : "";
  setStatus(removeStatusEl, formatRemoveStatus(response) + extra, "active");
}

async function stopTracking() {
  const tab = await getActiveTab();
  if (!tab?.id) throw new Error("No active tab found.");
  const response = await sendToTabWithAutoInject(tab.id, { type: MSG.REMOVE_STOP });
  if (!response?.ok) throw new Error(response?.error || "Failed to stop.");
  setUiActive(false, tab.id);
  saveDraft(currentHostname, draftFromUi()).catch(() => {});
  setStatus(removeStatusEl, "Stopped. Removed elements are not restored.");
}

modeEl.addEventListener("change", () => {
  updateIntervalFieldState();
  scheduleSaveDraft();
});
selectorsEl.addEventListener("input", () => {
  scheduleSaveDraft();
  updateRemoveToggleAvailability();
});
intervalMsEl.addEventListener("input", scheduleSaveDraft);

recentEl.addEventListener("change", () => {
  const index = Number(recentEl.value);
  if (!Number.isFinite(index) || index < 0 || index >= recentEntries.length) return;
  applyDraft(recentEntries[index]);
  recentEl.value = "";
  scheduleSaveDraft();
  updateRemoveToggleAvailability();
  setStatus(removeStatusEl, "Loaded recent configuration.");
});

clearSavedBtn.addEventListener("click", () => {
  clearAllSavedConfigurations().catch((error) => {
    setStatus(removeStatusEl, error.message, "error");
  });
});

clearConfirmCancelEl?.addEventListener("click", () => closeClearConfirm(false));
clearConfirmDeleteEl?.addEventListener("click", () => closeClearConfirm(true));
clearConfirmOverlayEl?.addEventListener("click", (event) => {
  if (event.target === clearConfirmOverlayEl) closeClearConfirm(false);
});
clearConfirmDialogEl?.addEventListener("click", (event) => event.stopPropagation());

removeEnabledEl?.addEventListener("change", () =>
  setRemoveEnabled(removeEnabledEl.checked)
);
removeEnabledDetailEl?.addEventListener("change", () =>
  setRemoveEnabled(removeEnabledDetailEl.checked)
);

pickElementBtn.addEventListener("click", () => {
  togglePickMode().catch((error) => setStatus(removeStatusEl, error.message, "error"));
});

showBadgeCountEl.addEventListener("change", async () => {
  features.autoRemove.showBadgeCount = showBadgeCountEl.checked;
  await setFeatures(features);
  const tab = await getActiveTab();
  if (!tab?.id) return;
  try {
    const response = await sendToTabWithAutoInject(tab.id, { type: MSG.REMOVE_STATUS });
    chrome.runtime.sendMessage({
      type: MSG.REMOVE_ICON,
      active: Boolean(response?.active),
      tabId: tab.id,
      removedCount: response?.removedCount ?? 0
    });
  } catch {
    // ignore
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[STORAGE_KEYS.pickResult]?.newValue) return;
  getActiveTab()
    .then((tab) => {
      if (!tab?.id) return;
      return applyPendingPickResult(tab).then((picked) => {
        if (picked && currentHostname) {
          return saveDraft(currentHostname, draftFromUi());
        }
      });
    })
    .catch(() => {});
});

/* -------------------- Recovery -------------------- */

function flashSaved() {
  recoverySaveHintEl.hidden = false;
  clearTimeout(flashSaved._t);
  flashSaved._t = setTimeout(() => {
    recoverySaveHintEl.hidden = true;
  }, 1200);
}

function renderClickSequence(steps) {
  clickSequenceEl.replaceChildren();
  const list = Array.isArray(steps) && steps.length ? steps : [normalizeClickStep({})];

  list.forEach((step, index) => {
    const card = document.createElement("div");
    card.className = "click-step";

    const head = document.createElement("div");
    head.className = "step-head";
    head.innerHTML = `<span>Step ${index + 1}</span>`;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-step";
    removeBtn.textContent = "Remove";
    removeBtn.disabled = list.length <= 1;
    removeBtn.addEventListener("click", () => {
      const next = collectClickSequenceFromUi().filter((_, i) => i !== index);
      renderClickSequence(next.length ? next : [normalizeClickStep({})]);
      scheduleRecoverySave();
    });
    head.append(removeBtn);

    const grid = document.createElement("div");
    grid.className = "step-grid";

    const selWrap = document.createElement("div");
    selWrap.className = "full";
    const selLabel = document.createElement("label");
    selLabel.className = "label";
    selLabel.textContent = "Click this element";
    const selInput = document.createElement("input");
    selInput.className = "text-input";
    selInput.dataset.field = "selector";
    selInput.value = step.selector || "";
    selInput.placeholder = "video, .player, #play-button";
    selInput.addEventListener("input", scheduleRecoverySave);
    selWrap.append(selLabel, selInput);

    const delayWrap = document.createElement("div");
    const delayLabel = document.createElement("label");
    delayLabel.className = "label";
    delayLabel.textContent = "Wait before";
    const delayInput = document.createElement("input");
    delayInput.className = "number-input";
    delayInput.type = "number";
    delayInput.min = "0";
    delayInput.step = "100";
    delayInput.dataset.field = "delayMs";
    delayInput.value = String(step.delayMs ?? 800);
    delayInput.addEventListener("change", scheduleRecoverySave);
    delayWrap.append(delayLabel, delayInput);

    const waitWrap = document.createElement("div");
    const waitLabel = document.createElement("label");
    waitLabel.className = "label";
    waitLabel.textContent = "Find within";
    const waitInput = document.createElement("input");
    waitInput.className = "number-input";
    waitInput.type = "number";
    waitInput.min = "0";
    waitInput.step = "100";
    waitInput.dataset.field = "waitForMs";
    waitInput.value = String(step.waitForMs ?? 8000);
    waitInput.addEventListener("change", scheduleRecoverySave);
    waitWrap.append(waitLabel, waitInput);

    grid.append(selWrap, delayWrap, waitWrap);
    card.append(head, grid);
    clickSequenceEl.append(card);
  });
}

function collectClickSequenceFromUi() {
  return [...clickSequenceEl.querySelectorAll(".click-step")].map((card) =>
    normalizeClickStep({
      selector: card.querySelector('[data-field="selector"]')?.value || "",
      delayMs: card.querySelector('[data-field="delayMs"]')?.value || 0,
      waitForMs: card.querySelector('[data-field="waitForMs"]')?.value || 0
    })
  );
}

function recoveryFromUi() {
  const statusCodes = parseCsvList(recoveryStatusesEl.value)
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n));
  const { patterns, invalid } = normalizeHostPatterns(
    parseSelectorLines(recoveryHostsEl.value)
  );

  return {
    enabled: recoveryEnabledEl.checked || recoveryEnabledDetailEl.checked,
    hostPatterns: patterns,
    hostInvalid: invalid,
    methods: parseCsvList(recoveryMethodsEl.value).map((m) => m.toUpperCase()),
    statusCodes: statusCodes.length ? statusCodes : [403],
    pathPatterns: parseSelectorLines(recoveryPathsEl.value),
    refresh: recoveryRefreshEl.checked,
    onlyActiveTab: recoveryOnlyActiveEl.checked,
    cooldownMs: Math.max(0, Math.floor(Number(recoveryCooldownEl.value) || 0)),
    maxRetriesPerTab: Math.max(1, Math.floor(Number(recoveryMaxRetriesEl.value) || 1)),
    clickSequence: collectClickSequenceFromUi().filter((s) => s.selector)
  };
}

function applyRecoveryToUi(recovery, { skipFields = false } = {}) {
  recoveryEnabledEl.checked = Boolean(recovery.enabled);
  recoveryEnabledDetailEl.checked = Boolean(recovery.enabled);
  // Always show settings so domains can be entered before enabling.
  if (recoveryControlsEl) recoveryControlsEl.hidden = false;

  if (!skipFields) {
    recoveryHostsEl.value = (recovery.hostPatterns || []).join("\n");
    recoveryMethodsEl.value = (recovery.methods || ["GET"]).join(", ");
    recoveryStatusesEl.value = (recovery.statusCodes || [403]).join(", ");
    recoveryPathsEl.value = (recovery.pathPatterns || []).join("\n");
    recoveryRefreshEl.checked = recovery.refresh !== false;
    recoveryOnlyActiveEl.checked = recovery.onlyActiveTab !== false;
    recoveryCooldownEl.value = String(recovery.cooldownMs ?? 15000);
    recoveryMaxRetriesEl.value = String(recovery.maxRetriesPerTab ?? 3);
    renderClickSequence(
      recovery.clickSequence?.length
        ? recovery.clickSequence
        : DEFAULT_FEATURES.recovery403.clickSequence
    );
  }

  const hosts = recovery.hostPatterns || [];
  setStatus(
    recoveryStatusEl,
    recovery.enabled
      ? `Watching ${hosts.length} host${hosts.length === 1 ? "" : "s"} for ${(
          recovery.methods || ["GET"]
        ).join("/")} → ${(recovery.statusCodes || [403]).join(",")}.`
      : hosts.length
        ? "Configured. Flip the switch to enable."
        : "Add domains below, then enable.",
    recovery.enabled ? "active" : undefined
  );
  updateOverview();
}

async function ensureRecoveryAccess(hostPatterns) {
  const tab = await getActiveTab();
  const pageOrigin = originPatternFromUrl(tab?.url);
  const needsClicks = collectClickSequenceFromUi().some((s) => s.selector);
  const extraOrigins =
    needsClicks && pageOrigin && !hostPatterns.includes(pageOrigin)
      ? [pageOrigin]
      : [];

  const result = await requestRecoveryPermissions(hostPatterns, {
    extraOrigins
  });
  if (!result.granted) {
    throw new Error(
      result.error ||
        "Chrome permission is required to watch those domains for failed requests."
    );
  }
  recoveryGrantedOrigins = result.origins || hostPatterns;
  return result;
}

async function renderRecoveryLog() {
  const data = await storageGet([STORAGE_KEYS.recoveryLog]);
  const log = Array.isArray(data[STORAGE_KEYS.recoveryLog])
    ? data[STORAGE_KEYS.recoveryLog]
    : [];
  if (!log.length) {
    recoveryLogEl.hidden = true;
    recoveryLogEl.textContent = "";
    return;
  }
  recoveryLogEl.hidden = false;
  recoveryLogEl.textContent = log
    .slice(0, 8)
    .map((entry) => {
      const when = new Date(entry.at || Date.now()).toLocaleTimeString();
      let path = entry.url || "";
      try {
        const u = new URL(entry.url);
        path = `${u.pathname}${u.search}`;
      } catch {
        // keep
      }
      return `${when}  ${entry.method || "GET"} ${entry.status}  ${path}`;
    })
    .join("\n");
}

/**
 * @param {{ fromToggle?: boolean, requestAccess?: boolean }} [opts]
 * requestAccess must run in a user-gesture turn (toggle / Apply domains).
 */
async function saveRecoverySettings({
  fromToggle = false,
  requestAccess = false
} = {}) {
  const drafted = recoveryFromUi();
  if (drafted.hostInvalid?.length) {
    throw new Error(
      `Invalid domain pattern: ${drafted.hostInvalid[0]}. Use e.g. cdn.example.com`
    );
  }

  if (drafted.enabled) {
    if (!drafted.hostPatterns.length) {
      throw new Error(
        "Add at least one domain to watch (e.g. cdn.example.com), then enable."
      );
    }
    if (!drafted.clickSequence.length && !drafted.refresh) {
      throw new Error("Add at least one click step, or enable refresh.");
    }
    if (requestAccess) {
      await ensureRecoveryAccess(drafted.hostPatterns);
    }
  } else if (fromToggle && recoveryGrantedOrigins.length) {
    await revokeRecoveryPermissions(recoveryGrantedOrigins);
    recoveryGrantedOrigins = [];
  }

  const { hostInvalid: _invalid, ...recovery403 } = drafted;
  const response = await chrome.runtime.sendMessage({
    type: MSG.RECOVERY_SET,
    recovery403
  });
  if (!response?.ok) throw new Error(response?.error || "Could not save.");
  if (response.missingPermissions && recovery403.enabled) {
    throw new Error(
      "Click “Apply domains” (or re-enable) to allow access to those hosts."
    );
  }
  features.recovery403 = response.recovery403;
  applyRecoveryToUi(features.recovery403, {
    skipFields: !fromToggle && !requestAccess
  });
  if (!fromToggle) flashSaved();
  await renderRecoveryLog();
  if (fromToggle && recovery403.enabled && currentPanel === "home") {
    showPanel("recovery");
  } else if (fromToggle && !recovery403.enabled && currentPanel === "recovery") {
    showPanel("home");
  }
}

function scheduleRecoverySave() {
  clearTimeout(recoverySaveTimer);
  recoverySaveTimer = setTimeout(() => {
    // Debounced path cannot call permissions.request (no user gesture).
    saveRecoverySettings({ requestAccess: false }).catch((error) => {
      setStatus(recoveryStatusEl, error.message, "error");
    });
  }, RECOVERY_SAVE_MS);
}

async function setRecoveryEnabled(enabled) {
  recoveryEnabledEl.checked = enabled;
  recoveryEnabledDetailEl.checked = enabled;
  if (recoveryControlsEl) recoveryControlsEl.hidden = false;
  try {
    await saveRecoverySettings({ fromToggle: true, requestAccess: enabled });
  } catch (error) {
    recoveryEnabledEl.checked = features.recovery403.enabled;
    recoveryEnabledDetailEl.checked = features.recovery403.enabled;
    if (recoveryControlsEl) recoveryControlsEl.hidden = false;
    setStatus(recoveryStatusEl, error.message, "error");
    if (enabled && currentPanel === "home") {
      showPanel("recovery");
    }
  }
}

recoveryEnabledEl.addEventListener("change", () =>
  setRecoveryEnabled(recoveryEnabledEl.checked)
);
recoveryEnabledDetailEl.addEventListener("change", () =>
  setRecoveryEnabled(recoveryEnabledDetailEl.checked)
);

recoveryApplyHostsBtn.addEventListener("click", () => {
  clearTimeout(recoverySaveTimer);
  saveRecoverySettings({ requestAccess: true })
    .then(() => {
      setStatus(
        recoveryStatusEl,
        "Domain access updated.",
        features.recovery403.enabled ? "active" : undefined
      );
    })
    .catch((error) => {
      setStatus(recoveryStatusEl, error.message, "error");
    });
});

[
  recoveryMethodsEl,
  recoveryStatusesEl,
  recoveryPathsEl,
  recoveryRefreshEl,
  recoveryOnlyActiveEl,
  recoveryCooldownEl,
  recoveryMaxRetriesEl
].forEach((el) => {
  el.addEventListener("change", scheduleRecoverySave);
  el.addEventListener("input", scheduleRecoverySave);
});

// Hosts: persist text via Apply / enable (permission needs a click gesture).
recoveryHostsEl.addEventListener("change", () => {
  if (!recoveryEnabledEl.checked && !recoveryEnabledDetailEl.checked) {
    scheduleRecoverySave();
  }
});

addClickStepBtn.addEventListener("click", () => {
  const next = [
    ...collectClickSequenceFromUi(),
    normalizeClickStep({ selector: "", delayMs: 500, waitForMs: 5000 })
  ];
  renderClickSequence(next);
  scheduleRecoverySave();
});

/* -------------------- Init -------------------- */

async function init() {
  features = await getFeatures();
  showBadgeCountEl.checked = features.autoRemove.showBadgeCount !== false;

  renderNmtUi();
  await refreshNmtTabList();

  updateIntervalFieldState();
  await refreshRecentList();
  await refreshRemoveStatus().catch(() => {
    setStatus(removeStatusEl, "Ready.");
  });

  applyRecoveryToUi(features.recovery403);
  await renderRecoveryLog();
  updateOverview();
  showPanel("home");
}

init().catch((error) => {
  console.error(error);
  setStatus(nmtStatusEl, error.message || "Failed to initialize.", "error");
});
