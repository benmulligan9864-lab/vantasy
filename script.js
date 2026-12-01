/* VIRTUAL FANTASY
   AFL live fixture/scores: Squiggle public API.
   College football: CollegeFootballData API key entered in Data settings.
   This app uses fantasy prediction points, not betting odds or money.
*/
// The local Node server fetches sports data. The browser never calls Squiggle directly.
const API_BASE = "";
const SEASON = new Date().getFullYear();
const REFRESH_MS = 60000;

let events = [];
let selectedPicks = [];
let predictions = JSON.parse(localStorage.getItem("vf_predictions") || "[]");
let points = Number(localStorage.getItem("vf_points") || 0);
let currentFilter = "All";
let activeEvent = null;
let cfbdKey = localStorage.getItem("vf_cfbd_key") || "";

const $ = id => document.getElementById(id);
const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const statusOf = e => e.status === "live" ? "LIVE" : e.status === "finished" ? "FINISHED" : "UPCOMING";
const isFinal = e => e.status === "finished";
const teamPalette = (name, side) => {
  const palettes = {
    "Carlton":["#102e50","#244d77"],"Collingwood":["#17191c","#44484d"],"Essendon":["#501b22","#15191e"],
    "Richmond":["#4a3b12","#17191e"],"Geelong":["#1b3048","#7b858d"],"Hawthorn":["#4b2c19","#d5b36b"],
    "Melbourne":["#142b55","#8c1f32"],"Sydney":["#7d1723","#e4e4e4"],"Brisbane Lions":["#6a1d35","#d3a13c"],
    "Fremantle":["#2d1c51","#e4e4e4"],"Port Adelaide":["#20272c","#168b91"],"Adelaide":["#1c2f69","#d4b34e"],
    "Western Bulldogs":["#183e6a","#a21f35"],"Gold Coast":["#8b2226","#d9a33a"],"GWS":["#e16b23","#283a50"],
    "North Melbourne":["#1d4778","#e4e4e4"],"St Kilda":["#8e1e27","#222222"],"West Coast":["#173b69","#e5b72e"]
  };
  return (palettes[name] || (side ? ["#163c32","#142a31"] : ["#24202d","#182b35"]))[side ? 0 : 1];
};
function normaliseStatus(raw, complete) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("final") || s.includes("complete") || Number(complete) >= 100) return "finished";
  if (s.includes("progress") || s.includes("quarter") || s.includes("half") || s.includes("live") || (Number(complete)>0 && Number(complete)<100)) return "live";
  return "upcoming";
}
function makeEvent(data) {
  return {
    ...data,
    title: `${data.home} vs ${data.away}`,
    status: data.status || "upcoming",
    homeScore: Number.isFinite(Number(data.homeScore)) ? Number(data.homeScore) : null,
    awayScore: Number.isFinite(Number(data.awayScore)) ? Number(data.awayScore) : null
  };
}
async function fetchAFL() {
  const response = await fetch(`${API_BASE}/api/afl?year=${SEASON}`);
  if (!response.ok) throw new Error(`AFL server returned HTTP ${response.status}`);
  const payload = await response.json();
  const teamMap = {};
  (Array.isArray(payload.teams) ? payload.teams : []).forEach(t => {
    teamMap[t.id] = t.name || t.fullname || t.team;
  });
  return (Array.isArray(payload.games) ? payload.games : []).map(g => {
    const home = g.hteamname || teamMap[g.hteam] || `Home team ${g.hteam}`;
    const away = g.ateamname || teamMap[g.ateam] || `Away team ${g.ateam}`;
    const status = normaliseStatus(g.timestr, g.complete);
    return makeEvent({
      id:`afl-${g.id}`, sourceId:g.id, league:"AFL", sport:"AFL", home, away,
      date:g.date, venue:g.venue || "Venue not listed", round:g.round ? `Round ${g.round}` : "AFL",
      status, statusText:g.timestr || statusOf({status}),
      homeScore:g.hscore, awayScore:g.ascore, complete:g.complete,
      scoreDetail:`${g.hgoals ?? "?"}.${g.hbehinds ?? "?"} / ${g.agoals ?? "?"}.${g.abehinds ?? "?"}`,
      source:"Squiggle"
    });
  });
}
async function fetchCFBD() {
  if (!cfbdKey) return [];
  const response = await fetch(`${API_BASE}/api/cfb?year=${SEASON}`, {
    headers: {"x-cfbd-key": cfbdKey}
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("College football API key was rejected. Check it in Data settings.");
  }
  if (!response.ok) throw new Error(`College football server returned HTTP ${response.status}`);
  const games = await response.json();
  return (Array.isArray(games) ? games : []).map(g => {
    const status = normaliseStatus(g.status, g.completed ? 100 : 0);
    return makeEvent({
      id:`cfb-${g.id}`, sourceId:g.id, league:"College Football", sport:"College Football",
      home:g.homeTeam || "Home team", away:g.awayTeam || "Away team",
      date:g.startDate || g.startTime, venue:g.venue || "Venue not listed",
      round:g.week ? `Week ${g.week}` : (g.seasonType || "College football"),
      status, statusText:g.status || statusOf({status}),
      homeScore:g.homePoints, awayScore:g.awayPoints,
      source:"CollegeFootballData", seasonType:g.seasonType
    });
  });
}
function sortEvents(list) {
  const rank = {live:0,upcoming:1,finished:2};
  return list.sort((a,b) => (rank[a.status]-rank[b.status]) || (new Date(a.date||0)-new Date(b.date||0)));
}
async function refreshData() {
  $("data-status").textContent = "Refreshing AFL and college football fixtures…";
  $("afl-connection").textContent = "AFL feed: checking…";
  try {
    const afl = await fetchAFL();
    events = events.filter(e => e.league !== "AFL").concat(afl);
    $("afl-connection").textContent = `AFL feed: connected · ${afl.length} fixtures`;
    $("afl-connection").className = "connection good";
  } catch(err) {
    $("afl-connection").textContent = `AFL feed: ${err.message}`;
    $("afl-connection").className = "connection warn";
  }
  if (cfbdKey) {
    try {
      const cfb = await fetchCFBD();
      events = events.filter(e => e.league !== "College Football").concat(cfb);
    } catch(err) {
      $("data-status").textContent = err.message;
      $("data-status").className = "notice error";
    }
  }
  events = sortEvents(events);
  renderEvents(); renderSlip(); settlePredictions(); updateStats();
  const count = events.length;
  $("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  if (cfbdKey) {
    const cfbCount = events.filter(e=>e.league==="College Football").length;
    $("data-status").textContent = `Loaded ${count} fixtures · ${events.filter(e=>e.league==="AFL").length} AFL · ${cfbCount} college football. Refreshes every minute.`;
  } else {
    $("data-status").textContent = `Loaded ${events.filter(e=>e.league==="AFL").length} AFL fixtures for ${SEASON}. Add a College Football Data API key in Data settings to load college football. If the AFL list is empty, check that the local server is running.`;
  }
}
function displayDate(date) {
  if (!date) return "Date not listed";
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? safe(date) : d.toLocaleString([], {weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
}
function cardHTML(e) {
  const homeScore = e.homeScore ?? "–", awayScore = e.awayScore ?? "–";
  const score = e.status === "upcoming" ? "VS" : `${homeScore} – ${awayScore}`;
  return `<article class="event-card" data-event="${safe(e.id)}" style="--team-one:${teamPalette(e.home,true)};--team-two:${teamPalette(e.away,false)}">
    <div class="event-top"><span class="sport-label">${safe(e.league)}</span><span class="status ${e.status}">${statusOf(e)}</span></div>
    <h3>${safe(e.home)} <span class="muted">vs</span> ${safe(e.away)}</h3>
    <div class="match-scoreline"><span>${safe(e.home)}</span><strong class="score">${score}</strong><span>${safe(e.away)}</span></div>
    <p class="description">${safe(e.round || "")} · ${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")}</p>
    <div class="card-actions"><button class="secondary-btn" data-open="${safe(e.id)}">MATCH CENTRE</button></div>
  </article>`;
}
function visibleEvents() {
  return events.filter(e => {
    if (currentFilter==="All") return true;
    if (["AFL","College Football"].includes(currentFilter)) return e.league===currentFilter;
    return e.status===({Live:"live",Upcoming:"upcoming",Finished:"finished"}[currentFilter]);
  });
}
function renderEvents() {
  const upcomingOrLive = events.filter(e=>e.status!=="finished");
  const home = (upcomingOrLive.length ? upcomingOrLive : [...events].reverse()).slice(0,6);
  $("home-events").innerHTML = home.length ? home.map(cardHTML).join("") : `<div class="empty-state">No fixtures were returned. Check the data connection below or refresh.</div>`;
  const list = visibleEvents();
  $("sports-events").innerHTML = list.length ? list.map(cardHTML).join("") : `<div class="empty-state">No matches in this filter. Try another filter or refresh the data.</div>`;
}
function estimateProbabilities(e) {
  // Transparent baseline estimate only; not bookmaker odds or a predictive model.
  if (e.homeScore != null && e.awayScore != null && e.status !== "upcoming") return null;
  return [50,50];
}
function detailHTML(e) {
  const probs = estimateProbabilities(e);
  const score = e.status==="upcoming" ? "VS" : `${e.homeScore ?? "–"} – ${e.awayScore ?? "–"}`;
  return `<span class="tag">${safe(e.league)} · ${safe(statusOf(e))}</span>
    <h1 style="margin:12px 0">${safe(e.round || "Match centre")}</h1>
    <div class="detail-teams"><h2>${safe(e.home)}</h2><span>VS</span><h2>${safe(e.away)}</h2></div>
    <div class="detail-score">${score}</div>
    <p class="muted" style="text-align:center">${displayDate(e.date)} · ${safe(e.venue || "Venue not listed")} · ${safe(e.statusText || statusOf(e))}</p>
    ${e.league==="AFL" && e.scoreDetail ? `<p class="muted" style="text-align:center;margin-top:8px">Goals.behinds: ${safe(e.scoreDetail)}</p>`:""}
    ${probs ? `<h2 style="margin-top:25px">ROUGH OUTCOME ESTIMATE</h2><div class="probability"><div class="prob-item">${safe(e.home)}<strong>50%</strong></div><div class="prob-item">${safe(e.away)}<strong>50%</strong></div></div><p class="muted">Neutral starting estimate only, not a bookmaker price or a researched prediction. It does not guarantee an outcome.</p>`:""}
    <div class="detail-grid">
      <div class="detail-box"><h3>STARTING LINEUPS & SUBSTITUTES</h3><p>These live score feeds do not provide confirmed starting lineups and substitutes for every match. No players are being invented. Check the team's official match-day team sheet for confirmed selections.</p></div>
      <div class="detail-box"><h3>PLAYER STATISTICS</h3><p>${e.status==="finished" ? "Game-level player statistics may be available from the college football data provider. AFL player-level stats are not supplied by the basic Squiggle feed." : "Player statistics will appear only when the connected provider publishes them. Live player-by-player stats are not included in the basic AFL feed."}</p></div>
    </div>
    <div class="prediction-form">
      <h2>ADD A PREDICTION</h2>
      <label for="prediction-type">Prediction type</label>
      <select id="prediction-type">
        <option value="winner">Match winner</option>
        <option value="exact">Exact final score</option>
        <option value="margin">Winning margin</option>
        <option value="total">Combined score total</option>
      </select>
      <div id="prediction-fields"><label for="pick-winner">Who will win?</label><select id="pick-winner"><option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option>${e.league==="AFL" ? "" : ""}</select></div>
      <button class="primary-btn" id="add-prediction" ${e.status==="finished"?"disabled":""}>ADD TO MY PICKS</button>
      <p class="muted small">Predictions lock when the match starts. Fantasy points: winner 3, exact score 8, margin 5, total 4.</p>
    </div>`;
}
function openMatch(id) {
  const e = events.find(x=>x.id===id);
  if (!e) return;
  activeEvent=e;
  $("match-detail").innerHTML=detailHTML(e);
  $("match-modal").classList.add("open");
  $("match-modal").setAttribute("aria-hidden","false");
  $("prediction-type").addEventListener("change", renderPredictionFields);
  $("add-prediction").addEventListener("click", addPrediction);
}
function renderPredictionFields() {
  const e=activeEvent, type=$("prediction-type").value;
  if(type==="winner") $("prediction-fields").innerHTML=`<label for="pick-winner">Who will win?</label><select id="pick-winner"><option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option></select>`;
  if(type==="exact") $("prediction-fields").innerHTML=`<label>Predicted ${safe(e.home)} score</label><input id="pick-home" type="number" min="0" max="300" placeholder="Home score"><label>Predicted ${safe(e.away)} score</label><input id="pick-away" type="number" min="0" max="300" placeholder="Away score">`;
  if(type==="margin") $("prediction-fields").innerHTML=`<label>Predicted winning margin (points)</label><input id="pick-margin" type="number" min="1" max="200" placeholder="e.g. 12"><label>Predicted winner</label><select id="pick-winner"><option value="${safe(e.home)}">${safe(e.home)}</option><option value="${safe(e.away)}">${safe(e.away)}</option></select>`;
  if(type==="total") $("prediction-fields").innerHTML=`<label>Predicted combined score</label><input id="pick-total" type="number" min="0" max="500" placeholder="e.g. 165">`;
}
function addPrediction() {
  const e=activeEvent, type=$("prediction-type").value;
  if(!e || e.status!=="upcoming") { $("slip-message").textContent="New predictions are only available before a match starts."; return; }
  let value={}, label="";
  if(type==="winner") {value.winner=$("pick-winner").value;label=`Winner: ${value.winner}`;}
  if(type==="exact") {value.home=Number($("pick-home").value);value.away=Number($("pick-away").value);if($("pick-home").value===""||$("pick-away").value==="")return;label=`Exact score: ${value.home}–${value.away}`;}
  if(type==="margin") {value.margin=Number($("pick-margin").value);value.winner=$("pick-winner").value;if(!value.margin)return;label=`${value.winner} by ${value.margin}`;}
  if(type==="total") {value.total=Number($("pick-total").value);if($("pick-total").value==="")return;label=`Total score: ${value.total}`;}
  predictions.push({id:`p-${Date.now()}-${Math.random().toString(16).slice(2)}`,eventId:e.id,match:e.title,league:e.league,type,value,label,result:"Pending",earned:0});
  persist();renderSlip();renderPredictions();updateStats();
  $("slip-message").textContent="Prediction saved to My Picks.";
  $("match-modal").classList.remove("open");
}
function settlePredictions() {
  let changed=false;
  predictions.forEach(p=>{
    const e=events.find(x=>x.id===p.eventId);
    if(!e || !isFinal(e) || e.homeScore==null || e.awayScore==null || p.result!=="Pending")return;
    const actualWinner=e.homeScore===e.awayScore ? "Draw" : (e.homeScore>e.awayScore?e.home:e.away);
    let correct=false, award=0;
    if(p.type==="winner"){correct=p.value.winner===actualWinner;award=3;}
    if(p.type==="exact"){correct=p.value.home===e.homeScore&&p.value.away===e.awayScore;award=8;}
    if(p.type==="margin"){const actualMargin=Math.abs(e.homeScore-e.awayScore);correct=p.value.winner===actualWinner&&p.value.margin===actualMargin;award=5;}
    if(p.type==="total"){correct=p.value.total===e.homeScore+e.awayScore;award=4;}
    p.result=correct?"Correct":"Incorrect";p.earned=correct?award:0;points+=p.earned;changed=true;
  });
  if(changed){persist();renderPredictions();updateStats();}
}
function renderSlip(){
  $("slip-empty").style.display=predictions.filter(p=>p.result==="Pending").length?"none":"block";
  $("slip-items").innerHTML=predictions.filter(p=>p.result==="Pending").slice(-4).map(p=>`<div class="slip-item"><button class="remove-btn" data-remove="${safe(p.id)}">REMOVE ×</button>${safe(p.match)}<strong>${safe(p.label)}</strong></div>`).join("");
  $("save-picks").disabled=true;
  $("save-picks").textContent="PICKS SAVED";
}
function renderPredictions(){
  if(!predictions.length){$("my-predictions").innerHTML=`<div class="empty-state"><h2>No picks yet</h2><p>Open a match to make your first prediction.</p></div>`;return;}
  $("my-predictions").innerHTML=[...predictions].reverse().map(p=>`<div class="prediction-row"><div class="prediction-head"><span class="tag">${safe(p.league)}</span><strong>${safe(p.result)}</strong></div><h3>${safe(p.match)}</h3><p>${safe(p.label)}</p><p class="muted">Fantasy points earned: ${p.earned||0}</p></div>`).join("");
}
function updateStats(){
  $("points").textContent=points;$("home-points").textContent=points;$("home-picks").textContent=predictions.length;
  $("home-correct").textContent=predictions.filter(p=>p.result==="Correct").length;$("leader-points").textContent=`${points} pts`;
}
function persist(){localStorage.setItem("vf_predictions",JSON.stringify(predictions));localStorage.setItem("vf_points",String(points));}
function showPage(name){
  document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id===name));
  document.querySelectorAll(".nav-btn").forEach(b=>b.classList.toggle("active",b.dataset.page===name));
}
document.addEventListener("click",ev=>{
  const nav=ev.target.closest("[data-page]");if(nav){showPage(nav.dataset.page);return;}
  const go=ev.target.closest("[data-go]");if(go){showPage(go.dataset.go);return;}
  const filter=ev.target.closest("[data-filter]");if(filter){currentFilter=filter.dataset.filter;document.querySelectorAll(".filter-btn").forEach(b=>b.classList.toggle("active",b===filter));renderEvents();return;}
  const open=ev.target.closest("[data-open]");if(open){openMatch(open.dataset.open);return;}
  const card=ev.target.closest("[data-event]");if(card&&!ev.target.closest("button"))openMatch(card.dataset.event);
  const remove=ev.target.closest("[data-remove]");if(remove){predictions=predictions.filter(p=>p.id!==remove.dataset.remove);persist();renderSlip();renderPredictions();updateStats();}
});
$("close-modal").addEventListener("click",()=>{$("match-modal").classList.remove("open");$("match-modal").setAttribute("aria-hidden","true");});
$("match-modal").addEventListener("click",e=>{if(e.target.id==="match-modal")$("match-modal").classList.remove("open");});
$("save-key").addEventListener("click",()=>{cfbdKey=$("cfbd-key").value.trim();if(cfbdKey)localStorage.setItem("vf_cfbd_key",cfbdKey);else localStorage.removeItem("vf_cfbd_key");$("key-message").textContent=cfbdKey?"API key saved in this browser. Refreshing data…":"No key entered.";refreshData();});
$("clear-key").addEventListener("click",()=>{cfbdKey="";localStorage.removeItem("vf_cfbd_key");$("cfbd-key").value="";$("key-message").textContent="College football API key cleared.";events=events.filter(e=>e.league!=="College Football");renderEvents();});
$("refresh-now").addEventListener("click",refreshData);
$("cfbd-key").value=cfbdKey;
renderEvents();renderSlip();renderPredictions();updateStats();refreshData();
setInterval(refreshData,REFRESH_MS);
