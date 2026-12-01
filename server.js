// VANTASY server
// Requires Node.js 18 or newer. No npm packages needed.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const cache = new Map();
const CACHE_MS = 60 * 1000;

function send(res, status, data, contentType = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*"
  });
  res.end(typeof data === "string" ? data : JSON.stringify(data));
}

async function cached(key, fetcher) {
  const now = Date.now();
  const saved = cache.get(key);
  if (saved && now - saved.time < CACHE_MS) return saved.value;
  const value = await fetcher();
  cache.set(key, { time: now, value });
  return value;
}

async function getAfl(year) {
  return cached(`afl-${year}`, async () => {
    const headers = {
      "Accept": "application/json",
      "User-Agent": "VirtualFantasyLocalApp/1.0 (personal development project)"
    };
    const base = "https://api.squiggle.com.au/?q=";
    const [gamesResponse, teamsResponse] = await Promise.all([
      fetch(`${base}games;year=${encodeURIComponent(year)}`, { headers }),
      fetch(`${base}teams;year=${encodeURIComponent(year)}`, { headers })
    ]);
    if (!gamesResponse.ok) throw new Error(`Squiggle games request failed (${gamesResponse.status})`);
    if (!teamsResponse.ok) throw new Error(`Squiggle teams request failed (${teamsResponse.status})`);
    const [games, teams] = await Promise.all([gamesResponse.json(), teamsResponse.json()]);
    return { games: Array.isArray(games) ? games : [], teams: Array.isArray(teams) ? teams : [] };
  });
}

async function getCollegeFootball(year, apiKey) {
  if (!apiKey) throw new Error("Missing College Football Data API key");
  const keyTag = apiKey.slice(-6);
  return cached(`cfb-${year}-${keyTag}`, async () => {
    const headers = { "Authorization": `Bearer ${apiKey}`, "Accept": "application/json" };
    const base = "https://api.collegefootballdata.com/games";
    const urls = [
      `${base}?year=${year}&seasonType=regular&classification=fbs`,
      `${base}?year=${year}&seasonType=postseason&classification=fbs`
    ];
    const responses = await Promise.all(urls.map(url => fetch(url, { headers })));
    const bad = responses.find(r => !r.ok);
    if (bad) throw new Error(`College Football Data request failed (${bad.status})`);
    const lists = await Promise.all(responses.map(r => r.json()));
    const seen = new Set();
    return lists.flat().filter(g => {
      if (seen.has(g.id)) return false;
      seen.add(g.id);
      return true;
    });
  });
}

// ESPN scoreboard supplies NFL fixtures, status and scores.
async function getNfl(year, week, seasonType) {
  const cacheKey = `nfl-${year}-${week || "all"}-${seasonType}`;
  return cached(cacheKey, async () => {
    const params = new URLSearchParams({
      limit: "1000",
      dates: String(year),
      seasontype: String(seasonType)
    });
    if (week) params.set("week", String(week));
    const endpoint = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
    const response = await fetch(`${endpoint}?${params}`);
    if (!response.ok) throw new Error(`NFL data request failed (${response.status})`);
    const data = await response.json();
    return {
      league: "NFL",
      season: data.season || null,
      week: data.week || null,
      events: Array.isArray(data.events) ? data.events : []
    };
  });
}

// ESPN scoreboard supplies NHL fixtures, live status and scores.
async function getNhl() {
  return cached("nhl-scoreboard", async () => {
    const endpoint = "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?limit=1000";
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`NHL data request failed (${response.status})`);
    const data = await response.json();
    return {
      league: "NHL",
      events: Array.isArray(data.events) ? data.events : [],
      leagues: Array.isArray(data.leagues) ? data.leagues : []
    };
  });
}

// Scheduled world-title bouts; not every undercard bout.
async function getBoxing() {
  return cached("boxing-scheduled-title-bouts", async () => {
    const endpoint = "https://openboxing.org/api/bouts/scheduled/index.json";
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`Boxing data request failed (${response.status})`);
    const data = await response.json();
    const bouts = Array.isArray(data)
      ? data
      : (Array.isArray(data.bouts) ? data.bouts : []);
    return {
      league: "Boxing",
      coverage: "Scheduled world-title bouts; not every undercard bout",
      events: bouts
    };
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/api/health") {
    return send(res, 200, { ok: true, message: "Vantasy server is running" });
  }

  if (url.pathname === "/api/afl") {
    const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
    try { return send(res, 200, await getAfl(year)); }
    catch (err) { return send(res, 502, { error: err.message }); }
  }

  if (url.pathname === "/api/cfb") {
    const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
    const apiKey = req.headers["x-cfbd-key"];
    if (!apiKey) return send(res, 400, { error: "Missing x-cfbd-key header" });
    try { return send(res, 200, await getCollegeFootball(year, apiKey)); }
    catch (err) { return send(res, 502, { error: err.message }); }
  }

  if (url.pathname === "/api/nfl") {
    const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
    const week = Number(url.searchParams.get("week")) || null;
    const seasonType = Number(url.searchParams.get("seasontype")) || 2;
    if (year < 2000 || year > 2100) return send(res, 400, { error: "Invalid NFL season year" });
    if (week && (week < 1 || week > 22)) return send(res, 400, { error: "Invalid NFL week" });
    if (![1, 2, 3].includes(seasonType)) return send(res, 400, { error: "Invalid NFL season type" });
    try { return send(res, 200, await getNfl(year, week, seasonType)); }
    catch (err) { return send(res, 502, { error: err.message }); }
  }

  if (url.pathname === "/api/nhl") {
    try { return send(res, 200, await getNhl()); }
    catch (err) { return send(res, 502, { error: err.message }); }
  }

  if (url.pathname === "/api/boxing") {
    try { return send(res, 200, await getBoxing()); }
    catch (err) { return send(res, 502, { error: err.message }); }
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { return send(res, 400, { error: "Invalid URL path" }); }

  if (pathname === "/") pathname = "/index.html";

  const filePath = path.resolve(ROOT, "." + pathname);

  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, "index.html")) {
    return send(res, 403, { error: "Forbidden" });
  }

  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, "File not found", "text/plain; charset=utf-8");
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8"
    };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
    res.end(data);
  });
});

server.listen(PORT, () => console.log(`Vantasy is running on port ${PORT}`));