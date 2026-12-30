// Blood Bot Web — BYOK (OpenRouter / OpenAI / Anthropic) + ChatGPT/Claude OAuth bridge
// + IndexedDB persistence for the in-browser SQLite database.
// Keys, OAuth tokens & SQLite data stay strictly in the visitor's own browser.

// Work around iOS/WebKit WebGPU->2D drawImage compositing bug that blanks #labels text.
const isAppleWebKit = (/AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|OPR/.test(navigator.userAgent)) || /iPad|iPhone|iPod/.test(navigator.userAgent)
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

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return }
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => { req.result.createObjectStore(IDB_STORE) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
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
  saveDbTimer = setTimeout(persistDbNow, 450)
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
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userText },
          ],
        }),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `OpenRouter HTTP ${r.status}`)
      reply = data.choices?.[0]?.message?.content || '(empty response)'
    } else if (cfg.provider === 'openai') {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userText },
          ],
        }),
      })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error?.message || `OpenAI HTTP ${r.status}`)
      reply = data.choices?.[0]?.message?.content || '(empty response)'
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

// Watch for user sends when an LLM provider is connected
function maybeTriggerLLM() {
  if (!loadConfig()) return
  const inp = document.querySelector('#access input[aria-label^="Message "]')
  if (!inp) return
  const text = inp.value.trim()
  if (!text) return
  const botName = (inp.getAttribute('aria-label') || 'Message Assistant').replace(/^Message\s+/, '')
  setTimeout(() => callLLM(botName, text), 40)
}

window.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && e.target?.matches?.('#access input[aria-label^="Message "]')) {
    maybeTriggerLLM()
  }
}, true)

window.addEventListener('pointerdown', e => {
  const sendBtn = document.querySelector('#access button[aria-label="Send"]')
  if (sendBtn) {
    const r = sendBtn.getBoundingClientRect()
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      maybeTriggerLLM()
    }
  }
  const modelsBtn = document.querySelector('#access button[aria-label^="Rail: Models"]')
  if (modelsBtn) {
    const r = modelsBtn.getBoundingClientRect()
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      e.preventDefault()
      e.stopPropagation()
      openConnectModal()
    }
  }
}, true)

function isLightMode() {
  return !document.getElementById('surface')?.classList.contains('dark')
}

function closeConnectModal() {
  if (chatgptPollTimer) { clearInterval(chatgptPollTimer); chatgptPollTimer = null }
  document.getElementById('bb-connect-modal')?.remove()
}

