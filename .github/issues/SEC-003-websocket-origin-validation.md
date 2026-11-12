# SEC-003: WebSocket Origin Validation Incomplete

**Severity**: Critical
**Location**: `packages/service/src/server.ts:180-229`

## Problem
The WebSocket handler in `Bun.serve` has `open` and `message` handlers but **no `upgrade` handler** to reject unauthorized origins before the connection is established. The origin check happens in `open` *after* the connection is upgraded.

A malicious site can open a WebSocket connection, and the `open` handler runs *after* upgrade. The origin check should happen at upgrade time.

## Fix
Add `upgrade` handler to `Bun.serve` websocket config that checks origin before accepting.

```typescript
websocket: {
  upgrade(req) {
    const origin = req.headers.get("origin");
    if (!origin || !isAllowedOrigin(req, port)) return false; // reject
    return true; // accept
  },
  open(ws) { ... },
  message(ws, msg) { ... }
}
```

## Acceptance Criteria
- [ ] `upgrade` handler added to websocket config
- [ ] Origin checked before connection upgrade
- [ ] Unauthorized origins rejected before connection established
- [ ] Tests pass for allowed and disallowed origins