**Language / Dil:** [Türkçe](README.md) | **English** (this page)

# Uzman Master MCP

The original documentation is in Turkish; this is the English translation. The application UI, installer messages, and some sample commands still use Turkish labels.

A domain-specific, plug-and-play **MCP aggregator gateway**. Each specialty runs in its own process, on its own port, and with its own token; it does not reveal how many sub-MCPs sit behind it. A single `master_analyze` call gathers all sources in parallel, normalizes them, extracts cross-source contradictions, anomalies, staleness, and single-source opportunities, and returns a verified report. A built-in **Web Control Panel** is provided for configuration and monitoring.

```mermaid
flowchart LR
  AI["Client AI<br/>Capy · Claude · local agent"] -->|"single MCP gateway<br/>/mcp"| M["Uzman Master MCP<br/>profile: futbol · port 7801"]
  UI["Web Control Panel<br/>/"] -.->|"settings · status · live log"| M
  M --> N["Normalization"]
  N --> X["Cross-check engine"]
  X --> R["Clean report"]
  M --- S1["Sub-MCP · Alpha Bahis"]
  M --- S2["Sub-MCP · Beta Exchange"]
  M --- S3["Sub-MCP · Form Endeksi"]
  M --- S4["Sub-MCP · ..."]
```

## Three principles, three counterparts

| Goal | How it is met |
| --- | --- |
| Topic-based isolation | Each profile is a separate process: `data/profiles/<name>.json`, its own port, token, and tool set. The football profile never sees the finance profile's context. |
| System-independent black box | **5 clean tools** are exposed; whichever client connects, the MCP protocol is the same. The number, names, and transport types of sub-sources are none of the client's concern. |
| Management without writing code | From the panel you can add or remove sources, enter API keys, pick the target tool, set port/token/CORS, see green/red status, and run an analysis. |

## Quick start

```bash
./install.sh                       # node version + dependencies + first profile
npm start -- --profile default     # start the default profile
npm run new-profile -- futbol --domain "futbol bahis analizi" --demo
npm start -- --profile futbol
```

The installer prints the panel address together with its token (the labels below are what the app actually prints, in Turkish):

```
Kontrol paneli: http://localhost:7801/?token=mcp_...
Streamable   : http://localhost:7801/mcp
SSE          : http://localhost:7801/sse
Yerel ağ     : http://192.168.1.99:7801/mcp
```

A profile created with `--demo` comes with three sample sub-MCPs (they intentionally contain conflicting odds, so you can see what the engine catches). Delete them from the panel in a real setup.

## Connecting a client

The panel's **Ağ & Erişim** (Network & Access) tab lists every address and the token in a copy-ready form. On the client side you only need the address plus `Authorization: Bearer <token>`.

Claude Code / CLI:

```bash
claude mcp add --transport http uzman-futbol http://192.168.1.99:7801/mcp \
  --header "Authorization: Bearer mcp_..."
```

JSON-based clients (those that support remote HTTP):

```json
{
  "mcpServers": {
    "uzman-futbol": {
      "url": "http://192.168.1.99:7801/mcp",
      "headers": { "Authorization": "Bearer mcp_..." }
    }
  }
}
```

A bridge for older clients that only speak `stdio`:

```json
{
  "mcpServers": {
    "uzman-futbol": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://192.168.1.99:7801/mcp",
               "--header", "Authorization: Bearer mcp_..."]
    }
  }
}
```

Legacy SSE clients can use `http://<host>:7801/sse?token=...`.

## Exposed tools

| Tool | What it does |
| --- | --- |
| `master_analyze` | Main entry point. Parallel collection → normalization → cross-check → final report (markdown or JSON). Parameters: `query`, `sources`, `fields`, `tolerance`, `limit`, `format`, `language`, `synthesize`. |
| `master_collect` | Normalized records without a cross-check. Useful for schema discovery and debugging. |
| `master_call` | Calls a single tool on a single sub-source directly. Escape hatch. |
| `master_sources` | Live status of sources, tool lists, latency, errors. |
| `master_reconnect` | Tries to reconnect an offline source. |

Raw sub-tools are **off** by default (no tool clutter). If needed, they can be published from the panel via *Analiz motoru → Ham alt araçları da MCP'ye aç* (Analysis engine → Also expose raw sub-tools on MCP) in the form `<source>__<tool>`.

## How cross-checking works

