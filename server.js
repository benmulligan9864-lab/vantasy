// VANTASY server. Requires Node.js 18 or newer. No npm packages needed.
// Accounts, picks, leagues and the leaderboard are stored in DATA_DIR/db.json.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Model = require("./model.js");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const CFBD_KEY = process.env.CFBD_API_KEY || "";      // optional: enables college football
const TRUST_PROXY = process.env.TRUST_PROXY === "1";   // set to 1 when hosted behind a proxy
const CACHE_MS = 60 * 1000;
const START_CREDITS = 1000, MIN_STAKE = 1, MAX_STAKE = 250, SESSION_MS = 30 * 864e5, VOID_AFTER_MS = 7 * 864e5;
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const ESPN_PATH = { NFL: "football/nfl", NHL: "hockey/nhl", "College Football": "football/college-football", AFL: "australian-football/afl" };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- database ----------
// The whole game state is kept in memory and saved after every change.
// Storage is either a JSON file (DATA_DIR) or Postgres (DATABASE_URL). Use Postgres or a Render disk
// in production, because a plain Render web service wipes its files whenever it restarts.
let db = { users: {}, names: {}, sessions: {}, picks: [], leagues: [] };
const DATABASE_URL = process.env.DATABASE_URL || "";
const storage = { mode: DATABASE_URL ? "postgres" : "file", persistent: !!DATABASE_URL, warning: "" };
let pool = null, dirty = false, writing = false;

function loadFile() {
  try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, "utf8"))); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); storage.persistent = fs.statSync(DATA_DIR).dev !== fs.statSync(ROOT).dev; }
  catch { storage.persistent = false; }
  if (process.env.RENDER && !storage.persistent) {
    storage.warning = "Accounts and picks are stored on a temporary disk and will be erased whenever Render restarts or redeploys this service. Set the DATABASE_URL environment variable (Postgres) or attach a Render disk and set DATA_DIR to its mount path.";
    console.warn("WARNING: " + storage.warning);
  }
}
async function loadPg() {
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === "0" ? false : { rejectUnauthorized: false }, max: 3 });
  pool.on("error", e => console.error("Database connection error:", e.message));
  await pool.query("CREATE TABLE IF NOT EXISTS vantasy_state (id INT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const r = await pool.query("SELECT data FROM vantasy_state WHERE id = 1");
  if (r.rows[0]) db = Object.assign(db, r.rows[0].data);
  console.log(`Loaded ${Object.keys(db.users).length} accounts from Postgres.`);
}
async function flushPg() {
  if (writing) return;
  writing = true;
  try {
    while (dirty) {
      dirty = false;
      await pool.query("INSERT INTO vantasy_state (id, data) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [JSON.stringify(db)]);
    }
  } catch (e) { dirty = true; console.error("Database save failed, will retry:", e.message); setTimeout(flushPg, 5000).unref(); }
  finally { writing = false; }
}
function saveDb() {
  if (pool) { dirty = true; flushPg(); return; }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db));
  fs.renameSync(DB_FILE + ".tmp", DB_FILE);
}
async function drainDb() { for (let i = 0; i < 100 && (dirty || writing); i++) await new Promise(r => setTimeout(r, 50)); }
const round2 = n => Math.round(n * 100) / 100;

// ---------- http helpers ----------
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'"
};
function send(res, status, data, type = "application/json; charset=utf-8", extra = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...SECURITY, ...extra });
  res.end(typeof data === "string" ? data : JSON.stringify(data));
}
function clientIp(req) {
  if (TRUST_PROXY) { const f = req.headers["x-forwarded-for"]; if (f) return String(f).split(",")[0].trim(); }
  return req.socket.remoteAddress || "unknown";
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] || "").includes("application/json")) return reject(new HttpError(415, "Send JSON."));
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 20000) { reject(new HttpError(413, "Request too large.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { reject(new HttpError(400, "Invalid JSON.")); } });
    req.on("error", () => reject(new HttpError(400, "Request failed.")));
  });
}
function cookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach(p => { const i = p.indexOf("="); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim(); });
  return out;
}
const hits = new Map();
function rateLimit(ip, max = 15, windowMs = 10 * 60 * 1000) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < windowMs);
  list.push(now); hits.set(ip, list);
  if (list.length > max) throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 600000)) hits.delete(k); }, 600000).unref();

