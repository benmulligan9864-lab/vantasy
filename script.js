/* VANTASY client.
   All sports data, accounts, picks, leaderboards and leagues come from the Vantasy server.
   Credits are virtual: no cash value, cannot be bought or withdrawn. */
const M = window.VantasyModel;
const REFRESH_MS = 60000, LIVE_REFRESH_MS = 20000, BOARD_MS = 15000;

let events = [], feeds = {}, limits = { min: 1, max: 250 };
let me = null, myPicks = [], myLeagues = [], activeLeagueId = null;
let comboLegs = [], boardPeriod = "week", leaguePeriod = "week", leagueShell = "", config = {}, hasEmail = false, playsTimer = null, refreshTimer = null;
// Every sport on the site with its icon, in the order the filters show them.
const SPORTS = [["UFC", "🥊"], ["Formula 1", "🏎️"], ["NASCAR", "🏁"], ["Cricket", "🏏"], ["Rugby Union", "🏉"], ["NRL", "🏉"], ["AFL", "🏉"], ["NFL", "🏈"], ["College Football", "🏈"],
  ["NBA", "🏀"], ["NBL", "🏀"], ["College Basketball", "🏀"], ["NHL", "🏒"], ["MLB", "⚾"], ["Premier League", "⚽"], ["Champions League", "⚽"], ["La Liga", "⚽"], ["A-League", "⚽"], ["Boxing", "🥊"]];
const ICON = Object.fromEntries(SPORTS), LEAGUE_FILTERS = SPORTS.map(x => x[0]);
const NEW_SPORTS = ["UFC", "Formula 1", "NASCAR", "Cricket", "Rugby Union", "NBL", "College Basketball", "MLB", "Champions League", "La Liga"];
const FEED_INFO = { AFL: "Squiggle public fixture and score feed. No API key needed.", NFL: "ESPN public scoreboard for fixtures, live status, scores and logos.", NBA: "ESPN public scoreboard for fixtures, live status, scores and logos.",
  NHL: "ESPN public scoreboard for fixtures, live status, scores and logos.", "Premier League": "ESPN public scoreboard for fixtures, scores and logos. Draws are a separate result.", "A-League": "ESPN public scoreboard for fixtures, scores and logos. Draws are a separate result.",
  NRL: "ESPN public scoreboard for fixtures, scores and logos.", Boxing: "Scheduled world-title bouts from Open Boxing. Boxing shows estimates only; picks are not open because the feed has no reliable results.",
  UFC: "ESPN public UFC schedule: every bout on every card, fighter records, winner, method and round.", "Formula 1": "ESPN public F1 calendar, sessions, entry lists and race results.",
  NASCAR: "ESPN public NASCAR Cup Series calendar and race results.", Cricket: "ESPN public Big Bash League fixtures and scores.",
  "Rugby Union": "ESPN public scoreboards for the United Rugby Championship, Six Nations, Super Rugby Pacific and test matches.", NBL: "ESPN public NBL (Australia) scoreboard.",
  "College Basketball": "ESPN public men's college basketball (Division I) scoreboard, about two weeks around today.", MLB: "ESPN public MLB scoreboard, about six weeks around today.",
  "Champions League": "ESPN public UEFA Champions League scoreboard. Draws are a separate result.", "La Liga": "ESPN public La Liga scoreboard. Draws are a separate result." };
let pickFilter = "all", standingsLeague = null, tickerAt = 0, challenges = null;
let currentFilter = "All", activeEvent = null, authMode = "login", lastLineup = null, marketLeague = null;

const $ = id => document.getElementById(id);
const safe = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const statusOf = e => e.status === "live" ? "LIVE" : e.status === "finished" ? "FINISHED" : "UPCOMING";
const initials = n => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase();
const logo = (url, name, big) => `<span class="logo-badge${big ? " big" : ""}">${/^https:\/\//.test(url || "") ? `<img src="${safe(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<b>${safe(initials(name))}</b></span>`;
document.addEventListener("error", ev => { if (ev.target.tagName === "IMG") ev.target.remove(); }, true); // fall back to initials

async function api(path, opts = {}) {
  const method = opts.method || "GET", init = { method, headers: {}, credentials: "same-origin" };
  if (method === "POST") { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body || {}); }
  const r = await fetch(path, init);
  let data = {};
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) { const e = new Error(data.error || `Server returned HTTP ${r.status}`); e.status = r.status; throw e; }
  return data;
}

const teamPalette = (name, side) => {
  const p = {
    "Carlton": ["#102e50", "#244d77"], "Collingwood": ["#17191c", "#44484d"], "Essendon": ["#501b22", "#15191e"], "Richmond": ["#4a3b12", "#17191e"],
    "Geelong": ["#1b3048", "#7b858d"], "Hawthorn": ["#4b2c19", "#d5b36b"], "Melbourne": ["#142b55", "#8c1f32"], "Sydney": ["#7d1723", "#e4e4e4"],
    "Brisbane Lions": ["#6a1d35", "#d3a13c"], "Fremantle": ["#2d1c51", "#e4e4e4"], "Port Adelaide": ["#20272c", "#168b91"], "Adelaide": ["#1c2f69", "#d4b34e"],
    "Western Bulldogs": ["#183e6a", "#a21f35"], "Gold Coast": ["#8b2226", "#d9a33a"], "GWS": ["#e16b23", "#283a50"], "North Melbourne": ["#1d4778", "#e4e4e4"],
    "St Kilda": ["#8e1e27", "#222222"], "West Coast": ["#173b69", "#e5b72e"]
  };
  return (p[name] || (side ? ["#163c32", "#142a31"] : ["#24202d", "#182b35"]))[side ? 0 : 1];
};
function displayDate(date) {
  if (!date) return "Date not listed";
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? safe(date) : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/* ---------- accounts ---------- */
function toast(text, kind) {
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : ""); el.textContent = text;
  $("toasts").appendChild(el);
  setTimeout(() => el.remove(), 7000);
}
function renderAccount() {
  $("account-box").innerHTML = me
    ? `<span class="level-pill" title="${me.xp} XP">LV ${me.level}</span><button class="link-btn user-link" data-profile="${safe(me.username)}">${safe(me.username)}</button>${me.streak > 1 ? `<span class="streak-pill" title="Daily login streak">🔥 ${me.streak}</span>` : ""}<button class="secondary-btn" id="logout-btn">LOG OUT</button>`
    : `<button class="secondary-btn" data-auth="login">LOG IN</button><button class="primary-btn" data-auth="register">SIGN UP · 1,000 CREDITS</button>`;
  $("hero-signup").hidden = !!me;
  updateStats();
}
function updateStats() {
  const credits = me ? fmt(me.credits) : "–";
  $("points").textContent = credits; $("home-points").textContent = credits;
  $("home-picks").textContent = myPicks.length;
  $("home-correct").textContent = myPicks.filter(p => p.status === "won").length;
  $("home-level").textContent = me ? `${me.level} · ${me.title}` : "–";
  $("home-xpbar").style.width = me ? `${Math.round(100 * me.levelXp / me.levelNeed)}%` : "0%";
}
function openModal(id) { $(id).classList.add("open"); $(id).setAttribute("aria-hidden", "false"); }
function closeModal(id) {
  $(id).classList.remove("open"); $(id).setAttribute("aria-hidden", "true");
  if (id === "match-modal") { clearInterval(playsTimer); playsTimer = null; }
}
const AUTH_MODES = {
  login: { title: "LOG IN", sub: "Welcome back.", submit: "LOG IN", user: "Username", pass: "Password", rows: ["user", "pass"] },
  register: { title: "CREATE ACCOUNT", sub: "New accounts get 1,000 free credits, plus a daily login bonus that grows with your streak. Credits are virtual and have no cash value.", submit: "CREATE ACCOUNT & CLAIM 1,000 CREDITS", user: "Username", pass: "Password (8+ characters)", rows: ["user", "email", "pass"] },
  recover: { title: "USE RECOVERY CODE", sub: "Enter your username, one of your saved recovery codes and a new password. Each code works once.", submit: "RESET PASSWORD", user: "Username", pass: "New password (8+ characters)", rows: ["user", "code", "pass"] },
  forgot: { title: "EMAIL ME A RESET LINK", sub: "We'll email a link that works for one hour, if the account has an email address.", submit: "SEND RESET LINK", user: "Username or email", pass: "", rows: ["user"] },
  reset: { title: "CHOOSE A NEW PASSWORD", sub: "Pick a new password for your account.", submit: "SAVE NEW PASSWORD", user: "", pass: "New password (8+ characters)", rows: ["pass"] }
};
let authForgotTarget = null, resetToken = "";
function openAuth(mode) {
  authMode = mode;
  const m = AUTH_MODES[mode];
  $("auth-title").textContent = m.title; $("auth-sub").textContent = m.sub; $("auth-submit").textContent = m.submit;
  $("auth-user-label").textContent = m.user; $("auth-pass-label").textContent = m.pass || "Password";
  ["user", "email", "code", "pass"].forEach(r => { $("row-" + r).hidden = !m.rows.includes(r); });
  $("auth-pass").autocomplete = mode === "login" ? "current-password" : "new-password";
  $("auth-user").autocomplete = mode === "forgot" ? "username" : "username";
  $("auth-switch").textContent = mode === "login" ? "No account? Create one" : mode === "register" ? "Already have an account? Log in" : "Back to log in";
  $("auth-switch").dataset.to = mode === "login" ? "register" : "login";
  const emailOn = !!config.emailReset;
  authForgotTarget = mode === "login" ? (emailOn ? "forgot" : "recover") : mode === "forgot" ? "recover" : mode === "recover" && emailOn ? "forgot" : null;
  $("auth-forgot").hidden = !authForgotTarget;
  $("auth-forgot").textContent = mode === "login" ? "Forgot your password?" : mode === "forgot" ? "Use a recovery code instead" : "Email me a reset link instead";
  $("auth-error").textContent = ""; $("auth-error").classList.remove("ok");
  openModal("auth-modal"); (mode === "reset" ? $("auth-pass") : $("auth-user")).focus();
}
function showRecoveryCode(code) {
  if (!code) return;
  $("recovery-code").textContent = code; openModal("code-modal");
}
function welcome(d) {
  if (d.bonus) toast(`Welcome to Vantasy! ${fmt(d.bonus)} credits added to your account.`, "good");
  else if (d.dailyBonus) toast(`Daily bonus: +${fmt(d.dailyBonus)} credits${d.streak > 1 ? ` · day ${d.streak} streak 🔥` : ""}`, "good");
  else toast(`Logged in as ${me.username}.`);
}
async function submitAuth() {
  const err = $("auth-error"); err.textContent = ""; err.classList.remove("ok"); $("auth-submit").disabled = true;
  const user = $("auth-user").value.trim(), pass = $("auth-pass").value;
  try {
    let d;
    if (authMode === "login") d = await api("/api/login", { method: "POST", body: { username: user, password: pass } });
    else if (authMode === "register") d = await api("/api/register", { method: "POST", body: { username: user, password: pass, email: $("auth-email").value.trim() } });
    else if (authMode === "recover") d = await api("/api/password/recover", { method: "POST", body: { username: user, code: $("auth-code").value, password: pass } });
    else if (authMode === "reset") { d = await api("/api/password/reset", { method: "POST", body: { token: resetToken, password: pass } }); history.replaceState(null, "", location.pathname); }
    else if (authMode === "forgot") { d = await api("/api/password/forgot", { method: "POST", body: { identifier: user } }); err.classList.add("ok"); err.textContent = d.message; return; }
    me = d.user; $("auth-pass").value = ""; $("auth-code").value = ""; closeModal("auth-modal");
    await loadAccountData(); renderAll(); welcome(d);
    if (d.recoveryCode) showRecoveryCode(d.recoveryCode);
  } catch (e) { err.textContent = e.message; }
  finally { $("auth-submit").disabled = false; }
}
async function logout() {
  try { await api("/api/logout", { method: "POST" }); } catch { /* ignore */ }
  me = null; myPicks = []; myLeagues = []; activeLeagueId = null; comboLegs = []; challenges = null; renderAll();
}
async function loadAccountData() {
  if (!me) { myPicks = []; myLeagues = []; return; }
  try { myPicks = (await api("/api/picks")).picks; } catch (e) { if (e.status === 401) me = null; }
}
async function refreshMe() {
  try {
    const was = me, d = await api("/api/me");
    me = d.user; hasEmail = !!d.hasEmail;
    if (me && d.dailyBonus) toast(`Daily bonus: +${fmt(d.dailyBonus)} credits${d.streak > 1 ? ` · day ${d.streak} streak 🔥` : ""}`, "good");
    (d.notifications || []).forEach(n => toast(n, /won|unlocked|complete|champion|level up|done|sweep/i.test(n) ? "good" : ""));
    if (was && !me) toast("You were signed out because the server no longer has your session. Please log in again.", "bad");
    await loadAccountData();
    if (d.notifications && d.notifications.length) { challenges = null; renderAccount(); renderSlip(); renderPredictions(); renderHomeDaily(); }
  } catch { /* keep current state */ }
}

