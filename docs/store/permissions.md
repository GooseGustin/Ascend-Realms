# Permission justifications

Each entry below was checked against `packages/extension/manifest.json` and the place in `packages/extension/src` that uses it. The dashboard asks for these as free text. The "Text for the dashboard" column is what to paste.

## Permissions

| Permission | Where the code uses it | Text for the dashboard |
|------------|------------------------|------------------------|
| `nativeMessaging` | `chrome.runtime.sendNativeMessage("ascend_realms.native_host", ...)` in `src/background.ts` | The extension finds the Ascend Service on the user's machine by asking the native host that the Ascend installer registers. The host replies with the Service's local port and a one-time token. A browser extension has no other way to find a local program. |
| `declarativeNetRequest` | `updateDynamicRules` and `getDynamicRules` in `src/background.ts`, rules built in `src/rules.ts` | While the user's focus run is going, page loads of the sites the user chose to block are redirected to the extension's own block page. Rules are dynamic because the user edits the list. The extension does not read the page. |
| `alarms` | `chrome.alarms.create` in `src/background.ts` | Wakes the suspended service worker every 30 seconds to reconnect to the Service. Also wakes it at the moment a focus run or a temporary pass ends, so blocking stops on time. |
| `notifications` | `chrome.notifications.create` in `src/background.ts` | Shows the user's Reminders, the "Dungeon ended" notice and the "Saved to Inbox" result as browser notifications. |
| `storage` | `chrome.storage.local` and `chrome.storage.session` in `src/background.ts`, `src/enforcer.ts` and `src/outbox.ts` | Keeps the last blocking rules (so blocking holds if the worker restarts), the queue of up to 50 Captures waiting for the Service, and the notices already shown. |
| `contextMenus` | `chrome.contextMenus.create` in `src/background.ts` | Adds the right-click items "Send selection", "Send link" and "Send image to Ascend Inbox". |
| `sidePanel` | `chrome.sidePanel.setPanelBehavior`, `setOptions` and `open` in `src/background.ts` and `src/panel-model.ts` | Shows the side panel that follows the user across tabs: the Dungeon countdown, today's Tasks, Quick-capture and notes for the Realm in front. |

## Host permission

| Host permission | Where the code uses it | Text for the dashboard |
|-----------------|------------------------|------------------------|
| `<all_urls>` | Redirect rules in `src/rules.ts`, and `chrome.tabs.query` and `tabs.reload` in `src/background.ts` | A site the user blocks can be any site, and it is not known when the extension is published. A redirect rule needs host access to the sites it acts on. The same access lets the extension see a tab's address so it can reload a tab that was already open on a site that has just become blocked. The extension has no content script, injects no script and reads no page content. |

Whether `<all_urls>` can be narrowed is the one question to settle before submission. See "Open questions" below.

## Native messaging host

The manifest names no host. The host is `ascend_realms.native_host`, registered on the user's machine by `ascend install` and `ascend native-host` (`packages/service/src/native-host-install.ts`). Its manifest allows only this extension's ID, `embmnmbijmnpmfnkjoiejfocimebhocn`, in `allowed_origins`. The host finds the running Service from its lock file and mints a one-time token, then replies with `{ port, token }`. The credential the host spends never reaches the extension. The user installs the host with the Service. The store package does not contain it.

## Web-accessible resources

`blocked.html` and `challenge.html` are listed as web accessible to `<all_urls>`. A redirect from a blocked site's page can only reach an extension page that is web accessible. Both pages do nothing when framed (`top !== self`), and the worker counts an attempt only for a top-level document.

## Permissions the extension does not request

`tabs`, `scripting`, `webRequest`, `history`, `cookies`, `activeTab` and content scripts are not requested. The extension README notes that reading link text and `alt` text would need `scripting`, which is why a Capture of a link uses the selection or the address.

## Open questions for the owner

1. `<all_urls>` is the broadest permission and will draw the most review time. `declarativeNetRequest` redirects need host access, so it cannot simply be removed. Two narrower routes exist: ask for sites at run time as optional host permissions when the user adds one to a Preset, or use `declarativeNetRequestWithHostAccess`. Both change the product, because the Always-Blocked List and adult categories are meant to cover sites the user has not named yet. The current text justifies `<all_urls>` as it stands. It is not a reason to refuse the listing, but expect a longer review.
2. The `description` in the manifest does not match the short description in `listing.md`. Update the manifest before upload.
3. A store chooses the key of a new listing, so the store ID may differ from `EXTENSION_ID`. `docs/install.md`, "The extension's ID", has the steps.
