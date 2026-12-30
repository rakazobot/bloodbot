# blood-api — Pure Blood Backend for BloodBot / Rakazo

A single-binary native backend written in [Blood](https://blood-lang.org/) (`0.0.28`) implementing the Rakazo HTTP, Auth, SSE, and RPC interface.

## Modes

### 1. Fully Local Mode (Embedded `bsqlite`, Zero External Dependencies)

Runs as a single **~11 MiB** native binary using Blood's pure-Blood SQLite 3 engine (`sql.sqlite` / `bsqlite`). No Node.js, no Docker, no external PostgreSQL server required.

```sh
cd apps/blood-api
blood build -o build/blood-api

# Start locally with seeded demo workspace (demo@example.test / demo-password-1234)
./build/blood-api --demo --port 3100 --db ./bloodbot.db

# Or completely in-memory (discarded on exit)
./build/blood-api --demo --port 3100 --memory
```

Connect BloodBot to it:

```sh
BLOOD_BOT_PORT=3100 BLOOD_BOT_ASSETS="apps/blood-bot/build/Blood Bot.app/Contents/Resources" \
  "apps/blood-bot/build/Blood Bot.app/Contents/MacOS/BloodBot"
```

### 2. Server Mode (PostgreSQL via `pkg/pg`)

Runs against standard PostgreSQL using Blood's pure-Blood `sql.pg` driver, binding `0.0.0.0` with configurable auth and LLM provider keys:

```sh
DATABASE_URL="postgres://user:pass@host:5432/rakazo" \
OPENROUTER_API_KEY="sk-or-..." \
PORT=3100 \
./build/blood-api --server --host 0.0.0.0 --port 3100
```

## CLI Flags & Environment Variables

| Flag | Env Var | Default | Description |
| --- | --- | --- | --- |
| `--local` / `--server` | `BLOOD_API_MODE` | `local` | Local loopback or server (`0.0.0.0`) mode |
| `--host <ip>` | `API_HOST` | `127.0.0.1` | Bind IPv4 address (`127.0.0.1` or `0.0.0.0`) |
| `--port <port>` | `PORT` | `3100` | Listen port |
| `--db <path\|url\|memory>` | `DATABASE_URL` / `BLOOD_API_DB` | `bloodbot.db` | SQLite path, `memory`, or `postgres://...` URL |
| `--demo` | — | off | Seed `demo@example.test` / `demo-password-1234` + sample workspace |
| `--no-register` | — | off | Disable open account registration |
| `--phone-pairing` | — | off | Advertise phone pairing capability |
| — | `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | unset | Enable real LLM replies via `http.Client` (falls back to offline local responder when unset) |
| — | `LLM_BASE_URL` / `LLM_MODEL` | auto | Override OpenAI-compatible endpoint or model ID |

## Testing

```sh
cd apps/blood-api
blood check
blood test
```
