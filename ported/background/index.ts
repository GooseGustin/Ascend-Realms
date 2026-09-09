// Ascend background service worker (MV3)
// Manages hard/soft/allowlist block rules during focus sessions.
//
// MV3 service workers are ephemeral — Chrome kills them after ~30 s of
// inactivity. In-memory variables are lost on every restart. All session
// state is therefore persisted to chrome.storage.session (survives worker
// restarts within the same browser session, cleared on browser close).

// ── Session state ─────────────────────────────────────────────────────────────

interface PersistedState {
  hardBlockList: string[]
  softBlockList: string[]
  softBlockChallenge: string
  allowlistMode: boolean
  allowlistDomains: string[]
  bypassedDomains: string[] // serialised as array; Set at runtime
}

interface SessionState extends Omit<PersistedState, 'bypassedDomains'> {
  bypassedDomains: Set<string>
}

let sessionState: SessionState | null = null

const HARD_RULE_ID_BASE = 1000
const STORAGE_KEY = 'ascSessionState'

// Restore persisted state when the worker starts (or restarts after being killed)
async function restoreState(): Promise<void> {
  const data = await chrome.storage.session.get(STORAGE_KEY)
  const raw = data[STORAGE_KEY] as PersistedState | undefined
  if (raw) {
    sessionState = { ...raw, bypassedDomains: new Set(raw.bypassedDomains) }
  }
}

async function persistState(): Promise<void> {
  if (!sessionState) {
    await chrome.storage.session.remove(STORAGE_KEY)
  } else {
    const toSave: PersistedState = {
      ...sessionState,
      bypassedDomains: [...sessionState.bypassedDomains],
    }
    await chrome.storage.session.set({ [STORAGE_KEY]: toSave })
  }
}

// Run on every worker startup
void restoreState()

// ── Pomodoro/break deadline alarms ──────────────────────────────────────────
// chrome.alarms is scheduled by the browser itself, not a page-side setInterval,
// so it still fires while the app tab is backgrounded/unfocused (where regular
// timers get throttled or frozen). On firing we show a system notification
// directly (works regardless of tab focus) and nudge the open app page (if any)
// so its UI catches up immediately instead of waiting for refocus.

interface TimerMeta { title: string; body: string }
const TIMER_META_KEY = 'ascTimerMeta'
let timerMeta: Record<string, TimerMeta> = {}

async function restoreTimerMeta(): Promise<void> {
  const data = await chrome.storage.session.get(TIMER_META_KEY)
  timerMeta = (data[TIMER_META_KEY] as Record<string, TimerMeta> | undefined) ?? {}
}

async function persistTimerMeta(): Promise<void> {
  await chrome.storage.session.set({ [TIMER_META_KEY]: timerMeta })
}

void restoreTimerMeta()

chrome.alarms.onAlarm.addListener((alarm) => {
  const meta = timerMeta[alarm.name]
  if (meta) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: meta.title,
      message: meta.body,
    })
    delete timerMeta[alarm.name]
    void persistTimerMeta()
  }
  chrome.runtime.sendMessage({ type: 'TIMER_FIRED', alarmName: alarm.name }).catch(() => {})
})

// ── Toolbar icon → open (or focus) the app tab ───────────────────────────────

chrome.action.onClicked.addListener(() => {
  const url = chrome.runtime.getURL('index.html')
  chrome.tabs.query({ url }, (tabs) => {
    if (tabs.length > 0 && tabs[0].id != null) {
      chrome.tabs.update(tabs[0].id, { active: true })
      if (tabs[0].windowId != null) {
        chrome.windows.update(tabs[0].windowId, { focused: true })
      }
    } else {
      chrome.tabs.create({ url })
    }
  })
})

// ── Messages from the React app ───────────────────────────────────────────────

