import fs from "node:fs";
import crypto from "node:crypto";
import { DATA_DIR, PROFILE_DIR, profilePath } from "./paths.js";
import { slugify } from "./util.js";

export const MASK = "••••";

const TRANSPORTS = new Set(["http", "sse", "stdio"]);

export function generateToken() {
  return "mcp_" + crypto.randomBytes(24).toString("hex");
}

export function defaultSource() {
  return {
    id: "",
    name: "",
    description: "",
    kind: "http",
    enabled: true,
    url: "",
    headers: {},
    command: "",
    args: [],
    env: {},
    cwd: "",
    call: { tool: "", argName: "", args: {} },
    map: { keyField: "", labelField: "" },
    trust: 1,
  };
}

export function defaultConfig(profile = "default") {
  return {
    profile,
    meta: {
      displayName: profile,
      domain: "",
      description: "",
      language: "tr",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    server: {
      host: "0.0.0.0",
      port: 7801,
      path: "/mcp",
      ssePath: "/sse",
      token: generateToken(),
      corsOrigins: ["*"],
      publicBaseUrl: "",
    },
    synthesis: {
      enabled: false,
      provider: "local",
      preset: "ollama",
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.1",
      apiKey: "",
      temperature: 0.2,
      maxTokens: 1500,
      timeoutMs: 60000,
      thinking: "auto",
      language: "",
    },
    analysis: {
      timeoutMs: 25000,
      maxParallel: 6,
      maxRecordsPerSource: 200,
      tolerancePct: 2,
      exposeRawTools: false,
      reportLimit: 20,
    },
    sources: [],
  };
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asStringMap(value) {
  const out = {};
  for (const [key, val] of Object.entries(asObject(value))) {
    const cleanKey = String(key).trim();
    if (!cleanKey || val === null || val === undefined) continue;
    out[cleanKey] = String(val);
  }
  return out;
}

export function normalizeSource(input, index = 0) {
  const src = { ...defaultSource(), ...asObject(input) };
  src.name = String(src.name || src.id || "Kaynak " + (index + 1)).trim();
  src.id = slugify(src.id || src.name, "kaynak-" + (index + 1));
  src.description = String(src.description || "").trim();
  src.kind = TRANSPORTS.has(src.kind) ? src.kind : "http";
  src.enabled = src.enabled !== false;
  src.url = String(src.url || "").trim();
  src.command = String(src.command || "").trim();
  src.cwd = String(src.cwd || "").trim();
  src.args = Array.isArray(src.args) ? src.args.map((a) => String(a)) : [];
  src.headers = asStringMap(src.headers);
  src.env = asStringMap(src.env);
  const call = asObject(src.call);
  src.call = {
    tool: String(call.tool || "").trim(),
    argName: String(call.argName || "").trim(),
    args: asObject(call.args),
  };
  const map = asObject(src.map);
  src.map = {
    keyField: String(map.keyField || "").trim(),
    labelField: String(map.labelField || "").trim(),
  };
  const trust = Number(src.trust);
  src.trust = Number.isFinite(trust) && trust > 0 ? Math.min(trust, 5) : 1;
  if (src.kind === "stdio") {
    src.url = "";
    src.headers = {};
  }
  return src;
}

export function normalizeConfig(input, profile = "default") {
  const base = defaultConfig(profile);
  const cfg = { ...base, ...asObject(input) };
  cfg.profile = slugify(profile || cfg.profile || "default", "default");
  cfg.meta = { ...base.meta, ...asObject(cfg.meta) };
  cfg.meta.language = ["tr", "en"].includes(cfg.meta.language) ? cfg.meta.language : "tr";
  cfg.meta.updatedAt = new Date().toISOString();
  cfg.server = { ...base.server, ...asObject(cfg.server) };
  const port = Number(cfg.server.port);
  cfg.server.port = Number.isInteger(port) && port > 0 && port < 65536 ? port : 7801;
  cfg.server.host = String(cfg.server.host || "0.0.0.0");
  cfg.server.path = "/" + String(cfg.server.path || "/mcp").replace(/^\/+/, "");
  cfg.server.ssePath = "/" + String(cfg.server.ssePath || "/sse").replace(/^\/+/, "");
  cfg.server.token = String(cfg.server.token || "").trim() || generateToken();
  cfg.server.publicBaseUrl = String(cfg.server.publicBaseUrl || "").replace(/\/+$/, "");
  cfg.server.corsOrigins = (Array.isArray(cfg.server.corsOrigins) ? cfg.server.corsOrigins : ["*"])
    .map((o) => String(o).trim())
    .filter(Boolean);
  if (!cfg.server.corsOrigins.length) cfg.server.corsOrigins = ["*"];

  cfg.analysis = { ...base.analysis, ...asObject(cfg.analysis) };
  const num = (value, fallback, min, max) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(n, min), max);
  };
  cfg.analysis.timeoutMs = num(cfg.analysis.timeoutMs, 25000, 1000, 300000);
  cfg.analysis.maxParallel = Math.round(num(cfg.analysis.maxParallel, 6, 1, 32));
  cfg.analysis.maxRecordsPerSource = Math.round(num(cfg.analysis.maxRecordsPerSource, 200, 1, 5000));
  cfg.analysis.tolerancePct = num(cfg.analysis.tolerancePct, 2, 0, 100);
  cfg.analysis.reportLimit = Math.round(num(cfg.analysis.reportLimit, 20, 1, 100));
  cfg.analysis.exposeRawTools = cfg.analysis.exposeRawTools === true;

  cfg.synthesis = { ...base.synthesis, ...asObject(cfg.synthesis) };
  cfg.synthesis.enabled = cfg.synthesis.enabled === true;
  cfg.synthesis.provider = ["local", "cloud"].includes(cfg.synthesis.provider) ? cfg.synthesis.provider : "local";
  cfg.synthesis.preset = String(cfg.synthesis.preset || "custom").trim() || "custom";
  cfg.synthesis.baseUrl = String(cfg.synthesis.baseUrl || "").trim().replace(/\/+$/, "");
  cfg.synthesis.model = String(cfg.synthesis.model || "").trim();
  cfg.synthesis.apiKey = String(cfg.synthesis.apiKey || "").trim();
  cfg.synthesis.language = ["tr", "en", ""].includes(cfg.synthesis.language) ? cfg.synthesis.language : "";
  cfg.synthesis.thinking = ["auto", "off"].includes(cfg.synthesis.thinking) ? cfg.synthesis.thinking : "auto";
  cfg.synthesis.temperature = num(cfg.synthesis.temperature, 0.2, 0, 2);
  cfg.synthesis.maxTokens = Math.round(num(cfg.synthesis.maxTokens, 1500, 64, 8000));
  cfg.synthesis.timeoutMs = Math.round(num(cfg.synthesis.timeoutMs, 60000, 3000, 600000));

  const seen = new Set();
  cfg.sources = (Array.isArray(cfg.sources) ? cfg.sources : [])
    .map((s, i) => normalizeSource(s, i))
    .filter((s) => {
      if (seen.has(s.id)) return false;
      seen.add(s.id);
      return true;
    });
  return cfg;
}