/* ---------- sports data ---------- */
function renderFeeds() {
  const names = Object.keys(feeds).filter(n => n !== "College Football");
  $("feeds-list").innerHTML = names.map(n => {
    const f = feeds[n];
    return `<h2>${safe(n)}</h2><p>${safe(FEED_INFO[n] || "Public sports data feed.")}</p><div class="connection ${f.ok ? "good" : "warn"}">${safe(n)} feed: ${f.ok ? `connected · ${f.count} fixtures` : safe(f.error)}</div><hr>`;
  }).join("");
  const c = feeds["College Football"], el = $("cfb-connection");
  if (el && c) { el.textContent = c.ok ? `College football feed: connected · ${c.count} fixtures` : `College football feed: ${c.error}`; el.className = `connection ${c.ok ? "good" : "warn"}`; }
}
async function refreshData() {
  $("data-status").className = "notice"; $("data-status").textContent = "Refreshing fixtures…";
  try {
    const d = await api("/api/events");
    events = d.events; feeds = d.feeds; limits = d.limits || limits;
  } catch (err) {
    $("data-status").className = "notice error"; $("data-status").textContent = `Could not load fixtures: ${err.message}. Make sure the Vantasy server is running.`;
    return;
  }
  const live = events.filter(e => e.status === "live").length;
  $("data-status").textContent = `Loaded ${events.length} fixtures across ${new Set(events.map(e => e.league)).size} leagues${live ? ` · ${live} live now (refreshing every 20 seconds)` : ""}. Refreshes automatically.`;
  $("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  if (me) await refreshMe();
  renderFeeds(); renderAll();
  if (activeEvent) activeEvent = events.find(x => x.id === activeEvent.id) || activeEvent;
  if (activeEvent && $("match-modal").classList.contains("open")) drawField(activeEvent); // keeps live down & distance current
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => { await refreshData(); scheduleRefresh(); }, events.some(e => e.status === "live") ? LIVE_REFRESH_MS : REFRESH_MS);
}
function drawField(e) {
  const box = $("field-box");
  if (!box) return;
  const html = window.VantasyField ? window.VantasyField.render(e, lastLineup) : null;
  box.style.display = html ? "" : "none"; // sports without a field view hide the box
  box.innerHTML = `<h3>FIELD VIEW</h3>${html || ""}`;
}
async function loadStorage() {
  const el = $("storage-status");
  try {
    const h = await api("/api/health");
    el.className = `connection ${h.persistent ? "good" : "warn"}`;
    el.textContent = h.persistent ? `Storage: ${h.storage === "postgres" ? "Postgres database" : "persistent disk"}. Accounts and picks are kept between restarts.`
      : (h.warning || "Storage: local file. Fine on your own computer, but a host that wipes its files on restart needs a database or a disk.");
  } catch (e) { el.textContent = `Could not check storage: ${e.message}`; }
}

