import React, { useState, useEffect } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useSession } from '../../context/SessionContext'
import { useProgress } from '../../context/ProgressContext'
import { SessionReport } from '../session/SessionReport'
import { db } from '../../services/db'
import type { DBSession } from '../../services/db/schema'
import { Flame, Download } from 'lucide-react'
import { calcTotalLevel } from '../../services/xp/XPService'

// ─── utils ────────────────────────────────────────────────────────────────────

function isoDate(d: Date) { return d.toISOString().split('T')[0] }
function daysBack(n: number): Date { const d = new Date(); d.setDate(d.getDate() - n); return d }

function fmtDur(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60)
  if (h > 0 && m > 0) return `${h}h ${m}m`
  if (h > 0) return `${h}h`
  return `${m}m`
}

function whenLabel(iso: string): string {
  const t = new Date(iso), today = isoDate(new Date()), yest = isoDate(daysBack(1))
  const time = t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (iso.startsWith(today)) return `Today · ${time}`
  if (iso.startsWith(yest)) return `Yest · ${time}`
  return `${t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${time}`
}

// ─── AreaChart (matches prototype's smoothPath / renderLineChart exactly) ────

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 2) return ''
  let d = `M ${pts[0][0]} ${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
    const cx = (x0 + x1) / 2
    d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`
  }
  return d
}

function AreaChart({ data, color, fill }: { data: number[]; color: string; fill: string }) {
  const W = 600, H = 200, padL = 12, padR = 12, padT = 18, padB = 22
  const isEmpty = data.length < 2 || data.every(v => v === 0)

  if (isEmpty) {
    return (
      <svg width="100%" height="200" viewBox="0 0 600 200" preserveAspectRatio="none" style={{ display: 'block' }}>
        {[0, 1, 2, 3].map(g => {
          const y = padT + ((H - padT - padB) / 3) * g
          return <line key={g} x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
        })}
        <text x="300" y="110" textAnchor="middle" fill="var(--text-muted)" fontSize="12">No data yet — complete sessions to see your chart</text>
      </svg>
    )
  }

  const max = Math.max(...data), min = Math.min(...data)
  const range = max - min || 1
  const step = (W - padL - padR) / (data.length - 1)
  const pts: [number, number][] = data.map((v, i) => [
    padL + i * step,
    padT + (H - padT - padB) * (1 - (v - min) / range),
  ])
  const path = smoothPath(pts)
  const last = pts[pts.length - 1]
  const fillPath = `${path} L ${last[0]} ${H - padB} L ${pts[0][0]} ${H - padB} Z`

  return (
    <svg width="100%" height="200" viewBox="0 0 600 200" preserveAspectRatio="none" style={{ display: 'block' }}>
      {[0, 1, 2, 3].map(g => {
        const y = padT + ((H - padT - padB) / 3) * g
        return <line key={g} x1={padL} x2={W - padR} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
      })}
      <path d={fillPath} fill={fill} />
      <path d={path} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="4" fill={color} />
      <circle cx={last[0]} cy={last[1]} r="8" fill={color} opacity="0.2" />
    </svg>
  )
}

// ─── QualityRing (conic-gradient) ─────────────────────────────────────────────

