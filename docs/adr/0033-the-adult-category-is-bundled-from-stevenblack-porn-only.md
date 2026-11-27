# The adult category is bundled from StevenBlack's porn-only list

The `adult` category of the Always-Blocked List (ADR-0032) is backed by the StevenBlack/hosts
`alternates/porn-only/hosts` file, fetched at a pinned release tag when the extension is built and
compiled into one static `declarativeNetRequest` ruleset. The ruleset packs many hostnames into
each rule's `requestDomains`, ships disabled, and is enabled while `adult` is on the enforced
list. A reviewed exclusion file removes known false positives at build time. The list changes
only when the extension is rebuilt for a release. The research behind this is in
`docs/stage2-adult-blocklist-research.md`.

## Why

The list must be redistributable inside an extension and inside an app that may be closed-source
and commercial (ADR-0012). StevenBlack's aggregate is MIT, and its upstream sources are MIT or
CC BY 4.0, so attribution is the only obligation. It is actively released (about weekly), and at
76,811 hostnames it compiles to under 80 rules, far inside the 30,000 static rules Chrome and
Edge guarantee each extension. A spot check of general platforms found one genuine false positive
(`fc2.com`), which the exclusion file handles.

A static ruleset keeps the block working with no network and no Service, which is what "fail
closed" needs, and it does not compete with the per-Dungeon dynamic rules for the dynamic cap.

## Considered Options

**oisd `nsfw`** has the best false-positive reputation and six times the coverage, and its
subdomain semantics match DNR exactly. It was rejected because it is GPL-3.0: the compiled
ruleset would be a GPL work, and whether the copyleft reaches the extension is arguable. Revisit
it if Ascend's extension is ever released under a GPL-compatible licence. **HaGeZi NSFW** was
rejected for the same reason.

**Bon-Appetit/porn-domains** (CC BY-SA 4.0) was rejected because it lists `blogspot.com` whole,
which blocks all of Blogger once DNR matches subdomains. **Block List Project** was rejected
because it is archived. **UT1 `adult`** was rejected because it has millions of entries.

**Fetching a list at runtime into dynamic rules** was rejected: the dynamic cap is 30,000 and is
shared with Dungeon rules, and the block would depend on the network.

## Consequences

- A hosts file means "this exact hostname", but DNR `requestDomains` also matches subdomains. Any
  bare platform hostname in the list therefore blocks the whole platform. Each new release's diff
  should be checked for such entries before it ships.
- An update reaches the user only by an extension release. In Stage 2 that means pulling,
  rebuilding and reloading the unpacked extension.
- The extension ships a third-party notice crediting StevenBlack/hosts and each upstream source.
- If enabling the ruleset fails, for example on a rule-count limit, the extension reports a
  Protection Gap rather than failing silently.
- A user-level exception to the category is a loosening of the Always-Blocked List, so if one is
  ever added it must be a Pending Removal under ADR-0032. Whether Stage 2 adds one is left to
  the implementation.