const scoreOf = e => e.status === "upcoming" ? "VS" : e.homeScoreText && e.awayScoreText ? `<small>${safe(e.homeScoreText)}</small> – <small>${safe(e.awayScoreText)}</small>` : `${e.homeScore ?? "–"} – ${e.awayScore ?? "–"}`;
const METHOD = { KO: "KO/TKO", SUB: "Submission", DEC: "Decision" };
const fightResult = e => e.status === "finished" && e.homeScore != null ? `${e.homeScore > e.awayScore ? e.home : e.away} wins${e.method ? " by " + METHOD[e.method] : ""}${e.endRound && e.method !== "DEC" ? ` · R${e.endRound} ${e.endClock || ""}` : ""}` : "";
const recText = r => r ? `${r.wins}-${r.losses}-${r.draws}` : "record n/a";
function raceCard(e) {
  const est = e.canPick ? M.estimate(e, events) : null, top = e.results && e.results.length ? e.results.slice(0, 3) : null;
  return `<article class="event-card race-card" data-event="${safe(e.id)}">
    <div class="event-top"><span class="sport-label">${ICON[e.league] || ""} ${safe(e.league)}</span><span class="status ${e.status}">${statusOf(e)}</span></div>
    <h3>${safe(e.home)}</h3>
    ${top ? `<p class="podium">${top.map((d, i) => `<span>${["🥇", "🥈", "🥉"][i]} ${safe(d.name)}</span>`).join("")}</p>`
      : est ? `<p class="description">Favourites: ${est.drivers.slice(0, 3).map(d => `${safe(d.name)} ${d.win}%`).join(" · ")}</p>` : `<p class="description">${e.drivers.length} drivers entered</p>`}
    <p class="description">${displayDate(e.date)} · ${safe(e.venue)}</p>
    <div class="card-actions"><button class="secondary-btn" data-open="${safe(e.id)}">RACE CENTRE</button></div></article>`;
}
function cardHTML(e) {
  if (e.kind === "race") return raceCard(e);
  const est = e.status === "upcoming" ? M.estimate(e, events) : null, fight = e.kind === "fight";
  const score = fight ? (e.status === "finished" && e.homeScore != null ? (e.homeScore ? "W – L" : "L – W") : e.status === "live" ? "LIVE" : "VS") : scoreOf(e);
  const sub = fight ? `<p class="description">${safe(recText(e.homeRecord))} vs ${safe(recText(e.awayRecord))} · ${safe(e.weightClass)} · ${e.rounds} rounds${e.slot ? " · " + safe(e.slot) : ""}</p>` : "";
  return `<article class="event-card${fight ? " fight-card" : ""}" data-event="${safe(e.id)}" style="--team-one:${teamPalette(e.home, true)};--team-two:${teamPalette(e.away, false)}">
    <div class="event-top"><span class="sport-label">${ICON[e.league] || ""} ${safe(e.league)}</span><span class="status ${e.status}">${statusOf(e)}</span></div>
    <div class="match-scoreline"><div class="team-line">${logo(e.homeLogo, e.home)}<span>${safe(e.home)}</span></div><strong class="score">${score}</strong><div class="team-line">${logo(e.awayLogo, e.away)}<span>${safe(e.away)}</span></div></div>
    ${sub}${fight && fightResult(e) ? `<p class="description result-line">${safe(fightResult(e))}</p>` : ""}
    ${est ? `<p class="description">Chance: ${safe(e.home)} ${est.homeWin}%${est.drawPct != null ? ` · Draw ${est.drawPct}%` : ""} · ${safe(e.away)} ${est.awayWin}%</p>` : ""}
    <p class="description">${fight ? safe(e.card || "") : safe(e.round || "")} · ${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")}</p>
    <div class="card-actions"><button class="secondary-btn" data-open="${safe(e.id)}">${fight ? "FIGHT CENTRE" : "MATCH CENTRE"}</button></div>
  </article>`;
}
const todayKey = ms => new Date(ms).toDateString();
function visibleEvents() {
  const st = $("status-filter").value, q = $("match-search").value.trim().toLowerCase(), sort = $("match-sort").value, now = Date.now();
  const list = events.filter(e => {
    if (currentFilter !== "All" && e.league !== currentFilter) return false;
    if (st === "live" && e.status !== "live") return false;
    if (st === "upcoming" && e.status !== "upcoming") return false;
    if (st === "finished" && e.status !== "finished") return false;
    if (st === "open" && !e.canPick) return false;
    if (st === "today" && todayKey(Date.parse(e.date) || 0) !== todayKey(now)) return false;
    return !q || `${e.home} ${e.away} ${e.venue} ${e.round} ${(e.drivers || []).map(d => d.name).join(" ")}`.toLowerCase().includes(q);
  });
  const t = e => Date.parse(e.date) || 0, rank = { live: 0, upcoming: 1, finished: 2 };
  if (sort === "soon") list.sort((a, b) => (a.status === "finished") - (b.status === "finished") || t(a) - t(b));
  else if (sort === "recent") list.sort((a, b) => (b.status === "finished") - (a.status === "finished") || t(b) - t(a));
  else if (sort === "close") { const gap = e => { const x = e.status === "upcoming" && !e.kind ? M.estimate(e, events) : null; return x ? Math.abs(x.homeWin - x.awayWin) : 999; }; list.sort((a, b) => gap(a) - gap(b)); }
  else list.sort((a, b) => rank[a.status] - rank[b.status] || (a.status === "finished" ? t(b) - t(a) : t(a) - t(b)));
  return list;
}
function renderSportFilters() {
  const n = {}, live = {};
  events.forEach(e => { n[e.league] = (n[e.league] || 0) + 1; if (e.status === "live") live[e.league] = 1; });
  $("sport-filters").innerHTML = [`<button class="filter-btn${currentFilter === "All" ? " active" : ""}" data-filter="All">All sports <small>${events.length}</small></button>`]
    .concat(LEAGUE_FILTERS.filter(l => n[l]).map(l => `<button class="filter-btn${currentFilter === l ? " active" : ""}" data-filter="${safe(l)}">${ICON[l]} ${safe(l)}${NEW_SPORTS.includes(l) ? '<sup class="new">NEW</sup>' : ""}${live[l] ? ' <i class="live-dot" title="Live now"></i>' : ""} <small>${n[l]}</small></button>`)).join("");
}
function renderEvents() {
  const active = events.filter(e => e.status !== "finished").sort((a, b) => (a.status !== "live") - (b.status !== "live") || (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
  const home = (active.length ? active : [...events].reverse()).slice(0, 6);
  $("home-events").innerHTML = home.length ? home.map(cardHTML).join("") : `<div class="empty-state">No fixtures were returned. Check Data settings or refresh.</div>`;
  renderSportFilters(); renderHome();
  const list = visibleEvents();
  $("sports-events").innerHTML = list.length ? list.slice(0, 150).map(cardHTML).join("") + (list.length > 150 ? `<div class="empty-state">Showing the first 150 of ${list.length} matches. Use the filters or search to narrow the list.</div>` : "") : `<div class="empty-state">No matches in this filter. Try another filter or refresh.</div>`;
}
/* ---------- home page widgets ---------- */
function renderHome() {
  const by = {};
  events.forEach(e => { const b = by[e.league] || (by[e.league] = { live: 0, up: 0, done: 0, next: null }); if (e.status === "live") b.live++; else if (e.status === "upcoming") { b.up++; if (!b.next || Date.parse(e.date) < Date.parse(b.next.date)) b.next = e; } else b.done++; });
  $("home-sports").innerHTML = LEAGUE_FILTERS.filter(l => by[l]).map(l => { const b = by[l];
    return `<button class="sport-tile" data-sportgo="${safe(l)}"><span class="ic">${ICON[l]}</span><b>${safe(l)}</b>${NEW_SPORTS.includes(l) ? '<sup class="new">NEW</sup>' : ""}
      <small>${b.live ? `<span class="res-lost">● ${b.live} live</span> · ` : ""}${b.up} upcoming · ${b.done} results</small>${b.next ? `<small class="muted">Next: ${displayDate(b.next.date)}</small>` : ""}</button>`; }).join("");
  const soon = e => e.status !== "finished";
  const main = events.filter(e => e.kind === "fight" && soon(e) && e.slot === "Main event").sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0];
  const races = events.filter(e => e.kind === "race" && soon(e)).sort((a, b) => Date.parse(a.date) - Date.parse(b.date)).slice(0, 1);
  const lastRace = events.filter(e => e.kind === "race" && e.results && e.results.length).sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
  const feat = [main, ...(races.length ? races : lastRace ? [lastRace] : [])].filter(Boolean);
  $("home-featured").innerHTML = feat.length ? feat.map(cardHTML).join("") : `<div class="empty-state">No featured fight or race right now.</div>`;
  renderHomeDaily();
  if (Date.now() - tickerAt > 60000) loadTicker();
}
function renderHomeDaily() {
  const el = $("home-daily");
  if (!me) { el.innerHTML = `<div class="panel daily-panel"><h2>DAILY CHALLENGES</h2><p class="muted">Three new challenges every day, plus XP levels and 23 badges. <button class="link-btn" data-auth="register">Sign up free</button> to start.</p></div>`; return; }
  if (!challenges) { loadChallenges(); return; }
  el.innerHTML = `<div class="panel daily-panel"><div class="section-head"><h2>TODAY'S CHALLENGES</h2><span class="muted small">${challenges.daily.filter(c => c.done).length}/3 done${challenges.sweep ? " · sweep bonus earned ✓" : " · finish all 3 for +50"}</span></div>
    <div class="goal-grid">${challenges.daily.map(goalHTML).join("")}</div></div>`;
}
async function loadChallenges() {
  if (!me) return;
  try { challenges = await api("/api/challenges"); renderHomeDaily(); } catch { /* ignore */ }
}
const goalHTML = g => `<div class="goal${g.done ? " done" : ""}"><h3>${g.done ? "✓ " : ""}${safe(g.name)}</h3><div class="estimate-track"><i style="width:${Math.round(100 * g.progress / g.target)}%"></i></div><p class="muted small">${fmt(g.progress)}/${fmt(g.target)} · ${g.done ? "Completed" : "+" + g.reward + " credits"}</p></div>`;
async function loadTicker() {
  tickerAt = Date.now();
  try {
    const d = await api("/api/ticker");
    $("home-ticker").innerHTML = d.wins.length ? d.wins.map(w => `<div class="fp">${nameLink(w.username)} <span class="res-won">+${fmt(w.payout)}</span> ${safe(w.label)} <small>${ICON[w.league] || "🎟️"} ${safe(w.match)} · ${w.odds}×</small></div>`).join("") : `<p class="muted small">No wins yet. Yours could be first.</p>`;
    $("home-today").innerHTML = `<div class="stats stats-mini"><div class="stat-card"><span>PICKS TODAY</span><strong>${fmt(d.today.picks)}</strong></div><div class="stat-card"><span>PLAYERS TODAY</span><strong>${fmt(d.today.players)}</strong></div><div class="stat-card"><span>CREDITS STAKED</span><strong>${fmt(d.today.staked)}</strong></div></div>
      <p class="muted small">${fmt(d.players)} players in total.${d.today.hot.length ? " Most picked today: " + d.today.hot.map(([l, c]) => `${ICON[l] || ""} ${safe(l)} (${c})`).join(", ") : ""}</p>`;
  } catch { /* ignore */ }
}

/* ---------- match centre ---------- */
function statsHTML(e, est) {
  const s = est && est.stats;
  if (!s || !s.home || !s.away) return `<p>Not enough data to show stats for this match yet.</p>`;
  const dots = t => `<span class="form-dots">${t.form && t.form.length ? t.form.map(x => `<i class="${x}">${x}</i>`).join("") : "–"}</span>`;
  const row = (l, a, b) => `<tr><td>${l}</td><td>${a}</td><td>${b}</td></tr>`;
  const tr = v => v ? (/^[WLD]+$/.test(v) ? `<span class="form-dots">${v.split("").slice(-5).map(x => `<i class="${x}">${x}</i>`).join("")}</span>` : safe(v)) : "–";
  const rows = est.boxing || est.fight
    ? row("Record (W-L-D)", `${s.home.wins}-${s.home.losses}-${s.home.draws}`, `${s.away.wins}-${s.away.losses}-${s.away.draws}`) + row("Total pro fights", s.home.n, s.away.n)
      + row("Win rate", s.home.n ? Math.round(100 * s.home.wins / s.home.n) + "%" : "–", s.away.n ? Math.round(100 * s.away.wins / s.away.n) + "%" : "–")
    : row("Games loaded", s.home.n, s.away.n) + row("Record (W-L)", `${s.home.wins}-${s.home.losses}`, `${s.away.wins}-${s.away.losses}`)
      + (e.homeTeamRecord || e.awayTeamRecord ? row("Season record (official)", tr(e.homeTeamRecord), tr(e.awayTeamRecord)) : "")
      + row("Win rate", s.home.n ? Math.round(100 * s.home.winPct) + "%" : "–", s.away.n ? Math.round(100 * s.away.winPct) + "%" : "–")
      + row("Avg scored", s.home.n ? s.home.scored.toFixed(1) : "–", s.away.n ? s.away.scored.toFixed(1) : "–")
      + row("Avg conceded", s.home.n ? s.home.allowed.toFixed(1) : "–", s.away.n ? s.away.allowed.toFixed(1) : "–")
      + row("Avg margin", s.home.n ? (s.home.scored - s.home.allowed).toFixed(1) : "–", s.away.n ? (s.away.scored - s.away.allowed).toFixed(1) : "–")
      + row("Last 5", dots(s.home), dots(s.away));
  return `<table class="stat-compare"><tr><td></td><td>${safe(e.home)}</td><td>${safe(e.away)}</td></tr>${rows}</table>`;
}
// Head-to-head history and each side's recent results from games the server has loaded.
function historyHTML(e) {
  const fin = events.filter(x => x.league === e.league && x.status === "finished" && x.homeScore != null && x.id !== e.id && !x.kind);
  const h2h = fin.filter(x => (x.home === e.home && x.away === e.away) || (x.home === e.away && x.away === e.home)).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5);
  const last = n => fin.filter(x => x.home === n || x.away === n).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5)
    .map(x => { const own = x.home === n ? x.homeScore : x.awayScore, opp = x.home === n ? x.awayScore : x.homeScore, r = own > opp ? "W" : own < opp ? "L" : "D";
      return `<div class="fp"><span class="form-dots"><i class="${r}">${r}</i></span> ${own}–${opp} ${x.home === n ? "vs" : "at"} ${safe(x.home === n ? x.away : x.home)} <small>${new Date(x.date).toLocaleDateString()}</small></div>`; }).join("") || `<p class="muted small">No completed games loaded.</p>`;
  return `<div class="detail-grid"><div class="detail-box"><h3>${safe(e.home)} · LAST 5</h3>${last(e.home)}</div><div class="detail-box"><h3>${safe(e.away)} · LAST 5</h3>${last(e.away)}</div></div>
    <div class="detail-box"><h3>HEAD TO HEAD</h3>${h2h.length ? h2h.map(x => `<div class="fp">${safe(x.home)} <b>${x.homeScore}–${x.awayScore}</b> ${safe(x.away)} <small>${new Date(x.date).toLocaleDateString()} · ${safe(x.venue || "")}</small></div>`).join("") : `<p class="muted small">These teams have not met in the games loaded this season.</p>`}</div>`;
}
function periodsHTML(e) {
  if (!e.periods) return "";
  const n = e.periods.home.length, lab = i => e.league === "MLB" ? i + 1 : /Soccer|League|Liga|Rugby/.test(e.league) || ["Champions League", "La Liga", "Premier League", "A-League", "Rugby Union", "NRL"].includes(e.league) ? (i < 2 ? ["1st half", "2nd half"][i] : "ET") : n === 2 ? `Half ${i + 1}` : i < 4 ? `Q${i + 1}` : "OT";
  return `<div class="detail-box"><h3>SCORE BY PERIOD</h3><div class="table-wrap"><table class="stat-compare linescore"><tr><td></td>${e.periods.home.map((_, i) => `<td>${lab(i)}</td>`).join("")}<td>T</td></tr>
    <tr><td>${safe(e.home)}</td>${e.periods.home.map(v => `<td>${v ?? "–"}</td>`).join("")}<td>${e.homeScoreText ? safe(e.homeScoreText) : e.homeScore ?? "–"}</td></tr>
    <tr><td>${safe(e.away)}</td>${e.periods.away.map(v => `<td>${v ?? "–"}</td>`).join("")}<td>${e.awayScoreText ? safe(e.awayScoreText) : e.awayScore ?? "–"}</td></tr></table></div></div>`;
}
const consensusBox = () => `<div class="detail-box" id="consensus-box"><h3>COMMUNITY PICKS</h3><p class="muted small">Loading…</p></div>`;
async function loadConsensus(e) {
  try {
    const d = await api(`/api/consensus?eventId=${encodeURIComponent(e.id)}`);
    if (!activeEvent || activeEvent.id !== e.id || !$("consensus-box")) return;
    const tot = d.winner.reduce((t, x) => t + x.count, 0);
    $("consensus-box").innerHTML = `<h3>COMMUNITY PICKS</h3>${d.picks ? `<p class="muted small">${d.picks} pick${d.picks === 1 ? "" : "s"} made on this ${e.kind === "race" ? "race" : "match"}.</p>` : `<p class="muted small">Nobody has picked this ${e.kind === "race" ? "race" : "match"} yet. Be the first.</p>`}
      ${d.winner.slice(0, 6).map(x => `<div class="bar-line"><span>${safe(x.name)}</span><div class="estimate-track"><i style="width:${Math.round(100 * x.count / tot)}%"></i></div><b>${Math.round(100 * x.count / tot)}%</b></div>`).join("")}`;
  } catch { /* ignore */ }
}
function estimateGrid(e, est) {
  return `<h2 class="section-title">${safe(est.title)}</h2><p class="muted">${safe(est.description)}</p>
    <div class="estimate-grid">${est.items.map(([label, pct, odds]) => `<div class="estimate-card"><span>${safe(label)}</span><strong>${pct}%</strong>${e.canPick ? `<em>Pays ${odds}× your stake</em>` : ""}<div class="estimate-track"><i style="width:${pct}%"></i></div></div>`).join("")}</div>
    ${(est.groups || []).map(g => `<h3 class="section-title small-title">${safe(g.label.toUpperCase())}</h3><div class="prop-grid">${g.options.map(o => `<div class="prop"><span>${safe(o.label)}</span><b>${o.pct}%</b>${e.canPick ? `<em>${M.oddsFromPct(o.pct)}×</em>` : ""}</div>`).join("")}</div>`).join("")}`;
}
function raceDetailHTML(e) {
  const est = M.estimate(e, events), done = e.results && e.results.length;
  const sess = (e.sessions || []).length ? `<div class="detail-box"><h3>WEEKEND SCHEDULE</h3>${e.sessions.map(x => `<div class="fp"><b>${safe(x.name)}</b> ${displayDate(x.date)} <small class="${x.state === "post" ? "res-won" : x.state === "in" ? "res-lost" : ""}">${x.state === "post" ? "done" : x.state === "in" ? "live" : "upcoming"}</small></div>`).join("")}</div>` : "";
  const table = done
    ? `<div class="detail-box"><h3>RACE RESULT</h3><div class="table-wrap"><table class="stat-compare result-table"><tr><td>Pos</td><td>Driver</td><td>Team / nation</td><td>Pts</td></tr>${e.results.map(d => `<tr><td>${d.pos}</td><td>${safe(d.name)}</td><td>${safe(d.team || d.country || "")}</td><td>${M.POINTS[d.pos - 1] || 0}</td></tr>`).join("")}</table></div></div>`
    : est ? `<div class="detail-box"><h3>ENTRY LIST & CHANCES</h3><div class="table-wrap"><table class="stat-compare result-table"><tr><td>Driver</td><td>Form (avg pts)</td><td>Win</td><td>Podium</td><td>Top 6</td><td>Top 10</td></tr>
        ${est.drivers.map(d => `<tr><td>${safe(d.name)}<small class="muted"> ${safe(d.country || "")}</small></td><td>${d.form ? `${d.form.avgPts} · ${d.form.wins}W ${d.form.podiums}P` : "–"}</td><td>${d.win}%</td><td>${d.podium}%</td><td>${d.top6}%</td><td>${d.top10}%</td></tr>`).join("")}</table></div></div>` : "";
  const champ = M.driverStandings(events, e.league).slice(0, 10);
  return `<span class="tag">${ICON[e.league]} ${safe(e.league)} · ${safe(statusOf(e))}</span>
    <h1 style="margin:12px 0">${safe(e.home)}</h1>
    <p class="muted">${displayDate(e.date)} · ${safe(e.venue)} · ${safe(e.statusText || "")}</p>
    ${done ? `<p class="podium big">${e.results.slice(0, 3).map((d, i) => `<span>${["🥇", "🥈", "🥉"][i]} ${safe(d.name)}</span>`).join("")}</p>` : ""}
    ${est && !done ? estimateGrid(e, est) : ""}
    <div class="detail-grid">${sess}${consensusBox()}</div>
    ${table}
    ${champ.length ? `<div class="detail-box"><h3>CHAMPIONSHIP TOP 10 (FROM LOADED RACES)</h3>${champ.map((d, i) => `<div class="fp"><b>${i + 1}.</b> ${safe(d.name)} <small>${d.pts} pts · ${d.wins} wins · ${d.podiums} podiums</small></div>`).join("")}</div>` : ""}
    ${predictionFormHTML(e, est)}`;
}
function fightDetailHTML(e) {
  const est = M.estimate(e, events), res = fightResult(e);
  const tape = (l, a, b) => `<tr><td>${l}</td><td>${a}</td><td>${b}</td></tr>`;
  const others = events.filter(x => x.kind === "fight" && x.card === e.card && x.id !== e.id);
  return `<span class="tag">🥊 UFC · ${safe(statusOf(e))}</span>
    <h1 style="margin:12px 0">${safe(e.card || "UFC")}</h1>
    <p class="muted">${safe(e.weightClass)} · ${e.rounds} rounds · ${safe(e.slot || "")}</p>
    <div class="detail-teams"><div class="team">${logo(e.homeLogo, e.home, true)}<h2>${safe(e.home)}</h2><small class="muted">${safe(recText(e.homeRecord))}</small></div><span>VS</span><div class="team">${logo(e.awayLogo, e.away, true)}<h2>${safe(e.away)}</h2><small class="muted">${safe(recText(e.awayRecord))}</small></div></div>
    ${res ? `<div class="detail-score small-score">${safe(res)}</div>` : ""}
    <p class="muted" style="text-align:center">${displayDate(e.date)} · ${safe(e.venue)} · ${safe(e.statusText || "")}</p>
    ${est ? estimateGrid(e, est) : ""}
    <div class="detail-grid"><div class="detail-box"><h3>TALE OF THE TAPE</h3><table class="stat-compare"><tr><td></td><td>${safe(e.home)}</td><td>${safe(e.away)}</td></tr>
      ${tape("Nation", safe(e.homeCountry || "–"), safe(e.awayCountry || "–"))}${tape("Record", safe(recText(e.homeRecord)), safe(recText(e.awayRecord)))}
      ${est && est.stats.home && est.stats.away ? tape("Win rate", est.stats.home.n ? Math.round(100 * est.stats.home.wins / est.stats.home.n) + "%" : "–", est.stats.away.n ? Math.round(100 * est.stats.away.wins / est.stats.away.n) + "%" : "–") : ""}
      ${tape("Corner", "Red", "Blue")}</table></div>${consensusBox()}</div>
    ${others.length ? `<div class="detail-box"><h3>REST OF THE CARD</h3>${others.map(x => `<div class="fp"><button class="link-btn" data-open="${safe(x.id)}">${safe(x.home)} vs ${safe(x.away)}</button> <small>${safe(x.weightClass)} · ${safe(x.slot)}${fightResult(x) ? " · " + safe(fightResult(x)) : ""}</small></div>`).join("")}</div>` : ""}
    ${predictionFormHTML(e, est)}`;
}
function detailHTML(e) {
  if (e.kind === "race") return raceDetailHTML(e);
  if (e.kind === "fight") return fightDetailHTML(e);
  const est = M.estimate(e, events);
  const score = scoreOf(e);
  return `<span class="tag">${ICON[e.league] || ""} ${safe(e.league)} · ${safe(statusOf(e))}</span>
    <h1 style="margin:12px 0">${safe(e.round || "Match centre")}</h1>
    <div class="detail-teams"><div class="team">${logo(e.homeLogo, e.home, true)}<h2>${safe(e.home)}</h2></div><span>VS</span><div class="team">${logo(e.awayLogo, e.away, true)}<h2>${safe(e.away)}</h2></div></div>
    <div class="detail-score">${score}</div>
    <p class="muted" style="text-align:center">${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")} · ${safe(e.statusText || statusOf(e))}</p>
    ${e.note ? `<p class="muted" style="text-align:center;margin-top:8px">${safe(e.note)}</p>` : ""}
    ${e.league === "AFL" && e.scoreDetail && e.status !== "upcoming" ? `<p class="muted" style="text-align:center;margin-top:8px">Goals.behinds: ${safe(e.scoreDetail)}</p>` : ""}
    ${e.league === "Boxing" && e.titles ? `<p class="muted" style="text-align:center;margin-top:8px">${safe(e.titles)}</p>` : ""}
    ${e.league === "Boxing" && e.boutResult ? `<p class="muted" style="text-align:center;margin-top:8px">Result: ${safe(e.boutResult)}</p>` : ""}
    ${periodsHTML(e)}
    ${e.league !== "Boxing" ? `<div class="detail-box" id="field-box" style="margin-top:20px"><h3>FIELD VIEW</h3><p>Loading…</p></div>` : ""}
    ${est ? estimateGrid(e, est) : `<p class="muted" style="margin-top:20px">Chance estimates need fighter records, which this bout does not list.</p>`}
    <div class="detail-grid">
      <div class="detail-box"><h3>TEAM STATS & FORM</h3>${statsHTML(e, est)}</div>
      <div class="detail-box" id="gamestats-box"><h3>GAME STATS</h3><p>${e.league === "Boxing" ? "Fight statistics are not provided by the scheduled-bout feed." : "Loading…"}</p></div>
    </div>
    ${e.league !== "Boxing" ? historyHTML(e) : ""}
    ${consensusBox()}
    <div class="detail-box" id="lineup-box"><h3>${e.league === "Boxing" ? "FIGHTERS" : "STARTING LINEUP & ROSTER"}</h3><p>${e.league === "Boxing" ? `${safe(e.home)} ${e.homeRecord ? `(${e.homeRecord.wins}-${e.homeRecord.losses}-${e.homeRecord.draws})` : ""} vs ${safe(e.away)} ${e.awayRecord ? `(${e.awayRecord.wins}-${e.awayRecord.losses}-${e.awayRecord.draws})` : ""}` : "Loading lineup…"}</p></div>
    ${e.league !== "Boxing" && e.status !== "upcoming" ? `<div class="detail-box" id="plays-box"><h3>PLAY-BY-PLAY</h3><p class="muted">Loading…</p></div>` : ""}
    ${predictionFormHTML(e, est)}`;
}
function predictionFormHTML(e, est) {
  if (!e.canPick) {
    const why = e.league === "Boxing" ? "Boxing picks are not open: the data feed has no reliable fight results, so picks could not be settled."
      : e.status === "upcoming" ? "Picks are closed for this event." : "Picks are closed because this event has started or finished.";
    return `<div class="prediction-form"><h2>MAKE A PICK</h2><p class="muted">${why}</p></div>`;
  }
  const opts = e.kind === "race"
    ? `<option value="race:win">Race winner</option><option value="race:podium">Podium finish (top 3)</option><option value="race:top6">Top 6 finish</option><option value="race:top10">Top 10 finish</option><option value="race:h2h">Head to head (driver vs driver)</option>`
    : `<option value="winner">Match winner</option>${est && est.groups && est.groups.length ? est.groups.map(g => `<option value="prop:${g.id}">${safe(g.label)} (${g.options.length} options)</option>`).join("") : ""}${e.kind === "fight" ? "" : `<option value="exact">Exact final score (fixed 25×)</option><option value="margin">Winning margin (fixed 10×)</option><option value="total">Combined score total (fixed 12×)</option>`}${est ? `<option value="market">Game prediction (${est.markets.length} markets)</option>` : ""}`;
  return `<div class="prediction-form"><h2>MAKE A PICK</h2>
    <label for="prediction-type">Pick type</label>
    <select id="prediction-type">${opts}</select>
    <div id="prediction-fields"></div>
    <label for="pick-stake">Stake (credits, ${limits.min}–${limits.max})</label>
    <input id="pick-stake" type="number" min="${limits.min}" max="${limits.max}" step="1" value="10" inputmode="numeric">
    <div class="quick-stakes">${[10, 25, 50, 100, 250].map(v => `<button class="chip-btn" data-stake="${v}">${v}</button>`).join("")}</div>
    <div class="payout-preview" id="payout-preview"></div>
    <div class="button-row"><button class="primary-btn" id="add-prediction">${me ? "PLACE PICK" : "LOG IN TO PLACE PICK"}</button><button class="secondary-btn" id="add-combo">ADD TO COMBO</button></div>
    <p class="form-error" id="form-error" role="alert"></p>
    <p class="muted small">Picks lock when the ${e.kind === "race" ? "race" : e.kind === "fight" ? "fight" : "match"} starts and settle automatically after the final result. You can cancel for a full refund until then. Payouts include a small built-in edge, so average results trend down over time. Credits are play money.</p>
  </div>`;
}
function renderPredictionFields() {
  const e = activeEvent, type = $("prediction-type").value;
  const teams = `<option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option>`;
  const f = $("prediction-fields");
  if (type.startsWith("race:")) {
    const est = M.estimate(e, events), mk = type.slice(5), key = { win: "win", podium: "podium", top6: "top6", top10: "top10", h2h: "top6" }[mk];
    const opts = est.drivers.map(d => `<option value="${safe(d.name)}">${safe(d.name)} · ${d[key]}%</option>`).join("");
    f.innerHTML = `<label for="pick-driver">Driver</label><select id="pick-driver">${opts}</select>` + (mk === "h2h" ? `<label for="pick-rival">Finishes ahead of</label><select id="pick-rival">${est.drivers.slice(1).concat(est.drivers.slice(0, 1)).map(d => `<option value="${safe(d.name)}">${safe(d.name)}</option>`).join("")}</select>` : "");
  }
  if (type.startsWith("prop:")) {
    const g = (M.estimate(e, events).groups || []).find(x => x.id === type.slice(5));
    f.innerHTML = `<label for="pick-prop">${safe(g.label)}</label><select id="pick-prop">${g.options.map(o => `<option value="${safe(o.id)}">${safe(o.label)} · ${o.pct}%</option>`).join("")}</select>`;
  }
  if (type === "winner") { const dr = (M.estimate(e, events) || {}).drawPct != null; f.innerHTML = `<label for="pick-winner">${dr ? "Result" : "Who will win?"}</label><select id="pick-winner">${teams}${dr ? '<option value="Draw">Draw</option>' : ""}</select>`; }
  if (type === "exact") f.innerHTML = `<label for="pick-home">${safe(e.home)} score</label><input id="pick-home" type="number" min="0" max="300"><label for="pick-away">${safe(e.away)} score</label><input id="pick-away" type="number" min="0" max="300">`;
  if (type === "margin") f.innerHTML = `<label for="pick-winner">Winner</label><select id="pick-winner">${teams}</select><label for="pick-margin">Winning margin</label><input id="pick-margin" type="number" min="1" max="200" placeholder="e.g. 12">`;
  if (type === "total") f.innerHTML = `<label for="pick-total">Combined score</label><input id="pick-total" type="number" min="0" max="500" placeholder="e.g. 165">`;
  if (type === "market") {
    const est = M.estimate(e, events);
    f.innerHTML = `<label for="pick-market">Game prediction</label><select id="pick-market">${est.markets.map(m => `<option value="${m.id}">${safe(m.label)} · ${m.pct}% estimate</option>`).join("")}</select>
      <label for="pick-market-choice">Your pick</label><select id="pick-market-choice"><option value="yes">Yes, it happens</option><option value="no">No, it doesn't happen</option></select>`;
  }
  updatePreview();
}
function readPick() {
  const raw = $("prediction-type").value, val = id => { const el = $(id); return el && el.value !== "" ? Number(el.value) : null; };
  if (raw.startsWith("race:")) { const market = raw.slice(5); return { type: "race", value: { market, driver: $("pick-driver").value, ...(market === "h2h" ? { rival: $("pick-rival").value } : {}) } }; }
  if (raw.startsWith("prop:")) return { type: "prop", value: { group: raw.slice(5), option: $("pick-prop").value } };
  const type = raw;
  let value;
  if (type === "winner") value = { winner: $("pick-winner").value };
  if (type === "exact") value = { home: val("pick-home"), away: val("pick-away") };
  if (type === "margin") value = { winner: $("pick-winner").value, margin: val("pick-margin") };
  if (type === "total") value = { total: val("pick-total") };
  if (type === "market") value = { market: $("pick-market").value, choice: $("pick-market-choice").value };
  return { type, value };
}
function updatePreview() {
  const box = $("payout-preview");
  if (!box || !activeEvent) return;
  const { type, value } = readPick(), q = M.quote(activeEvent, events, type, value);
  const stake = Math.floor(Number($("pick-stake").value)) || 0;
  box.innerHTML = q
    ? `${q.pct != null ? `Estimated chance: <strong>${q.pct}%</strong> · ` : "Fixed payout · "}Pays <strong>${q.odds}×</strong>${stake > 0 ? ` · stake ${fmt(stake)} returns <strong>${fmt(stake * q.odds)}</strong> credits if correct` : ""}`
    : "Fill in your pick to see the payout.";
}
async function placePick() {
  const err = $("form-error"); err.textContent = "";
  if (!me) { closeModal("match-modal"); openAuth("register"); return; }
  const { type, value } = readPick(), stake = Math.floor(Number($("pick-stake").value));
  $("add-prediction").disabled = true;
  try {
    const d = await api("/api/picks", { method: "POST", body: { eventId: activeEvent.id, type, value, stake } });
    me = d.user; myPicks.unshift(d.pick); challenges = null;
    closeModal("match-modal"); renderAll();
    toast(`Pick saved: ${d.pick.label} at ${d.pick.odds}×.`, "good");
  } catch (e) {
    if (e.status === 401) { me = null; renderAll(); closeModal("match-modal"); openAuth("login"); }
    else err.textContent = e.message;
  } finally { const b = $("add-prediction"); if (b) b.disabled = false; }
}
function openMatch(id) {
  const e = events.find(x => x.id === id);
  if (!e) return;
  activeEvent = e;
  $("match-detail").innerHTML = detailHTML(e);
  openModal("match-modal");
  lastLineup = null; drawField(e);
  if ($("prediction-type")) renderPredictionFields();
  loadConsensus(e);
  if (e.league !== "Boxing" && !e.kind) { loadLineup(e); loadPlays(e); clearInterval(playsTimer); playsTimer = e.status === "live" ? setInterval(() => loadPlays(e), 20000) : null; }
}
async function loadPlays(e) {
  if (!$("plays-box")) return;
  try {
    const d = await api(`/api/plays?eventId=${encodeURIComponent(e.id)}`);
    if (!activeEvent || activeEvent.id !== e.id || !$("plays-box")) return;
    $("plays-box").innerHTML = `<h3>PLAY-BY-PLAY${e.status === "live" ? " · LIVE" : ""}</h3>` + (d.plays.length
      ? `<div class="plays">${d.plays.map(p => `<div class="play${p.scoring ? " score" : ""}"><span class="pclk">${safe([p.period ? "P" + p.period : "", p.clock].filter(Boolean).join(" "))}</span><span>${safe(p.text)}</span></div>`).join("")}</div>`
      : `<p class="muted">No play-by-play is published for this match.</p>`);
  } catch { /* leave as is */ }
}
function addToCombo() {
  const err = $("form-error"); err.textContent = "";
  const { type, value } = readPick(), q = M.quote(activeEvent, events, type, value);
  if (!q) { err.textContent = "Fill in your pick first."; return; }
  const i = comboLegs.findIndex(l => l.eventId === activeEvent.id);
  if (i < 0 && comboLegs.length >= 6) { err.textContent = "A combo can have at most 6 picks."; return; }
  const leg = { eventId: activeEvent.id, match: activeEvent.kind === "race" ? activeEvent.home : `${activeEvent.home} vs ${activeEvent.away}`, type, value, label: q.label, odds: q.odds };
  if (i >= 0) comboLegs[i] = leg; else comboLegs.push(leg);
  closeModal("match-modal"); renderCombo();
  toast(comboLegs.length < 2 ? "Added to your combo slip. Add one more pick from a different match." : `Combo slip: ${comboLegs.length} picks.`);
}
const comboOdds = () => Math.min(200, Math.round(comboLegs.reduce((t, l) => t * l.odds, 1) * 100) / 100);
function renderCombo() {
  comboLegs = comboLegs.filter(l => { const e = events.find(x => x.id === l.eventId); return !events.length || (e && e.canPick); });
  $("combo-box").hidden = !comboLegs.length;
  if (!comboLegs.length) return;
  $("combo-legs").innerHTML = comboLegs.map(l => `<div class="slip-item"><button class="remove-btn" data-uncombo="${safe(l.eventId)}">REMOVE ×</button>${safe(l.match)}<strong>${safe(l.label)}</strong>${l.odds}×</div>`).join("");
  $("combo-odds").textContent = `${comboOdds()}× TOTAL`;
  const stake = Math.floor(Number($("combo-stake").value)) || 0;
  $("combo-preview").innerHTML = comboLegs.length < 2 ? "Add at least 2 picks from different matches." : `${comboLegs.length} picks · pays <strong>${comboOdds()}×</strong>${stake > 0 ? ` · stake ${fmt(stake)} returns <strong>${fmt(stake * comboOdds())}</strong> if every pick wins` : ""}`;
}
async function placeCombo() {
  if (!me) { openAuth("register"); return; }
  $("combo-place").disabled = true;
  try {
    const d = await api("/api/combos", { method: "POST", body: { stake: Math.floor(Number($("combo-stake").value)), legs: comboLegs.map(l => ({ eventId: l.eventId, type: l.type, value: l.value })) } });
    me = d.user; myPicks.unshift(d.pick); comboLegs = []; challenges = null; renderAll(); toast(`Combo placed at ${d.pick.odds}×. Good luck!`, "good");
  } catch (e) { toast(e.message, "bad"); }
  finally { $("combo-place").disabled = false; }
}
const playerHTML = p => `<div class="player"><span class="no">${safe(p.jersey)}</span><span class="ps">${safe(p.pos)}</span><span>${safe(p.name)}</span></div>`;
async function loadLineup(e) {
  let d;
  try { d = await api(`/api/lineup?eventId=${encodeURIComponent(e.id)}`); }
  catch { d = { available: false, starters: { home: [], away: [] }, roster: { home: [], away: [] }, leaders: [], teamStats: [], note: "Lineup data could not be loaded right now." }; }
  if (!activeEvent || activeEvent.id !== e.id || !$("lineup-box")) return;
  lastLineup = d; drawField(e);
  const col = (side, name) => `<div><h4>${safe(name)}</h4>${d.starters[side].map(playerHTML).join("")}
    ${d.roster[side].length ? `<div class="sub-head">${d.confirmed ? "SUBSTITUTES & BENCH" : "TEAM ROSTER"}</div>${d.roster[side].slice(0, 70).map(playerHTML).join("")}` : ""}</div>`;
  $("lineup-box").innerHTML = `<h3>STARTING LINEUP & ROSTER</h3><p class="muted" style="margin-bottom:10px">${safe(d.note || "")}</p>${d.available ? `<div class="lineup-cols">${col("home", e.home)}${col("away", e.away)}</div>` : ""}`;
  const leaders = d.leaders.map(l => `<div class="leader-line"><b>${safe(l.name)}</b><span>${safe(l.category)} · ${safe(l.value)}</span></div>`).join("");
  const ts = d.teamStats.length ? `<table class="stat-compare"><tr><td></td><td>${safe(e.home)}</td><td>${safe(e.away)}</td></tr>${d.teamStats.map(s => `<tr><td>${safe(s.label)}</td><td>${safe(s.home)}</td><td>${safe(s.away)}</td></tr>`).join("")}</table>` : "";
  $("gamestats-box").innerHTML = `<h3>GAME STATS</h3>${ts}${leaders ? `<div class="sub-head">STATISTICAL LEADERS</div>${leaders}` : ""}${!ts && !leaders ? `<p>Game and player stats appear here once the match starts, if the data provider publishes them.</p>` : ""}`;
}

