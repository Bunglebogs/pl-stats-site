# Full Time — Premier League team & season lookup

A small site where a visitor picks a Premier League team and a season and
sees that team's results, league position, home/away splits, and the
competition's top scorers for that season.

Data comes from the free tier of [football-data.org](https://www.football-data.org).
That tier does **not** include individual player match stats (minutes,
cards, ratings) — only team results/standings and league-wide top scorers.
If you later want full player stats, you'd need to upgrade to a paid plan
there (or switch to a provider like API-Football) and adjust `server.js`
accordingly — the caching/throttling pattern would stay the same.

## 1. Get a free API token

1. Register at https://www.football-data.org/client/register
2. Copy the token they email/show you.

## 2. Run it locally first

```bash
cd pl-stats-site
npm install
cp .env.example .env
# open .env and paste your token in place of "your_token_here"
npm start
```

Open http://localhost:3000 — pick a season, pick a team, click "Show
stats". Confirm real data shows up before you deploy anywhere public.

Two things worth testing specifically:
- **A relegated team from an older season** (e.g. Leicester City, 2024/25) —
  confirms the team list is season-aware, not just today's 20 clubs.
- **The "Top scorers" section** — the free tier *might* not include this
  subresource. If you see "Top scorers aren't included on the current API
  plan," that's the app correctly detecting it and telling you honestly,
  not a bug.

## 3. Deploy to Render (free tier)

1. Push this folder to a GitHub repo (Render deploys from a repo).
2. In Render: **New → Web Service**, connect the repo.
3. Settings:
   - **Build command:** `npm install`
   - **Start command:** `npm start`
4. Under **Environment**, add an environment variable:
   - `FOOTBALL_DATA_TOKEN` = your token from step 1
5. Deploy. Render gives you a `https://your-app.onrender.com` URL — that's
   your public site.

Notes on the free Render tier:
- The service sleeps after inactivity and takes ~30–60s to wake on the
  next visit — normal for free hosting, not a bug.
- If you want a custom domain, Render supports adding one for free; you'd
  just need to own the domain and point its DNS at Render.

## How the rate limit is handled

football-data.org's free tier allows 10 requests/minute. The server:
- **Caches** every API response in memory for an hour, so repeat lookups
  (same team/season) don't hit the API again.
- **Throttles** outgoing requests to roughly one every 6.5 seconds, so even
  several visitors browsing at once can't blow through the limit.

This means the very first lookup for a given team/season can take a few
seconds (it's making 2–3 throttled calls); everything after that, for
anyone, is instant from cache until the server restarts.

## Project structure

```
server.js          Express server — API routes, caching, rate limiting
public/index.html  Page structure
public/style.css   Styling
public/app.js      Frontend logic (fetches from the Express API)
.env.example        Template for your local .env (never commit the real one)
```
