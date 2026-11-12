# SEC-005: No Input Validation on API Routes

**Severity**: High
**Location**: `packages/service/src/api.ts` multiple routes

## Problem
API routes use user input directly without validation:
- `/api/rename`: `source`, `newName` used directly in `relocate.renameEntry`
- `/api/move`: `source`, `destination` used directly
- `/api/copy`: `source`, `destination` used directly
- `/api/trash/restore`: `id` used directly

No validation for:
- Path traversal (`../../../etc/passwd`)
- Empty strings
- Overlong names
- Reserved names (`.realm.md`, `.git`, etc.)

## Fix
Add validation middleware or Zod schemas for each route.

## Acceptance Criteria
- [ ] Validation middleware or Zod schemas for each route
- [ ] Path traversal attempts rejected (400)
- [ ] Empty strings rejected (400)
- [ ] Overlong names rejected (400)
- [ ] Reserved names rejected (400)
- [ ] Tests pass for valid and invalid inputs