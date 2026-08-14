const seasonSelect = document.getElementById('season-select');
const teamSelect = document.getElementById('team-select');
const lookupBtn = document.getElementById('lookup-btn');
const statusLine = document.getElementById('status-line');
const resultsSection = document.getElementById('results');

// football-data.org's free tier covers recent seasons; "season" = the year
// the season started (e.g. 2024 means 2024/25). Older seasons 403 on the
// free plan, so they're left out of the dropdown entirely.
const CURRENT_START_YEAR = new Date().getUTCMonth() >= 6 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1;
const EARLIEST_SEASON = 2023;

function setStatus(msg) {
  statusLine.textContent = msg || '';
}

function populateSeasons() {
  for (let year = CURRENT_START_YEAR; year >= EARLIEST_SEASON; year--) {
    const opt = document.createElement('option');
    opt.value = String(year);
    opt.textContent = `${year}/${String(year + 1).slice(2)}`;
    seasonSelect.appendChild(opt);
  }
}

async function loadTeams(season) {
  teamSelect.disabled = true;
  teamSelect.innerHTML = '<option>Loading…</option>';
  lookupBtn.disabled = true;
  setStatus(`Loading teams for ${season}/${String(Number(season) + 1).slice(2)}…`);

  try {
    const res = await fetch(`/api/teams?season=${encodeURIComponent(season)}`);
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 403) {
        throw new Error("That season isn't included on the free API plan — try a more recent one.");
      }
      throw new Error(data.error || 'Failed to load teams');
    }

    teamSelect.innerHTML = '';
    for (const team of data.teams) {
      const opt = document.createElement('option');
      opt.value = team.id;
      opt.textContent = team.name;
      teamSelect.appendChild(opt);
    }
    teamSelect.disabled = false;
    lookupBtn.disabled = false;
    setStatus('');
  } catch (err) {
    teamSelect.innerHTML = '<option>Unavailable</option>';
    setStatus(`Couldn't load teams: ${err.message}`);
  }
}

function outcomeBadge(outcome) {
  return `<span class="outcome ${outcome}">${outcome}</span>`;
}

function renderSplitTable(tableEl, standingRow) {
  const tbody = tableEl.querySelector('tbody');
  tbody.innerHTML = '';
  if (!standingRow) {
    tbody.innerHTML = '<tr><td colspan="2">No data</td></tr>';
    return;
  }
  const rows = [
    ['Position', standingRow.position],
    ['Played', standingRow.playedGames],
    ['Won', standingRow.won],
    ['Drawn', standingRow.draw],
    ['Lost', standingRow.lost],
    ['Goals', `${standingRow.goalsFor} : ${standingRow.goalsAgainst}`],
    ['Points', standingRow.points],
  ];
  for (const [label, value] of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${label}</td><td class="score-cell">${value}</td>`;
    tbody.appendChild(tr);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SEASON_MATCHDAYS = 38; // Premier League: 20 teams, 38 matchdays every season
const XAXIS_TICKS = [1, 5, 10, 15, 20, 25, 30, 35, 38];

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

// Draws game-number tick marks + labels along the bottom of a chart, shared
// by the form chart and the position chart so both read the same way.
function drawXAxis(svg, xFor, axisY) {
  for (const md of XAXIS_TICKS) {
    const x = xFor(md);
    svg.appendChild(svgEl('line', { x1: x, x2: x, y1: axisY, y2: axisY + 4, class: 'axis-tick' }));
    svg.appendChild(svgEl('text', { x, y: axisY + 14, class: 'axis-label', 'text-anchor': 'middle' })).textContent =
      md;
  }
}

function renderFormChart(results) {
  // Cumulative "form" value: +1 for a win, 0 for a draw, -1 for a loss.
  // Plotted as a continuous line so a win reads as an upward slope, a loss
  // as downward, and a draw as flat — connecting match to match in order.
  // X position uses the real matchday number (1-38), so a postponed/missing
  // fixture doesn't shift later points out of alignment with the axis.
  const svg = document.getElementById('form-chart');
  svg.innerHTML = '';
  if (results.length === 0) return;

  const width = 640;
  const height = 150;
  const padLeft = 20;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 26;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;

  const xFor = (md) => padLeft + (md / SEASON_MATCHDAYS) * plotWidth;

  const pts = [{ md: 0, y: 0, tooltip: 'Start of season' }];
  let cum = 0;
  for (const m of results) {
    if (m.outcome === 'W') cum += 1;
    else if (m.outcome === 'L') cum -= 1;
    pts.push({
      md: m.matchday,
      y: cum,
      outcome: m.outcome,
      tooltip: `MD${m.matchday} vs ${m.opponent}: ${m.teamScore}-${m.oppScore} (${m.outcome})`,
    });
  }

  const values = pts.map((p) => p.y);
  let minY = Math.min(...values);
  let maxY = Math.max(...values);
  if (minY === maxY) {
    minY -= 1;
    maxY += 1;
  }
  const yFor = (v) => padTop + (1 - (v - minY) / (maxY - minY)) * plotHeight;

  svg.appendChild(
    svgEl('line', {
      x1: xFor(0),
      x2: xFor(SEASON_MATCHDAYS),
      y1: yFor(0).toFixed(1),
      y2: yFor(0).toFixed(1),
      class: 'form-baseline',
    })
  );

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(p.md).toFixed(1)} ${yFor(p.y).toFixed(1)}`).join(' ');
  svg.appendChild(svgEl('path', { d: pathD, class: 'form-line-path' }));

  pts.forEach((p, i) => {
    if (i === 0) return; // skip the synthetic start point
    const circle = svgEl('circle', {
      cx: xFor(p.md).toFixed(1),
      cy: yFor(p.y).toFixed(1),
      r: 3,
      class: `form-dot form-dot-${p.outcome}`,
    });
    const title = svgEl('title', {});
    title.textContent = p.tooltip;
    circle.appendChild(title);
    svg.appendChild(circle);
  });

  drawXAxis(svg, xFor, height - padBottom);
}

function ordinalSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

const YAXIS_TICKS = [1, 5, 10, 15, 20];

function renderPositionChart(points) {
  // points: [{ matchday, position, pts }], already sorted by matchday
  const svg = document.getElementById('position-chart');
  svg.innerHTML = '';
  if (points.length === 0) return;

  const width = 640;
  const height = 180;
  const padLeft = 28;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 26;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const maxPos = 20; // league size

  const xFor = (md) => padLeft + (md / SEASON_MATCHDAYS) * plotWidth;
  const yFor = (pos) => padTop + ((pos - 1) / (maxPos - 1)) * plotHeight;

  const pathD = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(p.matchday).toFixed(1)} ${yFor(p.position).toFixed(1)}`)
    .join(' ');
  svg.appendChild(svgEl('path', { d: pathD, class: 'position-line' }));

  points.forEach((p) => {
    const circle = svgEl('circle', {
      cx: xFor(p.matchday).toFixed(1),
      cy: yFor(p.position).toFixed(1),
      r: 2.5,
      class: 'position-dot',
    });
    const title = svgEl('title', {});
    title.textContent = `MD${p.matchday}: ${p.position}${ordinalSuffix(p.position)}, ${p.pts} pts`;
    circle.appendChild(title);
    svg.appendChild(circle);
  });

  drawXAxis(svg, xFor, height - padBottom);

  // Y-axis: league position, 1 (top) to 20 (bottom).
  for (const pos of YAXIS_TICKS) {
    const y = yFor(pos);
    svg.appendChild(svgEl('line', { x1: padLeft - 4, x2: padLeft, y1: y, y2: y, class: 'axis-tick' }));
    svg.appendChild(
      svgEl('text', { x: padLeft - 8, y: y + 3, class: 'axis-label', 'text-anchor': 'end' })
    ).textContent = pos;
  }
}

function renderLeagueTable(rows, highlightTeamId) {
  const tbody = document.getElementById('league-table-body');
  tbody.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    if (Number(highlightTeamId) === r.teamId) tr.className = 'highlight-row';
    tr.innerHTML = `
      <td>${r.position}</td>
      <td>${r.teamName}</td>
      <td>${r.played}</td>
      <td>${r.won}</td>
      <td>${r.draw}</td>
      <td>${r.lost}</td>
      <td>${r.goalsFor}</td>
      <td>${r.goalsAgainst}</td>
      <td>${r.goalDifference}</td>
      <td class="score-cell">${r.points}</td>
    `;
    tbody.appendChild(tr);
  }
}

let currentProgression = null; // { maxMatchday, progression: { [md]: rows[] } }
let currentTeamId = null;

function setupMatchdaySelector() {
  const select = document.getElementById('matchday-select');
  select.innerHTML = '';
  if (!currentProgression || currentProgression.maxMatchday === 0) {
    select.disabled = true;
    return;
  }
  for (let md = 1; md <= currentProgression.maxMatchday; md++) {
    const opt = document.createElement('option');
    opt.value = String(md);
    opt.textContent = `Matchday ${md}`;
    select.appendChild(opt);
  }
  select.value = String(currentProgression.maxMatchday);
  select.disabled = false;
  select.onchange = () => {
    const rows = currentProgression.progression[select.value] || [];
    renderLeagueTable(rows, currentTeamId);
  };
  select.onchange();
}

async function lookup() {
  const season = seasonSelect.value;
  const teamId = teamSelect.value;
  const teamName = teamSelect.options[teamSelect.selectedIndex]?.textContent || '';
  if (!season || !teamId) return;

  lookupBtn.disabled = true;
  setStatus(`Fetching ${teamName} — ${season}/${String(Number(season) + 1).slice(2)}…`);
  resultsSection.hidden = true;

  try {
    const [teamSeasonRes, scorersRes, progressionRes] = await Promise.all([
      fetch(`/api/team-season?team=${encodeURIComponent(teamId)}&season=${encodeURIComponent(season)}`),
      fetch(`/api/scorers?season=${encodeURIComponent(season)}`),
      fetch(`/api/table-progression?season=${encodeURIComponent(season)}`),
    ]);

    const teamSeason = await teamSeasonRes.json();
    if (!teamSeasonRes.ok) {
      if (teamSeasonRes.status === 403) {
        throw new Error("That season isn't included on the free API plan — try a more recent one.");
      }
      throw new Error(teamSeason.error || 'Failed to load team season');
    }

    // --- scoreboard ---
    const { record, standing, homeStanding, awayStanding, results } = teamSeason;
    document.getElementById('record-digits').textContent = `${record.wins}-${record.draws}-${record.losses}`;
    document.getElementById('record-sub').textContent = `${record.played} played (W-D-L)`;
    document.getElementById('goals-digits').textContent = `${record.goalsFor} : ${record.goalsAgainst}`;
    document.getElementById('position-digits').textContent = standing ? standing.position : '—';
    document.getElementById('position-sub').textContent = standing ? `${standing.points} points` : 'Standings unavailable';

    // --- home/away split tables ---
    renderSplitTable(document.getElementById('home-split-table'), homeStanding);
    renderSplitTable(document.getElementById('away-split-table'), awayStanding);

    // --- match by match ---
    const resultsBody = document.getElementById('results-body');
    resultsBody.innerHTML = '';
    for (const m of results) {
      const tr = document.createElement('tr');
      const date = m.date ? new Date(m.date).toLocaleDateString(undefined, { day: '2-digit', month: 'short' }) : '—';
      tr.innerHTML = `
        <td>${m.matchday ?? '—'}</td>
        <td>${date}</td>
        <td>${m.venue}</td>
        <td>${m.opponent}</td>
        <td class="score-cell">${m.teamScore} - ${m.oppScore}</td>
        <td>${outcomeBadge(m.outcome)}</td>
      `;
      resultsBody.appendChild(tr);
    }
    if (results.length === 0) {
      resultsBody.innerHTML = '<tr><td colspan="6">No finished matches found for this season.</td></tr>';
    }

    // --- form line ---
    renderFormChart(results);

    // --- position through the season + table-after-N-games ---
    currentTeamId = Number(teamId);
    if (progressionRes.ok) {
      const progressionData = await progressionRes.json();
      currentProgression = progressionData;

      const points = [];
      for (let md = 1; md <= progressionData.maxMatchday; md++) {
        const rows = progressionData.progression[md] || [];
        const row = rows.find((r) => r.teamId === currentTeamId);
        if (row) points.push({ matchday: md, position: row.position, pts: row.points });
      }
      renderPositionChart(points);
      setupMatchdaySelector();
    } else {
      currentProgression = null;
      renderPositionChart([]);
      document.getElementById('matchday-select').innerHTML = '';
      document.getElementById('matchday-select').disabled = true;
      document.getElementById('league-table-body').innerHTML =
        '<tr><td colspan="10">Table progression unavailable for this season.</td></tr>';
    }

    // --- top scorers (league-wide; may be unavailable on the free plan) ---
    const scorers = await scorersRes.json();
    const scorersTable = document.getElementById('scorers-table');
    const scorersBody = document.getElementById('scorers-body');
    const scorersHint = document.getElementById('scorers-hint');

    if (!scorersRes.ok || !scorers.scorers) {
      scorersTable.hidden = true;
      scorersHint.textContent = scorers.unavailable
        ? "Top scorers aren't included on the current API plan."
        : 'Top scorers are unavailable right now.';
    } else {
      scorersHint.textContent = '';
      scorersBody.innerHTML = '';
      for (const s of scorers.scorers) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${s.player?.name ?? '—'}</td>
          <td>${s.team?.name ?? '—'}</td>
          <td class="score-cell">${s.goals ?? 0}</td>
          <td class="score-cell">${s.assists ?? 0}</td>
        `;
        scorersBody.appendChild(tr);
      }
      scorersTable.hidden = false;
    }

    resultsSection.hidden = false;
    setStatus('');
  } catch (err) {
    setStatus(`Something went wrong: ${err.message}`);
  } finally {
    lookupBtn.disabled = false;
  }
}

seasonSelect.addEventListener('change', () => loadTeams(seasonSelect.value));
lookupBtn.addEventListener('click', lookup);

populateSeasons();
loadTeams(seasonSelect.value);
