# SEC-009: Git Commit Message Injection

**Severity**: Medium
**Location**: `packages/service/src/git.ts:238`

## Problem
Commit message passed directly to `git commit -m`:
```typescript
const commitResult = runGit(vault, ["commit", "-m", message]);
```

If message contains `'`, it could break git commit parsing. Git commits messages are generally safe with `-m` but could be confusing.

## Fix
Write message to temp file, use `git commit -F file`.

## Acceptance Criteria
- [ ] Commit message written to temp file
- [ ] `git commit -F file` used instead of `-m`
- [ ] Temp file cleaned up after
- [ ] Tests pass for messages with special characters