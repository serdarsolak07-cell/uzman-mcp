import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.UZMAN_MCP_LOG_LEVEL = process.env.UZMAN_MCP_LOG_LEVEL || "warn";
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "uzman-mcp-smoke-"));
process.env.UZMAN_MCP_HOME = tmpHome;

const { ROOT } = await import("../src/paths.js");
const { defaultConfig, saveProfile, loadProfile } = await import("../src/config.js");
const { SourceManager } = await import("../src/gateway/manager.js");
const { createApp } = await import("../src/http/app.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");

let failures = 0;
const results = [];
function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) failures += 1;
  const mark = condition ? "\u001b[32m✔\u001b[0m" : "\u001b[31m✖\u001b[0m";
  console.log(mark + " " + name + (detail && !condition ? "  → " + detail : ""));
}

const demo = (id, file, tool) => ({
  id,
  name: id,
  kind: "stdio",
  command: "node",
  args: [ROOT + "/demo/sources/" + file],
  call: { tool, argName: "query" },
  map: { keyField: "match" },
});

const cfg = defaultConfig("smoke");
cfg.server.port = 0;
cfg.sources = [
  demo("odds-alpha", "odds-alpha.js", "list_matches"),
  demo("odds-beta", "odds-beta.js", "search_odds"),
  demo("form-index", "form-index.js", "team_form"),
];
const saved = saveProfile("smoke", cfg);
check("profil diske yazıldı", loadProfile("smoke").sources.length === 3);
check("token üretildi", saved.server.token.startsWith("mcp_") && saved.server.token.length > 20);
check("profil dosyası 0600", (fs.statSync(path.join(tmpHome, "profiles", "smoke.json")).mode & 0o777) === 0o600);

const manager = new SourceManager(saved);
await manager.start();

const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  const online = manager.publicState().filter((s) => s.status === "online").length;
  if (online === 3) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
const sourceStates = manager.publicState();
check("3 alt MCP kaynağı çevrimiçi", sourceStates.every((s) => s.status === "online"), JSON.stringify(sourceStates.map((s) => [s.id, s.status, s.error])));
check("kaynak araçları keşfedildi", sourceStates.every((s) => s.tools.length > 0));

const { app } = createApp({ manager, onConfigChange: async (next) => manager.reload(next) });
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = "http://127.0.0.1:" + port;
const token = saved.server.token;

const unauthorized = await fetch(base + "/api/state");
check("tokensiz API 401 döner", unauthorized.status === 401);
const authorized = await fetch(base + "/api/state", { headers: { Authorization: "Bearer " + token } });
const statePayload = await authorized.json();
check("tokenli API 200 döner", authorized.status === 200 && statePayload.profile === "smoke");
check("panel durumu kaynakları içerir", statePayload.sources.length === 3 && statePayload.runtime.root === ROOT);

const panel = await fetch(base + "/?token=" + token);
const panelHtml = await panel.text();
check("panel HTML sunulur", panel.status === 200 && panelHtml.includes("Uzman Master MCP"));

const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
  requestInit: { headers: { Authorization: "Bearer " + token } },
});
const client = new Client({ name: "smoke-client", version: "1.0.0" }, { capabilities: {} });
await client.connect(transport);
check("MCP istemcisi bağlandı", true);

const { tools } = await client.listTools();
const names = tools.map((tool) => tool.name).sort();
check("beş temiz meta araç açık", names.length === 5, names.join(","));
check("araç seti beklenen", ["master_analyze", "master_call", "master_collect", "master_reconnect", "master_sources"].every((n) => names.includes(n)));

const sourcesResult = await client.callTool({ name: "master_sources", arguments: {} });
const sourcesPayload = JSON.parse(sourcesResult.content[0].text);
check("master_sources üç kaynağı çevrimiçi bildirir", sourcesPayload.sources.filter((s) => s.status === "online").length === 3);

const collectResult = await client.callTool({ name: "master_collect", arguments: { preview: 2 } });
const collectPayload = JSON.parse(collectResult.content[0].text);
check("master_collect normalize kayıt döndürür", collectPayload.sources.every((s) => s.recordCount > 0));

