import { truncate } from "../util.js";

const SYSTEM_TR = `Sen kıdemli bir veri analistisin. Sana deterministik bir çapraz kurgu motorunun ürettiği JSON bulgular veriliyor. Görevin bu bulguları yorumlamak.

Kurallar:
- Yalnızca JSON'daki sayıları, kaynak adlarını ve alan adlarını kullan. Yeni sayı, kaynak, olay veya dış bilgi ekleme.
- 3-6 madde yaz. Her madde hangi kaynak(lar)ın hangi alanda ayrıştığını ve bunun pratik anlamını söylesin.
- Veri azsa, kayıt yoksa veya bir kaynak hata verdiyse bunu açıkça belirt; boşluğu tahminle doldurma.
- Aynı şeyi tekrar etme; süslü dil, abartı ve genel geçer tavsiye kullanma.
- Son satır tam olarak "Öneri: " ile başlasın ve tek cümle olsun.
- Türkçe yaz.

Yanıt biçimi (tam olarak bu):
- <birinci madde>
- <ikinci madde>
- <üçüncü madde>
Öneri: <tek cümle>

Başlık, giriş cümlesi, kapanış cümlesi veya düşünme adımı yazma; yalnızca maddeleri ve öneriyi yaz.`;

const SYSTEM_EN = `You are a senior data analyst. You receive JSON findings produced by a deterministic cross-reference engine. Your job is to interpret them.

Rules:
- Use only the numbers, source names and field names present in the JSON. Never invent numbers, sources, events or outside facts.
- Write 3-6 bullets. Each bullet states which source(s) disagree on which field and what that means in practice.
- If data is thin, missing, or a source errored, say so plainly; do not fill the gap with guesses.
- No repetition, no flowery language, no generic advice.
- The final line must start with "Recommendation: " and be a single sentence.
- Write in English.

Output format (exactly this):
- <first bullet>
- <second bullet>
- <third bullet>
Recommendation: <one sentence>

No heading, no intro sentence, no closing sentence, no reasoning steps: only the bullets and the recommendation.`;

export function buildEvidence(payload) {
  return {
    module: { name: payload.profile, domain: payload.domain },
    query: payload.query,
    summary: payload.summary,
    findings: (payload.findings || []).slice(0, 20).map((finding) => ({
      type: finding.type,
      key: finding.key,
      field: finding.field,
      values: finding.values,
      median: finding.median,
      deltaPct: finding.deltaPct,
      agreement: finding.agreement,
    })),
    exclusive: (payload.exclusive || []).slice(0, 8).map((finding) => ({
      key: finding.key,
      source: finding.sources?.[0],
      detail: finding.values?.[0]?.value,
    })),
    verified: (payload.consensus || []).slice(0, 8).map((item) => ({
      key: item.key,
      fields: Object.fromEntries(Object.entries(item.fields).map(([field, detail]) => [field, detail.value])),
      confidence: item.confidence,
    })),
    sources: (payload.coverage || []).map((item) => ({
      name: item.sourceName,
      records: item.records,
      shared: item.shared,
      exclusive: item.exclusive,
      error: item.error,
    })),
  };
}

function applyThinking(synthesis, system) {
  return synthesis.thinking === "off" ? system + "\n\n/no_think" : system;
}

function thinkingParams(synthesis) {
  return synthesis.thinking === "off" && synthesis.provider === "local"
    ? { chat_template_kwargs: { enable_thinking: false } }
    : {};
}