// ---------- accounts ----------
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => e ? no(e) : ok(k)));
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
async function sessionUser(req) {
  const token = cookies(req).vsid;
  if (!token) return null;
  const s = db.sessions[sha(token)];
  if (!s || s.expires < Date.now()) { if (s) { delete db.sessions[sha(token)]; saveDb(); } return null; }
  return db.users[s.userId] || null;
}
function startSession(req, res, user, status, body) {
  const token = crypto.randomBytes(32).toString("hex");
  db.sessions[sha(token)] = { userId: user.id, expires: Date.now() + SESSION_MS };
  saveDb();
  const secure = (req.headers["x-forwarded-proto"] === "https" || process.env.COOKIE_SECURE === "1") ? "; Secure" : "";
  send(res, status, body, undefined, { "Set-Cookie": `vsid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${secure}` });
}
function pendingStakes() {
  const m = {};
  db.picks.forEach(p => { if (p.status === "pending") m[p.userId] = (m[p.userId] || 0) + p.stake; });
  return m;
}
function publicUser(u, pend = pendingStakes()) {
  return { id: u.id, username: u.username, credits: round2(u.credits), total: round2(u.credits + (pend[u.id] || 0)) };
}
function board(userIds) {
  const pend = pendingStakes(), stats = {};
  db.picks.forEach(p => { const s = stats[p.userId] || (stats[p.userId] = { picks: 0, won: 0 }); s.picks++; if (p.status === "won") s.won++; });
  return userIds.map(id => db.users[id]).filter(Boolean)
    .map(u => ({ username: u.username, total: round2(u.credits + (pend[u.id] || 0)), credits: round2(u.credits), picks: (stats[u.id] || {}).picks || 0, won: (stats[u.id] || {}).won || 0, id: u.id }))
    .sort((a, b) => b.total - a.total || a.username.localeCompare(b.username))
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

// ---------- sports data ----------
async function fetchJson(url, headers = {}) {
  const r = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} returned HTTP ${r.status}`);
  return r.json();
}
const num = v => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) ? null : Number(v);
function normaliseStatus(raw, complete) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("final") || s.includes("complete") || Number(complete) >= 100) return "finished";
  if (s.includes("progress") || s.includes("quarter") || s.includes("half") || s.includes("live") || (Number(complete) > 0 && Number(complete) < 100)) return "live";
  return "upcoming";
}
function nflSituation(comp, e) {
  const s = comp.situation;
  if (!s || !(Number(s.down) >= 1)) return null;
  const text = String(s.possessionText || s.downDistanceText || "");
  const m = text.match(/\b([A-Z]{2,4})\s+(\d{1,2})\b/);
  let x = null;
  if (m) x = m[1] === e.homeAbbr ? Number(m[2]) : m[1] === e.awayAbbr ? 100 - Number(m[2]) : null;
  const dir = String(s.possession) === String(e.homeId) ? 1 : -1;
  const dist = Number(s.distance) || 0;
  return { down: Number(s.down), distance: dist, text: s.downDistanceText || s.shortDownDistanceText || "", possessionId: s.possession ?? null, x, dir,
    fdX: x == null ? null : Math.max(0, Math.min(100, x + dir * dist)), isRedZone: !!s.isRedZone, homeTimeouts: s.homeTimeouts ?? null, awayTimeouts: s.awayTimeouts ?? null };
}
function espnEvent(league, ev) {
  const comp = ev.competitions?.[0] || {}, cs = comp.competitors || [];
  const h = cs.find(t => t.homeAway === "home") || cs[0] || {}, a = cs.find(t => t.homeAway === "away") || cs[1] || {};
  const st = ev.status?.type || {};
  const status = st.state === "post" ? "finished" : st.state === "in" ? "live" : st.state === "pre" ? "upcoming"
    : normaliseStatus(`${st.name || ""} ${st.description || ""}`, st.completed ? 100 : 0);
  const key = league === "NFL" ? "nfl" : "nhl";
  const out = {
    id: `${key}-${ev.id}`, sourceId: ev.id, league, sport: league,
    home: h.team?.displayName || h.team?.name || "Home team", away: a.team?.displayName || a.team?.name || "Away team",
    homeAbbr: h.team?.abbreviation || "", awayAbbr: a.team?.abbreviation || "", homeId: h.team?.id || null, awayId: a.team?.id || null,
    homeLogo: h.team?.logo || null, awayLogo: a.team?.logo || null,
    date: ev.date, startMs: Date.parse(ev.date) || null, venue: comp.venue?.fullName || "Venue not listed",
    round: league === "NFL" ? (ev.week?.number ? `Week ${ev.week.number}` : "NFL") : (ev.season?.name || "NHL"),
    status, statusText: st.detail || st.description || status,
    homeScore: status === "upcoming" ? null : num(h.score), awayScore: status === "upcoming" ? null : num(a.score), source: "ESPN"
  };
  if (league === "NFL" && status === "live") out.situation = nflSituation(comp, out);
  return out;
}
async function loadNfl() {
  const year = new Date().getFullYear();
  const d = await fetchJson(`${ESPN}football/nfl/scoreboard?limit=1000&dates=${year}&seasontype=2`);
  return (d.events || []).map(e => espnEvent("NFL", e));
}
async function loadNhl() {
  const now = new Date(), y = now.getUTCMonth() < 6 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  const end = new Date(now.getTime() + 7 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  let d;
  try { d = await fetchJson(`${ESPN}hockey/nhl/scoreboard?limit=1000&dates=${y}1001-${end}`); }
  catch { d = await fetchJson(`${ESPN}hockey/nhl/scoreboard?limit=1000`); }
  return (d.events || []).map(e => espnEvent("NHL", e));
}
async function loadAfl() {
  const year = new Date().getFullYear(), base = "https://api.squiggle.com.au/?q=";
  const h = { "User-Agent": "Vantasy/1.0 (personal project)" };
  const [g, t] = await Promise.all([fetchJson(`${base}games;year=${year}`, h), fetchJson(`${base}teams;year=${year}`, h)]);
  const games = Array.isArray(g) ? g : (g.games || []), teams = Array.isArray(t) ? t : (t.teams || []);
  const map = {};
  teams.forEach(x => { map[x.id] = { name: x.name || x.fullname || x.team, logo: x.logo ? (/^https?:/.test(x.logo) ? x.logo : "https://squiggle.com.au" + x.logo) : null }; });
  return games.map(x => {
    const side = p => {
      const id = x[p + "teamid"] ?? x[p + "team"], raw = x[p + "team"];
      return { name: x[p + "teamname"] || (typeof raw === "string" && isNaN(raw) ? raw : map[id]?.name) || `Team ${id}`, logo: map[id]?.logo || null };
    };
    const H = side("h"), A = side("a"), status = normaliseStatus(x.timestr, x.complete);
    return {
      id: `afl-${x.id}`, sourceId: x.id, league: "AFL", sport: "AFL", home: H.name, away: A.name, homeLogo: H.logo, awayLogo: A.logo,
      date: x.date, startMs: x.unixtime ? x.unixtime * 1000 : null, venue: x.venue || "Venue not listed", round: x.round ? `Round ${x.round}` : "AFL",
      status, statusText: x.timestr || status, homeScore: status === "upcoming" ? null : num(x.hscore), awayScore: status === "upcoming" ? null : num(x.ascore),
      scoreDetail: `${x.hgoals ?? "?"}.${x.hbehinds ?? "?"} / ${x.agoals ?? "?"}.${x.abehinds ?? "?"}`, source: "Squiggle"
    };
  });
}
async function loadCfb() {
  if (!CFBD_KEY) throw new Error("Not enabled. Set the CFBD_API_KEY environment variable on the server.");
  const year = new Date().getFullYear(), headers = { Authorization: `Bearer ${CFBD_KEY}` };
  const base = "https://api.collegefootballdata.com/games";
  const lists = await Promise.all(["regular", "postseason"].map(s => fetchJson(`${base}?year=${year}&seasonType=${s}&classification=fbs`, headers)));
  const seen = new Set();
  return lists.flat().filter(g => !seen.has(g.id) && seen.add(g.id)).map(g => {
    const status = normaliseStatus(g.status, g.completed ? 100 : 0);
    const logo = id => id ? `https://a.espncdn.com/i/teamlogos/ncaa/500/${id}.png` : null;
    const start = g.startDate || g.startTime;
    return {
      id: `cfb-${g.id}`, sourceId: g.id, league: "College Football", sport: "College Football", home: g.homeTeam || "Home team", away: g.awayTeam || "Away team",
      homeId: g.homeId || null, awayId: g.awayId || null, homeLogo: logo(g.homeId), awayLogo: logo(g.awayId),
      date: start, startMs: Date.parse(start) || null, venue: g.venue || "Venue not listed", round: g.week ? `Week ${g.week}` : (g.seasonType || "College football"),
      status, statusText: g.status || status, homeScore: status === "upcoming" ? null : num(g.homePoints), awayScore: status === "upcoming" ? null : num(g.awayPoints), source: "CollegeFootballData"
    };
  });
}
function recordOf(b) {
  if (!b || typeof b !== "object") return null;
  const raw = b.record || b.proRecord || b.professionalRecord;
  if (typeof raw === "string") { const m = raw.match(/(\d+)\s*[-–]\s*(\d+)(?:\s*[-–]\s*(\d+))?/); if (m) return { wins: +m[1], losses: +m[2], draws: +(m[3] || 0) }; }
  const r = typeof raw === "object" && raw ? raw : b;
  return Number.isFinite(Number(r.wins)) && Number.isFinite(Number(r.losses)) ? { wins: +r.wins, losses: +r.losses, draws: +(r.draws || 0) } : null;
}
async function loadBoxing() {
  const d = await fetchJson("https://openboxing.org/api/bouts/scheduled/index.json");
  const list = Array.isArray(d) ? d : (Array.isArray(d.bouts) ? d.bouts : []);
  return list.map((b, i) => {
    const A = b.boxers?.boxerA || b.boxerA || b.boxer1 || b.fighter1 || {}, B = b.boxers?.boxerB || b.boxerB || b.boxer2 || b.fighter2 || {};
    const nameOf = x => typeof x === "string" ? x : (x.name || x.fullName || [x.firstName, x.lastName].filter(Boolean).join(" ") || "Fighter");
    const img = x => (x && typeof x === "object" && (x.image || x.photo || x.imageUrl || x.headshot)) || null;
    const raw = b.status || "Scheduled", date = b.date || b.scheduledDate || b.startDate || null;
    return {
      id: `boxing-${b.boutId || b.id || i}`, sourceId: b.boutId || b.id || i, league: "Boxing", sport: "Boxing", home: nameOf(A), away: nameOf(B),
      homeLogo: img(A), awayLogo: img(B), homeRecord: recordOf(A), awayRecord: recordOf(B),
      date, startMs: Date.parse(date) || null, venue: b.location?.venue || b.location?.name || (typeof b.location === "string" ? b.location : "Venue not listed"),
      round: b.weight || b.weightClass || "World-title bout", status: normaliseStatus(raw, b.completed ? 100 : 0), statusText: raw,
      homeScore: null, awayScore: null, source: "Open Boxing", boutResult: b.result || null, titles: Array.isArray(b.titles) ? b.titles.join(", ") : (b.titles || "")
    };
  });
}

