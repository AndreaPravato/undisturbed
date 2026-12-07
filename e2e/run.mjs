#!/usr/bin/env node
/**
 * Live E2E for Undisturbed (Chrome for Testing + unpacked extension).
 *
 *   cd e2e && npm install && npm test
 *
 * Optional: KEEP_OPEN=1 npm test  — leave Chrome open after the run
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer from "puppeteer-core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(__dirname, "..");
const BROWSER_ROOT = join(__dirname, ".browser");
const PROFILE_DIR = join(__dirname, ".profile");
const DEBUG_PORT = Number(process.env.DEBUG_PORT || 9222);
const FIXTURE_PORT = Number(process.env.FIXTURE_PORT || 8765);
const KEEP_OPEN = process.env.KEEP_OPEN === "1";
const RUN_ID = `e2e${Date.now()}`;

const results = [];
function log(ok, name, detail = "") {
  results.push({ ok, name, detail });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function findChromeBinary(root = BROWSER_ROOT) {
  if (!existsSync(root)) return null;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, name.name);
      if (name.isDirectory()) {
        if (name.name === "chrome-linux64" || name.name === "chrome-mac-x64" || name.name === "chrome-mac-arm64") {
          const bin = join(full, process.platform === "darwin" ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" : "chrome");
          if (existsSync(join(full, "chrome")) || existsSync(bin)) {
            return existsSync(join(full, "chrome")) ? join(full, "chrome") : bin;
          }
        }
        stack.push(full);
      } else if (name.name === "chrome" && dir.includes("chrome-linux")) {
        return full;
      }
    }
  }
  return null;
}

async function ensureChrome() {
  let bin = findChromeBinary();
  if (bin) return bin;
  console.log("Installing Chrome for Testing into e2e/.browser …");
  mkdirSync(BROWSER_ROOT, { recursive: true });
  await new Promise((resolvePromise, reject) => {
    const child = spawn(
      "npx",
      ["--yes", "@puppeteer/browsers", "install", "chrome@stable", "--path", BROWSER_ROOT],
      { cwd: __dirname, stdio: "inherit", shell: true }
    );
    child.on("exit", (code) => (code === 0 ? resolvePromise() : reject(new Error(`browser install exited ${code}`))));
  });
  bin = findChromeBinary();
  if (!bin) throw new Error("Chrome for Testing install finished but binary not found");
  return bin;
}

function writeDevModePrefs(profileDir) {
  const def = join(profileDir, "Default");
  mkdirSync(def, { recursive: true });
  writeFileSync(
    join(def, "Preferences"),
    JSON.stringify({
      extensions: { ui: { developer_mode: true } },
      profile: { exit_type: "Normal", exited_cleanly: true }
    })
  );
}

function startChrome(chromeBin) {
  rmSync(PROFILE_DIR, { recursive: true, force: true });
  writeDevModePrefs(PROFILE_DIR);
  const args = [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    "--no-sandbox",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    `--load-extension=${EXT_ROOT}`,
    `--disable-extensions-except=${EXT_ROOT}`,
    "about:blank"
  ];
  const child = spawn(chromeBin, args, {
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logBuf = "";
  child.stdout.on("data", (d) => {
    logBuf += d.toString();
  });
  child.stderr.on("data", (d) => {
    logBuf += d.toString();
  });
  return { child, getLog: () => logBuf };
}

async function waitForDebugger(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`Chrome debugger not ready on :${DEBUG_PORT}`);
}

async function resolveExtensionId(browser) {
  const page = await browser.newPage();
  await page.goto("chrome://extensions", { waitUntil: "domcontentloaded" });
  // Prefer Preferences path match (reliable for unpacked)
  const prefsPath = join(PROFILE_DIR, "Default", "Preferences");
  if (existsSync(prefsPath)) {
    const prefs = JSON.parse(await import("node:fs/promises").then((fs) => fs.readFile(prefsPath, "utf8")));
    const settings = prefs?.extensions?.settings || {};
    for (const [id, info] of Object.entries(settings)) {
      const pathVal = String(info?.path || "");
      if (pathVal.includes("undisturbed") || pathVal === EXT_ROOT) {
        await page.close();
        return id;
      }
    }
  }
  await page.close();
  // Fallback: open candidate popups from service workers
  const targets = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json());
  for (const t of targets) {
    const m = String(t.url || "").match(/chrome-extension:\/\/([a-z]{32})\//);
    if (!m) continue;
    const probe = await browser.newPage();
    try {
      await probe.goto(`chrome-extension://${m[1]}/popup/popup.html`, {
        waitUntil: "domcontentloaded",
        timeout: 5000
      });
      const title = await probe.$eval("h1", (el) => el.textContent.trim()).catch(() => "");
      if (title === "Undisturbed") {
        await probe.close();
        return m[1];
      }
    } catch {
      /* not ours */
    } finally {
      await probe.close().catch(() => {});
    }
  }
  throw new Error("Could not resolve Undisturbed extension id");
}

