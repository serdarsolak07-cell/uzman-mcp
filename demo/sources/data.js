const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

export const FIXTURES = [
  { match: "Galatasaray - Fenerbahce", league: "Super Lig", home: 2.10, draw: 3.40, away: 3.20 },
  { match: "Besiktas - Trabzonspor", league: "Super Lig", home: 1.95, draw: 3.30, away: 3.75 },
  { match: "Arsenal - Chelsea", league: "Premier League", home: 2.25, draw: 3.45, away: 2.90 },
  { match: "Real Madrid - Barcelona", league: "La Liga", home: 2.40, draw: 3.60, away: 2.65 },
  { match: "Inter - Milan", league: "Serie A", home: 2.05, draw: 3.25, away: 3.55 },
];

export const EXTRA_FIXTURE = { match: "Bayern Munich - Dortmund", league: "Bundesliga", home: 1.72, draw: 3.90, away: 4.20 };

export function updatedAt(minutes) {
  return minutesAgo(minutes);
}

export function formFor(team, index) {
  const patterns = ["WWDLW", "WDWWL", "LWWDD", "DWLWW", "WWWDL"];
  return patterns[index % patterns.length].replace(/^./, (c) => (team.length % 2 === 0 ? c : c === "W" ? "D" : "W"));
}
