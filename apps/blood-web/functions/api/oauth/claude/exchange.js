// Stateless Cloudflare Pages Function — relays Anthropic PKCE code exchange (stores nothing).
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token'
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback'

export async function onRequestPost({ request }) {
  try {
    const { code, state, verifier } = await request.json()
    if (!code || !verifier) {
      return Response.json({ error: 'Missing code or verifier.' }, { status: 400 })
    }
    const resp = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code,
        state: state || verifier,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      }),
    })
    const body = await resp.json().catch(() => ({}))
    if (!resp.ok) {
      return Response.json({ error: body?.error_description || body?.error || `HTTP ${resp.status}` }, { status: resp.status })
    }
    return Response.json({
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_in: body.expires_in,
    })
  } catch (err) {
    return Response.json({ error: err?.message || 'Exchange failed' }, { status: 500 })
  }
}
