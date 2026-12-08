# FPL Heat

A daily Fantasy Premier League data pipeline and a static dashboard that ranks every player from **🔥 Red-hot must-have** down to **🧊 Meh**.

## How it works

1. **Fetch** (`pipeline/fetch.py`) pulls FPL's public endpoints: `bootstrap-static` (every player, team and gameweek), `fixtures`, and `element-summary/{id}` for each player's match-by-match history.
2. **Score** (`pipeline/scoring.py`) builds the Heat score from seven components, each 0-100: attack (xG, xA, G+A per 90), finishing (G vs xG, A vs xA), defence (clean sheets, goals and xG conceded, saves, defensive contributions), form, minutes security, fixtures (next 5 GWs by FDR, doubles and blanks counted) and value (points per £m). Weights differ per position, and a player's chance of playing scales the result. The weights table is at the top of `scoring.py`, and the dashboard's "How it works" tab is generated from it.
3. **Build** (`pipeline/build.py`) writes a dated snapshot to `data/snapshots/YYYY-MM-DD.csv`, today's full table to `data/latest/players.csv`, and the JSON the site reads to `site/data/`.
4. **GitHub Action** (`.github/workflows/daily.yml`) runs all of this every day at 06:15 UTC, commits the new data, and deploys `site/` to GitHub Pages. Run it any time from the Actions tab with "Run workflow".

Snapshots build up a price, ownership and Heat history that FPL itself doesn't keep.

## Data

| Path | What |
|---|---|
| `data/raw/bootstrap.json` | FPL bootstrap-static, as served |
| `data/raw/fixtures.json` | All fixtures |
| `data/raw/element_summaries.json` | Per-player match history (slimmed) |
| `data/latest/players.csv` | Today's scored table, all stats and components |
| `data/snapshots/*.csv` | One file per day, one row per player |

## Run locally

```
python pipeline/fetch.py
python pipeline/build.py
cd site && python -m http.server
```

No dependencies beyond Python 3.10+.
