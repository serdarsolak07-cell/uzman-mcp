const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  token: localStorage.getItem("uzman_mcp_token") || "",
  data: null,
  view: "sources",
  revealToken: false,
  editing: null,
  probeTools: [],
  logs: [],
  logFilter: "all",
  analysis: null,
  busy: false,
};

const KIND_LABEL = { http: "streamable", sse: "sse", stdio: "stdio" };
const STATUS_LABEL = { online: "çevrimiçi", offline: "çevrimdışı", connecting: "bağlanıyor", disabled: "kapalı" };

const SYNTH_PRESETS = {
  ollama: { label: "Ollama (yerel)", provider: "local", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
  lmstudio: { label: "LM Studio (yerel)", provider: "local", baseUrl: "http://localhost:1234/v1", model: "local-model" },
  llamacpp: { label: "llama.cpp (yerel)", provider: "local", baseUrl: "http://localhost:8080/v1", model: "local-model" },
  unsloth: { label: "Unsloth Studio (yerel)", provider: "local", baseUrl: "http://localhost:8888/v1", model: "" },
  openai: { label: "OpenAI (bulut)", provider: "cloud", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  openrouter: { label: "OpenRouter (bulut)", provider: "cloud", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  groq: { label: "Groq (bulut)", provider: "cloud", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  gemini: { label: "Gemini (bulut)", provider: "cloud", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash" },
  custom: { label: "Özel (OpenAI uyumlu)", provider: "cloud", baseUrl: "", model: "" },
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(message, kind = "ok") {
  const node = document.createElement("div");
  node.className = "toast " + kind;
  node.textContent = message;
  $("#toasts").append(node);
  setTimeout(() => node.remove(), 3800);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method: options.method || (options.body !== undefined ? "POST" : "GET"),
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  if (response.status === 401) {
    showAuth("Token geçersiz veya süresi dolmuş.");
    throw new Error("Yetkisiz");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "İstek başarısız (" + response.status + ")");
  return payload;
}

/* ---------- auth ---------- */

function showAuth(message) {
  $("#shell").hidden = true;
  $("#auth").hidden = false;
  if (message) {
    $("#auth-error").textContent = message;
    $("#auth-error").hidden = false;
  }
  $("#auth-token").focus();
}

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = $("#auth-token").value.trim();
  if (!token) return;
  state.token = token;
  localStorage.setItem("uzman_mcp_token", token);
  try {
    await loadState();
    $("#auth").hidden = true;
    $("#shell").hidden = false;
    $("#auth-error").hidden = true;
    startStreams();
  } catch (error) {
    showAuth(error.message);
  }
});

/* ---------- data ---------- */

async function loadState() {
  state.data = await api("/api/state");
  $("#auth").hidden = true;
  $("#shell").hidden = false;
  renderAll();
}

function renderAll() {
  renderTopbar();
  renderSources();
  renderNetwork();
  renderSourcePicker();
  renderSynthesis();
}

function renderSynthesis() {
  const synthesis = state.data.synthesis;
  $("#syn-enabled").checked = synthesis.enabled;
  $("#syn-provider").value = synthesis.provider;
  $("#syn-base").value = synthesis.baseUrl || "";
  $("#syn-model").value = synthesis.model || "";
  $("#syn-key").value = synthesis.apiKey || "";
  $("#syn-temp").value = synthesis.temperature;
  $("#syn-maxtok").value = synthesis.maxTokens;
  $("#syn-timeout").value = synthesis.timeoutMs;
  $("#syn-lang").value = synthesis.language || "";
  $("#syn-thinking").value = synthesis.thinking || "auto";
  const select = $("#syn-preset");
  select.innerHTML = Object.entries(SYNTH_PRESETS)
    .map(([key, preset]) => `<option value="${key}">${esc(preset.label)}</option>`)
    .join("");
  select.value = SYNTH_PRESETS[synthesis.preset] ? synthesis.preset : "custom";
  $("#syn-badge").textContent = synthesis.enabled
    ? "Sentez açık · " + (synthesis.provider === "local" ? "yerel" : "bulut") + " · " + (synthesis.model || "model seçilmedi")
    : "Sentez kapalı — Sentez sekmesinden açabilirsiniz.";
}

function readSynthesisForm() {
  return {
    enabled: $("#syn-enabled").checked,
    provider: $("#syn-provider").value,
    preset: $("#syn-preset").value,
    baseUrl: $("#syn-base").value.trim(),
    model: $("#syn-model").value.trim(),
    apiKey: $("#syn-key").value,
    temperature: Number($("#syn-temp").value),
    maxTokens: Number($("#syn-maxtok").value),
    timeoutMs: Number($("#syn-timeout").value),
    thinking: $("#syn-thinking").value,
    language: $("#syn-lang").value,
  };
}

function renderTopbar() {
  const { meta, profile, sources, urls, runtime } = state.data;
  $("#profile-name").textContent = meta.displayName || profile;
  $("#domain-chip").textContent = meta.domain || "uzman modülü";
  $("#profile-slug").textContent = profile;
  const online = sources.filter((s) => s.status === "online").length;
  const enabled = sources.filter((s) => s.enabled).length;
  $("#endpoint-text").textContent = urls.localStreamable;
  const dot = $("#health-dot");
  dot.className = "dot " + (online === 0 ? "offline" : online < enabled ? "connecting" : "online");
  $("#runtime").textContent =
    online + "/" + enabled + " kaynak · " + runtime.stats.mcpRequests + " MCP isteği · " + fmtDuration(runtime.uptimeSec);
}

function fmtDuration(seconds) {
  if (seconds < 60) return seconds + " sn";
  if (seconds < 3600) return Math.round(seconds / 60) + " dk";
  const hours = Math.floor(seconds / 3600);
  return hours + " sa " + Math.round((seconds % 3600) / 60) + " dk";
}

/* ---------- sources ---------- */

function sourceCard(source) {
  const tools = source.tools.length;
  const call = source.callTool ? "→ " + source.callTool : "araç seçilmedi";
  return `
    <article class="source-card ${source.status === "offline" ? "is-offline" : ""}" data-id="${esc(source.id)}">
      <div class="source-top">
        <span class="dot ${source.status}"></span>
        <h4 title="${esc(source.name)}">${esc(source.name)}</h4>
        <span class="source-kind">${KIND_LABEL[source.kind] || source.kind}</span>
        <button class="switch ${source.enabled ? "on" : ""}" data-action="toggle-source" data-id="${esc(source.id)}" title="Aç / kapat"></button>
      </div>
      <div class="source-url" title="${esc(source.url)}">${esc(source.url || "—")}</div>
      <div class="source-meta">
        <span><b>${STATUS_LABEL[source.status] || source.status}</b></span>
        <span>${tools} araç</span>
        <span>${source.latencyMs !== null ? source.latencyMs + "ms" : "—"}</span>
        <span>${source.calls} çağrı${source.failures ? " · " + source.failures + " hata" : ""}</span>
        <span class="mono">${esc(call)}</span>
      </div>
      ${source.error ? `<div class="source-error">${esc(source.error)}</div>` : ""}
      <div class="source-actions">
        <button class="btn ghost sm" data-action="edit-source" data-id="${esc(source.id)}">Düzenle</button>
        <button class="btn ghost sm" data-action="reconnect-source" data-id="${esc(source.id)}">Test</button>
        <div class="spacer"></div>
        <button class="btn danger sm" data-action="delete-source" data-id="${esc(source.id)}">Sil</button>
      </div>
    </article>`;
}

function renderSources() {
  const sources = state.data.sources;
  $("#source-grid").innerHTML = sources.map(sourceCard).join("");
  $("#sources-empty").hidden = sources.length > 0;
  $("#source-grid").hidden = sources.length === 0;
}

function renderSourcePicker() {
  const sources = state.data.sources.filter((s) => s.enabled);
  const current = new Set($$("#source-picker input:checked").map((input) => input.value));
  $("#source-picker").innerHTML = sources.length
    ? sources
        .map(
          (source) => `
      <label class="pick">
        <input type="checkbox" value="${esc(source.id)}"  />
        <span>${esc(source.name)}</span>
      </label>`,
        )
        .join("")
    : '<span class="faint">Etkin kaynak yok.</span>';
}

/* ---------- network ---------- */

function renderNetwork() {
  const { server, analysis, urls, addresses, meta } = state.data;
  $("#meta-name").value = meta.displayName || "";
  $("#meta-domain").value = meta.domain || "";
  $("#meta-desc").value = meta.description || "";
  $("#meta-lang").value = meta.language || "tr";
  $("#net-host").value = server.host;
  $("#net-port").value = server.port;
  $("#net-path").value = server.path;
  $("#net-sse-path").value = server.ssePath;
  $("#net-public-base").value = server.publicBaseUrl || "";
  $("#net-cors").value = (server.corsOrigins || []).join("\n");
  $("#an-timeout").value = analysis.timeoutMs;
  $("#an-parallel").value = analysis.maxParallel;
  $("#an-tolerance").value = analysis.tolerancePct;
  $("#an-limit").value = analysis.reportLimit;
  $("#an-raw").checked = analysis.exposeRawTools;
  $("#token-value").textContent = state.revealToken ? server.token : server.token.slice(0, 10) + "…" + server.token.slice(-4);

  const rows = [
    ["Streamable", urls.localStreamable],
    ["SSE", urls.localSse],
    ["Panel", urls.localPanel + "?token=" + server.token],
  ];
  if (urls.lanStreamable) {
    rows.push(["LAN HTTP", urls.lanStreamable]);
    rows.push(["LAN SSE", urls.lanSse]);
  }
  if (urls.publicStreamable) {
    rows.push(["Dış HTTP", urls.publicStreamable]);
    rows.push(["Dış SSE", urls.publicSse]);
  }
  $("#endpoint-list").innerHTML = rows
    .map(
      ([label, value]) => `
      <div class="endpoint-row">
        <span class="label">${label}</span>
        <span class="value" title="${esc(value)}">${esc(value)}</span>
        <button class="btn ghost sm" data-action="copy" data-value="${esc(value)}">Kopyala</button>
      </div>`,
    )
    .join("");
  $("#analyze-hint").textContent = addresses.length
    ? "Yerel ağ adresi: " + addresses[0].address + " · kaynak seçilmezse tümü kullanılır."
    : "Kaynak seçilmezse tüm etkin kaynaklar kullanılır.";
}

/* ---------- drawer ---------- */

function kvRows(map, scope) {
  const entries = Object.entries(map || {});
  return entries
    .map(
      ([key, value]) => `
      <div class="kv-row">
        <input data-kv="${scope}" data-role="key" placeholder="anahtar" value="${esc(key)}" spellcheck="false" />
        <input data-kv="${scope}" data-role="value" placeholder="değer" value="${esc(value)}" spellcheck="false" />
        <button class="icon-btn" data-action="remove-kv" title="Kaldır">✕</button>
      </div>`,
    )
    .join("");
}

function openSourceDrawer(source) {
  const isNew = !source;
  const model = source || {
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
  state.editing = { mode: isNew ? "new" : "edit", id: model.id };
  state.probeTools = source?.tools || [];

  $("#drawer-title").textContent = isNew ? "Yeni kaynak" : model.name || model.id;
  $("#drawer-sub").textContent = isNew ? "Alt MCP bağlantısını tanımlayın" : "Bağlantı ve sorgu ayarları";

  $("#drawer-body").innerHTML = `
    <div class="field">
      <span>Görünen ad</span>
      <input id="f-name" value="${esc(model.name)}" placeholder="örn. Alpha Bahis API" />
    </div>
    <div class="field">
      <span>Açıklama</span>
      <input id="f-desc" value="${esc(model.description)}" placeholder="ne sağlıyor, güvenilir mi?" />
    </div>
    <div class="field">
      <span>Taşıma tipi</span>
      <select id="f-kind">
        <option value="http" ${model.kind === "http" ? "selected" : ""}>Streamable HTTP (önerilen)</option>
        <option value="sse" ${model.kind === "sse" ? "selected" : ""}>SSE (eski istemciler)</option>
        <option value="stdio" ${model.kind === "stdio" ? "selected" : ""}>stdio (yerel komut)</option>
      </select>
    </div>

    <div class="only-http">
      <div class="field">
        <span>Sunucu adresi</span>
        <input id="f-url" value="${esc(model.url)}" placeholder="http://localhost:9001/mcp" spellcheck="false" />
      </div>
      <div class="section-label">HTTP başlıkları / API anahtarı</div>
      <div class="kv-list" id="header-rows">${kvRows(model.headers, "header")}</div>
      <button class="btn ghost sm" data-action="add-kv" data-scope="header">+ Başlık ekle</button>
    </div>

    <div class="only-stdio">
      <div class="field">
        <span>Komut</span>
        <input id="f-command" value="${esc(model.command)}" placeholder="npx -y @modelcontextprotocol/server-filesystem" spellcheck="false" />
      </div>
      <div class="field">
        <span>Argümanlar (boşlukla ayrılmış)</span>
        <input id="f-args" value="${esc(model.args.join(" "))}" placeholder="/veri /raporlar" spellcheck="false" />
      </div>
      <div class="field">
        <span>Çalışma dizini (opsiyonel)</span>
        <input id="f-cwd" value="${esc(model.cwd)}" placeholder="~/projeler/kaynak" spellcheck="false" />
      </div>
      <div class="section-label">Ortam değişkenleri</div>
      <div class="kv-list" id="env-rows">${kvRows(model.env, "env")}</div>
      <button class="btn ghost sm" data-action="add-kv" data-scope="env">+ Değişken ekle</button>
    </div>

    <div class="section-label">Analiz sorgusu</div>
    <div class="field">
      <span>Araç</span>
      <select id="f-tool">
        <option value="">— otomatik seç —</option>
        ${state.probeTools
          .map((tool) => `<option value="${esc(tool.name)}" ${model.call?.tool === tool.name ? "selected" : ""}>${esc(tool.name)}</option>`)
          .join("")}
      </select>
    </div>
    <div class="field">
      <span>Sorgu argümanı (opsiyonel)</span>
      <input id="f-argname" value="${esc(model.call?.argName || "")}" placeholder="query" spellcheck="false" />
    </div>
    <div class="field">
      <span>Sabit argümanlar (JSON, opsiyonel)</span>
      <textarea id="f-args-json" rows="3" spellcheck="false" placeholder='{"limit": 20}'></textarea>
    </div>
    <div class="section-label">Kayıt eşleme (çapraz kurgu için anahtar)</div>
    <div class="grid-2">
      <div class="field">
        <span>Anahtar alanı</span>
        <input id="f-keyfield" value="${esc(model.map?.keyField || "")}" placeholder="match" spellcheck="false" />
      </div>
      <div class="field">
        <span>Ağırlık / güven</span>
        <input id="f-trust" type="number" min="0.1" max="5" step="0.1" value="${model.trust || 1}" />
      </div>
    </div>
    <div class="test-result" id="test-result" hidden></div>
  `;
  $("#f-args-json").value = JSON.stringify(model.call?.args || {}, null, 0).replace(/^{}$/, "");
  toggleKindSections(model.kind);
  $("#drawer").hidden = false;
  $("#drawer-backdrop").hidden = false;
  $("#f-name").focus();
}

function toggleKindSections(kind) {
  $(".only-http").hidden = kind === "stdio";
  $(".only-stdio").hidden = kind !== "stdio";
}

function closeDrawer() {
  $("#drawer").hidden = true;
  $("#drawer-backdrop").hidden = true;
  state.editing = null;
}

function collectKv(scope) {
  const out = {};
  for (const row of $$(`.kv-row`).filter((node) => node.querySelector(`[data-kv="${scope}"]`))) {
    const key = row.querySelector('[data-role="key"]').value.trim();
    const value = row.querySelector('[data-role="value"]').value;
    if (key) out[key] = value;
  }
  return out;
}

function readDrawerForm() {
  const kind = $("#f-kind").value;
  let args = {};
  const rawArgs = $("#f-args-json").value.trim();
  if (rawArgs) {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      throw new Error("Sabit argümanlar geçerli JSON değil");
    }
  }
  return {
    id: state.editing?.id || "",
    name: $("#f-name").value.trim(),
    description: $("#f-desc").value.trim(),
    kind,
    enabled: state.data.sources.find((s) => s.id === state.editing?.id)?.enabled ?? true,
    url: kind === "stdio" ? "" : $("#f-url").value.trim(),
    headers: kind === "stdio" ? {} : collectKv("header"),
    command: kind === "stdio" ? $("#f-command").value.trim() : "",
    args: kind === "stdio" ? $("#f-args").value.split(/\s+/).filter(Boolean) : [],
    cwd: kind === "stdio" ? $("#f-cwd").value.trim() : "",
    env: kind === "stdio" ? collectKv("env") : {},
    call: {
      tool: $("#f-tool").value.trim(),
      argName: $("#f-argname").value.trim(),
      args,
    },
    map: { keyField: $("#f-keyfield").value.trim(), labelField: "" },
    trust: Number($("#f-trust").value) || 1,
  };
}

async function saveSource() {
  let source;
  try {
    source = readDrawerForm();
  } catch (error) {
    return toast(error.message, "bad");
  }
  if (!source.name) return toast("Görünen ad gerekli", "bad");
  try {
    if (state.editing?.mode === "edit") {
      await api("/api/sources/" + encodeURIComponent(state.editing.id), { method: "PUT", body: { source } });
      toast("Kaynak güncellendi");
    } else {
      await api("/api/sources", { method: "POST", body: { source } });
      toast("Kaynak eklendi");
    }
    closeDrawer();
    await loadState();
  } catch (error) {
    toast(error.message, "bad");
  }
}

async function testDrawerSource() {
  let source;
  try {
    source = readDrawerForm();
  } catch (error) {
    return toast(error.message, "bad");
  }
  const box = $("#test-result");
  box.hidden = false;
  box.className = "test-result";
  box.innerHTML = '<span class="spinner"></span> Bağlanılıyor…';
  try {
    const result = await api("/api/sources/test", { method: "POST", body: { source } });
    state.probeTools = result.tools || [];
    box.className = "test-result ok";
    box.textContent = "Bağlantı başarılı · " + result.tools.length + " araç · " + result.latencyMs + "ms";
    const select = $("#f-tool");
    const selected = select.value;
    select.innerHTML =
      '<option value="">— otomatik seç —</option>' +
      state.probeTools.map((tool) => `<option value="${esc(tool.name)}">${esc(tool.name)}</option>`).join("");
    select.value = selected;
    renderProbeTools();
  } catch (error) {
    box.className = "test-result bad";
    box.textContent = "Hata: " + error.message;
  }
}

function renderProbeTools() {
  let list = $("#probe-tools");
  if (!state.probeTools.length) {
    list?.remove();
    return;
  }
  if (!list) {
    list = document.createElement("div");
    list.id = "probe-tools";
    list.className = "tool-list";
    $("#test-result").after(list);
  }
  list.innerHTML = state.probeTools
    .map(
      (tool) => `
      <div class="tool-item" data-action="pick-tool" data-name="${esc(tool.name)}">
        <span class="name">${esc(tool.name)}</span>
        <span class="desc">${esc(tool.description || "")}</span>
      </div>`,
    )
    .join("");
}

/* ---------- analyze ---------- */

function renderMarkdown(md) {
  const details = [];
  let text = md.replace(/<details>[\s\S]*?<\/details>/g, (block) => {
    details.push(block);
    return "\u0000DETAILS" + (details.length - 1) + "\u0000";
  });

  const inline = (value) =>
    esc(value)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|\s)_([^_]+)_/g, "$1<em>$2</em>");

  const lines = text.split("\n");
  const out = [];
  let listType = null;
  let tableBuffer = null;
  const closeList = () => {
    if (listType) out.push("</" + listType + ">");
    listType = null;
  };
  const flushTable = () => {
    if (!tableBuffer) return;
    const rows = tableBuffer.filter((row) => !/^\|[\s:-]+\|$/.test(row));
    const cells = rows.map((row) => row.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()));
    if (cells.length) {
      out.push("<table><thead><tr>" + cells[0].map((cell) => "<th>" + inline(cell) + "</th>").join("") + "</tr></thead><tbody>");
      for (const row of cells.slice(1)) {
        out.push("<tr>" + row.map((cell) => "<td>" + inline(cell) + "</td>").join("") + "</tr>");
      }
      out.push("</tbody></table>");
    }
    tableBuffer = null;
  };

  for (const line of lines) {
    if (/^\s*\|/.test(line)) {
      closeList();
      tableBuffer = tableBuffer || [];
      tableBuffer.push(line.trim());
      continue;
    }
    flushTable();
    if (!line.trim()) {
      closeList();
      continue;
    }
    const marker = line.match(/^\u0000DETAILS(\d+)\u0000$/);
    if (marker) {
      closeList();
      const block = details[Number(marker[1])];
      const summary = (block.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1] || "Detay";
      const body = block.replace(/<details>|<\/details>|<summary>[\s\S]*?<\/summary>/g, "").trim();
      out.push("<details><summary>" + inline(summary) + "</summary>" + renderMarkdown(body) + "</details>");
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeList();
      out.push("<h" + heading[1].length + ">" + inline(heading[2]) + "</h" + heading[1].length + ">");
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push("<li>" + inline(bullet[1]) + "</li>");
      continue;
    }
    const ordered = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ordered) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push("<li>" + inline(ordered[1]) + "</li>");
      continue;
    }
    const sub = line.match(/^\s{2,}-\s+(.*)$/);
    if (sub) {
      out.push("<li>" + inline(sub[1]) + "</li>");
      continue;
    }
    closeList();
    out.push("<p>" + inline(line) + "</p>");
  }
  flushTable();
  closeList();
  return out.join("\n");
}

