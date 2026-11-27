# Side panel spike (issue #8)

Question: can a click in the app tab (a web page on `http://127.0.0.1:<port>`) open the
extension's side panel? `chrome.sidePanel.open()` (Chrome 116+) "may only be called in response
to a user action", and the call runs in the extension's service worker, not the page. The answer
decides how the Dungeon panel's "Keep the timer beside other tabs" link behaves (spec #7, stories
48 and 49).

Throwaway code. It is not part of `packages/extension` and nothing imports it.

```
spike/sidepanel/
  serve.ts            serves page/index.html on http://127.0.0.1:5199 (PORT to change)
  page/index.html     stands in for the app tab: route buttons and a results table
  extension/          unpacked MV3 extension: manifest, background.js, content.js, panel.html
```

## Routes tried

| Route | Path from the click to `sidePanel.open()` | Expected |
|---|---|---|
| A1 | page `chrome.runtime.sendMessage(extId)` via `externally_connectable`, `onMessageExternal`, `open({ tabId })` | opens |
| A2 | as A1, `open({ windowId })` | opens |
| A3 control | as A1, but the worker awaits `chrome.tabs.query` before `open()` | fails: user-gesture error |
| A4 control | as A1, but the page sends 6 s after the click (activation expired) | fails: user-gesture error |
| B | button owned by the content script (closed shadow root), `runtime.sendMessage`, `onMessage` | opens |
| C1, C2 | page `window.postMessage`, content script relays with `runtime.sendMessage` | opens |
| toolbar | click the extension's toolbar icon (`setPanelBehavior({ openPanelOnActionClick: true })`) | opens (the fallback) |

Every route calls `open()` synchronously in the listener and uses `sender.tab` for the ID, because
any `await` before `open()` loses the gesture (A3 shows this).

## Expected outcome, and why

**Expected: yes in both browsers, by route A.** Chromium forwards the sender's user-gesture state
with extension messages. A message sent during a click's transient activation (about 5 s) lets
the receiving listener call gesture-gated APIs. This holds for `runtime.sendMessage` from a
content script, which community reports confirm opens the side panel. A web page messaging
through `externally_connectable` takes the same messaging path, so it should behave the same.
The controls should fail: A3 because one `await` ends the gesture window, A4 because the
activation has expired before the message is sent. If A3 and A4 do not fail, the test is not
measuring what it claims to measure. Treat the A1 and A2 results as unproven until the controls
fail.

Edge is Chromium, ships `chrome.sidePanel`, and should match Chrome. The risk is Edge's own
sidebar: the extension panel may open in a different place, or need the sidebar enabled.

Things this research could not settle without a browser, and which the run settles:

- No Chrome doc says whether gestures cross `onMessageExternal`. The docs list only "a user
  gesture on an extension page or content script". So A1 is a likely yes, not a documented one.
- Story 50 hides the panel on the Ascend tab with `setOptions({ tabId, enabled: false })`. If the
  panel is disabled on the very tab that sends the click, `open({ tabId })` should fail. And
  `open({ windowId })` may open a global panel that only shows once you switch tabs. The real
  design needs to know which of the two applies.
- A Chrome 127 regression report says a content-script click stopped opening the panel when the
  script also had a `mousedown` listener. Route B has no such listener. Note your version.

## Manual test procedure

Run these steps once in Chrome and once in Edge.

1. From the repo root, run `bun spike/sidepanel/serve.ts`. Leave it running.
2. Open `chrome://extensions` (in Edge, `edge://extensions`). Turn on Developer mode. Click
   **Load unpacked** and pick `spike/sidepanel/extension`.
3. Pin the "Ascend side panel spike" toolbar icon.
4. Open `http://127.0.0.1:5199/` in a new tab. Check that the page shows an extension ID. If it
   says "not detected", reload the page.
5. Note the browser version from `chrome://version` or `edge://version`.
6. Click each button below, in this order. Close the side panel after every success.
   1. A1
   2. A2
   3. A3
   4. A4: wait 6 s for its result.
   5. C1
   6. C2
   7. The purple **B** button at the bottom right.
   8. The toolbar icon.
7. Record each row of the results table: "opened" or "failed", with the error text. A route
   counts as working only if the panel became visible.
8. Click **Disable panel on this tab**. Retry A1, then A2. After each one, switch to a different
   tab and back. Write down where, if anywhere, the panel appears. Then click **Re-enable**.
9. To check the worker logs, open the extension's "service worker" link on the extensions page.

## Reading the result

- **A1 or A2 opens, and A3 and A4 fail:** yes. The rail link can open the panel directly, through
  `externally_connectable` from the app origin. The real manifest needs
  `"externally_connectable": { "matches": ["http://127.0.0.1/*"] }`, and the handler must call
  `open()` before any `await`.
- **A fails, but C or B opens:** yes, but only through a content script. The app posts a window
  message and the content script relays it. The extension then needs a content script on the app
  origin.
- **Only the toolbar icon opens:** no. Ship the fallback from story 49: a hint that says to click
  the Ascend toolbar icon, with `openPanelOnActionClick: true`.
- **The toolbar icon also fails:** the fallback is broken. Report that before anything else.
- **Step 8:** if `open({ tabId })` fails while the panel is disabled on the Ascend tab, the rail
  link must use `open({ windowId })`. It may also need to enable the panel for the other tabs.
  Record what you saw.

Post the yes/no for Chrome and Edge, the versions and the table on #8 and #7. Then delete this
folder, or keep it if Stage 2 wants a regression check.