const LOADERS = { AFL: loadAfl, NFL: loadNfl, NHL: loadNhl, "College Football": loadCfb, Boxing: loadBoxing };
let eventState = { list: [], feeds: {}, at: 0 }, inflight = null;
async function refreshEvents() {
  const names = Object.keys(LOADERS);
  const results = await Promise.allSettled(names.map(n => LOADERS[n]()));
  let list = [];
  names.forEach((n, i) => {
    const r = results[i];
    if (r.status === "fulfilled") { eventState.feeds[n] = { ok: true, count: r.value.length, at: Date.now() }; list = list.concat(r.value); }
    else {
      eventState.feeds[n] = { ok: false, error: r.reason.message, count: 0, at: Date.now() };
      list = list.concat(eventState.list.filter(e => e.league === n)); // keep last good data
    }
  });
  const rank = { live: 0, upcoming: 1, finished: 2 };
  eventState.list = list.sort((a, b) => (rank[a.status] - rank[b.status]) || (new Date(a.date || 0) - new Date(b.date || 0)));
  eventState.at = Date.now();
}
async function getEvents() {
  if (Date.now() - eventState.at < CACHE_MS) return eventState;
  if (!inflight) inflight = refreshEvents().finally(() => { inflight = null; });
  await inflight;
  return eventState;
}
const canPick = e => e.league !== "Boxing" && e.status === "upcoming" && (e.startMs == null || e.startMs > Date.now());

