#!/usr/bin/env python3
"""Convert a 1-minute MNQ futures CSV (timestamp_utc,time_uk,trading_date,open,high,low,close,volume)
into the Strategy Lab's year files, replacing whatever history is there.

  python scripts/import_mnq_csv.py path/to/MNQ_1min.csv
"""
import csv, datetime as dt, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
import fetch_nasdaq as F

def main(path):
    minutes = []
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            t = dt.datetime.strptime(r["timestamp_utc"], "%Y-%m-%d %H:%M").replace(tzinfo=F.UTC).astimezone(F.NY)
            q = lambda v: round(float(v) * 4)
            minutes.append((t, q(r["open"]), q(r["high"]), q(r["low"]), q(r["close"])))
    minutes.sort(key=lambda m: m[0])
    days = F.build_from_minutes(minutes, min_rth=200)
    by = {}
    for d in days:
        by.setdefault(int(d["d"][:4]), {})[d["d"]] = d
    for name in os.listdir(F.OUT):
        if name[:4].isdigit() and name.endswith(".json"):
            os.remove(os.path.join(F.OUT, name))
    for y, ds in by.items():
        F.save_year(y, ds, set())
    idx = F.write_index(F.FUTURES_SOURCE)
    idx["kind"] = "futures"; json.dump(idx, open(os.path.join(F.OUT, "index.json"), "w"), indent=1)
    print(json.dumps({k: idx[k] for k in ("first", "last", "days", "years")}))

if __name__ == "__main__":
    main(sys.argv[1])
