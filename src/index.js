#!/usr/bin/env node
import http from "node:http";
import { loadProfile, saveProfile, listProfiles } from "./config.js";
import { SourceManager } from "./gateway/manager.js";
import { createApp } from "./http/app.js";
import { baseUrls } from "./config.js";
import { log } from "./log.js";
import { lanAddresses } from "./util.js";

const HELP = `
Uzman Master MCP — alana özel, tak-çıkar MCP toplayıcı

Kullanım:
  uzman-mcp [seçenekler]

Seçenekler:
  -p, --profile <ad>   Kullanılacak uzmanlık profili (varsayılan: default)
      --port <no>      Dinlenecek port (profildeki değeri geçersiz kılar)
      --host <adres>   Dinlenecek adres (varsayılan: 0.0.0.0)
      --token <token>  Güvenlik token'ını geçersiz kılar (dikkatli kullanın)
      --quiet          Yalnızca uyarı ve hataları göster
  -h, --help           Bu yardımı göster
  -v, --version        Sürümü göster

Örnekler:
  npm start -- --profile futbol
  npm start -- --profile finans --port 7810
`;

function parseArgs(argv) {
  const args = { profile: process.env.UZMAN_MCP_PROFILE || "default" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "-p" || arg === "--profile") args.profile = next();
    else if (arg === "--port") args.port = Number(next());
    else if (arg === "--host") args.host = next();
    else if (arg === "--token") args.token = next();
    else if (arg === "--quiet") args.quiet = true;
    else if (arg === "-h" || arg === "--help") args.help = true;
    else if (arg === "-v" || arg === "--version") args.version = true;
    else if (!arg.startsWith("-")) args.profile = arg;
    else {
      console.error("Bilinmeyen seçenek: " + arg);
      process.exit(1);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return console.log(HELP);
  if (args.version) return console.log("uzman-mcp 1.0.0");
  if (args.quiet) log.setLevel("warn");

  let cfg;
  try {
    cfg = loadProfile(args.profile);
  } catch (error) {
    console.error("\n" + error.message + "\n");
    const existing = listProfiles();
    console.error("Mevcut profiller: " + (existing.length ? existing.join(", ") : "(yok)"));
    console.error("\nYeni profil için: npm run new-profile -- " + args.profile + "\n");
    process.exit(1);
  }

  let overridden = false;
  if (Number.isInteger(args.port) && args.port > 0) {
    cfg.server.port = args.port;
    overridden = true;
  }
  if (args.host) {
    cfg.server.host = args.host;
    overridden = true;
  }
  if (args.token) {
    cfg.server.token = args.token;
    overridden = true;
  }
  if (overridden) cfg = saveProfile(cfg.profile, cfg);

  const manager = new SourceManager(cfg);
  await manager.start();

  const { app } = createApp({
    manager,
    onConfigChange: async (saved) => {
      await manager.reload(saved);
      log.info("config", "yapılandırma uygulandı · " + saved.sources.length + " kaynak");
    },
  });

  const server = http.createServer(app);
  server.keepAliveTimeout = 65000;

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.server.port, cfg.server.host, resolve);
  });

  const addresses = lanAddresses();
  const urls = baseUrls(cfg, addresses);
  const online = manager.publicState().filter((s) => s.status === "online").length;

  const token = cfg.server.token;
  const lines = [
    "",
    "  ┌───────────────────────────────────────────────────────────────┐",
    "  │  UZMAN MASTER MCP                                             │",
    "  └───────────────────────────────────────────────────────────────┘",
    "  Profil       : " + cfg.meta.displayName + " (" + cfg.profile + ")" + (cfg.meta.domain ? " · " + cfg.meta.domain : ""),
    "  Kaynaklar    : " + online + "/" + cfg.sources.filter((s) => s.enabled).length + " çevrimiçi",
    "  Streamable   : " + urls.localStreamable,
    "  SSE          : " + urls.localSse,
  ];
  if (urls.lanStreamable) lines.push("  Yerel ağ     : " + urls.lanStreamable + "   (" + addresses[0].name + ")");
  if (urls.publicStreamable) lines.push("  Dış erişim   : " + urls.publicStreamable);
  lines.push("  Token        : " + token);
  lines.push("  Kontrol paneli: http://localhost:" + cfg.server.port + "/?token=" + token);
  if (urls.lanPanel) lines.push("  Panel (LAN)  : " + urls.lanPanel + "?token=" + token);
  lines.push("");
  console.log(lines.join("\n"));

  const shutdown = async (signal) => {
    console.log("\n" + signal + " alındı, kapatılıyor…");
    server.close();
    await manager.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => log.error("process", "yakalanmamış hata: " + (reason?.stack || reason)));
}

main().catch((error) => {
  console.error("\nBaşlatma hatası: " + error.message + "\n");
  process.exit(1);
});