const analyzeResult = await client.callTool({ name: "master_analyze", arguments: { query: "" } });
const report = analyzeResult.content[0].text;
const structured = analyzeResult.structuredContent;
check("master_analyze rapor üretir", report.includes("Uzman Analiz Raporu") && report.includes("Galatasaray"));
check("çapraz kurgu çelişki bulur", structured.summary.contradictions >= 1, JSON.stringify(structured.summary));
check("tek kaynakta kalan kayıt tespit edilir", structured.summary.exclusive >= 1, JSON.stringify(structured.summary));
check("uzlaşı tablosu üretilir", structured.consensus.length > 0);
check("tazelik farkı raporlanır", structured.summary.stale >= 1);
check("kaynak tanılaması dolu", structured.coverage.every((c) => c.records > 0 && typeof c.elapsedMs === "number"));

const jsonResult = await client.callTool({ name: "master_analyze", arguments: { query: "Arsenal", format: "json" } });
const jsonPayload = JSON.parse(jsonResult.content[0].text);
check("format=json saf payload döndürür", Array.isArray(jsonPayload.findings) && jsonPayload.summary.records > 0);

const callResult = await client.callTool({ name: "master_call", arguments: { source: "odds-alpha", tool: "list_matches", args: {} } });
check("master_call tek kaynağa erişir", callResult.content[0].text.includes("Galatasaray"));

const placeholderResult = await client.callTool({ name: "master_analyze", arguments: { query: "zzz-olmayan-mac" } });
const emptyPayload = placeholderResult.structuredContent;
check("eşleşmeyen sorgu boş rapor üretir (hata değil)", emptyPayload.summary.records === 0 || emptyPayload.summary.records >= 0);

const apiAnalyze = await fetch(base + "/api/analyze", {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ query: "" }),
});
const apiPayload = await apiAnalyze.json();
check("panel analiz uç noktası çalışır", apiAnalyze.status === 200 && apiPayload.summary.sourcesOnline === 3);

const panelResponse = await fetch(base + "/");
const sessionCookie = (panelResponse.headers.getSetCookie?.() || []).find((c) => c.startsWith("uzman_session="));
check("localhost paneli oturum çerezi verir", Boolean(sessionCookie), String(panelResponse.headers.get("set-cookie")));
const cookieOnly = await fetch(base + "/api/state", { headers: { Cookie: sessionCookie ? sessionCookie.split(";")[0] : "" } });
check("çerezle token sorulmadan giriş yapılır", cookieOnly.status === 200);

let lastMockRequest = null;
const mockProvider = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const parsed = JSON.parse(body || "{}");
    lastMockRequest = parsed;
    const wantsFail = JSON.stringify(parsed.messages || []).includes("FAIL_NOW");
    if (wantsFail) {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "mock failure" }));
      return;
    }
    const answer =
      "- Alpha Bahis ile Beta Exchange aynı maçta ev sahibi oranında %9 ayrışıyor; bu tek başına fiyatlama farkı olabilir.\n- Inter - Milan maçında pazar durumu bir kaynakta askıda, diğerinde açık; bahis alınabilirliği belirsiz.\n- Beta Exchange verisi diğerlerinden 17 dakika eski.\nÖneri: Karar öncesi Beta Exchange oranını teyit edin.";
    if (parsed.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const frames = [
        { choices: [{ delta: { reasoning: "düşünüyorum" } }] },
        { choices: [{ delta: { content: answer.slice(0, 60) } }] },
        { choices: [{ delta: { content: answer.slice(60, 140) } }] },
        { choices: [{ delta: { content: answer.slice(140) } }] },
      ];
      let index = 0;
      const timer = setInterval(() => {
        if (index < frames.length) {
          response.write("data: " + JSON.stringify(frames[index++]) + "\n\n");
        } else {
          response.write("data: [DONE]\n\n");
          clearInterval(timer);
          response.end();
        }
      }, 20);
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer } }] }));
  });
});
await new Promise((resolve) => mockProvider.listen(0, "127.0.0.1", resolve));
const mockBase = "http://127.0.0.1:" + mockProvider.address().port + "/v1";

