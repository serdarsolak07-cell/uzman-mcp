import net from "node:net";
import os from "node:os";

export function withTimeout(promise, ms, label = "operation") {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " zaman aşımına uğradı (" + ms + "ms)")), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function mapLimit(items, limit, fn) {
  const list = Array.from(items);
  const results = new Array(list.length);
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, list.length));
  const workers = new Array(size).fill(0).map(async () => {
    while (true) {
      const index = cursor++;
      if (index >= list.length) return;
      results[index] = await fn(list[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function parseNumeric(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  let s = value.trim().replace(/[\s%]/g, "");
  s = s.replace(/(?:try|tl|usd|eur|gbp|chf|\$|€|₺|£)/gi, "");
  if (!/^[+-]?\d/.test(s)) return null;
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");
  if (hasDot && hasComma) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (hasComma) {
    const parts = s.split(",");
    s = parts.length === 2 && parts[1].length !== 3 ? parts.join(".") : s.replace(/,/g, "");
  } else if (hasDot) {
    const parts = s.split(".");
    if (parts.length > 2) s = parts.join("");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function isNumericLike(value) {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  if (value.length > 24) return false;
  if (!/^[+-]?[\d.,\s%₺$€£]*\d[\d.,\s%₺$€£]*$/.test(value.trim())) return false;
  return parseNumeric(value) !== null;
}

export function normalizeKey(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ğüşıöç ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isDateLike(value) {
  if (typeof value === "number") return value > 10_000_000_000 && value < 99_999_999_999_999;
  if (typeof value !== "string" || value.length < 6) return false;
  return /^\d{4}-\d{2}-\d{2}([T\s]|$)/.test(value) || /^\d{1,2}[./]\d{1,2}[./]\d{2,4}/.test(value);
}

export function toEpoch(value) {
  if (typeof value === "number") return value < 10_000_000_000 ? value * 1000 : value;
  const parsed = Date.parse(String(value).replace(" ", "T"));
  return Number.isNaN(parsed) ? null : parsed;
}

export function slugify(value, fallback = "source") {
  const slug = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ğüşıöç]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

export function lanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family === "IPv4" && !addr.internal) out.push({ name, address: addr.address });
    }
  }
  return out;
}

export async function freePort(start = 7801, host = "0.0.0.0") {
  const available = (port) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.once("listening", () => srv.close(() => resolve(true)));
      srv.listen(port, host);
    });
  for (let port = start; port < start + 200; port++) {
    if (await available(port)) return port;
  }
  throw new Error(start + " civarında boş port bulunamadı");
}

export function deepGet(obj, path) {
  let cur = obj;
  for (const part of String(path).split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function truncate(value, max = 160) {
  const s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  if (!s) return "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function mode(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  let best = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return { value: best, count: bestCount, distinct: counts.size };
}

export function round(value, digits = 4) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
