"""The Heat Score: one 0-100 number per player, built from transparent parts.

Every part is scored 0-100, mostly as a percentile against players of the same
position who have played enough minutes. The parts are blended with per-position
weights, multiplied by an availability factor, and the result is ranked again
within the position to give Heat (0-100) and a tier.

The dashboard's "How it works" tab is generated from POSITION_WEIGHTS,
COMPONENTS and TIERS below, so the explanation can't drift from the maths.
"""

POSITIONS = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}

# Weights per component, per position. Each row sums to 100.
POSITION_WEIGHTS = {
    "GK":  {"attack": 0,  "finishing": 0,  "defence": 40, "form": 20, "minutes": 10, "fixtures": 20, "value": 10},
    "DEF": {"attack": 15, "finishing": 0,  "defence": 30, "form": 20, "minutes": 10, "fixtures": 15, "value": 10},
    "MID": {"attack": 38, "finishing": 2,  "defence": 5,  "form": 25, "minutes": 10, "fixtures": 12, "value": 8},
    "FWD": {"attack": 40, "finishing": 5,  "defence": 0,  "form": 25, "minutes": 10, "fixtures": 12, "value": 8},
}

# Inside each component: metric -> share, per position. "pct:" metrics are
# percentiles within the position; "inv" means lower is better.
COMPONENT_MIX = {
    "attack": {
        "DEF": {"xgi90": 0.75, "ga90": 0.25},
        "MID": {"xg90": 0.4, "xa90": 0.4, "ga90": 0.2},
        "FWD": {"xg90": 0.55, "xa90": 0.25, "ga90": 0.2},
    },
    "finishing": {
        "MID": {"g_conv": 0.5, "a_conv": 0.5},
        "FWD": {"g_conv": 0.7, "a_conv": 0.3},
    },
    "defence": {
        "GK":  {"cs90": 0.3, "gc90": 0.25, "xgc90": 0.2, "saves90": 0.25},
        "DEF": {"cs90": 0.35, "gc90": 0.25, "xgc90": 0.2, "dc90": 0.2},
        "MID": {"dc90": 1.0},
    },
    "form": {
        "GK":  {"recent_ppg": 0.6, "fpl_form": 0.4},
        "DEF": {"recent_ppg": 0.6, "fpl_form": 0.4},
        "MID": {"recent_ppg": 0.4, "fpl_form": 0.3, "recent_xgi90": 0.3},
        "FWD": {"recent_ppg": 0.4, "fpl_form": 0.3, "recent_xgi90": 0.3},
    },
    "value": {
        "GK":  {"pts_per_m": 0.5, "recent_pts_per_m": 0.5},
        "DEF": {"pts_per_m": 0.5, "recent_pts_per_m": 0.5},
        "MID": {"pts_per_m": 0.5, "recent_pts_per_m": 0.5},
        "FWD": {"pts_per_m": 0.5, "recent_pts_per_m": 0.5},
    },
}

# Metrics where a lower raw number is better.
LOWER_IS_BETTER = {"gc90", "xgc90"}

METRIC_LABELS = {
    "xg90": "xG per 90", "xa90": "xA per 90", "xgi90": "xG + xA per 90",
    "ga90": "Goals + assists per 90",
    "g_conv": "Goal conversion (G vs xG, shrunk)", "a_conv": "Assist conversion (A vs xA, shrunk)",
    "cs90": "Clean sheets per 90", "gc90": "Goals conceded per 90 (lower is better)",
    "xgc90": "xG conceded per 90 (lower is better)", "saves90": "Saves per 90",
    "dc90": "Defensive contributions per 90",
    "recent_ppg": "Points per GW, last 5 GWs", "fpl_form": "FPL form (30-day avg points)",
    "recent_xgi90": "xG + xA per 90, last 5 GWs",
    "pts_per_m": "Season points per £1m", "recent_pts_per_m": "Last-5-GW points per £1m",
}

COMPONENTS = {
    "attack": "How much the player threatens, per 90 minutes. Led by xG and xA (80%); actual goals + assists "
              "count for only 20% so a lucky run can't carry the score.",
    "finishing": "Conversion: goals against xG and assists against xA. Shrunk toward 1.0 so a lucky "
                 "early chance doesn't dominate. High = clinical, but big overperformance can regress.",
    "defence": "Clean sheets, goals and xG conceded per 90, saves (GK) and defensive contribution "
               "actions (CBIT/CBIRT) per 90.",
    "form": "Recent output: points over the last 5 gameweeks, FPL's own form, and recent xG + xA.",
    "minutes": "Nailed-on-ness: 40% share of all possible season minutes plus 60% share of the last "
               "5 gameweeks' minutes. Raw 0-100, not a percentile.",
    "fixtures": "Next 5 gameweeks. Each fixture earns 6 minus its FPL difficulty (FDR 2 = 4, FDR 5 = 1); "
                "blanks earn 0 and doubles count twice. 20 = five FDR-2 games = 100.",
    "value": "Points per £1m, season-long and over the last 5 gameweeks.",
}

