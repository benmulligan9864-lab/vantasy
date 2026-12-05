// VANTASY server. Requires Node.js 18 or newer. No npm packages needed.
// Accounts, picks, leagues and the leaderboard are stored in DATA_DIR/db.json.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const Model = require("./model.js");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const CFBD_KEY = process.env.CFBD_API_KEY || "";      // optional: enables college football
const TRUST_PROXY = process.env.TRUST_PROXY === "1";   // set to 1 when hosted behind a proxy
const CACHE_MS = 60 * 1000;
const START_CREDITS = 1000, MIN_STAKE = 1, MAX_STAKE = 250, SESSION_MS = 30 * 864e5, VOID_AFTER_MS = 7 * 864e5;
const DAILY_BONUS = Number(process.env.DAILY_BONUS) || 100;   // credits for the first visit of each calendar day
const BONUS_TZ = process.env.BONUS_TZ || "Australia/Melbourne"; // timezone that decides when "a new day" starts
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const ESPN_PATH = { NFL: "football/nfl", NHL: "hockey/nhl", "College Football": "football/college-football", AFL: "australian-football/afl",
  NBA: "basketball/nba", "Premier League": "soccer/eng.1", "A-League": "soccer/aus.1", NRL: "rugby-league/3",
  MLB: "baseball/mlb", NBL: "basketball/nbl", "College Basketball": "basketball/mens-college-basketball", "Champions League": "soccer/uefa.champions",
  "La Liga": "soccer/esp.1", "Rugby Union": "rugby/270557", Cricket: "cricket/8044" };
const SLUG = { NFL: "nfl", NHL: "nhl", NBA: "nba", "Premier League": "epl", "A-League": "aleague", NRL: "nrl", MLB: "mlb", NBL: "nbl", "College Basketball": "cbb",
  "Champions League": "ucl", "La Liga": "laliga", "Rugby Union": "rugby", Cricket: "cricket" };
// Rugby union pulls several real competitions into one tab.
const RUGBY_COMPS = [["rugby/270557", "United Rugby Championship"], ["rugby/180659", "Six Nations"], ["rugby/242041", "Super Rugby Pacific"], ["rugby/289234", "Test match"]];
const STREAK_STEP = Number(process.env.STREAK_STEP) || 10, STREAK_MAX = Number(process.env.STREAK_MAX_BONUS) || 200, COMBO_MAX_ODDS = 200;
const RESEND_KEY = process.env.RESEND_API_KEY || "", MAIL_FROM = process.env.MAIL_FROM || "Vantasy <onboarding@resend.dev>";
const SITE_URL = (process.env.SITE_URL || "").replace(/\/$/, "");

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- database ----------
// The whole game state is kept in memory and saved after every change.
// Storage is either a JSON file (DATA_DIR) or Postgres (DATABASE_URL). Use Postgres or a Render disk
// in production, because a plain Render web service wipes its files whenever it restarts.
let db = { users: {}, names: {}, sessions: {}, picks: [], leagues: [], champions: [], resets: {} };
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
function dayKey(ts = Date.now()) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: BONUS_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts)); }
  catch { return new Date(ts).toISOString().slice(0, 10); }
}

