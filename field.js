/* VANTASY field view (browser only): football field, hockey rink and AFL ovals.
   Player dots are placed by listed position from the roster or team sheet. Pre-snap and on-ice alignments are
   not published by the data providers, so dots are an illustration, while the line of scrimmage, first-down
   line and down & distance are live data when the game is in progress. */
(function (root) {
  "use strict";
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const HOME = "#2a6df4", AWAY = "#e8504d";
  const ord = n => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)]);
  const short = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

  function token(x, y, color, p, label) {
    return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><title>${p ? esc(p.name) + " · " + esc(p.pos || label) : esc(label) + " (not available)"}</title>
      <circle r="18" fill="${p ? color : "rgba(0,0,0,.28)"}" stroke="${p ? "#fff" : "rgba(255,255,255,.55)"}" stroke-width="2"${p ? "" : ' stroke-dasharray="3 3"'}/>
      <text y="5.5" text-anchor="middle" class="fv-n">${p ? esc(p.jersey || "·") : ""}</text><text y="36" text-anchor="middle" class="fv-p">${esc(label)}</text></g>`;
  }
  const pool = (lineup, side) => lineup ? (lineup.starters[side] || []).concat(lineup.roster[side] || []) : [];
  function fill(list, slots) { // each slot takes the first unused player whose position matches
    const used = new Set();
    return slots.map(s => { const p = list.find(x => !used.has(x) && s.re.test(String(x.pos || "").toUpperCase())); if (p) used.add(p); return p || null; });
  }
  const legend = e => `<div class="fv-legend"><span><i style="background:${HOME}"></i>${esc(e.home)} (home)</span><span><i style="background:${AWAY}"></i>${esc(e.away)} (away)</span></div>`;

  /* ---------- football ---------- */
  const OFF = [
    ["C", /^C$/, 2, 0], ["LG", /^(G|OG|LG)$/, 2, -46], ["RG", /^(G|OG|RG)$/, 2, 46], ["LT", /^(T|OT|LT)$/, 2, -92], ["RT", /^(T|OT|RT)$/, 2, 92],
    ["TE", /^TE$/, 2, 138], ["WR", /^WR$/, 2, -220], ["WR", /^WR$/, 2, 220], ["WR", /^WR$/, 5, -160], ["QB", /^QB$/, 6, 0], ["RB", /^(RB|HB|FB)$/, 10.5, 0]
  ].map(a => ({ label: a[0], re: a[1], d: a[2], y: a[3] }));
  const DEF = [
    ["DE", /^(DE|EDGE|OLB)$/, 2.6, -114], ["DT", /^(DT|NT|DL)$/, 2.6, -38], ["DT", /^(DT|NT|DL)$/, 2.6, 38], ["DE", /^(DE|EDGE|OLB)$/, 2.6, 114],
    ["LB", /^(LB|ILB|MLB|OLB)$/, 6.5, -90], ["LB", /^(LB|ILB|MLB|OLB)$/, 6.5, 0], ["LB", /^(LB|ILB|MLB|OLB)$/, 6.5, 90],
    ["CB", /^CB$/, 7, -220], ["CB", /^CB$/, 7, 220], ["S", /^(S|SS|FS|DB)$/, 14, -100], ["S", /^(S|SS|FS|DB)$/, 14, 100]
  ].map(a => ({ label: a[0], re: a[1], d: a[2], y: a[3] }));

  function football(e, lineup) {
    const s = e.situation, CY = 296.5, X = yd => 100 + yd * 10;
    const offSide = s && s.possessionId != null && String(s.possessionId) === String(e.awayId) ? "away" : "home";
    const defSide = offSide === "home" ? "away" : "home", dir = offSide === "home" ? 1 : -1;
    const los = s && s.x != null ? s.x : 50, lx = X(los);
    let svg = `<svg viewBox="0 0 1200 593" class="fv-svg" role="img" aria-label="American football field showing player positions"><rect x="0" y="30" width="1200" height="533" fill="#1d6a39"/>
      <rect x="0" y="30" width="100" height="533" fill="${HOME}" opacity=".8"/><rect x="1100" y="30" width="100" height="533" fill="${AWAY}" opacity=".8"/>`;
    for (let yd = 0; yd <= 100; yd += 5) svg += `<line x1="${X(yd)}" y1="30" x2="${X(yd)}" y2="563" stroke="#fff" stroke-opacity="${yd % 10 ? .35 : .7}" stroke-width="${yd === 0 || yd === 100 ? 4 : yd % 10 ? 1.5 : 2.5}"/>`;
    for (let yd = 10; yd <= 90; yd += 10) svg += `<text x="${X(yd)}" y="92" text-anchor="middle" class="fv-yd">${Math.min(yd, 100 - yd)}</text><text x="${X(yd)}" y="540" text-anchor="middle" class="fv-yd">${Math.min(yd, 100 - yd)}</text>`;
    svg += `<text transform="translate(58 296.5) rotate(-90)" text-anchor="middle" class="fv-ez">${esc(short(e.home, 22).toUpperCase())}</text><text transform="translate(1142 296.5) rotate(90)" text-anchor="middle" class="fv-ez">${esc(short(e.away, 22).toUpperCase())}</text>`;
    svg += `<line x1="${lx}" y1="30" x2="${lx}" y2="563" stroke="#2f9bff" stroke-width="5"/>`;
    if (s && s.fdX != null) svg += `<line x1="${X(s.fdX)}" y1="30" x2="${X(s.fdX)}" y2="563" stroke="#ffd400" stroke-width="5"/>`;
    const offP = fill(pool(lineup, offSide), OFF), defP = fill(pool(lineup, defSide), DEF);
    OFF.forEach((sl, i) => { svg += token(lx - dir * sl.d * 10, CY + sl.y, offSide === "home" ? HOME : AWAY, offP[i], sl.label); });
    DEF.forEach((sl, i) => { svg += token(lx + dir * sl.d * 10, CY + sl.y, defSide === "home" ? HOME : AWAY, defP[i], sl.label); });
    svg += `<polygon points="${dir > 0 ? `${lx - 22},46 ${lx - 6},56 ${lx - 22},66` : `${lx + 22},46 ${lx + 6},56 ${lx + 22},66`}" fill="#fff"/></svg>`;
    let bar = "";
    if (s) {
      const owner = offSide === "home" ? e.home : e.away;
      bar = `<div class="down-bar"><b>${s.down ? ord(s.down) : ""} &amp; ${s.distance || "goal"}</b><span>${esc(s.text || "")}</span><span>${esc(owner)} have the ball, attacking ${dir > 0 ? "right" : "left"}</span>${s.isRedZone ? '<em class="rz">RED ZONE</em>' : ""}${s.homeTimeouts != null ? `<span>Timeouts: ${esc(e.home)} ${s.homeTimeouts} · ${esc(e.away)} ${s.awayTimeouts ?? "?"}</span>` : ""}</div>`;
    } else if (e.status === "live") bar = `<div class="down-bar"><span>Down and distance are not available for this game right now.</span></div>`;
    const note = s ? "Blue line = line of scrimmage, yellow line = first down. Player dots are roster players placed by position, not their exact snap alignment."
      : "Projected base formation from each team's roster, shown at midfield. The line of scrimmage, first-down line and down appear here while a game is live.";
    return `${bar}${legend(e)}${svg}<p class="muted small">${note}</p>`;
  }

  /* ---------- ice hockey ---------- */
  const RINK = [["G", /^G$/, 118, 220], ["LD", /^D$/, 250, 150], ["RD", /^D$/, 250, 290], ["C", /^C$/, 400, 220], ["LW", /^(LW|W)$/, 420, 105], ["RW", /^(RW|W)$/, 420, 335]]
    .map(a => ({ label: a[0], re: a[1], x: a[2], y: a[3] }));
  function rink(e, lineup) {
    let svg = `<svg viewBox="0 0 1000 440" class="fv-svg" role="img" aria-label="Ice hockey rink showing player positions">
      <rect x="50" y="29" width="900" height="382" rx="110" fill="#eaf4fb" stroke="#7d93a6" stroke-width="5"/>
      <circle cx="500" cy="220" r="64" fill="none" stroke="#2a62c9" stroke-width="3"/><circle cx="500" cy="220" r="7" fill="#2a62c9"/>
      <line x1="500" y1="29" x2="500" y2="411" stroke="#d33" stroke-width="7"/>
      <line x1="387" y1="29" x2="387" y2="411" stroke="#2a62c9" stroke-width="7"/><line x1="613" y1="29" x2="613" y2="411" stroke="#2a62c9" stroke-width="7"/>
      <line x1="100" y1="34" x2="100" y2="406" stroke="#d33" stroke-width="2.5"/><line x1="900" y1="34" x2="900" y2="406" stroke="#d33" stroke-width="2.5"/>
      <rect x="86" y="206" width="14" height="28" fill="none" stroke="#555" stroke-width="3"/><rect x="900" y="206" width="14" height="28" fill="none" stroke="#555" stroke-width="3"/>
      <path d="M100 190A30 30 0 0 1 100 250Z" fill="#9cc7ee" stroke="#d33" stroke-width="2"/><path d="M900 190A30 30 0 0 0 900 250Z" fill="#9cc7ee" stroke="#d33" stroke-width="2"/>
      <circle cx="190" cy="121" r="52" fill="none" stroke="#d33" stroke-width="2"/><circle cx="190" cy="319" r="52" fill="none" stroke="#d33" stroke-width="2"/>
      <circle cx="810" cy="121" r="52" fill="none" stroke="#d33" stroke-width="2"/><circle cx="810" cy="319" r="52" fill="none" stroke="#d33" stroke-width="2"/></svg>`;
    const hp = fill(pool(lineup, "home"), RINK), ap = fill(pool(lineup, "away"), RINK);
    let toks = "";
    RINK.forEach((sl, i) => { toks += token(sl.x, sl.y, HOME, hp[i], sl.label) + token(1000 - sl.x, sl.y, AWAY, ap[i], sl.label); });
    svg = svg.replace("</svg>", toks + "</svg>");
    return `${legend(e)}${svg}<p class="muted small">Projected lines: one goalie, two defencemen, a centre and two wingers per team, placed by listed position. The ice view does not show live play.</p>`;
  }

  /* ---------- AFL (one oval per team, 18 on the ground) ---------- */
  const AFL = [["BP", 62, 80], ["FB", 62, 170], ["BP", 62, 260], ["HBF", 130, 65], ["CHB", 130, 170], ["HBF", 130, 275], ["W", 200, 50], ["C", 200, 170], ["W", 200, 290],
    ["HFF", 332, 65], ["CHF", 332, 170], ["HFF", 332, 275], ["FP", 425, 80], ["FF", 425, 170], ["FP", 425, 260], ["RK", 266, 112], ["RR", 266, 170], ["R", 266, 228]]
    .map(a => ({ label: a[0], x: a[1], y: a[2] }));
  function oval(name, color, players, confirmed) {
    let svg = `<svg viewBox="0 0 520 340" class="fv-svg" role="img" aria-label="${esc(name)} AFL team positions"><ellipse cx="260" cy="170" rx="240" ry="155" fill="#2d7a42" stroke="#fff" stroke-width="3"/>
      <circle cx="260" cy="170" r="24" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="2"/><rect x="24" y="152" width="16" height="36" fill="none" stroke="#fff" stroke-opacity=".6"/><rect x="480" y="152" width="16" height="36" fill="none" stroke="#fff" stroke-opacity=".6"/>`;
    AFL.forEach((sl, i) => { svg += token(sl.x, sl.y, color, confirmed ? players[i] || null : null, sl.label); });
    const bench = confirmed ? players.slice(18) : [];
    return `<div class="fv-oval"><h4>${esc(name)}</h4>${svg}${bench.length ? `<p class="muted small">Interchange: ${bench.map(p => `#${esc(p.jersey || "?")} ${esc(p.name)}`).join(", ")}</p>` : ""}</div>`;
  }
  function afl(e, lineup) {
    const ok = side => !!(lineup && lineup.confirmed && (lineup.starters[side] || []).length >= 10);
    const note = ok("home") || ok("away") ? "Positions follow the order of the official team sheet (backs, half-backs, centre line, half-forwards, forwards, followers)."
      : "Team sheets are not announced yet. AFL clubs usually name their teams about 24 hours before the first bounce.";
    return `<div class="fv-ovals">${oval(e.home, HOME, lineup ? lineup.starters.home : [], ok("home"))}${oval(e.away, AWAY, lineup ? lineup.starters.away : [], ok("away"))}</div><p class="muted small">${note}</p>`;
  }

  root.VantasyField = {
    render(e, lineup) {
      if (e.league === "NFL" || e.league === "College Football") return football(e, lineup);
      if (e.league === "NHL") return rink(e, lineup);
      if (e.league === "AFL") return afl(e, lineup);
      return null;
    }
  };
})(window);
