import { normalizeKey } from "../util.js";

const ARRAY_KEYS = [
  "data",
  "items",
  "results",
  "result",
  "records",
  "rows",
  "list",
  "entries",
  "matches",
  "events",
  "odds",
  "quotes",
  "prices",
  "features",
  "series",
  "points",
  "docs",
  "documents",
  "hits",
  "articles",
  "products",
  "markets",
  "fixtures",
  "players",
  "teams",
];

const KEY_CANDIDATES = [
  "id",
  "key",
  "code",
  "symbol",
  "ticker",
  "match",
  "match_id",
  "matchId",
  "fixture",
  "fixture_id",
  "event",
  "event_id",
  "name",
  "title",
  "label",
  "subject",
  "team",
  "player",
  "asset",
  "product",
  "sku",
  "slug",
  "date",
];

const MAX_FIELDS = 64;
const MAX_STRING = 400;

function findArray(value, depth = 0) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return null;
  for (const key of ARRAY_KEYS) {
    const candidate = value[key];
    if (Array.isArray(candidate) && candidate.length) return candidate;
    if (candidate && typeof candidate === "object" && depth < 2) {
      const nested = findArray(candidate, depth + 1);
      if (nested) return nested;
    }
  }
  if (depth < 1) {
    let best = null;
    for (const candidate of Object.values(value)) {
      if (Array.isArray(candidate) && candidate.length > (best?.length || 0)) best = candidate;
    }
    if (best) return best;
  }
  return null;
}

export function extractPayload(result) {
  const notes = [];
  if (!result) return { value: null, notes: ["boş sonuç"] };
  if (result.structuredContent && typeof result.structuredContent === "object") {
    const keys = Object.keys(result.structuredContent);
    if (keys.length) return { value: result.structuredContent, notes };
  }
  const parsed = [];
  for (const item of result.content || []) {
    if (item.type === "text") {
      const text = String(item.text ?? "").trim();
      if (!text) continue;
      if (text.startsWith("{") || text.startsWith("[")) {
        try {
          parsed.push(JSON.parse(text));
          continue;
        } catch {
          notes.push("metin JSON olarak çözülemedi");
        }
      }
      parsed.push(text);
    } else if (item.type === "resource") {
      const text = item.resource?.text;
      if (typeof text === "string") {
        try {
          parsed.push(JSON.parse(text));
        } catch {
          parsed.push(text);
        }
      } else {
        notes.push("resource tipi içerik atlandı");
      }
    } else {
      notes.push(item.type + " tipi içerik atlandı");
    }
  }
  if (!parsed.length) return { value: null, notes: notes.concat("metin içerik yok") };
  if (parsed.length === 1) return { value: parsed[0], notes };
  return { value: parsed, notes };
}

export function toRecords(payload, { maxRecords = 200 } = {}) {
  if (payload === null || payload === undefined) return [];
  const array = findArray(payload);
  let rows;
  if (array) {
    rows = array;
  } else if (Array.isArray(payload)) {
    rows = payload;
  } else if (typeof payload === "object") {
    rows = [payload];
  } else {
    rows = [{ value: payload }];
  }
  const records = [];
  for (const row of rows) {
    if (row === null || row === undefined) continue;
    if (typeof row !== "object") {
      records.push({ value: row });
    } else if (Array.isArray(row)) {
      records.push({ value: row.join(", ") });
    } else {
      const flat = {};
      let fieldCount = 0;
      const write = (key, value) => {
        if (fieldCount >= MAX_FIELDS) return;
        if (value === null || value === undefined) return;
        if (typeof value === "string") {
          const trimmed = value.trim();
          if (!trimmed) return;
          flat[key] = trimmed.length > MAX_STRING ? trimmed.slice(0, MAX_STRING) + "…" : trimmed;
          fieldCount += 1;
        } else if (typeof value === "number" || typeof value === "boolean") {
          flat[key] = value;
          fieldCount += 1;
        } else if (Array.isArray(value)) {
          if (value.every((v) => typeof v !== "object")) {
            const joined = value.join(", ").trim();
            if (joined) {
              flat[key] = joined.slice(0, MAX_STRING);
              fieldCount += 1;
            }
          }
        } else if (typeof value === "object") {
          for (const [subKey, subValue] of Object.entries(value)) {
            if (typeof subValue === "string" || typeof subValue === "number" || typeof subValue === "boolean") {
              write(key + "." + subKey, subValue);
            }
          }
        }
      };
      for (const [key, value] of Object.entries(row)) write(key, value);
      if (Object.keys(flat).length) records.push(flat);
    }
    if (records.length >= maxRecords) break;
  }
  return records;
}

export function deriveKey(record, source) {
  const hint = source?.map?.keyField;
  const order = hint ? [hint, ...KEY_CANDIDATES] : KEY_CANDIDATES;
  for (const field of order) {
    const value = record[field];
    if (typeof value === "string" && value.trim()) {
      return { key: normalizeKey(value), label: value.trim(), keyField: field };
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return { key: normalizeKey(String(value)), label: String(value), keyField: field };
    }
  }
  const stringFields = Object.entries(record).filter(([, v]) => typeof v === "string" && v.length < 120);
  if (stringFields.length >= 2) {
    const label = stringFields.slice(0, 2).map(([, v]) => v).join(" · ");
    return { key: normalizeKey(label), label, keyField: stringFields.slice(0, 2).map(([k]) => k).join("+") };
  }
  if (stringFields.length === 1) {
    const [field, value] = stringFields[0];
    return { key: normalizeKey(value), label: value, keyField: field };
  }
  return { key: "", label: "", keyField: "" };
}
