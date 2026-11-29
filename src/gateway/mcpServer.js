import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runAnalysis, collect, pickTool } from "./analyze.js";
import { extractPayload, toRecords } from "./normalize.js";
import { log } from "../log.js";

const SERVER_INFO = { name: "uzman-master-mcp", version: "1.0.0" };

function textResult(text, structured) {
  return structured
    ? { content: [{ type: "text", text }], structuredContent: structured }
    : { content: [{ type: "text", text }] };
}

function errorResult(message) {
  return { content: [{ type: "text", text: "Hata: " + message }], isError: true };
}

function domainBrief(cfg) {
  const lines = [];
  lines.push(cfg.meta.displayName + " — " + (cfg.meta.domain || "uzman modülü"));
  if (cfg.meta.description) lines.push(cfg.meta.description);
  const enabled = cfg.sources.filter((s) => s.enabled);
  lines.push("");
  lines.push("Bu modül " + enabled.length + " veri kaynağını tek bir MCP kapısında toplar.");
  lines.push("Kullanım: analiz için `master_analyze` çağır; alt kaynaklara doğrudan erişim gerekirse `master_call` kullan.");
  return lines.join("\n");
}

export function createMasterServer(manager) {
  const cfg = manager.config;
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: {}, logging: {} },
    instructions:
      domainBrief(cfg) +
      "\n\nBu sunucu alana özel (domain-specific) bir Uzman Master MCP'dir. Ham veri toplama, normalizasyon ve kaynaklar arası çapraz kurgu sunucu tarafında yapılır; dönen rapor doğrudan kullanılabilir.",
  });

  server.registerTool(
    "master_analyze",
    {
      title: "Uzman analiz (çapraz kurgu)",
      description:
        "Tüm bağlı alt kaynaklardan eşzamanlı veri toplar, normalleştirir, kaynaklar arası çelişki/anomali/tazelik ve tek kaynakta kalan fırsatları tespit eder; doğrulanmış uzlaşı değerleriyle tek bir nihai rapor döndürür. Sentez katmanı açıksa rapora model yorumu da eklenir. Ham veri yerine bu aracı kullanın.",
      inputSchema: {
        query: z.string().describe("Analiz brifi: hangi varlık/konu incelenecek (kaynakların sorgu parametresine iletilir)"),
        sources: z.array(z.string()).optional().describe("Yalnızca bu kaynak id'leri kullanılsın (boş = tümü)"),
        fields: z.array(z.string()).optional().describe("Yalnızca bu alanlardaki çelişkiler raporlansın (örn. ['home_odds','draw_odds'])"),
        tolerance: z.number().optional().describe("Sayısal uyuşma toleransı, yüzde (varsayılan profil ayarı: 2)"),
        limit: z.number().int().min(1).max(100).optional().describe("Uzlaşı tablosunda gösterilecek anahtar sayısı"),
        format: z.enum(["markdown", "json"]).optional().describe("Rapor formatı (varsayılan markdown)"),
        synthesize: z.boolean().optional().describe("LLM sentez yorumunu bu çağrı için zorla aç (true) veya kapat (false)"),
        language: z.enum(["tr", "en"]).optional().describe("Rapor dili"),
      },
    },
    async ({ query, sources, fields, tolerance, limit, format, language, synthesize }) => {
      const current = manager.config;
      try {
        const payload = await runAnalysis({
          manager,
          cfg: current,
          query: query || "",
          sourceIds: sources || [],
          tolerance,
          fields,
          limit,
          format,
          language,
          synthesize,
        });
        log.info("mcp", "master_analyze · " + payload.summary.sourcesOnline + "/" + payload.summary.sourcesTotal + " kaynak · " + payload.summary.records + " kayıt · " + payload.findings.length + " bulgu");
        if (format === "json") return textResult(JSON.stringify(payload, null, 2), payload);
        if (payload.summary.sourcesOnline === 0) return errorResult("hiçbir kaynağa ulaşılamadı\n\n" + payload.markdown);
        return textResult(payload.markdown, payload);
      } catch (error) {
        log.error("mcp", "master_analyze hatası: " + error.message);
        return errorResult(error.message);
      }
    },
  );

  server.registerTool(
    "master_collect",
    {
      title: "Ham toplama (normalize edilmiş kayıtlar)",
      description:
        "Çapraz kurgu yapmadan, her kaynaktan gelen veriyi normalize edilmiş kayıtlar halinde döndürür. Şema keşfi ve hata ayıklama içindir; kullanıcıya rapor sunmak için master_analyze tercih edilmelidir.",
      inputSchema: {
        query: z.string().optional().describe("Kaynaklara iletilecek sorgu"),
        sources: z.array(z.string()).optional().describe("Yalnızca bu kaynak id'leri"),
        preview: z.number().int().min(1).max(50).optional().describe("Kaynak başına gösterilecek kayıt sayısı (varsayılan 5)"),
      },
    },
    async ({ query, sources, preview }) => {
      try {
        const collected = await collect({ manager, cfg: manager.config, query: query || "", sourceIds: sources || [] });
        const limit = preview ?? 5;
        const payload = {
          query: query || null,
          sources: collected.map((bucket) => ({
            sourceId: bucket.source.id,
            sourceName: bucket.source.name,
            status: bucket.diagnostic.status,
            tool: bucket.diagnostic.tool,
            args: bucket.diagnostic.args,
            queryField: bucket.diagnostic.queryField,
            recordCount: bucket.records.length,
            elapsedMs: bucket.diagnostic.elapsedMs,
            error: bucket.diagnostic.error,
            keyField: bucket.records.length ? undefined : null,
            records: bucket.records.slice(0, limit),
          })),
        };
        return textResult(JSON.stringify(payload, null, 2), payload);
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  server.registerTool(
    "master_call",
    {
      title: "Tek kaynağa doğrudan çağrı",
      description:
        "Belirli bir alt MCP kaynağındaki bir aracı doğrudan çağırır. Kaçış kapısı: özel parametreler veya standart dışı araçlar için kullanın; normal analizde master_analyze yeterlidir.",
      inputSchema: {
        source: z.string().describe("Kaynak id (master_sources ile listelenir)"),
        tool: z.string().describe("Alt kaynaktaki araç adı"),
        args: z.record(z.any()).optional().describe("Araç argümanları"),
      },
    },
    async ({ source, tool, args }) => {
      try {
        const result = await manager.callTool(source, tool, args || {});
        const { value, notes } = extractPayload(result);
        const records = toRecords(value, { maxRecords: 50 });
        const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
        return textResult(text + (notes.length ? "\n\n_not: " + notes.join("; ") + "_" : ""), { source, tool, records });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  server.registerTool(
    "master_sources",
    {
      title: "Kaynak durumu",
      description:
        "Bu Master MCP'ye bağlı alt kaynakların canlı durumunu (çevrimiçi/çevrimdışı, araç listesi, gecikme, hata) ve modülün analiz yeteneğini döndürür.",
      inputSchema: {},
    },
    async () => {
      const cfg = manager.config;
      const payload = {
        profile: cfg.profile,
        domain: cfg.meta.domain || null,
        endpoint: { path: cfg.server.path, ssePath: cfg.server.ssePath, port: cfg.server.port },
        analysis: {
          tolerancePct: cfg.analysis.tolerancePct,
          timeoutMs: cfg.analysis.timeoutMs,
          maxParallel: cfg.analysis.maxParallel,
        },
        synthesis: cfg.synthesis.enabled
          ? { enabled: true, provider: cfg.synthesis.provider, model: cfg.synthesis.model }
          : { enabled: false },
        sources: manager.publicState().map((state) => ({
          id: state.id,
          name: state.name,
          kind: state.kind,
          enabled: state.enabled,
          status: state.status,
          latencyMs: state.latencyMs,
          tools: state.tools.map((tool) => tool.name),
          defaultTool: pickTool(cfg.sources.find((s) => s.id === state.id) || {}, state.tools) || null,
          error: state.error,
          calls: state.calls,
          failures: state.failures,
        })),
      };
      return textResult(JSON.stringify(payload, null, 2), payload);
    },
  );

  server.registerTool(
    "master_reconnect",
    {
      title: "Kaynağı yeniden bağla",
      description: "Çevrimdışı görünen bir alt kaynağa yeniden bağlanmayı dener (tüm kaynaklar için kaynak boş bırakılır).",
      inputSchema: {
        source: z.string().optional().describe("Kaynak id; boş bırakılırsa tüm etkin kaynaklar denenir"),
      },
    },
    async ({ source }) => {
      const targets = source ? [source] : manager.config.sources.filter((s) => s.enabled).map((s) => s.id);
      const results = [];
      for (const id of targets) {
        try {
          const { ok, state } = await manager.reconnect(id);
          results.push({ id, ok, status: state?.status || "unknown", error: state?.error || null, tools: (state?.tools || []).length });
        } catch (error) {
          results.push({ id, ok: false, error: error.message });
        }
      }
      return textResult(JSON.stringify({ results }, null, 2), { results });
    },
  );

  if (cfg.analysis.exposeRawTools) {
    for (const src of cfg.sources.filter((s) => s.enabled)) {
      const state = manager.stateOf(src.id);
      for (const tool of state?.tools || []) {
        server.registerTool(
          src.id + "__" + tool.name,
          {
            title: src.name + " · " + tool.name,
            description: "Ham alt araç (" + src.name + "): " + (tool.description || ""),
            inputSchema: { arguments: z.record(z.any()).optional().describe("Alt araca iletilecek argümanlar") },
          },
          async ({ arguments: args }) => {
            try {
              const result = await manager.callTool(src.id, tool.name, args || {});
              const { value } = extractPayload(result);
              return textResult(typeof value === "string" ? value : JSON.stringify(value, null, 2));
            } catch (error) {
              return errorResult(error.message);
            }
          },
        );
      }
    }
  }

  return server;
}
