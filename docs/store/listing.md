# Store listing text

This is the final text for the Chrome Web Store listing of the Ascend Realms extension. Edge Add-ons asks for the same fields and can reuse it. Nothing here has been submitted. Submitting needs an explicit yes from the owner (issue #188).

The store reads the summary from the `description` field of `packages/extension/manifest.json`, not from this page. That field currently says "Connects your browser to the Ascend Service on this machine." Change it to the short description below before the first upload, so the two do not disagree.

## Name

Ascend Realms

## Short description

The limit is 132 characters. This text is 128.

> Blocks the sites you chose during a focus run and saves pages to your notes. Works with the Ascend Service on your own computer.

## Long description

Ascend Realms is a local-first workspace for focused work, organised around Realms: areas of work such as Coding, Studying or Writing. Your Markdown notes are the only source of truth. This extension is the browser's thin link to it.

The extension needs the Ascend Service, which runs on your own computer. Install the Service first (see the install guide in the Ascend Realms repository). Without the Service the extension does nothing useful, and it never starts the Service itself.

What it does:

- Blocks sites during a Dungeon. A Dungeon is a focus run of a chosen duration. If you start it with a Preset, the Preset's Hard Blocks do not load. A Soft Block shows a page that asks for your confirmation phrase. The Always-Blocked List applies at all times.
- Captures to your Inbox. Right-click a selection, a link or an image and choose "Send to Ascend Inbox". The Capture is saved to `Core/Inbox.md` in your vault. If the Service is not running, up to 50 Captures wait in the browser and are sent when it returns.
- Shows Notices as browser notifications. A Reminder or a Dungeon ending reaches exactly one browser, the one you used most recently.
- Hosts a side panel. It shows the Dungeon countdown with Pause, Resume and End early, today's Tasks, Quick-capture, and a plain text box for the notes of the Realm in front in the app.

What it does not do:

- It has no account, no sign-in and no analytics.
- It sends nothing to any server on the internet. It talks only to the Ascend Service on 127.0.0.1, your own machine.
- It does not read page content.

Install the extension in every browser you use. Blocking runs in the Service, so a second browser does not let you escape it. Ascend records a Protection Gap when it can detect that blocking was not in force, for example when Incognito access is off.

Ascend Realms is open source under the MIT license.

## Category suggestion

Productivity. Chrome Web Store has no narrower category that fits a focus and notes tool.

## Single-purpose statement

The extension has one purpose: to connect the browser to the user's local Ascend Service, so that the Service can enforce the user's focus-run site blocking and receive the user's Captures from the browser.

The side panel, the notifications and the right-click menu are the surfaces of that same connection. They show the Service's state and send commands to it. They add no feature that works without the Service.

## Other fields the dashboard asks for

| Field | Value |
|-------|-------|
| Language | English |
| Support or homepage URL | The repository's GitHub page (`GooseGustin/Ascend-Realms`). The owner confirms the final URL. |
| Privacy policy URL | A public URL for `docs/store/privacy.md`. The owner must host it, for example as the rendered file in the repository. |
| Remote code | No. Every script ships in the package. |
| Data usage disclosures | See `privacy.md`. |
| Visibility | The owner decides: public, unlisted or private. |