// ---------- settlement ----------
let settling = false;
async function settle() {
  if (settling) return;
  settling = true;
  try {
    const { list } = await getEvents(), map = new Map(list.map(e => [e.id, e])), now = Date.now();
    let changed = false;
    for (const p of db.picks) {
      if (p.status !== "pending") continue;
      const e = map.get(p.eventId), user = db.users[p.userId];
      if (!user) continue;
      if (e && e.status === "finished" && Number.isFinite(e.homeScore) && Number.isFinite(e.awayScore)) {
        const win = Model.grade(p, e);
        p.status = win ? "won" : "lost"; p.payout = win ? round2(p.stake * p.odds) : 0;
        user.credits = round2(user.credits + p.payout); p.settledAt = now; changed = true;
      } else if (p.startMs && now - p.startMs > VOID_AFTER_MS && (!e || e.status !== "live")) {
        p.status = "void"; p.payout = p.stake; user.credits = round2(user.credits + p.stake); p.settledAt = now; changed = true;
      }
    }
    if (changed) saveDb();
  } catch (e) { console.error("Settlement error:", e.message); }
  finally { settling = false; }
}

// ---------- lineups and game stats (ESPN) ----------
const lineupCache = new Map();
const flat = r => (r.athletes || []).flatMap(g => g.items ? g.items : [g]);
const player = x => ({
  name: x.athlete?.displayName || x.displayName || x.fullName || "Player",
  jersey: x.jersey ?? x.athlete?.jersey ?? "", pos: x.position?.abbreviation || x.athlete?.position?.abbreviation || "", starter: !!x.starter
});
async function findAflEspnEvent(e) {
  const t = e.startMs || Date.parse(e.date); if (!t) return null;
  const f = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
  const d = await fetchJson(`${ESPN}${ESPN_PATH.AFL}/scoreboard?dates=${f(t - 864e5)}-${f(t + 864e5)}`);
  const norm = s => String(s || "").toLowerCase();
  const same = (a, b) => norm(a).includes(norm(b)) || norm(b).includes(norm(a));
  return (d.events || []).find(ev => {
    const cs = ev.competitions?.[0]?.competitors || [];
    const h = cs.find(c => c.homeAway === "home")?.team?.displayName, a = cs.find(c => c.homeAway === "away")?.team?.displayName;
    return h && a && same(h, e.home) && same(a, e.away);
  }) || null;
}
async function buildLineup(e) {
  const out = { available: false, confirmed: false, starters: { home: [], away: [] }, roster: { home: [], away: [] }, leaders: [], teamStats: [], note: "" };
  const sport = ESPN_PATH[e.league];
  if (!sport) { out.note = e.league === "Boxing" ? "Lineups do not apply to boxing. Fighter records are shown above." : "No lineup source for this league."; return out; }
  let id = e.sourceId, ids = { home: e.homeId, away: e.awayId };
  if (e.league === "AFL") {
    const ev = await findAflEspnEvent(e);
    if (!ev) { out.note = "AFL team lists were not found yet. Official teams are usually named about 24 hours before the first bounce."; return out; }
    id = ev.id;
    const cs = ev.competitions?.[0]?.competitors || [];
    ids = { home: cs.find(c => c.homeAway === "home")?.team?.id, away: cs.find(c => c.homeAway === "away")?.team?.id };
  }
  let summary = {};
  try { summary = await fetchJson(`${ESPN}${sport}/summary?event=${encodeURIComponent(id)}`); } catch { /* fall back to team rosters */ }
  (summary.rosters || []).forEach(r => {
    const side = r.homeAway === "away" ? "away" : "home";
    const list = (r.roster || []).map(player);
    out.starters[side] = list.filter(p => p.starter);
    out.roster[side] = list.filter(p => !p.starter);
  });
  out.confirmed = out.starters.home.length > 0 || out.starters.away.length > 0;
  if (!out.confirmed) {
    await Promise.all(["home", "away"].map(async side => {
      if (!ids[side]) return;
      try { out.roster[side] = flat(await fetchJson(`${ESPN}${sport}/teams/${ids[side]}/roster`)).map(player); } catch { /* leave empty */ }
    }));
  }
  (summary.leaders || []).forEach(t => {
    const side = String(t.team?.id) === String(ids.away) ? "away" : "home";
    (t.leaders || []).slice(0, 4).forEach(c => { const top = c.leaders?.[0]; if (top) out.leaders.push({ side, category: c.displayName || c.name, name: top.athlete?.displayName || "", value: top.displayValue || "" }); });
  });
  const bt = summary.boxscore?.teams || [];
  const hs = bt.find(t => t.homeAway === "home")?.statistics || [], as = bt.find(t => t.homeAway === "away")?.statistics || [];
  out.teamStats = hs.slice(0, 14).map(s => ({ label: s.label || s.name, home: s.displayValue, away: as.find(x => (x.name || x.label) === (s.name || s.label))?.displayValue ?? "–" }));
  out.available = out.confirmed || out.roster.home.length > 0 || out.roster.away.length > 0;
  out.note = out.confirmed ? "Confirmed starting lineup."
    : out.available ? "Starting lineup not announced yet. Showing the current team roster instead." : "No roster or lineup was returned for this match.";
  return out;
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, auth = false) => routes.push({ method, pattern, handler, auth });
function match(pattern, pathname) {
  const a = pattern.split("/"), b = pathname.split("/");
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);

