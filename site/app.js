"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (v, d = 1) => (v == null || Number.isNaN(v) ? "–" : Number(v).toFixed(d));

const S = { players: [], byId: {}, teams: {}, meta: {}, scoring: {}, trends: { dates: [], players: {} }, history: {},
  sort: { k: "score", asc: false }, compare: [], view: [], viewById: {}, gw: null, win: null };
const TIER_ICON = { redhot: "🔥", hot: "♨️", warm: "☀️", lukewarm: "🌤", meh: "🧊", unrated: "·" };
const COMP_ORDER = ["attack", "finishing", "defence", "form", "minutes", "fixtures", "value"];
const COMP_SHORT = { attack: "Attack", finishing: "Finishing", defence: "Defence", form: "Form", minutes: "Minutes", fixtures: "Fixtures", value: "Value" };
const STATUS = { d: "Doubtful", i: "Injured", s: "Suspended", u: "Unavailable", n: "Not in squad" };

async function load() {
  const get = (f) => fetch(`data/${f}`).then((r) => { if (!r.ok) throw new Error(f); return r.json(); });
  const [players, teams, meta, scoring, trends] = await Promise.all(
    ["players.json", "teams.json", "meta.json", "scoring.json", "trends.json"].map(get));
  Object.assign(S, { players, meta, scoring, trends });
  teams.forEach((t) => (S.teams[t.id] = t));
  players.forEach((p) => (S.byId[p.id] = p));
  S.gw = await get("gw_stats.json").catch(() => null);
  get("history.json").then((h) => (S.history = h)).catch(() => {});
}

const tierLabel = (k) => (S.scoring.tiers.find((t) => t.key === k) || { label: "Not enough minutes" }).label;
const tierChip = (k) => `<span class="tier tier-${k}"><span class="dot"></span>${TIER_ICON[k]} ${esc(tierLabel(k))}</span>`;
const team = (id) => S.teams[id] || { short: "?", name: "?" };

function fixtureChips(teamId, n = 5) {
  const t = team(teamId), gws = S.meta.fixture_gws || [];
  return `<span class="fx">${gws.slice(0, n).map((gw) => {
    const fx = (t.run || []).filter((r) => r.gw === gw);
    if (!fx.length) return `<span class="fdr-blank" title="GW${gw}: blank">–</span>`;
    return fx.map((r) => {
      const o = team(r.opp).short;
      return `<span class="fdr-${r.fdr}" title="GW${gw}: ${esc(team(r.opp).name)} (${r.home ? "home" : "away"}), FDR ${r.fdr}">${r.home ? o : o.toLowerCase()}</span>`;
    }).join("");
  }).join("")}</span>`;
}

function flags(p) {
  let s = "";
  if (p.status && p.status !== "a") s += `<span class="flag ${p.status}" title="${esc(p.news)}">${p.status === "d" ? p.chance + "%" : esc(STATUS[p.status] || p.status)}</span>`;
  if (p.pen === 1) s += `<span class="flag sp" title="First-choice penalty taker">PEN</span>`;
  return s;
}


/* ---------- Gameweek window: rescoring for any GW range ---------- */
// Mirrors pipeline/scoring.py, but on stats summed over the chosen gameweeks.
// The full-season window uses the pipeline's own scores unchanged.
function pctMap(entries) {
  const items = [...entries].sort((a, b) => a[1] - b[1]), n = items.length, out = {};
  for (let i = 0; i < n;) {
    let j = i; while (j + 1 < n && items[j + 1][1] === items[i][1]) j++;
    const pct = (100 * ((i + j) / 2 + 0.5)) / n;
    for (let q = i; q <= j; q++) out[items[q][0]] = pct;
    i = j + 1;
  }
  return out;
}
const tierFor = (heat) => (S.scoring.tiers.find((t) => heat >= t.min) || S.scoring.tiers[S.scoring.tiers.length - 1]).key;
const lastGw = () => (S.gw ? S.gw.gws[S.gw.gws.length - 1] : S.meta.last_gw);
const isSeason = (w) => !w || (w.from === 1 && w.to === lastGw());