// ---------- http helpers ----------
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'"
};
function send(res, status, data, type = "application/json; charset=utf-8", extra = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  const gz = body.length > 2048 && /\bgzip\b/.test(String(res.req?.headers["accept-encoding"] || ""));
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...(gz ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" } : {}), ...SECURITY, ...extra });
  res.end(gz ? zlib.gzipSync(body) : body);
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
  const lv = levelOf(u.xp || 0);
  return { id: u.id, username: u.username, credits: round2(u.credits), total: round2(u.credits + (pend[u.id] || 0)), streak: u.streak || 0, xp: u.xp || 0, ...lv };
}
// ---------- XP and levels ----------
// Level n needs 50*n*(n-1) XP in total: level 2 at 100, level 5 at 1,000, level 10 at 4,500.
const LEVEL_TITLES = [[1, "Rookie"], [3, "Regular"], [5, "Sharp"], [8, "Pro"], [12, "Expert"], [16, "Elite"], [20, "Legend"]];
const xpFor = n => 50 * n * (n - 1);
function levelOf(xp) {
  let level = 1; while (xpFor(level + 1) <= xp) level++;
  const title = LEVEL_TITLES.filter(t => level >= t[0]).pop()[1];
  return { level, title, levelXp: xp - xpFor(level), levelNeed: xpFor(level + 1) - xpFor(level) };
}
function awardXp(user, n) {
  const before = levelOf(user.xp || 0).level;
  user.xp = (user.xp || 0) + n;
  const after = levelOf(user.xp).level;
  for (let l = before + 1; l <= after; l++) { const bonus = 25 * l; user.credits = round2(user.credits + bonus); notify(user, `Level up! You reached level ${l} (${levelOf(xpFor(l)).title}). +${bonus} credits`); }
}
function board(userIds) {
  const pend = pendingStakes(), stats = {};
  db.picks.forEach(p => { const s = stats[p.userId] || (stats[p.userId] = { picks: 0, won: 0 }); s.picks++; if (p.status === "won") s.won++; });
  return userIds.map(id => db.users[id]).filter(Boolean)
    .map(u => ({ username: u.username, total: round2(u.credits + (pend[u.id] || 0)), credits: round2(u.credits), picks: (stats[u.id] || {}).picks || 0, won: (stats[u.id] || {}).won || 0, titles: titlesOf(u.id), id: u.id }))
    .sort((a, b) => b.total - a.total || a.username.localeCompare(b.username))
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

// ---------- streaks, notifications, achievements, leaderboard periods ----------
const isFinal = e => !!e && e.status === "finished" && Number.isFinite(e.homeScore) && Number.isFinite(e.awayScore);
function prevDay(key) { const d = new Date(key + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
function weekStart(dk) { const d = new Date(dk + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); } // Monday
const periodKeyOf = (ts, kind) => { const dk = dayKey(ts); return kind === "week" ? weekStart(dk) : dk.slice(0, 7); };
function notify(user, text) {
  (user.notifications = user.notifications || []).push({ id: crypto.randomUUID(), text, at: Date.now(), read: false });
  if (user.notifications.length > 60) user.notifications.splice(0, user.notifications.length - 60);
}
// Daily bonus: 100 credits, growing by 10 for each consecutive day (up to 200). Returns { bonus, streak } or null if already claimed today.
function claimDailyBonus(user) {
  const today = dayKey();
  if (user.lastBonusDay === today) return null;
  user.streak = user.lastBonusDay === prevDay(today) ? (user.streak || 0) + 1 : 1;
  user.lastBonusDay = today;
  const bonus = Math.min(STREAK_MAX, DAILY_BONUS + (user.streak - 1) * STREAK_STEP);
  user.credits = round2(user.credits + bonus);
  awardXp(user, 15);
  checkAchievements(user);
  saveDb();
  return { bonus, streak: user.streak };
}
const userPicks = id => db.picks.filter(p => p.userId === id);
const legsOf = p => p.legs ? p.legs : [p];
function userStats(user) {
  const picks = userPicks(user.id), settled = picks.filter(p => p.status === "won" || p.status === "lost").sort((a, b) => a.settledAt - b.settledAt);
  let best = 0, run = 0, net = 0;
  settled.forEach(p => { if (p.status === "won") { run++; best = Math.max(best, run); net += p.payout - p.stake; } else { run = 0; net -= p.stake; } });
  const won = settled.filter(p => p.status === "won"), leagues = {}, sports = new Set(), bySport = {};
  picks.forEach(p => {
    if (!p.legs) leagues[p.league] = (leagues[p.league] || 0) + 1;
    legsOf(p).forEach(l => sports.add(l.league));
    if (!p.legs) {
      const b = bySport[p.league] || (bySport[p.league] = { league: p.league, picks: 0, won: 0, lost: 0, net: 0 });
      b.picks++; if (p.status === "won") { b.won++; b.net += p.payout - p.stake; } if (p.status === "lost") { b.lost++; b.net -= p.stake; }
    }
  });
  const fav = Object.entries(leagues).sort((a, b) => b[1] - a[1])[0];
  const wonSingles = won.filter(p => !p.legs), wonIn = lg => wonSingles.some(p => p.league === lg);
  return { picks: picks.length, settled: settled.length, won: won.length, lost: settled.length - won.length, winRate: settled.length ? Math.round(100 * won.length / settled.length) : null,
    net: round2(net), bestWinStreak: best, combos: picks.filter(p => p.legs).length, favourite: fav ? fav[0] : null, sportsCount: sports.size,
    bySport: Object.values(bySport).map(b => ({ ...b, net: round2(b.net) })).sort((a, b) => b.picks - a.picks),
    underdogWin: won.some(p => !p.legs && p.odds >= 3), comboWin: won.some(p => !!p.legs), bigWin: won.some(p => p.payout >= 500), inLeague: db.leagues.some(l => l.members.includes(user.id)),
    ufcMethod: wonSingles.some(p => p.league === "UFC" && /^(prop:method|market:(ko|sub|dist|r1))/.test(p.key || "")), raceWin: wonIn("Formula 1") || wonIn("NASCAR"),
    cricketWin: wonIn("Cricket"), rugbyWin: wonIn("Rugby Union"), longshot: wonSingles.some(p => p.odds >= 10), comboBig: won.some(p => p.legs && p.legs.length >= 4) };
}
const BADGES = [
  { id: "first_pick", name: "First pick", desc: "Place your first pick", reward: 25, test: s => s.picks >= 1 },
  { id: "first_win", name: "First win", desc: "Win a pick", reward: 25, test: s => s.won >= 1 },
  { id: "hot5", name: "Called 5 in a row", desc: "Win 5 picks in a row", reward: 100, test: s => s.bestWinStreak >= 5 },
  { id: "underdog", name: "Backed an underdog", desc: "Win a single pick that pays 3× or more", reward: 50, test: s => s.underdogWin },
  { id: "longshot", name: "Long shot", desc: "Win a single pick that pays 10× or more", reward: 150, test: s => s.longshot },
  { id: "combo_win", name: "Combo king", desc: "Win a combo ticket", reward: 100, test: s => s.comboWin },
  { id: "combo4", name: "Four-leg legend", desc: "Win a combo with 4 or more picks", reward: 200, test: s => s.comboBig },
  { id: "big_win", name: "Big win", desc: "Win 500+ credits on one pick", reward: 100, test: s => s.bigWin },
  { id: "octagon", name: "Octagon oracle", desc: "Win a UFC method, round or distance pick", reward: 75, test: s => s.ufcMethod },
  { id: "chequered", name: "Chequered flag", desc: "Win a Formula 1 or NASCAR pick", reward: 50, test: s => s.raceWin },
  { id: "howzat", name: "Howzat!", desc: "Win a cricket pick", reward: 40, test: s => s.cricketWin },
  { id: "try_time", name: "Try time", desc: "Win a rugby union pick", reward: 40, test: s => s.rugbyWin },
  { id: "allrounder", name: "All-rounder", desc: "Make picks in 6 different sports", reward: 75, test: s => s.sportsCount >= 6 },
  { id: "globetrotter", name: "Globetrotter", desc: "Make picks in 12 different sports", reward: 150, test: s => s.sportsCount >= 12 },
  { id: "century", name: "Century", desc: "Place 100 picks", reward: 200, test: s => s.picks >= 100 },
  { id: "in_green", name: "In the green", desc: "Reach +1,000 net profit from settled picks", reward: 150, test: s => s.net >= 1000 },
  { id: "login7", name: "Seven-day streak", desc: "Log in 7 days in a row", reward: 100, test: (s, u) => (u.streak || 0) >= 7 },
  { id: "login30", name: "Month of form", desc: "Log in 30 days in a row", reward: 400, test: (s, u) => (u.streak || 0) >= 30 },
  { id: "level5", name: "Rising star", desc: "Reach level 5", reward: 100, test: (s, u) => levelOf(u.xp || 0).level >= 5 },
  { id: "level10", name: "Seasoned", desc: "Reach level 10", reward: 250, test: (s, u) => levelOf(u.xp || 0).level >= 10 },
  { id: "daily10", name: "Daily grinder", desc: "Complete 10 daily challenges", reward: 100, test: (s, u) => Object.keys(u.dailyDone || {}).filter(k => !k.endsWith(":sweep")).length >= 10 },
  { id: "sweep", name: "Clean sweep", desc: "Finish all 3 daily challenges in one day", reward: 75, test: (s, u) => Object.keys(u.dailyDone || {}).some(k => k.endsWith(":sweep")) },
  { id: "league", name: "Team player", desc: "Join or create a friends league", reward: 25, test: s => s.inLeague }
];
const GOALS = [
  { id: "place5", name: "Place 5 picks", target: 5, reward: 30, progress: w => w.placed },
  { id: "win3", name: "Win 3 picks", target: 3, reward: 50, progress: w => w.won },
  { id: "sports3", name: "Pick across 3 different sports", target: 3, reward: 40, progress: w => w.sports },
  { id: "combo2", name: "Place 2 combos", target: 2, reward: 40, progress: w => w.combos },
  { id: "staked500", name: "Stake 500 credits in total", target: 500, reward: 60, progress: w => w.staked }
];
function weekProgress(user, wk) {
  const mine = userPicks(user.id), placed = mine.filter(p => weekStart(dayKey(p.createdAt)) === wk), sports = new Set();
  placed.forEach(p => legsOf(p).forEach(l => sports.add(l.league)));
  return { placed: placed.length, sports: sports.size, combos: placed.filter(p => p.legs).length, staked: placed.reduce((t, p) => t + p.stake, 0),
    won: mine.filter(p => p.status === "won" && p.settledAt && weekStart(dayKey(p.settledAt)) === wk).length };
}
// ---------- daily challenges: 3 new ones every day, the same for every player ----------
const NEW_SPORTS = ["UFC", "Formula 1", "NASCAR", "Cricket", "Rugby Union", "NBL", "College Basketball", "MLB", "Champions League", "La Liga"];
const DAILY_POOL = [
  { id: "place3", name: "Place 3 picks today", target: 3, reward: 30, progress: d => d.placed },
  { id: "place6", name: "Place 6 picks today", target: 6, reward: 50, progress: d => d.placed },
  { id: "sports2", name: "Pick in 2 different sports today", target: 2, reward: 35, progress: d => d.sports },
  { id: "sports4", name: "Pick in 4 different sports today", target: 4, reward: 60, progress: d => d.sports },
  { id: "combo", name: "Place a combo today", target: 1, reward: 35, progress: d => d.combos },
  { id: "prop", name: "Place a prop pick (method, margin band, podium…)", target: 1, reward: 35, progress: d => d.props },
  { id: "market", name: "Place 2 game prediction picks", target: 2, reward: 30, progress: d => d.markets },
  { id: "dog", name: "Back an underdog paying 2.5× or more", target: 1, reward: 40, progress: d => d.dogs },
  { id: "win1", name: "Have a pick win today", target: 1, reward: 40, progress: d => d.won },
  { id: "new2", name: "Pick in 2 of the new sports (UFC, F1, NASCAR, cricket, rugby union, NBL, college hoops, MLB, UCL, La Liga)", target: 2, reward: 45, progress: d => d.newSports },
  { id: "stake100", name: "Stake 100 credits today", target: 100, reward: 30, progress: d => d.staked }
];
function dailyFor(dk) {
  let h = 0; for (const c of dk) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const pool = [...DAILY_POOL], out = [];
  while (out.length < 3) { h = (h * 1103515245 + 12345) >>> 0; out.push(pool.splice(h % pool.length, 1)[0]); }
  return out;
}
function dayProgress(user, dk) {
  const mine = userPicks(user.id), placed = mine.filter(p => dayKey(p.createdAt) === dk), sports = new Set();
  placed.forEach(p => legsOf(p).forEach(l => sports.add(l.league)));
  const types = placed.flatMap(p => legsOf(p).map(l => l.type));
  return { placed: placed.length, sports: sports.size, combos: placed.filter(p => p.legs).length, props: types.filter(t => t === "prop" || t === "race").length,
    markets: types.filter(t => t === "market").length, dogs: placed.filter(p => !p.legs && p.odds >= 2.5).length, staked: placed.reduce((t, p) => t + p.stake, 0),
    newSports: [...sports].filter(x => NEW_SPORTS.includes(x)).length, won: mine.filter(p => p.status === "won" && p.settledAt && dayKey(p.settledAt) === dk).length };
}
// Awards any newly earned badges, weekly goals and daily challenges (each pays credits and XP once). The caller saves the database.
function checkAchievements(user) {
  const wk = weekStart(dayKey()), w = weekProgress(user, wk), dk = dayKey(), d = dayProgress(user, dk);
  user.badges = user.badges || {}; user.goalsDone = user.goalsDone || {}; user.dailyDone = user.dailyDone || {};
  GOALS.forEach(g => { const k = `${wk}:${g.id}`; if (!user.goalsDone[k] && g.progress(w) >= g.target) { user.goalsDone[k] = Date.now(); user.credits = round2(user.credits + g.reward); awardXp(user, 40); notify(user, `Weekly goal complete: ${g.name} (+${g.reward} credits)`); } });
  const today = dailyFor(dk);
  today.forEach(c => { const k = `${dk}:${c.id}`; if (!user.dailyDone[k] && c.progress(d) >= c.target) { user.dailyDone[k] = Date.now(); user.credits = round2(user.credits + c.reward); awardXp(user, 30); notify(user, `Daily challenge done: ${c.name} (+${c.reward} credits)`); } });
  if (!user.dailyDone[`${dk}:sweep`] && today.every(c => user.dailyDone[`${dk}:${c.id}`])) { user.dailyDone[`${dk}:sweep`] = Date.now(); user.credits = round2(user.credits + 50); awardXp(user, 50); notify(user, "Daily sweep! All 3 challenges done (+50 credits)"); }
  for (let pass = 0; pass < 2; pass++) { // a badge's XP can unlock a level badge
    const s = userStats(user);
    BADGES.forEach(b => { if (!user.badges[b.id] && b.test(s, user)) { user.badges[b.id] = Date.now(); user.credits = round2(user.credits + b.reward); awardXp(user, 50); notify(user, `Badge unlocked: ${b.name} (+${b.reward} credits)`); } });
  }
}
const titlesOf = id => db.champions.filter(c => c.userId === id).length;
// Net profit per user from picks settled in one week or month. Daily bonuses and badge rewards are not counted.
function periodBoard(kind, key) {
  const rows = {};
  db.picks.forEach(p => {
    if ((p.status !== "won" && p.status !== "lost") || !p.settledAt || periodKeyOf(p.settledAt, kind) !== key) return;
    const r = rows[p.userId] || (rows[p.userId] = { net: 0, settled: 0, won: 0 });
    r.settled++;
    if (p.status === "won") { r.won++; r.net += p.payout - p.stake; } else r.net -= p.stake;
  });
  return rows;
}
function rankedPeriod(kind, ids) {
  const key = periodKeyOf(Date.now(), kind), rows = periodBoard(kind, key);
  const list = (ids || Object.keys(rows)).filter(id => db.users[id]).map(id => { const r = rows[id] || { net: 0, settled: 0, won: 0 };
    return { id, username: db.users[id].username, net: round2(r.net), settled: r.settled, won: r.won, titles: titlesOf(id) }; })
    .sort((a, b) => b.net - a.net || b.settled - a.settled || a.username.localeCompare(b.username));
  return { key, rows: list.map((r, i) => ({ ...r, rank: i + 1 })) };
}
// When a week or month ends, the player with the best net profit becomes its champion and gets a title.
function recordChampions() {
  let changed = false;
  ["week", "month"].forEach(kind => {
    const cur = periodKeyOf(Date.now(), kind), keys = new Set();
    db.picks.forEach(p => { if (p.settledAt && (p.status === "won" || p.status === "lost")) { const k = periodKeyOf(p.settledAt, kind); if (k < cur) keys.add(k); } });
    keys.forEach(k => {
      if (db.champions.some(c => c.kind === kind && c.key === k)) return;
      const top = Object.entries(periodBoard(kind, k)).sort((a, b) => b[1].net - a[1].net)[0], win = top && top[1].net > 0 && db.users[top[0]];
      db.champions.push({ kind, key: k, userId: win ? top[0] : null, net: top ? round2(top[1].net) : 0, at: Date.now() });
      if (win) notify(db.users[top[0]], `You won the ${kind === "week" ? "weekly" : "monthly"} leaderboard (${k})!`);
      changed = true;
    });
  });
  if (changed) saveDb();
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
// Cricket scores come as text such as "180/6 (20 ov)". The runs are used as the score.
const cricketRuns = v => { const m = String(v ?? "").match(/^\s*(\d+)/); return m ? Number(m[1]) : null; };
const teamRecord = c => { const r = (c.records || []).find(x => x.type === "total" || x.name === "overall" || x.name === "All Splits") || (c.records || [])[0]; return r && r.summary ? String(r.summary) : null; };
function espnEvent(league, ev, espnPath, compName) {
  const comp = ev.competitions?.[0] || {}, cs = comp.competitors || [];
  const h = cs.find(t => t.homeAway === "home") || cs[0] || {}, a = cs.find(t => t.homeAway === "away") || cs[1] || {};
  const st = ev.status?.type || {};
  const status = st.state === "post" ? "finished" : st.state === "in" ? "live" : st.state === "pre" ? "upcoming"
    : normaliseStatus(`${st.name || ""} ${st.description || ""}`, st.completed ? 100 : 0);
  const key = SLUG[league] || "x";
  const out = {
    id: `${key}-${ev.id}`, sourceId: ev.id, league, sport: league,
    home: h.team?.displayName || h.team?.name || "Home team", away: a.team?.displayName || a.team?.name || "Away team",
    homeAbbr: h.team?.abbreviation || "", awayAbbr: a.team?.abbreviation || "", homeId: h.team?.id || null, awayId: a.team?.id || null,
    homeLogo: h.team?.logo || null, awayLogo: a.team?.logo || null,
    date: ev.date, startMs: Date.parse(ev.date) || null, venue: comp.venue?.fullName || "Venue not listed",
    round: league === "NFL" ? (ev.week?.number ? `Week ${ev.week.number}` : "NFL") : (ev.season?.name || league),
    status, statusText: st.detail || st.description || status,
    homeScore: status === "upcoming" ? null : num(h.score), awayScore: status === "upcoming" ? null : num(a.score), source: "ESPN",
    espnPath: espnPath || ESPN_PATH[league], homeTeamRecord: teamRecord(h), awayTeamRecord: teamRecord(a)
  };
  if (compName) out.round = compName + (ev.week?.number ? ` · Week ${ev.week.number}` : "");
  const lines = c => (c.linescores || []).filter(l => Number(l.period) < 20).map(l => num(l.value ?? l.displayValue));
  const hl = lines(h), al = lines(a);
  if (status !== "upcoming" && hl.length && hl.length === al.length && hl.length <= 12) out.periods = { home: hl, away: al };
  if (league === "Cricket") {
    out.homeScoreText = h.score || null; out.awayScoreText = a.score || null;
    out.homeScore = status === "upcoming" ? null : cricketRuns(h.score); out.awayScore = status === "upcoming" ? null : cricketRuns(a.score);
    out.note = comp.note || ev.status?.summary || "";
    // A finished match without both totals (washout, no result) cannot be graded, so it is left unsettled and later refunded.
    if (status === "finished" && (out.homeScore == null || out.awayScore == null || out.homeScore === out.awayScore)) { out.homeScore = null; out.awayScore = null; out.statusText = out.note || "No result"; }
  }
  if (league === "NFL" && status === "live") out.situation = nflSituation(comp, out);
  return out;
}
async function loadNfl() {
  const year = new Date().getFullYear();
  const d = await fetchJson(`${ESPN}football/nfl/scoreboard?limit=1000&dates=${year}&seasontype=2`);
  return (d.events || []).map(e => espnEvent("NFL", e));
}
async function loadNhl() { return loadEspnLeague("NHL"); }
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

// First month of the current season for each league, as [year, month index 0-11].
function seasonStartMonth(league) {
  const n = new Date(), y = n.getUTCFullYear(), m = n.getUTCMonth();
  const t = { NBA: [m >= 8 ? y : y - 1, 9], NHL: [m >= 8 ? y : y - 1, 9], "Premier League": [m >= 6 ? y : y - 1, 7], "A-League": [m >= 8 ? y : y - 1, 9], NRL: [y, 2],
    NBL: [m >= 7 ? y : y - 1, 8], "Champions League": [m >= 6 ? y : y - 1, 8], "La Liga": [m >= 6 ? y : y - 1, 7] }[league];
  return t || [y, m];
}
const ymd = ms => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
// ESPN no longer accepts date ranges for most leagues, but it does accept a whole month (YYYYMM) or a single day.
// This loads every month from `from` to `to` (each a [year, monthIndex]) and merges them.
async function espnMonths(path, from, to, extra = "") {
  const months = [];
  for (let y = from[0], m = from[1]; y < to[0] || (y === to[0] && m <= to[1]); m++) { if (m > 11) { m = 0; y++; if (y > to[0] || (y === to[0] && m > to[1])) break; } months.push(`${y}${String(m + 1).padStart(2, "0")}`); }
  const base = `${ESPN}${path}/scoreboard?limit=1000${extra}`;
  const res = await Promise.allSettled(months.slice(-12).map(k => fetchJson(`${base}&dates=${k}`)));
  let evs = res.filter(r => r.status === "fulfilled").flatMap(r => r.value.events || []);
  if (!evs.length) evs = (await fetchJson(base)).events || [];
  const seen = new Set();
  return evs.filter(e => !seen.has(e.id) && seen.add(e.id));
}
const monthOffset = k => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + k); return [d.getUTCFullYear(), d.getUTCMonth()]; };
// Keeps at most `maxBack` months of history so the biggest leagues stay fast.
function seasonFrom(league, maxBack) { const s = seasonStartMonth(league), lim = monthOffset(-maxBack); return s[0] * 12 + s[1] >= lim[0] * 12 + lim[1] ? s : lim; }
async function loadEspnLeague(league) {
  const back = { NBA: 3, NHL: 3 }[league] || 6;
  return (await espnMonths(ESPN_PATH[league], seasonFrom(league, back), monthOffset(1))).map(e => espnEvent(league, e));
}
// College basketball has hundreds of games a week, so it loads single days around today.
async function loadDays(league, back, ahead, extra = "") {
  const now = Date.now(), base = `${ESPN}${ESPN_PATH[league]}/scoreboard?limit=500${extra}`, days = [];
  for (let i = -back; i <= ahead; i++) days.push(ymd(now + i * 864e5));
  const res = await Promise.allSettled(days.map(d => fetchJson(`${base}&dates=${d}`)));
  const ok = res.filter(r => r.status === "fulfilled");
  if (!ok.length) throw res[0].reason;
  const seen = new Set();
  return ok.flatMap(r => r.value.events || []).filter(e => !seen.has(e.id) && seen.add(e.id)).map(e => espnEvent(league, e));
}
async function loadRugby() {
  const lists = await Promise.allSettled(RUGBY_COMPS.map(async ([p, name]) =>
    (await espnMonths(p, monthOffset(-4), monthOffset(2))).map(e => espnEvent("Rugby Union", e, p, name))));
  const ok = lists.filter(r => r.status === "fulfilled");
  if (!ok.length) throw lists[0].reason;
  const seen = new Set();
  return ok.flatMap(r => r.value).filter(e => !seen.has(e.id) && seen.add(e.id));
}
async function loadCricket() {
  const y = new Date().getUTCFullYear(), base = `${ESPN}${ESPN_PATH.Cricket}/scoreboard?limit=500`;
  const lists = await Promise.allSettled([`${base}&dates=${y}`, `${base}&dates=${y + 1}`, base].map(u => fetchJson(u)));
  const ok = lists.filter(r => r.status === "fulfilled");
  if (!ok.length) throw lists[0].reason;
  const seen = new Set();
  return ok.flatMap(r => r.value.events || []).filter(e => !seen.has(e.id) && seen.add(e.id)).map(e => espnEvent("Cricket", e));
}
// UFC: every bout on a card becomes its own match. Corner 1 is listed first.
const UFC_METHOD = t => /kotko|ko\b|tko|knockout/i.test(t) ? "KO" : /submission/i.test(t) ? "SUB" : /decision/i.test(t) ? "DEC" : null;
async function loadUfc() {
  const now = Date.now();
  let d;
  try { d = await fetchJson(`${ESPN}mma/ufc/scoreboard?limit=200&dates=${ymd(now - 75 * 864e5)}-${ymd(now + 60 * 864e5)}`); } catch { d = await fetchJson(`${ESPN}mma/ufc/scoreboard`); }
  const out = [];
  (d.events || []).forEach(ev => {
    const comps = ev.competitions || [];
    comps.forEach((c, i) => {
      const cs = [...(c.competitors || [])].sort((x, y) => (x.order || 0) - (y.order || 0));
      if (cs.length < 2) return;
      const [A, B] = cs, st = c.status?.type || ev.status?.type || {};
      const status = st.state === "post" ? "finished" : st.state === "in" ? "live" : "upcoming";
      const name = x => x.athlete?.displayName || x.athlete?.fullName || "Fighter";
      const rec = x => recordOf({ record: (x.records || [])[0]?.summary });
      const winText = (c.details || []).map(x => x.type?.text || "").find(t => /winner/i.test(t)) || "";
      const fin = status === "finished" && (A.winner || B.winner);
      const rounds = c.format?.regulation?.periods || (i === comps.length - 1 ? 5 : 3);
      const slot = i === comps.length - 1 ? "Main event" : i === comps.length - 2 ? "Co-main event" : i >= comps.length - 5 ? "Main card" : "Prelims";
      out.push({
        id: `ufc-${c.id}`, sourceId: c.id, league: "UFC", sport: "UFC", kind: "fight", home: name(A), away: name(B),
        homeLogo: A.athlete?.flag?.href || null, awayLogo: B.athlete?.flag?.href || null, homeCountry: A.athlete?.flag?.alt || "", awayCountry: B.athlete?.flag?.alt || "",
        homeRecord: rec(A), awayRecord: rec(B), date: c.date || ev.date, startMs: Date.parse(c.date || ev.date) || null,
        venue: [c.venue?.fullName || ev.venues?.[0]?.fullName, c.venue?.address?.city].filter(Boolean).join(", ") || "Venue not listed",
        round: `${ev.name} · ${c.type?.abbreviation || "Bout"} · ${slot}`, card: ev.name, weightClass: c.type?.abbreviation || "", slot, rounds,
        status, statusText: st.detail || st.description || status,
        homeScore: fin ? (A.winner ? 1 : 0) : null, awayScore: fin ? (B.winner ? 1 : 0) : null,
        method: fin ? UFC_METHOD(winText) : null, endRound: fin ? (c.status?.period || null) : null, endClock: fin ? (c.status?.displayClock || "") : "", source: "ESPN"
      });
    });
  });
  return out;
}
// Motorsport: one entry per race weekend. Entrants come from the race itself, or from the most recent race when not yet listed.
const RACE_PATH = { "Formula 1": "racing/f1", NASCAR: "racing/nascar-premier" };
async function loadRacing(league) {
  const y = new Date().getUTCFullYear(), base = `${ESPN}${RACE_PATH[league]}/scoreboard?limit=200`;
  const lists = await Promise.allSettled([`${base}&dates=${y}`, `${base}&dates=${y + 1}`].map(u => fetchJson(u)));
  const ok = lists.filter(r => r.status === "fulfilled");
  if (!ok.length) throw lists[0].reason;
  const seen = new Set(), evs = ok.flatMap(r => r.value.events || []).filter(e => !seen.has(e.id) && seen.add(e.id));
  const slug = league === "NASCAR" ? "nascar" : "f1";
  const list = evs.map(ev => {
    const comps = ev.competitions || [], race = comps.find(c => /race/i.test(c.type?.abbreviation || c.type?.text || "")) || comps[comps.length - 1] || {};
    const st = race.status?.type || ev.status?.type || {};
    const status = st.state === "post" ? "finished" : st.state === "in" ? "live" : "upcoming";
    const drivers = (race.competitors || []).map(x => ({ name: x.athlete?.displayName || "Driver", flag: x.athlete?.flag?.href || null, country: x.athlete?.flag?.alt || "",
      pos: num(x.order), team: x.team?.displayName || x.vehicle?.manufacturer || "" }));
    const results = status === "finished" ? drivers.filter(x => x.pos).sort((a, b) => a.pos - b.pos) : [];
    return { id: `${slug}-${ev.id}`, sourceId: ev.id, league, sport: league, kind: "race", home: ev.name || "Race", away: "", raceName: ev.shortName || ev.name,
      date: race.date || ev.date, startMs: Date.parse(race.date || ev.date) || null, venue: ev.circuit?.fullName || race.venue?.fullName || "Circuit not listed",
      round: league, status, statusText: st.detail || st.description || status, homeScore: null, awayScore: null, drivers, results,
      sessions: comps.map(c => ({ name: c.type?.abbreviation || "Session", date: c.date, state: c.status?.type?.state || "pre" })), source: "ESPN" };
  }).sort((a, b) => (a.startMs || 0) - (b.startMs || 0));
  // fill entry lists for races that have not published one yet
  let last = [];
  list.forEach(e => { if (e.drivers.length) last = e.drivers; else e.drivers = last.map(d => ({ ...d, pos: null })); });
  return list;
}
const LOADERS = { AFL: loadAfl, NFL: loadNfl, NHL: loadNhl, NBA: () => loadEspnLeague("NBA"), "Premier League": () => loadEspnLeague("Premier League"),
  "A-League": () => loadEspnLeague("A-League"), NRL: () => loadEspnLeague("NRL"), "College Football": loadCfb, Boxing: loadBoxing,
  UFC: loadUfc, "Formula 1": () => loadRacing("Formula 1"), NASCAR: () => loadRacing("NASCAR"), Cricket: loadCricket, "Rugby Union": loadRugby,
  NBL: () => loadEspnLeague("NBL"), "College Basketball": () => loadDays("College Basketball", 7, 4, "&groups=50"),
  MLB: async () => (await espnMonths(ESPN_PATH.MLB, monthOffset(-2), monthOffset(2))).map(e => espnEvent("MLB", e)),
  "Champions League": () => loadEspnLeague("Champions League"), "La Liga": () => loadEspnLeague("La Liga") };
let eventState = { list: [], feeds: {}, at: 0 }, inflight = null;
const feedAt = {};
// Live leagues refresh every 30s (AFL 60s), leagues with a game starting soon every minute, everything else every 5 minutes.
function ttlFor(league) {
  if (league === "Boxing" || league === "Formula 1" || league === "NASCAR") return league === "Boxing" ? 30 * 60e3 : (eventState.list.some(e => e.league === league && e.status === "live") ? 60e3 : 15 * 60e3);
  const ev = eventState.list.filter(e => e.league === league), now = Date.now();
  if (ev.some(e => e.status === "live")) return league === "AFL" ? 60e3 : 30e3;
  if (ev.some(e => e.status === "upcoming" && e.startMs && Math.abs(e.startMs - now) < 3 * 3600e3)) return 60e3;
  return 5 * 60e3;
}
const feedDue = n => !feedAt[n] || Date.now() - feedAt[n] >= ttlFor(n);
async function refreshEvents() {
  const names = Object.keys(LOADERS).filter(feedDue);
  const results = await Promise.allSettled(names.map(n => LOADERS[n]()));
  names.forEach((n, i) => {
    feedAt[n] = Date.now();
    const r = results[i];
    if (r.status === "fulfilled") { eventState.feeds[n] = { ok: true, count: r.value.length, at: Date.now() }; eventState.list = eventState.list.filter(e => e.league !== n).concat(r.value); }
    else eventState.feeds[n] = { ok: false, error: r.reason.message, count: 0, at: Date.now() }; // keeps the last good data
  });
  const rank = { live: 0, upcoming: 1, finished: 2 };
  eventState.list.sort((a, b) => (rank[a.status] - rank[b.status]) || (new Date(a.date || 0) - new Date(b.date || 0)));
  eventState.at = Date.now();
}
async function getEvents() {
  if (Object.keys(LOADERS).some(feedDue)) {
    if (!inflight) inflight = refreshEvents().finally(() => { inflight = null; });
    await inflight;
  }
  return eventState;
}
const canPick = e => e.league !== "Boxing" && e.status === "upcoming" && (e.startMs == null || e.startMs > Date.now()) && (e.kind !== "race" || e.drivers.length > 1);

// ---------- settlement ----------
let settling = false;
function settleCombo(p, user, map, now) {
  let changed = false;
  p.legs.forEach(l => {
    if (l.status !== "pending") return;
    const e = map.get(l.eventId);
    if (Model.isSettled(e)) { const g = Model.grade(l, e); l.status = g === null ? "void" : g ? "won" : "lost"; changed = true; }
    else if (l.startMs && now - l.startMs > VOID_AFTER_MS && (!e || e.status !== "live")) { l.status = "void"; changed = true; }
  });
  const lost = p.legs.some(l => l.status === "lost");
  if (!lost && p.legs.some(l => l.status === "pending")) return changed;
  const wins = p.legs.filter(l => l.status === "won");
  if (lost) { p.status = "lost"; p.payout = 0; notify(user, `Combo lost: ${p.label}`); }
  else if (!wins.length) { p.status = "void"; p.payout = p.stake; user.credits = round2(user.credits + p.stake); notify(user, `Combo refunded: ${p.label}`); }
  else {
    p.odds = Math.min(COMBO_MAX_ODDS, round2(wins.reduce((t, l) => t * l.odds, 1))); p.status = "won"; p.payout = round2(p.stake * p.odds); awardXp(user, 30 + 10 * wins.length);
    user.credits = round2(user.credits + p.payout); notify(user, `Combo won! +${p.payout} credits (${p.label})`);
  }
  p.settledAt = now;
  return true;
}
async function settle() {
  if (settling) return;
  settling = true;
  try {
    const { list } = await getEvents(), map = new Map(list.map(e => [e.id, e])), now = Date.now(), touched = new Set();
    let changed = false;
    for (const p of db.picks) {
      if (p.status !== "pending") continue;
      const user = db.users[p.userId];
      if (!user) continue;
      if (p.legs) { if (settleCombo(p, user, map, now)) { changed = true; touched.add(user.id); } continue; }
      const e = map.get(p.eventId);
      const win = Model.isSettled(e) ? Model.grade(p, e) : undefined;
      if (win === null) { // result can't decide this pick (for example a UFC method pick with no method published)
        p.status = "void"; p.payout = p.stake; user.credits = round2(user.credits + p.stake); p.settledAt = now;
        notify(user, `Pick refunded (result could not decide it): ${p.label} (${p.match})`); changed = true; touched.add(user.id);
      } else if (win !== undefined) {
        p.status = win ? "won" : "lost"; if (win) awardXp(user, 20 + Math.min(40, Math.round(p.odds * 5))); p.payout = win ? round2(p.stake * p.odds) : 0; user.credits = round2(user.credits + p.payout); p.settledAt = now;
        notify(user, win ? `Your pick won! +${p.payout} credits: ${p.label} (${p.match})` : `Your pick lost: ${p.label} (${p.match})`);
        changed = true; touched.add(user.id);
      } else if (p.startMs && now - p.startMs > VOID_AFTER_MS && (!e || e.status !== "live")) {
        p.status = "void"; p.payout = p.stake; user.credits = round2(user.credits + p.stake); p.settledAt = now;
        notify(user, `Pick refunded (match not completed): ${p.label} (${p.match})`);
        changed = true; touched.add(user.id);
      }
    }
    touched.forEach(id => checkAchievements(db.users[id]));
    recordChampions();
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
  const days = await Promise.allSettled([t - 864e5, t, t + 864e5].map(ms => fetchJson(`${ESPN}${ESPN_PATH.AFL}/scoreboard?dates=${f(ms)}`)));
  const d = { events: days.filter(r => r.status === "fulfilled").flatMap(r => r.value.events || []) };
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
  const sport = e.espnPath || ESPN_PATH[e.league];
  if (!sport || e.kind) { out.note = e.kind === "race" ? "The entry list is shown above." : e.kind === "fight" || e.league === "Boxing" ? "Lineups do not apply to combat sports. Fighter records are shown above." : "No lineup source for this league."; return out; }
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

// ---------- live play-by-play (ESPN) ----------
const playsCache = new Map();
function extractPlays(sm) {
  let plays = [];
  if (Array.isArray(sm.plays)) plays = sm.plays;
  else if (sm.drives) [...(sm.drives.previous || []), ...(sm.drives.current ? [sm.drives.current] : [])].forEach(d => plays.push(...(d.plays || [])));
  if (!plays.length && Array.isArray(sm.keyEvents)) plays = sm.keyEvents;
  return plays.map(p => ({ text: String(p.text || p.shortText || "").slice(0, 240), clock: p.clock?.displayValue || "", period: p.period?.number || p.period?.displayValue || "", scoring: !!(p.scoringPlay || p.scoreValue) }))
    .filter(p => p.text).slice(-25).reverse();
}
async function buildPlays(e) {
  const sport = e.espnPath || ESPN_PATH[e.league];
  if (!sport || e.kind) return [];
  let id = e.sourceId;
  if (e.league === "AFL") { const ev = await findAflEspnEvent(e); if (!ev) return []; id = ev.id; }
  return extractPlays(await fetchJson(`${ESPN}${sport}/summary?event=${encodeURIComponent(id)}`));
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
const validEmail = e => e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const userByName = n => db.users[db.names[String(n || "").toLowerCase()]];
async function setPassword(user, pw) {
  if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "Password must be at least 8 characters.");
  user.salt = crypto.randomBytes(16).toString("hex"); user.hash = (await scrypt(pw, user.salt)).toString("hex");
}
async function passwordOk(user, pw) {
  const h = await scrypt(String(pw || "").slice(0, 200), user ? user.salt : "0".repeat(32));
  return !!user && crypto.timingSafeEqual(h, Buffer.from(user.hash, "hex"));
}
function killSessions(userId, keep) { Object.keys(db.sessions).forEach(h => { if (db.sessions[h].userId === userId && h !== keep) delete db.sessions[h]; }); }
const normCode = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function newRecoveryCode(user) {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", code = Array.from({ length: 16 }, () => A[crypto.randomInt(A.length)]).join("");
  user.recoveryHash = sha(code);
  return code.match(/.{4}/g).join("-");
}
const recoveryOk = (user, code) => !!(user && user.recoveryHash) && crypto.timingSafeEqual(Buffer.from(sha(normCode(code)), "hex"), Buffer.from(user.recoveryHash, "hex"));
const emailEnabled = () => !!(RESEND_KEY && SITE_URL);
async function sendMail(to, subject, text) {
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, text }), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Email service returned HTTP ${r.status}`);
}
function checkStake(user, stakeIn) {
  const stake = Number(stakeIn);
  if (!Number.isInteger(stake) || stake < MIN_STAKE || stake > MAX_STAKE) throw new HttpError(400, `Stake must be a whole number from ${MIN_STAKE} to ${MAX_STAKE} credits.`);
  if (stake > user.credits) throw new HttpError(400, `You only have ${round2(user.credits)} credits.`);
  return stake;
}
const myCookieHash = req => { const t = cookies(req).vsid; return t ? sha(t) : null; };

/* ----- accounts ----- */
route("POST", "/api/register", async ({ req, res, body, ip }) => {
  rateLimit(ip);
  const username = clean(body.username, 20), password = String(body.password || ""), email = String(body.email || "").trim().toLowerCase();
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) throw new HttpError(400, "Username must be 3–20 letters, numbers or underscores.");
  if (email && !validEmail(email)) throw new HttpError(400, "That email address doesn't look right.");
  if (db.names[username.toLowerCase()]) throw new HttpError(409, "That username is taken.");
  const user = { id: crypto.randomUUID(), username, credits: START_CREDITS, lastBonusDay: dayKey(), streak: 1, email, badges: {}, goalsDone: {}, notifications: [], createdAt: Date.now() };
  await setPassword(user, password);
  if (db.names[username.toLowerCase()]) throw new HttpError(409, "That username is taken.");
  const recoveryCode = newRecoveryCode(user);
  db.users[user.id] = user; db.names[username.toLowerCase()] = user.id;
  startSession(req, res, user, 201, { user: publicUser(user), bonus: START_CREDITS, recoveryCode });
});
route("POST", "/api/login", async ({ req, res, body, ip }) => {
  rateLimit(ip);
  const user = userByName(body.username);
  if (!(await passwordOk(user, body.password))) throw new HttpError(401, "Username or password is incorrect.");
  const c = claimDailyBonus(user);
  startSession(req, res, user, 200, { user: publicUser(user), ...(c ? { dailyBonus: c.bonus, streak: c.streak } : {}) });
});
route("POST", "/api/logout", ({ req, res }) => {
  const h = myCookieHash(req);
  if (h && db.sessions[h]) { delete db.sessions[h]; saveDb(); }
  send(res, 200, { ok: true }, undefined, { "Set-Cookie": "vsid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" });
});
route("GET", "/api/me", ({ res, user }) => {
  if (!user) return send(res, 200, { user: null });
  const c = claimDailyBonus(user), unread = (user.notifications || []).filter(n => !n.read);
  if (unread.length) { unread.forEach(n => { n.read = true; }); saveDb(); }
  send(res, 200, { user: publicUser(user), ...(c ? { dailyBonus: c.bonus, streak: c.streak } : {}), notifications: unread.slice(-6).map(n => n.text), hasEmail: !!user.email });
});
route("GET", "/api/config", ({ res }) => send(res, 200, { emailReset: emailEnabled(), leagues: Object.keys(LOADERS), cfbEnabled: !!CFBD_KEY,
  dailyBonus: { base: DAILY_BONUS, step: STREAK_STEP, max: STREAK_MAX }, limits: { min: MIN_STAKE, max: MAX_STAKE } }));
route("GET", "/api/health", ({ res }) => send(res, 200, { ok: true, storage: storage.mode, persistent: storage.persistent, warning: storage.warning }));

route("POST", "/api/account/password", async ({ req, res, user, body }) => {
  if (!(await passwordOk(user, body.current))) throw new HttpError(401, "Your current password is wrong.");
  await setPassword(user, String(body.password || ""));
  killSessions(user.id, myCookieHash(req)); saveDb();
  send(res, 200, { ok: true });
}, true);
route("POST", "/api/account/email", async ({ res, user, body }) => {
  if (!(await passwordOk(user, body.password))) throw new HttpError(401, "Your password is wrong.");
  const email = String(body.email || "").trim().toLowerCase();
  if (email && !validEmail(email)) throw new HttpError(400, "That email address doesn't look right.");
  user.email = email; saveDb();
  send(res, 200, { ok: true, hasEmail: !!email });
}, true);
route("POST", "/api/account/recovery", async ({ res, user, body }) => {
  if (!(await passwordOk(user, body.password))) throw new HttpError(401, "Your password is wrong.");
  const recoveryCode = newRecoveryCode(user); saveDb();
  send(res, 200, { recoveryCode });
}, true);
route("POST", "/api/password/recover", async ({ req, res, body, ip }) => {
  rateLimit(ip + ":recover", 10);
  const user = userByName(body.username);
  if (!recoveryOk(user, body.code)) throw new HttpError(401, "That username and recovery code don't match.");
  await setPassword(user, String(body.password || ""));
  killSessions(user.id);
  const recoveryCode = newRecoveryCode(user); // each code works once
  startSession(req, res, user, 200, { user: publicUser(user), recoveryCode });
});
route("POST", "/api/password/forgot", async ({ res, body, ip }) => {
  rateLimit(ip + ":forgot", 6);
  if (!emailEnabled()) throw new HttpError(501, "Email reset isn't set up on this server. Use your recovery code instead.");
  const id = String(body.identifier || "").trim().toLowerCase();
  const user = userByName(id) || Object.values(db.users).find(u => u.email && u.email === id);
  if (user && user.email && Date.now() - (user.lastResetAt || 0) > 5 * 60e3) {
    user.lastResetAt = Date.now();
    const token = crypto.randomBytes(32).toString("hex");
    db.resets[sha(token)] = { userId: user.id, expires: Date.now() + 3600e3 }; saveDb();
    sendMail(user.email, "Reset your Vantasy password", `Hi ${user.username},\n\nUse this link within one hour to choose a new password:\n${SITE_URL}/#reset=${token}\n\nIf you didn't ask for this, you can ignore this email.`)
      .catch(e => console.error("Reset email failed:", e.message));
  }
  send(res, 200, { ok: true, message: "If that account has an email address, a reset link is on its way." });
});
route("POST", "/api/password/reset", async ({ req, res, body, ip }) => {
  rateLimit(ip + ":reset", 10);
  const key = sha(String(body.token || "")), t = db.resets[key];
  if (!t || t.expires < Date.now() || !db.users[t.userId]) throw new HttpError(400, "That reset link has expired or was already used.");
  const user = db.users[t.userId];
  await setPassword(user, String(body.password || ""));
  delete db.resets[key]; killSessions(user.id);
  startSession(req, res, user, 200, { user: publicUser(user) });
});

/* ----- sports data ----- */
route("GET", "/api/events", async ({ res }) => {
  const s = await getEvents();
  send(res, 200, { events: s.list.map(e => ({ ...e, canPick: canPick(e) })), feeds: s.feeds, updated: s.at, cfbEnabled: !!CFBD_KEY, limits: { min: MIN_STAKE, max: MAX_STAKE } });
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
route("GET", "/api/plays", async ({ res, url }) => {
  const id = url.searchParams.get("eventId") || "";
  const e = (await getEvents()).list.find(x => x.id === id);
  if (!e) throw new HttpError(404, "Match not found.");
  if (e.status === "upcoming") return send(res, 200, { plays: [], status: e.status });
  const hit = playsCache.get(id), ttl = e.status === "live" ? 20e3 : 5 * 60e3;
  if (hit && Date.now() - hit.at < ttl) return send(res, 200, hit.value);
  let plays = [];
  try { plays = await buildPlays(e); } catch { /* feed unavailable */ }
  const value = { plays, status: e.status, updated: Date.now() };
  playsCache.set(id, { at: Date.now(), value });
  send(res, 200, value);
});

/* ----- picks and combos ----- */
const outPick = ({ userId, ...p }) => p;
const matchName = e => e.kind === "race" ? e.home : `${e.home} vs ${e.away}`;
route("GET", "/api/picks", ({ res, user }) => send(res, 200, { picks: userPicks(user.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 300).map(outPick) }), true);
route("POST", "/api/picks", async ({ res, user, body }) => {
  const { list } = await getEvents();
  const e = list.find(x => x.id === body.eventId);
  if (!e || !canPick(e)) throw new HttpError(400, "Picks for this match are closed.");
  const q = Model.quote(e, list, body.type, body.value);
  if (!q) throw new HttpError(400, "That pick is not valid.");
  const stake = checkStake(user, body.stake);
  if (db.picks.some(p => p.userId === user.id && p.eventId === e.id && p.status === "pending" && p.key === q.key)) throw new HttpError(409, "You already made that exact pick.");
  user.credits = round2(user.credits - stake);
  const pick = { id: crypto.randomUUID(), userId: user.id, eventId: e.id, league: e.league, match: matchName(e), type: body.type, value: body.value, key: q.key,
    label: q.label, stake, odds: q.odds, pct: q.pct, status: "pending", payout: 0, createdAt: Date.now(), startMs: e.startMs || Date.parse(e.date) || null };
  db.picks.push(pick); awardXp(user, 10); checkAchievements(user); saveDb();
  send(res, 201, { pick: outPick(pick), user: publicUser(user) });
}, true);
route("POST", "/api/combos", async ({ res, user, body }) => {
  const { list } = await getEvents(), input = Array.isArray(body.legs) ? body.legs : [];
  if (input.length < 2 || input.length > 6) throw new HttpError(400, "A combo needs 2 to 6 picks.");
  const seen = new Set(), legs = [];
  for (const l of input) {
    const e = list.find(x => x.id === (l && l.eventId));
    if (!e || !canPick(e)) throw new HttpError(400, "One of the matches in your combo is closed.");
    if (seen.has(e.id)) throw new HttpError(400, "Use only one pick per match in a combo.");
    seen.add(e.id);
    const q = Model.quote(e, list, l.type, l.value);
    if (!q) throw new HttpError(400, "One of your combo picks is not valid.");
    legs.push({ eventId: e.id, league: e.league, match: matchName(e), type: l.type, value: l.value, key: q.key, label: q.label, odds: q.odds, pct: q.pct, startMs: e.startMs || Date.parse(e.date) || null, status: "pending" });
  }
  const stake = checkStake(user, body.stake), key = "combo:" + legs.map(l => `${l.eventId}|${l.key}`).sort().join(",");
  if (db.picks.some(p => p.userId === user.id && p.status === "pending" && p.key === key)) throw new HttpError(409, "You already placed that exact combo.");
  user.credits = round2(user.credits - stake);
  const pick = { id: crypto.randomUUID(), userId: user.id, league: "Combo", type: "combo", legs, key, label: `${legs.length}-leg combo`, match: legs.map(l => l.match).join(" + "), stake,
    odds: Math.min(COMBO_MAX_ODDS, round2(legs.reduce((t, l) => t * l.odds, 1))), pct: null, status: "pending", payout: 0, createdAt: Date.now(), startMs: Math.min(...legs.map(l => l.startMs || Infinity)) };
  if (!Number.isFinite(pick.startMs)) pick.startMs = null;
  db.picks.push(pick); awardXp(user, 15); checkAchievements(user); saveDb();
  send(res, 201, { pick: outPick(pick), user: publicUser(user) });
}, true);
route("DELETE", "/api/picks/:id", ({ res, user, params }) => {
  const i = db.picks.findIndex(p => p.id === params.id && p.userId === user.id);
  if (i < 0) throw new HttpError(404, "Pick not found.");
  const p = db.picks[i], ids = p.legs ? p.legs.map(l => l.eventId) : [p.eventId];
  if (p.status !== "pending" || !ids.every(id => { const e = eventState.list.find(x => x.id === id); return e && canPick(e); })) throw new HttpError(400, "This pick is locked because a match has started.");
  user.credits = round2(user.credits + p.stake); db.picks.splice(i, 1); saveDb();
  send(res, 200, { user: publicUser(user) });
}, true);

/* ----- leaderboards, profiles, challenges ----- */
const champList = () => db.champions.filter(c => c.userId && db.users[c.userId]).slice(-6).reverse().map(c => ({ kind: c.kind, key: c.key, username: db.users[c.userId].username, net: c.net }));
route("GET", "/api/leaderboard", ({ res, user, url }) => {
  const period = url.searchParams.get("period");
  if (period === "xp" || period === "accuracy") {
    const st = {};
    db.picks.forEach(p => { if (p.status !== "won" && p.status !== "lost") return; const r = st[p.userId] || (st[p.userId] = { settled: 0, won: 0 }); r.settled++; if (p.status === "won") r.won++; });
    let rows = Object.values(db.users).map(u => { const lv = levelOf(u.xp || 0), r = st[u.id] || { settled: 0, won: 0 };
      return { id: u.id, username: u.username, xp: u.xp || 0, level: lv.level, title: lv.title, settled: r.settled, won: r.won, winRate: r.settled ? Math.round(1000 * r.won / r.settled) / 10 : 0, titles: titlesOf(u.id) }; });
    rows = period === "xp" ? rows.sort((a, b) => b.xp - a.xp || a.username.localeCompare(b.username))
      : rows.filter(r => r.settled >= 10).sort((a, b) => b.winRate - a.winRate || b.settled - a.settled);
    rows = rows.map((r, i) => ({ ...r, rank: i + 1 }));
    const me = user ? rows.find(r => r.id === user.id) : null;
    return send(res, 200, { period, top: rows.slice(0, 50).map(({ id, ...r }) => r), me: me ? { rank: me.rank, xp: me.xp, winRate: me.winRate } : null, players: rows.length, champions: champList(), updated: Date.now() });
  }
  if (period === "week" || period === "month") {
    const { key, rows } = rankedPeriod(period), me = user ? rows.find(r => r.id === user.id) : null;
    return send(res, 200, { period, key, top: rows.slice(0, 50).map(({ id, ...r }) => r), me: me ? { rank: me.rank, net: me.net } : null, players: rows.length, champions: champList(), updated: Date.now() });
  }
  const all = board(Object.keys(db.users)), me = user ? all.find(r => r.id === user.id) : null;
  send(res, 200, { period: "all", top: all.slice(0, 50).map(({ id, ...r }) => r), me: me ? { rank: me.rank, total: me.total } : null, players: all.length, champions: champList(), updated: Date.now() });
});
route("GET", "/api/profile/:username", ({ res, params }) => {
  const u = userByName(params.username);
  if (!u) throw new HttpError(404, "Player not found.");
  const row = board(Object.keys(db.users)).find(r => r.id === u.id), { inLeague, underdogWin, comboWin, bigWin, ...stats } = userStats(u);
  const recent = userPicks(u.id).filter(p => ["won", "lost", "void"].includes(p.status)).sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0)).slice(0, 10)
    .map(p => ({ match: p.match, label: p.label, status: p.status, stake: p.stake, odds: p.odds, payout: p.payout, combo: !!p.legs }));
  send(res, 200, { username: u.username, joined: u.createdAt, rank: row.rank, total: row.total, streak: u.streak || 0, stats, titles: titlesOf(u.id), recent, xp: u.xp || 0, ...levelOf(u.xp || 0),
    badges: Object.entries(u.badges || {}).map(([id, at]) => ({ id, at, name: (BADGES.find(b => b.id === id) || {}).name || id })) });
});
route("GET", "/api/challenges", ({ res, user }) => {
  const wk = weekStart(dayKey()), w = weekProgress(user, wk), done = user.goalsDone || {};
  const dk = dayKey(), dp = dayProgress(user, dk), dd = user.dailyDone || {};
  send(res, 200, { week: wk, day: dk, streak: user.streak || 0, nextBonus: Math.min(STREAK_MAX, DAILY_BONUS + (user.streak || 0) * STREAK_STEP), xp: user.xp || 0, ...levelOf(user.xp || 0),
    daily: dailyFor(dk).map(c => ({ id: c.id, name: c.name, target: c.target, reward: c.reward, progress: Math.min(c.target, c.progress(dp)), done: !!dd[`${dk}:${c.id}`] })), sweep: !!dd[`${dk}:sweep`],
    levels: LEVEL_TITLES.map(([level, title]) => ({ level, title, xp: xpFor(level) })),
    goals: GOALS.map(g => ({ id: g.id, name: g.name, target: g.target, reward: g.reward, progress: Math.min(g.target, g.progress(w)), done: !!done[`${wk}:${g.id}`] })),
    badges: BADGES.map(b => ({ id: b.id, name: b.name, desc: b.desc, reward: b.reward, earnedAt: (user.badges || {})[b.id] || null })),
    activity: (user.notifications || []).slice(-20).reverse().map(n => ({ text: n.text, at: n.at })) });
}, true);

// Recent wins by all players and today's numbers, for the home page ticker.
route("GET", "/api/ticker", ({ res }) => {
  const dk = dayKey(), today = db.picks.filter(p => dayKey(p.createdAt) === dk);
  const wins = db.picks.filter(p => p.status === "won" && db.users[p.userId]).sort((a, b) => (b.settledAt || 0) - (a.settledAt || 0)).slice(0, 12)
    .map(p => ({ username: db.users[p.userId].username, label: p.label, match: p.match, league: p.league, odds: p.odds, payout: p.payout, at: p.settledAt }));
  const sports = {}; today.forEach(p => legsOf(p).forEach(l => { sports[l.league] = (sports[l.league] || 0) + 1; }));
  send(res, 200, { wins, today: { picks: today.length, players: new Set(today.map(p => p.userId)).size, staked: today.reduce((t, p) => t + p.stake, 0), hot: Object.entries(sports).sort((a, b) => b[1] - a[1]).slice(0, 5) }, players: Object.keys(db.users).length });
});
// How the community is picking one match (single and combo picks on the match winner).
route("GET", "/api/consensus", ({ res, url }) => {
  const id = url.searchParams.get("eventId") || "", counts = {};
  let n = 0;
  db.picks.forEach(p => legsOf(p).forEach(l => { if (l.eventId === id) { n++; const k = l.type === "winner" ? l.value?.winner : l.type === "race" && l.value?.market === "win" ? l.value.driver : null; if (k) counts[k] = (counts[k] || 0) + 1; } }));
  send(res, 200, { picks: n, winner: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, c]) => ({ name, count: c })) });
});