function streamShell(label) {
  $("#analyze-output").innerHTML = `
    <div class="stream-box">
      <div class="stream-stage" id="stream-stage"><span class="spinner"></span> ${esc(label)}</div>
      <div class="stream-text" id="stream-text"></div>
    </div>`;
  return { stage: $("#stream-stage"), text: $("#stream-text") };
}

async function runStreamingAnalysis(body) {
  const { stage, text } = streamShell("Kaynaklardan veri toplanıyor…");
  const response = await fetch("/api/analyze/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: "Bearer " + state.token } : {}) },
    body: JSON.stringify(body),
  });
  if (response.status === 401) {
    showAuth("Panel oturumu yenilenmeli.");
    throw new Error("Yetkisiz");
  }
  if (!response.ok || !response.body) throw new Error("Akış başlatılamadı (" + response.status + ")");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamed = "";
  let payload = null;
  let failure = null;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() || "";
    for (const frame of frames) {
      const line = frame.split("\n").find((item) => item.startsWith("data: "));
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line.slice(6));
      } catch {
        continue;
      }
      if (event.type === "phase") {
        stage.innerHTML =
          '<span class="spinner"></span> ' +
          esc(event.phase === "synthesis" ? (event.model || "model") + " yazıyor…" : "Kaynaklardan veri toplanıyor…");
      } else if (event.type === "delta") {
        streamed += event.text;
        text.innerHTML = renderMarkdown(streamed);
        text.scrollTop = text.scrollHeight;
      } else if (event.type === "progress") {
        stage.innerHTML = '<span class="spinner"></span> model düşünüyor · ' + (event.reasoningChars || 0) + " karakter";
      } else if (event.type === "done") {
        payload = event.payload;
      } else if (event.type === "error") {
        failure = event.message;
      }
    }
  }
  if (!payload) throw new Error(failure || "Analiz tamamlanmadı");
  return payload;
}

