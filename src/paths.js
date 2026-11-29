import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.UZMAN_MCP_HOME
  ? path.resolve(process.env.UZMAN_MCP_HOME)
  : path.join(ROOT, "data");
export const PROFILE_DIR = path.join(DATA_DIR, "profiles");
export const WEB_DIR = path.join(ROOT, "src", "web");

export function profilePath(name) {
  return path.join(PROFILE_DIR, name + ".json");
}