/* ----- friends leagues ----- */
const mineLeagues = u => db.leagues.filter(l => l.members.includes(u.id));
const leagueOut = (l, u) => ({ id: l.id, name: l.name, code: l.code, members: l.members.length, owner: db.users[l.ownerId]?.username || "", isOwner: !!u && l.ownerId === u.id });
const getLeague = (user, id) => { const l = db.leagues.find(x => x.id === id && x.members.includes(user.id)); if (!l) throw new HttpError(404, "League not found."); return l; };
const requireOwner = (user, l) => { if (l.ownerId !== user.id) throw new HttpError(403, "Only the league owner can do that."); };
route("GET", "/api/leagues", ({ res, user }) => send(res, 200, { leagues: mineLeagues(user).map(l => leagueOut(l, user)) }), true);
route("POST", "/api/leagues", ({ res, user, body }) => {
  const name = clean(body.name, 30);
  if (name.length < 3) throw new HttpError(400, "League name must be at least 3 characters.");
  if (mineLeagues(user).length >= 10) throw new HttpError(400, "You can be in up to 10 leagues.");
  let code; do { code = Array.from({ length: 6 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[crypto.randomInt(31)]).join(""); } while (db.leagues.some(l => l.code === code));
  const league = { id: crypto.randomUUID(), name, code, ownerId: user.id, members: [user.id], messages: [], createdAt: Date.now() };
  db.leagues.push(league); checkAchievements(user); saveDb();
  send(res, 201, { league: leagueOut(league, user) });
}, true);
route("POST", "/api/leagues/join", ({ res, user, body, ip }) => {
  rateLimit(ip + ":join", 30);
  const league = db.leagues.find(l => l.code === clean(body.code, 6).toUpperCase());
  if (!league) throw new HttpError(404, "No league has that code.");
  if (league.members.includes(user.id)) throw new HttpError(409, "You are already in that league.");
  if (league.members.length >= 50) throw new HttpError(400, "That league is full (50 players).");
  if (mineLeagues(user).length >= 10) throw new HttpError(400, "You can be in up to 10 leagues.");
  league.members.push(user.id); checkAchievements(user); saveDb();
  send(res, 200, { league: leagueOut(league, user) });
}, true);
route("GET", "/api/leagues/:id", ({ res, user, params, url }) => {
  const l = getLeague(user, params.id), period = url.searchParams.get("period");
  let table, key = null;
  if (period === "week" || period === "month") {
    const r = rankedPeriod(period, l.members); key = r.key;
    table = r.rows.map(({ id, ...x }) => ({ ...x, you: id === user.id }));
  } else table = board(l.members).map(({ id, ...x }) => ({ ...x, you: id === user.id }));
  send(res, 200, { league: leagueOut(l, user), table, period: period === "week" || period === "month" ? period : "all", periodKey: key,
    members: l.members.map(id => db.users[id]?.username).filter(Boolean), updated: Date.now() });
}, true);
route("POST", "/api/leagues/:id/leave", ({ res, user, params }) => {
  const i = db.leagues.findIndex(x => x.id === params.id && x.members.includes(user.id));
  if (i < 0) throw new HttpError(404, "League not found.");
  const l = db.leagues[i];
  l.members = l.members.filter(m => m !== user.id);
  if (!l.members.length) db.leagues.splice(i, 1); else if (l.ownerId === user.id) l.ownerId = l.members[0];
  saveDb(); send(res, 200, { ok: true });
}, true);
route("POST", "/api/leagues/:id/rename", ({ res, user, params, body }) => {
  const l = getLeague(user, params.id); requireOwner(user, l);
  const name = clean(body.name, 30);
  if (name.length < 3) throw new HttpError(400, "League name must be at least 3 characters.");
  l.name = name; saveDb(); send(res, 200, { league: leagueOut(l, user) });
}, true);
route("POST", "/api/leagues/:id/kick", ({ res, user, params, body }) => {
  const l = getLeague(user, params.id); requireOwner(user, l);
  const target = userByName(body.username);
  if (!target || !l.members.includes(target.id)) throw new HttpError(404, "That player isn't in this league.");
  if (target.id === user.id) throw new HttpError(400, "You can't remove yourself. Leave the league instead.");
  l.members = l.members.filter(m => m !== target.id); notify(target, `You were removed from the league "${l.name}".`); saveDb();
  send(res, 200, { ok: true });
}, true);
route("GET", "/api/leagues/:id/messages", ({ res, user, params }) => {
  const l = getLeague(user, params.id);
  send(res, 200, { messages: (l.messages || []).slice(-100).map(m => ({ id: m.id, username: db.users[m.userId]?.username || "former player", text: m.text, at: m.at, you: m.userId === user.id })) });
}, true);
route("POST", "/api/leagues/:id/messages", ({ res, user, params, body }) => {
  const l = getLeague(user, params.id);
  rateLimit(`chat:${user.id}`, 20, 60 * 1000);
  const text = clean(body.text, 300);
  if (!text) throw new HttpError(400, "Type a message first.");
  (l.messages = l.messages || []).push({ id: crypto.randomUUID(), userId: user.id, text, at: Date.now() });
  if (l.messages.length > 200) l.messages.splice(0, l.messages.length - 200);
  saveDb(); send(res, 201, { ok: true });
}, true);
// Friends' picks stay hidden until their match has started, so nobody can copy a pick.
route("GET", "/api/leagues/:id/picks", ({ res, user, params }) => {
  const l = getLeague(user, params.id), now = Date.now();
  const started = (eventId, startMs) => { const e = eventState.list.find(x => x.id === eventId); return (e && e.status !== "upcoming") || !!(startMs && startMs <= now); };
  const out = db.picks.filter(p => l.members.includes(p.userId) && p.status !== "void" && (p.status !== "pending" || (p.legs ? p.legs.every(g => started(g.eventId, g.startMs)) : started(p.eventId, p.startMs))))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 60)
    .map(p => ({ username: db.users[p.userId]?.username || "former player", match: p.match, label: p.label, stake: p.stake, odds: p.odds, status: p.status, payout: p.payout, at: p.createdAt, combo: !!p.legs,
      legs: p.legs ? p.legs.map(g => ({ match: g.match, label: g.label, status: g.status })) : undefined }));
  send(res, 200, { picks: out });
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
    settle(); setInterval(settle, 30 * 1000);
  }).catch(err => { console.error("Could not start:", err.message); process.exit(1); });
  process.on("SIGTERM", async () => { await drainDb(); process.exit(0); });
}
module.exports = { server, ready, _test: { setEvents: list => { eventState = { list, feeds: {}, at: Date.now() + 1e12 }; Object.keys(LOADERS).forEach(n => { feedAt[n] = Date.now() + 1e12; }); }, settle, db: () => db, setLineup: (id, value) => lineupCache.set(id, { at: Date.now() + 1e12, value }) } };