function computeWindow(from, to) {
  const sc = S.scoring, G = S.gw, F = Object.fromEntries(G.fields.map((f, i) => [f, i]));
  const i0 = G.gws.indexOf(from), i1 = G.gws.indexOf(to), n = i1 - i0 + 1;
  const k = Math.min(sc.recent_gws, n), r0 = i1 - k + 1, prior = sc.conversion_prior;
  const minMin = Math.max(Math.min(sc.min_minutes_base, 90 * n * 0.5), sc.min_minutes_share * 90 * n);
  const zero = () => G.fields.map(() => 0);
  const out = S.players.map((p) => {
    const rows = G.players[String(p.id)] || [], t = zero(), r = zero();
    for (let i = i0; i <= i1; i++) {
      const row = rows[i]; if (!row) continue;
      row.forEach((v, j) => { t[j] += v; if (i >= r0) r[j] += v; });
    }
    const T = (f) => t[F[f]], R = (f) => r[F[f]], n90 = T("mins") / 90, per90 = (v) => (n90 ? v / n90 : 0);
    const metrics = {
      xg90: per90(T("xg")), xa90: per90(T("xa")), xgi90: per90(T("xg") + T("xa")), ga90: per90(T("g") + T("a")),
      g_conv: (T("g") + prior) / (T("xg") + prior), a_conv: (T("a") + prior) / (T("xa") + prior),
      cs90: per90(T("cs")), gc90: per90(T("gc")), xgc90: per90(T("xgc")), saves90: per90(T("saves")), dc90: per90(T("dc")),
      recent_ppg: R("pts") / k, fpl_form: R("pts") / k,
      recent_xgi90: R("mins") >= 90 ? (R("xg") + R("xa")) / (R("mins") / 90) : 0,
      pts_per_m: T("pts") / p.price, recent_pts_per_m: R("pts") / p.price,
    };
    return Object.assign({}, p, {
      pts: T("pts"), g: T("g"), a: T("a"), xg: T("xg"), xa: T("xa"), mins: T("mins"), starts: T("starts"),
      cs: T("cs"), gc: T("gc"), xgc: T("xgc"), saves: T("saves"), dc: T("dc"),
      recent: { pts: R("pts"), mins: R("mins"), xgi: R("xg") + R("xa") }, metrics, eligible: T("mins") >= minMin,
      _ss: Math.min(1, T("mins") / (90 * n)), _rs: Math.min(1, R("mins") / (90 * k)),
    });
  });
  for (const pos of ["GK", "DEF", "MID", "FWD"]) {
    const all = out.filter((p) => p.pos === pos), pool = all.filter((p) => p.eligible), w = sc.weights[pos];
    const names = new Set(); Object.values(sc.mix).forEach((m) => Object.keys(m[pos] || {}).forEach((x) => names.add(x)));
    const pcts = {};
    names.forEach((nm) => (pcts[nm] = pctMap(pool.map((p) => [p.id, sc.lower_is_better.includes(nm) ? -p.metrics[nm] : p.metrics[nm]]))));
    all.forEach((p) => {
      const comps = {};
      for (const [c, mix] of Object.entries(sc.mix)) if (mix[pos]) comps[c] = Object.entries(mix[pos]).reduce((s, [nm, sh]) => s + sh * (pcts[nm][p.id] || 0), 0);
      comps.minutes = 100 * (0.4 * p._ss + 0.6 * p._rs);
      comps.fixtures = team(p.team).ease;
      const tw = Object.values(w).reduce((a, b) => a + b, 0);
      p.composite = Object.keys(w).reduce((s, c) => s + w[c] * (comps[c] || 0), 0) / tw;
      p.score = p.composite * p.avail;
      p.components = Object.fromEntries(Object.entries(comps).filter(([c]) => w[c]));
      p.pct = Object.fromEntries([...names].filter((nm) => pcts[nm][p.id] != null).map((nm) => [nm, pcts[nm][p.id]]));
    });
    const heat = pctMap(pool.map((p) => [p.id, p.score]));
    all.forEach((p) => { p.heat = p.eligible ? heat[p.id] : null; p.tier = p.eligible ? tierFor(p.heat) : "unrated"; });
  }
  return out;
}

function gwDate(gw) {
  const e = (S.meta.events || []).find((x) => x.id === gw);
  return e ? new Date(e.deadline).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "";
}

