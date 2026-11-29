import { EventEmitter } from "node:events";

const MAX = 400;
const buffer = [];
const bus = new EventEmitter();
bus.setMaxListeners(50);

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold = LEVELS[process.env.UZMAN_MCP_LOG_LEVEL] ?? LEVELS.info;

function push(level, scope, message, extra) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message: String(message),
    ...(extra ? { extra } : {}),
  };
  buffer.push(entry);
  if (buffer.length > MAX) buffer.shift();
  if (LEVELS[level] >= threshold) {
    const line = entry.ts.slice(11, 19) + " " + level.toUpperCase().padEnd(5) + " [" + scope + "] " + entry.message;
    if (level === "error") console.error(line);
    else console.log(line);
  }
  bus.emit("entry", entry);
  return entry;
}

export const log = {
  debug: (scope, msg, extra) => push("debug", scope, msg, extra),
  info: (scope, msg, extra) => push("info", scope, msg, extra),
  warn: (scope, msg, extra) => push("warn", scope, msg, extra),
  error: (scope, msg, extra) => push("error", scope, msg, extra),
  history: (n = 100) => buffer.slice(-n),
  subscribe: (fn) => {
    bus.on("entry", fn);
    return () => bus.off("entry", fn);
  },
  setLevel: (name) => {
    if (LEVELS[name]) threshold = LEVELS[name];
  },
};