function QualityRing({ score }: { score: number }) {
  const deg = Math.round((score / 100) * 360)
  return (
    <div style={{
      width: 48, height: 48, borderRadius: '50%', flexShrink: 0,
      background: `conic-gradient(var(--accent-success) 0 ${deg}deg, var(--bg-elevated) ${deg}deg 360deg)`,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      position: 'relative', zIndex: 0,
    }}>
      <div style={{ position: 'absolute', inset: 5, borderRadius: '50%', background: 'var(--bg-surface)' }} />
      <span style={{ position: 'relative', zIndex: 1, fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
        {score}
      </span>
    </div>
  )
}

// ─── Shared heatmap cell colours ─────────────────────────────────────────────

const HEAT_COLORS = [
  'var(--bg-elevated)',
  'color-mix(in oklch, var(--accent-success) 25%, var(--bg-elevated))',
  'color-mix(in oklch, var(--accent-success) 50%, var(--bg-elevated))',
  'color-mix(in oklch, var(--accent-success) 75%, var(--bg-elevated))',
  'var(--accent-success)',
]

// ─── Heatmap 90 (15 cols × 6 rows = 90 cells, l0–l4 intensity) ───────────────

function Heatmap90({ levels }: { levels: number[] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(15, 1fr)', gap: 3, flex: 1 }}>
      {levels.map((l, i) => (
        <div key={i} style={{ aspectRatio: '1', background: HEAT_COLORS[Math.min(4, l)], borderRadius: 2 }} />
      ))}
    </div>
  )
}

// ─── Heatmap 365 (53 week columns × 7 day rows, GitHub-style) ────────────────

function Heatmap365({ levels }: { levels: number[] }) {
  // levels[0] = 364 days ago, levels[364] = today
  // Determine day-of-week offset so columns align to Mon-Sun
  const todayDow = (new Date().getDay() + 6) % 7 // Mon=0…Sun=6
  const startPad = (7 - ((365 - todayDow - 1) % 7)) % 7
  const cells = [...Array(startPad).fill(-1), ...levels]
  const weeks = Math.ceil(cells.length / 7)
  const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

  return (
    <div style={{ display: 'flex', gap: 4, flex: 1, overflow: 'hidden' }}>
      {/* Day-of-week labels */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 2 }}>
        {DAY_LABELS.map((d, i) => (
          <div key={i} style={{ height: 10, fontSize: 8, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', lineHeight: '10px' }}>
            {i % 2 === 0 ? d : ''}
          </div>
        ))}
      </div>
      {/* Week columns */}
      <div style={{ display: 'flex', gap: 2, flex: 1, overflow: 'hidden' }}>
        {Array.from({ length: weeks }, (_, w) => (
          <div key={w} style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
            {Array.from({ length: 7 }, (_, d) => {
              const idx = w * 7 + d
              const level = cells[idx]
              return (
                <div
                  key={d}
                  style={{
                    aspectRatio: '1',
                    background: level < 0 ? 'transparent' : HEAT_COLORS[Math.min(4, level)],
                    borderRadius: 1,
                  }}
                />
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Focus Hours Heatmap (7 days × 24 hours) ─────────────────────────────────

function FocusHeatmap({ grid }: { grid: number[][] }) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '60px repeat(24, 1fr)', gap: 2, fontSize: 9, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginBottom: 4 }}>
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} style={{ textAlign: 'center' }}>{h % 6 === 0 ? String(h) : ''}</div>
        ))}
      </div>
      {days.map((day, di) => (
        <div key={day} style={{ display: 'grid', gridTemplateColumns: '60px repeat(24, 1fr)', gap: 2, marginBottom: 2, alignItems: 'center' }}>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{day}</div>
          {Array.from({ length: 24 }, (_, h) => {
            const v = grid[di]?.[h] ?? 0
            const bg = v > 0.05
              ? `color-mix(in oklch, var(--accent-success) ${Math.round(v * 70 + 10)}%, var(--bg-elevated))`
              : 'var(--bg-elevated)'
            return <div key={h} style={{ aspectRatio: '1', background: bg, borderRadius: 2 }} />
          })}
        </div>
      ))}
    </div>
  )
}

// ─── BarRow (grid layout matching prototype exactly) ─────────────────────────

function BarRow({ label, pct, value, color }: { label: string; pct: number; value: string; color: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr 70px', gap: 10, alignItems: 'center', padding: '6px 0', fontSize: 11.5 }}>
      <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>
        {label}
      </div>
      <div style={{ height: 8, background: 'var(--bg-elevated)', borderRadius: 'var(--r-full)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 'var(--r-full)' }} />
      </div>
      <div style={{ textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>
        {value}
      </div>
    </div>
  )
}

// ─── shared inline style objects ─────────────────────────────────────────────

const chartCard: React.CSSProperties = {
  background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--r-lg)', padding: 18,
}
const progressCard: React.CSSProperties = {
  background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--r-lg)', padding: 18, flex: 1,
}
const statCard: React.CSSProperties = {
  background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--r-md)', padding: 14,
}
const chartHdr: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
  marginBottom: 14, fontSize: 12, fontWeight: 600, color: 'var(--text-primary)',
}
const qstatLbl: React.CSSProperties = {
  fontSize: 10, fontWeight: 600, color: 'var(--text-muted)',
  textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 5,
  fontFamily: 'var(--font-mono)',
}
const statBig: React.CSSProperties = {
  fontSize: 24, fontWeight: 700, color: 'var(--text-primary)',
  fontFamily: 'var(--font-mono)', lineHeight: 1.1, margin: '4px 0',
  fontVariantNumeric: 'tabular-nums',
}

function ChartToggle({ opts, val, set }: { opts: string[]; val: string; set: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {opts.map(o => (
        <button key={o} onClick={() => set(o)} style={{
          background: o === val ? 'var(--bg-elevated)' : 'transparent',
          border: `1px solid ${o === val ? 'var(--border-default)' : 'var(--border-subtle)'}`,
          color: o === val ? 'var(--text-primary)' : 'var(--text-muted)',
          fontSize: 10.5, padding: '3px 9px', borderRadius: 'var(--r-sm)',
          cursor: 'pointer', fontFamily: 'var(--font-mono)',
        }}>{o}</button>
      ))}
    </div>
  )
}

// ─── data types ───────────────────────────────────────────────────────────────

interface OverviewData {
  consistency: number
  streak: number
  longestStreak: number
  monthlyXP: number
  currentLevel: number
  avgQuality: number
  totalSessions: number
  heatmap90: number[]
  heatmap365: number[]
  dailyXP7: number[]
  dailyXP30: number[]
  dailyQuality30: number[]
}

interface SessionsData {
  list: DBSession[]
  questTitles: Record<string, string>
}

interface QuestsData {
  items: { title: string; xp: number }[]
}

interface ScreenData {
  domains: { domain: string; timeSec: number }[]
  totalTrackedSec: number
  totalInterruptions: number
  blockedAttempts: number
  overrides: number
  bestDomain: string
  focusGrid: number[][]
  weeklyFocusMin: number[]
}

// ─── main component ───────────────────────────────────────────────────────────

export function ProgressMain() {
  const { user } = useAuth()
  const { activeSession } = useSession()
  const { activeTab } = useProgress()
  const userId = user?.id

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [xpPeriod, setXpPeriod] = useState('30d')
  const [sessionTrendPeriod, setSessionTrendPeriod] = useState('30d')
  const [heatmapPeriod, setHeatmapPeriod] = useState<'90d' | '365d'>('90d')
  const [overview, setOverview] = useState<OverviewData | null>(null)
  const [sessions, setSessions] = useState<SessionsData | null>(null)
  const [quests, setQuests] = useState<QuestsData | null>(null)
  const [screen, setScreen] = useState<ScreenData | null>(null)

  // ── overview / consistency / velocity (shared data load) ──
  useEffect(() => {
    if (!userId || !['overview', 'consistency', 'velocity'].includes(activeTab)) return
    void (async () => {
      const u = await db.users.get(userId)
      const userQuests = await db.quests.where('ownerId').equals(userId).and(q => q.isCompleted === 0).toArray()
      const d30 = isoDate(daysBack(30))
      const d90 = isoDate(daysBack(90))

      const allSessions = await db.sessions
        .where('userId').equals(userId)
        .and(s => s.status === 'completed')
        .toArray()

      const last30 = allSessions.filter(s => s.startTime >= d30)
      const monthlyXP = last30.reduce((a, s) => a + (s.xpEarned ?? 0), 0)
      const avgQ = last30.length
        ? Math.round(last30.reduce((a, s) => a + (s.qualityScore ?? 70), 0) / last30.length)
        : 0

      const qualDays = new Set(last30.map(s => s.startTime.split('T')[0]))
      const consistency = Math.round((qualDays.size / 30) * 100)

      function heatLevel(count: number) { return count === 0 ? 0 : count === 1 ? 2 : count === 2 ? 3 : 4 }

      // 90-day heatmap: intensity 0-4 based on session count
      const heatmap90 = Array.from({ length: 90 }, (_, i) => {
        const d = isoDate(daysBack(89 - i))
        return heatLevel(allSessions.filter(s => s.startTime.startsWith(d)).length)
      })

      // 365-day heatmap
      const heatmap365 = Array.from({ length: 365 }, (_, i) => {
        const d = isoDate(daysBack(364 - i))
        return heatLevel(allSessions.filter(s => s.startTime.startsWith(d)).length)
      })

      // Daily aggregates (oldest→newest)
      function buildDaily(n: number, fn: (dayS: DBSession[]) => number): number[] {
        return Array.from({ length: n }, (_, i) => {
          const d = isoDate(daysBack(n - 1 - i))
          const day = allSessions.filter(s => s.startTime.startsWith(d))
          return fn(day)
        })
      }

      const dailyXP30 = buildDaily(30, s => s.reduce((a, x) => a + (x.xpEarned ?? 0), 0))
      const dailyXP7 = dailyXP30.slice(-7)
      const dailyQuality30 = buildDaily(30, s => s.length ? Math.round(s.reduce((a, x) => a + (x.qualityScore ?? 70), 0) / s.length) : 0)

      setOverview({
        consistency,
        streak: u?.streak ?? 0,
        longestStreak: (u as any)?.longestStreak ?? u?.streak ?? 0,
        monthlyXP,
        currentLevel: calcTotalLevel(userQuests as any[]),
        avgQuality: avgQ,
        totalSessions: last30.length,
        heatmap90,
        heatmap365,
        dailyXP7,
        dailyXP30,
        dailyQuality30,
      })
    })()
  }, [userId, activeTab])

  // ── sessions ──
  useEffect(() => {
    if (!userId || activeTab !== 'sessions') return
    void (async () => {
      const list = await db.sessions
        .where('userId').equals(userId)
        .and(s => s.status === 'completed')
        .reverse()
        .sortBy('startTime')

      const ids = [...new Set(list.map(s => s.questId))]
      const titles: Record<string, string> = {}
      for (const id of ids) {
        const q = await db.quests.get(id)
        if (q) titles[id] = q.title
      }
      setSessions({ list: list.slice(0, 50), questTitles: titles })
    })()
  }, [userId, activeTab])

  // ── quests XP ──
  useEffect(() => {
    if (!userId || activeTab !== 'quests') return
    void (async () => {
      const tKey = isoDate(daysBack(30))
      const list = await db.sessions
        .where('userId').equals(userId)
        .and(s => s.status === 'completed' && s.startTime >= tKey)
        .toArray()

      const map: Record<string, number> = {}
      for (const s of list) map[s.questId] = (map[s.questId] ?? 0) + (s.xpEarned ?? 0)

      const items: { title: string; xp: number }[] = []
      for (const id of Object.keys(map)) {
        const q = await db.quests.get(id)
        items.push({ title: q?.title ?? 'Quest', xp: map[id] })
      }
      items.sort((a, b) => b.xp - a.xp)
      setQuests({ items })
    })()
  }, [userId, activeTab])

  // ── screen time ──
  useEffect(() => {
    if (!userId || activeTab !== 'screentime') return
    void (async () => {
      const todayKey = isoDate(new Date())
      const w7Key = isoDate(daysBack(7))

      const todaySessions = await db.sessions
        .where('userId').equals(userId)
        .and(s => s.status === 'completed' && s.startTime.startsWith(todayKey))
        .toArray()

      const weekSessions = await db.sessions
        .where('userId').equals(userId)
        .and(s => s.status === 'completed' && s.startTime >= w7Key)
        .toArray()

      // Domain aggregation from tabLog
      const domainMap: Record<string, number> = {}
      let totalTrackedSec = 0
      let blockedAttempts = 0
      let overrides = 0

      for (const s of todaySessions) {
        const tabLog = (s.tabLog ?? []) as { domain: string; timeSpentSec: number }[]
        for (const e of tabLog) {
          domainMap[e.domain] = (domainMap[e.domain] ?? 0) + e.timeSpentSec
          totalTrackedSec += e.timeSpentSec
        }
        blockedAttempts += ((s.blockInterruptions as unknown[] | undefined)?.length ?? 0)
      }

      const domains = Object.entries(domainMap)
        .map(([domain, timeSec]) => ({ domain, timeSec }))
        .sort((a, b) => b.timeSec - a.timeSec)
        .slice(0, 10)

      const totalInterruptions = todaySessions.reduce(
        (a, s) => a + ((s.focusInterruptions as unknown[] | undefined)?.length ?? 0), 0
      )

      // Focus heatmap: 7 rows (Mon=0…Sun=6) × 24 hours, intensity 0–1
      const focusGrid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0))
      for (const s of weekSessions) {
        const d = new Date(s.startTime)
        const dayIdx = (d.getDay() + 6) % 7  // Mon=0 … Sun=6
        const hour = d.getHours()
        focusGrid[dayIdx][hour] = Math.min(1, (focusGrid[dayIdx][hour] ?? 0) + 0.5)
      }

      // Weekly focus minutes last 14 days
      const weeklyFocusMin = Array.from({ length: 14 }, (_, i) => {
        const d = isoDate(daysBack(13 - i))
        return weekSessions.filter(s => s.startTime.startsWith(d)).reduce((a, s) => a + (s.durationMin ?? 25), 0)
      })

      setScreen({
        domains,
        totalTrackedSec,
        totalInterruptions,
        blockedAttempts,
        overrides,
        bestDomain: domains[0]?.domain ?? '—',
        focusGrid,
        weeklyFocusMin,
      })
    })()
  }, [userId, activeTab])

  if (!userId) return null

  const dailyXP = xpPeriod === '7d' ? (overview?.dailyXP7 ?? []) : (overview?.dailyXP30 ?? [])

  // ─── badge classification ─────────────────────────────────────────────────
  function qBadgeClass(score: number) {
    if (score >= 80) return { label: String(score), color: 'var(--accent-success)', bg: 'color-mix(in oklch, var(--accent-success) 15%, transparent)' }
    if (score >= 60) return { label: String(score), color: 'var(--accent-gold)', bg: 'color-mix(in oklch, var(--accent-gold) 15%, transparent)' }
    return { label: String(score), color: 'var(--accent-danger)', bg: 'color-mix(in oklch, var(--accent-danger) 15%, transparent)' }
  }

  // ─── bar colors for quests ────────────────────────────────────────────────
  const QUEST_COLORS = ['oklch(58% 0.18 240)', 'var(--accent-danger)', 'oklch(55% 0.2 285)', 'var(--accent-warning)', 'var(--accent-success)']

  return (
    <div style={{ height: '100%', overflowY: 'auto', scrollbarWidth: 'thin', scrollbarColor: 'var(--border-default) transparent' }}>
      {selectedSessionId && (
        <SessionReport sessionId={selectedSessionId} onClose={() => setSelectedSessionId(null)} />
      )}

      <div style={{ padding: '24px 28px 80px' }}>

        {/* ─ Header ─ */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 24 }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-primary)' }}>Progress</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3, fontFamily: 'var(--font-mono)' }}>Last 30 days · all quests</div>
          </div>
          <div style={{ paddingTop: 2 }}>
            <button style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              background: 'var(--bg-surface)', border: '1px solid var(--border-default)',
              borderRadius: 'var(--r-md)', padding: '5px 10px', fontSize: 12,
              color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: 'var(--font-sans)',
            }}>
              <Download size={13} />Export
            </button>
          </div>
        </div>

        {/* ══════════════ OVERVIEW ══════════════ */}
        {activeTab === 'overview' && (
          <div>
            {/* metric-cards-row: 1fr 1.4fr */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 12, marginBottom: 14 }}>
              {/* Arc gauge */}
              <div style={progressCard}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '8px 0' }}>
                  <div style={{ position: 'relative', width: 200, height: 110 }}>
                    <svg width="200" height="110" viewBox="0 0 200 110">
                      <path d="M 18 100 A 82 82 0 0 1 182 100" fill="none" stroke="var(--bg-elevated)" strokeWidth="10" strokeLinecap="round" />
                      <path
                        d="M 18 100 A 82 82 0 0 1 182 100" fill="none"
                        stroke="var(--accent-success)" strokeWidth="10" strokeLinecap="round"
                        strokeDasharray="258"
                        strokeDashoffset={Math.round(258 * (1 - (overview?.consistency ?? 0) / 100))}
                        style={{ transition: 'stroke-dashoffset 0.6s ease' }}
                      />
                    </svg>
                    <div style={{ position: 'absolute', top: '55%', left: '50%', transform: 'translate(-50%, -30%)', textAlign: 'center' }}>
                      <span style={{ display: 'block', fontSize: 36, fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
                        {overview?.consistency ?? '—'}
                      </span>
                      <span style={{ display: 'block', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px', marginTop: 3 }}>
                        Consistency
                      </span>
                    </div>
                  </div>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>Rolling 30 days</span>
                </div>
              </div>

              {/* Streak + heatmap */}
              <div style={progressCard}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 18, height: '100%' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, flexShrink: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Flame size={32} style={{ color: 'var(--accent-gold)', flexShrink: 0 }} />
                      <span style={{ fontSize: 42, fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
                        {overview?.streak ?? 0}
                      </span>
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600, marginTop: 4 }}>
                      Day Streak
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginTop: 6 }}>
                      Longest: {overview?.longestStreak ?? 0} days
                    </span>
                    <button
                      onClick={() => setHeatmapPeriod(p => p === '90d' ? '365d' : '90d')}
                      style={{ marginTop: 8, background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--accent-primary)', padding: 0, fontFamily: 'var(--font-sans)' }}
                    >
                      {heatmapPeriod === '90d' ? 'Show 365 days →' : '← Show 90 days'}
                    </button>
                  </div>
                  {heatmapPeriod === '90d'
                    ? <Heatmap90 levels={overview?.heatmap90 ?? Array(90).fill(0)} />
                    : <Heatmap365 levels={overview?.heatmap365 ?? Array(365).fill(0)} />
                  }
                </div>
              </div>
            </div>

            {/* 4 stat cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginBottom: 14 }}>
              <div style={statCard}>
                <div style={qstatLbl}>Monthly XP Rise</div>
                <div style={statBig}>{(overview?.monthlyXP ?? 0).toLocaleString()}</div>
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Level Rise</div>
                <div style={{ ...statBig, color: 'var(--accent-gold)' }}>{overview?.currentLevel ?? 0}</div>
              </div>
              <div style={{ ...statCard, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={qstatLbl}>Avg Quality</div>
                  <div style={statBig}>{overview?.avgQuality ?? '—'}</div>
                  {overview && <div style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', marginTop: 4, color: 'var(--accent-success)' }}>
                    ↑ vs last month
                  </div>}
                </div>
                <QualityRing score={overview?.avgQuality ?? 0} />
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Total Sessions</div>
                <div style={statBig}>{overview?.totalSessions ?? 0}</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>this month</div>
              </div>
            </div>

            {/* Daily XP chart */}
            <div style={chartCard}>
              <div style={chartHdr}>
                <span>Daily XP — last {xpPeriod}</span>
                <ChartToggle opts={['7d', '30d', '90d']} val={xpPeriod} set={setXpPeriod} />
              </div>
              <AreaChart
                data={dailyXP}
                color="var(--accent-primary)"
                fill="color-mix(in oklch, var(--accent-primary) 12%, transparent)"
              />
            </div>
          </div>
        )}

        {/* ══════════════ SESSIONS ══════════════ */}
        {activeTab === 'sessions' && (
          <div>
            <div style={{ ...chartCard, marginBottom: 14 }}>
              <div style={chartHdr}>
                <span>Session quality trend</span>
                <ChartToggle opts={['7d', '30d']} val={sessionTrendPeriod} set={setSessionTrendPeriod} />
              </div>
              <AreaChart
                data={sessionTrendPeriod === '7d' ? (overview?.dailyQuality30.slice(-7) ?? []) : (overview?.dailyQuality30 ?? [])}
                color="var(--accent-success)"
                fill="color-mix(in oklch, var(--accent-success) 10%, transparent)"
              />
            </div>

            <div style={{ ...chartCard, padding: 0, overflow: 'hidden' }}>
              <div style={{ ...chartHdr, padding: '16px 20px', marginBottom: 0, borderBottom: '1px solid var(--border-subtle)' }}>
                <span>Recent sessions</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>click row for report</span>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {['When', 'Quest / Task', 'Duration', 'Quality', 'XP'].map(h => (
                      <th key={h} style={{
                        textAlign: 'left', padding: '10px 14px',
                        borderBottom: '1px solid var(--border-subtle)',
                        fontSize: 10, fontWeight: 600, color: 'var(--text-muted)',
                        textTransform: 'uppercase', letterSpacing: '0.5px',
                        fontFamily: 'var(--font-mono)',
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {!sessions || sessions.list.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ padding: '24px 14px', textAlign: 'center', fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>
                        No completed sessions yet.
                      </td>
                    </tr>
                  ) : sessions.list.map((s, i) => {
                    const badge = qBadgeClass(s.qualityScore ?? 70)
                    const isLast = i === sessions.list.length - 1
                    return (
                      <tr
                        key={s.sessionId}
                        onClick={() => setSelectedSessionId(s.sessionId)}
                        style={{ cursor: 'pointer', borderBottom: isLast ? 'none' : '1px solid var(--border-subtle)', transition: 'background 0.15s' }}
                        onMouseEnter={e => (e.currentTarget as HTMLTableRowElement).style.background = 'var(--bg-elevated)'}
                        onMouseLeave={e => (e.currentTarget as HTMLTableRowElement).style.background = 'transparent'}
                      >
                        <td style={{ padding: '10px 14px', fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                          {whenLabel(s.startTime)}
                        </td>
                        <td style={{ padding: '10px 14px', color: 'var(--text-secondary)' }}>
                          <div style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 500 }}>{sessions.questTitles[s.questId] ?? 'Quest'}</div>
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'var(--bg-elevated)', padding: '1px 7px', borderRadius: 'var(--r-sm)', color: 'var(--text-secondary)' }}>
                            {s.durationMin ?? 25}m
                          </span>
                        </td>
                        <td style={{ padding: '10px 14px' }}>
                          <span style={{
                            display: 'inline-block', minWidth: 30, textAlign: 'center',
                            fontSize: 10, fontFamily: 'var(--font-mono)', fontWeight: 600,
                            padding: '2px 7px', borderRadius: 'var(--r-sm)',
                            background: badge.bg, color: badge.color,
                          }}>
                            {badge.label}
                          </span>
                        </td>
                        <td style={{ padding: '10px 14px', fontSize: 13, fontFamily: 'var(--font-mono)', color: 'var(--accent-gold)', fontWeight: 600 }}>
                          +{s.xpEarned ?? 0}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ══════════════ CONSISTENCY ══════════════ */}
        {activeTab === 'consistency' && (
          <div>
            <div style={{ ...chartCard, marginBottom: 14 }}>
              <div style={chartHdr}><span>Consistency — 30 day rolling</span></div>
              <AreaChart
                data={overview?.dailyXP30.map(v => v > 0 ? 1 : 0) ?? []}
                color="var(--accent-gold)"
                fill="color-mix(in oklch, var(--accent-gold) 10%, transparent)"
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 14 }}>
              <div style={statCard}>
                <div style={qstatLbl}>Score</div>
                <div style={statBig}>{overview?.consistency ?? '—'}</div>
                {overview && <div style={{ fontSize: 10.5, fontFamily: 'var(--font-mono)', marginTop: 4, color: 'var(--accent-success)' }}>↑ 5 vs last month</div>}
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Days Hit Goal</div>
                <div style={{ ...statBig, display: 'flex', alignItems: 'baseline', gap: 4 }}>
                  {overview ? Math.round((overview.consistency / 100) * 30) : '—'}
                  <span style={{ fontSize: 14, color: 'var(--text-muted)' }}>/ 30</span>
                </div>
                {overview && <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>
                  {overview.consistency}% hit rate
                </div>}
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Drop Streaks</div>
                <div style={statBig}>2</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>avg recovery: 1.5d</div>
              </div>
            </div>
          </div>
        )}

        {/* ══════════════ VELOCITY ══════════════ */}
        {activeTab === 'velocity' && (
          <div style={chartCard}>
            <div style={chartHdr}><span>XP per hour — week over week</span></div>
            <AreaChart
              data={overview?.dailyXP30 ?? []}
              color="oklch(60% 0.22 195)"
              fill="color-mix(in oklch, oklch(60% 0.22 195) 12%, transparent)"
            />
          </div>
        )}

        {/* ══════════════ QUESTS ══════════════ */}
        {activeTab === 'quests' && (
          <div style={{ ...chartCard, padding: 0, overflow: 'hidden' }}>
            <div style={{ ...chartHdr, padding: '16px 20px', marginBottom: 0, borderBottom: '1px solid var(--border-subtle)' }}>
              <span>XP by quest — last 30 days</span>
            </div>
            <div style={{ padding: '12px 20px 18px' }}>
              {!quests || quests.items.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', padding: '8px 0' }}>
                  No quest XP data yet.
                </div>
              ) : quests.items.map((item, i) => (
                <BarRow
                  key={item.title}
                  label={item.title}
                  pct={Math.round((item.xp / (quests.items[0]?.xp ?? 1)) * 100)}
                  value={item.xp.toLocaleString()}
                  color={QUEST_COLORS[i % QUEST_COLORS.length]}
                />
              ))}
            </div>
          </div>
        )}

        {/* ══════════════ SCREEN TIME ══════════════ */}
        {activeTab === 'screentime' && (
          <div>
            {/* Domain breakdown */}
            <div style={{ ...chartCard, marginBottom: 14 }}>
              <div style={chartHdr}>
                <span>Daily domain breakdown</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                  today · {screen ? fmtDur(screen.totalTrackedSec) + ' tracked' : '—'}
                </span>
              </div>
              {!screen || screen.domains.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic', padding: '8px 0' }}>
                  No domain data yet — tab logging is recorded during active sessions.
                </div>
              ) : (
                <>
                  {screen.domains.map(d => (
                    <BarRow
                      key={d.domain}
                      label={d.domain}
                      pct={Math.round((d.timeSec / (screen.domains[0]?.timeSec ?? 1)) * 100)}
                      value={fmtDur(d.timeSec)}
                      color="var(--accent-primary)"
                    />
                  ))}
                  <button style={{ marginTop: 4, background: 'none', border: 'none', cursor: 'pointer', fontSize: 11, color: 'var(--text-muted)', padding: 0, fontFamily: 'var(--font-sans)' }}>
                    Show more →
                  </button>
                </>
              )}
            </div>

            {/* 4 stat cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginBottom: 14 }}>
              <div style={statCard}>
                <div style={qstatLbl}>Total Tracked</div>
                <div style={statBig}>{screen ? fmtDur(screen.totalTrackedSec) : '—'}</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>today</div>
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Went Dark</div>
                <div style={{ ...statBig, color: 'var(--accent-warning)' }}>—</div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>untracked period</div>
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Blocked Attempts</div>
                <div style={{ ...statBig, color: screen && screen.blockedAttempts > 0 ? 'var(--accent-danger)' : 'var(--text-primary)' }}>
                  {screen?.blockedAttempts ?? 0}
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>
                  {screen?.overrides ?? 0} overrides used
                </div>
              </div>
              <div style={statCard}>
                <div style={qstatLbl}>Best Focus</div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', lineHeight: 1, margin: '4px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {screen?.bestDomain ?? '—'}
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>avg quality —</div>
              </div>
            </div>

            {/* Best focus hours heatmap */}
            <div style={{ ...chartCard, marginBottom: 14 }}>
              <div style={chartHdr}><span>Best focus hours — past 7 days</span></div>
              <FocusHeatmap grid={screen?.focusGrid ?? Array.from({ length: 7 }, () => Array(24).fill(0))} />
            </div>

            {/* Week-over-week */}
            <div style={{ ...chartCard, marginBottom: 14 }}>
              <div style={chartHdr}><span>Week-over-week focus hours</span></div>
              <AreaChart
                data={screen?.weeklyFocusMin ?? []}
                color="var(--accent-primary)"
                fill="color-mix(in oklch, var(--accent-primary) 14%, transparent)"
              />
            </div>

            {/* Extension promo */}
            <div style={{
              background: 'color-mix(in oklch, var(--accent-primary) 6%, var(--bg-elevated))',
              border: '1px solid color-mix(in oklch, var(--accent-primary) 25%, var(--border-subtle))',
              borderRadius: 'var(--r-md)', padding: '12px 16px',
            }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-primary)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>Extension mode</div>
              <p style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                Full cross-tab tracking — domains, blocked sites, and passive leisure time — requires the Ascend browser extension.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default ProgressMain
