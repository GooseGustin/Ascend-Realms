# Bun viability spike

```bash
bun spike/bun/spike.ts
```

Proves the Service can do its four hard jobs on Windows before the project commits to Bun:
`bun:sqlite` for the cache, `Bun.spawn` running `git`, `Bun.serve` over loopback, and a
WebSocket carrying the ADR-0005 auth rules.

Result recorded in [`docs/adr/0006-the-service-runs-on-bun.md`](../../docs/adr/0006-the-service-runs-on-bun.md).

**Keep it runnable.** It is the regression test for the Service's platform assumptions — it is
what will tell you a Bun upgrade broke `bun:sqlite`, or that the Origin rules stopped behaving.