async function runAnalysis() {
  if (state.busy) return;
  state.busy = true;
  const button = $('[data-action="run-analysis"]');
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span> Analiz ediliyor';
  const selected = $$("#source-picker input:checked").map((input) => input.value);
  const tolerance = $("#q-tolerance").value.trim();
  const body = {
    query: $("#q-query").value.trim(),
    sources: selected,
    tolerance: tolerance ? Number(tolerance) : undefined,
  };
  try {
    const payload = state.data.synthesis?.enabled
      ? await runStreamingAnalysis(body)
      : await api("/api/analyze", { body });
    state.analysis = payload;
    renderAnalysis(payload);
  } catch (error) {
    toast("Analiz başarısız: " + error.message, "bad");
  } finally {
    state.busy = false;
    button.disabled = false;
    button.textContent = "Analiz et";
  }
}

function renderAnalysis(payload) {
  const summary = payload.summary;
  const stats = [
    ["Kaynak", summary.sourcesOnline + "/" + summary.sourcesTotal, summary.sourcesOnline === summary.sourcesTotal ? "ok" : "warn"],
    ["Kayıt", summary.records, ""],
    ["Çelişki", summary.contradictions, summary.contradictions ? "bad" : "ok"],
    ["Anomali", summary.anomalies, summary.anomalies ? "warn" : "ok"],
    ["Tek kaynak", summary.exclusive, ""],
    ["Ortak anahtar", summary.sharedKeys, ""],
  ];
  $("#analyze-output").innerHTML = `
    <div class="stat-grid">
      ${stats.map(([label, value, cls]) => `<div class="stat ${cls}"><div class="k">${label}</div><div class="v">${value}</div></div>`).join("")}
    </div>
    <div class="report">${renderMarkdown(payload.markdown)}</div>
  `;
  $("#view-analyze").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- logs ---------- */

function logLine(entry) {
  return `<div class="log-line ${entry.level}">
    <span class="ts">${entry.ts.slice(11, 19)}</span>
    <span class="scope">${esc(entry.scope)}</span>
    <span class="msg">${esc(entry.message)}</span>
  </div>`;
}

function renderLogs() {
  const filter = state.logFilter;
  const order = { debug: 10, info: 20, warn: 30, error: 40 };
  const min = filter === "all" ? 0 : order[filter];
  const list = $("#log-list");
  const items = state.logs.filter((entry) => order[entry.level] >= min);
  list.innerHTML = items.map(logLine).join("");
  list.scrollTop = list.scrollHeight;
}

function pushLog(entry) {
  state.logs.push(entry);
  if (state.logs.length > 600) state.logs.shift();
  {
    const filter = state.logFilter;
    const order = { debug: 10, info: 20, warn: 30, error: 40 };
    if (order[entry.level] < (filter === "all" ? 0 : order[filter])) return;
    const list = $("#log-list");
    if (!list) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    list.insertAdjacentHTML("beforeend", logLine(entry));
    while (list.childElementCount > 600) list.firstElementChild.remove();
    if (atBottom) list.scrollTop = list.scrollHeight;
  }
}

let events = null;
function startStreams() {
  if (events) events.close();
  events = new EventSource("/api/events" + (state.token ? "?token=" + encodeURIComponent(state.token) : ""));
  events.onmessage = (message) => {
    try {
      pushLog(JSON.parse(message.data));
    } catch {
      /* ignore */
    }
  };
}

/* ---------- actions ---------- */

function switchView(view) {
  state.view = view;
  $$(".tab").forEach((tab) => tab.classList.toggle("is-active", tab.dataset.view === view));
  $$(".view").forEach((node) => node.classList.toggle("is-active", node.id === "view-" + view));
  if (view === "network") renderNetwork();
  if (view === "synthesis") renderSynthesis();
  if (view === "logs") renderLogs();
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast("Panoya kopyalandı");
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
    toast("Panoya kopyalandı");
  }
}

