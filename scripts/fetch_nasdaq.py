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
BUDGET = 38 * 60          # seconds of downloading per run before saving what we have
T0 = time.time()
ERRORS = {}
FAILED = set()            # UTC days whose file couldn't be downloaded
DATA_VERSION = 2
FUTURES_SOURCE = "MNQ (Micro Nasdaq) futures, 1-minute candles built into 5-minute bars; new days from Yahoo Finance NQ=F 5-minute candles"          # bump to force a clean rebuild of every year
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "nasdaq")
NY, UK, UTC = ZoneInfo("America/New_York"), ZoneInfo("Europe/London"), dt.timezone.utc
KEEP_FROM, KEEP_TO = 60, 16 * 60 + 15        # New York minutes kept as 5-minute bars
RTH_OPEN, RTH_CLOSE = 9 * 60 + 30, 16 * 60   # regular session, New York time


def note_error(kind):
    ERRORS[kind] = ERRORS.get(kind, 0) + 1


def fetch_day(day):
    """Return the 1-minute candles for one UTC day as raw tuples, [] when empty, None when it failed."""
    if time.time() - T0 > BUDGET:
        note_error("skipped: time budget used up")
        return day, None
    url = (f"https://datafeed.dukascopy.com/datafeed/{SYMBOL}/{day.year}/"
           f"{day.month - 1:02d}/{day.day:02d}/BID_candles_min_1.bi5")
    time.sleep(0.15)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (constellation-data)"})
            with urllib.request.urlopen(req, timeout=20) as r:
                blob = r.read()
            if not blob:
                return day, []
            raw = lzma.decompress(blob)
            return day, [struct.unpack(">iiiiif", raw[i:i + 24]) for i in range(0, len(raw) - 23, 24)]
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return day, []
            note_error(f"HTTP {e.code}")
            time.sleep(3 * (attempt + 1))
        except Exception as e:
            note_error(type(e).__name__)
            time.sleep(3 * (attempt + 1))
    FAILED.add(day)
    return day, None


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
    # The Nasdaq 100 has traded between roughly 7,000 and 30,000 points; allow generous room either side.
    div = next((d for d in (1, 10, 100, 1000, 10000, 100000) if 5000 <= med / d <= 60000), 1000)
    return best[2], div, best[1] / max(1, len(live))