/* ---------- picks ---------- */
const STATUS_TEXT = { pending: "Pending", won: "Won", lost: "Lost", void: "Refunded" };
function renderSlip() {
  const open = myPicks.filter(p => p.status === "pending");
  $("slip-empty").style.display = open.length ? "none" : "block";
  $("slip-empty").textContent = me ? "Open a match and add a pick. Picks are saved to your account straight away." : "Log in or sign up to make picks and get 1,000 free credits.";
  $("slip-items").innerHTML = open.slice(0, 5).map(p => `<div class="slip-item"><button class="remove-btn" data-cancel="${safe(p.id)}">CANCEL ×</button>${p.legs ? `<b>${safe(p.label)}</b>${p.legs.map(l => `<div class="leg"><small>${safe(l.match)}</small> ${safe(l.label)}</div>`).join("")}` : `${safe(p.match)}<strong>${safe(p.label)}</strong>`}Stake ${fmt(p.stake)} · pays ${p.odds}×</div>`).join("")
    + (open.length > 5 ? `<p class="muted small">+ ${open.length - 5} more in My Picks</p>` : "");
}
function picksSummaryHTML() {
  const settled = myPicks.filter(p => p.status === "won" || p.status === "lost"), won = settled.filter(p => p.status === "won");
  const net = settled.reduce((t, p) => t + (p.status === "won" ? p.payout - p.stake : -p.stake), 0), open = myPicks.filter(p => p.status === "pending");
  const by = {};
  myPicks.forEach(p => { const b = by[p.league] || (by[p.league] = { n: 0, w: 0, l: 0, net: 0 }); b.n++; if (p.status === "won") { b.w++; b.net += p.payout - p.stake; } if (p.status === "lost") { b.l++; b.net -= p.stake; } });
  let run = 0; const pts = [0]; [...settled].sort((a, b) => (a.settledAt || 0) - (b.settledAt || 0)).forEach(p => { run += p.status === "won" ? p.payout - p.stake : -p.stake; pts.push(run); });
  const stat = (l, v, c) => `<div class="stat-card"><span>${l}</span><strong class="${c || ""}">${v}</strong></div>`;
  return `<div class="stats stats4">${stat("OPEN PICKS", `${open.length} <small>${fmt(open.reduce((t, p) => t + p.stake, 0))} staked</small>`)}${stat("WIN RATE", settled.length ? Math.round(100 * won.length / settled.length) + "%" : "–")}
    ${stat("NET PROFIT", signed(net), net > 0 ? "up" : net < 0 ? "down" : "")}${stat("BIGGEST WIN", won.length ? "+" + fmt(Math.max(...won.map(p => p.payout - p.stake))) : "–")}</div>
    ${pts.length > 2 ? `<div class="panel profit-panel"><h3>PROFIT OVER TIME</h3>${sparkline(pts.map(v => Math.round(v)), true)}<p class="muted small">Running net profit across your ${settled.length} settled picks.</p></div>` : ""}
    ${Object.keys(by).length ? `<div class="panel"><h3>BY SPORT</h3><div class="table-wrap"><table class="stat-compare sport-table"><tr><td>Sport</td><td>Picks</td><td>Won</td><td>Lost</td><td>Net</td></tr>${Object.entries(by).sort((a, b) => b[1].n - a[1].n).map(([l, b]) => `<tr><td>${ICON[l] || "🎟️"} ${safe(l)}</td><td>${b.n}</td><td>${b.w}</td><td>${b.l}</td><td class="${b.net > 0 ? "up" : b.net < 0 ? "down" : ""}">${signed(Math.round(b.net))}</td></tr>`).join("")}</table></div></div>` : ""}`;
}
function renderPredictions() {
  document.querySelectorAll("#picks-tabs .filter-btn").forEach(b => b.classList.toggle("active", b.dataset.pfilter === pickFilter));
  if (!me) { $("picks-summary").innerHTML = ""; $("my-predictions").innerHTML = `<div class="empty-state"><h2>Log in to see your picks</h2><p>Your picks are saved to your account.</p></div>`; return; }
  $("picks-summary").innerHTML = myPicks.length ? picksSummaryHTML() : "";
  if (!myPicks.length) { $("my-predictions").innerHTML = `<div class="empty-state"><h2>No picks yet</h2><p>Open a match to make your first pick.</p></div>`; return; }
  const shown = myPicks.filter(p => pickFilter === "all" || (pickFilter === "combo" ? !!p.legs : p.status === pickFilter));
  if (!shown.length) { $("my-predictions").innerHTML = `<div class="empty-state">No picks in this view.</div>`; return; }
  $("my-predictions").innerHTML = shown.map(p => `<div class="prediction-row"><div class="prediction-head"><span class="tag">${ICON[p.league] || "🎟️"} ${safe(p.league)} · ${new Date(p.createdAt).toLocaleDateString()}</span><strong class="res-${p.status}">${STATUS_TEXT[p.status] || p.status}</strong></div>
    ${p.legs ? `<h3>${safe(p.label)}</h3>${p.legs.map(l => `<p class="leg"><span class="res-${l.status === "won" ? "won" : l.status === "lost" ? "lost" : "pending"}">${l.status === "won" ? "✓" : l.status === "lost" ? "✗" : l.status === "void" ? "–" : "•"}</span> ${safe(l.match)}: ${safe(l.label)} <small>(${l.odds}×)</small></p>`).join("")}` : `<h3>${safe(p.match)}</h3><p>${safe(p.label)}</p>`}
    <div class="meta"><span>Stake ${fmt(p.stake)}</span><span>Pays ${p.odds}×</span>${p.pct != null ? `<span>Chance when picked ${p.pct}%</span>` : ""}<span>${p.status === "won" ? `Won ${fmt(p.payout)} credits` : p.status === "lost" ? "Lost stake" : p.status === "void" ? "Stake refunded" : `Potential return ${fmt(p.stake * p.odds)}`}</span></div></div>`).join("");
}
async function cancelPick(id) {
  try { const d = await api(`/api/picks/${encodeURIComponent(id)}`, { method: "DELETE" }); me = d.user; myPicks = myPicks.filter(p => p.id !== id); renderAll(); toast("Pick cancelled and stake refunded."); }
  catch (e) { toast(e.message, "bad"); }
}

