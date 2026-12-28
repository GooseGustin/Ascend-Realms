# Privacy statement

This statement covers the Ascend Realms browser extension. It was checked against the source in `packages/extension` and says only what that code does. If the code changes, re-check this page before the next release.

## Summary

The extension sends no data to any server on the internet. It talks only to the Ascend Service running on your own computer, at `127.0.0.1`. It needs no account. It has no analytics, no advertising and no tracking.

## What the extension connects to

- The Service, over a WebSocket at `ws://127.0.0.1:<port>`. The only `WebSocket` in the extension is opened in `src/background.ts` to that address. The port is not fixed: the extension learns it from the native host.
- The native messaging host `ascend_realms.native_host`, which the Service's installer registers on your machine. The extension asks it for the Service's port and a one-time token. The host runs locally and replies `{ port, token }`.
- The Service accepts the connection only from this extension's fixed origin and only with a token that has not been used before.

The extension code makes no `fetch` call and no other network request of its own. A search of `packages/extension/src` finds no other WebSocket, no `fetch` and no `XMLHttpRequest`.

When a blocked page opens, the extension redirects the navigation to its own `blocked.html` or `challenge.html`. After you give the right phrase to a Soft Block, it opens `https://<host>/`, the site you asked for. That is a normal navigation you started.

## What the extension handles

All of this stays on your machine, between the extension, the Service and your vault.

| Data | Why | Where it goes |
|------|-----|---------------|
| Blocking rules (the sites in your Preset and Always-Blocked List) | To block those sites while a Dungeon runs | Sent by the Service, kept in `chrome.storage.local` |
| The count of blocked attempts | To record `Blocked attempts` in the Session | Sent to the Service |
| The phrase you type for a Soft Block or End early | To let the Service check it | Sent to the Service. The extension never holds the correct phrase. |
| A Capture: the selected text, link or image address you right-click, with the page title and address | To save it to `Core/Inbox.md` | Sent to the Service, which writes it to your vault. Queued in `chrome.storage.local` when the Service is away. |
| Text you type in the side panel (Quick-capture, a Task, a note) | To save it in your vault | Sent to the Service |
| The open tabs' addresses | To reload a tab on a site that has just become blocked, and to focus the app tab | Read in the browser. Not sent to the Service. |
| A heartbeat: browser name, extension version, whether a window has focus, whether Incognito access is on, and any fault code | To show "Extension connected" and to record a Protection Gap | Sent to the Service |

Where the Service stores these things is under your control. Your notes are Markdown files in your vault. The Service's cache is a local SQLite file. If you set up a git remote for your vault, the Service may push the vault there. That is a choice you make in the Service, and the extension has no part in it.

## What the extension does not do

- It does not read the content of web pages. It has no content script and does not use the `scripting` permission.
- It does not collect your browsing history. It does not send the addresses of the sites you visit to anyone.
- It does not require or offer an account, and it never asks for credentials or payment details.
- It does not sell, share or transfer data to a third party.
- It does not use remote code.

## Notifications

The extension shows Notices as browser notifications. The text comes from the Service on your machine.

## Your control

Disable or remove the extension in your browser's extension page. Blocking then stops for that browser, and the Service records a Protection Gap. Your notes are plain files you own, so removing the extension deletes none of them. The extension's own stored data (rules and queued Captures) is removed with the extension.

## Data usage disclosure for the store dashboard

The Chrome Web Store asks which data types the extension handles. Based on the code, answer as follows, and have the owner confirm.

- Web history: the extension reads open tab addresses locally only to reload newly blocked tabs. It stores and transmits none. The owner decides whether the dashboard wants this disclosed.
- Website content: a Capture the user chooses to send. It goes only to the user's own local Service.
- User activity: the blocked-attempt count goes only to the local Service.
- The three certifications (no sale, no unrelated use, no creditworthiness use) can all be ticked.

## Contact

The owner supplies a contact address or the repository's issue tracker URL before submission.

## License

The project is released under the MIT license. The license file is added in issue #186.
