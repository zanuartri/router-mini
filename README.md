# router-mini

A small, local, OpenAI-compatible router for a handful of providers. It keeps every
provider key and client key in one place, exposes a single `/v1` endpoint, and adds
ordered fallback ("combos") plus a password-protected dashboard.

It is an independent rewiring of ideas from [9router](https://github.com/decolua/9router)
(MIT). Runtime is plain Node: `node:http` and `node:sqlite`, no dependencies, no build step.

![router-mini dashboard showing the live route map and recent activity](docs/dashboard.png)

## Requirements

- Node.js 22.13 or newer (24.x recommended). `node:sqlite` must be available without a flag.
- Windows, macOS or Linux. The server only listens on loopback.

## Install and start

No dependencies, so no `npm install` step is needed.

```sh
git clone <this-repo> router-mini
cd router-mini
npm start
```

The server prints its URL and data directory:

```text
router-mini listening on http://127.0.0.1:20129
data dir: C:\Users\<you>\AppData\Local\router-mini
dashboard: http://127.0.0.1:20129/dashboard
```

Open <http://127.0.0.1:20129/dashboard> and sign in with the default password `1234`.

## Data, keys and providers

The SQLite database and all secrets live outside the repository, in
`%LOCALAPPDATA%\router-mini` on Windows and `~/router-mini` elsewhere.
Set `ROUTER_MINI_DATA_DIR` to move it. Set `ROUTER_MINI_PORT` to change the listen port (default `20129`; invalid values are rejected).

Provider API keys can be added from the **Providers** page, or from a single-line file
(the key is never accepted as a command-line argument):

```sh
node src/cli.js providers add deepseek --key-file path/to/deepseek-key
node src/cli.js providers add openrouter --key-file path/to/openrouter-key
node src/cli.js providers remove deepseek
```

Accepted provider ids: `commandcode`, `opencode-go`, `deepseek`, `openrouter`, `chatgpt` (OAuth; added from the Providers page only).

### Multiple accounts per provider

A provider can hold several API keys, each with a label. Accounts are tried in creation
order (the Providers table is headed "Accounts, tried in this order"): the first
available account serves the request, and only a quota/auth failure moves it to the
next account. To use one specific account, pin it in the model id with `@label`,
e.g. `cmc/deepseek/deepseek-v4-flash@cmc2`; a pinned account is the only one tried and
an unknown label is an error. When all accounts are exhausted, normal combo fallback
takes over.

Cooldowns are partial: 429/402/403 park that model on that account, while 401 parks the
whole account. 429/402 last 10 minutes, 401/403 last 60 minutes. API-key cooldowns live
only in memory and disappear on restart. With a single configured account, account cooldown is
skipped and the error goes straight to combo fallback. ChatGPT 429 `usage_limit_reached`
is different: the full `resets_at` / `resets_in_seconds` / retry-after reset is used (normally
about five hours), and the parked account/model is persisted so the dashboard can show the
remaining limit after a restart.

Model ids keep the 9router aliases:

| Prefix | Provider |
| --- | --- |
| `cmc/` | Command Code |
| `ocg/` | OpenCode Go |
| `ds/` | DeepSeek |
| `or/` or `openrouter/` | OpenRouter |
| `cg/` or `chatgpt/` | ChatGPT (OAuth / Codex backend) |

Example: `cmc/deepseek/deepseek-v4-flash`, `ocg/glm-5.3`, `ds/deepseek-chat`,
`cg/gpt-6-luna`. To pin one ChatGPT account, use `cg/gpt-6-luna@label`.

### ChatGPT OAuth (Codex subscription)

ChatGPT is opt-in: nothing is enabled until you open **Providers → ChatGPT → Connect ChatGPT**
and complete the browser login. router-mini runs its own Codex-style PKCE (S256) flow, using the
public Codex client id `app_EMoamEEZ73f0CkXaXp7hrann`,
`scope=openid profile email offline_access api.connectors.read api.connectors.invoke`,
and the registered loopback callback `http://localhost:1455/auth/callback`; the listener binds
both IPv4 and IPv6 so `localhost` resolves either way.
The browser is opened automatically; set `ROUTER_MINI_CHATGPT_OPEN_BROWSER=0` to copy the URL
manually instead. `ROUTER_MINI_CHATGPT_CALLBACK_PORT` changes the callback port (0 asks the OS
for a free port). Do not point two OAuth clients at the same ChatGPT account: refresh-token
rotation can invalidate both sessions.

Each account is stored as a labelled provider row. The email and `ChatGPT-Account-ID` come from
the id token and are used for account selection and multi-account routing. Tokens are encrypted
with AES-256-GCM using a key derived from router-mini's local session secret; the SQLite file,
WAL and SHM files are restricted to the current user (on Windows via `icacls /inheritance:r`,
elsewhere `chmod 0600`). The database directory is created `0700`. This protects against casual
local reads, but the key lives in the same database, so it is not a substitute for OS-level disk
or account security. Token values are never logged or shown in the dashboard.

Access-token refresh is single-flight per account and writes rotated access, refresh and id
tokens in one row update. If OpenAI rejects the refresh token, the account is disabled and
shown as **Reconnect** in the Providers table. A 429 `usage_limit_reached` parks only the
affected account/model until the upstream reset time (about five hours); a combo moves to its
next seat immediately, and the dashboard shows the remaining limit in minutes.

After an account is connected, a pinned one-request check is available without printing tokens:
`set ROUTER_MINI_API_KEY=<router-api-key>` then `npm run chatgpt:smoke` (add `ROUTER_MINI_PORT` if the
router is not on 20129). It sends one short `cg/gpt-6-luna` request and prints only status, model and
usage counts.

This provider talks to OpenAI's private Codex backend (`https://chatgpt.com/backend-api/codex/responses`)
with a public Codex client id. Those endpoints, headers, models and client id can change or be
blocked by OpenAI policy without notice; the static model list (`gpt-6-luna` and known backend
models) can be extended in Models. Configure alternate URLs only with the environment variables
`ROUTER_MINI_CHATGPT_AUTHORIZE_URL`, `ROUTER_MINI_CHATGPT_TOKEN_URL`,
`ROUTER_MINI_CHATGPT_RESPONSES_URL`, `ROUTER_MINI_CHATGPT_USAGE_URL` and
`ROUTER_MINI_CHATGPT_MODELS_URL`.

A ChatGPT stream that errors or produces no text or tool call within 120 s falls back to the next seat
(`ROUTER_MINI_CHATGPT_FIRST_CONTENT_TIMEOUT_MS` changes the limit).

### Importing from 9router (optional)

`npm run import` reads `%APPDATA%\9router\db\data.sqlite` read-only and copies Command Code
and OpenCode Go connections, API keys and compatible combos. Use another database path or
replace existing entries with:

```sh
npm run import -- --db /path/to/data.sqlite
npm run import -- --force
```

## Combos and fallback

A combo is a bare model name (no `/`) that maps to an ordered list of `provider/model`
seats. Requests try each seat in order; an error, quota failure or unsupported model
moves to the next seat. Create and reorder combos on the **Combo** page, for example:

```text
utama
cmc/deepseek/deepseek-v4-flash
ocg/deepseek-v4-flash
ds/deepseek-chat
```

Then send `"model": "utama"`. Combos can mix providers; each attempt is logged separately
in Usage.

## Dashboard

- Default password: `1234`. Change it with `node src/cli.js password`, which reads the new
  password from stdin, stores a salted scrypt hash and does not echo it.
- The dashboard and API are loopback-only: the server binds `127.0.0.1`, rejects any
  non-loopback `Host` header, and rejects cross-origin writes and dashboard reads.
- Pages: Dashboard (live route map over SSE), Playground, Providers (keys, quotas), Usage,
  Combo, API key. Sessions use an HttpOnly, SameSite=Strict cookie valid for 7 days.
- Providers: add or remove labelled accounts; tick models to enable them (only enabled
  models appear in the Combo picker); add a model by id with an optional name. **Test key** runs that account's quota/balance check. **Test** beside a model
  sends one short real chat request (a few tokens of credit), optionally through a chosen
  account; one test runs per provider at a time.
- Playground sends one prompt as the signed-in dashboard user, so no API key is pasted. Pick
  a model or combo (first combo, else first enabled model), optionally set reasoning
  effort, and read the streamed answer with the provider that answered, whether fallback
  happened, latency and tokens.
- Balance and quota checks can be switched off, and their fetch period is configurable on
  the Providers page (default 60 seconds, minimum 15). Results are cached for that period,
  so page loads do not call provider APIs again; **Check quota** bypasses the cache.

## Create a client key

```sh
node src/cli.js keys create --name laptop
node src/cli.js keys list
```

The full key is printed once; only a prefix and its SHA-256 hash are stored. All `/v1`
calls need `Authorization: Bearer <key>` or `x-api-key: <key>`. The dashboard password
does not work on `/v1`.

Smoke test:

```sh
curl -H "Authorization: Bearer <key>" http://127.0.0.1:20129/v1/models
```

## Connect a client

Any OpenAI-compatible client works with base URL `http://127.0.0.1:20129/v1` and a key
created above.

**pi** (`~/.pi/agent/models.json`) — provider with `"api": "openai-completions"` and the
router model id:

```json
{
  "providers": {
    "router-mini": {
      "baseUrl": "http://127.0.0.1:20129/v1",
      "api": "openai-completions",
      "apiKey": "sk-rm-...",
      "models": [{ "id": "cmc/deepseek/deepseek-v4-flash", "name": "DeepSeek V4 Flash", "reasoning": true, "input": ["text"], "contextWindow": 200000, "maxTokens": 64000 }]
    }
  }
}
```

Reasoning level: `pi --thinking low|medium|high`.

**omp** (`~/.omp/agent/models.yml`) — same provider shape in YAML:

```yaml
providers:
  router-mini:
    baseUrl: http://127.0.0.1:20129/v1
    api: openai-completions
    apiKey: sk-rm-...
    models:
      - id: cmc/deepseek/deepseek-v4-flash
        name: DeepSeek V4 Flash
        reasoning: true
        input: ["text"]
        contextWindow: 200000
        maxTokens: 64000
        supportsTools: true
```

Select with `--model router-mini/<model>`; reasoning levels use the
`router-mini/<model>:low|medium|high` form.

**opencode 2** (`~/.config/opencode/opencode.json`) — use the OpenAI-compatible package;
`baseURL` must end in `/v1`:

```json
{
  "model": "router-mini/utama",
  "providers": {
    "router-mini": {
      "name": "router-mini",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:20129/v1", "apiKey": "sk-rm-..." },
      "models": {
        "utama": {
          "name": "utama",
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "limit": { "context": 200000, "output": 32000 },
          "variants": [
            { "id": "low", "body": { "reasoning_effort": "low" } },
            { "id": "medium", "body": { "reasoning_effort": "medium" } },
            { "id": "high", "body": { "reasoning_effort": "high" } }
          ]
        }
      }
    }
  }
}
```
The example routes to a combo named `utama`; replace it with any routed model id.

Reasoning effort is forwarded only when the client sends `reasoning_effort` in the request
body (Command Code translation and pass-through providers both keep it).

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/chat/completions` | OpenAI chat, streaming and non-streaming, tools |
| `GET /v1/models` | Configured providers, models and combos |
| `POST /v1/embeddings` | OpenRouter embeddings |
| `GET /dashboard` | Dashboard (password session) |

Command Code is translated to its `/alpha/generate` NDJSON protocol; OpenCode Go,
DeepSeek and OpenRouter are passed through as OpenAI chat. Quotas come from each
provider's own usage or balance endpoint.

## Autostart on Windows

1. Press `Win+R`, run `shell:startup`, and put a shortcut in the folder that opens.
2. Point the shortcut at `cmd.exe` with arguments
   `/c cd /d C:\path\to\router-mini && npm start`.
3. Set the shortcut to **Run: Minimized** if you do not want a console window.

The server keeps running until that window is closed or the process is stopped.

## Security notes

- Do not expose port 20129 through a proxy, tunnel or port forward. There is no TLS,
  and loopback-only checks are not a substitute for network access control.
- Change the dashboard password before first use. `1234` is a well-known default.
- API-provider keys are stored in plaintext in the local SQLite database; ChatGPT OAuth
  tokens are encrypted at rest with a locally derived key and both are protected by file ACLs.
  Client keys are stored as SHA-256 hashes. Protect the data directory and never commit it.
- Request/response content is not logged. Usage rows contain provider, model, status,
  token counts and upstream error text. The SSE route map carries no prompts or keys.
- Traffic to providers goes directly from this machine and is visible to each provider.

## Test

```sh
npm test
```

Tests use local fake upstream servers and a temporary data directory; they cover translation,
streaming, tools, combos and fallback, embeddings, auth, dashboard origin checks, playground
streaming, quota caching, and the ChatGPT flow (PKCE/state, token rotation, five-hour reset,
multi-account failover, Responses→chat.completions) without real OAuth or network calls.

## License

MIT. See [LICENSE](LICENSE).