chrome.runtime.onMessage.addListener(
  (
    msg: {
      type: string
      hardBlockList?: string[]
      softBlockList?: string[]
      softBlockChallenge?: string
      allowlistMode?: boolean
      allowlistDomains?: string[]
      domain?: string
      alarmName?: string
      endsAt?: number
      title?: string
      body?: string
    },
    _sender,
    sendResponse,
  ) => {
    if (msg.type === 'TIMER_SET' && msg.alarmName && msg.endsAt != null) {
      timerMeta[msg.alarmName] = { title: msg.title ?? '', body: msg.body ?? '' }
      chrome.alarms.create(msg.alarmName, { when: msg.endsAt })
      void persistTimerMeta().then(() => sendResponse({ ok: true }))
      return true
    }

    if (msg.type === 'TIMER_CLEAR' && msg.alarmName) {
      delete timerMeta[msg.alarmName]
      chrome.alarms.clear(msg.alarmName)
      void persistTimerMeta().then(() => sendResponse({ ok: true }))
      return true
    }

    if (msg.type === 'SESSION_STARTED') {
      sessionState = {
        hardBlockList: msg.hardBlockList ?? [],
        softBlockList: msg.softBlockList ?? [],
        softBlockChallenge: msg.softBlockChallenge ?? '',
        allowlistMode: msg.allowlistMode ?? false,
        allowlistDomains: msg.allowlistDomains ?? [],
        bypassedDomains: new Set(),
      }
      applyHardBlockRules(sessionState.hardBlockList)
        .then(() => persistState())
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }))
      return true
    }

    if (msg.type === 'SESSION_ENDED') {
      sessionState = null
      clearHardBlockRules()
        .then(() => persistState())
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }))
      return true
    }

    if (msg.type === 'SOFT_BLOCK_BYPASSED') {
      if (sessionState && msg.domain) {
        sessionState.bypassedDomains.add(msg.domain)
        void persistState()
      }
      sendResponse({ ok: true })
    }
  },
)

// ── Blocking — inject overlay on navigation ───────────────────────────────────

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading') return
  if (!tab.url) return
  if (!sessionState) return

  let hostname: string
  try {
    const url = new URL(tab.url)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    hostname = url.hostname.replace(/^www\./, '')
  } catch {
    return
  }

  // Allowlist mode: block every domain not explicitly in the allow list
  if (sessionState.allowlistMode) {
    const isAllowed = sessionState.allowlistDomains.some(
      d => hostname === d || hostname.endsWith(`.${d}`),
    )
    if (!isAllowed) {
      chrome.scripting.executeScript({
        target: { tabId },
        func: injectAllowlistBlockOverlay,
        args: [hostname],
      }).catch(() => {})
      return
    }
  }

  // Soft blocking
  if (sessionState.softBlockList.length === 0) return
  const isSoftBlocked = sessionState.softBlockList.some(
    d => hostname === d || hostname.endsWith(`.${d}`),
  )
  if (!isSoftBlocked || sessionState.bypassedDomains.has(hostname)) return

  chrome.scripting.executeScript({
    target: { tabId },
    func: injectSoftBlockOverlay,
    args: [sessionState.softBlockChallenge, hostname],
  }).catch(() => {})
})

// ── Allowlist-block overlay ────────────────────────────────────────────────────
// Self-contained — serialised via .toString(); no closure variables.

