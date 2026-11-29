import { extractPayload, toRecords, deriveKey } from "./normalize.js";
import { isNumericLike, isDateLike, parseNumeric, toEpoch, normalizeKey, median, mode, round, truncate } from "../util.js";
import { synthesize as runSynthesis } from "./synthesis.js";

const TOOL_PREFERENCE = /(search|query|find|list|get|fetch|read|odds|data|matches|analyze|summary)/i;
const QUERY_FIELD_NAMES = ["query", "q", "search", "keyword", "keywords", "term", "text", "prompt"];
const ID_LIKE = /(^|[._])(id|uuid|guid|hash|url|href|link|path|slug|code)$/i;
const TIME_LIKE = /(^|[._])(updated|update|timestamp|ts|time|date|as_of|fetched|created)(_at)?$/i;
const COMPARABLE_TEXT = new Set([
  "status",
  "state",
  "result",
  "outcome",
  "winner",
  "venue",
  "city",
  "country",
  "market",
  "side",
  "direction",
  "trend",
  "rating",
  "signal",
  "recommendation",
  "decision",
  "availability",
  "in_stock",
  "league",
  "stage",
  "round",
]);

const LABELS = {
  tr: {
    title: "Uzman Analiz Raporu",
    query: "Sorgu",
    generated: "Üretim",
    summary: "Özet",
    contradictions: "Çelişkiler",
    anomalies: "Anomaliler",
    exclusive: "Tek Kaynakta Olanlar",
    consensus: "Uzlaşı (doğrulanmış değerler)",
    synthesis: "Sentez (model yorumu)",
    staleness: "Tazelik (eskimiş veri)",
    sources: "Kaynak Durumu",
    diagnostics: "Toplama Tanılama",
    none: "kayıt yok",
    online: "çevrimiçi",
    offline: "çevrimdışı",
    records: "kayıt",
    shared: "ortak anahtar",
    agreement: "uyuşma",
    field: "Alan",
    key: "Anahtar",
    value: "Değer",
    status: "Durum",
    note: "Not",
    latency: "Gecikme",
    noFindings: "Çelişki veya anomali bulunamadı.",
    confidence: "güven",
    source: "Kaynak",
    error: "Hata",
    staleWarning: "Kaynaklar arasında zaman farkı var",
  },
  en: {
    title: "Expert Analysis Report",
    query: "Query",
    generated: "Generated",
    summary: "Summary",
    contradictions: "Contradictions",
    anomalies: "Anomalies",
    exclusive: "Single-source findings",
    consensus: "Consensus (verified values)",
    synthesis: "Synthesis (model review)",
    staleness: "Freshness (stale data)",
    sources: "Source status",
    diagnostics: "Collection diagnostics",
    none: "no records",
    online: "online",
    offline: "offline",
    records: "records",
    shared: "shared keys",
    agreement: "agreement",
    field: "Field",
    key: "Key",
    value: "Value",
    status: "Status",
    note: "Note",
    latency: "Latency",
    noFindings: "No contradictions or anomalies found.",
    confidence: "confidence",
    source: "Source",
    error: "Error",
    staleWarning: "Sources disagree on freshness",
  },
};

function labelsFor(language) {
  return LABELS[language] || LABELS.tr;
}

function fillTemplate(value, vars) {
  if (typeof value === "string") {
    return value.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
    );
  }
  if (Array.isArray(value)) return value.map((item) => fillTemplate(item, vars));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) out[key] = fillTemplate(val, vars);
    return out;
  }
  return value;
}

function hasPlaceholder(value) {
  if (typeof value === "string") return /\{\{\s*query\s*\}\}/.test(value);
  if (Array.isArray(value)) return value.some(hasPlaceholder);
  if (value && typeof value === "object") return Object.values(value).some(hasPlaceholder);
  return false;
}

export function pickTool(source, tools = []) {
  if (source.call?.tool) {
    const found = tools.find((t) => t.name === source.call.tool);
    return found ? found.name : source.call.tool;
  }
  if (!tools.length) return "";
  const preferred = tools.find((t) => TOOL_PREFERENCE.test(t.name));
  return (preferred || tools[0]).name;
}

