#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "../src/paths.js";

const log = (message) => console.log("  " + message);
const ok = (message) => console.log("  \u001b[32m✔\u001b[0m " + message);
const fail = (message) => {
  console.error("  \u001b[31m✖\u001b[0m " + message);
  process.exitCode = 1;
};

console.log("\n┌───────────────────────────────────────────────┐");
console.log("│  UZMAN MASTER MCP · kurulum                   │");
console.log("└───────────────────────────────────────────────┘\n");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20) {
  fail("Node.js 20 veya üzeri gerekli (mevcut: " + process.version + ")");
  process.exit(1);
}
ok("Node.js " + process.version);

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const needsInstall = !fs.existsSync(path.join(ROOT, "node_modules", "@modelcontextprotocol", "sdk"));
if (needsInstall) {
  log("Bağımlılıklar kuruluyor (npm install)…");
  const result = spawnSync(npm, ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) {
    fail("npm install başarısız oldu");
    process.exit(1);
  }
}
ok("Bağımlılıklar hazır");

process.env.UZMAN_MCP_HOME = process.env.UZMAN_MCP_HOME || path.join(ROOT, "data");
const config = await import("../src/config.js");
const { freePort } = await import("../src/util.js");

config.ensureDataDirs();
ok("Veri dizini: " + process.env.UZMAN_MCP_HOME);

const profiles = config.listProfiles();
if (profiles.length) {
  ok("Mevcut profiller: " + profiles.join(", "));
} else {
  const port = await freePort(7801);
  const cfg = config.defaultConfig("default");
  cfg.server.port = port;
  cfg.meta.displayName = "Uzman Modülü";
  cfg.meta.domain = "demo";
  cfg.meta.description = "İlk kurulum profili.";
  const saved = config.saveProfile("default", cfg);
  ok("Varsayılan profil oluşturuldu (port " + saved.server.port + ")");
  console.log("");
  console.log("  Panel: http://localhost:" + saved.server.port + "/?token=" + saved.server.token);
  console.log("  Demo kaynaklar için paneldeki \"Örnek kaynaklar\" düğmesini kullanın.");
}

console.log("");
console.log("  Başlat:  npm start -- --profile default");
console.log("  Yeni uzmanlık:  npm run new-profile -- futbol --domain \"futbol bahis analizi\"");
console.log("  Test:    npm run smoke");
console.log("");
if (process.exitCode) console.error("Kurulum tamamlanmadı.");