function injectAllowlistBlockOverlay(domain: string): void {
  if (document.getElementById('_asc_al')) return

  const style = document.createElement('style')
  style.id = '_asc_al_style'
  style.textContent = `
    #_asc_al{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.97);
      display:flex;align-items:center;justify-content:center;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#e2e8f0;}
    #_asc_al_box{background:#12121e;border:1px solid #2a2a40;border-radius:18px;
      padding:40px 48px;max-width:420px;width:90%;
      display:flex;flex-direction:column;align-items:center;gap:18px;text-align:center;}
    #_asc_al_icon{font-size:40px;line-height:1;}
    #_asc_al_title{font-size:20px;font-weight:700;color:#f1f5f9;}
    #_asc_al_msg{font-size:13px;color:#94a3b8;line-height:1.65;}
    #_asc_al_tag{font-size:12px;background:rgba(239,68,68,.1);
      border:1px solid rgba(239,68,68,.25);border-radius:8px;
      padding:4px 14px;color:#fca5a5;font-family:monospace;}
    #_asc_al_back{padding:11px 32px;font-size:13px;font-weight:600;
      background:transparent;color:#94a3b8;border:1px solid #2a2a40;
      border-radius:10px;cursor:pointer;}
    #_asc_al_back:hover{color:#f1f5f9;border-color:#3a3a54;}
  `
  document.head.appendChild(style)

  const overlay = document.createElement('div')
  overlay.id = '_asc_al'
  overlay.innerHTML = `
    <div id="_asc_al_box">
      <div id="_asc_al_icon">🔒</div>
      <div id="_asc_al_title">Not in your focus list</div>
      <div id="_asc_al_msg">Your session is running in allowlist mode.<br>Only pre-approved sites are accessible.</div>
      <div id="_asc_al_tag">${domain}</div>
      <button id="_asc_al_back">← Go back</button>
    </div>
  `
  document.body.appendChild(overlay)

  document.getElementById('_asc_al_back')!.addEventListener('click', () => {
    if (history.length > 1) history.back()
    else window.close()
  })
}

// ── Soft-block overlay ────────────────────────────────────────────────────────
// Self-contained — serialised via .toString(); no closure variables.

