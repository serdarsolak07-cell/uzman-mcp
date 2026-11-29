import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { log } from "../log.js";
import { withTimeout } from "../util.js";

const CLIENT_INFO = { name: "uzman-mcp-gateway", version: "1.0.0" };
const HEALTH_INTERVAL_MS = 8000;
const MAX_BACKOFF_MS = 60000;

function buildTransport(src) {
  if (src.kind === "stdio") {
    return new StdioClientTransport({
      command: src.command,
      args: src.args,
      cwd: src.cwd || undefined,
      env: { ...process.env, ...src.env },
      stderr: "pipe",
    });
  }
  const url = new URL(src.url);
  const headers = src.headers || {};
  const requestInit = { headers };
  if (src.kind === "sse") {
    return new SSEClientTransport(url, {
      requestInit,
      eventSourceInit: {
        fetch: (input, init = {}) =>
          fetch(input, { ...init, headers: { ...headers, ...(init.headers || {}) } }),
      },
    });
  }
  return new StreamableHTTPClientTransport(url, { requestInit });
}

export async function probeSource(src, timeoutMs = 20000) {
  const transport = buildTransport(src);
  let stderr = "";
  transport.stderr?.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-1200);
  });
  const client = new Client(CLIENT_INFO, { capabilities: {} });
  const startedAt = Date.now();
  try {
    await withTimeout(client.connect(transport), timeoutMs, "bağlantı testi");
    const { tools } = await withTimeout(client.listTools(), timeoutMs, "araç listesi");
    return {
      latencyMs: Date.now() - startedAt,
      server: client.getServerVersion?.() || null,
      tools: (tools || []).map((tool) => ({
        name: tool.name,
        description: tool.description || "",
        inputSchema: tool.inputSchema || null,
      })),
    };
  } catch (error) {
    const message = stderr ? error.message + " — " + stderr.trim().split("\n").slice(-3).join(" | ") : error.message;
    throw new Error(message);
  } finally {
    try {
      await withTimeout(client.close(), 3000, "kapatma");
    } catch {
      /* ignore */
    }
  }
}

export class SourceManager {
  #cfg;
  #states = new Map();
  #timer = null;
  #stopped = false;

  constructor(cfg) {
    this.#cfg = cfg;
  }

  get config() {
    return this.#cfg;
  }

