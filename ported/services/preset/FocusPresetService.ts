import { db } from '../db'
import type { DBFocusPreset } from '../db/schema'
import { SyncService } from '../sync/SyncService'
import { generateId } from '../../lib/utils'

const SYNC_PRIORITY = 5

// Prevent concurrent seed calls (React Strict Mode double-invokes effects)
const _seedingUsers = new Set<string>()

const SOCIAL_DOMAINS = ['facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'tiktok.com', 'reddit.com', 'linkedin.com', 'snapchat.com', 'pinterest.com']
const NEWS_DOMAINS = ['cnn.com', 'bbc.com', 'nytimes.com', 'theguardian.com', 'foxnews.com', 'huffpost.com', 'dailymail.co.uk']
const VIDEO_DOMAINS = ['youtube.com', 'twitch.tv', 'netflix.com', 'hulu.com', 'disneyplus.com', 'primevideo.com']

function now() { return new Date().toISOString() }

export const FocusPresetService = {
  async setDefaultPreset(presetId: string, userId: string): Promise<void> {
    const presets = await db.focusPresets.where('userId').equals(userId).toArray()
    const ts = now()
    await Promise.all(presets.map(p =>
      db.focusPresets.update(p.presetId, { isDefault: p.presetId === presetId, updatedAt: ts })
    ))
    const updated = await db.focusPresets.get(presetId)
    if (updated) {
      await SyncService.enqueue({ userId, table: 'focusPresets', operation: 'upsert', recordId: presetId, payload: updated, priority: SYNC_PRIORITY })
    }
  },

  async createPreset(userId: string, data: Omit<DBFocusPreset, 'presetId' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<DBFocusPreset> {
    const ts = now()
    const preset: DBFocusPreset = {
      presetId: generateId(),
      userId,
      ...data,
      createdAt: ts,
      updatedAt: ts,
    }
    await db.focusPresets.add(preset)
    await SyncService.enqueue({ userId, table: 'focusPresets', operation: 'upsert', recordId: preset.presetId, payload: preset, priority: SYNC_PRIORITY })
    return preset
  },

  async getPresets(userId: string): Promise<DBFocusPreset[]> {
    return db.focusPresets.where('userId').equals(userId).toArray()
  },

  async updatePreset(presetId: string, patch: Partial<DBFocusPreset>): Promise<DBFocusPreset | undefined> {
    const existing = await db.focusPresets.get(presetId)
    if (!existing) return undefined
    const updated = { ...patch, updatedAt: now() }
    await db.focusPresets.update(presetId, updated)
    const preset = await db.focusPresets.get(presetId)
    if (preset) {
      await SyncService.enqueue({ userId: existing.userId, table: 'focusPresets', operation: 'upsert', recordId: presetId, payload: preset, priority: SYNC_PRIORITY })
    }
    return preset
  },

  async deletePreset(presetId: string): Promise<void> {
    const existing = await db.focusPresets.get(presetId)
    if (!existing) return
    await db.focusPresets.delete(presetId)
    await SyncService.enqueue({ userId: existing.userId, table: 'focusPresets', operation: 'delete', recordId: presetId, payload: { presetId }, priority: SYNC_PRIORITY })
  },

  async seedDefaultPresets(userId: string): Promise<void> {
    if (_seedingUsers.has(userId)) return
    _seedingUsers.add(userId) // must be synchronous — before any await — to block concurrent calls

    const ts = now()
    const STOP_CHALLENGE = 'I am choosing to stop my session early. I understand this breaks my momentum and will lower my focus score. I accept this decision and its impact on my progress.'

    const defaults: DBFocusPreset[] = [
      {
        presetId: generateId(), userId,
        name: 'Deep Work',
        isDefault: false,
        timerMode: 'pomodoro', durationMin: 25, breakMin: 5,
        hardBlockList: [...SOCIAL_DOMAINS, ...NEWS_DOMAINS, ...VIDEO_DOMAINS],
        softBlockList: [],
        allowlistMode: false, allowlistDomains: [],
        warningMessage: "You're breaking focus. Are you sure?",
        confirmationPhrase: 'I need access',
        softBlockChallenge: STOP_CHALLENGE,
        createdAt: ts, updatedAt: ts,
      },
      {
        presetId: generateId(), userId,
        name: 'Research Mode',
        isDefault: false,
        timerMode: 'deep_focus', durationMin: 90, breakMin: 15,
        hardBlockList: [],
        softBlockList: [...SOCIAL_DOMAINS],
        allowlistMode: false, allowlistDomains: [],
        warningMessage: "You're breaking focus. Are you sure?",
        confirmationPhrase: 'I need access',
        softBlockChallenge: STOP_CHALLENGE,
        createdAt: ts, updatedAt: ts,
      },
      {
        presetId: generateId(), userId,
        name: 'Writing Mode',
        isDefault: false,
        timerMode: 'deep_focus', durationMin: 60, breakMin: 10,
        hardBlockList: [...SOCIAL_DOMAINS],
        softBlockList: [...NEWS_DOMAINS],
        allowlistMode: false, allowlistDomains: [],
        warningMessage: "Stay in the writing zone.",
        confirmationPhrase: 'I need access',
        softBlockChallenge: STOP_CHALLENGE,
        createdAt: ts, updatedAt: ts,
      },
      {
        presetId: generateId(), userId,
        name: 'No Config',
        isDefault: true,
        timerMode: 'pomodoro', durationMin: 25, breakMin: 5,
        hardBlockList: [],
        softBlockList: [],
        allowlistMode: false, allowlistDomains: [],
        warningMessage: '',
        confirmationPhrase: '',
        softBlockChallenge: '',
        createdAt: ts, updatedAt: ts,
      },
    ]

    try {
      const existing = await db.focusPresets.where('userId').equals(userId).count()
      if (existing > 0) return
      for (const preset of defaults) {
        await db.focusPresets.add(preset)
        await SyncService.enqueue({ userId, table: 'focusPresets', operation: 'upsert', recordId: preset.presetId, payload: preset, priority: SYNC_PRIORITY })
      }
    } finally {
      _seedingUsers.delete(userId)
    }
  },

  async dedupePresets(userId: string): Promise<void> {
    const all = await db.focusPresets.where('userId').equals(userId).toArray()
    const seen = new Map<string, string>() // name → presetId to keep
    const toDelete: string[] = []
    for (const p of all) {
      const key = p.name.trim().toLowerCase()
      if (!seen.has(key)) {
        seen.set(key, p.presetId)
      } else {
        // Keep the isDefault one if there is one, otherwise keep the first seen
        const keptId = seen.get(key)!
        const kept = all.find(x => x.presetId === keptId)!
        if (!kept.isDefault && p.isDefault) {
          toDelete.push(keptId)
          seen.set(key, p.presetId)
        } else {
          toDelete.push(p.presetId)
        }
      }
    }
    for (const id of toDelete) {
      await db.focusPresets.delete(id)
    }
  },

  async addToHardBlock(domain: string, userId: string): Promise<{ xpAwarded: boolean }> {
    // Check if this domain was already rewarded
    const settings = await db.settings.get(userId)
    const rewards: Record<string, boolean> = settings?.hardBlockRewards ?? {}
    const alreadyRewarded = rewards[domain] === true

    // Add domain to the user's default (isDefault=true) preset hard block list
    const presets = await db.focusPresets.where('userId').equals(userId).toArray()
    const defaultPreset = presets.find(p => p.isDefault) ?? presets[0]
    if (defaultPreset) {
      if (!defaultPreset.hardBlockList.includes(domain)) {
        await FocusPresetService.updatePreset(defaultPreset.presetId, {
          hardBlockList: [...defaultPreset.hardBlockList, domain],
        })
      }
    }

    if (!alreadyRewarded) {
      // Award 10 XP to user
      const user = await db.users.get(userId)
      if (user) {
        await db.users.update(userId, { xp: (user.xp ?? 0) + 10, updatedAt: new Date().toISOString() })
      }
      // Mark domain as rewarded
      const ts = new Date().toISOString()
      if (settings) {
        await db.settings.update(userId, { hardBlockRewards: { ...rewards, [domain]: true }, updatedAt: ts })
      } else {
        await db.settings.add({ userId, theme: 'dark', notificationsEnabled: true, hardBlockRewards: { [domain]: true }, suspensionLog: [], updatedAt: ts })
      }
    }

    // TODO(extension): updateDeclarativeNetRequestRules(preset)
    return { xpAwarded: !alreadyRewarded }
  },

  async applyPreset(presetId: string, sessionId: string): Promise<void> {
    await db.sessions.update(sessionId, { presetId, updatedAt: new Date().toISOString() })
    // TODO(extension): updateDeclarativeNetRequestRules(preset)
  },

  async getActivePreset(sessionId: string): Promise<DBFocusPreset | undefined> {
    const session = await db.sessions.get(sessionId)
    if (!session?.presetId) return undefined
    return db.focusPresets.get(session.presetId)
  },
}
