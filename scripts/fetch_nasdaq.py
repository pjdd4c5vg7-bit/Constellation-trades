#!/usr/bin/env python3
"""Build the Strategy Lab's Nasdaq 100 price history.

Source: Dukascopy's free historical feed for the Nasdaq 100 index CFD (USATECHIDXUSD),
1-minute bid candles. The CFD tracks the cash index, so its intraday moves match NQ/MNQ
closely, but prices differ from the futures by the basis (a roughly constant offset).

Output (one file per year, read by lab.html):
  data/nasdaq/YYYY.json   {"days": [day, ...]}
  data/nasdaq/index.json  {"years": [...], "first", "last", "days", "updated", "source"}
  data/nasdaq/status.json last run result (also written when a run fails)

Each day is one futures session, labelled by its New York date (18:00 ET the evening
before to 17:00 ET). Prices are whole quarter points (NQ's tick size), stored relative
to a base so the files stay small:
  {"d": "2026-11-27",          New York session date
   "x": 300,                   minutes to add to New York time to get UK time
   "b": 84012,                 base price in quarter points
   "lv": [pdh, pdl, pdc, onh, onl],  previous regular-session high/low/close and
                               this session's overnight high/low, relative to b
   "k": [[slot, o, h, l, c], ...]}  5-minute bars from 01:00 to 16:15 New York time;
                               slot = New York minute of day / 5; prices relative to b
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import json
import lzma
import os
import struct
import sys
import time
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

SYMBOL = "USATECHIDXUSD"
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "nasdaq")
NY, UK, UTC = ZoneInfo("America/New_York"), ZoneInfo("Europe/London"), dt.timezone.utc
KEEP_FROM, KEEP_TO = 60, 16 * 60 + 15        # New York minutes kept as 5-minute bars
RTH_OPEN, RTH_CLOSE = 9 * 60 + 30, 16 * 60   # regular session, New York time


def fetch_day(day):
    """Return the 1-minute candles for one UTC day as raw tuples, [] when empty."""
    url = (f"https://datafeed.dukascopy.com/datafeed/{SYMBOL}/{day.year}/"
           f"{day.month - 1:02d}/{day.day:02d}/BID_candles_min_1.bi5")
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (constellation-data)"})
            with urllib.request.urlopen(req, timeout=40) as r:
                blob = r.read()
            if not blob:
                return day, []
            raw = lzma.decompress(blob)
            return day, [struct.unpack(">iiiiif", raw[i:i + 24]) for i in range(0, len(raw) - 23, 24)]
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return day, []
            time.sleep(1.5 * (attempt + 1))
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Could not download {url}")


def detect_layout(sample):
    """Find which columns are open/high/low/close and the price divisor."""
    layouts = {"ocLh": (1, 4, 3, 2), "ohlc": (1, 2, 3, 4)}  # index of o, h, l, c in the record
    live = [r for r in sample if r[5] > 0]
    best = None
    for name, (io, ih, il, ic) in layouts.items():
        ok = sum(1 for r in live if r[il] <= min(r[io], r[ic]) and r[ih] >= max(r[io], r[ic]))
        if best is None or ok > best[1]:
            best = (name, ok, (io, ih, il, ic))
    closes = sorted(r[best[2][3]] for r in live) or [1]
    med = closes[len(closes) // 2]
    div = next((d for d in (1, 10, 100, 1000, 10000, 100000) if 1000 <= med / d <= 200000), 1000)
    return best[2], div, best[1] / max(1, len(live))


def build(start, end):
    days = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]
    rows = {}
    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        for day, recs in ex.map(fetch_day, days):
            rows[day] = recs
    sample = [r for d in sorted(rows) for r in rows[d]][:20000]
    if not sample:
        raise RuntimeError("No data returned at all")
    (io, ih, il, ic), div, fit = detect_layout(sample)
    if fit < 0.97:
        raise RuntimeError(f"Candle columns didn't validate (fit {fit:.2%})")

    # Every live minute, as (New York datetime, o, h, l, c) in quarter points.
    minutes = []
    for day in sorted(rows):
        base = dt.datetime(day.year, day.month, day.day, tzinfo=UTC)
        for r in rows[day]:
            if r[5] <= 0:
                continue
            t = (base + dt.timedelta(seconds=r[0])).astimezone(NY)
            q = lambda v: round(v / div * 4)
            minutes.append((t, q(r[io]), q(r[ih]), q(r[il]), q(r[ic])))

    # Group into futures sessions: 18:00 ET belongs to the next day's session.
    sessions = {}
    for m in minutes:
        sd = (m[0] + dt.timedelta(hours=6)).date()
        if sd.weekday() >= 5:
            continue
        sessions.setdefault(sd, []).append(m)

    out, prev_rth = [], None
    for sd in sorted(sessions):
        ms = sessions[sd]
        nym = lambda t: t.hour * 60 + t.minute if t.date() == sd else t.hour * 60 + t.minute - 1440
        rth = [m for m in ms if RTH_OPEN <= nym(m[0]) < RTH_CLOSE]
        over = [m for m in ms if nym(m[0]) < RTH_OPEN]
        bars = {}
        for m in ms:
            mm = nym(m[0])
            if not (KEEP_FROM <= mm < KEEP_TO):
                continue
            s = mm // 5
            b = bars.get(s)
            bars[s] = [s, m[1], m[2], m[3], m[4]] if b is None else [s, b[1], max(b[2], m[2]), min(b[3], m[3]), m[4]]
        if len(rth) < 200 or not bars:   # holidays and broken days
            prev_rth = rth or prev_rth
            continue
        k = [bars[s] for s in sorted(bars)]
        base = k[0][1]
        lv = [None] * 5
        if prev_rth:
            lv[0], lv[1], lv[2] = max(m[2] for m in prev_rth) - base, min(m[3] for m in prev_rth) - base, prev_rth[-1][4] - base
        if over:
            lv[3], lv[4] = max(m[2] for m in over) - base, min(m[3] for m in over) - base
        noon = dt.datetime(sd.year, sd.month, sd.day, 12, tzinfo=NY)
        x = int((noon.astimezone(UK).utcoffset() - noon.utcoffset()).total_seconds() // 60)
        out.append({"d": sd.isoformat(), "x": x, "b": base, "lv": lv,
                    "k": [[b[0], b[1] - base, b[2] - base, b[3] - base, b[4] - base] for b in k]})
        prev_rth = rth
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", default="")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    idx_path = os.path.join(OUT, "index.json")
    old = json.load(open(idx_path)) if os.path.exists(idx_path) else None
    today = dt.datetime.now(UTC).date()
    if a.start:
        first_year = dt.date.fromisoformat(a.start).year
    elif old:
        first_year = dt.date.fromisoformat(old["last"]).year
    else:
        first_year = 2023
    start = dt.date(first_year, 1, 1) - dt.timedelta(days=10)  # context for previous-day levels
    status = {"ran": dt.datetime.now(UTC).isoformat(timespec="seconds"), "from": start.isoformat(), "to": today.isoformat()}
    try:
        days = build(start, today)
        by_year = {}
        for d in days:
            y = int(d["d"][:4])
            if y >= first_year:
                by_year.setdefault(y, []).append(d)
        for y, ds in by_year.items():
            with open(os.path.join(OUT, f"{y}.json"), "w") as f:
                json.dump({"days": ds}, f, separators=(",", ":"))
        years = sorted({int(f[:4]) for f in os.listdir(OUT) if f[:4].isdigit() and f.endswith(".json")})
        all_days = []
        for y in years:
            all_days += [d["d"] for d in json.load(open(os.path.join(OUT, f"{y}.json")))["days"]]
        idx = {"years": years, "first": min(all_days), "last": max(all_days), "days": len(all_days),
               "updated": status["ran"], "symbol": "NQ", "tick": 0.25,
               "source": "Dukascopy Nasdaq 100 index CFD (USATECHIDXUSD), 1-minute bid candles built into 5-minute bars"}
        json.dump(idx, open(idx_path, "w"), indent=1)
        status.update(ok=True, days=len(days), years=sorted(by_year))
    except Exception as e:  # keep a record the site owner can read in the repo
        status.update(ok=False, error=f"{type(e).__name__}: {e}")
    json.dump(status, open(os.path.join(OUT, "status.json"), "w"), indent=1)
    print(json.dumps(status))
    return 0 if status.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
