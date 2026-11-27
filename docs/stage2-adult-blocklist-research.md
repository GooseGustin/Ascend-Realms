# Stage 2 research: the bundled `adult` category list

Research for issue #9 (parent spec #7). The question: which maintained public list of
adult-content hostnames ships inside the extension as a static `declarativeNetRequest` (DNR)
ruleset, so that `categories: [adult]` in the Always-Blocked List (`Core/Blocklist.md`, ADR-0032)
works without the user listing hostnames. The decision is recorded in ADR-0033.

All figures were measured on 2026-11-28 by downloading each list and counting non-comment
entries, and by reading each repository's licence through the GitHub API.

## Recommendation

**Bundle StevenBlack/hosts `alternates/porn-only/hosts`**, compiled at extension build time into
one static ruleset that packs many hostnames into each rule's `requestDomains`.

- **Licence:** MIT for the aggregate; its six upstream sources are MIT or CC BY 4.0. Both are
  permissive and allow redistribution inside an extension and a distributed, even commercial, app,
  with attribution only. No copyleft reaches Ascend's code.
- **Size:** 76,811 unique hostnames, about 1.9 MB as a hosts file. Packed 1,000 hostnames per rule,
  that is 77 rules, against a guarantee of 30,000 static rules. One ruleset is enough.
- **Updates:** tagged releases about weekly (3.16.128 to 3.16.132 between 1 and 24 November 2026).
  Ascend picks up a new version only when the extension is rebuilt for a release.
- **False positives:** the list's own spot check is clean for the general-purpose platforms tested,
  with two disputable entries (`fc2.com`, `4chan.org`). Ascend handles them with a reviewed
  build-time exclusion file and reports them upstream. A user-level exception is a loosening and
  follows ADR-0032 (see "False positives").

**Runner-up: oisd `nsfw`.** It has the strongest false-positive reputation and wider coverage
(493,117 hostnames), but it is GPL-3.0. Choose it only if Ascend's extension is ever released
under a GPL-compatible licence.

## Candidates