async function addDemoSources() {
  const root = state.data.runtime.root;
  const demo = [
    {
      id: "odds-alpha",
      name: "Alpha Bahis",
      description: "1X2 oranları · demo kaynak",
      kind: "stdio",
      command: "node",
      args: [root + "/demo/sources/odds-alpha.js"],
      call: { tool: "list_matches", argName: "query", args: {} },
      map: { keyField: "match" },
    },
    {
      id: "odds-beta",
      name: "Beta Exchange",
      description: "1X2 oranları · demo kaynak",
      kind: "stdio",
      command: "node",
      args: [root + "/demo/sources/odds-beta.js"],
      call: { tool: "search_odds", argName: "query", args: {} },
      map: { keyField: "match" },
    },
    {
      id: "form-index",
      name: "Form Endeksi",
      description: "takım formu ve olasılıklar · demo kaynak",
      kind: "stdio",
      command: "node",
      args: [root + "/demo/sources/form-index.js"],
      call: { tool: "team_form", argName: "query", args: {} },
      map: { keyField: "match" },
    },
  ];
  const existing = new Set(state.data.sources.map((s) => s.id));
  for (const source of demo) {
    if (existing.has(source.id)) continue;
    await api("/api/sources", { body: { source } });
  }
  await loadState();
  switchView("analyze");
  toast("Demo kaynakları yüklendi · analiz konsolundan deneyin");
}