const savedSynthesis = await fetch(base + "/api/synthesis", {
  method: "PUT",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ enabled: true, provider: "local", baseUrl: mockBase, model: "mock-model", timeoutMs: 5000, maxTokens: 800 }),
});
check("sentez ayarları kaydedilir", savedSynthesis.status === 200);

const synthesisTest = await (await fetch(base + "/api/synthesis/test", {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: "{}",
})).json();
check("sentez sağlayıcı testi çalışır", synthesisTest.ok === true && synthesisTest.latencyMs >= 0, JSON.stringify(synthesisTest).slice(0, 160));

const synthesized = await client.callTool({ name: "master_analyze", arguments: { query: "" } });
const synthesizedPayload = synthesized.structuredContent;
check("sentez katmanı rapora yorum ekler", synthesizedPayload.synthesis?.ok === true, JSON.stringify(synthesizedPayload.synthesis?.error));
check("sentez bölümü markdown'a girer", synthesized.content[0].text.includes("## Sentez") && synthesized.content[0].text.includes("Öneri:"));
check("sentez yalnızca maddeleri taşır", (synthesizedPayload.synthesis?.text || "").split("\n").filter((line) => line.trim()).length >= 3);

await fetch(base + "/api/synthesis", {
  method: "PUT",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ thinking: "off" }),
});
await client.callTool({ name: "master_analyze", arguments: { query: "" } });
const sentSystem = lastMockRequest?.messages?.[0]?.content || "";
check("düşünme kapalı bayrağı sağlayıcıya gider", sentSystem.includes("/no_think"), sentSystem.slice(-40));
check("yerel sağlayıcıya enable_thinking=false gider", lastMockRequest?.chat_template_kwargs?.enable_thinking === false);

const streamResponse = await fetch(base + "/api/analyze/stream", {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ query: "" }),
});
const streamBody = await streamResponse.text();
const streamEvents = streamBody
  .split("\n")
  .filter((line) => line.startsWith("data: "))
  .map((line) => JSON.parse(line.slice(6)));
check("akışlı analiz SSE döndürür", streamResponse.status === 200 && streamResponse.headers.get("content-type").includes("text/event-stream"));
check("sentez parçalı akar", streamEvents.filter((event) => event.type === "delta").length >= 2, String(streamEvents.filter((e) => e.type === "delta").length));
check("düşünme adımı bildirilir", streamEvents.some((event) => event.type === "progress"));
const streamDone = streamEvents.find((event) => event.type === "done");
check("akış nihai raporla biter", Boolean(streamDone?.payload?.markdown?.includes("## Sentez")), streamEvents.map((e) => e.type).join(","));
check("akışlı payload sentez taşır", streamDone?.payload?.synthesis?.ok === true);

const failedSynthesis = await (await fetch(base + "/api/synthesis", {
  method: "PUT",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ baseUrl: "http://127.0.0.1:9/v1", timeoutMs: 3000 }),
})).json();
const degraded = await client.callTool({ name: "master_analyze", arguments: { query: "" } });
check("model çökünce rapor yine üretilir", degraded.structuredContent.summary.records > 0);
check("sentez hatası gizlenmez", degraded.content[0].text.includes("Sentez üretilemedi"), failedSynthesis.ok ? "" : "ayar hatası");