route("POST", "/api/register", async ({ req, res, body, ip }) => {
  rateLimit(ip);
  const username = clean(body.username, 20), password = String(body.password || "");
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) throw new HttpError(400, "Username must be 3–20 letters, numbers or underscores.");
  if (password.length < 8 || password.length > 200) throw new HttpError(400, "Password must be at least 8 characters.");
  if (db.names[username.toLowerCase()]) throw new HttpError(409, "That username is taken.");
  const salt = crypto.randomBytes(16).toString("hex");
  const user = { id: crypto.randomUUID(), username, salt, hash: (await scrypt(password, salt)).toString("hex"), credits: START_CREDITS, createdAt: Date.now() };
  if (db.names[username.toLowerCase()]) throw new HttpError(409, "That username is taken.");
  db.users[user.id] = user; db.names[username.toLowerCase()] = user.id;
  startSession(req, res, user, 201, { user: publicUser(user), bonus: START_CREDITS });
});
route("POST", "/api/login", async ({ req, res, body, ip }) => {
  rateLimit(ip);
  const user = db.users[db.names[String(body.username || "").toLowerCase()]];
  const salt = user ? user.salt : "0".repeat(32);
  const hash = await scrypt(String(body.password || "").slice(0, 200), salt);
  if (!user || !crypto.timingSafeEqual(hash, Buffer.from(user.hash, "hex"))) throw new HttpError(401, "Username or password is incorrect.");
  startSession(req, res, user, 200, { user: publicUser(user) });
});
route("POST", "/api/logout", ({ req, res }) => {
  const t = cookies(req).vsid;
  if (t && db.sessions[sha(t)]) { delete db.sessions[sha(t)]; saveDb(); }
  send(res, 200, { ok: true }, undefined, { "Set-Cookie": "vsid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" });
});
route("GET", "/api/me", ({ res, user }) => send(res, 200, { user: user ? publicUser(user) : null }));
route("GET", "/api/health", ({ res }) => send(res, 200, { ok: true, storage: storage.mode, persistent: storage.persistent, warning: storage.warning }));