# Shrinkage for conversion: (G + K) / (xG + K)
CONVERSION_PRIOR = 1.5
FIXTURE_HORIZON = 5
RECENT_GWS = 5

# Availability: final = composite x (FLOOR + (1 - FLOOR) x chance_of_playing)
AVAILABILITY_FLOOR = 0.3

# Players need this share of possible minutes (and at least MIN_MINUTES) to be rated.
MIN_MINUTES = 180
MIN_MINUTES_SHARE = 0.15

# Tiers by Heat (percentile of the final score within the position).
TIERS = [
    {"key": "redhot", "label": "Red-hot must-have", "min": 97},
    {"key": "hot", "label": "Hot", "min": 88},
    {"key": "warm", "label": "Warm", "min": 70},
    {"key": "lukewarm", "label": "Lukewarm", "min": 45},
    {"key": "meh", "label": "Meh", "min": 0},
]


def f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return 0.0


def percentile_map(values):
    """id -> percentile (0-100), ties share the midpoint."""
    items = sorted(values.items(), key=lambda kv: kv[1])
    n = len(items)
    out, i = {}, 0
    while i < n:
        j = i
        while j + 1 < n and items[j + 1][1] == items[i][1]:
            j += 1
        pct = 100.0 * ((i + j) / 2 + 0.5) / n
        for k in range(i, j + 1):
            out[items[k][0]] = pct
        i = j + 1
    return out


def tier_for(heat):
    for t in TIERS:
        if heat >= t["min"]:
            return t["key"]
    return TIERS[-1]["key"]


def availability(p):
    status = p.get("status")
    chance = p.get("chance_of_playing_next_round")
    if chance is None:
        chance = 100 if status == "a" else (0 if status in ("i", "s", "u", "n") else 75)
    return AVAILABILITY_FLOOR + (1 - AVAILABILITY_FLOOR) * chance / 100.0, chance


def team_fixture_runs(fixtures, teams, next_gw):
    """team id -> list of {gw, opp, home, fdr}, and team id -> ease score 0-100."""
    gws = list(range(next_gw, next_gw + FIXTURE_HORIZON))
    runs = {t["id"]: [] for t in teams}
    for fx in fixtures:
        if fx.get("event") in gws and not fx.get("finished"):
            runs[fx["team_h"]].append({"gw": fx["event"], "opp": fx["team_a"], "home": True, "fdr": fx["team_h_difficulty"]})
            runs[fx["team_a"]].append({"gw": fx["event"], "opp": fx["team_h"], "home": False, "fdr": fx["team_a_difficulty"]})
    ease = {}
    for tid, run in runs.items():
        run.sort(key=lambda r: (r["gw"], not r["home"]))
        total = sum(6 - r["fdr"] for r in run)
        lo, hi = FIXTURE_HORIZON * 1, FIXTURE_HORIZON * 4
        ease[tid] = max(0.0, min(100.0, 100.0 * (total - lo) / (hi - lo)))
    return runs, ease, gws


