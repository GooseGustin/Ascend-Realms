# Native messaging for Service discovery

The extension discovers the Service's random port and initial token through OS-mediated native messaging. It asks the registered native host for `{ port, token }`; it never reads a local discovery file, scans ports, or depends on a fixed discovery port.

The CLI installs the native-host manifest on first run. The host manifest allowlists the registered extension IDs, so the operating system—not a guessable local file or an open port—authorises which extensions may ask for Service credentials.

## Decision

- The extension requests `{ port, token }` from the native host.
- No file-reading, port scanning, or fixed discovery port is used.
- The CLI installs and updates the host manifest, including when an extension reinstall produces a new extension ID.
- Native messaging works for the first Windows Chromium release and does not need to be reworked for a later Firefox adapter.

## Why

A fixed port is a known attack surface. Reading a file requires filesystem access the extension does not have on every platform, and the file location would be guessable. Native messaging is OS-mediated: only the registered extension can talk to the host, and the manifest's extension-ID allowlist is enforced by the operating system.

ADR-0017 already made the CLI the distribution channel, so installing the host manifest is a one-time CLI action rather than new user-facing complexity.

## Considered Options

**A fixed discovery port** was rejected because it turns Service discovery into a permanent, well-known localhost target.

**Reading a local discovery file** was rejected because extension filesystem permissions and file locations are platform-dependent and still require a trust boundary.

**Port scanning** was rejected because it adds unnecessary localhost probing and still needs a credential-exchange protocol.

## Consequences

- Service discovery is mediated by the OS and the CLI-installed native host.
- The extension manifest must be kept in sync with extension IDs, especially after reinstall.
- Discovery remains secure and portable across Chromium and Firefox.
- The app tab still performs the separate one-time token handshake and cookie exchange described in ADR-0002; native messaging supplies the initial Service endpoint and token.