route("GET", "/api/events", async ({ res }) => {
  const s = await getEvents();
  send(res, 200, { events: s.list.map(e => ({ ...e, canPick: canPick(e) })), feeds: s.feeds, updated: s.at, cfbEnabled: !!CFBD_KEY,
    limits: { min: MIN_STAKE, max: MAX_STAKE } });
});
route("GET", "/api/lineup", async ({ res, url }) => {
  const id = url.searchParams.get("eventId") || "";
  const e = (await getEvents()).list.find(x => x.id === id);
  if (!e) throw new HttpError(404, "Match not found.");
  const hit = lineupCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return send(res, 200, hit.value);
  let value;
  try { value = await buildLineup(e); } catch (err) { value = { available: false, starters: { home: [], away: [] }, roster: { home: [], away: [] }, leaders: [], teamStats: [], note: "Lineup data could not be loaded right now." }; }
  lineupCache.set(id, { at: Date.now(), value });
  send(res, 200, value);
});

route("GET", "/api/picks", ({ res, user }) => send(res, 200, { picks: db.picks.filter(p => p.userId === user.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 300).map(({ userId, ...p }) => p) }), true);
route("POST", "/api/picks", async ({ res, user, body }) => {
  const { list } = await getEvents();
  const e = list.find(x => x.id === body.eventId);
  if (!e || !canPick(e)) throw new HttpError(400, "Picks for this match are closed.");
  const q = Model.quote(e, list, body.type, body.value);
  if (!q) throw new HttpError(400, "That pick is not valid.");
  const stake = Number(body.stake);
  if (!Number.isInteger(stake) || stake < MIN_STAKE || stake > MAX_STAKE) throw new HttpError(400, `Stake must be a whole number from ${MIN_STAKE} to ${MAX_STAKE} credits.`);
  if (stake > user.credits) throw new HttpError(400, `You only have ${round2(user.credits)} credits.`);
  if (db.picks.some(p => p.userId === user.id && p.eventId === e.id && p.status === "pending" && p.key === q.key)) throw new HttpError(409, "You already made that exact pick.");
  user.credits = round2(user.credits - stake);
  const pick = { id: crypto.randomUUID(), userId: user.id, eventId: e.id, league: e.league, match: `${e.home} vs ${e.away}`, type: body.type, value: body.value, key: q.key,
    label: q.label, stake, odds: q.odds, pct: q.pct, status: "pending", payout: 0, createdAt: Date.now(), startMs: e.startMs || Date.parse(e.date) || null };
  db.picks.push(pick); saveDb();
  const { userId, ...out } = pick;
  send(res, 201, { pick: out, user: publicUser(user) });
}, true);
route("DELETE", "/api/picks/:id", ({ res, user, params }) => {
  const i = db.picks.findIndex(p => p.id === params.id && p.userId === user.id);
  if (i < 0) throw new HttpError(404, "Pick not found.");
  const p = db.picks[i], e = eventState.list.find(x => x.id === p.eventId);
  if (p.status !== "pending" || !e || !canPick(e)) throw new HttpError(400, "This pick is locked because the match has started.");
  user.credits = round2(user.credits + p.stake); db.picks.splice(i, 1); saveDb();
  send(res, 200, { user: publicUser(user) });
}, true);