/* ---------- leaderboard, profiles and leagues ---------- */
const nameLink = n => `<button class="link-btn user-link" data-profile="${safe(n)}">${safe(n)}</button>`;
const titleBadge = r => r.titles ? ` <span class="title-badge" title="Weekly and monthly titles won">★ ${r.titles}</span>` : "";
const signed = n => `${n >= 0 ? "+" : "−"}${fmt(Math.abs(n))}`;
const boardRow = r => `<div class="board-row${me && r.username === me.username ? " you" : ""}"><span class="rk">${String(r.rank).padStart(2, "0")}</span><span>${nameLink(r.username)}${titleBadge(r)}<div class="sub">${r.picks} picks · ${r.won} won</div></span><span class="sub sub-col">${fmt(r.credits)} free</span><strong>${fmt(r.total)}</strong></div>`;
const periodRow = (r, extra) => `<div class="board-row${me && r.username === me.username ? " you" : ""}"><span class="rk">${String(r.rank).padStart(2, "0")}</span><span>${nameLink(r.username)}${titleBadge(r)}<div class="sub">${r.settled} settled · ${r.won} won</div></span><span class="sub sub-col">${extra || ""}</span><strong class="${r.net > 0 ? "up" : r.net < 0 ? "down" : ""}">${signed(r.net)}</strong></div>`;
async function loadBoard() {
  document.querySelectorAll("#board-tabs .filter-btn").forEach(b => b.classList.toggle("active", b.dataset.period === boardPeriod));
  try {
    const d = await api(`/api/leaderboard?period=${boardPeriod}`);
    $("champions").innerHTML = d.champions && d.champions.length ? `<div class="panel champ-panel"><h3>RECENT CHAMPIONS</h3>${d.champions.map(c => `<span class="champ">★ ${c.kind === "week" ? "Week" : "Month"} ${safe(c.key)}: ${nameLink(c.username)} <small>${signed(c.net)}</small></span>`).join("")}</div>` : "";
    if (d.period === "xp" || d.period === "accuracy") {
      const xr = r => `<div class="board-row${me && r.username === me.username ? " you" : ""}"><span class="rk">${String(r.rank).padStart(2, "0")}</span><span>${nameLink(r.username)}${titleBadge(r)}<div class="sub">Level ${r.level} · ${safe(r.title)}</div></span><span class="sub sub-col">${r.won}/${r.settled} won</span><strong>${d.period === "xp" ? fmt(r.xp) + " XP" : r.winRate + "%"}</strong></div>`;
      $("board-rows").innerHTML = d.top.length ? d.top.map(xr).join("") : `<div class="empty-state">${d.period === "accuracy" ? "Players need at least 10 settled picks to appear here." : "No players yet."}</div>`;
      $("board-meta").textContent = `${d.period === "xp" ? "Ranked by total XP" : "Ranked by win rate (10+ settled picks)"} · ${d.players} players${d.me ? ` · You are #${d.me.rank}` : ""}`;
    } else if (d.period === "all") {
      $("board-rows").innerHTML = d.top.length ? d.top.map(boardRow).join("") : `<div class="empty-state">No players yet. Be the first to sign up.</div>`;
      $("board-meta").textContent = `${d.players} players${d.me ? ` · You are ranked #${d.me.rank} with ${fmt(d.me.total)} credits` : ""} · updated ${new Date(d.updated).toLocaleTimeString()}`;
    } else {
      $("board-rows").innerHTML = d.top.length ? d.top.map(r => periodRow(r)).join("") : `<div class="empty-state">No settled picks yet this ${d.period}. Win some picks to take the lead.</div>`;
      $("board-meta").textContent = `${d.period === "week" ? "Week starting" : "Month"} ${d.key} · ranked by net profit from settled picks (bonuses not counted) · ${d.players} players with settled picks${d.me ? ` · You are #${d.me.rank} (${signed(d.me.net)})` : ""}`;
    }
  } catch (e) { $("board-meta").textContent = e.message; }
}