def score_players(bootstrap, summaries, fixtures):
    events = bootstrap["events"]
    finished = [e for e in events if e.get("finished")]
    n_finished = max(1, len(finished))
    nxt = next((e["id"] for e in events if e.get("is_next")), None)
    if nxt is None:
        nxt = (max(e["id"] for e in finished) + 1) if finished else 1
    last_done = max((e["id"] for e in events if e.get("finished") or e.get("is_current")), default=0)
    recent_rounds = set(range(last_done - RECENT_GWS + 1, last_done + 1))

    runs, ease, gws = team_fixture_runs(fixtures, bootstrap["teams"], nxt)
    min_minutes = max(MIN_MINUTES, MIN_MINUTES_SHARE * 90 * n_finished)

    players = []
    for p in bootstrap["elements"]:
        pos = POSITIONS.get(p["element_type"])
        if pos is None or p.get("removed"):  # managers in some seasons, players who left
            continue
        mins = f(p["minutes"])
        n90 = mins / 90 if mins else 0
        price = p["now_cost"] / 10
        g, a = f(p["goals_scored"]), f(p["assists"])
        xg, xa = f(p.get("expected_goals")), f(p.get("expected_assists"))
        xgc = f(p.get("expected_goals_conceded"))
        hist = [h for h in summaries.get(str(p["id"]), []) if h.get("round") in recent_rounds]
        r_pts = sum(f(h.get("total_points")) for h in hist)
        r_mins = sum(f(h.get("minutes")) for h in hist)
        r_xgi = sum(f(h.get("expected_goals")) + f(h.get("expected_assists")) for h in hist)
        r_slots = max(RECENT_GWS, len(hist))
        per90 = lambda v: v / n90 if n90 else 0.0  # noqa: E731
        m = {
            "xg90": per90(xg), "xa90": per90(xa), "xgi90": per90(xg + xa), "ga90": per90(g + a),
            "g_conv": (g + CONVERSION_PRIOR) / (xg + CONVERSION_PRIOR),
            "a_conv": (a + CONVERSION_PRIOR) / (xa + CONVERSION_PRIOR),
            "cs90": per90(f(p["clean_sheets"])), "gc90": per90(f(p["goals_conceded"])),
            "xgc90": per90(xgc), "saves90": per90(f(p.get("saves"))),
            "dc90": per90(f(p.get("defensive_contribution"))),
            "recent_ppg": r_pts / RECENT_GWS, "fpl_form": f(p.get("form")),
            "recent_xgi90": (r_xgi / (r_mins / 90)) if r_mins >= 90 else 0.0,
            "pts_per_m": f(p["total_points"]) / price, "recent_pts_per_m": r_pts / price,
        }
        avail, chance = availability(p)
        players.append({
            "id": p["id"], "name": p["web_name"], "full_name": f'{p["first_name"]} {p["second_name"]}',
            "team": p["team"], "pos": pos, "price": price,
            "own": f(p["selected_by_percent"]), "pts": p["total_points"], "form": f(p.get("form")),
            "mins": int(mins), "starts": p.get("starts", 0), "g": int(g), "a": int(a),
            "xg": round(xg, 2), "xa": round(xa, 2), "cs": p["clean_sheets"], "gc": p["goals_conceded"],
            "xgc": round(xgc, 2), "saves": p.get("saves", 0), "dc": p.get("defensive_contribution", 0),
            "bonus": p.get("bonus", 0), "ict": f(p.get("ict_index")),
            "status": p.get("status"), "chance": chance, "news": p.get("news", ""),
            "cost_change_event": p.get("cost_change_event", 0) / 10,
            "cost_change_start": p.get("cost_change_start", 0) / 10,
            "net_transfers_event": p.get("transfers_in_event", 0) - p.get("transfers_out_event", 0),
            "ep_next": f(p.get("ep_next")),
            "pen": p.get("penalties_order"), "fk": p.get("direct_freekicks_order"),
            "corners": p.get("corners_and_indirect_freekicks_order"),
            "recent": {"pts": r_pts, "mins": int(r_mins), "xgi": round(r_xgi, 2)},
            "metrics": {k: round(v, 3) for k, v in m.items()},
            "eligible": mins >= min_minutes,
            "avail": round(avail, 3),
            "_season_share": min(1.0, mins / (90 * n_finished)),
            "_recent_share": min(1.0, r_mins / (90 * r_slots)),
        })

    for pos in POSITIONS.values():
        pool = [p for p in players if p["pos"] == pos and p["eligible"]]
        metric_names = set()
        for comp in COMPONENT_MIX.values():
            metric_names |= set(comp.get(pos, {}))
        pcts = {}
        for name in metric_names:
            vals = {p["id"]: (-p["metrics"][name] if name in LOWER_IS_BETTER else p["metrics"][name]) for p in pool}
            pcts[name] = percentile_map(vals)
        for p in [q for q in players if q["pos"] == pos]:
            comps = {}
            for comp, mix in COMPONENT_MIX.items():
                if pos in mix:
                    comps[comp] = sum(share * pcts[name].get(p["id"], 0.0) for name, share in mix[pos].items())
            comps["minutes"] = 100 * (0.4 * p["_season_share"] + 0.6 * p["_recent_share"])
            comps["fixtures"] = ease[p["team"]]
            w = POSITION_WEIGHTS[pos]
            composite = sum(w[k] * comps.get(k, 0.0) for k in w) / sum(w.values())
            p["components"] = {k: round(v, 1) for k, v in comps.items() if w.get(k)}
            p["composite"] = round(composite, 2)
            p["score"] = round(composite * p["avail"], 2)
            p["pct"] = {name: round(pcts[name][p["id"]], 1) for name in metric_names if p["id"] in pcts[name]}
        heat = percentile_map({p["id"]: p["score"] for p in pool})
        for p in [q for q in players if q["pos"] == pos]:
            if p["eligible"]:
                p["heat"] = round(heat[p["id"]], 1)
                p["tier"] = tier_for(p["heat"])
            else:
                p["heat"] = None
                p["tier"] = "unrated"
    for p in players:
        p.pop("_season_share"), p.pop("_recent_share")
    ctx = {"next_gw": nxt, "last_gw": last_done, "fixture_gws": gws, "min_minutes": round(min_minutes),
           "finished_gws": len(finished)}
    return players, runs, ease, ctx
