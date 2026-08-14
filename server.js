require('dotenv').config();
const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const BASE_URL = 'https://api.football-data.org/v4';

if (!API_TOKEN) {
  console.warn(
    'WARNING: FOOTBALL_DATA_TOKEN is not set. API calls will fail until you add it to a .env file. See .env.example.'
  );
}

// ---------------------------------------------------------------------------
// Simple in-memory cache. Historical football results never change, so once
// we've fetched a season's data there's no need to hit the API again.
// ---------------------------------------------------------------------------
const cache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (current season data can still shift)

function getCached(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < CACHE_TTL_MS) return hit.data;
  return null;
}
function setCached(key, data) {
  cache.set(key, { data, time: Date.now() });
}

// ---------------------------------------------------------------------------
// Throttle outgoing requests so we never exceed football-data.org's free-tier
// limit of 10 requests/minute, even if several visitors hit the site at once.
// ---------------------------------------------------------------------------
let lastRequestTime = 0;
const MIN_INTERVAL_MS = 6500; // ~9 requests/minute, safely under the cap

async function throttledFetch(url) {
  const now = Date.now();
  const wait = Math.max(0, lastRequestTime + MIN_INTERVAL_MS - now);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestTime = Date.now();

  const res = await fetch(url, { headers: { 'X-Auth-Token': API_TOKEN } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`football-data.org request failed: ${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function apiGet(pathAndQuery) {
  const cached = getCached(pathAndQuery);
  if (cached) return cached;
  const data = await throttledFetch(`${BASE_URL}${pathAndQuery}`);
  setCached(pathAndQuery, data);
  return data;
}

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// List Premier League teams for a given season (defaults to current season).
app.get('/api/teams', async (req, res) => {
  const { season } = req.query;
  try {
    const q = season ? `?season=${encodeURIComponent(season)}` : '';
    const data = await apiGet(`/competitions/PL/teams${q}`);
    const teams = (data.teams || [])
      .map((t) => ({ id: t.id, name: t.name, shortName: t.shortName, tla: t.tla, crest: t.crest }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ teams });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Full league standings (TOTAL / HOME / AWAY) for a season.
app.get('/api/standings', async (req, res) => {
  const { season } = req.query;
  if (!season) return res.status(400).json({ error: 'season is required, e.g. 2024' });
  try {
    const data = await apiGet(`/competitions/PL/standings?season=${encodeURIComponent(season)}`);
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// One team's full season: match-by-match results plus derived record and
// their row in the total/home/away standings.
app.get('/api/team-season', async (req, res) => {
  const { team, season } = req.query;
  if (!team || !season) return res.status(400).json({ error: 'team and season are required' });

  try {
    const [matchesData, standingsData] = await Promise.all([
      apiGet(`/teams/${encodeURIComponent(team)}/matches?competitions=PL&season=${encodeURIComponent(season)}`),
      apiGet(`/competitions/PL/standings?season=${encodeURIComponent(season)}`).catch(() => null),
    ]);

    const finished = (matchesData.matches || []).filter((m) => m.status === 'FINISHED');

    let wins = 0,
      draws = 0,
      losses = 0,
      goalsFor = 0,
      goalsAgainst = 0;

    const results = finished
      .map((m) => {
        const isHome = m.homeTeam.id === Number(team);
        const teamScore = isHome ? m.score.fullTime.home : m.score.fullTime.away;
        const oppScore = isHome ? m.score.fullTime.away : m.score.fullTime.home;
        goalsFor += teamScore ?? 0;
        goalsAgainst += oppScore ?? 0;

        let outcome = 'D';
        if (teamScore > oppScore) {
          outcome = 'W';
          wins++;
        } else if (teamScore < oppScore) {
          outcome = 'L';
          losses++;
        } else {
          draws++;
        }

        return {
          date: m.utcDate,
          matchday: m.matchday,
          opponent: isHome ? m.awayTeam.name : m.homeTeam.name,
          venue: isHome ? 'Home' : 'Away',
          teamScore,
          oppScore,
          outcome,
        };
      })
      .sort((a, b) => a.matchday - b.matchday);

    let standing = null,
      homeStanding = null,
      awayStanding = null;

    if (standingsData) {
      for (const s of standingsData.standings || []) {
        const row = (s.table || []).find((r) => r.team.id === Number(team));
        if (!row) continue;
        if (s.type === 'TOTAL') standing = row;
        if (s.type === 'HOME') homeStanding = row;
        if (s.type === 'AWAY') awayStanding = row;
      }
    }

    res.json({
      season,
      record: { played: finished.length, wins, draws, losses, goalsFor, goalsAgainst },
      standing,
      homeStanding,
      awayStanding,
      results,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Top scorers for the competition/season. NOTE: this subresource may not be
// included on every football-data.org plan — we surface a clear flag rather
// than pretending it worked.
app.get('/api/scorers', async (req, res) => {
  const { season } = req.query;
  if (!season) return res.status(400).json({ error: 'season is required' });
  try {
    const data = await apiGet(`/competitions/PL/scorers?season=${encodeURIComponent(season)}&limit=20`);
    res.json(data);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, unavailable: e.status === 403 });
  }
});

// Builds the full league table as it stood after every matchday of a season,
// by replaying all finished matches in order. This is computed from raw
// results (one cached API call per season), not a real "standings on date X"
// endpoint — football-data.org doesn't offer one.
//
// Tie-break note: ties are broken by points -> goal difference -> goals
// scored -> name. The official Premier League tie-break also uses
// head-to-head record, which isn't replicated here, so in rare cases a
// position may be off by one place versus the real historical table.
app.get('/api/table-progression', async (req, res) => {
  const { season } = req.query;
  if (!season) return res.status(400).json({ error: 'season is required' });

  const cacheKey = `progression:${season}`;
  const cached = getCached(cacheKey);
  if (cached) return res.json(cached);

  try {
    const data = await apiGet(`/competitions/PL/matches?season=${encodeURIComponent(season)}`);
    const finished = (data.matches || [])
      .filter((m) => m.status === 'FINISHED' && m.matchday != null)
      .sort((a, b) => a.matchday - b.matchday || new Date(a.utcDate) - new Date(b.utcDate));

    if (finished.length === 0) {
      const empty = { season, maxMatchday: 0, progression: {} };
      setCached(cacheKey, empty);
      return res.json(empty);
    }

    const maxMatchday = Math.max(...finished.map((m) => m.matchday));
    const stats = new Map(); // teamId -> running totals

    function ensureTeam(team) {
      if (!stats.has(team.id)) {
        stats.set(team.id, {
          teamId: team.id,
          teamName: team.name,
          played: 0,
          won: 0,
          draw: 0,
          lost: 0,
          goalsFor: 0,
          goalsAgainst: 0,
        });
      }
      return stats.get(team.id);
    }

    function snapshot() {
      const rows = Array.from(stats.values()).map((s) => ({
        ...s,
        goalDifference: s.goalsFor - s.goalsAgainst,
        points: s.won * 3 + s.draw,
      }));
      rows.sort(
        (a, b) =>
          b.points - a.points ||
          b.goalDifference - a.goalDifference ||
          b.goalsFor - a.goalsFor ||
          a.teamName.localeCompare(b.teamName)
      );
      rows.forEach((r, i) => (r.position = i + 1));
      return rows;
    }

    const progression = {};
    let cursor = 0;
    for (let md = 1; md <= maxMatchday; md++) {
      while (cursor < finished.length && finished[cursor].matchday === md) {
        const m = finished[cursor];
        const home = ensureTeam(m.homeTeam);
        const away = ensureTeam(m.awayTeam);
        const hg = m.score.fullTime.home ?? 0;
        const ag = m.score.fullTime.away ?? 0;

        home.played++;
        away.played++;
        home.goalsFor += hg;
        home.goalsAgainst += ag;
        away.goalsFor += ag;
        away.goalsAgainst += hg;

        if (hg > ag) {
          home.won++;
          away.lost++;
        } else if (hg < ag) {
          away.won++;
          home.lost++;
        } else {
          home.draw++;
          away.draw++;
        }
        cursor++;
      }
      progression[md] = snapshot();
    }

    const result = { season, maxMatchday, progression };
    setCached(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
