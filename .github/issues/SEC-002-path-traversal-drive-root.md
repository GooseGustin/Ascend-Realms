# SEC-002: Path Traversal in resolveInside at Drive Root

**Severity**: Critical
**Location**: `packages/service/src/vault.ts:51-57`

## Problem
The `resolveInside` function validates paths by checking if the resolved path starts with the vault prefix. However, if the vault is at a drive root (e.g., `C:\` on Windows or `/` on Linux), the prefix check can be bypassed.

```typescript
const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
if (candidate !== root && !candidate.startsWith(prefix))
  throw new Error(`Path is outside the vault: ${relativePathValue}`);
```

If `root = "C:\"`, then `prefix = "C:\\"`. A path like `..\..\Windows\System32` resolves to `C:\Windows\System32` which starts with `C:\` → **ALLOWS ESCAPE**.

## Fix
Reject vault paths that are drive roots, and use `path.relative` as defense-in-depth.

## Acceptance Criteria
- [ ] `resolveInside` rejects vault paths that are drive roots
- [ ] Uses `path.relative(root, candidate)` and checks for `..` prefix
- [ ] Tests pass for paths with `..` traversal attempts
- [ ] Tests pass for vault at drive root (should be rejected at config time)