export function buildArgs(source, tool, query) {
  const vars = { query: query ?? "", today: new Date().toISOString().slice(0, 10) };
  const template = source.call?.args && typeof source.call.args === "object" ? source.call.args : {};
  const args = fillTemplate(template, vars);
  if (!query) return { args, queryField: null };
  if (hasPlaceholder(template)) return { args, queryField: "{{query}}" };
  if (source.call?.argName) {
    args[source.call.argName] = query;
    return { args, queryField: source.call.argName };
  }
  const properties = tool?.inputSchema?.properties || {};
  const guess = QUERY_FIELD_NAMES.find((name) => properties[name] && (properties[name].type === "string" || !properties[name].type));
  if (guess) {
    args[guess] = query;
    return { args, queryField: guess };
  }
  return { args, queryField: null };
}

function numericFieldsOf(record) {
  const out = {};
  for (const [key, value] of Object.entries(record)) {
    if (ID_LIKE.test(key) || TIME_LIKE.test(key)) continue;
    if (isNumericLike(value)) {
      const n = parseNumeric(value);
      if (n !== null) out[key] = n;
    }
  }
  return out;
}

export async function collect({ manager, cfg, query, sourceIds }) {
  const selected = cfg.sources.filter((src) => src.enabled && (!sourceIds?.length || sourceIds.includes(src.id)));
  const results = await Promise.all(
    selected.map(async (src) => {
      const state = manager.stateOf(src.id);
      const tools = state?.tools || [];
      const toolName = pickTool(src, tools);
      const tool = tools.find((t) => t.name === toolName) || null;
      const { args, queryField } = buildArgs(src, tool, query);
      const startedAt = Date.now();
      const diagnostic = {
        sourceId: src.id,
        sourceName: src.name,
        status: state?.status || "unknown",
        tool: toolName || null,
        args,
        queryField,
        elapsedMs: 0,
        recordCount: 0,
        notes: [],
        error: null,
      };
      if (!toolName) {
        diagnostic.error = "kaynakta araç bulunamadı (bağlı mı?)";
        return { source: src, records: [], diagnostic };
      }
      try {
        const result = await manager.callTool(src.id, toolName, args);
        const { value, notes } = extractPayload(result);
        diagnostic.notes = notes;
        const records = toRecords(value, { maxRecords: cfg.analysis.maxRecordsPerSource });
        diagnostic.recordCount = records.length;
        return { source: src, records, diagnostic };
      } catch (error) {
        diagnostic.error = error?.message || String(error);
        return { source: src, records: [], diagnostic };
      } finally {
        diagnostic.elapsedMs = Date.now() - startedAt;
      }
    }),
  );
  return results;
}

function spread(values, medianValue) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (!medianValue) return max - min === 0 ? 0 : Infinity;
  return Math.abs(max - min) / Math.abs(medianValue);
}

function encodeFinding(finding) {
  return {
    type: finding.type,
    severity: finding.severity,
    key: finding.label || finding.key,
    field: finding.field || null,
    values: finding.values,
    median: finding.median ?? null,
    deltaPct: finding.deltaPct ?? null,
    agreement: round(finding.agreement ?? 0, 3),
    sources: finding.sources,
  };
}

