// Stateless Cloudflare Pages Function — CORS relay for ChatGPT / Claude OAuth inference (stores nothing).
export async function onRequestPost({ request }) {
  try {
    const auth = request.headers.get('Authorization') || ''
    if (!auth.startsWith('Bearer ')) {
      return Response.json({ error: 'Missing Authorization header' }, { status: 401 })
    }
    const { provider, model, system, prompt } = await request.json()
    if (!prompt) {
      return Response.json({ error: 'Missing prompt' }, { status: 400 })
    }

    if (provider === 'claude') {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: auth,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'oauth-2025-04-20',
        },
        body: JSON.stringify({
          model: model || 'claude-sonnet-4-20250514',
          max_tokens: 1024,
          system: system || 'You are a helpful assistant.',
          messages: [{ role: 'user', content: prompt }],
        }),
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        return Response.json({ error: data?.error?.message || `Claude HTTP ${resp.status}` }, { status: resp.status })
      }
      const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n')
      return Response.json({ text })
    }

    if (provider === 'chatgpt') {
      const resp = await fetch('https://chatgpt.com/backend-api/codex/responses', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: auth,
        },
        body: JSON.stringify({
          model: model || 'gpt-5.4',
          instructions: system || 'You are a helpful assistant.',
          input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
          stream: false,
          store: false,
        }),
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        return Response.json({ error: data?.error?.message || data?.detail || `ChatGPT HTTP ${resp.status}` }, { status: resp.status })
      }
      const out = (data.output || [])
        .flatMap(item => item.content || [])
        .filter(c => c.type === 'output_text' && c.text)
        .map(c => c.text)
        .join('\n')
      return Response.json({ text: out || data.output_text || '(empty response)' })
    }

    return Response.json({ error: 'Unsupported provider' }, { status: 400 })
  } catch (err) {
    return Response.json({ error: err?.message || 'LLM relay failed' }, { status: 500 })
  }
}