1. **Parallel collection.** Selected sources are called concurrently (`master_collect` / `master_analyze`). For each source, the target tool and argument template are defined in the panel; the `{{query}}` placeholder passes the analysis brief to the source. If no tool is selected, the `query`/`q`/`search` field from the source's `inputSchema` is used automatically.
2. **Normalization.** Whether the payload is `structuredContent`, JSON text, or plain text: common `data`/`items`/`results`/… containers are found, records are flattened, numbers are parsed from TR/EN formats (`1.234,56` ↔ `1,234.56`, `%`, `₺`), and each record is assigned a cross-check key (`match`, `symbol`, `id`, `name`…; can be pinned from the panel via `map.keyField`).
3. **Cross-check.** Records that share a key are compared field by field:
   - **Contradiction**: on a numeric field, sources diverge beyond the tolerance (`tolerancePct`, default 2%).
   - **Anomaly**: with three or more sources, a single source deviates from the median.
   - **Staleness**: one source's timestamps are clearly older than the others (one finding per source).
   - **Single source**: records seen in only one source (coverage gap / opportunity).
   - **Consensus**: for matching fields, median/mode and agreement rate; a confidence score.
4. **Clean output.** The client does not receive raw data; it gets source status + diagnostics + findings + a table of verified values. The engine is fully deterministic: the same data produces the same report, and every finding shows which source it came from.

## Web Control Panel

- **Kaynaklar** (Sources) — per-card green/red status, latency, tool count, call/error counters. On/off toggle, test, edit, delete. The editor covers transport type (Streamable HTTP / SSE / stdio), address, headers (API key), command/arguments/environment variables, target tool, query argument, fixed JSON arguments, key field, and trust weight. **Bağlantıyı test et** (Test connection) lists the source's tools live.
- **Ağ & Erişim** (Network & Access) — module id, host/port/path settings, local + LAN + external addresses, token (show/copy/rotate), external access base URL (reverse proxy/tunnel), CORS, analysis-engine parameters.
- **Sentez** (Synthesis) — LLM layer: local/cloud provider, presets, model, key, token budget, and a connection test.
- **Analiz** (Analysis) — run an analysis from the panel and read the report with its tables and headings.
- **Canlı Log** (Live Log) — connection, call, and analysis events stream over SSE; level filter included.

The UI is a single-folder, no-build front end (`src/web/`). The token is supplied once via `?token=` and stored in the browser; every API endpoint requires `Authorization: Bearer`.

## LLM synthesis layer

The engine finds contradictions, anomalies, and staleness numerically; it does not interpret them. The synthesis layer turns those findings into a readable interpretation and appends a `Sentez (model yorumu)` (Synthesis — model commentary) section to the report. It is managed from the panel's **Sentez** tab.

| Setting | Meaning |
| --- | --- |
| Etkinleştir (Enable) | When off, the report consists only of deterministic output. |
| Konum (Location) | `yerel` (local) or `bulut` (cloud). This only affects the label and preset behaviour; both speak OpenAI-compatible HTTP. |
| Hazır ayar (Preset) | Unsloth Studio (`:8888`), Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), OpenAI, OpenRouter, Groq, Gemini, or a custom address. |
| Model adresi (Model URL) | The `…/v1` root; the path is completed as `chat/completions`. |
| Model | The model id at the provider. |
| API anahtarı (API key) | Required for cloud; stored in the profile as `0600`, masked in the panel. |
| Sıcaklık / maks. token (Temperature / max tokens) | How creative and how long the commentary is. For reasoning models, leave at least 1500. |
| Zaman aşımı (Timeout) | Upper bound for a model reply; in streaming, the time elapsed *with no new data* (default 60 s). |
| Düşünme modu (Thinking mode) | `Model kararı` (Model decides) or `Kapalı` (Off). When off, `/no_think` is added to the system prompt and `chat_template_kwargs.enable_thinking=false` is sent to local providers, so reasoning models such as qwen3 do not spend the entire budget on thinking. |

**Streaming:** While synthesis is being generated, the panel shows the model's writing live — first "Kaynaklardan veri toplanıyor" (Collecting data from sources), then "model düşünüyor · N karakter" (model is thinking · N characters), then the flowing bullet points, and finally the full report. This runs over SSE via `POST /api/analyze/stream` (`phase`, `progress`, `delta`, `done` events); MCP clients receive the same analysis in one piece through `master_analyze`. Streaming keeps the panel from locking up when the model is slow, and the timeout uses a "no new data arrived" rule.

Behaviour contract:

- The model receives **findings JSON only**: type, key, field, source values, median, deviation percentage. A raw record dump is not sent.
- The prompt forbids inventing numbers; if data is missing, the model is asked to say so. The output format is fixed: 3–6 bullets plus a one-sentence `Öneri:` (Recommendation:).
- If the model is unreachable, the report is **still produced**; an error note appears in the synthesis section, and the call returns `synthesis.ok: false`. Nothing is swallowed silently.
- On a `master_analyze` call, `synthesize: true/false` can override the profile setting for that request only.
- Reasoning models (such as qwen3) first write the output into a `reasoning` field. The layer detects this, increases the token budget, and retries once; if there is still no reply, it returns an explicit error.