| List | Licence | Hostnames | Updated | Matching | Verdict |
|---|---|---:|---|---|---|
| [StevenBlack/hosts](https://github.com/StevenBlack/hosts) porn-only | MIT (sources MIT, CC BY 4.0) | 76,811 | Tagged release about weekly | Exact hostname (hosts file) | **Recommended** |
| [oisd nsfw](https://oisd.nl) ([repo](https://github.com/sjhgvr/oisd)) | GPL-3.0 | 493,117 | Hourly | Hostname and subdomains | Runner-up; copyleft |
| oisd nsfw-small | GPL-3.0 | 17,430 | Hourly | Hostname and subdomains | Copyleft; popular sites only |
| [HaGeZi NSFW](https://github.com/hagezi/dns-blocklists) | GPL-3.0 | 80,620 | Several times a day | Hostname and subdomains | Copyleft |
| [Bon-Appetit/porn-domains](https://github.com/Bon-Appetit/porn-domains) | CC BY-SA 4.0 | 432,957 | Daily | Hostname | Rejected: lists `blogspot.com` |
| [Sinfonietta/hostfiles](https://github.com/Sinfonietta/hostfiles) pornography | MIT | 61,161 | Occasional (last push 2026-09-09) | Exact hostname | Already a StevenBlack source |
| [Block List Project](https://github.com/blocklistproject/Lists) porn | Unlicense (file header says MIT) | 953,393 | Archived | Exact hostname | Rejected: archived |
| [UT1 Toulouse](https://github.com/olbat/ut1-blacklists) `adult` | CC BY-SA 4.0 | Millions (about 124 MB) | Weekly | Hostname | Rejected: too large |

"Matching" is what the list's author means by an entry. DNR `requestDomains` always matches
subdomains as well ("Sub-domains of the listed domains are also matched", Chrome DNR reference).
A list written with subdomain semantics, such as oisd or HaGeZi, therefore converts exactly. A
hosts file means "this exact hostname" and broadens in conversion: an entry for `fc2.com` blocks
every `*.fc2.com`. This is why a bare platform hostname in a hosts-format list is a real false
positive for Ascend even if it is harmless in a hosts file.

## Licence compatibility

Ascend ships the list in two places that both count as distribution: the extension package, and
the app or CLI bundle that may later carry the extension. The repository has no licence yet, and
ADR-0012 expects the app to fund itself, so a list must allow redistribution in a work that may be
closed-source and commercial.

- **MIT and CC BY 4.0** (StevenBlack and its sources). Redistribution and modification are allowed
  with the copyright notice and attribution. Ascend ships a `THIRD_PARTY_NOTICES` entry beside the
  ruleset naming StevenBlack/hosts and each upstream source. This is compatible with any licence
  Ascend later chooses.
- **GPL-3.0** (oisd, HaGeZi). The compiled ruleset is a modified copy of the list, so it must be
  distributed under GPL-3.0 with its source (the input list and the build script). Whether the
  copyleft also reaches the extension's code is arguable: a separate data file may be "mere
  aggregation", but a ruleset loaded by the extension and built by its build script is a harder
  case. That is legal risk with no benefit while a permissive list of adequate quality exists.
- **CC BY-SA 4.0** (Bon-Appetit, UT1). Share-alike applies to the adapted list, not to Ascend's
  code, so bundling is possible with attribution, and the compiled ruleset must stay CC BY-SA.
  Both lists are rejected on other grounds.
- **Unlicense** (Block List Project). This is permissive, but the repository is archived and its
  own file header contradicts the repository licence.

## Chrome and Edge static ruleset limits

From the Chrome DNR reference (Edge uses the same Chromium implementation):

- `GUARANTEED_MINIMUM_STATIC_RULES` is 30,000 across an extension's enabled static rulesets.
  Rules above that come from a global pool shared by every extension in the profile, first come,
  first served. Chromium's source sets that pool at 300,000 rules per profile
  (`kMaxStaticRulesPerProfile`). Ascend must fit inside the 30,000 guarantee, because the pool can
  already be used by other extensions such as uBlock Origin Lite.
- `MAX_NUMBER_OF_STATIC_RULESETS` is 100 and `MAX_NUMBER_OF_ENABLED_STATIC_RULESETS` is 50
  (Chrome 120 and later; before that, 50 and 10).
- `MAX_NUMBER_OF_REGEX_RULES` is 1,000. The compiler emits no regex rules.
- The limits count rules, not hostnames, and one rule's `requestDomains` holds a list of
  hostnames. So 76,811 hostnames at 1,000 per rule is 77 rules. Even oisd `nsfw` at that packing
  would be 494 rules.
- If enabling a ruleset would exceed the limit, `updateEnabledRulesets()` rejects and changes
  nothing. The extension must treat that as a Protection Gap and report it, never fail silently.

The Chrome reference states no maximum length for `requestDomains` and no file-size limit for a
rule resource. The 1,000-hostname chunk is a safe choice, not a documented limit. The first
extension slice should confirm in an unpacked build that `getAvailableStaticRuleCount()` drops by
77, not 76,811, once the ruleset is enabled.

The ruleset is declared in `manifest.json` under `declarative_net_request.rule_resources` with
`"enabled": false`. The extension enables it with `updateEnabledRulesets` while `adult` is on the
enforced Always-Blocked List. Because the ruleset is static, it does not count against the 30,000
dynamic-rule cap that the per-Dungeon rule compiler uses.

## How the list is updated

1. A build script in the extension package (for example `scripts/build-rulesets.ts`) fetches the
   porn-only hosts file at a pinned StevenBlack release tag. It never fetches `master`.
2. The script keeps only `0.0.0.0 <hostname>` lines, lowercases and deduplicates them, drops any
   hostname that a listed parent already covers, removes the entries in the Ascend exclusion file,
   and writes `rulesets/adult.json`: block rules with `resourceTypes: ["main_frame",
   "sub_frame"]` and chunks of 1,000 `requestDomains`.
3. The script writes the source tag, the hostname count and the rule count to a small metadata
   file, and fails the build if the count falls by more than a set fraction. That catches a broken
   or truncated upstream file.
4. The generated ruleset and its metadata are committed, so every build is reproducible and a
   list update shows up as a reviewable diff.
5. An update reaches the user only by rebuilding the extension on release. In Stage 2 the
   extension is loaded unpacked, so a release means pulling the repository, rebuilding and
   reloading the extension. A static ruleset cannot change between releases, by design.

Fetching the list at runtime into dynamic rules was rejected: the dynamic cap is 30,000, shared
with the Dungeon rules, and it would put a network dependency into a block that must fail closed.

## False positives

Spot check: each list was searched for 45 hostnames (general platforms plus known adult sites).
All lists block the adult sites tested (`pornhub.com`, `xvideos.com`, `onlyfans.com`,
`fansly.com`, `chaturbate.com`, `redgifs.com`, `e-hentai.org`, `nhentai.net`). Of the general
platforms (`reddit.com`, `tumblr.com`, `x.com`, `imgur.com`, `discord.com`, `patreon.com`,
`deviantart.com`, `archive.org`, `wikipedia.org`, `medium.com`, `blogspot.com`, `github.io`,
`pages.dev`, `vercel.app`, `wordpress.com`, `t.me`, `pinterest.com`, `bsky.app`, `pixiv.net`,
`free.fr`, `tiktok.com`, `youtube.com`, `google.com`, `googleusercontent.com`, `amazonaws.com`,
`cloudfront.net`, `instagram.com`, `facebook.com`), only these were listed as a whole hostname:

| Hostname | Listed by | Effect in DNR |
|---|---|---|
| `blogspot.com` | Bon-Appetit | Blocks all of Blogger. Disqualifying. |
| `4chan.org` | StevenBlack, Sinfonietta, HaGeZi, Bon-Appetit | Blocks 4chan. It hosts adult boards, so this is defensible. |
| `fc2.com` | StevenBlack, Sinfonietta | Blocks every FC2 service, including its blogs. A genuine false positive. |
| `i.4cdn.org` | HaGeZi | Blocks 4chan images. |

The other lists, oisd included, block those platforms only at the level of individual
subdomains (for example 59,337 `*.blogspot.com` entries in oisd `nsfw`). That is the behaviour
Ascend wants.

Reputation, from each project's own statements: oisd's list header reads "Block. Don't break.",
and false-positive avoidance is its stated main property. HaGeZi links an issue tracker and a
disclaimer from every list header for false-positive reports. StevenBlack routes content issues to the source that contributed the entry
(its readme says so), so a false positive is fixed upstream and arrives with the next release.
Bon-Appetit publishes an allowlist of 15,109 hostnames, which shows active curation, but it still
lists `blogspot.com` whole.

Handling in Ascend:

- **Build-time exclusions.** A reviewed file in the extension package
  (for example `rulesets/adult.exclude.txt`) lists hostnames the build drops, each with a one-line
  reason and the upstream issue link. It starts with `fc2.com`. Whether `4chan.org` stays blocked
  is a product call; the research view is to keep it blocked, given what the category is for.
- **Report upstream.** Each exclusion is also filed against the StevenBlack source that
  contributed it, so the exclusion file shrinks over time.
- **User-level exceptions.** A user who finds a false positive is asking to loosen the
  Always-Blocked List. ADR-0032 says loosening needs the Lock Passphrase and a 24-hour wait, and
  that must hold here too, or a per-hostname exception becomes the back door. If Stage 2 adds a
  category exception (for example a `category-exceptions:` key in `Core/Blocklist.md`), it is a
  Pending Removal like any other. Until then, the user's recourse is an issue report and the next
  release. This is an open question for the Stage 2 implementation, not decided here.
- **Coverage gaps** are the other direction: a missed adult site. The user adds it to `sites:` in
  `Core/Blocklist.md`, which applies at once. The docs still recommend a filtering DNS resolver as
  the stronger layer (ADR-0032).

## Sources

- Chrome DNR reference: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
- Chromium `constants.h` (`kMaxStaticRulesPerProfile = 300000`):
  https://chromium.googlesource.com/chromium/src.git/+/4e1b7bc3/extensions/browser/api/declarative_net_request/constants.h
- StevenBlack porn-only readme and hosts file:
  https://github.com/StevenBlack/hosts/tree/master/alternates/porn-only
- StevenBlack porn sources' `update.json` (licence per source):
  https://github.com/StevenBlack/hosts/tree/master/extensions/porn
- oisd licence: https://github.com/sjhgvr/oisd/blob/main/LICENSE; list: https://nsfw.oisd.nl/domainswild2
- HaGeZi licence: https://github.com/hagezi/dns-blocklists/blob/main/LICENSE
- Bon-Appetit README, `meta.json` and licence: https://github.com/Bon-Appetit/porn-domains
- Block List Project (archived): https://github.com/blocklistproject/Lists
- UT1 mirror and licence note: https://github.com/olbat/ut1-blacklists
