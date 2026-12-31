// Blood Bot Web — BYOK (OpenRouter / OpenAI / Anthropic) + ChatGPT/Claude OAuth bridge,
// IndexedDB persistence for the in-browser SQLite database, and mobile touch scrolling.
// Keys, OAuth tokens & SQLite data stay strictly in the visitor's own browser.

// Work around iOS/WebKit WebGPU->2D drawImage compositing bug that blanks #labels text.
const isAppleWebKit =
  (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|OPR/.test(navigator.userAgent)) ||
  /iPad|iPhone|iPod/.test(navigator.userAgent)
if (isAppleWebKit && 'gpu' in navigator) {
  try { Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }) } catch {}
}

const STORAGE_KEY = 'bloodbot_llm_v1'
const IDB_NAME = 'bloodbot_sqlite_v1'
const IDB_STORE = 'db'
const IDB_KEY = 'main'
const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const CLAUDE_REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback'
const CLAUDE_SCOPES = 'org:create_api_key user:profile user:inference'

function getRelayBase() {
  const raw = document.querySelector('meta[name="bloodbot-relay"]')?.getAttribute('content')?.trim() || ''
  if (!raw || raw === '__BLOODBOT_RELAY_URL__') return ''
  return raw.replace(/\/+$/, '')
}

const DEFAULT_MODELS = {
  openrouter: 'anthropic/claude-sonnet-5.6',
  openai: 'gpt-6-luna',
  anthropic: 'claude-sonnet-5-6',
  chatgpt: 'gpt-6-luna',
  claude: 'claude-sonnet-5-6',
}

let wasmExports = null
let surfaceHandle = null
let chatgptPollTimer = null
let claudePkce = null
let saveDbTimer = null
let lastSavedVersion = 0
let idbPromise = null

function openIdb() {
  if (idbPromise) return idbPromise
  idbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return }
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore(IDB_STORE) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => { idbPromise = null; reject(req.error) }
  })
  return idbPromise
}

async function idbGetDb() {
  try {
    const db = await openIdb()
    if (!db) return null
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY)
      req.onsuccess = () => resolve(req.result instanceof Uint8Array ? req.result : null)
      req.onerror = () => reject(req.error)
    })
  } catch { return null }
}

