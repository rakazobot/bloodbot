import { onRequestPost as __api_oauth_chatgpt_poll_js_onRequestPost } from "/Users/elie/Projects/rakazo/bloodbot/apps/blood-web/functions/api/oauth/chatgpt/poll.js"
import { onRequestPost as __api_oauth_chatgpt_start_js_onRequestPost } from "/Users/elie/Projects/rakazo/bloodbot/apps/blood-web/functions/api/oauth/chatgpt/start.js"
import { onRequestPost as __api_oauth_claude_exchange_js_onRequestPost } from "/Users/elie/Projects/rakazo/bloodbot/apps/blood-web/functions/api/oauth/claude/exchange.js"
import { onRequestPost as __api_llm_js_onRequestPost } from "/Users/elie/Projects/rakazo/bloodbot/apps/blood-web/functions/api/llm.js"

export const routes = [
    {
      routePath: "/api/oauth/chatgpt/poll",
      mountPath: "/api/oauth/chatgpt",
      method: "POST",
      middlewares: [],
      modules: [__api_oauth_chatgpt_poll_js_onRequestPost],
    },
  {
      routePath: "/api/oauth/chatgpt/start",
      mountPath: "/api/oauth/chatgpt",
      method: "POST",
      middlewares: [],
      modules: [__api_oauth_chatgpt_start_js_onRequestPost],
    },
  {
      routePath: "/api/oauth/claude/exchange",
      mountPath: "/api/oauth/claude",
      method: "POST",
      middlewares: [],
      modules: [__api_oauth_claude_exchange_js_onRequestPost],
    },
  {
      routePath: "/api/llm",
      mountPath: "/api",
      method: "POST",
      middlewares: [],
      modules: [__api_llm_js_onRequestPost],
    },
  ]