  #blankState(src) {
    return {
      id: src.id,
      name: src.name,
      kind: src.kind,
      enabled: src.enabled,
      status: src.enabled ? "offline" : "disabled",
      tools: [],
      error: null,
      latencyMs: null,
      connectedAt: null,
      lastCheckedAt: null,
      attempts: 0,
      nextAttemptAt: 0,
      calls: 0,
      failures: 0,
    };
  }

  sourceById(id) {
    return this.#cfg.sources.find((s) => s.id === id) || null;
  }

  stateOf(id) {
    return this.#states.get(id) || null;
  }

  publicState() {
    return this.#cfg.sources.map((src) => {
      const state = this.#states.get(src.id) || this.#blankState(src);
      return {
        id: src.id,
        name: src.name,
        description: src.description,
        kind: src.kind,
        enabled: src.enabled,
        url: src.kind === "stdio" ? src.command + " " + src.args.join(" ") : src.url,
        status: state.status,
        error: state.error,
        tools: state.tools,
        latencyMs: state.latencyMs,
        connectedAt: state.connectedAt,
        lastCheckedAt: state.lastCheckedAt,
        calls: state.calls,
        failures: state.failures,
        callTool: src.call.tool || null,
      };
    });
  }

  async start() {
    this.#stopped = false;
    for (const src of this.#cfg.sources) this.#states.set(src.id, this.#blankState(src));
    await Promise.all(this.#cfg.sources.filter((s) => s.enabled).map((s) => this.connect(s.id)));
    this.#timer = setInterval(() => this.#healthTick(), HEALTH_INTERVAL_MS);
    this.#timer.unref?.();
  }

  async stop() {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    await Promise.all([...this.#states.keys()].map((id) => this.disconnect(id)));
  }

  async reload(nextCfg) {
    const previous = new Map(this.#cfg.sources.map((s) => [s.id, s]));
    const next = nextCfg.sources;
    const nextIds = new Set(next.map((s) => s.id));
    for (const id of [...this.#states.keys()]) {
      if (!nextIds.has(id)) await this.disconnect(id);
    }
    this.#cfg = nextCfg;
    for (const src of next) {
      const before = previous.get(src.id);
      if (!before) {
        this.#states.set(src.id, this.#blankState(src));
        if (src.enabled) this.connect(src.id);
        continue;
      }
      const state = this.#states.get(src.id) || this.#blankState(src);
      state.name = src.name;
      state.kind = src.kind;
      state.enabled = src.enabled;
      this.#states.set(src.id, state);
      const transportChanged =
        before.kind !== src.kind ||
        before.url !== src.url ||
        before.command !== src.command ||
        JSON.stringify(before.args) !== JSON.stringify(src.args) ||
        JSON.stringify(before.headers) !== JSON.stringify(src.headers) ||
        JSON.stringify(before.env) !== JSON.stringify(src.env) ||
        before.cwd !== src.cwd;
      if (!src.enabled) {
        await this.disconnect(src.id);
        state.status = "disabled";
      } else if (transportChanged || state.status === "offline") {
        await this.disconnect(src.id);
        state.attempts = 0;
        this.connect(src.id);
      }
    }
  }

  async connect(id) {
    const src = this.sourceById(id);
    const state = this.#states.get(id);
    if (!src || !state || this.#stopped) return false;
    if (!src.enabled) {
      state.status = "disabled";
      return false;
    }
    state.status = "connecting";
    state.error = null;
    const startedAt = Date.now();
    let client;
    try {
      const transport = buildTransport(src);
      client = new Client(CLIENT_INFO, { capabilities: {} });
      await withTimeout(client.connect(transport), this.#cfg.analysis.timeoutMs, src.name + " bağlantısı");
      const { tools } = await withTimeout(client.listTools(), this.#cfg.analysis.timeoutMs, src.name + " araç listesi");
      state.client = client;
      state.tools = (tools || []).map((tool) => ({
        name: tool.name,
        description: tool.description || "",
        inputSchema: tool.inputSchema || null,
      }));
      state.status = "online";
      state.latencyMs = Date.now() - startedAt;
      state.connectedAt = new Date().toISOString();
      state.attempts = 0;
      state.nextAttemptAt = 0;
      log.info(src.id, "bağlandı · " + state.tools.length + " araç · " + state.latencyMs + "ms");
      return true;
    } catch (error) {
      state.client = null;
      state.tools = [];
      state.status = "offline";
      state.error = error?.message || String(error);
      state.attempts += 1;
      state.nextAttemptAt = Date.now() + Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(state.attempts, 5));
      log.warn(src.id, "bağlanamadı: " + state.error);
      try {
        await client?.close();
      } catch {
        /* ignore */
      }
      return false;
    } finally {
      state.lastCheckedAt = new Date().toISOString();
    }
  }

  async disconnect(id) {
    const state = this.#states.get(id);
    if (!state?.client) {
      if (state && state.status !== "disabled") state.status = state.status === "online" ? "offline" : state.status;
      return;
    }
    const client = state.client;
    state.client = null;
    state.status = state.enabled ? "offline" : "disabled";
    try {
      await withTimeout(client.close(), 4000, "kapatma");
    } catch {
      /* ignore */
    }
  }

  async reconnect(id) {
    const src = this.sourceById(id);
    if (!src) throw new Error("Kaynak yok: " + id);
    await this.disconnect(id);
    const state = this.#states.get(id);
    if (state) {
      state.attempts = 0;
      state.nextAttemptAt = 0;
      state.error = null;
    }
    const ok = await this.connect(id);
    return { ok, state: this.stateOf(id) };
  }

  async callTool(id, toolName, args = {}, options = {}) {
    const src = this.sourceById(id);
    const state = this.#states.get(id);
    if (!src || !state) throw new Error("Bilinmeyen kaynak: " + id);
    if (state.status !== "online" || !state.client) {
      const reconnected = await this.connect(id);
      if (!reconnected) throw new Error((src.name || id) + " çevrimdışı: " + (state.error || "bağlantı yok"));
    }
    state.calls += 1;
    try {
      const result = await withTimeout(
        state.client.callTool({ name: toolName, arguments: args }),
        options.timeoutMs || this.#cfg.analysis.timeoutMs,
        (src.name || id) + " · " + toolName,
      );
      if (result?.isError) {
        const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
        throw new Error(text || "araç hatası");
      }
      return result;
    } catch (error) {
      state.failures += 1;
      throw error;
    }
  }

  async #healthTick() {
    if (this.#stopped) return;
    const now = Date.now();
    for (const src of this.#cfg.sources) {
      const state = this.#states.get(src.id);
      if (!state || !src.enabled) continue;
      if (state.status === "offline" && now >= state.nextAttemptAt) {
        this.connect(src.id);
      }
    }
  }
}
