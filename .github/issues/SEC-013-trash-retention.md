# SEC-013: Trash Retention Hardcoded to 15 Days

**Severity**: Low
**Location**: `packages/service/src/trash.ts:167`

## Problem
Trash retention hardcoded to 15 days. Not configurable per user preference.

## Fix
Make configurable via config.

## Acceptance Criteria
- [ ] Config option `trashRetentionDays` (default 15)
- [ ] Used in `purgeExpired`
- [ ] Documented in config schema