function startFixtureServer() {
  const pageHtml = `<!doctype html>
<html><head><title>Undisturbed E2E</title></head>
<body style="padding:48px;font-family:system-ui;background:#0b1220;color:#e2e8f0">
  <h1 id="keep">Keep me</h1>
  <div id="banner" class="banner" style="background:#7f1d1d;padding:12px;margin:8px 0">Annoying banner</div>
  <div id="cookie" class="cookie-overlay" style="background:#334155;padding:12px">Cookie overlay</div>
  <video id="player" width="240" height="120" controls></video>
  <button id="playBtn" style="display:block;margin-top:12px;padding:10px 16px">Play</button>
  <button id="pickTarget" class="promo-box" style="display:block;margin-top:16px;padding:20px">Pick this promo</button>
  <script>
    window.__clicks = [];
    document.getElementById("playBtn").addEventListener("click", () => {
      window.__clicks.push("playBtn");
      document.body.dataset.played = "1";
    });
  </script>
</body></html>`;

  const server = createServer((req, res) => {
    if (req.url === "/forbidden.m3u8") {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }
    if ((req.url || "").startsWith("/trigger-403")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><html><body style="padding:40px;background:#0b1220;color:#fff">
        <video id="player"></video>
        <button id="playBtn">Play</button>
        <script>
          window.__clicks=[];
          playBtn.onclick=()=>{window.__clicks.push("playBtn");document.body.dataset.played="1"};
          fetch("/forbidden.m3u8").catch(()=>{});
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(pageHtml);
  });

  return new Promise((resolvePromise) => {
    server.listen(FIXTURE_PORT, "127.0.0.1", () => resolvePromise(server));
  });
}

async function withExtPage(browser, extId, fn) {
  const page = await browser.newPage();
  await page.setViewport({ width: 420, height: 720 });
  await page.goto(`chrome-extension://${extId}/popup/popup.html`, {
    waitUntil: "domcontentloaded",
    timeout: 10000
  });
  try {
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

async function resetFeatures(extPage) {
  await extPage.evaluate(async () => {
    await chrome.runtime.sendMessage({ type: "UNDISTURBED_NMT_IDLE" });
    const cur = await chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_GET" });
    const features = cur.features;
    features.noMoreTabs = { enabled: false, closeDelayMs: 2000, focusedTabId: null };
    features.recovery403 = { ...features.recovery403, enabled: false };
    await chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_SET", features });
  });
}

async function closeFixtureTabs(extPage) {
  await extPage.evaluate(async (port) => {
    const tabs = await chrome.tabs.query({});
    const stale = tabs.filter((t) => (t.url || "").includes(`127.0.0.1:${port}`));
    if (stale.length) await chrome.tabs.remove(stale.map((t) => t.id));
  }, FIXTURE_PORT);
}

/**
 * Grant optional host access for the local fixture (needed for scripting /
 * webRequest in tests; production Hide elements uses activeTab instead).
 */
async function grantFixtureHostAccess(api, originPattern) {
  await api.evaluate(() => {
    let b = document.getElementById("__e2eGrantHost");
    if (!b) {
      b = document.createElement("button");
      b.id = "__e2eGrantHost";
      b.textContent = "grant-host";
      document.body.appendChild(b);
    }
  });
  const grantPromise = api.evaluate(async (origin) => {
    const b = document.getElementById("__e2eGrantHost");
    return new Promise((resolve) => {
      b.addEventListener(
        "click",
        async () => {
          try {
            const ok = await chrome.permissions.request({
              origins: [origin]
            });
            resolve({ ok: Boolean(ok) });
          } catch (error) {
            resolve({ ok: false, error: String(error?.message || error) });
          }
        },
        { once: true }
      );
    });
  }, originPattern);
  await api.click("#__e2eGrantHost");
  return grantPromise;
}

async function runTests(browser, extId) {
  const base = `http://127.0.0.1:${FIXTURE_PORT}`;
  const fixtureOrigin = `http://127.0.0.1:${FIXTURE_PORT}/*`;

  // ---- Popup UI ----
  await withExtPage(browser, extId, async (popup) => {
    await popup.waitForSelector("#panel-home.active");
    const title = await popup.$eval("h1", (el) => el.textContent.trim());
    log(title === "Undisturbed", "Popup brand title", title);

    const cards = await popup.$$eval(".feature-card h2", (els) => els.map((e) => e.textContent.trim()));
    log(
      cards.includes("Focus tab") && cards.includes("Hide elements") && cards.includes("Fix failed media"),
      "Overview feature cards",
      cards.join(", ")
    );

    await popup.evaluate(() => {
      document.querySelectorAll(".panel").forEach((p) => {
        p.classList.remove("active");
        p.hidden = true;
      });
      const panel = document.getElementById("panel-recovery");
      panel.classList.add("active");
      panel.hidden = false;
    });
    const defaults = await popup.evaluate(() => ({
      methods: document.getElementById("recoveryMethods")?.value,
      statuses: document.getElementById("recoveryStatuses")?.value
    }));
    log(
      defaults.methods?.includes("GET") && defaults.statuses?.includes("403"),
      "Recovery defaults prefilled",
      JSON.stringify(defaults)
    );

    await popup.screenshot({ path: join(__dirname, "popup-home.png") }).catch(() => {});
  });

  // ---- Hide elements + pick ----
  await withExtPage(browser, extId, async (api) => {
    await resetFeatures(api);
    await closeFixtureTabs(api);
    const granted = await grantFixtureHostAccess(api, fixtureOrigin);
    log(
      granted?.ok === true,
      "Fixture host access for scripting tests",
      JSON.stringify(granted)
    );
  });

  const page = await browser.newPage();
  const fixtureUrl = `${base}/?${RUN_ID}=page`;
  await page.goto(fixtureUrl, { waitUntil: "domcontentloaded" });

  let tabId;
  await withExtPage(browser, extId, async (api) => {
    tabId = await api.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url === url)?.id ?? null;
    }, fixtureUrl);
    log(Boolean(tabId), "Located fixture tab", String(tabId));

    const remove = await api.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        files: ["content/remove-elements.js"]
      });
      return chrome.tabs.sendMessage(id, {
        type: "UNDISTURBED_REMOVE_START",
        payload: { selectors: ["#banner", "#cookie"], mode: "observer" }
      });
    }, tabId);
    log(remove?.ok && remove.initialRemoved >= 2, "Hide elements removes matches", JSON.stringify(remove));
  });

  await page
    .waitForFunction(() => !document.getElementById("banner") && !document.getElementById("cookie"), {
      timeout: 4000
    })
    .then(() => log(true, "Fixture DOM cleaned after remove"))
    .catch(async () => {
      const left = await page.evaluate(() => ({
        banner: Boolean(document.getElementById("banner")),
        cookie: Boolean(document.getElementById("cookie"))
      }));
      log(false, "Fixture DOM cleaned after remove", JSON.stringify(left));
    });
  log(Boolean(await page.$("#keep")), "Non-matching #keep remains");

  // Pick: close popup before click so it does not consume pickResult mid-flight
  await withExtPage(browser, extId, async (api) => {
    await api.evaluate(async (id) => {
      await chrome.tabs.sendMessage(id, { type: "UNDISTURBED_REMOVE_STOP" }).catch(() => {});
      await chrome.storage.local.remove("pickResult");
    }, tabId);
    await page.reload({ waitUntil: "domcontentloaded" });
    tabId = await api.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url === url)?.id ?? null;
    }, fixtureUrl);
    await api.evaluate(async (id) => {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        files: ["content/remove-elements.js"]
      });
      await chrome.tabs.sendMessage(id, { type: "UNDISTURBED_PICK_START" });
    }, tabId);
  });

  const box = await page.$("#pickTarget");
  const bb = await box.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 8 });
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await sleep(700);

  await withExtPage(browser, extId, async (api) => {
    const state = await api.evaluate(async () => chrome.storage.local.get(["pickResult", "autoRemoveDrafts"]));
    const picked =
      state.pickResult?.selector ||
      state.autoRemoveDrafts?.["127.0.0.1"]?.selectors ||
      "";
    log(
      String(picked).includes("pickTarget") || String(picked).includes("promo"),
      "Pick mode captures selector",
      JSON.stringify(state).slice(0, 280)
    );
  });

  // ---- Focus tab (mute + close + idle) ----
  await withExtPage(browser, extId, async (api) => {
    await api.evaluate(async (id) => {
      const cur = await chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_GET" });
      const features = cur.features;
      features.noMoreTabs = { enabled: true, closeDelayMs: 800, focusedTabId: id };
      await chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_SET", features });
      await chrome.runtime.sendMessage({ type: "UNDISTURBED_NMT_ACTIVATE", focusedTabId: id });
    }, tabId);
  });

  await page.bringToFront();
  const noisyUrl = `${base}/?noisy-${RUN_ID}`;
  const noisy = await browser.newPage();
  await noisy.goto(noisyUrl, { waitUntil: "domcontentloaded" });
  await sleep(250);

  let muted = null;
  await withExtPage(browser, extId, async (api) => {
    muted = await api.evaluate(async (url) => {
      const t = (await chrome.tabs.query({})).find((x) => x.url === url);
      return t?.mutedInfo?.muted ?? null;
    }, noisyUrl);
  });
  await sleep(1200);
  let closed = false;
  await withExtPage(browser, extId, async (api) => {
    closed = await api.evaluate(async (url) => {
      return !(await chrome.tabs.query({})).some((x) => x.url === url);
    }, noisyUrl);
  });
  log(muted === true && closed, "Focus tab mutes then closes new tab", `muted=${muted} closed=${closed}`);

  await page.close();
  await sleep(500);
  await withExtPage(browser, extId, async (api) => {
    const after = await api.evaluate(async () =>
      chrome.runtime.sendMessage({ type: "UNDISTURBED_NMT_GET" })
    );
    log(
      after?.noMoreTabs?.enabled === false,
      "Closing focused tab idles Focus tab",
      JSON.stringify(after)
    );
  });

  // ---- 403 recovery ----
  await withExtPage(browser, extId, async (api) => {
    const granted = await grantFixtureHostAccess(api, fixtureOrigin);
    log(
      granted?.ok === true,
      "Optional recovery permissions granted",
      JSON.stringify(granted)
    );

    const setResult = await api.evaluate(async (origin) => {
      const cur = await chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_GET" });
      const features = cur.features;
      features.noMoreTabs.enabled = false;
      features.recovery403 = {
        ...features.recovery403,
        enabled: true,
        hostPatterns: [origin],
        methods: ["GET"],
        statusCodes: [403],
        pathPatterns: ["forbidden", "*.m3u8"],
        refresh: false,
        clickSequence: [{ selector: "#playBtn", delayMs: 100, waitForMs: 3000 }],
        cooldownMs: 1000,
        maxRetriesPerTab: 3,
        onlyActiveTab: false
      };
      return chrome.runtime.sendMessage({ type: "UNDISTURBED_FEATURES_SET", features });
    }, fixtureOrigin);
    log(
      setResult?.ok === true && setResult?.listening === true,
      "Recovery listener attached for fixture host",
      JSON.stringify(setResult)
    );
  });

  const recoveryPage = await browser.newPage();
  await recoveryPage.goto(`${base}/trigger-403?${RUN_ID}`, {
    waitUntil: "domcontentloaded"
  });
  await recoveryPage.bringToFront();
  await recoveryPage.evaluate(() => fetch("/forbidden.m3u8").catch(() => {}));
  await sleep(2500);
  const played = await recoveryPage.evaluate(() => ({
    played: document.body.dataset.played,
    clicks: window.__clicks
  }));
  log(
    played.played === "1" || (played.clicks || []).includes("playBtn"),
    "403 recovery click sequence runs",
    JSON.stringify(played)
  );

  await withExtPage(browser, extId, async (api) => {
    const logEntries = await api.evaluate(async () => {
      const st = await chrome.storage.local.get("recoveryLog");
      return st.recoveryLog || [];
    });
    log(
      Array.isArray(logEntries) && logEntries.length > 0,
      "Recovery log records failure",
      `entries=${logEntries.length}`
    );
    await resetFeatures(api);
  });

  await recoveryPage.close().catch(() => {});
}

