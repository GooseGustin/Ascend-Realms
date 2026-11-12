# SEC-010: CORS Hardcoded localhost:5173

**Severity**: Medium
**Location**: `packages/service/src/api.ts:94-95`

## Problem
CORS allowlist hardcodes `http://127.0.0.1:5173` and `http://localhost:5173`. Works for dev but not production.

```typescript
return [
  `http://127.0.0.1:${port}`,
  `http://localhost:${port}`,
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  ...allowedExtensionOrigins(),
].includes(origin);
```

## Fix
Compute allowed origins from service port + config.

## Acceptance Criteria
- [ ] Allowed origins computed from service port at startup
- [ ] Config option for additional origins
- [ ] Works for any port, not just 5173