function setWindow(from, to) {
  if (!S.gw) { S.view = S.players; S.win = null; }
  else {
    const L = lastGw();
    from = Math.max(1, Math.min(from, L)); to = Math.max(from, Math.min(to, L));
    S.win = { from, to };
    S.view = isSeason(S.win) ? S.players : computeWindow(from, to);
    $("#w-from").value = from; $("#w-to").value = to;
    const n = to - from + 1, key = isSeason(S.win) ? "all" : String(n);
    $$("#w-presets button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.n === key && to === L)));
    $("#w-label").textContent = `GW${from}–${to} · ${gwDate(from)} to ${gwDate(to)} deadlines · ${n} gameweek${n === 1 ? "" : "s"}` +
      (isSeason(S.win) ? "" : " · scores recalculated for this window (fixtures and availability stay current)");
  }
  S.viewById = Object.fromEntries(S.view.map((p) => [p.id, p]));
  renderHotlist(); renderBoard(); renderCompare();
}

/* ---------- Heat board ---------- */
function filtered() {
  const q = $("#f-search").value.trim().toLowerCase();
  const pos = $("#f-pos [aria-pressed=true]").dataset.v;
  const maxP = parseFloat($("#f-price").value) || 99;
  const tier = $("#f-tier").value, tm = $("#f-team").value;
  const rated = $("#f-rated").checked, fit = $("#f-fit").checked;
  return S.view.filter((p) =>
    (!pos || p.pos === pos) && p.price <= maxP && (!tier || p.tier === tier) && (!tm || p.team == tm) &&
    (!rated || p.tier !== "unrated") && (!fit || p.status === "a") &&
    (!q || p.name.toLowerCase().includes(q) || p.full_name.toLowerCase().includes(q) || team(p.team).name.toLowerCase().includes(q)));
}

function renderBoard() {
  const { k, asc } = S.sort;
  const val = (p) => (k === "name" ? p.name : k === "heat" ? (p.heat ?? -1) : p[k] ?? -1);
  const rows = filtered().sort((a, b) => {
    const va = val(a), vb = val(b);
    const c = typeof va === "string" ? va.localeCompare(vb) : va - vb;
    return (asc ? c : -c) || b.score - a.score;
  });
  $$("#board th[data-k]").forEach((th) => th.classList.toggle("sorted", th.dataset.k === k));
  $$("#board th[data-k]").forEach((th) => th.classList.toggle("asc", th.dataset.k === k && asc));
  const shown = rows.slice(0, 300);
  $("#board tbody").innerHTML = shown.map((p, i) => {
    const w = S.scoring.weights[p.pos];
    const mini = COMP_ORDER.filter((c) => w[c]).map((c) =>
      `<i style="height:${Math.max(2, (p.components[c] || 0) * 0.22)}px" data-tip="${COMP_SHORT[c]}: ${fmt(p.components[c], 0)} (weight ${w[c]}%)"></i>`).join("");
    return `<tr data-id="${p.id}">
      <td class="muted">${i + 1}</td>
      <td class="l pl"><span class="nm">${esc(p.name)}</span>${flags(p)}<div class="meta">${team(p.team).short} · ${p.pos}</div></td>
      <td>${fmt(p.price)}</td><td>${fmt(p.own)}</td>
      <td class="l"><div class="heatcell"><span class="heatbar"><i class="bg-${p.tier}" style="width:${p.heat ?? 0}%"></i></span>${tierChip(p.tier)}</div></td>
      <td><b>${fmt(p.score, 0)}</b></td>
      <td class="l"><span class="mini">${mini}</span></td>
      <td>${p.pts}</td><td>${fmt(p.form)}</td>
      <td>${p.g} / ${fmt(p.xg)}</td><td>${p.a} / ${fmt(p.xa)}</td>
      <td class="l">${fixtureChips(p.team)}</td></tr>`;
  }).join("");
  $("#board-count").textContent = `${rows.length} players${rows.length > shown.length ? `, showing the top ${shown.length}` : ""}. Click a row for the full breakdown. Hover the mini bars for each component.`;
}

function renderHotlist() {
  const card = (pos, title) => {
    const top = S.view.filter((p) => p.pos === pos && p.tier !== "unrated").sort((a, b) => b.score - a.score).slice(0, 5);
    return `<div class="card"><h3>${title}</h3>${top.map((p) => `<div class="hot-row" data-id="${p.id}">
      <span><span class="nm">${esc(p.name)}</span> <span class="muted">${team(p.team).short} £${fmt(p.price)}</span></span>
      <span>${TIER_ICON[p.tier]} <b>${fmt(p.score, 0)}</b></span></div>`).join("")}</div>`;
  };
  $("#hotlist").innerHTML = card("GK", "Goalkeepers") + card("DEF", "Defenders") + card("MID", "Midfielders") + card("FWD", "Forwards");
}

/* ---------- Player drawer ---------- */
function sparkline(values, { w = 240, h = 56, label = "", f = (v) => v } = {}) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (pts.length < 2) return `<p class="muted">${label}: building up, needs at least 2 daily snapshots.</p>`;
  const vs = pts.map(([, v]) => v), lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const x = (i) => 4 + (i / (values.length - 1)) * (w - 8), y = (v) => h - 14 - ((v - lo) / span) * (h - 24);
  const d = pts.map(([i, v], j) => `${j ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const [li, lv] = pts[pts.length - 1];
  return `<svg width="${w}" height="${h}" role="img" aria-label="${label}"><path d="${d}" fill="none" stroke="var(--seq)" stroke-width="2"/>
    <circle cx="${x(li)}" cy="${y(lv)}" r="4" fill="var(--seq)" stroke="var(--surface-1)" stroke-width="2"/>
    <text x="4" y="${h - 2}">${label}: ${f(vs[0])} → ${f(lv)}</text></svg>`;
}

function gwBars(hist) {
  if (!hist || !hist.length) return `<p class="muted">No matches yet.</p>`;
  const w = 480, h = 120, bw = (w - 20) / hist.length, max = Math.max(10, ...hist.map((g) => g.pts));
  const y = (v) => h - 22 - (v / max) * (h - 34);
  return `<svg width="100%" viewBox="0 0 ${w} ${h}" role="img" aria-label="Points per gameweek">
    <line x1="10" x2="${w - 10}" y1="${h - 22}" y2="${h - 22}" stroke="var(--grid)"/>
    ${hist.map((g, i) => {
      const x = 10 + i * bw + 3, top = y(Math.max(0, g.pts)), opp = team(g.opp).short;
      const tip = `GW${g.gw} vs ${opp} (${g.home ? "H" : "A"}): ${g.pts} pts, ${g.min}′, ${g.g}G ${g.a}A, xG ${g.xg} xA ${g.xa}${g.bonus ? `, ${g.bonus} bonus` : ""}`;
      return `<g data-tip="${esc(tip)}"><rect x="${x - 3}" y="0" width="${bw}" height="${h}" fill="transparent"/>
        <rect x="${x}" y="${top}" width="${bw - 6}" height="${Math.max(2, h - 22 - top)}" rx="3" fill="${g.min ? "var(--seq)" : "var(--grid)"}"/>
        <text x="${x + (bw - 6) / 2}" y="${top - 4}" text-anchor="middle" style="fill:var(--text-primary)">${g.pts}</text>
        <text x="${x + (bw - 6) / 2}" y="${h - 8}" text-anchor="middle">GW${g.gw} ${g.home ? opp : opp.toLowerCase()}</text></g>`;
    }).join("")}</svg>`;
}

function openPlayer(id) {
  const p = S.viewById[id]; if (!p) return;
  const w = S.scoring.weights[p.pos], mix = S.scoring.mix, labels = S.scoring.metric_labels;
  const tr = S.trends.players[String(id)] || { price: [], own: [], heat: [] };
  const comps = COMP_ORDER.filter((c) => w[c]).map((c) => `<div class="comp"><span>${COMP_SHORT[c]}</span>
    <span class="bar"><i style="width:${p.components[c] || 0}%"></i></span><b>${fmt(p.components[c], 0)}</b><span class="w">×${w[c]}%</span></div>`).join("");
  const metricRows = COMP_ORDER.filter((c) => mix[c] && mix[c][p.pos] && w[c]).flatMap((c) =>
    Object.keys(mix[c][p.pos]).map((m) => `<tr><td class="l">${esc(labels[m])}</td><td>${fmt(p.metrics[m], 2)}</td>
      <td class="muted">${p.pct[m] != null ? fmt(p.pct[m], 0) + "th pct" : "–"}</td></tr>`)).join("");
  $("#drawer-body").innerHTML = `
    <h2 id="d-title">${esc(p.full_name)}</h2>
    <div class="muted">${esc(team(p.team).name)} · ${p.pos} · £${fmt(p.price)}m · owned by ${fmt(p.own)}%</div>
    <div style="margin-top:8px">${tierChip(p.tier)} ${flags(p)}</div>
    ${p.news ? `<div class="news">${esc(p.news)}</div>` : ""}
    <div class="kpis">
      <div class="kpi"><b>${fmt(p.score, 0)}</b><span>Heat score</span></div>
      <div class="kpi"><b>${p.heat == null ? "–" : fmt(p.heat, 0)}</b><span>Heat percentile (${p.pos})</span></div>
      <div class="kpi"><b>${p.pts}</b><span>${isSeason(S.win) ? "Season points" : "Points in window"}</span></div>
      <div class="kpi"><b>${fmt(p.form)}</b><span>Form</span></div>
      <div class="kpi"><b>${p.g} / ${fmt(p.xg)}</b><span>Goals / xG</span></div>
      <div class="kpi"><b>${p.a} / ${fmt(p.xa)}</b><span>Assists / xA</span></div>
      <div class="kpi"><b>${p.mins}</b><span>Minutes (${p.starts} starts)</span></div>
      <div class="kpi"><b>${p.pos === "GK" || p.pos === "DEF" ? `${p.cs} / ${p.gc}` : p.bonus}</b><span>${p.pos === "GK" || p.pos === "DEF" ? "Clean sheets / conceded" : "Bonus points"}</span></div>
    </div>
    <h4>Score breakdown${isSeason(S.win) ? " · season" : ` · GW${S.win.from}–${S.win.to}`}</h4>${comps}
    <p class="muted" style="font-size:12px">Blend ${fmt(p.composite, 1)} × availability ${fmt(p.avail, 2)} (${p.chance}% chance of playing) = <b>${fmt(p.score, 1)}</b>.</p>
    <h4>Underlying numbers</h4><table class="metrics"><tbody>${metricRows}</tbody></table>
    <h4>Last gameweeks</h4>${gwBars(S.history[String(id)])}
    <h4>Next fixtures</h4>${fixtureChips(p.team, 6)}
    <h4>Trends</h4>
    ${sparkline(tr.price, { label: "Price", f: (v) => "£" + v.toFixed(1) })}
    ${sparkline(tr.own, { label: "Ownership", f: (v) => v.toFixed(1) + "%" })}
    ${sparkline(tr.heat, { label: "Heat", f: (v) => v.toFixed(0) })}
    <p style="margin-top:14px"><button class="chip" data-add="${p.id}">+ Add to compare</button></p>`;
  $("#drawer").hidden = false;
}

/* ---------- Fixtures ---------- */
function renderFixtures() {
  const gws = S.meta.fixture_gws || [];
  const teams = Object.values(S.teams).sort((a, b) => b.ease - a.ease);
  $("#fixgrid").innerHTML = `<thead><tr><th class="l">Team</th><th>Ease</th>${gws.map((g) => `<th>GW${g}</th>`).join("")}</tr></thead>
  <tbody>${teams.map((t) => `<tr><td class="l"><b>${esc(t.name)}</b></td><td>${fmt(t.ease, 0)}</td>${gws.map((gw) => {
    const fx = t.run.filter((r) => r.gw === gw);
    if (!fx.length) return `<td class="f fdr-blank">blank</td>`;
    const hardest = Math.max(...fx.map((r) => r.fdr));
    return `<td class="f fdr-${hardest}">${fx.map((r) => `<div title="FDR ${r.fdr}">${r.home ? team(r.opp).short : team(r.opp).short.toLowerCase()} ${r.fdr}</div>`).join("")}</td>`;
  }).join("")}</tr>`).join("")}</tbody>`;
  $("#fdr-legend").innerHTML = "Difficulty: " + [1, 2, 3, 4, 5].map((n) => `<span><span class="sw fdr-${n}"></span>${n}${n === 1 ? " easiest" : n === 5 ? " hardest" : ""}</span>`).join("");
}

/* ---------- Movers ---------- */
function renderMovers() {
  const ps = S.players, dates = S.trends.dates, n = dates.length;
  const list = (title, rows, valFn, note = "") => `<div class="card"><h3>${title}</h3>${note ? `<p class="muted" style="margin:0 0 6px;font-size:12px">${note}</p>` : ""}
    ${rows.length ? rows.map((p) => `<div class="mv" data-id="${p.id}"><span><b>${esc(p.name)}</b> <span class="muted">${team(p.team).short} ${p.pos} £${fmt(p.price)}</span></span>${valFn(p)}</div>`).join("") : `<p class="muted">Nothing yet.</p>`}</div>`;
  const signed = (v, d = 1, pre = "") => `<span class="${v > 0 ? "up" : v < 0 ? "down" : "muted"}">${v > 0 ? "▲ +" : v < 0 ? "▼ " : ""}${pre}${Math.abs(v) < 1e-9 ? "0" : (v > 0 ? v : -v).toFixed(d)}</span>`;
  const lookback = (id, key, days) => {
    const s = S.trends.players[String(id)]; if (!s || n < 2) return null;
    const a = s[key][Math.max(0, n - 1 - days)], b = s[key][n - 1];
    return a == null || b == null ? null : b - a;
  };
  const rise = ps.filter((p) => p.cost_change_event > 0).sort((a, b) => b.cost_change_event - a.cost_change_event || b.net_transfers_event - a.net_transfers_event).slice(0, 12);
  const fall = ps.filter((p) => p.cost_change_event < 0).sort((a, b) => a.cost_change_event - b.cost_change_event || a.net_transfers_event - b.net_transfers_event).slice(0, 12);
  const tin = [...ps].sort((a, b) => b.net_transfers_event - a.net_transfers_event).slice(0, 12);
  const tout = [...ps].sort((a, b) => a.net_transfers_event - b.net_transfers_event).slice(0, 12);
  const heatUp = ps.map((p) => ({ p, d: lookback(p.id, "heat", 7) })).filter((x) => x.d != null).sort((a, b) => b.d - a.d).slice(0, 12);
  const heatDown = ps.map((p) => ({ p, d: lookback(p.id, "heat", 7) })).filter((x) => x.d != null).sort((a, b) => a.d - b.d).slice(0, 12);
  const k = (v) => (Math.abs(v) >= 1000 ? (v / 1000).toFixed(0) + "k" : v);
  const heatNote = n < 2 ? "Fills in once a few daily snapshots exist." : `Change in Heat over the last ${Math.min(7, n - 1)} days.`;
  $("#movers").innerHTML =
    list("Price risers this GW", rise, (p) => signed(p.cost_change_event, 1, "£")) +
    list("Price fallers this GW", fall, (p) => signed(p.cost_change_event, 1, "£")) +
    list("Most transferred in this GW", tin, (p) => `<span class="up">+${k(p.net_transfers_event)}</span>`) +
    list("Most transferred out this GW", tout, (p) => `<span class="down">${k(p.net_transfers_event)}</span>`) +
    list("Heating up", heatUp.map((x) => Object.assign({}, x.p, { _d: x.d })), (p) => signed(p._d, 0), heatNote) +
    list("Cooling down", heatDown.map((x) => Object.assign({}, x.p, { _d: x.d })), (p) => signed(p._d, 0), heatNote);
}

/* ---------- Compare ---------- */
function renderCompare() {
  const cols = ["var(--s1)", "var(--s2)", "var(--s3)"];
  const ps = S.compare.map((id) => S.viewById[id]).filter(Boolean);
  $("#c-chips").innerHTML = ps.map((p, i) => `<span class="chip"><span class="sw" style="background:${cols[i]}"></span>${esc(p.name)}<button data-rm="${p.id}" aria-label="Remove">×</button></span>`).join("");
  if (!ps.length) { $("#compare-out").innerHTML = `<p class="muted">Add up to three players. Tip: open a player from the Heat board and press “Add to compare”.</p>`; return; }
  const bars = COMP_ORDER.map((c) => `<div class="row"><span>${COMP_SHORT[c]}</span><div class="bars">${ps.map((p, i) => {
    const v = p.components[c]; return v == null ? `<i style="width:0"></i>` : `<i style="width:${v}%;background:${cols[i]}" data-tip="${esc(p.name)}: ${fmt(v, 0)}"></i>`; }).join("")}</div></div>`).join("");
  const stat = (label, f) => `<tr><td class="l">${label}</td>${ps.map((p) => `<td>${f(p)}</td>`).join("")}</tr>`;
  $("#compare-out").innerHTML = `<div class="grid3"><div class="card cmp-bars"><h3>Components (0-100)</h3>${bars}</div>
    <div class="card"><h3>Numbers</h3><table class="metrics"><thead><tr><th></th>${ps.map((p, i) => `<th><span class="tier"><span class="dot" style="background:${cols[i]}"></span>${esc(p.name)}</span></th>`).join("")}</tr></thead><tbody>
    ${stat("Tier", (p) => TIER_ICON[p.tier] + " " + esc(tierLabel(p.tier)))}
    ${stat("Heat score", (p) => `<b>${fmt(p.score, 0)}</b>`)}${stat("Price", (p) => "£" + fmt(p.price))}${stat("Owned", (p) => fmt(p.own) + "%")}
    ${stat("Points", (p) => p.pts)}${stat("Form", (p) => fmt(p.form))}${stat("Minutes", (p) => p.mins)}
    ${stat("Goals / xG", (p) => `${p.g} / ${fmt(p.xg)}`)}${stat("Assists / xA", (p) => `${p.a} / ${fmt(p.xa)}`)}
    ${stat("xGI per 90", (p) => fmt(p.metrics.xgi90, 2))}${stat("Clean sheets", (p) => p.cs)}
    ${stat("Last 5 GW pts", (p) => p.recent.pts)}${stat("Next 5", (p) => fixtureChips(p.team))}
    </tbody></table></div></div>`;
}

/* ---------- Formula ---------- */
function renderFormula() {
  const sc = S.scoring, pos = ["GK", "DEF", "MID", "FWD"];
  const tiers = sc.tiers.map((t, i) => `<tr><td>${tierChip(t.key)}</td><td>Heat ${i === 0 ? "≥ " + t.min : i === sc.tiers.length - 1 ? "< " + sc.tiers[i - 1].min : `${t.min} to ${sc.tiers[i - 1].min}`}</td></tr>`).join("");
  const wt = `<table><thead><tr><th>Component</th>${pos.map((p) => `<th class="n">${p}</th>`).join("")}</tr></thead><tbody>
    ${COMP_ORDER.map((c) => `<tr><td><b>${COMP_SHORT[c]}</b></td>${pos.map((p) => `<td class="n">${sc.weights[p][c] ? sc.weights[p][c] + "%" : "–"}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const comp = COMP_ORDER.map((c) => {
    const m = sc.mix[c];
    const mixes = m ? pos.filter((p) => m[p] && sc.weights[p][c]).map((p) => `<li><b>${p}:</b> ${Object.entries(m[p]).map(([k, v]) => `${Math.round(v * 100)}% ${esc(sc.metric_labels[k])}`).join(", ")}</li>`).join("") : "";
    return `<h3>${COMP_SHORT[c]}</h3><p>${esc(sc.components[c])}</p>${mixes ? `<ul>${mixes}</ul>` : ""}`;
  }).join("");
  $("#formula").innerHTML = `<div class="formula">
  <div class="box"><h2 style="margin-top:0">The Heat score in one line</h2>
  <p><b>Score</b> = (Σ weight × component) × availability. <b>Heat</b> = the score's percentile among rated players of the same position. <b>Tier</b> comes from Heat.</p>
  <ol>
    <li>Each underlying stat is turned into a percentile (0-100) against players in the <b>same position</b> who have played at least ${sc.min_minutes} minutes (the larger of 180 and ${Math.round(sc.min_minutes_share * 100)}% of possible minutes). Everyone else shows as “Not enough minutes”.</li>
    <li>Stats are blended into seven components, then the components are blended with the position's weights below.</li>
    <li>Availability multiplies the blend by ${sc.availability_floor} + ${(1 - sc.availability_floor).toFixed(1)} × chance of playing, so a fit player keeps 100% and a ruled-out player keeps ${Math.round(sc.availability_floor * 100)}%.</li>
    <li>Conversion is shrunk: (G + ${sc.conversion_prior}) ÷ (xG + ${sc.conversion_prior}), likewise for assists, so one lucky goal doesn't make someone “clinical”.</li>
    <li>The <b>Gameweeks</b> filter re-runs the same formula in your browser on stats from only the chosen gameweeks. Form then means the last ${sc.recent_gws} gameweeks of that window, and FPL's own 30-day form is swapped for points per gameweek. Fixtures and availability always stay current.</li>
  </ol></div>
  <h3>Tiers</h3><div class="box"><table>${tiers}</table></div>
  <h3>Weights by position</h3><div class="box">${wt}</div>
  <div class="box" style="margin-top:16px">${comp}</div>
  <p class="muted">Because everything is ranked within a position, a score of 80 means “elite for a defender” or “elite for a forward”; it is not a points prediction. The weights live in <code>pipeline/scoring.py</code> and this page is generated from them.</p></div>`;
}

/* ---------- Wiring ---------- */
function showTab(name) {
  $$(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  $$(".tab").forEach((s) => (s.hidden = s.id !== "tab-" + name));
  history.replaceState(null, "", "#" + name);
}

function addCompare(id) {
  id = Number(id);
  if (!S.compare.includes(id)) S.compare = [...S.compare, id].slice(-3);
  renderCompare();
}

function init() {
  const m = S.meta, upd = new Date(m.updated);
  $("#meta").textContent = `Updated ${upd.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · next deadline GW${m.next_gw} · ${m.snapshots} daily snapshot${m.snapshots === 1 ? "" : "s"} stored`;
  S.scoring.tiers.forEach((t) => $("#f-tier").insertAdjacentHTML("beforeend", `<option value="${t.key}">${TIER_ICON[t.key]} ${esc(t.label)}</option>`));
  Object.values(S.teams).sort((a, b) => a.name.localeCompare(b.name)).forEach((t) => $("#f-team").insertAdjacentHTML("beforeend", `<option value="${t.id}">${esc(t.name)}</option>`));
  $("#c-list").innerHTML = S.players.map((p) => `<option value="${esc(p.name)} (${team(p.team).short})">`).join("");

  ["#f-search", "#f-price", "#f-tier", "#f-team", "#f-rated", "#f-fit"].forEach((s) => $(s).addEventListener("input", renderBoard));
  $("#f-pos").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    $$("#f-pos button").forEach((x) => x.setAttribute("aria-pressed", x === b)); renderBoard();
  });
  $$("#board th[data-k]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.k; S.sort = { k, asc: S.sort.k === k ? !S.sort.asc : k === "name" }; renderBoard();
  }));
  $$(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  document.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]"); if (add) { addCompare(add.dataset.add); $("#drawer").hidden = true; showTab("compare"); return; }
    const rm = e.target.closest("[data-rm]"); if (rm) { S.compare = S.compare.filter((x) => x !== Number(rm.dataset.rm)); renderCompare(); return; }
    if (e.target.closest("[data-close]")) { $("#drawer").hidden = true; return; }
    const row = e.target.closest("[data-id]"); if (row) openPlayer(Number(row.dataset.id));
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#drawer").hidden = true; });
  $("#c-input").addEventListener("change", (e) => {
    const v = e.target.value, p = S.players.find((p) => `${p.name} (${team(p.team).short})` === v);
    if (p) { addCompare(p.id); e.target.value = ""; }
  });
  const tip = $("#tip");
  document.addEventListener("mousemove", (e) => {
    const t = e.target.closest("[data-tip]");
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    tip.style.left = x + "px"; tip.style.top = e.clientY + 14 + "px";
  });

  if (S.gw) {
    const opts = S.gw.gws.map((g) => `<option value="${g}">GW${g} · ${gwDate(g)}</option>`).join("");
    $("#w-from").innerHTML = opts; $("#w-to").innerHTML = opts;
    $("#w-presets").addEventListener("click", (e) => {
      const btn = e.target.closest("button"); if (!btn) return;
      const L = lastGw(), n = btn.dataset.n;
      setWindow(n === "all" ? 1 : L - Number(n) + 1, L);
    });
    $("#w-from").addEventListener("change", () => setWindow(+$("#w-from").value, Math.max(+$("#w-from").value, +$("#w-to").value)));
    $("#w-to").addEventListener("change", () => setWindow(Math.min(+$("#w-from").value, +$("#w-to").value), +$("#w-to").value));
  } else $("#window").hidden = true;
  setWindow(1, lastGw());
  renderFixtures(); renderMovers(); renderFormula();
  const h = location.hash.slice(1); if (["board", "fixtures", "movers", "compare", "formula"].includes(h)) showTab(h);
}

load().then(init).catch((e) => { $("#meta").textContent = "Could not load data: " + e.message; });
