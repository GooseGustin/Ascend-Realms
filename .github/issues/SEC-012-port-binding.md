# SEC-012: Port Binding to 127.0.0.1 Only

**Severity**: Low
**Location**: `packages/service/src/server.ts:164`

## Problem
Service binds to `127.0.0.1` only. Good for local-first, but document assumption.

## Fix
Document assumption in README/architecture docs.

## Acceptance Criteria
- [ ] Document that service binds to loopback only
- [ ] Explain rationale (local-first, no external exposure)
- [ ] Note how to change if needed