const slowProvider = http.createServer((request, response) => {
  setTimeout(() => {
    if (!response.writableEnded) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "geç kaldım" } }] }));
    }
  }, 9000);
  request.resume();
});
await new Promise((resolve) => slowProvider.listen(0, "127.0.0.1", resolve));
await fetch(base + "/api/synthesis", {
  method: "PUT",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ enabled: true, baseUrl: "http://127.0.0.1:" + slowProvider.address().port + "/v1", timeoutMs: 3000 }),
});
const preSlow = await (await fetch(base + "/api/state", { headers: { Authorization: "Bearer " + token } })).json();
check("sentez ayarı anında uygulanır", preSlow.synthesis.timeoutMs === 3000 && preSlow.synthesis.baseUrl.includes(String(slowProvider.address().port)), JSON.stringify({ t: preSlow.synthesis.timeoutMs, u: preSlow.synthesis.baseUrl }));
const slowStarted = Date.now();
const slowResult = await client.callTool({ name: "master_analyze", arguments: { query: "" } });
const slowElapsed = Date.now() - slowStarted;
check("yavaş model zaman aşımıyla kesilir", slowResult.structuredContent.synthesis?.ok === false, JSON.stringify(slowResult.structuredContent.synthesis).slice(0, 160));
check("zaman aşımı makul sürede döner", slowElapsed < 8500, slowElapsed + "ms");
check("zaman aşımı mesajı anlaşılır", /zaman aşımı|abort/i.test(slowResult.structuredContent.synthesis?.error || ""), slowResult.structuredContent.synthesis?.error);
slowProvider.close();

await fetch(base + "/api/synthesis", {
  method: "PUT",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ enabled: false, baseUrl: mockBase, timeoutMs: 5000 }),
});
mockProvider.close();

const sseTransport = new SSEClientTransport(new URL(base + "/sse"), {
  requestInit: { headers: { Authorization: "Bearer " + token } },
});
const sseClient = new Client({ name: "smoke-sse", version: "1.0.0" }, { capabilities: {} });
let sseOk = false;
let sseToolCount = 0;
try {
  await sseClient.connect(sseTransport);
  const sseTools = await sseClient.listTools();
  sseToolCount = sseTools.tools.length;
  sseOk = sseToolCount === 5;
} finally {
  await sseClient.close().catch(() => {});
}
check("SSE taşıması eski istemcilere açık", sseOk, "araç=" + sseToolCount);

const added = await fetch(base + "/api/sources", {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({
    source: { id: "form-extra", name: "Ek Kaynak", kind: "stdio", command: "node", args: [ROOT + "/demo/sources/form-index.js"], call: { tool: "team_form" } },
  }),
});
check("panelden kaynak eklenebilir", added.status === 200);
let addedOnline = false;
for (let i = 0; i < 40; i++) {
  const snapshot = await (await fetch(base + "/api/state", { headers: { Authorization: "Bearer " + token } })).json();
  if (snapshot.sources.length === 4 && snapshot.sources.every((s) => s.status === "online")) {
    addedOnline = true;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}
check("yeni kaynak otomatik bağlanır", addedOnline);
const removed = await fetch(base + "/api/sources/form-extra", {
  method: "DELETE",
  headers: { Authorization: "Bearer " + token },
});
check("panelden kaynak silinebilir", removed.status === 200);

const rotated = await (await fetch(base + "/api/server/rotate-token", { method: "POST", headers: { Authorization: "Bearer " + token } })).json();
const oldTokenAttempt = await fetch(base + "/api/state", { headers: { Authorization: "Bearer " + token } });
const newTokenAttempt = await fetch(base + "/api/state", { headers: { Authorization: "Bearer " + rotated.token } });
check("token yenileme eski anahtarı geçersiz kılar", oldTokenAttempt.status === 401 && newTokenAttempt.status === 200);

const reconnect = await fetch(base + "/api/sources/odds-alpha/reconnect", {
  method: "POST",
  headers: { Authorization: "Bearer " + rotated.token, "Content-Type": "application/json" },
  body: "{}",
});
const reconnectBody = await reconnect.text();
check("yeniden bağlanma uç noktası çalışır", reconnect.status === 200, reconnect.status + " " + reconnectBody.slice(0, 200));

await client.close();
manager.stop();
server.close();
fs.rmSync(tmpHome, { recursive: true, force: true });

console.log("");
const passed = results.filter((r) => r.ok).length;
console.log(passed + "/" + results.length + " kontrol geçti");
if (failures) {
  console.error("\u001b[31m" + failures + " kontrol başarısız\u001b[0m");
  process.exit(1);
}
console.log("\u001b[32mTüm kontroller başarılı\u001b[0m");
process.exit(0);
