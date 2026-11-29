import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { createMasterServer } from "../gateway/mcpServer.js";
import { probeSource } from "../gateway/manager.js";
import { runAnalysis } from "../gateway/analyze.js";
import { testProvider, synthesizeStream } from "../gateway/synthesis.js";
import { baseUrls, maskConfig, mergeSecrets, normalizeSource, saveProfile, listProfiles, MASK } from "../config.js";
import { WEB_DIR, ROOT } from "../paths.js";
import { log } from "../log.js";
import { lanAddresses } from "../util.js";

const sseSessions = new Map();

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);

function isLoopback(req) {
  return LOOPBACK.has(String(req.socket.remoteAddress || ""));
}

function sessionSignature(token) {
  return crypto.createHmac("sha256", token).update("uzman-panel-session").digest("hex");
}

function cookieValue(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function bearerOf(req) {
  const header = req.get("authorization") || "";
  if (header.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  const apiKey = req.get("x-api-key");
  if (apiKey) return apiKey.trim();
  return String(req.query.token || "").trim();
}

export function createApp({ manager, onConfigChange }) {
  const app = express();
  const startedAt = Date.now();
  const stats = { mcpRequests: 0, analyzeRuns: 0, toolCalls: 0 };
  const addresses = lanAddresses();

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const cfg = manager.config;
    const origin = req.get("origin");
    const allowed = cfg.server.corsOrigins.includes("*") || (origin && cfg.server.corsOrigins.includes(origin));
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", cfg.server.corsOrigins.includes("*") ? "*" : origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, x-api-key, mcp-session-id, mcp-protocol-version, last-event-id",
      );
      res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, mcp-protocol-version");
    }
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: "8mb" }));

  app.use((req, res, next) => {
    if (!isLoopback(req)) return next();
    const signature = sessionSignature(manager.config.server.token);
    if (cookieValue(req.headers.cookie, "uzman_session") !== signature) {
      res.setHeader("Set-Cookie", "uzman_session=" + signature + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000");
    }
    next();
  });

  const requireToken = (req, res, next) => {
    const token = manager.config.server.token;
    if (safeEqual(bearerOf(req), token)) return next();
    const session = cookieValue(req.headers.cookie, "uzman_session");
    if (session && safeEqual(session, sessionSignature(token))) return next();
    res.status(401).json({
      error: "Yetkisiz",
      hint: "Authorization: Bearer <token> başlığı, ?token= parametresi ya da bu makinede açılmış panel oturumu gerekli",
    });
  };

  const publicState = () => {
    const cfg = manager.config;
    return {
      profile: cfg.profile,
      meta: cfg.meta,
      server: cfg.server,
      analysis: cfg.analysis,
      synthesis: { ...cfg.synthesis, apiKey: cfg.synthesis.apiKey ? MASK : "" },
      urls: baseUrls(cfg, addresses),
      addresses,
      sources: manager.publicState(),
      runtime: {
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        node: process.version,
        platform: process.platform,
        stats,
        pid: process.pid,
        root: ROOT,
      },
      profiles: listProfiles(),
    };
  };

  const applyConfig = async (incoming) => {
    const previous = manager.config;
    const merged = mergeSecrets(incoming, previous);
    const saved = saveProfile(previous.profile, merged);
    await onConfigChange(saved);
    return saved;
  };

  app.get("/api/health", (req, res) => {
    const cfg = manager.config;
    res.json({ ok: true, profile: cfg.profile, displayName: cfg.meta.displayName, uptimeSec: Math.round((Date.now() - startedAt) / 1000) });
  });

  app.get("/api/state", requireToken, (req, res) => res.json(publicState()));
  app.get("/api/state/masked", requireToken, (req, res) => {
    const state = publicState();
    res.json({ ...state, server: maskConfig({ ...manager.config, sources: [] }).server });
  });
  app.get("/api/logs", requireToken, (req, res) => res.json({ entries: log.history(Number(req.query.limit) || 120) }));

  app.get("/api/events", requireToken, (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const unsubscribe = log.subscribe((entry) => {
      res.write("data: " + JSON.stringify(entry) + "\n\n");
    });
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      unsubscribe();
      res.end();
    });
  });

  app.put("/api/meta", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const body = req.body || {};
    cfg.meta = { ...cfg.meta, ...body.meta };
    const saved = await applyConfig(cfg);
    res.json({ ok: true, meta: saved.meta });
  });

  app.put("/api/analysis", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    cfg.analysis = { ...cfg.analysis, ...(req.body || {}) };
    const saved = await applyConfig(cfg);
    res.json({ ok: true, analysis: saved.analysis });
  });

  app.put("/api/server", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const body = req.body || {};
    const before = { host: cfg.server.host, port: cfg.server.port };
    cfg.server = { ...cfg.server, ...body };
    delete cfg.server.token;
    const saved = await applyConfig(cfg);
    const restartRequired = before.host !== saved.server.host || before.port !== saved.server.port;
    log.info("web", "sunucu ayarları güncellendi" + (restartRequired ? " (yeniden başlatma gerekli)" : ""));
    res.json({ ok: true, server: saved.server, restartRequired });
  });

  app.post("/api/server/rotate-token", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    cfg.server.token = "mcp_" + crypto.randomBytes(24).toString("hex");
    const saved = await applyConfig(cfg);
    log.info("web", "güvenlik token'ı yenilendi");
    res.json({ ok: true, token: saved.server.token });
  });

  app.put("/api/synthesis", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    cfg.synthesis = { ...cfg.synthesis, ...(req.body || {}) };
    try {
      const saved = await applyConfig(cfg);
      log.info("web", "sentez ayarları güncellendi (" + (saved.synthesis.enabled ? saved.synthesis.provider + " · " + saved.synthesis.model : "kapalı") + ")");
      res.json({ ok: true, synthesis: { ...saved.synthesis, apiKey: saved.synthesis.apiKey ? MASK : "" } });
    } catch (error) {
      res.status(400).json({ error: error.message, validation: error.validation || null });
    }
  });

  app.post("/api/synthesis/test", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    cfg.synthesis = { ...cfg.synthesis, ...(req.body?.synthesis || req.body || {}) };
    if (cfg.synthesis.apiKey === MASK) cfg.synthesis.apiKey = manager.config.synthesis.apiKey;
    if (!/^https?:\/\//.test(cfg.synthesis.baseUrl)) return res.status(400).json({ ok: false, error: "Geçerli bir model adresi gerekli" });
    if (!cfg.synthesis.model) return res.status(400).json({ ok: false, error: "Model adı gerekli" });
    try {
      const result = await testProvider(cfg.synthesis, Math.min(cfg.synthesis.timeoutMs, 60000));
      log.info("web", "sentez testi başarılı · " + cfg.synthesis.model + " · " + result.latencyMs + "ms");
      res.json({ ok: true, ...result });
    } catch (error) {
      log.warn("web", "sentez testi başarısız: " + error.message);
      res.status(400).json({ ok: false, error: error.message });
    }
  });

  app.post("/api/sources", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const source = normalizeSource(req.body?.source || req.body || {}, cfg.sources.length);
    if (cfg.sources.some((s) => s.id === source.id)) {
      const base = source.id;
      let n = 2;
      while (cfg.sources.some((s) => s.id === base + "-" + n)) n += 1;
      source.id = base + "-" + n;
    }
    cfg.sources.push(source);
    try {
      const saved = await applyConfig(cfg);
      res.json({ ok: true, source: saved.sources.find((s) => s.id === source.id), sources: saved.sources });
    } catch (error) {
      res.status(400).json({ error: error.message, validation: error.validation || null });
    }
  });

  app.put("/api/sources/:id", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const index = cfg.sources.findIndex((s) => s.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Kaynak bulunamadı" });
    const incoming = req.body?.source || req.body || {};
    const updated = normalizeSource({ ...cfg.sources[index], ...incoming, id: cfg.sources[index].id }, index);
    cfg.sources[index] = updated;
    try {
      const saved = await applyConfig(cfg);
      res.json({ ok: true, source: saved.sources.find((s) => s.id === updated.id), sources: saved.sources });
    } catch (error) {
      res.status(400).json({ error: error.message, validation: error.validation || null });
    }
  });

  app.delete("/api/sources/:id", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const before = cfg.sources.length;
    cfg.sources = cfg.sources.filter((s) => s.id !== req.params.id);
    if (cfg.sources.length === before) return res.status(404).json({ error: "Kaynak bulunamadı" });
    const saved = await applyConfig(cfg);
    res.json({ ok: true, sources: saved.sources });
  });

  app.post("/api/sources/:id/toggle", requireToken, async (req, res) => {
    const cfg = structuredClone(manager.config);
    const source = cfg.sources.find((s) => s.id === req.params.id);
    if (!source) return res.status(404).json({ error: "Kaynak bulunamadı" });
    source.enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : !source.enabled;
    const saved = await applyConfig(cfg);
    res.json({ ok: true, source: saved.sources.find((s) => s.id === source.id) });
  });

  app.post("/api/sources/:id/reconnect", requireToken, async (req, res) => {
    try {
      const { ok, state } = await manager.reconnect(req.params.id);
      res.json({
        ok,
        status: state?.status,
        error: state?.error || null,
        tools: state?.tools || [],
        latencyMs: state?.latencyMs || null,
      });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.get("/api/sources/:id/tools", requireToken, (req, res) => {
    const state = manager.stateOf(req.params.id);
    if (!state) return res.status(404).json({ error: "Kaynak bulunamadı" });
    res.json({ id: req.params.id, status: state.status, tools: state.tools, error: state.error });
  });

  app.post("/api/sources/test", requireToken, async (req, res) => {
    const candidate = normalizeSource(req.body?.source || req.body || {}, 0);
    if (candidate.kind === "stdio" && !candidate.command) return res.status(400).json({ error: "Komut gerekli" });
    if (candidate.kind !== "stdio" && !/^https?:\/\//.test(candidate.url)) return res.status(400).json({ error: "Geçerli bir http(s) adresi gerekli" });
    try {
      const result = await probeSource(candidate, manager.config.analysis.timeoutMs);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ ok: false, error: error.message });
    }
  });

  app.post("/api/analyze/stream", requireToken, async (req, res) => {
    const body = req.body || {};
    stats.analyzeRuns += 1;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event) => res.write("data: " + JSON.stringify(event) + "\n\n");
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => clearInterval(heartbeat));
    send({ type: "phase", phase: "collect" });
    try {
      const payload = await runAnalysis({
        manager,
        cfg: manager.config,
        query: String(body.query || ""),
        sourceIds: Array.isArray(body.sources) ? body.sources : [],
        tolerance: body.tolerance !== undefined ? Number(body.tolerance) : undefined,
        fields: Array.isArray(body.fields) && body.fields.length ? body.fields : undefined,
        limit: body.limit !== undefined ? Number(body.limit) : undefined,
        synthesisRunner: async (partial) => {
          const current = manager.config;
          send({ type: "phase", phase: "synthesis", model: current.synthesis.model, provider: current.synthesis.provider });
          return synthesizeStream({
            cfg: current,
            payload: partial,
            language: current.meta.language,
            onDelta: (delta, full) => send({ type: "delta", text: delta, length: full.length }),
            onProgress: (info) => send({ type: "progress", reasoningChars: info.reasoningChars, chars: info.chars }),
          });
        },
      });
      send({ type: "done", payload });
    } catch (error) {
      log.error("web", "akışlı analiz hatası: " + error.message);
      send({ type: "error", message: error.message });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  app.post("/api/analyze", requireToken, async (req, res) => {
    const body = req.body || {};
    stats.analyzeRuns += 1;
    try {
      const payload = await runAnalysis({
        manager,
        cfg: manager.config,
        query: String(body.query || ""),
        sourceIds: Array.isArray(body.sources) ? body.sources : [],
        tolerance: body.tolerance !== undefined ? Number(body.tolerance) : undefined,
        fields: Array.isArray(body.fields) && body.fields.length ? body.fields : undefined,
        limit: body.limit !== undefined ? Number(body.limit) : undefined,
      });
      res.json(payload);
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  const buildTransportHandler = () => async (req, res) => {
    stats.mcpRequests += 1;
    const server = createMasterServer(manager);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log.error("mcp", "istek hatası: " + error.message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: error.message }, id: null });
    }
  };

  app.post("/mcp", requireToken, buildTransportHandler());
  app.get("/mcp", requireToken, buildTransportHandler());
  app.delete("/mcp", requireToken, buildTransportHandler());
  app.post("/", requireToken, buildTransportHandler());

  app.get("/sse", requireToken, async (req, res) => {
    const server = createMasterServer(manager);
    const transport = new SSEServerTransport("/messages", res);
    sseSessions.set(transport.sessionId, { transport, server });
    res.on("close", () => {
      sseSessions.delete(transport.sessionId);
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      log.info("mcp", "SSE istemcisi bağlandı (" + transport.sessionId.slice(0, 8) + ")");
    } catch (error) {
      log.error("mcp", "SSE bağlantı hatası: " + error.message);
      res.status(500).end();
    }
  });

  app.post("/messages", requireToken, async (req, res) => {
    const session = sseSessions.get(String(req.query.sessionId || ""));
    if (!session) return res.status(400).json({ error: "Geçersiz veya süresi dolmuş oturum" });
    await session.transport.handlePostMessage(req, res, req.body);
  });

  app.use(
    express.static(WEB_DIR, {
      index: "index.html",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

  app.use((req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Bilinmeyen uç nokta" });
    res.status(404).send("Bulunamadı. Kontrol paneli: /?token=<token>");
  });

  app.use((error, req, res, next) => {
    log.error("web", "sunucu hatası: " + error.message);
    if (res.headersSent) return next(error);
    res.status(500).json({ error: error.message });
  });

  return { app, stats, maskToken: () => MASK };
}
