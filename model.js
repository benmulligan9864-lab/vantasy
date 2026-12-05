// VANTASY shared model. Loaded by the browser (window.VantasyModel) and by server.js (require).
// Estimates are simple statistical guesses from completed games. They are not guarantees.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VantasyModel = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const CFG = {
    NFL: { base: 21, homeAdv: 2, winScale: 10, totals: [35, 42, 49, 55], teamLines: [20, 30], unit: "points" },
    AFL: { base: 85, homeAdv: 6, winScale: 40, totals: [150, 165, 180, 195], teamLines: [80, 100], unit: "points" },
    "College Football": { base: 28, homeAdv: 3, winScale: 13, totals: [45, 52, 59, 66], teamLines: [24, 35], unit: "points" },
    NHL: { base: 3, homeAdv: 0.2, winScale: 1.5, totals: [4.5, 5.5, 6.5], teamLines: [3, 4], unit: "goals" },
    NBA: { base: 113, homeAdv: 2.5, winScale: 9, totals: [200, 215, 225, 235], teamLines: [105, 115], unit: "points" },
    NRL: { base: 22, homeAdv: 2, winScale: 12, totals: [34, 40, 46, 52], teamLines: [18, 26], unit: "points" },
    "Premier League": { base: 1.4, homeAdv: 0.2, winScale: 1.2, totals: [1.5, 2.5, 3.5], teamLines: [1, 2], unit: "goals", soccer: true },
    "A-League": { base: 1.5, homeAdv: 0.2, winScale: 1.2, totals: [1.5, 2.5, 3.5], teamLines: [1, 2], unit: "goals", soccer: true },
    "Champions League": { base: 1.5, homeAdv: 0.25, winScale: 1.2, totals: [1.5, 2.5, 3.5], teamLines: [1, 2], unit: "goals", soccer: true },
    "La Liga": { base: 1.3, homeAdv: 0.25, winScale: 1.2, totals: [1.5, 2.5, 3.5], teamLines: [1, 2], unit: "goals", soccer: true },
    MLB: { base: 4.5, homeAdv: 0.25, winScale: 3, totals: [7.5, 8.5, 9.5], teamLines: [4, 6], unit: "runs", band: 2 },
    NBL: { base: 90, homeAdv: 3, winScale: 10, totals: [170, 180, 190], teamLines: [85, 95], unit: "points", band: 8 },
    "College Basketball": { base: 72, homeAdv: 3.5, winScale: 10, totals: [130, 140, 150], teamLines: [65, 75], unit: "points", band: 8 },
    "Rugby Union": { base: 24, homeAdv: 3, winScale: 12, totals: [40, 47, 54], teamLines: [20, 30], unit: "points", band: 7 },
    Cricket: { base: 160, homeAdv: 4, winScale: 28, totals: [300, 320, 340], teamLines: [150, 175], unit: "runs", band: 20 },
    UFC: { fight: true },
    "Formula 1": { race: true, field: 20 },
    NASCAR: { race: true, field: 38 }
  };
  // Winning-margin bands used by the "margin band" prop (close win vs big win).
  const BAND = { NFL: 7, AFL: 24, "College Football": 10, NHL: 1, NBA: 9, NRL: 12 };
  const FIXED = { exact: 25, margin: 10, total: 12 }; // fixed payout multipliers
  const PAYOUT_RATE = 0.95;

  const pct = (x, lo = 5, hi = 95) => Math.max(lo, Math.min(hi, Math.round(100 / (1 + Math.exp(-x)))));
  const oddsFromPct = (p, cap = 25) => Math.max(1.05, Math.min(cap, Math.round((PAYOUT_RATE * 100 / p) * 100) / 100));
  const isFinal = e => e.status === "finished" && Number.isFinite(e.homeScore) && Number.isFinite(e.awayScore);
  // True when a finished event has enough of a result to settle picks.
  const isSettled = e => !!e && (e.kind === "race" ? e.status === "finished" && !!(e.results && e.results.length) : isFinal(e));

  // Index of finished games by league and team, built once per events list (thousands of fixtures are loaded).
  const idxCache = new WeakMap();
  function gamesOf(events, league, name) {
    let idx = idxCache.get(events);
    if (!idx) {
      idx = {};
      events.forEach(x => { if (!isFinal(x) || x.kind) return; const L = idx[x.league] || (idx[x.league] = {}); (L[x.home] = L[x.home] || []).push(x); if (x.away !== x.home) (L[x.away] = L[x.away] || []).push(x); });
      Object.values(idx).forEach(L => Object.values(L).forEach(a => a.sort((p, q) => new Date(p.date || 0) - new Date(q.date || 0))));
      idxCache.set(events, idx);
    }
    return (idx[league] && idx[league][name]) || [];
  }
  function teamStats(events, league, name, cfg) {
    const games = gamesOf(events, league, name);
    if (!games.length) return { n: 0, wins: 0, losses: 0, scored: cfg.base, allowed: cfg.base, winPct: 0.5, form: [] };
    let scored = 0, allowed = 0, wins = 0, losses = 0;
    const form = [];
    games.forEach(g => {
      const home = g.home === name;
      const own = home ? g.homeScore : g.awayScore, opp = home ? g.awayScore : g.homeScore;
      scored += own; allowed += opp;
      if (own > opp) { wins++; form.push("W"); } else if (own < opp) { losses++; form.push("L"); } else form.push("D");
    });
    return { n: games.length, wins, losses, scored: scored / games.length, allowed: allowed / games.length,
      winPct: wins / games.length, form: form.slice(-5) };
  }

  function boxing(e) {
    const h = e.homeRecord, a = e.awayRecord;
    if (!h || !a) return null;
    const hb = h.wins + h.losses + h.draws, ab = a.wins + a.losses + a.draws;
    if (!hb || !ab) return null;
    const hr = (h.wins + h.draws * 0.5) / hb, ar = (a.wins + a.draws * 0.5) / ab;
    const homeWin = Math.max(15, Math.min(85, Math.round(100 / (1 + Math.exp(-((hr - ar) / 0.16))))));
    const awayWin = 100 - homeWin;
    return {
      homeWin, awayWin, markets: [], boxing: true,
      title: "BOXING FIGHT ESTIMATES",
      description: `Record-only estimates. ${e.home}: ${h.wins}-${h.losses}-${h.draws}. ${e.away}: ${a.wins}-${a.losses}-${a.draws}. Opponent strength and other factors are not included.`,
      items: [[`${e.home} to win`, homeWin, oddsFromPct(homeWin)], [`${e.away} to win`, awayWin, oddsFromPct(awayWin)]],
      stats: { home: { n: hb, wins: h.wins, losses: h.losses, draws: h.draws, form: [] }, away: { n: ab, wins: a.wins, losses: a.losses, draws: a.draws, form: [] } }
    };
  }

  // Soccer: independent Poisson goals give win / draw / lose and goal markets.
  function soccer(e, cfg, h, a) {
    const hExp = Math.max(0.3, ((h.scored + a.allowed) / 2) * 1.1), aExp = Math.max(0.3, ((a.scored + h.allowed) / 2) * 0.92);
    const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
    const N = 10;
    let hw = 0, dr = 0, aw = 0;
    const tot = Array(2 * N + 1).fill(0), hg = Array(N + 1).fill(0), ag = Array(N + 1).fill(0);
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const p = pois(hExp, i) * pois(aExp, j);
      if (i > j) hw += p; else if (i === j) dr += p; else aw += p;
      tot[i + j] += p; hg[i] += p; ag[j] += p;
    }
    const sum = hw + dr + aw; hw /= sum; dr /= sum; aw /= sum;
    const P = x => Math.max(3, Math.min(95, Math.round(x * 100)));
    const over = l => 1 - tot.reduce((t, p, g) => t + (g <= l ? p : 0), 0) / sum;
    const atLeast = (arr, n) => 1 - arr.reduce((t, p, g) => t + (g < n ? p : 0), 0) / sum;
    const [t0, t1] = cfg.teamLines;
    const h0 = atLeast(hg, t0), a0 = atLeast(ag, t0), h1 = atLeast(hg, t1), a1 = atLeast(ag, t1);
    let homeWin = P(hw), drawPct = P(dr), awayWin = P(aw);
    const fix = 100 - homeWin - drawPct - awayWin; // keep the three adding to 100
    if (fix) { const m = Math.max(homeWin, drawPct, awayWin); if (m === homeWin) homeWin += fix; else if (m === awayWin) awayWin += fix; else drawPct += fix; }
    const markets = [
      { id: "winH", label: `${e.home} wins`, pct: homeWin },
      { id: "draw", label: "Draw", pct: drawPct },
      { id: "winA", label: `${e.away} wins`, pct: awayWin },
      ...cfg.totals.map(l => ({ id: `over${l}`, label: `Total goals over ${l}`, pct: P(over(Math.floor(l))) })),
      { id: "homeT", label: `${e.home} scores ${t0}+`, pct: P(h0) },
      { id: "awayT", label: `${e.away} scores ${t0}+`, pct: P(a0) },
      { id: "eitherB", label: `Either team scores ${t1}+`, pct: P(1 - (1 - h1) * (1 - a1)) },
      { id: "bothT", label: `Both teams score ${t0}+`, pct: P(h0 * a0) }
    ];
    const none = !h.n && !a.n;
    return {
      homeWin, drawPct, awayWin, markets,
      title: `${e.league.toUpperCase()} MATCH ESTIMATES`,
      description: none
        ? "No completed matches are loaded for these teams yet, so these are league-average estimates. They are estimates, not guarantees."
        : `Based on completed matches loaded: ${h.n} for ${e.home} and ${a.n} for ${e.away}. A draw is a separate result. These are estimates, not guarantees.`,
      items: markets.map(m => [m.label, m.pct, oddsFromPct(m.pct)]),
      stats: { home: h, away: a }
    };
  }

  // ---- UFC: record-based win chance plus how each fighter usually wins ----
  function fight(e) {
    const h = e.homeRecord, a = e.awayRecord;
    let homeWin = 50, desc = "No fighter records are listed, so both fighters start at 50%.";
    if (h && a && (h.wins + h.losses) && (a.wins + a.losses)) {
      const hr = (h.wins + h.draws * 0.5 + 1) / (h.wins + h.losses + h.draws + 2), ar = (a.wins + a.draws * 0.5 + 1) / (a.wins + a.losses + a.draws + 2);
      const exp = Math.log((h.wins + h.losses + 1) / (a.wins + a.losses + 1)) * 0.15; // experience edge
      homeWin = Math.max(15, Math.min(85, Math.round(100 / (1 + Math.exp(-((hr - ar) / 0.13 + exp))))));
      desc = `Record-based estimates. ${e.home}: ${h.wins}-${h.losses}-${h.draws}. ${e.away}: ${a.wins}-${a.losses}-${a.draws}. Method and round chances use typical UFC finish rates. Estimates, not guarantees.`;
    }
    const awayWin = 100 - homeWin, rounds = e.rounds || 3;
    const share = { KO: 0.33, SUB: 0.19, DEC: 0.48 }; // roughly how UFC fights end
    const P = x => Math.max(2, Math.min(95, Math.round(x)));
    const groups = [
      { id: "method", label: "Winner & method", options: [["H", e.home, homeWin], ["A", e.away, awayWin]].flatMap(([s, n, w]) =>
        [["KO", "by KO/TKO"], ["SUB", "by submission"], ["DEC", "on points (decision)"]].map(([m, t]) => ({ id: `${s}-${m}`, label: `${n} ${t}`, pct: P(w * share[m]) }))) },
      { id: "round", label: "When it ends", options: Array.from({ length: rounds }, (_, i) => ({ id: `r${i + 1}`, label: `Finish in round ${i + 1}`,
        pct: P(100 * (share.KO + share.SUB) * [0.42, 0.3, 0.18, 0.06, 0.04].slice(0, rounds).map((w, j, arr) => w / arr.reduce((t, x) => t + x, 0))[i]) }))
        .concat([{ id: "dist", label: "Goes the distance (decision)", pct: P(100 * share.DEC) }]) }
    ];
    const markets = [
      { id: "winH", label: `${e.home} wins`, pct: homeWin }, { id: "winA", label: `${e.away} wins`, pct: awayWin },
      { id: "dist", label: "Fight goes the distance", pct: P(100 * share.DEC) }, { id: "ko", label: "Fight ends by KO/TKO", pct: P(100 * share.KO) },
      { id: "sub", label: "Fight ends by submission", pct: P(100 * share.SUB) }, { id: "r1", label: "Fight ends in round 1", pct: groups[1].options[0].pct }
    ];
    return { homeWin, awayWin, markets, groups, fight: true, title: "UFC FIGHT ESTIMATES", description: desc,
      items: markets.map(m => [m.label, m.pct, oddsFromPct(m.pct)]),
      stats: { home: h ? { n: h.wins + h.losses + h.draws, wins: h.wins, losses: h.losses, draws: h.draws, form: [] } : null, away: a ? { n: a.wins + a.losses + a.draws, wins: a.wins, losses: a.losses, draws: a.draws, form: [] } : null } };
  }

  // ---- Motorsport: driver form from this season's finished races, then a seeded simulation of the race ----
  const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
  function seeded(str) { let a = 0; for (const c of str) a = (a * 31 + c.charCodeAt(0)) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const raceCache = new Map();
  function driverForm(events, league, before) {
    const done = events.filter(x => x.league === league && x.kind === "race" && x.results && x.results.length && (!before || (x.startMs || 0) < before))
      .sort((a, b) => (a.startMs || 0) - (b.startMs || 0)).slice(-8);
    const f = {};
    done.forEach((r, i) => { const w = 0.6 + 0.4 * (i + 1) / done.length; r.results.forEach(d => { const x = f[d.name] || (f[d.name] = { pts: 0, races: 0, wins: 0, podiums: 0, best: 99, last: [] });
      x.pts += w * (POINTS[d.pos - 1] || 0); x.races += w; if (d.pos === 1) x.wins++; if (d.pos <= 3) x.podiums++; x.best = Math.min(x.best, d.pos); x.last.push(d.pos); }); });
    return { form: f, races: done.length };
  }
  function race(e, events) {
    if (!e.drivers || e.drivers.length < 2) return null;
    const key = e.id + ":" + events.filter(x => x.league === e.league && x.results && x.results.length).length;
    if (raceCache.has(key)) return raceCache.get(key);
    const { form, races } = driverForm(events, e.league, e.startMs);
    const ds = e.drivers.map(d => { const f = form[d.name]; const avg = f && f.races ? f.pts / f.races : 0.5; return { ...d, avg, str: Math.pow(avg + 1.5, 1.6), f }; });
    const N = 4000, rnd = seeded(e.id), cnt = ds.map(() => ({ win: 0, podium: 0, top6: 0, top10: 0, pos: 0 }));
    for (let s = 0; s < N; s++) { // Plackett-Luce style: draw finishers one by one in proportion to strength
      const left = ds.map((d, i) => i); let tot = ds.reduce((t, d) => t + d.str, 0);
      for (let p = 0; p < Math.min(10, ds.length); p++) {
        let r = rnd() * tot, k = 0; while (k < left.length - 1 && (r -= ds[left[k]].str) > 0) k++;
        const i = left.splice(k, 1)[0]; tot -= ds[i].str; const c = cnt[i];
        if (p === 0) c.win++; if (p < 3) c.podium++; if (p < 6) c.top6++; c.top10++; c.pos += p;
      }
    }
    const pc = (x, lo = 1) => Math.max(lo, Math.min(97, Math.round(100 * x / N)));
    const drivers = ds.map((d, i) => ({ name: d.name, team: d.team, flag: d.flag, country: d.country, form: d.f ? { avgPts: Math.round(d.avg * 10) / 10, wins: d.f.wins, podiums: d.f.podiums, best: d.f.best, last: d.f.last.slice(-5) } : null,
      win: pc(cnt[i].win), podium: pc(cnt[i].podium), top6: pc(cnt[i].top6), top10: pc(cnt[i].top10) })).sort((a, b) => b.win - a.win || b.podium - a.podium);
    const out = { race: true, drivers, title: `${e.league.toUpperCase()} RACE ESTIMATES`,
      description: races ? `Driver form from the last ${races} finished races this season (recent races count more), run through ${N.toLocaleString()} simulated races. Estimates, not guarantees.`
        : "No finished races are loaded yet this season, so every driver starts level. Estimates, not guarantees.",
      items: drivers.slice(0, 8).map(d => [`${d.name} wins`, d.win, oddsFromPct(d.win, 60)]) };
    raceCache.set(key, out);
    if (raceCache.size > 200) raceCache.delete(raceCache.keys().next().value);
    return out;
  }

  // Normal curve helper for margin bands.
  const ncdf = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
  function marginGroup(e, cfg, homeWin) {
    const band = cfg.band || BAND[e.league];
    if (!band) return null;
    const sd = cfg.winScale * 1.35, pw = Math.max(0.03, Math.min(0.97, homeWin / 100)), mu = sd * Math.log(pw / (1 - pw)) / 1.7;
    const p = (lo, hi) => ncdf((hi - mu) / sd) - ncdf((lo - mu) / sd), P = x => Math.max(2, Math.min(95, Math.round(100 * x)));
    return { id: "margin", label: "Winning margin band", options: [
      { id: "H1", label: `${e.home} by 1–${band}`, pct: P(p(0.5, band + 0.5)) }, { id: "H2", label: `${e.home} by ${band + 1}+`, pct: P(1 - ncdf((band + 0.5 - mu) / sd)) },
      { id: "A1", label: `${e.away} by 1–${band}`, pct: P(p(-band - 0.5, -0.5)) }, { id: "A2", label: `${e.away} by ${band + 1}+`, pct: P(ncdf((-band - 0.5 - mu) / sd)) }] };
  }

  function estimate(e, events) {
    if (e.league === "Boxing") return boxing(e);
    const cfg = CFG[e.league];
    if (!cfg) return null;
    if (cfg.fight) return fight(e);
    if (cfg.race) return race(e, events);
    const h = teamStats(events, e.league, e.home, cfg), a = teamStats(events, e.league, e.away, cfg);
    if (cfg.soccer) return soccer(e, cfg, h, a);
    const k = cfg.winScale * 1.2;
    const diff = ((h.scored - h.allowed) + (h.winPct - 0.5) * k + cfg.homeAdv) - ((a.scored - a.allowed) + (a.winPct - 0.5) * k);
    const homeWin = pct(diff / cfg.winScale), awayWin = 100 - homeWin;
    const hExp = (h.scored + a.allowed) / 2, aExp = (a.scored + h.allowed) / 2;
    const total = hExp + aExp, ts = total * 0.19, ps = cfg.base * 0.24;
    const [t0, t1] = cfg.teamLines;
    const teamAtLeast = (exp, line) => pct((exp - (line - 0.5)) / ps, 3, 95);
    const h0 = teamAtLeast(hExp, t0), a0 = teamAtLeast(aExp, t0), h1 = teamAtLeast(hExp, t1, 3, 90), a1 = teamAtLeast(aExp, t1, 3, 90);
    const markets = [
      { id: "winH", label: `${e.home} wins`, pct: homeWin },
      { id: "winA", label: `${e.away} wins`, pct: awayWin },
      ...cfg.totals.map(l => ({ id: `over${l}`, label: `Total ${cfg.unit} over ${l}`, pct: pct((total - l) / ts) })),
      { id: "homeT", label: `${e.home} scores ${t0}+`, pct: h0 },
      { id: "awayT", label: `${e.away} scores ${t0}+`, pct: a0 },
      { id: "eitherB", label: `Either team scores ${t1}+`, pct: Math.max(3, Math.min(95, Math.round(100 - (100 - h1) * (100 - a1) / 100))) },
      { id: "bothT", label: `Both teams score ${t0}+`, pct: Math.max(3, Math.min(95, Math.round(h0 * a0 / 100))) }
    ];
    const none = !h.n && !a.n, mg = marginGroup(e, cfg, homeWin);
    return {
      homeWin, awayWin, markets, groups: mg ? [mg] : [],
      title: `${e.league.toUpperCase()} GAME ESTIMATES`,
      description: none
        ? "No completed games are loaded for these teams yet, so these are league-average estimates with a small home-ground edge. They are estimates, not guarantees."
        : `Based on completed games loaded: ${h.n} for ${e.home} and ${a.n} for ${e.away}. These are estimates, not guarantees.`,
      items: markets.map(m => [m.label, m.pct, oddsFromPct(m.pct)]),
      stats: { home: h, away: a }
    };
  }

  const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

  // Returns { label, pct, odds, key } for a pick, or null when the pick is invalid.
  function quote(e, events, type, value) {
    value = value || {};
    if (type === "winner") {
      const est = estimate(e, events);
      if (!est) return null;
      if (value.winner === "Draw" && est.drawPct != null) return { label: "Result: Draw", pct: est.drawPct, odds: oddsFromPct(est.drawPct), key: "winner:Draw" };
      if (value.winner !== e.home && value.winner !== e.away) return null;
      const p = value.winner === e.home ? est.homeWin : est.awayWin;
      return { label: `Winner: ${value.winner}`, pct: p, odds: oddsFromPct(p), key: `winner:${value.winner}` };
    }
    if (e.league === "Boxing") return null;
    const cfg = CFG[e.league] || {};
    if (type === "race") {
      const est = cfg.race && estimate(e, events), d = est && est.drivers.find(x => x.name === value.driver);
      if (!d) return null;
      const MK = { win: ["to win", d.win], podium: ["to finish on the podium (top 3)", d.podium], top6: ["to finish top 6", d.top6], top10: ["to finish top 10", d.top10] };
      if (value.market === "h2h") {
        const r = est.drivers.find(x => x.name === value.rival);
        if (!r || r.name === d.name) return null;
        const p = Math.max(5, Math.min(95, Math.round(100 * (d.top6 + d.win + 1) / (d.top6 + d.win + r.top6 + r.win + 2))));
        return { label: `${d.name} finishes ahead of ${r.name}`, pct: p, odds: oddsFromPct(p), key: `race:h2h:${d.name}>${r.name}` };
      }
      if (!MK[value.market]) return null;
      return { label: `${d.name} ${MK[value.market][0]}`, pct: MK[value.market][1], odds: oddsFromPct(MK[value.market][1], 60), key: `race:${value.market}:${d.name}` };
    }
    if (cfg.race) return null;
    if (type === "prop") {
      const est = estimate(e, events), g = est && (est.groups || []).find(x => x.id === value.group), o = g && g.options.find(x => x.id === value.option);
      if (!o) return null;
      return { label: `${g.label}: ${o.label}`, pct: o.pct, odds: oddsFromPct(o.pct), key: `prop:${g.id}:${o.id}` };
    }
    if (cfg.fight && type !== "market") return null;
    if (type === "exact") {
      if (!isInt(value.home, 0, 300) || !isInt(value.away, 0, 300)) return null;
      return { label: `Exact score: ${value.home}–${value.away}`, pct: null, odds: FIXED.exact, key: `exact:${value.home}-${value.away}` };
    }
    if (type === "margin") {
      if (!isInt(value.margin, 1, 200) || (value.winner !== e.home && value.winner !== e.away)) return null;
      return { label: `${value.winner} by ${value.margin}`, pct: null, odds: FIXED.margin, key: `margin:${value.winner}:${value.margin}` };
    }
    if (type === "total") {
      if (!isInt(value.total, 0, 500)) return null;
      return { label: `Total score: ${value.total}`, pct: null, odds: FIXED.total, key: `total:${value.total}` };
    }
    if (type === "market") {
      const est = estimate(e, events);
      const m = est && est.markets.find(x => x.id === value.market);
      if (!m || (value.choice !== "yes" && value.choice !== "no")) return null;
      const p = value.choice === "yes" ? m.pct : 100 - m.pct;
      return { label: `${m.label}: ${value.choice.toUpperCase()}`, pct: p, odds: oddsFromPct(p), key: `market:${m.id}:${value.choice}` };
    }
    return null;
  }

  function marketOutcome(id, e) {
    const cfg = CFG[e.league], H = e.homeScore, A = e.awayScore;
    if (cfg.fight && ["dist", "ko", "sub", "r1"].includes(id)) {
      if (!e.method) return null;
      return id === "dist" ? e.method === "DEC" : id === "ko" ? e.method === "KO" : id === "sub" ? e.method === "SUB" : e.method !== "DEC" && e.endRound === 1;
    }
    if (id === "draw") return H === A;
    if (id === "winH") return H > A;
    if (id === "winA") return A > H;
    if (id.startsWith("over")) return H + A > Number(id.slice(4));
    if (id === "homeT") return H >= cfg.teamLines[0];
    if (id === "awayT") return A >= cfg.teamLines[0];
    if (id === "eitherB") return H >= cfg.teamLines[1] || A >= cfg.teamLines[1];
    if (id === "bothT") return H >= cfg.teamLines[0] && A >= cfg.teamLines[0];
    return false;
  }

  // True when the pick won, false when it lost, null when the result can't decide it (the pick is refunded).
  function grade(p, e) {
    const H = e.homeScore, A = e.awayScore, v = p.value || {};
    if (p.type === "race") {
      const pos = n => { const d = (e.results || []).find(x => x.name === n); return d ? d.pos : 999; };
      const at = pos(v.driver);
      if (v.market === "h2h") return at === 999 && pos(v.rival) === 999 ? null : at < pos(v.rival);
      return at <= ({ win: 1, podium: 3, top6: 6, top10: 10 }[v.market] || 0);
    }
    if (p.type === "prop") {
      if (v.group === "margin") { const d = H - A, side = d > 0 ? "H" : "A", band = (CFG[e.league] || {}).band || BAND[e.league]; return d !== 0 && v.option === side + (Math.abs(d) <= band ? "1" : "2"); }
      if (!e.method) return null;
      if (v.group === "method") return v.option === `${H > A ? "H" : "A"}-${e.method}`;
      if (v.group === "round") return v.option === (e.method === "DEC" ? "dist" : `r${e.endRound}`);
      return null;
    }
    if (p.type === "market") { const r = marketOutcome(v.market, e); return r === null ? null : r === (v.choice === "yes"); }
    const winner = H === A ? "Draw" : (H > A ? e.home : e.away);
    if (p.type === "winner") return v.winner === winner;
    if (p.type === "exact") return v.home === H && v.away === A;
    if (p.type === "margin") return v.winner === winner && v.margin === Math.abs(H - A);
    if (p.type === "total") return v.total === H + A;
    return false;
  }


  // ---- Team market: a stock-style view of how each team is trading, built from completed games ----
  // Rating = estimated chance to beat an average team (0-100). Signals compare each team with the league average.
  // These are summaries of past results, not guarantees. Payout multipliers already come from the same model.
  function teamMarket(events, league) {
    const cfg = CFG[league];
    if (!cfg || cfg.fight || cfg.race) return [];
    const byDate = (a, b) => new Date(a.date || 0) - new Date(b.date || 0);
    const all = events.filter(x => x.league === league);
    const finals = all.filter(isFinal).sort(byDate);
    const leagueAvg = finals.length ? finals.reduce((t, g) => t + g.homeScore + g.awayScore, 0) / (2 * finals.length) : cfg.base;
    const power = s => (s.scored - s.allowed) / cfg.winScale + (s.winPct - 0.5) * 1.2;
    const rate = p => Math.round(100 / (1 + Math.exp(-p)));
    const names = new Set();
    all.forEach(x => { names.add(x.home); names.add(x.away); });
    const upcoming = all.filter(x => x.status === "upcoming").sort(byDate);
    const call = (v, buyAt, sellAt, higherIsBetter = true) => {
      const good = higherIsBetter ? v >= buyAt : v <= buyAt, bad = higherIsBetter ? v <= sellAt : v >= sellAt;
      return good ? "BUY" : bad ? "SELL" : "HOLD";
    };
    return [...names].map(name => {
      const games = finals.filter(g => g.home === name || g.away === name);
      const n = games.length;
      const nx = upcoming.find(g => g.home === name || g.away === name);
      const next = nx ? { id: nx.id, opponent: nx.home === name ? nx.away : nx.home, home: nx.home === name, date: nx.date } : null;
      if (!n) return { name, league, n: 0, rating: null, history: [], next, lowData: true, signals: [] };
      let sc = 0, al = 0, w = 0;
      const hist = [], res = [];
      games.forEach((g, i) => {
        const home = g.home === name, own = home ? g.homeScore : g.awayScore, opp = home ? g.awayScore : g.homeScore;
        sc += own; al += opp; if (own > opp) w++;
        res.push({ own, opp, win: own > opp });
        const k = i + 1;
        hist.push(rate(power({ scored: sc / k, allowed: al / k, winPct: w / k })));
      });
      const last = res.slice(-5), lw = last.filter(r => r.win).length / last.length;
      const recent = rate(power({ scored: last.reduce((t, r) => t + r.own, 0) / last.length, allowed: last.reduce((t, r) => t + r.opp, 0) / last.length, winPct: lw }));
      const rating = hist[n - 1], back = Math.min(3, n - 1), change = rating - hist[n - 1 - back];
      const scored = sc / n, allowed = al / n, winPct = w / n;
      const form = res.slice(-5).map(r => r.win ? "W" : (r.own === r.opp ? "D" : "L")).join("");
      const lowData = n < 3;
      const signals = lowData ? [] : [
        { key: "win", label: "To win", call: call(rating * 0.6 + recent * 0.4, 62, 38), note: `${w}-${n - w} record · rates ${rating}/100 vs an average team` },
        { key: "score", label: "Scoring", call: call(scored / leagueAvg, 1.08, 0.92), note: `${scored.toFixed(1)} per game (league average ${leagueAvg.toFixed(1)})` },
        { key: "defence", label: "Defence", call: call(allowed / leagueAvg, 0.92, 1.08, false), note: `${allowed.toFixed(1)} conceded per game (league average ${leagueAvg.toFixed(1)})` },
        { key: "form", label: "Form", call: call(lw - winPct, 0.2, -0.2), note: `Last ${last.length}: ${form} (${Math.round(lw * 100)}% wins vs ${Math.round(winPct * 100)}% all season)` }
      ];
      return { name, league, n, rating, change, recent, scored, allowed, winPct, form, history: hist.slice(-12), next, lowData, signals };
    });
  }

  // League table built from finished games: played, won, drawn, lost, for, against, points (3 for a win, 1 for a draw), form.
  function standings(events, league) {
    const rows = {}, row = n => rows[n] || (rows[n] = { team: n, p: 0, w: 0, d: 0, l: 0, pf: 0, pa: 0, pts: 0, form: [] });
    events.filter(x => x.league === league && isFinal(x)).sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0)).forEach(g => {
      [[g.home, g.homeScore, g.awayScore], [g.away, g.awayScore, g.homeScore]].forEach(([n, f, a]) => {
        const r = row(n); r.p++; r.pf += f; r.pa += a;
        if (f > a) { r.w++; r.pts += 3; r.form.push("W"); } else if (f < a) { r.l++; r.form.push("L"); } else { r.d++; r.pts += 1; r.form.push("D"); }
      });
    });
    return Object.values(rows).map(r => ({ ...r, diff: r.pf - r.pa, pct: r.p ? r.w / r.p : 0, form: r.form.slice(-5) }))
      .sort((a, b) => b.pts - a.pts || b.pct - a.pct || b.diff - a.diff || a.team.localeCompare(b.team));
  }
  // Season driver standings from finished races (F1-style points for the top 10).
  function driverStandings(events, league) {
    const t = {};
    events.filter(x => x.league === league && x.kind === "race" && x.results && x.results.length).forEach(r => r.results.forEach(d => {
      const x = t[d.name] || (t[d.name] = { name: d.name, team: d.team, country: d.country, pts: 0, wins: 0, podiums: 0, races: 0 });
      x.pts += POINTS[d.pos - 1] || 0; x.races++; if (d.pos === 1) x.wins++; if (d.pos <= 3) x.podiums++;
    }));
    return Object.values(t).sort((a, b) => b.pts - a.pts || b.wins - a.wins);
  }

  return { CFG, FIXED, estimate, quote, grade, isSettled, oddsFromPct, teamStats, teamMarket, standings, driverStandings, POINTS };
});