def build(start, end):
    days = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]
    rows = {}
    with cf.ThreadPoolExecutor(max_workers=4) as ex:
        for day, recs in ex.map(fetch_day, days):
            rows[day] = recs or []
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

    out, prev_rth, prev_sd = [], None, None
    for sd in sorted(sessions):
        ms = sessions[sd]
        nym = lambda t: t.hour * 60 + t.minute if t.date() == sd else t.hour * 60 + t.minute - 1440
        rth = [m for m in ms if RTH_OPEN <= nym(m[0]) < RTH_CLOSE]
        over = [m for m in ms if nym(m[0]) < RTH_OPEN]
        # A session spans the UTC days sd-1 and sd; if either file failed, its overnight range is incomplete.
        over_ok = not ({sd, sd - dt.timedelta(days=1)} & FAILED)
        # Previous-day levels only when the previous session really is the previous trading day:
        # every UTC day in between downloaded fine (so any gap is a weekend or market holiday).
        prev_ok = prev_sd is not None and not any(prev_sd + dt.timedelta(days=i) in FAILED for i in range(0, (sd - prev_sd).days + 1)) and (sd - prev_sd).days <= 4
        bars = {}
        for m in ms:
            mm = nym(m[0])
            if not (KEEP_FROM <= mm < KEEP_TO):
                continue
            s = mm // 5
            b = bars.get(s)
            bars[s] = [s, m[1], m[2], m[3], m[4]] if b is None else [s, b[1], max(b[2], m[2]), min(b[3], m[3]), m[4]]
        if len(rth) < 200 or not bars:   # holidays, half days and broken days
            if len(rth) >= 200:
                prev_rth, prev_sd = rth, sd
            continue
        k = [bars[s] for s in sorted(bars)]
        base = k[0][1]
        lv = [None] * 5
        if prev_rth and prev_ok:
            lv[0], lv[1], lv[2] = max(m[2] for m in prev_rth) - base, min(m[3] for m in prev_rth) - base, prev_rth[-1][4] - base
        if over and over_ok:
            lv[3], lv[4] = max(m[2] for m in over) - base, min(m[3] for m in over) - base
        noon = dt.datetime(sd.year, sd.month, sd.day, 12, tzinfo=NY)
        x = int((noon.astimezone(UK).utcoffset() - noon.utcoffset()).total_seconds() // 60)
        out.append({"d": sd.isoformat(), "x": x, "b": base, "lv": lv,
                    "k": [[b[0], b[1] - base, b[2] - base, b[3] - base, b[4] - base] for b in k]})
        prev_rth, prev_sd = rth, sd
    return out


def build_from_minutes(minutes, min_rth=40):
    """Same session building as build(), from (New York datetime, o, h, l, c) quarter-point minutes."""
    sessions = {}
    for m in minutes:
        sd = (m[0] + dt.timedelta(hours=6)).date()
        if sd.weekday() < 5:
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
            if KEEP_FROM <= mm < KEEP_TO:
                s_ = mm // 5; b = bars.get(s_)
                bars[s_] = [s_, m[1], m[2], m[3], m[4]] if b is None else [s_, b[1], max(b[2], m[2]), min(b[3], m[3]), m[4]]
        if len(rth) < min_rth or not bars:
            prev_rth = rth or prev_rth
            continue
        k = [bars[x] for x in sorted(bars)]; base = k[0][1]; lv = [None] * 5
        if prev_rth:
            lv[0], lv[1], lv[2] = max(m[2] for m in prev_rth) - base, min(m[3] for m in prev_rth) - base, prev_rth[-1][4] - base
        if over:
            lv[3], lv[4] = max(m[2] for m in over) - base, min(m[3] for m in over) - base
        noon = dt.datetime(sd.year, sd.month, sd.day, 12, tzinfo=NY)
        x = int((noon.astimezone(UK).utcoffset() - noon.utcoffset()).total_seconds() // 60)
        out.append({"d": sd.isoformat(), "x": x, "b": base, "lv": lv, "k": [[b[0], b[1] - base, b[2] - base, b[3] - base, b[4] - base] for b in k]})
        prev_rth = rth
    return out


def yahoo_days():
    """Backup source: Yahoo Finance NQ=F 5-minute candles (about the last 60 days)."""
    url = "https://query1.finance.yahoo.com/v8/finance/chart/NQ=F?interval=5m&range=60d&includePrePost=true"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        j = json.load(r)
    res = j["chart"]["result"][0]; q = res["indicators"]["quote"][0]
    minutes = []
    for i, ts in enumerate(res["timestamp"]):
        o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
        if None in (o, h, l, c):
            continue
        t = dt.datetime.fromtimestamp(ts, UTC).astimezone(NY)
        qq = lambda v: round(v * 4)
        minutes.append((t, qq(o), qq(h), qq(l), qq(c)))
    return build_from_minutes(minutes)


def year_path(y):
    return os.path.join(OUT, f"{y}.json")


def load_year(y):
    """Existing days and known no-session dates for a year, or empty if missing or an older format."""
    try:
        j = json.load(open(year_path(y)))
        if j.get("v") == DATA_VERSION:
            return {d["d"]: d for d in j["days"]}, set(j.get("closed", []))
    except Exception:
        pass
    return {}, set()


def save_year(y, days, closed):
    with open(year_path(y), "w") as f:
        json.dump({"v": DATA_VERSION, "closed": sorted(closed), "days": [days[k] for k in sorted(days)]}, f, separators=(",", ":"))


def write_index(status_source):
    years, all_days = [], []
    for f in sorted(os.listdir(OUT)):
        if f[:4].isdigit() and f.endswith(".json"):
            days, _ = load_year(int(f[:4]))
            if days:
                years.append(int(f[:4])); all_days += list(days)
            else:                                   # older format or empty: don't serve it
                os.remove(os.path.join(OUT, f))
    if not all_days:
        return None
    idx = {"v": DATA_VERSION, "years": years, "first": min(all_days), "last": max(all_days), "days": len(all_days),
           "updated": dt.datetime.now(UTC).isoformat(timespec="seconds"), "symbol": "NQ", "tick": 0.25, "source": status_source}
    json.dump(idx, open(os.path.join(OUT, "index.json"), "w"), indent=1)
    return idx


def ranges(dates, join=4):
    """Group sorted dates into [start, end] runs, merging runs closer than `join` days."""
    out = []
    for d in sorted(dates):
        if out and (d - out[-1][1]).days <= join:
            out[-1][1] = d
        else:
            out.append([d, d])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", default="2023-01-01", help="earliest date to keep history for")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    today = dt.datetime.now(UTC).date()
    first = dt.date.fromisoformat(a.start or "2023-01-01")
    source = "Dukascopy Nasdaq 100 index CFD (USATECHIDXUSD), 1-minute bid candles built into 5-minute bars"
    status = {"ran": dt.datetime.now(UTC).isoformat(timespec="seconds"), "source": "dukascopy", "filled": {}}
    old_idx = json.load(open(os.path.join(OUT, "index.json"))) if os.path.exists(os.path.join(OUT, "index.json")) else {}
    if old_idx.get("kind") == "futures":
        # History is real futures data: never mix in index prices. Add new sessions from Yahoo NQ=F only.
        try:
            last = old_idx["last"]; added = 0
            for d in yahoo_days():
                if d["d"] > last and d["d"] < today.isoformat():
                    y = int(d["d"][:4]); days, closed = load_year(y); days[d["d"]] = d; save_year(y, days, closed); added += 1
            idx = write_index(FUTURES_SOURCE); idx["kind"] = "futures"
            json.dump(idx, open(os.path.join(OUT, "index.json"), "w"), indent=1)
            status.update(ok=True, source="yahoo (futures mode)", added=added, index={k: idx[k] for k in ("first", "last", "days")})
        except Exception as e:
            status.update(ok=True, source="yahoo (futures mode)", added=0, yahoo_error=f"{type(e).__name__}: {e}")
        json.dump(status, open(os.path.join(OUT, "status.json"), "w"), indent=1)
        print(json.dumps(status)); return 0
    # Work list: the last 7 days (refresh), then every missing weekday, newest first.
    years = list(range(today.year, first.year - 1, -1))
    book = {y: load_year(y) for y in years}
    work = []
    for y in years:
        days, closed = book[y]
        y0, y1 = max(first, dt.date(y, 1, 1)), min(today - dt.timedelta(days=1), dt.date(y, 12, 31))
        want = [y0 + dt.timedelta(days=i) for i in range((y1 - y0).days + 1)]
        want = [d for d in want if d.weekday() < 5 and d.isoformat() not in closed
                and (d.isoformat() not in days or (today - d).days <= 7)]
        work += [(y, r) for r in reversed(ranges(want))]
    status["missing_at_start"] = sum((r[1] - r[0]).days + 1 for _, r in work)
    for y, (r0, r1) in work:
        if time.time() - T0 > BUDGET:
            status["stopped_early"] = True
            break
        days, closed = book[y]
        end = min(r1 + dt.timedelta(days=4), today)          # refresh the next session's levels too
        FAILED.clear()
        try:
            built = {d["d"]: d for d in build(r0 - dt.timedelta(days=6), end)}
        except Exception as e:
            status.setdefault("range_errors", []).append(f"{r0}..{r1}: {type(e).__name__}: {e}")
            continue
        n = 0
        for i in range((end - r0).days + 1):
            d = r0 + dt.timedelta(days=i); k = d.isoformat()
            if d.year != y or d.weekday() >= 5:
                continue
            if k in built:
                days[k] = built[k]; n += 1; closed.discard(k)
            elif d <= r1 and not ({d, d - dt.timedelta(days=1)} & FAILED) and d < today - dt.timedelta(days=1):
                closed.add(k)                                  # downloaded fine, no session: market holiday
        save_year(y, days, closed)
        status["filled"][str(y)] = status["filled"].get(str(y), 0) + n
    if not any(book[y][0] for y in years):
        try:
            ydays = yahoo_days(); by = {}
            for d in ydays:
                by.setdefault(int(d["d"][:4]), {})[d["d"]] = d
            for y, ds in by.items():
                save_year(y, ds, set())
            status["source"] = "yahoo"; source = "Yahoo Finance NQ=F futures 5-minute candles (last 60 days; backup source)"
        except Exception as e:
            status["yahoo_error"] = f"{type(e).__name__}: {e}"
    idx = write_index(source)
    status.update(ok=bool(idx), seconds=round(time.time() - T0), errors=ERRORS,
                  coverage={str(y): len(load_year(y)[0]) for y in years}, index=idx and {k: idx[k] for k in ("first", "last", "days")})
    json.dump(status, open(os.path.join(OUT, "status.json"), "w"), indent=1)
    print(json.dumps(status))
    return 0 if idx else 1


if __name__ == "__main__":
    sys.exit(main())
