# SEC-011: No CSP Headers

**Severity**: Low
**Location**: `packages/service/src/server.ts`

## Problem
No Content-Security-Policy headers on HTTP responses.

## Fix
Add CSP via `Bun.serve` headers.

## Acceptance Criteria
- [ ] CSP headers added to all responses
- [ ] Allows `script-src 'self'` and `style-src 'self' 'unsafe-inline'` (Tailwind)
- [ ] `img-src data: https:`, `connect-src 'self' ws:`