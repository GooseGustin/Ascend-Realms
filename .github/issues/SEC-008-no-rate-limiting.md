# SEC-008: No Rate Limiting on API

**Severity**: Medium
**Location**: `packages/service/src/server.ts`

## Problem
No rate limiting on API endpoints. Vulnerable to:
- Brute-force on handshake
- DoS via trash purge
- DoS via API spam

## Fix
Add simple in-memory rate limiting per token/IP.

## Acceptance Criteria
- [ ] In-memory rate limiter (10 req/s per token)
- [ ] Applies to all API routes
- [ ] Returns 429 with retry-after header
- [ ] Resets on service restart (acceptable for local-first)