export function crossReference({ collected, cfg, tolerancePct, fieldFilter }) {
  const tolerance = Math.max(0, tolerancePct) / 100;
  const entries = [];
  const coverage = [];
  const sourceEpochs = new Map();

  for (const bucket of collected) {
    const source = bucket.source;
    const seenKeys = new Set();
    let exclusiveCandidates = 0;
    for (const record of bucket.records) {
      const { key, label, keyField } = deriveKey(record, source);
      if (!key) {
        exclusiveCandidates += 1;
        continue;
      }
      seenKeys.add(key);
      entries.push({ sourceId: source.id, sourceName: source.name, trust: source.trust, key, label, keyField, record });
      for (const [field, value] of Object.entries(record)) {
        if (!TIME_LIKE.test(field) || !isDateLike(value)) continue;
        const epoch = toEpoch(value);
        if (epoch === null) continue;
        if (!sourceEpochs.has(field)) sourceEpochs.set(field, new Map());
        const perSource = sourceEpochs.get(field);
        if (!perSource.has(source.id)) perSource.set(source.id, { sourceName: source.name, epochs: [] });
        perSource.get(source.id).epochs.push(epoch);
      }
    }
    coverage.push({
      sourceId: source.id,
      sourceName: source.name,
      records: bucket.records.length,
      keys: seenKeys.size,
      keyField: bucket.records.length ? deriveKey(bucket.records[0], source).keyField : null,
      exclusive: 0,
      shared: 0,
      error: bucket.diagnostic.error,
      elapsedMs: bucket.diagnostic.elapsedMs,
    });
  }

  const groups = new Map();
  for (const entry of entries) {
    if (!groups.has(entry.key)) groups.set(entry.key, []);
    groups.get(entry.key).push(entry);
  }

  const findings = [];
  const consensus = [];
  const allowField = (field) => {
    if (!fieldFilter?.length) return true;
    const norm = normalizeKey(field);
    return fieldFilter.some((f) => normalizeKey(f) === norm);
  };

  for (const [key, group] of groups) {
    const sources = [...new Set(group.map((e) => e.sourceId))];
    const label = group[0].label || key;
    if (sources.length === 1) {
      const cov = coverage.find((c) => c.sourceId === sources[0]);
      if (cov) cov.exclusive += 1;
      continue;
    }
    for (const cov of coverage) if (sources.includes(cov.sourceId)) cov.shared += 1;

    const fieldValues = new Map();
    for (const entry of group) {
      for (const [field, value] of Object.entries(numericFieldsOf(entry.record))) {
        if (!fieldValues.has(field)) fieldValues.set(field, []);
        fieldValues.get(field).push({ sourceId: entry.sourceId, sourceName: entry.sourceName, value });
      }
    }

    const groupConsensus = { key: label, sources: sources.length, fields: {} };

    for (const [field, allValues] of fieldValues) {
      if (!allowField(field)) continue;
      const bySource = new Map();
      for (const item of allValues) if (!bySource.has(item.sourceId)) bySource.set(item.sourceId, item);
      const values = [...bySource.values()];
      if (values.length < 2) continue;
      const nums = values.map((v) => v.value);
      const medianValue = median(nums);
      const relSpread = spread(nums, medianValue);
      const epsilon = Math.max(Math.abs(medianValue) * tolerance, 1e-9);
      const agreeing = values.filter((v) => Math.abs(v.value - medianValue) <= epsilon);
      const agreement = agreeing.length / values.length;

      if (relSpread <= tolerance) {
        groupConsensus.fields[field] = { value: round(medianValue, 4), agreement: round(agreement, 3), count: values.length };
        continue;
      }
      if (agreement >= (values.length - 1) / values.length && values.length >= 3) {
        const deviants = values.filter((v) => !agreeing.includes(v));
        findings.push({
          type: "anomaly",
          severity: 2,
          key,
          label,
          field,
          values: values.map((v) => ({ source: v.sourceName, value: v.value })),
          median: round(medianValue, 4),
          deltaPct: round(((Math.max(...nums) - Math.min(...nums)) / Math.abs(medianValue || 1)) * 100, 2),
          agreement,
          sources: values.map((v) => v.sourceName),
          message: deviants.map((v) => v.sourceName).join(", ") + " diğer kaynaklardan sapıyor",
        });
      } else {
        findings.push({
          type: "contradiction",
          severity: 3,
          key,
          label,
          field,
          values: values.map((v) => ({ source: v.sourceName, value: v.value })),
          median: round(medianValue, 4),
          deltaPct: round(((Math.max(...nums) - Math.min(...nums)) / Math.abs(medianValue || 1)) * 100, 2),
          agreement,
          sources: values.map((v) => v.sourceName),
          message: "kaynaklar aynı alan için farklı değer veriyor",
        });
      }
    }

    const textFields = new Map();
    for (const entry of group) {
      for (const [field, value] of Object.entries(entry.record)) {
        if (!COMPARABLE_TEXT.has(field.toLowerCase()) && !/(status|state|outcome|result|venue|winner|availability)$/i.test(field)) continue;
        if (typeof value !== "string" || !value.trim() || value.length > 80) continue;
        if (!textFields.has(field)) textFields.set(field, []);
        textFields.get(field).push({ sourceId: entry.sourceId, sourceName: entry.sourceName, value: value.trim() });
      }
    }
    for (const [field, values] of textFields) {
      if (!allowField(field)) continue;
      if (values.length < 2) continue;
      const distinct = new Set(values.map((v) => normalizeKey(v.value)));
      if (distinct.size < 2) {
        groupConsensus.fields[field] = { value: values[0].value, agreement: 1, count: values.length };
        continue;
      }
      const summary = mode(values.map((v) => v.value));
      findings.push({
        type: "contradiction",
        severity: 2,
        key,
        label,
        field,
        values: values.map((v) => ({ source: v.sourceName, value: v.value })),
        median: summary.value,
        deltaPct: null,
        agreement: summary.count / values.length,
        sources: values.map((v) => v.sourceName),
        message: "metin alanında kaynaklar uyuşmuyor",
      });
      groupConsensus.fields[field] = { value: summary.value, agreement: round(summary.count / values.length, 3), count: values.length };
    }

    if (Object.keys(groupConsensus.fields).length && groupConsensus.fields && sources.length >= 2) {
      const agreements = Object.values(groupConsensus.fields).map((f) => f.agreement ?? 0);
      consensus.push({
        key: label,
        sources,
        fields: groupConsensus.fields,
        confidence: round(agreements.reduce((a, b) => a + b, 0) / agreements.length, 3),
      });
    }
  }

  for (const [field, perSource] of sourceEpochs) {
    const stats = [...perSource.values()].map((entry) => ({ sourceName: entry.sourceName, epoch: median(entry.epochs) }));
    if (stats.length < 2) continue;
    const newest = stats.reduce((a, b) => (a.epoch >= b.epoch ? a : b));
    const oldest = stats.reduce((a, b) => (a.epoch <= b.epoch ? a : b));
    const skewMs = newest.epoch - oldest.epoch;
    if (skewMs < 60000) continue;
    const stale = stats.filter((item) => newest.epoch - item.epoch >= Math.max(60000, skewMs * 0.5));
    findings.push({
      type: "staleness",
      severity: 1,
      key: "$freshness:" + field,
      label: "tüm kayıtlar",
      field,
      values: stats
        .sort((a, b) => b.epoch - a.epoch)
        .map((item) => ({ source: item.sourceName, value: new Date(item.epoch).toISOString().slice(0, 16).replace("T", " ") })),
      median: null,
      deltaPct: null,
      agreement: null,
      sources: stale.map((item) => item.sourceName),
      message: stale.map((item) => item.sourceName).join(", ") + " verisi " + Math.round(skewMs / 60000) + " dk daha eski",
    });
  }

  const exclusiveFindings = [];
  for (const [key, group] of groups) {
    const sources = [...new Set(group.map((e) => e.sourceId))];
    if (sources.length !== 1) continue;
    exclusiveFindings.push({
      type: "exclusive",
      severity: 1,
      key,
      label: group[0].label || key,
      field: null,
      values: [{ source: group[0].sourceName, value: compactRecord(group[0].record) }],
      median: null,
      deltaPct: null,
      agreement: 1,
      sources: [group[0].sourceName],
      message: "yalnızca tek kaynakta görülen kayıt",
    });
  }

  findings.sort((a, b) => b.severity - a.severity || (b.deltaPct || 0) - (a.deltaPct || 0));
  consensus.sort((a, b) => b.confidence - a.confidence || b.sources.length - a.sources.length);
  exclusiveFindings.sort((a, b) => a.label.localeCompare(b.label));

  const totalKeys = groups.size;
  for (const cov of coverage) cov.coverage = totalKeys ? round(cov.keys / totalKeys, 3) : 0;

  return {
    totalKeys,
    totalRecords: collected.reduce((sum, b) => sum + b.records.length, 0),
    findings,
    exclusive: exclusiveFindings,
    consensus,
    coverage,
  };
}

