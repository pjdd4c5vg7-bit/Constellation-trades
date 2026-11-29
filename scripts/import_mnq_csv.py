#!/usr/bin/env python3
"""Turn a 1-minute MNQ futures CSV (timestamp_utc,time_uk,trading_date,open,high,low,close,volume)
into mnq.json, the single file the Strategy Lab's server function reads.

  python scripts/import_mnq_csv.py path/to/MNQ_1min.csv [output_folder]

The data is licensed (Databento), so the output goes OUTSIDE the repo (default: ~/constellation-data).
Upload mnq.json to Supabase -> Storage -> market-data (a private bucket). Never commit it.
"""
import csv, datetime as dt, json, os, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
import fetch_nasdaq as F


def main(path, out):
    minutes = []
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            t = dt.datetime.strptime(r["timestamp_utc"], "%Y-%m-%d %H:%M").replace(tzinfo=F.UTC).astimezone(F.NY)
            q = lambda v: round(float(v) * 4)
            minutes.append((t, q(r["open"]), q(r["high"]), q(r["low"]), q(r["close"])))
    minutes.sort(key=lambda m: m[0])
    days = F.build_from_minutes(minutes, min_rth=200)
    years = {}
    for d in days:
        years.setdefault(str(d["d"][:4]), []).append(d)
    ds = sorted(d["d"] for d in days)
    index = {"v": F.DATA_VERSION, "years": sorted(int(y) for y in years), "first": ds[0], "last": ds[-1], "days": len(ds),
             "updated": dt.datetime.now(F.UTC).isoformat(timespec="seconds"), "symbol": "MNQ", "tick": 0.25,
             "source": "MNQ futures, 1-minute (Databento)", "kind": "futures"}
    bundle = {"index": index, "years": {y: {"v": F.DATA_VERSION, "days": sorted(v, key=lambda d: d["d"])} for y, v in years.items()}}
    os.makedirs(out, exist_ok=True)
    dest = os.path.join(out, "mnq.json")
    with open(dest, "w") as f:
        json.dump(bundle, f, separators=(",", ":"))
    print(json.dumps({k: index[k] for k in ("first", "last", "days", "years")}), "->", dest)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser("~/constellation-data"))
