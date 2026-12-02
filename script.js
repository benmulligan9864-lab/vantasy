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

async function fetchNFL() {
  const response = await fetch(`${API_BASE}/api/nfl?year=${SEASON}&seasontype=2`);
  if (!response.ok) throw new Error(`NFL server returned HTTP ${response.status}`);
  const payload = await response.json();
  const list = Array.isArray(payload.events) ? payload.events : [];
  return list.map(event => {
    const comp = event.competitions?.[0] || {};
    const competitors = comp.competitors || [];
    const homeTeam = competitors.find(t => t.homeAway === "home") || competitors[0] || {};
    const awayTeam = competitors.find(t => t.homeAway === "away") || competitors[1] || {};
    const statusType = event.status?.type || {};
    const rawStatus = `${statusType.name || ""} ${statusType.description || ""}`;
    const status = normaliseStatus(rawStatus, statusType.completed ? 100 : 0);
    const homeLines = (homeTeam.linescores || []).map(x => Number(x.value));
    const awayLines = (awayTeam.linescores || []).map(x => Number(x.value));
    return makeEvent({
      id: `nfl-${event.id}`, sourceId: event.id, league: "NFL", sport: "NFL",
      home: homeTeam.team?.displayName || homeTeam.team?.name || "Home team",
      away: awayTeam.team?.displayName || awayTeam.team?.name || "Away team",
      homeAbbr: homeTeam.team?.abbreviation || "",
      awayAbbr: awayTeam.team?.abbreviation || "",
      date: event.date, venue: comp.venue?.fullName || "Venue not listed",
      round: event.week?.number ? `Week ${event.week.number}` : "NFL",
      status, statusText: statusType.detail || statusType.description || statusOf({status}),
      homeScore: homeTeam.score == null ? null : Number(homeTeam.score),
      awayScore: awayTeam.score == null ? null : Number(awayTeam.score),
      homeLines, awayLines, source: "ESPN"
    });
  });
}

async function fetchNHL() {
  const response = await fetch(`${API_BASE}/api/nhl`);
  if (!response.ok) throw new Error(`NHL server returned HTTP ${response.status}`);
  const payload = await response.json();
  const list = Array.isArray(payload.events) ? payload.events : [];

  return list.map(event => {
    const comp = event.competitions?.[0] || {};
    const competitors = comp.competitors || [];
    const homeTeam = competitors.find(t => t.homeAway === "home") || competitors[0] || {};
    const awayTeam = competitors.find(t => t.homeAway === "away") || competitors[1] || {};
    const statusType = event.status?.type || {};
    const rawStatus = `${statusType.name || ""} ${statusType.description || ""}`;
    const status = normaliseStatus(rawStatus, statusType.completed ? 100 : 0);

    return makeEvent({
      id: `nhl-${event.id}`, sourceId: event.id, league: "NHL", sport: "NHL",
      home: homeTeam.team?.displayName || homeTeam.team?.name || "Home team",
      away: awayTeam.team?.displayName || awayTeam.team?.name || "Away team",
      homeAbbr: homeTeam.team?.abbreviation || "",
      awayAbbr: awayTeam.team?.abbreviation || "",
      date: event.date, venue: comp.venue?.fullName || "Venue not listed",
      round: event.season?.name || "NHL",
      status, statusText: statusType.detail || statusType.description || statusOf({status}),
      homeScore: homeTeam.score == null ? null : Number(homeTeam.score),
      awayScore: awayTeam.score == null ? null : Number(awayTeam.score),
      source: "ESPN"
    });
  });
}
function getBoxerRecord(boxer) {
  if (!boxer || typeof boxer !== "object") return null;

  const raw = boxer.record || boxer.proRecord || boxer.professionalRecord;

  if (typeof raw === "string") {
    const match = raw.match(/(\d+)\s*[-–]\s*(\d+)(?:\s*[-–]\s*(\d+))?/);
    if (match) {
      return {
        wins: Number(match[1]),
        losses: Number(match[2]),
        draws: Number(match[3] || 0)
      };
    }
  }

  const record = typeof raw === "object" && raw ? raw : boxer;
  const wins = Number(record.wins);
  const losses = Number(record.losses);

  if (!Number.isFinite(wins) || !Number.isFinite(losses)) return null;

  return {
    wins,
    losses,
    draws: Number(record.draws || 0)
  };
}
async function fetchBoxing() {
  const response = await fetch(`${API_BASE}/api/boxing`);
  if (!response.ok) throw new Error(`Boxing server returned HTTP ${response.status}`);
  const payload = await response.json();
  const list = Array.isArray(payload.events) ? payload.events : [];

  return list.map((bout, index) => {
    const boxerA = bout.boxers?.boxerA || bout.boxerA || bout.boxer1 || bout.fighter1 || {};
    const boxerB = bout.boxers?.boxerB || bout.boxerB || bout.boxer2 || bout.fighter2 || {};
    const nameOf = boxer => typeof boxer === "string"
      ? boxer
      : (boxer.name || boxer.fullName || [boxer.firstName, boxer.lastName].filter(Boolean).join(" ") || "Fighter");
    const home = nameOf(boxerA);
    const away = nameOf(boxerB);
    const rawStatus = bout.status || "Scheduled";
    const status = normaliseStatus(rawStatus, bout.completed ? 100 : 0);
    const boutDate = bout.date || bout.scheduledDate || bout.startDate || null;
    const venue = bout.location?.venue || bout.location?.name ||
      (typeof bout.location === "string" ? bout.location : "Venue not listed");

    return makeEvent({
      id: `boxing-${bout.boutId || bout.id || index}`,
      sourceId: bout.boutId || bout.id || index,
      league: "Boxing", sport: "Boxing",
              home, away, date: boutDate, venue,
        homeRecord: getBoxerRecord(boxerA),
        awayRecord: getBoxerRecord(boxerB),
        round: bout.weight || bout.weightClass || "World-title bout",
      status, statusText: rawStatus,
      homeScore: null, awayScore: null,
      source: "Open Boxing",
      boutResult: bout.result || null,
      titles: Array.isArray(bout.titles) ? bout.titles.join(", ") : (bout.titles || "")
    });
  });
}