const handlers = {
  "new-source": () => openSourceDrawer(null),
  "edit-source": (node) => {
    const source = state.data.sources.find((s) => s.id === node.dataset.id);
    if (source) openSourceDrawer(source);
  },
  "delete-source": async (node) => {
    const source = state.data.sources.find((s) => s.id === node.dataset.id);
    if (!source) return;
    if (!confirm(source.name + " kaynağı silinsin mi?")) return;
    await api("/api/sources/" + encodeURIComponent(source.id), { method: "DELETE" });
    toast("Kaynak silindi");
    await loadState();
  },
  "toggle-source": async (node) => {
    await api("/api/sources/" + encodeURIComponent(node.dataset.id) + "/toggle", { body: {} });
    await loadState();
  },
  "reconnect-source": async (node) => {
    const result = await api("/api/sources/" + encodeURIComponent(node.dataset.id) + "/reconnect", { body: {} });
    toast(
      result.ok ? "Bağlantı kuruldu · " + (result.tools || []).length + " araç" : "Bağlanamadı: " + (result.error || ""),
      result.ok ? "ok" : "bad",
    );
    await loadState();
  },
  "demo-sources": () => addDemoSources(),
  "close-drawer": () => closeDrawer(),
  "save-source": () => saveSource(),
  "test-source": () => testDrawerSource(),
  "add-kv": (node) => {
    const scope = node.dataset.scope;
    const container = scope === "header" ? $("#header-rows") : $("#env-rows");
    container.insertAdjacentHTML(
      "beforeend",
      `<div class="kv-row">
        <input data-kv="${scope}" data-role="key" placeholder="anahtar" spellcheck="false" />
        <input data-kv="${scope}" data-role="value" placeholder="değer" spellcheck="false" />
        <button class="icon-btn" data-action="remove-kv">✕</button>
      </div>`,
    );
    container.lastElementChild.querySelector("input").focus();
  },
  "remove-kv": (node) => node.closest(".kv-row").remove(),
  "pick-tool": (node) => {
    $("#f-tool").value = node.dataset.name;
    toast("Araç seçildi: " + node.dataset.name);
  },
  "copy": (node) => copyText(node.dataset.value),
  "copy-endpoint": () => copyText(state.data.urls.localStreamable),
  "copy-token": () => copyText(state.data.server.token),
  "toggle-token": () => {
    state.revealToken = !state.revealToken;
    renderNetwork();
  },
  "rotate-token": async () => {
    if (!confirm("Güvenlik token'ı yenilensin mi? Bağlı istemciler yeni token'ı kullanmalı.")) return;
    const result = await api("/api/server/rotate-token", { body: {} });
    state.token = result.token;
    localStorage.setItem("uzman_mcp_token", result.token);
    await loadState();
    startStreams();
    toast("Token yenilendi");
  },
  "save-server": async () => {
    const result = await api("/api/server", {
      method: "PUT",
      body: {
        host: $("#net-host").value.trim(),
        port: Number($("#net-port").value),
        path: $("#net-path").value.trim(),
        ssePath: $("#net-sse-path").value.trim(),
      },
    });
    await loadState();
    toast(result.restartRequired ? "Kaydedildi · sunucuyu yeniden başlatın" : "Kaydedildi", result.restartRequired ? "bad" : "ok");
  },
  "save-public": async () => {
    await api("/api/server", { method: "PUT", body: { publicBaseUrl: $("#net-public-base").value.trim() } });
    await loadState();
    toast("Dış erişim adresi kaydedildi");
  },
  "save-cors": async () => {
    const origins = $("#net-cors").value.split("\n").map((line) => line.trim()).filter(Boolean);
    await api("/api/server", { method: "PUT", body: { corsOrigins: origins } });
    await loadState();
    toast("CORS ayarları kaydedildi");
  },
  "save-analysis": async () => {
    await api("/api/analysis", {
      method: "PUT",
      body: {
        timeoutMs: Number($("#an-timeout").value),
        maxParallel: Number($("#an-parallel").value),
        tolerancePct: Number($("#an-tolerance").value),
        reportLimit: Number($("#an-limit").value),
        exposeRawTools: $("#an-raw").checked,
      },
    });
    await loadState();
    toast("Analiz ayarları kaydedildi");
  },
  "save-synthesis": async () => {
    const result = await api("/api/synthesis", { method: "PUT", body: readSynthesisForm() });
    await loadState();
    renderSynthesis();
    toast(result.synthesis.enabled ? "Sentez ayarları kaydedildi" : "Sentez katmanı kapatıldı");
  },
  "test-synthesis": async () => {
    const box = $("#syn-status");
    box.hidden = false;
    box.className = "test-result";
    box.innerHTML = '<span class="spinner"></span> Model çağrılıyor…';
    try {
      const result = await api("/api/synthesis/test", { body: { synthesis: readSynthesisForm() } });
      box.className = "test-result ok";
      box.textContent = "Bağlantı başarılı · " + result.model + " · " + result.latencyMs + "ms · yanıt: " + result.reply;
    } catch (error) {
      box.className = "test-result bad";
      box.textContent = "Hata: " + error.message;
    }
  },
  "save-meta": async () => {
    await api("/api/meta", {
      method: "PUT",
      body: {
        meta: {
          displayName: $("#meta-name").value.trim(),
          domain: $("#meta-domain").value.trim(),
          description: $("#meta-desc").value.trim(),
          language: $("#meta-lang").value,
        },
      },
    });
    await loadState();
    toast("Modül kimliği güncellendi");
  },
  "run-analysis": () => runAnalysis(),
  "clear-logs": () => {
    state.logs = [];
    renderLogs();
  },
};

