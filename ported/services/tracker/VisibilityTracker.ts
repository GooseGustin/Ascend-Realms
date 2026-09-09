import { db } from '../db'
import { tabLogger } from '../session/tabLogger'

const IGNORE_THRESHOLD_MS = 15_000

export interface FocusInterruption {
  timestamp: string    // ISO — when the tab was hidden
  durationSec: number  // how long it was hidden (only logged if >= 15s)
}

export interface InterruptionSummary {
  count: number
  totalSec: number
  percent: number  // totalSec / elapsedSec, 0–1
}

export class VisibilityTracker {
  private sessionId: string
  private hiddenAt: number | null = null
  private tabVisibleSince: number = Date.now()
  private interruptions: FocusInterruption[] = []
  private bound: (() => void) | null = null
  private isSuspended: () => boolean

  constructor(sessionId: string, isSuspended: () => boolean = () => false) {
    this.sessionId = sessionId
    this.isSuspended = isSuspended
  }

  start() {
    void this.loadExisting()
    this.tabVisibleSince = Date.now()
    this.bound = this.handleVisibilityChange.bind(this)
    document.addEventListener('visibilitychange', this.bound)
    if (document.hidden) {
      this.hiddenAt = Date.now()
    }
  }

  stop() {
    if (this.bound) {
      document.removeEventListener('visibilitychange', this.bound)
      this.bound = null
    }
    this.hiddenAt = null
  }

  getInterruptionSummary(elapsedSec: number): InterruptionSummary {
    const count = this.interruptions.length
    const totalSec = this.interruptions.reduce((s, i) => s + i.durationSec, 0)
    const percent = elapsedSec > 0 ? Math.min(1, totalSec / elapsedSec) : 0
    return { count, totalSec, percent }
  }

  private async loadExisting() {
    try {
      const s = await db.sessions.get(this.sessionId)
      const existing = s?.focusInterruptions as FocusInterruption[] | undefined
      if (existing?.length) this.interruptions = [...existing]
    } catch { /* ignore */ }
  }

  private handleVisibilityChange() {
    const nowMs = Date.now()

    if (document.hidden) {
      // Tab going away — log accumulated Ascend-tab time, start hide timer
      const ascendSec = Math.round((nowMs - this.tabVisibleSince) / 1000)
      if (ascendSec > 0) {
        void tabLogger.logTabEntry(
          this.sessionId,
          window.location.hostname || 'localhost',
          ascendSec,
          'allowed'
        )
      }
      this.hiddenAt = nowMs
      return
    }

    // Tab became visible
    if (this.hiddenAt === null) {
      this.tabVisibleSince = nowMs
      return
    }

    const durationMs = nowMs - this.hiddenAt
    this.hiddenAt = null
    this.tabVisibleSince = nowMs

    // Log focus interruption if above threshold and not suspended
    if (durationMs < IGNORE_THRESHOLD_MS || this.isSuspended()) return

    const entry: FocusInterruption = {
      timestamp: new Date(nowMs - durationMs).toISOString(),
      durationSec: Math.round(durationMs / 1000),
    }
    this.interruptions = [...this.interruptions, entry]
    void this.writeInterruption(entry)
  }

  private async writeInterruption(entry: FocusInterruption) {
    try {
      const s = await db.sessions.get(this.sessionId)
      if (!s || s.status !== 'active') return
      const existing = (s.focusInterruptions as FocusInterruption[]) ?? []
      await db.sessions.update(this.sessionId, {
        focusInterruptions: [...existing, entry],
        updatedAt: new Date().toISOString(),
      })
    } catch { /* ignore — in-memory state is authoritative for this session */ }
  }
}

export default VisibilityTracker