function injectSoftBlockOverlay(challengeText: string, domain: string): void {
  if (document.getElementById('_asc_sb')) return

  const style = document.createElement('style')
  style.id = '_asc_sb_style'
  style.textContent = `
    #_asc_sb {
      position:fixed;inset:0;z-index:2147483647;
      background:rgba(0,0,0,0.93);
      display:flex;align-items:center;justify-content:center;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
      color:#e2e8f0;
    }
    #_asc_sb_box {
      background:#12121e;border:1px solid #2a2a40;border-radius:18px;
      padding:40px 48px;max-width:460px;width:90%;
      display:flex;flex-direction:column;align-items:center;gap:18px;
      text-align:center;box-shadow:0 24px 64px rgba(0,0,0,0.6);
    }
    #_asc_sb_icon{font-size:32px;line-height:1;}
    #_asc_sb_title{font-size:19px;font-weight:700;color:#f1f5f9;}
    #_asc_sb_cd{
      font-size:72px;font-weight:800;color:#ef4444;line-height:1;
      font-variant-numeric:tabular-nums;
    }
    #_asc_sb_msg{font-size:13px;color:#94a3b8;line-height:1.65;max-width:320px;}
    #_asc_sb_tag{
      font-size:12px;background:rgba(239,68,68,.1);
      border:1px solid rgba(239,68,68,.25);
      border-radius:8px;padding:4px 14px;color:#fca5a5;font-family:monospace;
    }
    #_asc_sb_quote{
      font-size:13px;color:#94a3b8;text-align:left;
      background:rgba(255,255,255,.04);border-radius:10px;
      padding:14px 16px;line-height:1.65;width:100%;box-sizing:border-box;
      border-left:3px solid #6366f1;font-style:italic;
    }
    #_asc_sb_inp{
      width:100%;box-sizing:border-box;padding:10px 14px;
      background:rgba(255,255,255,.06);border:1px solid #2a2a40;
      border-radius:10px;color:#f1f5f9;font-size:13px;resize:none;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
      outline:none;line-height:1.5;
    }
    #_asc_sb_inp:focus{border-color:#6366f1;}
    #_asc_sb_inp.ok{border-color:#22c55e;}
    #_asc_sb_btns{display:flex;gap:10px;width:100%;}
    .asc_sb_btn_primary{
      flex:1;padding:11px 0;font-size:13px;font-weight:600;
      background:#6366f1;color:#fff;border:none;border-radius:10px;cursor:pointer;
    }
    .asc_sb_btn_primary:disabled{background:#1e1e32;color:#475569;cursor:not-allowed;}
    .asc_sb_btn_ghost{
      flex:1;padding:11px 0;font-size:13px;
      background:transparent;color:#64748b;
      border:1px solid #2a2a40;border-radius:10px;cursor:pointer;
    }
    .asc_sb_btn_ghost:hover{color:#94a3b8;border-color:#3a3a54;}
  `
  document.head.appendChild(style)

  const overlay = document.createElement('div')
  overlay.id = '_asc_sb'
  document.body.appendChild(overlay)

  let secondsLeft = 15
  let ticker: ReturnType<typeof setInterval>

  function goBack() {
    clearInterval(ticker)
    if (history.length > 1) history.back()
    else window.close()
  }

  function showCountdown() {
    overlay.innerHTML = `
      <div id="_asc_sb_box">
        <div id="_asc_sb_icon">🎯</div>
        <div id="_asc_sb_title">Focus Session Active</div>
        <div id="_asc_sb_cd">${secondsLeft}</div>
        <div id="_asc_sb_msg">This site is soft-blocked during your session.<br>Think carefully before continuing.</div>
        <div id="_asc_sb_tag">${domain}</div>
        <div id="_asc_sb_btns">
          <button class="asc_sb_btn_ghost" id="_asc_sb_back">← Go back</button>
        </div>
      </div>
    `
    document.getElementById('_asc_sb_back')!.addEventListener('click', goBack)
    ticker = setInterval(() => {
      secondsLeft--
      const el = document.getElementById('_asc_sb_cd')
      if (el) el.textContent = String(secondsLeft)
      if (secondsLeft <= 0) { clearInterval(ticker); showChallenge() }
    }, 1000)
  }

  function showChallenge() {
    overlay.innerHTML = `
      <div id="_asc_sb_box">
        <div id="_asc_sb_icon">🔒</div>
        <div id="_asc_sb_title">Confirm your intent</div>
        <div id="_asc_sb_quote">${challengeText || 'I understand this site is soft-blocked. I am choosing to access it during my focus session.'}</div>
        <textarea id="_asc_sb_inp" rows="4" placeholder="Type the text above exactly to proceed…"></textarea>
        <div id="_asc_sb_btns">
          <button class="asc_sb_btn_primary" id="_asc_sb_go" disabled>Proceed</button>
          <button class="asc_sb_btn_ghost" id="_asc_sb_back2">Cancel</button>
        </div>
      </div>
    `
    const inp = document.getElementById('_asc_sb_inp') as HTMLTextAreaElement
    const btn = document.getElementById('_asc_sb_go') as HTMLButtonElement

    inp.addEventListener('paste', e => e.preventDefault())
    inp.addEventListener('contextmenu', e => e.preventDefault())
    inp.addEventListener('input', () => {
      const ref = (challengeText || 'I understand this site is soft-blocked. I am choosing to access it during my focus session.')
      const ok = inp.value.trim().toLowerCase() === ref.trim().toLowerCase()
      btn.disabled = !ok
      ok ? inp.classList.add('ok') : inp.classList.remove('ok')
    })

    btn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'SOFT_BLOCK_BYPASSED', domain }, () => {
        overlay.remove()
        document.getElementById('_asc_sb_style')?.remove()
      })
    })

    document.getElementById('_asc_sb_back2')!.addEventListener('click', goBack)
  }

  showCountdown()
}

// ── declarativeNetRequest helpers ─────────────────────────────────────────────

async function applyHardBlockRules(domains: string[]): Promise<void> {
  await clearHardBlockRules()
  if (domains.length === 0) return

  const rules: chrome.declarativeNetRequest.Rule[] = domains.map((domain, i) => ({
    id: HARD_RULE_ID_BASE + i,
    priority: 1,
    action: { type: 'block' as chrome.declarativeNetRequest.RuleActionType },
    condition: {
      urlFilter: `||${domain}`,
      resourceTypes: ['main_frame' as chrome.declarativeNetRequest.ResourceType],
    },
  }))

  await chrome.declarativeNetRequest.updateDynamicRules({
    addRules: rules,
    removeRuleIds: [],
  })
}

async function clearHardBlockRules(): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules()
  const ids = existing.filter(r => r.id >= HARD_RULE_ID_BASE).map(r => r.id)
  if (ids.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: ids,
      addRules: [],
    })
  }
}