function openConnectModal() {
  closeConnectModal()
  const light = isLightMode()
  const cfg = loadConfig()
  const relay = getRelayBase()
  const wrap = document.createElement('div')
  wrap.id = 'bb-connect-modal'
  wrap.className = light ? 'bb-modal-shade bb-light' : 'bb-modal-shade'
  wrap.innerHTML = `
    <div class="bb-modal-card" role="dialog" aria-modal="true" aria-label="Connect AI">
      <div class="bb-modal-head">
        <h2>Connect AI</h2>
        <button class="bb-x" id="bb-close" aria-label="Close">×</button>
      </div>
      <p class="bb-sub">Keys and tokens stay in your browser. Nothing is stored on any server.</p>
      ${cfg ? `
        <div class="bb-connected">
          <span>Connected: <strong>${cfg.provider}</strong> (${cfg.model || DEFAULT_MODELS[cfg.provider]})</span>
          <button class="bb-btn bb-secondary" id="bb-disconnect">Disconnect</button>
        </div>
      ` : ''}
      ${relay ? `
        <div class="bb-oauth-row">
          <button class="bb-btn bb-secondary" id="bb-chatgpt">Sign in with ChatGPT</button>
          <button class="bb-btn bb-secondary" id="bb-claude">Sign in with Claude</button>
        </div>
        <div id="bb-oauth-panel" class="bb-oauth-panel" hidden></div>
        <div class="bb-divider"><span>or use an API key</span></div>
      ` : ''}
      <label class="bb-label">Provider
        <select id="bb-provider" class="bb-input">
          <option value="openrouter" ${cfg?.provider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
          <option value="openai" ${cfg?.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
          <option value="anthropic" ${cfg?.provider === 'anthropic' ? 'selected' : ''}>Anthropic</option>
        </select>
      </label>
      <label class="bb-label">API Key
        <input id="bb-key" type="password" class="bb-input" placeholder="sk-or-... / sk-... / sk-ant-..." value="${cfg && ['openrouter', 'openai', 'anthropic'].includes(cfg.provider) ? cfg.token : ''}" />
      </label>
      <label class="bb-label">Model
        <input id="bb-model" type="text" class="bb-input" value="${cfg?.model || DEFAULT_MODELS[cfg?.provider || 'openrouter']}" />
      </label>
      <div id="bb-err" class="bb-err" hidden></div>
      <div class="bb-foot">
        <button class="bb-btn bb-secondary" id="bb-cancel">Cancel</button>
        <button class="bb-btn bb-primary" id="bb-save">Save</button>
      </div>
    </div>
  `
  wrap.addEventListener('click', e => { if (e.target === wrap) closeConnectModal() })
  document.body.appendChild(wrap)

  const provEl = document.getElementById('bb-provider')
  const modelEl = document.getElementById('bb-model')
  const keyEl = document.getElementById('bb-key')
  const errEl = document.getElementById('bb-err')
  const oauthPanel = document.getElementById('bb-oauth-panel')
  const showErr = msg => { errEl.textContent = msg; errEl.hidden = !msg }

  provEl.addEventListener('change', () => {
    modelEl.value = DEFAULT_MODELS[provEl.value] || ''
  })

  document.getElementById('bb-close').onclick = closeConnectModal
  document.getElementById('bb-cancel').onclick = closeConnectModal

  const disc = document.getElementById('bb-disconnect')
  if (disc) {
    disc.onclick = () => {
      saveConfig(null)
      closeConnectModal()
    }
  }

  document.getElementById('bb-save').onclick = () => {
    const token = keyEl.value.trim()
    if (!token) { showErr('Enter an API key.'); return }
    saveConfig({ provider: provEl.value, token, model: modelEl.value.trim() || DEFAULT_MODELS[provEl.value] })
    closeConnectModal()
  }

  // Sign in with ChatGPT (device code flow via optional stateless relay)
  const chatgptBtn = document.getElementById('bb-chatgpt')
  if (chatgptBtn) chatgptBtn.onclick = async () => {
    showErr('')
    oauthPanel.hidden = false
    oauthPanel.innerHTML = '<span>Starting ChatGPT sign-in…</span>'
    try {
      const r = await fetch(`${relay}/api/oauth/chatgpt/start`, { method: 'POST' })
      const data = await r.json()
      if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`)
      oauthPanel.innerHTML = `
        <div class="bb-code-box">
          <span>Enter code on OpenAI:</span>
          <strong class="bb-user-code">${data.user_code}</strong>
          <a href="${data.verification_uri}" target="_blank" rel="noopener noreferrer" class="bb-btn bb-primary">Open OpenAI Sign-In</a>
          <span class="bb-muted">Waiting for approval…</span>
        </div>
      `
      const interval = Math.max(3000, (data.interval || 5) * 1000)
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

  // Sign in with Claude (PKCE code-page flow via optional stateless relay)
  const claudeBtn = document.getElementById('bb-claude')
  if (claudeBtn) claudeBtn.onclick = async () => {
    showErr('')
    const verifier = randomVerifier()
    const challenge = await sha256Base64Url(verifier)
    claudePkce = { verifier, state: verifier }
    const params = new URLSearchParams({
      code: 'true',
      client_id: CLAUDE_CLIENT_ID,
      response_type: 'code',
      redirect_uri: CLAUDE_REDIRECT_URI,
      scope: CLAUDE_SCOPES,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: verifier,
    })
    const url = `https://claude.ai/oauth/authorize?${params}`
    window.open(url, '_blank', 'noopener,noreferrer')
    oauthPanel.hidden = false
    oauthPanel.innerHTML = `
      <div class="bb-code-box">
        <span>Paste the code shown by Claude:</span>
        <input id="bb-claude-code" class="bb-input" placeholder="code#state" />
        <button class="bb-btn bb-primary" id="bb-claude-submit">Finish Claude Sign-In</button>
      </div>
    `
    document.getElementById('bb-claude-submit').onclick = async () => {
      const raw = document.getElementById('bb-claude-code').value.trim()
      if (!raw) { showErr('Paste the authorization code from Claude.'); return }
      const [code, st] = raw.split('#')
      try {
        const r = await fetch(`${relay}/api/oauth/claude/exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: code.trim(), state: (st || claudePkce.state).trim(), verifier: claudePkce.verifier }),
        })
        const data = await r.json()
        if (!r.ok || !data.access_token) throw new Error(data?.error || `HTTP ${r.status}`)
        saveConfig({ provider: 'claude', token: data.access_token, refresh: data.refresh_token || '', model: DEFAULT_MODELS.claude })
        closeConnectModal()
      } catch (err) {
        showErr(err?.message || 'Claude token exchange failed.')
      }
    }
  }
}

function updateFabVisibility() {
  const fab = document.getElementById('bb-ai-fab')
  if (!fab) return
  const mobileSidebarOpen = window.innerWidth < 600 && !!document.querySelector('#access button[aria-label^="Personal"]')
  fab.style.display = mobileSidebarOpen ? 'none' : 'inline-flex'
}

window.addEventListener('DOMContentLoaded', () => {
  const fab = document.getElementById('bb-ai-fab')
  if (fab) fab.onclick = () => openConnectModal()
  syncWasmActive()
  updateFabVisibility()
  const surface = document.getElementById('surface')
  if (surface) {
    new MutationObserver(updateFabVisibility).observe(surface, { childList: true, subtree: true, attributes: true })
  }
  window.addEventListener('resize', updateFabVisibility)
  window.addEventListener('pointerup', () => { schedulePersistDb(); setTimeout(updateFabVisibility, 80) }, true)
  window.addEventListener('keyup', () => schedulePersistDb(), true)
})

window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('bb-connect-modal')) {
    closeConnectModal()
  }
})
