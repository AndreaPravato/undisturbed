# Undisturbed

Chrome extension (Manifest V3) that combines **No More Tabs**, **AutoRemoveElement**, and a configurable **403 recovery** helper. Each feature can be turned on independently.

## Features

### 1. No More Tabs (optional)

When enabled, new tabs are muted, focus returns to your chosen tab, and the new tab is closed after a configurable delay (default 2s).

- Toggle on/off in the popup
- Pick which tab to keep focused
- Closing the focused tab idles the feature

### 2. Auto-remove elements (optional)

Remove DOM nodes matching CSS selectors on the active tab — immediately via `MutationObserver`, or on a polling interval.

- Start / Stop per tab (does not survive reload until you Start again)
- Element **Pick** mode
- Per-site drafts and recent configurations
- Optional toolbar badge with removed count

### 3. 403 recovery (optional, new)

Watch network responses. When a request matches your rules (method, status code, URL path), Undisturbed can:

1. **Refresh** the tab (optional)
2. Run a **click sequence** — each step has a CSS selector, delay before click, and max wait for the element

Useful when a media/playlist `GET` returns `403` and clicking the video area (or a play control) recovers playback.

Configurable:

| Setting | Purpose |
| --- | --- |
| HTTP methods | e.g. `GET` |
| Status codes | e.g. `403` |
| Path patterns | substring or `*` wildcards; empty = any path |
| Refresh before click | reload the tab first |
| Click sequence | selector + delay + wait, multiple steps |
| Cooldown / max retries | avoid refresh loops |
| Active tab only | ignore background tabs |

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this folder (`undisturbed`)

## E2E tests

Live checks against Chrome for Testing with the unpacked extension loaded:

```bash
cd e2e
npm install
npm test
```

First run downloads Chrome for Testing into `e2e/.browser/`. Covers popup UI, Focus tab (mute/close/idle), Hide elements + Pick, and 403 recovery.

Optional: `KEEP_OPEN=1 npm test` leaves the browser open after the run.

## Project layout

```
undisturbed/
├── manifest.json
├── background.js              # service worker (NMT + 403 + icons)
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
├── e2e/                       # live Chrome extension tests
├── icons/                     # toolbar / store sizes
└── README.md
```

## UX notes

- Popup opens on a **feature overview** with status pills and toggles
- Detail screens use a clear **back** path and progressive disclosure
- Recovery settings **auto-save** as you edit
- Enabling Focus tab / Fix failed media jumps into setup when useful

## Permissions

- `storage` — settings, drafts, recovery log
- `tabs` — focus / mute / close / reload
- `scripting` + `activeTab` — inject remove/picker/recovery scripts
- `webRequest` + host access — detect failed responses for recovery

No data is sent off-device.

## References

Built from the behavior of:

- `REFERENCE_NoMoreTabs` — mute / refocus / close popup tabs
- `REFERENCE_AutoRemoveElement` — CSS selector removal + picker
