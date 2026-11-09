# Extension Package

The `extension` package contains the browser extension for Ascend Realms. The extension provides additional functionality that is not available in the web application, such as site blocking and quick capture.

## Key Features

-   **Site Blocking:** The extension can block websites to help the user stay focused.
-   **Quick Capture:** The extension provides a quick way to capture notes and links from the browser.
-   **Dungeon Timer:** The extension displays a timer for focus sessions.

## Directory Structure

The `extension` package has the following directory structure:

-   **`src/`**: Contains the source code for the extension.
-   **`build.ts`**: The build script for the extension.
-   **`tsconfig.json`**: The TypeScript configuration file.
-   **`README.md`**: Contains information about the extension.

**Note:** The extension is still in the early stages of development and is not yet functional.

## Native Messaging

The extension communicates with the `service` package using native messaging. The `service` acts as the native messaging host, and the extension sends and receives messages from it.

The following is an example of how the extension sends a message to the service:

```typescript
const port = chrome.runtime.connectNative('com.ascend_realms');

port.onMessage.addListener((msg) => {
  console.log('Received message from native host:', msg);
});

port.onDisconnect.addListener(() => {
  console.log('Disconnected from native host');
});

function sendMessage(msg: any) {
  port.postMessage(msg);
}
```

This allows the extension to communicate with the service without having to go through the web application. This is useful for features such as site blocking, where the extension needs to be able to communicate with the service even when the web application is not open.
