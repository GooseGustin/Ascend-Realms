# SEC-001: macOS osascript Command Injection

**Severity**: Critical
**Location**: `packages/service/src/trash.ts:148-154`

## Problem
The `sendToOsTrash` function on macOS interpolates `absPath` directly into an osascript string:
```typescript
const proc = spawn(["osascript", "-e", `tell app "Finder" to delete POSIX file "${absPath}"`]);
```

If `absPath` contains double quotes, backslashes, or other special characters, an attacker can break out of the string and execute arbitrary shell commands.

## Attack Vector
A malicious note name like `test"; do shell script "rm -rf ~"; "` would execute arbitrary shell commands when the trash is purged.

## Fix
Use environment variable approach (consistent with Windows implementation):
1. Pass path via environment variable `ASCEND_TRASH_PATH`
2. osascript reads `$ENV:ASCEND_TRASH_PATH`

## Acceptance Criteria
- [ ] Path passed via `ASCEND_TRASH_PATH` environment variable
- [ ] osascript reads from `$ENV:ASCEND_TRASH_PATH`
- [ ] Special characters in path (quotes, backslashes, etc.) handled safely
- [ ] Tests pass for paths with special characters