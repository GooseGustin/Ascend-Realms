# Third-party notices

The extension bundles data from the projects below. The build copies this file into `dist/`
beside the rulesets it describes.

## The `adult` category ruleset

`rulesets/adult.json` is compiled from the StevenBlack/hosts `alternates/porn-only/hosts` file,
release 3.16.137 (13 December 2026), vendored unchanged at `rulesets/adult/hosts` in the source
tree (ADR-0033). The compilation is a modification: hostnames are lowercased and deduplicated,
entries DNR would refuse are dropped, a subdomain whose parent is listed is folded into it, the
hostnames in `rulesets/adult/exclude.txt` are removed, and the rest are packed into
`declarativeNetRequest` rules.

### StevenBlack/hosts

<https://github.com/StevenBlack/hosts>, licensed under the MIT License:

```
The MIT License (MIT)

Copyright © 2026 Steven Black

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the “Software”), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Upstream sources of the porn-only list

StevenBlack/hosts merges these lists. Each licence is as the source's `update.json` in
`extensions/porn/` states it at release 3.16.137.

| Source | Project | Licence |
|---|---|---|
| BigDargon's adult domain blocking hosts file (hostsVN) | <https://github.com/bigdargon/hostsVN> | MIT |
| brijrajparmar27 – pornography | <https://github.com/brijrajparmar27/host-sources> | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| pornhosts – a consolidated anti porn hosts file (Clefspeare13) | <https://github.com/Clefspeare13/pornhosts> | MIT |
| Sinfonietta's porn blocking hosts file | <https://github.com/Sinfonietta/hostfiles> | MIT |
| Sinfonietta's snuff-site blocking hosts file | <https://github.com/Sinfonietta/hostfiles> | MIT |
| Tiuxo hostlist – pornography | <https://github.com/tiuxo/hosts> | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

The CC BY 4.0 material from brijrajparmar27/host-sources and tiuxo/hosts is used under that
licence, with the changes listed above. No endorsement by its authors is implied.
