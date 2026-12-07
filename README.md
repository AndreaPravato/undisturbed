# Undisturbed

Chrome extension (Manifest V3) that helps you stay focused with three optional tools: mute and dismiss popup tabs, hide page elements, and recover from failed media requests. Each feature can be turned on independently.

## Features

### 1. Focus tab (optional)

When enabled, new tabs are muted, focus returns to your chosen tab, and the new tab is closed after a configurable delay (default 2s).

- Toggle on/off in the popup
- Pick which tab to keep focused
- Closing the focused tab idles the feature

### 2. Hide elements (optional)

Remove DOM nodes matching CSS selectors on the active tab — immediately via `MutationObserver`, or on a polling interval.

- Start / Stop per tab (does not survive reload until you Start again)
- Element **Pick** mode
- Per-site drafts and recent configurations
- Optional toolbar badge with removed count

### 3. Fix failed media (optional)

Watch network responses **only on domains you list**. When a request matches your rules (host, method, status code, URL path), Undisturbed can:

1. **Refresh** the tab (optional)
2. Run a **click sequence** — each step has a CSS selector, delay before click, and max wait for the element

Useful when a media/playlist `GET` returns `403` and clicking the video area (or a play control) recovers playback.

`webRequest` and host access are **optional**: Chrome asks only when you enable this feature / apply domains. There is no install-time “all sites” permission.

Configurable:

| Setting | Purpose |
| --- | --- |
| Domains to watch | e.g. `cdn.example.com` (required; narrow host access) |
| HTTP methods | e.g. `GET` |
| Status codes | e.g. `403` |
| Path patterns | substring or `*` wildcards; empty = any path on watched hosts |
| Refresh before click | reload the tab first |
| Click sequence | selector + delay + wait, multiple steps |
| Cooldown / max retries | avoid refresh loops |
| Active tab only | ignore background tabs |

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this folder (`undisturbed`)

## Site & privacy

Public presentation page and privacy policy:

- https://andreapravato.github.io/undisturbed/
- https://andreapravato.github.io/undisturbed/privacy.html

## E2E tests

Live checks against Chrome for Testing with the unpacked extension loaded:

```bash
cd e2e
npm install
npm test
```

First run downloads Chrome for Testing into `e2e/.browser/`. Covers popup UI, Focus tab (mute/close/idle), Hide elements + Pick, and Fix failed media.

Optional: `KEEP_OPEN=1 npm test` leaves the browser open after the run.

## Project layout

```
undisturbed/
├── manifest.json
├── background.js              # service worker
├── brand/                     # logo masters (PNG)
├── content/
│   ├── remove-elements.js     # auto-remove + picker
│   └── recovery-actions.js    # post-reload click sequence
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── shared/
│   ├── defaults.js
│   └── storage.js
├── docs/                      # GitHub Pages site + privacy policy
├── e2e/                       # live Chrome extension tests
├── icons/                     # toolbar / store sizes
└── README.md
```

## Permissions

- `storage` — settings, drafts, recovery log
- `tabs` — focus / mute / close / reload
- `scripting` + `activeTab` — inject remove/picker/recovery scripts on the active tab
- `webRequest` — observe completed requests for Fix failed media (no blocking)
- **Optional host access** — only the domains you list for Fix failed media; requested when you enable / apply domains

No data is sent off-device. See the [privacy policy](https://andreapravato.github.io/undisturbed/privacy.html).

## Credits & provenance

This repository was prepared with the aid of AI.

Undisturbed builds on earlier browser extensions by Andrea, and adds extra features (including Fix failed media):

- [No More Tabs](https://addons.mozilla.org/en-US/firefox/addon/no-more-tabs/) (Firefox)
- [AutoRemoveElement](https://chromewebstore.google.com/detail/autoremoveelement/hoaodgimokiijjemoihjkdcpcfpipoei?hl=en) (Chrome)
