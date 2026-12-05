import { STORAGE_KEYS, DEFAULT_FEATURES, mergeFeatures } from "./defaults.js";

export function storageGet(keys) {
  return chrome.storage.local.get(keys);
}

export function storageSet(items) {
  return chrome.storage.local.set(items);
}

export function storageRemove(keys) {
  return chrome.storage.local.remove(keys);
}

/** @returns {Promise<import("./defaults.js").FeatureSettings>} */
export async function getFeatures() {
  const data = await storageGet([STORAGE_KEYS.features]);
  return mergeFeatures(data[STORAGE_KEYS.features]);
}

/** @param {import("./defaults.js").FeatureSettings} features */
export async function setFeatures(features) {
  const merged = mergeFeatures(features);
  await storageSet({ [STORAGE_KEYS.features]: merged });
  return merged;
}

/**
 * @param {(features: import("./defaults.js").FeatureSettings) => import("./defaults.js").FeatureSettings | void} updater
 */
export async function updateFeatures(updater) {
  const current = await getFeatures();
  const draft = structuredClone(current);
  const result = updater(draft);
  // Prefer an explicit return; otherwise keep the (possibly mutated) draft.
  // Using || would discard in-place updates when the updater returns void.
  return setFeatures(result ?? draft);
}

export { STORAGE_KEYS, DEFAULT_FEATURES, mergeFeatures };