route("GET", "/api/leaderboard", ({ res, user }) => {
  const all = board(Object.keys(db.users)), top = all.slice(0, 50).map(({ id, ...r }) => r);
  const me = user ? all.find(r => r.id === user.id) : null;
  send(res, 200, { top, me: me ? { rank: me.rank, total: me.total } : null, players: all.length, updated: Date.now() });
});

const mineLeagues = u => db.leagues.filter(l => l.members.includes(u.id));
const leagueOut = l => ({ id: l.id, name: l.name, code: l.code, members: l.members.length, owner: db.users[l.ownerId]?.username || "" });
route("GET", "/api/leagues", ({ res, user }) => send(res, 200, { leagues: mineLeagues(user).map(leagueOut) }), true);
route("POST", "/api/leagues", ({ res, user, body }) => {
  const name = clean(body.name, 30);
  if (name.length < 3) throw new HttpError(400, "League name must be at least 3 characters.");
  if (mineLeagues(user).length >= 10) throw new HttpError(400, "You can be in up to 10 leagues.");
  let code; do { code = Array.from({ length: 6 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[crypto.randomInt(31)]).join(""); } while (db.leagues.some(l => l.code === code));
  const league = { id: crypto.randomUUID(), name, code, ownerId: user.id, members: [user.id], createdAt: Date.now() };
  db.leagues.push(league); saveDb();
  send(res, 201, { league: leagueOut(league) });
}, true);
route("POST", "/api/leagues/join", ({ res, user, body, ip }) => {
  rateLimit(ip + ":join", 30);
  const league = db.leagues.find(l => l.code === clean(body.code, 6).toUpperCase());
  if (!league) throw new HttpError(404, "No league has that code.");
  if (league.members.includes(user.id)) throw new HttpError(409, "You are already in that league.");
  if (league.members.length >= 50) throw new HttpError(400, "That league is full (50 players).");
  if (mineLeagues(user).length >= 10) throw new HttpError(400, "You can be in up to 10 leagues.");
  league.members.push(user.id); saveDb();
  send(res, 200, { league: leagueOut(league) });
}, true);
route("GET", "/api/leagues/:id", ({ res, user, params }) => {
  const l = db.leagues.find(x => x.id === params.id && x.members.includes(user.id));
  if (!l) throw new HttpError(404, "League not found.");
  send(res, 200, { league: leagueOut(l), table: board(l.members).map(({ id, ...r }) => ({ ...r, you: id === user.id })), updated: Date.now() });
}, true);
route("POST", "/api/leagues/:id/leave", ({ res, user, params }) => {
  const i = db.leagues.findIndex(x => x.id === params.id && x.members.includes(user.id));
  if (i < 0) throw new HttpError(404, "League not found.");
  const l = db.leagues[i];
  l.members = l.members.filter(m => m !== user.id);
  if (!l.members.length) db.leagues.splice(i, 1); else if (l.ownerId === user.id) l.ownerId = l.members[0];
  saveDb(); send(res, 200, { ok: true });
}, true);

async function handleApi(req, res, url) {
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const params = match(r.pattern, url.pathname);
      if (!params) continue;
      const ctx = { req, res, url, params, ip: clientIp(req), user: await sessionUser(req), body: null };
      if (r.auth && !ctx.user) throw new HttpError(401, "Please log in.");
      if (req.method === "POST") ctx.body = await readJson(req);
      return await r.handler(ctx);
    }
    send(res, 404, { error: "Not found" });
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: "Something went wrong on the server." });
  }
}

