# SEC-006: Handshake Token Stored in Plaintext Lock File

**Severity**: High
**Location**: `packages/service/src/lock.ts`, `packages/service/src/server.ts:54`

## Problem
The handshake token is stored in plaintext in the lock file (`service.lock`):
```typescript
const token = randomUUID();
// stored in service.lock via writeLock
```

Problems:
- Token is long-lived (until service restart)
- Stored in plaintext in config directory
- No rotation, no expiry
- If config dir is readable by other users, token is exposed

## Fix
Store SHA-256 hash of token in lock file. On auth: `hash(token) === storedHash`.

## Acceptance Criteria
- [ ] Token hashed with SHA-256 before storing in lock file
- [ ] Auth compares `hash(token) === storedHash`
- [ ] Token not recoverable from lock file
- [ ] Tests pass for auth with hashed token