#!/usr/bin/env node
import { defaultConfig, saveProfile, loadProfile } from "../src/config.js";
import { ROOT } from "../src/paths.js";
import { freePort, slugify } from "../src/util.js";

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("-"));
const flag = (name) => {
  const index = args.indexOf("--" + name);
  return index === -1 ? null : args[index + 1];
};

const name = positional[0];
if (!name) {
  console.error("Kullanım: npm run new-profile -- <profil-adı> [--port 7801] [--domain \"futbol bahis\"] [--demo]");
  process.exit(1);
}

const slug = slugify(name, "default");
let existing = null;
try {
  existing = loadProfile(slug);
} catch {
  existing = null;
}

if (existing) {
  console.error("Profil zaten var: " + slug + " (" + (existing.sources.length) + " kaynak)");
  process.exit(1);
}

const port = Number(flag("port")) || (await freePort(7801));
const cfg = defaultConfig(slug);
cfg.server.port = port;
cfg.meta.displayName = flag("name") || name;
cfg.meta.domain = flag("domain") || "";

if (args.includes("--demo")) {
  cfg.meta.description = "Demo profil: üç örnek kaynakla çapraz kurgu motorunu dener.";
  cfg.sources = [
    {
      id: "odds-alpha",
      name: "Alpha Bahis",
      description: "1X2 oranları · demo",
      kind: "stdio",
      command: "node",
      args: [ROOT + "/demo/sources/odds-alpha.js"],
      call: { tool: "list_matches", argName: "query" },
      map: { keyField: "match" },
    },
    {
      id: "odds-beta",
      name: "Beta Exchange",
      description: "1X2 oranları · demo",
      kind: "stdio",
      command: "node",
      args: [ROOT + "/demo/sources/odds-beta.js"],
      call: { tool: "search_odds", argName: "query" },
      map: { keyField: "match" },
    },
    {
      id: "form-index",
      name: "Form Endeksi",
      description: "takım formu · demo",
      kind: "stdio",
      command: "node",
      args: [ROOT + "/demo/sources/form-index.js"],
      call: { tool: "team_form", argName: "query" },
      map: { keyField: "match" },
    },
  ];
}

const saved = saveProfile(slug, cfg);
console.log("");
console.log("Profil oluşturuldu: " + saved.profile + " (" + saved.meta.displayName + ")");
console.log("Port           : " + saved.server.port);
console.log("Token          : " + saved.server.token);
console.log("Kaynak         : " + saved.sources.length);
console.log("");
console.log("Başlatmak için : npm start -- --profile " + saved.profile);
console.log("Panel          : http://localhost:" + saved.server.port + "/?token=" + saved.server.token);
console.log("");