export function validateConfig(cfg) {
  const errors = [];
  for (const src of cfg.sources) {
    if (src.kind === "stdio" && !src.command) errors.push(src.name + ": komut (command) zorunlu");
    if (src.kind !== "stdio" && !/^https?:\/\//.test(src.url)) errors.push(src.name + ": geçerli bir http(s) adresi gerekli");
  }
  if (!cfg.server.token || cfg.server.token.length < 12) errors.push("Güvenlik token'ı en az 12 karakter olmalı");
  if (cfg.synthesis.enabled) {
    if (!/^https?:\/\//.test(cfg.synthesis.baseUrl)) errors.push("Sentez: geçerli bir model adresi (baseUrl) gerekli");
    if (!cfg.synthesis.model) errors.push("Sentez: model adı gerekli");
  }
  return errors;
}

export function ensureDataDirs() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function loadProfile(name = "default") {
  ensureDataDirs();
  const file = profilePath(name);
  if (!fs.existsSync(file)) {
    throw new Error("Profil bulunamadı: " + name + ". Önce şunu çalıştırın: npm run new-profile -- " + name);
  }
  return normalizeConfig(JSON.parse(fs.readFileSync(file, "utf8")), name);
}

export function saveProfile(name, cfg) {
  ensureDataDirs();
  const normalized = normalizeConfig(cfg, name);
  const errors = validateConfig(normalized);
  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.validation = errors;
    throw err;
  }
  const file = profilePath(name);
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
  return normalized;
}

export function listProfiles() {
  ensureDataDirs();
  return fs
    .readdirSync(PROFILE_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .sort();
}

export function maskConfig(cfg) {
  const clone = structuredClone(cfg);
  clone.server.token = MASK;
  clone.synthesis.apiKey = clone.synthesis.apiKey ? MASK : "";
  clone.sources = clone.sources.map((src) => ({
    ...src,
    headers: Object.fromEntries(Object.keys(src.headers).map((k) => [k, MASK])),
    env: Object.fromEntries(Object.keys(src.env).map((k) => [k, MASK])),
  }));
  return clone;
}

function keepMasked(next, prev) {
  const out = { ...next };
  for (const [key, value] of Object.entries(out)) {
    if (value === MASK && prev && prev[key] !== undefined) out[key] = prev[key];
  }
  return out;
}

export function mergeSecrets(incoming, previous) {
  const cfg = normalizeConfig(incoming, previous.profile);
  if (cfg.server.token === MASK) cfg.server.token = previous.server.token;
  if (cfg.synthesis.apiKey === MASK) cfg.synthesis.apiKey = previous.synthesis.apiKey;
  cfg.sources = cfg.sources.map((src) => {
    const before = previous.sources.find((s) => s.id === src.id);
    if (!before) return src;
    return { ...src, headers: keepMasked(src.headers, before.headers), env: keepMasked(src.env, before.env) };
  });
  return cfg;
}

export function baseUrls(cfg, addresses = []) {
  const port = cfg.server.port;
  const local = "http://localhost:" + port;
  const urls = {
    localStreamable: local + cfg.server.path,
    localSse: local + cfg.server.ssePath,
    localPanel: local + "/",
  };
  if (cfg.server.publicBaseUrl) {
    urls.publicStreamable = cfg.server.publicBaseUrl + cfg.server.path;
    urls.publicSse = cfg.server.publicBaseUrl + cfg.server.ssePath;
    urls.publicPanel = cfg.server.publicBaseUrl + "/";
  }
  if (addresses.length) {
    const lan = "http://" + addresses[0].address + ":" + port;
    urls.lanStreamable = lan + cfg.server.path;
    urls.lanSse = lan + cfg.server.ssePath;
    urls.lanPanel = lan + "/";
    urls.lanAddress = addresses[0].address;
  }
  return urls;
}
