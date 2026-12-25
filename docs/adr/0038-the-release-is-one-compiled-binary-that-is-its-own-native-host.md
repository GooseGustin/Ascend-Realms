# The release is one compiled binary that is its own native host

Status: accepted (issue #165). Builds on ADR-0005, 0006, 0017 and 0019.

## Decision

- A release is one `bun build --compile` executable per OS. The app's `dist` and the SQL schema are
  embedded in it by a generated entry point (`scripts/build-release.ts`); the Service reads them from
  the embedded set when one is registered and from the checkout otherwise.
- The binary is also the native messaging host. With no `bun` and no script to bundle, the host
  launcher runs `ascend native-host-run`. A checkout still bundles `native-host.ts` as before.
- `ascend update` reads GitHub's "latest release" feed, checks the binary against the release's
  `SHA256SUMS`, and replaces itself. It runs only when the user types it.
- The app and the extension compare their release with the Service's on major and minor numbers only,
  and say "update the Service" (client newer) or "reload"/"update the extension" (client older).
- Early testers get unsigned binaries and a documented SmartScreen warning.
- The app tab is opened by the CLI with a one-time handshake token in the address (`/?handshake=`),
  which serves the document and sets the session cookie, so the long-lived CLI credential never goes
  into browser history.

## Rejected

- Bundling `bun` beside a script: a second 100 MB runtime and a launcher that breaks when the user
  deletes it. The binary already is a runtime.
- Comparing patch numbers: the extension's store review lags the Service, so a patch difference would
  nag for no reason.
- A background updater or an in-app "update now": decided against while a person has to trust a binary
  replacing itself. The open question in #165 is answered "manual only"; an in-app prompt can come later.
- Paying for a certificate now: it costs money and time and the tester audience is small.

## Cost

Windows cannot delete its own running executable, so uninstall and update rename it to `.old` and a
leftover file remains until the next run. Cross-compiled binaries are not run by CI on their target OS,
so a broken macOS build would be found by the first person to run it.