async function openProfile(name) {
  $("profile-body").innerHTML = `<p class="muted">Loading…</p>`; openModal("profile-modal");
  try {
    const d = await api(`/api/profile/${encodeURIComponent(name)}`), s = d.stats;
    const stat = (l, v) => `<div class="stat-card"><span>${l}</span><strong>${v}</strong></div>`;
    $("profile-body").innerHTML = `<h2>${safe(d.username)}${titleBadge({ titles: d.titles })}</h2>
      <p class="muted">Level ${d.level} ${safe(d.title)} · ${fmt(d.xp)} XP · Rank #${d.rank} · ${fmt(d.total)} credits · joined ${new Date(d.joined).toLocaleDateString()}${d.streak > 1 ? ` · 🔥 ${d.streak}-day streak` : ""}</p>
      <div class="estimate-track xp-track"><i style="width:${Math.round(100 * d.levelXp / d.levelNeed)}%"></i></div><p class="muted small">${fmt(d.levelXp)}/${fmt(d.levelNeed)} XP to level ${d.level + 1}</p>
      <div class="stats profile-stats">${stat("PICKS", s.picks)}${stat("WON", s.won)}${stat("WIN RATE", s.winRate == null ? "–" : s.winRate + "%")}${stat("NET PROFIT", signed(s.net))}${stat("BEST WIN RUN", s.bestWinStreak)}${stat("COMBOS", s.combos)}</div>
      ${s.favourite ? `<p class="muted">Favourite sport: ${ICON[s.favourite] || ""} ${safe(s.favourite)} · has picked ${s.sportsCount} different sports</p>` : ""}
      ${s.bySport && s.bySport.length ? `<h3 class="section-title">RECORD BY SPORT</h3><table class="stat-compare sport-table"><tr><td>Sport</td><td>Picks</td><td>W-L</td><td>Net</td></tr>${s.bySport.map(b => `<tr><td>${ICON[b.league] || ""} ${safe(b.league)}</td><td>${b.picks}</td><td>${b.won}-${b.lost}</td><td class="${b.net > 0 ? "up" : b.net < 0 ? "down" : ""}">${signed(Math.round(b.net))}</td></tr>`).join("")}</table>` : ""}
      <h3 class="section-title">BADGES</h3><div class="badge-row">${d.badges.length ? d.badges.map(b => `<span class="badge earned">${safe(b.name)}</span>`).join("") : `<span class="muted">No badges yet.</span>`}</div>
      <h3 class="section-title">RECENT RESULTS</h3>${d.recent.length ? d.recent.map(p => `<div class="fp"><span class="res-${p.status}">${p.status === "won" ? "WON" : p.status === "lost" ? "LOST" : "VOID"}</span> ${safe(p.label)} <small>${safe(p.match)} · ${p.odds}×</small></div>`).join("") : `<p class="muted">No settled picks yet.</p>`}`;
  } catch (e) { $("profile-body").innerHTML = `<p class="auth-error">${safe(e.message)}</p>`; }
}

async function loadRewards() {
  $("rewards-guest").hidden = !!me;
  if (!me) { $("rewards-main").innerHTML = ""; return; }
  try {
    const d = await api("/api/challenges"); challenges = d;
    const nextT = d.levels.find(l => l.level > d.level);
    $("rewards-main").innerHTML = `<div class="panel level-panel"><div class="section-head"><h2>LEVEL ${d.level} · ${safe(d.title.toUpperCase())}</h2><span class="muted">${fmt(d.xp)} XP</span></div>
        <div class="estimate-track xp-track big"><i style="width:${Math.round(100 * d.levelXp / d.levelNeed)}%"></i></div>
        <p class="muted small">${fmt(d.levelNeed - d.levelXp)} XP to level ${d.level + 1} (+${25 * (d.level + 1)} credits).${nextT ? ` Next title: ${safe(nextT.title)} at level ${nextT.level}.` : ""} Earn XP by picking (+10), combos (+15), winning (+20 or more), daily logins (+15), challenges (+30) and badges (+50).</p>
        <div class="title-row">${d.levels.map(l => `<span class="badge${d.level >= l.level ? " earned" : ""}">LV ${l.level} ${safe(l.title)}</span>`).join("")}</div></div>
      <div class="section-head"><h2>DAILY CHALLENGES</h2><span class="muted">${safe(d.day)} · new ones every day${d.sweep ? " · sweep bonus earned ✓" : " · finish all 3 for +50"}</span></div>
      <div class="goal-grid">${d.daily.map(g => `<div class="panel">${goalHTML(g)}</div>`).join("")}</div>
      <div class="stats">
        <div class="stat-card"><span>LOGIN STREAK</span><strong>🔥 ${d.streak}</strong></div>
        <div class="stat-card"><span>NEXT DAILY BONUS</span><strong>+${fmt(d.nextBonus)}</strong></div>
        <div class="stat-card"><span>BADGES</span><strong>${d.badges.filter(b => b.earnedAt).length}/${d.badges.length}</strong></div></div>
      <p class="muted small">Your bonus goes up each day you log in, up to a daily maximum. Miss a day and the streak starts again.</p>
      <div class="section-head"><h2>WEEKLY CHALLENGES</h2><span class="muted">Week of ${safe(d.week)}</span></div>
      <div class="goal-grid">${d.goals.map(g => `<div class="panel goal${g.done ? " done" : ""}"><h3>${safe(g.name)}</h3><div class="estimate-track"><i style="width:${Math.round(100 * g.progress / g.target)}%"></i></div><p class="muted small">${g.progress}/${g.target} · ${g.done ? "Completed" : "Reward"} ${g.done ? "" : "+" + g.reward + " credits"}</p></div>`).join("")}</div>
      <div class="section-head"><h2>BADGES</h2></div>
      <div class="goal-grid">${d.badges.map(b => `<div class="panel goal${b.earnedAt ? " done" : ""}"><h3>${b.earnedAt ? "✓ " : ""}${safe(b.name)}</h3><p class="muted small">${safe(b.desc)} · +${b.reward} credits${b.earnedAt ? ` · earned ${new Date(b.earnedAt).toLocaleDateString()}` : ""}</p></div>`).join("")}</div>
      ${d.activity.length ? `<div class="section-head"><h2>RECENT ACTIVITY</h2></div><div class="panel">${d.activity.map(a => `<div class="fp">${safe(a.text)}</div>`).join("")}</div>` : ""}`;
  } catch (e) { $("rewards-main").innerHTML = `<div class="empty-state">${safe(e.message)}</div>`; }
}

async function loadLeagues() {
  $("leagues-guest").hidden = !!me; $("leagues-main").hidden = !me;
  if (!me) return;
  try {
    myLeagues = (await api("/api/leagues")).leagues;
    $("league-list").innerHTML = myLeagues.map(l => `<button class="league-chip${l.id === activeLeagueId ? " active" : ""}" data-league="${safe(l.id)}">${safe(l.name)}<small>${l.members} ${l.members === 1 ? "player" : "players"} · code ${safe(l.code)}</small></button>`).join("") || `<p class="muted">You are not in a league yet. Create one or join with a code.</p>`;
    if (activeLeagueId && myLeagues.some(l => l.id === activeLeagueId)) loadLeagueTable(activeLeagueId); else { activeLeagueId = null; leagueShell = ""; $("league-table").hidden = true; }
  } catch (e) { $("league-message").textContent = e.message; }
}
const pickLine = p => `<div class="fp"><b>${nameLink(p.username)}</b> <span class="res-${p.status}">${p.status === "won" ? "WON" : p.status === "lost" ? "LOST" : "LIVE"}</span> ${p.legs ? `${safe(p.label)}: ` + p.legs.map(l => safe(l.label)).join(" + ") : `${safe(p.label)} <small>${safe(p.match)}</small>`} <small>· ${fmt(p.stake)} at ${p.odds}×</small></div>`;
async function loadLeagueTable(id) {
  activeLeagueId = id;
  try {
    const [d, ms, pk] = await Promise.all([api(`/api/leagues/${encodeURIComponent(id)}?period=${leaguePeriod}`), api(`/api/leagues/${encodeURIComponent(id)}/messages`), api(`/api/leagues/${encodeURIComponent(id)}/picks`)]);
    if (activeLeagueId !== id) return;
    document.querySelectorAll(".league-chip").forEach(b => b.classList.toggle("active", b.dataset.league === id));
    $("league-table").hidden = false;
    const owner = d.league.isOwner, key = id + (owner ? ":o" : "");
    if (leagueShell !== key || !$("lt-rows")) {
      leagueShell = key;
      $("league-table").innerHTML = `<div class="section-head"><h2 id="lt-name"></h2><span>Invite code <span class="code-badge">${safe(d.league.code)}</span></span></div>
        <div class="filters" id="lt-tabs"><button class="filter-btn" data-lperiod="week">This week</button><button class="filter-btn" data-lperiod="month">This month</button><button class="filter-btn" data-lperiod="all">All time</button></div>
        <div id="lt-rows"></div><p class="muted small" id="lt-note"></p>
        ${owner ? `<div class="owner-tools"><h3>OWNER TOOLS</h3><div class="chat-form"><input id="rename-input" maxlength="30" aria-label="New league name" placeholder="New league name"><button class="secondary-btn" data-rename="${safe(id)}">RENAME</button></div><p class="muted small">Use REMOVE next to a player in the table to kick them.</p></div>` : ""}
        <div class="league-cols"><div><h3>FRIENDS' PICKS</h3><p class="muted small">A friend's pick appears once its match has started, so nobody can copy it.</p><div id="lt-picks" class="fp-list"></div></div>
        <div><h3>LEAGUE CHAT</h3><div id="lt-msgs" class="chat"></div><div class="chat-form"><input id="chat-input" maxlength="300" placeholder="Say something to your league" aria-label="Chat message"><button class="primary-btn" data-send="${safe(id)}">SEND</button></div></div></div>
        <div class="button-row" style="margin-top:14px"><button class="secondary-btn" data-leave="${safe(id)}">LEAVE LEAGUE</button></div>`;
    }
    $("lt-name").textContent = d.league.name;
    document.querySelectorAll("#lt-tabs .filter-btn").forEach(b => b.classList.toggle("active", b.dataset.lperiod === leaguePeriod));
    const kick = r => owner && me && r.username !== me.username ? `<button class="remove-btn" data-kick="${safe(r.username)}">REMOVE</button>` : "";
    $("lt-rows").innerHTML = d.table.map(r => (d.period === "all" ? boardRow(r) : periodRow(r)).replace(/<\/div>$/, kick(r) + "</div>")).join("");
    $("lt-note").textContent = d.period === "all" ? "Ranked by total credits. Share the code with friends so they can join." : `Ranked by net profit from picks settled in this ${d.period}${d.periodKey ? " (" + d.periodKey + ")" : ""}.`;
    $("lt-picks").innerHTML = pk.picks.length ? pk.picks.map(pickLine).join("") : `<p class="muted small">Nothing to show yet.</p>`;
    const box = $("lt-msgs"), atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = ms.messages.length ? ms.messages.map(m => `<div class="msg${m.you ? " mine" : ""}"><b>${safe(m.username)}</b> <small>${new Date(m.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</small><div>${safe(m.text)}</div></div>`).join("") : `<p class="muted small">No messages yet. Say hello!</p>`;
    if (atBottom) box.scrollTop = box.scrollHeight;
  } catch (e) { $("league-message").textContent = e.message; }
}
async function leagueAction(path, body, okMsg) {
  $("league-message").textContent = "";
  try { const d = await api(path, { method: "POST", body }); if (okMsg) $("league-message").textContent = okMsg; return d; }
  catch (e) { $("league-message").textContent = e.message; }
}

