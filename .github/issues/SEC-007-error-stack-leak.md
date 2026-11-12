# SEC-007: Error Stack Traces Leak Internal Paths

**Severity**: Medium
**Location**: `packages/service/src/api.ts:652-653`

## Problem
Stack traces and internal file paths returned to client:
```typescript
const message = error instanceof Error ? error.message : "Unknown error";
return sendError(message, 400, error instanceof Error ? error.stack : undefined, request, port);
```

In development, stack traces and file paths returned to client. In production, stack should be omitted.

## Fix
Only include stack in development mode.

## Acceptance Criteria
- [ ] Stack traces only included when `NODE_ENV=development` or debug flag
- [ ] Production responses omit stack traces
- [ ] Tests pass for both dev and prod modes