function compactRecord(record) {
  const parts = [];
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "object" || TIME_LIKE.test(key)) continue;
    parts.push(key + ": " + value);
    if (parts.length >= 4) break;
  }
  return parts.join(" · ");
}

function fmtNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  return String(round(value, 4));
}

export function renderReport({ cfg, query, result, diagnostics, language, synthesis = null }) {
  const t = labelsFor(language);
  const { findings, exclusive, consensus, coverage, totalKeys, totalRecords } = result;
  const onlineCount = coverage.filter((c) => !c.error).length;
  const lines = [];

  lines.push("# " + (cfg.meta.displayName || cfg.profile) + " · " + t.title);
  if (cfg.meta.domain) lines.push("_" + cfg.meta.domain + "_");
  lines.push("");
  lines.push("**" + t.query + ":** " + (query ? query : "—"));
  lines.push("**" + t.generated + ":** " + new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC");
  lines.push("");

  const contradictionCount = findings.filter((f) => f.type === "contradiction").length;
  const anomalyCount = findings.filter((f) => f.type === "anomaly").length;
  const staleCount = findings.filter((f) => f.type === "staleness").length;

  lines.push("## " + t.summary);
  lines.push(
    onlineCount +
      "/" +
      coverage.length +
      " " +
      t.online +
      " · " +
      totalRecords +
      " " +
      t.records +
      " · " +
      totalKeys +
      " " +
      t.shared,
  );
  lines.push(
    "Çelişki: " +
      contradictionCount +
      " · Anomali: " +
      anomalyCount +
      " · Tazelik: " +
      staleCount +
      " · Tek kaynak: " +
      exclusive.length,
  );
  const failing = coverage.filter((c) => c.error);
  if (failing.length) {
    lines.push("");
    for (const item of failing) lines.push("- ⚠ **" + item.sourceName + "** — " + t.error + ": " + item.error);
  }
  if (findings.length) {
    lines.push("");
    for (const finding of findings.slice(0, 3)) {
      lines.push("- **" + finding.label + "** · `" + (finding.field || "-") + "` — " + finding.message);
    }
  }
  lines.push("");

  if (synthesis) {
    lines.push("## " + t.synthesis);
    lines.push("");
    if (synthesis.ok) lines.push(synthesis.text);
    else lines.push("_Sentez üretilemedi: " + synthesis.error + "_");
    lines.push("");
  }

  const section = (title, items) => {
    if (!items.length) return;
    lines.push("## " + title);
    items.forEach((finding, index) => {
      lines.push(
        index +
          1 +
          ". **" +
          finding.label +
          "** · `" +
          (finding.field || "-") +
          "`" +
          (finding.deltaPct !== null && finding.deltaPct !== undefined ? " · fark %" + fmtNumber(finding.deltaPct) : "") +
          (finding.type === "contradiction" || finding.type === "anomaly"
            ? " · " + t.agreement + " " + Math.round((finding.agreement || 0) * 100) + "%"
            : ""),
      );
      for (const value of finding.values) {
        lines.push("   - " + value.source + ": `" + (typeof value.value === "object" ? JSON.stringify(value.value) : value.value) + "`");
      }
      lines.push("   - " + finding.message);
    });
    lines.push("");
  };

  section(t.contradictions, findings.filter((f) => f.type === "contradiction"));
  section(t.anomalies, findings.filter((f) => f.type === "anomaly"));
  section(t.staleness, findings.filter((f) => f.type === "staleness"));
  section(t.exclusive, exclusive.slice(0, cfg.analysis.reportLimit));

  if (consensus.length) {
    lines.push("## " + t.consensus);
    lines.push("| " + t.key + " | " + t.field + " | " + t.value + " | " + t.agreement + " |");
    lines.push("|---|---|---|---|");
    let printed = 0;
    const maxRows = cfg.analysis.reportLimit * 2;
    for (const item of consensus) {
      for (const [field, detail] of Object.entries(item.fields)) {
        if (printed >= maxRows) break;
        printed += 1;
        lines.push(
          "| " +
            item.key +
            " | " +
            field +
            " | " +
            (typeof detail.value === "object" ? JSON.stringify(detail.value) : detail.value) +
            " | " +
            Math.round((detail.agreement || 0) * 100) +
            "% |",
        );
      }
      if (printed >= maxRows) break;
    }
    lines.push("");
  }

  lines.push("## " + t.sources);
  lines.push("| " + t.source + " | " + t.status + " | " + t.records + " | " + t.latency + " | " + t.note + " |");
  lines.push("|---|---|---|---|---|");
  for (const item of coverage) {
    const diag = diagnostics.find((d) => d.sourceId === item.sourceId);
    const status = item.error ? "🔴 " + t.offline : "🟢 " + t.online;
    const note = item.error
      ? item.error
      : (diag?.tool ? "`" + diag.tool + "`" : "") + (diag?.queryField ? " · arg=" + diag.queryField : "");
    lines.push("| " + item.sourceName + " | " + status + " | " + item.records + " | " + item.elapsedMs + "ms | " + truncate(note, 70) + " |");
  }
  lines.push("");

  if (diagnostics.length) {
    lines.push("<details><summary>" + t.diagnostics + "</summary>");
    lines.push("");
    for (const diag of diagnostics) {
      lines.push(
        "- `" +
          diag.sourceId +
          "` → tool=" +
          (diag.tool || "-") +
          " args=" +
          JSON.stringify(diag.args) +
          " · " +
          diag.recordCount +
          " " +
          t.records +
          " · " +
          diag.elapsedMs +
          "ms" +
          (diag.error ? " · " + diag.error : ""),
      );
    }
    lines.push("");
    lines.push("</details>");
  }

  return lines.join("\n");
}

export async function runAnalysis({
  manager,
  cfg,
  query = "",
  sourceIds = [],
  tolerance,
  fields,
  limit,
  format,
  language,
  synthesize: synthOverride,
  synthesisRunner,
}) {
  const collected = await collect({ manager, cfg, query, sourceIds });
  const result = crossReference({
    collected,
    cfg,
    tolerancePct: tolerance ?? cfg.analysis.tolerancePct,
    fieldFilter: fields,
  });
  const diagnostics = collected.map((b) => b.diagnostic);
  const lang = language || cfg.meta.language || "tr";
  const reportLimit = limit ?? cfg.analysis.reportLimit;
  const trimmed = { ...result, consensus: result.consensus.slice(0, reportLimit), exclusive: result.exclusive.slice(0, reportLimit) };
  const payload = {
    profile: cfg.profile,
    domain: cfg.meta.domain || null,
    query: query || null,
    generatedAt: new Date().toISOString(),
    summary: {
      sourcesTotal: cfg.sources.filter((s) => s.enabled).length,
      sourcesOnline: result.coverage.filter((c) => !c.error).length,
      records: result.totalRecords,
      sharedKeys: result.totalKeys,
      contradictions: result.findings.filter((f) => f.type === "contradiction").length,
      anomalies: result.findings.filter((f) => f.type === "anomaly").length,
      stale: result.findings.filter((f) => f.type === "staleness").length,
      exclusive: result.exclusive.length,
    },
    findings: trimmed.findings.slice(0, 40).map(encodeFinding),
    exclusive: trimmed.exclusive.map(encodeFinding),
    consensus: trimmed.consensus,
    coverage: result.coverage,
    diagnostics,
    synthesis: null,
    markdown: "",
  };

  const wantSynthesis = synthOverride === false ? false : synthOverride === true || cfg.synthesis.enabled === true;
  if (wantSynthesis) {
    payload.synthesis = synthesisRunner
      ? await synthesisRunner(payload)
      : await runSynthesis({ cfg, payload, language: lang });
  }
  payload.markdown = renderReport({
    cfg,
    query,
    result: trimmed,
    diagnostics,
    language: lang,
    synthesis: payload.synthesis,
  });
  return payload;
}