document.addEventListener("click", (event) => {
  const tab = event.target.closest(".tab");
  if (tab) return switchView(tab.dataset.view);
  const node = event.target.closest("[data-action]");
  if (!node) return;
  const handler = handlers[node.dataset.action];
  if (!handler) return;
  event.preventDefault();
  Promise.resolve(handler(node)).catch((error) => toast(error.message, "bad"));
});

document.addEventListener("change", (event) => {
  if (event.target.id === "f-kind") toggleKindSections(event.target.value);
  if (event.target.id === "syn-preset") {
    const preset = SYNTH_PRESETS[event.target.value];
    if (preset) {
      $("#syn-provider").value = preset.provider;
      if (preset.baseUrl) $("#syn-base").value = preset.baseUrl;
      if (preset.model) $("#syn-model").value = preset.model;
      $("#syn-model").focus();
    }
  }
  if (event.target.id === "log-filter") {
    state.logFilter = event.target.value;
    renderLogs();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#drawer").hidden) closeDrawer();
});

/* ---------- boot ---------- */

async function boot() {
  const params = new URLSearchParams(location.search);
  const urlToken = params.get("token");
  if (urlToken) {
    state.token = urlToken;
    localStorage.setItem("uzman_mcp_token", urlToken);
    params.delete("token");
    history.replaceState(null, "", location.pathname + (params.toString() ? "?" + params : ""));
  }
  try {
    await loadState();
    $("#auth").hidden = true;
    $("#shell").hidden = false;
    state.logs = (await api("/api/logs?limit=120")).entries;
    renderLogs();
    startStreams();
  } catch (error) {
    showAuth(error.message === "Yetkisiz" ? "" : error.message);
  }
  setInterval(async () => {
    if ($("#shell").hidden) return;
    try {
      const previous = state.data;
      state.data = await api("/api/state");
      renderTopbar();
      renderSources();
      if (state.view === "network" && !state.editing) renderNetwork();
      if (previous.sources.length !== state.data.sources.length) renderSourcePicker();
    } catch {
      /* sessizce sürdür */
    }
  }, 5000);
}

boot();
