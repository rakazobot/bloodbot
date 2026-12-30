// Stateless Cloudflare Pages Function — polls OpenAI Codex device-code status & exchanges token (stores nothing).
const DEVICE_TOKEN_URL = 'https://auth.openai.com/api/accounts/deviceauth/token'
const TOKEN_URL = 'https://auth.openai.com/oauth/token'
const REDIRECT_URI = 'https://auth.openai.com/deviceauth/callback'
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'

export async function onRequestPost({ request }) {
  try {
    const { device_auth_id, user_code } = await request.json()
    if (!device_auth_id || !user_code) {
      return Response.json({ status: 'error', error: 'Missing device_auth_id or user_code' }, { status: 400 })
    }
    const pollResp = await fetch(DEVICE_TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ device_auth_id, user_code }),
    })
    if (pollResp.status === 403 || pollResp.status === 404) {
      return Response.json({ status: 'pending' })
    }
    const pollBody = await pollResp.json().catch(() => ({}))
    if (!pollResp.ok) {
      const code = pollBody?.error?.code || pollBody?.error
      if (code === 'authorization_pending' || code === 'slow_down') {
        return Response.json({ status: 'pending' })
      }
      return Response.json({ status: 'error', error: pollBody?.error?.message || `Poll HTTP ${pollResp.status}` })
    }
    if (!pollBody.authorization_code || !pollBody.code_verifier) {
      return Response.json({ status: 'pending' })
    }
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code: pollBody.authorization_code,
      code_verifier: pollBody.code_verifier,
      redirect_uri: REDIRECT_URI,
    })
    const tokResp = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    const tokBody = await tokResp.json().catch(() => ({}))
    if (!tokResp.ok || !tokBody.access_token) {
      return Response.json({ status: 'error', error: tokBody?.error_description || `Token HTTP ${tokResp.status}` })
    }
    return Response.json({
      status: 'complete',
      access_token: tokBody.access_token,
      refresh_token: tokBody.refresh_token,
      expires_in: tokBody.expires_in,
    })
  } catch (err) {
    return Response.json({ status: 'error', error: err?.message || 'Poll failed' }, { status: 500 })
  }
}
