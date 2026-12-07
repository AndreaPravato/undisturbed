/** @typedef {{ selector: string, delayMs: number, waitForMs: number }} RecoveryClickStep */

/** @typedef {{
 *   enabled: boolean,
 *   closeDelayMs: number,
 *   focusedTabId: number | null
 * }} NoMoreTabsSettings */

/** @typedef {{
 *   showBadgeCount: boolean
 * }} AutoRemoveSettings */

/** @typedef {{
 *   enabled: boolean,
 *   hostPatterns: string[],
 *   methods: string[],
 *   statusCodes: number[],
 *   pathPatterns: string[],
 *   refresh: boolean,
 *   clickSequence: RecoveryClickStep[],
 *   cooldownMs: number,
 *   maxRetriesPerTab: number,
 *   onlyActiveTab: boolean
 * }} Recovery403Settings */

/** @typedef {{
 *   noMoreTabs: NoMoreTabsSettings,
 *   autoRemove: AutoRemoveSettings,
 *   recovery403: Recovery403Settings
 * }} FeatureSettings */

export const STORAGE_KEYS = {
  features: "features",
  drafts: "autoRemoveDrafts",
  recent: "autoRemoveRecent",
  showBadge: "showBadgeCount",
  pickResult: "pickResult",
  recoveryLog: "recoveryLog"
};

export const MSG = {
  // Auto-remove
  REMOVE_START: "UNDISTURBED_REMOVE_START",
  REMOVE_STOP: "UNDISTURBED_REMOVE_STOP",
  REMOVE_STATUS: "UNDISTURBED_REMOVE_STATUS",
  REMOVE_ICON: "UNDISTURBED_REMOVE_ICON",
  PICK_START: "UNDISTURBED_PICK_START",
  PICK_STOP: "UNDISTURBED_PICK_STOP",
  PICK_STATUS: "UNDISTURBED_PICK_STATUS",
  PICKED: "UNDISTURBED_PICKED",
  // No more tabs
  NMT_GET: "UNDISTURBED_NMT_GET",
  NMT_SET: "UNDISTURBED_NMT_SET",
  NMT_ACTIVATE: "UNDISTURBED_NMT_ACTIVATE",
  NMT_IDLE: "UNDISTURBED_NMT_IDLE",
  // Recovery
  RECOVERY_GET: "UNDISTURBED_RECOVERY_GET",
  RECOVERY_SET: "UNDISTURBED_RECOVERY_SET",
  RECOVERY_RUN_CLICKS: "UNDISTURBED_RECOVERY_RUN_CLICKS",
  RECOVERY_STATUS: "UNDISTURBED_RECOVERY_STATUS",
  // Features
  FEATURES_GET: "UNDISTURBED_FEATURES_GET",
  FEATURES_SET: "UNDISTURBED_FEATURES_SET"
};

/** @type {FeatureSettings} */
export const DEFAULT_FEATURES = {
  noMoreTabs: {
    enabled: false,
    closeDelayMs: 2000,
    focusedTabId: null
  },
  autoRemove: {
    showBadgeCount: true
  },
  recovery403: {
    enabled: false,
    hostPatterns: [],
    methods: ["GET"],
    statusCodes: [403],
    pathPatterns: [""],
    refresh: true,
    clickSequence: [
      {
        selector: "video, .video-player, [class*='video'], [id*='video']",
        delayMs: 800,
        waitForMs: 8000
      }
    ],
    cooldownMs: 15000,
    maxRetriesPerTab: 3,
    onlyActiveTab: true
  }
};

/**
 * Merge stored features with defaults (deep for known top-level keys).
 * @param {Partial<FeatureSettings> | undefined} stored
 * @returns {FeatureSettings}
 */
export function mergeFeatures(stored) {
  const base = structuredClone(DEFAULT_FEATURES);
  if (!stored || typeof stored !== "object") return base;

  if (stored.noMoreTabs && typeof stored.noMoreTabs === "object") {
    base.noMoreTabs = { ...base.noMoreTabs, ...stored.noMoreTabs };
  }
  if (stored.autoRemove && typeof stored.autoRemove === "object") {
    base.autoRemove = { ...base.autoRemove, ...stored.autoRemove };
  }
  if (stored.recovery403 && typeof stored.recovery403 === "object") {
    const r = stored.recovery403;
    base.recovery403 = {
      ...base.recovery403,
      ...r,
      hostPatterns: Array.isArray(r.hostPatterns)
        ? r.hostPatterns.map((p) => String(p || "").trim()).filter(Boolean)
        : base.recovery403.hostPatterns,
      methods: Array.isArray(r.methods) ? r.methods : base.recovery403.methods,
      statusCodes: Array.isArray(r.statusCodes)
        ? r.statusCodes
        : base.recovery403.statusCodes,
      pathPatterns: Array.isArray(r.pathPatterns)
        ? r.pathPatterns
        : base.recovery403.pathPatterns,
      clickSequence: Array.isArray(r.clickSequence)
        ? r.clickSequence.map(normalizeClickStep)
        : base.recovery403.clickSequence
    };
  }
  return base;
}

/** @param {Partial<RecoveryClickStep>} step */
export function normalizeClickStep(step) {
  return {
    selector: String(step?.selector || "").trim(),
    delayMs: Math.max(0, Math.floor(Number(step?.delayMs) || 0)),
    waitForMs: Math.max(0, Math.floor(Number(step?.waitForMs) || 0))
  };
}