/* ---------- account settings ---------- */
function renderAccountPanel() {
  const el = $("account-panel");
  if (!me) { el.innerHTML = `<p class="muted">Log in to manage your password, email and recovery code.</p>`; return; }
  if (el.dataset.user === me.username && el.querySelector("input")) return; // keep what the player is typing
  el.dataset.user = me.username;
  el.innerHTML = `<p class="muted small">Signed in as <b>${safe(me.username)}</b>. ${hasEmail ? "An email address is saved for password resets." : "No email saved, so only a recovery code can reset your password."}</p>
    <div class="acc-grid">
      <div><h3>CHANGE PASSWORD</h3><label for="acc-cur">Current password</label><input id="acc-cur" type="password" autocomplete="current-password"><label for="acc-new">New password (8+ characters)</label><input id="acc-new" type="password" autocomplete="new-password"><button class="secondary-btn" data-acc="pw">CHANGE PASSWORD</button></div>
      <div><h3>EMAIL FOR RESETS</h3><label for="acc-email">Email address (leave empty to remove)</label><input id="acc-email" type="email" autocomplete="email"><label for="acc-email-pass">Password</label><input id="acc-email-pass" type="password" autocomplete="current-password"><button class="secondary-btn" data-acc="email">SAVE EMAIL</button></div>
      <div><h3>NEW RECOVERY CODE</h3><p class="muted small">Makes a fresh one-time code and cancels the old one.</p><label for="acc-rec-pass">Password</label><input id="acc-rec-pass" type="password" autocomplete="current-password"><button class="secondary-btn" data-acc="recovery">MAKE NEW CODE</button></div>
    </div><p id="acc-msg" class="muted small" role="status"></p>`;
}
async function accountAction(kind) {
  const msg = $("acc-msg"); msg.textContent = "";
  try {
    if (kind === "pw") { await api("/api/account/password", { method: "POST", body: { current: $("acc-cur").value, password: $("acc-new").value } }); $("acc-cur").value = $("acc-new").value = ""; msg.textContent = "Password changed. Your other devices were signed out."; }
    if (kind === "email") { const d = await api("/api/account/email", { method: "POST", body: { email: $("acc-email").value, password: $("acc-email-pass").value } }); hasEmail = d.hasEmail; $("acc-email-pass").value = ""; msg.textContent = d.hasEmail ? "Email saved." : "Email removed."; }
    if (kind === "recovery") { const d = await api("/api/account/recovery", { method: "POST", body: { password: $("acc-rec-pass").value } }); $("acc-rec-pass").value = ""; showRecoveryCode(d.recoveryCode); msg.textContent = "New recovery code created. The old one no longer works."; }
  } catch (e) { msg.textContent = e.message; }
}