// Only these files are public. The data folder, server.js and package.json are never served.
const STATIC = { "/": "index.html", "/index.html": "index.html", "/style.css": "style.css", "/script.js": "script.js", "/model.js": "model.js", "/field.js": "field.js", "/logo.svg": "logo.svg", "/logo.png": "logo.png" };
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  const file = STATIC[url.pathname];
  if (!file || req.method !== "GET") return send(res, 404, "File not found", "text/plain; charset=utf-8");
  fs.readFile(path.join(ROOT, file), (err, data) => {
    if (err) return send(res, 404, "File not found", "text/plain; charset=utf-8");
    const img = /\.(svg|png)$/.test(file);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)], "Cache-Control": img ? "public, max-age=86400" : "no-cache", ...SECURITY });
    res.end(data);
  });
});

const ready = DATABASE_URL ? loadPg() : Promise.resolve(loadFile());
if (require.main === module) {
  ready.then(() => {
    server.listen(PORT, () => console.log(`Vantasy is running on port ${PORT} (storage: ${storage.mode}${storage.persistent ? ", persistent" : ""})`));
    settle(); setInterval(settle, CACHE_MS + 5000);
  }).catch(err => { console.error("Could not start:", err.message); process.exit(1); });
  process.on("SIGTERM", async () => { await drainDb(); process.exit(0); });
}
module.exports = { server, ready, _test: { setEvents: list => { eventState = { list, feeds: {}, at: Date.now() + 1e12 }; }, settle, db: () => db, setLineup: (id, value) => lineupCache.set(id, { at: Date.now() + 1e12, value }) } };
