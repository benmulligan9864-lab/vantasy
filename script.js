/* VANTASY client.
   All sports data, accounts, picks, leaderboards and leagues come from the Vantasy server.
   Credits are virtual: no cash value, cannot be bought or withdrawn. */
const M = window.VantasyModel;
const REFRESH_MS = 60000, LIVE_REFRESH_MS = 20000, BOARD_MS = 15000;

let events = [], feeds = {}, limits = { min: 1, max: 250 };
let me = null, myPicks = [], myLeagues = [], activeLeagueId = null;
let comboLegs = [], boardPeriod = "week", leaguePeriod = "week", leagueShell = "", config = {}, hasEmail = false, playsTimer = null, refreshTimer = null;
const LEAGUE_FILTERS = ["AFL", "NFL", "NBA", "NHL", "Premier League", "A-League", "NRL", "Boxing", "College Football"];
const FEED_INFO = { AFL: "Squiggle public fixture and score feed. No API key needed.", NFL: "ESPN public scoreboard for fixtures, live status, scores and logos.", NBA: "ESPN public scoreboard for fixtures, live status, scores and logos.",
  NHL: "ESPN public scoreboard for fixtures, live status, scores and logos.", "Premier League": "ESPN public scoreboard for fixtures, scores and logos. Draws are a separate result.", "A-League": "ESPN public scoreboard for fixtures, scores and logos. Draws are a separate result.",
  NRL: "ESPN public scoreboard for fixtures, scores and logos.", Boxing: "Scheduled world-title bouts from Open Boxing. Boxing shows estimates only; picks are not open because the feed has no reliable results." };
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
    ? `<button class="link-btn user-link" data-profile="${safe(me.username)}">${safe(me.username)}</button>${me.streak > 1 ? `<span class="streak-pill" title="Daily login streak">🔥 ${me.streak}</span>` : ""}<button class="secondary-btn" id="logout-btn">LOG OUT</button>`
    : `<button class="secondary-btn" data-auth="login">LOG IN</button><button class="primary-btn" data-auth="register">SIGN UP · 1,000 CREDITS</button>`;
  $("hero-signup").hidden = !!me;
  updateStats();
}
function updateStats() {
  const credits = me ? fmt(me.credits) : "–";
  $("points").textContent = credits; $("home-points").textContent = credits;
  $("home-picks").textContent = myPicks.length;
  $("home-correct").textContent = myPicks.filter(p => p.status === "won").length;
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
  me = null; myPicks = []; myLeagues = []; activeLeagueId = null; comboLegs = []; renderAll();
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
    (d.notifications || []).forEach(n => toast(n, /won|unlocked|complete|champion/i.test(n) ? "good" : ""));
    if (was && !me) toast("You were signed out because the server no longer has your session. Please log in again.", "bad");
    await loadAccountData();
    if (d.notifications && d.notifications.length) { renderAccount(); renderSlip(); renderPredictions(); }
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

function cardHTML(e) {
  const score = e.status === "upcoming" ? "VS" : `${e.homeScore ?? "–"} – ${e.awayScore ?? "–"}`;
  const est = e.status === "upcoming" ? M.estimate(e, events) : null;
  return `<article class="event-card" data-event="${safe(e.id)}" style="--team-one:${teamPalette(e.home, true)};--team-two:${teamPalette(e.away, false)}">
    <div class="event-top"><span class="sport-label">${safe(e.league)}</span><span class="status ${e.status}">${statusOf(e)}</span></div>
    <div class="match-scoreline"><div class="team-line">${logo(e.homeLogo, e.home)}<span>${safe(e.home)}</span></div><strong class="score">${score}</strong><div class="team-line">${logo(e.awayLogo, e.away)}<span>${safe(e.away)}</span></div></div>
    ${est ? `<p class="description">Chance: ${safe(e.home)} ${est.homeWin}%${est.drawPct != null ? ` · Draw ${est.drawPct}%` : ""} · ${safe(e.away)} ${est.awayWin}%</p>` : ""}
    <p class="description">${safe(e.round || "")} · ${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")}</p>
    <div class="card-actions"><button class="secondary-btn" data-open="${safe(e.id)}">MATCH CENTRE</button></div>
  </article>`;
}
function visibleEvents() {
  return events.filter(e => {
    if (currentFilter === "All") return true;
    if (LEAGUE_FILTERS.includes(currentFilter)) return e.league === currentFilter;
    return e.status === ({ Live: "live", Upcoming: "upcoming", Finished: "finished" }[currentFilter]);
  });
}
function renderEvents() {
  const active = events.filter(e => e.status !== "finished");
  const home = (active.length ? active : [...events].reverse()).slice(0, 6);
  $("home-events").innerHTML = home.length ? home.map(cardHTML).join("") : `<div class="empty-state">No fixtures were returned. Check Data settings or refresh.</div>`;
  const list = visibleEvents();
  $("sports-events").innerHTML = list.length ? list.slice(0, 150).map(cardHTML).join("") + (list.length > 150 ? `<div class="empty-state">Showing the first 150 matches. Use the filters to narrow the list.</div>` : "") : `<div class="empty-state">No matches in this filter. Try another filter or refresh.</div>`;
}

/* ---------- match centre ---------- */
function statsHTML(e, est) {
  const s = est && est.stats;
  if (!s) return `<p>Not enough data to show stats for this match yet.</p>`;
  const dots = t => `<span class="form-dots">${t.form && t.form.length ? t.form.map(x => `<i class="${x}">${x}</i>`).join("") : "–"}</span>`;
  const row = (l, a, b) => `<tr><td>${l}</td><td>${a}</td><td>${b}</td></tr>`;
  const rows = est.boxing
    ? row("Record (W-L-D)", `${s.home.wins}-${s.home.losses}-${s.home.draws}`, `${s.away.wins}-${s.away.losses}-${s.away.draws}`) + row("Total bouts", s.home.n, s.away.n)
    : row("Games played", s.home.n, s.away.n) + row("Record (W-L)", `${s.home.wins}-${s.home.losses}`, `${s.away.wins}-${s.away.losses}`)
      + row("Avg scored", s.home.n ? s.home.scored.toFixed(1) : "–", s.away.n ? s.away.scored.toFixed(1) : "–")
      + row("Avg conceded", s.home.n ? s.home.allowed.toFixed(1) : "–", s.away.n ? s.away.allowed.toFixed(1) : "–")
      + row("Last 5", dots(s.home), dots(s.away));
  return `<table class="stat-compare"><tr><td></td><td>${safe(e.home)}</td><td>${safe(e.away)}</td></tr>${rows}</table>`;
}
function detailHTML(e) {
  const est = M.estimate(e, events);
  const score = e.status === "upcoming" ? "VS" : `${e.homeScore ?? "–"} – ${e.awayScore ?? "–"}`;
  return `<span class="tag">${safe(e.league)} · ${safe(statusOf(e))}</span>
    <h1 style="margin:12px 0">${safe(e.round || "Match centre")}</h1>
    <div class="detail-teams"><div class="team">${logo(e.homeLogo, e.home, true)}<h2>${safe(e.home)}</h2></div><span>VS</span><div class="team">${logo(e.awayLogo, e.away, true)}<h2>${safe(e.away)}</h2></div></div>
    <div class="detail-score">${score}</div>
    <p class="muted" style="text-align:center">${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")} · ${safe(e.statusText || statusOf(e))}</p>
    ${e.league === "AFL" && e.scoreDetail && e.status !== "upcoming" ? `<p class="muted" style="text-align:center;margin-top:8px">Goals.behinds: ${safe(e.scoreDetail)}</p>` : ""}
    ${e.league === "Boxing" && e.titles ? `<p class="muted" style="text-align:center;margin-top:8px">${safe(e.titles)}</p>` : ""}
    ${e.league === "Boxing" && e.boutResult ? `<p class="muted" style="text-align:center;margin-top:8px">Result: ${safe(e.boutResult)}</p>` : ""}
    ${e.league !== "Boxing" ? `<div class="detail-box" id="field-box" style="margin-top:20px"><h3>FIELD VIEW</h3><p>Loading…</p></div>` : ""}
    ${est ? `<h2 class="section-title">${safe(est.title)}</h2><p class="muted">${safe(est.description)}</p>
      <div class="estimate-grid">${est.items.map(([label, pct, odds]) => `<div class="estimate-card"><span>${safe(label)}</span><strong>${pct}%</strong>${e.canPick ? `<em>Pays ${odds}× your stake</em>` : ""}<div class="estimate-track"><i style="width:${pct}%"></i></div></div>`).join("")}</div>`
      : `<p class="muted" style="margin-top:20px">Chance estimates need fighter records, which this bout does not list.</p>`}
    <div class="detail-grid">
      <div class="detail-box"><h3>TEAM STATS & FORM</h3>${statsHTML(e, est)}</div>
      <div class="detail-box" id="gamestats-box"><h3>GAME STATS</h3><p>${e.league === "Boxing" ? "Fight statistics are not provided by the scheduled-bout feed." : "Loading…"}</p></div>
    </div>
    <div class="detail-box" id="lineup-box"><h3>${e.league === "Boxing" ? "FIGHTERS" : "STARTING LINEUP & ROSTER"}</h3><p>${e.league === "Boxing" ? `${safe(e.home)} ${e.homeRecord ? `(${e.homeRecord.wins}-${e.homeRecord.losses}-${e.homeRecord.draws})` : ""} vs ${safe(e.away)} ${e.awayRecord ? `(${e.awayRecord.wins}-${e.awayRecord.losses}-${e.awayRecord.draws})` : ""}` : "Loading lineup…"}</p></div>
    ${e.league !== "Boxing" && e.status !== "upcoming" ? `<div class="detail-box" id="plays-box"><h3>PLAY-BY-PLAY</h3><p class="muted">Loading…</p></div>` : ""}
    ${predictionFormHTML(e, est)}`;
}
function predictionFormHTML(e, est) {
  if (!e.canPick) {
    const why = e.league === "Boxing" ? "Boxing picks are not open: the data feed has no reliable fight results, so picks could not be settled."
      : e.status === "upcoming" ? "Picks are closed for this match." : "Picks are closed because this match has started or finished.";
    return `<div class="prediction-form"><h2>MAKE A PICK</h2><p class="muted">${why}</p></div>`;
  }
  return `<div class="prediction-form"><h2>MAKE A PICK</h2>
    <label for="prediction-type">Pick type</label>
    <select id="prediction-type"><option value="winner">Match winner</option><option value="exact">Exact final score (fixed 25×)</option><option value="margin">Winning margin (fixed 10×)</option><option value="total">Combined score total (fixed 12×)</option>${est ? `<option value="market">Game prediction (${est.markets.length} markets)</option>` : ""}</select>
    <div id="prediction-fields"></div>
    <label for="pick-stake">Stake (credits, ${limits.min}–${limits.max})</label>
    <input id="pick-stake" type="number" min="${limits.min}" max="${limits.max}" step="1" value="10" inputmode="numeric">
    <div class="payout-preview" id="payout-preview"></div>
    <div class="button-row"><button class="primary-btn" id="add-prediction">${me ? "PLACE PICK" : "LOG IN TO PLACE PICK"}</button><button class="secondary-btn" id="add-combo">ADD TO COMBO</button></div>
    <p class="form-error" id="form-error" role="alert"></p>
    <p class="muted small">Picks lock when the match starts and settle automatically after the final result. You can cancel for a full refund until then. Payouts include a small built-in edge, so average results trend down over time.</p>
  </div>`;
}
function renderPredictionFields() {
  const e = activeEvent, type = $("prediction-type").value;
  const teams = `<option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option>`;
  const f = $("prediction-fields");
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
  const type = $("prediction-type").value, val = id => { const el = $(id); return el && el.value !== "" ? Number(el.value) : null; };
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
    me = d.user; myPicks.unshift(d.pick);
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
  if (e.league !== "Boxing") { loadLineup(e); loadPlays(e); clearInterval(playsTimer); playsTimer = e.status === "live" ? setInterval(() => loadPlays(e), 20000) : null; }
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
  const leg = { eventId: activeEvent.id, match: `${activeEvent.home} vs ${activeEvent.away}`, type, value, label: q.label, odds: q.odds };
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
    me = d.user; myPicks.unshift(d.pick); comboLegs = []; renderAll(); toast(`Combo placed at ${d.pick.odds}×. Good luck!`, "good");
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
function renderPredictions() {
  if (!me) { $("my-predictions").innerHTML = `<div class="empty-state"><h2>Log in to see your picks</h2><p>Your picks are saved to your account.</p></div>`; return; }
  if (!myPicks.length) { $("my-predictions").innerHTML = `<div class="empty-state"><h2>No picks yet</h2><p>Open a match to make your first pick.</p></div>`; return; }
  $("my-predictions").innerHTML = myPicks.map(p => `<div class="prediction-row"><div class="prediction-head"><span class="tag">${safe(p.league)}</span><strong class="res-${p.status}">${STATUS_TEXT[p.status] || p.status}</strong></div>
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
    if (d.period === "all") {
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
      <p class="muted">Rank #${d.rank} · ${fmt(d.total)} credits · joined ${new Date(d.joined).toLocaleDateString()}${d.streak > 1 ? ` · 🔥 ${d.streak}-day streak` : ""}</p>
      <div class="stats profile-stats">${stat("PICKS", s.picks)}${stat("WON", s.won)}${stat("WIN RATE", s.winRate == null ? "–" : s.winRate + "%")}${stat("NET PROFIT", signed(s.net))}${stat("BEST WIN RUN", s.bestWinStreak)}${stat("COMBOS", s.combos)}</div>
      ${s.favourite ? `<p class="muted">Favourite league: ${safe(s.favourite)}</p>` : ""}
      <h3 class="section-title">BADGES</h3><div class="badge-row">${d.badges.length ? d.badges.map(b => `<span class="badge earned">${safe(b.name)}</span>`).join("") : `<span class="muted">No badges yet.</span>`}</div>
      <h3 class="section-title">RECENT RESULTS</h3>${d.recent.length ? d.recent.map(p => `<div class="fp"><span class="res-${p.status}">${p.status === "won" ? "WON" : p.status === "lost" ? "LOST" : "VOID"}</span> ${safe(p.label)} <small>${safe(p.match)} · ${p.odds}×</small></div>`).join("") : `<p class="muted">No settled picks yet.</p>`}`;
  } catch (e) { $("profile-body").innerHTML = `<p class="auth-error">${safe(e.message)}</p>`; }
}

async function loadRewards() {
  $("rewards-guest").hidden = !!me;
  if (!me) { $("rewards-main").innerHTML = ""; return; }
  try {
    const d = await api("/api/challenges");
    $("rewards-main").innerHTML = `<div class="stats">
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
const MARKET_LEAGUES = ["NFL", "AFL", "NBA", "NHL", "Premier League", "A-League", "NRL", "College Football"];
function sparkline(hist) {
  if (!hist || hist.length < 2) return `<svg class="spark" viewBox="0 0 130 36"></svg>`;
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

/* ---------- navigation and wiring ---------- */
function renderAll() { renderAccount(); renderEvents(); renderSlip(); renderCombo(); renderPredictions(); renderLeaguesIfVisible(); renderMarketIfVisible(); if ($("rewards").classList.contains("active")) loadRewards(); if ($("settings").classList.contains("active")) renderAccountPanel(); }
function renderLeaguesIfVisible() { if ($("leagues").classList.contains("active")) loadLeagues(); }
function showPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === name));
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  if (name === "leaderboard") loadBoard();
  if (name === "leagues") loadLeagues();
  if (name === "market") renderMarket();
  if (name === "rewards") loadRewards();
  if (name === "settings") { loadStorage(); renderAccountPanel(); }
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
  if ((el = q("[data-filter]"))) { currentFilter = el.dataset.filter; document.querySelectorAll(".filter-btn").forEach(b => b.classList.toggle("active", b === el)); return renderEvents(); }
  if ((el = q("[data-mleague]"))) { marketLeague = el.dataset.mleague; return renderMarket(); }
  if ((el = q("[data-open]"))) return openMatch(el.dataset.open);
  if ((el = q("[data-cancel]"))) return cancelPick(el.dataset.cancel);
  if ((el = q("[data-league]"))) return loadLeagueTable(el.dataset.league);
  if ((el = q("[data-leave]"))) { await leagueAction(`/api/leagues/${encodeURIComponent(el.dataset.leave)}/leave`, {}, "You left the league."); activeLeagueId = null; return loadLeagues(); }
  if (t.id === "add-prediction") return placePick();
  if ((el = q("[data-event]")) && !q("button")) return openMatch(el.dataset.event);
});
document.addEventListener("change", ev => { if (ev.target.id === "market-sort") renderMarket(); else if (ev.target.id === "prediction-type") renderPredictionFields(); else if (ev.target.closest("#prediction-fields,#pick-stake")) updatePreview(); });
document.addEventListener("input", ev => { if (ev.target.id === "market-search") return renderMarket(); if (ev.target.closest("#prediction-fields") || ev.target.id === "pick-stake") updatePreview(); });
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
