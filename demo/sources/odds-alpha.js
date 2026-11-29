import { z } from "zod";
import { startSource, text } from "./lib.js";
import { FIXTURES, updatedAt } from "./data.js";

startSource("odds-alpha", [
  {
    name: "list_matches",
    description: "Haftanın futbol maçları ve 1X2 oranları (Alpha Bahis)",
    inputSchema: { query: z.string().optional().describe("Maç veya lig adı filtresi") },
    handler: async ({ query }) => {
      const filter = String(query || "").toLowerCase();
      const rows = FIXTURES.filter((f) => !filter || f.match.toLowerCase().includes(filter) || f.league.toLowerCase().includes(filter));
      return text({
        source: "odds-alpha",
        currency: "EUR",
        data: rows.map((f) => ({
          match: f.match,
          league: f.league,
          home_odds: f.home,
          draw_odds: f.draw,
          away_odds: f.away,
          market_status: "open",
          updated_at: updatedAt(4),
        })),
      });
    },
  },
]);
