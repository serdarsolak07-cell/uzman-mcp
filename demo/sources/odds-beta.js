import { z } from "zod";
import { startSource, text } from "./lib.js";
import { FIXTURES, EXTRA_FIXTURE, updatedAt } from "./data.js";

const DRIFT = {
  "Galatasaray - Fenerbahce": { home: 2.30, draw: 3.35, away: 3.05 },
  "Arsenal - Chelsea": { home: 2.26, draw: 3.50, away: 2.88 },
};

startSource("odds-beta", [
  {
    name: "search_odds",
    description: "Futbol 1X2 oranları (Beta Exchange)",
    inputSchema: { query: z.string().optional().describe("Arama metni") },
    handler: async ({ query }) => {
      const filter = String(query || "").toLowerCase();
      const rows = [...FIXTURES, EXTRA_FIXTURE]
        .filter((f) => !filter || f.match.toLowerCase().includes(filter) || f.league.toLowerCase().includes(filter))
        .map((f) => {
          const drift = DRIFT[f.match];
          return {
            match: f.match,
            league: f.league,
            home_odds: drift ? drift.home : f.home,
            draw_odds: drift ? drift.draw : f.draw,
            away_odds: drift ? drift.away : f.away,
            market_status: f.match === "Inter - Milan" ? "suspended" : "open",
            updated_at: updatedAt(19),
          };
        });
      return text({ items: rows, count: rows.length });
    },
  },
]);