When a local model is selected, the data never leaves the machine; when cloud is selected, the findings go to the provider. That decision lives in this one setting.

## Multiple specialties

```bash
npm run new-profile -- finans --port 7810 --domain "finansal veri analizi"
npm start -- --profile finans
```

Two profiles can run at the same time: `:7801` for football (`futbol`), `:7810` for finance (`finans`). Each is independent, with its own token, sources, and panel; they do not touch each other's context. Multiple clients can connect to the same profile.

## Folder layout

```
src/
  index.js            CLI: load profile, override port/token, start
  config.js           profile schema, validation, atomic save, token, masking
  gateway/
    manager.js        sub-MCP connection pool, health loop, reconnect
    mcpServer.js      the 5 tools exposed to clients
    normalize.js      extract records from arbitrary tool output
    analyze.js        collection + cross-check + report
  http/app.js         REST API, /mcp, /sse, authentication, CORS
  web/                control panel (HTML/CSS/JS, no build step)
scripts/              setup.js, new-profile.js
demo/sources/         three sample sub-MCPs (stdio)
test/smoke.js         end-to-end test: 30 checks
data/profiles/        profile files (0600, not committed to git)
```

## What is the token, and why does it exist?

Because the server listens on the LAN (`0.0.0.0`), it needs to know that every incoming request is yours. The token is the key to that door: the panel API, `/mcp`, and `/sse` endpoints all require `Authorization: Bearer <token>` (or `?token=`). Without a token, any device on the same network could read your sources, change your settings, and use your stored API keys.

In daily use you barely see it: the server issues a signed session cookie (`uzman_session`, HttpOnly + SameSite=Strict) **only to panel requests from the same machine**; the browser opens once and is not asked for the token again. When you connect from another computer, you open the panel URL with its token (`?token=…`); MCP clients send it in the header.

If you only work on one machine and do not want LAN access, start with `--host 127.0.0.1`; the service then never opens to the network. Even then, leaving the token in place is recommended: the cost is copying it once, the gain is that your sources and keys stay closed to the network.

## Security

- The panel and MCP endpoints are protected by the same token; comparison is resistant to timing attacks.
- The local session cookie is issued only to loopback requests and is an HMAC of the token; it is invalidated automatically when the token is rotated.
- Profile files are written as `0600` and updated atomically. `data/` is excluded from git.
- The panel API masks header values; a masked value is preserved when saving.
- When you open the service to the LAN (the default `0.0.0.0`), anyone you share the token with can access all of your sources. If you expose it to the internet, use a reverse proxy or tunnel that terminates TLS, and fill in **Ağ & Erişim → Dış erişim adresi** (Network & Access → External access address).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Source is red | The error text on the card; live trial with **Test**; if it is stdio, confirm the command runs with `node`. |
| `401` | Do the panel token and the client header match? If the token was rotated, update the client. |
| `0 kayıt` (0 records) | Are the source's target tool and `map.keyField` correct? Inspect the raw output with `master_collect`. |
| No findings | Tolerance may be too high; lower `tolerance` or narrow the set with `fields`. |
| Port in use | Change it with `--port`; a port change in the panel requires a restart. |
| Synthesis: "Sentez üretilemedi" (Synthesis could not be produced) | Use **Bağlantıyı test et** (Test connection) on the Sentez tab. 401/403 means the API key is invalid; generate a new one from the provider's own panel (Unsloth Studio → Settings → API Keys). |
| Synthesis is slow / times out | The local model may be running on CPU (`ollama ps` shows processor placement). Lower max tokens, pick a smaller model, or switch to a provider on GPU. |
| Synthesis returns only an "Öneri:" line | A reasoning model spent the token budget on thinking; raise max tokens to 1500 or more. |

## Tests

```bash
npm run smoke
```

This starts a real cluster of sub-MCPs and verifies profile writing, the token, automatic connection, the MCP handshake, the tool set, cross-check findings, JSON output, the panel API, SSE transport, adding/removing sources, and token rotation.

## Limits and next steps

The engine is deterministic: it finds measurable contradictions, anomalies, and coverage gaps; it does not produce free-text interpretation. If a commentary or summary layer is wanted, the `runAnalysis` output can be given to an LLM — the current structure is ready for that (`payload.findings` is structured, `payload.markdown` is human-readable). For authenticated sub-sources, the header field is already sufficient; sources that need an OAuth flow are a separate integration task.
