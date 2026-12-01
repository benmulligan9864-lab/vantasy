// Local development server for VIRTUAL FANTASY.
// Requires Node.js 18 or newer. No npm packages are needed.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = 3000;
const ROOT = __dirname;
const cache = new Map();
const CACHE_MS = 60 * 1000;

function send(res, status, data, contentType = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "http://localhost:3000"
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
      "User-Agent": "VirtualFantasyLocalApp/1.0 (contact:vantasy3478@gmail.com)"
    };
    const base = "https://api.squiggle.com.au/?q=";
    const [gamesResponse, teamsResponse] = await Promise.all([
      fetch(`${base}games;year=${encodeURIComponent(year)}`, { headers }),
      fetch(`${base}teams;year=${encodeURIComponent(year)}`, { headers })
    ]);
    if (!gamesResponse.ok) throw new Error(`Squiggle games request failed (${gamesResponse.status})`);
    if (!teamsResponse.ok) throw new Error(`Squiggle teams request failed (${teamsResponse.status})`);
    
const [gamesData, teamsData] = await Promise.all([
  gamesResponse.json(),
  teamsResponse.json()
]);

const games = Array.isArray(gamesData)
  ? gamesData
  : (gamesData?.games || []);

const teams = Array.isArray(teamsData)
  ? teamsData
  : (teamsData?.teams || []);

return { games, teams };


async function getCollegeFootball(year, apiKey) {
  if (!apiKey) throw new Error("Missing College Football Data API key");
  // Cache separately for each local API key without storing the key in the cache key.
  const keyTag = apiKey.slice(-6);
  return cached(`cfb-${year}-${keyTag}`, async () => {
    const headers = {
      "Authorization": `Bearer ${apiKey}`,
      "Accept": "application/json"
    };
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/api/health") return send(res, 200, { ok: true, message: "Virtual Fantasy server is running" });

  if (url.pathname === "/api/afl") {
    const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
    try {
      const data = await getAfl(year);
      return send(res, 200, data);
    } catch (err) {
      return send(res, 502, { error: err.message });
    }
  }

  if (url.pathname === "/api/cfb") {
    const year = Number(url.searchParams.get("year")) || new Date().getFullYear();
    const apiKey = req.headers["x-cfbd-key"];
    if (!apiKey) return send(res, 400, { error: "Missing x-cfbd-key header" });
    try {
      const data = await getCollegeFootball(year, apiKey);
      return send(res, 200, data);
    } catch (err) {
      return send(res, 502, { error: err.message });
    }
  }

  // Serve the website files from this project folder.
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  const filePath = path.resolve(ROOT, "." + pathname);
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== path.join(ROOT, "index.html")) {
    return send(res, 403, { error: "Forbidden" });
  }
  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, "File not found", "text/plain; charset=utf-8");
    const ext = path.extname(filePath).toLowerCase();
    const types = {".html":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"text/javascript; charset=utf-8",".json":"application/json; charset=utf-8"};
    res.writeHead(200, {"Content-Type": types[ext] || "application/octet-stream"});
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`Virtual Fantasy is running at http://localhost:${PORT}`);
  console.log("Keep this terminal open while using the website. Press Ctrl+C to stop.");
});
