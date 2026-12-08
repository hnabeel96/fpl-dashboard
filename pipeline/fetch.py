"""Download the public FPL data the dashboard needs.

Writes:
  data/raw/bootstrap.json          players, teams, gameweeks (full, as served)
  data/raw/fixtures.json           every fixture of the season
  data/raw/element_summaries.json  per-player match history (slimmed)
"""
import json
import pathlib
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://fantasy.premierleague.com/api"
ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
HEADERS = {"User-Agent": "Mozilla/5.0 (fpl-dashboard data pipeline)"}

HISTORY_FIELDS = [
    "round", "kickoff_time", "opponent_team", "was_home", "team_h_score", "team_a_score",
    "minutes", "starts", "total_points", "goals_scored", "assists", "clean_sheets",
    "goals_conceded", "expected_goals", "expected_assists", "expected_goal_involvements",
    "expected_goals_conceded", "saves", "bonus", "bps", "defensive_contribution",
    "value", "selected", "transfers_in", "transfers_out",
]


def get(path, tries=5):
    url = f"{BASE}/{path}"
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            if attempt == tries - 1:
                raise RuntimeError(f"GET {url} failed: {e}") from e
            time.sleep(2 ** attempt)


def slim_history(summary):
    return [{k: row.get(k) for k in HISTORY_FIELDS if k in row} for row in summary.get("history", [])]


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    bootstrap = get("bootstrap-static/")
    fixtures = get("fixtures/")
    ids = [p["id"] for p in bootstrap["elements"]]
    print(f"bootstrap: {len(ids)} players, {len(fixtures)} fixtures", flush=True)

    def one(pid):
        time.sleep(0.05)
        return pid, slim_history(get(f"element-summary/{pid}/"))

    summaries, failed = {}, []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for fut in [pool.submit(one, pid) for pid in ids]:
            try:
                pid, hist = fut.result()
                summaries[str(pid)] = hist
            except Exception as e:  # noqa: BLE001
                failed.append(str(e))
    print(f"element summaries: {len(summaries)} ok, {len(failed)} failed", flush=True)
    if len(failed) > len(ids) * 0.1:
        sys.exit("too many element-summary failures: " + "; ".join(failed[:5]))

    dump = lambda obj: json.dumps(obj, separators=(",", ":"), sort_keys=True)  # noqa: E731
    (RAW / "bootstrap.json").write_text(dump(bootstrap))
    (RAW / "fixtures.json").write_text(dump(fixtures))
    (RAW / "element_summaries.json").write_text(dump(summaries))
    (RAW / "fetched_at.txt").write_text(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()) + "\n")


if __name__ == "__main__":
    main()
