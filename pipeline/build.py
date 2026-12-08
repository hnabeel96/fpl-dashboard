"""Score players, write today's snapshot, and build the dashboard's data files.

Reads data/raw/*, writes:
  data/snapshots/YYYY-MM-DD.csv   one row per player per day (the long-term history)
  data/latest/players.csv         today's full table, handy for spreadsheets
  site/data/*.json                what the dashboard loads
"""
import csv
import datetime as dt
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import scoring  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
SNAP = ROOT / "data" / "snapshots"
LATEST = ROOT / "data" / "latest"
SITE_DATA = ROOT / "site" / "data"
TREND_DAYS = 120

SNAP_COLS = ["date", "id", "name", "team", "pos", "price", "own", "pts", "form", "mins", "g", "a",
             "xg", "xa", "cs", "gc", "status", "chance", "net_transfers_event", "score", "heat", "tier"]


def load(name):
    return json.loads((RAW / name).read_text())


def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":")))


def main():
    # The snapshot is dated by when the raw data was fetched, so a rebuild from old data never
    # files yesterday's numbers under today's date.
    fetched = RAW / "fetched_at.txt"
    stamp = fetched.read_text().strip() if fetched.exists() else dt.datetime.now(dt.timezone.utc).isoformat()
    today = sys.argv[1] if len(sys.argv) > 1 else stamp[:10]
    bootstrap, fixtures, summaries = load("bootstrap.json"), load("fixtures.json"), load("element_summaries.json")
    players, runs, ease, ctx = scoring.score_players(bootstrap, summaries, fixtures)
    teams = {t["id"]: t for t in bootstrap["teams"]}
    team_short = {tid: t["short_name"] for tid, t in teams.items()}

    # 1. Snapshot (the history FPL itself doesn't keep)
    SNAP.mkdir(parents=True, exist_ok=True)
    LATEST.mkdir(parents=True, exist_ok=True)
    rows = []
    for p in sorted(players, key=lambda p: p["id"]):
        rows.append({**{k: p.get(k) for k in SNAP_COLS if k in p}, "date": today, "team": team_short[p["team"]]})
    for path in (SNAP / f"{today}.csv",):
        with path.open("w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=SNAP_COLS)
            w.writeheader()
            w.writerows(rows)
    full_cols = ["id", "name", "full_name", "team", "pos", "price", "own", "pts", "form", "mins", "starts", "g", "a",
                 "xg", "xa", "cs", "gc", "xgc", "saves", "dc", "bonus", "ict", "status", "chance", "news",
                 "composite", "avail", "score", "heat", "tier"]
    comp_cols = ["attack", "finishing", "defence", "form", "minutes", "fixtures", "value"]
    with (LATEST / "players.csv").open("w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(full_cols + [f"c_{c}" for c in comp_cols])
        for p in sorted(players, key=lambda p: -(p["score"] or 0)):
            w.writerow([team_short[p["team"]] if c == "team" else p.get(c) for c in full_cols]
                       + [p["components"].get(c, "") for c in comp_cols])

    # 2. Trends from the stored snapshots (price, ownership, heat over time)
    files = sorted(SNAP.glob("*.csv"))[-TREND_DAYS:]
    dates, series = [], {}
    for i, path in enumerate(files):
        dates.append(path.stem)
        with path.open() as fh:
            for r in csv.DictReader(fh):
                s = series.setdefault(r["id"], {"price": [None] * len(files), "own": [None] * len(files),
                                                "heat": [None] * len(files)})
                s["price"][i] = float(r["price"])
                s["own"][i] = float(r["own"])
                s["heat"][i] = float(r["heat"]) if r["heat"] not in ("", "None") else None
    write_json(SITE_DATA / "trends.json", {"dates": dates, "players": series})

    # 3. Recent match history per player (last 8 GWs) for the detail panel
    hist = {}
    for pid, rows_ in summaries.items():
        hist[pid] = [{"gw": h["round"], "opp": h["opponent_team"], "home": h["was_home"], "min": h["minutes"],
                      "pts": h["total_points"], "g": h["goals_scored"], "a": h["assists"],
                      "xg": h.get("expected_goals"), "xa": h.get("expected_assists"), "cs": h.get("clean_sheets"),
                      "bonus": h.get("bonus")} for h in rows_[-8:]]
    write_json(SITE_DATA / "history.json", hist)

    # 3b. Per-gameweek stat matrix for the dashboard's gameweek range filter.
    #     players[id][i] = GW_FIELDS for gameweek gws[i] (doubles summed, blanks zero).
    gw_fields = ["mins", "pts", "g", "a", "xg", "xa", "cs", "gc", "xgc", "saves", "dc", "starts"]
    src = ["minutes", "total_points", "goals_scored", "assists", "expected_goals", "expected_assists",
           "clean_sheets", "goals_conceded", "expected_goals_conceded", "saves", "defensive_contribution", "starts"]
    gws = list(range(1, ctx["last_gw"] + 1))
    idx = {gw: i for i, gw in enumerate(gws)}
    matrix = {}
    for pid, rows_ in summaries.items():
        m = [[0.0] * len(gw_fields) for _ in gws]
        for h in rows_:
            i = idx.get(h.get("round"))
            if i is None:
                continue
            for j, k in enumerate(src):
                m[i][j] += scoring.f(h.get(k))
        matrix[pid] = [[round(v, 2) if isinstance(v, float) and v % 1 else int(v) for v in row] for row in m]
    write_json(SITE_DATA / "gw_stats.json", {"fields": gw_fields, "gws": gws, "players": matrix})

    # 4. Players, teams, fixtures, scoring config
    write_json(SITE_DATA / "players.json", players)
    write_json(SITE_DATA / "teams.json", [
        {"id": t["id"], "name": t["name"], "short": t["short_name"], "code": t["code"],
         "ease": round(ease[t["id"]], 1), "run": runs[t["id"]]} for t in bootstrap["teams"]])
    write_json(SITE_DATA / "meta.json", {
        "updated": stamp,
        "snapshot_date": today, "snapshots": len(list(SNAP.glob("*.csv"))), **ctx,
        "events": [{"id": e["id"], "deadline": e["deadline_time"], "finished": e["finished"]} for e in bootstrap["events"]],
    })
    write_json(SITE_DATA / "scoring.json", {
        "weights": scoring.POSITION_WEIGHTS, "mix": scoring.COMPONENT_MIX, "components": scoring.COMPONENTS,
        "metric_labels": scoring.METRIC_LABELS, "lower_is_better": sorted(scoring.LOWER_IS_BETTER),
        "tiers": scoring.TIERS, "conversion_prior": scoring.CONVERSION_PRIOR,
        "availability_floor": scoring.AVAILABILITY_FLOOR, "fixture_horizon": scoring.FIXTURE_HORIZON,
        "recent_gws": scoring.RECENT_GWS, "min_minutes": ctx["min_minutes"],
        "min_minutes_share": scoring.MIN_MINUTES_SHARE, "min_minutes_base": scoring.MIN_MINUTES,
    })
    rated = [p for p in players if p["tier"] != "unrated"]
    print(f"{today}: {len(players)} players, {len(rated)} rated, next GW {ctx['next_gw']}")
    for pos in ("GK", "DEF", "MID", "FWD"):
        top = sorted([p for p in rated if p["pos"] == pos], key=lambda p: -p["score"])[:3]
        print(f"  {pos}: " + ", ".join(f'{p["name"]} {p["score"]:.0f}' for p in top))


if __name__ == "__main__":
    main()
