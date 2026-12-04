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
    "A-League": { base: 1.5, homeAdv: 0.2, winScale: 1.2, totals: [1.5, 2.5, 3.5], teamLines: [1, 2], unit: "goals", soccer: true }
  };
  const FIXED = { exact: 25, margin: 10, total: 12 }; // fixed payout multipliers
  const PAYOUT_RATE = 0.95;

  const pct = (x, lo = 5, hi = 95) => Math.max(lo, Math.min(hi, Math.round(100 / (1 + Math.exp(-x)))));
  const oddsFromPct = p => Math.max(1.05, Math.min(25, Math.round((PAYOUT_RATE * 100 / p) * 100) / 100));
  const isFinal = e => e.status === "finished" && Number.isFinite(e.homeScore) && Number.isFinite(e.awayScore);

  function teamStats(events, league, name, cfg) {
    const games = events.filter(x => x.league === league && isFinal(x) && (x.home === name || x.away === name))
      .sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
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

  function estimate(e, events) {
    if (e.league === "Boxing") return boxing(e);
    const cfg = CFG[e.league];
    if (!cfg) return null;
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
    const none = !h.n && !a.n;
    return {
      homeWin, awayWin, markets,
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

  // True when the pick won. Only call with a final event that has scores.
  function grade(p, e) {
    const H = e.homeScore, A = e.awayScore, v = p.value || {};
    const winner = H === A ? "Draw" : (H > A ? e.home : e.away);
    if (p.type === "winner") return v.winner === winner;
    if (p.type === "exact") return v.home === H && v.away === A;
    if (p.type === "margin") return v.winner === winner && v.margin === Math.abs(H - A);
    if (p.type === "total") return v.total === H + A;
    if (p.type === "market") return marketOutcome(v.market, e) === (v.choice === "yes");
    return false;
  }


  // ---- Team market: a stock-style view of how each team is trading, built from completed games ----
  // Rating = estimated chance to beat an average team (0-100). Signals compare each team with the league average.
  // These are summaries of past results, not guarantees. Payout multipliers already come from the same model.
  function teamMarket(events, league) {
    const cfg = CFG[league];
    if (!cfg) return [];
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

  return { CFG, FIXED, estimate, quote, grade, oddsFromPct, teamStats, teamMarket };
});
