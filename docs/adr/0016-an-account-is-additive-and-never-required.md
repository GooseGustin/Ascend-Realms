# An account is additive and never required

Ascend gains optional sign-in. The invariant:

**The app is fully usable, forever, with no account.** The vault opens, the Steward runs on a
bring-your-own key, every local feature works offline, and the app never blocks on a network call
at launch.

An account buys exactly three things: **billing identity, hosted storage, and a managed inference
quota.** It is created at the moment a user first asks for one of those — never at onboarding.

**Credentials live in the OS credential store** — Windows Credential Manager, Keychain, libsecret.
Never the vault, never SQLite.

## Why

The boundary erodes silently. Every feature eventually finds a reason to want the account, and one
day the app checks for a session at launch — at which point local-first is a slogan. Writing the
invariant down before any code exists is the only cheap moment to do it.

Two pressures are already visible and should be named. **Gmail** is the sharper: `DESIGN.md` §12
deliberately refused to build Gmail OAuth into the app, choosing a plugin that writes `email.md`
so that a broken feed breaks in a script the user can run by hand. An account makes building it in
tempting again. It should not — the plugin keeps its own credential, and the account is not an
OAuth broker. **Backup for non-git users** is the feature most likely to drift into being
mandatory, because losing it would genuinely hurt.

Credential placement has only one defensible answer. The vault is disqualified outright: it is
pushed to a remote and cloned to other devices, so a token there is a token in git history
forever. SQLite is plaintext in `.ascend/`, readable by anything running as the user.

The threat model shifts with the money. Today the worst case on the loopback port is that someone
reads the user's notes. Afterwards it is that someone spends the user's inference budget, which is
a materially more attractive target sitting behind the same random port and `Origin` allowlist.

## Considered Options

**Account-first onboarding**, the industry default, was rejected as incompatible with everything
`DESIGN.md` claims.

**No account at all**, keeping ADR-0012's payments anonymous, was rejected as unworkable — billing
needs an identity, and hosted storage needs to know whose vault it is holding.

**A local account with no server** was rejected as theatre.

## Consequences

**"No auth, no OAuth, no cloud" is narrowed to the extension**, where it stays true: the extension
talks only to the Service's WebSocket. `CLAUDE.md` should say so of the extension rather than of
the app.

**The Service rate-limits inference calls itself**, so a compromised tab hits a wall rather than a
bill. ADR-0005's security section gains the note that the token now protects spend, not only
privacy.

**Sign-out must be total and local.** It cannot take the vault, the Sessions, the Presets or the
Garden with it — all of which are now files (ADR-0013).

**The account arrives at stage 8** with the rest of the paid infrastructure (ADR-0012), not
before.
