/* global chrome */

const MSG_RUN = "UNDISTURBED_RECOVERY_RUN_CLICKS";

if (!globalThis.__undisturbedRecoveryBound) {
  globalThis.__undisturbedRecoveryBound = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== MSG_RUN) return false;

    runClickSequence(message.steps || [])
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) =>
        sendResponse({ ok: false, error: error?.message || String(error) })
      );
    return true;
  });
}

/**
 * @param {{ selector: string, delayMs?: number, waitForMs?: number }[]} steps
 */
async function runClickSequence(steps) {
  const results = [];
  for (const step of steps) {
    const selector = String(step?.selector || "").trim();
    if (!selector) continue;

    const delayMs = Math.max(0, Math.floor(Number(step.delayMs) || 0));
    const waitForMs = Math.max(0, Math.floor(Number(step.waitForMs) || 0));

    if (delayMs > 0) await sleep(delayMs);

    const el = await waitForElement(selector, waitForMs);
    if (!el) {
      results.push({ selector, clicked: false, reason: "not-found" });
      continue;
    }

    clickElement(el);
    results.push({
      selector,
      clicked: true,
      tag: el.tagName?.toLowerCase() || ""
    });
  }
  return { results };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} selector
 * @param {number} waitForMs
 * @returns {Promise<Element | null>}
 */
function waitForElement(selector, waitForMs) {
  const existing = safeQuery(selector);
  if (existing) return Promise.resolve(existing);
  if (waitForMs <= 0) return Promise.resolve(null);

  return new Promise((resolve) => {
    const started = Date.now();
    const observer = new MutationObserver(() => {
      const el = safeQuery(selector);
      if (el) {
        cleanup();
        resolve(el);
      } else if (Date.now() - started >= waitForMs) {
        cleanup();
        resolve(null);
      }
    });

    const timer = setTimeout(() => {
      cleanup();
      resolve(safeQuery(selector));
    }, waitForMs);

    function cleanup() {
      clearTimeout(timer);
      observer.disconnect();
    }

    const root = document.body || document.documentElement;
    if (root) {
      observer.observe(root, { childList: true, subtree: true });
    }
  });
}

function safeQuery(selector) {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

/** @param {Element} el */
function clickElement(el) {
  try {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  } catch {
    // ignore
  }

  const rect = el.getBoundingClientRect();
  const x = rect.left + Math.min(Math.max(rect.width / 2, 1), rect.width - 1);
  const y = rect.top + Math.min(Math.max(rect.height / 2, 1), rect.height - 1);
  const common = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: x,
    clientY: y,
    button: 0
  };

  el.dispatchEvent(new PointerEvent("pointerdown", { ...common, pointerId: 1, pointerType: "mouse" }));
  el.dispatchEvent(new MouseEvent("mousedown", common));
  el.dispatchEvent(new PointerEvent("pointerup", { ...common, pointerId: 1, pointerType: "mouse" }));
  el.dispatchEvent(new MouseEvent("mouseup", common));
  el.dispatchEvent(new MouseEvent("click", common));

  if (typeof el.click === "function") {
    try {
      el.click();
    } catch {
      // ignore
    }
  }

  if (el instanceof HTMLMediaElement) {
    const play = el.play?.();
    if (play && typeof play.catch === "function") play.catch(() => {});
  }
}
