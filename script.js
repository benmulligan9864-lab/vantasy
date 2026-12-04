/* VANTASY client.
   All sports data, accounts, picks, leaderboards and leagues come from the Vantasy server.
   Credits are virtual: no cash value, cannot be bought or withdrawn. */
const M = window.VantasyModel;
const REFRESH_MS = 60000, BOARD_MS = 20000;

let events = [], feeds = {}, limits = { min: 1, max: 250 };
let me = null, myPicks = [], myLeagues = [], activeLeagueId = null;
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
function renderAccount() {
  $("account-box").innerHTML = me
    ? `<span>${safe(me.username)}</span><button class="secondary-btn" id="logout-btn">LOG OUT</button>`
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
function closeModal(id) { $(id).classList.remove("open"); $(id).setAttribute("aria-hidden", "true"); }
function openAuth(mode) {
  authMode = mode;
  const login = mode === "login";
  $("auth-title").textContent = login ? "LOG IN" : "CREATE ACCOUNT";
  $("auth-sub").textContent = login ? "Welcome back." : "New accounts get 1,000 free credits. Credits are virtual and have no cash value.";
  $("auth-submit").textContent = login ? "LOG IN" : "CREATE ACCOUNT & CLAIM 1,000 CREDITS";
  $("auth-switch").textContent = login ? "No account? Create one" : "Already have an account? Log in";
  $("auth-pass").autocomplete = login ? "current-password" : "new-password";
  $("auth-error").textContent = "";
  openModal("auth-modal"); $("auth-user").focus();
}
async function submitAuth() {
  $("auth-error").textContent = ""; $("auth-submit").disabled = true;
  try {
    const d = await api(`/api/${authMode}`, { method: "POST", body: { username: $("auth-user").value.trim(), password: $("auth-pass").value } });
    me = d.user; $("auth-pass").value = ""; closeModal("auth-modal");
    await loadAccountData(); renderAll();
    $("slip-message").textContent = d.bonus ? `Welcome to Vantasy! ${fmt(d.bonus)} credits added to your account.` : `Logged in as ${me.username}.`;
  } catch (err) { $("auth-error").textContent = err.message; }
  finally { $("auth-submit").disabled = false; }
}
async function logout() {
  try { await api("/api/logout", { method: "POST" }); } catch { /* ignore */ }
  me = null; myPicks = []; myLeagues = []; activeLeagueId = null; renderAll();
}
async function loadAccountData() {
  if (!me) { myPicks = []; myLeagues = []; return; }
  try { myPicks = (await api("/api/picks")).picks; } catch (e) { if (e.status === 401) me = null; }
}
async function refreshMe() {
  try {
    const was = me;
    me = (await api("/api/me")).user;
    if (was && !me) $("slip-message").textContent = "You were signed out because the server no longer has your session. Please log in again.";
    await loadAccountData();
  } catch { /* keep current state */ }
}

/* ---------- sports data ---------- */
const FEED_EL = { AFL: "afl-connection", NFL: "nfl-connection", NHL: "nhl-connection", Boxing: "boxing-connection", "College Football": "cfb-connection" };
function renderFeeds() {
  Object.entries(FEED_EL).forEach(([name, id]) => {
    const f = feeds[name], el = $(id);
    if (!el || !f) return;
    el.textContent = f.ok ? `${name} feed: connected · ${f.count} fixtures` : `${name} feed: ${f.error}`;
    el.className = `connection ${f.ok ? "good" : "warn"}`;
  });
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
  const c = l => events.filter(e => e.league === l).length;
  $("data-status").textContent = `Loaded ${c("AFL")} AFL · ${c("NFL")} NFL · ${c("NHL")} NHL · ${c("Boxing")} scheduled boxing bouts · ${c("College Football")} college football fixtures. Refreshes every minute.`;
  $("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  if (me) await refreshMe();
  renderFeeds(); renderAll();
  if (activeEvent) activeEvent = events.find(x => x.id === activeEvent.id) || activeEvent;
  if (activeEvent && $("match-modal").classList.contains("open")) drawField(activeEvent); // keeps live down & distance current
}
function drawField(e) {
  const box = $("field-box");
  if (!box) return;
  const html = window.VantasyField ? window.VantasyField.render(e, lastLineup) : null;
  box.innerHTML = `<h3>FIELD VIEW</h3>${html || "<p>No field view for this sport.</p>"}`;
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
    ${est ? `<p class="description">Chance to win: ${safe(e.home)} ${est.homeWin}% · ${safe(e.away)} ${est.awayWin}%</p>` : ""}
    <p class="description">${safe(e.round || "")} · ${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")}</p>
    <div class="card-actions"><button class="secondary-btn" data-open="${safe(e.id)}">MATCH CENTRE</button></div>
  </article>`;
}
function visibleEvents() {
  return events.filter(e => {
    if (currentFilter === "All") return true;
    if (["AFL", "NFL", "NHL", "Boxing", "College Football"].includes(currentFilter)) return e.league === currentFilter;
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
    <button class="primary-btn" id="add-prediction">${me ? "PLACE PICK" : "LOG IN TO PLACE PICK"}</button>
    <p class="form-error" id="form-error" role="alert"></p>
    <p class="muted small">Picks lock when the match starts and settle automatically after the final result. You can cancel for a full refund until then. Payouts include a small built-in edge, so average results trend down over time.</p>
  </div>`;
}
function renderPredictionFields() {
  const e = activeEvent, type = $("prediction-type").value;
  const teams = `<option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option>`;
  const f = $("prediction-fields");
  if (type === "winner") f.innerHTML = `<label for="pick-winner">Who will win?</label><select id="pick-winner">${teams}</select>`;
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
    $("slip-message").textContent = `Pick saved: ${d.pick.label} at ${d.pick.odds}×.`;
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
  if (e.league !== "Boxing") loadLineup(e);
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
  $("slip-items").innerHTML = open.slice(0, 5).map(p => `<div class="slip-item"><button class="remove-btn" data-cancel="${safe(p.id)}">CANCEL ×</button>${safe(p.match)}<strong>${safe(p.label)}</strong>Stake ${fmt(p.stake)} · pays ${p.odds}×</div>`).join("")
    + (open.length > 5 ? `<p class="muted small">+ ${open.length - 5} more in My Picks</p>` : "");
}
function renderPredictions() {
  if (!me) { $("my-predictions").innerHTML = `<div class="empty-state"><h2>Log in to see your picks</h2><p>Your picks are saved to your account.</p></div>`; return; }
  if (!myPicks.length) { $("my-predictions").innerHTML = `<div class="empty-state"><h2>No picks yet</h2><p>Open a match to make your first pick.</p></div>`; return; }
  $("my-predictions").innerHTML = myPicks.map(p => `<div class="prediction-row"><div class="prediction-head"><span class="tag">${safe(p.league)}</span><strong class="res-${p.status}">${STATUS_TEXT[p.status] || p.status}</strong></div>
    <h3>${safe(p.match)}</h3><p>${safe(p.label)}</p>
    <div class="meta"><span>Stake ${fmt(p.stake)}</span><span>Pays ${p.odds}×</span>${p.pct != null ? `<span>Chance when picked ${p.pct}%</span>` : ""}<span>${p.status === "won" ? `Won ${fmt(p.payout)} credits` : p.status === "lost" ? "Lost stake" : p.status === "void" ? "Stake refunded" : `Potential return ${fmt(p.stake * p.odds)}`}</span></div></div>`).join("");
}
async function cancelPick(id) {
  try { const d = await api(`/api/picks/${encodeURIComponent(id)}`, { method: "DELETE" }); me = d.user; myPicks = myPicks.filter(p => p.id !== id); renderAll(); $("slip-message").textContent = "Pick cancelled and stake refunded."; }
  catch (e) { $("slip-message").textContent = e.message; }
}

/* ---------- leaderboard and leagues ---------- */
const boardRow = r => `<div class="board-row${me && r.username === me.username ? " you" : ""}"><span class="rk">${String(r.rank).padStart(2, "0")}</span><span>${safe(r.username)}<div class="sub">${r.picks} picks · ${r.won} won</div></span><span class="sub sub-col">${fmt(r.credits)} free</span><strong>${fmt(r.total)}</strong></div>`;
async function loadBoard() {
  try {
    const d = await api("/api/leaderboard");
    $("board-rows").innerHTML = d.top.length ? d.top.map(boardRow).join("") : `<div class="empty-state">No players yet. Be the first to sign up.</div>`;
    $("board-meta").textContent = `${d.players} players${d.me ? ` · You are ranked #${d.me.rank} with ${fmt(d.me.total)} credits` : ""} · updated ${new Date(d.updated).toLocaleTimeString()}`;
  } catch (e) { $("board-meta").textContent = e.message; }
}
async function loadLeagues() {
  $("leagues-guest").hidden = !!me; $("leagues-main").hidden = !me;
  if (!me) return;
  try {
    myLeagues = (await api("/api/leagues")).leagues;
    $("league-list").innerHTML = myLeagues.map(l => `<button class="league-chip${l.id === activeLeagueId ? " active" : ""}" data-league="${safe(l.id)}">${safe(l.name)}<small>${l.members} players · code ${safe(l.code)}</small></button>`).join("") || `<p class="muted">You are not in a league yet. Create one or join with a code.</p>`;
    if (activeLeagueId && myLeagues.some(l => l.id === activeLeagueId)) loadLeagueTable(activeLeagueId); else { activeLeagueId = null; $("league-table").hidden = true; }
  } catch (e) { $("league-message").textContent = e.message; }
}
async function loadLeagueTable(id) {
  activeLeagueId = id;
  try {
    const d = await api(`/api/leagues/${encodeURIComponent(id)}`);
    document.querySelectorAll(".league-chip").forEach(b => b.classList.toggle("active", b.dataset.league === id));
    $("league-table").hidden = false;
    $("league-table").innerHTML = `<div class="section-head"><h2>${safe(d.league.name)}</h2><span>Invite code <span class="code-badge">${safe(d.league.code)}</span></span></div>
      ${d.table.map(boardRow).join("")}<div class="button-row" style="margin-top:14px"><button class="secondary-btn" data-leave="${safe(id)}">LEAVE LEAGUE</button></div>
      <p class="muted small">Ranked by total credits. Share the code with friends so they can join.</p>`;
  } catch (e) { $("league-message").textContent = e.message; }
}
async function leagueAction(path, body, okMsg) {
  $("league-message").textContent = "";
  try { const d = await api(path, { method: "POST", body }); $("league-message").textContent = okMsg; return d; }
  catch (e) { $("league-message").textContent = e.message; }
}

/* ---------- team market ---------- */
const MARKET_LEAGUES = ["NFL", "AFL", "NHL", "College Football"];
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
function renderAll() { renderAccount(); renderEvents(); renderSlip(); renderPredictions(); renderLeaguesIfVisible(); renderMarketIfVisible(); }
function renderLeaguesIfVisible() { if ($("leagues").classList.contains("active")) loadLeagues(); }
function showPage(name) {
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === name));
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.page === name));
  if (name === "leaderboard") loadBoard();
  if (name === "leagues") loadLeagues();
  if (name === "market") renderMarket();
  if (name === "settings") loadStorage();
  if (name === "predictions") refreshMe().then(() => { renderAccount(); renderPredictions(); renderSlip(); });
}
document.addEventListener("click", async ev => {
  const t = ev.target, q = s => t.closest(s);
  let el;
  if ((el = q("[data-auth]"))) return openAuth(el.dataset.auth);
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
document.addEventListener("keydown", ev => { if (ev.key === "Escape") ["match-modal", "auth-modal"].forEach(closeModal); if (ev.key === "Enter" && ev.target.closest("#auth-modal")) submitAuth(); });
$("close-modal").addEventListener("click", () => closeModal("match-modal"));
$("close-auth").addEventListener("click", () => closeModal("auth-modal"));
$("match-modal").addEventListener("click", e => { if (e.target.id === "match-modal") closeModal("match-modal"); });
$("auth-modal").addEventListener("click", e => { if (e.target.id === "auth-modal") closeModal("auth-modal"); });
$("auth-submit").addEventListener("click", submitAuth);
$("auth-switch").addEventListener("click", () => openAuth(authMode === "login" ? "register" : "login"));
$("refresh-now").addEventListener("click", refreshData);
$("league-create").addEventListener("click", async () => { const d = await leagueAction("/api/leagues", { name: $("league-name").value }, "League created. Share its code with friends."); if (d) { $("league-name").value = ""; activeLeagueId = d.league.id; loadLeagues(); } });
$("league-join").addEventListener("click", async () => { const d = await leagueAction("/api/leagues/join", { code: $("league-code").value }, "You joined the league."); if (d) { $("league-code").value = ""; activeLeagueId = d.league.id; loadLeagues(); } });

(async function init() {
  await refreshMe();
  renderAll();
  await refreshData();
  loadStorage();
  setInterval(refreshData, REFRESH_MS);
  setInterval(() => {
    if ($("leaderboard").classList.contains("active")) loadBoard();
    if ($("leagues").classList.contains("active") && activeLeagueId) loadLeagueTable(activeLeagueId);
  }, BOARD_MS);
})();
