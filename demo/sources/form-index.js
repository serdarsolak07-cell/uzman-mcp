import { z } from "zod";
import { startSource, text } from "./lib.js";
import { FIXTURES, formFor, updatedAt } from "./data.js";

startSource("form-index", [
  {
    name: "team_form",
    description: "Takım form endeksi ve kazanma olasılığı",
    inputSchema: { query: z.string().optional().describe("Takım filtresi") },
    handler: async ({ query }) => {
      const filter = String(query || "").toLowerCase();
      const rows = FIXTURES.map((f, i) => {
        const [homeTeam, awayTeam] = f.match.split(" - ");
        const homeForm = formFor(homeTeam, i);
        const awayForm = formFor(awayTeam, i + 2);
        return {
          match: f.match,
          home_form: homeForm,
          away_form: awayForm,
          home_win_probability: Number((0.42 + i * 0.02).toFixed(2)),
          away_win_probability: Number((0.31 - i * 0.01).toFixed(2)),
          updated_at: updatedAt(2),
        };
      }).filter((row) => !filter || row.match.toLowerCase().includes(filter));
      return text({ results: rows });
    },
  },
]);