function sortEvents(list) {
  const rank = {live:0,upcoming:1,finished:2};
  return list.sort((a,b) => (rank[a.status]-rank[b.status]) || (new Date(a.date||0)-new Date(b.date||0)));
}
async function refreshData() {
  $("data-status").textContent = "Refreshing AFL, NFL, NHL, Boxing and college football fixtures…";
  $("afl-connection").textContent = "AFL feed: checking…";
  if ($("nfl-connection")) $("nfl-connection").textContent = "NFL feed: checking…";
  if ($("nhl-connection")) $("nhl-connection").textContent = "NHL feed: checking…";
  if ($("boxing-connection")) $("boxing-connection").textContent = "Boxing feed: checking…";
  try {
    const afl = await fetchAFL();
    events = events.filter(e => e.league !== "AFL").concat(afl);
    $("afl-connection").textContent = `AFL feed: connected · ${afl.length} fixtures`;
    $("afl-connection").className = "connection good";
  } catch(err) {
    $("afl-connection").textContent = `AFL feed: ${err.message}`;
    $("afl-connection").className = "connection warn";
  }

  try {
    const nfl = await fetchNFL();
    events = events.filter(e => e.league !== "NFL").concat(nfl);
    $("nfl-connection").textContent = `NFL feed: connected · ${nfl.length} fixtures`;
    $("nfl-connection").className = "connection good";
  } catch(err) {
    $("nfl-connection").textContent = `NFL feed: ${err.message}`;
    $("nfl-connection").className = "connection warn";
  }

  try {
    const nhl = await fetchNHL();
    events = events.filter(e => e.league !== "NHL").concat(nhl);
    if ($("nhl-connection")) {
      $("nhl-connection").textContent = `NHL feed: connected · ${nhl.length} fixtures`;
      $("nhl-connection").className = "connection good";
    }
  } catch(err) {
    if ($("nhl-connection")) {
      $("nhl-connection").textContent = `NHL feed: ${err.message}`;
      $("nhl-connection").className = "connection warn";
    }
  }

  try {
    const boxing = await fetchBoxing();
    events = events.filter(e => e.league !== "Boxing").concat(boxing);
    if ($("boxing-connection")) {
      $("boxing-connection").textContent = `Boxing feed: connected · ${boxing.length} scheduled bouts`;
      $("boxing-connection").className = "connection good";
    }
  } catch(err) {
    if ($("boxing-connection")) {
      $("boxing-connection").textContent = `Boxing feed: ${err.message}`;
      $("boxing-connection").className = "connection warn";
    }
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
  const aflCount = events.filter(e=>e.league==="AFL").length;
  const nflCount = events.filter(e=>e.league==="NFL").length;
  const cfbCount = events.filter(e=>e.league==="College Football").length;
  const nhlCount = events.filter(e=>e.league==="NHL").length;
  const boxingCount = events.filter(e=>e.league==="Boxing").length;
  $("data-status").textContent = `Loaded ${aflCount} AFL · ${nflCount} NFL · ${nhlCount} NHL · ${boxingCount} scheduled boxing bouts · ${cfbCount} college football fixtures. Refreshes every minute.`;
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
    if (["AFL","NFL","NHL","Boxing","College Football"].includes(currentFilter)) return e.league===currentFilter;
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
  if (e.status !== "upcoming" && e.homeScore != null && e.awayScore != null) return null;

  // NFL estimates
  if (e.league === "NFL") {
    const finals = events.filter(x => x.league === "NFL" && x.status === "finished" &&
      Number.isFinite(x.homeScore) && Number.isFinite(x.awayScore));

    const teamStats = name => {
      const games = finals.filter(x => x.home === name || x.away === name);
      if (!games.length) return { scored: 21, allowed: 21, winPct: 0.5, n: 0 };

      let scored = 0, allowed = 0, wins = 0;
      games.forEach(g => {
        const isHome = g.home === name;
        const own = isHome ? g.homeScore : g.awayScore;
        const opp = isHome ? g.awayScore : g.homeScore;
        scored += own;
        allowed += opp;
        if (own > opp) wins++;
      });

      return {
        scored: scored / games.length,
        allowed: allowed / games.length,
        winPct: wins / games.length,
        n: games.length
      };
    };

    const h = teamStats(e.home);
    const a = teamStats(e.away);
    const homeStrength = (h.scored - h.allowed) + (h.winPct - 0.5) * 12 + 2;
    const awayStrength = (a.scored - a.allowed) + (a.winPct - 0.5) * 12;
    const diff = (h.n === 0 && a.n === 0) ? 0 : homeStrength - awayStrength;

    const homeWin = Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-diff / 10)))));
    const awayWin = 100 - homeWin;
    const avgTotal = (h.scored + a.scored + h.allowed + a.allowed) / 2;

    const pctOver = line => Math.max(5, Math.min(95,
      Math.round(100 / (1 + Math.exp(-(avgTotal - line) / 8)))));

    const pctHome20 = Math.max(5, Math.min(95,
      Math.round(100 / (1 + Math.exp(-(h.scored - 20) / 5)))));
    const pctAway20 = Math.max(5, Math.min(95,
      Math.round(100 / (1 + Math.exp(-(a.scored - 20) / 5)))));
    const pctHome30 = Math.max(3, Math.min(90,
      Math.round(100 / (1 + Math.exp(-(h.scored - 30) / 6)))));
    const pctAway30 = Math.max(3, Math.min(90,
      Math.round(100 / (1 + Math.exp(-(a.scored - 30) / 6)))));
    const both20 = Math.max(3, Math.min(95, Math.round(pctHome20 * pctAway20 / 100)));
    const either30 = Math.max(3, Math.min(95,
      Math.round(100 - (100 - pctHome30) * (100 - pctAway30) / 100)));

    return {
      homeWin, awayWin,
      over35: pctOver(35), over42: pctOver(42),
      over49: pctOver(49), over55: pctOver(55),
      home20: pctHome20, away20: pctAway20,
      either30, both20,
      sample: Math.min(h.n, a.n),
      avgTotal: Math.round(avgTotal),
      title: "NFL GAME ESTIMATES",
      description: `Statistical estimates based on completed games loaded. Sample: ${h.n} games for the home team and ${a.n} for the away team. These are estimates, not guarantees.`,
      items: [
        ["Home team to win", homeWin],
        ["Away team to win", awayWin],
        ["Total points over 35", pctOver(35)],
        ["Total points over 42", pctOver(42)],
        ["Total points over 49", pctOver(49)],
        ["Total points over 55", pctOver(55)],
        [`${e.home} scores 20+`, pctHome20],
        [`${e.away} scores 20+`, pctAway20],
        ["Either team scores 30+", either30],
        ["Both teams score 20+", both20]
      ]
    };
  }

  // NHL estimates
  if (e.league === "NHL") {
    const finals = events.filter(x => x.league === "NHL" && x.status === "finished" &&
      Number.isFinite(x.homeScore) && Number.isFinite(x.awayScore));

    const teamStats = name => {
      const games = finals.filter(x => x.home === name || x.away === name);
      if (!games.length) return null;

      let goalDiff = 0, wins = 0;
      games.forEach(g => {
        const isHome = g.home === name;
        const own = isHome ? g.homeScore : g.awayScore;
        const opp = isHome ? g.awayScore : g.homeScore;
        goalDiff += own - opp;
        if (own > opp) wins++;
      });

      return {
        averageGoalDiff: goalDiff / games.length,
        winPct: wins / games.length,
        n: games.length
      };
    };

    const h = teamStats(e.home);
    const a = teamStats(e.away);
    if (!h || !a) return null;

    const diff = (h.averageGoalDiff - a.averageGoalDiff) +
      (h.winPct - a.winPct) * 2 + 0.25;
    const homeWin = Math.max(5, Math.min(95,
      Math.round(100 / (1 + Math.exp(-diff / 1.5)))));
    const awayWin = 100 - homeWin;

    return {
      homeWin,
      awayWin,
      title: "NHL GAME ESTIMATES",
      description: `Based on completed games currently loaded: ${h.n} for the home team and ${a.n} for the away team. These are estimates, not guarantees.`,
      items: [
        ["Home team to win", homeWin],
        ["Away team to win", awayWin]
      ]
    };
  }

  // Boxing estimates
  if (e.league === "Boxing") {
    const h = e.homeRecord;
    const a = e.awayRecord;
    if (!h || !a) return null;

    const homeBouts = h.wins + h.losses + h.draws;
    const awayBouts = a.wins + a.losses + a.draws;
    if (homeBouts === 0 || awayBouts === 0) return null;

    const homeRate = (h.wins + h.draws * 0.5) / homeBouts;
    const awayRate = (a.wins + a.draws * 0.5) / awayBouts;

    const homeWin = Math.max(15, Math.min(85,
      Math.round(100 / (1 + Math.exp(-((homeRate - awayRate) / 0.16))))));
    const awayWin = 100 - homeWin;

    return {
      homeWin,
      awayWin,
      title: "BOXING FIGHT ESTIMATES",
      description: `Record-only estimates. ${e.home}: ${h.wins}-${h.losses}-${h.draws}. ${e.away}: ${a.wins}-${a.losses}-${a.draws}. Opponent strength and other factors are not included.`,
      items: [
        [`${e.home} to win`, homeWin],
        [`${e.away} to win`, awayWin]
      ]
    };
  }

  return null;
}
    return { scored: scored / games.length, allowed: allowed / games.length,
      winPct: wins / games.length, n: games.length };
  {;
  const h = teamStats(e.home), a = teamStats(e.away);
  const homeStrength = (h.scored - h.allowed) + (h.winPct - 0.5) * 12 + 2;
  const awayStrength = (a.scored - a.allowed) + (a.winPct - 0.5) * 12;
  const diff = (h.n === 0 && a.n === 0) ? 0 : homeStrength - awayStrength;
  const homeWin = Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-diff / 10)))));
  const awayWin = 100 - homeWin;
  const avgTotal = (h.scored + a.scored + h.allowed + a.allowed) / 2;
  const pctOver = line => Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-(avgTotal-line) / 8)))));
  const pctHome20 = Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-(h.scored-20) / 5)))));
  const pctAway20 = Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-(a.scored-20) / 5)))));
  const pctHome30 = Math.max(3, Math.min(90, Math.round(100 / (1 + Math.exp(-(h.scored-30) / 6)))));
  const pctAway30 = Math.max(3, Math.min(90, Math.round(100 / (1 + Math.exp(-(a.scored-30) / 6)))));
  const both20 = Math.max(3, Math.min(95, Math.round(pctHome20 * pctAway20 / 100)));
  const either30 = Math.max(3, Math.min(95, Math.round(100 - (100-pctHome30)*(100-pctAway30)/100)));
  return {
    homeWin, awayWin, over35: pctOver(35), over42: pctOver(42),
    over49: pctOver(49), over55: pctOver(55),
    home20: pctHome20, away20: pctAway20, either30, both20,
    sample: Math.min(h.n, a.n), avgTotal: Math.round(avgTotal)
  };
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
    ${e.league==="Boxing" && e.titles ? `<p class="muted" style="text-align:center;margin-top:8px">${safe(e.titles)}</p>`:""}
    ${e.league==="Boxing" && e.boutResult ? `<p class="muted" style="text-align:center;margin-top:8px">Result: ${safe(e.boutResult)}</p>`:""}
    ${probs ? `<h2 style="margin-top:25px">${safe(probs.title)}</h2>
      <p class="muted">${safe(probs.description)}</p>
      <div class="estimate-grid">
        ${probs.items.map(([label,pct])=>`<div class="estimate-card"><span>${safe(label)}</span><strong>${pct}%</strong><div class="estimate-track"><i style="width:${pct}%"></i></div></div>`).join("")}
      </div>`:""}
    <div class="detail-grid">
      <div class="detail-box"><h3>STARTING LINEUPS & SUBSTITUTES</h3><p>These live score feeds do not provide confirmed starting lineups and substitutes for every match. No players are being invented. Check the team's official match-day team sheet for confirmed selections.</p></div>
      <div class="detail-box"><h3>PLAYER STATISTICS</h3><p>${e.league==="Boxing" ? "The scheduled-bout feed lists fighters and event details; it does not provide full fighter statistics." : e.league==="NHL" ? "The connected NHL scoreboard provides team scores and match status; detailed player statistics are not included in this feed." : e.status==="finished" ? "Game-level player statistics may be available from the college football data provider. AFL player-level stats are not supplied by the basic Squiggle feed." : "Player statistics will appear only when the connected provider publishes them. Live player-by-player stats are not included in the basic AFL feed."}</p></div>
    </div>
    <div class="prediction-form">
      <h2>ADD A PREDICTION</h2>
      <label for="prediction-type">Prediction type</label>
      <select id="prediction-type">
        <option value="winner">${e.league==="Boxing" ? "Fight winner" : "Match winner"}</option>
        ${e.league==="Boxing" ? "" : `<option value="exact">Exact final score</option><option value="margin">Winning margin</option><option value="total">Combined score total</option>`}${e.league==="NFL" ? `<option value="market">NFL game prediction (10 markets)</option>` : ""}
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
  if(type==="market") {
    const probs = estimateProbabilities(e) || {};
    const markets = [
      ["homeWin",`${e.home} wins`,probs.homeWin],["awayWin",`${e.away} wins`,probs.awayWin],
      ["over35","Game total over 35 points",probs.over35],["over42","Game total over 42 points",probs.over42],
      ["over49","Game total over 49 points",probs.over49],["over55","Game total over 55 points",probs.over55],
      ["home20",`${e.home} scores 20+`,probs.home20],["away20",`${e.away} scores 20+`,probs.away20],
      ["either30","Either team scores 30+",probs.either30],["both20","Both teams score 20+",probs.both20]
    ];
    $("prediction-fields").innerHTML=`<label for="pick-market">Choose a game prediction</label><select id="pick-market">${markets.map(([id,label,pct])=>`<option value="${id}">${safe(label)} · ${pct ?? "—"}% estimate</option>`).join("")}</select><label for="pick-market-choice">Your pick</label><select id="pick-market-choice"><option value="yes">Yes, it happens</option><option value="no">No, it doesn't happen</option></select>`;
  }
}
function addPrediction() {
  const e=activeEvent, type=$("prediction-type").value;
  if(!e || e.status!=="upcoming") { $("slip-message").textContent="New predictions are only available before a match starts."; return; }
  let value={}, label="";
  if(type==="winner") {value.winner=$("pick-winner").value;label=`Winner: ${value.winner}`;}
  if(type==="exact") {value.home=Number($("pick-home").value);value.away=Number($("pick-away").value);if($("pick-home").value===""||$("pick-away").value==="")return;label=`Exact score: ${value.home}–${value.away}`;}
  if(type==="margin") {value.margin=Number($("pick-margin").value);value.winner=$("pick-winner").value;if(!value.margin)return;label=`${value.winner} by ${value.margin}`;}
  if(type==="total") {value.total=Number($("pick-total").value);if($("pick-total").value==="")return;label=`Total score: ${value.total}`;}
  if(type==="market") {
    value.market=$("pick-market").value;
    value.choice=$("pick-market-choice").value;
    const marketNames={homeWin:`${e.home} wins`,awayWin:`${e.away} wins`,over35:"Game total over 35",over42:"Game total over 42",over49:"Game total over 49",over55:"Game total over 55",home20:`${e.home} scores 20+`,away20:`${e.away} scores 20+`,either30:"Either team scores 30+",both20:"Both teams score 20+"};
    label=`${marketNames[value.market]}: ${value.choice.toUpperCase()}`;
  }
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
    if(p.type==="market") {
      const total=e.homeScore+e.awayScore;
      const outcomes={
        homeWin:e.homeScore>e.awayScore,
        awayWin:e.awayScore>e.homeScore,
        over35:total>35, over42:total>42, over49:total>49, over55:total>55,
        home20:e.homeScore>=20, away20:e.awayScore>=20,
        either30:e.homeScore>=30||e.awayScore>=30,
        both20:e.homeScore>=20&&e.awayScore>=20
      };
      correct=outcomes[p.value.market] === (p.value.choice==="yes");
      award=2;
    }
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