/* ---------- team market ---------- */
const MARKET_LEAGUES = ["NFL", "AFL", "NBA", "NBL", "College Basketball", "NHL", "MLB", "NRL", "Rugby Union", "Cricket", "Premier League", "Champions League", "La Liga", "A-League", "College Football"];
function sparkline(hist, wide) {
  if (!hist || hist.length < 2) return `<svg class="spark" viewBox="0 0 130 36"></svg>`;
  if (wide) { const min = Math.min(0, ...hist), max = Math.max(0, ...hist), span = Math.max(10, max - min), X = i => (i * 600 / (hist.length - 1)).toFixed(1), Y = v => (95 - ((v - min) / span) * 90).toFixed(1);
    return `<svg class="spark wide" viewBox="0 0 600 100" preserveAspectRatio="none" role="img" aria-label="Profit over time"><line x1="0" x2="600" y1="${Y(0)}" y2="${Y(0)}" stroke="#26343b" stroke-dasharray="4 4"/><polyline points="${hist.map((v, i) => `${X(i)},${Y(v)}`).join(" ")}" fill="none" stroke="${hist[hist.length - 1] >= 0 ? "#00e676" : "#ff8a80"}" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>`; }
  const min = Math.min(...hist), max = Math.max(...hist), span = Math.max(8, max - min);
  const pts = hist.map((v, i) => `${(i * 130 / (hist.length - 1)).toFixed(1)},${(33 - ((v - min) / span) * 30).toFixed(1)}`).join(" ");
  return `<svg class="spark" viewBox="0 0 130 36" role="img" aria-label="Rating history"><polyline points="${pts}" fill="none" stroke="${hist[hist.length - 1] >= hist[0] ? "#00e676" : "#ff8a80"}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
function teamCard(r, logos) {
  const arrow = r.change > 0 ? `<span class="up">▲ ${r.change}</span>` : r.change < 0 ? `<span class="down">▼ ${Math.abs(r.change)}</span>` : `<span class="flat">– 0</span>`;
  const next = r.next ? `<div class="team-next"><span>Next: ${r.next.home ? "vs" : "at"} ${safe(r.next.opponent)} · ${displayDate(r.next.date)}</span><button class="secondary-btn" data-open="${safe(r.next.id)}">MATCH</button></div>` : "";
  if (!r.n) return `<div class="team-card"><div class="team-head">${logo(logos[r.name], r.name)}<div class="nm">${safe(r.name)}<small>No completed games loaded yet</small></div></div>${next}</div>`;
  return `<div class="team-card"><div class="team-head">${logo(logos[r.name], r.name)}<div class="nm">${safe(r.name)}<small>${r.n} games · last 5: ${safe(r.form)}</small></div>
    <div class="price"><strong>${r.rating}</strong>${arrow}</div></div>
    <div class="team-mid">${sparkline(r.history)}<span class="muted small">${r.scored.toFixed(1)} for · ${r.allowed.toFixed(1)} against</span></div>
    ${r.lowData ? `<p class="low-data">Needs at least 3 completed games before signals are shown.</p>` : `<div class="chips">${r.signals.map(s => `<span class="chip ${s.call.toLowerCase()}" title="${safe(s.note)}">${s.label} · ${s.call}</span>`).join("")}</div>`}${next}</div>`;
}
function renderMarket() {
  if (!marketLeague) marketLeague = MARKET_LEAGUES.find(l => events.some(e => e.league === l && e.status === "finished")) || "NFL";
  $("market-tabs").innerHTML = MARKET_LEAGUES.map(l => `<button class="filter-btn${l === marketLeague ? " active" : ""}" data-mleague="${l}">${l}</button>`).join("");
  const logos = {};
  events.forEach(e => { if (e.league !== marketLeague) return; if (e.homeLogo) logos[e.home] = e.homeLogo; if (e.awayLogo) logos[e.away] = e.awayLogo; });
  const q = $("market-search").value.trim().toLowerCase(), sort = $("market-sort").value;
  const val = { rating: r => r.rating, rising: r => r.change, falling: r => -r.change, attack: r => r.scored, defence: r => -r.allowed };
  const rows = M.teamMarket(events, marketLeague).filter(r => !q || r.name.toLowerCase().includes(q))
    .sort((a, b) => (a.rating == null) - (b.rating == null) || (a.rating == null ? a.name.localeCompare(b.name) : (val[sort](b) - val[sort](a) || b.rating - a.rating)));
  $("market-grid").innerHTML = rows.length ? rows.slice(0, 80).map(r => teamCard(r, logos)).join("") + (rows.length > 80 ? `<div class="empty-state">Showing the top 80 teams. Use search to find others.</div>` : "")
    : `<div class="empty-state">No teams to show for ${safe(marketLeague)} yet. Ratings appear once fixtures and completed games are loaded.</div>`;
}
function renderMarketIfVisible() { if ($("market").classList.contains("active")) renderMarket(); }

/* ---------- standings ---------- */
function renderStandings() {
  const have = new Set(events.map(e => e.league)), tabs = LEAGUE_FILTERS.filter(l => have.has(l) && l !== "Boxing");
  if (!standingsLeague || !tabs.includes(standingsLeague)) standingsLeague = tabs.find(l => events.some(e => e.league === l && (e.status === "finished"))) || tabs[0];
  $("standings-tabs").innerHTML = tabs.map(l => `<button class="filter-btn${l === standingsLeague ? " active" : ""}" data-stab="${safe(l)}">${ICON[l]} ${safe(l)}</button>`).join("");
  const L = standingsLeague, el = $("standings-body");
  if (!L) { el.innerHTML = `<div class="empty-state">No data loaded yet.</div>`; return; }
  if (L === "Formula 1" || L === "NASCAR") {
    const rows = M.driverStandings(events, L), races = events.filter(e => e.league === L && e.kind === "race");
    const done = races.filter(r => r.results && r.results.length), next = races.filter(r => r.status !== "finished").sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    el.innerHTML = `<div class="stats">${[["RACES DONE", done.length], ["RACES LEFT", next.length], ["LEADER", rows[0] ? safe(rows[0].name) : "–"]].map(([a, b]) => `<div class="stat-card"><span>${a}</span><strong>${b}</strong></div>`).join("")}</div>
      <div class="panel"><h2>DRIVERS' CHAMPIONSHIP</h2><p class="muted small">Points use the F1 scale (25-18-15-12-10-8-6-4-2-1) on every race loaded this season, so NASCAR totals differ from the official ones.</p>
      <div class="table-wrap"><table class="stat-compare standings-table"><tr><td>#</td><td>Driver</td><td>Pts</td><td>Wins</td><td>Podiums</td><td>Races</td></tr>${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${safe(r.name)} <small class="muted">${safe(r.country || "")}</small></td><td>${r.pts}</td><td>${r.wins}</td><td>${r.podiums}</td><td>${r.races}</td></tr>`).join("")}</table></div></div>
      <div class="section-head"><h2>CALENDAR</h2></div><div class="panel">${races.map(r => `<div class="fp"><button class="link-btn" data-open="${safe(r.id)}">${safe(r.home)}</button> <small>${displayDate(r.date)} · ${safe(r.venue)}${r.results && r.results[0] ? ` · 🏆 ${safe(r.results[0].name)}` : ""}</small></div>`).join("")}</div>`;
    return;
  }
  if (L === "UFC") {
    const f = {}, bouts = events.filter(e => e.league === "UFC" && e.status === "finished" && e.homeScore != null).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    bouts.forEach(b => [[b.home, b.homeScore, b.homeRecord, b.homeCountry], [b.away, b.awayScore, b.awayRecord, b.awayCountry]].forEach(([n, w, rec, c]) => {
      const x = f[n] || (f[n] = { name: n, w: 0, l: 0, ko: 0, sub: 0, dec: 0, rec, country: c, wc: b.weightClass, last: "" }); x.rec = rec || x.rec; x.wc = b.weightClass;
      if (w) { x.w++; if (b.method) x[b.method.toLowerCase()]++; x.last = "W"; } else { x.l++; x.last = "L"; } }));
    const groups = {}; Object.values(f).forEach(x => (groups[x.wc] = groups[x.wc] || []).push(x));
    const methods = { KO: 0, SUB: 0, DEC: 0 }; bouts.forEach(b => { if (b.method) methods[b.method]++; });
    const tot = methods.KO + methods.SUB + methods.DEC || 1, cards = new Set(events.filter(e => e.league === "UFC" && e.status !== "finished").map(e => e.card));
    el.innerHTML = `<div class="stats stats4">${[["FIGHTS LOADED", bouts.length], ["KO/TKO", Math.round(100 * methods.KO / tot) + "%"], ["SUBMISSIONS", Math.round(100 * methods.SUB / tot) + "%"], ["DECISIONS", Math.round(100 * methods.DEC / tot) + "%"]].map(([a, b]) => `<div class="stat-card"><span>${a}</span><strong>${b}</strong></div>`).join("")}</div>
      <p class="muted small">Built from the UFC results loaded (about the last 10 weeks). Pro records come from ESPN. Upcoming cards: ${[...cards].map(safe).join(" · ") || "none listed"}.</p>
      ${Object.entries(groups).sort((a, b) => b[1].length - a[1].length).map(([wc, list]) => `<div class="panel ufc-div"><h2>${safe(wc.toUpperCase())}</h2><div class="table-wrap"><table class="stat-compare standings-table"><tr><td>Fighter</td><td>Pro record</td><td>Recent W-L</td><td>KO</td><td>SUB</td><td>DEC</td><td>Last</td></tr>
        ${list.sort((a, b) => b.w - a.w || a.l - b.l).map(x => `<tr><td>${safe(x.name)} <small class="muted">${safe(x.country || "")}</small></td><td>${x.rec ? `${x.rec.wins}-${x.rec.losses}-${x.rec.draws}` : "–"}</td><td>${x.w}-${x.l}</td><td>${x.ko}</td><td>${x.sub}</td><td>${x.dec}</td><td><span class="form-dots"><i class="${x.last}">${x.last}</i></span></td></tr>`).join("")}</table></div></div>`).join("") || `<div class="empty-state">No finished UFC fights loaded.</div>`}`;
    return;
  }
  const rows = M.standings(events, L), soccer = M.CFG[L] && M.CFG[L].soccer, fin = events.filter(e => e.league === L && e.status === "finished" && e.homeScore != null);
  const avg = fin.length ? (fin.reduce((t, g) => t + g.homeScore + g.awayScore, 0) / fin.length).toFixed(1) : "–", homeW = fin.length ? Math.round(100 * fin.filter(g => g.homeScore > g.awayScore).length / fin.length) + "%" : "–";
  const big = [...fin].sort((a, b) => Math.abs(b.homeScore - b.awayScore) - Math.abs(a.homeScore - a.awayScore))[0];
  const high = [...rows].sort((a, b) => b.pf / (b.p || 1) - a.pf / (a.p || 1))[0], tight = [...rows].sort((a, b) => a.pa / (a.p || 1) - b.pa / (b.p || 1))[0];
  el.innerHTML = rows.length ? `<div class="stats stats4">${[["GAMES LOADED", fin.length], ["AVG TOTAL SCORE", avg], ["HOME WIN RATE", homeW], ["TEAMS", rows.length]].map(([a, b]) => `<div class="stat-card"><span>${a}</span><strong>${b}</strong></div>`).join("")}</div>
    <div class="panel"><h2>${safe(L.toUpperCase())} TABLE</h2><p class="muted small">Built from the completed games the server has loaded for this season (3 points for a win, 1 for a draw), so it can differ from the official ladder.</p>
    <div class="table-wrap"><table class="stat-compare standings-table"><tr><td>#</td><td>Team</td><td>P</td><td>W</td>${soccer ? "<td>D</td>" : ""}<td>L</td><td>For</td><td>Agst</td><td>Diff</td><td>${soccer ? "Pts" : "Win %"}</td><td>Form</td></tr>
      ${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${safe(r.team)}</td><td>${r.p}</td><td>${r.w}</td>${soccer ? `<td>${r.d}</td>` : ""}<td>${r.l}</td><td>${r.pf}</td><td>${r.pa}</td><td class="${r.diff > 0 ? "up" : r.diff < 0 ? "down" : ""}">${r.diff > 0 ? "+" : ""}${r.diff}</td><td>${soccer ? r.pts : Math.round(100 * r.pct) + "%"}</td><td><span class="form-dots">${r.form.map(x => `<i class="${x}">${x}</i>`).join("")}</span></td></tr>`).join("")}</table></div></div>
    <div class="howto-grid">${high ? `<div class="panel"><h3>BEST ATTACK</h3><p>${safe(high.team)} · ${(high.pf / high.p).toFixed(1)} per game</p></div>` : ""}${tight ? `<div class="panel"><h3>BEST DEFENCE</h3><p>${safe(tight.team)} · ${(tight.pa / tight.p).toFixed(1)} conceded per game</p></div>` : ""}
      ${big ? `<div class="panel"><h3>BIGGEST WIN</h3><p>${safe(big.home)} ${big.homeScore}–${big.awayScore} ${safe(big.away)}</p></div>` : ""}</div>`
    : `<div class="empty-state">No completed ${safe(L)} games are loaded yet (the season may not have started). Upcoming fixtures are on the Matches page.</div>`;
}

/* ---------- navigation and wiring ---------- */
function renderAll() { if ($("standings").classList.contains("active")) renderStandings(); renderAccount(); renderEvents(); renderSlip(); renderCombo(); renderPredictions(); renderLeaguesIfVisible(); renderMarketIfVisible(); if ($("rewards").classList.contains("active")) loadRewards(); if ($("settings").classList.contains("active")) renderAccountPanel(); }
function renderLeaguesIfVisible() { if ($("leagues").classList.contains("active")) loadLeagues(); }
function showPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === name));
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  if (name === "leaderboard") loadBoard();
  if (name === "leagues") loadLeagues();
  if (name === "market") renderMarket();
  if (name === "standings") renderStandings();
  if (name === "rewards") loadRewards();
  if (name === "settings") { loadStorage(); renderAccountPanel(); }
  window.scrollTo(0, 0);
  if (name === "predictions") refreshMe().then(() => { renderAccount(); renderPredictions(); renderSlip(); });
}
document.addEventListener("click", async ev => {
  const t = ev.target, q = s => t.closest(s);
  let el;
  if ((el = q("[data-profile]"))) return openProfile(el.dataset.profile);
  if ((el = q("[data-auth]"))) return openAuth(el.dataset.auth);
  if (t.id === "auth-forgot") return openAuth(authForgotTarget);
  if (t.id === "add-combo") return addToCombo();
  if (t.id === "combo-place") return placeCombo();
  if (t.id === "combo-clear") { comboLegs = []; return renderCombo(); }
  if ((el = q("[data-uncombo]"))) { comboLegs = comboLegs.filter(l => l.eventId !== el.dataset.uncombo); return renderCombo(); }
  if ((el = q("[data-period]"))) { boardPeriod = el.dataset.period; return loadBoard(); }
  if ((el = q("[data-lperiod]"))) { leaguePeriod = el.dataset.lperiod; return loadLeagueTable(activeLeagueId); }
  if ((el = q("[data-kick]"))) { if (await leagueAction(`/api/leagues/${encodeURIComponent(activeLeagueId)}/kick`, { username: el.dataset.kick }, `${el.dataset.kick} was removed.`)) loadLeagues(); return; }
  if ((el = q("[data-rename]"))) { if (await leagueAction(`/api/leagues/${encodeURIComponent(el.dataset.rename)}/rename`, { name: $("rename-input").value }, "League renamed.")) { $("rename-input").value = ""; loadLeagues(); } return; }
  if ((el = q("[data-send]"))) { const inp = $("chat-input"), text = inp.value.trim(); if (!text) return; inp.value = ""; await leagueAction(`/api/leagues/${encodeURIComponent(el.dataset.send)}/messages`, { text }); return loadLeagueTable(activeLeagueId); }
  if ((el = q("[data-acc]"))) return accountAction(el.dataset.acc);
  if (t.id === "code-done") return closeModal("code-modal");
  if (t.id === "code-copy") { try { await navigator.clipboard.writeText($("recovery-code").textContent); t.textContent = "COPIED"; } catch { t.textContent = "SELECT & COPY MANUALLY"; } return; }
  if (t.id === "logout-btn") return logout();
  if (t.id === "hero-signup") return openAuth("register");
  if ((el = q("[data-page]"))) return showPage(el.dataset.page);
  if ((el = q("[data-go]"))) return showPage(el.dataset.go);
  if ((el = q("[data-filter]"))) { currentFilter = el.dataset.filter; return renderEvents(); }
  if ((el = q("[data-sportgo]"))) { currentFilter = el.dataset.sportgo; showPage("sports"); return renderEvents(); }
  if ((el = q("[data-stab]"))) { standingsLeague = el.dataset.stab; return renderStandings(); }
  if ((el = q("[data-pfilter]"))) { pickFilter = el.dataset.pfilter; return renderPredictions(); }
  if ((el = q("[data-stake]"))) { $("pick-stake").value = el.dataset.stake; return updatePreview(); }
  if ((el = q("[data-mleague]"))) { marketLeague = el.dataset.mleague; return renderMarket(); }
  if ((el = q("[data-open]"))) return openMatch(el.dataset.open);
  if ((el = q("[data-cancel]"))) return cancelPick(el.dataset.cancel);
  if ((el = q("[data-league]"))) return loadLeagueTable(el.dataset.league);
  if ((el = q("[data-leave]"))) { await leagueAction(`/api/leagues/${encodeURIComponent(el.dataset.leave)}/leave`, {}, "You left the league."); activeLeagueId = null; return loadLeagues(); }
  if (t.id === "add-prediction") return placePick();
  if ((el = q("[data-event]")) && !q("button")) return openMatch(el.dataset.event);
});
document.addEventListener("change", ev => { if (ev.target.id === "status-filter" || ev.target.id === "match-sort") return renderEvents(); if (ev.target.id === "market-sort") renderMarket(); else if (ev.target.id === "prediction-type") renderPredictionFields(); else if (ev.target.closest("#prediction-fields,#pick-stake")) updatePreview(); });
document.addEventListener("input", ev => { if (ev.target.id === "market-search") return renderMarket(); if (ev.target.id === "match-search") return renderEvents(); if (ev.target.closest("#prediction-fields") || ev.target.id === "pick-stake") updatePreview(); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") ["match-modal", "auth-modal", "profile-modal"].forEach(closeModal); if (ev.key === "Enter" && ev.target.closest("#auth-modal")) submitAuth(); if (ev.key === "Enter" && ev.target.id === "chat-input") { const b = document.querySelector("[data-send]"); if (b) b.click(); } });
$("close-profile").addEventListener("click", () => closeModal("profile-modal"));
$("profile-modal").addEventListener("click", e => { if (e.target.id === "profile-modal") closeModal("profile-modal"); });
$("combo-stake").addEventListener("input", renderCombo);
$("close-modal").addEventListener("click", () => closeModal("match-modal"));
$("close-auth").addEventListener("click", () => closeModal("auth-modal"));
$("match-modal").addEventListener("click", e => { if (e.target.id === "match-modal") closeModal("match-modal"); });
$("auth-modal").addEventListener("click", e => { if (e.target.id === "auth-modal") closeModal("auth-modal"); });
$("auth-submit").addEventListener("click", submitAuth);
$("auth-switch").addEventListener("click", () => openAuth($("auth-switch").dataset.to || "login"));
$("refresh-now").addEventListener("click", refreshData);
$("league-create").addEventListener("click", async () => { const d = await leagueAction("/api/leagues", { name: $("league-name").value }, "League created. Share its code with friends."); if (d) { $("league-name").value = ""; activeLeagueId = d.league.id; loadLeagues(); } });
$("league-join").addEventListener("click", async () => { const d = await leagueAction("/api/leagues/join", { code: $("league-code").value }, "You joined the league."); if (d) { $("league-code").value = ""; activeLeagueId = d.league.id; loadLeagues(); } });

(async function init() {
  try { config = await api("/api/config"); if (config.limits) limits = config.limits; } catch { /* server offline */ }
  await refreshMe();
  renderAll();
  await refreshData();
  loadStorage();
  if (/^#reset=/.test(location.hash)) { resetToken = location.hash.slice(7); openAuth("reset"); }
  scheduleRefresh();
  setInterval(async () => { if (me) { await refreshMe(); renderAccount(); renderSlip(); renderCombo(); if ($("predictions").classList.contains("active")) renderPredictions(); } }, 30000);
  setInterval(() => {
    if ($("leaderboard").classList.contains("active")) loadBoard();
    if ($("leagues").classList.contains("active") && activeLeagueId) loadLeagueTable(activeLeagueId);
  }, BOARD_MS);
})();