async function idbPutDb(bytes) {
  try {
    const db = await openIdb()
    if (!db) return
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(bytes, IDB_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {}
}

function persistDbNow() {
  if (!wasmExports || surfaceHandle === null || !wasmExports.export_db_len || !wasmExports.export_db) return
  try {
    if (wasmExports.db_version) {
      const ver = wasmExports.db_version(surfaceHandle) >>> 0
      if (ver === lastSavedVersion) return
      lastSavedVersion = ver
    }
    const len = wasmExports.export_db_len(surfaceHandle) >>> 0
    if (len < 100) return
    const ptr = wasmExports.blood_alloc(len, 16) >>> 0
    if (!ptr) return
    try {
      const wrote = wasmExports.export_db(surfaceHandle, ptr, len) >>> 0
      if (wrote >= 100) {
        const copy = new Uint8Array(wasmExports.memory.buffer, ptr, wrote).slice()
        idbPutDb(copy)
      }
    } finally {
      wasmExports.blood_free(ptr, len)
    }
  } catch {}
}

function schedulePersistDb() {
  if (saveDbTimer) clearTimeout(saveDbTimer)
  saveDbTimer = setTimeout(persistDbNow, 1200)
}

async function restoreDbFromIdb() {
  if (!wasmExports || surfaceHandle === null || !wasmExports.import_db) return
  const saved = await idbGetDb()
  if (!saved || saved.length < 100) return
  const ptr = wasmExports.blood_alloc(saved.length, 16) >>> 0
  if (!ptr) return
  try {
    new Uint8Array(wasmExports.memory.buffer, ptr, saved.length).set(saved)
    if (wasmExports.import_db(surfaceHandle, ptr, saved.length)) {
      if (wasmExports.db_version) lastSavedVersion = wasmExports.db_version(surfaceHandle) >>> 0
      pokeSurface()
      setTimeout(pokeSurface, 60)
    }
  } finally {
    wasmExports.blood_free(ptr, saved.length)
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function saveConfig(cfg) {
  if (!cfg) localStorage.removeItem(STORAGE_KEY)
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg))
  syncWasmActive()
}

function syncWasmActive() {
  const cfg = loadConfig()
  const active = !!cfg
  const dot = document.getElementById('bb-ai-dot')
  const lbl = document.getElementById('bb-ai-label')
  if (dot) dot.style.background = active ? '#16a34a' : '#dc2626'
  if (lbl) lbl.textContent = active ? `${cfg.provider} connected` : 'Connect AI'
  if (!wasmExports || surfaceHandle === null) return
  try {
    wasmExports.set_llm_active?.(surfaceHandle, active ? 1 : 0)
    pokeSurface()
  } catch {}
}

function pokeSurface() {
  const s = document.getElementById('surface')
  if (s) s.dispatchEvent(new PointerEvent('pointermove', { clientX: 2, clientY: 2, isPrimary: true }))
}

function deliverReply(text) {
  if (!wasmExports || surfaceHandle === null || !wasmExports.set_llm_reply) return
  const bytes = new TextEncoder().encode(text)
  const ptr = wasmExports.blood_alloc(bytes.length || 1, 16) >>> 0
  if (!ptr) return
  try {
    new Uint8Array(wasmExports.memory.buffer, ptr, bytes.length).set(bytes)
    wasmExports.set_llm_reply(surfaceHandle, ptr, bytes.length)
  } finally {
    wasmExports.blood_free(ptr, bytes.length || 1)
  }
  pokeSurface()
  setTimeout(pokeSurface, 60)
  schedulePersistDb()
}

// Intercept WebAssembly.instantiate BEFORE host.js loads so we capture exports & handle
// without modifying Blood's ui.web host runtime.
const origInstantiate = WebAssembly.instantiate.bind(WebAssembly)
WebAssembly.instantiate = async function (source, imports) {
  const res = await origInstantiate(source, imports)
  const inst = res.instance ?? res
  if (inst?.exports?.open_surface && inst?.exports?.set_llm_reply) {
    wasmExports = inst.exports
    const origOpen = inst.exports.open_surface
    const wrapped = Object.assign({}, inst.exports, {
      open_surface: (...args) => {
        const h = origOpen(...args)
        surfaceHandle = h
        if (wasmExports.db_version) lastSavedVersion = wasmExports.db_version(h) >>> 0
        setTimeout(() => {
          syncWasmActive()
          restoreDbFromIdb()
        }, 0)
        return h
      },
    })
    return res.instance ? { module: res.module, instance: { exports: wrapped } } : { exports: wrapped }
  }
  return res
}

async function sha256Base64Url(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomVerifier() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function safeHttpsUrl(raw, allowedHosts) {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    if (allowedHosts && !allowedHosts.includes(u.hostname)) return null
    return u.toString()
  } catch {
    return null
  }
}

async function callLLM(botName, userText) {
  const cfg = loadConfig()
  if (!cfg) return
  const model = cfg.model || DEFAULT_MODELS[cfg.provider] || 'gpt-4o-mini'
  const system = `You are ${botName}, a helpful assistant inside Blood Bot. Keep replies clear and concise; Markdown tables and fenced code blocks are supported.`

  try {
    let reply = ''
    if (cfg.provider === 'openrouter') {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
          'HTTP-Referer': location.origin,
          'X-Title': 'Blood Bot',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: userText }],
        }),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `OpenRouter HTTP ${r.status}`)
      reply = data?.choices?.[0]?.message?.content || '(empty response)'
    } else if (cfg.provider === 'openai') {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: userText }],
        }),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `OpenAI HTTP ${r.status}`)
      reply = data?.choices?.[0]?.message?.content || '(empty response)'
    } else if (cfg.provider === 'anthropic') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.token,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1024,
          system,
          messages: [{ role: 'user', content: userText }],
        }),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `Anthropic HTTP ${r.status}`)
      reply = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n') || '(empty response)'
    } else if (cfg.provider === 'chatgpt' || cfg.provider === 'claude') {
      const relay = getRelayBase()
      if (!relay) throw new Error('OAuth relay is not configured on this host. Use an API key instead.')
      const r = await fetch(`${relay}/api/llm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({ provider: cfg.provider, model, system, prompt: userText }),
        signal: AbortSignal.timeout(30000),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error || `Provider HTTP ${r.status}`)
      reply = data.text || '(empty response)'
    }
    if (reply) deliverReply(reply)
  } catch (err) {
    deliverReply(`Could not reach ${cfg.provider}: ${err?.message || String(err)}`)
  }
}

function maybeTriggerLLM() {
  if (!loadConfig()) return
  const inp = document.querySelector('#access-overlay input[aria-label^="Message "], #access input[aria-label^="Message "]')
  if (!inp) return
  const text = inp.value.trim()
  if (!text) return
  const botName = (inp.getAttribute('aria-label') || 'Message Assistant').replace(/^Message\s+/, '')
  setTimeout(() => callLLM(botName, text), 40)
}

window.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && e.target?.matches?.('input[aria-label^="Message "]')) {
    maybeTriggerLLM()
  }
}, true)

window.addEventListener('pointerdown', e => {
  if (!loadConfig()) return
  const sendBtn = document.querySelector('#access-overlay button[aria-label="Send"], #access button[aria-label="Send"]')
  if (!sendBtn) return
  const r = sendBtn.getBoundingClientRect()
  if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
    maybeTriggerLLM()
  }
}, true)

function isLightMode() {
  return !document.getElementById('surface')?.classList.contains('dark')
}

function closeConnectModal() {
  if (chatgptPollTimer) { clearInterval(chatgptPollTimer); chatgptPollTimer = null }
  document.getElementById('bb-connect-modal')?.remove()
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v
    else if (k === 'textContent') node.textContent = v
    else if (k === 'value') node.value = v
    else if (k === 'hidden') node.hidden = v
    else if (k.startsWith('on')) node[k] = v
    else node.setAttribute(k, v)
  }
  for (const child of children) {
    if (typeof child === 'string') node.appendChild(document.createTextNode(child))
    else if (child) node.appendChild(child)
  }
  return node
}

function openConnectModal() {
  closeConnectModal()
  const light = isLightMode()
  const cfg = loadConfig()
  const relay = getRelayBase()

  const errEl = el('div', { id: 'bb-err', className: 'bb-err', hidden: true })
  const showErr = msg => {
    errEl.hidden = !msg
    errEl.textContent = msg || ''
  }

  const oauthPanel = el('div', { id: 'bb-oauth-panel', className: 'bb-oauth-panel', hidden: true })

  const provSel = el('select', { id: 'bb-provider', className: 'bb-input' }, [
    el('option', { value: 'openrouter', textContent: 'OpenRouter' }),
    el('option', { value: 'openai', textContent: 'OpenAI' }),
    el('option', { value: 'anthropic', textContent: 'Anthropic' }),
  ])
  provSel.value = cfg && ['openrouter', 'openai', 'anthropic'].includes(cfg.provider) ? cfg.provider : 'openrouter'

  const keyInp = el('input', {
    id: 'bb-key',
    className: 'bb-input',
    type: 'password',
    placeholder: 'sk-or-... / sk-... / sk-ant-...',
    value: cfg && ['openrouter', 'openai', 'anthropic'].includes(cfg.provider) ? (cfg.token || '') : '',
  })

  const modelInp = el('input', {
    id: 'bb-model',
    className: 'bb-input',
    type: 'text',
    value: cfg?.model || DEFAULT_MODELS[provSel.value],
  })

  provSel.onchange = () => {
    modelInp.value = DEFAULT_MODELS[provSel.value] || ''
  }

  const cardChildren = [
    el('div', { className: 'bb-modal-head' }, [
      el('h2', { textContent: 'Connect AI' }),
      el('button', { className: 'bb-x', 'aria-label': 'Close', textContent: '×', onclick: closeConnectModal }),
    ]),
    el('p', { className: 'bb-sub', textContent: 'Keys and tokens stay in your browser. Nothing is stored on any server.' }),
  ]

  if (cfg) {
    cardChildren.push(
      el('div', { className: 'bb-connected' }, [
        el('span', { textContent: `Connected: ${cfg.provider} (${cfg.model || DEFAULT_MODELS[cfg.provider] || ''})` }),
        el('button', {
          className: 'bb-btn bb-danger',
          textContent: 'Disconnect',
          onclick: () => { saveConfig(null); closeConnectModal() },
        }),
      ])
    )
  }

  if (relay) {
    const chatgptBtn = el('button', { className: 'bb-btn bb-oauth', textContent: 'Sign in with ChatGPT' })
    const claudeBtn = el('button', { className: 'bb-btn bb-oauth', textContent: 'Sign in with Claude' })

    chatgptBtn.onclick = async () => {
      showErr('')
      oauthPanel.hidden = false
      oauthPanel.replaceChildren(el('p', { className: 'bb-sub', textContent: 'Starting ChatGPT device sign-in…' }))
      try {
        const r = await fetch(`${relay}/api/oauth/chatgpt/start`, { method: 'POST' })
        const data = await r.json()
        if (!r.ok || !data.user_code) throw new Error(data?.error || `HTTP ${r.status}`)
        const safeUri = safeHttpsUrl(data.verification_uri || 'https://auth.openai.com/codex/device', ['auth.openai.com', 'chatgpt.com']) || 'https://auth.openai.com/codex/device'
        oauthPanel.replaceChildren(
          el('div', { className: 'bb-code-box' }, [
            el('span', { textContent: 'Enter this code on OpenAI:' }),
            el('strong', { className: 'bb-code', textContent: String(data.user_code) }),
            el('a', { className: 'bb-btn bb-primary', href: safeUri, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open OpenAI Sign-In ↗' }),
            el('span', { className: 'bb-sub', textContent: 'Waiting for authorization…' }),
          ])
        )
        const interval = Math.max(3, Number(data.interval) || 5) * 1000
        if (chatgptPollTimer) clearInterval(chatgptPollTimer)
        chatgptPollTimer = setInterval(async () => {
          try {
            const pr = await fetch(`${relay}/api/oauth/chatgpt/poll`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ device_auth_id: data.device_auth_id, user_code: data.user_code }),
            })
            const pd = await pr.json()
            if (pd.status === 'complete' && pd.access_token) {
              clearInterval(chatgptPollTimer); chatgptPollTimer = null
              saveConfig({ provider: 'chatgpt', token: pd.access_token, refresh: pd.refresh_token || '', model: DEFAULT_MODELS.chatgpt })
              closeConnectModal()
            } else if (pd.status === 'error') {
              clearInterval(chatgptPollTimer); chatgptPollTimer = null
              showErr(pd.error || 'ChatGPT sign-in failed.')
            }
          } catch {}
        }, interval)
      } catch (err) {
        oauthPanel.hidden = true
        showErr(err?.message || 'ChatGPT sign-in failed.')
      }
    }

    claudeBtn.onclick = async () => {
      showErr('')
      const verifier = randomVerifier()
      const state = randomVerifier()
      const challenge = await sha256Base64Url(verifier)
      claudePkce = { verifier, state }
      const params = new URLSearchParams({
        code: 'true',
        client_id: CLAUDE_CLIENT_ID,
        response_type: 'code',
        redirect_uri: CLAUDE_REDIRECT_URI,
        scope: CLAUDE_SCOPES,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
      })
      window.open(`https://claude.ai/oauth/authorize?${params}`, '_blank', 'noopener,noreferrer')
      const codeInp = el('input', { className: 'bb-input', placeholder: 'code#state' })
      const submitBtn = el('button', { className: 'bb-btn bb-primary', textContent: 'Finish Claude Sign-In' })
      submitBtn.onclick = async () => {
        const raw = codeInp.value.trim()
        if (!raw) { showErr('Paste the authorization code from Claude.'); return }
        const [code, st] = raw.split('#')
        if (!st || st.trim() !== claudePkce.state) {
          showErr('Invalid OAuth state. Please start Claude sign-in again.')
          return
        }
        try {
          const r = await fetch(`${relay}/api/oauth/claude/exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: code.trim(), state: st.trim(), verifier: claudePkce.verifier }),
          })
          const data = await r.json()
          if (!r.ok || !data.access_token) throw new Error(data?.error || `HTTP ${r.status}`)
          saveConfig({ provider: 'claude', token: data.access_token, refresh: data.refresh_token || '', model: DEFAULT_MODELS.claude })
          closeConnectModal()
        } catch (err) {
          showErr(err?.message || 'Claude token exchange failed.')
        }
      }
      oauthPanel.hidden = false
      oauthPanel.replaceChildren(
        el('div', { className: 'bb-code-box' }, [
          el('span', { textContent: 'Paste the code shown by Claude:' }),
          codeInp,
          submitBtn,
        ])
      )
    }

    cardChildren.push(
      el('div', { className: 'bb-oauth-row' }, [chatgptBtn, claudeBtn]),
      oauthPanel,
      el('div', { className: 'bb-divider' }, [el('span', { textContent: 'or use an API key' })])
    )
  }

  cardChildren.push(
    el('label', { className: 'bb-label', textContent: 'Provider' }),
    provSel,
    el('label', { className: 'bb-label', textContent: 'API Key' }),
    keyInp,
    el('label', { className: 'bb-label', textContent: 'Model' }),
    modelInp,
    errEl,
    el('div', { className: 'bb-actions' }, [
      el('button', { className: 'bb-btn bb-secondary', textContent: 'Cancel', onclick: closeConnectModal }),
      el('button', {
        className: 'bb-btn bb-primary',
        textContent: 'Save',
        onclick: () => {
          const key = keyInp.value.trim()
          if (!key) { showErr('Enter an API key or sign in with ChatGPT / Claude.'); return }
          saveConfig({ provider: provSel.value, token: key, model: modelInp.value.trim() || DEFAULT_MODELS[provSel.value] })
          closeConnectModal()
        },
      }),
    ])
  )

  const card = el('div', { className: 'bb-modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Connect AI' }, cardChildren)
  const wrap = el('div', { id: 'bb-connect-modal', className: light ? 'bb-modal-shade bb-light' : 'bb-modal-shade' }, [card])
  wrap.addEventListener('click', e => { if (e.target === wrap) closeConnectModal() })
  document.body.appendChild(wrap)
}

// Smooth single-finger touch scrolling + momentum inertia for mobile browsers
// (ui.web host.js listens to WheelEvent, not TouchEvent).
function attachMobileTouchScroll(surface) {
  let active = false
  let lastX = 0
  let lastY = 0
  let lastT = 0
  let velY = 0
  let moved = false
  let glideRaf = 0

  const stopGlide = () => {
    if (glideRaf) { cancelAnimationFrame(glideRaf); glideRaf = 0 }
  }

  surface.addEventListener('touchstart', e => {
    stopGlide()
    if (e.touches.length !== 1 || document.getElementById('bb-connect-modal')) {
      active = false
      return
    }
    const t = e.touches[0]
    active = true
    moved = false
    lastX = t.clientX
    lastY = t.clientY
    lastT = performance.now()
    velY = 0
  }, { passive: true })

  surface.addEventListener('touchmove', e => {
    if (!active || e.touches.length !== 1) return
    const t = e.touches[0]
    const dx = lastX - t.clientX
    const dy = lastY - t.clientY
    if (!moved && Math.abs(dy) < 5 && Math.abs(dx) < 5) return
    moved = true
    e.preventDefault()
    const now = performance.now()
    const dt = Math.max(1, now - lastT)
    velY = dy / dt
    lastX = t.clientX
    lastY = t.clientY
    lastT = now
    surface.dispatchEvent(new WheelEvent('wheel', {
      deltaX: dx,
      deltaY: dy,
      deltaMode: 0,
      clientX: t.clientX,
      clientY: t.clientY,
      bubbles: true,
      cancelable: true,
    }))
  }, { passive: false })

  surface.addEventListener('touchend', () => {
    if (!active || !moved) { active = false; return }
    active = false
    let v = velY * 16
    if (Math.abs(v) < 0.8) return
    const step = () => {
      v *= 0.92
      if (Math.abs(v) < 0.4) { glideRaf = 0; return }
      surface.dispatchEvent(new WheelEvent('wheel', {
        deltaX: 0,
        deltaY: v,
        deltaMode: 0,
        clientX: lastX,
        clientY: lastY,
        bubbles: true,
        cancelable: true,
      }))
      glideRaf = requestAnimationFrame(step)
    }
    glideRaf = requestAnimationFrame(step)
  }, { passive: true })
}

let fabRaf = 0
function updateFabVisibility() {
  const fab = document.getElementById('bb-ai-fab')
  if (!fab) return
  if (window.innerWidth >= 600) {
    fab.style.display = 'inline-flex'
    return
  }
  const mobileSidebarOpen = !!document.querySelector('#access button[aria-label^="Personal"]')
  fab.style.display = mobileSidebarOpen ? 'none' : 'inline-flex'
}

function scheduleFabUpdate() {
  if (fabRaf) return
  fabRaf = requestAnimationFrame(() => {
    fabRaf = 0
    updateFabVisibility()
  })
}

window.addEventListener('DOMContentLoaded', () => {
  const fab = document.getElementById('bb-ai-fab')
  if (fab) fab.onclick = () => openConnectModal()
  syncWasmActive()
  updateFabVisibility()
  const surface = document.getElementById('surface')
  if (surface) attachMobileTouchScroll(surface)
  const access = document.getElementById('access')
  if (access) {
    new MutationObserver(scheduleFabUpdate).observe(access, { childList: true })
  }
  window.addEventListener('resize', scheduleFabUpdate)
  window.addEventListener('pointerup', () => { schedulePersistDb(); setTimeout(scheduleFabUpdate, 80) }, true)
  window.addEventListener('keyup', () => schedulePersistDb(), true)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistDbNow() })
  window.addEventListener('pagehide', persistDbNow)
})

window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('bb-connect-modal')) {
    closeConnectModal()
  }
})