async function main() {
  console.log(`Extension root: ${EXT_ROOT}`);
  const chromeBin = await ensureChrome();
  console.log(`Chrome: ${chromeBin}`);

  const server = await startFixtureServer();
  const { child, getLog } = startChrome(chromeBin);

  let browser;
  try {
    await waitForDebugger();
    await sleep(800);
    browser = await puppeteer.connect({
      browserURL: `http://127.0.0.1:${DEBUG_PORT}`,
      defaultViewport: null
    });
    const extId = await resolveExtensionId(browser);
    console.log(`Extension id: ${extId}\n`);
    await runTests(browser, extId);
  } catch (err) {
    console.error(err);
    if (getLog()) console.error("\n--- chrome log ---\n", getLog().slice(-2000));
    results.push({ ok: false, name: "Runner error", detail: String(err) });
  } finally {
    writeFileSync(join(__dirname, "last-results.json"), JSON.stringify({ results }, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    const passed = results.length - failed;
    console.log(`\n${passed}/${results.length} passed`);

    if (browser) {
      if (KEEP_OPEN) {
        console.log("KEEP_OPEN=1 — disconnecting Puppeteer, Chrome left running");
        await browser.disconnect();
      } else {
        await browser.disconnect().catch(() => {});
        child.kill("SIGTERM");
      }
    } else if (!KEEP_OPEN) {
      child.kill("SIGTERM");
    }
    server.close();
    process.exit(failed ? 1 : 0);
  }
}

main();