async function requestChat({ synthesis, system, user, timeoutMs, maxTokens }) {
  const base = synthesis.baseUrl.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";
  const headers = { "Content-Type": "application/json" };
  if (synthesis.apiKey) headers.Authorization = "Bearer " + synthesis.apiKey;
  const body = {
    model: synthesis.model,
    messages: [
      { role: "system", content: applyThinking(synthesis, system) },
      { role: "user", content: user },
    ],
    temperature: synthesis.temperature,
    max_tokens: maxTokens,
    stream: false,
    ...thinkingParams(synthesis),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let raw;
  try {
    response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    raw = await response.text();
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("model " + Math.round(timeoutMs / 1000) + " sn içinde yanıt vermedi (zaman aşımı)");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error("sağlayıcı " + response.status + ": " + truncate(raw, 280));
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("sağlayıcı yanıtı JSON değil: " + truncate(raw, 200));
  }
  const message = data?.choices?.[0]?.message ?? data?.message ?? {};
  return {
    content: typeof message.content === "string" ? message.content.trim() : "",
    reasoning:
      typeof message.reasoning === "string"
        ? message.reasoning.trim()
        : typeof message.reasoning_content === "string"
          ? message.reasoning_content.trim()
          : "",
  };
}

export async function callChat({ synthesis, system, user, timeoutMs }) {
  const first = await requestChat({ synthesis, system, user, timeoutMs, maxTokens: synthesis.maxTokens });
  if (first.content) return first.content;

  const bigger = Math.min(Math.max(synthesis.maxTokens * 3, 2400), 8000);
  if (first.reasoning && bigger > synthesis.maxTokens) {
    const second = await requestChat({ synthesis, system, user, timeoutMs, maxTokens: bigger });
    if (second.content) return second.content;
  }
  throw new Error(
    first.reasoning
      ? "model düşünme metni üretti ama yanıtı tamamlayamadı; 'Maks. token' değerini artırın veya düşünmeyen bir model seçin"
      : "model boş yanıt döndürdü",
  );
}

export async function synthesizeStream({ cfg, payload, language, onDelta, onProgress }) {
  const startedAt = Date.now();
  const lang = language || cfg.synthesis.language || cfg.meta.language || "tr";
  const result = {
    ok: false,
    streamed: true,
    provider: cfg.synthesis.provider,
    model: cfg.synthesis.model,
    baseUrl: cfg.synthesis.baseUrl,
    language: lang,
    latencyMs: 0,
    text: "",
    error: null,
  };
  if (!cfg.synthesis.baseUrl || !cfg.synthesis.model) {
    result.error = "sentez yapılandırılmamış (adres veya model eksik)";
    return result;
  }
  const base = cfg.synthesis.baseUrl.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";
  const headers = { "Content-Type": "application/json", Accept: "text/event-stream" };
  if (cfg.synthesis.apiKey) headers.Authorization = "Bearer " + cfg.synthesis.apiKey;
  const body = {
    model: cfg.synthesis.model,
    messages: [
      { role: "system", content: applyThinking(cfg.synthesis, lang === "en" ? SYSTEM_EN : SYSTEM_TR) },
      { role: "user", content: "Aşağıdaki JSON bulgularını yorumla ve yalnızca istenen biçimde yanıt ver.\n\nBulgular (JSON):\n" + JSON.stringify(buildEvidence(payload), null, 1) },
    ],
    temperature: cfg.synthesis.temperature,
    max_tokens: cfg.synthesis.maxTokens,
    stream: true,
    ...thinkingParams(cfg.synthesis),
  };

  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), cfg.synthesis.timeoutMs);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), cfg.synthesis.timeoutMs);
  };

  let text = "";
  try {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok) throw new Error("sağlayıcı " + response.status + ": " + truncate(await response.text(), 280));

    if (!contentType.includes("event-stream")) {
      const data = JSON.parse(await response.text());
      const message = data?.choices?.[0]?.message ?? {};
      const content = typeof message.content === "string" ? message.content.trim() : "";
      if (!content) throw new Error("model boş yanıt döndürdü");
      text = content;
      onDelta?.(content, content);
      result.ok = true;
      result.text = content.slice(0, 6000);
      result.latencyMs = Date.now() - startedAt;
      return result;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let reasoningChars = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bump();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        const delta = chunk?.choices?.[0]?.delta ?? {};
        const reasoning = typeof delta.reasoning === "string" ? delta.reasoning : delta.reasoning_content;
        if (typeof reasoning === "string" && reasoning) {
          reasoningChars += reasoning.length;
          onProgress?.({ reasoningChars, chars: text.length });
        }
        if (typeof delta.content === "string" && delta.content) {
          text += delta.content;
          onDelta?.(delta.content, text);
        }
      }
    }
    if (!text.trim()) {
      throw new Error(
        reasoningChars
          ? "model düşünme metni üretti ama yanıtı tamamlayamadı; 'Maks. token' değerini artırın"
          : "model boş yanıt döndürdü",
      );
    }
    result.ok = true;
    result.text = text.trim().slice(0, 6000);
    result.latencyMs = Date.now() - startedAt;
    return result;
  } catch (error) {
    result.error =
      error?.name === "AbortError"
        ? "model " + Math.round(cfg.synthesis.timeoutMs / 1000) + " sn boyunca yeni veri göndermedi (zaman aşımı)"
        : error?.message || String(error);
    result.text = text.trim().slice(0, 6000);
    result.latencyMs = Date.now() - startedAt;
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function synthesize({ cfg, payload, language }) {
  const startedAt = Date.now();
  const lang = language || cfg.synthesis.language || cfg.meta.language || "tr";
  const result = {
    ok: false,
    provider: cfg.synthesis.provider,
    model: cfg.synthesis.model,
    baseUrl: cfg.synthesis.baseUrl,
    language: lang,
    latencyMs: 0,
    text: "",
    error: null,
  };
  if (!cfg.synthesis.baseUrl || !cfg.synthesis.model) {
    result.error = "sentez yapılandırılmamış (adres veya model eksik)";
    return result;
  }
  const evidence = buildEvidence(payload);
  const user =
    "Aşağıdaki JSON bulgularını yorumla ve yalnızca istenen biçimde yanıt ver.\n\nBulgular (JSON):\n" +
    JSON.stringify(evidence, null, 1);
  try {
    const text = await callChat({
      synthesis: cfg.synthesis,
      system: lang === "en" ? SYSTEM_EN : SYSTEM_TR,
      user,
      timeoutMs: cfg.synthesis.timeoutMs,
    });
    result.ok = true;
    result.text = text.slice(0, 6000);
    result.latencyMs = Date.now() - startedAt;
    return result;
  } catch (error) {
    result.error = error?.message || String(error);
    result.latencyMs = Date.now() - startedAt;
    return result;
  }
}

export async function testProvider(synthesis, timeoutMs) {
  const startedAt = Date.now();
  const reply = await callChat({
    synthesis: { ...synthesis, temperature: 0, maxTokens: Math.max(synthesis.maxTokens, 512) },
    system: "Yalnızca 'hazır' yaz.",
    user: "Bağlantı testi.",
    timeoutMs: timeoutMs || synthesis.timeoutMs || 30000,
  });
  return { latencyMs: Date.now() - startedAt, reply: truncate(reply, 120), model: synthesis.model };
}
