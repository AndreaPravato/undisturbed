/**
 * Expand a single user line into one or more Chrome match patterns.
 * Bare hosts become both http:// and https:// (fits optional_host_permissions).
 * Accepts: example.com | *.example.com | https://cdn.example.com | *://cdn.example.com/*
 * @param {string} raw
 * @returns {string[] | null}
 */
export function normalizeHostPattern(raw) {
  const input = String(raw || "").trim();
  if (!input) return null;

  const lower = input.toLowerCase();
  if (
    lower === "<all_urls>" ||
    lower === "*://*/*" ||
    lower === "http://*/*" ||
    lower === "https://*/*" ||
    lower === "*://*" ||
    lower === "*"
  ) {
    return null;
  }

  // Already a scheme-qualified match pattern
  if (/^https?:\/\//i.test(input)) {
    const withoutScheme = input.replace(/^https?:\/\//i, "");
    const pattern = withoutScheme.includes("/") ? input : `${input}/`;
    return [pattern];
  }

  if (/^\*:\/\//i.test(input)) {
    const rest = input.replace(/^\*:\/\//i, "");
    const withPath = rest.includes("/") ? rest : `${rest}/`;
    // optional_host_permissions is http(s) only — expand *://
    return [`http://${withPath}`, `https://${withPath}`];
  }

  let hostPart = input.replace(/^\/*/, "");
  hostPart = hostPart.replace(/^(https?:)/i, "");

  const slash = hostPart.indexOf("/");
  let host = slash === -1 ? hostPart : hostPart.slice(0, slash);
  let path = slash === -1 ? "/*" : hostPart.slice(slash);
  if (!path.startsWith("/")) path = `/${path}`;
  if (path === "/") path = "/*";

  host = host.trim().toLowerCase();
  if (!host || host === "*" || host === "*.*") return null;
  if (
    !/^(\*\.)?([a-z0-9-]+\.)*[a-z0-9-]+(:\d+)?$/i.test(host) &&
    host !== "localhost" &&
    !/^localhost:\d+$/i.test(host) &&
    !/^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(host)
  ) {
    return null;
  }

  return [`http://${host}${path}`, `https://${host}${path}`];
}

/**
 * @param {string[]} lines
 * @returns {{ patterns: string[], invalid: string[] }}
 */
export function normalizeHostPatterns(lines) {
  const patterns = [];
  const invalid = [];
  const seen = new Set();

  for (const line of lines || []) {
    const raw = String(line || "").trim();
    if (!raw) continue;
    const expanded = normalizeHostPattern(raw);
    if (!expanded) {
      invalid.push(raw);
      continue;
    }
    for (const pattern of expanded) {
      if (seen.has(pattern)) continue;
      seen.add(pattern);
      patterns.push(pattern);
    }
  }

  return { patterns, invalid };
}

/**
 * Origin match pattern for a tab URL (for scripting into that page).
 * @param {string | undefined} url
 * @returns {string | null}
 */
export function originPatternFromUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

/** Filter used for the top-level MV3 webRequest listener (must be sync). */
export const RECOVERY_LISTEN_URLS = ["http://*/*", "https://*/*"];

/**
 * Escape regex syntax but keep glob * as a placeholder token.
 * @param {string} value
 * @param {string} starReplacement
 */
function globEscape(value, starReplacement) {
  return String(value || "")
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(starReplacement);
}

/**
 * Convert a Chrome match pattern to a RegExp (subset used by this extension).
 * @param {string} pattern
 * @returns {RegExp | null}
 */
export function matchPatternToRegExp(pattern) {
  const m = String(pattern || "").match(/^(https?|\*):\/\/([^/]+)(\/.*)?$/i);
  if (!m) return null;
  const scheme = m[1] === "*" ? "https?" : m[1];
  const host = globEscape(m[2], "[^/.]+");
  const path = globEscape(m[3] || "/*", ".*");
  try {
    return new RegExp(`^${scheme}:\\/\\/${host}${path}$`, "i");
  } catch {
    return null;
  }
}

/**
 * @param {string} url
 * @param {string[]} patterns
 */
export function urlMatchesHostPatterns(url, patterns) {
  if (!url || !patterns?.length) return false;
  return patterns.some((pattern) => {
    const re = matchPatternToRegExp(pattern);
    return re ? re.test(url) : false;
  });
}

/**
 * @param {string[]} hostPatterns
 * @param {{ extraOrigins?: string[] }} [opts]
 */
export async function requestRecoveryPermissions(hostPatterns, opts = {}) {
  const origins = [
    ...hostPatterns,
    ...(opts.extraOrigins || []).filter(Boolean)
  ].filter((o, i, arr) => o && arr.indexOf(o) === i);

  if (!origins.length) {
    return { granted: false, error: "Add at least one domain pattern to watch." };
  }

  const already = await chrome.permissions.contains({ origins });
  if (already) return { granted: true, origins };

  const granted = await chrome.permissions.request({ origins });
  return {
    granted: Boolean(granted),
    origins,
    error: granted ? undefined : "Permission was not granted."
  };
}

/**
 * @param {string[]} hostPatterns
 * @param {{ extraOrigins?: string[] }} [opts]
 */
export async function hasRecoveryPermissions(hostPatterns, opts = {}) {
  const origins = [
    ...hostPatterns,
    ...(opts.extraOrigins || []).filter(Boolean)
  ].filter((o, i, arr) => o && arr.indexOf(o) === i);
  if (!origins.length) return false;
  return chrome.permissions.contains({ origins });
}

/**
 * Drop optional host access for the given origins (best-effort).
 * @param {string[]} origins
 */
export async function revokeRecoveryPermissions(origins) {
  const list = (origins || []).filter(Boolean);
  if (!list.length) return;
  try {
    await chrome.permissions.remove({ origins: list });
  } catch {
    // ignore — some browsers require exact previously-granted sets
  }
}
