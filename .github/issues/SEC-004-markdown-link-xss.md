# SEC-004: XSS via Markdown Links

**Severity**: High
**Location**: `packages/app/src/panels/markdown.ts:45-48`

## Problem
Markdown links `[text](javascript:alert(1))` render as clickable `<a href="javascript:alert(1)">` links. The `target="_blank" rel="noreferrer noopener"` prevents some attacks but `javascript:` URLs still execute on click.

```typescript
.replace(
  /\[([^\]]+)\]\(([^)]+)\)/g,
  '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>',
)
```

## Fix
Allowlist protocols: only allow `http:`, `https:`, `mailto:`, and relative paths. Block `javascript:`, `data:`, `file:`, `vbscript:`, etc.

```typescript
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const url = new URL(href, "http://dummy"); // relative URLs resolve
if (!SAFE_PROTOCOLS.has(url.protocol)) href = "#"; // neutralize
```

## Acceptance Criteria
- [ ] Only `http:`, `https:`, `mailto:`, and relative paths allowed
- [ ] `javascript:`, `data:`, `file:`, `vbscript:` blocked (neutralized to `#`)
- [ ] Relative paths work correctly
- [ ] Tests pass for various protocol combinations